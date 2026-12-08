import { join } from 'node:path'
import { createLocalContentDependencies, type LocalCourseFixture } from './content.local-mode'

export const localContentOrigin = 'http://localhost:3000'
const fixturePath = join(import.meta.dir, '.c3l-content-data', 'local-course-assignments.json')

type LocalContentDependencies = ReturnType<typeof createLocalContentDependencies>

let bootstrap: LocalContentDependencies | undefined

export function getLocalContentDependencies() {
  return bootstrap
}

export function assertLocalContentOptIn() {
  if (process.env.NODE_ENV === 'production' || process.env.C3L_CONTENT_LOCAL_C3L !== '1') {
    throw new Error('Development only. Set C3L_CONTENT_LOCAL_C3L=1 to opt in.')
  }
}

/** Only the dedicated launcher enters this scope before loading the module router. */
export async function withLocalContentBootstrap<T>(
  fetcher: NonNullable<Parameters<typeof createLocalContentDependencies>[2]>,
  buildApp: () => Promise<T>,
): Promise<T> {
  assertLocalContentOptIn()

  let dependencies: LocalContentDependencies
  try {
    const fixtures: unknown = await Bun.file(fixturePath).json()
    if (!Array.isArray(fixtures)) throw new Error('Expected an array of course assignments.')
    // The adapter validates each course and its assignment lists before granting access.
    dependencies = createLocalContentDependencies(
      localContentOrigin,
      fixtures as LocalCourseFixture[],
      fetcher,
    )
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
