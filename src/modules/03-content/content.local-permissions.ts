import type { AuthenticatedUser } from './content.auth'
import type { CoursePermissionAdapter } from './content.policy'

export interface LocalCourseFixture {
  courseId: string
  instructorUserIds: string[]
  studentUserIds: string[]
}

export function createLocalCoursePermissions(
  fixtures: LocalCourseFixture[],
  allowAssignedAdmins = false,
): CoursePermissionAdapter {
  const assignments = new Map<string, { instructors: Set<string>; students: Set<string> }>()

  const validId = (id: unknown): id is string =>
    typeof id === 'string' && id.length > 0 && id === id.trim()

  for (const fixture of fixtures) {
    if (
      !validId(fixture.courseId) ||
      assignments.has(fixture.courseId) ||
      !Array.isArray(fixture.instructorUserIds) ||
      !Array.isArray(fixture.studentUserIds) ||
      !fixture.instructorUserIds.every(validId) ||
      !fixture.studentUserIds.every(validId)
    ) {
      throw new Error('Invalid local course assignment configuration.')
    }

    assignments.set(fixture.courseId, {
      instructors: new Set(fixture.instructorUserIds),
      students: new Set(fixture.studentUserIds),
    })
  }

  function isActiveUser(user: AuthenticatedUser): boolean {
    return user.active === true && validId(user.id)
  }

  return {
    async canManage(user, courseId) {
      return (
        isActiveUser(user) &&
        (user.role === 'instructor' || (allowAssignedAdmins && user.role === 'admin')) &&
        assignments.get(courseId)?.instructors.has(user.id) === true
      )
    },

    async canStudy(user, courseId) {
      return (
        isActiveUser(user) &&
        user.role === 'student' &&
        assignments.get(courseId)?.students.has(user.id) === true
      )
    },
  }
}
