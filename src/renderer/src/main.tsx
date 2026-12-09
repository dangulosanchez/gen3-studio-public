import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import {
  InjectedRendererFailure,
  RendererErrorBoundary,
  RendererFailure,
  RendererReadyMarker
} from './RendererBoot'
import { RENDERER_BOOT_ATTRIBUTE, toError } from './renderer-boot-state'

const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('The renderer root element is missing')

rootElement.dataset[RENDERER_BOOT_ATTRIBUTE] = 'starting'
const root = createRoot(rootElement)

const showStartupFailure = (cause: unknown, source: string): void => {
  // Once the shell is ready, a global event handler should not replace a user's
  // whole workspace. React render failures still go through the boundary.
  if (rootElement.dataset[RENDERER_BOOT_ATTRIBUTE] === 'ready') return
  root.render(<RendererFailure error={toError(cause)} source={source} />)
}

window.addEventListener('error', (event) => {
  showStartupFailure(event.error ?? event.message, 'Renderer startup')
})
window.addEventListener('unhandledrejection', (event) => {
  showStartupFailure(event.reason, 'Renderer startup promise')
})

const injectFailure = new URLSearchParams(window.location.search).get('studio-smoke-failure')

root.render(
  <StrictMode>
    <RendererErrorBoundary>
      {injectFailure === 'renderer' ? <InjectedRendererFailure /> : <App />}
      <RendererReadyMarker />
    </RendererErrorBoundary>
  </StrictMode>
)
