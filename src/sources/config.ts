// Reads the crawler settings from data/auto.json so nothing needs setting on the host.
import { readFileSync } from "node:fs";

export interface AutoConfig { excludeCountries: string[]; schoolsPerCountry: number; schoolsEveryDays: number; pagesEveryDays: number; discoveryPerHour: number; programmesPerHour: number; seedVersion: number; aiPerDay: number; pageChars: number; aiGapSeconds: number; labelSchools: boolean; registersPerDay: number; europePerDay: number; slowCountries: string[]; firstCountries: string[]; translationsPerRound: number }

const DEFAULTS: AutoConfig = { excludeCountries: [], schoolsPerCountry: 100, schoolsEveryDays: 30, pagesEveryDays: 14, discoveryPerHour: 200, programmesPerHour: 2, seedVersion: 1, aiPerDay: 70, pageChars: 8000, aiGapSeconds: 60, labelSchools: false, registersPerDay: 50, europePerDay: 200, slowCountries: ["AU", "US"], firstCountries: [], translationsPerRound: 3 };

export function loadAutoConfig(): AutoConfig {
  try { return { ...DEFAULTS, ...JSON.parse(readFileSync(new URL("../../data/auto.json", import.meta.url), "utf8")) }; }
  catch (e: any) { console.error("Could not read data/auto.json, using defaults:", e?.message); return DEFAULTS; }
}

export const autoConfig = loadAutoConfig();
