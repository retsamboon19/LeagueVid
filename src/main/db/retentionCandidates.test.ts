import { beforeAll, describe, expect, it } from 'vitest'
import { openTestDatabase } from './testDatabase'
import * as repo from './repository'

beforeAll(openTestDatabase)

describe('retention candidate sizes', () => {
  it('reuses the duration-probe size for imported videos', () => {
    const filePath = 'G:\\recordings\\cached-import.mp4'
    const sizeBytes = 1_234_567_890
    repo.setCachedVideoDuration(filePath, sizeBytes, 31 * 60_000)
    const video = repo.insertVideo({
      filePath,
      fileName: 'cached-import.mp4',
      durationMs: 31 * 60_000,
      source: 'imported'
    })

    const candidate = repo
      .listRetentionCandidates()
      .find((entry) => entry.videoId === video.id)

    expect(candidate?.sizeBytes).toBe(sizeBytes)
  })
})
