import { CREATOR_FRAME_COUNT, CREATOR_FRAME_HEIGHT, CREATOR_FRAME_WIDTH } from './creator-model'

export type WardrobeCategory = 'head' | 'top' | 'bottom'
export type WardrobeBodyClass = 'compact' | 'standard' | 'broad'

export interface WardrobeDonor {
  readonly graphicsId: number
  readonly label: string
  readonly paletteTag: number
  readonly frames: readonly (readonly number[])[]
}

export interface WardrobeCategoryDefinition {
  readonly id: WardrobeCategory
  readonly label: string
  readonly shortLabel: string
  readonly detail: string
  readonly zoneId: 'upper' | 'middle' | 'lower'
  readonly fromY: number
  readonly toY: number
}

export const WARDROBE_CATEGORIES: readonly WardrobeCategoryDefinition[] = [
  {
    id: 'head',
    label: 'Hair, hats & head silhouette',
    shortLabel: 'Head & hair',
    detail: 'Complete upper pose art, including the face and shoulders needed to avoid holes.',
    zoneId: 'upper',
    fromY: 0,
    toY: 22
  },
  {
    id: 'top',
    label: 'Tops, coats & waist',
    shortLabel: 'Top',
    detail: 'The torso/waist band across every facing and walk step.',
    zoneId: 'middle',
    fromY: 22,
    toY: 27
  },
  {
    id: 'bottom',
    label: 'Bottoms, hems & shoes',
    shortLabel: 'Bottom',
    detail: 'Leg, skirt-hem and foot pixels with the original walk phases.',
    zoneId: 'lower',
    fromY: 27,
    toY: 32
  }
] as const

export interface WardrobeEntryMetrics {
  readonly opaquePixels: number
  readonly maximumWidth: number
  readonly averageCenterX: number
  readonly lowestOpaqueY: number
  readonly bodyClass: WardrobeBodyClass
}

export interface WardrobeEntry {
  readonly id: string
  readonly category: WardrobeCategory
  readonly zoneId: 'upper' | 'middle' | 'lower'
  readonly donorGraphicsId: number
  readonly donorLabel: string
  readonly label: string
  readonly paletteTag: number
  readonly tags: readonly string[]
  readonly featured: boolean
  readonly metrics: WardrobeEntryMetrics
  readonly frames: readonly (readonly number[])[]
}

export type WardrobeCompatibilitySeverity = 'info' | 'warning'

export interface WardrobeCompatibilityNote {
  readonly severity: WardrobeCompatibilitySeverity
  readonly message: string
}

const FEATURED_LABELS = [
  /twin/iu,
  /ninja/iu,
  /rich/iu,
  /hex maniac/iu,
  /camper|picnicker/iu,
  /scientist|nurse|cook|sailor|fisherman/iu,
  /aqua|magma/iu,
  /roxanne|brawly|wattson|flannery|winona|wallace|steven|wally/iu,
  /red|leaf/iu
]

export function createWardrobeCatalog(donors: readonly WardrobeDonor[]): WardrobeEntry[] {
  const result: WardrobeEntry[] = []
  for (const donor of donors) {
    assertDonor(donor)
    for (const category of WARDROBE_CATEGORIES) {
      result.push({
        id: `${category.id}.${donor.graphicsId}`,
        category: category.id,
        zoneId: category.zoneId,
        donorGraphicsId: donor.graphicsId,
        donorLabel: donor.label,
        label: `${donor.label} · ${category.shortLabel}`,
        paletteTag: donor.paletteTag,
        tags: tagsFor(donor.label),
        featured: FEATURED_LABELS.some((pattern) => pattern.test(donor.label)),
        metrics: metricsFor(donor.frames, category),
        frames: donor.frames.map((frame) => [...frame])
      })
    }
  }
  return result.sort(
    (left, right) =>
      Number(right.featured) - Number(left.featured) ||
      left.donorLabel.localeCompare(right.donorLabel) ||
      left.category.localeCompare(right.category)
  )
}

