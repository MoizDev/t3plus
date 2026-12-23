import { PROGRESS_LIMITS } from "./config.js";

// The progress strip's model: what the desktop loader hands the page
// (window.__t3plusFeeds.progress, built by inject/progress.js from the files in
// ~/.t3plus/progress) and the open thread's subagents from the bot feed, turned
// into the rows the strip shows. Pure: no DOM, no clock of its own (every
// function that needs the time takes `now` in ms), so it is tested like botFeed.js.
//
// A task, once parsed:
//   { key, showIn: [threadId], source: "file" | "subagents", title,
//     state: "running" | "done" | "failed", stale: null | "gone" | "quiet",
//     steps: [{ name, expectSec, startedAt, endedAt }] | null, step, percent,
//     parts: [{ name, state }] | null, detail, message,
//     startedAt, updatedAt, endedAt }   (times in ms since the epoch, or null)

const STATES = new Set(["running", "done", "failed"]);
const STALE = new Set(["gone", "quiet"]);
const KEY = /^[0-9a-f]{8}-[A-Za-z0-9._-]{1,64}$/;

/** One line of untrusted text, clamped (in characters, not UTF-16 units). */
export function clampText(value, max) {
  if (typeof value !== "string") return "";
  const chars = [...value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}\u2026` : chars.join("");
}

const time = (value) => {
  if (typeof value !== "string" || value.length > 40) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
};
const seconds = (value) => {
  const n = Number(value);
  return value !== null && value !== "" && Number.isFinite(n) && n > 0 ? Math.min(n, 7 * 86400) : null;
};
const threadId = (value) => (typeof value === "string" && value.length > 0 && value.length <= 300 && !/\s/.test(value) ? value : null);

/** One task from the loader's text, or null when it is not one. */
export function normalizeTask(raw) {
  if (!raw || typeof raw !== "object") return null;
  const key = typeof raw.key === "string" && KEY.test(raw.key) ? raw.key : null;
  const title = clampText(raw.title, PROGRESS_LIMITS.title);
  const state = STATES.has(raw.state) ? raw.state : null;
  const startedAt = time(raw.startedAt);
  if (!key || !title || !state || startedAt === null) return null;
  const showIn = (Array.isArray(raw.showIn) ? raw.showIn : []).map(threadId).filter(Boolean).slice(0, 4);
  if (!showIn.length) return null;
  let steps = null;
  if (Array.isArray(raw.steps) && raw.steps.length) {
    steps = raw.steps.slice(0, PROGRESS_LIMITS.steps).filter((s) => s && typeof s === "object").map((s) => ({
      name: clampText(s.name, PROGRESS_LIMITS.stepName) || "Step",
      expectSec: seconds(s.expectSec),
      startedAt: time(s.startedAt),
      endedAt: time(s.endedAt),
    }));
    if (!steps.length) steps = null;
  }
  const step = steps ? Math.max(0, Math.min(steps.length - 1, Math.floor(Number(raw.step) || 0))) : null;
  const pct = Number(raw.percent);
  const percent = raw.percent !== null && raw.percent !== undefined && raw.percent !== "" && Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : null;
  return {
    key,
    showIn,
    source: "file",
    title,
    state,
    stale: state === "running" && STALE.has(raw.stale) ? raw.stale : null,
    steps,
    step,
    percent,
    parts: null,
    detail: clampText(raw.detail, PROGRESS_LIMITS.detail),
    message: clampText(raw.message, PROGRESS_LIMITS.message),
    startedAt,
    updatedAt: time(raw.updatedAt) ?? startedAt,
    endedAt: state === "running" ? null : time(raw.endedAt),
  };
}

/** The loader's text -> tasks (at most PROGRESS_LIMITS.tasks), or [] for anything else. */
export function parseProgressText(text) {
  if (typeof text !== "string" || !text || text.length > PROGRESS_LIMITS.textChars) return [];
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  if (!raw || raw.version !== 1 || !Array.isArray(raw.tasks)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw.tasks.slice(0, PROGRESS_LIMITS.tasks)) {
    const task = normalizeTask(entry);
    if (!task || seen.has(task.key)) continue;
    seen.add(task.key);
    out.push(task);
  }
  return out;
}

/** The tasks the open thread shows (its own, and its child threads' when the loader resolved them). */
export function tasksForThread(tasks, openThreadId) {
  if (!openThreadId) return [];
  return tasks.filter((t) => t.showIn.includes(openThreadId));
}

// ---------- Subagents (no reporter: T3's own record, through the bot feed) ----------

const SUB_DONE = new Set(["completed", "succeeded", "done"]);
const SUB_FAILED = new Set(["failed", "interrupted", "cancelled", "canceled", "error"]);
const SUB_TODO = new Set(["pending", "queued", "waiting", "created"]);
const subState = (status) => (SUB_DONE.has(status) ? "done" : SUB_FAILED.has(status) ? "failed" : SUB_TODO.has(status) ? "todo" : "running");

/**
 * The row for the open thread's subagents, from the bot feed's entry for it, or
 * null. Shown once one is working and one has run SUBAGENT_DELAY_MS, so quick
 * lookups never flash a bar.
 * @param {{ title: string, status: string, startedAt?: string|null, endedAt?: string|null }[]} subagents
 */
export function subagentTask(subagents, openThreadId, now) {
  if (!openThreadId || !Array.isArray(subagents) || !subagents.length) return null;
  const parts = subagents.slice(0, PROGRESS_LIMITS.steps).map((s, i) => ({
    name: clampText(s?.title, PROGRESS_LIMITS.stepName) || `Subagent ${i + 1}`,
    state: subState(String(s?.status ?? "")),
    startedAt: time(s?.startedAt ?? null),
    endedAt: time(s?.endedAt ?? null),
  }));
  if (!parts.some((p) => p.state === "running")) return null;
  const starts = parts.map((p) => p.startedAt).filter((t) => t !== null);
  const startedAt = starts.length ? Math.min(...starts) : null;
  if (startedAt === null || now - startedAt < PROGRESS_LIMITS.subagentDelayMs) return null;
  return {
    key: `subagents-${openThreadId}`,
    showIn: [openThreadId],
    source: "subagents",
    title: `${parts.length} ${parts.length === 1 ? "subagent" : "subagents"}`,
    state: "running",
    stale: null,
    steps: null,
    step: null,
    percent: null,
    parts,
    detail: "",
    message: "",
    startedAt,
    updatedAt: now,
    endedAt: null,
  };
}

/** A subagent row whose subagents all finished (the feed dropped them): held as done. */
export function finishedSubagentTask(task, now) {
  return {
    ...task,
    state: task.parts.some((p) => p.state === "failed") && task.parts.every((p) => p.state !== "done") ? "failed" : "done",
    parts: task.parts.map((p) => (p.state === "running" || p.state === "todo" ? { ...p, state: "done" } : p)),
    endedAt: now,
    updatedAt: now,
  };
}

// ---------- Order ----------

/** "failed" | "stale" | "running" | "done": how the row looks. */
export const rowState = (task) => (task.state === "running" && task.stale ? "stale" : task.state);

const RANK = { failed: 0, stale: 1, running: 2, done: 3 };
/** Failed first, then stale, then running by newest start, then done. */
export function orderTasks(tasks) {
  return [...tasks].sort((a, b) => RANK[rowState(a)] - RANK[rowState(b)] || b.startedAt - a.startedAt || (a.key < b.key ? -1 : 1));
}

// ---------- Copy ----------

/** 6:31, 14:32, 1:02:09. */
export function formatClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Seconds the task has run (to its end once it ended). */
export function elapsedSec(task, now) {
  const end = task.endedAt ?? (task.state === "running" ? now : task.updatedAt);
  return Math.max(0, (end - task.startedAt) / 1000);
}

/** Whether the task's bar has a measured or estimated length (steps or a percent). */
export const barKind = (task) => (task.parts ? "parts" : task.steps ? "steps" : task.percent !== null ? "percent" : "unknown");

const stepNumber = (task) => (task.state === "done" ? task.steps.length : task.step + 1);
const partsDone = (task) => task.parts.filter((p) => p.state === "done").length;
const percentText = (task) => `${Math.floor(task.percent)}%`;

/** The meta column: "4 of 6 · 6:31", "62% · 1:48", "2:05"; stale rows drop the time, done rows are empty. */
export function metaText(task, now) {
  const state = rowState(task);
  if (state === "done") return "";
  const kind = barKind(task);
  const count = kind === "steps" ? `${stepNumber(task)} of ${task.steps.length}` : kind === "parts" ? `${partsDone(task)} of ${task.parts.length}` : kind === "percent" ? percentText(task) : "";
  if (state === "stale") return count;
  const clock = formatClock(elapsedSec(task, now));
  return count ? `${count} \u00b7 ${clock}` : clock;
}

/** "No update for 12 min", "No update for 2 h". */
export function quietText(task, now) {
  const min = Math.max(1, Math.floor((now - task.updatedAt) / 60000));
  return min >= 60 ? `No update for ${Math.floor(min / 60)} h` : `No update for ${min} min`;
}

/**
 * The muted text after the title. `mask` covers the reporter's own words in
 * screenshot mode (demoMode.js); t3+'s own copy is never masked.
 */
export function stepText(task, now, mask = (kind, s) => s) {
  const state = rowState(task);
  if (state === "done") return `Done in ${formatClock(elapsedSec(task, now))}`;
  if (state === "failed") return task.steps ? `Failed at ${mask("step", task.steps[task.step].name)}` : "Failed";
  if (state === "stale") return task.stale === "gone" ? "Stopped without finishing" : quietText(task, now);
  if (task.parts) return task.parts.filter((p) => p.state === "running").map((p) => mask("title", p.name)).join(", ");
  if (task.steps) return mask("step", task.steps[task.step].name);
  return task.detail ? mask("step", task.detail) : "";
}

/** What a screen reader hears when a task ends ("… finished", "… failed at Archive"). */
export function endedAnnouncement(task, mask = (kind, s) => s) {
  const title = mask("title", task.title);
  if (task.state === "done") return `${title} finished`;
  return task.steps ? `${title} failed at ${mask("step", task.steps[task.step].name)}` : `${title} failed`;
}

// ---------- The bar ----------

/** How far the running step is (0..1), or null when nothing says: a percent, else its estimate, held at 90%. */
export function stepFraction(task, now) {
  if (task.percent !== null) return task.percent / 100;
  const s = task.steps?.[task.step];
  if (!s || !s.expectSec || s.startedAt === null) return null;
  const end = task.state === "running" && !task.stale ? now : (s.endedAt ?? task.updatedAt);
  return Math.max(0, Math.min(0.9, (0.9 * (end - s.startedAt)) / 1000 / s.expectSec));
}

/**
 * What progressBar.js paints: { kind, state, weights?, current?, frac?, parts? }.
 *   steps   weights (expected seconds; a step without one takes the others' mean), current, frac
 *   percent frac
 *   unknown nothing more
 *   parts   parts: [{ state }]
 */
export function barModel(task, now) {
  const state = rowState(task);
  const kind = barKind(task);
  if (kind === "steps") {
    const known = task.steps.map((s) => s.expectSec).filter(Boolean);
    const mean = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 1;
    return {
      kind,
      state,
      weights: task.steps.map((s) => s.expectSec ?? mean),
      current: state === "done" ? task.steps.length : task.step,
      frac: state === "done" ? 1 : stepFraction(task, now),
    };
  }
  if (kind === "parts") return { kind, state, parts: task.parts.map((p) => ({ state: p.state })) };
  if (kind === "percent") return { kind, state, frac: state === "done" ? 1 : task.percent / 100 };
  return { kind, state };
}

/** aria-valuenow (0..100), or null for an unknown length. */
export function progressValue(task, now) {
  const kind = barKind(task);
  if (task.state === "done") return 100;
  if (kind === "steps") return Math.round(((task.step + (stepFraction(task, now) ?? 0)) / task.steps.length) * 100);
  if (kind === "parts") return Math.round((partsDone(task) / task.parts.length) * 100);
  if (kind === "percent") return Math.round(task.percent);
  return null;
}

/** aria-valuetext: "Step 4 of 6, Archive", "62%", "1 of 3 subagents done". */
export function progressValueText(task, now, mask = (kind, s) => s) {
  const kind = barKind(task);
  if (task.state === "done") return "Done";
  if (kind === "steps") return `Step ${task.step + 1} of ${task.steps.length}, ${mask("step", task.steps[task.step].name)}`;
  if (kind === "parts") return `${partsDone(task)} of ${task.parts.length} subagents done`;
  if (kind === "percent") return percentText(task);
  return metaText(task, now);
}

// ---------- Hover ----------

const SWATCH = {
  done: "var(--t3plus-accent, var(--primary))",
  now: "color-mix(in oklab, var(--t3plus-accent, var(--primary)) 45%, transparent)",
  todo: "color-mix(in srgb, var(--foreground) 12%, transparent)",
  failed: "var(--destructive)",
  success: "var(--success)",
};

/** Seconds left when every step still to come has an estimate, else null. */
export function timeLeftSec(task, now) {
  if (!task.steps || task.state !== "running") return null;
  let left = 0;
  for (let i = task.step; i < task.steps.length; i += 1) {
    const s = task.steps[i];
    if (!s.expectSec) return null;
    left += i === task.step && s.startedAt !== null ? Math.max(0, s.expectSec - (now - s.startedAt) / 1000) : s.expectSec;
  }
  return left;
}

/** "About 9 min left", "Under a minute left", or "". */
export function timeLeftText(task, now) {
  const left = timeLeftSec(task, now);
  if (left === null) return "";
  return left < 60 ? "Under a minute left" : `About ${Math.round(left / 60)} min left`;
}

/**
 * The tooltip (homeTooltip.js): the title, each step with its time (the running
 * one marked now, the next one "next"), time left and the elapsed total, and a
 * failed task's whole note.
 */
export function tooltipContent(task, now, mask = (kind, s) => s) {
  const state = rowState(task);
  const rows = [];
  if (task.steps) {
    task.steps.forEach((s, i) => {
      const name = mask("step", s.name);
      if (state === "done" || i < task.step) {
        const sec = s.startedAt !== null && s.endedAt !== null ? (s.endedAt - s.startedAt) / 1000 : null;
        rows.push({ name, value: sec === null ? "" : formatClock(sec), color: state === "done" ? SWATCH.success : SWATCH.done });
      } else if (i === task.step) {
        const failed = state === "failed";
        const end = task.state === "running" && !task.stale ? now : (s.endedAt ?? task.updatedAt);
        rows.push({ name, value: s.startedAt === null ? "" : formatClock((end - s.startedAt) / 1000), color: failed ? SWATCH.failed : SWATCH.now, now: true });
      } else {
        rows.push({ name, value: i === task.step + 1 && state === "running" ? "next" : "", color: SWATCH.todo, todo: true });
      }
    });
  } else if (task.parts) {
    for (const p of task.parts) {
      const value = p.state === "done" ? (p.startedAt !== null && p.endedAt !== null ? formatClock((p.endedAt - p.startedAt) / 1000) : "done") : p.state === "failed" ? "failed" : p.state === "todo" ? "" : p.startedAt !== null ? formatClock((now - p.startedAt) / 1000) : "";
      const color = p.state === "done" ? SWATCH.done : p.state === "failed" ? SWATCH.failed : p.state === "running" ? SWATCH.now : SWATCH.todo;
      rows.push({ name: mask("title", p.name), value, color, now: p.state === "running", todo: p.state === "todo" });
    }
  } else if (task.percent !== null || task.detail) {
    rows.push({ name: task.detail ? mask("step", task.detail) : "Progress", value: task.percent !== null ? percentText(task) : "" });
  }
  return {
    label: mask("title", task.title),
    rows,
    total: { name: timeLeftText(task, now), value: formatClock(elapsedSec(task, now)) },
    note: state === "failed" && task.message ? mask("note", task.message) : "",
  };
}

// ---------- Segments ----------

/**
 * Segments in whole cells, one cell apart: [{ x, w }]. Widths follow the square
 * root of each weight (expected seconds), so a long step reads as long without
 * squeezing short ones to nothing; equal weights give equal segments.
 */
export function layoutSegments(cols, weights) {
  const n = weights.length;
  if (!n) return [];
  const usable = Math.max(n, cols - (n - 1));
  const roots = weights.map((w) => Math.sqrt(Math.max(1, Number(w) || 1)));
  const sum = roots.reduce((a, b) => a + b, 0);
  // In a short bar (compact rows) the floor shrinks, so the segments always fit.
  const floor = Math.max(1, Math.min(PROGRESS_LIMITS.minSegmentCells, Math.floor(usable / n) - 1));
  const sizes = roots.map((r) => Math.max(floor, Math.round((usable * r) / sum)));
  // Rounding and the floor leave a few cells over or under: the longest segment takes them, one at a time.
  for (let spare = usable - sizes.reduce((a, b) => a + b, 0); spare !== 0; spare -= Math.sign(spare)) {
    const i = sizes.indexOf(Math.max(...sizes));
    if (sizes[i] + Math.sign(spare) < 1) break;
    sizes[i] += Math.sign(spare);
  }
  let x = 0;
  return sizes.map((w) => {
    const seg = { x, w };
    x += w + 1;
    return seg;
  });
}
