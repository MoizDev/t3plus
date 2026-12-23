import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { T3PLUS } from "../src/config.js";
import {
  barModel,
  clampText,
  formatClock,
  layoutSegments,
  metaText,
  orderTasks,
  parseProgressText,
  progressValue,
  progressValueText,
  stepText,
  subagentTask,
  tasksForThread,
  timeLeftText,
  tooltipContent,
} from "../src/progress.js";
import { BAR_ROWS, CELL, barCells, barMoves, createBarPainter } from "../src/progressBar.js";
import { LOOK, applyComposerTheme, lookValue } from "../src/composer.js";
import { createProgressView } from "../src/progressView.js";
import { createApp, createDom, settle } from "./helpers.js";

const require = createRequire(import.meta.url);
const loader = require("../../inject/progress.js");
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const cli = await import("../../t3p/progress.mjs");
const mcp = await import("../../t3p/mcp-server.mjs");

const T0 = Date.parse("2026-12-23T17:00:00Z");
const at = (sec) => new Date(T0 + sec * 1000).toISOString();
const THREAD = "4ae096a0-320f-4f03-bbe3-de33669664e0";
const RELEASE = [
  { name: "Checks", expectSec: 10, startedAt: at(0), endedAt: at(9) },
  { name: "Build crypto library", expectSec: 100, startedAt: at(9), endedAt: at(113) },
  { name: "Fetch packages", expectSec: 40, startedAt: at(113), endedAt: at(139) },
  { name: "Archive", expectSec: 720, startedAt: at(139) },
  { name: "Export", expectSec: 60 },
  { name: "Verify signed app", expectSec: 20 },
];
const task = (over = {}) => ({
  key: "9c1f02ab-ios-dry-run",
  showIn: [THREAD],
  title: "iOS release dry run",
  state: "running",
  stale: null,
  steps: RELEASE,
  step: 3,
  percent: null,
  detail: null,
  message: null,
  startedAt: at(0),
  updatedAt: at(391),
  endedAt: null,
  ...over,
});
const text = (...tasks) => JSON.stringify({ version: 1, tasks });
const NOW = T0 + 391 * 1000; // 6:31 in

// ---------- The model ----------

test("progress text: parsed, clamped and checked; anything else is nothing", () => {
  const long = "x".repeat(200);
  const [t] = parseProgressText(text(task({ title: `  ${long}\n`, detail: "a\u0000b", steps: [...RELEASE, ...RELEASE, ...RELEASE] })));
  assert.equal([...t.title].length, 60);
  assert.ok(t.title.endsWith("\u2026"));
  assert.equal(t.steps.length, 12, "at most 12 steps");
  assert.equal(t.detail, "a b", "control characters become spaces");
  assert.deepEqual(parseProgressText("nope"), []);
  assert.deepEqual(parseProgressText(JSON.stringify({ version: 2, tasks: [task()] })), []);
  assert.equal(parseProgressText(text(task({ key: "../../etc" }), task({ state: "weird", key: "9c1f02ab-b" }), task({ showIn: [], key: "9c1f02ab-c" }), task({ key: "9c1f02ab-d" }))).length, 1);
  assert.equal(parseProgressText(text(task(), task())).length, 1, "a key only once");
  assert.equal(parseProgressText(text(task({ percent: 140, steps: null, step: null }))).at(0).percent, 100);
  assert.equal(clampText("a  b\tc", 10), "a b c");
  assert.equal(parseProgressText(text(task({ state: "done", stale: "quiet" })))[0].stale, null, "only running work goes stale");
});

test("thread matching: a task shows in the threads the loader listed, compared as they are", () => {
  const tasks = parseProgressText(text(task(), task({ key: "11111111-child", showIn: ["thread:delegated-task:abc%3A1", THREAD] }), task({ key: "22222222-other", showIn: ["someone-else"] })));
  assert.deepEqual(tasksForThread(tasks, THREAD).map((t) => t.key), ["9c1f02ab-ios-dry-run", "11111111-child"]);
  assert.deepEqual(tasksForThread(tasks, "thread:delegated-task:abc%3A1").map((t) => t.key), ["11111111-child"]);
  assert.deepEqual(tasksForThread(tasks, null), []);
});

