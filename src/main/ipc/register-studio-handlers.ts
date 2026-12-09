import { guardedWriteFile as writeFile } from '../project-build/coordination'
import {
  registerBuildWindow,
  registerProjectBuildHandlers,
  closeBuildWindow,
  playProjectFromHere,
  playRomFromHere
} from '../project-build/electron-builds'
import { cellRefusal, playtestRom } from '../project-build/play-from-here'
import { projectMusicDraft, configureMusicDraftRecovery } from '../rom/project-music-draft'
import {
  encodeProjectTexts,
  previewProjectEventMessage,
  readProjectEventMessages
} from '../rom/expansion-event-message'
import { readProjectScriptView } from '../rom/expansion-script-view'
import { inspectProjectMapProblems } from '../rom/expansion-map-problems'
import { scoreOf, searchCatalogues, searchEverythingInProject } from '../rom/search-everything'
import { commitProjectChanges, readProjectGit } from '../rom/project-git'
import {
  projectMusicAudioContext,
  projectSongAudio,
  projectSongEditPlan,
  createProjectSong,
  importProjectMidi,
  projectSongTimeline,
  projectSongBundle,
  projectSongLevels,
  projectSongVoices,
  projectVoicePalette,
  projectVoicePreview
} from '../rom/project-music'
import { buildScratchSongChangeSet } from '../rom/scratch-song-change-set'
import { songWriteAuthorization } from '../rom/song-write-authorization'
import { drumMap } from '../rom/drum-map'
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { is } from '@electron-toolkit/utils'
import {
  decodeTiled4bppIndices,
  decompressGbaLz77,
  encodeIndexed4bppPngDataUrl,
  encodeRgbaPngDataUrl
} from '@gen3/gba-graphics'
import {
  changeSetPreviewSchema,
  closeGuardStateSchema,
  cutsceneDocumentSchema,
  cutsceneExportFileSchema,
  cutsceneExportRequestSchema,
  cutsceneInstallRequestSchema,
  cutsceneOpenResultSchema,
  cutsceneScriptPreviewSchema,
  historyStateSchema,
  mapExportFileSchema,
  mapExportRequestSchema,
  type MapExportFileResult,
  type MapExportRequest,
  mapThumbnailRequestSchema,
  mapThumbnailSchema,
  type MapThumbnail,
  type CutsceneExportFileResult,
  type CutsceneOpenResult,
  type CutsceneScriptPreview,
  type ScriptView,
  type ScriptNameSprites,
  type ScriptNameTables,
  type ScriptBlockCommandsView,
  type ScriptBlockRecompilePreview,
  type ScriptCreatePreview,
  type DialogueCreatePreview,
  type ScriptPointerRetargetPreview,
  scriptCommandSpecSchema,
  scriptBlockSpecSchema,
  scriptBlockRecompilePreviewSchema,
  projectScriptEntrySchema,
  type ProjectScriptEntry,
  scriptCreatePreviewSchema,
  dialogueCreatePreviewSchema,
  scriptPointerRetargetPreviewSchema,
  layoutAssignmentRequestSchema,
  mapTilesetChangeRequestSchema,
  authoredRecipeApplyRequestSchema,
  mapCreateRequestSchema,
  bgEventKindRequestSchema,
  connectionOffsetRequestSchema,
  mapKeyRequestSchema,
  setAllocationFloorRequestSchema,
  eventRecipeApplyRequestSchema,
  eventRecipeListRequestSchema,
  tilesetCatalogRequestSchema,
  regionCellEditRequestSchema,
  regionMapImportRequestSchema,
  regionMapEditRequestSchema,
  regionMapImportResultSchema,
  regionMapRomImportResultSchema,
  regionMapExportFileSchema,
  regionSectionEditRequestSchema,
  regionSectionRenameRequestSchema,
  savePrefabRequestSchema,
  healLocationEditRequestSchema,
  tilesetCapacityRequestSchema,
  mapTileSenseRequestSchema,
  mapTileSenseSchema,
  mapRoughJoinsSchema,
  paintSolverMapsSchema,
  mapReachReportSchema,
  mapReachRequestSchema,
  mapHeightsRequestSchema,
  mapHeightsSchema,
  mapHeightsGestureRequestSchema,
  mapHeightsGestureSchema,
  mapHeightsSettleRequestSchema,
  tilesetCapacitySchema,
  tilesetImportRequestSchema,
  type TilesetCapacity,
  type MapTileSense,
  type MapRoughJoins,
  type PaintSolverMaps,
  type MapReachReport,
  type MapHeights,
  type MapHeightsGesture,
  type TilesetImportRequest,
  type LayoutAssignmentRequest,
  mapLayoutResizeRequestSchema,
  mapEventAddRequestSchema,
  mapEventRemoveRequestSchema,
  eventScriptEditRequestSchema,
  mapScriptAddRequestSchema,
  mapScriptRemoveRequestSchema,
  mapConnectionAddRequestSchema,
  objectSpriteRequestSchema,
  objectSpriteGalleryRequestSchema,
  mapConnectionRemoveRequestSchema,
  mapWarpRemoveRequestSchema,
  mapLayoutDetachRequestSchema,
  encounterAreaAddRequestSchema,
  encounterAreaRemoveRequestSchema,
  encounterEntryAddRequestSchema,
  tilesetEditRequestSchema,
  tilesetEditResultSchema,
  type HistoryState,
  type TilesetEditRequest,
  type TilesetEditResult,
  editorAvailabilitySchema,
  editorEntitySchema,
  entityPageSchema,
  IPC_CHANNELS,
  romInspectionSchema,
  eventEditRequestSchema,
  eventMovesRequestSchema,
  eventRemovalsRequestSchema,
  mapListSchema,
  mapProblemsReportSchema,
  overworldAtlasSchema,
  overworldCharacterExportFileSchema,
  overworldCharacterExportRequestSchema,
  overworldCharacterRecipeOpenSchema,
  overworldFrameGrowthRequestSchema,
  overworldCharacterCreateRequestSchema,
  overworldSpriteEditRequestSchema,
  mapRecordEditRequestSchema,
  mapPaintRequestSchema,
  mapRenderSchema,
  regionMapSchema,
  titleScreenEditRequestSchema,
  titleScreenEditResultSchema,
  titleScreenSchema,
  titleSceneExportRequestSchema,
  titleSceneExportFileSchema,
  titleAssetExportRequestSchema,
  titleAssetExportFileSchema,
  songAudioSchema,
  romSummarySchema,
  updateEntityCommandSchema,
  type ChangeSetPreview,
  type ConnectionPairPreview,
  type ConnectionRemovePreview,
  type WarpRemovePreview,
  type RegionSectionRenamePreview,
  type MapPrefab,
  type HealLocationSummary,
  type HealLocationEditPreview,
  type PermissionAuditView,
  type LayoutDetachPreview,
  type MapTilesetChangePreview,
  type AllocationFloorView,
  type AuthoredRecipeList,
  type BgEventKindChoice,
  type ConnectionOffsetPreview,
  type BgEventKindPreview,
  type MapCreatePreview,
  type MapRemovalReportPayload,
  type MapRemovePreview,
  type MapGroupList,
  type AuthoredRecipePreview,
  type EventRecipeList,
  type EventRecipePreview,
  type TilesetCatalogEntry,
  type TilesetCatalogResult,
  type EditorAvailability,
  type EditorEntityResult,
  type EntityPageResult,
  type RomInspection,
  type MapList,
  type MapProblemsReport,
  type OverworldAtlas,
  type OverworldCharacterExportFileResult,
  type OverworldCharacterExportRequest,
  type OverworldCharacterRecipeOpenResult,
  type OverworldSpriteEditRequest,
  type ConnectedMapPayload,
  type EventEditRequest,
  type EventMovesRequest,
  type MapRecordEditRequest,
  type MapRecordTarget,
  type EncounterAreaSummary,
  type MapEventSummary,
  type MapPaintRequest,
  type MapRender,
  type ObjectSpritePayload,
  type RegionMapPayload,
  type RegionMapImportRequest,
  type RegionMapEditRequest,
  type RegionMapImportResult,
  type RegionMapRomImportResult,
  type RegionMapExportFileResult,
  type TitleScreenAssetId as WireTitleScreenAssetId,
  type TitleScreenEditRequest,
  type TitleScreenEditResult,
  type TitleScreenPaletteId as WireTitleScreenPaletteId,
  type TitleScreenPayload,
  type TitleScreenSceneId,
  type TitleSceneExportFileResult,
  type TitleSceneExportRequest,
  type TitleAssetExportFileResult,
  type TitleAssetExportRequest,
  type TilesetPayload,
  type ProjectSummary,
  type MapImportPlanView,
  type MapImportResult,
  type MigrationSource,
  type ProjectCheckView,
  type ProjectDataTablesView,
  type ProjectEncountersView,
  type ProjectTrainerEditPreview,
  projectTrainerEditRequestSchema,
  projectEncounterEditRequestSchema,
  projectDataTableEditRequestSchema,
  projectHealLocationEditRequestSchema,
  engineConfigEditRequestSchema,
  type EngineConfigView,
  dynamicWeatherPoolsEditSchema,
  type MapWeatherView,
  projectEventMessageEditSchema,
  projectScriptViewRequestSchema,
  searchEverythingRequestSchema,
  projectGitCommitRequestSchema,
  projectEventMessagesRequestSchema,
  projectTextEncodeRequestSchema,
  projectScriptAssignRequestSchema,
  projectScriptCheckRequestSchema,
  projectScriptConvertRequestSchema,
  projectScriptImportRequestSchema,
  projectScriptWriteRequestSchema,
  projectScriptUsesRequestSchema,
  projectScriptSearchRequestSchema,
  projectFlyDestinationEditRequestSchema,
  projectTrainerClassEditRequestSchema,
  projectNewGameEditRequestSchema,
  projectSpeciesGraphicsEditRequestSchema,
  projectSpeciesGraphicsRequestSchema,
  projectTrainerImportRequestSchema,
  projectEncounterImportRequestSchema,
  projectRegionArtEditRequestSchema,
  projectPlaceOnRegionMapRequestSchema,
  projectMakeFlyableRequestSchema,
  projectSpriteEditRequestSchema,
  projectSpriteReadRequestSchema,
  projectTextEditRequestSchema,
  projectTextSearchRequestSchema,
  type ProjectHealLocationsView,
  type ProjectMapScriptsView,
  type ProjectEventMessagesView,
  type ProjectTextEncoding,
  type ProjectScriptView,
  type FoundThing,
  type SearchEverythingResult,
  type ProjectGitView,
  type ProjectGitCommitResult,
  type ProjectScriptAssignView,
  type ProjectScriptCheckView,
  type ProjectScriptImportView,
  type ProjectScriptVocabularyView,
  type ProjectTextMetricsView,
  type ProjectScriptUsesView,
  type ProjectScriptSearchView,
  type ProjectFontView,
  type ProjectScriptsIndexView,
  type ProjectFlyDestinationsView,
  type ProjectFlyableRequirements,
  type ProjectMakeFlyablePreview,
  type ProjectRegionLayoutView,
  type ProjectRegionArtView,
  type ProjectTrainerClassesView,
  type ProjectNewGameView,
  type ProjectSpeciesGraphicsView,
  type ProjectSpeciesSheetData,
  type ProjectTrainerImportPlan,
  type ProjectTrainerImportReport,
  type ProjectEncounterImportPlan,
  type ProjectEncounterImportReport,
  type ProjectSpriteSheetData,
  type ProjectSpriteSheetsView,
  type ProjectTextSearchResult,
  type ProjectDataFieldInspection,
  type ProjectNormalizeView,
  type ProjectTrainersView,
  type RomSummary,
  type SavedRom,
  type SongAudioResult,
  songVoicesSchema,
  voicePreviewSchema,
  type SongVoicesResult,
  type VoicePreviewResult,
  songTimelineSchema,
  type SongTimelineResult,
  songBundleSchema,
  songAuditionRequestSchema,
  type SongBundleResult,
  type SongVoiceCutsResult,
  songVoiceCutsSchema,
  type VoiceCutFixesResult,
  voiceCutFixesSchema,
  songEditPlanSchema,
  songEditRequestSchema,
  songNoteContextSchema,
  voicePaletteSchema,
  exportedFileSchema,
  importToSongSchema,
  type ImportToSongResult,
  type ImportPreviewRequest,
  type ExportedFileResult,
  type VoicePaletteResult,
  midiImportSchema,
  importPreviewRequestSchema,
  commitImportRequestSchema,
  blankSongRequestSchema,
  projectMidiImportRequestSchema,
  scratchSongCommitRequestSchema,
  type MidiImportResult,
  type SongNoteContextResult,
  type SongEditPlanResult,
  songLevelsSchema,
  type SongLevelsResult,
  storyDocumentSchema,
  storyExportFileSchema,
  storyExportRequestSchema,
  type StoryDocumentResult,
  type StoryExportFileResult,
  type StoryExportRequest,
  storyReferenceSchema,
  type StoryReferenceResult,
  collisionProposalRequestSchema,
  scriptTrainersRequestSchema,
  trainerCreateAndInstallRequestSchema,
  trainerEventLogicInstallRequestSchema,
  trainerAssetRequestSchema,
  trainerAssetsSchema,
  speciesRosterSchema,
  type SpeciesRosterEntry,
  type TrainerAssetsResult,
  trainerFieldChoicesSchema,
  type CollisionProposalView,
  type ScriptTrainerReference,
  type TrainerCreationOptions,
  type TrainerFieldChoicesResult,
  trainerPartyEditRequestSchema,
  learnsetEditRequestSchema,
  type LearnsetEntriesResult,
  previewLearnsetDetachRequestSchema,
  evolutionEditRequestSchema,
  type EvolutionEntriesResult,
  type SpeciesFormsResult,
  pokedexDescriptionEditRequestSchema,
  itemDescriptionEditRequestSchema,
  battleBackgroundsSchema,
  battleBackgroundEditRequestSchema,
  type BattleBackgroundsPayload,
  spriteAssetKindSchema,
  spriteAssetListSchema,
  spriteAssetDetailSchema,
  spriteAssetEditRequestSchema,
  spriteAssetEditResultSchema,
  spriteAssetExportRequestSchema,
  spriteAssetExportFileSchema,
  type SpriteAssetList,
  type SpriteAssetDetail,
  type SpriteAssetEditResult,
  type SpriteAssetExportRequest,
  type SpriteAssetExportFileResult,
  flyDestinationEditPreviewSchema,
  flyDestinationEditRequestSchema,
  newGameViewSchema,
  romTextEditPreviewSchema,
  romTextEditRequestSchema,
  romTextSearchRequestSchema,
  romTextSearchResultSchema,
  shopEditPreviewSchema,
  shopEditRequestSchema,
  shopListSchema,
  starterEditRequestSchema,
  codeRestoreRequestSchema,
  playFromHereRequestSchema,
  type PlayFromHereResult,
  buildingCatalogueSchema,
  buildingPlacePreviewSchema,
  buildingPlaceRequestSchema,
  type BuildingCatalogue,
  type BuildingPlacePreview,
  codeValueEditRequestSchema,
  berryEditRequestSchema,
  itemRollEditRequestSchema,
  itemSourcesSchema,
  roamerSetEditRequestSchema,
  eggMoveEditRequestSchema,
  flavourTablesSchema,
  natureEditRequestSchema,
  openEditorWindowRequestSchema,
  openProjectRequestSchema,
  openRomRequestSchema,
  learnTablesSchema,
  machineMoveEditRequestSchema,
  trainerClassEditRequestSchema,
  symbolCensusSchema,
  type FlyDestinationEditPreview,
  type FlyDestinationSummary,
  type NewGameView,
  type RomTextEditPreview,
  type RomTextSearchResult,
  type ShopEditPreview,
  type ShopList,
  type SymbolCensusView,
  type CodeValueSummary,
  type FlavourTablesView,
  type ItemRollSummary,
  type ItemSourceSummary,
  type ItemSourcesView,
  type LearnTablesView,
  type SymbolRecordSummary
} from '@gen3/contracts'
import { applyChangeSet, ChangeSetBuilder, type ChangeSet } from '@gen3/operations'
import {
  AllocationSession,
  isRefusal,
  RomPointerScan,
  surveyFreeSpace,
  type FreeSpaceReport
} from '@gen3/rom-alloc'
import { RomImage, GBA_ROM_BASE } from '@gen3/rom-core'
import {
  GBA_HEADER_OFFSETS,
  inspectGbaHeader,
  inspectGbaHeaderIntegrity,
  matchRomProfile,
  resolveTableAnchor,
  EMERALD_US_IDENTITY
} from '@gen3/rom-profiles'
import {
  applyConfiguredTableExtents,
  inPlaceWritePoliciesFor,
  ItemTableReader,
  mergeInPlaceFieldUpdates,
  resolveAnchoredOffsets,
  RomTableReader,
  CryTableReader,
  DEFAULT_DIRECT_SOUND_VOICES,
  directSoundVoiceLimit,
  SongTableReader,
  readSongAudio,
  renderSpeciesFrontSprite,
  SpeciesTableReader,
  TrainerTableReader,
  TypeTableReader,
  type EntityTableDefinition,
  type InPlaceTableFieldUpdate,
  type InPlaceWriteFieldPolicy,
  type ItemDetailsDefinition,
  type CryDetailsDefinition,
  type SongDetailsDefinition,
  type SpeciesDetailsDefinition,
  type TrainerDetailsDefinition,
  type TypeGraphicsDefinition,
  readVoice,
  readVoicePreview,
  readSongTimeline,
  readSongAuditionBundle,
  readSongBundle,
  readSongLevels,
  songCategory,
  songLabel,
  voicegroupEntryName,
  toWireBundle,
  fromWireBundle,
  type WireSongBundle,
  readBattleAnimBackgrounds,
  renderItemIcon,
  renderTrainerPortrait,
  type TableProfileDefinition
} from '@gen3/rom-tables'
import { TABLE_PROFILE_REGISTRY } from '@gen3/rom-tables/profiles'
import {
  corpusScriptGraphFor,
  invalidateResolver,
  readScriptBlockCommandsForSession,
  readScriptForSession,
  entityIdentifiersFor,
  readScriptNameTablesForSession,
  textEditContextFor
} from '../rom/read-script'
import { readProjectSidecar, writeProjectSidecar, type HeightAnswer } from '../rom/project-sidecar'
import { buildSongChangeSet } from '../rom/song-change-set'
import { requireScratchImportSource, scoreWriteOptions } from '../rom/import-song-source'
import { allocatorReserver } from '../rom/song-space'
import { buildScriptLabelResolver } from '../rom/script-labels'
import { buildStoryDocument } from '../rom/story-export'
import {
  isTextEditRefusal,
  planScriptTextEdit,
  planTextReplacement,
  stageTextEdit
} from '../rom/script-text-edit'
import { censusSymbols, freeRuns as symbolFreeRuns } from '../rom/flag-usage'
import {
  CODE_OVERRIDDEN_SECTIONS,
  FLYABLE_MAP_SECTIONS,
  planFlyDestinationEdit,
  readFlyDestinations
} from '../rom/fly-destination-edit'
import { planShopEdit, readShops } from '../rom/mart-edit'
import { previewProjectShopEdit, readShopsForProject } from '../rom/expansion-shops'
import { planStarterEdit, readNewGame } from '../rom/new-game-edit'
import {
  planCodeRestore,
  planCodeValueEdit,
  readCodeRestores,
  readCodeValues
} from '../rom/new-game-code-edit'
import { indexItemSources } from '../rom/item-sources'
import {
  LOTTERY_MATCH_LABELS,
  planItemRollEdit,
  planRoamerSetEdit,
  readLotteryPrizes,
  readPickupItems,
  readRarePickupItems,
  readRoamerLocations,
  ROAMER_MAP_GROUP
} from '../rom/chance-tables'
import {
  BERRY_FIRMNESS,
  BERRY_NAME_LENGTH,
  NATURE_NAMES,
  NATURE_STATS,
  planBerryEdit,
  planNatureEdit,
  readBerries,
  readNatureStats
} from '../rom/flavour-tables'
import { openEditorWindow } from '../editor-windows'
import {
  readProjectHeightAnswers,
  readProjectPrefabs,
  writeProjectHeightAnswers,
  writeProjectPrefab
} from '../project-prefabs'
import { readRecentRoms, rememberRom } from '../recent-roms'
import {
  planEggMoveEdit,
  planMachineMoveEdit,
  planTrainerClassEdit,
  readEggMoves,
  readMachineMoves,
  readTrainerClasses,
  TRAINER_CLASS_NAME_LENGTH
} from '../rom/learn-tables'
import { buildTextIndex, searchTextIndex, stringAt, type TextIndex } from '../rom/text-index'
import { planScriptOperandEdit } from '../rom/script-operand-edit'
import { planScriptPointerRetarget } from '../rom/script-pointer-retarget'
import { planScriptBlockRecompile } from '../rom/script-structural-edit'
import { planScriptCreate } from '../rom/script-create'
import { planDialogueCreate } from '../rom/dialogue-create'
import { isMoveRefusal, stageMove } from '../rom/move-structure'
import { planEvolutionEdit, readEvolutionSlots, type EvolutionTable } from '../rom/evolution-edit'
import { collectClaimedSpans } from '../rom/claimed-spans'
import { planTrainerEventLogicInstall } from '../rom/event-logic-install'
import { readProjectScriptTrainers, romScriptTrainers } from '../rom/script-trainers'
import {
  previewProjectTrainerCreateAndInstall,
  previewProjectTrainerEventLogicInstall,
  readProjectTrainerCreationOptions
} from '../rom/expansion-trainer-install'
import { planTrainerPartyEdit } from '../rom/trainer-party-edit'
import { readTrainerAssets, readTrainerFieldChoices } from '../rom/trainer-editor-assets'
import {
  listSpriteAssets,
  planSpriteAssetEdit,
  readSpriteAssetDetail,
  type SpriteStudioTables
} from '../rom/sprite-studio'
import {
  learnsetConsumers,
  planLearnsetDetach,
  planLearnsetEdit,
  readLearnset,
  type LearnsetTable
} from '../rom/learnset-edit'
import { isPayloadRefusal, stageOwnedPayload } from '../rom/owned-payload'
import { planMapLayoutResize } from '../rom/map-layout-resize'
import { planMapEventAdd } from '../rom/map-event-add'
import { planMapEventRemove } from '../rom/map-event-remove'
import { planEventScriptEdit } from '../rom/event-script-edit'
import { planMapScriptAdd } from '../rom/map-script-add'
import { planMapScriptRemove } from '../rom/map-script-remove'
import {
  isPairRefusal,
  planConnectionPairAdd,
  planConnectionPairRemove
} from '../rom/map-connection-pair'
import { planMapWarpRemove } from '../rom/map-warp-remove'
import { planMapLayoutDetach } from '../rom/map-layout-detach'
import { planMapTilesetChange } from '../rom/map-tileset-change'
import { planEventRecipe, surveyEventRecipes, temporaryFlagsUsedOn } from '../rom/event-recipes'
import { AUTHORED_RECIPES, planAuthoredRecipe, spareFlags } from '../rom/authored-recipes'
import { planMapCreate } from '../rom/map-create'
import { describeMapRemoval, planMapRemove } from '../rom/map-remove'
import { BG_EVENT_KINDS, planBgEventKind } from '../rom/bg-event-kind'
import {
  previewProjectEventScript,
  previewProjectMapScriptAdd,
  previewProjectMapScriptRemove
} from '../rom/expansion-map-scripts'
import { planConnectionOffset } from '../rom/map-connection-offset'

/**
 * The floor, with enough free space either side of it to judge the setting.
 *
 * A floor is only meaningful against what it excludes, so the panel shows both
 * rather than the number alone.
 */
function describeAllocationFloor(session: RomDocumentSession): AllocationFloorView {
  const mapProfile = requireMapProfileFor(session)
  const tableProfile = requireTableProfileFor(session)
  const { survey } = textEditContextFor(session, mapProfile, tableProfile)
  const floor = session.projectSidecar.allocationFloor
  const total = survey.offered.reduce((sum, span) => sum + span.length, 0)
  const above = survey.offered.reduce((sum, span) => {
    const end = span.start + span.length
    if (floor === null) return sum + span.length
    if (end <= floor) return sum
    return sum + (end - Math.max(span.start, floor))
  }, 0)
  return {
    floor,
    freeAboveFloor: above,
    freeTotal: total,
    reclaimedBytes: survey.releasedBytes,
    reclaimedSpans: session.projectSidecar.releasedSpans.length
  }
}

/** The temporary flag range 0x11-0x1F, which is what a per-map recipe spends. */
const TEMPORARY_FLAG_COUNT = 0x1f - 0x11 + 1
import { choicesFor, type FieldChoiceContext } from '../rom/map-field-choices'
import { mapRecordSemanticProblem } from '../rom/map-record-validation'
import { localIdProblem } from '../rom/object-local-ids'
import { warpDestinationProblem } from '../rom/warp-destination'
import { inspectMapProblems } from '../rom/map-problems'
import { readMapTileSense, readMapTileSenseForExpansion } from '../rom/map-tile-sense'
import { readProjectRoughJoins, readRomRoughJoins } from '../rom/map-rough-joins'
import { readProjectPaintSolverMaps } from '../rom/map-paint-solver'
import { readProjectReach, readRomReach } from '../rom/map-reach'
import {
  cliffSignature,
  heightsStairs,
  heightsStroke,
  heightsView,
  projectHeightsGrid,
  projectHeightsSense,
  romHeightsGrid,
  romHeightsLayoutKey,
  romHeightsSense,
  shownGrid
} from '../rom/map-heights'
import {
  previewProjectBuildingPlace,
  previewRomBuildingPlace,
  readProjectBuildingCatalogue,
  readRomBuildingCatalogue
} from '../rom/map-buildings'
import { planRegionSectionRename } from '../rom/region-section-rename'
import {
  buildRegionMapBundle,
  readRegionMapDonor,
  RegionMapDonorError
} from '../rom/region-map-transfer'
import { planHealLocationEdit } from '../rom/heal-location-edit'
import {
  createArchetypeReader,
  createItemReader,
  createScriptTextReader,
  type ArchetypeReader,
  type ItemReader,
  type ScriptTextReader
} from '../rom/event-subjects'
import {
  auditMapPermissions,
  learnCollisions,
  proposeMapCollision,
  readHealLocations
} from '@gen3/rom-maps'
import { variableName } from '@gen3/rom-scripts'
import { emeraldOverworldLabel } from '../rom/overworld-labels'
import { planEncounterAreaAdd } from '../rom/map-encounter-area-add'
import { planEncounterAreaRemove } from '../rom/map-encounter-area-remove'
import { planEncounterEntryAdd } from '../rom/map-encounter-entry-add'
import {
  buildSongBundle,
  cleanImportedPart,
  importedBendsOf,
  importedNotesOf,
  importedSongOfParts,
  quantiseImportedNotes,
  MP2K_TICKS_PER_BEAT,
  SONG_ENTRY_SIZE,
  emptyPart,
  readMidi,
  midiTrackMix,
  songLayoutLength,
  songToParts,
  songToMidi,
  midiExportLimitations,
  writeSongInto,
  type ImportedPart,
  type SongWriteOptions,
  timingFit,
  readSong,
  readSongHeader,
  resolveVoice,
  sequenceSong,
  transposeEffect,
  type NoteSource,
  type ResolvedVoice,
  Mp2kSynth,
  suggestCutFixes
} from '@gen3/rom-audio'
import { GbaAddressSpace } from '@gen3/rom-core'
import {
  applyTitleScreenEdits,
  blocksTitleScreenWrite,
  composeTitleScreen,
  decodeTextTilemapEntry as decodeTitleTextTilemapEntry,
  diffTitleScreenDraft,
  draftFromTitleScreen,
  firstTitleScreenDifference,
  readTitleScreen,
  titleScreenTimelineStateAt,
  TITLE_SCREEN_ASSET_IDS,
  TITLE_SCREEN_PALETTE_IDS,
  TITLE_SCREEN_PROFILE_REGISTRY,
  type TitleScreen,
  type TitleScreenAssetId,
  type TitleScreenDiagnostic,
  type TitleScreenEdit,
  type TitleScreenPaletteId,
  type TitleScreenSourceMetadata,
  type TitleScreenTilemapId
} from '@gen3/rom-title'
import {
  directionLabel,
  edgeDirectionLabel,
  isDynamicWarp,
  isEdgeConnection,
  layoutForMap,
  layoutPointerAt,
  prepareLayoutAssignment,
  MAP_PROFILE_REGISTRY,
  METATILE_BYTES,
  readMapBorder,
  readMapGrid,
  readMapIndex,
  bgEventFields,
  cellWriteBytes,
  ENCOUNTER_AREA_FIELDS,
  ENCOUNTER_SLOT_FIELDS,
  MAP_CONNECTION_FIELDS,
  MAP_HEADER_FIELDS,
  prepareRecordWrites,
  COORD_EVENT_FIELDS,
  COORD_WEATHER_EVENT_FIELDS,
  encountersForMap,
  OBJECT_EVENT_FIELDS,
  prepareEventWrites,
  WARP_EVENT_FIELDS,
  prepareCellWrites,
  type CellGridTarget,
  readMapConnections,
  readMapEvents,
  type WarpEvent,
  FACINGS,
  readInitialFacings,
  readMovementTypesWithRange,
  facingForMovementType,
  type InitialFacingTable,
  listTilesets,
  measureGroupExtents,
  readMapLayoutTable,
  readMapScripts,
  prepareRegionCellWrites,
  blocksRegionWrite,
  diffRegionMapDraft,
  draftFromRegionMap,
  withRegionColor,
  withTilemapCell,
  validateRegionMapDraft,
  withDonorGraphics,
  withImportedGraphics,
  type RegionDraftLocation,
  type RegionMapDraft,
  type RegionMapGraphics,
  prepareRegionSectionWrites,
  readRegionMapSections,
  readRegionMap,
  sectionIdAt,
  readObjectEventSprite,
  readWildEncounters,
  readMetatile,
  readTilesetPair,
  renderMapRgba,
  analyseTilesetUsage,
  blocks,
  describeDraftLocation,
  freeRuns,
  composeMetatileRgba,
  diffDraft,
  draftFromGraphics,
  validateTilesetDraft,
  withAttributes,
  withColor,
  withEntry,
  withTilePixels,
  type TilesetDraft,
  type TilesetPair,
  summarizeMaps,
  type EditableEvent,
  type EventFieldDefinition,
  type MapDescriptor,
  type MapHeader,
  type MapEvents,
  type MapKey,
  type MapProfileDefinition,
  type TilesetGraphics
} from '@gen3/rom-maps'
import { z } from 'zod'
import {
  createExpansionSession,
  getExpansionSession,
  type ExpansionDocumentSession
} from '../rom/expansion-sessions'
import { listMapsForExpansion } from '../rom/expansion-map-list'
import {
  projectFacingSprites,
  projectSpriteGallery,
  romSpriteGallery
} from '../rom/object-sprite-gallery'
import { readProjectTrainers } from '../rom/expansion-trainers'
import { ENCOUNTERS_UNAVAILABLE, readEncountersForProject } from '../rom/expansion-encounters'
import { readRegionMapForProject } from '../rom/expansion-region-map'
import { readSymbolCensusForProject } from '../rom/expansion-symbol-census'
import { previewProjectTrainerEdit } from '../rom/expansion-party-edits'
import { previewProjectEncounterEdit } from '../rom/expansion-encounter-edits'
import {
  inspectProjectDataField,
  previewProjectDataTableEdit
} from '../rom/expansion-data-table-edits'
import {
  HEAL_LOCATIONS_UNAVAILABLE,
  previewProjectHealLocationEdit,
  readHealLocationsForProject,
  readHealLocationSummariesForProject
} from '../rom/expansion-heal-locations'
import { previewEngineConfigEdit, readEngineConfigForProject } from '../rom/expansion-engine-config'
import { romWeatherCatalogue, VANILLA_WEATHER } from '../rom/weather-catalogue'
import {
  previewDynamicWeatherPoolsEdit,
  readProjectMapWeather,
  readRomMapWeather
} from '../rom/map-weather'
import { readFlavourTablesForProject } from '../rom/expansion-flavours'
import {
  listProjectAuthoredRecipes,
  listProjectEventRecipes,
  previewProjectAuthoredRecipe,
  previewProjectEventRecipe
} from '../rom/expansion-recipes'
import {
  checkProjectScript,
  planProjectScriptImport,
  previewProjectScriptAssign,
  previewProjectScriptConvert,
  readProjectScriptVocabulary,
  previewProjectScriptWrite,
  PROJECT_SCRIPTS_UNAVAILABLE,
  readProjectMapScripts,
  readProjectScriptsIndex
} from '../rom/expansion-scripts'
import { findProjectScriptUses, searchProjectScripts } from '../rom/expansion-script-uses'
import { readProjectTextMetrics } from '../rom/expansion-text-metrics'
import { readProjectFont } from '../rom/expansion-font'
import {
  FLY_DESTINATIONS_UNAVAILABLE,
  previewMakeFlyable,
  previewProjectFlyDestinationEdit,
  readFlyDestinationsForProject,
  readFlyableRequirements
} from '../rom/expansion-fly-destinations'
import {
  REGION_LAYOUT_UNAVAILABLE,
  previewPlaceOnRegionMap,
  readRegionLayoutForProject
} from '../rom/expansion-region-layout'
import {
  REGION_ART_UNAVAILABLE,
  previewProjectRegionArtEdit,
  readRegionArtForProject
} from '../rom/expansion-region-art'
import {
  commitProjectEncounterImport,
  planProjectEncounterImport
} from '../rom/expansion-encounter-import'
import {
  commitProjectTrainerImport,
  planProjectTrainerImport
} from '../rom/expansion-trainer-import'
import {
  SPECIES_GRAPHICS_UNAVAILABLE,
  previewProjectSpeciesGraphicsEdit,
  readSpeciesGraphicsForProject,
  readSpeciesSheetForProject
} from '../rom/expansion-species-graphics'
import {
  TRAINER_CLASSES_UNAVAILABLE,
  previewProjectTrainerClassEdit,
  readTrainerClassesForProject
} from '../rom/expansion-trainer-classes'
import {
  previewEggMoveEditForProject,
  previewMachineMoveEditForProject,
  readLearnTablesForProject
} from '../rom/expansion-machines'
import {
  NEW_GAME_UNAVAILABLE,
  previewProjectNewGameEdit,
  readNewGameForProject
} from '../rom/expansion-new-game'
import {
  SPRITE_SHEETS_UNAVAILABLE,
  describeSpriteSheetsForProject,
  previewProjectSpriteEdit,
  readSpriteSheetForProject
} from '../rom/expansion-sprites'
import {
  previewProjectTitleScreenEdit,
  readTitleScreenForProject
} from '../rom/expansion-title-screen'
import {
  previewProjectBattleBackgroundEdit,
  readBattleBackgroundsForProject
} from '../rom/expansion-battle-backgrounds'
import {
  listTrainerPortraitAssets,
  previewProjectTrainerPortraitEdit,
  readTrainerPortraitAsset
} from '../rom/expansion-trainer-graphics'
import {
  PROJECT_TEXT_UNAVAILABLE,
  previewProjectTextEdit,
  searchTextForProject
} from '../rom/expansion-text'
import {
  checkProjectForSession,
  commitProjectMapImport,
  normalizeProjectMaps,
  openMigrationSource,
  planProjectMapImport
} from '../rom/expansion-migration'
import { DATA_TABLES_UNAVAILABLE, readDataTablesForExpansion } from '../rom/expansion-data-tables'
import {
  listProjectEditorEntities,
  listProjectSpeciesRoster,
  previewProjectEditorUpdate,
  previewProjectPokedexDescriptionEdit,
  projectEditorAvailability,
  readProjectEditorEntity
} from '../rom/expansion-tables'
import {
  previewProjectTrainerPartyEdit,
  readProjectTrainerAssets,
  readProjectTrainerFieldChoices
} from '../rom/expansion-trainer-tables'
import {
  previewProjectEvolutionEdit,
  previewProjectLearnsetDetach,
  previewProjectLearnsetEdit,
  readProjectEvolutionSlots,
  readProjectLearnsetEntries
} from '../rom/expansion-learnsets'
import { previewProjectSpeciesFormsEdit, readProjectSpeciesForms } from '../rom/expansion-forms'
import {
  previewProjectAreaAdd,
  describeProjectMapRemoval,
  listProjectMapGroups,
  listProjectTilesets,
  previewProjectConnectionAdd,
  previewProjectLayoutResize,
  previewProjectLayoutDetach,
  previewProjectMapCreate,
  previewProjectMapRemove,
  previewProjectRegionCellEdit,
  previewProjectRegionSectionEdit,
  previewProjectRegionSectionRename,
  previewProjectTilesetChange,
  previewProjectTilesetEdit,
  previewProjectConnectionOffset,
  previewProjectConnectionRemove,
  previewProjectAreaRemove,
  previewProjectEntryAdd,
  previewProjectEventAdd,
  previewProjectBgEventKind,
  previewProjectEventEdit,
  previewProjectEventMoves,
  previewProjectEventRemovals,
  previewProjectRecordEdit,
  previewProjectEventRemove,
  previewProjectPaint
} from '../rom/expansion-edits'
import {
  readMapRenderForExpansion,
  readMapThumbnailForExpansion,
  readTilesetCapacityForExpansion
} from '../rom/expansion-map-render'
import {
  checkProfileOnOpen,
  formatExpansionVersion,
  isExpansionProject,
  PATHS,
  readProjectScriptLabels
} from '@gen3/expansion'
import {
  createDocumentSession,
  getDocumentSession,
  releaseDocumentSession,
  type RomDocumentSession
} from '../rom/document-sessions'
import { setWindowCloseGuard } from '../window-close-guard'
import { saveRomSessionTo } from '../rom/save-rom'
import { buildOverworldAtlas } from '../rom/overworld-atlas'
import { readOverworldAtlasForProject } from '../rom/expansion-overworld-atlas'
import {
  previewProjectOverworldCharacterCreate,
  previewProjectOverworldSpriteEdit
} from '../rom/expansion-overworld-write'
import { planOverworldSpriteEdit } from '../rom/overworld-edit'
import { prepareOverworldDecompBundle } from '../rom/overworld-decomp-export'
import { prepareOverworldPortableBundle } from '../rom/overworld-portable-bundle'
import { planOverworldFrameGrowth } from '../rom/overworld-frame-growth'
import {
  MAX_OVERWORLD_RECIPE_BYTES,
  OverworldExportUnavailableError,
  parseOverworldCharacterRecipeText,
  prepareOverworldCharacterExport
} from '../rom/overworld-export'
import {
  compilePokeemeraldCutscene,
  MAX_CUTSCENE_DOCUMENT_BYTES,
  parseCutsceneDocumentText,
  serializeCutsceneDocument
} from '../rom/cutscene-export'
import { planCutsceneInstall } from '../rom/cutscene-install'
import {
  planTitleScreenStreams,
  type TitleFixedChange,
  type TitleStreamChange
} from '../rom/title-screen-streams'

const sessionRequestSchema = z.object({ sessionId: z.string().uuid() })
const changeSetRequestSchema = sessionRequestSchema.extend({ changeSetId: z.string().uuid() })
const editorRequestSchema = sessionRequestSchema.extend({ editorId: z.string().min(1) })
const voicePreviewRequestSchema = sessionRequestSchema.extend({
  songId: z.number().int().nonnegative(),
  voice: z.number().int().min(0).max(127)
})
const songNoteRequestSchema = sessionRequestSchema.extend({
  songId: z.number().int().nonnegative(),
  voice: z.number().int().min(0).max(255),
  key: z.number().int().min(0).max(127),
  blockOffset: z.number().int()
})

const songAudioRequestSchema = sessionRequestSchema.extend({
  songId: z.number().int().nonnegative(),
  /** Render length. Short jingles do not need the default thirty seconds. */
  seconds: z.number().int().positive().max(240).optional(),
  interpolation: z.enum(['linear', 'hardware']).optional()
})
const voiceCutFixRequestSchema = sessionRequestSchema.extend({
  songId: z.number().int().nonnegative(),
  eventId: z.string().min(1),
  tick: z.number().int().nonnegative()
})
const scriptTextEditRequestSchema = sessionRequestSchema.extend({
  scriptPointer: z.number().int().nonnegative(),
  textPointer: z.number().int().nonnegative(),
  text: z.string().max(1000)
})
const scriptOperandEditRequestSchema = sessionRequestSchema.extend({
  scriptPointer: z.number().int().nonnegative(),
  commandOffset: z.number().int().nonnegative(),
  operandKey: z.string().min(1),
  value: z.number().int().nonnegative()
})
const scriptPointerRetargetRequestSchema = sessionRequestSchema.extend({
  scriptPointer: z.number().int().nonnegative(),
  commandOffset: z.number().int().nonnegative(),
  operandKey: z.string().min(1),
  targetKind: z.enum(['text', 'script']),
  newTarget: z.number().int().nonnegative()
})
const setProjectNameRequestSchema = sessionRequestSchema.extend({
  kind: z.enum(['flag', 'variable', 'special', 'script']),
  id: z.number().int().nonnegative(),
  name: z.string().max(200).nullable()
})
const scriptBlockRequestSchema = sessionRequestSchema.extend({
  scriptPointer: z.number().int().nonnegative(),
  blockOffset: z.number().int().nonnegative()
})
const scriptBlockRecompileRequestSchema = scriptBlockRequestSchema.extend({
  commands: z.array(scriptCommandSpecSchema).min(1)
})
const scriptCreateRequestSchema = sessionRequestSchema.extend({
  blocks: z.array(scriptBlockSpecSchema).min(1),
  dynamicOffset: z.number().int().nonnegative().nullable().optional(),
  rewriteOf: z.number().int().nonnegative().nullable().optional()
})
const dialogueCreateRequestSchema = sessionRequestSchema.extend({
  text: z.string()
})
/** A stored GBA pointer. The renderer never sends a raw ROM offset. */
const scriptRequestSchema = sessionRequestSchema.extend({
  pointer: z.number().int().nonnegative()
})
const mapRenderRequestSchema = sessionRequestSchema.extend({
  group: z.number().int().nonnegative(),
  number: z.number().int().nonnegative()
})
const entityListRequestSchema = editorRequestSchema.extend({
  query: z.object({
    search: z.string().max(200),
    offset: z.number().int().nonnegative(),
    limit: z.number().int().min(1)
  })
})
const entityReadRequestSchema = editorRequestSchema.extend({ entityId: z.string().min(1) })
const entityUpdateRequestSchema = sessionRequestSchema.extend({
  command: updateEntityCommandSchema
})

const TITLE_ASSET_TO_WIRE: Readonly<Record<TitleScreenAssetId, WireTitleScreenAssetId>> = {
  pokemonLogo: 'pokemon-logo',
  rayquaza: 'rayquaza',
  clouds: 'clouds',
  emeraldVersion: 'emerald-version',
  pressStartCopyright: 'press-start',
  shine: 'logo-shine'
}

const TITLE_ASSET_FROM_WIRE: Readonly<Record<WireTitleScreenAssetId, TitleScreenAssetId>> = {
  'pokemon-logo': 'pokemonLogo',
  rayquaza: 'rayquaza',
  clouds: 'clouds',
  'emerald-version': 'emeraldVersion',
  'press-start': 'pressStartCopyright',
  'logo-shine': 'shine'
}

const TITLE_PALETTE_TO_WIRE: Readonly<Record<TitleScreenPaletteId, WireTitleScreenPaletteId>> = {
  combined: 'backgrounds',
  version: 'version',
  prompt: 'prompt'
}

const TITLE_PALETTE_FROM_WIRE: Readonly<Record<WireTitleScreenPaletteId, TitleScreenPaletteId>> = {
  backgrounds: 'combined',
  version: 'version',
  prompt: 'prompt'
}

const TITLE_TILEMAP_FOR_ASSET: Readonly<Partial<Record<TitleScreenAssetId, TitleScreenTilemapId>>> =
  {
    pokemonLogo: 'pokemonLogo',
    rayquaza: 'rayquaza',
    clouds: 'clouds'
  }

const storyReferences = new WeakMap<
  RomDocumentSession,
  { readonly fileName: string; readonly image: RomImage }
>()

/** One expensive audio-aware survey per immutable document image. */
const songSurveysByImage = new WeakMap<RomImage, FreeSpaceReport>()

function songWriteSpace(session: RomDocumentSession): {
  readonly survey: FreeSpaceReport
  readonly allocation: AllocationSession
  readonly canApply: boolean
  readonly blockedReason: string | null
} {
  const image = session.image
  const match = matchRomProfile(inspectGbaHeader(image))
  if (!match.id) {
    throw new Error(match.reasons.at(-1) ?? 'This ROM profile is not supported')
  }
  const mapProfile = MAP_PROFILE_REGISTRY.get(match.id)
  const tableProfile = TABLE_PROFILE_REGISTRY.get(match.id)
  if (!mapProfile || !tableProfile) {
    throw new Error('This ROM has no complete profile for safe song placement')
  }

  let survey = songSurveysByImage.get(image)
  if (!survey) {
    const claims = collectClaimedSpans(image, { mapProfile, tableProfile }).claims
    survey = surveyFreeSpace(image, {
      fillByte: 0xff,
      claims,
      pointerScan: RomPointerScan.of(image)
    })
    songSurveysByImage.set(image, survey)
  }

  return {
    survey,
    allocation: new AllocationSession(survey),
    ...songWriteAuthorization(image, tableProfile)
  }
}

function storyDocumentForSession(
  session: RomDocumentSession,
  request: StoryExportRequest
): StoryDocumentResult {
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!mapProfile) {
    return storyDocumentSchema.parse({
      status: 'unavailable',
      reason: profileMatch.reasons[0] ?? 'This ROM has no map profile.',
      title: '',
      markdown: '',
      mapCount: 0,
      sceneCount: 0,
      dialogueCount: 0,
      warningCount: 0
    })
  }

  const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  // Both rewrites, not anchors alone: the label resolver otherwise caps
  // species and item names at the vanilla counts on an expansion hack.
  const resolvedTables = tableProfile ? resolveWholeTableProfile(session.image, tableProfile) : null
  const mapNames = new Map(
    summarizeMaps(session.image, mapProfile).maps.map((map) => [
      `${map.key.group}.${map.key.number}`,
      map.regionName || `Map ${map.key.group}.${map.key.number}`
    ])
  )
  const resolver = resolvedTables
    ? buildScriptLabelResolver(session.image, resolvedTables, { maps: mapNames })
    : undefined

  const reference = storyReferences.get(session)
  return storyDocumentSchema.parse({
    ...buildStoryDocument(session.image, mapProfile, {
      scope: request.scope,
      key: { group: request.group, number: request.number },
      resolver,
      baseline: reference?.image,
      includeInherited: request.includeInherited
    }),
    referenceFileName: reference?.fileName ?? ''
  })
}

/**
 * Rebuilds the application menu after the recent list changes.
 *
 * Set by main, called here, because opening a ROM is what changes the list and
 * this is where that happens. Optional so the handlers stay testable without a
 * menu.
 */
let refreshRecentMenu: (() => void) | undefined

export function setRecentMenuRefresh(refresh: () => void): void {
  refreshRecentMenu = refresh
}

/**
 * Tells every *other* window that the document moved.
 *
 * The renderer already announces its own mutations to itself, which was enough
 * while there was one window. A detached editor is a second view of the same
 * `RomDocumentSession`, so without this it would keep showing bytes that the
 * main window had already changed — the worst failure available to a tool whose
 * whole promise is that the two views are the same document.
 *
 * The sender is excluded because it has already announced locally; sending to
 * it as well would double every refresh.
 */
function broadcastDocumentChange(
  event: IpcMainInvokeEvent,
  sessionId: string,
  kind: 'apply' | 'undo' | 'redo' | 'save' | 'save-as'
): void {
  const session = getDocumentSession(sessionId)
  if (!session) return
  const detail = { sessionId, kind, hasUnsavedChanges: session.hasUnsavedChanges }
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.webContents.id === event.sender.id) continue
    if (!window.isDestroyed()) window.webContents.send('studio:document-changed', detail)
  }
}

/**
 * A ROM tileset's catalog key, and the way back.
 *
 * Hex with an `0x` so it reads as an address in a log and cannot be confused
 * with a project's symbol, which is the other thing this field holds.
 */
function romTilesetKey(address: number): string {
  return `0x${address.toString(16)}`
}

function romTilesetAddress(key: string | undefined): number | undefined {
  if (key === undefined) return undefined
  const address = Number.parseInt(key, 16)
  if (!Number.isInteger(address)) throw new Error(`${key} is not a tileset address`)
  return address
}

export function registerStudioHandlers(): void {
  configureMusicDraftRecovery(join(app.getPath('userData'), 'music-drafts'))
  registerProjectBuildHandlers(assertTrustedRenderer)
  ipcMain.handle(IPC_CHANNELS.getAppInfo, (event) => {
    assertTrustedRenderer(event)
    return {
      name: app.getName(),
      version: app.getVersion()
    }
  })

  ipcMain.handle(IPC_CHANNELS.setCloseGuard, (event, input: unknown): void => {
    assertTrustedRenderer(event)
    setWindowCloseGuard(event.sender.id, closeGuardStateSchema.parse(input))
  })

  ipcMain.handle(
    IPC_CHANNELS.openRom,
    async (event, input: unknown): Promise<RomSummary | null> => {
      assertTrustedRenderer(event)
      // A path from Open Recent skips the picker; anything else still shows it.
      const requested = openRomRequestSchema.parse(input ?? {}).filePath
      // The production smoke harness uses a disposable, deliberately corrupted
      // fixture copy. Keeping this behind both flags means normal renderer calls
      // always retain the native file picker.
      const injectedSmokePath =
        process.env['GEN3_STUDIO_DESKTOP_SMOKE'] === '1'
          ? process.env['GEN3_STUDIO_DESKTOP_SMOKE_ROM']
          : undefined
      let filePath = injectedSmokePath ?? requested
      if (!filePath) {
        const selection = await dialog.showOpenDialog({
          title: 'Open Game Boy Advance ROM',
          properties: ['openFile'],
          filters: [{ name: 'Game Boy Advance ROM', extensions: ['gba'] }]
        })
        filePath = selection.filePaths[0]
        if (selection.canceled || !filePath) return null
      }

      const bytes = await readFile(filePath)
      const session = createDocumentSession(filePath, bytes)
      // Best-effort: a missing or corrupt sidecar resolves to empty rather than
      // throwing (see `readProjectSidecar`), so a bad one is never the reason a
      // ROM will not open.
      session.loadProjectSidecar(await readProjectSidecar(filePath))
      rememberRom(filePath)
      refreshRecentMenu?.()
      return createRomSummary(session)
    }
  )

  /**
   * A second window joining a document that is already open.
   *
   * The session lives here, not in the renderer, so attaching is a lookup
   * rather than a load — and a window whose session has gone away gets null
   * and says so, instead of showing bytes nobody owns any more.
   */
  ipcMain.handle(IPC_CHANNELS.attachSession, (event, input: unknown): RomSummary | null => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const session = getDocumentSession(sessionId)
    return session ? createRomSummary(session) : null
  })

  ipcMain.handle(IPC_CHANNELS.openEditorWindow, (event, input: unknown): 'opened' | 'raised' => {
    assertTrustedRenderer(event)
    const request = openEditorWindowRequestSchema.parse(input)
    requireDocumentSession(request.sessionId)
    return openEditorWindow(request.sessionId, request.editorId, request.title)
  })

  ipcMain.handle(IPC_CHANNELS.readRecentRoms, (event): string[] => {
    assertTrustedRenderer(event)
    return [...readRecentRoms()]
  })

  ipcMain.handle(IPC_CHANNELS.inspectRom, (event, input: unknown): RomInspection => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    return createRomInspection(requireDocumentSession(sessionId))
  })

  ipcMain.handle(
    IPC_CHANNELS.previewHeaderChecksumRepair,
    (event, input: unknown): ChangeSetPreview | null => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const session = requireDocumentSession(sessionId)
      const integrity = inspectGbaHeaderIntegrity(session.image)

      if (integrity.checksum.valid) return null

      const changeSet = new ChangeSetBuilder(session.image, 'Repair GBA header checksum')
        .patch(
          integrity.checksum.offset,
          Uint8Array.of(integrity.checksum.computed),
          'Replace the stored complement byte with the value computed from header bytes 0xA0–0xBC'
        )
        .build()

      const profile = matchRomProfile(inspectGbaHeader(session.image))
      const authorization = {
        canApply: profile.editable,
        blockedReason: profile.reasons.at(-1) ?? null
      }
      session.stageChangeSet(changeSet, authorization)
      return createChangeSetPreview(changeSet, profile.editable, profile.reasons.at(-1) ?? null)
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewEditorUpdate, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const { sessionId, command } = entityUpdateRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return previewProjectEditorUpdate(project, command)
    return previewInPlaceTableUpdate(requireDocumentSession(sessionId), command)
  })

  ipcMain.handle(IPC_CHANNELS.applyChangeSet, (event, input: unknown): RomInspection | null => {
    assertTrustedRenderer(event)
    const { sessionId, changeSetId } = changeSetRequestSchema.parse(input)

    // A project has no cartridge header to re-inspect: the edit is already in
    // the file. Null says exactly that, and the renderer keeps whatever
    // inspection it had rather than being handed a fabricated one.
    const project = getExpansionSession(sessionId)
    if (project) {
      if (!project.applyStaged(changeSetId)) {
        throw new Error('That change was not prepared, or has already been applied')
      }
      broadcastDocumentChange(event, sessionId, 'apply')
      return null
    }

    const session = requireDocumentSession(sessionId)
    session.applyChangeSet(changeSetId)
    broadcastDocumentChange(event, sessionId, 'apply')
    return createRomInspection(session)
  })

  /** Undo, redo, and a plain read all report the same history shape. */
  const historyOf = (
    session: RomDocumentSession,
    changed: string | null,
    withEntries = false
  ): HistoryState =>
    historyStateSchema.parse({
      changed,
      undoDepth: session.undoDepth,
      redoDepth: session.redoDepth,
      undoTitle: session.undoTitle,
      redoTitle: session.redoTitle,
      hasUnsavedChanges: session.hasUnsavedChanges,
      // Patch bytes are only carried when a reviewer asked for them; undo and
      // redo run on every keystroke-ish action and do not need them.
      entries: withEntries
        ? session.appliedHistory.map((changeSet) => ({
            title: changeSet.title,
            changedByteCount: changeSet.changedByteCount,
            patches: changeSet.patches.map((patch) => ({
              offset: patch.offset,
              length: patch.after.byteLength,
              beforeHex: formatHex(patch.before),
              afterHex: formatHex(patch.after),
              reason: patch.reason
            }))
          }))
        : []
    })

  ipcMain.handle(IPC_CHANNELS.undoLastChange, (event, input: unknown): HistoryState => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)

    const projectUndo = getExpansionSession(sessionId)
    if (projectUndo) {
      // What was undone, not null: `changed` is how every surface learns an
      // undo happened. Null here left the map canvas showing the change it had
      // just taken back, and its toolbar saying "Nothing to undo". Named as the
      // history lists it, since `undo()` hands back the inverse plan ("Undo …").
      const title = projectUndo.appliedChanges().at(-1)?.title ?? null
      const undone = projectUndo.undo()
      broadcastDocumentChange(event, sessionId, 'undo')
      return {
        changed: undone ? title : null,
        undoDepth: projectUndo.undoDepth,
        redoDepth: projectUndo.redoDepth,
        undoTitle: projectUndo.undoTitle,
        redoTitle: projectUndo.redoTitle,
        hasUnsavedChanges: false,
        entries: []
      }
    }
    const session = requireDocumentSession(sessionId)
    const changed = session.undo()
    broadcastDocumentChange(event, sessionId, 'undo')
    return historyOf(session, changed)
  })

  ipcMain.handle(IPC_CHANNELS.redoLastChange, (event, input: unknown): HistoryState => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)

    const projectRedo = getExpansionSession(sessionId)
    if (projectRedo) {
      const redone = projectRedo.redo()
      broadcastDocumentChange(event, sessionId, 'redo')
      return {
        changed: redone?.reason ?? null,
        undoDepth: projectRedo.undoDepth,
        redoDepth: projectRedo.redoDepth,
        undoTitle: projectRedo.undoTitle,
        redoTitle: projectRedo.redoTitle,
        hasUnsavedChanges: false,
        entries: []
      }
    }
    const session = requireDocumentSession(sessionId)
    const changed = session.redo()
    broadcastDocumentChange(event, sessionId, 'redo')
    return historyOf(session, changed)
  })

  ipcMain.handle(
    IPC_CHANNELS.readProjectGit,
    async (event, input: unknown): Promise<ProjectGitView> => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      if (!project) {
        throw new Error('A commit goes into a project\u2019s repository; this session is a ROM.')
      }
      const touched = project
        .appliedChanges()
        .flatMap((change) =>
          change.files.map((file) => ({ path: file.path, reason: change.title }))
        )
      return readProjectGit(project, touched)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.commitProjectChanges,
    async (event, input: unknown): Promise<ProjectGitCommitResult> => {
      assertTrustedRenderer(event)
      const request = projectGitCommitRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) {
        throw new Error('A commit goes into a project\u2019s repository; this session is a ROM.')
      }
      return commitProjectChanges(project, request)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readHistory, (event, input: unknown): HistoryState => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)

    // A project's history is its own undo stack, and there is nothing unsaved:
    // an applied edit is already in the file. The entries carry files rather
    // than byte patches — a ROM edit is bytes at an offset and a project edit
    // is a file, and both are "what this changed".
    const project = getExpansionSession(sessionId)
    if (project) {
      return {
        changed: null,
        undoDepth: project.undoDepth,
        redoDepth: project.redoDepth,
        undoTitle: project.undoTitle,
        redoTitle: project.redoTitle,
        hasUnsavedChanges: false,
        entries: project.appliedChanges().map((change) => ({
          title: change.title,
          changedByteCount: change.files.reduce((sum, file) => sum + Math.abs(file.bytes), 0),
          patches: [],
          files: change.files.map((file) => ({
            path: file.path,
            summary: file.summary,
            byteDelta: file.bytes
          }))
        }))
      }
    }

    return historyOf(requireDocumentSession(sessionId), null, true)
  })

  const chooseSaveDestination = async (session: RomDocumentSession): Promise<SavedRom | null> => {
    const selection = await dialog.showSaveDialog({
      title: 'Save ROM as',
      defaultPath: session.savePath ?? session.filePath,
      filters: [{ name: 'Game Boy Advance ROM', extensions: ['gba'] }]
    })

    if (selection.canceled || !selection.filePath) return null

    // The system dialog has already asked before replacing an existing file, so
    // landing on the opened ROM here is a choice the user has made twice.
    return saveRomSessionTo(session, selection.filePath, { allowSourceOverwrite: true })
  }

  /**
   * Save writes. It does not ask where.
   *
   * This tool opened as a cautious one, treating the file it read as an
   * immutable source and every save as a copy — so Save prompted for a new name
   * the first time, every session. For a hacker iterating on their own ROM that
   * is not caution, it is a dialog between them and the thing they asked for,
   * and it reads as the save being broken.
   *
   * So Save overwrites the file the session was opened from, and Save As is the
   * one that asks. `saveRomSessionTo` still refuses a source overwrite unless
   * told, which keeps the guard on every other caller; only these two are
   * allowed to grant it, because only these two came from the user pressing
   * Save.
   */
  ipcMain.handle(IPC_CHANNELS.saveRom, async (event, input: unknown) => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const session = requireDocumentSession(sessionId)
    return saveRomSessionTo(session, session.savePath ?? session.filePath, {
      allowSourceOverwrite: true
    })
  })

  ipcMain.handle(IPC_CHANNELS.saveRomAs, async (event, input: unknown) => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    return chooseSaveDestination(requireDocumentSession(sessionId))
  })

  ipcMain.handle(IPC_CHANNELS.closeRom, (event, input: unknown): void => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    closeBuildWindow(event.sender.id, sessionId)
    releaseDocumentSession(sessionId)
  })

  ipcMain.handle(
    IPC_CHANNELS.getEditorAvailability,
    (event, input: unknown): EditorAvailability => {
      assertTrustedRenderer(event)
      const { sessionId, editorId } = editorRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      if (project) {
        return editorAvailabilitySchema.parse(projectEditorAvailability(project, editorId))
      }
      return inspectEditorAvailability(requireDocumentSession(sessionId), editorId)
    }
  )

  /**
   * Maps, species, items, moves, trainers, abilities and types, by name.
   *
   * One channel rather than one per catalogue: a keystroke that fans out to
   * eight is eight chances to arrive out of order, and every reader is already
   * here. Both documents answer — the catalogues through the same readers the
   * editors use, and maps through whichever index this session has, because a
   * project's maps are named by their directory and a ROM's by their region.
   */
  ipcMain.handle(IPC_CHANNELS.searchEverything, (event, input: unknown): SearchEverythingResult => {
    assertTrustedRenderer(event)
    const request = searchEverythingRequestSchema.parse(input)
    const query = request.query.trim()
    if (query.length < 2) return { things: [], truncated: false }

    const searchingProject = getExpansionSession(request.sessionId)
    const catalogues = searchCatalogues(
      (editorId, search) =>
        searchingProject
          ? listProjectEditorEntities(searchingProject, editorId, { search, offset: 0, limit: 12 })
          : requireReadyTableReader(requireDocumentSession(request.sessionId), editorId).list({
              search,
              offset: 0,
              limit: 12
            }),
      query
    )

    if (searchingProject) {
      const maps = searchEverythingInProject(searchingProject, query, request.limit)
      return capped([...maps.things, ...catalogues], request.limit)
    }

    // A ROM's maps have no name of their own; the region section is what one
    // is called on screen and what anybody would type.
    const romMaps: FoundThing[] = []
    for (const map of listMapsForSession(requireDocumentSession(request.sessionId)).maps) {
      if (map.regionName === '' || scoreOf(map.regionName, query.toLowerCase()) === 0) continue
      romMaps.push({
        kind: 'map',
        label: map.regionName,
        detail: `Map ${map.group}.${map.number}`,
        destinationId: 'maps',
        search: '',
        mapKey: `${map.group}.${map.number}`
      })
      if (romMaps.length >= 6) break
    }
    return capped([...romMaps, ...catalogues], request.limit)
  })

  ipcMain.handle(IPC_CHANNELS.listEditorEntities, (event, input: unknown): EntityPageResult => {
    assertTrustedRenderer(event)
    const { sessionId, editorId, query } = entityListRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return entityPageSchema.parse(listProjectEditorEntities(project, editorId, query))
    const reader = requireReadyTableReader(requireDocumentSession(sessionId), editorId)
    return entityPageSchema.parse(reader.list(query))
  })

  /**
   * Opens a pokeemerald-expansion project.
   *
   * A sibling of `openRom`, not a mode of it: the picker chooses a directory,
   * there is no cartridge header to inspect, and the session that comes back is
   * a different class. Detection is by the files a project must have rather
   * than by its name, so a directory that merely looks like one is refused
   * with a message naming what is missing.
   */
  ipcMain.handle(
    IPC_CHANNELS.openProject,
    async (event, input: unknown): Promise<ProjectSummary | null> => {
      assertTrustedRenderer(event)
      const requested = openProjectRequestSchema.parse(input ?? {}).rootPath

      let rootPath = requested
      if (!rootPath) {
        const selection = await dialog.showOpenDialog({
          title: 'Open pokeemerald-expansion project',
          properties: ['openDirectory']
        })
        rootPath = selection.filePaths[0]
        if (selection.canceled || !rootPath) return null
      }

      if (!isExpansionProject(rootPath)) {
        throw new Error(
          `${rootPath} is not a pokeemerald-expansion project — expected data/maps, data/layouts, data/tilesets and include/constants/expansion.h`
        )
      }

      const session = createExpansionSession(rootPath)
      registerBuildWindow(event.sender.id, session.id, true)
      return {
        sessionId: session.id,
        kind: 'expansion',
        rootPath: session.rootPath,
        displayName: session.displayName,
        engineVersion: formatExpansionVersion(session.version),
        taggedRelease: session.version.taggedRelease,
        mapCount: session.groups.positions.size,
        notes: checkProfileOnOpen({
          presentPaths: Object.values(PATHS).filter((path) =>
            existsSync(join(session.rootPath, path))
          ),
          version: `${session.version.major}.${session.version.minor}.${session.version.patch}`
        })
      }
    }
  )

  /**
   * The map list, from whichever kind of session the id names.
   *
   * The one place so far where a handler serves both backends. It branches on
   * which registry holds the id rather than on a flag, so a stale id from the
   * other kind cannot be mistaken for a missing session.
   */
  ipcMain.handle(
    IPC_CHANNELS.readProjectDataTables,
    (event, input: unknown): ProjectDataTablesView => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      // A ROM falls through to the unavailable payload deliberately: these
      // tables are a project's source files, and "not applicable here" is a
      // different thing from "something went wrong".
      return project
        ? (readDataTablesForExpansion(project) as ProjectDataTablesView)
        : (DATA_TABLES_UNAVAILABLE as ProjectDataTablesView)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectEncounters,
    (event, input: unknown): ProjectEncountersView => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      // A ROM falls through to the unavailable payload rather than throwing:
      // these encounters are a project's source file, and "not applicable here"
      // is a different thing from "something went wrong".
      return project ? readEncountersForProject(project) : ENCOUNTERS_UNAVAILABLE
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectHealLocations,
    (event, input: unknown): ProjectHealLocationsView => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      return project ? readHealLocationsForProject(project) : HEAL_LOCATIONS_UNAVAILABLE
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectHealLocationEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectHealLocationEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) {
        throw new Error("Heal locations here come from a project's JSON; this session is a ROM")
      }
      return previewProjectHealLocationEdit(project, request)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readEngineConfig, (event, input: unknown): EngineConfigView => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (!project) throw new Error('This document is not a project')
    return readEngineConfigForProject(project)
  })

  ipcMain.handle(
    IPC_CHANNELS.previewEngineConfigEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = engineConfigEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) throw new Error('This document is not a project')
      return previewEngineConfigEdit(project, request)
    }
  )

  // Either backend: a ROM reads the rules from the project it was built in.
  ipcMain.handle(IPC_CHANNELS.readMapWeather, (event, input: unknown): MapWeatherView => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return readProjectMapWeather(project)
    return readRomMapWeather(requireDocumentSession(sessionId).filePath)
  })

  ipcMain.handle(
    IPC_CHANNELS.previewDynamicWeatherPoolsEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = dynamicWeatherPoolsEditSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) {
        throw new Error('Weather pools are project source; open the project this ROM was built in')
      }
      return previewDynamicWeatherPoolsEdit(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectScriptsIndex,
    (event, input: unknown): ProjectScriptsIndexView => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      return project ? readProjectScriptsIndex(project) : PROJECT_SCRIPTS_UNAVAILABLE
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectMapScripts,
    (event, input: unknown): ProjectMapScriptsView => {
      assertTrustedRenderer(event)
      const { sessionId, map } = z.object({ sessionId: z.string(), map: z.string() }).parse(input)
      const project = getExpansionSession(sessionId)
      if (!project)
        throw new Error("Scripts here come from a project's files; this session is a ROM")
      return readProjectMapScripts(project, map)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectScriptWrite,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectScriptWriteRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error("Scripts here come from a project's files; this session is a ROM")
      return previewProjectScriptWrite(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.checkProjectScript,
    (event, input: unknown): ProjectScriptCheckView => {
      assertTrustedRenderer(event)
      const request = projectScriptCheckRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error("Scripts here come from a project's files; this session is a ROM")
      return checkProjectScript(project, request)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readProjectScriptView, (event, input: unknown): ProjectScriptView => {
    assertTrustedRenderer(event)
    const request = projectScriptViewRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (!project) throw new Error("Scripts here come from a project's files; this session is a ROM")
    return readProjectScriptView(project, request)
  })

  ipcMain.handle(
    IPC_CHANNELS.readProjectEventMessages,
    (event, input: unknown): ProjectEventMessagesView => {
      assertTrustedRenderer(event)
      const request = projectEventMessagesRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error("Scripts here come from a project's files; this session is a ROM")
      return readProjectEventMessages(project, request)
    }
  )

  ipcMain.handle(IPC_CHANNELS.encodeProjectText, (event, input: unknown): ProjectTextEncoding[] => {
    assertTrustedRenderer(event)
    const request = projectTextEncodeRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (!project)
      throw new Error("Text here is measured through a project's charmap; this session is a ROM")
    return encodeProjectTexts(project, request.texts)
  })

  ipcMain.handle(
    IPC_CHANNELS.previewProjectEventMessage,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectEventMessageEditSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error("Scripts here come from a project's files; this session is a ROM")
      return previewProjectEventMessage(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectScriptAssign,
    (event, input: unknown): ProjectScriptAssignView => {
      assertTrustedRenderer(event)
      const request = projectScriptAssignRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error("Scripts here come from a project's files; this session is a ROM")
      return previewProjectScriptAssign(project, request)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readProjectFont, (event, input: unknown): ProjectFontView | null => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (!project)
      throw new Error("The message-box font comes from a project's files; this session is a ROM")
    return readProjectFont(project)
  })

  ipcMain.handle(
    IPC_CHANNELS.searchProjectScripts,
    (event, input: unknown): ProjectScriptSearchView => {
      assertTrustedRenderer(event)
      const request = projectScriptSearchRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) throw new Error("Script search reads a project's files; this session is a ROM")
      return searchProjectScripts(project.rootPath, request.query)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.findProjectScriptUses,
    (event, input: unknown): ProjectScriptUsesView => {
      assertTrustedRenderer(event)
      const request = projectScriptUsesRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error("Script labels come from a project's files; this session is a ROM")
      return findProjectScriptUses(project.rootPath, request.label)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readProjectScriptLabelNames, (event, input: unknown): string[] => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (!project)
      throw new Error("Script labels come from a project's files; this session is a ROM")
    // A hundred milliseconds over a thousand files; read fresh each time an
    // editor asks, so a script written a minute ago is not called missing.
    return [...readProjectScriptLabels(project.rootPath).byName.keys()]
  })

  ipcMain.handle(
    IPC_CHANNELS.readProjectTextMetrics,
    (event, input: unknown): ProjectTextMetricsView => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      if (!project)
        throw new Error("Text here is measured by a project's font config; this session is a ROM")
      return readProjectTextMetrics(project)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectScriptVocabulary,
    (event, input: unknown): ProjectScriptVocabularyView => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      if (!project)
        throw new Error("Scripts here come from a project's files; this session is a ROM")
      return readProjectScriptVocabulary(project)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectScriptConvert,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectScriptConvertRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error("Scripts here come from a project's files; this session is a ROM")
      return previewProjectScriptConvert(project, request)
    }
  )

  /**
   * A ROM's tables, anchor-resolved for the image actually open.
   *
   * The user's hack has moved its species, move and item tables away from the
   * retail offsets, so reading it at those offsets yields five species names
   * out of 412 and no items at all — and every party would be refused for
   * reasons that read like a corrupt ROM. Resolving anchors first is what makes
   * the importer work on a real hack rather than only on vanilla.
   */
  const importProfileFor = (
    romPath: string
  ): { rom: RomImage; profile: TableProfileDefinition } => {
    const rom = RomImage.from(new Uint8Array(readFileSync(romPath)))
    const match = matchRomProfile(inspectGbaHeader(rom))
    const tableProfile = match.id ? TABLE_PROFILE_REGISTRY.get(match.id) : undefined
    if (!tableProfile) {
      throw new Error(
        match.id
          ? `No table profile is registered for ${match.id}`
          : (match.reasons[0] ?? 'This ROM has no table profile')
      )
    }
    return { rom, profile: resolveWholeTableProfile(rom, tableProfile) }
  }

  ipcMain.handle(
    IPC_CHANNELS.planProjectScriptImport,
    (event, input: unknown): ProjectScriptImportView => {
      assertTrustedRenderer(event)
      const request = projectScriptImportRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error("Scripts here come from a project's files; this session is a ROM")
      const { rom, profile } = importProfileFor(request.romPath)
      return planProjectScriptImport(rom, profile, project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectTrainerClasses,
    (event, input: unknown): ProjectTrainerClassesView => {
      assertTrustedRenderer(event)
      const { sessionId, countUsage } = z
        .object({ sessionId: z.string(), countUsage: z.boolean().optional() })
        .parse(input)
      const project = getExpansionSession(sessionId)
      return project
        ? readTrainerClassesForProject(project, countUsage ?? false)
        : TRAINER_CLASSES_UNAVAILABLE
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectTrainerClassEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectTrainerClassEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error('Trainer classes here come from a project; this session is a ROM')
      return previewProjectTrainerClassEdit(project, request)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readProjectNewGame, (event, input: unknown): ProjectNewGameView => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    return project ? readNewGameForProject(project) : NEW_GAME_UNAVAILABLE
  })

  ipcMain.handle(
    IPC_CHANNELS.previewProjectNewGameEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectNewGameEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error("A new game's settings here come from a project; this session is a ROM")
      return previewProjectNewGameEdit(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectSpeciesGraphics,
    (event, input: unknown): ProjectSpeciesGraphicsView => {
      assertTrustedRenderer(event)
      const request = projectSpeciesGraphicsRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      return project
        ? readSpeciesGraphicsForProject(project, request)
        : SPECIES_GRAPHICS_UNAVAILABLE
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectSpeciesSheet,
    (event, input: unknown): ProjectSpeciesSheetData => {
      assertTrustedRenderer(event)
      const request = projectSpeciesGraphicsRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error('Species sprites here come from a project; this session is a ROM')
      return readSpeciesSheetForProject(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectSpeciesGraphicsEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectSpeciesGraphicsEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error('Species sprites here come from a project; this session is a ROM')
      return previewProjectSpeciesGraphicsEdit(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.planProjectTrainerImport,
    (event, input: unknown): ProjectTrainerImportPlan => {
      assertTrustedRenderer(event)
      const request = projectTrainerImportRequestSchema.parse(input)
      const { rom, profile } = importProfileFor(request.romPath)
      return planProjectTrainerImport(
        rom,
        profile,
        projectFor(request.sessionId, 'Importing trainers'),
        request
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.commitProjectTrainerImport,
    (event, input: unknown): ProjectTrainerImportReport => {
      assertTrustedRenderer(event)
      const request = projectTrainerImportRequestSchema.parse(input)
      const { rom, profile } = importProfileFor(request.romPath)
      return commitProjectTrainerImport(
        rom,
        profile,
        projectFor(request.sessionId, 'Importing trainers'),
        request
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.planProjectEncounterImport,
    (event, input: unknown): ProjectEncounterImportPlan => {
      assertTrustedRenderer(event)
      const request = projectEncounterImportRequestSchema.parse(input)
      return planProjectEncounterImport(
        projectFor(request.sessionId, 'Importing wild encounters'),
        request
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.commitProjectEncounterImport,
    (event, input: unknown): ProjectEncounterImportReport => {
      assertTrustedRenderer(event)
      const request = projectEncounterImportRequestSchema.parse(input)
      return commitProjectEncounterImport(
        projectFor(request.sessionId, 'Importing wild encounters'),
        request
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectRegionArt,
    (event, input: unknown): ProjectRegionArtView => {
      assertTrustedRenderer(event)
      const { sessionId, variant } = z
        .object({ sessionId: z.string(), variant: z.string().optional() })
        .parse(input)
      const project = getExpansionSession(sessionId)
      return project ? readRegionArtForProject(project, variant) : REGION_ART_UNAVAILABLE
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectRegionArtEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectRegionArtEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error("A region map's artwork is a project's PNG; this session is a ROM")
      return previewProjectRegionArtEdit(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectRegionLayout,
    (event, input: unknown): ProjectRegionLayoutView => {
      assertTrustedRenderer(event)
      const { sessionId, variant } = z
        .object({ sessionId: z.string(), variant: z.string().optional() })
        .parse(input)
      const project = getExpansionSession(sessionId)
      return project ? readRegionLayoutForProject(project, variant) : REGION_LAYOUT_UNAVAILABLE
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectPlaceOnRegionMap,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectPlaceOnRegionMapRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project)
        throw new Error("The region map grid is a project's header; this session is a ROM")
      return previewPlaceOnRegionMap(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectFlyableRequirements,
    (event, input: unknown): ProjectFlyableRequirements => {
      assertTrustedRenderer(event)
      const { sessionId, mapSec } = z
        .object({ sessionId: z.string(), mapSec: z.string().min(1) })
        .parse(input)
      const project = getExpansionSession(sessionId)
      if (!project) {
        throw new Error('Fly destinations here come from a project; this session is a ROM')
      }
      return readFlyableRequirements(project, mapSec)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectMakeFlyable,
    (event, input: unknown): ProjectMakeFlyablePreview => {
      assertTrustedRenderer(event)
      const request = projectMakeFlyableRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) {
        throw new Error('Fly destinations here come from a project; this session is a ROM')
      }
      return previewMakeFlyable(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.describeProjectSpriteSheets,
    (event, input: unknown): ProjectSpriteSheetsView => {
      assertTrustedRenderer(event)
      const request = projectSpriteReadRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      return project ? describeSpriteSheetsForProject(project, request) : SPRITE_SHEETS_UNAVAILABLE
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectSpriteSheet,
    (event, input: unknown): ProjectSpriteSheetData => {
      assertTrustedRenderer(event)
      const request = projectSpriteReadRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) throw new Error('Sprite sheets here come from a project; this session is a ROM')
      return readSpriteSheetForProject(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectSpriteEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectSpriteEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) throw new Error('Sprite sheets here come from a project; this session is a ROM')
      return previewProjectSpriteEdit(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readProjectFlyDestinations,
    (event, input: unknown): ProjectFlyDestinationsView => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      return project ? readFlyDestinationsForProject(project) : FLY_DESTINATIONS_UNAVAILABLE
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectFlyDestinationEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectFlyDestinationEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) {
        throw new Error(
          "Fly destinations here come from a project's region_map.c; this session is a ROM"
        )
      }
      return previewProjectFlyDestinationEdit(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.searchProjectText,
    (event, input: unknown): ProjectTextSearchResult => {
      assertTrustedRenderer(event)
      const request = projectTextSearchRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      return project ? searchTextForProject(project, request) : PROJECT_TEXT_UNAVAILABLE
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewProjectTextEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = projectTextEditRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (!project) {
      throw new Error("Text here comes from a project's sources; this session is a ROM")
    }
    return previewProjectTextEdit(project, request)
  })

  const dataTableKindSchema = z.enum(['species', 'items', 'moves', 'abilities', 'types'])

  ipcMain.handle(
    IPC_CHANNELS.inspectProjectDataField,
    (event, input: unknown): ProjectDataFieldInspection => {
      assertTrustedRenderer(event)
      const { sessionId, kind, entry, field } = z
        .object({
          sessionId: z.string(),
          kind: dataTableKindSchema,
          entry: z.string().min(1),
          field: z.string().min(1)
        })
        .parse(input)
      const project = getExpansionSession(sessionId)
      if (!project) {
        throw new Error("These tables are a project's C source; this session is a ROM")
      }
      return inspectProjectDataField(project, kind, entry, field)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectDataTableEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectDataTableEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) {
        throw new Error("These tables are a project's C source; this session is a ROM")
      }
      return previewProjectDataTableEdit(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectEncounterEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = projectEncounterEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      // Throws rather than falling through. A ROM's encounter tables are bytes
      // and have their own editor; this one writes a JSON file that a ROM
      // session does not have.
      if (!project) {
        throw new Error("Wild encounters here come from a project's JSON; this session is a ROM")
      }
      return previewProjectEncounterEdit(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewProjectTrainerEdit,
    (event, input: unknown): ProjectTrainerEditPreview => {
      assertTrustedRenderer(event)
      const request = projectTrainerEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      // Throws rather than falling through: a ROM has no `.party` files, and
      // the trainers a ROM does have are a different editor entirely.
      if (!project) {
        throw new Error("Trainers live in a project's .party files; this session is a ROM")
      }
      return previewProjectTrainerEdit(project, request)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readProjectTrainers, (event, input: unknown): ProjectTrainersView => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (!project) {
      throw new Error("Trainers come from a project's .party files; this session is a ROM")
    }
    // The reader declares its arrays readonly, which is right for a reader
    // and not what a zod-inferred payload type is. Widening here keeps the
    // reader honest about not mutating rather than loosening it to match.
    return readProjectTrainers(project) as ProjectTrainersView
  })

  /**
   * The five migration channels.
   *
   * Each resolves the session as a *project* and says so plainly when it is
   * not, rather than returning an empty result. A ROM session reaching here is
   * a person on the wrong document, and "this is a ROM" is the answer that gets
   * them unstuck; an empty list reads as a project with nothing in it.
   */
  const migrationRequestSchema = z.object({
    sessionId: z.string(),
    romPath: z.string(),
    group: z.number().int().min(0),
    number: z.number().int().min(0)
  })

  const projectFor = (sessionId: string, what: string): ExpansionDocumentSession => {
    const project = getExpansionSession(sessionId)
    if (!project) throw new Error(`${what} needs an open project; this session is a ROM`)
    return project
  }

  ipcMain.handle(
    IPC_CHANNELS.openMigrationSource,
    async (event, input: unknown): Promise<MigrationSource | null> => {
      assertTrustedRenderer(event)
      const { sessionId, romPath } = z
        .object({ sessionId: z.string(), romPath: z.string().optional() })
        .parse(input)
      projectFor(sessionId, 'Importing from a ROM')

      let chosen = romPath
      if (!chosen) {
        const selection = await dialog.showOpenDialog({
          title: 'Choose the ROM to migrate from',
          filters: [{ name: 'Game Boy Advance ROM', extensions: ['gba'] }],
          properties: ['openFile']
        })
        chosen = selection.filePaths[0]
        if (selection.canceled || !chosen) return null
      }

      return openMigrationSource(chosen)
    }
  )

  ipcMain.handle(IPC_CHANNELS.planProjectMapImport, (event, input: unknown): MapImportPlanView => {
    assertTrustedRenderer(event)
    const { sessionId, romPath, group, number } = migrationRequestSchema.parse(input)
    return planProjectMapImport(projectFor(sessionId, 'Importing a map'), romPath, group, number)
  })

  ipcMain.handle(IPC_CHANNELS.commitProjectMapImport, (event, input: unknown): MapImportResult => {
    assertTrustedRenderer(event)
    const parsed = migrationRequestSchema.extend({ overwrite: z.boolean() }).parse(input)
    return commitProjectMapImport(
      projectFor(parsed.sessionId, 'Importing a map'),
      parsed.romPath,
      parsed.group,
      parsed.number,
      parsed.overwrite
    )
  })

  ipcMain.handle(IPC_CHANNELS.checkProject, (event, input: unknown): ProjectCheckView => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    return checkProjectForSession(projectFor(sessionId, 'Checking a project'))
  })

  ipcMain.handle(
    IPC_CHANNELS.normalizeProjectMaps,
    (event, input: unknown): ProjectNormalizeView => {
      assertTrustedRenderer(event)
      const { sessionId, apply } = z
        .object({ sessionId: z.string(), apply: z.boolean() })
        .parse(input)
      return normalizeProjectMaps(projectFor(sessionId, 'Normalising a project'), apply)
    }
  )

  ipcMain.handle(IPC_CHANNELS.listMaps, (event, input: unknown): MapList => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return listMapsForExpansion(project)
    return listMapsForSession(requireDocumentSession(sessionId))
  })

  ipcMain.handle(IPC_CHANNELS.readMapProblems, (event, input: unknown): MapProblemsReport => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const problemsIn = getExpansionSession(sessionId)
    if (problemsIn) {
      return mapProblemsReportSchema.parse(inspectProjectMapProblems(problemsIn))
    }
    const session = requireDocumentSession(sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined

    if (!profile) {
      return mapProblemsReportSchema.parse({
        status: 'unavailable',
        reason: profileMatch.id
          ? `No map profile is registered for ${profileMatch.id}`
          : (profileMatch.reasons[0] ?? 'This ROM has no recognised map profile'),
        scannedMaps: 0,
        problems: []
      })
    }

    return mapProblemsReportSchema.parse(inspectMapProblems(session.image, profile))
  })

  ipcMain.handle(IPC_CHANNELS.readOverworldAtlas, (event, input: unknown): OverworldAtlas => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)

    const project = getExpansionSession(sessionId)
    if (project) return readOverworldAtlasForProject(project)

    const session = requireDocumentSession(sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined

    if (!profile) {
      return overworldAtlasSchema.parse({
        status: 'unavailable',
        reason: profileMatch.id
          ? `No overworld profile is registered for ${profileMatch.id}`
          : profileMatch.reasons[0],
        graphics: [],
        palettes: [],
        runtimeGraphicsIdBase: 240,
        issues: []
      })
    }

    return buildOverworldAtlas(session.image, profile)
  })

  ipcMain.handle(
    IPC_CHANNELS.previewOverworldSpriteEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = overworldSpriteEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (project) return previewProjectOverworldSpriteEdit(project, request)
      return previewOverworldSpriteEdit(request)
    }
  )

  /**
   * A new character out of an existing one — a project's answer to the copy the
   * ROM foundry has always had to print, that creating an id "remains a
   * separate allocation workflow". There is no ROM half: the ceilings that
   * sentence describes are what a ROM's fixed tables are, so a session that is
   * not a project is told so rather than given half an answer.
   */
  ipcMain.handle(
    IPC_CHANNELS.previewOverworldCharacterCreate,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = overworldCharacterCreateRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) {
        throw new Error(
          'Saving a new character writes source files. The open document is a ROM, whose ' +
            'graphics ids and palettes are fixed tables.'
        )
      }
      return previewProjectOverworldCharacterCreate(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.exportOverworldCharacterRecipe,
    async (event, input: unknown): Promise<OverworldCharacterExportFileResult> => {
      assertTrustedRenderer(event)
      return exportOverworldCharacter('recipe', overworldCharacterExportRequestSchema.parse(input))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.exportOverworldCharacterPng,
    async (event, input: unknown): Promise<OverworldCharacterExportFileResult> => {
      assertTrustedRenderer(event)
      return exportOverworldCharacter('png', overworldCharacterExportRequestSchema.parse(input))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.exportOverworldDecompBundle,
    async (event, input: unknown): Promise<OverworldCharacterExportFileResult> => {
      assertTrustedRenderer(event)
      return exportOverworldCharacter(
        'decomp-bundle',
        overworldCharacterExportRequestSchema.parse(input)
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewOverworldFrameGrowth,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = overworldFrameGrowthRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
      }

      const { survey } = textEditContextFor(session, mapProfile, tableProfile)
      const changeSet = planOverworldFrameGrowth(
        session.image,
        mapProfile,
        {
          graphicsId: request.graphicsId,
          frames: request.frames,
          animations: request.animations,
          acceptSharedGraphics: request.acceptSharedGraphics
        },
        { survey }
      )
      session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
      return createChangeSetPreview(changeSet, true, null)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.exportOverworldCharacterBundle,
    async (event, input: unknown): Promise<OverworldCharacterExportFileResult> => {
      assertTrustedRenderer(event)
      return exportOverworldCharacter(
        'character-bundle',
        overworldCharacterExportRequestSchema.parse(input)
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.openOverworldCharacterRecipe,
    async (event): Promise<OverworldCharacterRecipeOpenResult> => {
      assertTrustedRenderer(event)
      const selection = await dialog.showOpenDialog({
        title: 'Open overworld character recipe',
        properties: ['openFile'],
        filters: [{ name: 'Gen III Studio character recipe', extensions: ['json'] }]
      })
      const filePath = selection.filePaths[0]
      if (selection.canceled || !filePath) {
        return overworldCharacterRecipeOpenSchema.parse({
          status: 'cancelled',
          reason: '',
          filePath: '',
          recipe: null
        })
      }

      try {
        const details = await stat(filePath)
        if (details.size > MAX_OVERWORLD_RECIPE_BYTES) {
          throw new OverworldExportUnavailableError(
            `Character recipes may not exceed ${MAX_OVERWORLD_RECIPE_BYTES} bytes.`
          )
        }
        const recipe = parseOverworldCharacterRecipeText(await readFile(filePath, 'utf8'))
        return overworldCharacterRecipeOpenSchema.parse({
          status: 'ready',
          reason: '',
          filePath,
          recipe
        })
      } catch (cause) {
        return overworldCharacterRecipeOpenSchema.parse({
          status: 'unavailable',
          reason: errorMessage(cause),
          filePath,
          recipe: null
        })
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.exportCutscene,
    async (event, input: unknown): Promise<CutsceneExportFileResult> => {
      assertTrustedRenderer(event)
      const request = cutsceneExportRequestSchema.parse(input)
      requireDocumentSession(request.sessionId)
      const script = request.format === 'pokeemerald-script'
      const selection = await dialog.showSaveDialog({
        title: script ? 'Export pokeemerald cutscene scaffold' : 'Save Cutscene Director document',
        defaultPath: `${safeCutsceneFileName(request.document.title)}.${script ? 'inc' : 'cutscene.json'}`,
        filters: script
          ? [{ name: 'pokeemerald event script', extensions: ['inc'] }]
          : [{ name: 'Gen III Studio cutscene', extensions: ['json'] }]
      })
      if (selection.canceled || !selection.filePath) {
        return cutsceneExportFileSchema.parse({
          status: 'cancelled',
          reason: '',
          filePath: ''
        })
      }
      try {
        const contents = script
          ? compilePokeemeraldCutscene(request)
          : serializeCutsceneDocument(cutsceneDocumentSchema.parse(request.document))
        await writeFile(selection.filePath, contents, 'utf8')
        return cutsceneExportFileSchema.parse({
          status: 'saved',
          reason: '',
          filePath: selection.filePath
        })
      } catch (cause) {
        return cutsceneExportFileSchema.parse({
          status: 'unavailable',
          reason: errorMessage(cause),
          filePath: selection.filePath
        })
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewCutsceneScript,
    (event, input: unknown): CutsceneScriptPreview => {
      assertTrustedRenderer(event)
      const request = cutsceneExportRequestSchema.parse(input)
      requireDocumentSession(request.sessionId)
      const script = compilePokeemeraldCutscene(request)
      return cutsceneScriptPreviewSchema.parse({
        script,
        lineCount: script.split('\n').length
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewCutsceneInstall, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = cutsceneInstallRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    if (!profileMatch.id)
      throw new Error(profileMatch.reasons.at(-1) ?? 'This ROM profile is not supported.')
    const mapProfile = MAP_PROFILE_REGISTRY.get(profileMatch.id)
    const tableProfile = TABLE_PROFILE_REGISTRY.get(profileMatch.id)
    if (!mapProfile || !tableProfile) {
      throw new Error('This ROM has no complete profile for safe cutscene placement.')
    }
    // Anchor-resolved, so a hack that moved its song table is validated
    // against where the table actually is, not the baseline address.
    const songDetails = resolveWholeTableProfile(session.image, tableProfile).songDetails
    for (const cue of request.document.cues) {
      if (cue.kind !== 'music') continue
      if (!songDetails || cue.songId >= songDetails.slotCount) {
        throw new Error(`Song ${cue.songId} is outside this ROM profile's song table.`)
      }
      if (!readSong(session.image, songDetails.tableOffset, cue.songId).header) {
        throw new Error(`Song ${cue.songId} is reserved or unreadable in this ROM.`)
      }
    }
    const claims = collectClaimedSpans(session.image, { mapProfile, tableProfile }).claims
    const pointerScan = RomPointerScan.of(session.image)
    const survey = surveyFreeSpace(session.image, { claims, fillByte: 0xff, pointerScan })
    const plan = planCutsceneInstall(
      session.image,
      mapProfile,
      {
        group: request.document.map.group,
        number: request.document.map.number,
        eventIndex: request.eventIndex,
        expectedScriptPointer: request.expectedScriptPointer
      },
      request.document,
      { claims, pointerScan, survey }
    )
    session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(plan.changeSet, true, null)
  })

  ipcMain.handle(IPC_CHANNELS.openCutscene, async (event): Promise<CutsceneOpenResult> => {
    assertTrustedRenderer(event)
    const selection = await dialog.showOpenDialog({
      title: 'Open Cutscene Director document',
      properties: ['openFile'],
      filters: [{ name: 'Gen III Studio cutscene', extensions: ['json'] }]
    })
    const filePath = selection.filePaths[0]
    if (selection.canceled || !filePath) {
      return cutsceneOpenResultSchema.parse({
        status: 'cancelled',
        reason: '',
        filePath: '',
        document: null
      })
    }
    try {
      const details = await stat(filePath)
      if (details.size > MAX_CUTSCENE_DOCUMENT_BYTES) {
        throw new Error(`Cutscene documents may not exceed ${MAX_CUTSCENE_DOCUMENT_BYTES} bytes.`)
      }
      return cutsceneOpenResultSchema.parse({
        status: 'ready',
        reason: '',
        filePath,
        document: parseCutsceneDocumentText(await readFile(filePath, 'utf8'))
      })
    } catch (cause) {
      return cutsceneOpenResultSchema.parse({
        status: 'unavailable',
        reason: errorMessage(cause),
        filePath,
        document: null
      })
    }
  })

  ipcMain.handle(IPC_CHANNELS.readMapRender, (event, input: unknown): MapRender => {
    assertTrustedRenderer(event)
    const { sessionId, group, number } = mapRenderRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return readMapRenderForExpansion(project, group, number)
    return readMapRenderForSession(requireDocumentSession(sessionId), { group, number })
  })

  ipcMain.handle(IPC_CHANNELS.readScript, (event, input: unknown): ScriptView => {
    assertTrustedRenderer(event)
    const { sessionId, pointer } = scriptRequestSchema.parse(input)
    const session = requireDocumentSession(sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    return readScriptForSession(session, pointer, tableProfile ?? null)
  })

  ipcMain.handle(IPC_CHANNELS.readScriptNameTables, (event, input: unknown): ScriptNameTables => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const session = requireDocumentSession(sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    return readScriptNameTablesForSession(session, tableProfile ?? null)
  })

  ipcMain.handle(
    IPC_CHANNELS.chooseStoryReferenceRom,
    async (event, input: unknown): Promise<StoryReferenceResult> => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const selection = await dialog.showOpenDialog({
        title: 'Choose clean Pokémon Emerald reference ROM',
        defaultPath: app.getPath('downloads'),
        properties: ['openFile'],
        filters: [{ name: 'Game Boy Advance ROM', extensions: ['gba'] }]
      })
      const filePath = selection.filePaths[0]
      if (selection.canceled || !filePath) {
        return storyReferenceSchema.parse({ status: 'cancelled', reason: '', fileName: '' })
      }

      const bytes = await readFile(filePath)
      const sha1 = createHash('sha1').update(bytes).digest('hex')
      if (sha1 !== EMERALD_US_IDENTITY.sha1) {
        return storyReferenceSchema.parse({
          status: 'unavailable',
          reason: `That file is not the verified clean Emerald US image (SHA-1 ${sha1}).`,
          fileName: basename(filePath)
        })
      }

      const session = requireDocumentSession(sessionId)
      storyReferences.set(session, {
        fileName: basename(filePath),
        image: RomImage.from(new Uint8Array(bytes))
      })
      return storyReferenceSchema.parse({
        status: 'ready',
        reason: '',
        fileName: basename(filePath)
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.readStoryDocument, (event, input: unknown): StoryDocumentResult => {
    assertTrustedRenderer(event)
    const request = storyExportRequestSchema.parse(input)
    return storyDocumentForSession(requireDocumentSession(request.sessionId), request)
  })

  ipcMain.handle(
    IPC_CHANNELS.exportStoryDocument,
    async (event, input: unknown): Promise<StoryExportFileResult> => {
      assertTrustedRenderer(event)
      const request = storyExportRequestSchema.parse(input)
      const document = storyDocumentForSession(requireDocumentSession(request.sessionId), request)
      if (document.status === 'unavailable') {
        return storyExportFileSchema.parse({
          status: 'unavailable',
          reason: document.reason,
          filePath: '',
          mapCount: 0,
          sceneCount: 0,
          dialogueCount: 0
        })
      }

      const fileName = `${document.title.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-|-$/gu, '')}.md`
      const selection = await dialog.showSaveDialog({
        title: 'Export dialogue and story',
        defaultPath: fileName,
        filters: [{ name: 'Markdown', extensions: ['md'] }]
      })
      if (selection.canceled || !selection.filePath) {
        return storyExportFileSchema.parse({
          status: 'cancelled',
          reason: '',
          filePath: '',
          mapCount: document.mapCount,
          sceneCount: document.sceneCount,
          dialogueCount: document.dialogueCount
        })
      }

      await writeFile(selection.filePath, document.markdown, 'utf8')
      return storyExportFileSchema.parse({
        status: 'saved',
        reason: '',
        filePath: selection.filePath,
        mapCount: document.mapCount,
        sceneCount: document.sceneCount,
        dialogueCount: document.dialogueCount
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewScriptTextEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = scriptTextEditRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined

    if (!mapProfile || !tableProfile) {
      throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
    }

    const context = textEditContextFor(session, mapProfile, tableProfile)
    const outcome = planScriptTextEdit(
      session.image,
      {
        scriptPointer: request.scriptPointer,
        textPointer: request.textPointer,
        text: request.text,
        describedBy: 'this line'
      },
      context
    )

    // A refusal is an ordinary answer, but it has to reach the user as one
    // they can act on rather than as a silent no-op.
    if (isTextEditRefusal(outcome)) throw new Error(outcome.refusal.detail)

    stageTextEdit(session, outcome.plan)
    return createChangeSetPreview(
      outcome.plan.changeSet,
      outcome.plan.authorization.canApply,
      outcome.plan.authorization.blockedReason
    )
  })

  ipcMain.handle(
    IPC_CHANNELS.previewScriptOperandEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = scriptOperandEditRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)

      // A refusal here is a thrown Error rather than a refusal object — the
      // same convention `planEvolutionEdit` uses for a plain fixed-width
      // in-place write with no allocator and no consumer set to report.
      const plan = planScriptOperandEdit(session.image, {
        scriptPointer: request.scriptPointer,
        commandOffset: request.commandOffset,
        operandKey: request.operandKey,
        value: request.value
      })

      session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
      return createChangeSetPreview(plan.changeSet, true, null)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewScriptPointerRetarget,
    (event, input: unknown): ScriptPointerRetargetPreview => {
      assertTrustedRenderer(event)
      const request = scriptPointerRetargetRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)

      const plan = planScriptPointerRetarget(session.image, {
        scriptPointer: request.scriptPointer,
        commandOffset: request.commandOffset,
        operandKey: request.operandKey,
        targetKind: request.targetKind,
        newTarget: request.newTarget
      })

      session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
      return scriptPointerRetargetPreviewSchema.parse({
        ...createChangeSetPreview(plan.changeSet, true, null),
        target: plan.target
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.proposeMapCollision,
    (event, input: unknown): CollisionProposalView => {
      assertTrustedRenderer(event)
      const request = collisionProposalRequestSchema.parse(input)
      if (getExpansionSession(request.sessionId)) {
        // Not a gap to paper over. The evidence is every painted cell in the
        // ROM; a project's equivalent is its own map files, and nothing reads
        // them as a corpus yet. Guessing from the 60 maps one session happens
        // to have open would be a worse answer than none.
        throw new Error(
          'Filling collision from blocks reads every painted cell in a ROM as its evidence. ' +
            'A project has no such corpus read yet — paint the permissions, or open the ROM.'
        )
      }
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!profile)
        throw new Error('This ROM has no map profile, so nothing can be learned from it.')
      const knowledge = learnCollisions(session.image, profile)
      const proposal = proposeMapCollision(
        session.image,
        profile,
        { group: request.group, number: request.number },
        knowledge
      )
      return { ...proposal, edits: [...proposal.edits] }
    }
  )

  ipcMain.handle(IPC_CHANNELS.auditMapPermissions, (event, input: unknown): PermissionAuditView => {
    assertTrustedRenderer(event)
    const request = mapRenderRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!profile) throw new Error('No map profile is registered for this ROM')

    // Learned per read rather than cached: one pass over every map, about a
    // tenth of a second, and a cache would go stale the moment anything was
    // painted — which is exactly when the answer matters.
    const knowledge = learnCollisions(session.image, profile)
    const audit = auditMapPermissions(
      session.image,
      profile,
      { group: request.group, number: request.number },
      knowledge
    )

    return {
      findings: audit.findings.map((finding) => ({
        metatileId: finding.metatileId,
        expected: finding.expected,
        found: finding.found,
        share: finding.share,
        samples: finding.samples,
        cells: finding.cells,
        examples: finding.examples.map((cell) => ({ x: cell.x, y: cell.y }))
      })),
      unknownCells: audit.unknownCells,
      ambiguousCells: audit.ambiguousCells,
      checkedCells: audit.checkedCells,
      learnedFromMaps: knowledge.mapsRead,
      learnedFromCells: knowledge.cellsRead
    }
  })

  ipcMain.handle(IPC_CHANNELS.readHealLocations, (event, input: unknown): HealLocationSummary[] => {
    assertTrustedRenderer(event)
    const request = sessionRequestSchema.parse(input)
    const healProject = getExpansionSession(request.sessionId)
    if (healProject) return readHealLocationSummariesForProject(healProject)
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!profile) throw new Error('No map profile is registered for this ROM')

    // Named the same way the tree names them, rather than resolved a second
    // way that could disagree with what the person is looking at.
    const names = new Map(
      summarizeMaps(session.image, profile).maps.map((map) => [
        `${map.key.group}.${map.key.number}`,
        map.regionName
      ])
    )
    return readHealLocations(session.image, profile).locations.map((location) => ({
      index: location.index,
      group: location.map.group,
      number: location.map.number,
      mapName: names.get(`${location.map.group}.${location.map.number}`) ?? '',
      x: location.x,
      y: location.y
    }))
  })

  ipcMain.handle(
    IPC_CHANNELS.previewHealLocationEdit,
    (event, input: unknown): HealLocationEditPreview => {
      assertTrustedRenderer(event)
      const request = healLocationEditRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!profile) throw new Error('No map profile is registered for this ROM')

      // Six bytes over an existing record: no allocation, so no free-space
      // context and nothing to repoint.
      const planned = planHealLocationEdit(session.image, profile, {
        index: request.index,
        map: { group: request.group, number: request.number },
        x: request.x,
        y: request.y
      })

      session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
      return {
        ...createChangeSetPreview(planned.changeSet, true, null),
        outsideMap: planned.outsideMap
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.readPrefabs, (event, input: unknown): MapPrefab[] => {
    assertTrustedRenderer(event)
    const request = sessionRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return readProjectPrefabs(project.rootPath)
    return prefabsFor(requireDocumentSession(request.sessionId))
  })

  ipcMain.handle(IPC_CHANNELS.savePrefab, async (event, input: unknown): Promise<MapPrefab[]> => {
    assertTrustedRenderer(event)
    const request = savePrefabRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return writeProjectPrefab(project.rootPath, request.name, request.prefab)
    const session = requireDocumentSession(request.sessionId)

    // Prefabs are project metadata, not ROM bytes: they belong beside the file
    // and survive a Save As, exactly as flag and variable names do.
    session.setPrefab(request.name, request.prefab)
    await writeProjectSidecar(session.filePath, session.projectSidecar)
    return prefabsFor(session)
  })

  ipcMain.handle(IPC_CHANNELS.setProjectName, async (event, input: unknown): Promise<void> => {
    assertTrustedRenderer(event)
    const request = setProjectNameRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)

    session.setProjectName(request.kind, request.id, request.name)
    // Persisted before the resolver invalidates, so a read that lands between
    // the two still sees a consistent pair rather than a name that resolves
    // in-memory but would not survive a reopen.
    await writeProjectSidecar(session.filePath, session.projectSidecar)
    invalidateResolver(session)
  })

  ipcMain.handle(IPC_CHANNELS.readScriptNameSprites, (event, input: unknown): ScriptNameSprites => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    return scriptNameSpritesFor(requireDocumentSession(sessionId))
  })

  ipcMain.handle(
    IPC_CHANNELS.readProjectScripts,
    (event, input: unknown): readonly ProjectScriptEntry[] => {
      assertTrustedRenderer(event)
      const sessionId = z.string().parse(input)
      const session = requireDocumentSession(sessionId)
      return [...session.projectSidecar.scripts]
        .map(([pointer, name]) => projectScriptEntrySchema.parse({ pointer, name }))
        .sort((a, b) => a.pointer - b.pointer)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readScriptBlockCommands,
    (event, input: unknown): ScriptBlockCommandsView => {
      assertTrustedRenderer(event)
      const request = scriptBlockRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      return readScriptBlockCommandsForSession(session, request.scriptPointer, request.blockOffset)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewScriptBlockRecompile,
    (event, input: unknown): ScriptBlockRecompilePreview => {
      assertTrustedRenderer(event)
      const request = scriptBlockRecompileRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
      }

      // A refusal here is a thrown Error, the same convention every other
      // script write in this file uses. `context` is only consulted when the
      // new commands don't fit the block's original length — a same-length
      // recompile ignores it entirely.
      const { claimed, pointerScan, survey } = textEditContextFor(session, mapProfile, tableProfile)
      const plan = planScriptBlockRecompile(
        session.image,
        {
          scriptPointer: request.scriptPointer,
          blockOffset: request.blockOffset,
          commands: request.commands
        },
        { claimed, pointerScan, survey, corpusGraph: corpusScriptGraphFor(session, mapProfile) }
      )

      session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
      return scriptBlockRecompilePreviewSchema.parse({
        ...createChangeSetPreview(plan.changeSet, true, null),
        strategy: plan.strategy,
        pointer: plan.pointer
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewScriptCreate, (event, input: unknown): ScriptCreatePreview => {
    assertTrustedRenderer(event)
    const request = scriptCreateRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!mapProfile || !tableProfile) {
      throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
    }

    const { survey, pointerScan } = textEditContextFor(session, mapProfile, tableProfile)
    const plan = planScriptCreate(
      session.image,
      { blocks: request.blocks },
      {
        survey,
        minOffset: request.dynamicOffset ?? undefined,
        repoint:
          request.rewriteOf === null || request.rewriteOf === undefined
            ? undefined
            : { from: request.rewriteOf, scan: pointerScan }
      }
    )

    session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
    return scriptCreatePreviewSchema.parse({
      ...createChangeSetPreview(plan.changeSet, true, null),
      pointer: plan.pointer,
      repointedCount: plan.repointedOffsets.length
    })
  })

  ipcMain.handle(
    IPC_CHANNELS.previewDialogueCreate,
    (event, input: unknown): DialogueCreatePreview => {
      assertTrustedRenderer(event)
      const request = dialogueCreateRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
      }

      const { survey } = textEditContextFor(session, mapProfile, tableProfile)
      const plan = planDialogueCreate(session.image, { text: request.text }, { survey })

      session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
      return dialogueCreatePreviewSchema.parse({
        ...createChangeSetPreview(plan.changeSet, true, null),
        pointer: plan.pointer,
        decoded: plan.decoded
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readScriptTrainers,
    (event, input: unknown): ScriptTrainerReference[] => {
      assertTrustedRenderer(event)
      const request = scriptTrainersRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (project) {
        const directory = project.groups.groups[request.group]?.[request.number]
        if (!directory) return []
        const map = project.map(directory)
        const raw = map.objectEvents[request.eventIndex] as Record<string, unknown> | undefined
        const label = typeof raw?.script === 'string' ? raw.script : ''
        if (label === '' || label === '0x0') return []
        return readProjectScriptTrainers(project, map.name, label)
      }

      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile) return []
      const descriptor = readMapIndex(session.image, mapProfile).get({
        group: request.group,
        number: request.number
      })
      if (!descriptor) return []
      const object = readMapEvents(session.image, descriptor.header).objects[request.eventIndex]
      if (!object || object.script === 0) return []
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      return romScriptTrainers(readScriptForSession(session, object.script, tableProfile ?? null))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewTrainerCreateAndInstall,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = trainerCreateAndInstallRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) {
        // Not a gap to fill later. A ROM's `gTrainers` is a fixed table: one
        // more record means growing and repointing it, with every reference
        // found first. That is a different operation with different ways to
        // lose data, and pretending otherwise here would hide it.
        throw new Error(
          'Making a brand new trainer needs a decomp project. A ROM has a fixed trainer table, ' +
            'so a new record means growing and repointing it — choose an existing battle instead.'
        )
      }
      return previewProjectTrainerCreateAndInstall(project, request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readTrainerCreationOptions,
    (event, input: unknown): TrainerCreationOptions => {
      assertTrustedRenderer(event)
      const sessionId = z.string().parse(input)
      const project = getExpansionSession(sessionId)
      if (!project) {
        return {
          available: false,
          unavailableReason:
            'This is a ROM. Its trainer table is a fixed size, so a new record means growing and ' +
            'repointing it — choose an existing battle instead.',
          nextId: 0,
          headroom: 0,
          classes: [],
          pics: [],
          music: [],
          ai: [],
          genders: [],
          species: [],
          records: []
        }
      }
      return readProjectTrainerCreationOptions(project)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewTrainerEventLogicInstall,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = trainerEventLogicInstallRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (project) return previewProjectTrainerEventLogicInstall(project, request)
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      if (!profileMatch.id)
        throw new Error(profileMatch.reasons.at(-1) ?? 'This ROM profile is not supported.')
      const mapProfile = MAP_PROFILE_REGISTRY.get(profileMatch.id)
      const tableProfile = TABLE_PROFILE_REGISTRY.get(profileMatch.id)
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no complete map and table profile for safe script placement.')
      }

      // A recipe may only reference a trainer record that this exact image can
      // decode. This prevents a stale or hand-authored numeric id becoming a
      // script pointer to a record outside the profiled table.
      requireReadyTableReader(session, 'trainers').readEntityById(`trainers:${request.trainerId}`)
      const claims = collectClaimedSpans(session.image, { mapProfile, tableProfile }).claims
      const pointerScan = RomPointerScan.of(session.image)
      const survey = surveyFreeSpace(session.image, {
        claims,
        fillByte: 0xff,
        pointerScan
      })
      const plan = planTrainerEventLogicInstall(
        session.image,
        mapProfile,
        {
          group: request.group,
          number: request.number,
          eventIndex: request.eventIndex,
          expectedScriptPointer: request.expectedScriptPointer
        },
        {
          trainerId: request.trainerId,
          introText: request.introText,
          defeatText: request.defeatText,
          afterText: request.afterText,
          sightRange: request.sightRange
        },
        { claims, pointerScan, survey }
      )
      session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
      return createChangeSetPreview(plan.changeSet, true, null)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewTrainerPartyEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = trainerPartyEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (project) return previewProjectTrainerPartyEdit(project, request)
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      if (!profileMatch.id)
        throw new Error(profileMatch.reasons.at(-1) ?? 'This ROM profile is not supported.')
      const mapProfile = MAP_PROFILE_REGISTRY.get(profileMatch.id)
      const tableProfile = TABLE_PROFILE_REGISTRY.get(profileMatch.id)
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no complete profile for safe party placement.')
      }
      requireReadyTableReader(session, 'trainers').readEntityById(`trainers:${request.trainerId}`)
      const claims = collectClaimedSpans(session.image, { mapProfile, tableProfile }).claims
      const pointerScan = RomPointerScan.of(session.image)
      const survey = surveyFreeSpace(session.image, { claims, fillByte: 0xff, pointerScan })
      const plan = planTrainerPartyEdit(
        session.image,
        // Extent-resolved, or the recipe validator refuses every species,
        // item, and move past the vanilla counts on an expanded ROM.
        resolveWholeTableProfile(session.image, tableProfile),
        {
          trainerId: request.trainerId,
          expectedPartyPointer: request.expectedPartyPointer,
          expectedPartyFlags: request.expectedPartyFlags,
          expectedPartySize: request.expectedPartySize
        },
        {
          hasCustomMoves: request.hasCustomMoves,
          hasHeldItems: request.hasHeldItems,
          members: request.members
        },
        { claims, pointerScan, survey }
      )
      session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
      return createChangeSetPreview(plan.changeSet, true, null)
    }
  )

  /**
   * Pictures for values the trainer editor is *considering*, not the ones it
   * holds. Resolved through the same anchored table lookup every reader uses,
   * so a hack that has relocated its sprite tables is followed here too, and
   * every missing table degrades to an empty list rather than an error: a
   * picker without pictures is still a working picker.
   */
  ipcMain.handle(IPC_CHANNELS.readTrainerAssets, (event, input: unknown): TrainerAssetsResult => {
    assertTrustedRenderer(event)
    const request = trainerAssetRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return trainerAssetsSchema.parse(readProjectTrainerAssets(project, request))
    const session = requireDocumentSession(request.sessionId)
    const assets = readTrainerAssets(
      session.image,
      {
        trainerDetails: resolveTableDefinition(session, 'trainers').trainerDetails,
        itemDetails: resolveTableDefinition(session, 'items').itemDetails,
        speciesSprites: resolveTableDefinition(session, 'species').speciesDetails?.sprites
      },
      {
        speciesIds: request.speciesIds,
        itemIds: request.itemIds,
        portraitIds: request.portraitIds
      }
    )
    return trainerAssetsSchema.parse(assets)
  })

  ipcMain.handle(IPC_CHANNELS.listSpeciesRoster, (event, input: unknown): SpeciesRosterEntry[] => {
    assertTrustedRenderer(event)
    const sessionId = z.string().uuid().parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return speciesRosterSchema.parse(listProjectSpeciesRoster(project))
    const reader = requireReadyTableReader(requireDocumentSession(sessionId), 'species')
    if (!(reader instanceof SpeciesTableReader)) return []
    return speciesRosterSchema.parse(reader.roster())
  })

  ipcMain.handle(
    IPC_CHANNELS.readTrainerFieldChoices,
    (event, input: unknown): TrainerFieldChoicesResult => {
      assertTrustedRenderer(event)
      const sessionId = z.string().uuid().parse(input)
      const project = getExpansionSession(sessionId)
      if (project) {
        return trainerFieldChoicesSchema.parse(readProjectTrainerFieldChoices(project))
      }
      const session = requireDocumentSession(sessionId)
      const { trainerDetails, reason } = resolveTableDefinition(session, 'trainers')
      if (!trainerDetails) {
        throw new Error(reason || 'This ROM profile does not describe trainer classes.')
      }
      return trainerFieldChoicesSchema.parse(readTrainerFieldChoices(session.image, trainerDetails))
    }
  )

  ipcMain.handle(IPC_CHANNELS.listSpriteAssets, (event, input: unknown): SpriteAssetList => {
    assertTrustedRenderer(event)
    const { sessionId, kind } = z
      .object({ sessionId: z.string().uuid(), kind: spriteAssetKindSchema })
      .parse(input)
    const project = getExpansionSession(sessionId)
    if (project) {
      if (kind !== 'trainer-portrait') {
        return spriteAssetListSchema.parse({
          status: 'unavailable',
          reason: 'Pokémon project art has its own source-native panel.',
          kind,
          backend: 'project',
          assets: []
        })
      }
      try {
        const assets = listTrainerPortraitAssets(project)
        return spriteAssetListSchema.parse({
          status: 'ready',
          reason: `Read ${assets.length} project trainer portraits`,
          kind,
          backend: 'project',
          assets
        })
      } catch (cause) {
        return spriteAssetListSchema.parse({
          status: 'unavailable',
          reason: cause instanceof Error ? cause.message : String(cause),
          kind,
          backend: 'project',
          assets: []
        })
      }
    }
    const session = requireDocumentSession(sessionId)
    try {
      const assets = listSpriteAssets(session.image, spriteStudioTablesFor(session), kind)
      return spriteAssetListSchema.parse({
        status: 'ready',
        reason: `Read ${assets.length} ${kind} sprites`,
        kind,
        backend: 'rom',
        assets
      })
    } catch (cause) {
      return spriteAssetListSchema.parse({
        status: 'unavailable',
        reason: cause instanceof Error ? cause.message : String(cause),
        kind,
        backend: 'rom',
        assets: []
      })
    }
  })

  ipcMain.handle(IPC_CHANNELS.readSpriteAsset, (event, input: unknown): SpriteAssetDetail => {
    assertTrustedRenderer(event)
    const { sessionId, kind, id } = z
      .object({
        sessionId: z.string().uuid(),
        kind: spriteAssetKindSchema,
        id: z.number().int().nonnegative()
      })
      .parse(input)
    const project = getExpansionSession(sessionId)
    if (project) {
      try {
        if (kind !== 'trainer-portrait') {
          throw new Error('Pokémon project art has its own source-native panel.')
        }
        return spriteAssetDetailSchema.parse(readTrainerPortraitAsset(project, id))
      } catch (cause) {
        return spriteAssetDetailSchema.parse({
          status: 'unavailable',
          reason: cause instanceof Error ? cause.message : String(cause),
          kind,
          id,
          label: `#${id}`,
          backend: 'project',
          graphics: [],
          palettes: []
        })
      }
    }
    const session = requireDocumentSession(sessionId)
    try {
      const detail = readSpriteAssetDetail(session.image, spriteStudioTablesFor(session), kind, id)
      return spriteAssetDetailSchema.parse({
        status: 'ready',
        reason: '',
        kind: detail.kind,
        id: detail.id,
        label: detail.label,
        backend: 'rom',
        graphics: detail.graphics.map((graphic) => ({
          part: graphic.part,
          tiles: toBase64(graphic.tiles),
          width: graphic.width,
          height: graphic.height,
          sharedWithIds: graphic.sharedWithIds
        })),
        palettes: detail.palettes,
        paletteEditable: detail.paletteEditable,
        iconPaletteIndex: detail.iconPaletteIndex,
        iconPaletteCount: detail.iconPaletteCount
      })
    } catch (cause) {
      return spriteAssetDetailSchema.parse({
        status: 'unavailable',
        reason: cause instanceof Error ? cause.message : String(cause),
        kind,
        id,
        label: `#${id}`,
        backend: 'rom',
        graphics: [],
        palettes: []
      })
    }
  })

  /**
   * Stages a battle-sprite replacement through the ordinary document lifecycle.
   *
   * The pure planner owns compression, ownership, sharing, relocation, and the
   * candidate readback; this boundary resolves the anchored tables, hands it
   * the same claims-and-operands context every text edit uses, and stages the
   * proven ChangeSet.
   */
  ipcMain.handle(
    IPC_CHANNELS.previewSpriteAssetEdit,
    (event, input: unknown): SpriteAssetEditResult => {
      assertTrustedRenderer(event)
      const request = spriteAssetEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (project) {
        return spriteAssetEditResultSchema.parse(
          previewProjectTrainerPortraitEdit(project, request)
        )
      }
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no allocation profile for safely placing sprite data')
      }
      const context = textEditContextFor(session, mapProfile, tableProfile)
      const plan = planSpriteAssetEdit(
        session.image,
        spriteStudioTablesFor(session),
        {
          kind: request.kind,
          id: request.id,
          graphics: request.graphics.map((graphic) => ({
            part: graphic.part,
            tiles: Uint8Array.from(Buffer.from(graphic.tiles, 'base64'))
          })),
          palettes: request.palettes,
          iconPaletteIndex: request.iconPaletteIndex,
          acceptShared: request.acceptShared
        },
        context
      )
      session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
      return spriteAssetEditResultSchema.parse({
        streams: plan.streams,
        preview: createChangeSetPreview(plan.changeSet, true, null)
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.exportSpriteAssetPng,
    async (event, input: unknown): Promise<SpriteAssetExportFileResult> => {
      assertTrustedRenderer(event)
      return exportSpriteAssetPng(spriteAssetExportRequestSchema.parse(input))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.readLearnsetEntries,
    (event, input: unknown): LearnsetEntriesResult => {
      assertTrustedRenderer(event)
      const { sessionId, species } = z
        .object({ sessionId: z.string().uuid(), species: z.number().int().nonnegative() })
        .parse(input)
      const project = getExpansionSession(sessionId)
      if (project) return readProjectLearnsetEntries(project, species)
      const session = requireDocumentSession(sessionId)
      const table = resolveLearnsetTable(session)
      if (species >= table.speciesCount) {
        throw new Error(`Species ${species} is out of range for this ROM's species table.`)
      }
      const pointer = session.image.readU32LE(table.pointersOffset + species * 4)
      const offset = new GbaAddressSpace(session.image.size).tryToOffset(pointer)
      if (offset === null) return { species, entries: [], sharedWith: [] }
      const learnset = readLearnset(session.image, offset)
      return {
        species,
        entries: learnset.entries.map((entry) => ({ ...entry })),
        sharedWith: learnsetConsumers(session.image, table, pointer)
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewLearnsetEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    // Parsed inside the project branch instead of here: a project's move ids
    // run past the contract's ROM-shaped `0x1ff`. See `expansion-learnsets.ts`.
    const project = getExpansionSession(
      z.object({ sessionId: z.string().uuid() }).parse(input).sessionId
    )
    if (project) return previewProjectLearnsetEdit(project, input)
    const request = learnsetEditRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!mapProfile || !tableProfile) {
      throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
    }
    const table = resolveLearnsetTable(session)
    if (request.species >= table.speciesCount) {
      throw new Error(`Species ${request.species} is out of range for this ROM's species table.`)
    }
    const context = textEditContextFor(session, mapProfile, tableProfile)
    const outcome = planLearnsetEdit(
      session.image,
      {
        species: request.species,
        entries: request.entries,
        table,
        policy: request.acceptShared ? 'accepted-shared' : 'exclusive'
      },
      context
    )

    // A refusal is an ordinary answer, but it has to reach the user as one
    // they can act on rather than as a silent no-op.
    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    stageOwnedPayload(session, outcome.plan)
    return createChangeSetPreview(
      outcome.plan.changeSet,
      outcome.plan.authorization.canApply,
      outcome.plan.authorization.blockedReason
    )
  })

  ipcMain.handle(IPC_CHANNELS.previewLearnsetDetach, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = previewLearnsetDetachRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return previewProjectLearnsetDetach(project, request)
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!mapProfile || !tableProfile) {
      throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
    }
    const table = resolveLearnsetTable(session)
    if (request.species >= table.speciesCount) {
      throw new Error(`Species ${request.species} is out of range for this ROM's species table.`)
    }
    const context = textEditContextFor(session, mapProfile, tableProfile)
    const outcome = planLearnsetDetach(session.image, { species: request.species, table }, context)

    if (isMoveRefusal(outcome)) throw new Error(outcome.refusal.detail)

    stageMove(session, outcome.move)
    return createChangeSetPreview(
      outcome.move.changeSet,
      outcome.move.authorization.canApply,
      outcome.move.authorization.blockedReason
    )
  })

  ipcMain.handle(
    IPC_CHANNELS.readEvolutionSlots,
    (event, input: unknown): EvolutionEntriesResult => {
      assertTrustedRenderer(event)
      const { sessionId, species } = z
        .object({ sessionId: z.string().uuid(), species: z.number().int().nonnegative() })
        .parse(input)
      const project = getExpansionSession(sessionId)
      if (project) return readProjectEvolutionSlots(project, species)
      const session = requireDocumentSession(sessionId)
      const { table, methodLabels } = resolveEvolutionTable(session)
      if (species >= table.speciesCount) {
        throw new Error(`Species ${species} is out of range for this ROM's species table.`)
      }
      return {
        species,
        slotCount: table.slotCount,
        methodLabels: [...methodLabels],
        slots: readEvolutionSlots(session.image, table, species)
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewEvolutionEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = evolutionEditRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return previewProjectEvolutionEdit(project, request)
    const session = requireDocumentSession(request.sessionId)
    const { table, methodLabels } = resolveEvolutionTable(session)
    const plan = planEvolutionEdit(session.image, {
      species: request.species,
      slots: request.slots,
      table,
      methodCount: methodLabels.length
    })
    session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(plan.changeSet, true, null)
  })

  // Forms — the id table and the change table Mega Evolution, Gigantamax and
  // every other form change live in. A ROM has no counterpart for either, so
  // this is project-only: a ROM session throws a plain sentence rather than
  // reading something a cartridge never had.
  ipcMain.handle(IPC_CHANNELS.readSpeciesForms, (event, input: unknown): SpeciesFormsResult => {
    assertTrustedRenderer(event)
    const { sessionId, species } = z
      .object({ sessionId: z.string().uuid(), species: z.number().int().nonnegative() })
      .parse(input)
    const project = getExpansionSession(sessionId)
    if (!project) {
      throw new Error('Forms are a pokeemerald-expansion feature; a ROM has no form tables.')
    }
    return readProjectSpeciesForms(project, species)
  })

  ipcMain.handle(
    IPC_CHANNELS.previewSpeciesFormsEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const sessionId = z.object({ sessionId: z.string().uuid() }).parse(input).sessionId
      const project = getExpansionSession(sessionId)
      if (!project) {
        throw new Error('Forms are a pokeemerald-expansion feature; a ROM has no form tables.')
      }
      return previewProjectSpeciesFormsEdit(project, input)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewPokedexDescriptionEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = pokedexDescriptionEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (project) {
        return previewProjectPokedexDescriptionEdit(project, request.species, request.text)
      }
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
      }
      const { speciesDetails, speciesEntityCount } = resolveTableDefinition(session, 'species')
      if (!speciesDetails || speciesEntityCount === undefined) {
        throw new Error('This ROM profile does not describe Pokédex entries.')
      }
      if (request.species >= speciesEntityCount) {
        throw new Error(`Species ${request.species} is out of range for this ROM's species table.`)
      }
      const nationalDex =
        request.species < 1
          ? 0
          : session.image.readU16LE(
              speciesDetails.nationalDex.romOffset + (request.species - 1) * 2
            )
      if (nationalDex < 1 || nationalDex >= speciesDetails.pokedex.entryCount) {
        throw new Error(`Species ${request.species} has no Pokédex entry in this ROM.`)
      }
      // §Pokédex row layout: the description pointer sits at +0x10 of each entry.
      const slot =
        speciesDetails.pokedex.romOffset + nationalDex * speciesDetails.pokedex.entryStride + 0x10
      const context = textEditContextFor(session, mapProfile, tableProfile)
      const outcome = planTextReplacement(
        session.image,
        {
          textPointer: session.image.readU32LE(slot),
          owners: [{ offset: slot, describedBy: `Pokédex entry ${nationalDex} description` }],
          text: request.text,
          describedBy: `species ${request.species} Pokédex description`
        },
        context
      )
      if (isTextEditRefusal(outcome)) throw new Error(outcome.refusal.detail)
      stageTextEdit(session, outcome.plan)
      return createChangeSetPreview(
        outcome.plan.changeSet,
        outcome.plan.authorization.canApply,
        outcome.plan.authorization.blockedReason
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewItemDescriptionEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = itemDescriptionEditRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
      }
      const { definition, itemDetails } = resolveTableDefinition(session, 'items')
      const itemsSource = definition?.sources.find((source) => source.id === 'items')
      if (!definition || !itemDetails || !itemsSource) {
        throw new Error('This ROM profile does not describe item descriptions.')
      }
      if (request.item >= definition.entityCount) {
        throw new Error(`Item ${request.item} is out of range for this ROM's item table.`)
      }
      const slot =
        itemsSource.romOffset +
        request.item * itemsSource.entryStride +
        itemDetails.descriptionPointerOffset
      const context = textEditContextFor(session, mapProfile, tableProfile)
      const outcome = planTextReplacement(
        session.image,
        {
          textPointer: session.image.readU32LE(slot),
          owners: [{ offset: slot, describedBy: `item ${request.item} description` }],
          text: request.text,
          describedBy: `item ${request.item} description`
        },
        context
      )
      if (isTextEditRefusal(outcome)) throw new Error(outcome.refusal.detail)
      stageTextEdit(session, outcome.plan)
      return createChangeSetPreview(
        outcome.plan.changeSet,
        outcome.plan.authorization.canApply,
        outcome.plan.authorization.blockedReason
      )
    }
  )

  ipcMain.handle(IPC_CHANNELS.readMapThumbnail, (event, input: unknown): MapThumbnail => {
    assertTrustedRenderer(event)
    const { sessionId, group, number, maxSize } = mapThumbnailRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return readMapThumbnailForExpansion(project, group, number, maxSize)
    return readMapThumbnail(requireDocumentSession(sessionId), { group, number }, maxSize)
  })

  ipcMain.handle(
    IPC_CHANNELS.exportMapPng,
    async (event, input: unknown): Promise<MapExportFileResult> => {
      assertTrustedRenderer(event)
      return exportMapPng(mapExportRequestSchema.parse(input))
    }
  )

  ipcMain.handle(IPC_CHANNELS.readRegionMap, (event, input: unknown): RegionMapPayload => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)

    const project = getExpansionSession(sessionId)
    if (project) return readRegionMapForProject(project)

    return readRegionMapForSession(requireDocumentSession(sessionId))
  })

  ipcMain.handle(IPC_CHANNELS.readTitleScreen, (event, input: unknown): TitleScreenPayload => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return readTitleScreenForProject(project)
    return readTitleScreenForSession(requireDocumentSession(sessionId))
  })

  ipcMain.handle(
    IPC_CHANNELS.readBattleBackgrounds,
    (event, input: unknown): BattleBackgroundsPayload => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      if (project) return battleBackgroundsSchema.parse(readBattleBackgroundsForProject(project))
      return readBattleBackgroundsForSession(requireDocumentSession(sessionId))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewBattleBackgroundEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = battleBackgroundEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) {
        throw new Error('Battle-background editing is source-native; ROM viewing remains read-only')
      }
      return previewProjectBattleBackgroundEdit(project, request)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readSongAudio, (event, input: unknown): SongAudioResult => {
    assertTrustedRenderer(event)
    const { sessionId, songId, seconds, interpolation } = songAudioRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return projectSongAudio(project, songId, seconds, interpolation)
    return readSongAudioForSession(
      requireDocumentSession(sessionId),
      songId,
      seconds,
      interpolation
    )
  })

  ipcMain.handle(IPC_CHANNELS.readTilesetCapacity, (event, input: unknown): TilesetCapacity => {
    assertTrustedRenderer(event)
    const { sessionId, group, number, tileset } = tilesetCapacityRequestSchema.parse(input)

    const project = getExpansionSession(sessionId)
    if (project) {
      const name = project.groups.groups[group]?.[number]
      const layout = name ? project.layouts.byId.get(project.map(name).layout) : undefined
      const symbol =
        tileset === 'secondary' ? (layout?.secondaryTileset ?? '') : (layout?.primaryTileset ?? '')
      return readTilesetCapacityForExpansion(project, symbol)
    }

    const { profile, graphics } = requireTileset(sessionId, { group, number }, tileset)

    const usage = analyseTilesetUsage(
      requireDocumentSession(sessionId).image,
      profile,
      graphics.tileset.address
    )

    // Tile ids are absolute across the pair, so a secondary's own tiles start
    // at `tilesInPrimary` and its free runs are reported in that space.
    const tileBase = graphics.tileset.isSecondary ? profile.tileset.tilesInPrimary : 0
    const tileCount = Math.floor(graphics.tiles.length / 32)

    return tilesetCapacitySchema.parse({
      tilesetAddress: graphics.tileset.address,
      mapsUsing: usage.mapsUsing.length,
      metatileCount: usage.metatileCount,
      metatileBase: usage.metatileBase,
      tileCount,
      isCompressed: graphics.tileset.isCompressed,
      freeTileRuns: freeRuns(usage.referencedTiles, tileCount, tileBase),
      freeMetatileRuns: freeRuns(usage.paintedMetatiles, usage.metatileCount),
      freePaletteBanks: Array.from(
        { length: profile.tileset.palettesTotal },
        (_, bank) => bank
      ).filter((bank) => !usage.referencedPalettes.has(bank))
    })
  })

  ipcMain.handle(IPC_CHANNELS.readMapTileSense, (event, input: unknown): MapTileSense => {
    assertTrustedRenderer(event)
    const { sessionId, group, number } = mapTileSenseRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project)
      return mapTileSenseSchema.parse(readMapTileSenseForExpansion(project, group, number))
    const session = requireDocumentSession(sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!profile) throw new Error('No map profile is registered for this ROM')
    return mapTileSenseSchema.parse(readMapTileSense(session.image, profile, group, number))
  })

  ipcMain.handle(IPC_CHANNELS.readMapRoughJoins, (event, input: unknown): MapRoughJoins => {
    assertTrustedRenderer(event)
    const { sessionId, group, number } = mapTileSenseRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project)
      return mapRoughJoinsSchema.parse({ squares: readProjectRoughJoins(project, group, number) })
    const session = requireDocumentSession(sessionId)
    return mapRoughJoinsSchema.parse({
      squares: readRomRoughJoins(
        session,
        session.image,
        requireMapProfileFor(session),
        group,
        number
      )
    })
  })

  // The paint solver is the project's: a ROM names no tileset, and gets null.
  ipcMain.handle(
    IPC_CHANNELS.readPaintSolverMaps,
    (event, input: unknown): PaintSolverMaps | null => {
      assertTrustedRenderer(event)
      const { sessionId, group, number } = mapTileSenseRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      if (!project) return null
      const maps = readProjectPaintSolverMaps(project, group, number)
      return maps && paintSolverMapsSchema.parse(maps)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readMapReach, (event, input: unknown): MapReachReport => {
    assertTrustedRenderer(event)
    const { sessionId, group, number, watch } = mapReachRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return mapReachReportSchema.parse(readProjectReach(project, group, number, watch))
    const session = requireDocumentSession(sessionId)
    return mapReachReportSchema.parse(
      readRomReach(session, session.image, requireMapProfileFor(session), group, number, watch)
    )
  })

  // Heights: the map as terraces. Learning reads every layout sharing the
  // map's primary tileset, so what it learned
  // is kept per map and learned again only when the map's cliffs change — and
  // then in the background, the old tables serving meanwhile. The grid itself
  // is read fresh on every request; reading it costs nothing.
  interface HeightsLearned {
    sense: ReturnType<typeof romHeightsSense>['sense']
    signature: number
    relearning: boolean
  }
  const heightsLearned = new Map<string, HeightsLearned>()
  interface HeightsDocument {
    readonly sense: HeightsLearned['sense']
    readonly grid: ReturnType<typeof romHeightsSense>['grid']
    readonly answers: () => HeightAnswer[]
    /** Stores the answers as one history entry, so ⌘Z takes it back. */
    readonly settle: (title: string, before: HeightAnswer[], after: HeightAnswer[]) => void
  }
  const heightsDocument = (sessionId: string, group: number, number: number): HeightsDocument => {
    const key = `${sessionId}:${group}.${number}`
    const project = getExpansionSession(sessionId)
    const rom = project ? null : requireDocumentSession(sessionId)
    const profile = rom ? requireMapProfileFor(rom) : null
    const learn = (): HeightsLearned['sense'] =>
      project
        ? projectHeightsSense(project, group, number).sense
        : romHeightsSense(rom!.image, profile!, group, number).sense
    const grid = project
      ? projectHeightsGrid(project, group, number)
      : romHeightsGrid(rom!.image, profile!, group, number)
    let learned = heightsLearned.get(key)
    if (!learned) {
      const sense = learn()
      learned = { sense, signature: cliffSignature(grid, sense), relearning: false }
      heightsLearned.set(key, learned)
    } else if (!learned.relearning && cliffSignature(grid, learned.sense) !== learned.signature) {
      const entry = learned
      entry.relearning = true
      setTimeout(() => {
        try {
          const sense = learn()
          const now = project
            ? projectHeightsGrid(project, group, number)
            : romHeightsGrid(requireDocumentSession(sessionId).image, profile!, group, number)
          heightsLearned.set(key, {
            sense,
            signature: cliffSignature(now, sense),
            relearning: false
          })
        } catch {
          entry.relearning = false
        }
      }, 0)
    }
    if (project) {
      const name = project.groups.groups[group]?.[number]
      const layoutId = name ? project.map(name).layout : ''
      return {
        sense: learned.sense,
        grid,
        answers: () => readProjectHeightAnswers(project.rootPath, layoutId),
        settle: (title, before, after) =>
          project.apply({
            kind: 'effect',
            path: '',
            reason: title,
            redo: () => writeProjectHeightAnswers(project.rootPath, layoutId, after),
            undo: () => writeProjectHeightAnswers(project.rootPath, layoutId, before)
          })
      }
    }
    const session = rom!
    const layoutKey = romHeightsLayoutKey(session.image, profile!, group, number)
    const store = (answers: readonly HeightAnswer[]): void => {
      session.setHeightAnswers(layoutKey, answers)
      void writeProjectSidecar(session.filePath, session.projectSidecar).catch(() => undefined)
    }
    return {
      sense: learned.sense,
      grid,
      answers: () => [...(session.projectSidecar.heights?.get(layoutKey) ?? [])],
      settle: (title, before, after) =>
        session.recordEffect(title, { redo: () => store(after), undo: () => store(before) })
    }
  }

  ipcMain.handle(IPC_CHANNELS.readMapHeights, (event, input: unknown): MapHeights => {
    assertTrustedRenderer(event)
    const { sessionId, group, number, pending } = mapHeightsRequestSchema.parse(input)
    const doc = heightsDocument(sessionId, group, number)
    return mapHeightsSchema.parse(
      heightsView(doc.sense, shownGrid(doc.grid, pending ?? []), doc.answers())
    )
  })

  ipcMain.handle(IPC_CHANNELS.previewMapHeights, (event, input: unknown): MapHeightsGesture => {
    assertTrustedRenderer(event)
    const { sessionId, group, number, pending, gesture } =
      mapHeightsGestureRequestSchema.parse(input)
    const doc = heightsDocument(sessionId, group, number)
    const grid = shownGrid(doc.grid, pending ?? [])
    return mapHeightsGestureSchema.parse(
      gesture.kind === 'stairs'
        ? heightsStairs(doc.sense, grid, doc.answers(), gesture.at)
        : heightsStroke(
            doc.sense,
            grid,
            doc.answers(),
            gesture.squares,
            gesture.start,
            gesture.kind === 'raise' ? 1 : -1
          )
    )
  })

  ipcMain.handle(IPC_CHANNELS.settleMapHeight, (event, input: unknown): MapHeights => {
    assertTrustedRenderer(event)
    const { sessionId, group, number, x, y, high, pending, title } =
      mapHeightsSettleRequestSchema.parse(input)
    const doc = heightsDocument(sessionId, group, number)
    const before = doc.answers()
    const rest = before.filter((a) => a.x !== x || a.y !== y)
    const after = high ? [...rest, { x, y, high }] : rest
    doc.settle(title ?? 'Settled cliff side', before, after)
    broadcastDocumentChange(event, sessionId, 'apply')
    return mapHeightsSchema.parse(heightsView(doc.sense, shownGrid(doc.grid, pending ?? []), after))
  })

  ipcMain.handle(IPC_CHANNELS.readBuildingCatalogue, (event, input: unknown): BuildingCatalogue => {
    assertTrustedRenderer(event)
    const { sessionId, group, number } = mapTileSenseRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project)
      return buildingCatalogueSchema.parse(readProjectBuildingCatalogue(project, group, number))
    const session = requireDocumentSession(sessionId)
    return buildingCatalogueSchema.parse(
      readRomBuildingCatalogue(session.image, requireMapProfileFor(session), group, number)
    )
  })

  /**
   * A building, wired: cells, warp and interior as one staged change. Applied
   * through `applyChangeSet` like every other preview, so it is one undo.
   */
  ipcMain.handle(
    IPC_CHANNELS.previewPlaceBuilding,
    (event, input: unknown): BuildingPlacePreview => {
      assertTrustedRenderer(event)
      const request = buildingPlaceRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (project)
        return buildingPlacePreviewSchema.parse(previewProjectBuildingPlace(project, request))

      const session = requireDocumentSession(request.sessionId)
      const mapProfile = requireMapProfileFor(session)
      const tableProfile = requireTableProfileFor(session)
      const placed = previewRomBuildingPlace(session, mapProfile, request, (image) =>
        textEditContextFor(session, mapProfile, tableProfile, image)
      )
      // The group block New Map moved out of is dead, as after any new map.
      for (const span of placed.released) session.releaseSpan(span.start, span.length, span.why)
      session.stageChangeSet(placed.changeSet, { canApply: true, blockedReason: null })
      return buildingPlacePreviewSchema.parse({
        ...createChangeSetPreview(placed.changeSet, true, null),
        ...placed.preview
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewTilesetImport, (event, input: unknown): TilesetEditResult => {
    assertTrustedRenderer(event)
    return previewTilesetImport(tilesetImportRequestSchema.parse(input))
  })

  ipcMain.handle(
    IPC_CHANNELS.previewRegionSectionRename,
    (event, input: unknown): RegionSectionRenamePreview => {
      assertTrustedRenderer(event)
      const request = regionSectionRenameRequestSchema.parse(input)

      const renameIn = getExpansionSession(request.sessionId)
      if (renameIn) return previewProjectRegionSectionRename(renameIn, request)

      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
      }

      const planned = planRegionSectionRename(
        session.image,
        mapProfile,
        { sectionId: request.sectionId, name: request.name, scope: request.scope },
        textEditContextFor(session, mapProfile, tableProfile)
      )

      if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)
      const renamed = planned.renamed
      if (!renamed) throw new Error('The place was not renamed.')

      session.stageChangeSet(renamed.changeSet, { canApply: true, blockedReason: null })
      return {
        ...createChangeSetPreview(renamed.changeSet, true, null),
        sharedWith: [...renamed.sharedWith],
        longerThanVanilla: renamed.longerThanVanilla
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewRegionSectionEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = regionSectionEditRequestSchema.parse(input)

      const placeIn = getExpansionSession(request.sessionId)
      if (placeIn) return previewProjectRegionSectionEdit(placeIn, request)

      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!profile) throw new Error('No map profile is registered for this ROM')

      const writes = prepareRegionSectionWrites(session.image, profile, request.sectionId, {
        x: request.x,
        y: request.y,
        width: request.width,
        height: request.height
      })
      if (writes.length === 0) throw new Error('That section already has those bounds')

      const builder = new ChangeSetBuilder(
        session.image,
        `Set the bounds of region section ${request.sectionId}`
      )
      for (const write of writes) builder.patch(write.offset, write.bytes, write.reason)
      const changeSet = builder.build()

      const candidate = applyChangeSet(session.image, changeSet)
      const written = readRegionMapSections(candidate, profile).sections[request.sectionId]
      if (!written) throw new Error('The edited section could not be read back')
      if (
        written.x !== request.x ||
        written.y !== request.y ||
        written.width !== request.width ||
        written.height !== request.height
      ) {
        throw new Error('Round-trip verification failed: the bounds did not take')
      }

      session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
      return createChangeSetPreview(changeSet, true, null)
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewRegionCellEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = regionCellEditRequestSchema.parse(input)
    const paintIn = getExpansionSession(request.sessionId)
    if (paintIn) return previewProjectRegionCellEdit(paintIn, request)

    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!profile) throw new Error('No map profile is registered for this ROM')

    const writes = prepareRegionCellWrites(session.image, profile, request.edits)
    if (writes.length === 0) throw new Error('These edits leave every cell unchanged')

    const builder = new ChangeSetBuilder(
      session.image,
      `Reassign ${writes.length} region map ${writes.length === 1 ? 'cell' : 'cells'}`
    )
    for (const write of writes) builder.patch(write.offset, write.bytes, write.reason)
    const changeSet = builder.build()

    // Read the grid back before staging, like every other write here.
    const candidate = applyChangeSet(session.image, changeSet)
    const verified = readRegionMap(candidate, profile).layout
    if (!verified) throw new Error('The edited region grid could not be read back')

    for (const edit of request.edits) {
      if (sectionIdAt(verified, edit.x, edit.y) !== edit.sectionId) {
        throw new Error(`Round-trip verification failed at ${edit.x}, ${edit.y}`)
      }
    }

    session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(changeSet, true, null)
  })

  ipcMain.handle(
    IPC_CHANNELS.previewRegionMapImport,
    (event, input: unknown): RegionMapImportResult => {
      assertTrustedRenderer(event)
      return previewRegionMapImport(regionMapImportRequestSchema.parse(input))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewRegionMapEdit,
    (event, input: unknown): RegionMapImportResult => {
      assertTrustedRenderer(event)
      return previewRegionMapEdit(regionMapEditRequestSchema.parse(input))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewRegionMapRomImport,
    async (event, input: unknown): Promise<RegionMapRomImportResult> => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      return previewRegionMapRomImport(sessionId)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.exportRegionMapBundle,
    async (event, input: unknown): Promise<RegionMapExportFileResult> => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      return exportRegionMapBundle(sessionId)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewTitleScreenEdit,
    (event, input: unknown): TitleScreenEditResult => {
      assertTrustedRenderer(event)
      const request = titleScreenEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      return project
        ? previewProjectTitleScreenEdit(project, request)
        : previewTitleScreenEdit(request)
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.exportTitleScenePng,
    async (event, input: unknown): Promise<TitleSceneExportFileResult> => {
      assertTrustedRenderer(event)
      return exportTitleScenePng(titleSceneExportRequestSchema.parse(input))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.exportTitleAssetPng,
    async (event, input: unknown): Promise<TitleAssetExportFileResult> => {
      assertTrustedRenderer(event)
      return exportTitleAssetPng(titleAssetExportRequestSchema.parse(input))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewLayoutAssignment,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      return previewLayoutAssignment(layoutAssignmentRequestSchema.parse(input))
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewMapLayoutResize, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = mapLayoutResizeRequestSchema.parse(input)

    const resizeIn = getExpansionSession(request.sessionId)
    if (resizeIn) return previewProjectLayoutResize(resizeIn, request)

    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!mapProfile || !tableProfile) {
      throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
    }

    const context = textEditContextFor(session, mapProfile, tableProfile)
    const outcome = planMapLayoutResize(
      session.image,
      mapProfile,
      {
        key: { group: request.group, number: request.number },
        width: request.width,
        height: request.height,
        fillCell:
          request.fillMetatileId === undefined &&
          request.fillCollision === undefined &&
          request.fillElevation === undefined
            ? undefined
            : {
                metatileId: request.fillMetatileId ?? 0,
                collision: request.fillCollision ?? 0,
                elevation: request.fillElevation ?? 0
              },
        policy: request.acceptShared ? 'accepted-shared' : 'exclusive',
        anchor: request.anchor
      },
      context
    )

    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    stageOwnedPayload(session, outcome.plan)
    return createChangeSetPreview(
      outcome.plan.changeSet,
      outcome.plan.authorization.canApply,
      outcome.plan.authorization.blockedReason
    )
  })

  ipcMain.handle(IPC_CHANNELS.previewEventScriptEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = eventScriptEditRequestSchema.parse(input)
    const pointProject = getExpansionSession(request.sessionId)
    if (pointProject) return previewProjectEventScript(pointProject, request)
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!profile) throw new Error('No map profile is registered for this ROM')

    const plan = planEventScriptEdit(session.image, profile, {
      key: { group: request.group, number: request.number },
      kind: request.kind,
      index: request.index,
      script: requireScriptPointer(request)
    })

    session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(plan.changeSet, true, null)
  })

  ipcMain.handle(
    IPC_CHANNELS.previewEncounterEntryAdd,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const entryAddRequest = encounterEntryAddRequestSchema.parse(input)
      const entryAddProject = getExpansionSession(entryAddRequest.sessionId)
      if (entryAddProject) return previewProjectEntryAdd(entryAddProject, entryAddRequest)
      const request = encounterEntryAddRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
      }

      const outcome = planEncounterEntryAdd(
        session.image,
        mapProfile,
        { key: { group: request.group, number: request.number } },
        textEditContextFor(session, mapProfile, tableProfile),
        session.projectSidecar
      )
      if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

      stageOwnedPayload(session, outcome.plan)
      return createChangeSetPreview(
        outcome.plan.changeSet,
        outcome.plan.authorization.canApply,
        outcome.plan.authorization.blockedReason
      )
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewEncounterAreaAdd,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const areaAddRequest = encounterAreaAddRequestSchema.parse(input)
      const areaAddProject = getExpansionSession(areaAddRequest.sessionId)
      if (areaAddProject) return previewProjectAreaAdd(areaAddProject, areaAddRequest)
      const request = encounterAreaAddRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
      }

      const plan = planEncounterAreaAdd(
        session.image,
        mapProfile,
        {
          key: { group: request.group, number: request.number },
          kind: request.kind,
          encounterRate: request.encounterRate
        },
        textEditContextFor(session, mapProfile, tableProfile)
      )

      session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
      return createChangeSetPreview(plan.changeSet, true, null)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readObjectSprite, (event, input: unknown): ObjectSpritePayload[] => {
    assertTrustedRenderer(event)
    const request = objectSpriteRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return projectFacingSprites(project, request.graphicsId)
    const session = requireDocumentSession(request.sessionId)
    const profile = requireMapProfileFor(session)
    // Empty rather than an error: a graphics id with no readable sprite is a
    // thing a hack can hold, and the editor draws its marker instead.
    return facingSprites(session.image, profile, request.graphicsId)
  })

  ipcMain.handle(
    IPC_CHANNELS.readObjectSpriteGallery,
    (event, input: unknown): ObjectSpritePayload[] => {
      assertTrustedRenderer(event)
      const request = objectSpriteGalleryRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (project) return projectSpriteGallery(project)
      const session = requireDocumentSession(request.sessionId)
      return romSpriteGallery(session.image, requireMapProfileFor(session))
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewMapConnectionAdd,
    (event, input: unknown): ConnectionPairPreview => {
      assertTrustedRenderer(event)
      const request = mapConnectionAddRequestSchema.parse(input)

      const addTo = getExpansionSession(request.sessionId)
      if (addTo) return previewProjectConnectionAdd(addTo, request)

      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
      }

      // Both halves in one change set. The far side is planned against the
      // near side's result, so the two allocations cannot be offered the same
      // free run — which is why this passes a function rather than options.
      const outcome = planConnectionPairAdd(
        session.image,
        mapProfile,
        {
          key: { group: request.group, number: request.number },
          direction: request.direction,
          offset: request.offset,
          destination: { group: request.destinationGroup, number: request.destinationNumber },
          policy: request.acceptShared ? 'accepted-shared' : 'exclusive',
          mirror: request.mirror
        },
        { optionsFor: (image) => textEditContextFor(session, mapProfile, tableProfile, image) }
      )

      if (isPairRefusal(outcome)) throw new Error(outcome.refusal.detail)

      session.stageChangeSet(outcome.plan.changeSet, { canApply: true, blockedReason: null })
      return {
        ...createChangeSetPreview(outcome.plan.changeSet, true, null),
        reciprocal: outcome.plan.reciprocal
          ? {
              group: outcome.plan.reciprocal.group,
              number: outcome.plan.reciprocal.number,
              index: 0
            }
          : null,
        oneSided: outcome.plan.oneSided
      }
    }
  )

  /** The address a ROM needs, from a request that may carry a project's label instead. */
  const requireScriptPointer = (request: { pointer?: number; label?: string }): number => {
    if (request.pointer !== undefined) return request.pointer
    throw new Error(
      request.label === undefined
        ? 'A ROM cannot write a new script here — use Script Creator, then point this at it.'
        : `A ROM addresses its scripts, so it cannot run ${request.label} by name.`
    )
  }

  ipcMain.handle(IPC_CHANNELS.previewMapScriptAdd, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = mapScriptAddRequestSchema.parse(input)
    const scriptProject = getExpansionSession(request.sessionId)
    if (scriptProject) return previewProjectMapScriptAdd(scriptProject, request)
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!mapProfile || !tableProfile) {
      throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
    }

    const outcome = planMapScriptAdd(
      session.image,
      mapProfile,
      {
        key: { group: request.group, number: request.number },
        type: request.type,
        // A ROM addresses its scripts, so the label form of the request is
        // not something it can answer — say so rather than write address zero.
        pointer: requireScriptPointer(request),
        policy: request.acceptShared ? 'accepted-shared' : 'exclusive'
      },
      textEditContextFor(session, mapProfile, tableProfile)
    )

    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    stageOwnedPayload(session, outcome.plan)
    return createChangeSetPreview(
      outcome.plan.changeSet,
      outcome.plan.authorization.canApply,
      outcome.plan.authorization.blockedReason
    )
  })

  ipcMain.handle(
    IPC_CHANNELS.previewMapConnectionRemove,
    (event, input: unknown): ConnectionRemovePreview => {
      assertTrustedRenderer(event)
      const request = mapConnectionRemoveRequestSchema.parse(input)

      const removeFrom = getExpansionSession(request.sessionId)
      if (removeFrom) return previewProjectConnectionRemove(removeFrom, request)

      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
      }

      const key = { group: request.group, number: request.number }
      const existing = readMapConnections(
        session.image,
        readMapIndex(session.image, mapProfile).get(key)?.header ??
          (() => {
            throw new Error('That map is not in this ROM.')
          })()
      )

      // Both halves, or one deliberately. The panel used to remove this half
      // and then offer a second button for the other, which made a half-broken
      // pair the normal state of affairs between two clicks — and left undo
      // able to restore one side of a join without the other.
      const outcome = planConnectionPairRemove(
        session.image,
        mapProfile,
        {
          key,
          index: request.index,
          policy: request.acceptShared ? 'accepted-shared' : 'exclusive',
          mirror: request.mirror
        },
        { optionsFor: (image) => textEditContextFor(session, mapProfile, tableProfile, image) }
      )

      if (isPairRefusal(outcome)) throw new Error(outcome.refusal.detail)

      session.stageChangeSet(outcome.plan.changeSet, { canApply: true, blockedReason: null })
      return {
        ...createChangeSetPreview(outcome.plan.changeSet, true, null),
        reciprocal: outcome.plan.reciprocal
          ? {
              group: outcome.plan.reciprocal.group,
              number: outcome.plan.reciprocal.number,
              index: 0
            }
          : null,
        oneSided: outcome.plan.oneSided,
        emptiedList: existing.connections.length === 1
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.listEventRecipes, (event, input: unknown): EventRecipeList => {
    assertTrustedRenderer(event)
    const request = eventRecipeListRequestSchema.parse(input)
    // Recipes are ROM archetypes — a cut tree is a script at an address. A
    // project has labels, and the project's way to give a person something to
    // do is the Events list's own Script button; so a project honestly has no
    // recipes rather than an error where the list would be.
    const recipeProject = getExpansionSession(request.sessionId)
    if (recipeProject) {
      return listProjectEventRecipes(recipeProject, request.group, request.number)
    }
    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)
    const key = { group: request.group, number: request.number }

    const used = temporaryFlagsUsedOn(session.image, mapProfile, key)
    return {
      recipes: surveyEventRecipes(session.image, mapProfile).map((recipe) => ({
        id: recipe.id,
        label: recipe.label,
        reuse: recipe.reuse,
        sharedBy: recipe.sharedBy,
        examples: recipe.examples,
        exampleMap: recipe.exampleMap,
        graphicsId: recipe.graphicsId,
        script: recipe.script,
        flagPolicy: recipe.flagPolicy
      })),
      // Shown beside the offer because 15 is a real ceiling a busy map meets.
      temporaryFlagsFree: TEMPORARY_FLAG_COUNT - used.size,
      temporaryFlagsTotal: TEMPORARY_FLAG_COUNT
    }
  })

  ipcMain.handle(IPC_CHANNELS.previewEventRecipe, (event, input: unknown): EventRecipePreview => {
    assertTrustedRenderer(event)
    const request = eventRecipeApplyRequestSchema.parse(input)
    const recipeProject = getExpansionSession(request.sessionId)
    if (recipeProject) return previewProjectEventRecipe(recipeProject, request)
    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)

    const planned = planEventRecipe(session.image, mapProfile, {
      key: { group: request.group, number: request.number },
      index: request.index,
      recipeId: request.recipeId
    })

    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return {
      ...createChangeSetPreview(planned.changeSet, true, null),
      label: planned.recipe.label,
      wasLabel: planned.wasLabel ?? '',
      flagId: planned.flagId,
      needsFlag: planned.needsFlag,
      caution: planned.caution
    }
  })

  ipcMain.handle(IPC_CHANNELS.listMapGroups, (event, input: unknown): MapGroupList => {
    assertTrustedRenderer(event)
    const sessionId = z.string().uuid().parse(input)

    const groupsIn = getExpansionSession(sessionId)
    if (groupsIn) return listProjectMapGroups(groupsIn)

    const session = requireDocumentSession(sessionId)
    const mapProfile = requireMapProfileFor(session)

    const measured = measureGroupExtents(session.image, mapProfile)
    const names = new Map(mapProfile.mapGroups.map((group) => [group.index, group.symbol]))
    const index = readMapIndex(session.image, mapProfile)
    const regionNames = new Map(
      summarizeMaps(session.image, mapProfile).maps.map((map) => [
        `${map.key.group}.${map.key.number}`,
        map.regionName
      ])
    )

    return {
      groups: measured.groups.map((group) => {
        // Named by the place it holds rather than its decomp symbol where
        // possible: "Towns and routes" is a symbol, "Littleroot Town" is where
        // somebody actually wants to put a house.
        const first = index.maps.find((map) => map.key.group === group.index)
        const place = first ? regionNames.get(`${first.key.group}.${first.key.number}`) : undefined
        const symbol = (names.get(group.index) ?? `Group ${group.index}`).replace(
          /^gMapGroup_/u,
          ''
        )
        return {
          index: group.index,
          label: place ? `${symbol} — ${place}` : symbol,
          mapCount: group.count
        }
      }),
      canAddMaps: measured.packedBlock !== null,
      reason: measured.packedBlock === null ? measured.issues.map((i) => i.detail).join(' ') : '',
      needsName: false
    }
  })

  ipcMain.handle(IPC_CHANNELS.previewMapCreate, (event, input: unknown): MapCreatePreview => {
    assertTrustedRenderer(event)
    const request = mapCreateRequestSchema.parse(input)

    const createIn = getExpansionSession(request.sessionId)
    if (createIn) return previewProjectMapCreate(createIn, request)

    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)
    const tableProfile = requireTableProfileFor(session)
    const context = textEditContextFor(session, mapProfile, tableProfile)

    const planned = planMapCreate(
      session.image,
      mapProfile,
      {
        group: request.group,
        layout:
          request.layout.kind === 'blank'
            ? {
                kind: 'blank',
                from: { group: request.layout.group, number: request.layout.number },
                width: request.layout.width,
                height: request.layout.height
              }
            : {
                kind: request.layout.kind,
                from: { group: request.layout.group, number: request.layout.number }
              },
        music: request.music,
        regionMapSectionId: request.regionMapSectionId,
        reachableFrom: request.reachableFrom
          ? {
              key: { group: request.reachableFrom.group, number: request.reachableFrom.number },
              warpIndex: request.reachableFrom.warpIndex
            }
          : undefined
      },
      {
        survey: context.survey,
        claimed: context.claimed,
        pointerScan: context.pointerScan,
        minOffset: context.minOffset
      }
    )

    // The block this grew out of is dead; adding a second map should be able to
    // reuse the room the first one left.
    for (const span of planned.released) {
      session.releaseSpan(span.start, span.length, span.why)
    }

    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return {
      ...createChangeSetPreview(planned.changeSet, true, null),
      group: planned.key.group,
      number: planned.key.number,
      layoutId: planned.layoutId,
      layoutName: '',
      layoutIsPrivate: planned.layoutIsPrivate,
      reachableFrom: planned.reachableFrom ?? '',
      arrivesAt: planned.arrivesAt ? { ...planned.arrivesAt } : null,
      arrivalIsBlocked: planned.arrivalIsBlocked,
      width: planned.width,
      height: planned.height
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.describeMapRemoval,
    (event, input: unknown): MapRemovalReportPayload => {
      assertTrustedRenderer(event)
      const request = mapKeyRequestSchema.parse(input)

      const describeIn = getExpansionSession(request.sessionId)
      if (describeIn) return describeProjectMapRemoval(describeIn, request)

      const session = requireDocumentSession(request.sessionId)
      const mapProfile = requireMapProfileFor(session)
      const report = describeMapRemoval(
        session.image,
        mapProfile,
        { group: request.group, number: request.number },
        corpusScriptGraphFor(session, mapProfile)
      )
      return {
        group: report.key.group,
        number: report.key.number,
        isLastInGroup: report.isLastInGroup,
        groupCount: report.groupCount,
        references: report.references.map((reference) => ({ ...reference })),
        scriptsChecked: report.scriptsChecked,
        canRemove: report.canRemove,
        blockedReason: report.blockedReason
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewMapRemove, (event, input: unknown): MapRemovePreview => {
    assertTrustedRenderer(event)
    const request = mapKeyRequestSchema.parse(input)

    const removeFrom = getExpansionSession(request.sessionId)
    if (removeFrom) return previewProjectMapRemove(removeFrom, request)

    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)
    const tableProfile = requireTableProfileFor(session)
    const context = textEditContextFor(session, mapProfile, tableProfile)

    const planned = planMapRemove(
      session.image,
      mapProfile,
      { group: request.group, number: request.number },
      corpusScriptGraphFor(session, mapProfile),
      { survey: context.survey, minOffset: context.minOffset }
    )

    // The map's own bytes are dead the moment nothing indexes it, and the block
    // it moved out of is dead too. Recorded rather than erased: the allocator
    // spec forbids blanking, and a stale span merely wastes room while an
    // erased one is unrecoverable if some reader nobody modelled still reads it.
    for (const span of planned.released) {
      session.releaseSpan(span.start, span.length, span.why)
    }

    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return {
      ...createChangeSetPreview(planned.changeSet, true, null),
      report: {
        group: planned.report.key.group,
        number: planned.report.key.number,
        isLastInGroup: planned.report.isLastInGroup,
        groupCount: planned.report.groupCount,
        references: planned.report.references.map((reference) => ({ ...reference })),
        scriptsChecked: planned.report.scriptsChecked,
        canRemove: planned.report.canRemove,
        blockedReason: planned.report.blockedReason
      },
      abandonedBytes: planned.abandonedBytes
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.previewConnectionOffset,
    (event, input: unknown): ConnectionOffsetPreview => {
      assertTrustedRenderer(event)
      const request = connectionOffsetRequestSchema.parse(input)

      const shiftIn = getExpansionSession(request.sessionId)
      if (shiftIn) return previewProjectConnectionOffset(shiftIn, request)

      const session = requireDocumentSession(request.sessionId)
      const mapProfile = requireMapProfileFor(session)

      const planned = planConnectionOffset(session.image, mapProfile, {
        key: { group: request.group, number: request.number },
        index: request.index,
        offset: request.offset
      })

      session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
      return {
        ...createChangeSetPreview(planned.changeSet, true, null),
        offset: planned.offset,
        reciprocal: planned.reciprocal
          ? {
              group: planned.reciprocal.key.group,
              number: planned.reciprocal.key.number,
              offset: planned.reciprocal.offset
            }
          : null,
        oneSided: planned.oneSided
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.listBgEventKinds, (event): readonly BgEventKindChoice[] => {
    assertTrustedRenderer(event)
    return BG_EVENT_KINDS.map((kind) => ({ ...kind }))
  })

  ipcMain.handle(IPC_CHANNELS.previewBgEventKind, (event, input: unknown): BgEventKindPreview => {
    assertTrustedRenderer(event)
    const request = bgEventKindRequestSchema.parse(input)
    const kindProject = getExpansionSession(request.sessionId)
    if (kindProject) return previewProjectBgEventKind(kindProject, request)
    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)

    const planned = planBgEventKind(session.image, mapProfile, {
      key: { group: request.group, number: request.number },
      index: request.index,
      kind: request.kind
    })

    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return {
      ...createChangeSetPreview(planned.changeSet, true, null),
      fromLabel: planned.fromLabel,
      toLabel: planned.toLabel,
      payloadCleared: planned.payloadCleared,
      discarded: planned.discarded
    }
  })

  ipcMain.handle(IPC_CHANNELS.readAllocationFloor, (event, input: unknown): AllocationFloorView => {
    assertTrustedRenderer(event)
    const sessionId = z.string().uuid().parse(input)
    // A project has no free space to allocate from — the linker places what a
    // build makes — so it has no floor either. Answered as "none" rather than
    // refused, because Add a map reads this beside the groups and one refusal
    // left the whole dialog without a group to choose.
    if (getExpansionSession(sessionId)) {
      return { floor: null, freeAboveFloor: 0, freeTotal: 0, reclaimedBytes: 0, reclaimedSpans: 0 }
    }
    return describeAllocationFloor(requireDocumentSession(sessionId))
  })

  ipcMain.handle(
    IPC_CHANNELS.setAllocationFloor,
    async (event, input: unknown): Promise<AllocationFloorView> => {
      assertTrustedRenderer(event)
      const request = setAllocationFloorRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      session.setAllocationFloor(request.floor)
      await writeProjectSidecar(session.filePath, session.projectSidecar)
      return describeAllocationFloor(session)
    }
  )

  ipcMain.handle(IPC_CHANNELS.listAuthoredRecipes, (event, input: unknown): AuthoredRecipeList => {
    assertTrustedRenderer(event)
    const request = eventRecipeListRequestSchema.parse(input)
    const authoredProject = getExpansionSession(request.sessionId)
    if (authoredProject) return listProjectAuthoredRecipes(authoredProject)
    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)

    const census = censusSymbols(
      session.image,
      mapProfile,
      corpusScriptGraphFor(session, mapProfile),
      // A flag this hack has named is one it has claimed, so the census must
      // not offer it as spare — the same merge the Flags & Variables panel does.
      { flagOverrides: session.projectSidecar.flags }
    )

    return {
      recipes: AUTHORED_RECIPES.map((recipe) => ({
        id: recipe.id,
        label: recipe.label,
        becomes: recipe.becomes,
        summary: recipe.summary,
        usesPermanentFlag: recipe.usesPermanentFlag,
        // Objects only on a ROM: `authored-recipes.ts` writes into an object
        // event's 24-byte record, at the one offset its script pointer lives
        // at. A sign's record is a different shape and is not written there.
        appliesTo: ['object' as const],
        parameters: recipe.parameters.map((parameter) => ({ ...parameter }))
      })),
      spareFlags: spareFlags(census).length
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.previewAuthoredRecipe,
    (event, input: unknown): AuthoredRecipePreview => {
      assertTrustedRenderer(event)
      const request = authoredRecipeApplyRequestSchema.parse(input)
      const authoredProject = getExpansionSession(request.sessionId)
      if (authoredProject) return previewProjectAuthoredRecipe(authoredProject, request)
      const session = requireDocumentSession(request.sessionId)
      const mapProfile = requireMapProfileFor(session)
      const tableProfile = requireTableProfileFor(session)

      const planned = planAuthoredRecipe(
        session.image,
        mapProfile,
        {
          key: { group: request.group, number: request.number },
          index: request.index,
          recipeId: request.recipeId,
          values: request.values
        },
        {
          survey: textEditContextFor(session, mapProfile, tableProfile).survey,
          corpus: corpusScriptGraphFor(session, mapProfile),
          flagOverrides: session.projectSidecar.flags
        }
      )

      // The item is named here rather than in the renderer, because this is the
      // side that can read the item table a hack may have relocated.
      let summary = planned.recipe.summary
      // The form posts strings, so this coerces rather than type-tests — the
      // whole point of the line is to name the item back, and falling through
      // to the generic summary hid exactly the fact worth confirming.
      const rawItemId = request.values['itemId']
      const itemId = rawItemId === undefined || rawItemId === '' ? null : Number(rawItemId)
      if (itemId !== null && Number.isInteger(itemId)) {
        // Through the same reader the events list uses, rather than a second
        // hand-built key — the ids it wants are prefixed (`items:13`), and
        // getting that wrong silently degraded to "item 13".
        let itemName = `item ${itemId}`
        try {
          const named = createItemReader((id) =>
            requireReadyTableReader(session, 'items').readEntityById(id)
          ).name(itemId)
          if (named.length > 0) itemName = named
        } catch {
          // A hack with an unreadable item table still gets a working script.
        }
        const quantity = Number(request.values['quantity'] ?? 1) || 1
        summary = `Gives ${quantity} × ${itemName}.`
      }

      session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
      return {
        ...createChangeSetPreview(planned.changeSet, true, null),
        label: planned.recipe.label,
        becameLabel: planned.becameLabel,
        scriptPointer: planned.scriptPointer,
        flagId: planned.flagId,
        flagName: planned.flagName ?? '',
        flagsRemaining: planned.flagsRemaining,
        summary
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.listTilesets, (event, input: unknown): TilesetCatalogResult => {
    assertTrustedRenderer(event)
    const request = tilesetCatalogRequestSchema.parse(input)

    const listIn = getExpansionSession(request.sessionId)
    if (listIn) return listProjectTilesets(listIn)

    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)

    // Nothing in the ROM names a tileset, so the handle is a map that draws
    // with it. The name is resolved here rather than in the renderer because
    // this is the side that can read the region-map strings.
    const names = new Map(
      summarizeMaps(session.image, mapProfile).maps.map((map) => [
        `${map.key.group}.${map.key.number}`,
        map.regionName
      ])
    )
    const catalog = listTilesets(session.image, mapProfile)
    const describe = (entry: (typeof catalog.primary)[number]): TilesetCatalogEntry => ({
      // A ROM's key is its address in hex, which is the only handle it has.
      key: romTilesetKey(entry.address),
      address: entry.address,
      symbol: '',
      isSecondary: entry.isSecondary,
      isCompressed: entry.isCompressed,
      metatileCount: entry.metatileCount,
      layoutCount: entry.layoutCount,
      mapCount: entry.mapCount,
      usedByLabel: entry.usedByLabel,
      usedByName: names.get(entry.usedByLabel) ?? '',
      issues: [...entry.issues]
    })

    return {
      primary: catalog.primary.map(describe),
      secondary: catalog.secondary.map(describe),
      issues: [...catalog.issues]
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.previewMapTilesetChange,
    (event, input: unknown): MapTilesetChangePreview => {
      assertTrustedRenderer(event)
      const request = mapTilesetChangeRequestSchema.parse(input)

      const retileIn = getExpansionSession(request.sessionId)
      if (retileIn) return previewProjectTilesetChange(retileIn, request)

      const session = requireDocumentSession(request.sessionId)
      const mapProfile = requireMapProfileFor(session)

      const planned = planMapTilesetChange(session.image, mapProfile, {
        key: { group: request.group, number: request.number },
        primary: romTilesetAddress(request.primary),
        secondary: romTilesetAddress(request.secondary),
        acceptShared: request.acceptShared
      })

      const names = new Map(
        summarizeMaps(session.image, mapProfile).maps.map((map) => [
          `${map.key.group}.${map.key.number}`,
          map.regionName
        ])
      )

      session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
      return {
        ...createChangeSetPreview(planned.changeSet, true, null),
        affectedMaps: planned.affectedMaps.map((key) => ({
          group: key.group,
          number: key.number,
          name: names.get(`${key.group}.${key.number}`) ?? ''
        })),
        analysis: {
          ...planned.analysis,
          unavailable: planned.analysis.unavailable.map((entry) => ({ ...entry }))
        },
        borderAnalysis: planned.borderAnalysis
          ? {
              ...planned.borderAnalysis,
              unavailable: planned.borderAnalysis.unavailable.map((entry) => ({ ...entry }))
            }
          : null
      }
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewMapLayoutDetach,
    (event, input: unknown): LayoutDetachPreview => {
      assertTrustedRenderer(event)
      const request = mapLayoutDetachRequestSchema.parse(input)
      const detachIn = getExpansionSession(request.sessionId)
      if (detachIn) return previewProjectLayoutDetach(detachIn, request)
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile || !tableProfile) {
        throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
      }

      const planned = planMapLayoutDetach(
        session.image,
        mapProfile,
        { key: { group: request.group, number: request.number } },
        textEditContextFor(session, mapProfile, tableProfile)
      )

      if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)
      const detached = planned.detached
      if (!detached) throw new Error('The layout was not detached.')

      // The merged ChangeSet — the copy and the table that names it — is what
      // gets staged, not the table relocation alone.
      session.stageChangeSet(detached.changeSet, { canApply: true, blockedReason: null })
      return {
        ...createChangeSetPreview(detached.changeSet, true, null),
        layoutId: detached.layoutId,
        stillSharing: detached.stillSharing.map((key) => ({
          group: key.group,
          number: key.number
        }))
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewMapWarpRemove, (event, input: unknown): WarpRemovePreview => {
    assertTrustedRenderer(event)
    const request = mapWarpRemoveRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!mapProfile || !tableProfile) {
      throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
    }

    const planned = planMapWarpRemove(
      session.image,
      mapProfile,
      {
        key: { group: request.group, number: request.number },
        index: request.index,
        policy: request.acceptShared ? 'accepted-shared' : 'exclusive'
      },
      textEditContextFor(session, mapProfile, tableProfile)
    )

    if (isPayloadRefusal(planned.outcome)) throw new Error(planned.outcome.refusal.detail)

    stageOwnedPayload(session, planned.outcome.plan)
    const preview = createChangeSetPreview(
      planned.outcome.plan.changeSet,
      planned.outcome.plan.authorization.canApply,
      planned.outcome.plan.authorization.blockedReason
    )
    const describe = (warp: {
      from: { group: number; number: number }
      warpIndex: number
      arrivesAt: number
    }): { group: number; number: number; warpIndex: number; arrivesAt: number } => ({
      group: warp.from.group,
      number: warp.from.number,
      warpIndex: warp.warpIndex,
      arrivesAt: warp.arrivesAt
    })
    return {
      ...preview,
      strategy: planned.strategy,
      broken: planned.impact.broken.map(describe),
      renumbered: planned.impact.renumbered.map(describe)
    }
  })

  ipcMain.handle(IPC_CHANNELS.previewMapScriptRemove, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = mapScriptRemoveRequestSchema.parse(input)
    const dropProject = getExpansionSession(request.sessionId)
    if (dropProject) return previewProjectMapScriptRemove(dropProject, request)
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!mapProfile || !tableProfile) {
      throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
    }

    const outcome = planMapScriptRemove(
      session.image,
      mapProfile,
      {
        key: { group: request.group, number: request.number },
        index: request.index,
        policy: request.acceptShared ? 'accepted-shared' : 'exclusive'
      },
      textEditContextFor(session, mapProfile, tableProfile)
    )

    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    stageOwnedPayload(session, outcome.plan)
    return createChangeSetPreview(
      outcome.plan.changeSet,
      outcome.plan.authorization.canApply,
      outcome.plan.authorization.blockedReason
    )
  })

  ipcMain.handle(IPC_CHANNELS.previewMapEventRemove, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const removeRequest = mapEventRemoveRequestSchema.parse(input)
    const removeProject = getExpansionSession(removeRequest.sessionId)
    if (removeProject) return previewProjectEventRemove(removeProject, removeRequest)
    return removeOneRomEvent(removeRequest.sessionId, removeRequest)
  })

  ipcMain.handle(
    IPC_CHANNELS.previewEncounterAreaRemove,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const areaRemoveRequest = encounterAreaRemoveRequestSchema.parse(input)
      const areaRemoveProject = getExpansionSession(areaRemoveRequest.sessionId)
      if (areaRemoveProject) return previewProjectAreaRemove(areaRemoveProject, areaRemoveRequest)
      const request = encounterAreaRemoveRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
      const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
      if (!mapProfile) {
        throw new Error('This ROM has no map profile, so its encounters cannot be located.')
      }

      // No allocation and no relocation — one pointer set to null — so unlike
      // every other map write this one needs no free-space context at all.
      const plan = planEncounterAreaRemove(session.image, mapProfile, {
        key: { group: request.group, number: request.number },
        kind: request.kind
      })

      session.stageChangeSet(plan.changeSet, { canApply: true, blockedReason: null })
      return createChangeSetPreview(plan.changeSet, true, null)
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewMapEventAdd, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = mapEventAddRequestSchema.parse(input)

    const addProject = getExpansionSession(request.sessionId)
    if (addProject) return previewProjectEventAdd(addProject, request)

    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!mapProfile || !tableProfile) {
      throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
    }

    const outcome = planMapEventAdd(
      session.image,
      mapProfile,
      {
        key: { group: request.group, number: request.number },
        kind: request.kind,
        values: request.values,
        bgKind: request.bgKind,
        copyOf: request.copyOf,
        policy: request.acceptShared ? 'accepted-shared' : 'exclusive'
      },
      textEditContextFor(session, mapProfile, tableProfile)
    )

    if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

    stageOwnedPayload(session, outcome.plan)
    return createChangeSetPreview(
      outcome.plan.changeSet,
      outcome.plan.authorization.canApply,
      outcome.plan.authorization.blockedReason
    )
  })

  ipcMain.handle(IPC_CHANNELS.previewTilesetEdit, (event, input: unknown): TilesetEditResult => {
    assertTrustedRenderer(event)
    return dispatchTilesetEdit(tilesetEditRequestSchema.parse(input))
  })

  /**
   * Locates a song's header so an edit session can be opened on it.
   *
   * Returns null rather than throwing for a slot that holds no song: the song
   * table reserves ids it never fills, and asking about one is not an error.
   */
  const songHeaderOffset = (session: RomDocumentSession, songId: number): number | null => {
    const details = resolveTableDefinition(session, 'species').songDetails
    if (!details) return null
    // Through the per-song image, not the cartridge. A scratch song's header
    // lives past the ROM's end, and looking it up in the original finds the
    // song it replaced — so every edit would be aimed at the wrong music and
    // refused as belonging to another song.
    const song = readSong(session.imageForSong(songId), details.tableOffset, songId)
    return song.header && song.headerOffset !== null ? song.headerOffset : null
  }

  const emptyPlan = (songId: number): SongEditPlanResult =>
    songEditPlanSchema.parse({
      status: 'ready',
      reason: '',
      songId,
      hasChanges: false,
      headerChanged: false,
      canUndo: false,
      canRedo: false,
      source: null,
      eventId: null,
      eventIds: [],
      refusals: [],
      editedBlocks: 0,
      relocations: 0,
      bytesToReserve: 0,
      pointersToRewrite: 0,
      blocks: []
    })

  const planFor = (session: RomDocumentSession, songId: number): SongEditPlanResult => {
    const edits = session.peekSongEdits(songId)
    if (!edits) return emptyPlan(songId)

    const plan = edits.plan()
    return songEditPlanSchema.parse({
      status: 'ready',
      reason: '',
      songId,
      hasChanges: edits.hasChanges,
      headerChanged: edits.headerChanged,
      canUndo: edits.canUndo,
      canRedo: edits.canRedo,
      undoEntryIds: edits.undoEntryIds,
      redoEntryIds: edits.redoEntryIds,
      source: null,
      eventId: null,
      eventIds: [],
      refusals: session.songPlacementRefusals(songId),
      editedBlocks: plan.blocks.length,
      relocations: plan.relocations,
      bytesToReserve: plan.bytesToReserve,
      pointersToRewrite: plan.pointersToRewrite,
      blocks: plan.blocks.map((block) => ({
        blockOffset: block.blockOffset,
        originalLength: block.originalLength,
        encodedLength: block.encodedLength,
        fitsInPlace: block.fitsInPlace
      }))
    })
  }

  ipcMain.handle(IPC_CHANNELS.readSongEditPlan, (event, input: unknown): SongEditPlanResult => {
    assertTrustedRenderer(event)
    const { sessionId, songId } = songAudioRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return projectSongEditPlan(songId, project)
    return planFor(requireDocumentSession(sessionId), songId)
  })

  ipcMain.handle(IPC_CHANNELS.saveProjectSong, (event, input: unknown): SongEditPlanResult => {
    assertTrustedRenderer(event)
    const { sessionId, songId } = songAudioRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (!project) throw new Error('Saving a MIDI source applies to an open project')
    const plan = projectMusicDraft(project, songId).save()
    broadcastDocumentChange(event, sessionId, 'apply')
    return plan
  })

  /**
   * Freezes the song the editor is currently playing into a reviewable write.
   *
   * A growing block is placed only in space that passed the audio-aware claim
   * inventory, fill-run test, and pointer scan. Staging and applying stay
   * separate so the byte ranges are visible before the document changes.
   */
  ipcMain.handle(IPC_CHANNELS.previewSongEditCommit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const { sessionId, songId } = songAudioRequestSchema.parse(input)
    const session = requireDocumentSession(sessionId)
    if (session.hasSongBase(songId)) {
      throw new Error('This imported draft needs allocated ROM space before it can be written')
    }

    const edits = session.peekSongEdits(songId)
    if (!edits?.hasChanges) throw new Error('This song has no pending edits')

    const space = songWriteSpace(session)
    const changeSet = buildSongChangeSet(
      session.image,
      edits,
      `Write score edits to song ${songId}`,
      allocatorReserver(space.allocation)
    )
    const authorization = {
      canApply: space.canApply,
      blockedReason: space.blockedReason
    }
    session.stageChangeSet(changeSet, authorization)
    return createChangeSetPreview(changeSet, authorization.canApply, authorization.blockedReason)
  })

  /**
   * Applies one change to a song, in memory.
   *
   * Nothing is written here and nothing is staged: the edit lives in the
   * document session until somebody turns it into a `ChangeSet`. What comes
   * back is the price of the change so far, which is the only part the user
   * cannot see for themselves by listening.
   */
  ipcMain.handle(IPC_CHANNELS.editSong, (event, input: unknown): SongEditPlanResult => {
    assertTrustedRenderer(event)
    const request = songEditRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return projectMusicDraft(project, request.songId).edit(request)
    const session = requireDocumentSession(request.sessionId)
    const { songId } = request

    if (request.operation === 'revert') {
      // Revert is a musical decision too: retain it in Undo alongside its markers.
      session.peekSongEdits(songId)?.revert()
      session.invalidateSongCandidate(songId)
      return planFor(session, songId)
    }

    const headerOffset = songHeaderOffset(session, songId)
    if (headerOffset === null) {
      return songEditPlanSchema.parse({
        ...emptyPlan(songId),
        status: 'unavailable',
        reason: 'That slot holds no playable song'
      })
    }

    if (!session.hasSongBase(songId)) {
      const space = songWriteSpace(session)
      session.setSongSpaceFactory(songId, () =>
        allocatorReserver(new AllocationSession(space.survey))
      )
    }

    const edits = session.songEdits(songId, headerOffset)
    let source: NoteSource | null = null
    let eventIds: readonly string[] = []

    try {
      // Every branch runs inside one transaction, so a move — which is a
      // removal and an insertion — is a single step in the history rather than
      // two, and a batch of eleven notes is one too.
      switch (request.operation) {
        case 'edit':
          source = edits.transaction('Change note', () => {
            edits.editNote(request.source, { key: request.key, velocity: request.velocity })
            return request.source
          })
          break
        case 'move':
          source = edits.transaction('Move note', () =>
            edits.moveNote(request.source, edits.tickOf(request.source) + request.deltaTicks)
          )
          break
        case 'reassign':
          source = edits.transaction('Move note to another part', () =>
            edits.reassignNote(request.source, request.track, {
              localTick: request.localTick,
              key: request.key,
              velocity: request.velocity,
              gateTicks: request.gateTicks
            })
          )
          break
        case 'length':
          source = edits.transaction('Change length', () =>
            edits.setNoteLength(request.source, request.ticks)
          )
          break
        case 'delete':
          edits.transaction('Delete note', () => edits.deleteNote(request.source))
          break
        case 'insert': {
          const block = edits.blockForTrack(request.track)
          if (block === null) throw new Error(`This song has no part ${request.track}`)
          source = edits.transaction('Add note', () =>
            edits.insertNote(block, request.localTick, {
              key: request.key,
              velocity: request.velocity,
              gateTicks: request.gateTicks
            })
          )
          break
        }
        case 'voice':
          edits.transaction('Change instrument', () =>
            edits.setVoice(request.source, request.voice)
          )
          break
        case 'control':
          edits.transaction('Change value', () =>
            edits.setControlValue(request.source, request.value)
          )
          break
        case 'insertControl': {
          source = edits.transaction('Add automation point', () =>
            edits.insertControl(request.track, request.localTick, request.kind, request.value)
          )
          break
        }
        case 'deleteControl':
          edits.transaction('Delete automation point', () => edits.deleteControl(request.source))
          break
        case 'addTrack':
          edits.transaction('Add track', () =>
            edits.addTrack(firstPitchedVoice(session.imageForSong(songId), edits.voicegroup))
          )
          break
        case 'removeTrack':
          edits.transaction('Remove track', () => edits.removeTrack(request.track))
          break
        case 'loop':
          edits.transaction('Change score loop', () =>
            edits.setLoop(request.startTick, request.endTick, request.enabled)
          )
          break
        case 'reverb':
          edits.transaction('Change reverb', () => edits.setReverb(request.value))
          break
        case 'tempo':
          edits.transaction('Change tempo', () => edits.setTempo(request.value))
          break
        case 'voicegroup': {
          const donorHeaderOffset = songHeaderOffset(session, request.donorSongId)
          if (donorHeaderOffset === null) {
            throw new Error(`Song ${request.donorSongId} has no playable instrument bank`)
          }
          const donor = readSongHeader(session.imageForSong(request.donorSongId), donorHeaderOffset)
          edits.transaction('Change instrument bank', () => edits.setVoicegroup(donor.voicegroup))
          break
        }
        case 'transposeTrack':
          edits.transposeTrack(request.track, request.semitones)
          break
        case 'batch':
          // Ordering is the session's problem, not this handler's: it names
          // each target by stable identity, so an early move cannot renumber
          // the notes the later edits are aimed at.
          eventIds = edits.applyBatch(
            request.label,
            request.edits.map((edit) =>
              edit.operation === 'insertControl'
                ? {
                    kind: 'insertControl' as const,
                    track: edit.track,
                    localTick: edit.localTick,
                    controller: edit.controller,
                    value: edit.value
                  }
                : edit.operation === 'deleteControl'
                  ? { kind: 'deleteControl' as const, source: edit.source }
                  : edit.operation === 'edit'
                    ? {
                        kind: 'edit' as const,
                        source: edit.source,
                        key: edit.key,
                        velocity: edit.velocity
                      }
                    : edit.operation === 'move'
                      ? { kind: 'move' as const, source: edit.source, deltaTicks: edit.deltaTicks }
                      : edit.operation === 'reassign'
                        ? {
                            kind: 'reassign' as const,
                            source: edit.source,
                            track: edit.track,
                            localTick: edit.localTick,
                            key: edit.key,
                            velocity: edit.velocity,
                            gateTicks: edit.gateTicks
                          }
                        : edit.operation === 'length'
                          ? { kind: 'length' as const, source: edit.source, ticks: edit.ticks }
                          : edit.operation === 'delete'
                            ? { kind: 'delete' as const, source: edit.source }
                            : {
                                kind: 'insert' as const,
                                track: edit.track,
                                localTick: edit.localTick,
                                key: edit.key,
                                velocity: edit.velocity,
                                gateTicks: edit.gateTicks
                              }
            ),
            request.historyGroup
          )
          break
        case 'undo':
          edits.undo()
          break
        case 'redo':
          edits.redo()
          break
      }
    } catch (cause) {
      // An edit aimed at something that is not a note, or at an address outside
      // the song, is a normal mistake for a click to make.
      return songEditPlanSchema.parse({
        ...planFor(session, songId),
        status: 'rejected',
        reason: cause instanceof Error ? cause.message : String(cause)
      })
    }

    session.invalidateSongCandidate(songId)
    const eventId = source ? edits.eventIdOf(source) : null
    return songEditPlanSchema.parse({ ...planFor(session, songId), source, eventId, eventIds })
  })

  /**
   * Describes what a selected note's key means, and who shares it.
   *
   * Both answers exist to stop an edit that looks right and sounds wrong. The
   * key of a drum note picks the drum rather than the pitch, and a pattern body
   * is often reached from several tracks, so one edit lands in all of them.
   */
  ipcMain.handle(IPC_CHANNELS.describeSongNote, (event, input: unknown): SongNoteContextResult => {
    assertTrustedRenderer(event)
    const request = songNoteRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) {
      const { image, details } = projectMusicAudioContext(project, request.songId)
      const song = readSong(image, details.tableOffset, request.songId)
      if (!song.header) throw new Error('The MIDI draft has no playable header')
      const bank = song.header.voicegroup - 0x08000000
      const voice = resolveVoice(image, bank, request.voice, request.key)
      return songNoteContextSchema.parse({
        status: 'ready',
        reason: 'Project instrument preview. Source note edits have independent identities.',
        keyRole: voice ? (voice.indirection === 'none' ? 'pitch' : voice.indirection) : 'unknown',
        fixedFrequency: voice?.fixedFrequency ?? false,
        instrument: voice ? describeInstrument(voice) : '',
        upOneEffect: transposeEffect(image, bank, request.voice, request.key, 1),
        upOctaveEffect: transposeEffect(image, bank, request.voice, request.key, 12),
        sharedWithTracks: [],
        referrerCount: 0
      })
    }
    const session = requireDocumentSession(request.sessionId)

    const unavailable = (reason: string): SongNoteContextResult =>
      songNoteContextSchema.parse({
        status: 'unavailable',
        reason,
        keyRole: 'unknown',
        fixedFrequency: false,
        instrument: '',
        upOneEffect: 'unknown',
        upOctaveEffect: 'unknown',
        sharedWithTracks: [],
        referrerCount: 0
      })

    const headerOffset = songHeaderOffset(session, request.songId)
    if (headerOffset === null) return unavailable('That slot holds no playable song')

    const image = session.imageForSong(request.songId)
    const header = readSongHeader(image, headerOffset)
    const voicegroup = new GbaAddressSpace(image.size).tryToOffset(header.voicegroup)
    if (voicegroup === null) return unavailable('This song names a voicegroup outside the ROM')

    const resolved = resolveVoice(image, voicegroup, request.voice, request.key)

    // Sharing is asked of the edit session, since it owns the block graph and
    // already knows how to turn a loop address into the block containing it.
    let sharedWithTracks: number[] = []
    let referrerCount = 0
    try {
      const edits = session.songEdits(request.songId, headerOffset)
      sharedWithTracks = [...edits.tracksReaching(request.blockOffset)]
      const resolvedBlock = edits.resolve({ blockOffset: request.blockOffset, eventIndex: 0 })
      referrerCount = edits.blocks.get(resolvedBlock.blockOffset)?.referrers.length ?? 0
    } catch {
      // A note addressed against an offset this song does not contain is not
      // worth failing the whole description for.
    }

    return songNoteContextSchema.parse({
      status: 'ready',
      reason: '',
      keyRole: resolved
        ? resolved.indirection === 'none'
          ? 'pitch'
          : resolved.indirection
        : 'unknown',
      fixedFrequency: resolved?.fixedFrequency ?? false,
      instrument: resolved ? describeInstrument(resolved) : '',
      upOneEffect: transposeEffect(image, voicegroup, request.voice, request.key, 1),
      upOctaveEffect: transposeEffect(image, voicegroup, request.voice, request.key, 12),
      sharedWithTracks,
      referrerCount
    })
  })

  /**
   * Describes an opened MIDI file the way an importer needs it described.
   *
   * The timing figures come first on purpose. MP2K has 24 ticks to a beat, so
   * whether a part survives the conversion is the question to answer before
   * anyone spends an afternoon assigning instruments to it.
   */
  const describeMidi = (session: RomDocumentSession): MidiImportResult => {
    const opened = session.importedMidi
    if (!opened) {
      return midiImportSchema.parse({
        status: 'unavailable',
        reason: 'No MIDI file is open',
        fileName: '',
        filePath: '',
        beatsPerMinute: 0,
        beatsPerBar: 4,
        lengthBeats: 0,
        ticksPerBeat: 0,
        warnings: [],
        tracks: []
      })
    }

    const { file, fileName, filePath } = opened
    const channelOwners = new Map<number, string[]>()
    file.tracks.forEach((track, index) => {
      if (track.notes.length === 0) return
      for (const channel of track.channels) {
        const owners = channelOwners.get(channel) ?? []
        owners.push(track.name || `Track ${index}`)
        channelOwners.set(channel, owners)
      }
    })
    const channelWarnings = [...channelOwners]
      .filter(([, owners]) => owners.length > 1)
      .map(
        ([channel, owners]) =>
          `MIDI channel ${channel + 1} is shared by ${owners.join(', ')}. ` +
          'Programs, volume and pan are channel-wide in ordinary MIDI playback; review these parts.'
      )
    const tempoWarnings =
      file.tempoChanges.length > 1
        ? [
            `This MIDI contains ${file.tempoChanges.length} tempo changes. The editable score currently starts at ${(
              file.tempoChanges[0]?.beatsPerMinute ?? 120
            ).toFixed(1)} BPM; later tempo changes are not converted yet.`
          ]
        : []
    return midiImportSchema.parse({
      status: 'ready',
      reason: '',
      fileName,
      filePath,
      beatsPerMinute: file.tempoChanges[0]?.beatsPerMinute ?? 120,
      beatsPerBar: file.beatsPerBar,
      lengthBeats: file.lengthBeats,
      ticksPerBeat: file.ticksPerBeat,
      warnings: [...file.warnings, ...channelWarnings, ...tempoWarnings],
      tracks: file.tracks
        .map((track, index) => {
          const notes = importedNotesOf(track)
          const mix = midiTrackMix(track)
          const fit = timingFit(notes)
          const keys = notes.map((note) => note.key)
          const firstBeat = notes.reduce(
            (earliest, note) => Math.min(earliest, note.beat),
            Number.POSITIVE_INFINITY
          )
          const initialProgram = track.programChanges.reduce<number | null>(
            (current, change) => (change.beat <= firstBeat ? change.program : current),
            null
          )
          // Overlaps matter because one MP2K track has limited polyphony and
          // the CGB channels have none at all.
          const overlapping = notes.filter((note, at) =>
            notes.some(
              (other, otherAt) =>
                otherAt !== at && other.beat < note.beat + note.beats && other.beat >= note.beat
            )
          ).length

          return {
            index,
            name: track.name,
            noteCount: notes.length,
            lowKey: keys.length > 0 ? Math.min(...keys) : 0,
            highKey: keys.length > 0 ? Math.max(...keys) : 0,
            channels: track.channels,
            programs: track.programs,
            initialProgram,
            programChanges: track.programChanges.length,
            initialVolume: mix.volume,
            initialPan: mix.pan,
            sourceVolume: track.mixChanges.some(
              (change) => change.kind === 'volume' || change.kind === 'expression'
            ),
            sourcePan: track.mixChanges.some((change) => change.kind === 'pan'),
            volumeChanges: mix.changes.filter((change) => change.kind === 'volume').length,
            panChanges: mix.changes.filter((change) => change.kind === 'pan').length,
            timingExact: fit.exact === fit.total,
            worstDriftTicks: Math.round(fit.worstDriftTicks * 1000) / 1000,
            tooShort: fit.tooShort,
            overlapping
          }
        })
        .filter((track) => track.noteCount > 0)
    })
  }

  ipcMain.handle(
    IPC_CHANNELS.openMidiFile,
    async (event, input: unknown): Promise<MidiImportResult> => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const session = requireDocumentSession(sessionId)

      const selection = await dialog.showOpenDialog({
        title: 'Import music from a MIDI file',
        properties: ['openFile'],
        filters: [{ name: 'MIDI', extensions: ['mid', 'midi'] }]
      })
      const filePath = selection.filePaths[0]
      if (selection.canceled || !filePath) {
        // Cancellation is not "the old file opened again". Returning the
        // existing description made the renderer retire a scratch score after
        // the user explicitly backed out of replacing it.
        return midiImportSchema.parse({
          status: 'unavailable',
          reason: '',
          fileName: '',
          filePath: '',
          beatsPerMinute: 0,
          beatsPerBar: 4,
          lengthBeats: 0,
          ticksPerBeat: 0,
          warnings: [],
          tracks: []
        })
      }

      try {
        const bytes = new Uint8Array(await readFile(filePath))
        session.setImportedMidi(basename(filePath), filePath, readMidi(bytes), bytes)
      } catch (cause) {
        return midiImportSchema.parse({
          status: 'unavailable',
          reason: cause instanceof Error ? cause.message : String(cause),
          fileName: basename(filePath),
          filePath: '',
          beatsPerMinute: 0,
          beatsPerBar: 4,
          lengthBeats: 0,
          ticksPerBeat: 0,
          warnings: [],
          tracks: []
        })
      }
      return describeMidi(session)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readImportedMidi, (event, input: unknown): MidiImportResult => {
    assertTrustedRenderer(event)
    const { sessionId } = sessionRequestSchema.parse(input)
    return describeMidi(requireDocumentSession(sessionId))
  })

  /**
   * Re-reads the opened file from disk, keeping everything chosen about it.
   *
   * The file is edited outside — in a sequencer, by a script — and listened to
   * here. Without this, hearing an edit means the open dialog again and every
   * instrument choice again, which is enough friction that people stop
   * listening; this makes the loop "save there, press reload here".
   */
  ipcMain.handle(
    IPC_CHANNELS.reloadImportedMidi,
    async (event, input: unknown): Promise<MidiImportResult> => {
      assertTrustedRenderer(event)
      const { sessionId } = sessionRequestSchema.parse(input)
      const session = requireDocumentSession(sessionId)
      const opened = session.importedMidi
      if (opened?.filePath) {
        try {
          const bytes = new Uint8Array(await readFile(opened.filePath))
          session.setImportedMidi(opened.fileName, opened.filePath, readMidi(bytes), bytes)
        } catch (cause) {
          return midiImportSchema.parse({
            status: 'unavailable',
            reason: cause instanceof Error ? cause.message : String(cause),
            fileName: opened.fileName,
            filePath: opened.filePath,
            beatsPerMinute: 0,
            beatsPerBar: 4,
            lengthBeats: 0,
            ticksPerBeat: 0,
            warnings: [],
            tracks: []
          })
        }
      }
      return describeMidi(session)
    }
  )

  /**
   * Builds a playable bundle from the opened file and the chosen instruments.
   *
   * Goes through `importedSongOfParts` and the ordinary bundler, so what plays
   * here is bounded by exactly the limits the cartridge would impose — the same
   * channel counts, the same envelopes, the same resampling. A preview that
   * flattered the arrangement would be worse than none.
   */
  ipcMain.handle(IPC_CHANNELS.readImportBundle, (event, input: unknown): SongBundleResult => {
    assertTrustedRenderer(event)
    const request = importPreviewRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)
    const opened = session.importedMidi
    const details = resolveTableDefinition(session, 'species').songDetails
    const maxDirectSoundVoices = details
      ? directSoundVoiceLimit(session.image, details)
      : DEFAULT_DIRECT_SOUND_VOICES

    const unavailable = (reason: string): SongBundleResult =>
      songBundleSchema.parse({
        status: 'unavailable',
        reason,
        songId: 0,
        maxDirectSoundVoices,
        bundle: null
      })

    if (!opened) return unavailable('No MIDI file is open')
    if (request.parts.length === 0) return unavailable('No parts are switched on')

    if (!details) return unavailable('This ROM has no song profile yet')
    const song = readSong(session.image, details.tableOffset, request.songId)
    if (!song.header) return unavailable('That song has no voicegroup to borrow')

    const parts = importedParts(session, request)

    if (parts.length === 0) return unavailable('Those parts hold no notes')

    const sequenced = importedSongOfParts(parts, {
      voicegroup: song.header.voicegroup,
      beatsPerMinute: request.beatsPerMinute ?? opened.file.tempoChanges[0]?.beatsPerMinute ?? 120,
      loopBeats: request.loopBeats ?? opened.file.lengthBeats,
      ...(request.reverb !== undefined ? { reverb: 0x80 | request.reverb } : {})
    })
    const bundle = toWireBundle(buildSongBundle(session.image, sequenced, 0, false))

    return songBundleSchema.parse({
      status: 'ready',
      reason: '',
      songId: 0,
      maxDirectSoundVoices,
      bundle
    })
  })

  /**
   * The instruments a song's voicegroup offers, described well enough to choose.
   *
   * Two things make a bare index useless. An entry may not be pitched at all —
   * a percussion entry uses the key to pick a drum — and nothing in the ROM
   * names any of them. So each entry is described by what it resolves to and,
   * where the ROM's own songs use it, the range of keys they use it at, which
   * is the closest thing to a name the data contains.
   */
  /**
   * How far to walk a voicegroup.
   *
   * There is no length field: a voicegroup ends where the next thing begins,
   * and nothing says where that is. A `voice` command carries seven bits, so
   * 128 is the most any song could select — and entries past the real end read
   * as unreadable and are dropped.
   */
  const VOICES_PER_GROUP = 128
  /**
   * How many songs to sequence when working out an instrument's usual range.
   *
   * Sequencing is not free and the answer converges fast — a handful of songs
   * sharing a bank establish where its instruments sit. The chosen song is
   * always among them.
   */
  const VOICE_USAGE_SAMPLE = 8

  ipcMain.handle(IPC_CHANNELS.readVoicePalette, (event, input: unknown): VoicePaletteResult => {
    assertTrustedRenderer(event)
    const { sessionId, songId } = songAudioRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return projectVoicePalette(project, songId)
    const session = requireDocumentSession(sessionId)

    const unavailable = (reason: string): VoicePaletteResult =>
      voicePaletteSchema.parse({ status: 'unavailable', reason, songId, voicegroup: 0, voices: [] })

    const details = resolveTableDefinition(session, 'species').songDetails
    if (!details) return unavailable('This ROM has no song profile yet')

    // Scratch songs and pending header edits may point at a different bank
    // than the cartridge song occupying this id.
    const rom = session.imageForSong(songId)
    const song = readSong(rom, details.tableOffset, songId)
    if (!song.header || song.headerOffset === null) return unavailable('That slot holds no song')
    const voicegroup = new GbaAddressSpace(rom.size).tryToOffset(song.header.voicegroup)
    if (voicegroup === null) return unavailable('This song names a voicegroup outside the ROM')

    // Where this ROM's own songs use each entry, which is the only evidence of
    // an instrument's intended range that the data actually carries.
    const usage = new Map<number, { low: number; high: number }>()
    let sampled = 0
    for (
      let candidate = 0;
      candidate < details.slotCount && sampled < VOICE_USAGE_SAMPLE;
      candidate += 1
    ) {
      const other = readSong(rom, details.tableOffset, candidate)
      if (!other.header || other.headerOffset === null) continue
      if (other.header.voicegroup >>> 0 !== song.header.voicegroup >>> 0) continue
      sampled += 1
      for (const note of sequenceSong(rom, other.headerOffset).notes) {
        const seen = usage.get(note.voice)
        if (!seen) usage.set(note.voice, { low: note.key, high: note.key })
        else {
          seen.low = Math.min(seen.low, note.key)
          seen.high = Math.max(seen.high, note.key)
        }
      }
    }

    const voices: VoicePaletteResult['voices'] = []
    for (let voice = 0; voice < VOICES_PER_GROUP; voice += 1) {
      const summary = readVoice(rom, voicegroup, voice)
      if (summary.kind === 'unreadable') continue

      const used = usage.get(voice)
      const percussion = summary.typeFlags.includes('percussion')
      const split = summary.typeFlags.includes('key split')
      const fixed = summary.typeFlags.includes('fixed frequency')
      // A drum kit and a fixed-frequency voice both ignore pitch, which is the
      // single fact that decides whether a melody can be played on it.
      const pitched = !percussion && !fixed

      // The decompilation's name where there is one, which is nearly always.
      // Falling back to the structural description keeps a hacked bank usable
      // rather than nameless.
      const named = voicegroupEntryName(song.header.voicegroup >>> 0, voice)
      const nature = named
        ? named
        : percussion
          ? 'drum kit'
          : split
            ? `${summary.kind} · split`
            : fixed
              ? `${summary.kind} · fixed pitch`
              : summary.kind

      const range = used ? `keys ${used.low}–${used.high}` : ''
      voices.push({
        voice,
        ...(percussion ? { drums: drumMap(rom, voicegroup, voice, voicegroupEntryName) } : {}),
        kind: summary.kind,
        flags: [...summary.typeFlags],
        pitched,
        lowKey: used?.low ?? null,
        highKey: used?.high ?? null,
        used: Boolean(used),
        label: [`${voice} · ${nature}`, range].filter(Boolean).join(' · ')
      })
    }

    return voicePaletteSchema.parse({
      status: 'ready',
      reason: '',
      songId,
      voicegroup: song.header.voicegroup >>> 0,
      voices
    })
  })

  /**
   * Writes a song out as a MIDI file.
   *
   * Through `imageForSong`, so what leaves is what is currently being heard —
   * pending edits included. Exporting the cartridge's version of a song
   * somebody had just spent an hour changing would be a quiet way to lose work.
   */
  ipcMain.handle(
    IPC_CHANNELS.exportSongMidi,
    async (event, input: unknown): Promise<ExportedFileResult> => {
      assertTrustedRenderer(event)
      const { sessionId, songId } = songAudioRequestSchema.parse(input)

      const unavailable = (reason: string): ExportedFileResult =>
        exportedFileSchema.parse({
          status: 'unavailable',
          reason,
          filePath: '',
          trackCount: 0,
          noteCount: 0
        })
      const cancelled = (): ExportedFileResult =>
        exportedFileSchema.parse({
          status: 'cancelled',
          reason: '',
          filePath: '',
          trackCount: 0,
          noteCount: 0
        })

      // A project song is already a MIDI file, so its draft is exported as the
      // exact bytes the editor holds: loop markers, every controller and any
      // event the studio does not model survive, where re-encoding the score
      // would keep only what the score represents. Nothing in the project changes.
      const project = getExpansionSession(sessionId)
      if (project) {
        const preview = projectMusicDraft(project, songId).sourcePreview()
        const name = basename(preview.path, extname(preview.path))
        const selection = await dialog.showSaveDialog({
          title: 'Export song as MIDI',
          defaultPath: `${name}${preview.beforeRevision === preview.afterRevision ? '' : '-draft'}.mid`,
          filters: [{ name: 'MIDI', extensions: ['mid'] }]
        })
        if (selection.canceled || !selection.filePath) return cancelled()
        await writeFile(selection.filePath, preview.after)
        const file = readMidi(preview.after)
        return exportedFileSchema.parse({
          status: 'saved',
          reason:
            preview.beforeRevision === preview.afterRevision
              ? 'An exact copy of the project file.'
              : 'Includes your unsaved edits; the project file is unchanged until you Save to project.',
          filePath: selection.filePath,
          trackCount: file.tracks.filter((track) => track.notes.length > 0).length,
          noteCount: file.tracks.reduce((total, track) => total + track.notes.length, 0)
        })
      }
      const session = requireDocumentSession(sessionId)

      const details = resolveTableDefinition(session, 'species').songDetails
      if (!details) return unavailable('This ROM has no song profile yet')

      const image = session.imageForSong(songId)
      const song = readSong(image, details.tableOffset, songId)
      if (!song.header || song.headerOffset === null) {
        return unavailable('That slot holds no playable song')
      }

      const sequenced = sequenceSong(image, song.headerOffset)
      if (sequenced.notes.length === 0) return unavailable('That song has no notes to write')

      const label = songLabel(details, songId)
      const selection = await dialog.showSaveDialog({
        title: 'Export song as MIDI',
        defaultPath: `${label.replace(/[^\w-]+/g, '-')}.mid`,
        filters: [{ name: 'MIDI', extensions: ['mid'] }]
      })
      if (selection.canceled || !selection.filePath) return cancelled()

      await writeFile(selection.filePath, songToMidi(sequenced, label))
      const clip = sequenced.canonicalTicks ?? sequenced.lengthTicks
      const written = sequenced.notes.filter((note) => note.startTick < clip)
      return exportedFileSchema.parse({
        status: 'saved',
        reason: midiExportLimitations(sequenced).join(' '),
        filePath: selection.filePath,
        trackCount: new Set(written.map((note) => note.track)).size,
        noteCount: written.length
      })
    }
  )

  /**
   * Slack past a scratch song, so editing it has somewhere to grow.
   *
   * An edited block that outgrows its home needs room, and the allocator cannot
   * yet be asked for any. A scratch song is not in the cartridge, so it can
   * simply be given more than it needs.
   */
  const SCRATCH_PADDING = 0x2000

  /**
   * Lays a song out past the end of the image and points the slot at it.
   *
   * Shared by importing and by adding a track, so both produce the same thing:
   * an ordinary song that happens to live where a cartridge does not reach.
   */
  const layoutScratchSong = (
    session: RomDocumentSession,
    details: { readonly tableOffset: number },
    songId: number,
    parts: readonly ImportedPart[],
    options: Parameters<typeof writeSongInto>[3],
    /** Where its section markers live; a fresh key when the score has no source to recognise. */
    sectionKey?: string
  ): ImportToSongResult => {
    // Always from the pristine image: laying out over the previous scratch copy
    // would grow the file a little further every time a track was added.
    const original = session.image.exportBytes()
    const start = (original.length + 3) & ~3
    // The editable draft reserves all ten MP2K header slots up front. Adding a
    // part can then be a normal undoable score command instead of rebuilding
    // the draft and throwing away its history.
    const scratchOptions = { ...options, trackCapacity: 10 }
    const length = songLayoutLength(parts, scratchOptions)
    const bytes = new Uint8Array(start + length + SCRATCH_PADDING)
    bytes.set(original, 0)

    const layout = writeSongInto(bytes, start, parts, scratchOptions)
    writeSongPointer(bytes, details.tableOffset + songId * SONG_ENTRY_SIZE, layout.headerOffset)
    // The slack behind the layout is where edited blocks grow into. Without it
    // the first note anyone adds has nowhere to go, and is silently dropped.
    session.setSongBase(
      songId,
      RomImage.from(bytes),
      { start: start + layout.length, length: SCRATCH_PADDING },
      sectionKey
    )

    return importToSongSchema.parse({
      status: 'ready',
      reason: '',
      songId,
      trackCount: parts.length,
      noteCount: parts.reduce((total, part) => total + part.notes.length, 0),
      bytes: layout.length,
      shortenedNotes: layout.shortenedNotes
    })
  }

  /**
   * An instrument from a bank that plays pitches rather than drums.
   *
   * Entry 0 is a percussion kit in a good many voicegroups, so it is a poor
   * default for a part somebody is about to write a melody into. Walking the
   * bank for the first entry whose key means a pitch is a better guess, and one
   * the data can make on its own.
   */
  const firstPitchedVoice = (image: RomImage, voicegroup: number): number => {
    const offset = new GbaAddressSpace(image.size).tryToOffset(voicegroup)
    if (offset === null) return 0
    for (let voice = 0; voice < 128; voice += 1) {
      const resolved = resolveVoice(image, offset, voice, 60)
      if (resolved && resolved.indirection !== 'percussion' && !resolved.fixedFrequency)
        return voice
    }
    return 0
  }

  /** Points a song table entry at a header. */
  const writeSongPointer = (bytes: Uint8Array, at: number, headerOffset: number): void => {
    const pointer = (headerOffset + GBA_ROM_BASE) >>> 0
    bytes[at] = pointer & 0xff
    bytes[at + 1] = (pointer >>> 8) & 0xff
    bytes[at + 2] = (pointer >>> 16) & 0xff
    bytes[at + 3] = (pointer >>> 24) & 0xff
  }

  /**
   * The parts of the opened MIDI, cleaned as the import screen asked.
   *
   * Shared by the preview and the layout so that what gets written is exactly
   * what was heard — the alternative is a preview that lies.
   */
  const importedParts = (
    session: RomDocumentSession,
    request: ImportPreviewRequest
  ): ImportedPart[] => {
    const opened = session.importedMidi
    if (!opened) return []
    return request.parts
      .map((part) => {
        const track = opened.file.tracks[part.track]
        if (!track) return null
        const raw = importedNotesOf(track)
        const sourceMix = midiTrackMix(track)
        const cleaned = cleanImportedPart(raw, {
          quantiseBeats: request.quantiseBeats > 0 ? request.quantiseBeats : undefined
        })
        return {
          notes: request.monophonic
            ? cleaned.notes
            : quantiseImportedNotes(raw, request.quantiseBeats),
          voice: part.voice,
          transpose: part.transpose,
          volume: part.volume,
          pan: part.pan,
          // Bends are offsets from the written pitch, so they survive transpose and quantising as they are.
          bends: importedBendsOf(track),
          // The import controls are trims over the MIDI's own automation. If
          // untouched, every CC value is exact; moving one shifts the curve
          // without flattening it to one number.
          mixChanges: sourceMix.changes.map((change) => ({
            ...change,
            value:
              change.kind === 'volume'
                ? Math.max(0, Math.min(127, change.value + part.volume - sourceMix.volume))
                : Math.max(-64, Math.min(63, change.value + part.pan - sourceMix.pan))
          }))
        }
      })
      .filter((part): part is NonNullable<typeof part> => part !== null)
      .map((part) => ({ ...part, notes: [...part.notes] }))
  }

  ipcMain.handle(
    IPC_CHANNELS.importProjectMidi,
    async (event, input: unknown): Promise<ImportToSongResult> => {
      assertTrustedRenderer(event)
      const request = projectMidiImportRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (!project) throw new Error('Importing a MIDI as a source song applies to an open project')
      const selection = await dialog.showOpenDialog({
        title: 'Import a MIDI file as a new project song',
        properties: ['openFile'],
        filters: [{ name: 'MIDI', extensions: ['mid', 'midi'] }]
      })
      const filePath = selection.filePaths[0]
      if (selection.canceled || !filePath)
        return importToSongSchema.parse({
          status: 'unavailable',
          reason: '',
          songId: request.songId,
          trackCount: 0,
          noteCount: 0,
          bytes: 0,
          shortenedNotes: 0
        })
      const created = importProjectMidi(project, request, {
        name: basename(filePath),
        bytes: new Uint8Array(await readFile(filePath))
      })
      if (created.status === 'ready') broadcastDocumentChange(event, request.sessionId, 'apply')
      return created
    }
  )

  /**
   * Starts a native score directly, without manufacturing a MIDI file first.
   *
   * A positive loop gives an otherwise silent song a real duration: every
   * empty track waits to the boundary and loops, so the piano roll is already
   * a usable canvas before the first note is inserted.
   */
  ipcMain.handle(IPC_CHANNELS.createBlankSong, (event, input: unknown): ImportToSongResult => {
    assertTrustedRenderer(event)
    const request = blankSongRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) {
      const created = createProjectSong(project, request)
      if (created.status === 'ready') broadcastDocumentChange(event, request.sessionId, 'apply')
      return created
    }
    const session = requireDocumentSession(request.sessionId)

    const unavailable = (reason: string): ImportToSongResult =>
      importToSongSchema.parse({
        status: 'unavailable',
        reason,
        songId: request.songId,
        trackCount: 0,
        noteCount: 0,
        bytes: 0,
        shortenedNotes: 0
      })

    const details = resolveTableDefinition(session, 'species').songDetails
    if (!details) return unavailable('This ROM has no song profile yet')

    const donor = readSong(session.image, details.tableOffset, request.songId)
    if (!donor.header) return unavailable('That slot has no voicegroup to borrow')

    return layoutScratchSong(
      session,
      details,
      request.songId,
      request.voices.map((voice) => emptyPart(voice)),
      {
        voicegroup: donor.header.voicegroup,
        beatsPerMinute: request.beatsPerMinute,
        loopTicks: Math.max(1, Math.round(request.loopBeats * MP2K_TICKS_PER_BEAT)),
        reverb: 0x80 | request.reverb
      }
    )
  })

  /**
   * Lays the opened file out as a song, so the score editor can open it.
   *
   * The bytes go past the end of the ROM's own image and the song table entry
   * is repointed at them. Everything downstream then treats it as an ordinary
   * song — which is the point: importing should not need a second editor.
   *
   * That space does not exist on a cartridge. The song can be played, edited
   * and exported; saving it needs the allocator to find it a real home.
   */
  ipcMain.handle(IPC_CHANNELS.importToSong, (event, input: unknown): ImportToSongResult => {
    assertTrustedRenderer(event)
    const request = importPreviewRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)

    const unavailable = (reason: string): ImportToSongResult =>
      importToSongSchema.parse({
        status: 'unavailable',
        reason,
        songId: request.songId,
        trackCount: 0,
        noteCount: 0,
        bytes: 0,
        shortenedNotes: 0
      })

    const opened = session.importedMidi
    if (!opened) return unavailable('No MIDI file is open')

    const details = resolveTableDefinition(session, 'species').songDetails
    if (!details) return unavailable('This ROM has no song profile yet')

    const donor = readSong(session.image, details.tableOffset, request.songId)
    if (!donor.header) return unavailable('That slot has no voicegroup to borrow')

    const spareVoice = firstPitchedVoice(session.image, donor.header.voicegroup)
    const parts = [
      ...importedParts(session, request),
      // Silent parts, so a melody has somewhere to be written without the song
      // having to be laid out all over again. Given a pitched instrument,
      // because entry 0 is a drum kit in a good many banks and a part that
      // arrives as percussion is not what anyone means by an empty track.
      ...Array.from({ length: request.extraTracks ?? 0 }, () => emptyPart(spareVoice))
    ]
    if (parts.length === 0) return unavailable('No parts are switched on')
    if (parts.length > 10) {
      return unavailable(`This score needs ${parts.length} tracks; the game's player supports ten`)
    }

    return layoutScratchSong(
      session,
      details,
      request.songId,
      parts,
      {
        voicegroup: donor.header.voicegroup,
        beatsPerMinute:
          request.beatsPerMinute ?? opened.file.tempoChanges[0]?.beatsPerMinute ?? 120,
        ...((request.loopBeats ?? opened.file.lengthBeats) > 0
          ? {
              loopTicks: Math.max(
                1,
                Math.round((request.loopBeats ?? opened.file.lengthBeats) * MP2K_TICKS_PER_BEAT)
              )
            }
          : {}),
        ...(request.reverb !== undefined ? { reverb: 0x80 | request.reverb } : {})
      },
      `midi:${opened.contentHash}`
    )
  })

  /**
   * Places a score's parts through the verified allocator and stages the exact
   * bytes only after the ordinary reader reproduces the same performance.
   *
   * This is deliberately source-agnostic. Once MIDI or a blank canvas has
   * become an editable scratch song, its current playback state is the source
   * of truth and both workflows deserve the same safety checks.
   */
  const prepareSongPartsCommit = (
    session: RomDocumentSession,
    details: { readonly tableOffset: number },
    parts: readonly ImportedPart[],
    options: SongWriteOptions,
    destinationSongId: number,
    title: string
  ): ChangeSetPreview => {
    const destination = readSong(session.image, details.tableOffset, destinationSongId)
    if (destination.headerOffset === null) {
      throw new Error('That destination slot has no table entry to repoint')
    }
    if (parts.length === 0) throw new Error('No parts are switched on')
    if (parts.length > 10) {
      throw new Error(`This song needs ${parts.length} tracks; the game's player has ten`)
    }

    const image = session.image
    const length = songLayoutLength(parts, options)
    const space = songWriteSpace(session)
    const proposal = space.allocation.propose(length, 16, `song ${destinationSongId}`)
    if (isRefusal(proposal)) {
      throw new Error(
        `No verified free-space span can hold this ${length} B song; ` +
          `the largest available span is ${proposal.refusal.largestAvailable} B`
      )
    }
    const start = proposal.allocation.span.start

    // The layout writes absolute pointers, so it works on a full-size copy and
    // the finished span becomes the patch.
    const candidateBytes = image.exportBytes().slice()
    const layout = writeSongInto(candidateBytes, start, parts, options)
    const songBytes = candidateBytes.slice(start, start + layout.length)
    const entryOffset = details.tableOffset + destinationSongId * SONG_ENTRY_SIZE
    const pointerBytes = new Uint8Array(4)
    writeSongPointer(pointerBytes, 0, layout.headerOffset)

    const builder = new ChangeSetBuilder(session.image, title)
    builder.patch(start, songBytes, `song data — ${parts.length} tracks, ${layout.length} bytes`)
    builder.patch(entryOffset, pointerBytes, 'song table entry, repointed at the new header')
    const changeSet = builder.build()

    // Read the song back before staging, like every other write here.
    const candidate = applyChangeSet(session.image, changeSet)
    const written = readSong(candidate, details.tableOffset, destinationSongId)
    if (
      !written.header ||
      written.header.voicegroup !== options.voicegroup ||
      written.header.trackCount !== parts.length ||
      written.header.reverb !== (options.reverb ?? 0)
    ) {
      throw new Error('Round-trip verification failed: the header did not take')
    }
    const sequencedBack = sequenceSong(candidate, written.headerOffset!)
    const laidOut = sequenceSong(RomImage.from(candidateBytes), layout.headerOffset)
    const wanted = parts.reduce((sum, part) => sum + part.notes.length, 0)
    const loopTicks = 'loopTicks' in options ? options.loopTicks : undefined
    const readBack = sequencedBack.notes.filter(
      (note) => loopTicks === undefined || note.startTick < loopTicks
    ).length
    if (readBack !== wanted) {
      throw new Error(`Round-trip verification failed: ${readBack} of ${wanted} notes read back`)
    }
    const performance = (song: ReturnType<typeof sequenceSong>): string => {
      const clip = song.canonicalTicks ?? song.lengthTicks
      return JSON.stringify({
        header: {
          trackCount: song.header.trackCount,
          priority: song.header.priority,
          reverb: song.header.reverb,
          voicegroup: song.header.voicegroup
        },
        notes: song.notes
          .filter((note) => note.startTick < clip)
          .map(({ source: _source, ...note }) => note),
        tempoChanges: song.tempoChanges.filter((change) => change.tick < clip),
        controlChanges: song.controlChanges
          .filter((change) => change.tick < clip)
          .map((change) => ({
            track: change.track,
            tick: change.tick,
            kind: change.kind,
            value: change.value
          })),
        trackLoops: song.trackLoops,
        canonicalTicks: song.canonicalTicks
      })
    }
    if (performance(sequencedBack) !== performance(laidOut)) {
      throw new Error('Round-trip verification failed: the written performance changed')
    }

    const authorization = {
      canApply: space.canApply,
      blockedReason: space.blockedReason
    }
    session.stageChangeSet(changeSet, authorization)
    return createChangeSetPreview(changeSet, authorization.canApply, authorization.blockedReason)
  }

  const prepareNativeScratchCommit = (
    session: RomDocumentSession,
    details: SongDetailsDefinition,
    scratchSongId: number,
    destinationSongId: number
  ): ChangeSetPreview => {
    if (destinationSongId < 0 || destinationSongId >= details.slotCount) {
      throw new Error('That destination is outside the song table')
    }
    const destination = readSong(session.image, details.tableOffset, destinationSongId)
    if (!destination.header) throw new Error('That destination has no readable song header')
    const source = requireScratchImportSource(session, details.tableOffset, scratchSongId)
    const space = songWriteSpace(session)
    const changeSet = buildScratchSongChangeSet(
      session.image,
      source.image,
      source.song.headerOffset,
      details.tableOffset + destinationSongId * SONG_ENTRY_SIZE,
      allocatorReserver(space.allocation)
    )
    session.stageChangeSet(changeSet, space)
    return createChangeSetPreview(changeSet, space.canApply, space.blockedReason)
  }

  /** Writes the exact current scratch score, independent of how it began. */
  ipcMain.handle(
    IPC_CHANNELS.previewScratchSongCommit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = scratchSongCommitRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      const details = resolveTableDefinition(session, 'species').songDetails
      if (!details) throw new Error('This ROM has no song profile yet')
      return prepareNativeScratchCommit(
        session,
        details,
        request.scratchSongId,
        request.destinationSongId
      )
    }
  )

  /**
   * Writes an imported song into the cartridge for real.
   *
   * An editable scratch score takes the generic path above. Direct import is
   * retained for callers that have not entered the editor yet.
   */
  ipcMain.handle(IPC_CHANNELS.commitImportToRom, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = commitImportRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)
    const details = resolveTableDefinition(session, 'species').songDetails
    if (!details) throw new Error('This ROM has no song profile yet')

    if (request.scratchSongId !== undefined) {
      return prepareNativeScratchCommit(
        session,
        details,
        request.scratchSongId,
        request.destinationSongId
      )
    }

    const opened = session.importedMidi
    if (!opened) throw new Error('No MIDI file is open')
    const donor = readSong(session.image, details.tableOffset, request.songId)
    if (!donor.header) throw new Error('That song has no voicegroup to borrow')
    const parts = [
      ...importedParts(session, request),
      ...Array.from({ length: request.extraTracks ?? 0 }, () =>
        emptyPart(firstPitchedVoice(session.image, donor.header!.voicegroup))
      )
    ]
    const options: SongWriteOptions = {
      voicegroup: donor.header.voicegroup,
      beatsPerMinute: request.beatsPerMinute ?? opened.file.tempoChanges[0]?.beatsPerMinute ?? 120,
      ...(request.reverb !== undefined ? { reverb: 0x80 | request.reverb } : {}),
      ...(request.loopBeats !== undefined && request.loopBeats > 0
        ? { loopTicks: Math.max(1, Math.round(request.loopBeats * MP2K_TICKS_PER_BEAT)) }
        : {})
    }
    return prepareSongPartsCommit(
      session,
      details,
      parts,
      options,
      request.destinationSongId,
      `Write "${opened.fileName}" as song ${request.destinationSongId}`
    )
  })

  /**
   * Adds an empty track to a scratch song, keeping the music already in it.
   *
   * The song is read back — edits and all — an empty part appended, and the
   * whole thing laid out again. Growing a header in place would shift every
   * track after it, which is the allocator's problem; a song that lives outside
   * the cartridge can simply be rewritten.
   *
   * The undo history does not survive, because the blocks it refers to no
   * longer exist. Everything that was played does.
   */
  ipcMain.handle(IPC_CHANNELS.addScratchTrack, (event, input: unknown): ImportToSongResult => {
    assertTrustedRenderer(event)
    const { sessionId, songId } = songAudioRequestSchema.parse(input)
    const session = requireDocumentSession(sessionId)

    const refuse = (reason: string): ImportToSongResult =>
      importToSongSchema.parse({
        status: 'unavailable',
        reason,
        songId,
        trackCount: 0,
        noteCount: 0,
        bytes: 0,
        shortenedNotes: 0
      })

    if (!session.hasSongBase(songId)) {
      return refuse('Adding a track to a song in the ROM needs the write path')
    }
    const details = resolveTableDefinition(session, 'species').songDetails
    if (!details) return refuse('This ROM has no song profile yet')

    const image = session.imageForSong(songId)
    const song = readSong(image, details.tableOffset, songId)
    if (!song.header || song.headerOffset === null) return refuse('That song could not be read')

    const sequenced = sequenceSong(image, song.headerOffset)
    const parts = [
      ...songToParts(sequenced, image),
      emptyPart(firstPitchedVoice(image, song.header.voicegroup))
    ]

    if (parts.length > 10) return refuse("The game's music player supports at most ten tracks")

    // A new track keeps the score's markers where they were.
    return layoutScratchSong(
      session,
      details,
      songId,
      parts,
      scoreWriteOptions(song.header, sequenced),
      session.sectionKeyForSong(songId)
    )
  })

  ipcMain.handle(IPC_CHANNELS.discardScratchSong, (event, input: unknown): ImportToSongResult => {
    assertTrustedRenderer(event)
    const { sessionId, songId } = songAudioRequestSchema.parse(input)
    requireDocumentSession(sessionId).clearSongBase(songId)
    return importToSongSchema.parse({
      status: 'ready',
      reason: '',
      songId,
      trackCount: 0,
      noteCount: 0,
      bytes: 0,
      shortenedNotes: 0
    })
  })

  ipcMain.handle(IPC_CHANNELS.readSongLevels, (event, input: unknown): SongLevelsResult => {
    assertTrustedRenderer(event)
    const { sessionId, songId } = songAudioRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return projectSongLevels(project, songId)
    const session = requireDocumentSession(sessionId)
    const details = resolveTableDefinition(session, 'species').songDetails
    const levels = details ? readSongLevels(session.imageForSong(songId), details, songId) : null
    return songLevelsSchema.parse({
      status: levels ? 'ready' : 'unavailable',
      reason: levels ? '' : 'That slot holds no playable song',
      songId,
      buckets: levels?.buckets ?? 0,
      tracks: levels?.tracks ?? []
    })
  })

  /** The bundle playback gets, for either kind of document. */
  const songBundleResult = (sessionId: string, songId: number): SongBundleResult => {
    const project = getExpansionSession(sessionId)
    if (project) return projectSongBundle(project, songId)
    const session = requireDocumentSession(sessionId)
    const details = resolveTableDefinition(session, 'species').songDetails
    const headerOffset = details ? songHeaderOffset(session, songId) : null
    const edits = headerOffset === null ? null : session.songEdits(songId, headerOffset)
    const bundle = details
      ? readSongBundle(
          session.imageForSong(songId),
          details,
          songId,
          edits ? (source) => edits.identify(source) : undefined
        )
      : null
    const maxDirectSoundVoices = details
      ? directSoundVoiceLimit(session.image, details)
      : DEFAULT_DIRECT_SOUND_VOICES
    return songBundleSchema.parse({
      status: bundle ? 'ready' : 'unavailable',
      reason: bundle
        ? ''
        : details
          ? 'That slot holds no playable song'
          : 'This ROM has no song profile yet',
      songId,
      maxDirectSoundVoices,
      bundle
    })
  }

  ipcMain.handle(IPC_CHANNELS.readSongBundle, (event, input: unknown): SongBundleResult => {
    assertTrustedRenderer(event)
    const { sessionId, songId } = songAudioRequestSchema.parse(input)
    return songBundleResult(sessionId, songId)
  })

  ipcMain.handle(
    IPC_CHANNELS.predictSongVoiceCuts,
    (event, input: unknown): SongVoiceCutsResult => {
      assertTrustedRenderer(event)
      const { sessionId, songId } = songAudioRequestSchema.parse(input)
      const result = songBundleResult(sessionId, songId)
      if (result.status !== 'ready' || !result.bundle)
        return songVoiceCutsSchema.parse({
          status: 'unavailable',
          reason: result.reason,
          songId,
          maxDirectSoundVoices: result.maxDirectSoundVoices,
          cuts: [],
          tailCuts: 0
        })
      const events = Mp2kSynth.predictReplacements(
        fromWireBundle(result.bundle as WireSongBundle),
        {
          maxDirectSoundVoices: result.maxDirectSoundVoices
        }
      )
      const held = events.filter((cut) => !cut.releasing && cut.eventId !== undefined)
      return songVoiceCutsSchema.parse({
        status: 'ready',
        reason: '',
        songId,
        maxDirectSoundVoices: result.maxDirectSoundVoices,
        cuts: held.map((cut) => ({
          tick: cut.tick,
          track: cut.track,
          eventId: cut.eventId,
          incomingTrack: cut.incomingTrack,
          channel: cut.channel,
          dropped: cut.incomingEventId === cut.eventId
        })),
        tailCuts: events.length - held.length
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.suggestVoiceCutFixes,
    (event, input: unknown): VoiceCutFixesResult => {
      assertTrustedRenderer(event)
      const { sessionId, songId, eventId, tick } = voiceCutFixRequestSchema.parse(input)
      const result = songBundleResult(sessionId, songId)
      if (result.status !== 'ready' || !result.bundle)
        return voiceCutFixesSchema.parse({
          status: 'unavailable',
          reason: result.reason,
          fixes: [],
          diagnosis: null
        })
      return voiceCutFixesSchema.parse({
        status: 'ready',
        reason: '',
        ...suggestCutFixes(
          fromWireBundle(result.bundle as WireSongBundle),
          { eventId, tick },
          { maxDirectSoundVoices: result.maxDirectSoundVoices }
        )
      })
    }
  )

  /**
   * Resolves every key of one part's current instrument for immediate playing.
   *
   * This is deliberately separate from the transport bundle. A silent blank
   * track has no scheduled notes for `buildSongBundle` to resolve, yet it is
   * exactly the place where audition matters most. Artificial notes are used
   * only to perform the ROM-dependent key-split/percussion lookup; none are
   * left in the returned playback schedule.
   */
  ipcMain.handle(IPC_CHANNELS.readSongAuditionBundle, (event, input: unknown): SongBundleResult => {
    assertTrustedRenderer(event)
    const request = songAuditionRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return projectSongBundle(project, request.songId, request.track)
    const session = requireDocumentSession(request.sessionId)
    const details = resolveTableDefinition(session, 'species').songDetails
    const image = session.imageForSong(request.songId)
    const headerOffset = details ? songHeaderOffset(session, request.songId) : null
    const maxDirectSoundVoices = details
      ? directSoundVoiceLimit(session.image, details)
      : DEFAULT_DIRECT_SOUND_VOICES

    if (!details || headerOffset === null) {
      return songBundleSchema.parse({
        status: 'unavailable',
        reason: details ? 'That slot holds no playable song' : 'This ROM has no song profile yet',
        songId: request.songId,
        maxDirectSoundVoices,
        bundle: null
      })
    }

    const bundle = readSongAuditionBundle(image, details, request.songId, request.track)

    return songBundleSchema.parse({
      status: bundle ? 'ready' : 'unavailable',
      reason: bundle ? '' : 'That instrument does not produce audio on any key',
      songId: request.songId,
      maxDirectSoundVoices,
      bundle
    })
  })

  ipcMain.handle(IPC_CHANNELS.readSongTimeline, (event, input: unknown): SongTimelineResult => {
    assertTrustedRenderer(event)
    const { sessionId, songId } = songAudioRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return projectSongTimeline(project, songId)
    const session = requireDocumentSession(sessionId)
    const details = resolveTableDefinition(session, 'species').songDetails
    const headerOffset = details ? songHeaderOffset(session, songId) : null
    const edits = headerOffset === null ? null : session.songEdits(songId, headerOffset)
    const timeline = details
      ? readSongTimeline(
          session.imageForSong(songId),
          details,
          songId,
          edits ? (source) => edits.identify(source) : undefined
        )
      : null
    if (!timeline) {
      return songTimelineSchema.parse({
        status: 'unavailable',
        reason: details ? 'That slot holds no playable song' : 'This ROM has no song profile yet',
        songId,
        loopTicks: 0,
        loopSeconds: 0,
        loops: false,
        loopLandingTick: null,
        reverb: 0,
        voicegroup: 0,
        voicegroupSongId: null,
        ticksPerBeat: 24,
        tempoChanges: [],
        tracks: [],
        trackCapacity: 0,
        notes: [],
        controls: [],
        lowKey: 0,
        highKey: 0
      })
    }
    let voicegroupSongId: number | null = null
    for (let candidateId = 0; candidateId < details!.slotCount; candidateId += 1) {
      const candidate = readSong(session.image, details!.tableOffset, candidateId)
      if (candidate.header?.voicegroup !== timeline.voicegroup) continue
      voicegroupSongId = candidateId
      if (candidateId === songId) break
    }
    return songTimelineSchema.parse({
      status: 'ready',
      reason: '',
      ...timeline,
      voicegroupSongId,
      arrangementKey: session.arrangementKeyForSong(songId),
      sectionKey: session.sectionKeyForSong(songId),
      trackCapacity: session.hasSongBase(songId) ? 10 : timeline.tracks.length
    })
  })

  ipcMain.handle(IPC_CHANNELS.readSongVoices, (event, input: unknown): SongVoicesResult => {
    assertTrustedRenderer(event)
    const { sessionId, songId } = songAudioRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return projectSongVoices(project, songId)
    return readSongVoicesForSession(requireDocumentSession(sessionId), songId)
  })

  ipcMain.handle(IPC_CHANNELS.readVoicePreview, (event, input: unknown): VoicePreviewResult => {
    assertTrustedRenderer(event)
    const { sessionId, songId, voice } = voicePreviewRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) return projectVoicePreview(project, songId, voice)
    return readVoicePreviewForSession(requireDocumentSession(sessionId), songId, voice)
  })

  ipcMain.handle(IPC_CHANNELS.previewMapPaint, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = mapPaintRequestSchema.parse(input)

    const project = getExpansionSession(request.sessionId)
    if (project) return previewProjectPaint(project, request)

    return previewMapPaint(request)
  })

  ipcMain.handle(IPC_CHANNELS.previewEventEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = eventEditRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return previewProjectEventEdit(project, request)
    return previewEventEdit(request)
  })

  ipcMain.handle(IPC_CHANNELS.previewEventMoves, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = eventMovesRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return previewProjectEventMoves(project, request)
    return previewEventMoves(request)
  })

  ipcMain.handle(IPC_CHANNELS.previewEventRemovals, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = eventRemovalsRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return previewProjectEventRemovals(project, request)

    // A ROM's event table is reallocated by each removal — `planMapEventRemove`
    // finds new free space and renumbers what follows — so several of them
    // cannot become one change set without rewriting that planner. One is the
    // ordinary case and goes through the ordinary path, so pressing Delete on
    // a single event works on either backend; a range says why it does not.
    if (request.removals.length > 1) {
      throw new Error(
        'Removing several events at once is a source-project edit. On a ROM each removal ' +
          'reallocates the map’s event table, so remove them one at a time.'
      )
    }

    const only = request.removals[0]
    if (!only) throw new Error('No events were named for removal')
    return removeOneRomEvent(request.sessionId, {
      group: request.group,
      number: request.number,
      kind: only.kind,
      index: only.index,
      acceptShared: request.acceptShared
    })
  })

  ipcMain.handle(IPC_CHANNELS.previewMapRecordEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const recordRequest = mapRecordEditRequestSchema.parse(input)
    const recordProject = getExpansionSession(recordRequest.sessionId)
    if (recordProject) return previewProjectRecordEdit(recordProject, recordRequest)
    return previewMapRecordEdit(recordRequest)
  })

  ipcMain.handle(IPC_CHANNELS.readEditorEntity, (event, input: unknown): EditorEntityResult => {
    assertTrustedRenderer(event)
    const { sessionId, editorId, entityId } = entityReadRequestSchema.parse(input)
    const project = getExpansionSession(sessionId)
    if (project) {
      return editorEntitySchema.parse(readProjectEditorEntity(project, editorId, entityId))
    }
    const reader = requireReadyTableReader(requireDocumentSession(sessionId), editorId)
    return editorEntitySchema.parse(reader.readEntityById(entityId))
  })

  // -------------------------------------------------------------------------
  // Shops, the flag and variable budget, fly destinations, ROM-wide text, and
  // the opening. Five kinds of data the tool could not previously reach.
  // -------------------------------------------------------------------------

  ipcMain.handle(IPC_CHANNELS.readShops, (event, input: unknown): ShopList => {
    assertTrustedRenderer(event)
    const request = sessionRequestSchema.parse(input)

    const project = getExpansionSession(request.sessionId)
    if (project) return readShopsForProject(project)

    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)

    const items = createItemNameResolver(session)
    // Script entry labels name a map by its numbers. A shop is a place, so the
    // numbers are swapped for the name the game itself shows.
    const mapNames = new Map(
      summarizeMaps(session.image, mapProfile).maps.map((map) => [
        `${map.key.group}.${map.key.number}`,
        map.regionName
      ])
    )
    const place = (label: string): string =>
      label.replace(/^(\d+\.\d+)/u, (key) => mapNames.get(key) || key)

    const shops = readShops(session.image, corpusScriptGraphFor(session, mapProfile)).map(
      (shop) => ({
        offset: shop.offset,
        pointer: shop.pointer,
        kind: shop.kind,
        items: [...shop.items],
        // Only an item shop's ids are item ids; a decoration shop's are a
        // separate space with no name table here, so it says so rather than
        // borrowing the wrong name.
        itemNames: shop.items.map((id) =>
          shop.kind === 'items' ? items(id) : `Decoration #${id}`
        ),
        byteLength: shop.byteLength,
        terminated: shop.terminated,
        references: shop.references.map((reference) => ({
          commandOffset: reference.commandOffset,
          pointerOffset: reference.pointerOffset,
          mnemonic: reference.mnemonic,
          source: place(reference.source)
        }))
      })
    )

    return shopListSchema.parse({ shops, catalog: itemCatalogFor(session) })
  })

  ipcMain.handle(IPC_CHANNELS.previewShopEdit, (event, input: unknown): ShopEditPreview => {
    assertTrustedRenderer(event)
    const request = shopEditRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return previewProjectShopEdit(project, request)
    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)
    const tableProfile = requireTableProfileFor(session)

    const { claimed, pointerScan, survey } = textEditContextFor(session, mapProfile, tableProfile)
    const outcome = planShopEdit(
      session.image,
      corpusScriptGraphFor(session, mapProfile),
      { offset: request.offset, items: request.items, acceptShared: request.acceptShared },
      { claimed, pointerScan, survey, fillByte: 0xff }
    )

    // A refusal is an ordinary answer here, not an error: a shop shared by two
    // clerks is a fact about the ROM, and the user is the one who decides.
    if (isPayloadRefusal(outcome)) {
      return shopEditPreviewSchema.parse({
        ...emptyChangeSetPreview('Shop stock', outcome.refusal.detail),
        strategy: null,
        destination: null,
        refusal: outcome.refusal.detail
      })
    }

    session.stageChangeSet(outcome.plan.changeSet, outcome.plan.authorization)
    return shopEditPreviewSchema.parse({
      ...createChangeSetPreview(
        outcome.plan.changeSet,
        outcome.plan.authorization.canApply,
        outcome.plan.authorization.blockedReason
      ),
      strategy: outcome.plan.strategy,
      destination: outcome.plan.destination.start,
      refusal: null
    })
  })

  ipcMain.handle(IPC_CHANNELS.readSymbolCensus, (event, input: unknown): SymbolCensusView => {
    assertTrustedRenderer(event)
    const request = sessionRequestSchema.parse(input)

    const project = getExpansionSession(request.sessionId)
    if (project) return readSymbolCensusForProject(project)

    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)

    // The project's own flag names, merged over the reference build's — the
    // same two maps the script viewer merges. A flag this hack has named is one
    // it has claimed, so the census must not offer it as spare.
    const sidecar = session.projectSidecar
    const census = censusSymbols(
      session.image,
      mapProfile,
      corpusScriptGraphFor(session, mapProfile),
      { flagOverrides: sidecar.flags, variableOverrides: sidecar.variables }
    )

    // Uses are capped for transport: a flag the story leans on has hundreds,
    // and the panel shows a sample beside the true total.
    const summarize = (record: (typeof census.flags)[number]): SymbolRecordSummary => ({
      id: record.id,
      name: record.name,
      grade: record.grade,
      useCount: record.uses.length,
      uses: record.uses.slice(0, 25).map((use) => ({
        kind: use.kind,
        offset: use.offset,
        detail: use.detail,
        source: use.source
      }))
    })

    return symbolCensusSchema.parse({
      flags: census.flags.map(summarize),
      variables: census.variables.map(summarize),
      flagRuns: symbolFreeRuns(census.flags, 'flag', 4).slice(0, 40),
      variableRuns: symbolFreeRuns(census.variables, 'variable', 2).slice(0, 40),
      scriptsWalked: census.scriptsWalked,
      blocksWalked: census.blocksWalked,
      mapsRead: census.mapsRead
    })
  })

  ipcMain.handle(
    IPC_CHANNELS.readFlyDestinations,
    (event, input: unknown): FlyDestinationSummary[] => {
      assertTrustedRenderer(event)
      const request = sessionRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      const mapProfile = requireMapProfileFor(session)

      const summaries = new Map(
        summarizeMaps(session.image, mapProfile).maps.map((map) => [
          `${map.key.group}.${map.key.number}`,
          map
        ])
      )
      const mapNames = new Map([...summaries].map(([key, map]) => [key, map.regionName]))
      const sections = readRegionMapSections(session.image, mapProfile)
      // A section slot can be absent; the table is sparse by design.
      const sectionName = new Map<number, string>()
      sections.sections.forEach((section, id) => {
        if (section) sectionName.set(id, section.name)
      })
      const healLocations = readHealLocations(session.image, mapProfile).locations

      return readFlyDestinations(session.image).destinations.map((destination) => {
        // Heal ids are one-based and zero means "warp to the map instead".
        const heal =
          destination.healLocationId === 0 ? null : healLocations[destination.healLocationId - 1]
        const healName =
          destination.healLocationId === 0
            ? 'None — warps to the map itself'
            : heal
              ? `${mapNames.get(`${heal.map.group}.${heal.map.number}`) ?? ''} (${heal.x}, ${heal.y})`
              : `Heal location ${destination.healLocationId}, which this ROM does not have`

        return {
          mapSecId: destination.mapSecId,
          sectionName: sectionName.get(destination.mapSecId) ?? `Section ${destination.mapSecId}`,
          group: destination.map.group,
          number: destination.map.number,
          mapName: mapNames.get(`${destination.map.group}.${destination.map.number}`) ?? '',
          healLocationId: destination.healLocationId,
          healLocationName: healName,
          // Where the player actually lands. Its map is not always this row's
          // map — Littleroot's fly point is a bedroom on a different one.
          healGroup: heal?.map.group ?? null,
          healNumber: heal?.map.number ?? null,
          healX: heal?.x ?? null,
          healY: heal?.y ?? null,
          healMapName: heal ? (mapNames.get(`${heal.map.group}.${heal.map.number}`) ?? '') : '',
          healMapWidth: heal
            ? (summaries.get(`${heal.map.group}.${heal.map.number}`)?.width ?? 0)
            : (summaries.get(`${destination.map.group}.${destination.map.number}`)?.width ?? 0),
          healMapHeight: heal
            ? (summaries.get(`${heal.map.group}.${heal.map.number}`)?.height ?? 0)
            : (summaries.get(`${destination.map.group}.${destination.map.number}`)?.height ?? 0),
          notFlyable: FLYABLE_MAP_SECTIONS.has(destination.mapSecId)
            ? null
            : 'GetMapsecType compiles no fly answer for this section, so the region map cursor will not select it.',
          codeOverride: CODE_OVERRIDDEN_SECTIONS.get(destination.mapSecId) ?? null
        }
      })
    }
  )

  ipcMain.handle(
    IPC_CHANNELS.previewFlyDestinationEdit,
    (event, input: unknown): FlyDestinationEditPreview => {
      assertTrustedRenderer(event)
      const request = flyDestinationEditRequestSchema.parse(input)
      const session = requireDocumentSession(request.sessionId)
      const mapProfile = requireMapProfileFor(session)

      const planned = planFlyDestinationEdit(session.image, mapProfile, {
        mapSecId: request.mapSecId,
        map: { group: request.group, number: request.number },
        healLocationId: request.healLocationId
      })

      session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
      return flyDestinationEditPreviewSchema.parse({
        ...createChangeSetPreview(planned.changeSet, true, null),
        overriddenByCode: planned.overriddenByCode,
        notFlyable: planned.notFlyable,
        unknownMap: planned.unknownMap
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.searchRomText, (event, input: unknown): RomTextSearchResult => {
    assertTrustedRenderer(event)
    const request = romTextSearchRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)
    const index = textIndexFor(session)

    return romTextSearchResultSchema.parse({
      matches: searchTextIndex(index, request.query, {
        limit: request.limit ?? 200,
        includeInterior: request.includeInterior ?? false
      }),
      indexed: index.strings.length,
      rejected: index.rejected,
      elapsedMs: index.elapsedMs
    })
  })

  ipcMain.handle(IPC_CHANNELS.previewRomTextEdit, (event, input: unknown): RomTextEditPreview => {
    assertTrustedRenderer(event)
    const request = romTextEditRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)
    const tableProfile = requireTableProfileFor(session)

    const index = textIndexFor(session)
    const entry = stringAt(index, request.offset)
    if (!entry) {
      return romTextEditPreviewSchema.parse({
        ...emptyChangeSetPreview('Text', 'This ROM has no indexed string at that address.'),
        strategy: null,
        refusal: 'This ROM has no indexed string at that address.'
      })
    }

    // Owners come from the same scan that found the string, so a rewrite that
    // has to grow already knows every word it must retarget.
    const context = textEditContextFor(session, mapProfile, tableProfile)
    const owners = context.pointerScan
      ? context.pointerScan.referrersTo(entry.pointer).matches.map((match) => ({
          offset: match.offset,
          describedBy: `word at 0x${match.offset.toString(16)}`
        }))
      : []

    const outcome = planTextReplacement(
      session.image,
      {
        textPointer: entry.pointer,
        owners,
        text: request.text,
        describedBy: 'this string'
      },
      context
    )

    if (isTextEditRefusal(outcome)) {
      return romTextEditPreviewSchema.parse({
        ...emptyChangeSetPreview('Text', outcome.refusal.detail),
        strategy: null,
        refusal: outcome.refusal.detail
      })
    }

    const changeSet = stageTextEdit(session, outcome.plan)
    return romTextEditPreviewSchema.parse({
      ...createChangeSetPreview(changeSet, true, null),
      strategy: outcome.plan.strategy,
      refusal: null
    })
  })

  ipcMain.handle(IPC_CHANNELS.readNewGame, (event, input: unknown): NewGameView => {
    assertTrustedRenderer(event)
    const request = sessionRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)

    const view = readNewGame(session.image)
    const species = createSpeciesResolver(session)

    return newGameViewSchema.parse({
      starters: view.starters.map((starter) => ({
        slot: starter.slot,
        speciesId: starter.speciesId,
        speciesName: species.name(starter.speciesId)
      })),
      texts: view.texts.map((text) => ({
        symbol: text.symbol,
        when: text.when,
        offset: text.offset,
        pointer: text.pointer,
        byteLength: text.byteLength,
        text: text.text,
        source: text.source
      })),
      maleNames: view.maleNames.map((name) => ({
        index: name.index,
        offset: name.offset,
        name: name.name,
        source: name.source
      })),
      femaleNames: view.femaleNames.map((name) => ({
        index: name.index,
        offset: name.offset,
        name: name.name,
        source: name.source
      })),
      issues: view.issues.map((issue) => `${issue.root}: ${issue.detail}`),
      codeValues: describeCodeValues(session),
      codeRestores: readCodeRestores(session.image)
    })
  })

  ipcMain.handle(IPC_CHANNELS.readLearnTables, (event, input: unknown): LearnTablesView => {
    assertTrustedRenderer(event)
    const request = sessionRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return readLearnTablesForProject(project)
    const session = requireDocumentSession(request.sessionId)

    const moves = createMoveNameResolver(session)
    const species = createSpeciesResolver(session)
    const icons = speciesIconsFor(session)
    const issues: string[] = []

    const machineTable = readMachineMoves(session.image)
    const eggTable = readEggMoves(session.image)
    const classTable = readTrainerClasses(session.image)
    for (const issue of [...machineTable.issues, ...eggTable.issues, ...classTable.issues]) {
      issues.push(`${issue.root}: ${issue.detail}`)
    }

    return learnTablesSchema.parse({
      machines: machineTable.machines.map((machine) => ({
        index: machine.index,
        label: machine.label,
        moveId: machine.moveId,
        moveName: moves(machine.moveId)
      })),
      eggMoves: eggTable.sets.map((set) => ({
        species: set.species,
        speciesName: species.name(set.species),
        speciesIcon: icons.get(set.species) ?? '',
        moves: [...set.moves],
        moveNames: set.moves.map((move) => moves(move))
      })),
      classes: classTable.classes.map((entry) => ({
        // A ROM's handle is its index; a project's is its constant. Whatever a
        // backend calls a class, everything downstream compares this string.
        key: String(entry.id),
        id: entry.id,
        constant: null,
        // Fixed-width fields are terminator-padded, and the decoder renders
        // that padding; the panel wants the name, not the padding.
        name: entry.name.replace(/\u0000+$/u, '').trim(),
        nameCapacity: TRAINER_CLASS_NAME_LENGTH,
        nameCapacityIsCharacters: true,
        money: entry.money,
        // The money table is a scan with a sentinel at the end, and this
        // reader does not decode that sentinel's rate, so an unlisted class
        // pays a number nothing here can name.
        effectiveMoney: entry.money,
        // Adding a row for an unlisted class would change what every other
        // unlisted class pays, so that is a different edit, not this one.
        canSetMoney: entry.money !== null
      })),
      moveCatalog: moveCatalogFor(session),
      issues
    })
  })

  ipcMain.handle(IPC_CHANNELS.previewMachineMoveEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = machineMoveEditRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return previewMachineMoveEditForProject(project, request)
    const session = requireDocumentSession(request.sessionId)
    const planned = planMachineMoveEdit(session.image, {
      index: request.index,
      moveId: request.moveId
    })
    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(planned.changeSet, true, null)
  })

  ipcMain.handle(IPC_CHANNELS.previewEggMoveEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = eggMoveEditRequestSchema.parse(input)
    const project = getExpansionSession(request.sessionId)
    if (project) return previewEggMoveEditForProject(project, request)
    const session = requireDocumentSession(request.sessionId)
    const planned = planEggMoveEdit(session.image, {
      species: request.species,
      moves: request.moves
    })
    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(planned.changeSet, true, null)
  })

  ipcMain.handle(
    IPC_CHANNELS.previewTrainerClassEdit,
    (event, input: unknown): ChangeSetPreview => {
      assertTrustedRenderer(event)
      const request = trainerClassEditRequestSchema.parse(input)
      const project = getExpansionSession(request.sessionId)
      if (project)
        return previewProjectTrainerClassEdit(project, {
          sessionId: request.sessionId,
          constant: request.key,
          ...(request.name === undefined ? {} : { name: request.name }),
          ...(request.money === undefined ? {} : { money: request.money }),
          // Typing a number is not consent to overwrite a value the build
          // decides; the writer refuses those and says so.
          replaceConditionalValues: false
        })
      const session = requireDocumentSession(request.sessionId)
      const planned = planTrainerClassEdit(session.image, {
        id: Number(request.key),
        name: request.name,
        money: request.money
      })
      session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
      return createChangeSetPreview(planned.changeSet, true, null)
    }
  )

  ipcMain.handle(IPC_CHANNELS.readItemSources, (event, input: unknown): ItemSourcesView => {
    assertTrustedRenderer(event)
    const request = sessionRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)
    const mapProfile = requireMapProfileFor(session)

    const index = indexItemSources(
      session.image,
      mapProfile,
      corpusScriptGraphFor(session, mapProfile)
    )
    const catalog = new Map(itemCatalogFor(session).map((entry) => [entry.id, entry]))
    const mapNames = new Map(
      summarizeMaps(session.image, mapProfile).maps.map((map) => [
        `${map.key.group}.${map.key.number}`,
        map.regionName
      ])
    )
    const place = (label: string): string =>
      label.replace(/^(\d+\.\d+)/u, (key) => mapNames.get(key) || key)

    // Grouped here rather than in the renderer: the flat list is tens of
    // thousands of rows and grouping it is the only shape a panel can use.
    const byItem = new Map<number, ItemSourceSummary[]>()
    for (const source of index.sources) {
      const row = { ...source, where: place(source.where) }
      const list = byItem.get(source.itemId)
      if (list) list.push(row)
      else byItem.set(source.itemId, [row])
    }

    const roll = (entry: { index: number; itemId: number }): ItemRollSummary => ({
      index: entry.index,
      itemId: entry.itemId,
      itemName: catalog.get(entry.itemId)?.name ?? `#${entry.itemId}`,
      icon: catalog.get(entry.itemId)?.icon ?? ''
    })

    const routeName = (number: number): string =>
      mapNames.get(`${ROAMER_MAP_GROUP}.${number}`) || `map ${ROAMER_MAP_GROUP}.${number}`

    return itemSourcesSchema.parse({
      items: [...byItem.entries()]
        .map(([itemId, sources]) => ({
          itemId,
          name: catalog.get(itemId)?.name ?? `#${itemId}`,
          icon: catalog.get(itemId)?.icon ?? '',
          sources
        }))
        .sort((left, right) => left.name.localeCompare(right.name)),
      pickup: readPickupItems(session.image).rolls.map(roll),
      rarePickup: readRarePickupItems(session.image).rolls.map(roll),
      lottery: readLotteryPrizes(session.image).rolls.map(roll),
      lotteryLabels: [...LOTTERY_MATCH_LABELS],
      roamers: readRoamerLocations(session.image).sets.map((set) => ({
        index: set.index,
        route: set.route,
        routeName: set.terminator ? '' : routeName(set.route),
        moves: [...set.moves],
        moveNames: set.moves.map(routeName),
        terminator: set.terminator
      })),
      scriptsWalked: index.scriptsWalked,
      mapsRead: index.mapsRead
    })
  })

  ipcMain.handle(IPC_CHANNELS.previewItemRollEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const { sessionId, ...request } = itemRollEditRequestSchema.parse(input)
    const session = requireDocumentSession(sessionId)
    const planned = planItemRollEdit(session.image, request)
    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(planned.changeSet, true, null)
  })

  ipcMain.handle(IPC_CHANNELS.previewRoamerSetEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const { sessionId, ...request } = roamerSetEditRequestSchema.parse(input)
    const session = requireDocumentSession(sessionId)
    const planned = planRoamerSetEdit(session.image, request)
    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(planned.changeSet, true, null)
  })

  ipcMain.handle(IPC_CHANNELS.readFlavourTables, (event, input: unknown): FlavourTablesView => {
    assertTrustedRenderer(event)
    const request = sessionRequestSchema.parse(input)

    const project = getExpansionSession(request.sessionId)
    if (project) return flavourTablesSchema.parse(readFlavourTablesForProject(project))

    const session = requireDocumentSession(request.sessionId)

    const berries = readBerries(session.image)
    const natures = readNatureStats(session.image)

    return flavourTablesSchema.parse({
      berries: berries.berries.map((berry) => ({
        id: berry.id,
        // Fixed-width names are terminator-padded and the decoder renders it.
        name: berry.name.replace(/\u0000+$/u, '').trim(),
        nameCapacity: BERRY_NAME_LENGTH,
        firmness: berry.firmness,
        firmnessName: BERRY_FIRMNESS[berry.firmness] ?? `#${berry.firmness}`,
        size: berry.size,
        maxYield: berry.maxYield,
        minYield: berry.minYield,
        stageDuration: berry.stageDuration,
        spicy: berry.spicy,
        dry: berry.dry,
        sweet: berry.sweet,
        bitter: berry.bitter,
        sour: berry.sour,
        smoothness: berry.smoothness
      })),
      natures: natures.natures.map((nature) => ({
        id: nature.id,
        name: NATURE_NAMES[nature.id] ?? `Nature ${nature.id}`,
        modifiers: [...nature.modifiers]
      })),
      statLabels: [...NATURE_STATS],
      firmnessLabels: [...BERRY_FIRMNESS],
      stageDurationLabel: 'Hours per stage',
      canEdit: true,
      issues: [...berries.issues, ...natures.issues].map(
        (issue) => `${issue.root}: ${issue.detail}`
      )
    })
  })

  ipcMain.handle(IPC_CHANNELS.previewBerryEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const { sessionId, ...request } = berryEditRequestSchema.parse(input)
    const session = requireDocumentSession(sessionId)
    const planned = planBerryEdit(session.image, request)
    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(planned.changeSet, true, null)
  })

  ipcMain.handle(IPC_CHANNELS.previewNatureEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const { sessionId, ...request } = natureEditRequestSchema.parse(input)
    const session = requireDocumentSession(sessionId)
    const planned = planNatureEdit(session.image, request)
    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(planned.changeSet, true, null)
  })

  ipcMain.handle(IPC_CHANNELS.previewCodeValueEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = codeValueEditRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)

    // Writes into instructions, so the guard refuses rather than warns.
    const planned = planCodeValueEdit(session.image, { id: request.id, value: request.value })
    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(planned.changeSet, true, null)
  })

  ipcMain.handle(IPC_CHANNELS.previewCodeRestore, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = codeRestoreRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)

    // Same contract as the value edits: recognised shapes restore, anything
    // else refuses rather than stomping retail bytes into moved code.
    const planned = planCodeRestore(session.image, request.id)
    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(planned.changeSet, true, null)
  })

  // Play from here: a throwaway build or copy, so nothing is staged or saved.
  ipcMain.handle(
    IPC_CHANNELS.playFromHere,
    async (event, input: unknown): Promise<PlayFromHereResult> => {
      assertTrustedRenderer(event)
      const { sessionId, ...at } = playFromHereRequestSchema.parse(input)
      const project = getExpansionSession(sessionId)
      const session = project ? null : requireDocumentSession(sessionId)
      const render = project
        ? readMapRenderForExpansion(project, at.group, at.number)
        : readMapRenderForSession(session!, at)
      const refusal = cellRefusal(render, at.x, at.y)
      const refuse = (message: string): PlayFromHereResult => ({
        launched: false,
        message,
        romPath: null,
        pid: null,
        elapsedMs: 0,
        logTail: '',
        notes: []
      })
      if (refusal) return refuse(refusal)
      if (project) {
        const mapId = project.map(project.groups.groups[at.group]![at.number]!).id
        return playProjectFromHere(project.rootPath, { mapId, ...at })
      }
      try {
        const { bytes, notes } = playtestRom(session!.image, at)
        return playRomFromHere(session!.filePath, bytes, notes)
      } catch (error) {
        return refuse((error as Error).message)
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.previewStarterEdit, (event, input: unknown): ChangeSetPreview => {
    assertTrustedRenderer(event)
    const request = starterEditRequestSchema.parse(input)
    const session = requireDocumentSession(request.sessionId)

    const planned = planStarterEdit(session.image, {
      slot: request.slot,
      speciesId: request.speciesId
    })
    session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
    return createChangeSetPreview(planned.changeSet, true, null)
  })
}

export function previewInPlaceTableUpdate(
  session: RomDocumentSession,
  command: z.infer<typeof updateEntityCommandSchema>
): ChangeSetPreview {
  const changes = Object.entries(command.changes)
  if (changes.length === 0) throw new Error('The update command contains no changes')

  const resolved = resolveTableDefinition(session, command.editorId)
  if (!resolved.definition) throw new Error(resolved.reason)
  const baseReader = new RomTableReader(session.image, resolved.definition)
  if (!baseReader.checkPlausibility().plausible) {
    throw new Error(`The ${command.editorId} table could not be read safely in this ROM`)
  }
  const reader = createTableReader(
    session,
    resolved.definition,
    resolved.speciesDetails,
    resolved.itemDetails,
    resolved.trainerDetails,
    resolved.typeGraphics,
    resolved.cryDetails,
    resolved.speciesEntityCount,
    resolved.songDetails
  )

  const current = reader.readEntityById(command.entityId)
  const baseCurrent = baseReader.readEntityById(command.entityId)
  if (current.revision !== command.baseRevision) {
    throw new Error('This entity changed after it was loaded; reload it before editing')
  }

  const policies = new Map(
    writeSafePolicies(session, resolved.definition, baseReader).map((policy) => [
      policy.fieldKey,
      policy
    ])
  )
  const normalizedChanges = new Map<string, string | number>()
  const sourceIds = new Set<string>()
  const updates: InPlaceTableFieldUpdate[] = []
  for (const [fieldKey, change] of changes) {
    const policy = policies.get(fieldKey)
    if (!policy) throw new Error(`Field ${fieldKey} cannot be edited safely`)
    if (!editorValuesEqual(current.values[fieldKey] ?? null, change.before)) {
      throw new Error(`Field ${fieldKey} changed after it was opened. Reload it and try again.`)
    }
    if (editorValuesEqual(change.before, change.after)) {
      throw new Error(`Field ${fieldKey} has not changed`)
    }
    const tableFieldKey = policy.tableFieldKey ?? policy.fieldKey
    if (normalizedChanges.has(tableFieldKey)) {
      throw new Error(`The changes to ${tableFieldKey} overlap and cannot be applied together`)
    }
    const field = resolved.definition.fields.find((candidate) => candidate.key === tableFieldKey)
    if (!field || field.kind === 'index') {
      throw new Error(`Field ${tableFieldKey} cannot be edited`)
    }
    const after = normalizeTableWriteValue(field.kind, change.after)
    if (typeof after === 'number' && policy.minimum !== undefined && after < policy.minimum) {
      throw new RangeError(`Field ${fieldKey} must be at least ${policy.minimum}`)
    }
    if (typeof after === 'number' && policy.maximum !== undefined && after > policy.maximum) {
      throw new RangeError(`Field ${fieldKey} must be at most ${policy.maximum}`)
    }
    const update = baseReader.prepareInPlaceFieldUpdate(command.entityId, tableFieldKey, after)
    normalizedChanges.set(tableFieldKey, after)
    sourceIds.add(update.sourceId)
    updates.push(update)
  }
  for (const sourceId of sourceIds) {
    assertSourceAnchorIsWriteSafe(session, resolved.definition, baseReader, sourceId)
  }

  const builder = new ChangeSetBuilder(session.image, `Update ${command.entityId}`)
  for (const update of mergeInPlaceFieldUpdates(session.image, updates)) {
    builder.patch(update.offset, update.bytes, update.reason)
  }
  const changeSet = builder.build()

  // Decode the candidate ROM through the same table definition before the
  // ChangeSet becomes eligible for application. This catches encoder/address
  // mistakes while the original session image is still untouched.
  const candidate = applyChangeSet(session.image, changeSet)
  const verified = new RomTableReader(candidate, resolved.definition).readEntityById(
    command.entityId
  )
  for (const field of resolved.definition.fields) {
    const expected = normalizedChanges.get(field.key) ?? baseCurrent.values[field.key]
    if (!editorValuesEqual(verified.values[field.key] ?? null, expected ?? null)) {
      throw new Error(`The change to ${field.key} could not be verified`)
    }
  }

  session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
  return createChangeSetPreview(changeSet, true, null)
}

function normalizeTableWriteValue(
  kind: EntityTableDefinition['fields'][number]['kind'],
  value: unknown
): string | number {
  if (kind === 'fixed-text') {
    if (typeof value !== 'string') throw new TypeError('A fixed text field must contain text')
    return value
  }
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  if (typeof value === 'string' && /^(?:0x)?[0-9a-f]+$/iu.test(value)) {
    const parsed = Number.parseInt(value.replace(/^0x/iu, ''), 16)
    if (Number.isSafeInteger(parsed)) return parsed
  }
  throw new TypeError('An in-place numeric field must contain an integer')
}

function writeSafePolicies(
  session: RomDocumentSession,
  definition: EntityTableDefinition,
  reader: RomTableReader
): readonly InPlaceWriteFieldPolicy[] {
  return inPlaceWritePoliciesFor(definition).filter((policy) => {
    const tableFieldKey = policy.tableFieldKey ?? policy.fieldKey
    const field = definition.fields.find((candidate) => candidate.key === tableFieldKey)
    if (!field || field.kind === 'index') return false
    try {
      assertSourceAnchorIsWriteSafe(session, definition, reader, field.sourceId)
      return true
    } catch {
      return false
    }
  })
}

function assertSourceAnchorIsWriteSafe(
  session: RomDocumentSession,
  definition: EntityTableDefinition,
  reader: RomTableReader,
  sourceId: string
): void {
  const source = definition.sources.find((candidate) => candidate.id === sourceId)
  if (!source?.referenceSites?.length) {
    throw new Error(`Table source ${sourceId} has no pointer anchors; writing is blocked`)
  }
  const resolution = resolveTableAnchor(session.image, {
    symbol: source.symbol,
    baselineAddress: (GBA_ROM_BASE + source.romOffset) >>> 0,
    referenceSites: source.referenceSites
  })
  if (!resolution.resolved || resolution.issues.length > 0 || resolution.warnings.length > 0) {
    const details = [...resolution.issues, ...resolution.warnings]
      .map((issue) => issue.detail)
      .join('; ')
    throw new Error(`Pointer anchors for ${source.symbol} are not unanimous: ${details}`)
  }
  if (resolution.resolved.offset !== reader.resolvedSourceOffset(sourceId)) {
    throw new Error(`Resolved address for ${source.symbol} changed during write preparation`)
  }
}

export function inspectEditorAvailability(
  session: RomDocumentSession,
  editorId: string
): EditorAvailability {
  const resolved = resolveTableDefinition(session, editorId)
  if (!resolved.definition) {
    return editorAvailabilitySchema.parse({
      editorId,
      profileId: resolved.profileId,
      status: 'unavailable',
      entityCount: 0,
      writableFields: [],
      reason: resolved.reason,
      probes: []
    })
  }

  try {
    const reader = createTableReader(
      session,
      resolved.definition,
      resolved.speciesDetails,
      resolved.itemDetails,
      resolved.trainerDetails,
      resolved.typeGraphics,
      resolved.cryDetails,
      resolved.speciesEntityCount,
      resolved.songDetails
    )
    const probes = reader.runProbes()
    const plausibility = reader.checkPlausibility()

    // Probes compare against the reference build, so a hack that renames its
    // content fails them while remaining perfectly readable. Availability turns
    // on whether the data reads like real entries at all; probe results stay as
    // evidence of how far this ROM has diverged from vanilla.
    if (!plausibility.plausible) {
      return editorAvailabilitySchema.parse({
        editorId,
        profileId: resolved.profileId,
        status: 'probe-failed',
        entityCount: 0,
        writableFields: [],
        reason: 'This table could not be read safely. It may have been relocated by this hack.',
        probes
      })
    }

    const writableFields = writeSafePolicies(
      session,
      resolved.definition,
      new RomTableReader(session.image, resolved.definition)
    ).map((policy) => policy.fieldKey)
    return editorAvailabilitySchema.parse({
      editorId,
      profileId: resolved.profileId,
      status: 'ready',
      entityCount: resolved.definition.entityCount,
      writableFields,
      reason: '',
      probes
    })
  } catch (cause) {
    return editorAvailabilitySchema.parse({
      editorId,
      profileId: resolved.profileId,
      status: 'unavailable',
      entityCount: 0,
      writableFields: [],
      reason: cause instanceof Error ? cause.message : 'The table definition could not be resolved',
      probes: []
    })
  }
}

function requireReadyTableReader(
  session: RomDocumentSession,
  editorId: string
):
  | RomTableReader
  | SpeciesTableReader
  | ItemTableReader
  | TrainerTableReader
  | TypeTableReader
  | CryTableReader
  | SongTableReader {
  const resolved = resolveTableDefinition(session, editorId)
  if (!resolved.definition) throw new Error(resolved.reason)

  const reader = createTableReader(
    session,
    resolved.definition,
    resolved.speciesDetails,
    resolved.itemDetails,
    resolved.trainerDetails,
    resolved.typeGraphics,
    resolved.cryDetails,
    resolved.speciesEntityCount,
    resolved.songDetails
  )
  // Same rule as availability: block only when the data does not read as real
  // entries, not merely because it differs from vanilla.
  const plausibility = reader.checkPlausibility()
  if (!plausibility.plausible) {
    throw new Error(`The ${editorId} table could not be read safely. It may have been relocated.`)
  }
  return reader
}

function createTableReader(
  session: RomDocumentSession,
  definition: EntityTableDefinition,
  speciesDetails: SpeciesDetailsDefinition | undefined,
  itemDetails: ItemDetailsDefinition | undefined,
  trainerDetails: TrainerDetailsDefinition | undefined,
  typeGraphics: TypeGraphicsDefinition | undefined,
  cryDetails: CryDetailsDefinition | undefined,
  speciesEntityCount: number | undefined,
  songDetails: SongDetailsDefinition | undefined
):
  | RomTableReader
  | SpeciesTableReader
  | ItemTableReader
  | TrainerTableReader
  | TypeTableReader
  | CryTableReader
  | SongTableReader {
  const base = new RomTableReader(session.image, definition)
  if (speciesDetails) {
    return new SpeciesTableReader(session.image, base, speciesDetails, typeGraphics, cryDetails)
  }
  if (cryDetails && definition.editorId === 'cries') {
    return new CryTableReader(session.image, base, cryDetails, speciesEntityCount)
  }
  if (songDetails && definition.editorId === 'songs') {
    return new SongTableReader(session.image, base, songDetails)
  }
  if (itemDetails) return new ItemTableReader(session.image, base, itemDetails)
  if (trainerDetails) return new TrainerTableReader(session.image, base, trainerDetails)
  if (definition.editorId === 'types' && typeGraphics) {
    return new TypeTableReader(session.image, base, typeGraphics)
  }
  return base
}

/**
 * Builds the map tree the renderer shows.
 *
 * Reads the whole index once and joins in layout dimensions and region names,
 * so the tree can be drawn and searched without a round trip per map.
 */
function listMapsForSession(session: RomDocumentSession): MapList {
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined

  if (!profile) {
    return mapListSchema.parse({
      status: 'unavailable',
      reason: profileMatch.id
        ? `No map profile is registered for ${profileMatch.id}`
        : profileMatch.reasons[0],
      profileId: profileMatch.id,
      groups: [],
      maps: [],
      issues: [],
      warnings: []
    })
  }

  const summary = summarizeMaps(session.image, profile)

  return mapListSchema.parse({
    status: 'ready',
    reason: `Read ${summary.maps.length} maps across ${summary.groups.length} groups`,
    profileId: profileMatch.id,
    groups: summary.groups,
    maps: summary.maps.map((map) => ({ ...map, group: map.key.group, number: map.key.number })),
    issues: summary.issues,
    warnings: summary.warnings
  })
}

/**
 * Resolves, verifies, and stages a same-size overworld edit.
 *
 * The pure planner owns every pointer, alias, palette-slot, and readback check;
 * this boundary only chooses the profile and hands the proven ChangeSet to the
 * document session's normal apply/undo/save lifecycle.
 */
export function previewOverworldSpriteEdit(request: OverworldSpriteEditRequest): ChangeSetPreview {
  const session = requireDocumentSession(request.sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) {
    throw new Error(
      profileMatch.id
        ? `No overworld profile is registered for ${profileMatch.id}`
        : (profileMatch.reasons[0] ?? 'This ROM has no overworld profile')
    )
  }

  const changeSet = planOverworldSpriteEdit(session.image, profile, {
    graphicsId: request.graphicsId,
    paletteTag: request.paletteTag,
    frames: request.frames,
    paletteColors: request.paletteColors,
    acceptSharedGraphics: request.acceptSharedGraphics,
    acceptSharedPalette: request.acceptSharedPalette
  })
  session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
  return createChangeSetPreview(changeSet, true, null)
}

/**
 * Saves a renderer draft without staging or applying ROM changes.
 *
 * Source identity and palette-table provenance are resolved from the current
 * main-owned image immediately before the dialog opens. The renderer supplies
 * neither a source digest nor a destination path.
 */
async function exportOverworldCharacter(
  format: 'recipe' | 'png' | 'decomp-bundle' | 'character-bundle',
  request: OverworldCharacterExportRequest
): Promise<OverworldCharacterExportFileResult> {
  const result = (
    status: 'saved' | 'cancelled' | 'unavailable',
    reason: string,
    filePath = ''
  ): OverworldCharacterExportFileResult =>
    overworldCharacterExportFileSchema.parse({
      status,
      reason,
      filePath,
      format,
      width: 16,
      height: 32,
      frameCount: 9
    })

  try {
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!profile) {
      return result(
        'unavailable',
        profileMatch.id
          ? `No overworld profile is registered for ${profileMatch.id}`
          : (profileMatch.reasons[0] ?? 'This ROM has no overworld profile')
      )
    }

    if (format === 'decomp-bundle' || format === 'character-bundle') {
      const bundle =
        format === 'decomp-bundle'
          ? prepareOverworldDecompBundle(session.image, profile, request)
          : prepareOverworldPortableBundle(session.image, profile, request)
      const selection = await dialog.showSaveDialog({
        title:
          format === 'decomp-bundle'
            ? 'Export pokeemerald overworld replacement bundle'
            : 'Export overworld character bundle',
        defaultPath: `${bundle.baseName}.zip`,
        filters: [{ name: 'ZIP archive', extensions: ['zip'] }]
      })
      if (selection.canceled || !selection.filePath) return result('cancelled', '')
      await writeFile(selection.filePath, bundle.zip)
      return result('saved', '', selection.filePath)
    }

    const artifact = prepareOverworldCharacterExport(session.image, profile, request)
    const recipe = format === 'recipe'
    const extension = recipe ? 'overworld.json' : 'png'
    const selection = await dialog.showSaveDialog({
      title: recipe ? 'Export overworld character recipe' : 'Export overworld character PNG',
      defaultPath: `${artifact.baseName}.${extension}`,
      filters: [
        recipe
          ? { name: 'Gen III Studio character recipe', extensions: ['json'] }
          : { name: 'PNG image', extensions: ['png'] }
      ]
    })
    if (selection.canceled || !selection.filePath) return result('cancelled', '')

    if (recipe) await writeFile(selection.filePath, artifact.recipeJson, 'utf8')
    else await writeFile(selection.filePath, artifact.png)
    return result('saved', '', selection.filePath)
  } catch (cause) {
    return result('unavailable', errorMessage(cause))
  }
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function safeCutsceneFileName(title: string): string {
  const safe = title
    .trim()
    .replace(/[^a-z0-9_-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
  return safe || 'cutscene'
}

/**
 * Ships everything the canvas needs to draw one map.
 *
 * Decoded tiles and palettes go over rather than composed images, so the
 * renderer can recompose when a tileset is edited without another round trip.
 * A tileset pair is tens of kilobytes, which is nothing per map switch.
 */
/**
 * Stages a metatile paint as a preconditioned ChangeSet.
 *
 * Grid cells are two bytes whatever they hold, so this is an in-place write
 * with no allocation. The candidate ROM is decoded back through the same grid
 * reader before the ChangeSet becomes eligible, which catches an addressing or
 * encoding mistake while the session image is still untouched.
 */
/**
 * Stages a tileset edit, having proved it will produce what it promises.
 *
 * The draft is validated first, then encoded, then applied to a *candidate*
 * image and read back — and the changed metatile is recomposed from that
 * candidate and compared pixel for pixel against the draft's own composition.
 * Static checks prove the draft is representable; only the round trip proves
 * the encoder wrote what the draft said.
 */
/**
 * Points a map at a different layout.
 *
 * The header names its layout twice — a one-based index and the resolved
 * pointer — so both are written together and verified together. A header that
 * disagrees with itself would load one layout and report another.
 */
/**
 * One map drawn small enough for a list row.
 *
 * Rendered here rather than in the renderer because a thumbnail needs the map's
 * grid *and* both its tilesets — tens of kilobytes each — and a list of 518
 * would ship the whole game's graphics across the bridge several times over. A
 * PNG of a few hundred bytes travels instead.
 *
 * Cached per map, keyed on the ROM revision, because the tree asks for the same
 * rows repeatedly as it scrolls and a map only changes when something writes.
 */
const thumbnailCache = new Map<string, MapThumbnail>()

function readMapThumbnail(session: RomDocumentSession, key: MapKey, maxSize: number): MapThumbnail {
  const cacheKey = `${session.id}:${session.undoDepth}:${key.group}.${key.number}:${maxSize}`
  const cached = thumbnailCache.get(cacheKey)
  if (cached) return cached

  const unavailable = (reason: string): MapThumbnail =>
    mapThumbnailSchema.parse({
      status: 'unavailable',
      reason,
      group: key.group,
      number: key.number,
      imageUrl: '',
      width: 0,
      height: 0
    })

  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) return unavailable('No map profile for this ROM')

  const descriptor = readMapIndex(session.image, profile).get(key)
  if (!descriptor) return unavailable(`Map ${key.group}.${key.number} is not in this ROM`)

  const layout = layoutForMap(readMapLayoutTable(session.image, profile), descriptor.header)
  if (!layout) return unavailable('This map has no resolvable layout')

  const grid = readMapGrid(session.image, layout).grid
  if (!grid) return unavailable('This map grid could not be read')

  const pair = readTilesetPair(session.image, layout, profile)
  const full = renderMapRgba(session.image, grid, pair, profile)

  const scale = Math.min(1, maxSize / Math.max(full.width, full.height))
  const width = Math.max(1, Math.round(full.width * scale))
  const height = Math.max(1, Math.round(full.height * scale))

  // Nearest neighbour, deliberately: a thumbnail of pixel art reads better
  // sharp and wrong than smooth and muddy, and averaging 16x16 metatiles into
  // one pixel produces grey.
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    const sourceY = Math.min(full.height - 1, Math.floor(y / scale))
    for (let x = 0; x < width; x += 1) {
      const sourceX = Math.min(full.width - 1, Math.floor(x / scale))
      const from = (sourceY * full.width + sourceX) * 4
      const to = (y * width + x) * 4
      rgba[to] = full.rgba[from]
      rgba[to + 1] = full.rgba[from + 1]
      rgba[to + 2] = full.rgba[from + 2]
      rgba[to + 3] = 255
    }
  }

  const thumbnail = mapThumbnailSchema.parse({
    status: 'ready',
    reason: '',
    group: key.group,
    number: key.number,
    imageUrl: encodeRgbaPngDataUrl(width, height, rgba),
    width,
    height
  })

  // Bounded, so browsing every map in the game does not grow without limit.
  if (thumbnailCache.size > 600) thumbnailCache.clear()
  thumbnailCache.set(cacheKey, thumbnail)
  return thumbnail
}

/**
 * Renders one map's tiles at full resolution and saves it as PNG.
 *
 * Shares its resolution steps with {@link readMapThumbnail} but skips the
 * downscale — this is for pulling a map's art out of the ROM, not for a list
 * row, so it stays exactly as sharp as the tileset itself.
 */
/**
 * Saves one battle-sprite sheet as an indexed 4bpp PNG.
 *
 * The renderer supplies the packed tiles and the sixteen colours currently on
 * screen rather than this reading the ROM, so an unsaved draft exports exactly
 * as the person sees it. Indexed output — not an RGBA render — because it
 * preserves which palette slot each pixel chose, which is what both `gbagfx`
 * and this app's own importer round-trip losslessly.
 */
async function exportSpriteAssetPng(
  request: SpriteAssetExportRequest
): Promise<SpriteAssetExportFileResult> {
  const result = (
    status: 'saved' | 'cancelled' | 'unavailable',
    reason: string,
    filePath = ''
  ): SpriteAssetExportFileResult => spriteAssetExportFileSchema.parse({ status, reason, filePath })

  try {
    requireDocumentSession(request.sessionId)
    const tiles = Uint8Array.from(Buffer.from(request.tiles, 'base64'))
    const indices = decodeTiled4bppIndices(tiles, request.width, request.height)
    const dataUrl = encodeIndexed4bppPngDataUrl(
      request.width,
      request.height,
      [...indices],
      request.colors
    )
    const png = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')

    const fileName = request.fileName.replace(/[/\\]/g, '-')
    const selection = await dialog.showSaveDialog({
      title: 'Export sprite PNG',
      defaultPath: fileName.endsWith('.png') ? fileName : `${fileName}.png`,
      filters: [{ name: 'PNG image', extensions: ['png'] }]
    })
    if (selection.canceled || !selection.filePath) return result('cancelled', '')
    await writeFile(selection.filePath, png)
    return result('saved', '', selection.filePath)
  } catch (cause) {
    return result('unavailable', errorMessage(cause))
  }
}

async function exportMapPng(request: MapExportRequest): Promise<MapExportFileResult> {
  const { sessionId, group, number } = request

  const result = (
    status: 'saved' | 'cancelled' | 'unavailable',
    reason: string,
    filePath = ''
  ): MapExportFileResult => mapExportFileSchema.parse({ status, reason, filePath, group, number })

  try {
    const session = requireDocumentSession(sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!profile) return result('unavailable', 'No map profile for this ROM')

    const descriptor = readMapIndex(session.image, profile).get({ group, number })
    if (!descriptor) return result('unavailable', `Map ${group}.${number} is not in this ROM`)

    const layout = layoutForMap(readMapLayoutTable(session.image, profile), descriptor.header)
    if (!layout) return result('unavailable', 'This map has no resolvable layout')

    const grid = readMapGrid(session.image, layout).grid
    if (!grid) return result('unavailable', 'This map grid could not be read')

    const pair = readTilesetPair(session.image, layout, profile)
    const image = renderMapRgba(session.image, grid, pair, profile)

    const dataUrl = encodeRgbaPngDataUrl(image.width, image.height, image.rgba)
    const png = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')

    const selection = await dialog.showSaveDialog({
      title: 'Export map PNG',
      defaultPath: `map-${group}-${number}.png`,
      filters: [{ name: 'PNG image', extensions: ['png'] }]
    })
    if (selection.canceled || !selection.filePath) return result('cancelled', '')
    await writeFile(selection.filePath, png)
    return result('saved', '', selection.filePath)
  } catch (cause) {
    return result('unavailable', errorMessage(cause))
  }
}

function previewLayoutAssignment(request: LayoutAssignmentRequest): ChangeSetPreview {
  const session = requireDocumentSession(request.sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) throw new Error('No map profile is registered for this ROM')

  const key = { group: request.group, number: request.number }
  const descriptor = readMapIndex(session.image, profile).get(key)
  if (!descriptor) throw new Error(`Map ${key.group}.${key.number} is not in this ROM`)

  const { writes } = prepareLayoutAssignment(
    session.image,
    profile,
    descriptor.headerOffset,
    request.layoutId
  )
  if (writes.length === 0) throw new Error('This map already uses that layout')

  const builder = new ChangeSetBuilder(
    session.image,
    `Point map ${key.group}.${key.number} at layout ${request.layoutId}`
  )
  for (const write of writes) builder.patch(write.offset, write.bytes, write.reason)
  const changeSet = builder.build()

  // Read the header back and check the two fields agree with each other.
  const candidate = applyChangeSet(session.image, changeSet)
  const written = readMapIndex(candidate, profile).get(key)
  if (!written) throw new Error('The edited map header could not be read back')
  if (written.header.layoutId !== request.layoutId) {
    throw new Error('Round-trip verification failed: the layout id did not take')
  }

  const layouts = readMapLayoutTable(candidate, profile)
  if (!layoutForMap(layouts, written.header)) {
    throw new Error('Round-trip verification failed: the new layout does not resolve')
  }
  if (written.header.layout !== layoutPointerAt(candidate, profile, request.layoutId)) {
    throw new Error('Round-trip verification failed: the pointer and the id disagree')
  }

  session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
  return createChangeSetPreview(changeSet, true, null)
}

/** Resolves a map's chosen tileset, with the profile that describes it. */
function requireTileset(
  sessionId: string,
  key: MapKey,
  which: 'primary' | 'secondary'
): { profile: MapProfileDefinition; graphics: TilesetGraphics } {
  const session = requireDocumentSession(sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) throw new Error('No map profile is registered for this ROM')

  const descriptor = readMapIndex(session.image, profile).get(key)
  if (!descriptor) throw new Error(`Map ${key.group}.${key.number} is not in this ROM`)

  const layouts = readMapLayoutTable(session.image, profile)
  const layout = layoutForMap(layouts, descriptor.header)
  if (!layout) throw new Error('This map has no resolvable layout')

  const pair = readTilesetPair(session.image, layout, profile)
  const graphics = which === 'primary' ? pair.primary : pair.secondary
  if (!graphics) throw new Error(`This map has no ${which} tileset`)

  return { profile, graphics }
}

/**
 * Writes converted artwork into a tileset.
 *
 * Placement is the caller's decision, not this function's: it writes exactly
 * where it is told and refuses if that would run past the end of anything. The
 * renderer picks a destination from the free runs `readTilesetCapacity`
 * reports, which are measured across every map sharing the tileset rather than
 * from the open one.
 *
 * Imported tile ids are relative to the import; they are rebased onto the
 * chosen destination here, so a metatile entry names the slot the tile actually
 * landed in.
 */
function previewTilesetImport(request: TilesetImportRequest): TilesetEditResult {
  const session = requireDocumentSession(request.sessionId)
  const { profile, graphics } = requireTileset(
    request.sessionId,
    { group: request.group, number: request.number },
    request.tileset
  )

  const usage = analyseTilesetUsage(session.image, profile, graphics.tileset.address)
  if (usage.mapsUsing.length > 1 && !request.acceptShared) {
    throw new Error(
      `This tileset is loaded by ${usage.mapsUsing.length} maps, so importing into it changes ` +
        'all of them. Confirm the shared edit to continue.'
    )
  }

  if (request.tilesWide % 2 !== 0 || request.tilesTall % 2 !== 0) {
    throw new Error(
      'A metatile is two tiles square, so the image must be a whole number of 16-pixel blocks'
    )
  }

  const imported = Buffer.from(request.tilesBase64, 'base64')
  const importedTileCount = Math.floor(imported.byteLength / 32)
  const tileFloor = graphics.tileset.isSecondary ? profile.tileset.tilesInPrimary : 0
  const localTileBase = request.tileBase - tileFloor
  const heldTiles = Math.floor(graphics.tiles.length / 32)

  if (localTileBase < 0 || localTileBase + importedTileCount > heldTiles) {
    throw new Error(
      `Tiles ${request.tileBase}-${request.tileBase + importedTileCount - 1} are not all inside ` +
        'this tileset'
    )
  }

  const metatileWide = request.tilesWide / 2
  const metatileTall = request.tilesTall / 2
  const importedMetatiles = metatileWide * metatileTall
  if (request.metatileBase + importedMetatiles > usage.metatileCount) {
    throw new Error(
      `Metatiles ${request.metatileBase}-${request.metatileBase + importedMetatiles - 1} are not ` +
        'all inside this tileset'
    )
  }

  let draft = draftFromGraphics(session.image, graphics)

  // Tiles.
  for (let tile = 0; tile < importedTileCount; tile += 1) {
    const pixels: number[] = []
    for (let index = 0; index < 64; index += 1) {
      const packed = imported[tile * 32 + (index >>> 1)]
      pixels.push(index & 1 ? packed >>> 4 : packed & 0x0f)
    }
    draft = withTilePixels(draft, localTileBase + tile, pixels)
  }

  // Palettes.
  const palettes = Buffer.from(request.palettesBase64, 'base64')
  const importedBanks = Math.floor(palettes.byteLength / 32)
  for (let bank = 0; bank < importedBanks; bank += 1) {
    const target = request.paletteBase + bank
    if (target > 15) throw new Error(`Palette bank ${target} does not exist`)
    for (let index = 0; index < 16; index += 1) {
      const at = (bank * 16 + index) * 2
      draft = withColor(draft, target, index, palettes[at] | (palettes[at + 1] << 8))
    }
  }

  // Metatiles: each 2x2 block of imported tiles becomes one block's bottom
  // layer, with a clear top layer.
  const clear = { tileId: 0, palette: 0, flipHorizontal: false, flipVertical: false, raw: 0 }
  for (let blockY = 0; blockY < metatileTall; blockY += 1) {
    for (let blockX = 0; blockX < metatileWide; blockX += 1) {
      const metatile = request.metatileBase + blockY * metatileWide + blockX

      for (let quadrant = 0; quadrant < 4; quadrant += 1) {
        const tileX = blockX * 2 + (quadrant % 2)
        const tileY = blockY * 2 + Math.floor(quadrant / 2)
        const entry = request.entries[tileY * request.tilesWide + tileX]
        if (!entry) continue

        draft = withEntry(draft, metatile, quadrant, {
          tileId: request.tileBase + entry.tileId,
          palette: request.paletteBase + entry.palette,
          flipHorizontal: entry.flipHorizontal,
          flipVertical: entry.flipVertical,
          raw: 0
        })
      }
      for (let quadrant = 4; quadrant < 8; quadrant += 1) {
        draft = withEntry(draft, metatile, quadrant, clear)
      }
    }
  }

  const diagnostics = validateTilesetDraft(draft, profile, {
    pairedTileCount: profile.tileset.tilesTotal,
    sharedByMapCount: usage.mapsUsing.length,
    animationCallback: graphics.tileset.callback
  })
  const payload = diagnostics.map((diagnostic) => ({
    severity: diagnostic.severity,
    code: diagnostic.code,
    message: diagnostic.message,
    reason: diagnostic.reason,
    where: describeDraftLocation(diagnostic.at)
  }))

  if (blocks(diagnostics)) {
    return tilesetEditResultSchema.parse({ status: 'blocked', diagnostics: payload, preview: null })
  }

  const diff = diffDraft(session.image, graphics, draft)
  if (diff.writes.length === 0) throw new Error('This import leaves the tileset unchanged')
  if (diff.unwritableTiles > 0) {
    throw new Error(
      diff.shortfall > 0
        ? `The re-encoded tile graphics need ${diff.shortfall} more bytes than the original ` +
            'occupies, so this import cannot be written in place.'
        : `${diff.unwritableTiles} tile(s) could not be encoded into this tileset.`
    )
  }

  const builder = new ChangeSetBuilder(
    session.image,
    `Import ${importedTileCount} tile(s) into map ${request.group}.${request.number}`
  )
  for (const write of diff.writes) builder.patch(write.offset, write.bytes, write.reason)
  const changeSet = builder.build()

  // Read the tileset back and compare it against the draft that was validated.
  const candidate = applyChangeSet(session.image, changeSet)
  const { graphics: written } = requireTilesetFrom(
    candidate,
    profile,
    { group: request.group, number: request.number },
    request.tileset
  )
  if (diffDraft(candidate, written, draft).writes.length > 0) {
    throw new Error('Round-trip verification failed: the import did not read back as written')
  }

  session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
  return tilesetEditResultSchema.parse({
    status: 'ready',
    diagnostics: payload,
    preview: createChangeSetPreview(changeSet, true, null)
  })
}

/** The same resolution as `requireTileset`, against an arbitrary image. */
function requireTilesetFrom(
  rom: RomDocumentSession['image'],
  profile: MapProfileDefinition,
  key: MapKey,
  which: 'primary' | 'secondary'
): { graphics: TilesetGraphics } {
  const descriptor = readMapIndex(rom, profile).get(key)
  if (!descriptor) throw new Error('The map disappeared from the candidate image')
  const layout = layoutForMap(readMapLayoutTable(rom, profile), descriptor.header)
  if (!layout) throw new Error('The layout disappeared from the candidate image')

  const pair = readTilesetPair(rom, layout, profile)
  const graphics = which === 'primary' ? pair.primary : pair.secondary
  if (!graphics) throw new Error('The tileset disappeared from the candidate image')
  return { graphics }
}

/**
 * Replaces the region map's graphical background with an imported one.
 *
 * The same staged discipline as every other write here, with one thing this
 * resource makes unavoidable: both graphics streams are LZ77, so neither can be
 * patched in part. A change anywhere re-encodes the whole stream, and it is
 * written only when the result fits the span it replaces — measured, and
 * refused with the shortfall in bytes when it does not.
 *
 * The semantic MAPSEC grid is not touched. It is independent data, and a hack
 * that redraws Hoenn usually wants the cursor to keep naming the same places
 * until it says otherwise.
 */
function previewRegionMapImport(request: RegionMapImportRequest): RegionMapImportResult {
  const session = requireDocumentSession(request.sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) throw new Error('No map profile is registered for this ROM')

  const graphics = readRegionMap(session.image, profile).graphics
  if (!graphics) throw new Error('This ROM has no readable region map background')

  if (request.tilemap.length !== request.tilemapWidth * request.tilemapHeight) {
    throw new Error('The imported tilemap does not match the dimensions it claims')
  }
  if (request.tiles.length % 64 !== 0) {
    throw new Error('Imported tile data must be whole 8bpp tiles of 64 bytes')
  }

  const draft = withImportedGraphics(
    draftFromRegionMap(graphics),
    {
      tiles: Uint8Array.from(request.tiles),
      tileCount: request.tiles.length / 64,
      palette: Uint16Array.from(request.palette),
      tilemap: Uint8Array.from(request.tilemap),
      tilemapWidth: request.tilemapWidth,
      tilemapHeight: request.tilemapHeight,
      merges: [],
      problems: [],
      report: {
        quantize: { colorsBefore: 0, colorsAfter: 0, worstShift: 0, transparentPixels: 0 },
        slice: { tilesWide: request.tilemapWidth, tilesTall: request.tilemapHeight, tiles: 0 },
        palette: { used: request.palette.length, capacity: 0, merged: 0, pixelsShifted: 0 },
        dedup: { unique: request.tiles.length / 64, ratio: 0 }
      }
    },
    { originX: request.originX, originY: request.originY, fillTileId: request.fillTileId }
  )

  return stageRegionMapDraft(session, profile, graphics, draft, 'Replace the region map background')
}

/**
 * Edits the region map's artwork in place: tilemap cells, palette colours, or
 * both in one reviewable change.
 *
 * Batched deliberately. Both graphics streams are LZ77, so a change anywhere
 * re-encodes the whole stream — thirty painted cells cost exactly what one
 * costs, and staging each separately would be thirty round trips for no gain.
 */
function previewRegionMapEdit(request: RegionMapEditRequest): RegionMapImportResult {
  const session = requireDocumentSession(request.sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) throw new Error('No map profile is registered for this ROM')

  const graphics = readRegionMap(session.image, profile).graphics
  if (!graphics) throw new Error('This ROM has no readable region map background')

  let draft = draftFromRegionMap(graphics)
  for (const edit of request.edits) {
    draft =
      edit.kind === 'cell'
        ? withTilemapCell(draft, edit.x, edit.y, edit.tileId)
        : withRegionColor(draft, edit.index, edit.color)
  }

  const cells = request.edits.filter((edit) => edit.kind === 'cell').length
  const colors = request.edits.length - cells
  const parts = [
    cells > 0 ? `${cells} region map ${cells === 1 ? 'cell' : 'cells'}` : null,
    colors > 0 ? `${colors} ${colors === 1 ? 'colour' : 'colours'}` : null
  ].filter(Boolean)

  return stageRegionMapDraft(session, profile, graphics, draft, `Edit ${parts.join(' and ')}`)
}

/**
 * Validates, encodes, verifies, and stages a region map draft.
 *
 * Shared by import and in-place editing because the discipline must not differ
 * between them: a draft reaches the ROM only by passing validation *and* being
 * read back out of a candidate image and compared. Two copies of this would
 * eventually disagree, and the one that skipped a step would be the one that
 * shipped a corrupt map.
 */
function stageRegionMapDraft(
  session: ReturnType<typeof requireDocumentSession>,
  profile: MapProfileDefinition,
  graphics: RegionMapGraphics,
  draft: RegionMapDraft,
  title: string
): RegionMapImportResult {
  const diagnostics = validateRegionMapDraft(draft, profile)
  const payload = diagnostics.map((diagnostic) => ({
    severity: diagnostic.severity,
    code: diagnostic.code,
    message: diagnostic.message,
    reason: diagnostic.reason,
    where: describeRegionLocation(diagnostic.at)
  }))

  const diff = diffRegionMapDraft(session.image, profile, graphics, draft)

  if (blocksRegionWrite(diagnostics)) {
    return regionMapImportResultSchema.parse({
      status: 'blocked',
      diagnostics: payload,
      tiles: diff.tiles,
      tilemap: diff.tilemap,
      changedColors: diff.changedColors,
      preview: null
    })
  }

  if (!diff.writable) {
    const over = diff.tiles.shortfall > 0 ? diff.tiles : diff.tilemap
    const which = diff.tiles.shortfall > 0 ? 'tile graphics' : 'tilemap'
    throw new Error(
      `The re-encoded region map ${which} needs ${over.shortfall} more bytes than the ` +
        `${over.span ?? 0} the original occupies, so it cannot be written in place.`
    )
  }
  if (diff.writes.length === 0) throw new Error('That leaves the region map unchanged')

  const builder = new ChangeSetBuilder(session.image, title)
  for (const write of diff.writes) builder.patch(write.offset, write.bytes, write.reason)
  const changeSet = builder.build()

  // Read the background back out of a candidate image and compare it to the
  // draft that was validated. The encoder is not trusted; its output is decoded
  // again through the ordinary reader.
  const candidate = applyChangeSet(session.image, changeSet)
  const written = readRegionMap(candidate, profile).graphics
  if (!written) throw new Error('The edited region map could not be read back')

  const mismatch = firstDisagreement(draftFromRegionMap(written), draft)
  if (mismatch) throw new Error(`Round-trip verification failed: ${mismatch}`)

  session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })

  return regionMapImportResultSchema.parse({
    status: 'ready',
    diagnostics: payload,
    tiles: diff.tiles,
    tilemap: diff.tilemap,
    changedColors: diff.changedColors,
    preview: createChangeSetPreview(changeSet, true, null)
  })
}

/** The first way a re-read background differs from the draft, or null. */
function firstDisagreement(readBack: RegionMapDraft, draft: RegionMapDraft): string | null {
  if (readBack.tiles.length !== draft.tiles.length) return 'the tile blob changed length'
  for (let byte = 0; byte < draft.tiles.length; byte += 1) {
    if (readBack.tiles[byte] !== draft.tiles[byte]) {
      return `tile pixel ${byte} reads ${readBack.tiles[byte]}, not ${draft.tiles[byte]}`
    }
  }

  if (readBack.tilemap.length !== draft.tilemap.length) return 'the tilemap changed length'
  for (let cell = 0; cell < draft.tilemap.length; cell += 1) {
    if (readBack.tilemap[cell] !== draft.tilemap[cell]) {
      return `tilemap cell ${cell} reads ${readBack.tilemap[cell]}, not ${draft.tilemap[cell]}`
    }
  }

  for (let index = 0; index < draft.palette.length; index += 1) {
    if (readBack.palette[index] !== draft.palette[index]) {
      return `colour ${index} reads ${readBack.palette[index]}, not ${draft.palette[index]}`
    }
  }

  return null
}

function describeRegionLocation(at: RegionDraftLocation): string {
  switch (at.kind) {
    case 'palette':
      return `colour ${at.index}`
    case 'tile':
      return `tile ${at.tile}`
    case 'cell':
      return `cell ${at.x}, ${at.y}`
    default:
      return 'background'
  }
}

/**
 * Imports the region map background from another .gba, chosen in a dialog.
 *
 * The donor's bytes go through `withDonorGraphics` into the *same*
 * `stageRegionMapDraft` path as every other region map write — the transfer is
 * exact or refused, never resampled. A refusal (a stream that no longer fits,
 * a round-trip mismatch) comes back as `unavailable` with the reason, and the
 * donor preview survives it so the user can see what was refused.
 */
async function previewRegionMapRomImport(sessionId: string): Promise<RegionMapRomImportResult> {
  const empty = {
    fileName: '',
    donor: null,
    notes: [],
    diagnostics: [],
    tiles: null,
    tilemap: null,
    changedColors: 0,
    preview: null
  }

  const session = requireDocumentSession(sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) {
    return regionMapRomImportResultSchema.parse({
      ...empty,
      status: 'unavailable',
      reason: 'No map profile is registered for this ROM'
    })
  }

  const graphics = readRegionMap(session.image, profile).graphics
  if (!graphics) {
    return regionMapRomImportResultSchema.parse({
      ...empty,
      status: 'unavailable',
      reason: 'This ROM has no readable region map background'
    })
  }

  const selection = await dialog.showOpenDialog({
    title: 'Import region map background from a ROM',
    defaultPath: app.getPath('downloads'),
    properties: ['openFile'],
    filters: [{ name: 'Game Boy Advance ROM', extensions: ['gba'] }]
  })
  const donorPath = selection.filePaths[0]
  if (selection.canceled || !donorPath) {
    return regionMapRomImportResultSchema.parse({ ...empty, status: 'cancelled', reason: '' })
  }

  const fileName = basename(donorPath)
  let donor: ReturnType<typeof readRegionMapDonor>
  try {
    donor = readRegionMapDonor(new Uint8Array(await readFile(donorPath)), {
      image: session.image,
      profile
    })
  } catch (cause) {
    return regionMapRomImportResultSchema.parse({
      ...empty,
      status: 'unavailable',
      reason: cause instanceof RegionMapDonorError ? cause.message : errorMessage(cause),
      fileName
    })
  }

  const donorPayload = {
    tilesBase64: toBase64(donor.graphics.tiles),
    tileCount: donor.graphics.tileCount,
    tilemapBase64: toBase64(donor.graphics.tilemap),
    tilemapWidth: donor.graphics.tilemapWidth,
    tilemapHeight: donor.graphics.tilemapHeight,
    paletteBase64: toBase64(donor.graphics.palette),
    paletteBaseIndex: donor.graphics.paletteBaseIndex
  }

  try {
    const staged = stageRegionMapDraft(
      session,
      profile,
      graphics,
      withDonorGraphics(draftFromRegionMap(graphics), donor.graphics),
      `Import region map background from ${fileName}`
    )
    return regionMapRomImportResultSchema.parse({
      ...staged,
      reason: '',
      fileName,
      donor: donorPayload,
      notes: donor.notes
    })
  } catch (cause) {
    // A refusal is an answer, not a crash: the donor preview and the semantic
    // notes still come back so the user can see what was refused and why.
    return regionMapRomImportResultSchema.parse({
      ...empty,
      status: 'unavailable',
      reason: errorMessage(cause),
      fileName,
      donor: donorPayload,
      notes: donor.notes
    })
  }
}

/** Saves the open ROM's region map background as a portable zip bundle. */
async function exportRegionMapBundle(sessionId: string): Promise<RegionMapExportFileResult> {
  const result = (
    status: 'saved' | 'cancelled' | 'unavailable',
    reason: string,
    filePath = ''
  ): RegionMapExportFileResult => regionMapExportFileSchema.parse({ status, reason, filePath })

  try {
    const session = requireDocumentSession(sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!profile) return result('unavailable', 'No map profile is registered for this ROM')

    const bundle = buildRegionMapBundle(session.image, profile, basename(session.filePath))

    const selection = await dialog.showSaveDialog({
      title: 'Export region map bundle',
      defaultPath: 'region-map-bundle.zip',
      filters: [{ name: 'Zip archive', extensions: ['zip'] }]
    })
    if (selection.canceled || !selection.filePath) return result('cancelled', '')

    await writeFile(selection.filePath, bundle.zip)
    return result('saved', '', selection.filePath)
  } catch (cause) {
    return result('unavailable', errorMessage(cause))
  }
}

/**
 * `previewTilesetEdit`'s dispatch, exported on its own so a test can call the
 * exact branch `ipcMain.handle` calls without a fake IPC event — the same
 * shape `previewInPlaceTableUpdate`'s handler dispatches inline, pulled into
 * a name because this one is worth exercising against both backends directly.
 */
export function dispatchTilesetEdit(request: TilesetEditRequest): TilesetEditResult {
  const project = getExpansionSession(request.sessionId)
  if (project) return previewProjectTilesetEdit(project, request)
  return previewTilesetEdit(request)
}

export function previewTilesetEdit(request: TilesetEditRequest): TilesetEditResult {
  const session = requireDocumentSession(request.sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) throw new Error('No map profile is registered for this ROM')

  const key = { group: request.group, number: request.number }
  const index = readMapIndex(session.image, profile)
  const descriptor = index.get(key)
  if (!descriptor) throw new Error(`Map ${key.group}.${key.number} is not in this ROM`)

  const layouts = readMapLayoutTable(session.image, profile)
  const layout = layoutForMap(layouts, descriptor.header)
  if (!layout) throw new Error('This map has no resolvable layout')

  const pair = readTilesetPair(session.image, layout, profile)
  const graphics = request.tileset === 'primary' ? pair.primary : pair.secondary
  if (!graphics) throw new Error(`This map has no ${request.tileset} tileset`)

  const sharedByMapCount = countMapsPerTileset(index, layouts).get(graphics.tileset.address) ?? 0
  if (sharedByMapCount > 1 && !request.acceptShared) {
    throw new Error(
      `This tileset is loaded by ${sharedByMapCount} maps, so editing it changes all of them. ` +
        'Confirm the shared edit to continue.'
    )
  }

  let draft = draftFromGraphics(session.image, graphics)

  if (request.edit.target === 'metatile') {
    const { index: metatileIndex, entries, behavior, layerType } = request.edit
    if (metatileIndex >= draft.metatiles.length) {
      throw new Error(`Metatile ${metatileIndex} is not in this tileset`)
    }

    for (const entry of entries) {
      draft = withEntry(draft, metatileIndex, entry.slot, {
        tileId: entry.tileId,
        palette: entry.palette,
        flipHorizontal: entry.flipHorizontal,
        flipVertical: entry.flipVertical,
        raw: 0
      })
    }

    if (behavior !== undefined || layerType !== undefined) {
      const current = draft.attributes[metatileIndex]
      draft = withAttributes(draft, metatileIndex, {
        behavior: behavior ?? current.behavior,
        layerType: layerType ?? current.layerType,
        raw: current.raw
      })
    }
  } else if (request.edit.target === 'colour') {
    draft = withColor(draft, request.edit.paletteBank, request.edit.index, request.edit.color)
  } else {
    // Tile ids are absolute across the pair; a tileset holds its own re-based
    // half, so an id belonging to the other half is a client error rather than
    // something to silently write in the wrong place.
    const local =
      request.tileset === 'primary'
        ? request.edit.tileId
        : request.edit.tileId - profile.tileset.tilesInPrimary

    if (local < 0 || local * 32 >= draft.tiles.length) {
      throw new Error(
        `Tile ${request.edit.tileId} is not supplied by this map's ${request.tileset} tileset`
      )
    }
    draft = withTilePixels(draft, local, request.edit.pixels)
  }

  const diagnostics = validateTilesetDraft(draft, profile, {
    pairedTileCount: profile.tileset.tilesTotal,
    sharedByMapCount,
    animationCallback: graphics.tileset.callback
  })

  const payload = diagnostics.map((diagnostic) => ({
    severity: diagnostic.severity,
    code: diagnostic.code,
    message: diagnostic.message,
    reason: diagnostic.reason,
    where: describeDraftLocation(diagnostic.at)
  }))

  if (blocks(diagnostics)) {
    return tilesetEditResultSchema.parse({ status: 'blocked', diagnostics: payload, preview: null })
  }

  const diff = diffDraft(session.image, graphics, draft)
  if (diff.writes.length === 0) throw new Error('This edit leaves the tileset unchanged')
  if (diff.unwritableTiles > 0) {
    throw new Error(
      diff.shortfall > 0
        ? `The re-encoded tile graphics need ${diff.shortfall} more bytes than the original ` +
            'occupies, so this edit cannot be written in place.'
        : `${diff.unwritableTiles} tile(s) could not be encoded into this tileset.`
    )
  }

  const builder = new ChangeSetBuilder(
    session.image,
    `Edit ${request.tileset} tileset of map ${key.group}.${key.number}`
  )
  for (const write of diff.writes) builder.patch(write.offset, write.bytes, write.reason)
  const changeSet = builder.build()

  // Read the tileset back out of a candidate image and compare it, field by
  // field, against the draft that was validated.
  const candidate = applyChangeSet(session.image, changeSet)
  const candidatePair = readTilesetPair(candidate, layout, profile)
  const written = request.tileset === 'primary' ? candidatePair.primary : candidatePair.secondary
  if (!written) throw new Error('The edited tileset could not be read back')

  const readBack = draftFromGraphics(candidate, written)
  const disagreement = diffDraft(candidate, written, draft)
  if (disagreement.writes.length > 0) {
    throw new Error(
      `Round-trip verification failed: ${disagreement.writes.length} byte range(s) do not read back as written`
    )
  }

  // And the picture, because a structurally correct write can still not be the
  // thing the user was shown.
  if (request.edit.target === 'metatile') {
    const capacities = {
      tilesInPrimary: profile.tileset.tilesInPrimary,
      palettesInPrimary: profile.tileset.palettesInPrimary
    }
    const local = request.edit.index
    const intended = composeMetatileRgba(
      { index: local, entries: draft.metatiles[local], attributes: draft.attributes[local] },
      pairWithDraft(pair, request.tileset, draft),
      capacities
    )
    const actual = composeMetatileRgba(
      { index: local, entries: readBack.metatiles[local], attributes: readBack.attributes[local] },
      candidatePair,
      capacities
    )
    for (let byte = 0; byte < intended.length; byte += 1) {
      if (intended[byte] === actual[byte]) continue
      throw new Error(
        'Round-trip verification failed: the written metatile does not match its preview'
      )
    }
  }

  session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
  return tilesetEditResultSchema.parse({
    status: 'ready',
    diagnostics: payload,
    preview: createChangeSetPreview(changeSet, true, null)
  })
}

/** The pair as it would be with the draft in place of one of its halves. */
function pairWithDraft(
  pair: TilesetPair,
  which: 'primary' | 'secondary',
  draft: TilesetDraft
): TilesetPair {
  const source = which === 'primary' ? pair.primary : pair.secondary
  if (!source) return pair

  const palettes = new Uint8Array(draft.palettes.length * 2)
  draft.palettes.forEach((color, index) => {
    palettes[index * 2] = color & 0xff
    palettes[index * 2 + 1] = (color >> 8) & 0xff
  })

  const replaced = { ...source, tiles: draft.tiles, palettes }
  return which === 'primary' ? { ...pair, primary: replaced } : { ...pair, secondary: replaced }
}

function previewMapPaint(request: MapPaintRequest): ChangeSetPreview {
  const session = requireDocumentSession(request.sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) throw new Error('No map profile is registered for this ROM')

  const key = { group: request.group, number: request.number }
  const index = readMapIndex(session.image, profile)
  const descriptor = index.get(key)
  if (!descriptor) throw new Error(`Map ${key.group}.${key.number} is not in this ROM`)

  const layouts = readMapLayoutTable(session.image, profile)
  const layout = layoutForMap(layouts, descriptor.header)
  if (!layout) throw new Error('This map has no resolvable layout')

  // Editing a shared layout edits every map that references it.
  const sharing = index.maps.filter((map) => map.header.layout === descriptor.header.layout)
  if (sharing.length > 1 && !request.acceptSharedLayout) {
    throw new Error(
      `This layout is shared by ${sharing.length} maps, so painting it changes all of them. ` +
        'Confirm the shared edit to continue.'
    )
  }

  const pair = readTilesetPair(session.image, layout, profile)
  const metatileCount = profile.tileset.metatilesInPrimary + (pair.secondary?.metatileCount ?? 0)

  // The border is the same structure at a different pointer: a small grid of
  // the same 16-bit cells, drawn beyond the map's edges.
  const grid: CellGridTarget =
    request.target === 'border'
      ? { pointer: layout.border, width: profile.border.width, height: profile.border.height }
      : { pointer: layout.map, width: layout.width, height: layout.height }

  const writes = prepareCellWrites(session.image, grid, request.edits, metatileCount)
  if (writes.length === 0) throw new Error('These edits leave every cell unchanged')

  const builder = new ChangeSetBuilder(
    session.image,
    request.title ??
      `Edit ${writes.length} ${request.target === 'border' ? 'border ' : ''}${writes.length === 1 ? 'cell' : 'cells'} on map ${key.group}.${key.number}`
  )
  for (const write of writes) builder.patch(write.offset, cellWriteBytes(write), write.reason)
  const changeSet = builder.build()

  // Read the painted grid back out of a candidate image before staging.
  const candidate = applyChangeSet(session.image, changeSet)
  const verified =
    request.target === 'border'
      ? readMapBorder(candidate, layout, profile).grid
      : readMapGrid(candidate, layout).grid
  if (!verified) throw new Error('The painted grid could not be read back')

  // Only the fields the edit named are asserted. The ones it left alone are
  // checked too, by the diff itself: a write that disturbed them would change
  // bytes no edit asked for.
  for (const edit of request.edits) {
    const cell = verified.get(edit.x, edit.y)
    if (!cell) throw new Error(`Round-trip verification could not read ${edit.x}, ${edit.y}`)

    const wrong = (
      [
        ['metatile', edit.metatileId, cell.metatileId],
        ['collision', edit.collision, cell.collision],
        ['elevation', edit.elevation, cell.elevation]
      ] as const
    ).find(([, wanted, got]) => wanted !== undefined && wanted !== got)

    if (wrong) {
      throw new Error(
        `Round-trip verification failed at ${edit.x}, ${edit.y}: ` +
          `${wrong[0]} should be ${wrong[1]} but reads ${wrong[2]}`
      )
    }
  }

  session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
  return createChangeSetPreview(changeSet, true, null)
}

/** The editable fields of one event, in the order the form shows them. */
function fieldsForEvent(
  kind: 'object' | 'warp' | 'coord' | 'background',
  bgKind: number
): readonly EventFieldDefinition[] {
  if (kind === 'object') return OBJECT_EVENT_FIELDS
  if (kind === 'warp') return WARP_EVENT_FIELDS
  // Either form: a weather trigger's one value sits where a trigger's
  // variable does, and the form the row offered decides which key arrives.
  if (kind === 'coord') return [...COORD_EVENT_FIELDS, COORD_WEATHER_EVENT_FIELDS[3]]
  return bgEventFields(bgKind)
}

/**
 * Stages an event field edit.
 *
 * Every offered field has a fixed width, so this is an in-place write like
 * painting: the event array never grows and nothing moves. The edited event is
 * read back out of a candidate image and compared field by field before the
 * ChangeSet becomes eligible to apply.
 */
/**
 * Several events moved, as one change set.
 *
 * The same writes `previewEventEdit` makes, gathered into one builder so a
 * range dragged across the map is one entry in the history rather than one per
 * person. Every move is verified by reading the candidate image back, as a
 * single edit is — a batch that checked less than its parts would be a reason
 * to avoid using it.
 */
/**
 * One event removed from a ROM.
 *
 * Lifted out of its handler so the batched channel can reach it: a range is a
 * source-project edit, but *one* event is the ordinary case and must keep
 * working on either backend, or pressing Delete on a single person would be a
 * ROM-only error in a feature that had nothing to do with ROMs.
 */
function removeOneRomEvent(
  sessionId: string,
  request: {
    group: number
    number: number
    kind: 'object' | 'coord' | 'background'
    index: number
    bgKind?: number
    acceptShared: boolean
  }
): ChangeSetPreview {
  const session = requireDocumentSession(sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!mapProfile || !tableProfile) {
    throw new Error('This ROM has no profile, so nothing can say which bytes are free.')
  }

  const outcome = planMapEventRemove(
    session.image,
    mapProfile,
    {
      key: { group: request.group, number: request.number },
      kind: request.kind,
      index: request.index,
      bgKind: request.bgKind,
      policy: request.acceptShared ? 'accepted-shared' : 'exclusive'
    },
    textEditContextFor(session, mapProfile, tableProfile)
  )

  if (isPayloadRefusal(outcome)) throw new Error(outcome.refusal.detail)

  stageOwnedPayload(session, outcome.plan)
  return createChangeSetPreview(
    outcome.plan.changeSet,
    outcome.plan.authorization.canApply,
    outcome.plan.authorization.blockedReason
  )
}

function previewEventMoves(request: EventMovesRequest): ChangeSetPreview {
  const session = requireDocumentSession(request.sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) throw new Error('No map profile is registered for this ROM')

  const key = { group: request.group, number: request.number }
  const descriptor = readMapIndex(session.image, profile).get(key)
  if (!descriptor) throw new Error(`Map ${key.group}.${key.number} is not in this ROM`)

  const events = readMapEvents(session.image, descriptor.header)
  const builder = new ChangeSetBuilder(
    session.image,
    request.title ??
      (request.moves.length === 1
        ? `Move ${request.moves[0]?.kind} event on map ${key.group}.${key.number}`
        : `Move ${request.moves.length} events on map ${key.group}.${key.number}`)
  )

  const wanted: {
    kind: EventMovesRequest['moves'][number]['kind']
    index: number
    field: EventFieldDefinition
    value: number
  }[] = []
  for (const move of request.moves) {
    const record = selectEvent(events, move.kind, move.index)
    if (!record) throw new Error(`This map has no ${move.kind} event ${move.index}`)
    const bgKind = 'kind' in record && move.kind === 'background' ? record.kind : 0
    const available = fieldsForEvent(move.kind, bgKind)

    const changes = (['x', 'y'] as const).map((key_) => {
      const field = available.find((candidate) => candidate.key === key_)
      if (!field) throw new Error(`A ${move.kind} event has no ${key_}`)
      return { field, value: key_ === 'x' ? move.x : move.y }
    })
    for (const change of changes) {
      wanted.push({ kind: move.kind, index: move.index, ...change })
    }
    for (const write of prepareEventWrites(session.image, record.recordOffset, changes)) {
      builder.patch(write.offset, write.bytes, write.reason)
    }
  }

  const changeSet = builder.build()
  if (changeSet.patches.length === 0) throw new Error('These moves leave every event where it was')

  const candidate = applyChangeSet(session.image, changeSet)
  const verifiedEvents = readMapEvents(candidate, descriptor.header)
  for (const check of wanted) {
    const verified = selectEvent(verifiedEvents, check.kind, check.index)
    if (!verified || readEventField(verified, check.field) !== check.value) {
      throw new Error(`Round-trip verification failed for ${check.field.label}`)
    }
  }

  session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
  return createChangeSetPreview(changeSet, true, null)
}

function previewEventEdit(request: EventEditRequest): ChangeSetPreview {
  const session = requireDocumentSession(request.sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) throw new Error('No map profile is registered for this ROM')

  const key = { group: request.group, number: request.number }
  const descriptor = readMapIndex(session.image, profile).get(key)
  if (!descriptor) throw new Error(`Map ${key.group}.${key.number} is not in this ROM`)

  const events = readMapEvents(session.image, descriptor.header)
  const record = selectEvent(events, request.kind, request.index)
  if (!record) throw new Error(`This map has no ${request.kind} event ${request.index}`)

  const bgKind = 'kind' in record && request.kind === 'background' ? record.kind : 0
  const available = fieldsForEvent(request.kind, bgKind)

  const changes = Object.entries(request.changes).map(([fieldKey, value]) => {
    const field = available.find((candidate) => candidate.key === fieldKey)
    if (!field) throw new Error(`${fieldKey} is not an editable field on this event`)
    return { field, value }
  })

  // Identity is not just another field. Editing a person's local ID onto one
  // another person already holds sends half the script commands meant for
  // either to the wrong one, and nothing in the ROM would complain.
  const editedLocalId = changes.find((change) => change.field.key === 'localId')
  if (editedLocalId && request.kind === 'object') {
    const problem = localIdProblem(events, editedLocalId.value, request.index)
    if (problem) throw new Error(problem)
  }

  // Where a warp goes, checked against the map it names. Only when the edit
  // touches the destination: a hack may already hold a warp that points past
  // the end of something — this one holds nineteen — and refusing to let its
  // coordinates be nudged would be refusing to work on the very thing that
  // needs fixing.
  if (request.kind === 'warp') {
    const destinationKeys = ['destinationGroup', 'destinationNumber', 'destinationWarpId']
    const touched = changes.filter((change) => destinationKeys.includes(change.field.key))
    if (touched.length > 0) {
      const warp = record as WarpEvent
      const valueOf = (fieldKey: string, current: number): number =>
        touched.find((change) => change.field.key === fieldKey)?.value ?? current
      const problem = warpDestinationProblem(
        session.image,
        profile,
        {
          group: valueOf('destinationGroup', warp.destination.group),
          number: valueOf('destinationNumber', warp.destination.number)
        },
        valueOf('destinationWarpId', warp.destinationWarpId)
      )
      if (problem) throw new Error(problem.detail)
    }
  }

  const writes = prepareEventWrites(session.image, record.recordOffset, changes)
  if (writes.length === 0) throw new Error('These edits leave every field unchanged')

  const builder = new ChangeSetBuilder(
    session.image,
    `Edit ${request.kind} event ${request.index} on map ${key.group}.${key.number}`
  )
  for (const write of writes) builder.patch(write.offset, write.bytes, write.reason)
  const changeSet = builder.build()

  // Read the event back from a candidate image and check every changed field.
  const candidate = applyChangeSet(session.image, changeSet)
  const verifiedEvents = readMapEvents(candidate, descriptor.header)
  const verified = selectEvent(verifiedEvents, request.kind, request.index)
  if (!verified) throw new Error('The edited event could not be read back')

  for (const { field, value } of changes) {
    if (readEventField(verified, field) !== value) {
      throw new Error(`Round-trip verification failed for ${field.label}`)
    }
  }

  session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
  return createChangeSetPreview(changeSet, true, null)
}

function selectEvent(
  events: MapEvents,
  kind: 'object' | 'warp' | 'coord' | 'background',
  index: number
): (EditableEvent & { readonly recordOffset: number }) | undefined {
  if (kind === 'object') return events.objects[index]
  if (kind === 'warp') return events.warps[index]
  if (kind === 'coord') return events.coordEvents[index]
  return events.bgEvents[index]
}

/**
 * Reads a field back off a decoded event.
 *
 * Warp destinations and background payloads are nested in the decoded shape but
 * flat in the record, so they are mapped by key rather than read generically.
 */
function readEventField(event: EditableEvent, field: EventFieldDefinition): number | undefined {
  if (field.key === 'destinationGroup' && 'destination' in event) return event.destination.group
  if (field.key === 'destinationNumber' && 'destination' in event) return event.destination.number

  const value = (event as unknown as Record<string, unknown>)[field.key]
  return typeof value === 'number' ? value : undefined
}

/**
 * Locates a fixed-width map record and the fields it offers.
 *
 * Every target here is a record that cannot grow, so the write is in place and
 * needs no allocator, exactly like painting and event edits.
 */
function locateMapRecord(
  session: RomDocumentSession,
  profile: MapProfileDefinition,
  descriptor: MapDescriptor,
  target: MapRecordTarget
): { readonly offset: number; readonly fields: readonly EventFieldDefinition[] } {
  if (target.record === 'header') {
    return { offset: descriptor.headerOffset, fields: MAP_HEADER_FIELDS }
  }

  if (target.record === 'connection') {
    const connection = readMapConnections(session.image, descriptor.header).connections[
      target.index
    ]
    if (!connection) throw new Error(`This map has no connection ${target.index}`)
    return { offset: connection.recordOffset, fields: MAP_CONNECTION_FIELDS }
  }

  const set = encountersForMap(readWildEncounters(session.image, profile), descriptor.key)
  const area = set?.[target.area]
  if (!area) throw new Error(`This map has no ${target.area} encounters`)

  if (target.record === 'encounter-area') {
    return { offset: area.recordOffset, fields: ENCOUNTER_AREA_FIELDS }
  }

  const slot = area.slots[target.slot]
  if (!slot) throw new Error(`This area has no slot ${target.slot}`)
  return { offset: slot.recordOffset, fields: ENCOUNTER_SLOT_FIELDS }
}

/**
 * Stages an edit to a map header, connection, or encounter record.
 *
 * Verified the same way as every other write: build the ChangeSet, apply it to
 * a candidate image, locate the record again and read the changed fields back
 * before it becomes eligible to apply.
 */
function previewMapRecordEdit(request: MapRecordEditRequest): ChangeSetPreview {
  const session = requireDocumentSession(request.sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) throw new Error('No map profile is registered for this ROM')

  const key = { group: request.group, number: request.number }
  const descriptor = readMapIndex(session.image, profile).get(key)
  if (!descriptor) throw new Error(`Map ${key.group}.${key.number} is not in this ROM`)

  const located = locateMapRecord(session, profile, descriptor, request.target)
  const changes = Object.entries(request.changes).map(([fieldKey, value]) => {
    const field = located.fields.find((candidate) => candidate.key === fieldKey)
    if (!field) throw new Error(`${fieldKey} is not an editable field on this record`)
    return { field, value }
  })

  const writes = prepareRecordWrites(session.image, located.offset, changes)
  if (writes.length === 0) throw new Error('These edits leave every field unchanged')

  const builder = new ChangeSetBuilder(
    session.image,
    `Edit ${request.target.record} on map ${key.group}.${key.number}`
  )
  for (const write of writes) builder.patch(write.offset, write.bytes, write.reason)
  const changeSet = builder.build()

  const candidate = applyChangeSet(session.image, changeSet)
  const verifiedIndex = readMapIndex(candidate, profile)
  const verifiedDescriptor = verifiedIndex.get(key)
  if (!verifiedDescriptor) throw new Error('The edited map could not be read back')

  const verified = readMapRecordValues(candidate, profile, verifiedDescriptor, request.target)
  for (const { field, value } of changes) {
    if (verified[field.key] !== value) {
      throw new Error(`Round-trip verification failed for ${field.label}`)
    }
  }

  const semanticProblem = mapRecordSemanticProblem(request.target, verified, {
    mapExists: (group, number) => verifiedIndex.get({ group, number }) !== undefined,
    regionSectionCount: readRegionMapSections(candidate, profile).sections.length
  })
  if (semanticProblem) throw new Error(semanticProblem)

  session.stageChangeSet(changeSet, { canApply: true, blockedReason: null })
  return createChangeSetPreview(changeSet, true, null)
}

/** Reads a record's field values back from a decoded image. */
function readMapRecordValues(
  rom: RomDocumentSession['image'],
  profile: MapProfileDefinition,
  descriptor: MapDescriptor,
  target: MapRecordTarget
): Record<string, number> {
  if (target.record === 'header') {
    const header = descriptor.header
    return {
      music: header.music,
      regionMapSectionId: header.regionMapSectionId,
      cave: header.cave,
      weather: header.weather,
      mapType: header.mapType,
      battleType: header.battleType,
      allowCycling: header.allowCycling ? 1 : 0,
      allowEscaping: header.allowEscaping ? 1 : 0,
      allowRunning: header.allowRunning ? 1 : 0,
      showMapName: header.showMapName ? 1 : 0
    }
  }

  if (target.record === 'connection') {
    const connection = readMapConnections(rom, descriptor.header).connections[target.index]
    return connection
      ? {
          direction: connection.direction,
          // Signed, as the reader decodes it and the format defines it. The
          // unsigned coercion here was the other half of the offset being
          // declared u32: it made every negative value read back as ~4.29
          // billion, so writing one failed its own round-trip check and a
          // neighbour could only ever be nudged one way.
          offset: connection.offset,
          group: connection.destination.group,
          number: connection.destination.number
        }
      : {}
  }

  const area = encountersForMap(readWildEncounters(rom, profile), descriptor.key)?.[target.area]
  if (!area) return {}
  if (target.record === 'encounter-area') return { encounterRate: area.encounterRate }

  const slot = area.slots[target.slot]
  return slot ? { minLevel: slot.minLevel, maxLevel: slot.maxLevel, species: slot.species } : {}
}

/**
 * Reads the region map for the viewer: the 8bpp background, the semantic
 * MAPSEC grid, and the section metadata that names each id.
 *
 * The two halves are independent in the ROM, so either may be null while the
 * other is still shown, with the failure carried in `issues`.
 */
export function readRegionMapForSession(session: RomDocumentSession): RegionMapPayload {
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined

  if (!profile) {
    return regionMapSchema.parse({
      status: 'unavailable',
      reason: profileMatch.reasons[0] ?? 'No map profile for this ROM',
      graphics: null,
      layout: null,
      sections: [],
      issues: []
    })
  }

  const result = readRegionMap(session.image, profile)
  const sectionTable = readRegionMapSections(session.image, profile)
  const ready = result.graphics !== null || result.layout !== null

  return regionMapSchema.parse({
    status: ready ? 'ready' : 'unavailable',
    reason: ready ? '' : (result.issues[0]?.detail ?? 'The region map could not be read'),
    graphics: result.graphics
      ? {
          tilesBase64: toBase64(result.graphics.tiles),
          tileCount: result.graphics.tileCount,
          tilemapBase64: toBase64(result.graphics.tilemap),
          tilemapWidth: result.graphics.tilemapWidth,
          tilemapHeight: result.graphics.tilemapHeight,
          paletteBase64: toBase64(result.graphics.palette),
          paletteBaseIndex: result.graphics.paletteBaseIndex
        }
      : null,
    layout: result.layout
      ? {
          gridBase64: toBase64(result.layout.grid),
          width: result.layout.width,
          height: result.layout.height,
          cursorOffsetX: result.layout.cursorOffsetX,
          cursorOffsetY: result.layout.cursorOffsetY
        }
      : null,
    sections: sectionTable.sections.flatMap((section) =>
      section
        ? [
            {
              id: section.id,
              name: section.name,
              x: section.x,
              y: section.y,
              width: section.width,
              height: section.height,
              // Always true for a ROM: the table holds four bytes per section
              // and has no way to say a place has not been drawn yet.
              declaresRectangle: true
            }
          ]
        : []
    ),
    issues: [...result.issues, ...sectionTable.issues]
  })
}

/** Reads every title layer from the live pointer roots in the open ROM. */
export function readTitleScreenForSession(session: RomDocumentSession): TitleScreenPayload {
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? TITLE_SCREEN_PROFILE_REGISTRY.get(profileMatch.id) : undefined

  if (!profile) {
    return titleScreenSchema.parse({
      status: 'unavailable',
      reason: profileMatch.reasons[0] ?? 'No title-screen profile supports this ROM',
      profileId: null,
      backend: 'rom',
      sourceFiles: [],
      assets: [],
      palettes: [],
      issues: []
    })
  }

  const result = readTitleScreen(session.image, profile, {
    tolerantAssetSizes: profileMatch.confidence !== 'verified'
  })
  if (!result.model) {
    return titleScreenSchema.parse({
      status: 'unavailable',
      reason: result.issues[0]?.detail ?? 'The title screen could not be read',
      profileId: profile.identity.id,
      backend: 'rom',
      sourceFiles: [],
      assets: [],
      palettes: [],
      issues: result.issues.map((issue) => ({ root: issue.symbol, detail: issue.detail }))
    })
  }

  const model = result.model
  return titleScreenSchema.parse({
    status: 'ready',
    reason: '',
    profileId: profile.identity.id,
    backend: 'rom',
    sourceFiles: [],
    assets: TITLE_SCREEN_ASSET_IDS.map((id) => {
      const asset = model.assets[id]
      const tilemapId = TITLE_TILEMAP_FOR_ASSET[id]
      const tilemap = tilemapId ? model.tilemaps[tilemapId] : null
      const paletteId = titlePaletteForAsset(id)
      const palette = model.palettes[paletteId]
      return {
        id: TITLE_ASSET_TO_WIRE[id],
        label: asset.label,
        kind:
          asset.role === 'sprite'
            ? 'sprite-sheet'
            : asset.role === 'obj-window'
              ? 'window-mask'
              : asset.role,
        bitsPerPixel: asset.bpp,
        width: asset.width,
        height: asset.height,
        tileCount: asset.tileCount,
        maxTiles: asset.tileCapacity,
        tilesBase64: toBase64(asset.tiles),
        tilemapBase64: tilemap ? toBase64(tilemap.bytes) : null,
        tilemapWidth: tilemap?.width ?? 0,
        tilemapHeight: tilemap?.height ?? 0,
        paletteId: TITLE_PALETTE_TO_WIRE[paletteId],
        paletteBaseIndex: id === 'rayquaza' || id === 'clouds' ? 224 : palette.baseIndex,
        tilesSource: titleSourcePayload(asset.source),
        tilemapSource: tilemap ? titleSourcePayload(tilemap.source) : null
      }
    }),
    palettes: TITLE_SCREEN_PALETTE_IDS.map((id) => {
      const palette = model.palettes[id]
      return {
        id: TITLE_PALETTE_TO_WIRE[id],
        label: palette.label,
        colorsBase64: toBase64(titleColorsToBytes(palette.colors)),
        colorCount: palette.colors.length,
        source: titleSourcePayload(palette.source)
      }
    }),
    issues: result.issues.map((issue) => ({ root: issue.symbol, detail: issue.detail }))
  })
}

/**
 * Reads every battle-move background layer from the live ROM. Read-only: a
 * viewer, not an editor, so there is no edit path alongside this one.
 */
export function readBattleBackgroundsForSession(
  session: RomDocumentSession
): BattleBackgroundsPayload {
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))

  if (profileMatch.id !== EMERALD_US_IDENTITY.id) {
    return battleBackgroundsSchema.parse({
      status: 'unavailable',
      reason:
        profileMatch.reasons[0] ??
        'Battle-move backgrounds are only anchored for Pokémon Emerald (US)',
      backgrounds: [],
      issues: []
    })
  }

  const result = readBattleAnimBackgrounds(session.image)
  const ready = result.backgrounds.length > 0

  return battleBackgroundsSchema.parse({
    status: ready ? 'ready' : 'unavailable',
    reason: ready ? '' : (result.issues[0]?.detail ?? 'No battle-move backgrounds could be read'),
    backgrounds: result.backgrounds.map((entry) => ({
      id: entry.id,
      symbol: entry.symbol,
      label: entry.label,
      usedByMoves: entry.usedByMoves,
      tilesBase64: toBase64(entry.tiles),
      tilemapBase64: toBase64(entry.tilemap),
      tilemapWidth: entry.tilemapWidth,
      tilemapHeight: entry.tilemapHeight,
      paletteBase64: toBase64(entry.palette)
    })),
    issues: result.issues
  })
}

/**
 * Validates, places, reads back, and stages one atomic title-screen draft.
 *
 * Compressed resources may move only through their declared pointer owners;
 * raw palettes retain their exact fixed spans. Nothing reaches the session
 * until an ordinary title reader reconstructs the intended draft byte-for-byte.
 */
export function previewTitleScreenEdit(request: TitleScreenEditRequest): TitleScreenEditResult {
  const session = requireDocumentSession(request.sessionId)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? TITLE_SCREEN_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) throw new Error('No title-screen profile is registered for this ROM')

  const read = readTitleScreen(session.image, profile)
  if (!read.model) {
    throw new Error(read.issues[0]?.detail ?? 'This ROM has no complete readable title screen')
  }
  const original = read.model
  const intended = applyTitleScreenEdits(
    draftFromTitleScreen(original),
    titleDomainEdits(request, original)
  )
  const diff = diffTitleScreenDraft(session.image, original, intended)
  if (!diff.changed) throw new Error('That leaves the title screen unchanged')

  const diagnostics = [
    ...diff.diagnostics.map(titleDiagnosticPayload),
    ...diff.issues.map((issue) => ({
      severity: issue.severity === 'error' ? ('format' as const) : ('advisory' as const),
      code: issue.severity === 'error' ? 'title-source-unstable' : 'title-source-warning',
      message: issue.detail,
      reason:
        issue.severity === 'error'
          ? 'A title root must resolve to one stable live payload before its bytes or owners can be changed.'
          : 'The root was still readable, but its resolution produced a warning worth reviewing.',
      where: issue.symbol
    }))
  ]
  const blocks =
    blocksTitleScreenWrite(diff.diagnostics) ||
    diff.issues.some((issue) => issue.severity === 'error')

  if (blocks) {
    return titleScreenEditResultSchema.parse({
      status: 'blocked',
      diagnostics,
      streams: diff.entries
        .filter((entry) => entry.changed)
        .map((entry) => ({
          assetId: entry.assetId ? TITLE_ASSET_TO_WIRE[entry.assetId] : null,
          part: entry.part,
          changed: true,
          encoded: entry.encoded.length,
          originalSpan: entry.source.length,
          destinationOffset: entry.source.offset,
          strategy: 'unchanged'
        })),
      preview: null
    })
  }

  const compressed: TitleStreamChange[] = []
  const fixed: TitleFixedChange[] = []
  for (const entry of diff.entries) {
    if (!entry.changed) continue
    const label = titleDiffLabel(original, entry.assetId, entry.tilemapId, entry.paletteId)
    if (entry.compression === 'lz77') {
      if (!entry.assetId) throw new Error(`${entry.symbol} has no owning title asset`)
      compressed.push({
        assetId: TITLE_ASSET_TO_WIRE[entry.assetId],
        part: entry.part === 'tiles' ? 'tiles' : 'tilemap',
        label,
        source: {
          offset: entry.source.offset,
          length: entry.source.length,
          ownerOffsets: entry.source.ownerOffsets,
          knownNonReferenceOffsets: entry.source.knownNonReferenceSites
        },
        encoded: entry.encoded,
        intended: entry.intendedDecoded,
        decode: decompressGbaLz77
      })
    } else {
      fixed.push({
        assetId: null,
        part: 'palette',
        label,
        offset: entry.source.offset,
        originalLength: entry.source.length,
        ownerOffsets: entry.source.ownerOffsets,
        knownNonReferenceOffsets: entry.source.knownNonReferenceSites,
        bytes: entry.encoded
      })
    }
  }

  const mapProfile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!mapProfile || !tableProfile) {
    throw new Error('This ROM has no allocation profile for safely placing title assets')
  }
  const context = textEditContextFor(session, mapProfile, tableProfile)
  const planned = planTitleScreenStreams(session.image, compressed, fixed, {
    claims: context.claimed,
    scriptOperandOffsets: context.scriptOperandOffsets
  })

  const readBack = readTitleScreen(planned.candidate, profile)
  if (!readBack.model) {
    throw new Error(
      `Round-trip verification failed: ${readBack.issues[0]?.detail ?? 'the title screen no longer reads'}`
    )
  }
  const difference = firstTitleScreenDifference(draftFromTitleScreen(readBack.model), intended)
  if (difference) throw new Error(`Round-trip verification failed: ${difference.detail}`)

  session.stageChangeSet(planned.changeSet, { canApply: true, blockedReason: null })
  return titleScreenEditResultSchema.parse({
    status: 'ready',
    diagnostics,
    streams: planned.streams.map((stream) => ({
      ...stream,
      changed: true
    })),
    preview: createChangeSetPreview(planned.changeSet, true, null)
  })
}

const TITLE_SCENE_LABEL: Readonly<Record<TitleScreenSceneId, string>> = {
  'logo-shine': 'Logo shine',
  'version-drop': 'Version drop',
  'final-loop': 'Final loop'
}

/**
 * Composes one named animation phase as a standalone frame and saves it as PNG.
 *
 * Unlike {@link previewTitleScreenEdit} this never plans streams or stages a
 * change set — it renders the same draft algebra the live editor previews with,
 * so an in-progress, not-yet-applied edit exports exactly what is on screen.
 */
async function exportTitleScenePng(
  request: TitleSceneExportRequest
): Promise<TitleSceneExportFileResult> {
  const result = (
    status: 'saved' | 'cancelled' | 'unavailable',
    reason: string,
    filePath = ''
  ): TitleSceneExportFileResult =>
    titleSceneExportFileSchema.parse({ status, reason, filePath, scene: request.scene })

  try {
    const session = requireDocumentSession(request.sessionId)
    const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
    const profile = profileMatch.id ? TITLE_SCREEN_PROFILE_REGISTRY.get(profileMatch.id) : undefined
    if (!profile) {
      return result(
        'unavailable',
        profileMatch.reasons[0] ?? 'No title-screen profile supports this ROM'
      )
    }

    const read = readTitleScreen(session.image, profile, {
      tolerantAssetSizes: profileMatch.confidence !== 'verified'
    })
    if (!read.model) {
      return result(
        'unavailable',
        read.issues[0]?.detail ?? 'This ROM has no complete readable title screen'
      )
    }

    const draft = applyTitleScreenEdits(
      draftFromTitleScreen(read.model),
      titleDomainEdits({ sessionId: request.sessionId, edits: request.edits }, read.model)
    )
    const composed = composeTitleScreen(draft, {
      state: titleScreenTimelineStateAt(request.frame)
    })
    const dataUrl = encodeRgbaPngDataUrl(composed.width, composed.height, composed.rgba)
    const png = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')

    const label = TITLE_SCENE_LABEL[request.scene]
    const selection = await dialog.showSaveDialog({
      title: `Export ${label} scene PNG`,
      defaultPath: `title-${request.scene}.png`,
      filters: [{ name: 'PNG image', extensions: ['png'] }]
    })
    if (selection.canceled || !selection.filePath) return result('cancelled', '')
    await writeFile(selection.filePath, png)
    return result('saved', '', selection.filePath)
  } catch (cause) {
    return result('unavailable', errorMessage(cause))
  }
}

/**
 * Encodes and saves one already-composed title asset image.
 *
 * The renderer sends finished RGBA pixels rather than ROM offsets: it already
 * holds the exact same materialized asset (baseline plus any unsaved draft
 * edits) that the tile and tilemap editors paint from, so re-deriving it here
 * would just duplicate that rendering logic. This never reads the ROM.
 */
async function exportTitleAssetPng(
  request: TitleAssetExportRequest
): Promise<TitleAssetExportFileResult> {
  const result = (
    status: 'saved' | 'cancelled' | 'unavailable',
    reason: string,
    filePath = ''
  ): TitleAssetExportFileResult =>
    titleAssetExportFileSchema.parse({ status, reason, filePath, assetId: request.assetId })

  try {
    if (!getExpansionSession(request.sessionId)) requireDocumentSession(request.sessionId)
    const rgba = Buffer.from(request.rgbaBase64, 'base64')
    const expected = request.width * request.height * 4
    if (rgba.length !== expected) {
      return result(
        'unavailable',
        `Decoded to ${rgba.length} bytes; a ${request.width}x${request.height} RGBA image needs ${expected}`
      )
    }

    const dataUrl = encodeRgbaPngDataUrl(request.width, request.height, Uint8Array.from(rgba))
    const png = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')

    const selection = await dialog.showSaveDialog({
      title: `Export ${request.label} PNG`,
      defaultPath: `title-${request.assetId}.png`,
      filters: [{ name: 'PNG image', extensions: ['png'] }]
    })
    if (selection.canceled || !selection.filePath) return result('cancelled', '')
    await writeFile(selection.filePath, png)
    return result('saved', '', selection.filePath)
  } catch (cause) {
    return result('unavailable', errorMessage(cause))
  }
}

function titleDomainEdits(
  request: TitleScreenEditRequest,
  original: TitleScreen
): TitleScreenEdit[] {
  const edits: TitleScreenEdit[] = []
  for (const edit of request.edits) {
    if (edit.kind === 'palette-colour') {
      edits.push({
        kind: 'palette-color',
        paletteId: TITLE_PALETTE_FROM_WIRE[edit.paletteId],
        index: edit.index,
        color: edit.color
      })
      continue
    }

    const assetId = TITLE_ASSET_FROM_WIRE[edit.assetId]
    if (edit.kind === 'tile-pixel') {
      edits.push({
        kind: 'tile-pixel',
        assetId,
        tile: edit.tileId,
        x: edit.x,
        y: edit.y,
        paletteIndex: edit.paletteIndex
      })
      continue
    }

    const tilemapId = TITLE_TILEMAP_FOR_ASSET[assetId]
    if (edit.kind === 'tilemap-cell') {
      if (!tilemapId) throw new Error(`${original.assets[assetId].label} has no tilemap`)
      if (assetId === 'pokemonLogo') {
        if (edit.entry > 0xff) {
          throw new Error('The Pokémon logo affine tilemap accepts only one-byte tile IDs')
        }
        edits.push({
          kind: 'affine-tilemap-entry',
          tilemapId: 'pokemonLogo',
          x: edit.x,
          y: edit.y,
          tileId: edit.entry
        })
      } else if (assetId === 'rayquaza' || assetId === 'clouds') {
        edits.push({
          kind: 'text-tilemap-entry',
          tilemapId: assetId,
          x: edit.x,
          y: edit.y,
          entry: decodeTitleTextTilemapEntry(edit.entry)
        })
      } else {
        throw new Error(`${original.assets[assetId].label} does not use a BG tilemap`)
      }
      continue
    }

    edits.push({
      kind: 'replace-asset',
      assetId,
      tiles: titleBytesFromBase64(edit.tilesBase64)
    })
    if (edit.tilemapBase64 !== null) {
      if (!tilemapId) throw new Error(`${original.assets[assetId].label} has no tilemap to replace`)
      edits.push({
        kind: 'replace-tilemap',
        tilemapId,
        bytes: titleBytesFromBase64(edit.tilemapBase64)
      })
    }
    if (edit.paletteBase64 !== null) {
      edits.push({
        kind: 'replace-palette',
        paletteId: titlePaletteForAsset(assetId),
        colors: titleColorsFromBytes(titleBytesFromBase64(edit.paletteBase64))
      })
    }
  }
  return edits
}

function titlePaletteForAsset(assetId: TitleScreenAssetId): TitleScreenPaletteId {
  if (assetId === 'pokemonLogo' || assetId === 'rayquaza' || assetId === 'clouds') {
    return 'combined'
  }
  return assetId === 'emeraldVersion' ? 'version' : 'prompt'
}

function titleSourcePayload(source: TitleScreenSourceMetadata): {
  readonly offset: number
  readonly length: number
  readonly compressed: boolean
  readonly ownerOffsets: readonly number[]
} {
  return {
    offset: source.resolvedOffset,
    length: source.storedLength,
    compressed: source.compression === 'lz77',
    ownerOffsets: source.pointerOwnerSites
  }
}

function titleBytesFromBase64(value: string): Uint8Array {
  return Uint8Array.from(Buffer.from(value, 'base64'))
}

function titleColorsFromBytes(bytes: Uint8Array): Uint16Array {
  if (bytes.length % 2 !== 0) throw new Error('A title palette needs complete 16-bit colours')
  const colors = new Uint16Array(bytes.length / 2)
  for (let index = 0; index < colors.length; index += 1) {
    colors[index] = bytes[index * 2] | (bytes[index * 2 + 1] << 8)
  }
  return colors
}

function titleColorsToBytes(colors: Uint16Array): Uint8Array {
  const bytes = new Uint8Array(colors.length * 2)
  for (let index = 0; index < colors.length; index += 1) {
    bytes[index * 2] = colors[index] & 0xff
    bytes[index * 2 + 1] = colors[index] >>> 8
  }
  return bytes
}

function titleDiagnosticPayload(diagnostic: TitleScreenDiagnostic): {
  readonly severity: TitleScreenDiagnostic['severity']
  readonly code: string
  readonly message: string
  readonly reason: string
  readonly where: string
} {
  return {
    severity: diagnostic.severity,
    code: diagnostic.code,
    message: diagnostic.message,
    reason: diagnostic.reason,
    where: describeTitleLocation(diagnostic)
  }
}

function describeTitleLocation(diagnostic: TitleScreenDiagnostic): string {
  const location = diagnostic.at
  if (location.part === 'tiles') {
    return `${TITLE_ASSET_TO_WIRE[location.assetId]}${location.tile === undefined ? '' : ` tile ${location.tile}`}`
  }
  if (location.part === 'tilemap') {
    return `${TITLE_ASSET_TO_WIRE[location.assetId]} tilemap${
      location.x === undefined || location.y === undefined
        ? ''
        : ` cell ${location.x}, ${location.y}`
    }`
  }
  return `${TITLE_PALETTE_TO_WIRE[location.paletteId]} palette${
    location.index === undefined ? '' : ` colour ${location.index}`
  }`
}

function titleDiffLabel(
  original: TitleScreen,
  assetId: TitleScreenAssetId | null,
  tilemapId: TitleScreenTilemapId | null,
  paletteId: TitleScreenPaletteId | null
): string {
  if (tilemapId) return original.tilemaps[tilemapId].label
  if (assetId) return original.assets[assetId].label
  if (paletteId) return original.palettes[paletteId].label
  return 'Title screen resource'
}

/** The sidecar's prefabs as the contract's mutable shape. */
function prefabsFor(session: RomDocumentSession): MapPrefab[] {
  return session.projectSidecar.prefabs.map((prefab) => ({
    ...prefab,
    cells: prefab.cells.map((cell) => ({ ...cell }))
  }))
}

function readMapRenderForSession(session: RomDocumentSession, key: MapKey): MapRender {
  // One catalogue context for every field list this render produces.
  const choices = choiceContextFor(session)
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined

  const unavailable = (reason: string): MapRender =>
    mapRenderSchema.parse({
      status: 'unavailable',
      reason,
      group: key.group,
      number: key.number,
      width: 0,
      height: 0,
      cellsBase64: '',
      border: { width: 0, height: 0, cellsBase64: '' },
      primary: null,
      secondary: null,
      headerFields: [],
      connections: [],
      events: [],
      objectSprites: [],
      facingByMovementType: [],
      movementTypeHasRange: [],
      encounters: [],
      scripts: [],
      neighbours: [],
      tilesInPrimary: 1,
      metatilesInPrimary: 1,
      palettesInPrimary: 1,
      issues: []
    })

  if (!profile) return unavailable(profileMatch.reasons[0] ?? 'No map profile for this ROM')

  const index = readMapIndex(session.image, profile)
  const descriptor = index.get(key)
  if (!descriptor) return unavailable(`Map ${key.group}.${key.number} is not in this ROM`)

  const layouts = readMapLayoutTable(session.image, profile)
  const layout = layoutForMap(layouts, descriptor.header)
  if (!layout) return unavailable('This map has no resolvable layout')

  const grid = readMapGrid(session.image, layout)
  if (!grid.grid) return unavailable(grid.issues[0]?.detail ?? 'The map grid could not be read')

  // Read once for the whole map: every person's facing comes out of it, and it
  // is the same 81 bytes for all of them.
  const facings = readInitialFacings(session.image, profile)

  // Connections name maps, so their displayed names come from the same summary
  // the tree uses rather than being resolved a second way.
  const names = new Map(
    summarizeMaps(session.image, profile).maps.map((map) => [
      `${map.key.group}.${map.key.number}`,
      map.regionName
    ])
  )
  const mapEvents = readMapEvents(session.image, descriptor.header)
  const border = readMapBorder(session.image, layout, profile)
  const pair = readTilesetPair(session.image, layout, profile)
  const mapsPerTileset = countMapsPerTileset(index, layouts)

  return mapRenderSchema.parse({
    status: 'ready',
    reason: '',
    group: key.group,
    number: key.number,
    width: grid.grid.width,
    height: grid.grid.height,
    cellsBase64: toBase64(grid.grid.toBytes()),
    border: {
      width: border.grid?.width ?? 0,
      height: border.grid?.height ?? 0,
      cellsBase64: border.grid ? toBase64(border.grid.toBytes()) : ''
    },
    primary: toTilesetPayload(session.image, pair.primary, mapsPerTileset),
    secondary: toTilesetPayload(session.image, pair.secondary, mapsPerTileset),
    neighbours: readNeighbours(session.image, profile, descriptor.header, index, layouts, names),
    headerFields: describeFields(MAP_HEADER_FIELDS, headerValues(descriptor.header), choices),
    connections: readMapConnections(session.image, descriptor.header).connections.map(
      (connection) => ({
        direction: connection.direction,
        directionLabel: directionLabel(connection.direction),
        offset: connection.offset,
        group: connection.destination.group,
        number: connection.destination.number,
        destinationName:
          names.get(`${connection.destination.group}.${connection.destination.number}`) ?? '',
        fields: describeFields(MAP_CONNECTION_FIELDS, {
          direction: connection.direction,
          offset: connection.offset >>> 0,
          group: connection.destination.group,
          number: connection.destination.number
        }),
        isEdge: isEdgeConnection(connection.direction)
      })
    ),
    events: summarizeEvents(
      mapEvents,
      names,
      choices,
      {
        text: createScriptTextReader(session.image),
        items: createItemReader((id) =>
          requireReadyTableReader(session, 'items').readEntityById(id)
        ),
        archetypes: createArchetypeReader(session.image)
      },
      facings
    ),
    objectSprites: readObjectSprites(session.image, profile, mapEvents),
    facingByMovementType: facings?.facings ?? [],
    movementTypeHasRange: readMovementTypesWithRange(session.image, profile),
    encounters: summarizeEncounters(session, profile, key),
    scripts: readMapScripts(session.image, descriptor.header).entries.map((entry) => ({
      type: entry.type,
      typeLabel: entry.typeLabel,
      script: entry.script,
      // A ROM addresses its scripts; the label fields are a project's identity
      // and stay empty here rather than being filled with something invented.
      scriptLabel: '',
      scriptKey: entry.script === null || entry.script === 0 ? '' : String(entry.script),
      conditions: entry.conditions.map((condition) => ({
        ...condition,
        scriptLabel: '',
        scriptKey: condition.script === 0 ? '' : String(condition.script),
        variableLabel: ''
      }))
    })),
    tilesInPrimary: profile.tileset.tilesInPrimary,
    metatilesInPrimary: profile.tileset.metatilesInPrimary,
    palettesInPrimary: profile.tileset.palettesInPrimary,
    issues: [
      ...grid.issues,
      ...border.issues,
      ...(pair.primary?.issues ?? []),
      ...(pair.secondary?.issues ?? [])
    ]
  })
}

/**
 * Flattens the four event arrays into one list the canvas can draw.
 *
 * Each kind keeps a short label and a one-line detail, so the map view and the
 * events tab describe an event the same way.
 */
/**
 * Reads one sprite per distinct graphics id the map uses.
 *
 * A map draws a handful of graphics across its objects, so sending each sprite
 * once keeps the payload small and lets the canvas cache by id.
 */
/**
 * Flattens a map's encounter areas for display.
 *
 * Species names come from the table profile when one is registered, so a hack
 * that renamed its Pokemon shows its own names rather than vanilla ones.
 */
/**
 * Reads the maps this one connects to along an edge.
 *
 * Only edge connections are included: dive and emerge join surfaces rather
 * than sit beside the map, so they have nothing to draw around it.
 */
function readNeighbours(
  rom: RomDocumentSession['image'],
  profile: MapProfileDefinition,
  header: Parameters<typeof readMapConnections>[1],
  index: ReturnType<typeof readMapIndex>,
  layouts: ReturnType<typeof readMapLayoutTable>,
  names: Map<string, string>
): ConnectedMapPayload[] {
  const neighbours: ConnectedMapPayload[] = []

  const connections = readMapConnections(rom, header).connections
  for (const [connectionIndex, connection] of connections.entries()) {
    if (!isEdgeConnection(connection.direction)) continue

    const descriptor = index.get(connection.destination)
    if (!descriptor) continue

    const layout = layoutForMap(layouts, descriptor.header)
    if (!layout) continue

    const grid = readMapGrid(rom, layout).grid
    if (!grid) continue

    const pair = readTilesetPair(rom, layout, profile)
    neighbours.push({
      index: connectionIndex,
      direction: edgeDirectionLabel(connection.direction),
      offset: connection.offset,
      group: connection.destination.group,
      number: connection.destination.number,
      name:
        names.get(`${connection.destination.group}.${connection.destination.number}`) ||
        `Map ${connection.destination.group}.${connection.destination.number}`,
      width: grid.width,
      height: grid.height,
      cellsBase64: toBase64(grid.toBytes()),
      // A neighbour is drawn, never edited, so it is not worth walking every
      // map to count who else loads its tilesets.
      primary: toTilesetPayload(rom, pair.primary, USAGE_NOT_COUNTED),
      secondary: toTilesetPayload(rom, pair.secondary, USAGE_NOT_COUNTED),
      metatilesInPrimary: profile.tileset.metatilesInPrimary,
      tilesInPrimary: profile.tileset.tilesInPrimary,
      palettesInPrimary: profile.tileset.palettesInPrimary
    })
  }

  return neighbours
}

/** Pairs a field inventory with the values a form should start from. */
/** The header's editable values, flattened from its decoded booleans. */
function headerValues(header: MapHeader): Record<string, number> {
  return {
    music: header.music,
    regionMapSectionId: header.regionMapSectionId,
    cave: header.cave,
    weather: header.weather,
    mapType: header.mapType,
    battleType: header.battleType,
    allowCycling: header.allowCycling ? 1 : 0,
    allowEscaping: header.allowEscaping ? 1 : 0,
    allowRunning: header.allowRunning ? 1 : 0,
    showMapName: header.showMapName ? 1 : 0
  }
}

function describeFields(
  definitions: readonly EventFieldDefinition[],
  values: Readonly<Record<string, number>>,
  choiceContext: FieldChoiceContext = {}
): {
  key: string
  label: string
  value: number
  minimum: number
  maximum: number
  note: string | null
  choices?: { value: number; label: string }[]
  presentation?: 'flag'
}[] {
  return definitions.map((definition) => ({
    key: definition.key,
    label: definition.label,
    value: values[definition.key] ?? 0,
    minimum: definition.minimum,
    maximum: definition.maximum,
    note: definition.note ?? null,
    choices: choicesFor(definition.key, choiceContext)?.map((choice) => ({ ...choice })),
    presentation: definition.presentation
  }))
}

const mapMusicChoicesByImage = new WeakMap<
  object,
  readonly { readonly value: number; readonly label: string }[]
>()

const mapRegionSectionChoicesByImage = new WeakMap<
  object,
  readonly { readonly value: number; readonly label: string }[]
>()

/** Playable map-music choices, cached for the current immutable ROM image. */
function mapMusicChoicesFor(session: RomDocumentSession): readonly {
  readonly value: number
  readonly label: string
}[] {
  const image = session.image
  const cached = mapMusicChoicesByImage.get(image)
  if (cached) return cached

  const songDetails = resolveTableDefinition(session, 'songs').songDetails
  const songs: { value: number; label: string }[] = []
  if (songDetails) {
    for (let songId = 0; songId < songDetails.slotCount; songId += 1) {
      const symbol = songDetails.symbols[songId]
      const category = songCategory(symbol)
      if (category === 'Sound effect' || category === 'Phoneme') continue

      // Symbols describe the reference build, while the header tells us what
      // this open ROM actually has. This includes custom music installed into a
      // formerly reserved slot without filling the picker with empty dummies.
      try {
        const song = readSong(image, songDetails.tableOffset, songId)
        if (!song.header || song.header.trackCount === 0) continue
        songs.push({
          value: songId,
          label:
            category === 'Unused'
              ? `Song ${songId} — custom/reserved slot`
              : songLabel(songDetails, songId)
        })
      } catch {
        // One malformed or custom slot must not make unrelated map data fail to
        // load. Its raw id remains enterable even when it cannot be catalogued.
      }
    }
  }

  mapMusicChoicesByImage.set(image, songs)
  return songs
}

/** Region names decoded from this ROM's live section table. */
function mapRegionSectionChoicesFor(session: RomDocumentSession): readonly {
  readonly value: number
  readonly label: string
}[] {
  const image = session.image
  const cached = mapRegionSectionChoicesByImage.get(image)
  if (cached) return cached

  const profileMatch = matchRomProfile(inspectGbaHeader(image))
  const profile = profileMatch.id ? MAP_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  if (!profile) return []

  // Named, and qualified by what already uses it.
  //
  // A name alone cannot identify a section, because names repeat: 29 of this
  // hack's 213 sections share a name with another, "Route 4" is three separate
  // sections, and "Underwater" is eleven. The id separates them and the map
  // count says which one is meant — an unused section is a free slot to
  // repurpose rather than the place somebody had in mind.
  //
  // Only the count is in the label. `ChoiceField` renders the number itself,
  // and a renderer that does not (the picker beside the name) adds it there.
  const usage = new Map<number, number>()
  for (const descriptor of readMapIndex(image, profile).maps) {
    const id = descriptor.header.regionMapSectionId
    usage.set(id, (usage.get(id) ?? 0) + 1)
  }

  const choices = readRegionMapSections(image, profile).sections.flatMap((section) => {
    if (!section) return []
    const maps = usage.get(section.id) ?? 0
    const where = maps === 0 ? 'unused' : `${maps} map${maps === 1 ? '' : 's'}`
    return [
      {
        value: section.id,
        label: `${section.name} · ${where}`
      }
    ]
  })
  mapRegionSectionChoicesByImage.set(image, choices)
  return choices
}

/**
 * What a session can name, for the pickers.
 *
 * A hack's own flag and variable names win over the vanilla registry: somebody
 * who renamed `FLAG_UNUSED_0x2F1` to "met the professor" meant it.
 */
/**
 * Every item this ROM defines.
 *
 * Names only: `ChoiceField` already renders every option as
 * `label · value · 0xVALUE`, so a number in the label reads as
 * "Super Potion · 22 · 22 · 0x16". A choice list carries what the component
 * cannot know; the number it can.
 */
const itemChoicesByImage = new WeakMap<object, readonly { value: number; label: string }[]>()

function itemChoicesFor(session: RomDocumentSession): readonly { value: number; label: string }[] {
  const cached = itemChoicesByImage.get(session.image)
  if (cached) return cached

  let choices: { value: number; label: string }[] = []
  try {
    const reader = requireReadyTableReader(session, 'items')
    const count = reader.definition.entityCount
    for (let id = 0; id < count; id += 1) {
      try {
        const name = String(reader.readEntityById(`items:${id}`).values['name'] ?? '').trim()
        if (name.length > 0) choices.push({ value: id, label: name })
      } catch {
        // A row this ROM cannot decode is a row the picker does not offer.
      }
    }
  } catch {
    choices = []
  }

  itemChoicesByImage.set(session.image, choices)
  return choices
}

function choiceContextFor(session: RomDocumentSession): FieldChoiceContext {
  const sidecar = session.projectSidecar
  return {
    weather: romWeatherCatalogue(session.filePath),
    flags: sidecar.flags,
    variables: sidecar.variables,
    songs: mapMusicChoicesFor(session),
    regionSections: mapRegionSectionChoicesFor(session),
    items: itemChoicesFor(session)
  }
}

function summarizeEncounters(
  session: RomDocumentSession,
  profile: MapProfileDefinition,
  key: MapKey
): EncounterAreaSummary[] {
  const set = encountersForMap(readWildEncounters(session.image, profile), key)
  if (!set) return []

  const species = createSpeciesResolver(session)
  const describeSlotFields = (
    values: Readonly<Record<string, number>>
  ): ReturnType<typeof describeFields> =>
    describeFields(ENCOUNTER_SLOT_FIELDS, values, {
      ...choiceContextFor(session),
      speciesName: species.name,
      speciesCount: species.count ?? undefined
    })
  const fishingRods = createFishingRodSpriteResolver(session)

  return [set.land, set.water, set.rockSmash, set.fishing]
    .filter((area): area is NonNullable<typeof area> => area !== null)
    .map((area) => ({
      kind: area.kind,
      encounterRate: area.encounterRate,
      fields: describeFields(ENCOUNTER_AREA_FIELDS, { encounterRate: area.encounterRate }),
      slots: area.slots.map((slot) => ({
        slot: slot.slot,
        minLevel: slot.minLevel,
        maxLevel: slot.maxLevel,
        species: slot.species,
        speciesName: species.name(slot.species),
        speciesSprite: species.sprite(slot.species),
        weight: slot.weight,
        group: slot.group,
        groupSprite: slot.group ? fishingRods.sprite(slot.group) : '',
        fields: describeSlotFields({
          minLevel: slot.minLevel,
          maxLevel: slot.maxLevel,
          species: slot.species
        })
      }))
    }))
}

const FISHING_ROD_ITEM_IDS: Readonly<Record<string, number>> = {
  'Old Rod': 262,
  'Good Rod': 263,
  'Super Rod': 264
}

/**
 * Item icons for the fishing groups shown beside encounter slots.
 *
 * These go through the item reader so relocated item/icon tables follow the
 * same profile resolution as the Items editor. Missing or damaged graphics do
 * not make the encounter table unreadable; the renderer receives an empty
 * image and keeps the rod label as its fallback.
 */
function createFishingRodSpriteResolver(session: RomDocumentSession): {
  readonly sprite: (group: string) => string
} {
  try {
    const reader = requireReadyTableReader(session, 'items')
    const rendered = new Map<string, string>()

    return {
      sprite: (group) => {
        const itemId = FISHING_ROD_ITEM_IDS[group]
        if (itemId === undefined) return ''

        const cached = rendered.get(group)
        if (cached !== undefined) return cached

        try {
          const icon = reader.readEntityById(`items:${itemId}`).values.icon
          const image = typeof icon === 'string' ? icon : ''
          rendered.set(group, image)
          return image
        } catch {
          rendered.set(group, '')
          return ''
        }
      }
    }
  } catch {
    return { sprite: () => '' }
  }
}

interface SpeciesResolver {
  readonly name: (species: number) => string
  /** PNG data URL, or `''` when this ROM cannot supply one. */
  readonly sprite: (species: number) => string
  /** How many the ROM defines, so a picker's list stops somewhere real. */
  readonly count?: number
}

/**
 * Names and pictures for species referred to from outside the species editor.
 *
 * Both go through the same anchored table resolution the species editor uses,
 * so a hack that has relocated its species data is followed here too. Every
 * lookup degrades to the bare id or an empty image rather than failing: an
 * encounter row is still worth showing without its portrait.
 */
function createSpeciesResolver(session: RomDocumentSession): SpeciesResolver {
  const unknown: SpeciesResolver = { name: (species) => `#${species}`, sprite: () => '' }

  try {
    const resolved = resolveTableDefinition(session, 'species')
    const definition = resolved.definition
    if (!definition) return unknown

    const reader = new RomTableReader(session.image, definition)
    const sprites = resolved.speciesDetails?.sprites
    const known = (species: number): boolean => species >= 1 && species < definition.entityCount

    // An encounter table names the same Pokémon in several slots, and each
    // render is an LZ77 decompress plus a PNG encode. Once per species.
    const rendered = new Map<number, string>()

    return {
      count: definition.entityCount,
      name: (species) => {
        if (!known(species)) return `#${species}`
        try {
          const label = reader.readEntity(species).values[definition.labelField]
          return typeof label === 'string' && label.length > 0 ? label : `#${species}`
        } catch {
          return `#${species}`
        }
      },
      sprite: (species) => {
        if (!sprites || !known(species)) return ''
        const cached = rendered.get(species)
        if (cached !== undefined) return cached

        const image = renderSpeciesFrontSprite(session.image, sprites, species)
        rendered.set(species, image)
        return image
      }
    }
  } catch {
    return unknown
  }
}

/**
 * The overworld sprites a map needs, in the directions it needs them.
 *
 * Keyed by graphics id *and* facing rather than by id alone. A town is mostly
 * the same four townsfolk, but one of them faces north and another west, and
 * decoding only the south frame is why every person on every map stood looking
 * at the camera. Only the pairs actually used are sent — usually one or two
 * directions per sprite, not four.
 */
function readObjectSprites(
  rom: RomDocumentSession['image'],
  profile: MapProfileDefinition,
  events: MapEvents
): ObjectSpritePayload[] {
  const sprites: ObjectSpritePayload[] = []

  // Every direction, not only the ones in use. A draft that turns somebody has
  // to show them turned at once, and the alternative is a round trip per
  // keystroke — 41 KB on the busiest map against 12 KB is a cheap trade.
  for (const graphicsId of new Set(events.objects.map((object) => object.graphicsId))) {
    sprites.push(...facingSprites(rom, profile, graphicsId))
  }

  return sprites
}

/** One graphics id in all four directions, skipping any that will not read. */
function facingSprites(
  rom: RomDocumentSession['image'],
  profile: MapProfileDefinition,
  graphicsId: number
): ObjectSpritePayload[] {
  const sprites: ObjectSpritePayload[] = []
  for (const facing of FACINGS) {
    const sprite = readObjectEventSprite(rom, profile, graphicsId, facing)
    if (!sprite) continue
    sprites.push({
      graphicsId,
      // Always asked for here, so always answered; the null case belongs to the
      // caller that wants a sprite's first frame rather than a person looking
      // somewhere.
      facing: sprite.facing ?? facing,
      width: sprite.width,
      height: sprite.height,
      tilesBase64: toBase64(sprite.tiles),
      paletteBase64: toBase64(sprite.palette),
      hFlip: sprite.hFlip
    })
  }
  return sprites
}

function summarizeEvents(
  events: MapEvents,
  names: Map<string, string>,
  choiceContext: FieldChoiceContext = {},
  subjects: {
    readonly text: ScriptTextReader
    readonly items: ItemReader
    readonly archetypes?: ArchetypeReader
  } | null = null,
  /**
   * The movement-type table, when the caller has a ROM to read it from.
   *
   * Absent leaves every person facing south, which is what the canvas did
   * before it could ask — a quieter summary rather than an error.
   */
  facings: InitialFacingTable | null = null
): MapEventSummary[] {
  const nameOf = (key: { group: number; number: number }): string =>
    names.get(`${key.group}.${key.number}`) || `Map ${key.group}.${key.number}`
  const coordWeatherName = (value: number): string =>
    (choiceContext.weather ?? VANILLA_WEATHER).coord
      .find((choice) => choice.value === value)
      ?.label.split(' — ')[0] ?? `weather ${value}`

  /** Turns a field inventory into the values the form starts from. */
  const fieldsOf = (
    event: EditableEvent,
    definitions: readonly EventFieldDefinition[]
  ): MapEventSummary['fields'] =>
    definitions.map((definition) => ({
      key: definition.key,
      label: definition.label,
      value: readEventField(event, definition) ?? 0,
      minimum: definition.minimum,
      maximum: definition.maximum,
      note: definition.note ?? null,
      choices: choicesFor(definition.key, choiceContext)?.map((choice) => ({ ...choice }))
    }))

  /**
   * What kind of thing an event is, when a reader was supplied.
   *
   * Optional because the summary is also built in contexts that have no ROM
   * session to walk scripts with, and a missing verdict is a quieter row rather
   * than an error.
   */
  const archetypeOf = (pointer: number): MapEventSummary['archetype'] => {
    const found = subjects?.archetypes?.of(pointer)
    return found
      ? {
          id: found.id,
          label: found.label,
          confidence: found.confidence,
          detail: found.detail ?? ''
        }
      : null
  }

  return [
    ...events.objects.map((object, index): MapEventSummary => ({
      kind: 'object' as const,
      archetype: archetypeOf(object.script),
      index,
      fields: fieldsOf(object, OBJECT_EVENT_FIELDS),
      x: object.x,
      y: object.y,
      elevation: object.elevation,
      graphicsId: object.graphicsId,
      // Which way they look when the map loads, from the movement type. The
      // canvas and this row read the same value, so they cannot disagree.
      facing: facingForMovementType(facings, object.movementType),
      // Who this is, not what number they are. A list of `#1 #2 #3` tells you
      // nothing about a town; `Brendan Normal`, `May Normal`, `Boy` tells you
      // what you are looking at. The local id still leads — it is how every
      // script reaches this person — but it is no longer the whole identity.
      label: emeraldOverworldLabel(object.graphicsId),
      // A person's row already names who they are; the number and movement are
      // the technical detail behind it.
      secondary: '',
      icon: '',
      detail:
        `#${object.localId} · movement ${object.movementType}` +
        (object.trainerType ? ` · trainer type ${object.trainerType}` : '') +
        (object.flagId ? ` · flag 0x${object.flagId.toString(16).toUpperCase()}` : ''),
      destination: null,
      // Zero is a *value*, not an absence: an object with no script yet is
      // exactly the one somebody needs to give a script to. Reporting it as
      // null hid the assignment control on every event that had none — which
      // in a stock Emerald is 778 of them, and every event ever added.
      script: object.script,
      scriptKey: object.script === null || object.script === 0 ? '' : String(object.script),
      canRunScript: true,
      // Only a background event has a kind to name.
      bgKindKey: ''
    })),
    ...events.warps.map((warp, index): MapEventSummary => ({
      kind: 'warp' as const,
      // A warp runs no script, so there is no behaviour to recognise.
      archetype: null,
      index,
      fields: fieldsOf(warp, WARP_EVENT_FIELDS),
      x: warp.x,
      y: warp.y,
      elevation: warp.elevation,
      graphicsId: null,
      // Not a person; nothing to look anywhere.
      facing: null,
      // Its own index, not its destination's. Labelling three warps after where
      // they go produced "Warp 1, Warp 1, Warp 0" and no way to tell them apart;
      // the destination is already in `detail`.
      label: `Warp ${index}`,
      // Where it goes is the only thing anybody wants from a warp row, and it
      // was reachable only by hovering. The map's own number goes with the name
      // because several maps share a region name — two warps to different
      // houses in one town otherwise read identically.
      secondary: isDynamicWarp(warp)
        ? '→ chosen at runtime'
        : `→ ${nameOf(warp.destination)} ${warp.destination.group}.${warp.destination.number}`,
      icon: '',
      detail: isDynamicWarp(warp)
        ? 'Destination chosen at runtime'
        : `To ${nameOf(warp.destination)} · warp ${warp.destinationWarpId}`,
      destination: isDynamicWarp(warp) ? null : warp.destination,
      // A warp runs no script of its own; it moves the player and that is all.
      script: null,
      scriptKey: '',
      canRunScript: false,
      // Only a background event has a kind to name.
      bgKindKey: ''
    })),
    ...events.coordEvents.map((coord, index): MapEventSummary => {
      // A null script is a weather trigger, and its "variable" is the weather.
      const weather = coord.script === 0 ? coordWeatherName(coord.triggerVariable) : null
      return {
        kind: 'coord' as const,
        archetype: archetypeOf(coord.script),
        index,
        fields: fieldsOf(coord, weather === null ? COORD_EVENT_FIELDS : COORD_WEATHER_EVENT_FIELDS),
        x: coord.x,
        y: coord.y,
        elevation: coord.elevation,
        graphicsId: null,
        // Not a person; nothing to look anywhere.
        facing: null,
        label: weather === null ? 'Trigger' : 'Weather trigger',
        // A trigger is its condition: which variable, and what it has to equal.
        secondary:
          weather !== null
            ? weather
            : variableName(coord.triggerVariable)
              ? `${variableName(coord.triggerVariable)} = ${coord.comparisonValue}`
              : `var 0x${coord.triggerVariable.toString(16).toUpperCase()} = ${coord.comparisonValue}`,
        icon: '',
        detail:
          weather !== null
            ? `Sets the weather to ${weather} when stepped on`
            : `Var 0x${coord.triggerVariable.toString(16).toUpperCase()} equals ${coord.comparisonValue}`,
        destination: null,
        // Zero is a weather trigger to the engine, which never runs a script for it.
        script: coord.script,
        scriptKey: coord.script === null || coord.script === 0 ? '' : String(coord.script),
        canRunScript: true,
        // Only a background event has a kind to name.
        bgKindKey: ''
      }
    }),
    ...events.bgEvents.map((event, index): MapEventSummary => ({
      kind: 'background' as const,
      // Only the script-bearing kinds have behaviour; a hidden item's content
      // is the item, which the label already names.
      archetype: event.type === 'script' ? archetypeOf(event.script) : null,
      bgKind: event.kind,
      index,
      fields: fieldsOf(event, bgEventFields(event.kind)),
      x: event.x,
      y: event.y,
      elevation: event.elevation,
      graphicsId: null,
      // Not a person; nothing to look anywhere.
      facing: null,
      label:
        event.type === 'hidden-item'
          ? // Named by what is buried, since that is the whole content of one.
            subjects?.items.name(event.itemId) || 'Hidden item'
          : event.type === 'secret-base'
            ? 'Secret base'
            : 'Sign',
      // What a sign says, read out of its own script. A sign exists to say one
      // thing, so its first line of dialogue is the sign.
      secondary:
        event.type === 'script'
          ? (subjects?.text.firstText(event.script) ?? '')
          : // The label is the item's name and the icon is its picture, so
            // repeating its numbers here would crowd the row with what it
            // already says. They stay in the tooltip and the field editor.
            '',
      icon: event.type === 'hidden-item' ? (subjects?.items.icon(event.itemId) ?? '') : '',
      detail:
        event.type === 'hidden-item'
          ? `Item ${event.itemId} · id ${event.hiddenItemId}`
          : event.type === 'secret-base'
            ? `Base ${event.secretBaseId}`
            : `Script 0x${(event.type === 'script' ? event.script : 0).toString(16).toUpperCase()}`,
      destination: null,
      // Only the script kind runs one. A hidden item or a secret base entrance
      // is handled by the engine, not by bytecode.
      // Null only where the record genuinely holds no pointer: a hidden item's
      // four bytes are an item id and a secret base's are a base id, so there
      // is nothing to point anywhere. A script kind reports its pointer even
      // when that pointer is zero.
      script: event.type === 'script' ? event.script : null,
      scriptKey: event.type === 'script' && event.script !== 0 ? String(event.script) : '',
      // Only a sign. The other two kinds' four bytes are an item id and a
      // base id, and a pointer written over those is a corrupt record.
      canRunScript: event.type === 'script',
      bgKindKey: BG_EVENT_KINDS.find((entry) => entry.value === event.kind)?.key ?? ''
    }))
  ]
}

/** The merged list, cut to what the box will show. */
function capped(things: readonly FoundThing[], limit: number): SearchEverythingResult {
  return { things: things.slice(0, limit), truncated: things.length > limit }
}

/** For payloads whose tileset usage nobody asks about. */
const USAGE_NOT_COUNTED: ReadonlyMap<number, number> = new Map()

/**
 * How many maps load each tileset.
 *
 * Emerald shares tilesets far harder than it shares layouts — the whole game
 * runs on three primary tilesets — so a metatile edit can reach hundreds of
 * maps. The viewer says so before anything can be changed.
 */
function countMapsPerTileset(
  index: ReturnType<typeof readMapIndex>,
  layouts: ReturnType<typeof readMapLayoutTable>
): Map<number, number> {
  const counts = new Map<number, number>()

  for (const descriptor of index.maps) {
    const layout = layoutForMap(layouts, descriptor.header)
    if (!layout) continue

    const loaded = new Set([layout.primaryTileset, layout.secondaryTileset])
    for (const pointer of loaded) counts.set(pointer, (counts.get(pointer) ?? 0) + 1)
  }

  return counts
}

function toTilesetPayload(
  rom: RomDocumentSession['image'],
  graphics: TilesetGraphics | null,
  mapsPerTileset: ReadonlyMap<number, number>
): TilesetPayload | null {
  if (!graphics) return null

  const metatiles = new Uint8Array(graphics.metatileCount * METATILE_BYTES)
  const view = new DataView(metatiles.buffer)
  // Attributes travel beside the entries rather than inside them: they are one
  // word per metatile, not eight, and the tile viewer is the only reader that
  // wants them.
  const attributes = new Uint8Array(graphics.metatileCount * 2)
  const attributeView = new DataView(attributes.buffer)

  for (let index = 0; index < graphics.metatileCount; index += 1) {
    const metatile = readMetatile(rom, graphics, index)
    if (!metatile) continue
    metatile.entries.forEach((entry, slot) => {
      view.setUint16(index * METATILE_BYTES + slot * 2, entry.raw, true)
    })
    attributeView.setUint16(index * 2, metatile.attributes.raw, true)
  }

  return {
    key: romTilesetKey(graphics.tileset.address),
    symbol: '',
    tilesBase64: toBase64(graphics.tiles),
    palettesBase64: toBase64(graphics.palettes),
    metatilesBase64: toBase64(metatiles),
    attributesBase64: toBase64(attributes),
    metatileCount: graphics.metatileCount,
    isCompressed: graphics.tileset.isCompressed,
    isSecondary: graphics.tileset.isSecondary,
    animationCallback: graphics.tileset.callback,
    address: graphics.tileset.address,
    sharedByMapCount: mapsPerTileset.get(graphics.tileset.address) ?? 0
  }
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

/** The two anchored table families the Sprite Studio reads and writes. */
function spriteStudioTablesFor(session: RomDocumentSession): SpriteStudioTables {
  const trainers = resolveTableDefinition(session, 'trainers')
  const species = resolveTableDefinition(session, 'species')
  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  return {
    portraits: trainers.trainerDetails?.portraits ?? null,
    species: species.speciesDetails?.sprites ?? null,
    icons: species.speciesDetails?.icons ?? null,
    speciesNames: trainers.trainerDetails?.lookups.species ?? null,
    opaqueBlobs: tableProfile?.opaqueBlobs ?? null
  }
}

function resolveTableDefinition(
  session: RomDocumentSession,
  editorId: string
): {
  readonly profileId: string | null
  readonly extentOverrideId: string | null
  readonly definition: EntityTableDefinition | undefined
  readonly speciesDetails: SpeciesDetailsDefinition | undefined
  readonly cryDetails: CryDetailsDefinition | undefined
  readonly songDetails: SongDetailsDefinition | undefined
  readonly speciesEntityCount: number | undefined
  readonly itemDetails: ItemDetailsDefinition | undefined
  readonly trainerDetails: TrainerDetailsDefinition | undefined
  readonly typeGraphics: TypeGraphicsDefinition | undefined
  readonly reason: string
} {
  // One header decision, then capability lookups by the identity it produced.
  const header = inspectGbaHeader(session.image)
  const profileMatch = matchRomProfile(header)
  const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined

  if (!tableProfile) {
    return {
      profileId: profileMatch.id,
      extentOverrideId: null,
      definition: undefined,
      speciesDetails: undefined,
      cryDetails: undefined,
      songDetails: undefined,
      speciesEntityCount: undefined,
      itemDetails: undefined,
      trainerDetails: undefined,
      typeGraphics: undefined,
      reason: profileMatch.id
        ? `No table profile is registered for ${profileMatch.id}`
        : profileMatch.reasons[0]
    }
  }

  const identityId = tableProfile.identity.id

  // Rewrite every anchored offset to where this ROM actually keeps that table,
  // once, before anything downstream reads a byte. Readers stay unaware that a
  // hack may have relocated their data.
  const anchoredProfile = tableProfile.anchors
    ? resolveAnchoredOffsets(session.image, tableProfile, tableProfile.anchors).value
    : tableProfile
  const extentResolution = applyConfiguredTableExtents(session.image, anchoredProfile)
  const resolvedProfile = extentResolution.value

  const definition = Object.hasOwn(resolvedProfile.tables, editorId)
    ? resolvedProfile.tables[editorId]
    : undefined
  return {
    profileId: identityId,
    extentOverrideId: extentResolution.applied?.id ?? null,
    definition,
    speciesDetails:
      definition && resolvedProfile.speciesDetails?.editorIds.includes(editorId)
        ? resolvedProfile.speciesDetails
        : undefined,
    cryDetails: definition ? resolvedProfile.cryDetails : undefined,
    songDetails: resolvedProfile.songDetails,
    speciesEntityCount: resolvedProfile.tables.species?.entityCount,
    itemDetails: definition?.editorId === 'items' ? resolvedProfile.itemDetails : undefined,
    trainerDetails:
      definition?.editorId === 'trainers' ? resolvedProfile.trainerDetails : undefined,
    typeGraphics: definition ? resolvedProfile.typeGraphics : undefined,
    reason: definition
      ? ''
      : `Profile ${identityId} does not define the ${editorId} entity table yet`
  }
}

/**
 * The whole profile after the two rewrites `resolveTableDefinition` applies —
 * anchors, then the configured extent overrides — for callers that need more
 * than one editor's slice of it. Stopping after anchors leaves every count in
 * the profile at its vanilla value on an expansion hack.
 */
function resolveWholeTableProfile(
  image: RomDocumentSession['image'],
  tableProfile: TableProfileDefinition
): TableProfileDefinition {
  const anchored = tableProfile.anchors
    ? resolveAnchoredOffsets(image, tableProfile, tableProfile.anchors).value
    : tableProfile
  return applyConfiguredTableExtents(image, anchored).value
}

/** `gLevelUpLearnsets`, anchor-resolved for the open ROM. */
function resolveLearnsetTable(session: RomDocumentSession): LearnsetTable {
  const { speciesDetails, speciesEntityCount, reason } = resolveTableDefinition(session, 'species')
  if (!speciesDetails || speciesEntityCount === undefined) {
    throw new Error(reason || 'This ROM profile does not describe level-up learnsets.')
  }
  return {
    pointersOffset: speciesDetails.levelUpMovePointersOffset,
    speciesCount: speciesEntityCount
  }
}

/** `gEvolutionTable`, anchor-resolved for the open ROM, plus its method labels. */
function resolveEvolutionTable(session: RomDocumentSession): {
  readonly table: EvolutionTable
  readonly methodLabels: readonly string[]
} {
  const { speciesDetails, speciesEntityCount, reason } = resolveTableDefinition(session, 'species')
  if (!speciesDetails || speciesEntityCount === undefined) {
    throw new Error(reason || 'This ROM profile does not describe evolutions.')
  }
  return {
    table: {
      romOffset: speciesDetails.evolutions.romOffset,
      speciesStride: speciesDetails.evolutions.speciesStride,
      slotStride: speciesDetails.evolutions.slotStride,
      slotCount: speciesDetails.evolutions.slotCount,
      speciesCount: speciesEntityCount
    },
    methodLabels: speciesDetails.valueLabels.evolutionMethods
  }
}

/**
 * Renders one song for the renderer to play.
 *
 * Unavailable is a normal answer, not an error: dummy table slots and songs a
 * hack has emptied both land here, and the map workspace says so rather than
 * failing.
 */
/**
 * A short human name for a resolved voice.
 *
 * Samples have no names in the ROM, so the offset is the only honest identity
 * — and it is genuinely useful, because two drums differing only by offset is
 * exactly what tells you a transposition changed the instrument.
 */
function describeInstrument(voice: ResolvedVoice): string {
  if (voice.kind === 'directSound') {
    return voice.sampleOffset === null
      ? 'sample (unreadable)'
      : `sample 0x${voice.sampleOffset.toString(16)}`
  }
  if (voice.kind === 'unsupported') return 'unsupported voice'
  return voice.kind
}

function readSongAudioForSession(
  session: RomDocumentSession,
  songId: number,
  seconds?: number,
  interpolation?: 'linear' | 'hardware'
): SongAudioResult {
  const unavailable = (reason: string): SongAudioResult =>
    songAudioSchema.parse({
      status: 'unavailable',
      reason,
      songId,
      symbol: '',
      label: '',
      trackCount: 0,
      notes: 0,
      notesRendered: 0,
      notesSkipped: 0,
      beatsPerMinute: 0,
      durationSeconds: 0,
      loopSeconds: 0,
      truncated: false,
      wavBase64: ''
    })

  const resolved = resolveTableDefinition(session, 'species')
  const details = resolved.songDetails
  if (!details) return unavailable('This ROM has no song profile yet')

  // Through the per-song image, so the rendered fallback hears the same edits
  // the live synth does rather than the version on the cartridge.
  const audio = readSongAudio(session.imageForSong(songId), details, songId, seconds, interpolation)
  if (!audio) return unavailable(`Song ${songId} has no playable data in this ROM`)

  return songAudioSchema.parse({ status: 'ready', reason: '', ...audio })
}

/**
 * The instruments a song actually selects.
 *
 * Only the voices its tracks use, not all 128 slots: a voicegroup is mostly
 * placeholder padding, and the palette is what a composer wants to see.
 */
function readSongVoicesForSession(session: RomDocumentSession, songId: number): SongVoicesResult {
  const unavailable = (reason: string): SongVoicesResult =>
    songVoicesSchema.parse({ status: 'unavailable', reason, songId, voicegroup: '', voices: [] })

  const details = resolveTableDefinition(session, 'species').songDetails
  if (!details) return unavailable('This ROM has no song profile yet')

  const song = readSong(session.image, details.tableOffset, songId)
  if (!song.header || song.headerOffset === null) return unavailable('That slot holds no song')

  const sequenced = sequenceSong(session.image, song.headerOffset)
  const canonical = sequenced.canonicalTicks
  const used = new Set<number>(
    sequenced.notes
      .filter((note) => canonical === null || note.startTick < canonical)
      .map((note) => note.voice)
  )

  const voicegroupOffset = new GbaAddressSpace(session.image.size).tryToOffset(
    song.header.voicegroup
  )
  if (voicegroupOffset === null) return unavailable('This song points at no readable voicegroup')

  return songVoicesSchema.parse({
    status: 'ready',
    reason: '',
    songId,
    voicegroup: `0x${voicegroupOffset.toString(16)}`,
    voices: [...used]
      .sort((left, right) => left - right)
      .map((voice) => readVoice(session.image, voicegroupOffset, voice))
  })
}

function readVoicePreviewForSession(
  session: RomDocumentSession,
  songId: number,
  voice: number
): VoicePreviewResult {
  const unavailable = (reason: string): VoicePreviewResult =>
    voicePreviewSchema.parse({ status: 'unavailable', reason, wavBase64: '' })

  const details = resolveTableDefinition(session, 'species').songDetails
  if (!details) return unavailable('This ROM has no song profile yet')

  const song = readSong(session.image, details.tableOffset, songId)
  if (!song.header) return unavailable('That slot holds no song')

  const preview = readVoicePreview(session.image, song.header.voicegroup, voice)
  if (!preview) return unavailable('That voice does not produce audio')

  return voicePreviewSchema.parse({ status: 'ready', reason: '', wavBase64: preview.wavBase64 })
}

function createRomSummary(session: RomDocumentSession): RomSummary {
  const header = inspectGbaHeader(session.image)
  return romSummarySchema.parse({
    sessionId: session.id,
    fileName: basename(session.filePath),
    fileSize: session.image.size,
    ...header,
    profile: matchRomProfile(header)
  })
}

function createRomInspection(session: RomDocumentSession): RomInspection {
  const image = session.image
  const header = inspectGbaHeader(image)
  const integrity = inspectGbaHeaderIntegrity(image)

  return romInspectionSchema.parse({
    sessionId: session.id,
    header: {
      fields: [
        createHeaderField(
          image,
          'game-title',
          'Game title',
          GBA_HEADER_OFFSETS.title,
          12,
          header.gameTitle
        ),
        createHeaderField(
          image,
          'game-code',
          'Game code',
          GBA_HEADER_OFFSETS.gameCode,
          4,
          header.gameCode
        ),
        createHeaderField(
          image,
          'maker-code',
          'Maker code',
          GBA_HEADER_OFFSETS.makerCode,
          2,
          header.makerCode
        ),
        createHeaderField(
          image,
          'fixed-value',
          'Fixed value',
          GBA_HEADER_OFFSETS.fixedValue,
          1,
          formatByte(image.readU8(GBA_HEADER_OFFSETS.fixedValue))
        ),
        createHeaderField(
          image,
          'main-unit-code',
          'Main unit code',
          GBA_HEADER_OFFSETS.mainUnitCode,
          1,
          formatByte(image.readU8(GBA_HEADER_OFFSETS.mainUnitCode))
        ),
        createHeaderField(
          image,
          'device-type',
          'Device type',
          GBA_HEADER_OFFSETS.deviceType,
          1,
          formatByte(image.readU8(GBA_HEADER_OFFSETS.deviceType))
        ),
        createHeaderField(
          image,
          'revision',
          'Revision',
          GBA_HEADER_OFFSETS.revision,
          1,
          String(header.revision)
        ),
        createHeaderField(
          image,
          'header-checksum',
          'Header checksum',
          GBA_HEADER_OFFSETS.checksum,
          1,
          formatByte(integrity.checksum.stored)
        )
      ],
      rows: createHexRows(
        image.readBytes(
          GBA_HEADER_OFFSETS.title,
          GBA_HEADER_OFFSETS.inspectionEnd - GBA_HEADER_OFFSETS.title
        ),
        GBA_HEADER_OFFSETS.title
      ),
      checksum: integrity.checksum,
      fixedValue: integrity.fixedValue
    }
  })
}

function createHeaderField(
  sessionImage: RomDocumentSession['image'],
  key:
    | 'game-title'
    | 'game-code'
    | 'maker-code'
    | 'fixed-value'
    | 'main-unit-code'
    | 'device-type'
    | 'revision'
    | 'header-checksum',
  label: string,
  offset: number,
  length: number,
  value: string
): object {
  return {
    key,
    label,
    offset,
    length,
    value: value || '—',
    hex: formatHex(sessionImage.readBytes(offset, length))
  }
}

function createHexRows(bytes: Uint8Array, startOffset: number): object[] {
  const rows: object[] = []
  for (let index = 0; index < bytes.byteLength; index += 16) {
    const row = bytes.slice(index, index + 16)
    rows.push({
      offset: startOffset + index,
      hex: formatHex(row),
      ascii: [...row]
        .map((value) => (value >= 0x20 && value <= 0x7e ? String.fromCharCode(value) : '.'))
        .join('')
    })
  }
  return rows
}

function createChangeSetPreview(
  changeSet: ChangeSet,
  canApply: boolean,
  blockedReason: string | null
): ChangeSetPreview {
  return changeSetPreviewSchema.parse({
    id: changeSet.id,
    title: changeSet.title,
    changedByteCount: changeSet.changedByteCount,
    canApply,
    blockedReason: canApply ? null : blockedReason,
    patches: changeSet.patches.map((patch) => ({
      offset: patch.offset,
      length: patch.after.byteLength,
      beforeHex: formatHex(patch.before),
      afterHex: formatHex(patch.after),
      reason: patch.reason
    }))
  })
}

function requireDocumentSession(sessionId: string): RomDocumentSession {
  const session = getDocumentSession(sessionId)
  if (!session) {
    // The common way to get here is not an expired session: it is a project
    // session handed to a channel that reads ROM tables. Say that, because
    // "expired" sends a person looking for a bug that is not there.
    if (getExpansionSession(sessionId)) {
      throw new Error(
        'This reads the ROM. The open document is a pokeemerald-expansion project, which has no ROM tables to read.'
      )
    }
    throw new Error('The ROM session has expired or does not exist')
  }
  return session
}

function formatHex(bytes: Uint8Array): string {
  return [...bytes].map(formatByte).join(' ')
}

function formatByte(value: number): string {
  return value.toString(16).toUpperCase().padStart(2, '0')
}

function editorValuesEqual(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => value === right[index])
  }
  return left === right
}

function assertTrustedRenderer(event: IpcMainInvokeEvent): void {
  if (!event.senderFrame) {
    throw new Error('Rejected IPC request without a sender frame')
  }

  const expectedUrl =
    is.dev && process.env['ELECTRON_RENDERER_URL']
      ? process.env['ELECTRON_RENDERER_URL']
      : pathToFileURL(`${__dirname}/../renderer/index.html`).toString()

  const sender = new URL(event.senderFrame.url)
  const expected = new URL(expectedUrl)
  const isExpectedDocument =
    sender.origin === expected.origin &&
    sender.pathname.replace(/\/$/u, '') === expected.pathname.replace(/\/$/u, '')

  if (!isExpectedDocument) {
    throw new Error('Rejected IPC request from an untrusted renderer')
  }
}

/**
 * The map profile for a session, or an error naming why there is none.
 *
 * Five editors landed at once that all need it, and each was about to repeat
 * the same four lines with a slightly different message.
 */
function requireMapProfileFor(session: RomDocumentSession): MapProfileDefinition {
  const match = matchRomProfile(inspectGbaHeader(session.image))
  const profile = match.id ? MAP_PROFILE_REGISTRY.get(match.id) : undefined
  if (!profile) {
    throw new Error(match.reasons.at(-1) ?? 'No map profile is registered for this ROM')
  }
  return profile
}

function requireTableProfileFor(session: RomDocumentSession): TableProfileDefinition {
  const match = matchRomProfile(inspectGbaHeader(session.image))
  const profile = match.id ? TABLE_PROFILE_REGISTRY.get(match.id) : undefined
  if (!profile) {
    throw new Error(match.reasons.at(-1) ?? 'No table profile is registered for this ROM')
  }
  return profile
}

/**
 * A preview that stages nothing.
 *
 * A refusal still has to reach the renderer through the shape every other edit
 * uses, so the panel renders one code path rather than two.
 */
function emptyChangeSetPreview(title: string, reason: string): ChangeSetPreview {
  return changeSetPreviewSchema.parse({
    id: crypto.randomUUID(),
    title,
    changedByteCount: 0,
    canApply: false,
    blockedReason: reason,
    patches: []
  })
}

/** Item ids to the names the ROM holds, for a shop that should read as stock. */
function createItemNameResolver(session: RomDocumentSession): (id: number) => string {
  try {
    const resolved = resolveTableDefinition(session, 'items')
    const definition = resolved.definition
    if (!definition) return (id) => `#${id}`

    const reader = new RomTableReader(session.image, definition)
    const cache = new Map<number, string>()

    return (id) => {
      const cached = cache.get(id)
      if (cached !== undefined) return cached
      let name = `#${id}`
      if (id >= 0 && id < definition.entityCount) {
        try {
          const label = reader.readEntity(id).values[definition.labelField]
          if (typeof label === 'string' && label.length > 0) name = label
        } catch {
          // A row that will not decode is a name this panel simply lacks.
        }
      }
      cache.set(id, name)
      return name
    }
  } catch {
    return (id) => `#${id}`
  }
}

/**
 * The opening's compiled values, with the map the two halves of the starting
 * warp actually name.
 *
 * A group and a number are two fields and one place; showing "25" and "40"
 * without saying "INSIDE OF TRUCK" leaves the user to look it up.
 */
function describeCodeValues(session: RomDocumentSession): readonly CodeValueSummary[] {
  const values = readCodeValues(session.image)
  const startingMapKinds = new Set(['map-group', 'map-number', 'spawn-x', 'spawn-y'])

  let mapName = ''
  try {
    const profile = requireMapProfileFor(session)
    const groupEntry = values.find((entry) => entry.kind === 'map-group')
    const numberEntry = values.find((entry) => entry.kind === 'map-number')
    // A blocked reading carries no value, so there is no map to name — naming
    // one from unverified bytes is how this panel once claimed the wrong city.
    if (groupEntry?.blockedReason === null && numberEntry?.blockedReason === null) {
      mapName =
        summarizeMaps(session.image, profile).maps.find(
          (map) => map.key.group === groupEntry.value && map.key.number === numberEntry.value
        )?.regionName ?? `This ROM has no map ${groupEntry.value}.${numberEntry.value}`
    }
  } catch {
    // No map profile: the numbers still edit, they just go unnamed.
  }

  return values.map((entry) => ({
    ...entry,
    context: startingMapKinds.has(entry.kind) && entry.blockedReason === null ? mapName : ''
  }))
}

/** Move ids to names, for a machine list that reads as moves. */
function createMoveNameResolver(session: RomDocumentSession): (id: number) => string {
  try {
    const resolved = resolveTableDefinition(session, 'moves')
    const definition = resolved.definition
    if (!definition) return (id) => `#${id}`

    const reader = new RomTableReader(session.image, definition)
    const cache = new Map<number, string>()
    return (id) => {
      const cached = cache.get(id)
      if (cached !== undefined) return cached
      let name = `#${id}`
      if (id >= 0 && id < definition.entityCount) {
        try {
          const label = reader.readEntity(id).values[definition.labelField]
          if (typeof label === 'string' && label.length > 0) name = label
        } catch {
          // A row that will not decode is a name this panel simply lacks.
        }
      }
      cache.set(id, name)
      return name
    }
  } catch {
    return (id) => `#${id}`
  }
}

const moveCatalogs = new WeakMap<object, ReadonlyArray<{ id: number; name: string }>>()

function moveCatalogFor(session: RomDocumentSession): ReadonlyArray<{ id: number; name: string }> {
  const image = session.image
  const cached = moveCatalogs.get(image)
  if (cached !== undefined) return cached

  const name = createMoveNameResolver(session)
  const entries: Array<{ id: number; name: string }> = []
  try {
    const definition = resolveTableDefinition(session, 'moves').definition
    for (let id = 1; id < (definition?.entityCount ?? 0); id += 1) {
      const label = name(id)
      if (!label.startsWith('#')) entries.push({ id, name: label })
    }
  } catch {
    // No move profile: the panel falls back to raw ids, which still work.
  }
  moveCatalogs.set(image, entries)
  return entries
}

/**
 * Party icons by species, reusing Sprite Studio's own list.
 *
 * One call covers every species, which is what an egg-move list of 165 of them
 * needs — a render per row would be 165 LZ77 decompresses.
 */
const speciesIcons = new WeakMap<object, ReadonlyMap<number, string>>()

function speciesIconsFor(session: RomDocumentSession): ReadonlyMap<number, string> {
  const image = session.image
  const cached = speciesIcons.get(image)
  if (cached !== undefined) return cached

  const icons = new Map<number, string>()
  try {
    for (const asset of listSpriteAssets(
      session.image,
      spriteStudioTablesFor(session),
      'species-icon'
    )) {
      icons.set(asset.id, asset.image)
    }
  } catch {
    // No icon table: the list still reads, just without pictures.
  }
  speciesIcons.set(image, icons)
  return icons
}

/**
 * Typeahead pictures for Script Creator's name completions, keyed by the
 * same typeable identifiers the name tables resolve — item icons from the
 * catalog, species party icons from Sprite Studio's list, and trainer
 * portraits joined through each named trainer's own `spriteId` field. Built
 * once per image, like every other picture cache here; any domain that
 * fails to read just contributes no pictures, never an error.
 */
const scriptNameSprites = new WeakMap<object, ScriptNameSprites>()

function scriptNameSpritesFor(session: RomDocumentSession): ScriptNameSprites {
  const image = session.image
  const cached = scriptNameSprites.get(image)
  if (cached !== undefined) return cached

  const profileMatch = matchRomProfile(inspectGbaHeader(session.image))
  const tableProfile = profileMatch.id ? TABLE_PROFILE_REGISTRY.get(profileMatch.id) : undefined
  const entities = entityIdentifiersFor(session, tableProfile ?? null)

  const items: Record<string, string> = {}
  const iconByItemId = new Map(itemCatalogFor(session).map((entry) => [entry.id, entry.icon]))
  for (const [id, name] of entities.items.byId) {
    const icon = iconByItemId.get(id)
    if (icon !== undefined && icon.length > 0) items[name] = icon
  }

  const species: Record<string, string> = {}
  const speciesIconsById = speciesIconsFor(session)
  for (const [id, name] of entities.species.byId) {
    const icon = speciesIconsById.get(id)
    if (icon !== undefined && icon.length > 0) species[name] = icon
  }

  const trainers: Record<string, string> = {}
  try {
    const resolved = resolveTableDefinition(session, 'trainers')
    const portraits = resolved.trainerDetails?.portraits ?? null
    if (resolved.definition !== undefined && portraits !== null) {
      const reader = new RomTableReader(session.image, resolved.definition)
      const byPicId = new Map<number, string>()
      for (const [id, name] of entities.trainers.byId) {
        try {
          const picId = reader.readEntity(id).values['spriteId']
          if (typeof picId !== 'number') continue
          let portrait = byPicId.get(picId)
          if (portrait === undefined) {
            portrait = renderTrainerPortrait(session.image, portraits, picId) ?? ''
            byPicId.set(picId, portrait)
          }
          if (portrait.length > 0) trainers[name] = portrait
        } catch {
          // One unreadable trainer record costs its picture, not the list.
        }
      }
    }
  } catch {
    // No trainer profile: names complete without portraits.
  }

  const sprites: ScriptNameSprites = { items, species, trainers }
  scriptNameSprites.set(image, sprites)
  return sprites
}

/**
 * Every item the ROM defines, id and name.
 *
 * The shop panel needs to name an id the user has only just typed, which a
 * per-shop name list cannot do. Small enough to send whole — a clean Emerald
 * has a few hundred — and built once per image for the same reason.
 */
const itemCatalogs = new WeakMap<
  object,
  ReadonlyArray<{ id: number; name: string; icon: string }>
>()

function itemCatalogFor(
  session: RomDocumentSession
): ReadonlyArray<{ id: number; name: string; icon: string }> {
  const image = session.image
  const cached = itemCatalogs.get(image)
  if (cached !== undefined) return cached

  const name = createItemNameResolver(session)
  const entries: Array<{ id: number; name: string; icon: string }> = []
  try {
    const resolved = resolveTableDefinition(session, 'items')
    const definition = resolved.definition
    const details = resolved.itemDetails
    for (let id = 1; id < (definition?.entityCount ?? 0); id += 1) {
      const label = name(id)
      // A row whose name will not decode is not something to offer as stock.
      if (label.startsWith('#')) continue
      // The same renderer the trainer party editor decorates held items with;
      // it never throws, so a broken icon costs the picture, not the row.
      entries.push({
        id,
        name: label,
        icon: details ? renderItemIcon(session.image, details, id) : ''
      })
    }
  } catch {
    // No item profile: the panel falls back to raw ids, which still work.
  }

  itemCatalogs.set(image, entries)
  return entries
}

/**
 * The ROM-wide string index, built once per image.
 *
 * Two passes over sixteen megabytes. Same lifetime contract as
 * `textEditContextFor`: keyed on the image, so it is thrown away the moment an
 * edit is applied and rebuilt lazily on the next search.
 */
const textIndexes = new WeakMap<object, TextIndex>()

function textIndexFor(session: RomDocumentSession): TextIndex {
  const image = session.image
  const cached = textIndexes.get(image)
  if (cached !== undefined) return cached

  const index = buildTextIndex(image, { pointerScan: RomPointerScan.of(image) })
  textIndexes.set(image, index)
  return index
}
