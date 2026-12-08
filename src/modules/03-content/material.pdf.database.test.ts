
import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'bun:sqlite'

import {
  createContentTables,
  openContentDatabase,
  saveModuleToDatabase,
  saveMaterialToDatabase,
  savePdfMaterialToDatabase,
  getPdfMaterialFromDatabase,
  getMaterialsFromDatabase,
} from './content.database'

import type { LearningMaterial } from './material.model'
import {
  MAX_MATERIAL_SIZE,
  validatePdfBytes,
} from './material.validation'

import { testPdf } from './material.pdf.test-fixture'

const pdfBytes = new TextEncoder().encode(testPdf())

function createTestDatabase(path = ':memory:'): Database {
  const database = openContentDatabase(path)
  createContentTables(database)
  return database
}

function seedModule(
  database: Database,
  courseId = 'course-a',
  moduleId = 'module-a',
): void {
  saveModuleToDatabase(database, {
    id: moduleId,
    courseId,
    title: 'Learning Module',
    createdAt: new Date().toISOString(),
    published: true,
    visibility: 'visible',
  })
}

function createMaterial(
  overrides: Partial<LearningMaterial> = {},
): LearningMaterial {
  return {
    id: crypto.randomUUID(),
    courseId: 'course-a',
    moduleId: 'module-a',
    filename: 'lecture.pdf',
    storedFilename: crypto.randomUUID(),
    size: pdfBytes.byteLength,
    mimeType: 'application/pdf',
    uploadedAt: new Date().toISOString(),
    ...overrides,
  }
}

describe('PDF binary validation', () => {
  test('accepts a bounded, structurally valid PDF', () => {
    expect(validatePdfBytes(pdfBytes)).toBeNull()
  })

  test('rejects empty content', () => {
    expect(validatePdfBytes(new Uint8Array())).not.toBeNull()
  })

  test('rejects incorrect PDF signatures', () => {
    expect(
      validatePdfBytes(new TextEncoder().encode('Not a PDF')),
    ).not.toBeNull()
  })

  test.each([
    '%PDF-1.4\n',
    testPdf().replace('%%EOF', ''),
    testPdf().replace(/startxref\n[0-9]+/, 'startxref\n9999999'),
  ])('rejects structurally incomplete PDF content', (text) => {
    expect(validatePdfBytes(new TextEncoder().encode(text))).toBe('Invalid PDF file structure')
  })

  test('rejects oversized content', () => {
    const bytes = new Uint8Array(MAX_MATERIAL_SIZE + 1)
    bytes.set(pdfBytes)

    expect(validatePdfBytes(bytes)).not.toBeNull()
  })
})

