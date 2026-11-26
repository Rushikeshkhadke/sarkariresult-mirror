/* Shared job-matching logic for the Telegram and WhatsApp bots. */

const MIRROR_URL = (process.env.MIRROR_URL || "https://sarkariresult-mirror-murex.vercel.app").replace(/\/$/, "");

const EDU_RANK = {
  "10th": 0,
  ITI: 0,
  "12th": 1,
  Diploma: 2,
  Graduate: 3,
  Postgraduate: 4,
  PhD: 5,
};

const EDU_LEVELS = ["10th", "ITI", "12th", "Diploma", "Graduate", "Postgraduate"];

const AGE_RANGES = [
  { label: "Under 21", min: 0, max: 20 },
  { label: "21-30", min: 21, max: 30 },
  { label: "31-40", min: 31, max: 40 },
  { label: "41-50", min: 41, max: 50 },
  { label: "51+", min: 51, max: 99 },
  { label: "Any age", min: null, max: null },
];

const MAX_RESULTS = 12;

let jobsCache = null;
let jobsCachedAt = 0;

async function loadJobs() {
  if (jobsCache && Date.now() - jobsCachedAt < 5 * 60 * 1000) return jobsCache;
  const response = await fetch(`${MIRROR_URL}/jobs.json`, { cache: "no-store" });
  if (!response.ok) throw new Error(`jobs.json returned ${response.status}`);
  const data = await response.json();
  jobsCache = data.jobs || [];
  jobsCachedAt = Date.now();
  return jobsCache;
}

function normalizeEducation(input) {
  const s = String(input || "").toLowerCase().trim();
  if (/(ph\.?d|doctorate)/.test(s)) return "PhD";
  if (/(master|m\.?tech|mba|m\.?com|m\.?sc|m\.?ca|llm|post[\s-]?grad|\bma\b)/.test(s)) return "Postgraduate";
  if (/(bachelor|graduat|b\.?tech|b\.?e\b|b\.?ba|b\.?com|b\.?sc|b\.?ca|llb|b\.?ed|\bba\b)/.test(s)) return "Graduate";
  if (/(diploma|polytechnic)/.test(s)) return "Diploma";
  if (/\b(12th|12|intermediate|hsc|10\+2)\b/.test(s)) return "12th";
  if (/\biti\b/.test(s)) return "ITI";
  if (/\b(10th|10|matric|matriculation|high school)\b/.test(s)) return "10th";
  return null;
}

function ageRangeFromInput(input) {
  const s = String(input || "").toLowerCase();
  const direct = AGE_RANGES.find((range) => s.includes(range.label.toLowerCase()));
  if (direct) return direct;
  const digits = s.match(/\d{1,2}/);
  if (digits) {
    const age = Number(digits[0]);
    return { label: `${age} years`, min: age, max: age };
  }
  return AGE_RANGES[AGE_RANGES.length - 1];
}

function scoreJob(job, education, ageMin, ageMax) {
  const levels = job.education_levels || [];
  const userRank = education ? EDU_RANK[education] : null;
  const jobRanks = levels.map((level) => EDU_RANK[level] ?? 99);

  if (userRank !== null && jobRanks.length && !jobRanks.some((rank) => rank <= userRank)) return -1;

  let score = 0;
  if (education && levels.includes(education)) score += 3;

  if (ageMin !== null && job.age_min !== null && job.age_max !== null) {
    if (job.age_max < ageMin || job.age_min > ageMax) return -1;
    score += 2;
  } else if (ageMin !== null && job.age_max !== null && job.age_max >= ageMin) {
    score += 1;
  } else if (ageMax !== null && job.age_min !== null && job.age_min <= ageMax) {
    score += 1;
  }

  const date = job.post_date ? Date.parse(job.post_date) : 0;
  return score * 1e12 + (Number.isFinite(date) ? date : 0);
}

async function findMatches(education, ageMin, ageMax) {
  const jobs = await loadJobs();
  return jobs
    .map((job) => ({ job, score: scoreJob(job, education, ageMin, ageMax) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_RESULTS)
    .map((entry) => entry.job);
}

function formatResults(name, education, ageRange, matches) {
  const who = [name, education, ageRange.label].filter(Boolean).join(", ");
  if (!matches.length) {
    return `No jobs found for ${who} in the current mirror. Try a different education or age range.\n\nThe mirror updates once a day, so new posts appear within 24 hours.`;
  }

  const lines = [`${matches.length} job${matches.length === 1 ? "" : "s"} matching ${who}:\n`];
  for (const [index, job] of matches.entries()) {
    const age = job.age_min != null || job.age_max != null
      ? `${job.age_min ?? "?"}-${job.age_max ?? "?"} yrs`
      : "age not listed";
    lines.push(`${index + 1}. ${job.title}`);
    lines.push(`   ${age}${job.post_date ? ` | Posted ${job.post_date}` : ""}`);
    lines.push(`${MIRROR_URL}/${job.url}`);
    lines.push("");
  }
  lines.push("Open a link to see full details and the official Apply button.");
  lines.push("Eligibility can vary by category - please confirm on the official notification.");
  return lines.join("\n");
}

module.exports = {
  MIRROR_URL,
  EDU_LEVELS,
  AGE_RANGES,
  loadJobs,
  normalizeEducation,
  ageRangeFromInput,
  findMatches,
  formatResults,
};