export function filterWardrobe(
  entries: readonly WardrobeEntry[],
  options: {
    readonly category: WardrobeCategory
    readonly search: string
    readonly featuredOnly?: boolean
    readonly bodyClass?: WardrobeBodyClass | 'all'
  }
): WardrobeEntry[] {
  const needle = normalize(options.search)
  return entries.filter((entry) => {
    if (entry.category !== options.category) return false
    // A search means "search the compatible cast", not merely the current
    // featured/width slice. This prevents a valid donor such as Wally from
    // appearing absent because a shelf filter happened to be enabled.
    if (!needle && options.featuredOnly && !entry.featured) return false
    if (
      !needle &&
      options.bodyClass &&
      options.bodyClass !== 'all' &&
      entry.metrics.bodyClass !== options.bodyClass
    ) {
      return false
    }
    if (!needle) return true
    return normalize(
      `${entry.donorLabel} ${entry.tags.join(' ')} ${entry.donorGraphicsId}`
    ).includes(needle)
  })
}

export function wardrobeMatchReason(entry: WardrobeEntry, search: string): string | null {
  const needle = normalize(search)
  if (!needle) return null
  if (normalize(entry.donorLabel).includes(needle)) return `Name matches “${search.trim()}”`
  if (String(entry.donorGraphicsId).includes(needle.replace(/^0x/u, ''))) {
    return `Graphics ID #${entry.donorGraphicsId}`
  }
  const tag = entry.tags.find((candidate) => normalize(candidate).includes(needle))
  return tag ? `Style: ${tag}` : 'Compatible match'
}

export function wardrobePreviewPixels(entry: WardrobeEntry, frameIndex: number): number[] {
  const frame = entry.frames[frameIndex]
  if (!frame) throw new RangeError(`Wardrobe frame ${frameIndex} is outside 0-8`)
  const category = categoryById(entry.category)
  const preview = new Array<number>(CREATOR_FRAME_WIDTH * CREATOR_FRAME_HEIGHT).fill(0)
  for (let y = category.fromY; y < category.toY; y += 1) {
    const start = y * CREATOR_FRAME_WIDTH
    for (let x = 0; x < CREATOR_FRAME_WIDTH; x += 1) preview[start + x] = frame[start + x]
  }
  return preview
}

/** Complete component layers: -1 owns nothing, while donor index 0 clears explicitly. */
export function wardrobeComponentLayers(entry: WardrobeEntry): number[][] {
  const category = categoryById(entry.category)
  return entry.frames.map((frame) => {
    const layer = new Array<number>(CREATOR_FRAME_WIDTH * CREATOR_FRAME_HEIGHT).fill(-1)
    for (let y = category.fromY; y < category.toY; y += 1) {
      const start = y * CREATOR_FRAME_WIDTH
      for (let x = 0; x < CREATOR_FRAME_WIDTH; x += 1) layer[start + x] = frame[start + x]
    }
    return layer
  })
}

export function wardrobeCompatibility(
  selected: WardrobeEntry,
  target: WardrobeEntry,
  targetPaletteTag: number
): WardrobeCompatibilityNote[] {
  const notes: WardrobeCompatibilityNote[] = []
  const widthDelta = Math.abs(selected.metrics.maximumWidth - target.metrics.maximumWidth)
  if (selected.metrics.bodyClass !== target.metrics.bodyClass || widthDelta >= 4) {
    notes.push({
      severity: 'warning',
      message: `${selected.metrics.bodyClass} donor band width differs from the target’s ${target.metrics.bodyClass} band; inspect the two horizontal seams.`
    })
  }
  if (Math.abs(selected.metrics.averageCenterX - target.metrics.averageCenterX) > 0.75) {
    notes.push({
      severity: 'warning',
      message: 'This part’s average center shifts by more than three quarters of a pixel.'
    })
  }
  if (selected.paletteTag !== targetPaletteTag) {
    notes.push({
      severity: 'info',
      message: `Donor palette 0x${selected.paletteTag.toString(16).toUpperCase()} differs from the selected target palette; preview semantic remapping or keep raw indices.`
    })
  }
  if (selected.category === 'bottom' && selected.metrics.lowestOpaqueY < CREATOR_FRAME_HEIGHT - 1) {
    notes.push({
      severity: 'warning',
      message:
        'None of the donor poses reaches the bottom row in this band; verify the foot anchor while walking.'
    })
  }
  return notes
}