test("copy: steps, percent, unknown length, done, failed and both stale kinds", () => {
  const [steps] = parseProgressText(text(task()));
  assert.equal(stepText(steps, NOW), "Archive");
  assert.equal(metaText(steps, NOW), "4 of 6 \u00b7 6:31");
  const [pct] = parseProgressText(text(task({ steps: null, step: null, percent: 62.7, detail: "Uploading build", updatedAt: at(108), startedAt: at(0) })));
  assert.equal(metaText(pct, T0 + 108000), "62% \u00b7 1:48");
  assert.equal(stepText(pct, NOW), "Uploading build");
  const [unknown] = parseProgressText(text(task({ steps: null, step: null, detail: "swift test" })));
  assert.equal(metaText(unknown, T0 + 125000), "2:05");
  const [done] = parseProgressText(text(task({ state: "done", step: 5, endedAt: at(872) })));
  assert.equal(stepText(done, NOW), "Done in 14:32");
  assert.equal(metaText(done, NOW), "");
  const [failed] = parseProgressText(text(task({ state: "failed", endedAt: at(587), message: "Code signing failed" })));
  assert.equal(stepText(failed, NOW), "Failed at Archive");
  assert.equal(metaText(failed, T0 + 9999999), "4 of 6 \u00b7 9:47", "a failed task's time stops at its end");
  assert.equal(stepText({ ...failed, steps: null }, NOW), "Failed");
  const [quiet] = parseProgressText(text(task({ stale: "quiet", updatedAt: at(0) })));
  assert.equal(stepText(quiet, T0 + 12 * 60000 + 5000), "No update for 12 min");
  assert.equal(stepText(quiet, T0 + 2 * 3600000 + 5000), "No update for 2 h");
  assert.equal(metaText(quiet, NOW), "4 of 6", "stale rows drop the time");
  const [gone] = parseProgressText(text(task({ stale: "gone", steps: null, step: null, percent: 62 })));
  assert.equal(stepText(gone, NOW), "Stopped without finishing");
  assert.equal(metaText(gone, NOW), "62%");
  assert.equal(formatClock(59), "0:59");
  assert.equal(formatClock(3725), "1:02:05");
  assert.equal(stepText(steps, NOW, (kind, s) => `<${kind}:${s}>`), "<step:Archive>", "screenshot mode masks the reporter's words");
  assert.equal(stepText(failed, NOW, (kind, s) => `<${s}>`), "Failed at <Archive>", "and never t3+'s own");
});

test("order: failed, then stale, then running newest first, then done", () => {
  const list = parseProgressText(text(
    task({ key: "00000000-done", state: "done", endedAt: at(10) }),
    task({ key: "00000000-old", startedAt: at(0) }),
    task({ key: "00000000-new", startedAt: at(50) }),
    task({ key: "00000000-stale", stale: "gone" }),
    task({ key: "00000000-failed", state: "failed", endedAt: at(9) }),
  ));
  assert.deepEqual(orderTasks(list).map((t) => t.key.slice(9)), ["failed", "stale", "new", "old", "done"]);
});

test("the bar's model: estimated steps fill by time and hold at 90%, aria values, time left", () => {
  const [t] = parseProgressText(text(task()));
  const bar = barModel(t, NOW);
  assert.equal(bar.kind, "steps");
  assert.equal(bar.current, 3);
  // 252 s of an expected 720: 0.9 * 252 / 720
  assert.ok(Math.abs(bar.frac - 0.315) < 1e-9);
  assert.equal(barModel(t, T0 + 139000 + 10_000_000).frac, 0.9, "never claims to be finished");
  assert.equal(progressValue(t, NOW), Math.round(((3 + 0.315) / 6) * 100));
  assert.equal(progressValueText(t, NOW), "Step 4 of 6, Archive");
  assert.equal(timeLeftText(t, NOW), "About 9 min left");
  const [noEstimate] = parseProgressText(text(task({ steps: RELEASE.map(({ expectSec, ...s }) => s) })));
  assert.equal(barModel(noEstimate, NOW).frac, null, "no estimate, no percent: the band drifts in that step");
  assert.equal(timeLeftText(noEstimate, NOW), "");
  const [unknown] = parseProgressText(text(task({ steps: null, step: null })));
  assert.equal(progressValue(unknown, NOW), null, "unknown length: no aria-valuenow");
});

test("tooltip: each step with its time, the running one marked, the next one, time left and elapsed", () => {
  const [t] = parseProgressText(text(task()));
  const tip = tooltipContent(t, NOW);
  assert.equal(tip.label, "iOS release dry run");
  assert.deepEqual(tip.rows.map((r) => [r.name, r.value]), [["Checks", "0:09"], ["Build crypto library", "1:44"], ["Fetch packages", "0:26"], ["Archive", "4:12"], ["Export", "next"], ["Verify signed app", ""]]);
  assert.equal(tip.rows[3].now, true);
  assert.equal(tip.rows[4].todo, true);
  assert.deepEqual(tip.total, { name: "About 9 min left", value: "6:31" });
  const [failed] = parseProgressText(text(task({ state: "failed", endedAt: at(587), message: "Code signing failed. Log: build/release/archive.log" })));
  assert.equal(tooltipContent(failed, NOW).note, "Code signing failed. Log: build/release/archive.log");
});

test("segments: whole cells, one apart, long steps longer, every step at least the floor, wide and compact", () => {
  const weights = RELEASE.map((s) => s.expectSec);
  for (const cols of [420, 60, 36]) {
    const segs = layoutSegments(cols, weights);
    assert.equal(segs.length, 6);
    assert.equal(segs.at(-1).x + segs.at(-1).w, cols, `fills ${cols} cells exactly`);
    for (let i = 1; i < segs.length; i += 1) assert.equal(segs[i].x, segs[i - 1].x + segs[i - 1].w + 1, "one cell apart");
    assert.ok(segs.every((s) => s.w >= 1));
    assert.equal(segs.indexOf(segs.reduce((a, b) => (b.w > a.w ? b : a))), 3, "the archive is the long one");
  }
  assert.ok(layoutSegments(420, weights).every((s) => s.w >= 8), "the floor is 8 cells in a wide bar");
  const equal = layoutSegments(100, [1, 1, 1, 1]);
  assert.ok(Math.max(...equal.map((s) => s.w)) - Math.min(...equal.map((s) => s.w)) <= 1, "no estimates: equal segments");
});

