export {
  DuplicateMapProfileError,
  MapProfileRegistry,
  totalMapCount,
  type Gen3MapRoots,
  type MapGroupDefinition,
  type MapProfileDefinition,
  type RootTable
} from './map-profile'
export { EMERALD_US_MAP_PROFILE } from './emerald-us'
export { MAP_PROFILE_REGISTRY } from './profiles'
export {
  decodeMapHeader,
  encodeMapHeader,
  MAP_HEADER_SIZE,
  type MapHeader,
  MUS_NONE,
  MUS_SPLIT_BY_POSITION,
  MUS_SURF,
  MUS_VS_WILD,
  SPLIT_MUSIC_SONG_IDS,
  isPlayableMapMusic
} from './map-header'
export {
  decodeMapLayout,
  encodeMapLayout,
  layoutForMap,
  layoutPointerAt,
  MapLayoutError,
  prepareLayoutAssignment,
  MAP_LAYOUT_SIZE,
  mapCellCount,
  mapGridByteLength,
  readMapLayoutTable,
  type MapLayout,
  type MapLayoutTable
} from './map-layout'
export {
  expectedMapCount,
  MapIndex,
  mapKeyToString,
  readMapIndex,
  type MapDescriptor,
  type MapIndexIssue,
  type MapKey
} from './map-index'
export {
  COLLISION_MASK,
  decodeMapCell,
  ELEVATION_MASK,
  encodeMapCell,
  MapGrid,
  METATILE_ID_MASK,
  readGridAtOffset,
  readMapBorder,
  readMapGrid,
  type MapCell,
  type MapGridResult
} from './map-grid'
export { probeMapRoots, type MapRootProbe, type RootProbeIssue } from './map-roots'
export {
  prepareRegionSectionWrites,
  readRegionMapSections,
  RegionSectionWriteError,
  REGION_MAP_SECTION_SIZE,
  sectionNameForMap,
  type RegionMapSection,
  type RegionMapSectionTable
} from './region-map'
export {
  prepareRegionCellWrites,
  readRegionMap,
  RegionMapWriteError,
  sectionIdAt,
  type RegionMapGraphics,
  type RegionMapReadResult,
  type RegionMapSectionLayout
} from './region-map-graphics'
export {
  blocksRegionWrite,
  diffRegionMapDraft,
  draftFromRegionMap,
  RegionMapDraftError,
  validateRegionMapDraft,
  withDonorGraphics,
  withImportedGraphics,
  withShiftedTilemap,
  shiftTilemap,
  withRegionColor,
  withTilemapCell,
  type PlacementOptions,
  type RegionDraftLocation,
  type RegionMapDiagnostic,
  type RegionMapDraft,
  type RegionMapDraftDiff,
  type ShiftOptions,
  type StreamFit
} from './region-map-draft'
export { planSheetRetile, type SheetRetileMatch, type SheetRetilePlan } from './region-map-resheet'
export {
  formatMapGroupLabel,
  summarizeMaps,
  type MapGroupSummary,
  type MapSummary,
  type MapSummaryList
} from './map-summary'
export {
  BYTES_PER_TILE,
  decodeMetatileAttributes,
  encodeMetatileAttributes,
  decodeTileset,
  decodeTilemapEntry,
  encodeTileset,
  encodeTilemapEntry,
  METATILE_BEHAVIOR_MASK,
  METATILE_BYTES,
  METATILE_LAYER_TYPE_MASK,
  MetatileLayerType,
  PALETTE_BYTES,
  PALETTE_COLORS,
  PALETTES_PER_TILESET,
  readMetatile,
  readTilesetGraphics,
  TILE_ID_MASK,
  TILES_PER_METATILE,
  TILESET_SIZE,
  type Metatile,
  type MetatileAttributes,
  type Tileset,
  type TilesetGraphics,
  type TilemapEntry
} from './tileset'
export {
  composeMetatileRgba,
  METATILE_PIXELS,
  type MetatileCapacities,
  type TilesetPair,
  type TilesetPixelPair,
  type TilesetPixels
} from './metatile-image'
export {
  diffDraft,
  draftFromGraphics,
  TilesetDraftError,
  withAttributes,
  withColor,
  withEntry,
  withTilePixels,
  tilePixels,
  TILE_PIXEL_COUNT,
  type DraftDiff,
  type TilesetDraft
} from './tileset-draft'
export {
  analyseTilesetUsage,
  firstRunFor,
  freeRuns,
  type FreeRun,
  type TilesetUsage
} from './tileset-usage'
export {
  blocks,
  describeDraftLocation,
  validateTilesetDraft,
  type DiagnosticSeverity,
  type DraftLocation,
  type TilesetDiagnostic,
  type ValidationContext
} from './tileset-validate'
export {
  METATILE_BEHAVIOR_INVALID,
  METATILE_BEHAVIOR_NAMES,
  metatileBehaviorName
} from './metatile-behavior'
export { readTilesetPair, renderMapRgba, type MapImage } from './map-image'
export {
  ConnectionDirection,
  directionLabel,
  edgeDirectionLabel,
  type EdgeDirectionLabel,
  isEdgeConnection,
  MAP_CONNECTION_SIZE,
  MAP_CONNECTIONS_SIZE,
  readMapConnections,
  type MapConnection,
  type MapConnectionsResult
} from './connections'
export {
  BG_EVENT_SIZE,
  BgEventKind,
  COORD_EVENT_SIZE,
  MAP_EVENTS_SIZE,
  OBJECT_EVENT_SIZE,
  isDynamicWarp,
  readMapEvents,
  WARP_DESTINATION_NONE,
  WARP_EVENT_SIZE,
  type BgEvent,
  type CoordEvent,
  type HiddenItemBgEvent,
  type MapEventArrayKind,
  type MapEvents,
  type ObjectEventTemplate,
  type ScriptBgEvent,
  type SecretBaseBgEvent,
  type WarpEvent
} from './events'
export {
  animationFrameSpan,
  ANIM_CMD_SIZE,
  decodeAnimationSequence,
  MAX_ANIMATION_COMMANDS,
  MAX_ANIMATION_TABLE_ENTRIES,
  readAnimationTable,
  type ObjectAnimationCommand,
  type ObjectAnimationSequence
} from './object-animations'
export {
  isRuntimeGraphicsId,
  MAX_OBJECT_FRAME_COUNT,
  OBJECT_GRAPHICS_INFO_SIZE,
  RUNTIME_GRAPHICS_ID_BASE,
  readObjectGraphicsInventory,
  readObjectEventSprite,
  SPRITE_FRAME_IMAGE_SIZE,
  SPRITE_PALETTE_BYTES,
  SPRITE_PALETTE_ENTRY_SIZE,
  STANDARD_OBJECT_FRAME_COUNT,
  type ObjectEventSprite,
  type ObjectGraphicsFrame,
  type ObjectGraphicsInventory,
  type ObjectGraphicsInventoryEntry,
  type ObjectGraphicsInventoryIssue,
  type ObjectGraphicsPalette,
  type ObjectGraphicsRig
} from './object-graphics'
export {
  applyPaletteTokens,
  captureComponentSet,
  CharacterValidationError,
  composeCharacterRecipe,
  createComponentSet,
  createIndexedFrameSet,
  createStandardHumanStarterComponents,
  decomposeCharacterFrames,
  STANDARD_HUMAN_BODY_ARCHETYPE,
  STANDARD_HUMAN_FRAME_ROLES,
  STANDARD_HUMAN_RIG,
  STANDARD_HUMAN_STARTER_REGIONS,
  validateCharacterRecipe,
  validateComponentSet,
  validatePaletteTokens,
  validateRigDefinition,
  type CaptureComponentOptions,
  type CharacterBaseLayer,
  type CharacterRecipeV1,
  type CharacterValidationCode,
  type CharacterValidationIssue,
  type ComponentCompatibility,
  type ComponentFramePatch,
  type ComponentMaskFrame,
  type ComponentMaskSet,
  type ComponentSet,
  type DecomposeCharacterOptions,
  type IndexedCharacterFrame,
  type IndexedFrameSet,
  type PaletteTokenMap,
  type PaletteTokenWrite,
  type RigDefinition,
  type RigFrameDefinition,
  type RigFrameRole,
  type StandardHumanFrameRole,
  type StandardHumanStarterRegion
} from './overworld-character'
export {
  cellWriteBytes,
  MapWriteError,
  prepareCellWrites,
  prepareMapCellWrites,
  type CellGridTarget,
  type MapCellEdit,
  type PreparedCellWrite
} from './map-write'
export {
  encountersForMap,
  readWildEncounters,
  WILD_HEADER_SENTINEL,
  WILD_HEADER_SIZE,
  WILD_POKEMON_SIZE,
  type EncounterAreaKind,
  type WildEncounterArea,
  type WildEncounterSet,
  type WildEncounterTable,
  type WildPokemon
} from './encounters'
export {
  isConditionalScriptType,
  isKnownMapScriptType,
  MAP_SCRIPT_CONDITION_SIZE,
  MAP_SCRIPT_ENTRY_SIZE,
  mapScriptTypeLabel,
  MapScriptType,
  readMapScripts,
  type MapScriptCondition,
  type MapScriptEntry,
  type MapScriptTable
} from './map-scripts'
export {
  bgEventFields,
  COORD_EVENT_FIELDS,
  COORD_WEATHER_EVENT_FIELDS,
  OBJECT_EVENT_FIELDS,
  prepareEventWrites,
  WARP_EVENT_FIELDS,
  type EditableEvent,
  type EventFieldChange,
  type EventFieldDefinition
} from './event-write'
export { locateRoot } from './map-index'
export {
  appendScriptEntry,
  removeScriptEntry,
  scriptEntryExpectsConditions,
  scriptTableLength,
  EMPTY_SCRIPT_TABLE_SIZE,
  MAX_SCRIPT_ENTRIES,
  UNCONDITIONAL_SCRIPT_TYPES,
  type AppendedScriptTable,
  type ShrunkScriptTable
} from './map-script-table'
export {
  appendEventRecord,
  eventArrayShape,
  MAX_EVENTS_PER_ARRAY,
  removeEventRecord,
  type AppendedArray,
  type EventArrayKind,
  type EventArrayShape,
  type RemovedArray
} from './event-array'
export {
  isWarpRemovalSafe,
  warpRemovalImpact,
  warpsInto,
  type InboundWarp,
  type WarpRemovalImpact
} from './warp-references'
export {
  encodeField,
  prepareRecordWrites,
  type FieldChange,
  type FieldDefinition,
  type FieldEncoding,
  type PreparedWrite
} from './record-write'
export {
  ENCOUNTER_AREA_FIELDS,
  ENCOUNTER_SLOT_FIELDS,
  MAP_CONNECTION_FIELDS,
  MAP_HEADER_FIELDS
} from './map-fields'

