// Field and school-name mappings shared by the register importers. Every slug here must exist in the fields table (tests check).

export const normName = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").replace(/\b(the|of|at)\b/g, " ").replace(/\s+/g, " ").trim();

export const sentenceCase = (s: string) => {
  const t = s.replace(/\.+$/, "").trim();
  return t === t.toUpperCase() ? t.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()) : t;
};

// Australian Standard Classification of Education: narrow field (4 digits), then broad field (2 digits) as the fallback.
const ASCED_NARROW: Record<string, string> = {
  "0101": "mathematics-statistics", "0103": "physics", "0105": "chemistry", "0107": "earth-science", "0109": "biology", "0199": "natural-sciences",
  "0201": "computer-science", "0203": "information-systems", "0299": "computer-science",
  "0301": "manufacturing-engineering", "0303": "engineering", "0305": "automotive-engineering", "0307": "mechanical-engineering", "0309": "civil-engineering",
  "0311": "engineering", "0313": "electrical-engineering", "0315": "aerospace-engineering", "0317": "marine-engineering", "0399": "engineering",
  "0401": "architecture", "0403": "construction-management",
  "0501": "agricultural-science", "0503": "horticulture", "0505": "forestry", "0507": "fisheries", "0509": "environmental-science", "0599": "agriculture",
  "0601": "medicine", "0603": "nursing", "0605": "pharmacy", "0607": "dentistry", "0609": "optometry", "0611": "veterinary-medicine", "0613": "public-health",
  "0615": "radiography", "0617": "physiotherapy", "0619": "medicine-health", "0699": "medicine-health",
  "0701": "teacher-training", "0703": "curriculum-studies", "0799": "education",
  "0801": "accounting", "0803": "business-administration", "0805": "marketing", "0807": "tourism-management", "0809": "business", "0811": "finance", "0899": "business",
  "0901": "political-science", "0903": "social-sciences", "0905": "social-work", "0907": "psychology", "0909": "law", "0911": "criminology",
  "0913": "library-information-science", "0915": "literature", "0917": "philosophy", "0919": "economics", "0921": "sports-science-general", "0999": "social-sciences",
  "1001": "theatre-performing-arts", "1003": "fine-arts", "1005": "graphic-design", "1007": "communication-studies", "1099": "arts-humanities",
  "1101": "hospitality-management", "1103": "tourism-hospitality",
};
const ASCED_BROAD: Record<string, string> = {
  "01": "natural-sciences", "02": "computer-science", "03": "engineering", "04": "architecture-design", "05": "agriculture", "06": "medicine-health",
  "07": "education", "08": "business", "09": "social-sciences", "10": "arts-humanities", "11": "tourism-hospitality",
};
export function asced(value: string): string | null {
  const code = (value.match(/\d{2,4}/)?.[0] ?? "").padEnd(4, "0");
  return ASCED_NARROW[code.slice(0, 4)] ?? ASCED_BROAD[code.slice(0, 2)] ?? null;
}

// Classification of Instructional Programs (United States): four-digit code first, then the two-digit family.
const CIP4: Record<string, string> = {
  "0904": "journalism", "1104": "information-systems", "1205": "culinary-arts", "1312": "teacher-training", "1313": "teacher-training",
  "1402": "aerospace-engineering", "1403": "agricultural-engineering", "1405": "biomedical-engineering", "1407": "chemical-engineering", "1408": "civil-engineering",
  "1409": "computer-engineering", "1410": "electrical-engineering", "1414": "environmental-engineering", "1418": "materials-engineering", "1419": "mechanical-engineering",
  "1421": "mining-engineering", "1422": "marine-engineering", "1425": "petroleum-engineering", "1435": "industrial-engineering", "1436": "manufacturing-engineering",
  "1437": "operations-research", "1601": "linguistics", "2602": "biochemistry", "2603": "botany", "2604": "microbiology", "2607": "zoology", "2608": "genetics", "2615": "neuroscience",
  "2703": "applied-mathematics", "2705": "statistics", "3070": "data-science", "3101": "tourism-hospitality", "3105": "sports-science-general",
  "3802": "religious-studies", "4002": "astronomy", "4005": "chemistry", "4006": "geology", "4008": "physics", "4301": "criminology", "4407": "social-work",
  "4502": "anthropology", "4503": "archaeology", "4504": "criminology", "4506": "economics", "4507": "geography", "4509": "international-relations", "4510": "political-science", "4511": "sociology",
  "5004": "graphic-design", "5005": "theatre-performing-arts", "5006": "film-media", "5007": "fine-arts", "5009": "music",
  "5104": "dentistry", "5107": "health-management", "5112": "medicine", "5115": "mental-health", "5120": "pharmacy", "5122": "public-health", "5131": "nutrition", "5138": "nursing",
  "5202": "business-administration", "5203": "accounting", "5206": "business-analytics", "5207": "entrepreneurship", "5208": "finance", "5209": "hospitality-management",
  "5210": "human-resources", "5212": "management-information", "5214": "marketing", "5215": "real-estate", "5217": "insurance-risk", "5220": "construction-management", "5221": "international-business",
};
const CIP2: Record<string, string> = {
  "01": "agriculture", "03": "environmental-science", "04": "architecture-design", "05": "cultural-studies", "09": "media-communication", "10": "media-communication",
  "11": "computer-science", "12": "tourism-hospitality", "13": "education", "14": "engineering", "15": "engineering", "16": "modern-languages", "19": "social-sciences",
  "22": "law", "23": "literature", "24": "arts-humanities", "25": "library-information-science", "26": "biology", "27": "mathematics-statistics", "30": "natural-sciences",
  "31": "sports-science", "38": "philosophy", "39": "theology", "40": "natural-sciences", "41": "natural-sciences", "42": "psychology", "43": "security-studies",
  "44": "public-administration", "45": "social-sciences", "49": "transport-logistics", "50": "arts-humanities", "51": "medicine-health", "52": "business", "54": "history",
};
export function cip(value: string): string | null {
  const code = value.replace(/\D/g, "").padStart(4, "0").slice(0, 4);
  return CIP4[code] ?? CIP2[code.slice(0, 2)] ?? null;
}

