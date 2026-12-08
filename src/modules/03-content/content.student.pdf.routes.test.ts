import { afterEach, describe, expect, mock, test } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { Elysia } from 'elysia'
import { type AuthenticatedUser, createIdentityAdapter } from './content.auth'
import {
  createContentTables,
  openContentDatabase,
  saveMaterialToDatabase,
  saveModuleToDatabase,
} from './content.database'
import {
  createStudentPdfDownloadRoutes,
  createStudentPdfViewRoutes,
  type StudentPdfMaterialKey,
} from './content.student.pdf.routes'

const origin = 'http://localhost:3000'
const student: AuthenticatedUser = { id: 'student-fixture', role: 'student', active: true }
const pdf = new TextEncoder().encode('%PDF-1.4\n% contract test bytes\n')
const storedFilename = 'c55e4594-9a4b-4c1d-8fef-bd82e7bfa9f3'
const session = { cookie: 'session=valid-test-session' }

type TestOptions = {
  user?: AuthenticatedUser
  outage?: 'identity' | 'course' | 'permission' | 'database' | 'reader'
  assigned?: boolean
  revoke?: boolean
  archived?: boolean
  hidden?: boolean
  draft?: boolean
  filename?: string
  mimeType?: string
  missingBytes?: boolean
}

const databases: Database[] = []

afterEach(() => {
  for (const database of databases.splice(0)) database.close()
})

const materialKey = { courseId: 'course-a', moduleId: 'module-a', materialId: 'material-a' }

function setup(factory: typeof createStudentPdfViewRoutes, options: TestOptions = {}) {
  const database = openContentDatabase(':memory:')
  createContentTables(database)
  for (const [id, courseId] of [
    ['module-a', 'course-a'],
    ['same-course-module', 'course-a'],
    ['other-course-module', 'course-b'],
  ]) {
    saveModuleToDatabase(database, {
      id,
      courseId,
      title: 'Fixture module',
      published: !options.draft,
      visibility: options.hidden ? 'hidden' : 'visible',
      createdAt: '2026-12-08T00:00:00.000Z',
    })
  }
  saveMaterialToDatabase(database, {
    id: 'material-a',
    courseId: 'course-a',
    moduleId: 'module-a',
    filename: options.filename ?? 'Session notes.pdf',
    mimeType: options.mimeType ?? 'application/pdf',
    storedFilename,
    size: pdf.byteLength,
    uploadedAt: '2026-12-08T00:00:00.000Z',
  })
  if (options.outage === 'database') database.close()
  else databases.push(database)

  const identity = createIdentityAdapter({
    origin,
    async fetcher(_input, init) {
      const verified = new Headers(init?.headers).get('cookie') === session.cookie
      return verified
        ? Response.json({ user: options.user ?? student })
        : new Response(null, { status: 401 })
    },
  })
  let studyChecks = 0
  const readPdf = mock(async (_key: StudentPdfMaterialKey) => {
    if (options.outage === 'reader') throw new Error('Private reader failure')
    return options.missingBytes ? null : pdf
  })
  const route = factory({
    database,
    identity:
      options.outage === 'identity'
        ? {
            async currentUser() {
              throw new Error('Private identity failure')
            },
          }
        : identity,
    courses: {
      async getCourse(id) {
        if (options.outage === 'course') throw new Error('Private course failure')
        if (id !== 'course-a' && id !== 'course-b') return null
        return { id, title: 'Fixture course', archived: options.archived ?? false }
      },
    },
    permissions: {
      async canManage() {
        return false
      },
      async canStudy(_user, courseId) {
        if (options.outage === 'permission') throw new Error('Private permission failure')
        studyChecks += 1
        return (
          courseId === 'course-a' &&
          options.assigned !== false &&
          !(options.revoke && studyChecks > 1)
        )
      },
    },
    readPdf,
  })

  const app = new Elysia().group('/03-content', (scope) => scope.use(route))
  return { app, readPdf }
}

function pdfRequest(
  action: 'view' | 'download',
  {
    course = 'course-a',
    module = 'module-a',
    material = 'material-a',
    headers = session,
    query = '',
  }: {
    course?: string
    module?: string
    material?: string
    headers?: Record<string, string>
    query?: string
  } = {},
) {
  return new Request(
    `${origin}/03-content/api/courses/${course}/student/modules/${module}/materials/${material}/${action}${query}`,
    { headers },
  )
}