test("bar cells: done solid, gaps clear, the edge dissolves through the dither, failed red with earlier steps dimmed", () => {
  const cols = 120;
  const row = (cells, y = 1) => [...cells.slice(y * cols, (y + 1) * cols)];
  const done = barCells({ cols, bar: { kind: "percent", state: "done", frac: 1 } });
  assert.ok(done.every((c) => c === CELL.fill));
  const pct = barCells({ cols, bar: { kind: "percent", state: "running", frac: 0.5 } });
  const mid = row(pct);
  assert.ok(mid.slice(0, 50).every((c) => c === CELL.fill || mid.indexOf(CELL.track) > 40), "solid before the edge");
  assert.equal(mid[10], CELL.fill);
  assert.equal(mid[110], CELL.track);
  const edge = mid.slice(52, 60);
  assert.ok(edge.includes(CELL.fill) && edge.includes(CELL.track), "dithered at the head");
  const steps = barCells({ cols, bar: { kind: "steps", state: "failed", weights: [1, 1, 1], current: 1 } });
  const r = row(steps);
  const segs = layoutSegments(cols, [1, 1, 1]);
  assert.equal(r[segs[0].x], CELL.dim);
  assert.equal(r[segs[1].x], CELL.danger);
  assert.equal(r[segs[2].x], CELL.track);
  assert.equal(r[segs[0].w], CELL.gap, "the cell between segments stays clear");
  assert.equal(steps.length, cols * BAR_ROWS);
  const still = barCells({ cols, bar: { kind: "unknown", state: "running" }, still: true });
  const lit = row(still).filter((c) => c === CELL.fill).length;
  assert.ok(lit > 20 && lit < 60, "motion off: an even dither, about a third");
  const a = barCells({ cols, bar: { kind: "unknown", state: "running" }, now: 0 });
  const b = barCells({ cols, bar: { kind: "unknown", state: "running" }, now: 1000 });
  assert.notDeepEqual(a, b, "the band drifts");
  const stale = barCells({ cols, bar: { kind: "percent", state: "stale", frac: 0.5 }, now: 0 });
  assert.deepEqual(stale, barCells({ cols, bar: { kind: "percent", state: "stale", frac: 0.5 }, now: 5000 }), "stale: nothing moves");
  assert.equal(barMoves({ kind: "unknown", state: "running" }), "drift");
  assert.equal(barMoves({ kind: "percent", state: "running", frac: 0.3 }), "twinkle");
  assert.equal(barMoves({ kind: "percent", state: "stale", frac: 0.3 }), false);
});

test("subagents: a row once one has run 20 s, a segment each, the running ones named", () => {
  const subs = [
    { title: "Repo scan", status: "completed", startedAt: at(0), endedAt: at(60) },
    { title: "API audit", status: "running", startedAt: at(10) },
    { title: "Copy review", status: "running", startedAt: at(12) },
  ];
  assert.equal(subagentTask(subs, THREAD, T0 + 15000), null, "too soon: quick lookups never flash a bar");
  const row = subagentTask(subs, THREAD, T0 + 250000);
  assert.equal(row.title, "3 subagents");
  assert.equal(stepText(row, T0 + 250000), "API audit, Copy review");
  assert.equal(metaText(row, T0 + 250000), "1 of 3 \u00b7 4:10");
  assert.deepEqual(barModel(row, T0).parts.map((p) => p.state), ["done", "running", "running"]);
  assert.equal(subagentTask(subs.map((s) => ({ ...s, status: "completed" })), THREAD, T0 + 250000), null, "none working: no row");
});

// ---------- The view ----------

const STACK = `<div data-chat-composer-overlay="true" class="pointer-events-none absolute"><div class="chat-composer-lane"><div data-chat-composer-stack="true" class="relative"><div data-chat-composer-surface="true"></div></div></div></div>`;
function viewSetup(t, { reduced = false } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const dom = createDom(`/env1/${THREAD}`, STACK);
  const doc = dom.window.document;
  let clock = NOW;
  const told = [];
  const win = {
    document: doc,
    setTimeout: (...a) => setTimeout(...a),
    clearTimeout: (id) => clearTimeout(id),
    getComputedStyle: (el) => dom.window.getComputedStyle(el),
    matchMedia: () => ({ matches: reduced }),
    devicePixelRatio: 2,
    innerWidth: 1200,
  };
  const view = createProgressView({ doc, win, now: () => clock, onEnded: (k) => told.push(["ended", k]), onDismiss: (k) => told.push(["dismiss", k]) });
  const stack = doc.querySelector("[data-chat-composer-stack]");
  const overlay = doc.querySelector("[data-chat-composer-overlay]");
  const sync = (tasks) => view.sync({ stack, overlay, threadId: THREAD, tasks });
  // In small steps: a timer set while the mock clock ticks only fires on a later tick.
  const tick = (ms) => {
    for (let left = ms; left > 0; left -= 50) {
      const step = Math.min(50, left);
      clock += step;
      t.mock.timers.tick(step);
    }
  };
  return { dom, doc, view, stack, overlay, sync, told, tick };
}

