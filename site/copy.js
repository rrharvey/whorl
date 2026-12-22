// The copy button beside the install command.
const button = document.querySelector('[data-copy]')
const label = button.querySelector('span')

button.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(button.dataset.copy)
    label.textContent = 'Copied'
  } catch {
    // The browser refused, so say so. The command is still there to select.
    label.textContent = 'Copy failed'
  }
  setTimeout(() => {
    label.textContent = 'Copy'
  }, 2000)
})
