import { createIdentityAdapter } from './content.auth'
import { createLocalCoursePermissions, type LocalCourseFixture } from './content.local-permissions'
import { authorizeCourseAccess, type CourseAdapter, type CourseInfo } from './content.policy'
import type { ModuleAccessAuthorizer } from './module.access.routes'

export type { LocalCourseFixture } from './content.local-permissions'

export function createLocalContentDependencies(
  trustedOrigin: string,
  fixtures: LocalCourseFixture[],
  fetcher: NonNullable<Parameters<typeof createIdentityAdapter>[0]['fetcher']> = fetch,
  allowAssignedAdmins = false,
) {
  if (Bun.env.NODE_ENV === 'production') {
    throw new Error('Local content permissions cannot run in production.')
  }

  if (trustedOrigin !== 'http://localhost:3000') {
    throw new Error('Invalid local content origin.')
  }

  const identity = createIdentityAdapter({ origin: trustedOrigin, fetcher })
  const permissions = createLocalCoursePermissions(fixtures, allowAssignedAdmins)
  const endpoint = new URL('/02-courses/api/courses', trustedOrigin)

  const courses: CourseAdapter = {
    async getCourse(courseId): Promise<CourseInfo | null> {
      const response = await fetcher(endpoint, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(3000),
      })

      if (!response.ok) {
        throw new Error('Course service unavailable.')
      }

      const body: unknown = await response.json()

      if (
        typeof body !== 'object' ||
        body === null ||
        !('courses' in body) ||
        !Array.isArray(body.courses)
      ) {
        throw new Error('Invalid course service response.')
      }

      const seen = new Set<string>()
      let result: CourseInfo | null = null

      for (const course of body.courses) {
        if (
          typeof course !== 'object' ||
          course === null ||
          typeof course.id !== 'string' ||
          !course.id.trim() ||
          typeof course.title !== 'string' ||
          typeof course.archived !== 'boolean' ||
          seen.has(course.id)
        ) {
          throw new Error('Invalid course record.')
        }

        seen.add(course.id)

        if (course.id === courseId) {
          result = {
            id: course.id,
            title: course.title,
            archived: course.archived,
          }
        }
      }

      return result
    },
  }

  const authorizeInstructor: ModuleAccessAuthorizer = async (request, courseId) => {
    try {
      const user = await identity.currentUser(request)

      if (!user) return false

      const result = await authorizeCourseAccess(user, courseId, 'manage', { courses, permissions })

      return result.allowed
    } catch {
      return false
    }
  }

  return {
    identity,
    courses,
    permissions,
    authorizeInstructor,
  }
}
