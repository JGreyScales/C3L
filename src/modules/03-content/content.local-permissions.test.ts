import { describe, expect, test } from 'bun:test'
import type { AuthenticatedUser } from './content.auth'
import { createLocalCoursePermissions } from './content.local-permissions'
import { createLocalContentDependencies } from './content.local-mode'
import { authorizeCourseAccess } from './content.policy'

const fixtures = [
  {
    courseId: 'course-1',
    instructorUserIds: ['test-instructor'],
    studentUserIds: ['test-student'],
  },
]

const instructor: AuthenticatedUser = {
  id: 'test-instructor',
  role: 'instructor',
  active: true,
}

const student: AuthenticatedUser = {
  id: 'test-student',
  role: 'student',
  active: true,
}

describe('Local course permissions', () => {
  const permissions = createLocalCoursePermissions(fixtures)

  test('allows assigned instructor to manage course', async () => {
    expect(await permissions.canManage(instructor, 'course-1')).toBe(true)
  })

  test('allows assigned student to study course', async () => {
    expect(await permissions.canStudy(student, 'course-1')).toBe(true)
  })

  test('rejects cross-course instructor access', async () => {
    expect(await permissions.canManage(instructor, 'course-2')).toBe(false)
  })

  test('rejects cross-course student access', async () => {
    expect(await permissions.canStudy(student, 'course-2')).toBe(false)
  })

  test('rejects inactive instructor', async () => {
    expect(await permissions.canManage({ ...instructor, active: false }, 'course-1')).toBe(false)
  })

  test('rejects inactive student', async () => {
    expect(await permissions.canStudy({ ...student, active: false }, 'course-1')).toBe(false)
  })

  test('rejects unassigned instructor', async () => {
    expect(await permissions.canManage({ ...instructor, id: 'unknown-user' }, 'course-1')).toBe(
      false,
    )
  })

  test('rejects unassigned student', async () => {
    expect(await permissions.canStudy({ ...student, id: 'unknown-user' }, 'course-1')).toBe(false)
  })

  test('rejects student management access', async () => {
    expect(await permissions.canManage(student, 'course-1')).toBe(false)
  })

  test('rejects instructor study access', async () => {
    expect(await permissions.canStudy(instructor, 'course-1')).toBe(false)
  })

  test('rejects admin privilege bypass', async () => {
    expect(await permissions.canManage({ ...instructor, role: 'admin' }, 'course-1')).toBe(false)

    expect(await permissions.canStudy({ ...student, role: 'admin' }, 'course-1')).toBe(false)
  })

  test('rejects duplicate course configuration', () => {
    expect(() => createLocalCoursePermissions([fixtures[0], fixtures[0]])).toThrow()
  })

  test('rejects blank course identifiers', () => {
    expect(() => createLocalCoursePermissions([{ ...fixtures[0], courseId: '' }])).toThrow()
  })

  test('rejects empty assignment configuration', async () => {
    const empty = createLocalCoursePermissions([])
    expect(await empty.canManage(instructor, 'course-1')).toBe(false)
    expect(await empty.canStudy(student, 'course-1')).toBe(false)
  })
})

