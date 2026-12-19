import { AiError, type Llm } from "./types.js";

// Groq runs open models behind an OpenAI-style API.
export class Groq implements Llm {
  constructor(private key: string, private model = "openai/gpt-oss-120b") {}

  async gen(sys: string, text: string, json = false, max = 2048): Promise<string> {
    const call = () => fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${this.key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        messages: [{ role: "system", content: sys }, { role: "user", content: text }],
        max_completion_tokens: max,
        // gpt-oss models think before answering and the thinking is billed as output, so keep it short.
        ...(this.model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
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
