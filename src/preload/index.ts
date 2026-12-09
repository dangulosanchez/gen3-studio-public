import { projectBuildBridge } from './project-build'
import { contextBridge, ipcRenderer } from 'electron'

/**
 * `ipcRenderer.invoke`, minus Electron's framing of a rejection.
 *
 * A handler that throws `new Error('The ROM session has expired')` arrives in
 * the renderer as `Error invoking remote method 'studio:read-shops': Error: The
 * ROM session has expired`, and every panel that shows `cause.message` put
 * that on screen — the channel name, twice-prefixed, in a red box. The
 * handler's own words are what a person can act on.
 */
function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  return (ipcRenderer.invoke(channel, ...args) as Promise<T>).catch((cause: unknown) => {
    if (cause instanceof Error) {
      const framed = /^Error invoking remote method '[^']+': (?:Error: )?/.exec(cause.message)
      if (framed) throw new Error(cause.message.slice(framed[0].length))
    }
    throw cause
  })
}
import type {
  FlyDestinationEditPreview,
  FlyDestinationEditRequest,
  FlyDestinationSummary,
  NewGameView,
  ProjectScriptEntry,
  RomTextEditPreview,
  RomTextEditRequest,
  RomTextSearchRequest,
  RomTextSearchResult,
  BerryEditRequest,
  ItemRollEditRequest,
  ItemSourcesView,
  RoamerSetEditRequest,
  CodeRestoreRequest,
  CodeValueEditRequest,
  FlavourTablesView,
  NatureEditRequest,
  OpenEditorWindowRequest,
  PlayFromHereRequest,
  PlayFromHereResult,
  BuildingCatalogue,
  BuildingPlaceRequest,
  BuildingPlacePreview,
  EggMoveEditRequest,
  LearnTablesView,
  MachineMoveEditRequest,
  TrainerClassEditRequest,
  ShopEditPreview,
  ShopEditRequest,
  ShopList,
  StarterEditRequest,
  SymbolCensusView,
  AppInfo,
  ChangeSetPreview,
  ConnectionPairPreview,
  ObjectSpritePayload,
  ConnectionRemovePreview,
  WarpRemovePreview,
  RegionSectionRenamePreview,
  MapPrefab,
  HealLocationSummary,
  PermissionAuditView,
  HealLocationEditPreview,
  AllocationFloorView,
  AuthoredRecipeList,
  BgEventKindChoice,
  ConnectionOffsetPreview,
  BgEventKindPreview,
  MapCreatePreview,
  MapRemovalReportPayload,
  MapRemovePreview,
  MapGroupList,
  AuthoredRecipePreview,
  EventRecipeList,
  EventRecipePreview,
  LayoutDetachPreview,
  MapTilesetChangePreview,
  TilesetCatalogResult,
  CloseGuardState,
  CutsceneExportFileResult,
  CutsceneExportRequest,
  CutsceneInstallRequest,
  CutsceneOpenResult,
  CutsceneScriptPreview,
  EditorAvailability,
  EditorEntityResult,
  EntityPageResult,
  MapExportFileResult,
  MapList,
  MapProblemsReport,
  MapRender,
  MapThumbnail,
  OverworldAtlas,
  OverworldCharacterCreateRequest,
  OverworldCharacterExportFileResult,
  OverworldCharacterExportRequest,
  OverworldCharacterRecipeOpenResult,
  OverworldFrameGrowthRequest,
  OverworldSpriteEditRequest,
  RegionMapPayload,
  SpriteAssetDetail,
  SpriteAssetEditRequest,
  SpriteAssetEditResult,
  SpriteAssetExportFileResult,
  SpriteAssetExportRequest,
  SpriteAssetList,
  TilesetCapacity,
  MapTileSense,
  MapRoughJoins,
  PaintSolverMaps,
  MapReachReport,
  MapHeights,
  MapHeightsGesture,
  MapHeightsGestureRequest,
  MapHeightsRequest,
  MapHeightsSettleRequest,
  RegionMapImportResult,
  RegionMapRomImportResult,
  RegionMapExportFileResult,
  TilesetEditResult,
  RomInspection,
  SavedRom,
  HistoryState,
  ProjectSummary,
  MapImportPlanView,
  MapImportResult,
  MigrationSource,
  ProjectCheckView,
  ProjectDataTablesView,
  ProjectEncountersView,
  ProjectDataFieldInspection,
  ProjectHealLocationEditRequest,
  EngineConfigEditRequest,
  DynamicWeatherPoolsEdit,
  MapWeatherView,
  ProjectTrainerClassEditRequest,
  ProjectTrainerClassesView,
  ProjectNewGameEditRequest,
  ProjectNewGameView,
  ProjectSpeciesGraphicsEditRequest,
  ProjectSpeciesGraphicsRequest,
  ProjectSpeciesGraphicsView,
  ProjectSpeciesSheetData,
  ProjectTrainerImportPlan,
  ProjectTrainerImportReport,
  ProjectTrainerImportRequest,
  ProjectEncounterImportPlan,
  ProjectEncounterImportReport,
  ProjectEncounterImportRequest,
  ProjectRegionArtEditRequest,
  ProjectRegionArtView,
  ProjectPlaceOnRegionMapRequest,
  ProjectRegionLayoutView,
  ProjectFlyableRequirements,
  ProjectMakeFlyablePreview,
  ProjectMakeFlyableRequest,
  ProjectSpriteEditRequest,
  ProjectSpriteReadRequest,
  ProjectSpriteSheetData,
  ProjectSpriteSheetsView,
  ProjectFlyDestinationEditRequest,
  ProjectFlyDestinationsView,
  ProjectTextEditRequest,
  ProjectTextSearchRequest,
  ProjectTextSearchResult,
  ProjectHealLocationsView,
  EngineConfigView,
  ProjectMapScriptsView,
  ProjectEventMessageEdit,
  ProjectScriptView,
  SearchEverythingRequest,
  ProjectGitView,
  ProjectGitCommitRequest,
  ProjectGitCommitResult,
  SearchEverythingResult,
  ProjectScriptViewRequest,
  ProjectEventMessagesRequest,
  ProjectEventMessagesView,
  ProjectTextEncodeRequest,
  ProjectTextEncoding,
  ProjectScriptAssignRequest,
  ProjectScriptAssignView,
  ProjectScriptCheckRequest,
  ProjectScriptCheckView,
  ProjectScriptConvertRequest,
  ProjectScriptImportRequest,
  ProjectScriptImportView,
  ProjectScriptWriteRequest,
  ProjectScriptVocabularyView,
  ProjectTextMetricsView,
  ProjectFontView,
  ProjectScriptSearchRequest,
  ProjectScriptSearchView,
  ProjectScriptUsesRequest,
  ProjectScriptUsesView,
  ProjectScriptsIndexView,
  ProjectDataTableEditRequest,
  ProjectEncounterEditRequest,
  ProjectTrainerEditPreview,
  ProjectTrainerEditRequest,
  ProjectNormalizeView,
  ProjectTrainersView,
  RomSummary,
  SongAudioResult,
  SongBundleResult,
  SongVoiceCutsResult,
  VoiceCutFixesResult,
  MidiImportResult,
  ExportedFileResult,
  ImportToSongResult,
  BlankSongRequest,
  ProjectMidiImportRequest,
  ScratchSongCommitRequest,
  SongEditPlanResult,
  VoicePaletteResult,
  SongNoteContextResult,
  SongLevelsResult,
  SongTimelineResult,
  SongVoicesResult,
  ScriptView,
  ScriptNameTables,
  ScriptNameSprites,
  ScriptBlockCommandsView,
  ScriptBlockRecompilePreview,
  ScriptCreatePreview,
  DialogueCreatePreview,
  ScriptPointerRetargetPreview,
  StoryDocumentResult,
  StoryExportFileResult,
  StoryReferenceResult,
  TrainerAssetRequest,
  TrainerAssetsResult,
  CollisionProposalRequest,
  CollisionProposalView,
  ScriptTrainerReference,
  ScriptTrainersRequest,
  TrainerCreateAndInstallRequest,
  TrainerCreationOptions,
  TrainerEventLogicInstallRequest,
  TrainerFieldChoicesResult,
  SpeciesRosterEntry,
  TrainerPartyEditRequest,
  TitleScreenEditRequest,
  TitleScreenEditResult,
  TitleScreenPayload,
  BattleBackgroundsPayload,
  TitleSceneExportFileResult,
  TitleSceneExportRequest,
  TitleAssetExportFileResult,
  TitleAssetExportRequest,
  LearnsetEditRequest,
  LearnsetEntriesResult,
  PreviewLearnsetDetachRequest,
  EvolutionEntriesResult,
  EvolutionEditRequest,
  SpeciesFormsResult,
  SpeciesFormsEditRequest,
  PokedexDescriptionEditRequest,
  ItemDescriptionEditRequest,
  VoicePreviewResult,
  StudioApi
} from '@gen3/contracts'
import { IPC_CHANNELS } from '@gen3/ipc-channels'

