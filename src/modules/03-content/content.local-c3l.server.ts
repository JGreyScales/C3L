import type { MainApp } from '../../app'
import { getRegisteredModules } from '../../core/registry'
import {
  assertLocalContentOptIn,
  localContentOrigin,
  withLocalContentBootstrap,
} from './content.local-bootstrap'

const hostname = '127.0.0.1'
const port = 3000
const browserOrigin = new URL(localContentOrigin)

function isAllowedRequest(request: Request) {
  const origin = request.headers.get('origin')
  const fetchSite = request.headers.get('sec-fetch-site')
  const readOnly = request.method === 'GET' || request.method === 'HEAD'

  return (
    request.headers.get('host') === browserOrigin.host &&
    (origin === browserOrigin.origin || (readOnly && origin === null)) &&
    (fetchSite === null || fetchSite === 'same-origin' || (readOnly && fetchSite === 'none'))
  )
}

async function start() {
  try {
    assertLocalContentOptIn()
  } catch (error) {
    console.error('[C3L local]', (error as Error).message)
    process.exit(1)
  }

  // Reserve the port before loading modules that open development databases.
  let app: MainApp | undefined
  let server: ReturnType<typeof Bun.serve>
  try {
    server = Bun.serve({
      hostname,
      port,
      reusePort: false,
      fetch(request) {
        if (!isAllowedRequest(request)) return new Response('Forbidden', { status: 403 })
        return app ? app.fetch(request) : new Response('C3L is starting', { status: 503 })
      },
    })
  } catch {
    console.error(
      '[C3L local] Could not bind 127.0.0.1:3000. Check whether another process is using port 3000.',
    )
    process.exit(1)
  }

  try {
    // Module 1 derives its Better Auth base URL from PORT.
    process.env.PORT = String(port)
    app = await withLocalContentBootstrap(
      async (input, init) => {
        // Dispatch identity and course lookups through the same app without an HTTP round trip.
        if (!app) throw new Error('C3L is starting.')
        const request =
          input instanceof Request ? new Request(input, init) : new Request(String(input), init)
        return app.fetch(request)
      },
      async () => {
        const { createApp } = await import('../../app')
        const mainApp = await createApp()
        const paths = new Set(getRegisteredModules(mainApp.router).map(({ path }) => path))
        if (
          !['/01-identity-users', '/02-courses', '/03-content'].every((path) => paths.has(path))
        ) {
          throw new Error('One or more required modules failed to load.')
        }
        return mainApp
      },
    )
  } catch (error) {
    server.stop(true)
    console.error('[C3L local] Could not initialize C3L.', (error as Error).message)
    process.exit(1)
  }

  console.log(`[C3L local] Open ${browserOrigin.origin} in your browser.`)
}

if (import.meta.main) await start()