export { measureLayoutTableExtent, type MeasuredExtent } from './table-extents'

export {
  readHealLocations,
  healLocationsOnMap,
  healLocationOffset,
  HEAL_LOCATION_SIZE,
  type HealLocation,
  type HealLocationTable
} from './heal-locations'

export {
  learnCollisions,
  tilesetOfMetatile,
  type CollisionEvidence,
  type CollisionKnowledge
} from './collision-knowledge'
export {
  auditMapPermissions,
  proposeMapCollision,
  DEFAULT_CONFIDENCE,
  type PermissionAudit,
  type PermissionFinding,
  type CollisionEdit,
  type CollisionProposal
} from './permission-audit'

export { listTilesets, type TilesetCatalog, type TilesetCatalogEntry } from './tileset-catalog'
export {
  analyseTilesetSwap,
  type TilesetSwapAnalysis,
  type TilesetSwapCandidate,
  type UnavailableMetatile
} from './tileset-swap'

export { measureGroupExtents, type GroupExtent, type MeasuredGroups } from './group-extents'
export * from './object-facing'
export {
  behaviorTag,
  blockFingerprint,
  colourHistogram,
  isWallPiece,
  learnTileSense,
  PLATEAU_TOPS,
  roleFromShares,
  tilesetFingerprint,
  type SenseGrid,
  type SenseMaterial,
  type SenseTile,
  type TileRole,
  type TileSense,
  type TileSenseInput
} from './tile-sense'
export {
  keptByArea,
  makeAutotiler,
  planMaterialPaint,
  type AutotileBlock,
  type AutotileSense,
  type Autotiler,
  type MaterialEdit
} from './autotile'
export {
  derivePieceSet,
  fixShape,
  labelHighSide,
  reshapeEdge,
  type PairCounts,
  type PieceSet,
  type ShapeKnowledge
} from './reshape'
export {
  PERMISSION_EVIDENCE_BAR,
  planPaintPermissions,
  walkableWalls,
  type PaintedPermissions,
  type PermissionEvidence
} from './paint-permissions'
export {
  derivePathKit,
  findPathKits,
  planPathPaint,
  walkable,
  type KitKind,
  type PathBlock,
  type PathKit
} from './path-kit'
export {
  anchorShift,
  describeBlockers,
  resizeBlockers,
  seamShift,
  NO_SHIFT,
  type EdgeSeam,
  type MapEdge,
  type PlacedOnMap,
  type ResizeAnchor,
  type ResizeShift,
  type ResizeSize
} from './resize-anchor'
export {
  ANY_SECONDARY,
  buildingNameFromInterior,
  doorwayIn,
  findBuildings,
  WARP_BEHAVIOR,
  fitsPair,
  type BuildingDoor,
  type BuildingGrid,
  type BuildingInstance,
  type BuildingTemplate
} from './buildings'
export {
  planBuildingPlacement,
  type PlacementOutcome,
  type PlacementPlan,
  type PlacementRequest,
  type PlacementSense,
  type PlacementTemplate
} from './building-place'
export { commonestWalkable, growGrid } from './grow-fill'
export {
  coastStyle,
  joinsSeen,
  learnCoast,
  planCliffPen,
  planCoast,
  planTidy,
  type TidyPlan,
  roughJoins,
  seaLines,
  sketchShores,
  planFillToSketch,
  type Coast,
  type CoastSide,
  type CoastStyle,
  type SketchFill
} from './coast'
export {
  clearCliffs,
  heightsVocabulary,
  inferHeights,
  learnHeights,
  planHeights,
  planStairs,
  settleHeights,
  settleSide,
  type HeightBlock,
  type HeightsAnswer,
  type HeightsAmbiguity,
  type HeightsInference,
  type HeightsPlan,
  type HeightsProblem,
  type HeightsSense,
  type HeightsVocabulary
} from './heights'
export {
  REACH_FOOT,
  REACH_MIN_AREA,
  REACH_MIN_SEALED,
  REACH_NONE,
  REACH_SURF,
  areasCutOff,
  findReach,
  isReported,
  type MapReach,
  type ReachArea,
  type ReachInput
} from './reach'
export * as paintSolver from './paint-solver'
