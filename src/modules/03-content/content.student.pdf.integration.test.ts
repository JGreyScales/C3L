import { expect, mock, test } from 'bun:test'
import { Elysia } from 'elysia'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createIdentityAdapter } from './content.auth'
import {
  createContentTables,
  openContentDatabase,
  saveMaterialToDatabase,
  saveModuleToDatabase,
  updateModulePublicationInDatabase,
  updateModuleVisibilityInDatabase,
} from './content.database'
import { createGuardedStudentPdfReader } from './content.student.pdf.reader'
import {
  createStudentPdfDownloadRoutes,
  createStudentPdfViewRoutes,
} from './content.student.pdf.routes'
import { createStudentResourceRoutes } from './content.student.resources.routes'
import type { LearningMaterial } from './material.model'
import { isPdfStorageTrusted } from './material.pdf.trust'
import { testPdf } from './material.pdf.test-fixture'
import { createMaterialUploadRoutes } from './material.upload.routes'

test('guarded PDF upload, metadata discovery, inline viewing and attachment download', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'c3l-guarded-pdf-actions-'))
  const database = openContentDatabase(':memory:')
  try {
    expect(isPdfStorageTrusted(database)).toBe(true)
    createContentTables(database)
    const courseId = 'course-a'
    const moduleId = 'module-a'
    saveModuleToDatabase(database, {
      id: moduleId,
      courseId,
      title: 'Course PDF',
      published: false,
      visibility: 'hidden',
      createdAt: '2026-12-08T00:00:00.000Z',
    })

    const origin = 'http://localhost:3000'
    const instructor = 'session=instructor-test'
    const student = 'session=student-test'
    const identity = createIdentityAdapter({
      origin,
      async fetcher(_input, init) {
        const cookie = new Headers(init?.headers).get('cookie')
        if (cookie === instructor) {
          return Response.json({ user: { id: 'instructor', role: 'instructor', active: true } })
        }
        if (cookie === student) {
          return Response.json({ user: { id: 'student', role: 'student', active: true } })
        }
        return new Response(null, { status: 401 })
      },
    })
    const readPdf = mock(createGuardedStudentPdfReader(database))
    const dependencies = {
      database,
      identity,
      courses: {
        async getCourse(id: string) {
          return id === courseId || id === 'course-b' ? { id, title: 'Course' } : null
        },
      },
      permissions: {
        async canManage() {
          return false
        },
        async canStudy(user: { id: string }, id: string) {
          return user.id === 'student' && id === courseId
        },
      },
      readPdf,
    }
    // Fetch-only test composition. No application entry point installs the PDF routes.
    const app = new Elysia().group('/03-content', (scope) =>
      scope
        .use(
          createMaterialUploadRoutes({
            database,
            pdfBlobStorage: true,
            hideStorageFilename: true,
            uploadDirectory: directory,
            async authorizeInstructor(request, requestedCourse) {
              const user = await identity.currentUser(request)
              return user?.role === 'instructor' && requestedCourse === courseId
            },
          }),
        )
        .use(createStudentResourceRoutes(dependencies))
        .use(createStudentPdfViewRoutes(dependencies))
        .use(createStudentPdfDownloadRoutes(dependencies)),
    )
    function get(path: string, cookie?: string) {
      return app.handle(new Request(origin + path, { headers: cookie ? { cookie } : {} }))
    }
    const course = `/03-content/api/courses/${courseId}`
    const studentMaterials = `${course}/student/modules/${moduleId}/materials`
    const bytes = new TextEncoder().encode(testPdf())
    function upload(cookie: string) {
      const body = new FormData()
      body.set('file', new File([bytes], 'lecture.pdf', { type: 'application/pdf' }))
      return app.handle(
        new Request(`${origin}${course}/modules/${moduleId}/materials`, {
          method: 'POST',
          headers: { cookie },
          body,
        }),
      )
    }

    expect((await upload(student)).status).toBe(403)
    const uploaded = await upload(instructor)
    expect(uploaded.status).toBe(201)
    const { material } = (await uploaded.json()) as {
      material: Omit<LearningMaterial, 'storedFilename'>
    }
    expect(material).toMatchObject({
      courseId,
      moduleId,
      filename: 'lecture.pdf',
      mimeType: 'application/pdf',
      size: bytes.length,
    })
    expect(material).not.toHaveProperty('storedFilename')
    const counts = () =>
      database
        .query(`
      SELECT (SELECT count(*) FROM learning_materials) AS metadata,
             (SELECT count(*) FROM learning_material_contents) AS contents
    `)
        .get()
    expect(counts()).toEqual({ metadata: 1, contents: 1 })
    database.exec(`
      CREATE TRIGGER reject_pdf BEFORE INSERT ON learning_material_contents
      BEGIN SELECT RAISE(ABORT, 'injected write failure'); END;
    `)
    expect((await upload(instructor)).status).toBe(500)
    database.exec('DROP TRIGGER reject_pdf')
    expect(counts()).toEqual({ metadata: 1, contents: 1 })
    expect(await readdir(directory)).toEqual([])

    for (const action of ['view', 'download']) {
      const url = `${studentMaterials}/${material.id}/${action}`
      expect((await get(url)).status).toBe(401)
      expect((await get(url.replace('/course-a/', '/course-b/'), student)).status).toBe(403)
      expect((await get(url, student)).status).toBe(404)
    }
    updateModuleVisibilityInDatabase(database, courseId, moduleId, 'visible')
    for (const action of ['view', 'download']) {
      expect((await get(`${studentMaterials}/${material.id}/${action}`, student)).status).toBe(404)
    }
    updateModulePublicationInDatabase(database, courseId, moduleId, true)
    updateModuleVisibilityInDatabase(database, courseId, moduleId, 'hidden')
    for (const action of ['view', 'download']) {
      expect((await get(`${studentMaterials}/${material.id}/${action}`, student)).status).toBe(404)
    }
    updateModuleVisibilityInDatabase(database, courseId, moduleId, 'visible')
    expect((await get(`${studentMaterials}/missing/view`, student)).status).toBe(404)
    expect(readPdf).not.toHaveBeenCalled()

    const legacy = { ...material, id: 'legacy', filename: 'legacy.pdf' }
    saveMaterialToDatabase(database, { ...legacy, storedFilename: 'private-legacy-key' })
    const listed = await get(studentMaterials, student)
    expect(listed.status).toBe(200)
    expect(await listed.json()).toEqual({ materials: [material, legacy] })
    expect(readPdf).not.toHaveBeenCalled()

    for (const [action, disposition] of [
      ['view', 'inline'],
      ['download', 'attachment'],
    ]) {
      expect((await get(`${studentMaterials}/legacy/${action}`, student)).status).toBe(404)
      const response = await get(`${studentMaterials}/${material.id}/${action}`, student)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('application/pdf')
      expect(response.headers.get('content-disposition')).toBe(
        `${disposition}; filename="material.pdf"; filename*=UTF-8''lecture.pdf`,
      )
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
    }
    expect(readPdf.mock.calls).toEqual(
      ['legacy', material.id, 'legacy', material.id].map((materialId) => [
        { courseId, moduleId, materialId },
      ]),
    )
  } finally {
    database.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('the Phase 2 adapter preserves the storage trust check at read time', async () => {
  const database = openContentDatabase(':memory:')
  try {
    const readPdf = createGuardedStudentPdfReader(database)
    database.exec("ATTACH DATABASE ':memory:' AS extra")
    await expect(
      readPdf({ courseId: 'course-a', moduleId: 'module-a', materialId: 'material-a' }),
    ).rejects.toThrow('Trusted PDF storage unavailable')
  } finally {
    database.close()
  }
})
