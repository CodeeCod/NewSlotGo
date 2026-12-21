import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp,readdir,rm,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import Database from 'better-sqlite3'

test('SQLite backup command creates a readable private snapshot', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'slotgo-backup-test-'))
  const source = join(directory, 'source.sqlite')
  const backupDir = join(directory, 'snapshots')
  const db = new Database(source)
  db.exec('CREATE TABLE sample(value TEXT)')
  db.prepare('INSERT INTO sample(value) VALUES(?)').run('backup-check')
  db.close()

  try {
    const result = spawnSync(process.execPath, ['script/backup.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {...process.env, SLOTGO_DB: source, SLOTGO_BACKUP_DIR: backupDir},
    })
    assert.equal(result.status, 0, result.stderr || result.stdout)

    const files = await readdir(backupDir)
    assert.equal(files.length, 1)
    assert.match(files[0], /^slotgo-.*\.sqlite$/)

    const backupPath = join(backupDir, files[0])
    const backupStat = await stat(backupPath)
    assert.equal(backupStat.mode & 0o777, 0o600)

    const backup = new Database(backupPath, {readonly: true, fileMustExist: true})
    assert.equal((backup.prepare('SELECT value FROM sample').get() as {value: string}).value, 'backup-check')
    backup.close()
  } finally {
    await rm(directory, {recursive: true, force: true})
  }
})
