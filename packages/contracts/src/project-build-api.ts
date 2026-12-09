import { z } from 'zod'
import {
  buildRequestSchema,
  type BuildRecord,
  type BuildUpdate,
  type DraftInventory
} from './project-build'

const session = z.string().uuid()
export const buildDraftReportSchema = z
  .object({
    editorId: z.string().min(1).max(200),
    label: z.string().max(300),
    revision: z.string().min(1).max(100),
    dirty: z.boolean(),
    planIds: z.array(z.string().min(1).max(200)).max(100),
    coverageComplete: z.boolean()
  })
  .strict()
export type BuildDraftReport = z.infer<typeof buildDraftReportSchema>
export const projectBuildCommandSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('inspect'), sessionId: session }).strict(),
  z
    .object({ kind: z.literal('report'), sessionId: session, draft: buildDraftReportSchema })
    .strict(),
  z.object({ kind: z.literal('start'), sessionId: session, request: buildRequestSchema }).strict(),
  z.object({ kind: z.literal('cancel'), sessionId: session, buildId: session }).strict(),
  z
    .object({
      kind: z.literal('choose-tool'),
      sessionId: session,
      tool: z.enum(['devkit', 'mgba', 'libpng'])
    })
    .strict(),
  z
    .object({
      kind: z.literal('save-profile'),
      sessionId: session,
      choice: z.enum(['empty', 'copy', 'select']),
      profileId: session.optional()
    })
    .strict(),
  z
    .object({
      kind: z.literal('reveal'),
      sessionId: session,
      buildId: session,
      target: z.enum(['artifact', 'stdout', 'stderr', 'record', 'diagnostic']),
      diagnosticIndex: z.number().int().min(0).max(999).optional()
    })
    .strict(),
  z.object({ kind: z.literal('remove-artifact'), sessionId: session, buildId: session }).strict(),
  z.object({ kind: z.literal('verification-copy'), sessionId: session }).strict()
])
export type ProjectBuildCommand = z.infer<typeof projectBuildCommandSchema>
export interface ProjectBuildWorkspace {
  inventory: DraftInventory
  records: BuildRecord[]
  activeBuildId?: string
  ownershipBlocked?: string
  tools: { ready: boolean; detail: string; emulator?: string; emulatorError?: string }
  saveProfiles: { id: string; createdAt: string; initialSave: string; inUse: boolean }[]
  selectedSaveProfileId?: string
  retainedBytes: number
  retentionLimitBytes: number
  verificationPath?: string
}
export interface ProjectBuildApi {
  projectBuild: (command: ProjectBuildCommand) => Promise<ProjectBuildWorkspace>
  onProjectBuildUpdate: (listener: (update: BuildUpdate) => void) => () => void
}
export { PROJECT_BUILD_CHANNEL, PROJECT_BUILD_UPDATE_CHANNEL } from './project-build-channels'
