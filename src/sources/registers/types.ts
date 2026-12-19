export interface Mapped { ref: string; record: any; uncertain: string[] }
export interface MapStats { rows: number; mapped: number; skipped: Record<string, number> }
export type ResolveUni = (name: string) => string;
export const bump = (o: Record<string, number>, k: string) => { o[k] = (o[k] ?? 0) + 1; };
export const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ""));
