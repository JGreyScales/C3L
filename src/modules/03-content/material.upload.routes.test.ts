
import { mkdtemp, readdir, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, test } from 'bun:test'
import { getMaterialsFromDatabase } from './content.database'
import type { LearningMaterial } from './material.model'
import { testPdf } from './material.pdf.test-fixture'
import { createLearningModule, getContentDatabase } from './module.service'
import { createMaterialUploadRoutes } from './material.upload.routes'
import { MAX_MATERIAL_SIZE } from './material.validation'

const testDirectory = await mkdtemp(join(tmpdir(), 'c3l-upload-test-'))
afterAll(() => rm(testDirectory, { recursive: true, force: true }))
// This authorizer exists only in the isolated test harness.
const materialUploadRoutes = createMaterialUploadRoutes({
  authorizeInstructor: () => true,
  uploadDirectory: testDirectory,
})

test.each(['missing', 'false', 'throws'] as const)(
  'upload authorization fails closed: %s', async (mode) => {
    const directory = await mkdtemp(join(tmpdir(), 'c3l-denied-'))
    try {
      const courseId = `denied-${crypto.randomUUID()}`
      const module = createLearningModule({ courseId, title: 'Protected' })
      const router = createMaterialUploadRoutes({
        uploadDirectory: directory,
        authorizeInstructor: mode === 'missing' ? undefined : () => {
          if (mode === 'throws') throw new Error('Authorization unavailable')
          return false
        },
      })
      for (const forged of [false, true]) {
        const request = new Request(`http://localhost/api/courses/${courseId}/modules/${module.id}/materials`, {
          method: 'POST',
          headers: forged ? { 'x-user-role': 'instructor' } : {},
          body: 'not multipart',
        })
        const response = await router.handle(request)
        expect(response.status).toBe(403)
        expect(await response.json()).toEqual({ error: 'Instructor authorization required.' })
        expect(request.bodyUsed).toBe(false)
        expect(await readdir(directory)).toEqual([])
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  },
)

test.each([
  [0, 'Uploaded file cannot be empty'],
  [MAX_MATERIAL_SIZE + 1, 'Uploaded file is too large'],
] as const)('rejects a PDF of size %s without saving it', async (size, error) => {
  const directory = await mkdtemp(join(tmpdir(), 'c3l-size-'))
  try {
    const courseId = `size-${crypto.randomUUID()}`
    const module = createLearningModule({ courseId, title: 'Size validation' })
    const router = createMaterialUploadRoutes({ authorizeInstructor: () => true, uploadDirectory: directory })
    const form = new FormData()
    form.append('file', new File([new Uint8Array(size)], 'lecture.pdf', { type: 'application/pdf' }))
    const response = await router.handle(new Request(
      `http://localhost/api/courses/${courseId}/modules/${module.id}/materials`,
      { method: 'POST', body: form },
    ))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error })
    expect(await readdir(directory)).toEqual([])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

// These tests check if learning materials can be uploaded correctly.
describe('M03-FR-003: Learning-material uploads', () => {
  test.each([
    ['lecture.pdf', 'application/pdf', testPdf(), 503, 'Trusted PDF storage unavailable'],
    ['lecture.doc', 'application/msword', testPdf(), 400, 'PDF uploads require the application/pdf media type'],
    ['lecture.webm', 'video/webm', ' '.repeat(1023) + testPdf(), 400, 'PDF uploads require the application/pdf media type'],
  ] as const)('rejects %s (%s) without writing a file or metadata', async (filename, mime, bytes, status, error) => {
    const courseId = crypto.randomUUID()
    const module = createLearningModule({ courseId, title: 'Protected materials' })
    const form = new FormData()
    form.set('file', new File([bytes], filename, { type: mime }))
    const response = await materialUploadRoutes.handle(new Request(
      `http://localhost/api/courses/${courseId}/modules/${module.id}/materials`,
      { method: 'POST', body: form },
    ))
    expect(response.status).toBe(status)
    expect(await response.json()).toEqual({ error })
    expect(await readdir(testDirectory)).toEqual([])
    expect(getMaterialsFromDatabase(getContentDatabase(), courseId, module.id)).toEqual([])
  })

  test('rejects a mislabeled .PDF that Bun parses as application/pdf without saving it', async () => {
    const courseId = crypto.randomUUID()
    const module = createLearningModule({ courseId, title: 'Protected materials' })
    const form = new FormData()
    form.set('file', new File(['not a PDF header'], 'lecture.PDF', { type: 'video/mp4' }))
    const request = new Request(
      `http://localhost/api/courses/${courseId}/modules/${module.id}/materials`,
      { method: 'POST', body: form },
    )

    expect(await request.clone().text()).toContain('Content-Type: video/mp4')
    // Bun infers File.type from the filename when parsing this multipart upload.
    const parsed = (await request.clone().formData()).get('file')
    expect(parsed).toBeInstanceOf(File)
    expect((parsed as File).type).toBe('application/pdf')

    const response = await materialUploadRoutes.handle(request)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'Trusted PDF storage unavailable' })
    expect(await readdir(testDirectory)).toEqual([])
    expect(getMaterialsFromDatabase(getContentDatabase(), courseId, module.id)).toEqual([])
  })


  test.each([
    ['lecture.doc', 'application/msword'],
    ['lecture.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['lecture.mp4', 'video/mp4'],
    ['lecture.webm', 'video/webm'],
  ])('persists supported non-PDF upload %s and its metadata', async (filename, mimeType) => {
    const courseId = crypto.randomUUID()
    const module = createLearningModule({ courseId, title: 'Week 1 Materials' })
    const bytes = 'Sample non-PDF content'
    const form = new FormData()
    form.set('file', new File([bytes], filename, { type: mimeType }))
    const response = await materialUploadRoutes.handle(new Request(
      `http://localhost/api/courses/${courseId}/modules/${module.id}/materials`,
      { method: 'POST', body: form },
    ))
    expect(response.status).toBe(201)
    const { material } = (await response.json()) as { material: LearningMaterial }
    const filePath = join(testDirectory, material.storedFilename)
    try {
      expect(material).toMatchObject({ filename, mimeType, courseId, moduleId: module.id })
      expect(await Bun.file(filePath).text()).toBe(bytes)
      expect(getMaterialsFromDatabase(getContentDatabase(), courseId, module.id)).toEqual([material])
    } finally {
      await unlink(filePath)
    }
  })

  test('rejects an unsupported file upload', async () => {
    // Create a unique course ID for this test.
    const courseId = `upload-test-${crypto.randomUUID()}`

    // Create a module that belongs to this course.
    const module = createLearningModule({
      courseId,
      title: 'Week 2 Materials',
    })

    // Create an unsupported executable file.
    const file = new File(
      ['This is not a learning document'],
      'program.exe',
      { type: 'application/x-msdownload' },
    )

    // Add the file to the upload form.
    const form = new FormData()
    form.append('file', file)

    // Try to upload the unsupported file.
    const response = await materialUploadRoutes.handle(
      new Request(
        `http://localhost/api/courses/${courseId}/modules/${module.id}/materials`,
        {
          method: 'POST',
          body: form,
        },
      ),
    )

    // The server should reject the unsupported file.
    expect(response.status).toBe(400)

    // Check that the error message is correct.
    expect(await response.json()).toEqual({
      error: 'Unsupported file type',
    })
  })


  test('rejects an upload when no file is provided', async () => {
    // Create a unique course for this test.
    const courseId = `upload-test-${crypto.randomUUID()}`

    // Create a module that belongs to this course.
    const module = createLearningModule({
      courseId,
      title: 'Week 3 Materials',
    })

    // Create an empty form without adding a file.
    const form = new FormData()
    form.append('description', 'No file attached')

    // Send the form to the upload endpoint.
    const response = await materialUploadRoutes.handle(
      new Request(
        `http://localhost/api/courses/${courseId}/modules/${module.id}/materials`,
        {
          method: 'POST',
          body: form,
        },
      ),
    )

    // The API should reject the request.
    expect(response.status).toBe(400)

    // Check that the error message explains the problem.
    expect(await response.json()).toEqual({
      error: 'A file is required',
    })
  })


  test('rejects an upload to a nonexistent module', async () => {
    // Create a unique course ID.
    const courseId = `upload-test-${crypto.randomUUID()}`

    // Use a module ID that does not exist.
    const moduleId = crypto.randomUUID()

    // Create a sample PDF file.
    const file = new File(
      ['%PDF-1.4\nTest PDF content'],
      'lecture.pdf',
      { type: 'application/pdf' },
    )

    // Add the PDF to the upload form.
    const form = new FormData()
    form.append('file', file)

    // Try uploading to the nonexistent module.
    const response = await materialUploadRoutes.handle(
      new Request(
        `http://localhost/api/courses/${courseId}/modules/${moduleId}/materials`,
        {
          method: 'POST',
          body: form,
        },
      ),
    )

    // The API should return 404 because the module does not exist.
    expect(response.status).toBe(404)

    // Check that the error message is correct.
    expect(await response.json()).toEqual({
      error: 'Learning module not found',
    })
  })


  test('rejects an upload when the module belongs to another course', async () => {
    // Create two different course IDs.
    const firstCourseId = `course-one-${crypto.randomUUID()}`
    const secondCourseId = `course-two-${crypto.randomUUID()}`

    // Create a module that belongs to the first course.
    const module = createLearningModule({
      courseId: firstCourseId,
      title: 'Week 4 Materials',
    })

    // Create a sample PDF file.
    const file = new File(
      ['%PDF-1.4\nTest PDF content'],
      'lecture.pdf',
      { type: 'application/pdf' },
    )

    // Add the PDF file to the form.
    const form = new FormData()
    form.append('file', file)

    // Try uploading using the second course ID.
    const response = await materialUploadRoutes.handle(
      new Request(
        `http://localhost/api/courses/${secondCourseId}/modules/${module.id}/materials`,
        {
          method: 'POST',
          body: form,
        },
      ),
    )

    // The API should reject the incorrect course-module association.
    expect(response.status).toBe(404)

    // Check that the error message is correct.
    expect(await response.json()).toEqual({
      error: 'Learning module not found',
    })
  })

})