test("the bar is drawn in the glow's color (the look sheet gives the strip the accent) and in the Dither size's cells", () => {
  const dom = createDom(`/env1/${THREAD}`, STACK);
  const doc = dom.window.document;
  applyComposerTheme(doc, { vars: { "--t3plus-accent": "#a855f7" }, mode: "glow", glass: true });
  assert.equal(lookValue(doc, LOOK.progress, "--t3plus-accent"), "#a855f7");
  applyComposerTheme(doc, { vars: { "--t3plus-accent": null }, mode: "glow", glass: true });
  assert.equal(lookValue(doc, LOOK.progress, "--t3plus-accent"), "", "the T3 theme's color: --primary");
  // Cells: whole device pixels of the cell it is given, three rows.
  const slot = doc.createElement("div");
  const canvas = doc.createElement("canvas");
  canvas.getContext = () => null; // jsdom has no 2D context; this checks the sizes, not the pixels
  slot.append(canvas);
  doc.body.append(slot);
  Object.defineProperty(slot, "clientWidth", { value: 400 });
  Object.defineProperty(dom.window, "devicePixelRatio", { value: 2 });
  const painter = createBarPainter(doc, slot, canvas);
  const bar = { kind: "percent", state: "running", value: 0.5, segments: [] };
  painter.paint(bar, { cell: 4 });
  assert.equal(canvas.style.height, `${BAR_ROWS * 4}px`);
  assert.equal(canvas.style.width, "400px");
  painter.paint(bar, {});
  assert.equal(canvas.style.height, `${BAR_ROWS * 2}px`, "no cell given: the default (medium)");
});

test("view: one task is the full form on the composer stack, with room taken from the overlay", (t) => {
  const { doc, view, stack, overlay, sync } = viewSetup(t);
  sync(parseProgressText(text(task())));
  const strip = doc.getElementById(T3PLUS.progressId);
  assert.equal(strip.parentElement, stack);
  assert.equal(strip.getAttribute("role"), "group");
  assert.equal(strip.getAttribute("aria-label"), "Background work");
  assert.ok(strip.hasAttribute(T3PLUS.ownedAttr), "screenshot mode leaves it alone (it masks its own text)");
  assert.equal(strip.hasAttribute("data-compact"), false);
  const row = strip.querySelector(".t3plus-prog-row");
  assert.equal(row.dataset.state, "running");
  assert.equal(row.querySelector(".t3plus-prog-title").textContent, "iOS release dry run");
  assert.equal(row.querySelector(".t3plus-prog-step").textContent, "Archive");
  assert.equal(row.querySelector(".t3plus-prog-meta").textContent, "4 of 6 \u00b7 6:31");
  assert.equal(row.querySelector(".t3plus-prog-bar").getAttribute("role"), "progressbar");
  assert.equal(row.querySelector(".t3plus-prog-bar").getAttribute("aria-valuetext"), "Step 4 of 6, Archive");
  assert.equal(row.querySelector(".t3plus-prog-close"), null, "running work has no dismiss");
  assert.match(overlay.style.getPropertyValue("padding-top"), /^\d+px$/);
  view.sync({ stack: null, tasks: [] });
  t.mock.timers.tick(300);
  assert.equal(doc.getElementById(T3PLUS.progressId), null, "leaves without a stack");
  assert.equal(overlay.style.getPropertyValue("padding-top"), "", "and gives the room back");
});

test("view: leaving keeps padding someone else set meanwhile (the home hero on the same overlay)", (t) => {
  const { overlay, sync, view } = viewSetup(t);
  sync(parseProgressText(text(task())));
  assert.match(overlay.style.getPropertyValue("padding-top"), /^\d+px$/);
  // The thread page turns into the new-thread page: t3+'s home sets the hero's padding first.
  overlay.style.setProperty("padding-top", "212px");
  view.sync({ stack: null, tasks: [] });
  t.mock.timers.tick(300);
  assert.equal(overlay.style.getPropertyValue("padding-top"), "212px");
});

test("view: several at once are compact rows; past three they fold into a count that opens in place", (t) => {
  const { doc, sync } = viewSetup(t);
  const many = ["a", "b", "c", "d", "e"].map((k, i) => task({ key: `0000000${i}-${k}`, startedAt: at(i), title: `Task ${k}` }));
  sync(parseProgressText(text(...many)));
  const strip = doc.getElementById(T3PLUS.progressId);
  assert.ok(strip.hasAttribute("data-compact"));
  assert.deepEqual([...strip.querySelectorAll(".t3plus-prog-title")].map((e) => e.textContent), ["Task e", "Task d", "Task c"], "newest first");
  const more = strip.querySelector(".t3plus-prog-more");
  assert.equal(more.textContent, "2 more");
  more.click();
  assert.equal(strip.querySelectorAll(".t3plus-prog-row").length, 5);
  assert.equal(more.textContent, "Show fewer");
  assert.ok(strip.hasAttribute("data-expanded"));
});

