import { randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { declaredToolWrites, emeraldProfile, profileEvidence } from './profile'
import { ProjectBuildService } from './project-build-service'
import { BuildRecordStore } from './record-store'
import { ProjectDraftRegistry, ProjectWriteCoordinator } from './coordination'
import { isDevkitArmRoot, nativeRuntimePaths, resolveDevkitArm } from './native-tools'
import type { BuildRequest } from '../../../packages/contracts/src/project-build'

const temporary: string[] = []
afterEach(async () => {
  for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true })
})
function rules(output = 'custom.gba', extra = ''): string {
  return `# A project is allowed to evolve.\nifeq ($(MAKECMDGOALS),rom)\nROM := ${output}\nelse\nROM := wrong-goal.gba\nendif\nELF := custom.elf\nMAP := custom.map\nOBJ_DIR := build/emerald\nASSETS_DIR_NAME := build/assets\nAUTO_GEN_TARGETS := generated.h\n.PHONY: rom generated\nrom: $(ROM)\ngenerated: generated.h\ngenerated.h:\n\t@printf generated > $@\n$(ROM): seed.gba\n\tcp seed.gba $@\n${extra}\n`
}
async function fixture(): Promise<{
  root: string
  base: string
  build: () => ReturnType<ProjectBuildService['start']>
  profile: () => ReturnType<typeof emeraldProfile>
}> {
  const base = await mkdtemp(join(tmpdir(), 'studio-custom-make-'))
  temporary.push(base)
  const root = join(base, 'project with spaces')
  const bin = join(base, 'bin')
  const storage = join(base, 'records')
  await Promise.all([mkdir(root), mkdir(bin), mkdir(storage)])
  for (const name of [
    'arm-none-eabi-gcc',
    'arm-none-eabi-as',
    'arm-none-eabi-ld',
    'arm-none-eabi-objcopy'
  ]) {
    const path = join(bin, name)
    await writeFile(path, '#!/bin/sh\nexit 0\n')
    await chmod(path, 0o755)
  }
  for (const name of [
    'config.mk',
    'graphics_file_rules.mk',
    'map_data_rules.mk',
    'spritesheet_rules.mk',
    'json_data_rules.mk',
    'audio_rules.mk',
    'trainer_rules.mk'
  ])
    await writeFile(join(root, name), '# Custom project rules\n')
  await writeFile(join(root, 'make_tools.mk'), 'all:\n\t@echo native-tools-ready\n')
  await writeFile(join(root, 'Makefile'), rules())
  const rom = Buffer.alloc(1024)
  rom[0xb2] = 0x96
  let checksum = -0x19
  for (let i = 0xa0; i <= 0xbc; i++) checksum -= rom[i]
  rom[0xbd] = checksum & 255
  await writeFile(join(root, 'seed.gba'), rom)
  const profile = (): ReturnType<typeof emeraldProfile> =>
    emeraldProfile(root, { PATH: `${bin}:/usr/bin:/bin`, HOME: base })
  const drafts = new ProjectDraftRegistry()
  drafts.registerWindow('test')
  drafts.setWindowCoverage('test', true)
  const service = new ProjectBuildService(
    new BuildRecordStore(storage),
    new ProjectWriteCoordinator(),
    { graceMs: 100, verifyMs: 500 }
  )
  const build = async (): ReturnType<ProjectBuildService['start']> => {
    const request: BuildRequest = {
      requestId: randomUUID(),
      intent: 'build',
      draftChoice: 'none',
      inventoryRevision: drafts.snapshot().revision
    }
    return service.start({ projectRoot: root, profile: await profile(), drafts, request })
  }
  return { root, base, build, profile }
}
describe('evolving project Makefiles', () => {
  it('discovers custom output and generated files using real make in the rom goal context', async () => {
    const f = await fixture()
    const record = await (await f.build()).done
    expect(record.result, record.error).toBe('complete')
    expect(record.phases.map((p) => p.name)).toEqual(['profile', 'tools', 'generated', 'rom'])
    if (record.artifact.kind !== 'retained') throw new Error('Missing ROM')
    expect(record.artifact.value.originalPath).toBe(join(await realpath(f.root), 'custom.gba'))
    const manifest = JSON.parse(await readFile(record.sourceAfter!.location, 'utf8'))
    expect(manifest.entries['custom.gba']).toBeUndefined()
    expect(manifest.entries['generated.h']).toBeUndefined()
    expect(manifest.entries['Makefile']).toBeDefined()
  })
  it('accepts a new hook and renamed ROM after a previous successful build', async () => {
    const f = await fixture()
    const first = await (await f.build()).done
    await writeFile(
      join(f.root, 'Makefile'),
      rules('renamed.gba', '.PHONY: backup\nbackup:\n\t@echo backup-ran\n$(ROM): | backup')
    )
    const next = await (await f.build()).done
    expect(next.result, next.error).toBe('complete')
    expect(next.profile.fingerprint).not.toBe(first.profile.fingerprint)
    expect(await readFile(next.log.stdoutPath, 'utf8')).toContain('backup-ran')
    if (next.artifact.kind !== 'retained') throw new Error('Missing renamed ROM')
    expect(next.artifact.value.originalPath).toBe(join(await realpath(f.root), 'renamed.gba'))
  })
  it('keeps a per-build rule snapshot and refuses changes after preparation', async () => {
    const f = await fixture()
    const profile = await f.profile()
    await writeFile(join(f.root, 'Makefile'), rules() + '\n# edited after preparation\n')
    await expect(profileEvidence(profile)).rejects.toThrow('changed after this build was prepared')
    await expect(profileEvidence(await f.profile())).resolves.toBeDefined()
  })
  it('does not retain an old ROM when the new output is missing; a fixed profile can retry', async () => {
    const f = await fixture()
    const first = await (await f.build()).done
    expect(first.result, first.error).toBe('complete')
    await writeFile(join(f.root, 'Makefile'), 'ROM := ../outside.gba\nrom:;\ngenerated:;\n')
    const refused = await (await f.build()).done
    expect(refused.result).not.toBe('complete')
    expect(refused.artifact.kind).toBe('pending')
    expect(refused.error).toContain('inside the project')
    await writeFile(
      join(f.root, 'Makefile'),
      rules('new.gba').replace('cp seed.gba $@', '@echo intentionally-missing')
    )
    const missing = await (await f.build()).done
    expect(missing.result).toBe('artifact-failed')
    expect(missing.artifact.kind).toBe('invalid')
    await writeFile(join(f.root, 'Makefile'), rules('new.gba'))
    expect((await (await f.build()).done).result).toBe('complete')
  })
  it('still invalidates a build whose rules change during compilation', async () => {
    const f = await fixture()
    await writeFile(
      join(f.root, 'Makefile'),
      rules().replace(
        'cp seed.gba $@',
        'cp seed.gba $@\n\t@echo \\# changed-during-build >> Makefile'
      )
    )
    const record = await (await f.build()).done
    expect(record.result).toBe('artifact-failed')
    expect(record.error).toContain('changed after this build was prepared')
  })
  it('finds a stable NVM Node location without requiring shell startup files', async () => {
    const f = await fixture()
    for (const version of ['v22.1.0', 'v24.15.0']) {
      const dir = join(f.base, '.nvm/versions/node', version, 'bin')
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'node'), 'installed runtime')
    }
    expect(nativeRuntimePaths(f.base)).toEqual([join(f.base, '.nvm/versions/node/v24.15.0/bin')])
  })

  it('falls back from a stale devkit picker choice to the standard installation', async () => {
    const f = await fixture()
    const standard = join(f.base, 'devkitARM')
    await mkdir(join(standard, 'bin'), { recursive: true })
    await writeFile(join(standard, 'bin', 'arm-none-eabi-gcc'), '')
    expect(isDevkitArmRoot(standard)).toBe(true)
    expect(resolveDevkitArm(f.root, standard)).toBe(standard)
    expect(resolveDevkitArm(join(f.base, 'missing'), standard)).toBe(standard)
  })
})

describe('what a project declares its own tools write back', () => {
  it("reads mapjson's literal write_text_file paths and the directories whose Makefile runs ar", async () => {
    const root = await mkdtemp(join(tmpdir(), 'studio-tool-writes-'))
    temporary.push(root)
    await mkdir(join(root, 'tools/mapjson'), { recursive: true })
    await writeFile(
      join(root, 'tools/mapjson/mapjson.cpp'),
      'write_text_file("src/data/heal_locations.json", text);\nwrite_text_file(filepath, text);\nwrite_text_file("/etc/passwd", x);\nwrite_text_file("../outside", x);'
    )
    await mkdir(join(root, 'libagbsyscall'))
    await writeFile(
      join(root, 'libagbsyscall/Makefile'),
      '$(LIB): $(OBJS)\n\t$(AR) $(ARFLAGS) $@ $^\n'
    )
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'src/Makefile'), 'all:\n\t@:\n')
    expect(await declaredToolWrites(root)).toEqual({
      toolRewrittenFiles: ['src/data/heal_locations.json'],
      toolTemporaryDirectories: ['libagbsyscall']
    })
  })
})
