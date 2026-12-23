import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import initSqlJs from 'sql.js'
import { RecoveryCancelled } from './databaseFile'
import { closeDb, flushPersist, getDb, initDb, queryOne, run } from './index'
import { getRecordingSettings } from './repository'

vi.mock('fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('fs')>()
  return { ...fs, renameSync: vi.fn(fs.renameSync) }
})

let dir: string
let path: string
let backup: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'leaguevid-recovery-'))
  path = join(dir, 'leaguevid.db')
  backup = `${path}.last-good.bak`
})

afterEach(() => {
  vi.mocked(renameSync).mockClear()
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

async function seedLibrary(): Promise<void> {
  await initDb(path)
  run("INSERT INTO settings (key, value) VALUES ('example', 'saved')")
  closeDb()
}

function savedSetting(): unknown {
  return queryOne("SELECT value FROM settings WHERE key = 'example'")?.value
}

describe('library file recovery', () => {
  it('keeps a flushed backup and avoids replacing an unchanged database on startup', async () => {
    await seedLibrary()
    expect(readFileSync(backup).equals(readFileSync(path))).toBe(true)
    const before = statSync(path, { bigint: true })
    await initDb(path)
    expect(savedSetting()).toBe('saved')
    expect(statSync(path, { bigint: true }).ino).toBe(before.ino)
  })

  it('leaves a zero-filled library untouched on quit and can retry in the same process', async () => {
    const damaged = Buffer.alloc(2_998_272)
    writeFileSync(path, damaged)
    await expect(initDb(path)).rejects.toThrow(/recovery required/)
    await expect(initDb(path, { confirmRecovery: () => false })).rejects.toBeInstanceOf(
      RecoveryCancelled
    )
    expect(getDb).toThrow(/not initialized/)
    flushPersist()
    expect(readdirSync(dir)).toEqual(['leaguevid.db'])
    expect(readFileSync(path).equals(damaged)).toBe(true)

    const confirm = vi.fn(() => true)
    await initDb(path, { confirmRecovery: confirm })
    expect(confirm).toHaveBeenCalledWith(path, false)
    expect(getRecordingSettings().enabled).toBeTypeOf('boolean')
    const preserved = readdirSync(dir).find((name) => name.startsWith('leaguevid.db.damaged-'))
    expect(readFileSync(join(dir, preserved!)).equals(damaged)).toBe(true)
    closeDb()
    await initDb(path)
    expect(queryOne('PRAGMA quick_check')).toEqual({ quick_check: 'ok' })
  })

  it.each(['zeroes', 'empty', 'truncated', 'missing'])(
    'can restore a saved library when the primary is %s',
    async (damage) => {
      await seedLibrary()
      const original = readFileSync(path)
      if (damage === 'missing') rmSync(path)
      else if (damage === 'truncated') writeFileSync(path, original.subarray(0, 4096))
      else writeFileSync(path, Buffer.alloc(damage === 'empty' ? 0 : original.length))
      const confirm = vi.fn(() => true)
      await initDb(path, { confirmRecovery: confirm })
      expect(confirm).toHaveBeenCalledWith(path, true)
      expect(savedSetting()).toBe('saved')
      expect(getRecordingSettings().enabled).toBeTypeOf('boolean')
      closeDb()
      await initDb(path)
      expect(savedSetting()).toBe('saved')
    }
  )

  it('preserves both damaged copies and rejects an unrelated SQLite backup', async () => {
    writeFileSync(path, 'damaged library')
    const SQL = await initSqlJs()
    const unrelated = new SQL.Database()
    unrelated.run('CREATE TABLE other (id INTEGER)')
    const bytes = unrelated.export()
    unrelated.close()
    writeFileSync(backup, bytes)
    const confirm = vi.fn(() => true)
    await initDb(path, { confirmRecovery: confirm })
    expect(confirm).toHaveBeenCalledWith(path, false)
    const preserved = readdirSync(dir)
      .filter((name) => name.includes('.damaged-'))
      .map((name) => readFileSync(join(dir, name)))
    expect(preserved.some((data) => data.equals(bytes))).toBe(true)
    expect(preserved.some((data) => data.toString() === 'damaged library')).toBe(true)
  })

  it('does not treat a read failure as corruption', async () => {
    mkdirSync(path)
    const confirm = vi.fn(() => true)
    await expect(initDb(path, { confirmRecovery: confirm })).rejects.toThrow()
    expect(confirm).not.toHaveBeenCalled()
    expect(getDb).toThrow(/not initialized/)
    expect(statSync(path).isDirectory()).toBe(true)
  })

  it('keeps both files intact and retries pending writes if Windows blocks replacement', async () => {
    await seedLibrary()
    const onSaveError = vi.fn()
    await initDb(path, { onSaveError })
    const original = readFileSync(path)
    run("UPDATE settings SET value = 'new' WHERE key = 'example'")
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('File is locked'), { code: 'EPERM' })
    })
    flushPersist()
    expect(onSaveError).toHaveBeenCalledWith(path, 'EPERM')
    expect(readFileSync(path).equals(original)).toBe(true)
    expect(readFileSync(backup).equals(original)).toBe(true)
    expect(readdirSync(dir).some((name) => name.endsWith('.tmp'))).toBe(false)

    flushPersist()
    expect(readFileSync(backup).equals(readFileSync(path))).toBe(true)
    closeDb()
    await initDb(path)
    expect(savedSetting()).toBe('new')
  })

  it('does not offer a reset or publish a connection when a migration fails', async () => {
    const SQL = await initSqlJs()
    const incompatible = new SQL.Database()
    incompatible.run('CREATE TABLE settings (wrong TEXT); CREATE TABLE videos (id INTEGER)')
    const bytes = incompatible.export()
    incompatible.close()
    writeFileSync(path, bytes)
    const confirm = vi.fn(() => true)
    await expect(initDb(path, { confirmRecovery: confirm })).rejects.toThrow(/no such column/)
    expect(confirm).not.toHaveBeenCalled()
    expect(getDb).toThrow(/not initialized/)
    expect(readFileSync(path).equals(bytes)).toBe(true)
  })
})
