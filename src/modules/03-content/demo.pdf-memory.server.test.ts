import { expect, test } from 'bun:test'
import { request as httpRequest } from 'node:http'
import { startMemoryPdfDemo } from './demo.pdf-memory.server'
import { testPdf } from './material.pdf.test-fixture'
import { MAX_MATERIAL_SIZE } from './material.validation'

const moduleApi = '/03-content/api/courses/DEMO-101/modules'
const studentApi = '/03-content/api/courses/DEMO-101/student/modules'

function start() {
  const prior = process.env.C3L_PDF_MEMORY_DEMO
  process.env.C3L_PDF_MEMORY_DEMO = '1'
  try {
    return startMemoryPdfDemo(0)
  } finally {
    if (prior === undefined) delete process.env.C3L_PDF_MEMORY_DEMO
    else process.env.C3L_PDF_MEMORY_DEMO = prior
  }
}

function client(url: URL, cookie?: string) {
  return (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (cookie) headers.set('cookie', cookie)
    if (init.method && init.method !== 'GET' && !headers.has('origin'))
      headers.set('origin', url.origin)
    return fetch(new URL(path, url), { ...init, headers, redirect: 'manual' })
  }
}

async function signIn(url: URL, username: string) {
  const response = await client(url)('/03-content/login', {
    method: 'POST',
    body: new URLSearchParams({ username, password: 'C3L-Demo-101' }),
  })
  expect(response.status).toBe(303)
  const cookie = response.headers.get('set-cookie') ?? ''
  expect(cookie).toStartWith('c3l_content_memory_pdf_session=')
  expect(cookie).toContain('HttpOnly; SameSite=Strict')
  return client(url, cookie.split(';')[0])
}

function json(method: 'POST' | 'PATCH', value: object) {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) }
}

test('the memory demo refuses startup without opt-in or in production', () => {
  const env = process.env
  const previousOptIn = env.C3L_PDF_MEMORY_DEMO
  const previousMode = env.NODE_ENV
  try {
    delete env.C3L_PDF_MEMORY_DEMO
    expect(() => startMemoryPdfDemo(0)).toThrow('Development only.')
    env.C3L_PDF_MEMORY_DEMO = '1'
    env.NODE_ENV = 'production'
    expect(() => startMemoryPdfDemo(0)).toThrow('Development only.')
  } finally {
    if (previousOptIn === undefined) delete env.C3L_PDF_MEMORY_DEMO
    else env.C3L_PDF_MEMORY_DEMO = previousOptIn
    if (previousMode === undefined) delete env.NODE_ENV
    else env.NODE_ENV = previousMode
  }
})

test('the loopback guard rejects alternate hosts, cross-origin requests and oversized bodies', async () => {
  const demo = start()
  try {
    expect(demo.url.hostname).toBe('127.0.0.1')
    const request = client(demo.url)
    expect(
      (await request('/03-content/login', { headers: { host: `localhost:${demo.url.port}` } }))
        .status,
    ).toBe(403)
    expect(
      (await request('/03-content/login', { headers: { 'sec-fetch-site': 'cross-site' } })).status,
    ).toBe(403)
    expect(
      (
        await request('/03-content/login', {
          method: 'POST',
          headers: { origin: 'http://localhost:3113' },
        })
      ).status,
    ).toBe(403)
    const noOrigin = await fetch(new URL('/03-content/login', demo.url), { method: 'POST' })
    expect(noOrigin.status).toBe(403)
    // Send only the oversized declaration. The server should reject it before asking for bytes.
    const oversizedStatus = await new Promise<number | undefined>((resolve, reject) => {
      const probe = httpRequest(
        new URL('/03-content/login', demo.url),
        {
          method: 'POST',
          headers: {
            origin: demo.url.origin,
            'content-length': MAX_MATERIAL_SIZE + 64 * 1024 + 1,
            expect: '100-continue',
          },
          timeout: 1500,
        },
        (response) => {
          response.resume()
          resolve(response.statusCode)
        },
      )
      probe.on('continue', () => probe.destroy(new Error('Accepted oversized request body')))
      probe.on('timeout', () => probe.destroy(new Error('No body-limit response')))
      probe.on('error', reject)
      probe.flushHeaders()
    })
    expect(oversizedStatus).toBe(413)
  } finally {
    await demo.stop()
  }
})

