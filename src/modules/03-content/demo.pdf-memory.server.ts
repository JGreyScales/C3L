import { Elysia } from 'elysia'
import { createContentTables, openContentDatabase } from './content.database'
import { createGuardedStudentPdfReader } from './content.student.pdf.reader'
import {
  createStudentPdfDownloadRoutes,
  createStudentPdfViewRoutes,
} from './content.student.pdf.routes'
import { createStudentResourceRoutes } from './content.student.resources.routes'
import { createStudentContentRoutes } from './content.student.routes'
import { createStudentUiRoutes } from './content.student.ui'
import { createContentUiRoutes } from './content.ui'
import { createDemoAuth, demoCourse } from './demo.auth'
import {
  demoBase as base,
  demoNotice,
  instructorPage,
  loginPage,
  logoutForm,
  renderCourses,
  renderLogin,
  studentPage,
  workspaceUrl,
} from './demo.pages'
import { createMaterialListRoutes } from './material.list.routes'
import { isPdfStorageTrusted } from './material.pdf.trust'
import { createMaterialUploadRoutes } from './material.upload.routes'
import { MAX_MATERIAL_SIZE } from './material.validation'
import { createModuleAccessRoutes } from './module.access.routes'
import { createInstructorModuleRoutes } from './module.instructor.routes'
import { withContentDatabase } from './module.service'
import { createUnitRoutes } from './unit.routes'

const hostname = '127.0.0.1'
const memoryNotice = `Disposable in-memory PDF demo. ${demoNotice} Changes and PDFs are lost when the process exits.`

function redirect(location: string, status = 302, cookie?: string) {
  const headers = new Headers({ location })
  if (cookie) headers.set('set-cookie', cookie)
  return new Response(null, { status, headers })
}

function isLocalRequest(request: Request, port: number) {
  const host = `${hostname}:${port}`
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  const readOnly = request.method === 'GET' || request.method === 'HEAD'
  return (
    request.headers.get('host') === host &&
    (origin === `http://${host}` || (readOnly && origin === null)) &&
    (site === null || site === 'same-origin' || (readOnly && site === 'none'))
  )
}

export function startMemoryPdfDemo(port = 3113) {
  if (process.env.NODE_ENV === 'production' || process.env.C3L_PDF_MEMORY_DEMO !== '1') {
    throw new Error('Development only. Set C3L_PDF_MEMORY_DEMO=1 to opt in.')
  }

  const database = openContentDatabase(':memory:')
  try {
    if (!isPdfStorageTrusted(database)) throw new Error('In-memory PDF storage unavailable.')
    createContentTables(database)
    const auth = createDemoAuth('c3l_content_memory_pdf_session')
    const studentDependencies = {
      identity: auth.identity,
      courses: auth.courses,
      permissions: auth.permissions,
      database,
    }
    const pdfDependencies = {
      ...studentDependencies,
      readPdf: createGuardedStudentPdfReader(database),
    }
    const authorizeInstructor = async (request: Request, courseId: string) => {
      const user = await auth.identity.currentUser(request)
      return user !== null && auth.authorize(user, courseId, 'manage')
    }

    const app = new Elysia()
      .get('/', () => redirect(base))
      .group(base, (scope) =>
        scope
          .get('/', async ({ request }) => {
            const user = await auth.identity.currentUser(request)
            if (!user) return redirect(loginPage)
            const instructor = user.role === 'instructor'
            return renderCourses(
              instructor ? 'instructor' : 'student',
              await auth.authorize(user, demoCourse.id, instructor ? 'manage' : 'study'),
            )
          })
          .get('/login', async ({ request }) =>
            (await auth.identity.currentUser(request)) ? redirect(base) : renderLogin(),
          )
          .post(
            '/login',
            async ({ request }) => {
              const invalidForm = { message: 'Submit the demo sign-in form.', status: 400 }
              if (
                request.headers.get('content-type')?.split(';')[0].trim() !==
                'application/x-www-form-urlencoded'
              ) {
                return renderLogin(invalidForm)
              }
              let form: Awaited<ReturnType<Request['formData']>>
              try {
                form = await request.formData()
              } catch {
                return renderLogin(invalidForm)
              }
              const cookie = auth.login(request, form.get('username'), form.get('password'))
              return cookie
                ? redirect(base, 303, cookie)
                : renderLogin({ message: 'Incorrect demo username or password.', status: 401 })
            },
            { parse: 'none' },
          )
          .post('/logout', ({ request }) => redirect(loginPage, 303, auth.logout(request)), {
            parse: 'none',
          })
          .use(createInstructorModuleRoutes(authorizeInstructor))
          .use(createModuleAccessRoutes({ authorizeInstructor }))
          .use(createUnitRoutes({ authorizeInstructor }))
          .use(
            createMaterialUploadRoutes({
              authorizeInstructor,
              database,
              pdfBlobStorage: true,
              pdfOnly: true,
              hideStorageFilename: true,
            }),
          )
          .use(
            createMaterialListRoutes({ authorizeInstructor, database, hideStorageFilename: true }),
          )
          .use(createStudentContentRoutes(studentDependencies))
          .use(createStudentResourceRoutes(studentDependencies))
          .use(createStudentPdfViewRoutes(pdfDependencies))
          .use(createStudentPdfDownloadRoutes(pdfDependencies))
          .use(createContentUiRoutes({ showResources: true }))
          .use(createStudentUiRoutes({ showResources: true, showPdfActions: true })),
      )

    const server = Bun.serve({
      hostname,
      port,
      reusePort: false,
      // Allow the file limit plus multipart framing. This is a per-request transport limit.
      maxRequestBodySize: MAX_MATERIAL_SIZE + 64 * 1024,
      async fetch(request, server) {
        if (server.port === undefined || !isLocalRequest(request, server.port)) {
          return new Response('Use the local demo URL directly.', { status: 403 })
        }

        const url = new URL(request.url)
        const path = url.pathname.replace(/\/$/, '')
        const workspace = path === instructorPage || path === studentPage
        if (workspace) {
          const user = await auth.identity.currentUser(request)
          if (!user) return redirect(loginPage)
          const courseId = url.searchParams.get('courseId')
          const action = path === instructorPage ? 'manage' : 'study'
          if (!(await auth.authorize(user, courseId ?? demoCourse.id, action))) {
            return new Response('Course access denied.', { status: 403 })
          }
          if (courseId === null) return redirect(workspaceUrl(path))
        }

        const response = await withContentDatabase(database, () => app.handle(request))
        response.headers.set('cache-control', 'no-store')
        if (!response.headers.get('content-type')?.startsWith('text/html')) return response

        const page = new HTMLRewriter().on('.notice', {
          element(element) {
            element.setInnerContent(memoryNotice)
          },
        })
        if (workspace) {
          page
            .on('#course-id', {
              element(element) {
                element.setAttribute('value', demoCourse.id)
                element.setAttribute('readonly', '')
              },
            })
            .on('nav', {
              element(element) {
                element.setInnerContent(`<a href="${base}">Your demo courses</a> ${logoutForm}`, {
                  html: true,
                })
              },
            })
        }
        return page.transform(response)
      },
    })

    return {
      url: server.url,
      async stop() {
        await server.stop()
        database.close()
      },
    }
  } catch (error) {
    database.close()
    throw error
  }
}

if (import.meta.main) {
  const demo = startMemoryPdfDemo()
  console.log(memoryNotice)
  console.log(`Sign in at ${new URL(loginPage, demo.url)}`)
  const stop = async () => {
    await demo.stop()
    process.exit(0)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
