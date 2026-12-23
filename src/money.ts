import { readFileSync } from "node:fs";

const rates: Record<string, number> = JSON.parse(readFileSync(new URL("../data/fx.json", import.meta.url), "utf8")).per_eur;

export function toEur(amount: number, code: string | null | undefined): number | null {
  const rate = rates[(code ?? "EUR").trim().toUpperCase()];
  return rate ? Math.round(amount / rate) : null;
}

export function yearly(amount: number, code: string | null | undefined, period: string | null | undefined, months: number | null | undefined): number | null {
  if (period === "total" && !months) return null;
  const times = period === "semester" ? 2 : period === "month" ? 12 : period === "total" ? 1 / Math.max(1, months! / 12) : 1;
  return toEur(amount * times, code);
}