test('one in-memory database serves the instructor and authorized PDF actions until stop', async () => {
  const demo = start()
  try {
    const anonymous = client(demo.url)
    const instructor = await signIn(demo.url, 'instructor')
    const student = await signIn(demo.url, 'student')
    const unenrolled = await signIn(demo.url, 'unenrolled')
    const workspace = await instructor('/03-content/manage?courseId=DEMO-101')
    expect(await workspace.text()).toContain('Disposable in-memory PDF demo.')
    const learnerHtml = await (await student('/03-content/learn?courseId=DEMO-101')).text()
    expect(learnerHtml).toContain('const showPdfActions = true;')
    expect((await unenrolled('/03-content/learn?courseId=DEMO-101')).status).toBe(403)

    const created = await instructor(moduleApi, json('POST', { title: 'PDF demo module' }))
    expect(created.status).toBe(201)
    const { module } = (await created.json()) as { module: { id: string } }
    const modulePath = `${moduleApi}/${module.id}`
    const studentModule = `${studentApi}/${module.id}`
    expect(
      (await instructor(`${modulePath}/units`, json('POST', { title: 'Demo unit' }))).status,
    ).toBe(201)

    const notPdf = new FormData()
    notPdf.set('file', new File(['sample'], 'sample.doc', { type: 'application/msword' }))
    const reject = await instructor(`${modulePath}/materials`, { method: 'POST', body: notPdf })
    expect(reject.status).toBe(400)
    expect(await reject.json()).toEqual({ error: 'Only PDF uploads are supported here' })

    const pdf = new TextEncoder().encode(testPdf())
    const form = new FormData()
    form.set('file', new File([pdf], 'demo.pdf', { type: 'application/pdf' }))
    const upload = await instructor(`${modulePath}/materials`, { method: 'POST', body: form })
    expect(upload.status).toBe(201)
    const { material } = (await upload.json()) as { material: { id: string; filename: string } }
    expect(material).not.toHaveProperty('storedFilename')
    expect(await (await instructor(`${modulePath}/materials`)).json()).toEqual({
      materials: [material],
    })
    const path = `${studentModule}/materials/${material.id}`

    for (const action of ['view', 'download']) {
      expect((await anonymous(`${path}/${action}`)).status).toBe(401)
      expect((await unenrolled(`${path}/${action}`)).status).toBe(403)
      expect((await student(`${path}/${action}`)).status).toBe(404)
    }
    expect(
      (await instructor(`${modulePath}/publication`, json('PATCH', { published: true }))).status,
    ).toBe(200)
    expect((await student(`${path}/view`)).status).toBe(404)
    expect(
      (await instructor(`${modulePath}/visibility`, json('PATCH', { visibility: 'visible' })))
        .status,
    ).toBe(200)
    expect(await (await student(`${studentModule}/materials`)).json()).toEqual({
      materials: [material],
    })

    for (const [action, disposition] of [
      ['view', 'inline'],
      ['download', 'attachment'],
    ]) {
      const response = await student(`${path}/${action}`)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('application/pdf')
      expect(response.headers.get('content-disposition')).toStartWith(disposition)
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(pdf)
    }

    expect(
      (await instructor(`${modulePath}/publication`, json('PATCH', { published: false }))).status,
    ).toBe(200)
    expect((await student(`${path}/view`)).status).toBe(404)
    expect((await student(`${path}/download`)).status).toBe(404)
  } finally {
    await demo.stop()
  }

  const fresh = start()
  try {
    const instructor = await signIn(fresh.url, 'instructor')
    expect(await (await instructor(moduleApi)).json()).toEqual({ modules: [] })
  } finally {
    await fresh.stop()
  }
})
