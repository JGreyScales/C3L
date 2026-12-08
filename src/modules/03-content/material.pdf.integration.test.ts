import { describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createContentTables,
  openContentDatabase,
  saveModuleToDatabase,
  getMaterialsFromDatabase,
} from './content.database'

import { createMaterialUploadRoutes } from './material.upload.routes'
import { getLearningPdfBytes } from './material.service'
import { isPdfStorageTrusted } from './material.pdf.trust'
import { MAX_MATERIAL_SIZE } from './material.validation'

import { testPdf } from './material.pdf.test-fixture'

const pdfBytes = new TextEncoder().encode(testPdf())

async function createFixture(persistent = false) {
  const directory = await mkdtemp(
    join(tmpdir(), 'c3l-pdf-integration-'),
  )

  const database = openContentDatabase(
    persistent ? join(directory, 'content.sqlite') : ':memory:',
  )

  createContentTables(database)

  saveModuleToDatabase(database, {
    id: 'module-a',
    courseId: 'course-a',
    title: 'PDF Integration',
    createdAt: new Date().toISOString(),
    published: true,
    visibility: 'visible',
  })

  return {
    database,
    directory,
    async cleanup() {
      database.close()
      await rm(directory, { recursive: true, force: true })
    },
  }
}

function createRequest(
  bytes: Uint8Array<ArrayBuffer> = pdfBytes,
  courseId = 'course-a',
  moduleId = 'module-a',
  mimeType = 'application/pdf',
  filename = 'lecture.pdf',
): Request {
  const form = new FormData()

  form.append(
    'file',
    new File([bytes], filename, { type: mimeType }),
  )

  return new Request(
    `http://localhost/api/courses/${courseId}/modules/${moduleId}/materials`,
    { method: 'POST', body: form },
  )
}

