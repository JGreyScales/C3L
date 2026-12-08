import { expect, test } from 'bun:test'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

import { Elysia } from 'elysia'
import { createLocalContentDependencies } from './content.local-mode'
import { createStudentContentRoutes } from './content.student.routes'

const origin = 'http://localhost:3000'
const identity = '/01-identity-users/api'
const courses = '/02-courses'
const content = '/03-content/api/courses'
const launcher = 'src/modules/03-content/content.local-c3l.server.ts'

test('dedicated launcher uses real local sessions and courses with explicit assignments', async () => {
  const root = await mkdtemp(join(tmpdir(), 'c3l-local-test-'))
  const repo = resolve(import.meta.dir, '../../..')
  const environment = {
    NODE_ENV: 'test',
    PORT: '3000',
    C3L_CONTENT_LOCAL_C3L: '1',
    C3L_CONTENT_UPLOAD_DIR: join(root, 'uploads'),
  }
  const fixtureDirectory = join(root, 'src/modules/03-content/.c3l-content-data')
  const fixtures = join(fixtureDirectory, 'local-course-assignments.json')
  let server: ReturnType<typeof spawn> | undefined

  function spawn(args: string[], env = environment) {
    return Bun.spawn([process.execPath, ...args], {
      cwd: root,
      env,
      stdout: 'pipe',
      stderr: 'pipe',
    })
  }

  async function start(args: string[], readyMessage: string) {
    const child = spawn(args)
    server = child
    const reader = child.stdout.getReader()
    try {
      const decoder = new TextDecoder()
      let output = ''
      while (!output.includes(readyMessage)) {
        const { value, done } = await reader.read()
        if (done) throw new Error(await new Response(child.stderr).text())
        output += decoder.decode(value, { stream: true })
      }
    } finally {
      reader.releaseLock()
    }
  }

  async function stop() {
    if (!server) return
    server.kill()
    await server.exited
    server = undefined
  }

  async function rejectsStartup(env: typeof environment, message: string) {
    const child = spawn([launcher], env)
    expect(await child.exited).toBe(1)
    expect(await new Response(child.stderr).text()).toContain(message)
  }

  function call(path: string, cookie = '', init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    if (cookie) headers.set('cookie', cookie)
    return fetch(origin + path, { ...init, headers, redirect: 'manual' })
  }

  function json(method: string, body: object, headers: Record<string, string> = {}) {
    return {
      method,
      body: JSON.stringify(body),
      headers: { origin, 'content-type': 'application/json', ...headers },
    }
  }

  const password = crypto.randomUUID()
  function credentials(name: string) {
    return { name, email: `${name}@example.test`, password }
  }

  async function account(name: string, action: 'sign-up' | 'sign-in') {
    const response = await call(
      `${identity}/auth/${action}/email`,
      '',
      json('POST', credentials(name)),
    )
    expect(response.status).toBe(200)
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    expect(cookie.length).toBeGreaterThan(0)
    const profile = await call(`${identity}/me`, cookie)
    expect(profile.status).toBe(200)
    const { user } = (await profile.json()) as { user: { id: string } }
    return { cookie, id: user.id }
  }

  try {
    await Promise.all(
      [
        'src/app.ts',
        'src/index.ts',
        'src/core',
        'src/modules/01-identity-users',
        'src/modules/02-courses',
        'src/modules/03-content',
      ].map((path) =>
        cp(join(repo, path), join(root, path), {
          recursive: true,
          filter: (source) => {
            const name = basename(source)
            return !name.startsWith('.') && name !== 'data' && !/\.(?:sqlite|db)(?:-|$)/i.test(name)
          },
        }),
      ),
    )
    await symlink(join(repo, 'node_modules'), join(root, 'node_modules'), 'junction')
    await mkdir(fixtureDirectory)

    await rejectsStartup(environment, 'Missing or invalid')
    await Bun.write(fixtures, '{"assignments":[]}')
    await rejectsStartup(environment, 'Missing or invalid')
    await Bun.write(
      fixtures,
      JSON.stringify([{ courseId: 'invalid', instructorUserIds: [null], studentUserIds: [] }]),
    )
    await rejectsStartup(environment, 'Missing or invalid')
    await rejectsStartup({ ...environment, NODE_ENV: 'production' }, 'Development only')
    await rejectsStartup({ ...environment, C3L_CONTENT_LOCAL_C3L: '0' }, 'Development only')

    await start(['--watch', 'src/index.ts'], 'C3L is running')
    const admin = await account('admin', 'sign-up')
    const instructor = await account('instructor', 'sign-up')
    const student = await account('student', 'sign-up')
    const role = await call(
      `${identity}/users/${instructor.id}/role`,
      admin.cookie,
      json('PUT', { role: 'instructor' }),
    )
    expect(role.status).toBe(200)

    for (const code of ['ASSIGNED', 'OTHER', 'ARCHIVED']) {
      const response = await call(`${courses}/create`, '', {
        method: 'POST',
        body: new URLSearchParams({ code, title: code, capacity: '10' }),
      })
      expect(response.ok).toBe(true)
    }

    const courseList = (await (await call(`${courses}/api/courses`)).json()) as {
      courses: { id: string; code: string }[]
    }
    function courseId(code: string) {
      const record = courseList.courses.find((course) => course.code === code)
      if (!record) throw new Error(`Missing test course ${code}`)
      return record.id
    }
    const assigned = courseId('ASSIGNED')
    const other = courseId('OTHER')
    const archived = courseId('ARCHIVED')
    const missing = crypto.randomUUID()
    expect((await call(`${courses}/${archived}/archive`, '', { method: 'POST' })).ok).toBe(true)
    const path = `${content}/${assigned}`
    await Bun.write(
      fixtures,
      JSON.stringify(
        [assigned, archived, missing].map((courseId) => ({
          courseId,
          instructorUserIds: [instructor.id, admin.id],
          studentUserIds: [student.id, admin.id],
        })),
      ),
    )

    expect((await call(`${path}/modules`, instructor.cookie)).status).toBe(403)
    expect((await call(`${path}/student/modules`, student.cookie)).status).toBe(401)
    expect((await call(`${path}/modules/example/units`, instructor.cookie)).status).toBe(404)
    await stop()

    const assignments = await Bun.file(fixtures).text()
    await Bun.write(fixtures, '[]')
    await start([launcher], 'Open http://localhost:3000')
    const unassigned = (await account('student', 'sign-in')).cookie
    expect((await call(`${path}/student/modules`, unassigned)).status).toBe(403)
    await stop()

    await Bun.write(fixtures, assignments)
    await start([launcher], 'Open http://localhost:3000')
    await rejectsStartup(environment, 'Could not bind 127.0.0.1:3000')
    expect((await fetch('http://127.0.0.1:3000/')).status).toBe(403)
    expect(await (await call('/03-content/manage')).text()).toContain('assigned instructor')
    expect(await (await call('/03-content/learn')).text()).toContain('assigned student')
    const manager = (await account('instructor', 'sign-in')).cookie
    const learner = (await account('student', 'sign-in')).cookie
    const adminSession = (await account('admin', 'sign-in')).cookie

    expect((await call(`${path}/modules`)).status).toBe(403)
    expect((await call(`${path}/student/modules`)).status).toBe(401)
    expect((await call(`${path}/modules`, adminSession)).status).toBe(403)
    expect((await call(`${path}/student/modules`, adminSession)).status).toBe(403)
    expect(
      (
        await call(`${path}/modules`, learner, {
          headers: { 'x-user-id': instructor.id, 'x-user-role': 'instructor' },
        })
      ).status,
    ).toBe(403)
    expect((await call(`${path}/modules`, manager)).status).toBe(200)
    expect((await call(`${path}/student/modules`, learner)).status).toBe(200)

    for (const [id, status] of [
      [other, 403],
      [archived, 403],
      [missing, 404],
    ] as const) {
      expect((await call(`${content}/${id}/modules`, manager)).status).toBe(403)
      expect((await call(`${content}/${id}/student/modules`, learner)).status).toBe(status)
    }

    for (const headers of [
      { 'content-type': 'application/json' },
      { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
      { 'content-type': 'application/json', origin: 'http://127.0.0.1:3000' },
      { 'content-type': 'application/json', origin, 'sec-fetch-site': 'same-site' },
      { 'content-type': 'application/json', origin, 'sec-fetch-site': 'cross-site' },
      { 'content-type': 'application/json', origin, 'sec-fetch-site': 'none' },
    ]) {
      const response = await call(`${path}/modules`, manager, {
        method: 'POST',
        body: '{"title":"Rejected"}',
        headers: new Headers(headers as Record<string, string>),
      })
      expect(response.status).toBe(403)
      expect(await response.text()).toBe('Forbidden')
    }

    const created = await call(
      `${path}/modules`,
      manager,
      json('POST', { title: 'Published test module' }),
    )
    expect(created.status).toBe(201)
    const { module } = (await created.json()) as { module: { id: string } }
    const resources = `${path}/modules/${module.id}`
    const studied = `${path}/student/modules/${module.id}`
    expect((await call(`${studied}/units`, learner)).status).toBe(404)
    expect(
      (await call(`${resources}/publication`, manager, json('PATCH', { published: true }))).status,
    ).toBe(200)
    expect(
      (await call(`${resources}/visibility`, manager, json('PATCH', { visibility: 'visible' })))
        .status,
    ).toBe(200)
    expect((await call(`${resources}/units`, manager)).status).toBe(200)
    expect((await call(`${studied}/units`, learner)).status).toBe(200)

    const form = new FormData()
    form.set('file', new File(['%PDF-1.4'], 'lesson.pdf', { type: 'application/pdf' }))
    const upload = await call(`${resources}/materials`, manager, {
      method: 'POST',
      body: form,
      headers: { origin },
    })
    expect(upload.status).toBe(201)
    const uploaded = (await upload.json()) as { material: object }
    expect(uploaded.material).toMatchObject({ filename: 'lesson.pdf' })
    expect(uploaded.material).not.toHaveProperty('storedFilename')
    for (const [url, cookie] of [
      [resources, manager],
      [studied, learner],
    ]) {
      const list = await call(`${url}/materials`, cookie)
      expect(list.status).toBe(200)
      const { materials } = (await list.json()) as { materials: object[] }
      expect(materials).toEqual([expect.objectContaining({ filename: 'lesson.pdf' })])
      expect(materials[0]).not.toHaveProperty('storedFilename')
    }
  } finally {
    await stop()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}, 30_000)

test.each([
  ['identity', 401],
  ['courses', 503],
] as const)(
  'mounted student route fails closed when %s is unavailable',
  async (unavailable, status) => {
    const courseId = crypto.randomUUID()
    const userId = crypto.randomUUID()
    const dependencies = createLocalContentDependencies(
      origin,
      [{ courseId, instructorUserIds: [], studentUserIds: [userId] }],
      async (input) => {
        const url = new URL(String(input))
        if (url.pathname === `${identity}/me`) {
          if (unavailable === 'identity') return new Response(null, { status: 503 })
          return Response.json({ user: { id: userId, role: 'student', active: true } })
        }
        expect(url.pathname).toBe(`${courses}/api/courses`)
        return new Response(null, { status: 503 })
      },
    )
    const app = new Elysia().group('/03-content', (scope) =>
      scope.use(createStudentContentRoutes(dependencies)),
    )
    const request = new Request(`${origin}${content}/${courseId}/student/modules`, {
      headers: { cookie: 'test-session=unavailable' },
    })
    const response = await app.handle(request)
    expect(response.status).toBe(status)
    expect(await response.json()).not.toHaveProperty('modules')
  },
)
