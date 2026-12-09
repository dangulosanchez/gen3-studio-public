import { z } from 'zod'

const id = z.string().min(1)
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const time = z.string().datetime()

export const draftParticipantSchema = z
  .object({
    id,
    windowId: id,
    editorId: id,
    revision: id,
    state: z.enum(['clean', 'unreviewed', 'reviewed', 'unknown']),
    planIds: z.array(id)
  })
  .superRefine((value, ctx) => {
    if (value.state === 'reviewed' ? value.planIds.length === 0 : value.planIds.length !== 0)
      ctx.addIssue({ code: 'custom', message: 'Only reviewed drafts carry nonempty plan IDs' })
  })
export type DraftParticipant = z.infer<typeof draftParticipantSchema>

export const draftInventorySchema = z.object({
  revision: id,
  complete: z.boolean(),
  participants: z.array(draftParticipantSchema)
})
export type DraftInventory = z.infer<typeof draftInventorySchema>

export const buildRequestSchema = z
  .object({
    requestId: z.string().uuid(),
    intent: z.enum(['build', 'build-and-play']),
    draftChoice: z.enum(['none', 'apply-reviewed', 'build-current-source', 'cancel']),
    inventoryRevision: id,
    saveProfileId: z.string().uuid().optional()
  })
  .strict()
export type BuildRequest = z.infer<typeof buildRequestSchema>

export const sourceManifestSchema = z.object({
  digest,
  fileCount: z.number().int().nonnegative(),
  capturedAt: time,
  location: id,
  issues: z.array(z.string())
})
export type SourceManifest = z.infer<typeof sourceManifestSchema>

export const sourceAssessmentSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pending') }),
  z.object({ kind: z.literal('no-change-observed'), limitations: z.array(z.string()) }),
  z.object({
    kind: z.literal('superseded'),
    changedPaths: z.array(z.string()),
    observationIssues: z.array(z.string()).optional()
  }),
  z.object({ kind: z.literal('indeterminate'), reasons: z.array(z.string()) })
])
export type SourceAssessment = z.infer<typeof sourceAssessmentSchema>

export const processOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('exited'), code: z.number().int(), signal: z.null() }),
  z.object({ kind: z.literal('signalled'), code: z.null(), signal: id }),
  z.object({ kind: z.literal('spawn-error'), message: z.string() }),
  z.object({ kind: z.literal('supervisor-lost'), message: z.string() })
])
export type ProcessOutcome = z.infer<typeof processOutcomeSchema>

export const phaseRecordSchema = z.object({
  name: z.enum(['profile', 'tools', 'generated', 'rom']),
  executable: id,
  args: z.array(z.string()),
  cwd: id,
  startedAt: time,
  finishedAt: time.optional(),
  outcome: processOutcomeSchema.optional(),
  cleanup: z.enum(['pending', 'confirmed', 'unknown']),
  stoppedSurvivors: z.boolean().optional()
})
export type PhaseRecord = z.infer<typeof phaseRecordSchema>

export const buildDiagnosticSchema = z.object({
  severity: z.enum(['error', 'warning', 'note']),
  family: z.enum(['compiler', 'assembler', 'linker', 'poryscript', 'graphics', 'unknown']),
  message: z.string(),
  raw: z.string(),
  stream: z.enum(['stdout', 'stderr']),
  offset: z.number().int().nonnegative(),
  file: z.string().optional(),
  line: z.number().int().positive().optional(),
  column: z.number().int().positive().optional(),
  symbol: z.string().optional()
})
export type BuildDiagnostic = z.infer<typeof buildDiagnosticSchema>

export const retainedArtifactSchema = z.object({
  buildId: z.string().uuid(),
  originalPath: id,
  retainedPath: id,
  sha256: digest,
  size: z.number().int().positive(),
  validation: z.literal('gba-header-checksum'),
  provenance: z.literal('checked-make-phases'),
  retainedAt: time
})
export type RetainedArtifact = z.infer<typeof retainedArtifactSchema>

export const launchAttemptSchema = z.object({
  id: z.string().uuid(),
  artifactSha256: digest,
  saveProfileId: z.string().uuid(),
  requestedAt: time,
  executable: id,
  args: z.array(z.string()),
  cwd: id,
  process: z.enum(['requested', 'started', 'failed', 'exited']),
  pid: z.number().int().positive().optional(),
  startedAt: time.optional(),
  error: z.string().optional(),
  exitedAt: time.optional(),
  exitCode: z.number().int().nullable().optional(),
  signal: z.string().nullable().optional(),
  romLoad: z.literal('unverified'),
  saveBehavior: z.literal('selected-battery-profile-no-save-state')
})
export type LaunchAttempt = z.infer<typeof launchAttemptSchema>

