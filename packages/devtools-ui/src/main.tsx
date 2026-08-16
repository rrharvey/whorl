import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import { render } from 'solid-js/web'
import { App } from './App.jsx'

const app = document.querySelector<HTMLDivElement>('#app')
if (app === null) throw new Error('missing #app root')

render(() => <App />, app)
