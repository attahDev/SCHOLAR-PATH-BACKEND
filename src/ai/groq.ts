import { AiError, type Llm } from "./types.js";

// Groq runs open models behind an OpenAI-style API.
// Each model has its own daily allowance on the free plan. When one is used up, the next one takes over until tomorrow.
export const CHAT = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];
export const CRAWL = [...CHAT, "qwen/qwen3.8-27b"];

export class Groq implements Llm {
  private models: string[];
  private spent = new Map<string, string>();
  constructor(private key: string, model: string | string[] = CHAT) {
    this.models = (Array.isArray(model) ? model : model.split(",")).map(m => m.trim()).filter(Boolean);
  }

  async gen(sys: string, text: string, json = false, max = 2048): Promise<string> {
    const day = new Date().toISOString().slice(0, 10);
    for (const m of this.models.filter(x => this.spent.get(x) !== day)) {
      try { return await this.one(m, sys, text, json, max); }
      catch (e) { if (e instanceof AiError && e.code === "DAILY_LIMIT") { this.spent.set(m, day); continue; } throw e; }
    }
    throw new AiError("DAILY_LIMIT", "Every Groq model has used its daily allowance");
  }

  private async one(model: string, sys: string, text: string, json: boolean, max: number): Promise<string> {
    const call = () => fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${this.key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: sys }, { role: "user", content: text }],
        max_completion_tokens: max,
        // gpt-oss models think before answering and the thinking is billed as output, so keep it short.
        ...(model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
        ...(model.startsWith("qwen/") ? { reasoning_effort: "none" } : {}),
        ...(json ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: AbortSignal.timeout(120000),
    });
    let res = await call();
    if (res.status === 429) {
      const body = await res.text();
      if (/per day|TPD|RPD/i.test(body)) throw new AiError("DAILY_LIMIT", `Groq daily limit reached: ${body.slice(0, 160)}`);
      const wait = Number(res.headers.get("retry-after"));
      if (wait > 0 && wait <= 60) { await new Promise(r => setTimeout(r, wait * 1000 + 250)); res = await call(); }
      else throw new AiError("PROVIDER_ERROR", `Groq 429: ${body.slice(0, 200)}`);
    }
    if (!res.ok) throw new AiError("PROVIDER_ERROR", `Groq ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const d: any = await res.json();
    const out = String(d.choices?.[0]?.message?.content ?? "").trim();
    if (!out) throw new AiError("PROVIDER_ERROR", "Empty response from Groq");
    return out;
  }
}
