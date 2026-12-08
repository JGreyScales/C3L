
import { Elysia } from 'elysia'
import { unlink } from 'node:fs/promises'
import type { Database } from 'bun:sqlite'
import { getContentDatabase } from './module.service'
import { getModulesFromDatabase } from './content.database'
import { saveLearningMaterial } from './material.storage'
import {
  validateLearningMaterial,
  validatePdfBytes,
} from './material.validation'
import { isPdfStorageTrusted } from './material.pdf.trust'
import {
  saveLearningMaterialMetadata,
  saveLearningPdfMaterial,
} from './material.service'
import type { LearningMaterial } from './material.model'
import type { ModuleAccessAuthorizer } from './module.access.routes'

export interface MaterialUploadRouteOptions {
  authorizeInstructor?: ModuleAccessAuthorizer
  hideStorageFilename?: boolean

  /** Explicit server-side opt-in for guarded PDF BLOB storage. */
  pdfBlobStorage?: boolean

  /** PDF-only modes never permit file-backed uploads. */
  pdfOnly?: boolean

  /** Trusted server configuration, never taken from request data. */
  uploadDirectory?: string

  /** Optional database for demonstration and testing environments. */
  database?: Database
}

/**
 * Handles learning material uploads and SQLite metadata persistence.
 * Instructor authorization is denied by default.
 */
export function createMaterialUploadRoutes(
  options: MaterialUploadRouteOptions = {},
) {
  return new Elysia().post(
    '/api/courses/:courseId/modules/:moduleId/materials',
    async ({ params, request, set }) => {
      const { courseId, moduleId } = params

      // Verify trusted instructor authorization.
      let authorized = false

      try {
        authorized =
          (await options.authorizeInstructor?.(request, courseId)) === true
      } catch {
        authorized = false
      }

      if (!authorized) {
        set.status = 403
        return { error: 'Instructor authorization required.' }
      }

      // Verify ownership using the selected database.
      const database = options.database ?? getContentDatabase()
      const module = getModulesFromDatabase(
        database,
        courseId,
      ).find((item) => item.id === moduleId)

      if (!module) {
        set.status = 404
        return { error: 'Learning module not found' }
      }

      // Require multipart form data.
      const contentType = request.headers.get('content-type') ?? ''

      if (!contentType.toLowerCase().startsWith('multipart/form-data;')) {
        set.status = 400
        return { error: 'Request must contain multipart form data' }
      }

      // Read the uploaded form safely.
      let form: Awaited<ReturnType<typeof request.formData>>

      try {
        form = await request.formData()
      } catch {
        set.status = 400
        return { error: 'Invalid upload form data' }
      }

      const file = form.get('file')

      if (!(file instanceof File)) {
        set.status = 400
        return { error: 'A file is required' }
      }

      // Validate the uploaded file.
      const validationError = validateLearningMaterial(file)

      if (validationError) {
        set.status = 400
        return { error: validationError }
      }

      const isPdf = file.type.toLowerCase() === 'application/pdf'
      if (!isPdf) {
        // Inspect the first 1 KiB for PDF headers, including markers that cross the boundary.
        const prefix = await new Response(file.slice(0, 1028)).text()
        if (/\.pdf[.\s]*$/i.test(file.name) || prefix.includes('%PDF-')) {
          set.status = 400
          return { error: 'PDF uploads require the application/pdf media type' }
        }
        if (options.pdfOnly) {
          set.status = 400
          return { error: 'Only PDF uploads are supported here' }
        }
      }

      // Protected PDF storage never falls back to physical files.
      if (isPdf) {
        const protectedStorageEnabled = options.pdfBlobStorage === true || options.pdfOnly === true
        if (!protectedStorageEnabled || !isPdfStorageTrusted(database)) {
          set.status = 503
          return { error: 'Trusted PDF storage unavailable' }
        }

        try {
          const bytes = new Uint8Array(await file.arrayBuffer())
          const pdfError = validatePdfBytes(bytes)

          if (pdfError) {
            set.status = 400
            return { error: pdfError }
          }

          const material: LearningMaterial = {
            id: crypto.randomUUID(),
            courseId,
            moduleId,
            filename: file.name,
            storedFilename: crypto.randomUUID(),
            size: file.size,
            mimeType: 'application/pdf',
            uploadedAt: new Date().toISOString(),
          }

          const persistedMaterial = saveLearningPdfMaterial(
            material,
            bytes,
            database,
          )

          set.status = 201

          if (options.hideStorageFilename) {
            const { storedFilename, ...materialMetadata } =
              persistedMaterial
            return { material: materialMetadata }
          }

          return { material: persistedMaterial }
        } catch {
          set.status = 500
          return { error: 'Unable to save uploaded file' }
        }
      }

      // Track the saved file for cleanup.
      let savedFilePath: string | undefined

      try {
        const savedFile = await saveLearningMaterial(
          file,
          options.uploadDirectory,
        )

        savedFilePath = savedFile.filePath

        const material: LearningMaterial = {
          id: crypto.randomUUID(),
          courseId,
          moduleId,
          filename: file.name,
          storedFilename: savedFile.storedFilename,
          size: file.size,
          mimeType: file.type,
          uploadedAt: new Date().toISOString(),
        }

        // Persist metadata in the selected database.
        const persistedMaterial = saveLearningMaterialMetadata(
          material,
          database,
        )

        set.status = 201
        if (options.hideStorageFilename) {
          const { storedFilename, ...materialMetadata } = persistedMaterial
          return { material: materialMetadata }
        }
        return { material: persistedMaterial }
      } catch {
        // Remove the uploaded file if metadata persistence fails.
        if (savedFilePath) {
          try {
            await unlink(savedFilePath)
          } catch (cleanupError) {
            console.error(
              'Unable to clean up failed material upload',
              cleanupError,
            )
          }
        }

        set.status = 500
        return { error: 'Unable to save uploaded file' }
      }
    },
    { parse: 'none' },
  )
}

// Retain the existing export with safe default authorization.
export const materialUploadRoutes = createMaterialUploadRoutes()
