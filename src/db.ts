export interface Db {
  query<T = any>(sql: string, params?: any[]): Promise<{ rows: T[] }>;
  exec?(sql: string): Promise<unknown>;
}
