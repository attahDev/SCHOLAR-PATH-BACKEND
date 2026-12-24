import { AiError, type Llm } from "./types.js";
export { AiError, type Llm } from "./types.js";

export class Gemini implements Llm {
  constructor(private key: string, private model = "gemini-3.7-flash", private used?: (input: number, output: number) => Promise<void>) {}

  async gen(sys: string, text: string, json = false, max = 2048): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "x-goog-api-key": this.key, "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sys }] },
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: { maxOutputTokens: max, ...(json ? { responseMimeType: "application/json" } : {}) },
      }),
      signal: AbortSignal.timeout(120000),
    });
    if (!res.ok) throw new AiError("PROVIDER_ERROR", `Gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const d: any = await res.json();
    const u = d.usageMetadata;
    if (u?.promptTokenCount) await this.used?.(u.promptTokenCount, (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0));
    const parts: any[] = d.candidates?.[0]?.content?.parts ?? [];
    const out = parts.filter(p => !p.thought).map(p => p.text ?? "").join("").trim();
    if (!out) throw new AiError("PROVIDER_ERROR", "Empty response from Gemini");
    return out;
  }
}
