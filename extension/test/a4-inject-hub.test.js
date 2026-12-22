import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JSDOM } from "jsdom";

// inject/hub.js hands its pages typed messages, which the stand-in in the page applies
// (window.__t3plusReceive in inject/page-stub.js). The same for both ways in: the inspector
// loader evaluates a call to it in the page, the service's socket passes the message as JSON.
const { createHub } = createRequire(import.meta.url)("../../inject/hub.js");
const STUB = readFileSync(new URL("../../inject/page-stub.js", import.meta.url), "utf8");
// What the inspector loader evaluates for a message.
const inspectorCode = (message) => `window.__t3plusReceive?.(${JSON.stringify(message)});0`;
const until = async (ok, ms = 4000) => {
  for (const end = Date.now() + ms; !ok(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error("timed out");
};

test("the inspector loader hands the hub's messages to the page through window.__t3plusReceive", () => {
  const code = String(inspectorCode).slice(String(inspectorCode).indexOf("`"));
  const source = readFileSync(new URL("../../inject/main-loader.js", import.meta.url), "utf8");
  assert.ok(source.includes(`send: (message) => `) && source.includes(code));
});

/**
 * A hub on a stand-in home, with two pages running the stub: one reached as the inspector loader
 * reaches it, one as the service's socket does. `release` is the saved update check.
 */
function twoPages(t, { release = { latest: "9.9.9", url: null, checkedAt: Date.now() }, publishBots } = {}) {
  const home = mkdtempSync(join(tmpdir(), "t3plus-hub-"));
  const t3Home = join(home, "t3");
  for (const dir of ["feeds", "state", "extension", "t3/userdata"]) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, "extension/package.json"), '{"version":"9.9.9"}');
  writeFileSync(join(home, "state/t3plus-update.json"), JSON.stringify(release));
  const keybindings = join(t3Home, "userdata/keybindings.json");
  writeFileSync(keybindings, "[]");
  const windows = [];
  const page = (id, send) => {
    const dom = new JSDOM("<!doctype html><body></body>", { url: "t3code://app/", runScripts: "outside-only" });
    const win = dom.window;
    win.__t3plusBoot = { keybindings: [], update: release };
    win.eval(STUB);
    win.heard = [];
    win.__t3plusApp = { feedsUpdated: (kinds) => win.heard.push([...kinds]), updateInfo: (info) => win.heard.push(info) };
    windows.push(win);
    return { id, send: send(win) };
  };
  const pages = [
    page(1, (win) => (message) => win.eval(inspectorCode(message))),
    page(2, (win) => (message) => win.__t3plusReceive(JSON.parse(JSON.stringify(message)))),
  ];
  const createFeeds = () => ({ config: { t3Home }, publishBots, dispose() {} });
  const hub = createHub({ home, log: () => {}, pages: () => pages, inUse: () => true, t3Version: () => "test", createFeeds });
  t.after(() => {
    hub.dispose();
    for (const win of windows) win.close();
    rmSync(home, { recursive: true, force: true });
  });
  return { home, keybindings, windows, hub };
}

test("the hub refreshes on a status change with unchanged keys, and skips a plain reorder", async (t) => {
  const reads = [];
  const { hub } = twoPages(t, { publishBots: async (ids) => reads.push(ids) });
  const tell = (keys, refresh = false) => hub.onNote({ id: 1 }, "[t3plus]" + JSON.stringify({ what: "bots", keys, refresh }));
  tell(["env:a", "env:b"]);
  await until(() => !hub.debug().running.length);
  tell(["env:b", "env:a"]);
  assert.equal(reads.length, 1);
  tell(["env:b", "env:a"], true);
  assert.deepEqual(reads, [["a", "b"], ["b", "a"]]);
  await until(() => !hub.debug().running.length);
});

test("hub: new feeds and a keybindings change reach a page the same over the inspector and over the socket", async (t) => {
  const { home, keybindings, windows, hub } = twoPages(t);
  writeFileSync(join(home, "feeds/t3plus-threads.json"), '{"threads":[]}');
  hub.pushFeeds();
  hub.pushFeeds(); // nothing new: nothing sent
  for (const win of windows) {
    assert.deepEqual({ ...win.__t3plusFeeds }, { threads: '{"threads":[]}' });
    assert.deepEqual(win.heard, [["threads"]]);
  }

  const rules = [{ key: "mod+1", command: "thread.jump.1" }, { key: "mod+2", command: "thread.jump.2", when: "!terminalFocus" }];
  writeFileSync(keybindings, `// T3's own comments\n${JSON.stringify(rules)}`);
  await until(() => windows.every((win) => win.__t3plusBoot.keybindings.length === 2));
  for (const win of windows) assert.equal(JSON.stringify(win.__t3plusBoot.keybindings), JSON.stringify(rules));
});

