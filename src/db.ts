// Minimal client interface satisfied by both `pg` (Pool/Client) and PGlite (used in tests).
export interface Db {
  query<T = any>(sql: string, params?: any[]): Promise<{ rows: T[] }>;
  exec?(sql: string): Promise<unknown>;
}
