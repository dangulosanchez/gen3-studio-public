import type { ProjectTextMetricsView } from '@gen3/contracts'
import type { PoryFontConfig } from '@gen3/rom-text'
import { useEffect, useState } from 'react'
import { requireStudioApi } from '@renderer/studio-api'

export interface ProjectTextMetrics {
  readonly config: PoryFontConfig
  readonly source: ProjectTextMetricsView['source']
  readonly path: string | null
  readonly problem: string | null
}

/**
 * The numbers this project's build wraps text with, held per session so
 * every dialogue box on screen measures with one set and none of them waits.
 *
 * Asked again whenever an editor mounts: main answers from its own
 * mtime-keyed cache, so a font tweak shows up the next time a box opens,
 * while a box already open keeps measuring with what it started with rather
 * than shifting under the caret.
 */
const held = new Map<string, ProjectTextMetrics>()

function fromView(view: ProjectTextMetricsView): ProjectTextMetrics {
  return { config: view.config, source: view.source, path: view.path, problem: view.problem }
}

export function useProjectTextMetrics(sessionId: string | null): ProjectTextMetrics | null {
  const [metrics, setMetrics] = useState<ProjectTextMetrics | null>(
    sessionId === null ? null : (held.get(sessionId) ?? null)
  )

  useEffect(() => {
    if (sessionId === null) return
    let live = true
    const api = requireStudioApi()
    // A bridge older than this contract degrades to "not measured", honestly,
    // rather than as a runtime error.
    if (typeof api.readProjectTextMetrics !== 'function') return
    api
      .readProjectTextMetrics(sessionId)
      .then((view) => {
        const next = fromView(view)
        held.set(sessionId, next)
        if (live) setMetrics(next)
      })
      .catch(() => {
        // A ROM session: nothing here measures project text.
      })
    return () => {
      live = false
    }
  }, [sessionId])

  return metrics
}
