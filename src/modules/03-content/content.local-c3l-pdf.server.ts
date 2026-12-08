import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContentTables, openContentDatabase } from './content.database'
import { assertFullC3lPdfOptIn } from './content.local-bootstrap'
import { startLocalC3l } from './content.local-c3l.server'

async function start() {
  assertFullC3lPdfOptIn()

  const uploadDirectory = await mkdtemp(join(tmpdir(), 'c3l-full-demo-materials-'))
  try {
    const database = openContentDatabase(':memory:')
    try {
      createContentTables(database)
      const server = await startLocalC3l({ database, uploadDirectory })
      console.log('[C3L PDF demo] Module 3 content is disposable. Course assignments are development only.')
      await new Promise<void>((resolve) => {
        function stop() {
          process.off('SIGINT', stop)
          process.off('SIGTERM', stop)
          resolve()
        }
        process.on('SIGINT', stop)
        process.on('SIGTERM', stop)
      })
      await server.stop(true)
    } finally {
      database.close()
    }
  } finally {
    await rm(uploadDirectory, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  try {
    await start()
  } catch (error) {
    console.error('[C3L PDF demo]', (error as Error).message)
    process.exitCode = 1
  }
}
