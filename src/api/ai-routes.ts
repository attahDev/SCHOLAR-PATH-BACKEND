import { route, ok, body, type Route } from "./routing.js";
import { ask, parse } from "../ai/advisor.js";
import { AiError, type Llm } from "../ai/gemini.js";

const need = (l: Llm | null): Llm => {
  if (!l) throw new AiError("NOT_CONFIGURED", "The AI advisor isn't set up yet");
  return l;
};

export const aiRoutes = (llm: Llm | null): Route[] => [
  route("POST", "/advisor/ask", async (db, u, req) => { const b = await body(req); return ok(200, await ask(db, need(llm), u, Number(b.opportunityId), b.question)); }),
  route("POST", "/advisor/parse", async (db, u, req) => { const b = await body(req); return ok(200, { suggestion: await parse(db, need(llm), u, b.text) }); }),
];
