import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { openAsar } from "../../inject/asar.mjs";
import { customFrontendSupported } from "../../inject/app.mjs";
import { buildFrontend, bundledClientInfo, frontendState, refreshBoot } from "../../inject/frontend.mjs";
import { writeAsar } from "./folder-world.mjs";

const { bootScript, HOOKS_SOURCE } = createRequire(import.meta.url)("../../inject/page-hooks.js");

// inject/frontend.mjs copies T3's bundled page out of its app.asar (read by inject/asar.mjs)
// into <home>/frontend, with t3+'s boot stub first in index.html's head. Here against small
// archives written the way Electron writes them, and the real app when T3PLUS_TEST_APP names one.

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const TEMPLATE = "(() => { const service = __T3PLUS_SERVICE__; /*__T3PLUS_HOOKS__*/ })();";
const HOOKS = "const PROJECT_MENU_WRAPPER = (realShow) => realShow;";
const SERVICE = { port: 4321, token: "ab".repeat(32) };
const CALL = "window.desktopBridge.showContextMenu(";
const OWN = "window.__t3plusShowContextMenu(";
const CLIENT = "apps/server/dist/client";
const INDEX = '<!doctype html>\n<html lang="en">\n  <head data-x="1"><script>window.t3First = 1;</script><script type="module" src="/assets/index.js"></script></head>\n  <body><div id="root"></div></body>\n</html>\n';
const MENU_JS = `const show = (e,t,n) => window.desktopBridge?${CALL}e,t,n):null;\n`;

