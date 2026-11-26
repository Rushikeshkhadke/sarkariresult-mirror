/* Telegram job-matching bot for the Sarkari Result mirror.
 *
 * Vercel serverless function. Set TELEGRAM_BOT_TOKEN in the Vercel project,
 * then point the Telegram webhook at /api/telegram.
 *
 * The conversation is stateless: education and age travel inside the inline
 * keyboard callback data, so it works across cold starts with no database.
 */

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const MIRROR_URL = (process.env.MIRROR_URL || "https://sarkariresult-mirror-murex.vercel.app").replace(/\/$/, "");
const API = `https://api.telegram.org/bot${TOKEN}`;

const EDU_RANK = {
  "10th": 0,
  ITI: 0,
  "12th": 1,
  Diploma: 2,
  Graduate: 3,
  Postgraduate: 4,
  PhD: 5,
};
const EDU_BUTTONS = ["10th", "ITI", "12th", "Diploma", "Graduate", "Postgraduate"];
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

async function tg(method, payload) {
  if (!TOKEN) return { ok: false, description: "Bot token not configured" };
  const response = await fetch(`${API}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return response.json();
}

const sendMessage = (chatId, text, extra = {}) =>
  tg("sendMessage", { chat_id: chatId, text, ...extra });

const editMessage = (chatId, messageId, text, replyMarkup) =>
  tg("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });

const answerCallback = (id, text) =>
  tg("answerCallbackQuery", { callback_query_id: id, ...(text ? { text } : {}) });

function keyboard(rows) {
  return {
    inline_keyboard: rows.map((row) =>
      row.map((item) =>
        typeof item === "string"
          ? { text: item, callback_data: item }
          : { text: item.label, callback_data: item.data }
      )
    ),
  };
}

function safeName(value) {
  return String(value || "")
    .replace(/[|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 16);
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
  const direct = AGE_RANGES.find((r) => s.includes(r.label.toLowerCase()));
  if (direct) return direct;
  const digits = s.match(/\d{1,2}/);
  if (digits) {
    const age = Number(digits[0]);
    return { label: `${age} years`, min: age, max: age };
  }
  return { label: "Any age", min: null, max: null };
}

async function loadJobs() {
  if (jobsCache && Date.now() - jobsCachedAt < 5 * 60 * 1000) return jobsCache;
  const response = await fetch(`${MIRROR_URL}/jobs.json`, { cache: "no-store" });
  if (!response.ok) throw new Error(`jobs.json returned ${response.status}`);
  const data = await response.json();
  jobsCache = data.jobs || [];
  jobsCachedAt = Date.now();
  return jobsCache;
}

function scoreJob(job, education, ageMin, ageMax) {
  const levels = job.education_levels || [];
  const userRank = education ? EDU_RANK[education] : null;
  const jobRanks = levels.map((l) => EDU_RANK[l] ?? 99);

  if (userRank !== null && jobRanks.length && !jobRanks.some((r) => r <= userRank)) return -1;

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

async function sendResults(chatId, name, education, ageRange) {
  const jobs = await loadJobs();
  const matches = jobs
    .map((job) => ({ job, score: scoreJob(job, education, ageRange.min, ageRange.max) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_RESULTS);

  const who = [safeName(name), education, ageRange.label].filter(Boolean).join(", ");
  if (!matches.length) {
    await sendMessage(
      chatId,
      `No jobs found for ${who} in the current mirror. Try a different education or age range.\n\nThe mirror updates once a day, so new posts appear within 24 hours.`
    );
    return;
  }

  const lines = [`${matches.length} job${matches.length === 1 ? "" : "s"} matching ${who}:\n`];
  for (const [index, { job }] of matches.entries()) {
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

  await sendMessage(chatId, lines.join("\n"));
}

async function handleMessage(message) {
  const chatId = message.chat?.id;
  if (chatId == null || message.from?.is_bot) return;

  const text = String(message.text || "").trim();
  if (/^\/(start|help)$/i.test(text)) {
    await sendMessage(
      chatId,
      "Hi! I can find Sarkari jobs that fit you.\n\nWhat is your name?",
      {
        reply_markup: {
          force_reply: true,
          input_field_placeholder: "e.g. Rahul",
        },
      }
    );
    return;
  }

  if (/^\/jobs\b/i.test(text)) {
    await sendMessage(
      chatId,
      "Send your details in one line, for example:\nRahul, 25, B.Tech\n\nOr just send /start to use buttons."
    );
    return;
  }

  // One-shot format: "Name, Age, Education"
  if (text.includes(",")) {
    const parts = text.split(",").map((part) => part.trim());
    if (parts.length >= 3) {
      const education = normalizeEducation(parts.slice(2).join(" "));
      const ageRange = ageRangeFromInput(parts[1]);
      await sendResults(chatId, parts[0], education, ageRange);
      return;
    }
  }

  // Otherwise treat the message as the user's name and ask for education.
  const name = safeName(text);
  const rows = [];
  for (let i = 0; i < EDU_BUTTONS.length; i += 3) {
    rows.push(
      EDU_BUTTONS.slice(i, i + 3).map((level) => ({
        label: level,
        data: `e|${name}|${level}`,
      }))
    );
  }
  await sendMessage(chatId, `Nice to meet you${name ? `, ${name}` : ""}! Your highest education?`, {
    reply_markup: keyboard(rows),
  });
}

async function handleCallback(query) {
  await answerCallback(query.id);
  const chatId = query.message?.chat?.id;
  if (chatId == null) return;

  const parts = String(query.data || "").split("|");
  if (parts[0] === "e" && parts.length >= 3) {
    const [, name, education] = parts;
    const rows = [];
    for (let i = 0; i < AGE_RANGES.length; i += 3) {
      rows.push(
        AGE_RANGES.slice(i, i + 3).map((range) => ({
          label: range.label,
          data: `a|${name}|${education}|${i}`,
        }))
      );
    }
    await editMessage(
      chatId,
      query.message.message_id,
      "Great. Your age?",
      keyboard(rows)
    );
    return;
  }

  if (parts[0] === "a" && parts.length >= 4) {
    const [, name, education, indexRaw] = parts;
    const range = AGE_RANGES[Number(indexRaw)] || AGE_RANGES[AGE_RANGES.length - 1];
    await editMessage(chatId, query.message.message_id, "Searching the latest jobs...");
    await sendResults(chatId, name, normalizeEducation(education), range);
  }
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");

  if (req.method === "GET") {
    res.status(200).json({
      service: "sarkari-result-job-bot",
      botTokenConfigured: Boolean(TOKEN),
      mirror: MIRROR_URL,
    });
    return;
  }

  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const update = req.body || {};
  try {
    if (update.message) await handleMessage(update.message);
    if (update.callback_query) await handleCallback(update.callback_query);
    res.status(200).json({ ok: true });
  } catch (error) {
    console.error("Telegram bot error:", error);
    res.status(200).json({ ok: false, error: String(error?.message || error) });
  }
};
