import type { Db } from "../db.js";
import { stageRecord } from "./staging.js";

export interface Row { index: number; title: string; id: number | null; errors: string[] }

export async function importRecords(db: Db, records: unknown): Promise<Row[]> {
  if (!Array.isArray(records)) return [{ index: 0, title: "", id: null, errors: ["The file must hold a list of records"] }];
  const out: Row[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec: any = records[i];
    const title = typeof rec?.title === "string" ? rec.title : "";
    if (!rec || typeof rec !== "object") { out.push({ index: i, title, id: null, errors: ["Not a record"] }); continue; }
    try {
      const r = await stageRecord(db, { origin: "import", extracted: rec });
      out.push({ index: i, title, id: r.id, errors: r.errors });
    } catch (e: any) {
      out.push({ index: i, title, id: null, errors: [e?.message ?? "Could not stage"] });
    }
  }
  return out;
}
