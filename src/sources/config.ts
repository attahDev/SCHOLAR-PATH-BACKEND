// Reads the crawler settings from data/auto.json so nothing needs setting on the host.
import { readFileSync } from "node:fs";

export interface AutoConfig { excludeCountries: string[]; schoolsPerCountry: number; schoolsEveryDays: number; pagesEveryDays: number; discoveryPerHour: number; programmesPerHour: number; seedVersion: number; geminiPerDay: number; pageChars: number }

const DEFAULTS: AutoConfig = { excludeCountries: [], schoolsPerCountry: 100, schoolsEveryDays: 30, pagesEveryDays: 14, discoveryPerHour: 200, programmesPerHour: 60, seedVersion: 1, geminiPerDay: 300, pageChars: 16000 };

export function loadAutoConfig(): AutoConfig {
  try { return { ...DEFAULTS, ...JSON.parse(readFileSync(new URL("../../data/auto.json", import.meta.url), "utf8")) }; }
  catch (e: any) { console.error("Could not read data/auto.json, using defaults:", e?.message); return DEFAULTS; }
}

export const autoConfig = loadAutoConfig();
