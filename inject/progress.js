// t3+ progress strip, loader side (inside T3 Code's main process, with the other
// feeds). Reporters (progress.mjs: `t3p run`, `t3p watch`, ...) write one small
// JSON file per task into ~/.t3plus/progress; this watches the folder, checks the
// files, works out which tasks went stale, resolves each task's root thread (so a
// child thread's work also shows where the user is), and hands the page one text:
// window.__t3plusFeeds.progress. It never looks inside a process: only file
// contents, and whether a recorded pid still exists (signal 0 sends nothing).
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const VERSION = 1;
const NAME = /^([0-9a-f]{8})-([A-Za-z0-9._-]{1,64})\.json$/;
const ID = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_FILES = 32;
const MAX_BYTES = 16 * 1024;
const DAY_MS = 24 * 3600 * 1000;
const QUIET_MS = 10 * 60 * 1000; // no pid: quiet after 10 minutes
const QUIET_LIVE_MS = 30 * 60 * 1000; // a live pid: at least 30 minutes
const LIVENESS_MS = 15 * 1000;
const DEBOUNCE_MS = 100;

const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : null);
const iso = (v) => {
  if (typeof v !== "string" || v.length > 40) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** A task file's contents, checked: the fields the page reads, or null. Text is clamped again by the page. */
function checkTask(raw, fileKey) {
  if (!raw || typeof raw !== "object" || raw.v !== VERSION) return null;
  if (typeof raw.id !== "string" || !ID.test(raw.id)) return null;
  const threadId = typeof raw.threadId === "string" && raw.threadId && raw.threadId.length <= 300 && !/\s/.test(raw.threadId) ? raw.threadId : null;
  if (!threadId || !["running", "done", "failed"].includes(raw.state)) return null;
  const startedAt = iso(raw.startedAt);
  if (!startedAt || typeof raw.title !== "string" || !raw.title.trim()) return null;
  if (fileKey !== taskKey(threadId, raw.id)) return null; // a file renamed by hand, or copied to another thread
  const steps = Array.isArray(raw.steps)
    ? raw.steps.slice(0, 12).filter((s) => s && typeof s === "object" && typeof s.name === "string").map((s) => ({
      name: s.name.slice(0, 80),
      expectSec: num(s.expectSec) !== null && s.expectSec > 0 ? s.expectSec : null,
      startedAt: iso(s.startedAt),
      endedAt: iso(s.endedAt),
    }))
    : [];
  const pct = num(raw.percent);
  return {
    id: raw.id,
    threadId,
    title: raw.title.slice(0, 120),
    state: raw.state,
    steps: steps.length ? steps : null,
    step: steps.length ? Math.max(0, Math.min(steps.length - 1, Math.floor(num(raw.step) ?? 0))) : null,
    percent: pct === null ? null : Math.max(0, Math.min(100, pct)),
    detail: str(raw.detail, 120),
    message: str(raw.message, 320),
    pid: Number.isInteger(raw.pid) && raw.pid > 1 ? raw.pid : null,
    staleAfterSec: num(raw.staleAfterSec) !== null && raw.staleAfterSec > 0 ? raw.staleAfterSec : null,
    startedAt,
    updatedAt: iso(raw.updatedAt) || startedAt,
    endedAt: iso(raw.endedAt),
  };
}

/** "<first 8 hex of sha1(threadId)>-<id>": the file name without .json, the task's key. */
function taskKey(threadId, id) {
  return `${crypto.createHash("sha1").update(String(threadId)).digest("hex").slice(0, 8)}-${id}`;
}

/** Whether a process exists (signal 0 sends nothing; EPERM means it exists but is not ours). */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return Boolean(e && e.code === "EPERM");
  }
}

/**
 * Stale is worked out here, never written by a reporter:
 *   gone   running, a pid was given, and that process no longer exists
 *   quiet  running, and nothing was heard for longer than the quiet limit:
 *          staleAfterSec when given; else 10 min with no pid, and with a live pid
 *          the larger of 30 min and three times the running step's estimate
 */
function staleOf(task, now, alive = pidAlive) {
  if (task.state !== "running") return null;
  const live = task.pid !== null && alive(task.pid);
  if (task.pid !== null && !live) return "gone";
  const step = task.steps && task.steps[task.step];
  const limit = task.staleAfterSec !== null ? task.staleAfterSec * 1000 : live ? Math.max(QUIET_LIVE_MS, 3 * ((step && step.expectSec) || 0) * 1000) : QUIET_MS;
  return now - Date.parse(task.updatedAt) > limit ? "quiet" : null;
}

/** Ended over a day ago, or running and not updated for a day: the file goes. */
function expired(task, now) {
  const at = Date.parse(task.state === "running" ? task.updatedAt : task.endedAt || task.updatedAt);
  return now - at > DAY_MS;
}

/**
 * @param {{
 *   home: string,                              ~/.t3plus
 *   log?: (...a: unknown[]) => void,
 *   roots?: (threadIds: string[]) => Promise<Record<string, string>>,  root thread ids (the feeds worker, read-only on T3's database)
 *   onChange?: (text: string) => void,         a new text for the page
 *   inUse?: () => boolean,                     a T3 window is shown (the liveness timer runs only then)
 *   now?: () => number, alive?: (pid: number) => boolean,
 * }} o
 */