test("view: failed and stale rows can be dismissed (x or Escape); the loader is told", (t) => {
  const { doc, sync, told } = viewSetup(t);
  const tasks = parseProgressText(text(task({ state: "failed", endedAt: at(587), message: "Code signing failed" }), task({ key: "11111111-up", stale: "gone", steps: null, step: null, percent: 62 })));
  sync(tasks);
  const strip = doc.getElementById(T3PLUS.progressId);
  const failed = strip.querySelector('[data-state="failed"]');
  assert.equal(failed.querySelector(".t3plus-prog-step").textContent, "Failed at Archive");
  assert.equal(failed.querySelector(".t3plus-prog-note").textContent, "Code signing failed");
  assert.equal(failed.querySelector(".t3plus-prog-close").getAttribute("aria-label"), "Dismiss");
  failed.querySelector(".t3plus-prog-close").click();
  assert.deepEqual(told, [["dismiss", "9c1f02ab-ios-dry-run"]]);
  const stale = strip.querySelector('[data-state="stale"]');
  stale.querySelector(".t3plus-prog-close").dispatchEvent(new doc.defaultView.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.deepEqual(told.at(-1), ["dismiss", "11111111-up"]);
  sync(tasks); // the loader has not deleted them yet: they stay hidden
  t.mock.timers.tick(400);
  assert.equal(doc.getElementById(T3PLUS.progressId), null);
  sync(parseProgressText(text(task({ state: "running", updatedAt: at(900) }))));
  assert.ok(doc.getElementById(T3PLUS.progressId), "a new run of the same id shows again");
});

test("view: a finished task holds 4 s, says so to screen readers, then leaves and the loader drops its file", (t) => {
  const { doc, sync, told, tick } = viewSetup(t);
  sync(parseProgressText(text(task())));
  const done = parseProgressText(text(task({ state: "done", step: 5, endedAt: at(872), updatedAt: at(872) })));
  sync(done);
  const strip = doc.getElementById(T3PLUS.progressId);
  assert.equal(strip.querySelector(".t3plus-prog-step").textContent, "Done in 14:32");
  assert.equal(strip.querySelector('[aria-live="polite"]').textContent, "iOS release dry run finished");
  tick(3900);
  assert.deepEqual(told, []);
  tick(200);
  assert.deepEqual(told, [["ended", "9c1f02ab-ios-dry-run"]]);
  tick(400);
  assert.equal(doc.getElementById(T3PLUS.progressId), null);
});

test("view: the elapsed time counts once a second, in place", (t) => {
  const { doc, sync, tick } = viewSetup(t, { reduced: true });
  sync(parseProgressText(text(task())));
  const meta = doc.querySelector(".t3plus-prog-meta");
  const node = meta.firstChild;
  tick(1050);
  assert.equal(meta.textContent, "4 of 6 \u00b7 6:32");
  assert.equal(meta.firstChild, node, "the same text node: a characterData change, never a check");
});

test("view: a subagent row whose subagents all finished holds as done", (t) => {
  const { doc, sync, told, tick } = viewSetup(t);
  const subs = [{ title: "API audit", status: "running", startedAt: at(0) }, { title: "Copy review", status: "completed", startedAt: at(0), endedAt: at(100) }];
  sync([subagentTask(subs, THREAD, NOW)]);
  assert.equal(doc.querySelector(".t3plus-prog-title").textContent, "2 subagents");
  sync([]);
  assert.equal(doc.querySelector(".t3plus-prog-row").dataset.state, "done");
  tick(4500);
  assert.equal(doc.getElementById(T3PLUS.progressId), null);
  assert.deepEqual(told, [], "no file to drop");
});

// ---------- In the app ----------

test("app: the strip shows in a thread with a docked composer, not on the new-thread page, and follows the setting", async () => {
  const docked = `<main><div data-workspace-area="conversation"></div>${STACK}</main>`;
  const dom = createDom(`/env1/${THREAD}`, docked);
  const doc = dom.window.document;
  let feed = text(task(), task({ key: "22222222-elsewhere", showIn: ["other-thread"] }));
  const told = [];
  dom.window.__t3plusTell = (what, data) => told.push([what, data]);
  const { app } = createApp(dom, undefined, { progressFeed: { read: () => feed }, now: () => NOW });
  try {
    await app.start();
    await settle();
    app.watcher.flush();
    const strip = doc.getElementById(T3PLUS.progressId);
    assert.ok(strip, "mounted");
    assert.equal(strip.parentElement, doc.querySelector("[data-chat-composer-stack]"));
    assert.equal(strip.querySelectorAll(".t3plus-prog-row").length, 1, "only the open thread's");
    assert.equal(strip.hasAttribute("data-solid"), false, "glass on: glass strip");

    feed = text(task({ state: "failed", endedAt: at(587), updatedAt: at(587) }));
    app.feedsUpdated();
    app.watcher.flush();
    strip.querySelector(".t3plus-prog-close").click();
    assert.deepEqual(told.filter(([w]) => w === "progress-dismiss"), [["progress-dismiss", { key: "9c1f02ab-ios-dry-run" }]]);

    feed = text(task({ updatedAt: at(1000) }));
    app.feedsUpdated();
    app.watcher.flush();
    await app.actions.setProgress(false);
    app.watcher.flush();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(doc.getElementById(T3PLUS.progressId), null, "turned off");
    await app.actions.setProgress(true);
    app.watcher.flush();
    assert.ok(doc.getElementById(T3PLUS.progressId));

    doc.querySelector("[data-chat-composer-overlay]").classList.add("items-center");
    app.watcher.flush();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(doc.getElementById(T3PLUS.progressId), null, "never on the new-thread page");
  } finally {
    app.stop();
  }
  assert.equal(doc.getElementById(T3PLUS.progressId), null);
  assert.equal(doc.querySelector("[data-chat-composer-overlay]").style.getPropertyValue("padding-top"), "");
});

test("app: a side chat gets its own strip above its own composer; its task is not shown twice", async () => {
  const CHILD = "thread:delegated-task:command%3Amcp%3Aabc%3Adelegate-task%3A87929d43";
  const side = `<aside><div data-side-chat-pane="${CHILD}">${STACK}</div></aside>`;
  const dom = createDom(`/env1/${THREAD}`, `<main><div data-workspace-area="conversation"></div>${STACK}</main>${side}`);
  const doc = dom.window.document;
  const own = task({ key: "11111111-own", title: "Open thread's own" });
  const childs = task({ key: "22222222-child", title: "Side chat's", showIn: [CHILD, THREAD] });
  const feed = text(own, childs, task({ key: "33333333-elsewhere", showIn: ["other-thread"] }));
  const told = [];
  dom.window.__t3plusTell = (what, data) => told.push([what, data]);
  const { app } = createApp(dom, undefined, { progressFeed: { read: () => feed }, now: () => NOW });
  const keys = (strip) => [...strip.querySelectorAll(".t3plus-prog-row")].map((r) => r.dataset.key);
  const sideStrip = () => doc.querySelector(`[data-side-chat-pane] .t3plus-prog`);
  try {
    await app.start();
    await settle();
    app.watcher.flush();
    const main = doc.getElementById(T3PLUS.progressId);
    assert.equal(main.parentElement, doc.querySelector("main [data-chat-composer-stack]"), "the open thread's strip on its own composer");
    assert.deepEqual(keys(main), ["11111111-own"], "the side chat's task is not repeated beside it");
    assert.ok(sideStrip(), "the side chat has a strip");
    assert.equal(sideStrip().parentElement, doc.querySelector("[data-side-chat-pane] [data-chat-composer-stack]"));
    assert.notEqual(sideStrip().id, main.id, "ids stay unique");
    assert.deepEqual(keys(sideStrip()), ["22222222-child"]);
    assert.notEqual(doc.querySelector("[data-side-chat-pane] [data-chat-composer-overlay]").style.getPropertyValue("padding-top"), "", "room taken in the side chat");

    // The side chat closes: its task comes back to the thread it belongs under.
    doc.querySelector("aside").remove();
    app.watcher.flush();
    assert.equal(sideStrip(), null);
    assert.deepEqual(keys(main).sort(), ["11111111-own", "22222222-child"]);
  } finally {
    app.stop();
  }
  assert.equal(doc.querySelector(".t3plus-prog"), null);
});

test("app: no strip without the desktop loader (the Chrome extension cannot read the files)", async () => {
  const dom = createDom(`/env1/${THREAD}`, `<main>${STACK}</main>`);
  const { app } = createApp(dom);
  try {
    await app.start();
    await settle();
    app.watcher.flush();
    assert.equal(dom.window.document.getElementById(T3PLUS.progressId), null);
  } finally {
    app.stop();
  }
});

// ---------- The loader (inject/progress.js) ----------

const fileTask = (over = {}) => ({ v: 1, id: "dry-run", threadId: THREAD, title: "iOS release dry run", state: "running", steps: RELEASE, step: 3, percent: null, startedAt: at(0), updatedAt: at(391), endedAt: null, ...over });
function writeFileTask(dir, body) {
  const file = join(dir, `${loader.taskKey(body.threadId, body.id)}.json`);
  writeFileSync(file, JSON.stringify(body));
  return file;
}

test("loader: stale is worked out from the pid and the quiet limit", () => {
  const base = loader.checkTask(fileTask(), loader.taskKey(THREAD, "dry-run"));
  assert.ok(base);
  const now = Date.parse(at(391));
  assert.equal(loader.staleOf({ ...base, pid: 4242 }, now, () => false), "gone");
  assert.equal(loader.staleOf({ ...base, pid: 4242 }, now + 29 * 60000, () => true), null, "a live pid: 30 minutes at least");
  assert.equal(loader.staleOf({ ...base, pid: 4242 }, now + 37 * 60000, () => true), "quiet", "or three times the step's estimate (36 min)");
  assert.equal(loader.staleOf({ ...base, pid: 4242 }, now + 35 * 60000, () => true), null);
  assert.equal(loader.staleOf(base, now + 11 * 60000), "quiet", "no pid: 10 minutes");
  assert.equal(loader.staleOf({ ...base, staleAfterSec: 180 }, now + 181000), "quiet");
  assert.equal(loader.staleOf({ ...base, state: "done" }, now + 1e9), null);
  assert.equal(loader.checkTask(fileTask(), "00000000-dry-run"), null, "a file under another thread's name is not read");
  assert.equal(loader.checkTask(fileTask({ v: 2 }), loader.taskKey(THREAD, "dry-run")), null);
});

test("loader: reads the folder, resolves root threads, prunes old files, and deletes only what it listed", async () => {
  const home = mkdtempSync(join(tmpdir(), "t3plus-progress-"));
  const texts = [];
  const progress = loader.createProgress({
    home,
    now: () => Date.parse(at(400)),
    alive: () => true,
    roots: async (ids) => Object.fromEntries(ids.map((id) => [id, id === "child-thread" ? THREAD : id])),
    onChange: (t) => texts.push(t),
  });
  try {
    progress.start();
    const dir = progress.dir;
    writeFileTask(dir, fileTask());
    writeFileTask(dir, fileTask({ id: "child", threadId: "child-thread" }));
    const old = writeFileTask(dir, fileTask({ id: "old", state: "done", endedAt: at(-90000) }));
    writeFileSync(join(dir, "notes.txt"), "not a task");
    writeFileSync(join(dir, `${loader.taskKey(THREAD, "big")}.json`), JSON.stringify(fileTask({ id: "big", title: "x".repeat(20000) })));
    progress.refresh();
    await settle();
    await settle();
    const out = JSON.parse(progress.text());
    assert.equal(out.version, 1);
    assert.deepEqual(out.tasks.map((t) => t.key).sort(), [loader.taskKey("child-thread", "child"), loader.taskKey(THREAD, "dry-run")].sort());
    const child = out.tasks.find((t) => t.key.endsWith("-child"));
    assert.deepEqual(child.showIn, ["child-thread", THREAD], "a child thread's task also shows in its root thread");
    assert.equal(existsSync(old), false, "ended over a day ago: pruned");
    assert.ok(texts.length >= 1, "the page was handed the text");
    // The page's own parser takes it as it is.
    assert.equal(parseProgressText(progress.text()).length, 2);

    assert.equal(progress.dismiss("../../evil"), false);
    assert.equal(progress.dismiss("00000000-nope"), false, "only keys it listed");
    assert.equal(progress.dismiss(loader.taskKey(THREAD, "dry-run")), true);
    assert.equal(readdirSync(dir).some((n) => n.endsWith("-dry-run.json")), false);
    assert.ok(existsSync(join(dir, "notes.txt")), "nothing else is touched");
  } finally {
    progress.dispose();
  }
});

// ---------- The helper (progress.mjs) and the MCP tools ----------

test("helper: steps move by name or number, earlier steps end, an unknown name is added", () => {
  const t = cli.newTask({ id: "x", threadId: THREAD, title: "X", steps: [{ name: "Checks" }, { name: "Build" }, { name: "Ship" }], now: T0 });
  assert.equal(t.steps[0].startedAt, at(0));
  cli.moveToStep(t, "build", T0 + 5000);
  assert.equal(t.step, 1);
  assert.equal(t.steps[0].endedAt, at(5));
  cli.moveToStep(t, 3, T0 + 9000);
  assert.equal(t.step, 2);
  assert.equal(t.steps[1].endedAt, at(9));
  cli.moveToStep(t, "Verify", T0 + 10000);
  assert.equal(t.steps.length, 4);
  assert.throws(() => cli.moveToStep(t, 9), /no step 9/);
  cli.finishTask(t, "done", null, T0 + 20000);
  assert.ok(t.steps.every((s) => s.endedAt));
});

test("helper: a tool's own bar is read from the newest piece of output, trusted once it repeats", () => {
  assert.equal(cli.readBar("Uploading  62%"), 62);
  assert.equal(cli.readBar("[ 62%] Building"), 62);
  assert.equal(cli.readBar("[34/120] Compiling"), (34 / 120) * 100);
  assert.equal(cli.readBar("Test 34/120 passed"), (34 / 120) * 100);
  assert.equal(cli.readBar("built on 12/23/2026"), null, "a date is not a count");
  const seen = [];
  const reader = cli.createOutputReader({ onBar: (v) => seen.push(v) });
  const out = reader.stream();
  out("test_50% passes\n");
  assert.deepEqual(seen, [], "seen once: not trusted yet");
  out("\r 10%");
  assert.deepEqual(seen, [], "a drop from the false 50% starts over: 10 is seen once");
  out("\r 20%");
  out("\r 30%\n");
  assert.deepEqual(seen, [20, 30]);
  out("\x1b[32m 5%\x1b[0m\n");
  assert.deepEqual(seen, [20, 30], "a big drop starts over");
  out("\r 8%");
  assert.deepEqual(seen, [20, 30, 8], "and is trusted once it goes on");
  const markers = [];
  const r2 = cli.createOutputReader({ steps: [{ match: /^A/ }, { match: /^B/ }], onMarker: (k, v) => markers.push([k, v]), onPatternStep: (i) => markers.push(["pattern", i]) });
  const o2 = r2.stream();
  o2("B first\nA later\nsome ::t3p detail Uploading build\n::t3p step Ship\nB again\n");
  assert.deepEqual(markers, [["pattern", 1], ["detail", "Uploading build"], ["step", "Ship"]], "a later step only; markers take over the steps");
});

const node = process.execPath;
const t3p = (args, env) => spawnSync(node, [join(REPO, "t3p", "progress.mjs"), ...args], { encoding: "utf8", env: { ...process.env, T3CODE_THREAD_ID: "", ...env }, timeout: 20000 });
const onlyTask = (dir) => JSON.parse(readFileSync(join(dir, readdirSync(dir).find((n) => n.endsWith(".json"))), "utf8"));

test("helper: run passes output and exit code through, moves steps on matching lines, and ends done or failed", () => {
  const dir = mkdtempSync(join(tmpdir(), "t3p-run-"));
  const steps = join(dir, "steps.json");
  writeFileSync(steps, JSON.stringify([{ name: "Checks", match: "^==> Checks" }, { name: "Archive", expectSec: 60, match: "^==> Archiving" }]));
  const script = "console.log('==> Checks'); console.log('==> Archiving'); console.log('[3/4] files'); console.log('[4/4] files'); console.log('ok')";
  const r = t3p(["run", "dry", "--thread", THREAD, "--steps", steps, "--no-pty", "--", node, "-e", script], { T3PLUS_PROGRESS_DIR: join(dir, "p") });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "==> Checks\n==> Archiving\n[3/4] files\n[4/4] files\nok\n", "output unchanged");
  const done = onlyTask(join(dir, "p"));
  assert.equal(done.state, "done");
  assert.equal(done.step, 1);
  assert.ok(done.steps.every((s) => s.startedAt && s.endedAt));
  const f = t3p(["run", "bad", "--thread", THREAD, "--no-pty", "--", node, "-e", "console.error('error: signing failed'); process.exit(3)"], { T3PLUS_PROGRESS_DIR: join(dir, "q") });
  assert.equal(f.status, 3);
  assert.equal(f.stderr, "error: signing failed\n");
  const failed = onlyTask(join(dir, "q"));
  assert.equal(failed.state, "failed");
  assert.equal(failed.message, "error: signing failed");
  const none = t3p(["run", "x", "--", node, "-e", "process.exit(5)"], { T3PLUS_PROGRESS_DIR: join(dir, "r") });
  assert.equal(none.status, 5, "no thread: the command still runs");
  assert.equal(existsSync(join(dir, "r")), false, "and nothing is written");
  assert.equal(t3p(["set", "x", "--percent", "5"], { T3PLUS_PROGRESS_DIR: join(dir, "r") }).status, 0, "the rest exit 0 quietly");
});

