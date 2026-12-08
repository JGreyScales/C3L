import type { Database } from 'bun:sqlite'
import { Elysia } from 'elysia'
import type { AuthenticatedUser } from './content.auth'
import { getMaterialsFromDatabase, getModulesFromDatabase } from './content.database'
import { authorizeCourseAccess } from './content.policy'
import type { StudentRouteDependencies } from './content.student.routes'
import { MAX_MATERIAL_SIZE } from './material.validation'

export interface StudentPdfMaterialKey {
  courseId: string
  moduleId: string
  materialId: string
}

export interface StudentPdfDependencies extends StudentRouteDependencies {
  database: Database
  /** Looks up verified, bounded bytes by the authorized material key. Null means unavailable. */
  readPdf(key: StudentPdfMaterialKey): Promise<Uint8Array<ArrayBuffer> | null>
}

function pdfDisposition(filename: string, disposition: 'inline' | 'attachment'): string {
  // Keep a fixed ASCII fallback and encode the display name as an RFC 8187 parameter.
  const displayName = Array.from(filename.toWellFormed(), (character) =>
    character === '/' || character === '\\' || /\p{C}/u.test(character) ? '_' : character,
  )
    .slice(0, 120)
    .join('')
    .trim()
  const pdfName = /\.pdf$/i.test(displayName) ? displayName : `${displayName || 'material'}.pdf`
  const encoded = encodeURIComponent(pdfName).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `${disposition}; filename="material.pdf"; filename*=UTF-8''${encoded}`
}

/** PDF actions are mounted only in isolated tests until an approved reader is available. */
function createStudentPdfAction(dependencies: StudentPdfDependencies, action: 'view' | 'download') {
  return new Elysia().get(
    `/api/courses/:courseId/student/modules/:moduleId/materials/:materialId/${action}`,
    async ({ request, params: { courseId, moduleId, materialId } }) => {
      let user: AuthenticatedUser | null
      try {
        user = await dependencies.identity.currentUser(request)
      } catch {
        return Response.json({ error: 'Authentication service unavailable.' }, { status: 503 })
      }

      if (!user) {
        return Response.json({ error: 'Authentication required.' }, { status: 401 })
      }
      if (!courseId.trim() || !moduleId.trim() || !materialId.trim()) {
        return Response.json(
          { error: 'Course, module and material IDs are required.' },
          { status: 400 },
        )
      }

      const access = await authorizeCourseAccess(user, courseId, 'study', dependencies)
      if (!access.allowed) {
        return Response.json({ error: 'Course access denied.' }, { status: access.status })
      }

      try {
        const rechecked = await authorizeCourseAccess(user, courseId, 'study', dependencies)
        if (!rechecked.allowed) {
          return Response.json({ error: 'Course access denied.' }, { status: rechecked.status })
        }

        const { database } = dependencies
        const module = getModulesFromDatabase(database, courseId).find((row) => row.id === moduleId)
        if (module?.published !== true || module.visibility !== 'visible') {
          return Response.json({ error: 'Learning module not available.' }, { status: 404 })
        }

        const material = getMaterialsFromDatabase(database, courseId, moduleId).find(
          (row) => row.id === materialId,
        )
        if (material?.mimeType !== 'application/pdf') {
          return Response.json({ error: 'PDF not available.' }, { status: 404 })
        }

        const pdf = await dependencies.readPdf({
          courseId: material.courseId,
          moduleId: material.moduleId,
          materialId: material.id,
        })
        if (pdf === null) {
          return Response.json({ error: 'PDF not available.' }, { status: 404 })
        }
        if (pdf.byteLength === 0 || pdf.byteLength > MAX_MATERIAL_SIZE) {
          throw new Error('Invalid PDF reader result.')
        }

        return new Response(pdf, {
          headers: {
            'content-type': 'application/pdf',
            'content-disposition': pdfDisposition(
              material.filename,
              action === 'view' ? 'inline' : 'attachment',
            ),
            'x-content-type-options': 'nosniff',
            'cache-control': 'private, no-store',
          },
        })
      } catch {
        return Response.json({ error: 'Unable to retrieve PDF.' }, { status: 500 })
      }
    },
  )
}

export function createStudentPdfViewRoutes(dependencies: StudentPdfDependencies) {
  return createStudentPdfAction(dependencies, 'view')
}

export function createStudentPdfDownloadRoutes(dependencies: StudentPdfDependencies) {
  return createStudentPdfAction(dependencies, 'download')
}