export function currentWardrobeEntry(
  catalog: readonly WardrobeEntry[],
  category: WardrobeCategory,
  graphicsId: number
): WardrobeEntry | null {
  return (
    catalog.find((entry) => entry.category === category && entry.donorGraphicsId === graphicsId) ??
    null
  )
}

function metricsFor(
  frames: readonly (readonly number[])[],
  category: WardrobeCategoryDefinition
): WardrobeEntryMetrics {
  let opaquePixels = 0
  let maximumWidth = 0
  let centerTotal = 0
  let centerRows = 0
  let lowestOpaqueY = -1

  for (const frame of frames) {
    for (let y = category.fromY; y < category.toY; y += 1) {
      let left = CREATOR_FRAME_WIDTH
      let right = -1
      for (let x = 0; x < CREATOR_FRAME_WIDTH; x += 1) {
        if (frame[y * CREATOR_FRAME_WIDTH + x] === 0) continue
        opaquePixels += 1
        left = Math.min(left, x)
        right = Math.max(right, x)
        lowestOpaqueY = Math.max(lowestOpaqueY, y)
      }
      if (right >= left) {
        maximumWidth = Math.max(maximumWidth, right - left + 1)
        centerTotal += (left + right) / 2
        centerRows += 1
      }
    }
  }

  const averageWidth = opaquePixels / Math.max(1, centerRows)
  const bodyClass: WardrobeBodyClass =
    averageWidth <= 6.25 ? 'compact' : averageWidth >= 10.25 ? 'broad' : 'standard'
  return {
    opaquePixels,
    maximumWidth,
    averageCenterX: centerRows === 0 ? 7.5 : centerTotal / centerRows,
    lowestOpaqueY,
    bodyClass
  }
}

function tagsFor(label: string): string[] {
  const tags = new Set<string>()
  const normalized = normalize(label)
  if (/little|twin|boy|girl|kid|tuber|youngster|ninja/u.test(normalized)) tags.add('youth')
  if (/old|expert|gentleman/u.test(normalized)) tags.add('elder')
  if (/fat|plump|pokefan/u.test(normalized)) tags.add('broad')
  if (/aqua|magma/u.test(normalized)) tags.add('villain uniform')
  if (/scientist|nurse|cook|sailor|fisherman|reporter|employee/u.test(normalized)) {
    tags.add('profession uniform')
  }
  if (/swimmer|triathlete|black belt|hiker/u.test(normalized)) tags.add('athletic')
  if (/roxanne|brawly|wattson|flannery|norman|winona|liza|tate|wallace|steven/u.test(normalized)) {
    tags.add('leader')
  }
  if (/brendan|may|red|leaf|wally/u.test(normalized)) tags.add('player style')
  if (/woman|girl|female|\bf\b/u.test(normalized)) tags.add('feminine source label')
  if (/man|boy|male|\bm\b/u.test(normalized)) tags.add('masculine source label')
  return [...tags]
}

function categoryById(id: WardrobeCategory): WardrobeCategoryDefinition {
  const category = WARDROBE_CATEGORIES.find((candidate) => candidate.id === id)
  if (!category) throw new Error(`Unknown wardrobe category ${id}`)
  return category
}

function assertDonor(donor: WardrobeDonor): void {
  if (donor.frames.length !== CREATOR_FRAME_COUNT) {
    throw new RangeError(`${donor.label} has ${donor.frames.length} frames; expected 9`)
  }
  for (const [frameIndex, frame] of donor.frames.entries()) {
    if (frame.length !== CREATOR_FRAME_WIDTH * CREATOR_FRAME_HEIGHT) {
      throw new RangeError(`${donor.label} frame ${frameIndex} is not 16x32`)
    }
    for (const value of frame) {
      if (!Number.isInteger(value) || value < 0 || value > 15) {
        throw new RangeError(`${donor.label} contains an invalid 4bpp index`)
      }
    }
  }
}

function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim()
}
