import type { Database } from 'bun:sqlite'
import type { StudentPdfDependencies } from './content.student.pdf.routes'
import { getLearningPdfBytes } from './material.service'

/** Bind the same guarded database used for the authorized material metadata. */
export function createGuardedStudentPdfReader(
  database: Database,
): StudentPdfDependencies['readPdf'] {
  return async ({ courseId, moduleId, materialId }) =>
    getLearningPdfBytes(courseId, moduleId, materialId, database)
}