describe('Local authorization security', () => {
  const permissions = createLocalCoursePermissions(fixtures)

  test('rejects archived course', async () => {
    const result = await authorizeCourseAccess(instructor, 'course-1', 'manage', {
      permissions,
      courses: {
        async getCourse() {
          return {
            id: 'course-1',
            title: 'Test course',
            archived: true,
          }
        },
      },
    })

    expect(result).toEqual({ allowed: false, status: 403 })
  })

  test('rejects missing course', async () => {
    const result = await authorizeCourseAccess(student, 'course-1', 'study', {
      permissions,
      courses: {
        async getCourse() {
          return null
        },
      },
    })

    expect(result).toEqual({ allowed: false, status: 404 })
  })

  test('fails closed when course service is unavailable', async () => {
    const result = await authorizeCourseAccess(instructor, 'course-1', 'manage', {
      permissions,
      courses: {
        async getCourse() {
          throw new Error('Service unavailable')
        },
      },
    })

    expect(result).toEqual({ allowed: false, status: 503 })
  })

  test('rejects anonymous instructor request', async () => {
    const dependencies = createLocalContentDependencies('http://localhost:3000', fixtures)

    const request = new Request('http://localhost:3000/03-content')

    expect(await dependencies.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects forged identity headers', async () => {
    const dependencies = createLocalContentDependencies('http://localhost:3000', fixtures)

    const request = new Request('http://localhost:3000/03-content', {
      headers: {
        'x-user-id': 'test-instructor',
        'x-user-role': 'instructor',
      },
    })

    expect(await dependencies.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects unapproved trusted origin', () => {
    expect(() => createLocalContentDependencies('http://127.0.0.1:3000', fixtures)).toThrow()
  })
})

describe('Local dependency adapter verification', () => {
  const origin = 'http://localhost:3000'

  const request = new Request(`${origin}/03-content`, {
    headers: { cookie: 'test-session=mock' },
  })

  const course = {
    id: 'course-1',
    title: 'Test course',
    archived: false,
  }

  function dependencies(
    user: unknown = instructor,
    courseBody: unknown = { courses: [course] },
    identityStatus = 200,
    courseStatus = 200,
  ) {
    return createLocalContentDependencies(origin, fixtures, async (input) => {
      const url = String(input)

      if (url === `${origin}/01-identity-users/api/me`) {
        return Response.json({ user }, { status: identityStatus })
      }

      if (url === `${origin}/02-courses/api/courses`) {
        return Response.json(courseBody, { status: courseStatus })
      }

      throw new Error('Unexpected endpoint')
    })
  }

  test('allows authenticated assigned instructor', async () => {
    expect(await dependencies().authorizeInstructor(request, 'course-1')).toBe(true)
  })

  test('allows authenticated assigned student', async () => {
    const deps = dependencies(student)
    const user = await deps.identity.currentUser(request)

    expect(user).toEqual(student)

    if (!user) throw new Error('Expected authenticated student')

    const result = await authorizeCourseAccess(user, 'course-1', 'study', deps)

    expect(result.allowed).toBe(true)
  })

  test('rejects authenticated inactive instructor', async () => {
    const deps = dependencies({ ...instructor, active: false })

    expect(await deps.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects authenticated wrong role', async () => {
    expect(await dependencies(student).authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects authenticated admin bypass', async () => {
    const deps = dependencies({ ...instructor, role: 'admin' })

    expect(await deps.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects authenticated cross-course request', async () => {
    const deps = dependencies(instructor, {
      courses: [course, { ...course, id: 'course-2' }],
    })

    expect(await deps.authorizeInstructor(request, 'course-2')).toBe(false)
  })

  test('rejects archived course from Module 2', async () => {
    const deps = dependencies(instructor, {
      courses: [{ ...course, archived: true }],
    })

    expect(await deps.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects missing course from Module 2', async () => {
    const deps = dependencies(instructor, { courses: [] })

    expect(await deps.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects malformed course response', async () => {
    const deps = dependencies(instructor, { invalid: true })

    expect(await deps.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects missing archived status', async () => {
    const deps = dependencies(instructor, {
      courses: [{ id: 'course-1', title: 'Test course' }],
    })

    expect(await deps.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects duplicate course records', async () => {
    const deps = dependencies(instructor, {
      courses: [course, course],
    })

    expect(await deps.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects invalid identity response', async () => {
    const deps = dependencies({ id: 'test-instructor' })

    expect(await deps.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects unavailable identity service', async () => {
    const deps = dependencies(instructor, { courses: [course] }, 503)

    expect(await deps.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects unavailable course service', async () => {
    const deps = dependencies(instructor, { courses: [course] }, 200, 503)

    expect(await deps.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects network failure', async () => {
    const deps = createLocalContentDependencies(origin, fixtures, async () => {
      throw new Error('Network unavailable')
    })

    expect(await deps.authorizeInstructor(request, 'course-1')).toBe(false)
  })

  test('rejects activation in production', () => {
    const previous = Bun.env.NODE_ENV

    try {
      Bun.env.NODE_ENV = 'production'

      expect(() => createLocalContentDependencies(origin, fixtures)).toThrow()
    } finally {
      if (previous === undefined) {
        delete Bun.env.NODE_ENV
      } else {
        Bun.env.NODE_ENV = previous
      }
    }
  })
})
