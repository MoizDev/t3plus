import assert from "node:assert/strict";
import { test } from "node:test";
import { createHealth, GRACE_MS, healthRoute, MIN_GAP_MS } from "../src/health.js";
import { createDom } from "./helpers.js";

// Breakage reporting's own timers (health.js): a part that just went missing is looked at
// again once its grace period is over, so it is reported without waiting for T3 to change
// something; and the checks that ask in every frame are answered from its last look.

/** A window whose timers the test runs by hand. */
function fakeWindow() {
  let now = 0;
  const timers = [];
  const win = {
    performance: { now: () => now },
    setTimeout: (fn, ms) => timers.push({ fn, ms, cleared: false }),
    clearTimeout: (id) => (timers[id - 1].cleared = true),
  };
  return {
    win,
    timers,
    pass: (ms) => (now += ms),
    /** Runs the timers still waiting, as their time comes. */
    run: () => timers.filter((t) => !t.cleared && !t.ran).forEach((t) => ((t.ran = true), t.fn())),
  };
}

test("health: a missing part is looked at again once, when its grace period is over, and reported then by itself; stop() calls that off", () => {
  const doc = createDom("/env1/thread1", "").window.document; // a thread page with none of T3's parts
  const w = fakeWindow();
  const changes = [];
  const health = createHealth({ win: w.win, doc, routePath: () => "/env1/thread1", onChange: (p) => changes.push(p) });
  health.check();
  w.pass(1000);
  health.check();
  assert.deepEqual(w.timers.map((t) => t.ms), [GRACE_MS + 50], "one look again, however many checks meanwhile");
  w.pass(GRACE_MS);
  w.timers[0].fn();
  assert.equal(changes.length, 1, "it looks by itself, and reports what is still missing");
  assert.ok(changes[0].length > 0);
  assert.equal(w.timers.length, 1, "nothing left to wait for: no new timer");

  const fresh = createHealth({ win: w.win, doc, routePath: () => "/env1/thread1" });
  fresh.check();
  assert.equal(w.timers.length, 2);
  fresh.stop();
  assert.equal(w.timers[1].cleared, true, "stopped: its timer is cleared");
});

test("health: checks in every frame look once a second, the last of them followed by one more look; a new page is looked at at once", () => {
  const dom = createDom("/env1/thread1", `<div data-workspace-area="conversation"></div>`);
  const doc = dom.window.document;
  const w = fakeWindow();
  let path = "/env1/thread1";
  const health = createHealth({ win: w.win, doc, routePath: () => path });
  let looks = 0;
  const real = doc.querySelector.bind(doc);
  doc.querySelector = (...args) => ((looks += 1), real(...args));
  health.check();
  const perLook = looks;
  assert.ok(perLook > 0);
  for (let i = 0; i < 30; i += 1) {
    w.pass(16);
    health.check(); // about a frame each, for half a second
  }
  assert.equal(looks, perLook, "no second look within the second");
  const trailing = w.timers.filter((t) => !t.cleared && t.ms < GRACE_MS);
  assert.equal(trailing.length, 1, "one more look is due");
  // T3 takes a part away in the last change before the page goes quiet: that look sees it.
  doc.body.innerHTML = "";
  w.pass(trailing[0].ms);
  trailing[0].fn();
  assert.equal(looks, perLook * 2, "the look after them");
  w.pass(GRACE_MS + 50);
  w.run();
  assert.ok(health.problems.some((p) => p.feature === "Glow, glass composer and centering"), "reported within its grace period and a second");
  // Another page: looked at at once, its problems its own.
  path = "/settings/appearance";
  health.check();
  assert.ok(!health.problems.some((p) => p.feature === "Glow, glass composer and centering"), "the thread's problem gone with the thread");
  health.stop();
  assert.ok(w.timers.every((t) => t.cleared || t.ran), "stopped: no timer left");
});

test("health: an intact sidebar never forces a style read and an empty hidden sheet is fine", () => {
  const dom = createDom("/", '<div data-slot="sidebar"><div data-slot="sidebar-inner"><div data-sidebar-row="e:a"></div><div data-slot="sidebar-footer"></div></div></div>');
  const doc = dom.window.document;
  const w = fakeWindow();
  const health = createHealth({ win: w.win, doc, routePath: () => "/" });
  let reads = 0;
  const inner = doc.querySelector('[data-slot="sidebar-inner"]');
  inner.checkVisibility = () => { reads += 1; return false; };
  health.check();
  assert.equal(reads, 0);
  inner.replaceChildren();
  w.pass(MIN_GAP_MS);
  health.check();
  assert.equal(reads, 1);
  assert.equal(w.timers.length, 0);
  health.stop();
});