/** A T3 app bundle in a fresh folder, with its bundled page `client` (paths in the client folder). */
function world(t, { client = {}, version = "0.1.16-nightly.1", preload = "contextBridge.exposeInMainWorld('desktopBridge', { isCustomFrontend: () => true })" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "t3plus-frontend-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bundle = join(root, "T3 Code (Nightly).app");
  const home = join(root, "t3plus");
  const t3Home = join(root, "t3");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(bundle, "Contents"), { recursive: true });
  writeFileSync(join(bundle, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>${version}</string>\n</dict></plist>\n`);
  const files = { "apps/desktop/dist-electron/preload.cjs": preload };
  for (const [path, value] of Object.entries({ "index.html": INDEX, ...client })) files[`${CLIENT}/${path}`] = value;
  const asar = join(bundle, "Contents", "Resources", "app.asar");
  writeAsar(asar, files);
  return { root, bundle, home, t3Home, asar, build: (o = {}) => buildFrontend({ bundle, home, service: SERVICE, bootTemplate: TEMPLATE, hooks: HOOKS, ...o }) };
}
const CLIENT_FILES = {
  "assets/index.js": "import './menu.js';\n",
  "assets/menu.js": MENU_JS,
  "assets/deep/pdf/worker.mjs": "export const pdf = 1;\n",
  "assets/font.woff2": { unpacked: "\u0000font bytesÿ" },
  "favicon.ico": "\u0001\u0002",
};
/** An app.asar from a header tree as it is (any names, any sizes) and the bytes after it. */
function rawAsar(header, data) {
  const json = Buffer.from(JSON.stringify(header));
  const padded = Math.ceil(json.length / 4) * 4;
  const pickle = Buffer.alloc(8 + padded);
  pickle.writeUInt32LE(4 + padded, 0);
  pickle.writeUInt32LE(json.length, 4);
  json.copy(pickle, 8);
  const head = Buffer.alloc(8);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(pickle.length, 4);
  return Buffer.concat([head, pickle, data]);
}
const listAll = (dir, at = "") => readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listAll(dir, join(at, e.name)) : [join(at, e.name)])).sort();

test("asar: the header's tree, packed files by offset, unpacked ones from app.asar.unpacked", (t) => {
  const root = mkdtempSync(join(tmpdir(), "t3plus-asar-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "app.asar");
  // A header whose JSON needs padding, an empty file, and a link (left out of listings).
  writeAsar(file, { "a/b/one.txt": "one", "a/empty": "", "a/two.bin": "two\u0000", "a/c/big.glb": { unpacked: "unpacked bytes" }, "a/lnk": { link: "a/b/one.txt" }, "top.json": '{"x":1}' });
  const archive = openAsar(file);
  t.after(() => archive.close());
  assert.deepEqual(archive.list("a").map((f) => [f.path, f.size, f.unpacked]), [["a/b/one.txt", 3, false], ["a/empty", 0, false], ["a/two.bin", 4, false], ["a/c/big.glb", 14, true]]);
  assert.deepEqual(archive.list("a/b").map((f) => f.path), ["a/b/one.txt"]);
  assert.equal(archive.list("").length, 5);
  assert.deepEqual(archive.list("nothing"), []);
  assert.equal(archive.read("a/b/one.txt").toString(), "one");
  assert.equal(archive.read("a/empty").length, 0);
  assert.equal(archive.read("a/two.bin").toString(), "two\u0000");
  assert.equal(archive.read("a/c/big.glb").toString(), "unpacked bytes");
  assert.equal(archive.read("top.json").toString(), '{"x":1}');
  assert.equal(archive.read("a/missing"), null);
  assert.equal(archive.read("a/b"), null, "a folder is not a file");
  assert.equal(archive.read("a/lnk"), null);
  assert.equal(archive.entry("a/c").files["big.glb"].unpacked, true);
  writeFileSync(join(root, "plain.txt"), "not an archive at all");
  assert.throws(() => openAsar(join(root, "plain.txt")), /not an asar archive/);
});

test("asar: an archive cut short is refused, a file past its end throws, and names that would lead out of a folder are left out", (t) => {
  const root = mkdtempSync(join(tmpdir(), "t3plus-asar-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "app.asar");
  writeAsar(file, { "a/one.txt": "one" });
  truncateSync(file, 20);
  // Refused, and its file closed each time (none left open).
  for (let i = 0; i < 300; i += 1) assert.throws(() => openAsar(file), /not an asar archive: .*ends early/);
  // A header that says a file is longer than the archive.
  writeAsar(file, { "a/one.txt": "one" });
  const bytes = readFileSync(file);
  const size = bytes.readUInt32LE(12);
  const header = JSON.parse(bytes.toString("utf8", 16, 16 + size));
  header.files.a.files["one.txt"].size = 1e6;
  writeFileSync(file, rawAsar(header, Buffer.from("one")));
  const archive = openAsar(file);
  assert.throws(() => archive.read("a/one.txt"), /ends early/);
  archive.close();
  // "..", "." and names with a slash in them: not listed, not read.
  const evil = { files: { a: { files: { "..": { files: { "..": { files: { "ESCAPED.js": { size: 1, offset: "0" } } } } }, "x/../../y.js": { size: 1, offset: "0" }, ".": { files: { "z.js": { size: 1, offset: "0" } } }, "ok.js": { size: 1, offset: "0" } } } } };
  writeFileSync(file, rawAsar(evil, Buffer.from("x")));
  const listed = openAsar(file);
  t.after(() => listed.close());
  assert.deepEqual(listed.list("a").map((f) => f.path), ["a/ok.js"]);
  assert.equal(listed.read("a/../../ESCAPED.js"), null);
});

test("builder: an archive whose page leads out of its folder, or runs past its end, builds nothing and leaves nothing behind", (t) => {
  const w = world(t, { client: CLIENT_FILES });
  w.build();
  const before = statSync(join(w.home, "frontend")).ino;
  const client = { "index.html": { size: INDEX.length, offset: "0" }, "..": { files: { "..": { files: { "ESCAPED.js": { size: 1, offset: String(INDEX.length) } } } } } };
  const tree = (files) => {
    const root = { files: {} };
    let node = root;
    for (const name of CLIENT.split("/")) node = node.files[name] = { files: {} };
    node.files = files;
    return root;
  };
  writeFileSync(w.asar, rawAsar(tree(client), Buffer.from(`${INDEX}x`)));
  utimesSync(w.asar, new Date(), new Date(Date.now() + 5000));
  assert.equal(w.build().swapped, true, "built without the entries that lead out");
  assert.equal(existsSync(join(w.home, "..", "ESCAPED.js")), false);
  assert.equal(existsSync(join(w.root, "ESCAPED.js")), false);
  assert.notEqual(statSync(join(w.home, "frontend")).ino, before);
  // A file that runs past the archive's end: the build fails, the last one stays, nothing half-built.
  const built = statSync(join(w.home, "frontend")).ino;
  writeFileSync(w.asar, rawAsar(tree({ "index.html": { size: 1e6, offset: "0" } }), Buffer.from(INDEX)));
  assert.throws(() => w.build(), /ends early/);
  assert.equal(statSync(join(w.home, "frontend")).ino, built);
  assert.deepEqual(readdirSync(w.home), ["frontend"]);
});

test("builder: every file of the bundled page, the boot stub first in head, the one menu call rewritten, a stamp", (t) => {
  const w = world(t, { client: CLIENT_FILES });
  const { swapped, stamp } = w.build();
  assert.equal(swapped, true);
  const dir = join(w.home, "frontend");
  assert.deepEqual(listAll(dir), ["assets/deep/pdf/worker.mjs", "assets/font.woff2", "assets/index.js", "assets/menu.js", "favicon.ico", "index.html", "t3plus-frontend.json"]);
  assert.equal(readFileSync(join(dir, "assets/index.js"), "utf8"), CLIENT_FILES["assets/index.js"]);
  assert.equal(readFileSync(join(dir, "assets/deep/pdf/worker.mjs"), "utf8"), CLIENT_FILES["assets/deep/pdf/worker.mjs"]);
  assert.deepEqual(readFileSync(join(dir, "assets/font.woff2")), Buffer.from(CLIENT_FILES["assets/font.woff2"].unpacked));
  assert.deepEqual(readFileSync(join(dir, "favicon.ico")), Buffer.from(CLIENT_FILES["favicon.ico"]));
  assert.equal(readFileSync(join(dir, "assets/menu.js"), "utf8"), MENU_JS.replace(CALL, OWN));

  const boot = bootScript(SERVICE, { template: TEMPLATE, hooks: HOOKS });
  assert.equal(boot, `(() => { const service = ${JSON.stringify(SERVICE)}; ${HOOKS} })();`);
  const html = readFileSync(join(dir, "index.html"), "utf8");
  assert.equal(html, INDEX.replace('<head data-x="1">', `<head data-x="1"><script id="t3plus-boot">${boot}</script>`));

  assert.deepEqual(JSON.parse(readFileSync(join(dir, "t3plus-frontend.json"), "utf8")), stamp);
  assert.deepEqual(stamp, {
    t3Version: "0.1.16-nightly.1",
    bundlePath: realpathSync(w.bundle),
    asarMtimeMs: statSync(w.asar).mtimeMs,
    asarSize: statSync(w.asar).size,
    menu: "rewritten",
    builtBy: VERSION,
    bootHash: createHash("sha256").update(boot).digest("hex"),
  });
  assert.deepEqual(readdirSync(w.home), ["frontend"], "no frontend.next or frontend.old left");
  // index.html holds the service's token: it and its folder are this user's only.
  assert.deepEqual([statSync(dir).mode & 0o777, statSync(join(dir, "index.html")).mode & 0o777], [0o700, 0o600]);
});

test("builder: with no menu call, or two, T3's page is left as it is and the stamp says unrewritten", (t) => {
  for (const [name, client] of [
    ["none", { "assets/index.js": "const a = 1;\n" }],
    ["two in one file", { "assets/menu.js": MENU_JS + MENU_JS }],
    ["one in each of two files", { "assets/menu.js": MENU_JS, "assets/other.js": MENU_JS }],
  ]) {
    const w = world(t, { client });
    const { stamp } = w.build();
    assert.equal(stamp.menu, "unrewritten", name);
    for (const [path, text] of Object.entries(client)) assert.equal(readFileSync(join(w.home, "frontend", path), "utf8"), text, name);
  }
  // Only scripts are rewritten: the call in another file is not T3's menu.
  const w = world(t, { client: { "assets/notes.txt": MENU_JS, "assets/menu.js": MENU_JS } });
  assert.equal(w.build().stamp.menu, "rewritten");
  assert.equal(readFileSync(join(w.home, "frontend/assets/notes.txt"), "utf8"), MENU_JS);
});

test("builder: \"</script\" in the boot stub cannot end its element early; \"$\" in the sources stays", (t) => {
  const w = world(t);
  const hooks = 'const s = "</script>"; const d = "$&$1$$";';
  w.build({ hooks });
  const html = readFileSync(join(w.home, "frontend/index.html"), "utf8");
  assert.ok(html.includes('const s = "<\\/script>"; const d = "$&$1$$";'));
  assert.equal(html.match(/<\/script>/g).length, 3, "the boot's own end and T3's two");
  assert.throws(() => bootScript(SERVICE, { template: "no placeholders", hooks }), /placeholders/);
});

test("builder: the same build again changes nothing; a new port, t3+ files or app swap it in whole", (t) => {
  const w = world(t, { client: CLIENT_FILES });
  w.build();
  const dir = join(w.home, "frontend");
  const before = statSync(dir).ino;
  const indexAt = statSync(join(dir, "index.html")).mtimeMs;
  assert.equal(w.build().swapped, false);
  assert.equal(statSync(dir).ino, before);
  assert.equal(statSync(join(dir, "index.html")).mtimeMs, indexAt);

  // A file only the old build had goes with it: the folder is replaced, not written into.
  writeFileSync(join(dir, "stale.js"), "old");
  const moved = w.build({ service: { ...SERVICE, port: 4322 } });
  assert.equal(moved.swapped, true);
  assert.notEqual(statSync(dir).ino, before);
  assert.equal(existsSync(join(dir, "stale.js")), false);
  assert.ok(readFileSync(join(dir, "index.html"), "utf8").includes('"port":4322'));
  assert.deepEqual(readdirSync(w.home), ["frontend"]);

  assert.equal(w.build({ service: { ...SERVICE, port: 4322 }, hooks: `${HOOKS} // new` }).swapped, true, "new boot stub");
  utimesSync(w.asar, new Date(), new Date(Date.now() + 5000));
  const updated = w.build({ service: { ...SERVICE, port: 4322 }, hooks: `${HOOKS} // new` });
  assert.equal(updated.swapped, true, "T3 updated");
  assert.equal(updated.stamp.asarMtimeMs, statSync(w.asar).mtimeMs);
  // A folder that lost its index.html is no build: built anew.
  rmSync(join(dir, "index.html"));
  assert.equal(w.build({ service: { ...SERVICE, port: 4322 }, hooks: `${HOOKS} // new` }).swapped, true);
});

test("builder: the same app by another path (a link, a copy) builds nothing new; the stamp names its real path", (t) => {
  const w = world(t, { client: CLIENT_FILES });
  const dir = join(w.home, "frontend");
  const built = new Date("2026-12-08T12:00:00Z");
  utimesSync(w.asar, built, built);
  // Set up through ~/Applications' link to the app, as setup finds it.
  const link = join(w.root, "Applications", "T3 Code (Nightly).app");
  mkdirSync(dirname(link));
  symlinkSync(w.bundle, link);
  const first = w.build({ bundle: link });
  assert.equal(first.stamp.bundlePath, realpathSync(w.bundle));
  const before = statSync(dir).ino;
  // T3 launched: its process names the real path.
  assert.equal(w.build().swapped, false);
  // A copy of the same app elsewhere (times kept, as Finder and cp -p keep them).
  const copy = join(w.root, "copy", "T3 Code (Nightly).app");
  cpSync(w.bundle, copy, { recursive: true });
  utimesSync(join(copy, "Contents", "Resources", "app.asar"), built, built);
  assert.equal(w.build({ bundle: copy }).swapped, false);
  assert.equal(frontendState({ bundle: copy, home: w.home, service: SERVICE, t3Home: w.t3Home, bootTemplate: TEMPLATE, hooks: HOOKS }).upToDate, true);
  assert.equal(statSync(dir).ino, before, "never swapped");
});

test("builder: a build that fails leaves the last one in place and no half-built folder", (t) => {
  const w = world(t, { client: CLIENT_FILES });
  w.build();
  const before = statSync(join(w.home, "frontend")).ino;
  writeAsar(w.asar, { [`${CLIENT}/assets/index.js`]: "x" }); // an app whose page has no index.html
  assert.throws(() => w.build(), /no index.html/);
  assert.equal(statSync(join(w.home, "frontend")).ino, before);
  assert.ok(existsSync(join(w.home, "frontend/index.html")));
  assert.deepEqual(readdirSync(w.home), ["frontend"]);
  writeAsar(w.asar, { [`${CLIENT}/index.html`]: "<html><body></body></html>" });
  assert.throws(() => w.build(), /no <head>/);
  assert.deepEqual(readdirSync(w.home), ["frontend"]);
});

test("builder: the page and its scripts are read and changed even when the archive keeps them unpacked", (t) => {
  const w = world(t, { client: { ...CLIENT_FILES, "index.html": { unpacked: INDEX }, "assets/menu.js": { unpacked: MENU_JS } } });
  const { stamp } = w.build();
  assert.equal(stamp.menu, "rewritten");
  const dir = join(w.home, "frontend");
  assert.equal(readFileSync(join(dir, "assets/menu.js"), "utf8"), MENU_JS.replace(CALL, OWN));
  assert.match(readFileSync(join(dir, "index.html"), "utf8"), /^[\s\S]*<head data-x="1"><script id="t3plus-boot">/);
});

test("refreshBoot: only the boot stub and the stamp's bootHash change, T3's page is kept; nothing when they match", (t) => {
  const w = world(t, { client: CLIENT_FILES });
  w.build();
  const dir = join(w.home, "frontend");
  const ino = statSync(dir).ino;
  const menu = readFileSync(join(dir, "assets/menu.js"), "utf8");
  assert.equal(refreshBoot({ home: w.home, service: SERVICE, bootTemplate: TEMPLATE, hooks: HOOKS }), false);
  const moved = { ...SERVICE, port: 9 };
  assert.equal(refreshBoot({ home: w.home, service: moved, bootTemplate: TEMPLATE, hooks: HOOKS }), true);
  const boot = bootScript(moved, { template: TEMPLATE, hooks: HOOKS });
  assert.equal(readFileSync(join(dir, "index.html"), "utf8"), INDEX.replace('<head data-x="1">', `<head data-x="1"><script id="t3plus-boot">${boot}</script>`));
  assert.equal(statSync(join(dir, "index.html")).mode & 0o777, 0o600);
  assert.deepEqual([statSync(dir).ino, readFileSync(join(dir, "assets/menu.js"), "utf8")], [ino, menu]);
  assert.equal(frontendState({ bundle: w.bundle, home: w.home, t3Home: w.t3Home, service: moved, bootTemplate: TEMPLATE, hooks: HOOKS }).upToDate, true);
  assert.deepEqual(readdirSync(w.home), ["frontend"], "nothing left beside it");
});

test("frontendState: built, up to date with the app and the service, chosen in T3's settings", (t) => {
  const w = world(t, { client: CLIENT_FILES });
  const state = (o = {}) => frontendState({ bundle: w.bundle, home: w.home, t3Home: w.t3Home, bootTemplate: TEMPLATE, hooks: HOOKS, ...o });
  assert.deepEqual(state({ service: SERVICE }), { built: false, upToDate: false, appChanged: true, chosen: false, t3Version: null, menu: null });
  w.build();
  assert.deepEqual(state({ service: SERVICE }), { built: true, upToDate: true, appChanged: false, chosen: false, t3Version: "0.1.16-nightly.1", menu: "rewritten" });
  // The service's port and token from its state file by default; none there, not up to date.
  assert.equal(state().upToDate, false);
  mkdirSync(join(w.home, "state"));
  writeFileSync(join(w.home, "state/service.json"), JSON.stringify({ ...SERVICE, port: 9 }));
  // Stale for the service's new port, but T3's own part is the same.
  assert.deepEqual([state().upToDate, state().appChanged], [false, false]);
  writeFileSync(join(w.home, "state/service.json"), JSON.stringify(SERVICE));
  assert.equal(state().upToDate, true);

  const settings = join(w.t3Home, "userdata/desktop-settings.json");
  mkdirSync(dirname(settings), { recursive: true });
  writeFileSync(settings, JSON.stringify({ windowBounds: {}, customFrontend: { directory: join(w.home, "frontend.other") } }));
  assert.equal(state().chosen, false);
  writeFileSync(settings, JSON.stringify({ windowBounds: {}, customFrontend: { directory: realpathSync(join(w.home, "frontend")) } }));
  assert.equal(state().chosen, true);
  // T3's home as T3 finds it, by default.
  const was = process.env.T3CODE_HOME;
  process.env.T3CODE_HOME = w.t3Home;
  t.after(() => { if (was === undefined) delete process.env.T3CODE_HOME; else process.env.T3CODE_HOME = was; });
  assert.equal(frontendState({ bundle: w.bundle, home: w.home, bootTemplate: TEMPLATE, hooks: HOOKS }).chosen, true);

  utimesSync(w.asar, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(state(), { built: true, upToDate: false, appChanged: true, chosen: true, t3Version: "0.1.16-nightly.1", menu: "rewritten" });
  assert.equal(state({ bundle: join(w.root, "gone.app") }).upToDate, false);
});

test("bundledClientInfo and customFrontendSupported read only what they need", (t) => {
  const w = world(t, { version: "0.1.17" });
  assert.deepEqual(bundledClientInfo(w.bundle), { asar: w.asar, asarSize: statSync(w.asar).size, asarMtimeMs: statSync(w.asar).mtimeMs, t3Version: "0.1.17" });
  assert.equal(customFrontendSupported(w.bundle), true);
  assert.equal(customFrontendSupported(world(t, { preload: "contextBridge.exposeInMainWorld('desktopBridge', {})" }).bundle), false);
  assert.equal(customFrontendSupported(join(w.root, "gone.app")), false);
  assert.throws(() => bundledClientInfo(join(w.root, "gone.app")), /ENOENT/);
});

test("builder: by default the boot stub is inject/frontend-boot.js with the page hooks", (t) => {
  const w = world(t);
  const { stamp } = buildFrontend({ bundle: w.bundle, home: w.home, service: SERVICE });
  const html = readFileSync(join(w.home, "frontend/index.html"), "utf8");
  const boot = /<script id="t3plus-boot">([\s\S]*?)<\/script>/.exec(html)[1];
  assert.ok(!boot.includes("__T3PLUS_SERVICE__") && !boot.includes("/*__T3PLUS_HOOKS__*/"));
  assert.ok(boot.includes(JSON.stringify(SERVICE)));
  assert.ok(boot.includes(HOOKS_SOURCE));
  assert.equal(boot, bootScript(SERVICE).replace(/<\/script/gi, "<\\/script"));
  assert.equal(stamp.bootHash, createHash("sha256").update(bootScript(SERVICE)).digest("hex"));
  assert.equal(frontendState({ bundle: w.bundle, home: w.home, service: SERVICE, t3Home: w.t3Home }).upToDate, true);
});

// The real app, read only: T3PLUS_TEST_APP=<path to a T3 Code .app that loads custom frontends>.
const REAL = process.env.T3PLUS_TEST_APP;
test("builder: the real app's page, all client files, its one menu call rewritten, in well under a second", { skip: !(REAL && existsSync(join(REAL, "Contents/Resources/app.asar"))) && "set T3PLUS_TEST_APP to a T3 Code app to build from it" }, (t) => {
  const home = mkdtempSync(join(tmpdir(), "t3plus-frontend-real-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  assert.equal(customFrontendSupported(REAL), true);
  const started = performance.now();
  const { swapped, stamp } = buildFrontend({ bundle: REAL, home, service: SERVICE, bootTemplate: TEMPLATE, hooks: HOOKS });
  const ms = performance.now() - started;
  t.diagnostic(`built in ${ms.toFixed(0)} ms (target under 600 ms)`);
  assert.equal(swapped, true);
  assert.equal(stamp.menu, "rewritten");
  assert.equal(stamp.t3Version, bundledClientInfo(REAL).t3Version);
  const dir = join(home, "frontend");
  // Nightly builds add and remove assets. Check the exact files in this build.
  const files = listAll(dir);
  const archive = openAsar(join(REAL, "Contents/Resources/app.asar"));
  try {
    const source = archive.list(CLIENT).map(({ path }) => path.slice(CLIENT.length + 1));
    assert.deepEqual(files, [...source, "t3plus-frontend.json"].sort(), "T3's files and the stamp");
  } finally {
    archive.close();
  }
  const html = readFileSync(join(dir, "index.html"), "utf8");
  assert.match(html, /^<!doctype html>\s*<html[^>]*>\s*<head><script id="t3plus-boot">/i);
  let own = 0;
  let theirs = 0;
  for (const f of files.filter((f) => /\.m?js$/.test(f))) {
    const text = readFileSync(join(dir, f), "utf8");
    own += text.split(OWN).length - 1;
    theirs += text.split(CALL).length - 1;
  }
  assert.deepEqual([own, theirs], [1, 0]);
  const again = performance.now();
  assert.equal(buildFrontend({ bundle: REAL, home, service: SERVICE, bootTemplate: TEMPLATE, hooks: HOOKS }).swapped, false);
  t.diagnostic(`the same build again: ${(performance.now() - again).toFixed(1)} ms`);
});
