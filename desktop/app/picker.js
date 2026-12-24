/* global document, window */
const picker = window.capturePicker
const status = document.querySelector('#status')
const list = document.querySelector('#sources')
const audio = document.querySelector('#audio')

document.querySelector('#cancel').addEventListener('click', () => picker.cancel())
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') picker.cancel()
})

void picker.list().then(({ sources, systemAudio }) => {
  document.querySelector('#audio-option').hidden = !systemAudio
  status.hidden = true
  sources.forEach(({ name, thumbnail }, index) => {
    const button = document.createElement('button')
    button.type = 'button'
    if (thumbnail) {
      const image = document.createElement('img')
      image.src = thumbnail
      image.alt = ''
      button.append(image)
    }
    const label = document.createElement('span')
    label.textContent = name
    button.append(label)
    button.addEventListener('click', () => picker.choose(index, audio.checked))
    list.append(button)
  })
  list.querySelector('button')?.focus()
}).catch(() => {
  status.textContent = 'Could not list screens or windows.'
})