test("health: a thread page is /<env>/<thread>, as the rest of t3+ reads a route; T3's own two-part pages are not", () => {
  assert.equal(healthRoute("/env/t").thread, true);
  for (const path of ["/settings/appearance", "/draft/x", "/usage", "/pull-requests/42", "/new/x", "/env", "/"]) {
    assert.equal(healthRoute(path).thread, false, path);
  }
  assert.deepEqual(healthRoute("/usage"), { thread: false, draft: false, settings: false, usage: true });
  assert.equal(healthRoute("/draft/x").draft, true);
  assert.equal(healthRoute("/settings/appearance").settings, true);
});

test("health: a part missing past the grace period is reported with its feature; found again, it clears", () => {
  // A thread with messages: its list is a part (an empty thread shows none).
  const dom = createDom("/env1/thread1", `<div data-workspace-area="conversation"><div data-timeline-row-id="m1"></div></div>`);
  let t = 0;
  const win = { performance: { now: () => t }, setTimeout: () => 1, clearTimeout: () => {} };
  const changes = [];
  const health = createHealth({ win, doc: dom.window.document, routePath: () => "/env1/thread1", onChange: (p) => changes.push(p) });
  assert.deepEqual(health.check(), [], "missing, but within the grace period");
  t = GRACE_MS + 1;
  const problems = health.check();
  assert.deepEqual(
    problems.map((p) => [p.feature, p.missing]),
    [
      ["Glow, glass composer and centering", ["composer card", "composer lane", "message list"]],
      ["Progress above the composer", ["composer overlay", "composer stack"]],
    ],
  );
  dom.window.document.body.innerHTML = `<div data-workspace-area="conversation"></div><div data-chat-composer-overlay="true"><div class="chat-composer-lane"><div data-chat-composer-stack="true"><div data-chat-composer-surface="true"></div></div></div></div><div class="messages-timeline-scroll"></div>`;
  t += MIN_GAP_MS; // looked at no more often than this
  assert.deepEqual(health.check(), []);
  assert.equal(changes.length, 2, "told once when it broke, once when it recovered");
});

/** The problems a page reports once its grace period is over. */
function reported(path, html) {
  const dom = createDom(path, html);
  let t = 0;
  const win = { performance: { now: () => t }, setTimeout: () => 1, clearTimeout: () => {} };
  const health = createHealth({ win, doc: dom.window.document, routePath: () => path });
  health.check();
  t = GRACE_MS + 1;
  return health.check();
}

test("health: an empty thread (its placeholder, no list) reports nothing; a list missing beside messages still is", () => {
  const composer = `<div data-chat-composer-overlay="true"><div class="chat-composer-lane"><div data-chat-composer-stack="true"><div data-chat-composer-surface="true"></div></div></div></div>`;
  const empty = `<div data-workspace-area="conversation"><div class="flex h-full items-center justify-center"><p>Send a message to start the conversation.</p></div></div>${composer}`;
  assert.deepEqual(reported("/env1/thread1", empty), []);
  const renamed = `<div data-workspace-area="conversation"><div class="timeline-scroll"><div data-timeline-row-id="m1"></div></div></div>${composer}`;
  assert.deepEqual(reported("/env1/thread1", renamed).map((p) => p.missing), [["message list"]]);
});

test("health: /usage is looked at only while T3 draws a chart with a line on it (its table for screen readers, with a provider's column)", () => {
  // T3's UsageProviderChart.tsx: OLD's table is sr-only itself, NEW's sits in an sr-only div;
  // a column for the period, one for each provider, and Total for more than one.
  const head = (...cols) => `<caption>Daily cost by provider</caption><thead><tr>${cols.map((c) => `<th scope="col">${c}</th>`).join("")}</tr></thead><tbody></tbody>`;
  const oldTable = (...cols) => `<table class="sr-only">${head(...cols)}</table>`;
  const newTable = (...cols) => `<div class="sr-only"><table>${head(...cols)}</table></div>`;
  const chart = '<svg role="img" aria-label="Daily cost by provider" viewBox="0 0 960 260" preserveAspectRatio="none"><path fill="none" stroke="currentColor" d="M0 0L960 0"></path></svg>';
  const cases = [
    ["no chart: the access prompt, the Limits view or an error", "<section><h2>Show agent usage?</h2><button>Allow</button></section>", []],
    ["OLD, nothing in its window to plot", oldTable("Day"), []],
    ["NEW, nothing in its window to plot (another language)", newTable("Tag"), []],
    ["OLD, a provider's column and no chart", oldTable("Day", "Codex"), ["usage chart"]],
    ["NEW, providers' columns and no chart", newTable("Tag", "Codex", "Claude", "Gesamt"), ["usage chart"]],
    ["OLD with its chart", chart + oldTable("Day", "Codex"), []],
    ["NEW with its chart", chart + newTable("Day", "Codex", "Claude", "Total"), []],
  ];
  for (const [name, html, missing] of cases) {
    assert.deepEqual(reported("/usage", html).flatMap((p) => p.missing), missing, name);
  }
});
