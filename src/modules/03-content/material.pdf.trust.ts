/**
 * Module 3: PDF storage trust boundary.
 *
 * Persistent PDF storage remains disabled until
 * filesystem security has been independently verified.
 */

import type { Database } from 'bun:sqlite'

/**
 * Permit isolated in-memory PDF storage only.
 *
 * A database filename or configuration flag alone
 * cannot establish persistent filesystem trust.
 */
export function isPdfStorageTrusted(
  database: Database,
): boolean {
  try {
    if (database.filename !== ':memory:') {
      return false
    }

    const databases = database
      .query('PRAGMA database_list')
      .all() as {
        name: string
        file: string
      }[]

    return (
      databases.length === 1 &&
      databases[0]?.name === 'main' &&
      databases[0]?.file === ''
    )
  } catch {
    return false
  }
}
