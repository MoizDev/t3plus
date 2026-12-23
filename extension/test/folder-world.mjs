import { execFileSync, spawn } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, watch, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM, ResourceLoader, VirtualConsole } from "jsdom";
import { connectControl } from "../../inject/service.mjs";

// T3 builds that load a custom frontend load t3+ through it: T3's window shows t3+'s copy of its
// page (inject/frontend.mjs), whose boot script talks to t3+'s service (inject/service.mjs).
// This is a world for that, headless: a sandbox HOME with a ~/.t3plus whose built page is a small
// test one (or t3+'s real build), T3's home, a T3 app bundle whose app.asar holds a tiny T3 page, the real service run
// as its own process, and a stand-in T3 that shows the built folder in jsdom windows.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
// A browser's WebSocket, as jsdom's is (Node's own never closes after a failed connection), with
// no Origin header, as T3's page sends none.
const { WebSocket: BrowserSocket } = createRequire(import.meta.url)("ws");
const SERVICE = join(ROOT, "inject", "service.mjs");
const CLIENT = "apps/server/dist/client";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await check()) return true;
  return false;
}

/**
 * An app.asar as Electron lays it out: [4][header size][header pickle: payload size, JSON
 * length, JSON padded to 4], then the packed files' bytes. `files` maps a path to its text,
 * or to { unpacked: text } (in app.asar.unpacked), or to { link: target }.
 */
function writeAsar(file, files) {
  const root = { files: {} };
  const chunks = [];
  let offset = 0;
  for (const [path, value] of Object.entries(files)) {
    const names = path.split("/");
    let node = root;
    for (const name of names.slice(0, -1)) node = node.files[name] ??= { files: {} };
    const name = names.at(-1);
    if (value && typeof value === "object" && "link" in value) { node.files[name] = { link: value.link }; continue; }
    const data = Buffer.from(typeof value === "string" ? value : value.unpacked);
    if (typeof value === "string") {
      node.files[name] = { size: data.length, offset: String(offset) };
      chunks.push(data);
      offset += data.length;
    } else {
      node.files[name] = { size: data.length, unpacked: true };
      mkdirSync(dirname(join(`${file}.unpacked`, path)), { recursive: true });
      writeFileSync(join(`${file}.unpacked`, path), data);
    }
  }
  const json = Buffer.from(JSON.stringify(root));
  const padded = Math.ceil(json.length / 4) * 4;
  const pickle = Buffer.alloc(8 + padded);
  pickle.writeUInt32LE(4 + padded, 0);
  pickle.writeUInt32LE(json.length, 4);
  json.copy(pickle, 8);
  const head = Buffer.alloc(8);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(pickle.length, 4);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.concat([head, pickle, ...chunks]));
}

// Electron's fuses as its framework carries them (inject/app.mjs): the fourth opens Node's inspector.
const INSPECTOR_ON = "101100011"; // T3 0.1.13 and before
const INSPECTOR_OFF = "101000011"; // T3 0.1.14 and later
/**
 * A T3 app bundle at `bundle` whose bundled page is a tiny T3: an inline script, then its one
 * asset (deferred), which adds T3's window key listener (it skips a key t3+ took) and holds
 * T3's one native menu call. `build` tells one build of it from another. `customFrontend`
 * false: a preload without the bridge's isCustomFrontend (a T3 that loads no custom frontend).
 * `fuses`: its Electron framework's fuses (none for null). `menu` false: its page has no native
 * menu call. Its main binary is a stand-in file (nothing runs it), there for its inode.
 */
