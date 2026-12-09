import { resolve } from 'node:path'
import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@gen3/contracts': resolve('packages/contracts/src'),
      '@gen3/editor-catalog': resolve('packages/editor-catalog/src'),
      '@gen3/editor-core': resolve('packages/editor-core/src'),
      '@gen3/gba-graphics/color': resolve('packages/gba-graphics/src/color.ts'),
      '@gen3/gba-graphics/import': resolve('packages/gba-graphics/src/import.ts'),
      '@gen3/gba-graphics/lz77': resolve('packages/gba-graphics/src/lz77.ts'),
      '@gen3/gba-graphics/region-import': resolve('packages/gba-graphics/src/region-import.ts'),
      '@gen3/gba-graphics/tiles': resolve('packages/gba-graphics/src/tiles.ts'),
      '@gen3/gba-graphics': resolve('packages/gba-graphics/src'),
      '@gen3/expansion': resolve('packages/expansion/src'),
      '@gen3/gba-graphics/png-decode': resolve('packages/gba-graphics/src/png-decode.ts'),
      '@gen3/operations': resolve('packages/operations/src'),
      '@gen3/rom-alloc': resolve('packages/rom-alloc/src'),
      '@gen3/rom-audio/voicegroup': resolve('packages/rom-audio/src/voicegroup.ts'),
      '@gen3/rom-audio/tone-data': resolve('packages/rom-audio/src/tone-data.ts'),
      '@gen3/rom-audio/sample': resolve('packages/rom-audio/src/sample.ts'),
      '@gen3/rom-audio/song': resolve('packages/rom-audio/src/song.ts'),
      '@gen3/rom-audio/track': resolve('packages/rom-audio/src/track.ts'),
      '@gen3/rom-audio': resolve('packages/rom-audio/src'),
      '@gen3/rom-core': resolve('packages/rom-core/src'),
      '@gen3/rom-maps': resolve('packages/rom-maps/src'),
      '@gen3/rom-profiles': resolve('packages/rom-profiles/src'),
      '@gen3/rom-scripts': resolve('packages/rom-scripts/src'),
      '@gen3/rom-text': resolve('packages/rom-text/src'),
      '@gen3/rom-title': resolve('packages/rom-title/src'),
      '@gen3/rom-tables/profiles': resolve('packages/rom-tables/src/profiles'),
      '@gen3/rom-tables': resolve('packages/rom-tables/src')
    }
  },
  test: {
    environment: 'node',
    // Renderer files ending in .test.ts are plain logic — view models and the
    // like. Components are not tested here; there is no DOM environment.
    include: ['packages/**/*.test.ts', 'src/main/**/*.test.ts', 'src/renderer/**/*.test.ts'],
    exclude: [
      ...configDefaults.exclude,
      ...(process.env['GEN3_EMERALD_ROM'] ? [] : ['**/*.rom.test.ts'])
    ],
    /**
     * Vitest's default is five seconds, which the ROM-backed tests outgrew.
     * Several of them decode every sprite or every map in a real 16 MB image,
     * and under parallel load they were timing out and passing on retry — so a
     * green run and a red run meant the same thing, which is worse than either.
     * These are not tests whose *duration* is the thing under test.
     *
     * Thirty was not enough once the `*.decomp.test.ts` files arrived. Those
     * parse a real project: 1,483 trainers out of a `.party` file, or an 11 MB
     * species directory, several times per assertion. Each takes eight to ten
     * seconds alone and comfortably passes; under the suite's concurrency they
     * crossed thirty and failed while passing individually — four separate
     * times, each of which I first mistook for a defect in the code under test.
     *
     * The individual fixes were worth making on their own terms (reading one
     * `.party` file instead of four is better code), but the limit was the
     * thing that kept being wrong.
     */
    testTimeout: 60_000,
    hookTimeout: 60_000
  }
})