const studioApi: StudioApi = {
  ...projectBuildBridge,
  getAppInfo: () => invoke(IPC_CHANNELS.getAppInfo) as Promise<AppInfo>,
  openRom: (filePath?: string) =>
    invoke(IPC_CHANNELS.openRom, { filePath }) as Promise<RomSummary | null>,
  openProject: (rootPath?: string) =>
    invoke(IPC_CHANNELS.openProject, { rootPath }) as Promise<ProjectSummary | null>,
  openMigrationSource: (sessionId, romPath) =>
    invoke(IPC_CHANNELS.openMigrationSource, {
      sessionId,
      romPath
    }) as Promise<MigrationSource | null>,
  planProjectMapImport: (sessionId, romPath, group, number) =>
    invoke(IPC_CHANNELS.planProjectMapImport, {
      sessionId,
      romPath,
      group,
      number
    }) as Promise<MapImportPlanView>,
  commitProjectMapImport: (sessionId, romPath, group, number, overwrite) =>
    invoke(IPC_CHANNELS.commitProjectMapImport, {
      sessionId,
      romPath,
      group,
      number,
      overwrite
    }) as Promise<MapImportResult>,
  checkProject: (sessionId) =>
    invoke(IPC_CHANNELS.checkProject, { sessionId }) as Promise<ProjectCheckView>,
  normalizeProjectMaps: (sessionId, apply) =>
    invoke(IPC_CHANNELS.normalizeProjectMaps, {
      sessionId,
      apply
    }) as Promise<ProjectNormalizeView>,
  readProjectScriptsIndex: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectScriptsIndex, {
      sessionId
    }) as Promise<ProjectScriptsIndexView>,
  readProjectMapScripts: (sessionId, map) =>
    invoke(IPC_CHANNELS.readProjectMapScripts, {
      sessionId,
      map
    }) as Promise<ProjectMapScriptsView>,
  readProjectGit: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectGit, { sessionId }) as Promise<ProjectGitView>,
  commitProjectChanges: (request: ProjectGitCommitRequest) =>
    invoke(IPC_CHANNELS.commitProjectChanges, request) as Promise<ProjectGitCommitResult>,
  searchEverything: (request: SearchEverythingRequest) =>
    invoke(IPC_CHANNELS.searchEverything, request) as Promise<SearchEverythingResult>,
  readProjectScriptView: (request: ProjectScriptViewRequest) =>
    invoke(IPC_CHANNELS.readProjectScriptView, request) as Promise<ProjectScriptView>,
  readProjectEventMessages: (request: ProjectEventMessagesRequest) =>
    invoke(IPC_CHANNELS.readProjectEventMessages, request) as Promise<ProjectEventMessagesView>,
  previewProjectEventMessage: (request: ProjectEventMessageEdit) =>
    invoke(IPC_CHANNELS.previewProjectEventMessage, request) as Promise<ChangeSetPreview>,
  encodeProjectText: (request: ProjectTextEncodeRequest) =>
    invoke(IPC_CHANNELS.encodeProjectText, request) as Promise<ProjectTextEncoding[]>,
  previewProjectScriptWrite: (request: ProjectScriptWriteRequest) =>
    invoke(IPC_CHANNELS.previewProjectScriptWrite, request) as Promise<ChangeSetPreview>,
  checkProjectScript: (request: ProjectScriptCheckRequest) =>
    invoke(IPC_CHANNELS.checkProjectScript, request) as Promise<ProjectScriptCheckView>,
  previewProjectScriptAssign: (request: ProjectScriptAssignRequest) =>
    invoke(IPC_CHANNELS.previewProjectScriptAssign, request) as Promise<ProjectScriptAssignView>,
  readProjectScriptVocabulary: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectScriptVocabulary, {
      sessionId
    }) as Promise<ProjectScriptVocabularyView>,
  readProjectTextMetrics: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectTextMetrics, { sessionId }) as Promise<ProjectTextMetricsView>,
  readProjectScriptLabelNames: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectScriptLabelNames, { sessionId }) as Promise<string[]>,
  findProjectScriptUses: (request: ProjectScriptUsesRequest) =>
    invoke(IPC_CHANNELS.findProjectScriptUses, request) as Promise<ProjectScriptUsesView>,
  searchProjectScripts: (request: ProjectScriptSearchRequest) =>
    invoke(IPC_CHANNELS.searchProjectScripts, request) as Promise<ProjectScriptSearchView>,
  readProjectFont: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectFont, { sessionId }) as Promise<ProjectFontView | null>,
  previewProjectScriptConvert: (request: ProjectScriptConvertRequest) =>
    invoke(IPC_CHANNELS.previewProjectScriptConvert, request) as Promise<ChangeSetPreview>,
  planProjectScriptImport: (request: ProjectScriptImportRequest) =>
    invoke(IPC_CHANNELS.planProjectScriptImport, request) as Promise<ProjectScriptImportView>,
  readProjectHealLocations: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectHealLocations, {
      sessionId
    }) as Promise<ProjectHealLocationsView>,
  previewProjectHealLocationEdit: (request: ProjectHealLocationEditRequest) =>
    invoke(IPC_CHANNELS.previewProjectHealLocationEdit, request) as Promise<ChangeSetPreview>,
  readEngineConfig: (sessionId) =>
    invoke(IPC_CHANNELS.readEngineConfig, { sessionId }) as Promise<EngineConfigView>,
  previewEngineConfigEdit: (request: EngineConfigEditRequest) =>
    invoke(IPC_CHANNELS.previewEngineConfigEdit, request) as Promise<ChangeSetPreview>,
  readMapWeather: (sessionId) =>
    invoke(IPC_CHANNELS.readMapWeather, { sessionId }) as Promise<MapWeatherView>,
  previewDynamicWeatherPoolsEdit: (request: DynamicWeatherPoolsEdit) =>
    invoke(IPC_CHANNELS.previewDynamicWeatherPoolsEdit, request) as Promise<ChangeSetPreview>,
  readProjectTrainerClasses: (sessionId, countUsage) =>
    invoke(IPC_CHANNELS.readProjectTrainerClasses, {
      sessionId,
      countUsage
    }) as Promise<ProjectTrainerClassesView>,
  previewProjectTrainerClassEdit: (request: ProjectTrainerClassEditRequest) =>
    invoke(IPC_CHANNELS.previewProjectTrainerClassEdit, request) as Promise<ChangeSetPreview>,
  readProjectNewGame: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectNewGame, {
      sessionId
    }) as Promise<ProjectNewGameView>,
  previewProjectNewGameEdit: (request: ProjectNewGameEditRequest) =>
    invoke(IPC_CHANNELS.previewProjectNewGameEdit, request) as Promise<ChangeSetPreview>,
  readProjectSpeciesGraphics: (request: ProjectSpeciesGraphicsRequest) =>
    invoke(IPC_CHANNELS.readProjectSpeciesGraphics, request) as Promise<ProjectSpeciesGraphicsView>,
  readProjectSpeciesSheet: (request: ProjectSpeciesGraphicsRequest) =>
    invoke(IPC_CHANNELS.readProjectSpeciesSheet, request) as Promise<ProjectSpeciesSheetData>,
  previewProjectSpeciesGraphicsEdit: (request: ProjectSpeciesGraphicsEditRequest) =>
    invoke(IPC_CHANNELS.previewProjectSpeciesGraphicsEdit, request) as Promise<ChangeSetPreview>,
  planProjectTrainerImport: (request: ProjectTrainerImportRequest) =>
    invoke(IPC_CHANNELS.planProjectTrainerImport, request) as Promise<ProjectTrainerImportPlan>,
  commitProjectTrainerImport: (request: ProjectTrainerImportRequest) =>
    invoke(IPC_CHANNELS.commitProjectTrainerImport, request) as Promise<ProjectTrainerImportReport>,
  planProjectEncounterImport: (request: ProjectEncounterImportRequest) =>
    invoke(IPC_CHANNELS.planProjectEncounterImport, request) as Promise<ProjectEncounterImportPlan>,
  commitProjectEncounterImport: (request: ProjectEncounterImportRequest) =>
    invoke(
      IPC_CHANNELS.commitProjectEncounterImport,
      request
    ) as Promise<ProjectEncounterImportReport>,
  readProjectRegionArt: (sessionId, variant) =>
    invoke(IPC_CHANNELS.readProjectRegionArt, {
      sessionId,
      variant
    }) as Promise<ProjectRegionArtView>,
  previewProjectRegionArtEdit: (request: ProjectRegionArtEditRequest) =>
    invoke(IPC_CHANNELS.previewProjectRegionArtEdit, request) as Promise<ChangeSetPreview>,
  readProjectRegionLayout: (sessionId, variant) =>
    invoke(IPC_CHANNELS.readProjectRegionLayout, {
      sessionId,
      variant
    }) as Promise<ProjectRegionLayoutView>,
  previewProjectPlaceOnRegionMap: (request: ProjectPlaceOnRegionMapRequest) =>
    invoke(IPC_CHANNELS.previewProjectPlaceOnRegionMap, request) as Promise<ChangeSetPreview>,
  readProjectFlyableRequirements: (sessionId, mapSec) =>
    invoke(IPC_CHANNELS.readProjectFlyableRequirements, {
      sessionId,
      mapSec
    }) as Promise<ProjectFlyableRequirements>,
  previewProjectMakeFlyable: (request: ProjectMakeFlyableRequest) =>
    invoke(IPC_CHANNELS.previewProjectMakeFlyable, request) as Promise<ProjectMakeFlyablePreview>,
  describeProjectSpriteSheets: (request: ProjectSpriteReadRequest) =>
    invoke(IPC_CHANNELS.describeProjectSpriteSheets, request) as Promise<ProjectSpriteSheetsView>,
  readProjectSpriteSheet: (request: ProjectSpriteReadRequest) =>
    invoke(IPC_CHANNELS.readProjectSpriteSheet, request) as Promise<ProjectSpriteSheetData>,
  previewProjectSpriteEdit: (request: ProjectSpriteEditRequest) =>
    invoke(IPC_CHANNELS.previewProjectSpriteEdit, request) as Promise<ChangeSetPreview>,
  readProjectFlyDestinations: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectFlyDestinations, {
      sessionId
    }) as Promise<ProjectFlyDestinationsView>,
  previewProjectFlyDestinationEdit: (request: ProjectFlyDestinationEditRequest) =>
    invoke(IPC_CHANNELS.previewProjectFlyDestinationEdit, request) as Promise<ChangeSetPreview>,
  searchProjectText: (request: ProjectTextSearchRequest) =>
    invoke(IPC_CHANNELS.searchProjectText, request) as Promise<ProjectTextSearchResult>,
  previewProjectTextEdit: (request: ProjectTextEditRequest) =>
    invoke(IPC_CHANNELS.previewProjectTextEdit, request) as Promise<ChangeSetPreview>,
  inspectProjectDataField: (sessionId, kind, entry, field) =>
    invoke(IPC_CHANNELS.inspectProjectDataField, {
      sessionId,
      kind,
      entry,
      field
    }) as Promise<ProjectDataFieldInspection>,
  previewProjectDataTableEdit: (request: ProjectDataTableEditRequest) =>
    invoke(IPC_CHANNELS.previewProjectDataTableEdit, request) as Promise<ChangeSetPreview>,
  previewProjectEncounterEdit: (request: ProjectEncounterEditRequest) =>
    invoke(IPC_CHANNELS.previewProjectEncounterEdit, request) as Promise<ChangeSetPreview>,
  previewProjectTrainerEdit: (request: ProjectTrainerEditRequest) =>
    invoke(IPC_CHANNELS.previewProjectTrainerEdit, request) as Promise<ProjectTrainerEditPreview>,
  readProjectEncounters: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectEncounters, {
      sessionId
    }) as Promise<ProjectEncountersView>,
  readProjectTrainers: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectTrainers, {
      sessionId
    }) as Promise<ProjectTrainersView>,
  readProjectDataTables: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectDataTables, {
      sessionId
    }) as Promise<ProjectDataTablesView>,
  readItemSources: (sessionId) =>
    invoke(IPC_CHANNELS.readItemSources, { sessionId }) as Promise<ItemSourcesView>,
  previewItemRollEdit: (request: ItemRollEditRequest) =>
    invoke(IPC_CHANNELS.previewItemRollEdit, request) as Promise<ChangeSetPreview>,
  previewRoamerSetEdit: (request: RoamerSetEditRequest) =>
    invoke(IPC_CHANNELS.previewRoamerSetEdit, request) as Promise<ChangeSetPreview>,
  readFlavourTables: (sessionId) =>
    invoke(IPC_CHANNELS.readFlavourTables, { sessionId }) as Promise<FlavourTablesView>,
  previewBerryEdit: (request: BerryEditRequest) =>
    invoke(IPC_CHANNELS.previewBerryEdit, request) as Promise<ChangeSetPreview>,
  previewNatureEdit: (request: NatureEditRequest) =>
    invoke(IPC_CHANNELS.previewNatureEdit, request) as Promise<ChangeSetPreview>,
  attachSession: (sessionId) =>
    invoke(IPC_CHANNELS.attachSession, { sessionId }) as Promise<RomSummary | null>,
  openEditorWindow: (request: OpenEditorWindowRequest) =>
    invoke(IPC_CHANNELS.openEditorWindow, request) as Promise<'opened' | 'raised'>,
  readRecentRoms: () => invoke(IPC_CHANNELS.readRecentRoms) as Promise<string[]>,
  playFromHere: (request: PlayFromHereRequest) =>
    invoke(IPC_CHANNELS.playFromHere, request) as Promise<PlayFromHereResult>,
  readBuildingCatalogue: (sessionId, group, number) =>
    invoke(IPC_CHANNELS.readBuildingCatalogue, {
      sessionId,
      group,
      number
    }) as Promise<BuildingCatalogue>,
  previewPlaceBuilding: (request: BuildingPlaceRequest) =>
    invoke(IPC_CHANNELS.previewPlaceBuilding, request) as Promise<BuildingPlacePreview>,
  inspectRom: (sessionId) =>
    invoke(IPC_CHANNELS.inspectRom, { sessionId }) as Promise<RomInspection>,
  previewHeaderChecksumRepair: (sessionId) =>
    invoke(IPC_CHANNELS.previewHeaderChecksumRepair, {
      sessionId
    }) as Promise<ChangeSetPreview | null>,
  previewEditorUpdate: (sessionId, command) =>
    invoke(IPC_CHANNELS.previewEditorUpdate, {
      sessionId,
      command
    }) as Promise<ChangeSetPreview>,
  applyChangeSet: (sessionId, changeSetId) =>
    invoke(IPC_CHANNELS.applyChangeSet, {
      sessionId,
      changeSetId
    }) as Promise<RomInspection | null>,
  readScript: (sessionId, pointer) =>
    invoke(IPC_CHANNELS.readScript, { sessionId, pointer }) as Promise<ScriptView>,
  readScriptNameTables: (sessionId) =>
    invoke(IPC_CHANNELS.readScriptNameTables, {
      sessionId
    }) as Promise<ScriptNameTables>,
  readScriptNameSprites: (sessionId) =>
    invoke(IPC_CHANNELS.readScriptNameSprites, {
      sessionId
    }) as Promise<ScriptNameSprites>,
  readStoryDocument: (request) =>
    invoke(IPC_CHANNELS.readStoryDocument, request) as Promise<StoryDocumentResult>,
  exportStoryDocument: (request) =>
    invoke(IPC_CHANNELS.exportStoryDocument, request) as Promise<StoryExportFileResult>,
  chooseStoryReferenceRom: (sessionId) =>
    invoke(IPC_CHANNELS.chooseStoryReferenceRom, {
      sessionId
    }) as Promise<StoryReferenceResult>,
  previewScriptTextEdit: (request) =>
    invoke(IPC_CHANNELS.previewScriptTextEdit, request) as Promise<ChangeSetPreview>,
  previewScriptOperandEdit: (request) =>
    invoke(IPC_CHANNELS.previewScriptOperandEdit, request) as Promise<ChangeSetPreview>,
  previewScriptPointerRetarget: (request) =>
    invoke(
      IPC_CHANNELS.previewScriptPointerRetarget,
      request
    ) as Promise<ScriptPointerRetargetPreview>,
  setProjectName: (request) => invoke(IPC_CHANNELS.setProjectName, request) as Promise<void>,
  readProjectScripts: (sessionId) =>
    invoke(IPC_CHANNELS.readProjectScripts, sessionId) as Promise<readonly ProjectScriptEntry[]>,
  readScriptBlockCommands: (request) =>
    invoke(IPC_CHANNELS.readScriptBlockCommands, request) as Promise<ScriptBlockCommandsView>,
  previewScriptBlockRecompile: (request) =>
    invoke(
      IPC_CHANNELS.previewScriptBlockRecompile,
      request
    ) as Promise<ScriptBlockRecompilePreview>,
  previewScriptCreate: (request) =>
    invoke(IPC_CHANNELS.previewScriptCreate, request) as Promise<ScriptCreatePreview>,
  previewDialogueCreate: (request) =>
    invoke(IPC_CHANNELS.previewDialogueCreate, request) as Promise<DialogueCreatePreview>,
  previewTrainerEventLogicInstall: (request: TrainerEventLogicInstallRequest) =>
    invoke(IPC_CHANNELS.previewTrainerEventLogicInstall, request) as Promise<ChangeSetPreview>,
  previewTrainerCreateAndInstall: (request: TrainerCreateAndInstallRequest) =>
    invoke(IPC_CHANNELS.previewTrainerCreateAndInstall, request) as Promise<ChangeSetPreview>,
  readTrainerCreationOptions: (sessionId: string) =>
    invoke(IPC_CHANNELS.readTrainerCreationOptions, sessionId) as Promise<TrainerCreationOptions>,
  readScriptTrainers: (request: ScriptTrainersRequest) =>
    invoke(IPC_CHANNELS.readScriptTrainers, request) as Promise<ScriptTrainerReference[]>,
  previewTrainerPartyEdit: (request: TrainerPartyEditRequest) =>
    invoke(IPC_CHANNELS.previewTrainerPartyEdit, request) as Promise<ChangeSetPreview>,
  readTrainerAssets: (request: TrainerAssetRequest) =>
    invoke(IPC_CHANNELS.readTrainerAssets, request) as Promise<TrainerAssetsResult>,
  readTrainerFieldChoices: (sessionId: string) =>
    invoke(IPC_CHANNELS.readTrainerFieldChoices, sessionId) as Promise<TrainerFieldChoicesResult>,
  listSpeciesRoster: (sessionId: string) =>
    invoke(IPC_CHANNELS.listSpeciesRoster, sessionId) as Promise<SpeciesRosterEntry[]>,
  readLearnsetEntries: (sessionId, species) =>
    invoke(IPC_CHANNELS.readLearnsetEntries, {
      sessionId,
      species
    }) as Promise<LearnsetEntriesResult>,
  previewLearnsetEdit: (request: LearnsetEditRequest) =>
    invoke(IPC_CHANNELS.previewLearnsetEdit, request) as Promise<ChangeSetPreview>,
  previewLearnsetDetach: (request: PreviewLearnsetDetachRequest) =>
    invoke(IPC_CHANNELS.previewLearnsetDetach, request) as Promise<ChangeSetPreview>,
  readEvolutionSlots: (sessionId, species) =>
    invoke(IPC_CHANNELS.readEvolutionSlots, {
      sessionId,
      species
    }) as Promise<EvolutionEntriesResult>,
  previewEvolutionEdit: (request: EvolutionEditRequest) =>
    invoke(IPC_CHANNELS.previewEvolutionEdit, request) as Promise<ChangeSetPreview>,
  readSpeciesForms: (sessionId, species) =>
    invoke(IPC_CHANNELS.readSpeciesForms, {
      sessionId,
      species
    }) as Promise<SpeciesFormsResult>,
  previewSpeciesFormsEdit: (request: SpeciesFormsEditRequest) =>
    invoke(IPC_CHANNELS.previewSpeciesFormsEdit, request) as Promise<ChangeSetPreview>,
  previewPokedexDescriptionEdit: (request: PokedexDescriptionEditRequest) =>
    invoke(IPC_CHANNELS.previewPokedexDescriptionEdit, request) as Promise<ChangeSetPreview>,
  previewItemDescriptionEdit: (request: ItemDescriptionEditRequest) =>
    invoke(IPC_CHANNELS.previewItemDescriptionEdit, request) as Promise<ChangeSetPreview>,
  undoLastChange: (sessionId) =>
    invoke(IPC_CHANNELS.undoLastChange, { sessionId }) as Promise<HistoryState>,
  redoLastChange: (sessionId) =>
    invoke(IPC_CHANNELS.redoLastChange, { sessionId }) as Promise<HistoryState>,
  readHistory: (sessionId) =>
    invoke(IPC_CHANNELS.readHistory, { sessionId }) as Promise<HistoryState>,
  saveRom: (sessionId) => invoke(IPC_CHANNELS.saveRom, { sessionId }) as Promise<SavedRom | null>,
  saveRomAs: (sessionId) =>
    invoke(IPC_CHANNELS.saveRomAs, { sessionId }) as Promise<SavedRom | null>,
  closeRom: (sessionId) => invoke(IPC_CHANNELS.closeRom, { sessionId }) as Promise<void>,
  setCloseGuard: (state: CloseGuardState) =>
    invoke(IPC_CHANNELS.setCloseGuard, state) as Promise<void>,
  getEditorAvailability: (sessionId, editorId) =>
    invoke(IPC_CHANNELS.getEditorAvailability, {
      sessionId,
      editorId
    }) as Promise<EditorAvailability>,
  listEditorEntities: (sessionId, editorId, query) =>
    invoke(IPC_CHANNELS.listEditorEntities, {
      sessionId,
      editorId,
      query
    }) as Promise<EntityPageResult>,
  listMaps: (sessionId) => invoke(IPC_CHANNELS.listMaps, { sessionId }) as Promise<MapList>,
  readMapProblems: (sessionId) =>
    invoke(IPC_CHANNELS.readMapProblems, { sessionId }) as Promise<MapProblemsReport>,
  readOverworldAtlas: (sessionId) =>
    invoke(IPC_CHANNELS.readOverworldAtlas, { sessionId }) as Promise<OverworldAtlas>,
  previewOverworldSpriteEdit: (request: OverworldSpriteEditRequest) =>
    invoke(IPC_CHANNELS.previewOverworldSpriteEdit, request) as Promise<ChangeSetPreview>,
  previewOverworldCharacterCreate: (request: OverworldCharacterCreateRequest) =>
    invoke(IPC_CHANNELS.previewOverworldCharacterCreate, request) as Promise<ChangeSetPreview>,
  exportOverworldCharacterRecipe: (request: OverworldCharacterExportRequest) =>
    invoke(
      IPC_CHANNELS.exportOverworldCharacterRecipe,
      request
    ) as Promise<OverworldCharacterExportFileResult>,
  exportOverworldCharacterPng: (request: OverworldCharacterExportRequest) =>
    invoke(
      IPC_CHANNELS.exportOverworldCharacterPng,
      request
    ) as Promise<OverworldCharacterExportFileResult>,
  exportOverworldDecompBundle: (request: OverworldCharacterExportRequest) =>
    invoke(
      IPC_CHANNELS.exportOverworldDecompBundle,
      request
    ) as Promise<OverworldCharacterExportFileResult>,
  exportOverworldCharacterBundle: (request: OverworldCharacterExportRequest) =>
    invoke(
      IPC_CHANNELS.exportOverworldCharacterBundle,
      request
    ) as Promise<OverworldCharacterExportFileResult>,
  previewOverworldFrameGrowth: (request: OverworldFrameGrowthRequest) =>
    invoke(IPC_CHANNELS.previewOverworldFrameGrowth, request) as Promise<ChangeSetPreview>,
  openOverworldCharacterRecipe: () =>
    invoke(
      IPC_CHANNELS.openOverworldCharacterRecipe
    ) as Promise<OverworldCharacterRecipeOpenResult>,
  exportCutscene: (request: CutsceneExportRequest) =>
    invoke(IPC_CHANNELS.exportCutscene, request) as Promise<CutsceneExportFileResult>,
  previewCutsceneScript: (request: CutsceneExportRequest) =>
    invoke(IPC_CHANNELS.previewCutsceneScript, request) as Promise<CutsceneScriptPreview>,
  previewCutsceneInstall: (request: CutsceneInstallRequest) =>
    invoke(IPC_CHANNELS.previewCutsceneInstall, request) as Promise<ChangeSetPreview>,
  openCutscene: () => invoke(IPC_CHANNELS.openCutscene) as Promise<CutsceneOpenResult>,
  readMapRender: (sessionId, group, number) =>
    invoke(IPC_CHANNELS.readMapRender, {
      sessionId,
      group,
      number
    }) as Promise<MapRender>,
  readMapThumbnail: (sessionId, group, number, maxSize) =>
    invoke(IPC_CHANNELS.readMapThumbnail, {
      sessionId,
      group,
      number,
      maxSize
    }) as Promise<MapThumbnail>,
  exportMapPng: (request) =>
    invoke(IPC_CHANNELS.exportMapPng, request) as Promise<MapExportFileResult>,
  readRegionMap: (sessionId) =>
    invoke(IPC_CHANNELS.readRegionMap, { sessionId }) as Promise<RegionMapPayload>,
  readTitleScreen: (sessionId) =>
    invoke(IPC_CHANNELS.readTitleScreen, { sessionId }) as Promise<TitleScreenPayload>,
  readBattleBackgrounds: (sessionId) =>
    invoke(IPC_CHANNELS.readBattleBackgrounds, {
      sessionId
    }) as Promise<BattleBackgroundsPayload>,
  previewBattleBackgroundEdit: (request) =>
    invoke(IPC_CHANNELS.previewBattleBackgroundEdit, request) as Promise<ChangeSetPreview>,
  previewEventEdit: (request) =>
    invoke(IPC_CHANNELS.previewEventEdit, request) as Promise<ChangeSetPreview>,
  previewEventMoves: (request) =>
    invoke(IPC_CHANNELS.previewEventMoves, request) as Promise<ChangeSetPreview>,
  previewEventRemovals: (request) =>
    invoke(IPC_CHANNELS.previewEventRemovals, request) as Promise<ChangeSetPreview>,
  previewMapRecordEdit: (request) =>
    invoke(IPC_CHANNELS.previewMapRecordEdit, request) as Promise<ChangeSetPreview>,
  previewMapPaint: (request) =>
    invoke(IPC_CHANNELS.previewMapPaint, request) as Promise<ChangeSetPreview>,
  previewTilesetEdit: (request) =>
    invoke(IPC_CHANNELS.previewTilesetEdit, request) as Promise<TilesetEditResult>,
  previewLayoutAssignment: (request) =>
    invoke(IPC_CHANNELS.previewLayoutAssignment, request) as Promise<ChangeSetPreview>,
  previewMapLayoutResize: (request) =>
    invoke(IPC_CHANNELS.previewMapLayoutResize, request) as Promise<ChangeSetPreview>,
  previewMapEventAdd: (request) =>
    invoke(IPC_CHANNELS.previewMapEventAdd, request) as Promise<ChangeSetPreview>,
  previewEventScriptEdit: (request) =>
    invoke(IPC_CHANNELS.previewEventScriptEdit, request) as Promise<ChangeSetPreview>,
  previewMapScriptAdd: (request) =>
    invoke(IPC_CHANNELS.previewMapScriptAdd, request) as Promise<ChangeSetPreview>,
  readObjectSprite: (request) =>
    invoke(IPC_CHANNELS.readObjectSprite, request) as Promise<ObjectSpritePayload[]>,
  readObjectSpriteGallery: (request) =>
    invoke(IPC_CHANNELS.readObjectSpriteGallery, request) as Promise<ObjectSpritePayload[]>,
  previewMapConnectionAdd: (request) =>
    invoke(IPC_CHANNELS.previewMapConnectionAdd, request) as Promise<ConnectionPairPreview>,
  previewEncounterAreaAdd: (request) =>
    invoke(IPC_CHANNELS.previewEncounterAreaAdd, request) as Promise<ChangeSetPreview>,
  previewEncounterEntryAdd: (request) =>
    invoke(IPC_CHANNELS.previewEncounterEntryAdd, request) as Promise<ChangeSetPreview>,
  previewMapEventRemove: (request) =>
    invoke(IPC_CHANNELS.previewMapEventRemove, request) as Promise<ChangeSetPreview>,
  previewMapScriptRemove: (request) =>
    invoke(IPC_CHANNELS.previewMapScriptRemove, request) as Promise<ChangeSetPreview>,
  previewEncounterAreaRemove: (request) =>
    invoke(IPC_CHANNELS.previewEncounterAreaRemove, request) as Promise<ChangeSetPreview>,
  previewMapConnectionRemove: (request) =>
    invoke(IPC_CHANNELS.previewMapConnectionRemove, request) as Promise<ConnectionRemovePreview>,
  previewMapWarpRemove: (request) =>
    invoke(IPC_CHANNELS.previewMapWarpRemove, request) as Promise<WarpRemovePreview>,
  previewMapLayoutDetach: (request) =>
    invoke(IPC_CHANNELS.previewMapLayoutDetach, request) as Promise<LayoutDetachPreview>,
  listTilesets: (request) =>
    invoke(IPC_CHANNELS.listTilesets, request) as Promise<TilesetCatalogResult>,
  listEventRecipes: (request) =>
    invoke(IPC_CHANNELS.listEventRecipes, request) as Promise<EventRecipeList>,
  previewEventRecipe: (request) =>
    invoke(IPC_CHANNELS.previewEventRecipe, request) as Promise<EventRecipePreview>,
  listAuthoredRecipes: (request) =>
    invoke(IPC_CHANNELS.listAuthoredRecipes, request) as Promise<AuthoredRecipeList>,
  listMapGroups: (sessionId) =>
    invoke(IPC_CHANNELS.listMapGroups, sessionId) as Promise<MapGroupList>,
  previewMapCreate: (request) =>
    invoke(IPC_CHANNELS.previewMapCreate, request) as Promise<MapCreatePreview>,
  describeMapRemoval: (request) =>
    invoke(IPC_CHANNELS.describeMapRemoval, request) as Promise<MapRemovalReportPayload>,
  previewMapRemove: (request) =>
    invoke(IPC_CHANNELS.previewMapRemove, request) as Promise<MapRemovePreview>,
  listBgEventKinds: () =>
    invoke(IPC_CHANNELS.listBgEventKinds) as Promise<readonly BgEventKindChoice[]>,
  previewBgEventKind: (request) =>
    invoke(IPC_CHANNELS.previewBgEventKind, request) as Promise<BgEventKindPreview>,
  previewConnectionOffset: (request) =>
    invoke(IPC_CHANNELS.previewConnectionOffset, request) as Promise<ConnectionOffsetPreview>,
  readAllocationFloor: (sessionId) =>
    invoke(IPC_CHANNELS.readAllocationFloor, sessionId) as Promise<AllocationFloorView>,
  setAllocationFloor: (request) =>
    invoke(IPC_CHANNELS.setAllocationFloor, request) as Promise<AllocationFloorView>,
  previewAuthoredRecipe: (request) =>
    invoke(IPC_CHANNELS.previewAuthoredRecipe, request) as Promise<AuthoredRecipePreview>,
  previewMapTilesetChange: (request) =>
    invoke(IPC_CHANNELS.previewMapTilesetChange, request) as Promise<MapTilesetChangePreview>,
  previewRegionCellEdit: (request) =>
    invoke(IPC_CHANNELS.previewRegionCellEdit, request) as Promise<ChangeSetPreview>,
  previewRegionSectionEdit: (request) =>
    invoke(IPC_CHANNELS.previewRegionSectionEdit, request) as Promise<ChangeSetPreview>,
  previewRegionSectionRename: (request) =>
    invoke(IPC_CHANNELS.previewRegionSectionRename, request) as Promise<RegionSectionRenamePreview>,
  readPrefabs: (sessionId) =>
    invoke(IPC_CHANNELS.readPrefabs, { sessionId }) as Promise<MapPrefab[]>,
  savePrefab: (request) => invoke(IPC_CHANNELS.savePrefab, request) as Promise<MapPrefab[]>,
  auditMapPermissions: (sessionId, group, number) =>
    invoke(IPC_CHANNELS.auditMapPermissions, {
      sessionId,
      group,
      number
    }) as Promise<PermissionAuditView>,
  proposeMapCollision: (request: CollisionProposalRequest) =>
    invoke(IPC_CHANNELS.proposeMapCollision, request) as Promise<CollisionProposalView>,
  readHealLocations: (sessionId) =>
    invoke(IPC_CHANNELS.readHealLocations, { sessionId }) as Promise<HealLocationSummary[]>,
  previewHealLocationEdit: (request) =>
    invoke(IPC_CHANNELS.previewHealLocationEdit, request) as Promise<HealLocationEditPreview>,
  previewRegionMapImport: (request) =>
    invoke(IPC_CHANNELS.previewRegionMapImport, request) as Promise<RegionMapImportResult>,
  previewRegionMapEdit: (request) =>
    invoke(IPC_CHANNELS.previewRegionMapEdit, request) as Promise<RegionMapImportResult>,
  previewRegionMapRomImport: (sessionId) =>
    invoke(IPC_CHANNELS.previewRegionMapRomImport, {
      sessionId
    }) as Promise<RegionMapRomImportResult>,
  exportRegionMapBundle: (sessionId) =>
    invoke(IPC_CHANNELS.exportRegionMapBundle, {
      sessionId
    }) as Promise<RegionMapExportFileResult>,
  previewTitleScreenEdit: (request: TitleScreenEditRequest) =>
    invoke(IPC_CHANNELS.previewTitleScreenEdit, request) as Promise<TitleScreenEditResult>,
  exportTitleScenePng: (request: TitleSceneExportRequest) =>
    invoke(IPC_CHANNELS.exportTitleScenePng, request) as Promise<TitleSceneExportFileResult>,
  exportTitleAssetPng: (request: TitleAssetExportRequest) =>
    invoke(IPC_CHANNELS.exportTitleAssetPng, request) as Promise<TitleAssetExportFileResult>,
  readTilesetCapacity: (sessionId, group, number, tileset) =>
    invoke(IPC_CHANNELS.readTilesetCapacity, {
      sessionId,
      group,
      number,
      tileset
    }) as Promise<TilesetCapacity>,
  previewTilesetImport: (request) =>
    invoke(IPC_CHANNELS.previewTilesetImport, request) as Promise<TilesetEditResult>,
  readMapTileSense: (sessionId, group, number) =>
    invoke(IPC_CHANNELS.readMapTileSense, { sessionId, group, number }) as Promise<MapTileSense>,
  readMapRoughJoins: (sessionId, group, number) =>
    invoke(IPC_CHANNELS.readMapRoughJoins, { sessionId, group, number }) as Promise<MapRoughJoins>,
  readPaintSolverMaps: (sessionId, group, number) =>
    invoke(IPC_CHANNELS.readPaintSolverMaps, {
      sessionId,
      group,
      number
    }) as Promise<PaintSolverMaps | null>,
  readMapReach: (sessionId, group, number, watch) =>
    invoke(IPC_CHANNELS.readMapReach, {
      sessionId,
      group,
      number,
      watch
    }) as Promise<MapReachReport>,
  readMapHeights: (request: MapHeightsRequest) =>
    invoke(IPC_CHANNELS.readMapHeights, request) as Promise<MapHeights>,
  previewMapHeights: (request: MapHeightsGestureRequest) =>
    invoke(IPC_CHANNELS.previewMapHeights, request) as Promise<MapHeightsGesture>,
  settleMapHeight: (request: MapHeightsSettleRequest) =>
    invoke(IPC_CHANNELS.settleMapHeight, request) as Promise<MapHeights>,
  readSongAudio: (sessionId, songId, seconds, interpolation) =>
    invoke(IPC_CHANNELS.readSongAudio, {
      sessionId,
      songId,
      seconds,
      interpolation
    }) as Promise<SongAudioResult>,
  readSongLevels: (sessionId, songId) =>
    invoke(IPC_CHANNELS.readSongLevels, {
      sessionId,
      songId
    }) as Promise<SongLevelsResult>,
  readSongAuditionBundle: (sessionId, songId, track) =>
    invoke(IPC_CHANNELS.readSongAuditionBundle, {
      sessionId,
      songId,
      track
    }) as Promise<SongBundleResult>,
  editSong: (request) => invoke(IPC_CHANNELS.editSong, request) as Promise<SongEditPlanResult>,
  openMidiFile: (sessionId) =>
    invoke(IPC_CHANNELS.openMidiFile, { sessionId }) as Promise<MidiImportResult>,
  reloadImportedMidi: (sessionId) =>
    invoke(IPC_CHANNELS.reloadImportedMidi, {
      sessionId
    }) as Promise<MidiImportResult>,
  readImportedMidi: (sessionId) =>
    invoke(IPC_CHANNELS.readImportedMidi, { sessionId }) as Promise<MidiImportResult>,
  exportSongMidi: (sessionId, songId) =>
    invoke(IPC_CHANNELS.exportSongMidi, {
      sessionId,
      songId
    }) as Promise<ExportedFileResult>,
  importToSong: (request) =>
    invoke(IPC_CHANNELS.importToSong, request) as Promise<ImportToSongResult>,
  createBlankSong: (request: BlankSongRequest) =>
    invoke(IPC_CHANNELS.createBlankSong, request) as Promise<ImportToSongResult>,
  importProjectMidi: (request: ProjectMidiImportRequest) =>
    invoke(IPC_CHANNELS.importProjectMidi, request) as Promise<ImportToSongResult>,
  commitImportToRom: (request) =>
    invoke(IPC_CHANNELS.commitImportToRom, request) as Promise<ChangeSetPreview>,
  previewScratchSongCommit: (request: ScratchSongCommitRequest) =>
    invoke(IPC_CHANNELS.previewScratchSongCommit, request) as Promise<ChangeSetPreview>,
  addScratchTrack: (sessionId, songId) =>
    invoke(IPC_CHANNELS.addScratchTrack, {
      sessionId,
      songId
    }) as Promise<ImportToSongResult>,
  discardScratchSong: (sessionId, songId) =>
    invoke(IPC_CHANNELS.discardScratchSong, {
      sessionId,
      songId
    }) as Promise<ImportToSongResult>,
  readVoicePalette: (sessionId, songId) =>
    invoke(IPC_CHANNELS.readVoicePalette, {
      sessionId,
      songId
    }) as Promise<VoicePaletteResult>,
  readImportBundle: (request) =>
    invoke(IPC_CHANNELS.readImportBundle, request) as Promise<SongBundleResult>,
  describeSongNote: (request) =>
    invoke(IPC_CHANNELS.describeSongNote, request) as Promise<SongNoteContextResult>,
  readSongEditPlan: (sessionId, songId) =>
    invoke(IPC_CHANNELS.readSongEditPlan, {
      sessionId,
      songId
    }) as Promise<SongEditPlanResult>,
  previewSongEditCommit: (sessionId, songId) =>
    invoke(IPC_CHANNELS.previewSongEditCommit, {
      sessionId,
      songId
    }) as Promise<ChangeSetPreview>,
  saveProjectSong: (sessionId, songId) =>
    invoke(IPC_CHANNELS.saveProjectSong, { sessionId, songId }) as Promise<SongEditPlanResult>,
  readSongBundle: (sessionId, songId) =>
    invoke(IPC_CHANNELS.readSongBundle, {
      sessionId,
      songId
    }) as Promise<SongBundleResult>,
  predictSongVoiceCuts: (sessionId, songId) =>
    invoke(IPC_CHANNELS.predictSongVoiceCuts, {
      sessionId,
      songId
    }) as Promise<SongVoiceCutsResult>,
  suggestVoiceCutFixes: (sessionId, songId, note) =>
    invoke(IPC_CHANNELS.suggestVoiceCutFixes, {
      sessionId,
      songId,
      eventId: note.eventId,
      tick: note.tick
    }) as Promise<VoiceCutFixesResult>,
  readSongTimeline: (sessionId, songId) =>
    invoke(IPC_CHANNELS.readSongTimeline, {
      sessionId,
      songId
    }) as Promise<SongTimelineResult>,
  readSongVoices: (sessionId, songId) =>
    invoke(IPC_CHANNELS.readSongVoices, {
      sessionId,
      songId
    }) as Promise<SongVoicesResult>,
  readVoicePreview: (sessionId, songId, voice) =>
    invoke(IPC_CHANNELS.readVoicePreview, {
      sessionId,
      songId,
      voice
    }) as Promise<VoicePreviewResult>,
  readEditorEntity: (sessionId, editorId, entityId) =>
    invoke(IPC_CHANNELS.readEditorEntity, {
      sessionId,
      editorId,
      entityId
    }) as Promise<EditorEntityResult>,
  listSpriteAssets: (sessionId, kind) =>
    invoke(IPC_CHANNELS.listSpriteAssets, {
      sessionId,
      kind
    }) as Promise<SpriteAssetList>,
  readSpriteAsset: (sessionId, kind, id) =>
    invoke(IPC_CHANNELS.readSpriteAsset, {
      sessionId,
      kind,
      id
    }) as Promise<SpriteAssetDetail>,
  previewSpriteAssetEdit: (request: SpriteAssetEditRequest) =>
    invoke(IPC_CHANNELS.previewSpriteAssetEdit, request) as Promise<SpriteAssetEditResult>,
  exportSpriteAssetPng: (request: SpriteAssetExportRequest) =>
    invoke(IPC_CHANNELS.exportSpriteAssetPng, request) as Promise<SpriteAssetExportFileResult>,
  readShops: (sessionId) => invoke(IPC_CHANNELS.readShops, { sessionId }) as Promise<ShopList>,
  previewShopEdit: (request: ShopEditRequest) =>
    invoke(IPC_CHANNELS.previewShopEdit, request) as Promise<ShopEditPreview>,
  readSymbolCensus: (sessionId) =>
    invoke(IPC_CHANNELS.readSymbolCensus, { sessionId }) as Promise<SymbolCensusView>,
  readFlyDestinations: (sessionId) =>
    invoke(IPC_CHANNELS.readFlyDestinations, { sessionId }) as Promise<FlyDestinationSummary[]>,
  previewFlyDestinationEdit: (request: FlyDestinationEditRequest) =>
    invoke(IPC_CHANNELS.previewFlyDestinationEdit, request) as Promise<FlyDestinationEditPreview>,
  searchRomText: (request: RomTextSearchRequest) =>
    invoke(IPC_CHANNELS.searchRomText, request) as Promise<RomTextSearchResult>,
  previewRomTextEdit: (request: RomTextEditRequest) =>
    invoke(IPC_CHANNELS.previewRomTextEdit, request) as Promise<RomTextEditPreview>,
  readNewGame: (sessionId) =>
    invoke(IPC_CHANNELS.readNewGame, { sessionId }) as Promise<NewGameView>,
  previewStarterEdit: (request: StarterEditRequest) =>
    invoke(IPC_CHANNELS.previewStarterEdit, request) as Promise<ChangeSetPreview>,
  previewCodeValueEdit: (request: CodeValueEditRequest) =>
    invoke(IPC_CHANNELS.previewCodeValueEdit, request) as Promise<ChangeSetPreview>,
  previewCodeRestore: (request: CodeRestoreRequest) =>
    invoke(IPC_CHANNELS.previewCodeRestore, request) as Promise<ChangeSetPreview>,
  readLearnTables: (sessionId) =>
    invoke(IPC_CHANNELS.readLearnTables, { sessionId }) as Promise<LearnTablesView>,
  previewMachineMoveEdit: (request: MachineMoveEditRequest) =>
    invoke(IPC_CHANNELS.previewMachineMoveEdit, request) as Promise<ChangeSetPreview>,
  previewEggMoveEdit: (request: EggMoveEditRequest) =>
    invoke(IPC_CHANNELS.previewEggMoveEdit, request) as Promise<ChangeSetPreview>,
  previewTrainerClassEdit: (request: TrainerClassEditRequest) =>
    invoke(IPC_CHANNELS.previewTrainerClassEdit, request) as Promise<ChangeSetPreview>
}

/**
 * Document changes made in another window.
 *
 * The renderer announces its own mutations to itself; this is how it hears
 * about somebody else's. Re-dispatched as the very same DOM event, so every
 * workspace that already refreshes on a local edit refreshes on a remote one
 * without knowing the difference.
 */
ipcRenderer.on('studio:document-changed', (_event, detail) => {
  window.dispatchEvent(new CustomEvent('gen3-studio:document-changed', { detail }))
})

/** Application-menu commands, forwarded as DOM events for the same reason. */
for (const channel of [
  'studio:menu-open-rom',
  'studio:menu-open-project',
  'studio:menu-open-recent',
  'studio:menu-save',
  'studio:menu-palette',
  'studio:menu-undo',
  'studio:menu-redo'
]) {
  ipcRenderer.on(channel, (_event, detail) => {
    window.dispatchEvent(new CustomEvent(channel, { detail }))
  })
}

contextBridge.exposeInMainWorld('studio', studioApi)