function writeBundle(bundle, { version = "0.1.16-nightly.20261208.5927", build = "1", customFrontend = true, fuses = null, menu = true } = {}) {
  mkdirSync(join(bundle, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(bundle, "Contents", "MacOS", basename(bundle, ".app")), "");
  if (fuses) {
    const framework = join(bundle, "Contents", "Frameworks", "Electron Framework.framework");
    mkdirSync(framework, { recursive: true });
    writeFileSync(join(framework, "Electron Framework"), Buffer.concat([Buffer.alloc(4096, 0x41), Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"), Buffer.from([1, fuses.length]), Buffer.from(fuses)]));
  }
  writeFileSync(join(bundle, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>${version}</string>\n</dict></plist>\n`);
  const index = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>T3 Code</title>
    <script>window.__t3Inline = true;</script>
    <script defer src="/assets/index-${build}.js"></script>
    <style id="t3">body { color: black }</style>
  </head>
  <body><div id="root"></div></body>
</html>
`;
  const asset = `window.__t3Build = ${JSON.stringify(build)};
window.__order = [];
window.addEventListener("keydown", (e) => window.__order.push(e.defaultPrevented ? "t3 skipped" : "t3"), true);
window.__t3Menu = (e,t,n) => ${menu ? "window.desktopBridge?window.desktopBridge.showContextMenu(e,t,n):null" : "null"};
document.getElementById("root").textContent = "T3";
`;
  writeAsar(join(bundle, "Contents", "Resources", "app.asar"), {
    "apps/desktop/dist-electron/preload.cjs": `contextBridge.exposeInMainWorld('desktopBridge', { ${customFrontend ? "isCustomFrontend: () => true" : ""} })`,
    [`${CLIENT}/index.html`]: index,
    [`${CLIENT}/assets/index-${build}.js`]: asset,
  });
  return bundle;
}

// t3+'s build as the world has it: counts its runs and stops, takes ] (as profiles take T3's
// thread keys), offers a submenu for project folders, notes the feeds handed to it, says it is healthy.
const CONTENT = `
  window.__runs = (window.__runs || 0) + 1;
  window.__pushed = window.__pushed || [];
  window.__t3plusApp = {
    stop() { window.__stops = (window.__stops || 0) + 1; window.__t3plusKeydown = null; },
    projectMenu: () => ({ id: "t3plus:move:menu", label: "Move to profile", children: [{ id: "t3plus:move:p2", label: "Work" }] }),
    projectMenuPick: (id) => { (window.__picks ||= []).push(id); },
    feedsUpdated: (kinds) => window.__pushed.push(kinds.join()),
  };
  window.__t3plusKeydown = (e) => { window.__order.push("t3plus"); if (e.key === "]") e.preventDefault(); };
  window.__t3plusTell("health", { problems: [] });
`;

// t3+'s real build, made once per test process by build-desktop.mjs as `npm run build` makes
// it. The script builds into dist/ next to itself, so it runs from a copy in a scratch folder.
let realDist = null;
function realBuild() {
  if (realDist) return realDist;
  const out = mkdtempSync(join(tmpdir(), "t3plus-build-"));
  process.on("exit", () => rmSync(out, { recursive: true, force: true }));
  copyFileSync(join(ROOT, "build-desktop.mjs"), join(out, "build-desktop.mjs"));
  execFileSync(process.execPath, [join(out, "build-desktop.mjs"), join(ROOT, "extension")], { stdio: "ignore" });
  realDist = join(out, "dist");
  return realDist;
}

/**
 * The world: HOME with a ~/.t3plus (its page stub this checkout's, its built page the test one,
 * or with `real` t3+'s own build),
 * T3's home with a database the threads feed can read, a T3 bundle in <dir>/apps (written with
 * `bundle`'s options), a stand-in for T3's command and T3's server (it says which machine this
 * is, `envDelay` ms late), and stand-ins for the commands t3plus.mjs and autostart.mjs run.
 */
async function world(t, { envDelay = 0, bundle: bundleOptions = {}, real = false } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "t3plus-folder-")));
  const home = join(dir, "home");
  const t3plus = join(home, ".t3plus");
  const t3Home = join(dir, "t3");
  const apps = join(dir, "apps");
  for (const sub of ["inject", "dist", "state", "extension"]) mkdirSync(join(t3plus, sub), { recursive: true });
  mkdirSync(join(t3Home, "userdata"), { recursive: true });
  mkdirSync(join(dir, "bin"));
  symlinkSync(join(ROOT, "inject", "page-stub.js"), join(t3plus, "inject", "page-stub.js"));
  writeFileSync(join(t3plus, "extension", "package.json"), JSON.stringify({ version: "9.9.9" }));
  // A stand-in for T3's command that always fails: the feeds never reach a real T3.
  writeFileSync(join(dir, "bin", "t3"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(dir, "bin", "t3"), 0o755);
  writeFileSync(join(t3plus, "config.json"), JSON.stringify({ t3Home, t3Cli: join(dir, "bin", "t3") }));
  // No update check off this machine while the tests run: one was just made.
  writeFileSync(join(t3plus, "state", "t3plus-update.json"), JSON.stringify({ latest: "9.9.9", url: null, checkedAt: Date.now() }));
  if (real) cpSync(realBuild(), join(t3plus, "dist"), { recursive: true });
  else {
    writeFileSync(join(t3plus, "dist", "content.css"), "#root { --t3plus-test: 1; }\n");
    writeFileSync(join(t3plus, "dist", "content.js"), CONTENT);
  }
  writeFileSync(join(t3Home, "userdata", "environment-id"), "env-test\n");
  const db = new DatabaseSync(join(t3Home, "userdata", "statev2.sqlite"));
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, updated_at TEXT, deleted_at TEXT, archived_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER, status TEXT, requested_at TEXT, completed_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_runtime_requests (runtime_request_id TEXT PRIMARY KEY, thread_id TEXT, kind TEXT, status TEXT, created_at TEXT);
    CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_subagents (subagent_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, started_at TEXT, origin TEXT, status TEXT, completion_delivery_state TEXT, payload_json TEXT);
    INSERT INTO projection_projects VALUES ('p1', 'API', '${dir}', NULL);
    INSERT INTO orchestration_v2_projection_threads VALUES ('t1', 'p1', 'One', '2026-12-01T00:00:00Z', NULL, NULL, '{}');`);
  db.close();
  // T3's server, as far as t3+ asks it: /.well-known/t3/environment.
  const backend = createServer((req, res) => {
    if (req.url !== "/.well-known/t3/environment") return res.writeHead(404).end();
    setTimeout(() => res.end(JSON.stringify({ environmentId: "env-test", label: "Test Mac", platform: { machine: "arm64" } })), envDelay);
  });
  await new Promise((r) => backend.listen(0, "127.0.0.1", r));
  writeFileSync(join(t3Home, "userdata", "server-runtime.json"), JSON.stringify({ port: backend.address().port }));
  const bundle = writeBundle(join(apps, "T3 Code (Nightly).app"), bundleOptions);
  writeTools(dir, bundle);

  const services = new Set();
  const t3s = new Set();
  const launches = new Set();
  const hosts = new Set();
  const w = {
    dir, home, t3plus, t3Home, bundle,
    frontend: join(t3plus, "frontend"),
    file: (name) => join(t3plus, name),
    json: (name) => { try { return JSON.parse(readFileSync(join(t3plus, name), "utf8")); } catch { return null; } },
    /**
     * The service as launchd runs it: its own process, with this world's HOME. Resolves once it
     * listens. `probe` has it note its live timers and watchers on SIGUSR2 (see resources());
     * `preload` is module source it imports first (a stand-in for something it uses).
     */
    async startService({ probe = false, preload = null } = {}) {
      const imports = [];
      if (probe) {
        writeFileSync(join(dir, "probe.mjs"), `import { createHook } from "node:async_hooks";
import { renameSync, writeFileSync } from "node:fs";
const live = new Map();
createHook({ init(id, type) { if (type !== "PROMISE") live.set(id, type); }, destroy(id) { live.delete(id); } }).enable();
process.on("SIGUSR2", () => {
  const n = {};
  for (const type of live.values()) n[type] = (n[type] || 0) + 1;
  // Whole or not at all: the test reads it as soon as it is there.
  writeFileSync(${JSON.stringify(join(dir, "probe.json.tmp"))}, JSON.stringify(n));
  renameSync(${JSON.stringify(join(dir, "probe.json.tmp"))}, ${JSON.stringify(join(dir, "probe.json"))});
});
`);
        imports.push(join(dir, "probe.mjs"));
      }
      if (preload) {
        writeFileSync(join(dir, "preload.mjs"), preload);
        imports.push(join(dir, "preload.mjs"));
      }
      const args = imports.flatMap((file) => ["--import", pathToFileURL(file).href]);
      // The stand-in commands first: its `ps` lists this world's T3 only.
      const child = spawn(process.execPath, [...args, SERVICE], { env: { HOME: home, PATH: `${join(dir, "bin")}:/usr/bin:/bin` }, stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (d) => (stderr += d));
      const exited = new Promise((r) => child.once("exit", (code, signal) => r({ code, signal })));
      const s = {
        child,
        exited,
        get stderr() { return stderr; },
        stop: async () => { child.kill("SIGTERM"); return exited; },
        /** Its live resources by async_hooks type (Timeout, STATWATCHER, FSEVENTWRAP, ...). */
        async resources() {
          rmSync(join(dir, "probe.json"), { force: true });
          child.kill("SIGUSR2");
          await until(() => existsSync(join(dir, "probe.json")));
          return JSON.parse(readFileSync(join(dir, "probe.json"), "utf8"));
        },
      };
      services.add(s);
      exited.then(() => services.delete(s));
      const up = await until(() => w.json("state/service-status.json")?.pid === child.pid, 10_000);
      if (!up) throw new Error(`the service did not start: ${stderr}`);
      return s;
    },
    control: async (cmd, args) => {
      const c = await connectControl({ home: t3plus });
      try { return await c.request(cmd, args); } finally { c.close(); }
    },
    /** T3 updated: a new app put in place of the old one, as its updater does. */
    updateBundle(options) {
      const next = writeBundle(join(dir, "staging", "T3 Code (Nightly).app"), options);
      rmSync(join(dir, "old"), { recursive: true, force: true });
      mkdirSync(join(dir, "old"));
      renameSync(bundle, join(dir, "old", "T3 Code (Nightly).app"));
      renameSync(next, bundle);
    },
    t3() {
      const app = fakeT3(w);
      t3s.add(app);
      return app;
    },
    /**
     * T3's main process as the stand-in `ps` lists it: a Node process of its own (so t3+ could
     * signal it; it notes any signal in <dir>/signals). Each one is a new launch of the app,
     * started now or, as `ps` says, `startedAgo` seconds ago. It ends with this process,
     * however that ends (its stdin closes).
     */
    async openApp({ startedAgo = 0 } = {}) {
      const child = spawn(process.execPath, ["-e", `for (const s of ["SIGTERM", "SIGUSR1", "SIGUSR2", "SIGHUP"]) process.on(s, () => require("fs").appendFileSync(${JSON.stringify(join(dir, "signals"))}, s + "\\n")); process.stdin.on("end", () => process.exit()).resume(); console.log("up");`], { stdio: ["pipe", "pipe", "ignore"] });
      launches.add(child);
      await new Promise((r) => child.stdout.once("data", r));
      writeFileSync(join(dir, "app.start"), String(Math.floor(Date.now() / 1000) - startedAgo));
      // The binary it runs from, as lsof would say: the app's as it is now.
      writeFileSync(join(dir, "app.ino"), String(statSync(join(bundle, "Contents", "MacOS", basename(bundle, ".app"))).ino));
      writeFileSync(join(dir, "app.pid"), String(child.pid));
      return child;
    },
    quitApp() {
      for (const child of launches) child.kill("SIGKILL");
      launches.clear();
      rmSync(join(dir, "app.pid"), { force: true });
    },
    /** Another T3 app running beside the world's (`ps` lists it; nothing runs): its bundle at `bundle`. */
    otherApp(bundle, pid = 999_999) {
      writeFileSync(join(dir, "more-apps"), `${pid} ${join(bundle, "Contents", "MacOS", basename(bundle, ".app"))}\n`);
    },
    /**
     * t3+ 0.24's DevTools loader (inject/cdp-host.mjs), still running from before an update, as
     * `ps` lists it: a Node process that notes each signal in <dir>/host-signals and ends on
     * SIGTERM or SIGUSR2. Resolves to it once it listens.
     */
    async oldHost({ script = join(home, ".t3plus", "inject", "cdp-host.mjs") } = {}) {
      const child = spawn(process.execPath, ["-e", `for (const s of ["SIGTERM", "SIGUSR2"]) process.on(s, () => { require("fs").appendFileSync(${JSON.stringify(join(dir, "host-signals"))}, s + "\\n"); process.exit(0); }); setInterval(() => {}, 1000); console.log("up");`], { stdio: ["ignore", "pipe", "ignore"] });
      hosts.add(child);
      await new Promise((r) => child.stdout.once("data", r));
      writeFileSync(join(dir, "more-procs"), `${child.pid} node ${script} --pid 1 --port 9222\n`);
      writeFileSync(join(t3plus, "state", "cdp-host.json"), JSON.stringify({ pid: child.pid }));
      return { child, gone: new Promise((r) => child.once("exit", r)) };
    },
    hostSignals: () => { try { return readFileSync(join(dir, "host-signals"), "utf8").split("\n").filter(Boolean); } catch { return []; } },
    /** What the stand-in command `name` was asked, one line per call ([] for none). */
    calls: (name) => { try { return readFileSync(join(dir, "calls", name), "utf8").split("\n").filter(Boolean); } catch { return []; } },
    signals: () => { try { return readFileSync(join(dir, "signals"), "utf8").split("\n").filter(Boolean); } catch { return []; } },
    /** A script of this checkout (t3plus.mjs, autostart.mjs) run as the launch agent or you would: with this world's HOME, only the stand-in commands on its PATH. */
    run: (script, args = [], { env = {} } = {}) => new Promise((resolve) => {
      const child = spawn(process.execPath, [script.startsWith("/") ? script : join(ROOT, script), ...args], { env: { HOME: home, PATH: join(dir, "bin"), ...env }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    }),
  };
  // Its services and apps end with the test, or with this process if the test never ends; so
  // do processes the stand-in commands started (their pids in <dir>/pids).
  const reap = () => {
    for (const s of services) s.child.kill("SIGKILL");
    for (const h of hosts) h.kill("SIGKILL");
    w.quitApp();
    try { for (const pid of readFileSync(join(dir, "pids"), "utf8").split("\n").filter(Boolean)) process.kill(Number(pid), "SIGKILL"); } catch {}
  };
  process.on("exit", reap);
  t.after(async () => {
    process.off("exit", reap);
    for (const app of t3s) app.quit();
    const ending = [...services].map((s) => s.exited);
    reap();
    await Promise.all(ending);
    await new Promise((r) => backend.close(r));
    rmSync(dir, { recursive: true, force: true });
  });
  return w;
}

/**
 * Stand-ins for the commands t3plus.mjs and autostart.mjs run, the only ones on their PATH (so
 * the real T3 is never found, opened or restarted): `ps` lists T3's main process (the pid in
 * <dir>/app.pid, if any) on `bundle`, each one a launch of its own, with how long it has run
 * (from <dir>/app.start), and any other app in <dir>/more-apps; `test -d` sees only this
 * world's folders; `open`, `pbcopy` and `osascript` note what they were asked in <dir>/calls;
 * `launchctl kickstart` restarts this world's service as launchd would.
 */
function writeTools(dir, bundle) {
  const bin = join(dir, "bin");
  const calls = join(dir, "calls");
  mkdirSync(calls, { recursive: true });
  const binary = join(bundle, "Contents", "MacOS", "T3 Code (Nightly)");
  const tools = {
    ps: `#!/bin/sh
pid=$(/bin/cat "${dir}/app.pid" 2>/dev/null)
more="${dir}/more-apps"
case "$*" in
  *comm=*) [ -f "$more" ] && /usr/bin/sed 's/^\\([0-9]*\\) /\\1 1 /' "$more" ;;
  *args=*) [ -f "$more" ] && /bin/cat "$more"; [ -f "${dir}/more-procs" ] && /bin/cat "${dir}/more-procs" ;;
esac
[ -n "$pid" ] || exit 0
case "$*" in
  *etime=*) start=$(/bin/cat "${dir}/app.start" 2>/dev/null || /bin/date +%s); s=$(( $(/bin/date +%s) - start )); printf "%s %02d:%02d\\n" "$pid" $((s / 60)) $((s % 60)) ;;
  *comm=*) echo "$pid 1 ${binary}" ;;
  *args=*) echo "$pid ${binary}" ;;
  *lstart=*) echo "launch of $pid" ;;
  *ppid=*) echo "$pid" ;;
