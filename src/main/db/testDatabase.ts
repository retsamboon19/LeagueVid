import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { closeDb, initDb } from './index'

// Each suite owns the database and its recovery files together.
export async function openTestDatabase(): Promise<() => void> {
  const dir = mkdtempSync(join(tmpdir(), 'leaguevid-test-'))
  await initDb(join(dir, 'leaguevid.db'))
  return () => {
    closeDb()
    rmSync(dir, { recursive: true, force: true })
  }
}
