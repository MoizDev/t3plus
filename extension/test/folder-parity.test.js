import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM, VirtualConsole } from "jsdom";
import { openAsar } from "../../inject/asar.mjs";
import { STORAGE_KEYS } from "../src/config.js";
import { sleep, until, world } from "./folder-world.mjs";

// The folder route (T3's custom frontend and t3+'s service) with t3+'s real build, next to the
// inspector route, the way in on older T3 builds (inject/main-loader.js in a stand-in for T3's
// main process): the same T3 page, the same ~/.t3plus, the same T3 home. What t3+ is handed and what
// it does with it must be the same. What t3+ does in the page on its own (profiles, the widgets,
// the Status view, the update notice) has its own tests; here it is what the loaders give it and
// pass on. service.test.js has the rest with a small stand-in for t3+: no feed for a hidden
// window, a T3 update (the frontend built again, T3 reloading into it) and a port taken.

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const CLIENT = "apps/server/dist/client";
const PROFILES_KEY = `t3plus-ext:${STORAGE_KEYS.profiles}`;

// T3's sidebar: Work's project (p/b), then Main's (p/a), Main open.
const folder = (k) => `<li data-testid="sidebar-project-folder"><button data-sidebar-row="folder:${k}" aria-expanded="true"><span class="truncate">${k}</span></button></li>`;
const thread = (k, parent, current = false) =>
  `<li data-thread-item="${k}"><div role="button" data-sidebar-row="${k}" data-sidebar-parent="${parent}" aria-label="${k}"${current ? ' aria-current="page"' : ""}><span dir="auto">${k}</span><span class="relative ml-auto min-w-8 shrink-0"><span>1d</span></span></div></li>`;
const SIDEBAR = `<div data-slot="sidebar-inner"><ul>${folder("p/b")}${thread("env:b1", "folder:p/b")}${folder("p/a")}${thread("env:a1", "folder:p/a", true)}${thread("env:a2", "folder:p/a")}</ul><div data-slot="sidebar-footer"></div></div>`;
const PROFILES = { active: "main", list: [{ id: "main", name: "Main" }, { id: "work", name: "Work" }], projects: { "p/a": "main", "p/b": "work" }, adopted: true };
const PROJECT_MENU = [{ id: "copy-path" }, { id: "project-settings" }, { id: "remove", destructive: true }];

