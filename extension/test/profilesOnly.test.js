import assert from "node:assert/strict";
import { test } from "node:test";
import { STORAGE_KEYS, T3PLUS } from "../src/config.js";
import { defaultSettings, inUse, normalizeSettings } from "../src/settings.js";
import { UNSCOPED_PATHS } from "../src/settingsScopes.js";
import { createViewStore } from "../src/statusView.js";
import { createApp, createDom, createFakeChromeStorage, settle, sidebarHtml, T3_APPEARANCE_HTML, threadRowHtml } from "./helpers.js";

test("Profiles only: everything but profiles is off as drawn, the choices themselves untouched; the same everywhere", () => {
  const settings = normalizeSettings({ chat: { bubble: "#112233" }, sidebar: { profiles: false } });
  assert.equal(settings.general.profilesOnly, false, "off by default");
  assert.equal(inUse(settings), settings, "off: the settings as they are");
  const on = { ...settings, general: { profilesOnly: true } };
  const drawn = inUse(on);
  assert.deepEqual(
    [drawn.composerGradient.enabled, drawn.glass.enabled, drawn.sidebar.bots, drawn.home.widgets, drawn.chat.bubble, drawn.sidebar.profiles, drawn.sidebar.settledSearch],
    [false, false, false, false, "theme", true, false],
  );
  assert.deepEqual(on.composerGradient, settings.composerGradient, "the choices are kept");
  assert.equal(on.chat.bubble, "#112233");
  assert.ok(UNSCOPED_PATHS.includes("general.profilesOnly"), "not one profile's or one machine's");
  assert.equal(normalizeSettings({ general: { profilesOnly: "yes" } }).general.profilesOnly, false);
  assert.equal(defaultSettings().general.profilesOnly, false);
  assert.equal(defaultSettings().sidebar.settledSearch, true, "the settled search is on by default");
});

test("Profiles only in the app: no glass or bot faces; Settings shows them off and held; turned off, all of it is back", async () => {
  const storage = createFakeChromeStorage();
  const dom = createDom("/env1/bot1", sidebarHtml({ currentKey: "env1:bot1" }));
  const doc = dom.window.document;
  const root = doc.documentElement;
  const { app } = createApp(dom, storage);
  await app.start();
  app.watcher.flush();
  const faces = () => doc.querySelectorAll(`[${T3PLUS.botAttr}]`).length;
  const toggle = () => doc.querySelector(".t3plus-status-toggle");
  const before = { glass: root.hasAttribute(T3PLUS.glassAttr), faces: faces(), toggle: Boolean(toggle()) };
  assert.deepEqual(before, { glass: true, faces: before.faces, toggle: before.toggle });
  assert.ok(before.faces > 0, "bots have faces");
  assert.ok(root.hasAttribute(T3PLUS.fastAttr));

  const turn = async (on) => {
    await app.actions.setProfilesOnly(on);
    await settle();
    app.watcher.flush();
  };
  await turn(true);
  assert.equal(root.hasAttribute(T3PLUS.fastAttr), false, "T3 controls its own transitions");
  assert.equal(root.hasAttribute(T3PLUS.glassAttr), false, "no glass");
  assert.equal(faces(), 0, "no bot faces");
  const stored = storage.area.data.get(STORAGE_KEYS.settings);
  assert.equal(stored.general.profilesOnly, true);
  assert.deepEqual([stored.glass.enabled, stored.sidebar.bots, stored.composerGradient.enabled, stored.home.widgets, stored.sidebar.profiles], [true, true, true, true, true], "the choices kept, profiles on");

  // Settings (another window): the switches it holds show off and can't be used.
  const settingsDom = createDom("/settings/appearance", T3_APPEARANCE_HTML);
  await createApp(settingsDom, storage).app.start();
  const sdoc = settingsDom.window.document;
  const sw = (label) => sdoc.querySelector(`.t3plus-switch[aria-label="${label}"]`);
  assert.equal(sw("Profiles only").getAttribute("aria-checked"), "true");
  for (const label of ["Background", "Glass composer", "Bot rows", "Usage widgets"]) {
    assert.equal(sw(label).getAttribute("aria-checked"), "false", `${label}: off`);
    assert.equal(sw(label).disabled, true, `${label}: held`);
  }
  assert.equal(sw("Profiles").getAttribute("aria-checked"), "true", "profiles stay on");
  assert.equal(sw("Profiles").disabled, true);

  await turn(false);
  assert.equal(root.hasAttribute(T3PLUS.glassAttr), true, "glass back");
  assert.equal(faces(), before.faces, "faces back");
});

test("Profiles only and the Status view: the view and its button go, T3's list shows; turned off, the view picked is back", async () => {
  const API = "folder:github.com/acme/api";
  const dom = createDom("/env1/zz", `<div data-slot="sidebar-inner">
    <div data-slot="sidebar-content"><ul id="t3-list">
      <li data-testid="sidebar-project-folder"><button type="button" data-sidebar-row="${API}"><span class="truncate">API</span></button></li>
      ${threadRowHtml({ key: "env1:a2", title: "Metrics", parent: API, status: "Working" })}
    </ul></div>
    <div data-slot="sidebar-footer"></div>
  </div>`);
  const doc = dom.window.document;
  const storage = createFakeChromeStorage();
  storage.area.data.set(STORAGE_KEYS.sidebarView, { view: "status" });
  const { app } = createApp(dom, storage, { viewStore: createViewStore(storage.area, storage.onChanged), threadsFeed: { load: async () => null } });
  await app.start();
  await settle();
  app.watcher.flush();
  const shown = () => ({ view: Boolean(doc.querySelector(".t3plus-status-view")), button: Boolean(doc.querySelector(".t3plus-status-toggle")), listHidden: doc.getElementById("t3-list").hasAttribute("data-t3plus-status-hidden") });
  assert.deepEqual(shown(), { view: true, button: true, listHidden: true });
  await app.actions.setProfilesOnly(true);
  await settle();
  app.watcher.flush();
  assert.deepEqual(shown(), { view: false, button: false, listHidden: false });
  assert.equal(storage.area.data.get(STORAGE_KEYS.sidebarView).view, "status", "the view picked is kept");
  await app.actions.setProfilesOnly(false);
  await settle();
  app.watcher.flush();
  assert.deepEqual(shown(), { view: true, button: true, listHidden: true });
});
