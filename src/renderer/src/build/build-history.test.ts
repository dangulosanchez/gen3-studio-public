import { expect, it } from 'vitest'
import type { BuildRecord, BuildUpdate } from '@gen3/contracts'
import { mergeBuildHistory } from './build-history'
it('keeps a newer completion when an older command response arrives afterward', () => {
  const old = {
    id: 'one',
    sequence: 4,
    lifecycle: 'rom',
    createdAt: '2026-09-08T00:00:00Z'
  } as BuildRecord
  const done = { ...old, sequence: 5, lifecycle: 'finished', result: 'complete' } as BuildRecord
  const result = mergeBuildHistory([old], [{ record: done, tail: '', tailTruncated: false }])
  expect(result[0]).toEqual(done)
  expect(result.some((record) => record.lifecycle !== 'finished')).toBe(false)
})
it('keeps record removal newer than a cached update and orders simultaneous history', () => {
  const old = { id: 'one', sequence: 5, createdAt: '2026-09-08T00:00:00Z' } as BuildRecord
  const removed = { ...old, sequence: 6, artifactRemovedAt: '2026-09-08T00:02:00Z' } as BuildRecord
  const newer = { id: 'two', sequence: 0, createdAt: '2026-09-08T00:01:00Z' } as BuildRecord
  expect(
    mergeBuildHistory([removed], [{ record: old }, { record: newer }] as BuildUpdate[])
  ).toEqual([newer, removed])
})
