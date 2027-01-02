import type { ProfileBundle } from "./profileBundle.js";
import type { OpportunityBundle } from "./opportunityBundle.js";

export interface Note { polarity: "positive" | "warning"; text: string }

const PLAIN = new Set(["want", "work", "working", "become", "career", "would", "like", "with", "from", "that", "this", "into", "after", "study", "degree", "master", "masters", "job", "field", "company", "industry"]);
const terms = (s: string) => [...new Set(s.toLowerCase().split(/[^a-z]+/).filter(w => w.length > 3 && !PLAIN.has(w)))];
const label = (v: string) => v.replace("_", " ").replace("on campus", "on-campus").replace(" time", "-time");

export function weigh(p: ProfileBundle, o: OpportunityBundle): { notes: Note[]; points: number } {
  const notes: Note[] = [];
  let points = 0;
  const add = (polarity: Note["polarity"], text: string, n: number) => { notes.push({ polarity, text }); points += n; };

  if (p.deliveryPref && p.deliveryPref !== "either" && o.delivery && o.delivery !== "hybrid" && o.delivery !== p.deliveryPref)
    add("warning", `Taught ${label(o.delivery)}, and you prefer ${label(p.deliveryPref)}`, -10);
  if (p.studyMode && p.studyMode !== "either" && o.studyMode && o.studyMode !== "either" && o.studyMode !== p.studyMode)
    add("warning", `Listed as ${label(o.studyMode)}, and you prefer ${label(p.studyMode)}`, -8);
  const monthly = o.livingMinEur == null ? null : Math.round(o.livingMinEur / 12);
  if (p.monthlyBudget != null && monthly != null && monthly > p.monthlyBudget)
    add("warning", `Living costs start around €${monthly.toLocaleString()} a month, above your €${p.monthlyBudget.toLocaleString()}`, -6);
  const hits = terms(p.careerInterests ?? "").filter(w => o.title.toLowerCase().includes(w)).slice(0, 3);
  if (hits.length) add("positive", `Matches your career goal: ${hits.join(", ")}`, 4 * hits.length);
  if (p.startBy && o.closesOn && !o.rolling && o.closesOn >= p.startBy)
    add("warning", `Applications close ${o.closesOn}, after the month you want to start`, -8);
  if (p.englishTestOn && o.closesOn && !o.rolling && p.englishTestOn > o.closesOn && o.requirements.some(r => r.kind === "ielts_min" || r.kind === "toefl_min"))
    add("warning", `Your English test date is after applications close on ${o.closesOn}`, -4);
  return { notes, points };
}
