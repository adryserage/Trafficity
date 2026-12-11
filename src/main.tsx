import '@fontsource-variable/public-sans'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import { trackVisit } from './analytics'
import { startApp } from './state/actions'

startApp()
trackVisit()

if (import.meta.env.DEV) {
  // Development only: lets the browser console and automated checks read the live state.
  void Promise.all([import('./state/store'), import('./sim/client')]).then(([store, client]) => {
    Object.assign(window, { __trafficity: { useStore: store.useStore, simulationClient: client.simulationClient } })
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
