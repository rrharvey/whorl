// Plays the recorded run at the top of the page, one picture at a time. Without
// this script, or when the reader's system asks for less motion, the page shows
// the finished run.
const replay = document.querySelector('.replay')
const frames = [...replay.querySelectorAll('picture')]
const button = document.querySelector('#replay-button')
const lessMotion = matchMedia('(prefers-reduced-motion: reduce)')

const STEP_MS = 2200
const LAST_STEP_MS = 5000

let current = frames.length - 1
let timer

function show(index) {
  frames[current].classList.remove('shown')
  current = index
  frames[current].classList.add('shown')
}

function next() {
  timer = setTimeout(
    () => {
      show((current + 1) % frames.length)
      next()
    },
    current === frames.length - 1 ? LAST_STEP_MS : STEP_MS,
  )
}

function play() {
  button.textContent = 'Pause'
  show(0)
  next()
}

function stop() {
  clearTimeout(timer)
  timer = undefined
  button.textContent = 'Play'
}

button.addEventListener('click', () => (timer === undefined ? play() : stop()))
lessMotion.addEventListener('change', () => {
  if (!lessMotion.matches || timer === undefined) return
  stop()
  show(frames.length - 1)
})

button.hidden = false
if (lessMotion.matches) stop()
else play()