test("helper: run reads a percent bar drawn with carriage returns, under a pty when python3 has one", (t) => {
  const py = spawnSync("python3", ["-c", "import pty"], { stdio: "ignore" });
  if (py.status !== 0) {
    t.skip("no python3 pty here");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "t3p-pty-"));
  const script = "import sys,time\nfor p in range(0,101,25):\n  sys.stdout.write('\\rUploading %3d%%' % p); sys.stdout.flush(); time.sleep(0.3)\nprint('')\nprint('tty' if sys.stdout.isatty() else 'pipe')";
  const r = t3p(["run", "up", "--thread", THREAD, "--", "python3", "-c", script], { T3PLUS_PROGRESS_DIR: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /\rUploading 100%\ntty\n$/, "the command sees a terminal; its output is passed on unchanged");
  const t2 = onlyTask(dir);
  assert.equal(t2.state, "done");
  assert.equal(t2.percent, 100);
});

test("helper: watch asks a probe and stops at done; follow tails a log", async () => {
  const dir = mkdtempSync(join(tmpdir(), "t3p-watch-"));
  await cli.cmdWatch({ id: "tf", threadId: THREAD, opts: { title: "TestFlight processing", every: "5" }, command: [node, "-e", "console.log('waiting'); console.log('percent 40')"], dir, once: true });
  let w = onlyTask(dir);
  assert.equal(w.percent, 40);
  assert.equal(w.staleAfterSec, 15, "quiet after three intervals");
  await cli.cmdWatch({ id: "tf", threadId: THREAD, opts: { title: "TestFlight processing", every: "5" }, command: [node, "-e", "console.log('fail Rejected: missing icon')"], dir, once: true });
  w = onlyTask(dir);
  assert.equal(w.state, "failed");
  assert.equal(w.message, "Rejected: missing icon");

  const fdir = mkdtempSync(join(tmpdir(), "t3p-follow-"));
  const log = join(fdir, "build.log");
  writeFileSync(log, "::t3p step Compile\n[10/20] a\n[12/20] b\n::t3p done\n");
  await cli.cmdFollow({ id: "b", threadId: THREAD, opts: { log, title: "Build" }, dir: join(fdir, "p"), pollMs: 10 });
  const f = onlyTask(join(fdir, "p"));
  assert.equal(f.state, "done");
  assert.equal(f.steps[0].name, "Compile");
});