esac
exit 0
`,
    test: `#!/bin/sh
[ "$1" = "-d" ] || exit 1
case "$2" in "${dir}"/*) [ -d "$2" ] ;; *) exit 1 ;; esac
`,
    open: `#!/bin/sh
echo "$*" >> "${calls}/open"
`,
    // The files T3's main process runs from: its binary, by inode, as it was when it started.
    lsof: `#!/bin/sh
pid=$(/bin/cat "${dir}/app.pid" 2>/dev/null)
ino=$(/bin/cat "${dir}/app.ino" 2>/dev/null)
case " $* " in *" -p $pid "*) [ -n "$pid" ] && [ -n "$ino" ] && printf "p%s\\nftxt\\ni%s\\n" "$pid" "$ino" ;; esac
exit 0
`,
    pbcopy: `#!/bin/sh
{ /bin/cat; echo; } >> "${calls}/pbcopy"
`,
    osascript: `#!/bin/sh
echo "$*" >> "${calls}/osascript"
`,
    // The running service ended, and started anew from this checkout, its pid kept for the world's end.
    // With T3PLUS_TEST_NO_AGENT set, there is no such job, as for a service started by hand.
    launchctl: `#!${process.execPath}
const fs = require("fs");
const { spawn } = require("child_process");
fs.appendFileSync(${JSON.stringify(join(calls, "launchctl"))}, process.argv.slice(2).join(" ") + "\\n");
if (process.env.T3PLUS_TEST_NO_AGENT) { process.stderr.write("Could not find service \\"com.t3plus.service\\" in domain for user gui: 501\\n"); process.exit(113); }
const status = () => { try { return JSON.parse(fs.readFileSync(process.env.HOME + "/.t3plus/state/service-status.json", "utf8")); } catch { return null; } };
const old = status()?.pid;
if (old) { try { process.kill(old, "SIGTERM"); } catch {} }
(async () => {
  for (let i = 0; i < 100 && old && status()?.pid === old; i += 1) await new Promise((r) => setTimeout(r, 50));
  const child = spawn(process.execPath, [${JSON.stringify(SERVICE)}], { detached: true, stdio: "ignore", env: { HOME: process.env.HOME, PATH: ${JSON.stringify(`${bin}:/usr/bin:/bin`)} } });
  fs.appendFileSync(${JSON.stringify(join(dir, "pids"))}, child.pid + "\\n");
  child.unref();
})();
`,
  };
  mkdirSync(bin, { recursive: true });
  for (const [name, text] of Object.entries(tools)) {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  }
}

/**
 * A stand-in for T3 Code with the world's frontend chosen: each window a jsdom page of
 * <home>/frontend/index.html at t3code://app, its scripts run (the inline ones and the folder's
 * assets), a frozen desktopBridge, one localStorage for all windows (a save in one is a
 * "storage" event in the others), and a WebSocket that sends no Origin header, as T3's page does.
 * As T3 does, it reloads every window 300 ms after the folder changed or was replaced, and a
 * window whose page reloads itself.
 */