test("hub: keybindings.json is watched, not polled: a save in place, an editor's new file put in its place, and a file deleted and made again all reach the page", async (t) => {
  const polled = t.mock.method(fs, "watchFile");
  const { keybindings, windows } = twoPages(t);
  const rules = (n) => Array.from({ length: n }, (_, i) => ({ key: `mod+${i + 1}`, command: `thread.jump.${i + 1}` }));
  const reached = (n) => until(() => windows.every((win) => win.__t3plusBoot.keybindings?.length === n));
  writeFileSync(keybindings, JSON.stringify(rules(1)));
  await reached(1);
  // Saved as many editors save: a new file, renamed over the old one. Twice: the new file is watched too.
  for (const n of [2, 3]) {
    writeFileSync(`${keybindings}.tmp`, JSON.stringify(rules(n)));
    renameSync(`${keybindings}.tmp`, keybindings);
    await reached(n);
  }
  // Gone (T3's defaults), then back.
  rmSync(keybindings);
  await until(() => windows.every((win) => win.__t3plusBoot.keybindings === null));
  writeFileSync(keybindings, JSON.stringify(rules(4)));
  await reached(4);
  writeFileSync(keybindings, JSON.stringify(rules(5)));
  await reached(5);
  assert.equal(polled.mock.callCount(), 0, "no fs.watchFile");
});

test("hub: a newer t3+ found by the daily check reaches a page the same over the inspector and over the socket", async (t) => {
  // Its first check, 20 s after the hub starts, against a stand-in for GitHub.
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.mock.method(globalThis, "fetch", async () => Response.json({ tag_name: "v10.0.0", html_url: "https://github.com/x/t3plus/releases/tag/v10.0.0" }));
  const { home, windows } = twoPages(t, { release: { latest: "9.9.9", url: null, checkedAt: 0 } });
  t.mock.timers.tick(20_000);
  const release = { latest: "10.0.0", url: "https://github.com/x/t3plus/releases/tag/v10.0.0" };
  for (let i = 0; i < 50 && !windows.every((win) => win.__t3plusBoot.update.latest === "10.0.0"); i += 1) await new Promise((r) => setImmediate(r));
  for (const win of windows) {
    assert.deepEqual({ ...win.__t3plusBoot.update }, release);
    assert.deepEqual(JSON.parse(JSON.stringify(win.heard)), [release], "t3+ told");
  }
  assert.equal(JSON.parse(readFileSync(join(home, "state/t3plus-update.json"), "utf8")).latest, "10.0.0");
});

test("hub: a bot given a color asks for its project's icon in that color, the last of quick picks once, nothing for a color T3 lacks", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "t3plus-hub-"));
  for (const dir of ["feeds", "state", "extension", "t3/userdata"]) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, "extension/package.json"), '{"version":"9.9.9"}');
  writeFileSync(join(home, "state/t3plus-update.json"), JSON.stringify({ latest: "9.9.9", url: null, checkedAt: Date.now() }));
  const asked = [];
  const createFeeds = () => ({ config: { t3Home: join(home, "t3") }, dispose() {}, setProjectColor: async (id, color) => { asked.push([id, color]); return { projectId: "p", color }; } });
  const hub = createHub({ home, log: () => {}, pages: () => [], inUse: () => true, t3Version: () => "test", createFeeds });
  t.after(() => { hub.dispose(); rmSync(home, { recursive: true, force: true }); });
  const page = { id: 1, send() {} };
  const note = (data) => hub.onNote(page, "[t3plus]" + JSON.stringify({ what: "projectColor", ...data }));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  note({ key: "env:bot1", color: "red" });
  note({ key: "env:bot1", color: "green" });
  note({ key: "env:bot2", color: "status" });
  note({ key: "env:bot2", color: "#ff0000" });
  note({ key: 5, color: "blue" });
  assert.equal(asked.length, 0, "quick picks are batched");
  t.mock.timers.tick(75);
  await Promise.resolve();
  t.mock.timers.tick(900);
  assert.deepEqual(asked, [["bot1", "green"]]);
});

test("hub: a search of the Settled shelf is answered to the page that asked, with its id; a newer one waiting replaces the one before it", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "t3plus-hub-"));
  for (const dir of ["feeds", "state", "extension", "t3/userdata"]) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(join(home, "extension/package.json"), '{"version":"9.9.9"}');
  writeFileSync(join(home, "state/t3plus-update.json"), JSON.stringify({ latest: "9.9.9", url: null, checkedAt: Date.now() }));
  const searched = [];
  let release;
  const createFeeds = () => ({
    config: { t3Home: join(home, "t3") },
    dispose() {},
    searchSettled: async (query) => {
      searched.push(query);
      if (query === "first") await new Promise((r) => { release = r; });
      return { query, results: [{ key: "e:1", title: query }], more: false };
    },
  });
  const hub = createHub({ home, log: () => {}, pages: () => [], inUse: () => true, t3Version: () => "test", createFeeds });
  t.after(() => { hub.dispose(); rmSync(home, { recursive: true, force: true }); });
  const sent = [];
  const page = { id: 1, send: (m) => sent.push(m) };
  const note = (data) => hub.onNote(page, "[t3plus]" + JSON.stringify({ what: "searchSettled", ...data }));
  note({ id: 1, query: "first" });
  note({ id: 2, query: "second" });
  note({ id: 3, query: "third" });
  note({ id: "x", query: "bad id" });
  note({ id: 4, query: "x".repeat(201) });
  await until(() => typeof release === "function");
  release();
  await until(() => sent.length === 2);
  assert.deepEqual(searched, ["first", "third"]);
  assert.deepEqual(sent.map((m) => [m.kind, m.id, m.ok, m.results[0].title]), [["settledSearch", 1, true, "first"], ["settledSearch", 3, true, "third"]]);
});