describe.each([
  ['view', createStudentPdfViewRoutes, 'inline'],
  ['download', createStudentPdfDownloadRoutes, 'attachment'],
] as const)('Student PDF %s contract', (action, factory, disposition) => {
  test.each([
    ['anonymous', {}, { headers: {} }, 401],
    ['invalid session', {}, { headers: { cookie: 'session=invalid-test-session' } }, 401],
    ['inactive student', { user: { ...student, active: false } }, {}, 401],
    ['unassigned student', { assigned: false }, {}, 403],
    ['instructor session', { user: { ...student, role: 'instructor' } }, {}, 403],
    [
      'forged instructor headers',
      { assigned: false },
      {
        headers: { ...session, 'x-user-role': 'instructor', 'x-user-id': 'forged-user' },
      },
      403,
    ],
    ['cross-course request', {}, { course: 'course-b', module: 'other-course-module' }, 403],
    ['module owned by another course', {}, { module: 'other-course-module' }, 404],
    ['material owned by another module', {}, { module: 'same-course-module' }, 404],
    ['hidden module', { hidden: true }, {}, 404],
    ['unpublished module', { draft: true }, {}, 404],
    ['missing material', {}, { material: 'missing-material' }, 404],
    ['non-PDF material', { mimeType: 'video/mp4' }, {}, 404],
    ['archived course', { archived: true }, {}, 403],
    ['unknown course', {}, { course: 'missing-course' }, 404],
    ['revoked permission', { revoke: true }, {}, 403],
    ['identity failure', { outage: 'identity' }, {}, 503],
    ['course service failure', { outage: 'course' }, {}, 503],
    ['permission service failure', { outage: 'permission' }, {}, 503],
    ['metadata database failure', { outage: 'database' }, {}, 500],
  ] satisfies [string, TestOptions, Parameters<typeof pdfRequest>[1], number][])(
    'rejects %s without reading bytes',
    async (_label, options, request, status) => {
      const { app, readPdf } = setup(factory, options)
      const response = await app.handle(pdfRequest(action, request))
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual({ error: expect.any(String) })
      expect(response.headers.has('content-disposition')).toBe(false)
      expect(readPdf).not.toHaveBeenCalled()
    },
  )

  test('does not match a URL without the material ID', async () => {
    const { app, readPdf } = setup(factory)
    const response = await app.handle(
      new Request(
        `${origin}/03-content/api/courses/course-a/student/modules/module-a/materials/${action}`,
        { headers: session },
      ),
    )
    expect(response.status).toBe(404)
    expect(readPdf).not.toHaveBeenCalled()
  })

  test('returns protected PDF bytes using only the authorized material key', async () => {
    const { app, readPdf } = setup(factory)
    const response = await app.handle(
      pdfRequest(action, {
        headers: { ...session, 'x-stored-filename': 'client-filename.pdf' },
        query: '?storedFilename=client-filename.pdf&path=client-path',
      }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/pdf')
    expect(response.headers.get('content-disposition')).toBe(
      `${disposition}; filename="material.pdf"; filename*=UTF-8''Session%20notes.pdf`,
    )
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(pdf)
    expect(readPdf).toHaveBeenCalledTimes(1)
    expect(readPdf).toHaveBeenCalledWith(materialKey)
  })

  test('encodes hostile filenames without permitting header or path injection', async () => {
    const { app } = setup(factory, { filename: '../résumé\\\r\nX-Injected: "yes";*(\u202e.html' })
    const response = await app.handle(pdfRequest(action))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe(
      `${disposition}; filename="material.pdf"; filename*=UTF-8''.._r%C3%A9sum%C3%A9___X-Injected%3A%20%22yes%22%3B%2A%28_.html.pdf`,
    )
    expect(response.headers.has('x-injected')).toBe(false)
  })

  test.each([
    ['missing PDF bytes', { missingBytes: true }, 404, 'PDF not available.'],
    ['reader failure', { outage: 'reader' }, 500, 'Unable to retrieve PDF.'],
  ] satisfies [string, TestOptions, number, string][])(
    'handles %s after authorization',
    async (_label, options, status, error) => {
      const { app, readPdf } = setup(factory, options)
      const response = await app.handle(pdfRequest(action))
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual({ error })
      expect(readPdf).toHaveBeenCalledTimes(1)
      expect(readPdf).toHaveBeenCalledWith(materialKey)
    },
  )
})