function fakeT3(w) {
  const store = new Map();
  const windows = new Set();
  const areas = new Map(); // page window -> its localStorage
  class Folder extends ResourceLoader {
    fetch(url) {
      let data = null;
      try { data = readFileSync(join(w.frontend, new URL(url).pathname)); } catch {}
      return Object.assign(data ? Promise.resolve(data) : Promise.reject(new Error(`no ${url}`)), { abort() {} });
    }
  }
  function storageFor(page) {
    const tell = (key, oldValue, newValue) => {
      for (const [other, area] of areas) {
        if (other === page) continue;
        const event = new other.Event("storage");
        Object.defineProperties(event, { key: { value: key }, oldValue: { value: oldValue }, newValue: { value: newValue }, storageArea: { value: area } });
        other.dispatchEvent(event);
      }
    };
    const own = (key, value) => { for (const area of areas.values()) { if (value === null) delete area[key]; else area[key] = value; } };
    const area = Object.create({
      getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
      setItem(k, v) { const key = String(k); const before = store.get(key) ?? null; store.set(key, String(v)); own(key, String(v)); tell(key, before, String(v)); },
      removeItem(k) { const key = String(k); if (!store.has(key)) return; const before = store.get(key); store.delete(key); own(key, null); tell(key, before, null); },
      key: (i) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    });
    for (const [k, v] of store) area[k] = v;
    return area;
  }
  function show(win) {
    const sockets = new Set();
    // jsdom does not navigate: a page's location.reload() (t3+'s off) comes as an error on
    // its console. The window reloads then, as T3's would.
    const virtualConsole = new VirtualConsole();
    virtualConsole.on("jsdomError", (e) => {
      if (!/^Not implemented: navigation\b/.test(e?.message ?? "")) return;
      setTimeout(() => { if (win.page === dom.window && windows.has(win)) win.reload(); }, 0);
    });
    const dom = new JSDOM(readFileSync(join(w.frontend, "index.html"), "utf8"), {
      url: "t3code://app/index.html",
      runScripts: "dangerously",
      pretendToBeVisual: true,
      resources: new Folder(),
      virtualConsole,
      beforeParse(page) {
        const bridge = Object.freeze({
          async showContextMenu(items) { page.__menus.push(items.map((i) => i.id + (i.separatorBefore ? "|" : ""))); return page.__pick ?? null; },
          isCustomFrontend: () => true,
        });
        Object.defineProperty(page, "desktopBridge", { value: bridge, writable: false, configurable: false, enumerable: true });
        page.__menus = [];
        page.__debug = [];
        page.console.debug = (...a) => page.__debug.push(a.join(" "));
        const area = storageFor(page);
        areas.set(page, area);
        Object.defineProperty(page, "localStorage", { value: area, configurable: true });
        page.WebSocket = class extends BrowserSocket {
          constructor(...a) {
            super(...a);
            sockets.add(this);
            this.on("error", () => {}); // a browser's goes to onerror only
          }
        };
      },
    });
    win.page = dom.window;
    win.end = () => {
      areas.delete(dom.window);
      // The page is gone, and its connection with it.
      for (const s of sockets) { s.onclose = null; s.onmessage = null; s.close(); }
      dom.window.close();
    };
  }
  // The folder as last shown. macOS may report a change from before the watch began: only a
  // real one counts.
  const seen = () => { try { return `${statSync(w.frontend).ino}:${statSync(join(w.frontend, "index.html")).mtimeMs}`; } catch { return ""; } };
  let shown = seen();
  let settle = null;
  // As T3 does: the folder's parent for the folder replaced, and inside it, recursively.
  const watcher = watch(w.t3plus, { recursive: true }, (_event, name) => {
    if (name !== "frontend" && !String(name).startsWith("frontend/")) return;
    clearTimeout(settle);
    settle = setTimeout(() => {
      if (seen() === shown) return;
      shown = seen();
      for (const win of windows) win.reload();
    }, 300);
  });
  return {
    /** A new window: { page (its window now), reloads, reload(), hide(), show(), close() }. */
    open() {
      const visible = (on) => {
        const doc = win.page.document;
        if (on) delete doc.visibilityState;
        else Object.defineProperty(doc, "visibilityState", { value: "hidden", configurable: true });
        doc.dispatchEvent(new win.page.Event("visibilitychange"));
      };
      const win = {
        reloads: 0,
        reload() { win.end(); win.reloads += 1; show(win); },
        hide: () => visible(false),
        show: () => visible(true),
        close() { win.end(); windows.delete(win); },
      };
      show(win);
      windows.add(win);
      return win;
    },
    quit() {
      clearTimeout(settle);
      watcher.close();
      for (const win of windows) win.end();
      windows.clear();
    },
  };
}

export { INSPECTOR_OFF, INSPECTOR_ON, sleep, until, writeAsar, writeBundle, world };
