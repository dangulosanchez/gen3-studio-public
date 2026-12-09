import type { TitleScreenAssetId } from '@gen3/contracts'
import { composeTitleScreen, titleScreenTimelineStateAt } from '@gen3/rom-title'
import { useEffect, useMemo, useRef } from 'react'
import { titleDraftForPreview, titleLayerOverrides } from './title-screen-domain'
import type { MaterializedTitleScreen } from './title-screen-model'

export type TitleLayerVisibility = Readonly<Record<TitleScreenAssetId, boolean>>

interface TitleScreenPreviewProps {
  readonly screen: MaterializedTitleScreen
  readonly frame: number
  readonly zoom: number
  readonly visibility: TitleLayerVisibility
}

/** Hardware-faithful 240×160 output from the shared title-screen compositor. */
export function TitleScreenPreview({
  screen,
  frame,
  zoom,
  visibility
}: TitleScreenPreviewProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const draft = useMemo(() => titleDraftForPreview(screen), [screen])
  const state = titleScreenTimelineStateAt(frame)

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context || !draft) return
    const composed = composeTitleScreen(draft, {
      state,
      layers: titleLayerOverrides(visibility, state.layers)
    })
    context.putImageData(
      new ImageData(new Uint8ClampedArray(composed.rgba), composed.width, composed.height),
      0,
      0
    )
  }, [draft, state, visibility])

  return (
    <div className="title-preview-frame" aria-label="Title screen composite preview">
      <canvas
        ref={canvasRef}
        className="title-preview-canvas"
        width={240}
        height={160}
        style={{ width: 240 * zoom, height: 160 * zoom }}
      />
      <span className="title-preview-size">240 × 160 · frame {state.frame}</span>
    </div>
  )
}
