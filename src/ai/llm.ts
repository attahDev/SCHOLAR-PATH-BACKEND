import type { Db } from "../db.js";
import type { Llm } from "./types.js";
import { withBackup } from "./backup.js";
import { Gemini } from "./gemini.js";
import { Groq, CRAWL } from "./groq.js";

export type Provider = "groq" | "gemini";

// Groq is used when GROQ_API_KEY is set. Gemini stays as a fallback for hosts that still have the old key.
export function aiProvider(): Provider | null {
  if (process.env.GROQ_API_KEY) return "groq";
  if (process.env.GEMINI_API_KEY) return "gemini";
  return null;
}

export function makeLlm(models?: string[]): Llm | null {
  const p = aiProvider();
  if (!p) { console.warn("GROQ_API_KEY not set: the AI advisor and the crawler's page reading are off"); return null; }
  if (p === "groq") { console.log("AI provider: Groq"); return new Groq(process.env.GROQ_API_KEY!, process.env.GROQ_MODEL || models); }
  console.log("AI provider: Gemini (fallback)");
  return new Gemini(process.env.GEMINI_API_KEY!, process.env.GEMINI_MODEL || undefined);
}

export const makeCrawlLlm = (db: Db) => withBackup(db, aiProvider() === "groq" ? makeLlm(CRAWL) : null) ?? makeLlm(CRAWL);
