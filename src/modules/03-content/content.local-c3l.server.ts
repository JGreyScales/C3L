import type { MainApp } from '../../app'

const hostname = '127.0.0.1'
const port = 3000
const browserOrigin = new URL('http://localhost:3000')

if (process.env.NODE_ENV === 'production' || process.env.C3L_CONTENT_LOCAL_C3L !== '1') {
  console.error('[C3L local] Development only. Set C3L_CONTENT_LOCAL_C3L=1 to opt in.')
  process.exit(1)
}

let app: MainApp | undefined

function fetchLocal(request: Request): Response | Promise<Response> {
  const host = request.headers.get('host')
  const origin = request.headers.get('origin')
  const fetchSite = request.headers.get('sec-fetch-site')

  // Address-bar navigation uses "none". Older browsers and local tools may omit
  // Fetch Metadata or Origin. Any Origin that is sent must match exactly.
  if (
    host !== browserOrigin.host ||
    (origin !== null && origin !== browserOrigin.origin) ||
    (fetchSite !== null && fetchSite !== 'same-origin' && fetchSite !== 'none')
  ) {
    return new Response('Forbidden', { status: 403 })
  }

  return app ? app.fetch(request) : new Response('C3L is starting', { status: 503 })
}

function listen() {
  try {
    return Bun.serve({ hostname, port, reusePort: false, fetch: fetchLocal })
  } catch {
    console.error(
      '[C3L local] Could not bind 127.0.0.1:3000. Check whether another process is using port 3000.',
    )
    process.exit(1)
  }
}

// Reserve the port before loading modules that open development databases.
const server = listen()

try {
  // Module 1 derives its Better Auth base URL from PORT.
  process.env.PORT = String(port)
  const { createApp } = await import('../../app')
  app = await createApp()
} catch {
  server.stop(true)
  console.error('[C3L local] Could not initialize the C3L application.')
  process.exit(1)
}

console.log(`[C3L local] Open ${browserOrigin.origin} in your browser.`)
