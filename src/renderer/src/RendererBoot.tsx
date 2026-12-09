import { Component, useEffect, type ErrorInfo, type ReactNode } from 'react'
import { RENDERER_BOOT_ATTRIBUTE, toError } from './renderer-boot-state'

interface RendererErrorBoundaryProps {
  readonly children: ReactNode
}

interface RendererErrorBoundaryState {
  readonly error: Error | null
  readonly componentStack: string
}

/**
 * Keeps a renderer failure visible.
 *
 * A production Electron window starts hidden, so an exception before the first
 * React commit otherwise looks exactly like an application that never opened.
 */
export class RendererErrorBoundary extends Component<
  RendererErrorBoundaryProps,
  RendererErrorBoundaryState
> {
  state: RendererErrorBoundaryState = { error: null, componentStack: '' }

  static getDerivedStateFromError(cause: unknown): Pick<RendererErrorBoundaryState, 'error'> {
    return { error: toError(cause) }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? '' })
    console.error('Gen III Studio renderer failed', error, info.componentStack)
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <RendererFailure
          componentStack={this.state.componentStack}
          error={this.state.error}
          source="React renderer"
        />
      )
    }
    return this.props.children
  }
}

/** Marks the document ready only after React committed the complete shell. */
export function RendererReadyMarker(): null {
  useEffect(() => {
    let secondFrame = 0
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        const root = document.getElementById('root')
        if (root?.querySelector('.studio-shell')) root.dataset[RENDERER_BOOT_ATTRIBUTE] = 'ready'
      })
    })

    return () => {
      window.cancelAnimationFrame(firstFrame)
      if (secondFrame) window.cancelAnimationFrame(secondFrame)
    }
  }, [])
  return null
}

export function RendererFailure({
  componentStack = '',
  error,
  source
}: {
  readonly componentStack?: string
  readonly error: Error
  readonly source: string
}): React.JSX.Element {
  useEffect(() => {
    const root = document.getElementById('root')
    if (root) root.dataset[RENDERER_BOOT_ATTRIBUTE] = 'fatal'
  }, [])

  const detail = [error.stack ?? error.message, componentStack].filter(Boolean).join('\n')
  return (
    <main className="renderer-failure" role="alert">
      <div className="renderer-failure__mark">!</div>
      <div>
        <p className="renderer-failure__eyebrow">{source}</p>
        <h1>Gen III Studio could not finish starting</h1>
        <p>
          Your ROM was not modified. Restart the application; if this happens again, include the
          diagnostic details below with the bug report.
        </p>
        <details>
          <summary>Diagnostic details</summary>
          <pre>{detail}</pre>
        </details>
      </div>
    </main>
  )
}

/** Only the production smoke harness asks the renderer to take this path. */
export function InjectedRendererFailure(): React.JSX.Element {
  throw new Error('Injected renderer startup failure')
}
