import {
  EMERALD_US_TITLE_SCREEN_PROFILE,
  type TitleScreenDraft,
  type TitleScreenLayerVisibility
} from '@gen3/rom-title'
import type { TitleScreenAssetId } from '@gen3/contracts'
import { colorsFromBytes, type MaterializedTitleScreen } from './title-screen-model'

type RendererLayerVisibility = Readonly<Record<TitleScreenAssetId, boolean>>

/** Adapts renderer wire ids to the ROM-domain compositor's normalized ids. */
export function titleDraftForPreview(screen: MaterializedTitleScreen): TitleScreenDraft | null {
  const pokemonLogo = screen.assets.get('pokemon-logo')
  const rayquaza = screen.assets.get('rayquaza')
  const clouds = screen.assets.get('clouds')
  const emeraldVersion = screen.assets.get('emerald-version')
  const pressStartCopyright = screen.assets.get('press-start')
  const shine = screen.assets.get('logo-shine')
  const combined = screen.palettes.get('backgrounds')
  const version = screen.palettes.get('version')
  const prompt = screen.palettes.get('prompt')
  if (
    !pokemonLogo?.tilemap ||
    !rayquaza?.tilemap ||
    !clouds?.tilemap ||
    !emeraldVersion ||
    !pressStartCopyright ||
    !shine ||
    !combined ||
    !version ||
    !prompt
  ) {
    return null
  }

  return {
    profile: EMERALD_US_TITLE_SCREEN_PROFILE,
    assets: {
      pokemonLogo: pokemonLogo.tiles,
      rayquaza: rayquaza.tiles,
      clouds: clouds.tiles,
      emeraldVersion: emeraldVersion.tiles,
      pressStartCopyright: pressStartCopyright.tiles,
      shine: shine.tiles
    },
    tilemaps: {
      pokemonLogo: pokemonLogo.tilemap,
      rayquaza: rayquaza.tilemap,
      clouds: clouds.tilemap
    },
    palettes: {
      combined: colorsFromBytes(combined.colors),
      version: colorsFromBytes(version.colors),
      prompt: colorsFromBytes(prompt.colors)
    }
  }
}

export function titleLayerOverrides(
  visibility: RendererLayerVisibility,
  timed: TitleScreenLayerVisibility
): TitleScreenLayerVisibility {
  return {
    rayquaza: timed.rayquaza && visibility.rayquaza,
    clouds: timed.clouds && visibility.clouds,
    pokemonLogo: timed.pokemonLogo && visibility['pokemon-logo'],
    emeraldVersion: timed.emeraldVersion && visibility['emerald-version'],
    prompt: timed.prompt && visibility['press-start'],
    copyright: timed.copyright && visibility['press-start'],
    shine: timed.shine && visibility['logo-shine']
  }
}
