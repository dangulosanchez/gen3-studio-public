import { useEffect, useState } from 'react'
import { requireStudioApi } from '@renderer/studio-api'

/**
 * What this project's `charmap.txt` cannot spell, or null.
 *
 * The widths come from `font_config.json`, which gives a character it has
 * never heard of the default width and carries on; the build does not — the
 * assembler stops on a character the charmap has no byte for. So the charmap
 * is asked too, a beat after typing stops, through main (the renderer cannot
 * read the file, and a copy of vanilla's would be wrong for any hack that adds
 * a glyph).
 */
export function useCharmapProblem(sessionId: string | null, text: string): string | null {
  const [answer, setAnswer] = useState<{ text: string; problem: string | null } | null>(null)
  useEffect(() => {
    if (sessionId === null) return
    const api = requireStudioApi()
    let live = true
    const timer = setTimeout(() => {
      api
        .encodeProjectText({ sessionId, texts: [text] })
        .then(([encoded]) => {
          if (live) setAnswer({ text, problem: encoded?.problem ?? null })
        })
        .catch(() => {
          if (live) setAnswer({ text, problem: null })
        })
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [sessionId, text])
  // Held while the next answer is on its way, so the note does not blink.
  return answer?.problem ?? null
}
