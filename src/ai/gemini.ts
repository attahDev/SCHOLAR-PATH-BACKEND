export class AiError extends Error { constructor(public code: string, message: string) { super(message); } }

export interface Llm { gen(sys: string, text: string, json?: boolean): Promise<string> }

export class Gemini implements Llm {
  constructor(private key: string, private model = "gemini-3.7-flash") {}

  async gen(sys: string, text: string, json = false): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "x-goog-api-key": this.key, "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sys }] },
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: { maxOutputTokens: 8192, ...(json ? { responseMimeType: "application/json" } : {}) },
      }),
    });
    if (!res.ok) throw new AiError("PROVIDER_ERROR", `Gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const d: any = await res.json();
    const parts: any[] = d.candidates?.[0]?.content?.parts ?? [];
    const why = d.candidates?.[0]?.finishReason;
    if (why && why !== "STOP") console.warn(`Gemini finish reason: ${why}`);
    const out = parts.filter(p => !p.thought).map(p => p.text ?? "").join("").trim();
    if (!out) throw new AiError("PROVIDER_ERROR", "Empty response from Gemini");
    return out;
  }
}

export function makeLlm(): Llm | null {
  const key = process.env.GEMINI_API_KEY;
  if (!key) { console.warn("GEMINI_API_KEY not set: the AI advisor is off"); return null; }
  return new Gemini(key, process.env.GEMINI_MODEL || undefined);
}
