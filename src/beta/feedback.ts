import type { Db } from "../db.js";
import { assertAdmin } from "../catalog/common.js";
import { track } from "../events.js";
import { BetaError } from "./errors.js";

const KINDS = ["idea", "problem", "praise", "other"];
const DAILY = 20;

export async function sendFeedback(db: Db, userId: string, b: any): Promise<number> {
  const message = typeof b?.message === "string" ? b.message.trim() : "";
  if (message.length < 3 || message.length > 2000) throw new BetaError("INVALID", "Write between 3 and 2000 characters");
  const kind = KINDS.includes(b?.kind) ? b.kind : "other";
  const recent = (await db.query(`select count(*)::int c from feedback where user_id=$1 and created_at > now() - interval '1 day'`, [userId])).rows[0].c;
  if (recent >= DAILY) throw new BetaError("RATE_LIMITED", "That's a lot of feedback for one day. Thank you, and please try again tomorrow");
  const page = typeof b?.page === "string" ? b.page.slice(0, 200) : null;
  const id = (await db.query(`insert into feedback (user_id, kind, message, page) values ($1,$2,$3,$4) returning id`, [userId, kind, message, page])).rows[0].id;
  await track(db, userId, "feedback_sent", { kind });
  return id;
}

export async function listFeedback(db: Db, adminId: string, status?: string) {
  await assertAdmin(db, adminId);
  return (await db.query(
    `select f.id, f.kind, f.message, f.page, f.status, f.created_at, u.email
       from feedback f left join users u on u.id = f.user_id
      where ($1::text is null or f.status = $1) order by f.created_at desc limit 200`, [status || null])).rows;
}

export async function setFeedbackStatus(db: Db, adminId: string, id: number, status: string): Promise<void> {
  await assertAdmin(db, adminId);
  if (!["new", "seen", "done"].includes(status)) throw new BetaError("INVALID", "Unknown status");
  const r = await db.query(`update feedback set status=$2 where id=$1 returning id`, [id, status]);
  if (!r.rows.length) throw new BetaError("NOT_FOUND", "Feedback not found");
}
