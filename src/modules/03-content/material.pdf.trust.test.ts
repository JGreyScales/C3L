import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createContentTables,
  openContentDatabase,
} from './content.database'

import { isPdfStorageTrusted } from './material.pdf.trust'
import { getLearningPdfBytes } from './material.service'

describe('PDF storage trust boundary', () => {
  test('accepts an isolated in-memory database', () => {
    const database = openContentDatabase(':memory:')

    try {
      createContentTables(database)
      expect(isPdfStorageTrusted(database)).toBe(true)
    } finally {
      database.close()
    }
  })

  test('rejects a database with an attached database', () => {
    const database = openContentDatabase(':memory:')

    try {
      database.exec("ATTACH DATABASE ':memory:' AS extra")

      expect(isPdfStorageTrusted(database)).toBe(false)

      expect(() =>
        getLearningPdfBytes(
          'course-a', 'module-a', 'material-a', database,
        ),
      ).toThrow('Trusted PDF storage unavailable')
    } finally {
      database.close()
    }
  })

  test('fails closed when the database is closed', () => {
    const database = openContentDatabase(':memory:')
    database.close()

    expect(isPdfStorageTrusted(database)).toBe(false)
  })

  test('rejects unverified persistent databases', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'c3l-pdf-trust-'),
    )

    try {
      const database = openContentDatabase(
        join(directory, 'content.sqlite'),
      )

      try {
        createContentTables(database)

        expect(isPdfStorageTrusted(database)).toBe(false)

        expect(() =>
          getLearningPdfBytes(
            'course-a', 'module-a', 'material-a', database,
          ),
        ).toThrow('Trusted PDF storage unavailable')
      } finally {
        database.close()
      }
    } finally {
      await rm(directory, {
        recursive: true,
        force: true,
      })
    }
  })
})
