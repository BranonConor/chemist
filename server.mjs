import {once} from 'node:events'
import {lstatSync, readFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {replay} from './engine.mjs'
import {imageFile, LabError} from './lab.mjs'
import {sniffImage} from './live.mjs'

const assets = new Map([
  ['/', 'index.html'], ['/app.js', 'app.js'], ['/style.css', 'style.css'],
  ['/appearance.js', 'appearance.js'], ['/run-plan.js', 'run-plan.js'],
  ...['figure', 'figure-reverse', 'figure-icon', 'molecule', 'wave', 'idle', 'ring'].map(name => [`/${name}.svg`, `${name}.svg`]),
])
const mime = {svg: 'image/svg+xml', css: 'text/css', html: 'text/html', js: 'text/javascript'}
const pictures = {png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp'}

// Serves a variant's local screenshot. The name must be a bare raster file in this
// experiment's assets folder: no folders, encoded characters, links or SVG, and
// its bytes must be the image type its name says.
function picture(lab, url) {
  const name = url.startsWith('/assets/') ? url.slice('/assets/'.length) : null
  const match = name === null ? null : imageFile.exec(name)
  if (!match || !lab.assetDirectory) return null
  const path = join(lab.assetDirectory, name)
  try {
    if (!lstatSync(path).isFile()) return null
    const type = pictures[match[1].toLowerCase()]
    const data = readFileSync(path)
    return `image/${sniffImage(data)}` === type ? {type, data} : null
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

function json(response, data, status = 200) {
  response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'})
  response.end(JSON.stringify(data))
}

async function body(request) {
  let text = ''
  request.setEncoding('utf8')
  for await (const chunk of request) {
    text += chunk
    if (text.length > 8192) throw new LabError('The request is too large.')
  }
  let value
  try {
    value = JSON.parse(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    throw new LabError('Expected a JSON request.')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new LabError('Expected a JSON object.')
  return value
}

// Preview events use the same measurement rule, but never enter either cohort.
function preview({arm, events}) {
  if (!['A', 'B', 'C', null].includes(arm) || !Array.isArray(events) || events.length > 100 ||
      events.some(row => !Array.isArray(row) || row.length > 4)) {
    throw new LabError('Unexpected preview trace.')
  }
  try {
    return replay(arm, events)
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) throw new LabError(error.message)
    throw error
  }
}

export async function startServer(lab, select) {
  const clients = new Set()
  const view = state => ({...state, canPrompt: Boolean(select)})
  const event = state => `data: ${JSON.stringify(view(state))}\n\n`
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' https:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'")
    if (req.headers.host !== host) return json(res, {error: 'Unexpected host.'}, 403)
    try {
      if (req.method === 'GET') {
        const file = assets.get(req.url)
        if (file) {
          let data = readFileSync(new URL(file, import.meta.url), 'utf8')
          if (file === 'index.html') {
            // Set the validated palette before first paint, even on a new port.
            const {theme, motion, warning} = lab.readAppearance()
            data = data.replace('{{theme}}', theme).replace('{{motion}}', String(motion)).replace('{{warning}}', warning ?? '')
          }
          res.writeHead(200, {'Content-Type': `${mime[file.split('.').at(-1)]}; charset=utf-8`})
          return res.end(data)
        }
        if (req.url.startsWith('/assets/')) {
          const image = picture(lab, req.url)
          if (!image) return json(res, {error: 'Unknown Chemist image.'}, 404)
          res.writeHead(200, {'Content-Type': image.type})
          return res.end(image.data)
        }
        if (req.url === '/state') return json(res, view(lab.read()))
        if (req.url === '/events') {
          res.writeHead(200, {'Content-Type': 'text/event-stream', Connection: 'keep-alive'})
          clients.add(res)
          res.once('close', () => clients.delete(res))
          res.write(event(lab.read()))
          return
        }
      }
      if (req.method === 'POST') {
        if (req.headers.origin !== `http://${host}` || req.headers['content-type'] !== 'application/json') {
          return json(res, {error: 'Make this decision in Chemist.'}, 403)
        }
        const input = await body(req)
        if (req.url === '/appearance') return json(res, lab.saveAppearance(input))
        if (req.url === '/apply') return json(res, view(lab.apply(input, 'Canvas')))
        if (req.url === '/review') return json(res, view(lab.review(input)))
        if (req.url === '/discussion') return json(res, view(lab.setDiscussion(input, 'Canvas')))
        if (req.url === '/participant') return json(res, lab.participant(input.number))
        if (req.url === '/preview') return json(res, preview(input))
        if (req.url === '/prompt') {
          const result = await lab.ask(input.revision, select)
          return json(res, {changed: result.changed, state: view(result.state)})
        }
      }
      json(res, {error: 'Unknown Chemist request.'}, 404)
    } catch (error) {
      if (error instanceof LabError) {
        return json(res, {error: error.message}, error.code === 'stale' ? 409 : 400)
      }
      console.error('Chemist request failed:', error.message)
      json(res, {error: 'Could not complete the request. Check the saved state before trying again.'}, 500)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const host = `127.0.0.1:${server.address().port}`
  const unsubscribe = lab.subscribe(state => {
    const data = event(state)
    for (const client of clients) client.write(data)
  })
  return {
    url: `http://${host}/`,
    async close() {
      unsubscribe()
      for (const client of clients) client.end()
      const closed = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closed
    },
  }
}