export const buildLifecycleSchema = z.enum([
  'preflight',
  'applying',
  'observing',
  'tools',
  'generated',
  'rom',
  'validating',
  'retaining',
  'launching',
  'cancelling',
  'finished'
])
export type BuildLifecycle = z.infer<typeof buildLifecycleSchema>

export const buildRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().uuid(),
    projectId: digest,
    projectRoot: id,
    request: buildRequestSchema,
    lifecycle: buildLifecycleSchema,
    result: z.enum([
      'pending',
      'complete',
      'preflight-failed',
      'apply-failed',
      'process-failed',
      'artifact-failed',
      'retention-failed',
      'cancelled',
      'cleanup-failed',
      'interrupted'
    ]),
    createdAt: time,
    finishedAt: time.optional(),
    sequence: z.number().int().nonnegative(),
    draftInventory: draftInventorySchema,
    appliedOperationIds: z.array(id),
    artifactRemovedAt: time.optional(),
    sourceBefore: sourceManifestSchema.optional(),
    sourceAfter: sourceManifestSchema.optional(),
    source: sourceAssessmentSchema,
    profile: z.object({
      id,
      fingerprint: digest,
      environment: z.record(z.string(), z.string()),
      coverage: z.string(),
      executableSha256: digest
    }),
    phases: z.array(phaseRecordSchema),
    cancellation: z.enum(['none', 'requested', 'confirmed', 'cleanup-unknown']),
    diagnostics: z.array(buildDiagnosticSchema).max(1000),
    diagnosticsTruncated: z.boolean(),
    log: z.object({
      stdoutPath: id,
      stderrPath: id,
      retainedBytes: z.number().int().nonnegative(),
      truncated: z.boolean(),
      error: z.string().optional()
    }),
    artifact: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('pending') }),
      z.object({ kind: z.literal('invalid'), reason: z.string() }),
      z.object({ kind: z.literal('retention-failed'), reason: z.string() }),
      z.object({ kind: z.literal('retained'), value: retainedArtifactSchema })
    ]),
    launches: z.array(launchAttemptSchema),
    launchBlockedReason: z.string().optional(),
    error: z.string().optional(),
    git: z.array(
      z.object({
        capturedAt: time,
        available: z.boolean(),
        root: z.string().optional(),
        head: z.string().optional(),
        status: z.string().optional(),
        error: z.string().optional(),
        attribution: z.literal('observed-unattributed')
      })
    )
  })
  .superRefine((record, ctx) => {
    const finished = record.lifecycle === 'finished'
    if (finished !== (record.result !== 'pending') || finished !== Boolean(record.finishedAt))
      ctx.addIssue({
        code: 'custom',
        message: 'Terminal lifecycle, result and finish time must agree'
      })
    if (record.result === 'complete' && record.artifact.kind !== 'retained')
      ctx.addIssue({ code: 'custom', message: 'Complete requires a retained artifact' })
    if (record.artifact.kind === 'retained') {
      const buildPhases = record.phases.filter((phase) => phase.name !== 'profile')
      const checked =
        buildPhases.length === 3 &&
        buildPhases.every(
          (phase, index) =>
            phase.name === ['tools', 'generated', 'rom'][index] &&
            phase.outcome?.kind === 'exited' &&
            phase.outcome.code === 0 &&
            phase.cleanup === 'confirmed' &&
            !phase.stoppedSurvivors
        )
      if (!checked || record.artifact.value.buildId !== record.id)
        ctx.addIssue({
          code: 'custom',
          message: 'Retained artifact requires its own checked tools, generated and rom phases'
        })
    }
    if (
      record.launches.length &&
      (record.artifact.kind !== 'retained' ||
        record.launches.some(
          (attempt) =>
            record.artifact.kind === 'retained' &&
            attempt.artifactSha256 !== record.artifact.value.sha256
        ))
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Launch attempts must identify this build’s retained artifact'
      })
  })
export type BuildRecord = z.infer<typeof buildRecordSchema>

/** Snapshots replace renderer state; sequence rejects late/out-of-order delivery. */
export const buildUpdateSchema = z.object({
  record: buildRecordSchema,
  tail: z.string().max(1024 * 1024),
  tailTruncated: z.boolean()
})
export type BuildUpdate = z.infer<typeof buildUpdateSchema>
