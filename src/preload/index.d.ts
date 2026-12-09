import type { StudioApi } from '@gen3/contracts'

declare global {
  interface Window {
    studio: StudioApi
  }
}
