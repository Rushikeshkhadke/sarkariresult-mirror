/* WhatsApp job-matching bot using the official Meta WhatsApp Cloud API.
 *
 * Required Vercel env vars:
 *   WHATSAPP_TOKEN             - permanent access token
 *   WHATSAPP_PHONE_NUMBER_ID   - phone number ID from the Meta app
 *   WHATSAPP_VERIFY_TOKEN      - arbitrary string you choose, for webhook setup
 *
 * Webhook URL: https://<project>.vercel.app/api/whatsapp
 *
 * Conversation state is carried in list row IDs, so no database is needed.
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

const TOKEN = process.env.WHATSAPP_TOKEN || "";
const PHONE_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || "";
const VERSION = process.env.WHATSAPP_API_VERSION || "v21.0";

async function send(to, payload) {
  if (!TOKEN || !PHONE_ID) return { ok: false, error: "WhatsApp credentials not configured" };
  const response = await fetch(
    `https://graph.facebook.com/${VERSION}/${PHONE_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ messaging_product: "whatsapp", to, ...payload }),
    }
  );
  return response.json();
}

const sendText = (to, text) => send(to, { type: "text", text: { body: text } });

function sendList(to, bodyText, button, sectionTitle, rows) {
  return send(to, {
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: bodyText },
      action: {
        button,
        sections: [{ title: sectionTitle, rows }],
      },
    },
  });
}

async function sendResults(to, name, education, ageRange) {
  const matches = await findMatches(education, ageRange.min, ageRange.max);
  await sendText(to, formatResults(name, education, ageRange, matches));
}

async function askEducation(to, greeting) {
  await sendList(
    to,
    greeting || "Let's find jobs that fit you. Choose your highest education:",
    "Choose",
    "Education",
    EDU_LEVELS.map((level) => ({ id: `e|${level}`, title: level }))
  );
}

async function askAge(to, education) {
  await sendList(
    to,
    "Now choose your age group:",
    "Choose",
    "Age",
    AGE_RANGES.map((range, index) => ({ id: `a|${education}|${index}`, title: range.label }))
  );
}

async function handleMessage(msg, contactName) {
  const from = msg.from;
  if (!from) return;

  if (msg.type === "interactive") {
    const id = msg.interactive?.list_reply?.id || msg.interactive?.button_reply?.id || "";
    const parts = id.split("|");
    if (parts[0] === "e" && parts[1]) {
      await askAge(from, parts[1]);
    } else if (parts[0] === "a" && parts.length >= 3) {
      const range = AGE_RANGES[Number(parts[2])] || AGE_RANGES[AGE_RANGES.length - 1];
      await sendResults(from, contactName || "there", normalizeEducation(parts[1]), range);
    } else {
      await askEducation(from);
    }
    return;
  }

  if (msg.type !== "text") {
    await sendText(from, "Please send your details as text, for example: Rahul, 25, B.Tech");
    return;
  }

  const text = String(msg.text?.body || "").trim();
  if (/^(hi|hello|hey|start|help|menu)$/i.test(text)) {
    await askEducation(from);
    return;
  }

  if (text.includes(",")) {
    const parts = text.split(",").map((part) => part.trim());
    if (parts.length >= 3) {
      await sendResults(
        from,
        parts[0],
        normalizeEducation(parts.slice(2).join(" ")),
        ageRangeFromInput(parts[1])
      );
      return;
    }
  }

  await askEducation(from, "Choose your highest education, or send details like: Rahul, 25, B.Tech");
}

module.exports = async function handler(req, res) {
  if (req.method === "GET") {
    const query = req.query || {};
    if (query["hub.mode"] === "subscribe" && query["hub.verify_token"] === VERIFY_TOKEN) {
      res.status(200).send(query["hub.challenge"] || "");
      return;
    }
    res.status(200).json({
      service: "sarkari-result-job-bot",
      channel: "whatsapp",
      credentialsConfigured: Boolean(TOKEN && PHONE_ID),
      mirror: MIRROR_URL,
    });
    return;
  }

  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const body = req.body || {};
  try {
    for (const entry of body.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        const contactName = value.contacts?.[0]?.profile?.name;
        for (const msg of value.messages || []) {
          await handleMessage(msg, contactName);
        }
      }
    }
    res.status(200).json({ ok: true });
  } catch (error) {
    console.error("WhatsApp bot error:", error);
    res.status(200).json({ ok: false, error: String(error?.message || error) });
  }
};
