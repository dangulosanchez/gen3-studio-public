import { useEffect, useState } from 'react'
import { requireStudioApi } from '@renderer/studio-api'

/**
 * Every label a script in this project can name, read when an editor opens —
 * so a `goto` to a script another map declares is not called missing, and one
 * to a script nobody declares is. Null until it arrives, or on a bridge that
 * predates the channel, and then nothing is checked rather than everything
 * looking missing.
 */
export function useProjectScriptLabels(sessionId: string | null): ReadonlySet<string> | null {
  const [labels, setLabels] = useState<ReadonlySet<string> | null>(null)
  useEffect(() => {
    if (sessionId === null) return
    const api = requireStudioApi()
    if (typeof api.readProjectScriptLabelNames !== 'function') return
    let live = true
    api
      .readProjectScriptLabelNames(sessionId)
      .then((names) => {
        if (live) setLabels(new Set(names))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [sessionId])
  return labels
}
