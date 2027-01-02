import { weigh } from "../src/decision/wishes.js";

let total = 0, bad = 0;
const check = (name: string, ok: boolean, extra = "") => { total++; if (!ok) bad++; console.log(`${ok ? "pass" : "FAIL"} ${name} ${ok ? "" : extra}`); };
const none: any = { studyMode: null, deliveryPref: null, monthlyBudget: null, careerInterests: null, startBy: null, englishTestOn: null };
const listing: any = { title: "MSc Cybersecurity", delivery: "online", studyMode: "part_time", livingMinEur: 12000, closesOn: "2027-10-01", rolling: false, requirements: [{ kind: "ielts_min" }] };

check("an empty profile changes nothing", weigh(none, listing).notes.length === 0 && weigh(none, listing).points === 0);
const off = weigh({ ...none, deliveryPref: "on_campus", studyMode: "full_time", monthlyBudget: 500, startBy: "2027-09-01", englishTestOn: "2027-11-01" }, listing);
check("mismatches are explained and rank lower", off.notes.length === 5 && off.points < 0, JSON.stringify(off));
const goal = weigh({ ...none, careerInterests: "I want to work in cybersecurity" }, listing);
check("a career goal in the title ranks higher", goal.points === 4 && goal.notes[0].polarity === "positive", JSON.stringify(goal));
console.log(`\n${total - bad}/${total} passed`);
if (bad) process.exit(1);