function createProgress({ home, log = () => {}, roots = null, onChange = () => {}, inUse = () => true, now = () => Date.now(), alive = pidAlive }) {
  const dir = path.join(home, "progress");
  const rootOf = new Map(); // threadId -> root thread id (or itself), asked once per thread
  const asking = new Set();
  let listed = new Set(); // the keys the last scan saw: the only files dismiss() may delete
  // No time in it: the same tasks are the same text (a page is handed only a change).
  let text = JSON.stringify({ version: VERSION, tasks: [] });
  let body = "[]"; // the tasks part of text, to tell a change
  let watcher = null;
  let debounce = null;
  let liveness = null;
  let disposed = false;
  let anyRunning = false;

  function scan() {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((n) => NAME.test(n));
    } catch {
      names = [];
    }
    const t = now();
    const found = [];
    const stats = [];
    for (const name of names) {
      try {
        const st = fs.statSync(path.join(dir, name));
        if (st.isFile()) stats.push({ name, st });
      } catch {}
    }
    // The newest first: with more than the cap, the oldest are the ones left out.
    stats.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
    const keys = new Set();
    for (const { name, st } of stats.slice(0, MAX_FILES)) {
      const key = name.slice(0, -5);
      keys.add(key);
      if (st.size > MAX_BYTES) continue;
      let task = null;
      try {
        task = checkTask(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")), key);
      } catch {
        task = null;
      }
      if (!task) continue;
      if (expired(task, t)) {
        try { fs.unlinkSync(path.join(dir, name)); } catch {}
        keys.delete(key);
        continue;
      }
      found.push({ key, task });
    }
    listed = keys;
    return found;
  }

  function askRoots(ids) {
    const unknown = ids.filter((id) => !rootOf.has(id) && !asking.has(id));
    if (!unknown.length || !roots) return;
    for (const id of unknown) asking.add(id);
    Promise.resolve()
      .then(() => roots(unknown))
      .then((map) => {
        for (const id of unknown) rootOf.set(id, (map && typeof map[id] === "string" && map[id]) || id);
      })
      .catch((e) => {
        // Not resolvable now (the worker is busy or stopped): the task shows in its own thread.
        for (const id of unknown) rootOf.set(id, id);
        log("progress roots failed:", String(e && e.message).slice(0, 120));
      })
      .finally(() => {
        for (const id of unknown) asking.delete(id);
        if (!disposed) refresh();
      });
  }

  function build() {
    const t = now();
    const found = scan();
    askRoots([...new Set(found.map((f) => f.task.threadId))]);
    anyRunning = found.some((f) => f.task.state === "running");
    const tasks = found.map(({ key, task }) => {
      const root = rootOf.get(task.threadId);
      const showIn = root && root !== task.threadId ? [task.threadId, root] : [task.threadId];
      const stale = staleOf(task, t, alive);
      return {
        key,
        showIn,
        title: task.title,
        state: task.state,
        stale,
        steps: task.steps,
        step: task.step,
        percent: task.percent,
        detail: task.detail,
        message: task.message,
        startedAt: task.startedAt,
        updatedAt: task.updatedAt,
        endedAt: task.endedAt,
      };
    });
    tasks.sort((a, b) => (a.key < b.key ? -1 : 1));
    return { tasks };
  }

  /** Reads the folder again; hands the page a new text only when something changed. */
  function refresh() {
    if (disposed) return text;
    const { tasks } = build();
    const next = JSON.stringify(tasks);
    if (next !== body) {
      body = next;
      text = JSON.stringify({ version: VERSION, tasks });
      try { onChange(text); } catch {}
    }
    armLiveness();
    return text;
  }

  // Only while a task is running and a T3 window is in use: pids and quiet limits rechecked.
  function armLiveness() {
    if (liveness || disposed || !anyRunning) return;
    liveness = setInterval(() => {
      if (!anyRunning) {
        clearInterval(liveness);
        liveness = null;
        return;
      }
      if (inUse()) refresh();
    }, LIVENESS_MS);
    if (liveness.unref) liveness.unref();
  }

  function onEvent() {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      refresh();
    }, DEBOUNCE_MS);
    if (debounce.unref) debounce.unref();
  }

  return {
    dir,
    /** Starts watching the folder (made if missing) and reads it once. */
    start() {
      try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch {}
      try {
        watcher = fs.watch(dir, { persistent: false }, onEvent);
        watcher.on("error", (e) => log("progress watch failed:", e && e.message));
      } catch (e) {
        log("progress watch failed:", e && e.message);
      }
      refresh();
      return text;
    },
    /** The text for the page as of the last read. */
    text: () => text,
    /** No tasks as of the last read. */
    empty: () => body === "[]",
    refresh,
    /**
     * The page dismissed a task (the x), or a finished one held its 4 seconds:
     * its file goes. Only a key the last read listed, and only inside the folder.
     */
    dismiss(key) {
      if (typeof key !== "string" || !NAME.test(`${key}.json`) || !listed.has(key)) return false;
      try {
        fs.unlinkSync(path.join(dir, `${key}.json`));
      } catch {
        return false;
      }
      onEvent();
      return true;
    },
    dispose() {
      disposed = true;
      if (watcher) { try { watcher.close(); } catch {} }
      if (debounce) clearTimeout(debounce);
      if (liveness) clearInterval(liveness);
      watcher = null;
      debounce = null;
      liveness = null;
    },
  };
}

module.exports = { createProgress, checkTask, staleOf, taskKey, pidAlive, expired };