const plain = (value) => JSON.parse(JSON.stringify(value));
const keybindings = (w) => join(w.t3Home, "userdata", "keybindings.json");
const profiles = (page) => JSON.parse(page.localStorage.getItem(PROFILES_KEY));
const rightClick = (page, row) => page.document.querySelector(`[data-sidebar-row="${row}"]`).dispatchEvent(new page.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
/** Whether t3+'s profiles hide Work's project (p/b) in the page. */
const hidden = (page) => page.document.querySelector('[data-sidebar-row="folder:p/b"]').closest("li").hasAttribute("data-t3plus-profile-off");
// A loader's health line in its log, without its time.
const healthLine = (lines) => lines.map((l) => l.replace(/^\S+ /, "")).find((l) => l.startsWith("health:"));

/** T3's sidebar mounted in the window's page, once T3's own script ran. */
async function mount(win) {
  assert.ok(await until(() => win.page.__t3Build), "T3's own script ran");
  win.page.document.getElementById("root").innerHTML = SIDEBAR;
}
/** A T3 window with the world's frontend, t3+'s data `stored` (its profiles, and more) and T3's sidebar. */
async function folderWindow(t3, stored = {}) {
  const win = t3.open();
  for (const [key, value] of Object.entries({ [STORAGE_KEYS.profiles]: PROFILES, ...stored })) win.page.localStorage.setItem(`t3plus-ext:${key}`, JSON.stringify(value));
  await mount(win);
  return win;
}
/** A world (`options`) with t3+'s real build, its service running (`serviceOptions`) and the frontend built. */
async function running(t, options = {}, serviceOptions = {}) {
  const w = await world(t, { real: true, ...options });
  const service = await w.startService(serviceOptions);
  await w.control("rebuild", { bundle: w.bundle });
  return { w, service };
}

/**
 * The inspector route on T3's own page (the bundle's, without t3+'s copy): main-loader.js run as
 * `on` runs it, in a stand-in for T3's main process whose window runs what it is given in a jsdom
 * page. T3's native menu is its IPC handler, which the loader wraps; `menus` notes each menu shown.
 */
function inspectorWindow(w) {
  const archive = openAsar(join(w.bundle, "Contents", "Resources", "app.asar"));
  const html = archive.read(`${CLIENT}/index.html`).toString("utf8");
  const asset = archive.list(`${CLIENT}/assets`).map((f) => archive.read(f.path).toString("utf8")).join("\n");
  archive.close();
  const origin = "https://app.t3.codes";
  const wc = new EventEmitter();
  const dom = new JSDOM(html.replace(/<script defer [^>]*><\/script>/, ""), { url: `${origin}/`, runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: new VirtualConsole() });
  const page = dom.window;
  // The page's notes, as console lines the loader hears.
  page.console.debug = (text) => wc.emit("console-message", { frame: wc.mainFrame }, 0, String(text));
  page.eval(asset);
  page.localStorage.setItem(PROFILES_KEY, JSON.stringify(PROFILES));
  page.document.getElementById("root").innerHTML = SIDEBAR;
  Object.assign(wc, {
    id: 1,
    mainFrame: { processId: 1, routingId: 1 },
    isDestroyed: () => false,
    getType: () => "window",
    getURL: () => `${origin}/`,
    reload() {},
    insertCSS: async () => "css",
    removeInsertedCSS: async () => {},
    executeJavaScript: async (code) => page.eval(code),
  });
  const menus = [];
  const handlers = new Map([["desktop:context-menu", async (_event, { items }) => { menus.push(items.map((i) => i.id + (i.separatorBefore ? "|" : ""))); return page.__pick ?? null; }]]);
  const app = new EventEmitter();
  app.getVersion = () => /<string>([^<]*)<\/string>/.exec(readFileSync(join(w.bundle, "Contents", "Info.plist"), "utf8"))[1];
  const electron = {
    app,
    webContents: { getAllWebContents: () => [wc] },
    BrowserWindow: { fromWebContents: () => ({ isVisible: () => true, isMinimized: () => false }) },
    ipcMain: { _invokeHandlers: handlers, handle: (channel, fn) => handlers.set(channel, fn), removeHandler: (channel) => handlers.delete(channel) },
  };
  const source = readFileSync(join(ROOT, "inject", "main-loader.js"), "utf8").replace("__APP_ORIGIN__", JSON.stringify(origin));
  // The loader takes its modules from ~/.t3plus/inject: this checkout's.
  const require = (name) => (name === "electron" ? electron : name === "os" ? { ...os, homedir: () => w.home } : /\/inject\/(hub|feeds)\.js$/.test(name) ? nodeRequire(join(ROOT, "inject", name.split("/").pop())) : nodeRequire(name));
  require.resolve = (name) => name;
  require.cache = {};
  globalThis.require = require;
  let loaded;
  try { loaded = new Function(`return (${source}\n);`)(); } finally { delete globalThis.require; }
  return {
    page,
    menus,
    loaded,
    loader: () => globalThis.__t3plus,
    /** T3's menu for a project folder, as its page asks for it over IPC. */
    showMenu: (items) => handlers.get("desktop:context-menu")({ sender: wc }, { items, position: { x: 1, y: 1 } }),
    close() {
      try { globalThis.__t3plus?.dispose(); } catch {}
      page.__t3plusApp?.stop();
      page.close();
    },
  };
}

test("parity: through either loader t3+ gets the same boot object, draws the same page, reports its health and gets the same folder menu", async (t) => {
  const { w } = await running(t, { envDelay: 600 });
  writeFileSync(keybindings(w), `// T3's own comments\n[{ "key": "mod+shift+]", "command": "thread.next" },]`);
  mkdirSync(w.file("feeds"));
  writeFileSync(w.file("feeds/t3plus-home.json"), '{"generatedAt":"2026-12-08T00:00:00.000Z"}');
  const win = await folderWindow(w.t3());
  const page = win.page;
  const inspector = inspectorWindow(w);
  t.after(inspector.close);
  const ref = inspector.page;
  assert.equal(await inspector.loaded, "1:injected");
  assert.ok(await until(() => page.__t3plusInjected === true && page.__t3plusApp), "t3+ runs in the folder route's page");

  // T3's server answered late: both loaded t3+ without the environment, which came after.
  for (const p of [page, ref]) assert.equal(p.__t3plusBoot.environment, null);
  assert.ok(await until(() => page.__t3plusBoot.environment && ref.__t3plusBoot.environment), "the environment came to both");
  // The page's feeds are kept on it (window.__t3plusFeeds): the bot feed it asked for meanwhile lands there too.
  const boot = (p) => { const { feeds: { bots, ...feeds }, ...rest } = plain(p.__t3plusBoot); return { ...rest, feeds }; };
  assert.deepEqual(boot(page), boot(ref));
  const svg = (file) => `data:image/svg+xml;base64,${readFileSync(w.file(`dist/${file}`)).toString("base64")}`;
  assert.deepEqual(boot(page), {
    version: "9.9.9",
    t3Version: "0.1.16-nightly.20261208.5927",
    sampleUrl: svg("sample-spectrum.svg"),
    sampleLightUrl: svg("sample-spectrum-light.svg"),
    feeds: { home: '{"generatedAt":"2026-12-08T00:00:00.000Z"}', threads: null, progress: '{"version":1,"tasks":[]}' },
    environment: { id: "env-test", label: "Test Mac", machine: "arm64" },
    update: { latest: "9.9.9", url: null },
    keybindings: [{ key: "mod+shift+]", command: "thread.next" }],
  });
  assert.equal(page.chrome.runtime.getManifest().version, "9.9.9");

  // Its health, from each page to its loader's log.
  const serviceLog = () => readFileSync(w.file("state/service.log"), "utf8").split("\n");
  assert.ok(await until(() => healthLine(serviceLog()) && healthLine(inspector.loader().log)), "both heard t3+'s health");
  assert.equal(healthLine(serviceLog()), healthLine(inspector.loader().log));
  assert.equal(healthLine(serviceLog()), "health: all features found (T3 0.1.16-nightly.20261208.5927)");
  assert.deepEqual(page.__debug.filter((l) => l.startsWith("[t3plus]")), [], "the folder route's notes go over its socket, not the console");

  // The same page: t3+'s marks on T3's root element and everything it drew in the body.
  const drawn = (p) => [[...p.document.documentElement.attributes].map((a) => `${a.name}=${a.value}`), p.document.body.innerHTML];
  assert.ok(await until(() => hidden(page) && hidden(ref) && JSON.stringify(drawn(page)) === JSON.stringify(drawn(ref))), "the same page, Work's project hidden in Main");

  // A project folder's menu: Move to profile before T3's destructive items, and the pick moves it.
  for (const p of [page, ref]) {
    rightClick(p, "folder:p/b");
    p.__pick = "t3plus:move:main";
  }
  assert.equal(await page.__t3Menu(PROJECT_MENU, { x: 1, y: 1 }, "mouse"), "t3plus:move:main");
  assert.equal(await inspector.showMenu(PROJECT_MENU), "t3plus:move:main");
  assert.deepEqual(plain(page.__menus), inspector.menus);
  assert.deepEqual(inspector.menus, [["copy-path", "project-settings", "t3plus:move:menu|", "remove|"]]);
  assert.ok(await until(() => profiles(page).projects["p/b"] === "main" && profiles(ref).projects["p/b"] === "main"), "moved to Main by either");
  assert.ok(await until(() => !hidden(page) && !hidden(ref) && JSON.stringify(drawn(page)) === JSON.stringify(drawn(ref))), "the same page after the move, the project shown");

  // T3's keybindings changed while it runs: both pages get the new rules.
  const rules = [{ key: "mod+shift+k", command: "thread.next" }, { key: "mod+1", command: "thread.jump.1", when: "!terminalFocus" }];
  writeFileSync(keybindings(w), JSON.stringify(rules));
  assert.ok(await until(() => page.__t3plusBoot.keybindings.length === 2 && ref.__t3plusBoot.keybindings.length === 2), "the new rules reached both");
  assert.deepEqual(plain(page.__t3plusBoot.keybindings), rules);
  assert.deepEqual(plain(ref.__t3plusBoot.keybindings), rules);
});

test("parity: on a newer T3, t3+'s profiles take a thread key before T3's own window listener; two windows keep each other in step", async (t) => {
  const { w } = await running(t);
  const t3 = w.t3();
  const win = await folderWindow(t3);
  const page = win.page;
  assert.ok(await until(() => typeof page.__t3plusKeydown === "function"), "t3+'s profiles took the keys first");
  const opened = [];
  page.document.addEventListener("click", (e) => { const row = e.target.closest?.("[data-thread-item] [data-sidebar-row]"); if (row) opened.push(row.dataset.sidebarRow); });
  // Ctrl+Shift+]: the next thread in Main (not Work's), and T3's own step skips the key.
  page.__order.length = 0;
  const next = new page.KeyboardEvent("keydown", { code: "BracketRight", key: "}", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
  page.document.body.dispatchEvent(next);
  assert.deepEqual([next.defaultPrevented, opened, [...page.__order]], [true, ["env:a2"], ["t3 skipped"]]);

  // A second window: a change in one reaches t3+ in the other.
  const second = await folderWindow(t3);
  assert.ok(await until(() => second.page.__t3plusApp && hidden(second.page)), "Work's project hidden in the second window too");
  await page.chrome.storage.local.set({ [STORAGE_KEYS.profiles]: { ...PROFILES, projects: { "p/a": "main", "p/b": "main" } } });
  assert.ok(await until(() => !hidden(second.page)), "moved there too");
  assert.deepEqual(w.json("state/service-status.json").pages.map((p) => [p.id, p.injected]), [[1, true], [2, true]]);
});

test("parity: the feeds t3+ asks for while its window is shown are published and handed to it", async (t) => {
  const { w } = await running(t);
  const win = await folderWindow(w.t3(), { [STORAGE_KEYS.sidebarView]: { view: "status" } });
  const page = win.page;
  // Nothing is published before: t3+'s asks (the bot feed for its open thread, the Status
  // view's threads) go over the socket, and what the service publishes for them comes back.
  const feed = (kind) => { try { return JSON.parse(page.__t3plusFeeds[kind]); } catch { return null; } };
  assert.ok(await until(() => feed("threads") && feed("bots"), 8000), "both feeds handed in");
  assert.deepEqual(feed("threads").threads.map((th) => [th.id, th.title, th.status]), [["t1", "One", "idle"]]);
  assert.equal(feed("bots").environmentId, "env-test");
  assert.equal(readFileSync(w.file("feeds/t3plus-threads.json"), "utf8"), page.__t3plusFeeds.threads);
  // What t3+ draws from them has tests of its own (statusView.test.js, b4-app-status.test.js, bots.test.js).
  assert.ok(page.document.querySelector(".t3plus-status-view"), "the Status view is on");
});

// The daily update check a second after a page connects (not 20 s), against a stand-in for GitHub.
const NEWER_RELEASE = `
const setTimeoutFirst = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => setTimeoutFirst(fn, ms === 20_000 ? 1000 : ms, ...args);
const fetchFirst = globalThis.fetch;
globalThis.fetch = (url, options) => String(url).startsWith("https://api.github.com/")
  ? Promise.resolve(Response.json({ tag_name: "v10.0.0", html_url: "https://github.com/x/t3plus/releases/tag/v10.0.0" }))
  : fetchFirst(url, options);
`;
test("parity: a newer t3+ found by the daily check is handed to the page, and t3+ says so", async (t) => {
  const { w } = await running(t, {}, { preload: NEWER_RELEASE });
  writeFileSync(w.file("state/t3plus-update.json"), JSON.stringify({ latest: "9.9.9", url: null, checkedAt: 0 }));
  const page = (await folderWindow(w.t3())).page;
  assert.ok(await until(() => page.__t3plusApp), "t3+ runs");
  assert.deepEqual(plain(page.__t3plusBoot.update), { latest: "9.9.9", url: null }, "loaded before the check");
  const release = { latest: "10.0.0", url: "https://github.com/x/t3plus/releases/tag/v10.0.0" };
  assert.ok(await until(() => page.__t3plusBoot.update?.latest === "10.0.0", 5000), "handed over after the check");
  assert.deepEqual(plain(page.__t3plusBoot.update), release);
  assert.ok(await until(() => page.document.querySelector(".t3plus-update-toast")?.textContent.includes("10.0.0")), "t3+ shows it");
  assert.deepEqual({ ...w.json("state/t3plus-update.json"), checkedAt: 1 }, { ...release, checkedAt: 1 });
});

test("parity: off (then a reload, as before), on in place, a reload and a restart of the service, with t3+'s real build", async (t) => {
  const { w, service } = await running(t);
  const win = await folderWindow(w.t3());
  let page = win.page;
  assert.ok(await until(() => hidden(page)), "t3+ runs");
  const marks = (p) => [...p.document.querySelectorAll("#t3plus-css, [data-t3plus-owned]"), ...[...p.document.documentElement.attributes].filter((a) => a.name.startsWith("data-t3plus"))].length;
  const step = (p) => {
    p.__order.length = 0;
    p.document.body.dispatchEvent(new p.KeyboardEvent("keydown", { code: "BracketRight", key: "}", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    return [...p.__order];
  };
  assert.ok(marks(page) > 1);

  // Off: t3+ stopped and out of the page, then the page reloads, as main-loader.js does. The
  // new page has nothing of t3+ and T3's keys are its own.
  const before = page;
  assert.deepEqual(await w.control("off"), { results: ["1:removed"] });
  assert.ok(await until(() => win.reloads === 1), "the page reloaded");
  assert.deepEqual([before.__t3plusInjected, before.__t3plusApp, before.__t3plusKeydown], [false, null, null]);
  page = win.page;
  await mount(win);
  assert.ok(await until(() => w.json("state/service-status.json").pages.some((p) => p.id === 2)), "the new page connected");
  await sleep(300);
  assert.deepEqual([marks(page), hidden(page), page.__t3plusApp, page.__t3plusKeydown, step(page), win.reloads], [0, false, undefined, undefined, ["t3"], 1]);
  // On: back in that document, no reload.
  assert.deepEqual(await w.control("on"), { rebuilt: false, results: ["2:injected"] });
  assert.ok(await until(() => hidden(page) && typeof page.__t3plusKeydown === "function"), "back");
  assert.deepEqual([page.document.querySelectorAll("#t3plus-css").length, step(page), win.reloads], [1, ["t3 skipped"], 1]);

  // T3 reloads its page: t3+ comes back by itself.
  win.reload();
  page = win.page;
  await mount(win);
  assert.ok(await until(() => hidden(page) && typeof page.__t3plusKeydown === "function"), "back after the reload");
  assert.deepEqual(step(page), ["t3 skipped"]);
  assert.deepEqual(w.json("state/service-status.json").pages, [{ id: 3, visible: true, injected: true }]);

  // The service ends (an update, a crash) and starts again: t3+ is replaced in place.
  const app = page.__t3plusApp;
  await service.stop();
  await w.startService();
  assert.ok(await until(() => page.__t3plusApp && page.__t3plusApp !== app && hidden(page), 8000), "a new copy in the same page");
  assert.deepEqual([page.document.querySelectorAll("#t3plus-css").length, step(page), win.reloads], [1, ["t3 skipped"], 2]);
});