const ISCEDF: Record<string, string> = {
  "0112": "teacher-training", "0113": "teacher-training", "0114": "teacher-training", "0421": "law", "0522": "environmental-science",
  "0721": "food-science", "0811": "agricultural-science", "0812": "horticulture", "0921": "social-work", "0922": "social-work",
  "1014": "sports-science-general", "1022": "public-health", "1031": "security-studies", "1032": "security-studies", "1041": "transport-logistics",
  "0211": "film-media", "0212": "graphic-design", "0213": "fine-arts", "0214": "fine-arts", "0215": "music", "0221": "theology", "0222": "history", "0223": "philosophy",
  "0231": "modern-languages", "0232": "literature", "0311": "economics", "0312": "political-science", "0313": "psychology", "0314": "sociology", "0321": "journalism", "0322": "library-information-science",
  "0411": "accounting", "0412": "finance", "0413": "business-administration", "0414": "marketing", "0511": "biology", "0512": "biochemistry", "0521": "environmental-science",
  "0531": "chemistry", "0532": "earth-science", "0533": "physics", "0541": "mathematics-statistics", "0542": "statistics", "0612": "information-systems", "0613": "software-engineering",
  "0711": "chemical-engineering", "0712": "environmental-engineering", "0713": "electrical-engineering", "0714": "electrical-engineering", "0715": "mechanical-engineering", "0716": "automotive-engineering",
  "0724": "mining-engineering", "0731": "architecture", "0732": "civil-engineering", "0821": "forestry", "0831": "fisheries", "0841": "veterinary-medicine",
  "0911": "dentistry", "0912": "medicine", "0913": "nursing", "0915": "physiotherapy", "0916": "pharmacy", "0923": "social-work", "1013": "hospitality-management", "1015": "tourism-management",
};
const ISCEDF_BROAD: Record<string, string> = {
  "01": "education", "02": "arts-humanities", "03": "social-sciences", "04": "business", "05": "natural-sciences", "06": "computer-science",
  "07": "engineering", "08": "agriculture", "09": "medicine-health", "10": "tourism-hospitality",
};
export function iscedf(value: string): string | null {
  const code = value.match(/^\s*(\d{2,4})/)?.[1] ?? "";
  return ISCEDF[code] ?? ISCEDF_BROAD[code.slice(0, 2)] ?? null;
}

const WORDS: Array<[RegExp, string]> = [
  [/artificial intelligence|intelligenza artificiale/, "artificial-intelligence"], [/data science|scienza dei dati/, "data-science"], [/cyber/, "cybersecurity"],
  [/informatic|computer|software|ict\b/, "computer-science"], [/biomedic/, "biomedical-engineering"], [/civil|civiel/, "civil-engineering"], [/mechanical|meccanica|werktuigbouw/, "mechanical-engineering"],
  [/electric|elettr|elektro|electronic/, "electrical-engineering"], [/chemical engineering|ingegneria chimica/, "chemical-engineering"], [/engineering|ingegneria|techniek|technology|technologie/, "engineering"],
  [/architect|architettura|bouwkunde/, "architecture"], [/nursing|infermier|verpleeg/, "nursing"], [/pharmac|farmac/, "pharmacy"], [/dentist|odontoiatr|tandheel/, "dentistry"], [/veterinar|diergeneeskunde/, "veterinary-medicine"],
  [/medicin|medicina|geneeskunde/, "medicine"], [/physiotherap|fisioterap|fysiotherap/, "physiotherapy"], [/health|sanit|salute|gezondheid/, "medicine-health"], [/psycholog|psicolog/, "psychology"],
  [/law\b|giurisprudenza|giuridic|recht/, "law"], [/account|contabil/, "accounting"], [/financ|finanz/, "finance"], [/marketing/, "marketing"], [/econom/, "economics"],
  [/business|management|gestion|aziend|bedrijfs/, "business-administration"], [/statisti/, "statistics"], [/mathemat|matematic|wiskunde/, "mathematics-statistics"], [/physic|fisica|natuurkunde/, "physics"],
  [/chemistry|chimic|scheikunde/, "chemistry"], [/biotech|biolog/, "biology"], [/environment|ambient|milieu/, "environmental-science"], [/agricult|agrari|landbouw/, "agriculture"],
  [/education|formazione|educazione|pedagog|leraar|onderwijs/, "education"], [/histor|storia|geschiedenis/, "history"], [/philosoph|filosofia|wijsbegeerte/, "philosophy"],
  [/language|lingue|linguist|taal/, "modern-languages"], [/letter|literature/, "literature"], [/communicat|comunicazione/, "communication-studies"], [/music|musica|muziek/, "music"],
  [/design|disegno/, "graphic-design"], [/arts?\b|arti\b|kunst/, "fine-arts"], [/touris|turism/, "tourism-management"], [/politic|politich/, "political-science"], [/sociolog|social|sociali/, "social-sciences"],
];
export function words(value: string): string | null {
  const s = value.toLowerCase();
  return WORDS.find(([re]) => re.test(s))?.[1] ?? null;
}

export const allMappedSlugs = () => [...new Set([...Object.values(ISCEDF), ...Object.values(ISCEDF_BROAD), ...WORDS.map(w => w[1]),...Object.values(ASCED_NARROW), ...Object.values(ASCED_BROAD), ...Object.values(CIP4), ...Object.values(CIP2)])];
