/* Telegram job-matching bot for the Sarkari Result mirror.
 *
 * Vercel serverless function. Set TELEGRAM_BOT_TOKEN in the Vercel project,
 * then point the Telegram webhook at /api/telegram.
 *
 * The conversation is stateless: education and age travel inside the inline
 * keyboard callback data, so it works across cold starts with no database.
 */

const {
  MIRROR_URL,
  EDU_LEVELS,
  AGE_RANGES,
  normalizeEducation,
  ageRangeFromInput,
  findMatches,
  formatResults,
} = require("../lib/matching");

const TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const API = `https://api.telegram.org/bot${TOKEN}`;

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

const answerCallback = (id) =>
  tg("answerCallbackQuery", { callback_query_id: id });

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

async function sendResults(chatId, name, education, ageRange) {
  const matches = await findMatches(education, ageRange.min, ageRange.max);
  await sendMessage(chatId, formatResults(name, education, ageRange, matches));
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
      await sendResults(
        chatId,
        parts[0],
        normalizeEducation(parts.slice(2).join(" ")),
        ageRangeFromInput(parts[1])
      );
      return;
    }
  }

  // Otherwise treat the message as the user's name and ask for education.
  const name = safeName(text);
  const rows = [];
  for (let i = 0; i < EDU_LEVELS.length; i += 3) {
    rows.push(
      EDU_LEVELS.slice(i, i + 3).map((level) => ({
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
    await editMessage(chatId, query.message.message_id, "Great. Your age?", keyboard(rows));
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
      channel: "telegram",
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