test("MCP tools: start, update and finish write the same files", () => {
  const dir = mkdtempSync(join(tmpdir(), "t3p-mcp-"));
  const init = mcp.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
  assert.equal(init.result.serverInfo.name, "t3plus-progress");
  assert.deepEqual(mcp.handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }).result.tools.map((t) => t.name), ["progress_start", "progress_update", "progress_finish"]);
  assert.equal(mcp.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const env = { T3CODE_THREAD_ID: "" };
  assert.throws(() => mcp.callTool("progress_start", { id: "r", title: "Review" }, env, dir), /No thread/);
  mcp.callTool("progress_start", { id: "r", title: "Store review", threadId: THREAD, steps: [{ name: "Waiting" }, { name: "In review" }] }, env, dir);
  mcp.callTool("progress_update", { id: "r", step: "In review", percent: 30, threadId: THREAD }, env, dir);
  assert.equal(onlyTask(dir).step, 1);
  assert.equal(onlyTask(dir).percent, 30);
  mcp.callTool("progress_finish", { id: "r", state: "failed", message: "Rejected", threadId: THREAD }, env, dir);
  assert.equal(onlyTask(dir).state, "failed");
  const bad = mcp.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "progress_update", arguments: { id: "missing", threadId: THREAD } } });
  assert.equal(bad.result.isError, true);
});

test("the files keep to the house style: no em dashes in the progress code and docs", () => {
  for (const file of ["t3p/progress.mjs", "t3p/progress-pty.py", "t3p/t3p", "t3p/mcp-server.mjs", "inject/progress.js", "extension/src/progress.js", "extension/src/progressBar.js", "extension/src/progressView.js"]) {
    assert.equal(readFileSync(join(REPO, file), "utf8").includes("\u2014"), false, file);
  }
});
