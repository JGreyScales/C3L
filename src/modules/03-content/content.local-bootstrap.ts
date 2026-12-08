import type { Database } from 'bun:sqlite'
import { join } from 'node:path'
import { createLocalContentDependencies, type LocalCourseFixture } from './content.local-mode'

export const localContentOrigin = 'http://localhost:3000'
const fixturePath = join(import.meta.dir, '.c3l-content-data', 'local-course-assignments.json')

export interface LocalMemoryPdfDemo {
  database: Database
  uploadDirectory: string
}

type LocalContentDependencies = ReturnType<typeof createLocalContentDependencies> & {
  memoryPdf?: LocalMemoryPdfDemo
}

let bootstrap: LocalContentDependencies | undefined

export function getLocalContentDependencies() {
  return bootstrap
}

export function assertLocalContentOptIn() {
  if (process.env.NODE_ENV === 'production' || process.env.C3L_CONTENT_LOCAL_C3L !== '1') {
    throw new Error('Development only. Set C3L_CONTENT_LOCAL_C3L=1 to opt in.')
  }
}

export function assertFullC3lPdfOptIn() {
  assertLocalContentOptIn()
  if (process.env.C3L_CONTENT_FULL_PDF_DEMO !== '1') {
    throw new Error('Development only. Set C3L_CONTENT_FULL_PDF_DEMO=1 to opt in.')
  }
}

/** Only the dedicated launcher enters this scope before loading the module router. */
export async function withLocalContentBootstrap<T>(
  fetcher: NonNullable<Parameters<typeof createLocalContentDependencies>[2]>,
  buildApp: () => Promise<T>,
  memoryPdf?: LocalMemoryPdfDemo,
): Promise<T> {
  if (memoryPdf) assertFullC3lPdfOptIn()
  else assertLocalContentOptIn()

  let dependencies: LocalContentDependencies
  try {
    const fixtures: unknown = await Bun.file(fixturePath).json()
    if (!Array.isArray(fixtures)) throw new Error('Expected an array of course assignments.')
    // The adapter validates each course and its assignment lists before granting access.
    dependencies = {
      ...createLocalContentDependencies(
        localContentOrigin,
        fixtures as LocalCourseFixture[],
        fetcher,
        Boolean(memoryPdf),
      ),
      memoryPdf,
    }
  } catch {
    throw new Error('Missing or invalid .c3l-content-data/local-course-assignments.json.')
  }

  if (bootstrap) throw new Error('Local content bootstrap is already active.')
  bootstrap = dependencies
  try {
    return await buildApp()
  } finally {
    bootstrap = undefined
  }
}
