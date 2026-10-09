import { createHmac, createHash, timingSafeEqual } from "node:crypto";
import type { Db } from "../db.js";
import { recordWebhookEvent } from "../webhooks.js";
import { currentPlanCode, usage } from "../entitlements.js";

/**
 * Paystack billing (chosen because it settles in NGN and supports Nigerian cards/bank transfer).
 * Entitlements still come ONLY from the subscriptions table via src/entitlements.ts --
 * this module's job is to keep that table truthful.
 * Env: PAYSTACK_SECRET_KEY, CHECKOUT_RETURN_URL (where Paystack sends the user after paying).
 */
export class BillingError extends Error { constructor(public code: string, message: string) { super(message); } }

const API = "https://api.paystack.co";
const secret = () => process.env.PAYSTACK_SECRET_KEY ?? "";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ps(path: string, init?: { method?: string; body?: unknown }): Promise<any> {
  if (!secret()) throw new BillingError("PROVIDER_NOT_CONFIGURED", "Payments are not configured yet");
  const res = await fetch(API + path, {
    method: init?.method ?? "GET",
    headers: { authorization: `Bearer ${secret()}`, "content-type": "application/json" },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json.status === false) throw new BillingError("PROVIDER_ERROR", json.message ?? `Payment provider error (${res.status})`);
  return json.data;
}

export function verifySignature(raw: string, signature: string | undefined, key = secret()): boolean {
  if (!key || !signature) return false;
  const expected = Buffer.from(createHmac("sha512", key).update(raw).digest("hex"));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export async function listPlans(db: Db) {
  const rows = (await db.query(
    `select p.code, p.name, p.description, p.price_cents, p.currency, p.billing_interval,
            coalesce((select array_agg(feature_key order by feature_key) from plan_features where plan_id = p.id), '{}') as features
       from plans p where p.active order by p.price_cents nulls last, p.id`)).rows;
  return rows.map((r: any) => ({ ...r, purchasable: r.code !== "free" && r.price_cents != null && r.price_cents > 0 }));
}

export async function createCheckout(db: Db, userId: string, planCode: string): Promise<{ authorizationUrl: string; reference: string }> {
  const plan = (await db.query(`select id, code, price_cents, currency, provider_plan_code from plans where code=$1 and active`, [planCode])).rows[0];
  if (!plan || plan.code === "free") throw new BillingError("INVALID_PLAN", "Choose a paid plan");
  if (plan.price_cents == null || plan.price_cents <= 0) throw new BillingError("PRICE_NOT_SET", "This plan is not available for purchase yet");
  const email = (await db.query(`select email from users where id=$1 and deleted_at is null`, [userId])).rows[0]?.email;
  if (!email) throw new BillingError("NOT_FOUND", "User not found");
  const data = await ps("/transaction/initialize", { method: "POST", body: {
    email, amount: plan.price_cents, currency: plan.currency, callback_url: process.env.CHECKOUT_RETURN_URL || undefined,
    metadata: { userId, planCode }, ...(plan.provider_plan_code ? { plan: plan.provider_plan_code } : {}),
  }});
  return { authorizationUrl: data.authorization_url, reference: data.reference };
}

const addInterval = (from: Date, interval: string) => {
  const d = new Date(from);
  if (interval === "annual") d.setUTCFullYear(d.getUTCFullYear() + 1); else d.setUTCMonth(d.getUTCMonth() + 1);
  return d;
};

async function resolveUser(db: Db, d: any): Promise<string | null> {
  const id = d?.metadata?.userId;
  if (typeof id === "string" && UUID_RE.test(id)) {
    const r = await db.query(`select id from users where id=$1 and deleted_at is null`, [id]);
    if (r.rows[0]) return r.rows[0].id;
  }
  const email = d?.customer?.email;
  if (email) return (await db.query(`select id from users where lower(email)=lower($1) and deleted_at is null`, [email])).rows[0]?.id ?? null;
  return null;
}

async function latestSub(db: Db, userId: string, subCode?: string) {
  if (subCode) {
    const r = await db.query(`select * from subscriptions where provider='paystack' and provider_subscription_id=$1`, [subCode]);
    if (r.rows[0]) return r.rows[0];
  }
  return (await db.query(`select * from subscriptions where user_id=$1 and provider='paystack' order by created_at desc limit 1`, [userId])).rows[0] ?? null;
}

async function activate(db: Db, userId: string, planId: number, interval: string, now: Date, customerCode?: string, subCode?: string) {
  const end = addInterval(now, interval);
  const sub = await latestSub(db, userId, subCode);
  if (sub) {
    await db.query(
      `update subscriptions set plan_id=$2, status='active', current_period_start=$3, current_period_end=$4, cancel_at_period_end=false, cancelled_at=null,
         provider_customer_id=coalesce($5, provider_customer_id), provider_subscription_id=coalesce($6, provider_subscription_id), updated_at=now() where id=$1`,
      [sub.id, planId, now.toISOString(), end.toISOString(), customerCode ?? null, subCode ?? null]);
  } else {
    await db.query(
      `insert into subscriptions (user_id, plan_id, status, provider, provider_customer_id, provider_subscription_id, started_at, current_period_start, current_period_end)
       values ($1,$2,'active','paystack',$3,$4,$5,$5,$6)`, [userId, planId, customerCode ?? null, subCode ?? null, now.toISOString(), end.toISOString()]);
  }
}

/** Applies one verified provider event to the subscriptions table. Returns what it did, for logs/tests. */
export async function applyEvent(db: Db, ev: any, now = new Date()): Promise<string> {
  const type: string = ev?.event, d = ev?.data ?? {};
  const userId = await resolveUser(db, d);
  if (!userId) return `ignored:${type}:no_user`;
  const subCode: string | undefined = d.subscription?.subscription_code ?? d.subscription_code;
  switch (type) {
    case "charge.success": {
      const planCode: string | undefined = d.metadata?.planCode;
      const plan = planCode
        ? (await db.query(`select id, billing_interval from plans where code=$1 and active`, [planCode])).rows[0]
        : (await db.query(`select p.id, p.billing_interval from subscriptions s join plans p on p.id=s.plan_id where s.user_id=$1 and s.provider='paystack' order by s.created_at desc limit 1`, [userId])).rows[0];
      if (!plan) return "ignored:charge.success:no_plan";
      await activate(db, userId, plan.id, plan.billing_interval, now, d.customer?.customer_code, subCode);
      return "activated";
    }
    case "subscription.create": {
      let sub = await latestSub(db, userId);
      if (!sub) {
        const plan = d.plan?.plan_code ? (await db.query(`select id, billing_interval from plans where provider_plan_code=$1`, [d.plan.plan_code])).rows[0] : null;
        if (!plan) return "ignored:subscription.create:no_plan";
        await activate(db, userId, plan.id, plan.billing_interval, now, d.customer?.customer_code, d.subscription_code);
        return "activated";
      }
      await db.query(`update subscriptions set provider_subscription_id=$2, provider_customer_id=coalesce($3, provider_customer_id),
        current_period_end=coalesce($4::timestamptz, current_period_end), updated_at=now() where id=$1`,
        [sub.id, d.subscription_code, d.customer?.customer_code ?? null, d.next_payment_date ?? null]);
      return "linked";
    }
    case "subscription.not_renew":
    case "subscription.disable": {
      const sub = await latestSub(db, userId, subCode);
      if (!sub) return `ignored:${type}:no_sub`;
      // 'cancelled' keeps Premium until current_period_end (see planForSubscription), then falls to Free.
      await db.query(`update subscriptions set status='cancelled', cancel_at_period_end=true, cancelled_at=coalesce(cancelled_at, now()), updated_at=now() where id=$1`, [sub.id]);
      return "cancelled";
    }
    case "invoice.payment_failed": {
      const sub = await latestSub(db, userId, subCode);
      if (!sub) return "ignored:invoice.payment_failed:no_sub";
      await db.query(`update subscriptions set status='past_due', updated_at=now() where id=$1`, [sub.id]);
      return "past_due";
    }
    default: return `ignored:${type}`;
  }
}

/** Verify -> dedupe -> apply. A failed apply releases the event so Paystack's retry can succeed. */
export async function processWebhook(db: Db, raw: string, signature: string | undefined, now = new Date()): Promise<{ duplicate: boolean; result?: string }> {
  if (!verifySignature(raw, signature)) throw new BillingError("BAD_SIGNATURE", "Invalid webhook signature");
  const ev = JSON.parse(raw);
  const eventId = createHash("sha256").update(raw).digest("hex");   // Paystack sends no event id; identical retries have identical bodies
  if (!(await recordWebhookEvent(db, "paystack", eventId, String(ev.event), ev))) return { duplicate: true };
  try {
    const result = await applyEvent(db, ev, now);
    await db.query(`update webhook_events set processed_at=now() where provider='paystack' and provider_event_id=$1`, [eventId]);
    return { duplicate: false, result };
  } catch (e) {
    await db.query(`delete from webhook_events where provider='paystack' and provider_event_id=$1`, [eventId]);
    throw e;
  }
}

export async function cancelSubscription(db: Db, userId: string): Promise<void> {
  const sub = (await db.query(`select * from subscriptions where user_id=$1 and provider='paystack' and provider_subscription_id is not null order by created_at desc limit 1`, [userId])).rows[0];
  if (!sub) throw new BillingError("NO_SUBSCRIPTION", "No active paid subscription to cancel");
  const info = await ps(`/subscription/${encodeURIComponent(sub.provider_subscription_id)}`);
  await ps("/subscription/disable", { method: "POST", body: { code: sub.provider_subscription_id, token: info.email_token } });
  await db.query(`update subscriptions set status='cancelled', cancel_at_period_end=true, cancelled_at=now(), updated_at=now() where id=$1`, [sub.id]);
}

export async function subscriptionView(db: Db, userId: string) {
  const sub = (await db.query(
    `select s.status, s.provider, s.current_period_start, s.current_period_end, s.cancel_at_period_end, p.code as plan_code, p.name, p.price_cents, p.currency, p.billing_interval
       from subscriptions s join plans p on p.id=s.plan_id where s.user_id=$1 order by s.created_at desc limit 1`, [userId])).rows[0] ?? null;
  return {
    effectivePlan: await currentPlanCode(db, userId),
    subscription: sub,
    usage: { recommendations: await usage(db, userId, "recommendations"), savedOpportunities: await usage(db, userId, "saved_opportunities") },
  };
}