describe('Guarded PDF BLOB upload integration', () => {
  test('uploads and retrieves exact bytes without creating a file', async () => {
    const fixture = await createFixture()

    try {
      const router = createMaterialUploadRoutes({
        database: fixture.database,
        uploadDirectory: fixture.directory,
        authorizeInstructor: () => true,
        pdfBlobStorage: true,
        hideStorageFilename: true,
      })

      const response = await router.handle(createRequest())

      expect(response.status).toBe(201)

      const body = (await response.json()) as {
        material: {
          id: string
          filename: string
          size: number
          storedFilename?: string
        }
      }

      expect(body.material.filename).toBe('lecture.pdf')
      expect(body.material.size).toBe(pdfBytes.byteLength)
      expect(body.material.storedFilename).toBeUndefined()

      expect(
        getLearningPdfBytes(
          'course-a',
          'module-a',
          body.material.id,
          fixture.database,
        ),
      ).toEqual(pdfBytes)

      expect(await readdir(fixture.directory)).toEqual([])

      expect(
        getMaterialsFromDatabase(
          fixture.database, 'course-a', 'module-a',
        ),
      ).toHaveLength(1)
    } finally {
      await fixture.cleanup()
    }
  })

  test('rejects unauthorized PDF uploads', async () => {
    const fixture = await createFixture()

    try {
      const router = createMaterialUploadRoutes({
        database: fixture.database,
        uploadDirectory: fixture.directory,
        authorizeInstructor: () => false,
        pdfBlobStorage: true,
      })

      const response = await router.handle(createRequest())

      expect(response.status).toBe(403)

      expect(
        getMaterialsFromDatabase(
          fixture.database, 'course-a', 'module-a',
        ),
      ).toEqual([])

      expect(await readdir(fixture.directory)).toEqual([])
    } finally {
      await fixture.cleanup()
    }
  })

  test.each([
    ['wrong-course', 'module-a'],
    ['course-a', 'wrong-module'],
  ])('rejects incorrect parent: %s / %s', async (courseId, moduleId) => {
    const fixture = await createFixture()

    try {
      const router = createMaterialUploadRoutes({
        database: fixture.database,
        uploadDirectory: fixture.directory,
        authorizeInstructor: () => true,
        pdfBlobStorage: true,
      })

      const response = await router.handle(
        createRequest(pdfBytes, courseId, moduleId),
      )

      expect(response.status).toBe(404)
      expect(await readdir(fixture.directory)).toEqual([])

      expect(
        getMaterialsFromDatabase(
          fixture.database, 'course-a', 'module-a',
        ),
      ).toEqual([])
    } finally {
      await fixture.cleanup()
    }
  })

  test('rejects invalid PDF signatures', async () => {
    const fixture = await createFixture()

    try {
      const router = createMaterialUploadRoutes({
        database: fixture.database,
        uploadDirectory: fixture.directory,
        authorizeInstructor: () => true,
        pdfBlobStorage: true,
      })

      const response = await router.handle(
        createRequest(new TextEncoder().encode('Not a PDF')),
      )

      expect(response.status).toBe(400)
      expect(await readdir(fixture.directory)).toEqual([])

      expect(
        getMaterialsFromDatabase(
          fixture.database, 'course-a', 'module-a',
        ),
      ).toEqual([])
    } finally {
      await fixture.cleanup()
    }
  })

  test('rejects oversized PDF content', async () => {
    const fixture = await createFixture()

    try {
      const router = createMaterialUploadRoutes({
        database: fixture.database,
        uploadDirectory: fixture.directory,
        authorizeInstructor: () => true,
        pdfBlobStorage: true,
      })

      const bytes = new Uint8Array(MAX_MATERIAL_SIZE + 1)
      bytes.set(pdfBytes)

      const response = await router.handle(createRequest(bytes))

      expect(response.status).toBe(400)
      expect(await readdir(fixture.directory)).toEqual([])

      expect(
        getMaterialsFromDatabase(
          fixture.database, 'course-a', 'module-a',
        ),
      ).toEqual([])
    } finally {
      await fixture.cleanup()
    }
  })

  test('rejects unverified persistent storage without fallback', async () => {
    const fixture = await createFixture(true)

    try {
      expect(isPdfStorageTrusted(fixture.database)).toBe(false)

      const before = (await readdir(fixture.directory)).sort()

      const router = createMaterialUploadRoutes({
        database: fixture.database,
        uploadDirectory: fixture.directory,
        authorizeInstructor: () => true,
        pdfBlobStorage: true,
      })

      const response = await router.handle(createRequest())

      expect(response.status).toBe(503)

      expect(await response.json()).toEqual({
        error: 'Trusted PDF storage unavailable',
      })

      expect(
        getMaterialsFromDatabase(
          fixture.database, 'course-a', 'module-a',
        ),
      ).toEqual([])

      expect(
        (await readdir(fixture.directory)).sort(),
      ).toEqual(before)

      expect(() =>
        getLearningPdfBytes(
          'course-a', 'module-a', 'missing', fixture.database,
        ),
      ).toThrow('Trusted PDF storage unavailable')
    } finally {
      await fixture.cleanup()
    }
  })

  test('rolls back metadata when binary persistence fails', async () => {
    const fixture = await createFixture()

    try {
      fixture.database.exec(`
        CREATE TRIGGER reject_pdf_content
        BEFORE INSERT ON learning_material_contents
        BEGIN
          SELECT RAISE(ABORT, 'Forced binary failure');
        END
      `)

      const router = createMaterialUploadRoutes({
        database: fixture.database,
        uploadDirectory: fixture.directory,
        authorizeInstructor: () => true,
        pdfBlobStorage: true,
      })

      const response = await router.handle(createRequest())

      expect(response.status).toBe(500)

      expect(
        getMaterialsFromDatabase(
          fixture.database, 'course-a', 'module-a',
        ),
      ).toEqual([])

      expect(
        fixture.database.query(
          'SELECT material_id FROM learning_material_contents',
        ).all(),
      ).toEqual([])

      expect(await readdir(fixture.directory)).toEqual([])
    } finally {
      await fixture.cleanup()
    }
  })

  test.each([
    ['application/msword', 'lecture.doc'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'lecture.docx'],
    ['video/mp4', 'lecture.mp4'],
    ['video/webm', 'lecture.webm'],
  ])('preserves legacy uploads for %s', async (mimeType, filename) => {
    const fixture = await createFixture()

    try {
      const router = createMaterialUploadRoutes({
        database: fixture.database,
        uploadDirectory: fixture.directory,
        authorizeInstructor: () => true,
        pdfBlobStorage: true,
      })

      const response = await router.handle(
        createRequest(
          new Uint8Array([1, 2, 3]),
          'course-a',
          'module-a',
          mimeType,
          filename,
        ),
      )

      expect(response.status).toBe(201)

      const body = (await response.json()) as {
        material: {
          id: string
          filename: string
          size: number
          storedFilename?: string
        }
      }

      expect(typeof body.material.storedFilename).toBe('string')
      expect(body.material.storedFilename).toBeTruthy()

      expect(
        await Bun.file(
          join(
            fixture.directory,
            body.material.storedFilename ?? '',
          ),
        ).exists(),
      ).toBe(true)

      expect(
        fixture.database.query(
          'SELECT material_id FROM learning_material_contents',
        ).all(),
      ).toEqual([])
    } finally {
      await fixture.cleanup()
    }
  })
})
