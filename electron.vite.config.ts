import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    resolve: {
      alias: {
        '@gen3/contracts': resolve('packages/contracts/src'),
        '@gen3/gba-graphics/color': resolve('packages/gba-graphics/src/color.ts'),
        '@gen3/gba-graphics/import': resolve('packages/gba-graphics/src/import.ts'),
        '@gen3/gba-graphics/lz77': resolve('packages/gba-graphics/src/lz77.ts'),
        '@gen3/gba-graphics/region-import': resolve('packages/gba-graphics/src/region-import.ts'),
        '@gen3/gba-graphics/tiles': resolve('packages/gba-graphics/src/tiles.ts'),
        '@gen3/gba-graphics/png-decode': resolve('packages/gba-graphics/src/png-decode.ts'),
        '@gen3/gba-graphics': resolve('packages/gba-graphics/src'),
        '@gen3/expansion': resolve('packages/expansion/src'),
        '@gen3/operations': resolve('packages/operations/src'),
        '@gen3/rom-audio': resolve('packages/rom-audio/src'),
        '@gen3/rom-core': resolve('packages/rom-core/src'),
        '@gen3/rom-maps': resolve('packages/rom-maps/src'),
        '@gen3/rom-alloc': resolve('packages/rom-alloc/src'),
        '@gen3/rom-profiles': resolve('packages/rom-profiles/src'),
        '@gen3/rom-scripts': resolve('packages/rom-scripts/src'),
        '@gen3/rom-text': resolve('packages/rom-text/src'),
        '@gen3/rom-title': resolve('packages/rom-title/src'),
        '@gen3/rom-tables/profiles': resolve('packages/rom-tables/src/profiles'),
        '@gen3/rom-tables': resolve('packages/rom-tables/src')
      }
    }
  },
  preload: {
    resolve: {
      alias: {
        '@gen3/contracts': resolve('packages/contracts/src'),
        '@gen3/ipc-channels': resolve('packages/contracts/src/ipc-channels.ts')
      }
    }
  },
  renderer: {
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
        '@gen3/rom-audio': resolve('packages/rom-audio/src'),
        '@gen3/rom-core': resolve('packages/rom-core/src'),
        '@gen3/rom-maps': resolve('packages/rom-maps/src'),
        '@gen3/rom-profiles': resolve('packages/rom-profiles/src'),
        '@gen3/rom-scripts': resolve('packages/rom-scripts/src'),
        '@gen3/rom-text': resolve('packages/rom-text/src'),
        '@gen3/rom-title': resolve('packages/rom-title/src'),
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react()]
  }
})
