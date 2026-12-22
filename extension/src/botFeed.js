import { BOT_LIMITS, STORAGE_KEYS } from "./config.js";
import { BOT_FEED_ENDPOINT, CONFIG_LIMITS } from "./hosts.js";
import { createCachedFeed } from "./runtimeFetch.js";

// t3plus-bots.json: the latest message of each bot thread, published by
// server/publish_bot_feed.py, or in the desktop app by inject/feeds-worker.js (both
// read-only on T3's database). Format v1, as read here (other fields are ignored):
//   { version: 1, generatedAt, environmentId,
//     bots: { "<threadId>": { text, role, at, model?, computer?,
//                              subagents?: [{ title, status }], settled?, folders?: [key] } } }
// subagents: the latest run's subagents while any of them is still working.
// settled: T3 has it on its Settled shelf. folders: its project's possible sidebar folder
// keys, the likeliest first (which profile it is in, when its row was never seen).
// Keyed by thread id (the part of the sidebar key after "<environmentId>:").

/** @returns {{ entries: Map<string, { text, role, at }>, generatedAt: string | null } | null} */
export function parseBotFeedText(text) {
  if (typeof text !== "string" || !text.trim() || text.length > CONFIG_LIMITS.maxChars) return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || raw.version !== 1 || !raw.bots || typeof raw.bots !== "object") return null;
  const entries = new Map();
  for (const [threadId, entry] of Object.entries(raw.bots).slice(0, BOT_LIMITS.maxBots * 4)) {
    if (!entry || typeof entry !== "object" || !threadId || /\s/.test(threadId)) continue;
    const short = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
    const clean = short(entry.text, BOT_LIMITS.maxPreviewChars);
    const model = short(entry.model, 32);
    const computer = short(entry.computer, 32);
    const subagents = (Array.isArray(entry.subagents) ? entry.subagents : [])
      .slice(0, 12)
      .filter((s) => s && typeof s === "object")
      .map((s) => ({ title: short(s.title, 60), status: short(s.status, 16) }));
    const spendUsd = Number(entry.spend?.usd);
    const spendTokens = Number(entry.spend?.tokens);
    const spend = Number.isFinite(spendUsd) && Number.isFinite(spendTokens) && spendTokens > 0 ? { usd: Math.max(0, spendUsd), tokens: Math.max(0, Math.round(spendTokens)) } : null;
    const folders = (Array.isArray(entry.folders) ? entry.folders : []).slice(0, 6).filter((k) => typeof k === "string" && k && k.length <= 300);
    // Kept even when empty: an entry says the feed covers the thread (it has no
    // messages yet); a thread with none is one the feed does not cover.
    entries.set(threadId, {
      settled: entry.settled === true,
      folders,
      text: clean,
      role: entry.role === "user" ? "user" : "assistant",
      at: typeof entry.at === "string" ? entry.at.slice(0, 40) : null,
      model,
      computer,
      subagents,
      spend,
    });
  }
  return { entries, generatedAt: typeof raw.generatedAt === "string" ? raw.generatedAt.slice(0, 40) : null };
}

/** Thread id from a sidebar key "<environmentId>:<threadId>" (thread ids may contain ":"). */
export const threadIdFromKey = (key) => {
  const i = String(key).indexOf(":");
  return i < 0 ? String(key) : String(key).slice(i + 1);
};

/**
 * Preview line for a bot row: "You: …" for the user's own last message. Empty for a
 * thread the feed does not cover (a publisher that only covers marked threads, a
 * remote environment, beyond its cap): "No messages yet" only when it says so.
 */
export function botPreviewText(feed, key) {
  const entry = feed?.entries.get(threadIdFromKey(key));
  if (!entry) return "";
  if (!entry.text) return "No messages yet";
  return entry.role === "user" ? `You: ${entry.text}` : entry.text;
}

/** Whether T3 has the thread settled: true or false, or null where the feed does not cover it. */
export function botSettled(feed, key) {
  const entry = feed?.entries.get(threadIdFromKey(key));
  return entry ? entry.settled : null;
}

/** Its project's possible sidebar folder keys, the likeliest first ([] where the feed does not say). */
export function botFolders(feed, key) {
  return feed?.entries.get(threadIdFromKey(key))?.folders ?? [];
}

/** What the thread has cost so far ({ usd, tokens }), or null. */
export function threadSpend(feed, key) {
  return feed?.entries.get(threadIdFromKey(key))?.spend ?? null;
}

/** The bot's subagents while any is working ([] otherwise). */
export function botSubagents(feed, key) {
  return feed?.entries.get(threadIdFromKey(key))?.subagents ?? [];
}

/** "GPT-6.1 Sol · studio-mac": the bot's model and computer, from the feed. */
export function botMetaText(feed, key) {
  const entry = feed?.entries.get(threadIdFromKey(key));
  return entry ? [entry.model, entry.computer].filter(Boolean).join(" · ") : "";
}

/**
 * The bot feed, loaded through the background worker (or the desktop loader's copy),
 * with a stored copy to fall back to (runtimeFetch.js createCachedFeed). load() resolves
 * to the parsed feed or null; an unchanged feed is the same object.
 */
export const createBotFeed = ({ area, fetchRemote, endpoint = BOT_FEED_ENDPOINT, readLocal }) =>
  createCachedFeed({ area, key: STORAGE_KEYS.botFeedCache, fetchRemote, endpoint, parse: parseBotFeedText, readLocal });
