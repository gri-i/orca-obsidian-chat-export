import { createRequire } from 'node:module'

export interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[]
  get(...params: unknown[]): Record<string, unknown> | undefined
}

export interface SqliteDatabase {
  prepare(sql: string): SqliteStatement
  close(): void
}

type SqliteDbCtor = new (
  path: string,
  options?: { readOnly?: boolean }
) => SqliteDatabase

let cachedCtor: SqliteDbCtor | null | undefined

export function loadSqliteCtor(): SqliteDbCtor | null {
  if (cachedCtor !== undefined) return cachedCtor
  try {
    const req = createRequire(import.meta.url)
    const mod = req('node:sqlite') as {
      Database?: SqliteDbCtor
      DatabaseSync?: SqliteDbCtor
    }
    cachedCtor = mod.DatabaseSync ?? mod.Database ?? null
  } catch {
    cachedCtor = null
  }
  return cachedCtor
}