describe('SQLite PDF binary persistence', () => {
  test('persists metadata and exact binary bytes', () => {
    const database = createTestDatabase()

    try {
      seedModule(database)
      const material = createMaterial()

      savePdfMaterialToDatabase(database, material, pdfBytes)

      expect(
        getMaterialsFromDatabase(
          database, 'course-a', 'module-a',
        ),
      ).toEqual([material])

      expect(
        getPdfMaterialFromDatabase(
          database, 'course-a', 'module-a', material.id,
        ),
      ).toEqual(pdfBytes)
    } finally {
      database.close()
    }
  })

  test('rejects retrieval through another course', () => {
    const database = createTestDatabase()

    try {
      seedModule(database)
      seedModule(database, 'course-b', 'module-b')
      const material = createMaterial()

      savePdfMaterialToDatabase(database, material, pdfBytes)

      expect(
        getPdfMaterialFromDatabase(
          database, 'course-b', 'module-b', material.id,
        ),
      ).toBeNull()
    } finally {
      database.close()
    }
  })

  test('rejects retrieval through another module', () => {
    const database = createTestDatabase()

    try {
      seedModule(database)
      seedModule(database, 'course-a', 'module-b')
      const material = createMaterial()

      savePdfMaterialToDatabase(database, material, pdfBytes)

      expect(
        getPdfMaterialFromDatabase(
          database, 'course-a', 'module-b', material.id,
        ),
      ).toBeNull()
    } finally {
      database.close()
    }
  })

  test('returns null for unknown material IDs', () => {
    const database = createTestDatabase()

    try {
      seedModule(database)

      expect(
        getPdfMaterialFromDatabase(
          database, 'course-a', 'module-a', 'missing',
        ),
      ).toBeNull()
    } finally {
      database.close()
    }
  })

  test('preserves legacy metadata without binary fallback', () => {
    const database = createTestDatabase()

    try {
      seedModule(database)
      const material = createMaterial()

      saveMaterialToDatabase(database, material)

      expect(
        getMaterialsFromDatabase(
          database, 'course-a', 'module-a',
        ),
      ).toEqual([material])

      expect(
        getPdfMaterialFromDatabase(
          database, 'course-a', 'module-a', material.id,
        ),
      ).toBeNull()
    } finally {
      database.close()
    }
  })

  test('rejects metadata size mismatch', () => {
    const database = createTestDatabase()

    try {
      seedModule(database)
      const material = createMaterial({
        size: pdfBytes.byteLength + 1,
      })

      expect(() =>
        savePdfMaterialToDatabase(database, material, pdfBytes),
      ).toThrow()

      expect(
        getMaterialsFromDatabase(
          database, 'course-a', 'module-a',
        ),
      ).toEqual([])
    } finally {
      database.close()
    }
  })

  test('rejects non-PDF material metadata', () => {
    const database = createTestDatabase()

    try {
      seedModule(database)
      const material = createMaterial({
        mimeType: 'video/mp4',
      })

      expect(() =>
        savePdfMaterialToDatabase(database, material, pdfBytes),
      ).toThrow()

      expect(
        getMaterialsFromDatabase(
          database, 'course-a', 'module-a',
        ),
      ).toEqual([])
    } finally {
      database.close()
    }
  })

  test('rolls back metadata when binary insertion fails', () => {
    const database = createTestDatabase()

    try {
      seedModule(database)
      const material = createMaterial()

      database.exec(`
        CREATE TRIGGER reject_pdf_content
        BEFORE INSERT ON learning_material_contents
        BEGIN
          SELECT RAISE(ABORT, 'Forced binary insertion failure');
        END
      `)

      expect(() =>
        savePdfMaterialToDatabase(database, material, pdfBytes),
      ).toThrow()

      expect(
        getMaterialsFromDatabase(
          database, 'course-a', 'module-a',
        ),
      ).toEqual([])

      expect(
        getPdfMaterialFromDatabase(
          database, 'course-a', 'module-a', material.id,
        ),
      ).toBeNull()
    } finally {
      database.close()
    }
  })

  test('preserves exact PDF bytes after reopening SQLite', async () => {
    const directory = await mkdtemp(
      join(tmpdir(), 'c3l-pdf-blob-'),
    )

    const path = join(directory, 'content.sqlite')
    const material = createMaterial()

    try {
      const firstDatabase = createTestDatabase(path)

      try {
        seedModule(firstDatabase)

        savePdfMaterialToDatabase(
          firstDatabase, material, pdfBytes,
        )
      } finally {
        firstDatabase.close()
      }

      const reopenedDatabase = createTestDatabase(path)

      try {
        expect(
          getMaterialsFromDatabase(
            reopenedDatabase, 'course-a', 'module-a',
          ),
        ).toEqual([material])

        expect(
          getPdfMaterialFromDatabase(
            reopenedDatabase,
            'course-a',
            'module-a',
            material.id,
          ),
        ).toEqual(pdfBytes)
      } finally {
        reopenedDatabase.close()
      }
    } finally {
      await rm(directory, {
        recursive: true,
        force: true,
      })
    }
  })
})

test('SQL excludes an oversized BLOB even if a stored row bypassed its size constraint', () => {
  const database = createTestDatabase()
  try {
    seedModule(database)
    const material = createMaterial({ size: MAX_MATERIAL_SIZE + 1 })
    saveMaterialToDatabase(database, material)
    const insert = database.query(
      'INSERT INTO learning_material_contents (material_id, content) VALUES (?, zeroblob(?))',
    )
    expect(() => insert.run(material.id, material.size)).toThrow()
    database.exec('PRAGMA ignore_check_constraints = ON')
    insert.run(material.id, material.size)
    database.exec('PRAGMA ignore_check_constraints = OFF')
    expect(database.query('SELECT length(content) AS size FROM learning_material_contents').get())
      .toEqual({ size: material.size })
    expect(getPdfMaterialFromDatabase(database, material.courseId, material.moduleId, material.id))
      .toBeNull()
  } finally {
    database.close()
  }
})
