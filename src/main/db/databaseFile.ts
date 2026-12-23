import { randomUUID } from 'crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import type { Database, SqlJsStatic } from 'sql.js'

export type ConfirmRecovery = (filePath: string, hasBackup: boolean) => boolean
export class RecoveryCancelled extends Error {}

function readIfPresent(path: string): Buffer | undefined {
  try {
    return readFileSync(path)
  } catch (error) {
    // Access denied and other I/O failures must never trigger a new library.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function openChecked(SQL: SqlJsStatic, bytes: Buffer): Database | null {
  // sql.js accepts arbitrary bytes at construction and treats a zero-length
  // file as a new database. Force SQLite to read the pages before migration.
  if (bytes.toString('latin1', 0, 16) !== 'SQLite format 3\0') return null
  let candidate: Database | undefined
  try {
    candidate = new SQL.Database(bytes)
    const check = candidate.exec('PRAGMA quick_check(1)')[0]?.values[0]?.[0]
    if (check === 'ok') {
      const tables = candidate.exec(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('videos', 'settings')"
      )[0]?.values
      if (tables?.length === 2) return candidate
    }
  } catch (error) {
    candidate?.close()
    if (/file is not a database|malformed|unsupported file format/i.test((error as Error).message)) {
      return null
    }
    throw error
  }
  candidate.close()
  return null
}

function preserveDamaged(path: string, bytes: Buffer): void {
  writeFileSync(`${path}.damaged-${randomUUID()}`, bytes, {
    flag: 'wx', mode: 0o600, flush: true
  })
}

export function loadDatabase(
  SQL: SqlJsStatic,
  path: string,
  confirmRecovery?: ConfirmRecovery
): { database: Database; original?: Buffer } {
  const original = readIfPresent(path)
  if (original) {
    const database = openChecked(SQL, original)
    if (database) return { database, original }
  }

  const backupPath = `${path}.last-good.bak`
  const backup = readIfPresent(backupPath)
  if (!original && !backup) return { database: new SQL.Database() }

  const restored = backup && openChecked(SQL, backup)
  try {
    // Non-interactive tools must never silently reset a user's database.
    if (!confirmRecovery) throw new Error(`Database recovery required for ${path}`)
    if (!confirmRecovery(path, !!restored)) throw new RecoveryCancelled()
    if (original) preserveDamaged(path, original)
    if (backup && !restored) preserveDamaged(backupPath, backup)
    return { database: restored ?? new SQL.Database() }
  } catch (error) {
    restored?.close()
    throw error
  }
}

function replaceFile(path: string, bytes: Uint8Array): void {
  // Keep the current file intact until the new one is flushed. A sibling
  // temporary file keeps the rename on the same volume, including on Windows.
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

export function saveDatabase(path: string, database: Database, original?: Buffer): void {
  const bytes = database.export()
  const unchanged = original?.equals(bytes)
  if (!unchanged) replaceFile(path, bytes)

  // Keep an independent copy. A failed backup must not turn a successful
  // primary save into an error or remove the previous backup.
  const backupPath = `${path}.last-good.bak`
  try {
    if (!unchanged || !readIfPresent(backupPath)?.equals(bytes)) replaceFile(backupPath, bytes)
  } catch (error) {
    console.warn('[db] Could not refresh the library backup', (error as NodeJS.ErrnoException).code)
  }
}
