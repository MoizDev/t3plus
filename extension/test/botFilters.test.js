import assert from "node:assert/strict";
import { after, test } from "node:test";
import { parseBotFeedText } from "../src/botFeed.js";
import { STORAGE_KEYS, T3PLUS } from "../src/config.js";
import { createProfiles } from "../src/profiles.js";
import { createScopesStore } from "../src/settingsScopes.js";
import { createApp, createDom, createFakeChromeStorage, T3_APPEARANCE_HTML, virtualClock } from "./helpers.js";

// Settings → t3+ → Bots, filtered by profile and settled or not, as the app works each bot's out.
const windows = [];
after(() => windows.forEach((w) => w.close()));

const SETTINGS_HTML = `
  <div role="tree"><ul data-slot="sidebar-menu" id="nav">
    <li><button type="button" class="nav" data-settings-section="/settings/appearance" data-active="true" role="treeitem"><span>Appearance</span></button></li>
  </ul></div>
  ${T3_APPEARANCE_HTML}
  <div data-slot="sidebar-inner"><ul id="list"><li data-testid="sidebar-project-folder"><button type="button" data-sidebar-row="folder:p/a"><span class="truncate">A</span></button></li></ul><div data-slot="sidebar-footer"></div></div>`;

test("each bot's profile (its folder, else its project's from the feed) and whether it is settled (the feed); the loader is asked about the bots listed", async () => {
  const dom = createDom("/settings/appearance", SETTINGS_HTML);
  windows.push(dom.window);
  const clock = virtualClock(dom.window);
  const doc = dom.window.document;
  const told = [];
  dom.window.__t3plusTell = (what, data) => told.push([what, data]);
  const storage = createFakeChromeStorage();
  storage.area.data.set(STORAGE_KEYS.profiles, { active: "main", list: [{ id: "main", name: "Main" }, { id: "work", name: "Work" }], projects: { "p/a": "main", "p/b": "work" }, adopted: true });
  storage.area.data.set(STORAGE_KEYS.knownBots, {
    "env1:t1": { title: "Alpha", seenAt: 3, folderKey: "p/a" }, // seen in Main's folder
    "env1:t2": { title: "Beta", seenAt: 2 }, // never seen in a folder: the feed says p/b (Work)
    "env1:t3": { title: "Gamma", seenAt: 1, folderKey: "p/b" },
  });
  const feed = { version: 1, bots: { t1: { text: "a" }, t2: { text: "b", folders: ["github.com/x/y", "p/b"] }, t3: { text: "c", settled: true } } };
  let appRef = null;
  const profiles = createProfiles({ win: dom.window, doc, area: storage.area, changedEvent: storage.onChanged, onShown: (id) => appRef?.profileShown(id) });
  const { app } = createApp(dom, storage, { profiles, scopesStore: createScopesStore(storage.area, storage.onChanged), botFeed: { readCache: async () => null, load: async () => parseBotFeedText(JSON.stringify(feed)) } });
  appRef = app;
  await app.start();
  await clock.advance(0);
  app.watcher.flush();
  doc.querySelector("[data-t3plus-settings-nav]").click();
  app.watcher.flush();
  await clock.advance(2000); // the feed, read once the loader has been told
  app.watcher.flush();
  const asked = told.filter(([what]) => what === "bots").at(-1)?.[1].keys ?? [];
  assert.deepEqual(["env1:t1", "env1:t2", "env1:t3"].filter((k) => asked.includes(k)), ["env1:t1", "env1:t2", "env1:t3"], "the bots Settings lists are asked for");

  const panel = doc.getElementById(T3PLUS.panelId);
  const [profile, settled] = panel.querySelectorAll(".t3plus-bots-filter");
  const pick = (row, value) => row.querySelector(`.t3plus-bots-chip[data-value="${value}"]`).click();
  const names = () => [...panel.querySelectorAll(".t3plus-bot-pick:not([hidden])")].map((n) => ({ "env1:t1": "Alpha", "env1:t2": "Beta", "env1:t3": "Gamma" })[n.dataset.botKey]).sort();
  assert.deepEqual(names(), ["Alpha", "Beta", "Gamma"]);
  const checks = app.perf.checks;
  panel.querySelector('.t3plus-bot-pick[data-bot-key="env1:t2"]').click();
  await clock.advance(300);
  assert.equal(app.perf.checks, checks, "picking a bot leaves the rest of the page alone");
  pick(profile, "work");
  assert.deepEqual(names(), ["Beta", "Gamma"]);
  pick(profile, "main");
  assert.deepEqual(names(), ["Alpha"]);
  pick(profile, "*");
  pick(settled, "settled");
  assert.deepEqual(names(), ["Gamma"]);
  pick(settled, "active");
  assert.deepEqual(names(), ["Alpha", "Beta"]);

  // A color picked for a bot goes on its project's icon too (the loader makes the change);
  // "Project color" asks for nothing.
  panel.querySelector('.t3plus-bot-pick[data-bot-key="env1:t1"]').click();
  app.watcher.flush();
  const colors = () => panel.querySelector('.t3plus-bot-set[data-set="color"]');
  const swatch = (label) => [...colors().querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.title === label || b.textContent === label);
  swatch("Red").click();
  await clock.advance(0);
  swatch("Project color").click();
  await clock.advance(0);
  assert.deepEqual(told.filter(([what]) => what === "projectColor"), [["projectColor", { key: "env1:t1", color: "red" }]]);
  app.stop?.();
});
