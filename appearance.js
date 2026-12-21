const root = document.documentElement
const trigger = document.querySelector('#appearance')
const preferences = document.querySelector('#preferences')
const motion = document.querySelector('#motion')
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const wave = document.querySelector('#wave')
// Each pose and the pause before it. An idle wave reuses the greeting, but unlike a
// requested wave, activity cuts it short.
const gestures = [
  ['glance', 1800], ['bubble', 2600], ['hop', 2000], ['glance', 3200], ['wave', 3600], ['hop', 2400],
]
let animate = root.dataset.motion === 'true'
let inView = false
let greeted = false
let gesture = 0
let timer

// Schedule one beat at a time. Activity interrupts idle poses, never a requested wave.
function rest() {
  clearTimeout(timer)
  delete wave.dataset.idle
  if (!inView || document.hidden || !motion.checked || document.querySelector('dialog[open], :popover-open')) {
    wave.classList.remove('waving')
    return
  }
  if (!greeted) {
    greeted = true
    wave.classList.add('waving')
  }
  if (wave.classList.contains('waving')) return
  const [pose, delay] = gestures[gesture]
  timer = setTimeout(() => {
    if (document.querySelector('input:focus, textarea:focus')) return
    wave.dataset.idle = pose
    gesture = (gesture + 1) % gestures.length
  }, delay)
}

function replay() {
  // Flush styles so a requested wave restarts instead of finishing an idle one.
  delete wave.dataset.idle
  void wave.offsetWidth
  wave.classList.add('waving')
  rest()
}

function showPreferences() {
  const theme = root.dataset.appearance
  const radio = preferences.querySelector(`[value="${theme}"]`)
  radio.checked = true
  const name = radio.labels[0].textContent.trim()
  trigger.querySelector('use').setAttribute('href', `#theme-${theme}`)
  trigger.querySelector('span').textContent = name
  trigger.title = `Appearance: ${name}`
  trigger.setAttribute('aria-label', trigger.title)
  if (reduced.matches && document.activeElement === motion) radio.focus()
  motion.disabled = reduced.matches
  motion.checked = animate && !reduced.matches
  root.dataset.motion = String(motion.checked)
  document.querySelector('#reduced').hidden = !reduced.matches
  rest()
}

export function setupAppearance(request) {
  showPreferences()
  reduced.addEventListener('change', showPreferences)
  // Apply arrow-key changes immediately, but save them in order.
  let pending = Promise.resolve()
  preferences.onchange = event => {
    if (event.target === motion) animate = motion.checked
    else root.dataset.appearance = event.target.value
    showPreferences()
    const value = {theme: root.dataset.appearance, motion: animate}
    const error = document.querySelector('#appearance-error')
    pending = pending.then(() => request('/appearance', value)).then(
      () => { error.textContent = '' },
      () => { error.textContent = 'Could not save appearance. Choose a setting to try again.' },
    )
  }
  preferences.ontoggle = () => {
    if (preferences.matches(':popover-open')) preferences.querySelector('input:checked').focus()
  }
  document.addEventListener('focusin', event => {
    if (preferences.matches(':popover-open') && event.target !== trigger && !preferences.contains(event.target)) {
      preferences.hidePopover()
    }
  })

  wave.onclick = replay
  wave.onanimationend = event => {
    if (!event.target.matches('img')) return
    wave.classList.remove('waving')
    rest()
  }
  // NanoKid has no box while the narrow layout hides him, so this also pauses his poses there.
  new IntersectionObserver(([entry]) => {
    inView = entry.intersectionRatio >= 0.8
    rest()
  }, {threshold: 0.8}).observe(document.querySelector('#character'))
  for (const event of ['visibilitychange', 'toggle', 'scroll', 'keydown', 'pointerdown', 'focusout']) {
    document.addEventListener(event, rest, {capture: true, passive: true})
  }
}
