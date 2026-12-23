// What t3+'s two loaders share: the files that go into T3's page, the data feeds the page asks
// for, its notes (asks, bot lists, health), the user's keybindings, this machine's T3 environment
// and the daily update check. The loaders differ only in how they reach T3's page:
//   inject/main-loader.js  from inside T3's main process (T3 builds that still open Node's inspector)
//   inject/service.mjs     from a process of its own, over a socket to t3+'s copy of T3's page (newer T3 builds)
// Each hands the hub its pages, as { id, send(message) }: send() hands that page a message
// for window.__t3plusReceive (inject/page-stub.js), one of
//   { kind: "feeds", feeds }        new copies of these feeds (progress: the progress strip's tasks)
//   { kind: "keybindings", rules }  the user's keybindings.json changed
//   { kind: "update", info }        a newer t3+ is out
//   { kind: "environment", env }    this machine as T3 names it, when it came late
//   { kind: "settledSearch", id, ok, query, results, more }  a search of the Settled shelf it asked for
// and may return a promise. CommonJS: main-loader takes it with T3's own `require`.
const fs = require("fs");
const path = require("path");
// The progress strip's tasks: loaded fresh with the hub (each loader loads hub.js anew).
delete require.cache[require.resolve("./progress.js")];
const { createProgress } = require("./progress.js");

/** What goes into the page, all of it or nothing: the stand-in for the extension APIs and t3+'s build. */
function readBundle(home) {
  const read = (f) => { try { return fs.readFileSync(path.join(home, f), "utf8"); } catch { return null; } };
  const files = { stub: read("inject/page-stub.js"), js: read("dist/content.js"), css: read("dist/content.css") };
  return files.stub && files.js && files.css ? files : null;
}

/**
 * @param {object} o
 * @param {string} o.home              ~/.t3plus
 * @param {(...a: string[]) => void} o.log
 * @param {() => Array<{id: number|string, send: (message: object) => unknown}>} o.pages  the pages t3+ is in
 * @param {(id: number|string) => boolean|Promise<boolean>} o.inUse  that page's window is shown and not minimized (true when the loader cannot tell)
 * @param {() => string} o.t3Version   T3's version, for the health log
 * @param {(o: {home: string, log: Function}) => object} o.createFeeds  inject/feeds.js
 */
function createHub({ home, log, pages, inUse, t3Version, createFeeds }) {
  const read = (f) => { try { return fs.readFileSync(path.join(home, f), "utf8"); } catch { return null; } };
  const mtime = (f) => { try { return fs.statSync(path.join(home, f)).mtimeMs; } catch { return 0; } };
  const undo = [];
  let disposed = false;
  let VERSION = "0.0.0";
  try { VERSION = JSON.parse(read("extension/package.json") || "{}").version || VERSION; } catch {}

  // Feeds are published on demand, with no polling. t3+ asks for a feed only while
  // something on screen uses it (bots in the sidebar, the usage widgets or the details
  // pool); the stand-in passes each ask on as a note. A feed that is asked for while the
  // window is in use, and whose file is stale, is republished and handed to the page. An
  // idle app costs nothing at all.
  const FEEDS = {
    home: { file: "feeds/t3plus-home.json", maxAge: 5 * 60 * 1000 },
    bots: { file: "feeds/t3plus-bots.json", maxAge: 3 * 1000 },
    // Asked for only while the sidebar's Status view is on screen, every 2 s: a little
    // under that, so each ask gets a fresh copy (timers run a little early or late).
    threads: { file: "feeds/t3plus-threads.json", maxAge: 1800 },
  };
  const feeds = () => ({ home: read(FEEDS.home.file), bots: read(FEEDS.bots.file), threads: read(FEEDS.threads.file), progress: progress.text() });
  const data = createFeeds({ home, log });
  undo.push(() => data.dispose());
  // The progress strip's tasks (inject/progress.js): pushed, not asked for. A reporter's file
  // write reaches the pages within the folder watch's debounce. Its liveness check runs only
  // while a task is running and a window is in use (a page whose loader cannot tell yet counts).
  const pushedProgress = new Map(); // page id -> progress text handed to that page
  const progress = createProgress({
    home,
    log,
    roots: (ids) => data.roots(ids),
    onChange: () => pushFeeds(),
    inUse: () => pages().some((page) => {
      try {
        const shown = inUse(page.id);
        return shown === true || Boolean(shown && typeof shown.then === "function");
      } catch {
        return false;
      }
    }),
  });
  undo.push(() => progress.dispose());
  // Read once now, so a page injected next shows running work at once (boot.feeds carries it).
  progress.start();
  let botIds = [];
  const pushed = new Map(); // `${page id}:${kind}` -> mtime handed to that page
  const running = new Set();
  const lastRun = new Map(); // kind -> when its last publish started
  const queued = new Set();
  function publish(kind) {
    const feed = FEEDS[kind];
    if (!feed || disposed) return;
    // The bot feed needs the page's list of bot threads first: published without it,
    // it would replace a good file with an empty one.
    if (kind === "bots" && botKeys === null) return;
    // Asked again while one is running (the bot list just changed): run once more after it.
    if (running.has(kind)) {
      queued.add(kind);
      return;
    }
    running.add(kind);
    lastRun.set(kind, Date.now()); // an unchanged feed keeps its file (and its time) as it is
    (kind === "bots" ? data.publishBots(botIds) : kind === "threads" ? data.publishThreads() : data.publishHome())
      .then(() => pushFeeds())
      .catch((err) => log(`${kind} feed publish failed:`, String(err && err.message).slice(0, 200)))
      .finally(() => {
        running.delete(kind);
        if (queued.delete(kind)) publish(kind);
      });
  }
  function pushFeeds() {
    // Each publication can serve several windows. Read each changed file
    // once and keep a separate delivery stamp for each page.
    const files = Object.entries(FEEDS).map(([kind, feed]) => ({ kind, file: feed.file, at: mtime(feed.file) }));
    for (const page of pages()) {
      const changed = {};
      for (const feed of files) {
        const key = `${page.id}:${feed.kind}`;
        if (!feed.at || pushed.get(key) === feed.at) continue;
        feed.text ??= read(feed.file);
        changed[feed.kind] = feed.text;
        pushed.set(key, feed.at);
      }
      // A page handed no progress yet holds no tasks: an empty list is no news to it.
      const text = progress.text();
      const had = pushedProgress.get(page.id);
      if (had !== text && !(had === undefined && progress.empty())) {
        changed.progress = text;
        pushedProgress.set(page.id, text);
      }
      if (!Object.keys(changed).length) continue;
      // Hand over the new copies and let t3+ pick them up now rather than at its next poll,
      // those alone (each read asks for a fresh copy: all of them read on every push had the
      // bot feed republished every few seconds while only the threads feed moved).
      Promise.resolve(page.send({ kind: "feeds", feeds: changed })).catch(() => {});
    }
  }
  function onAsk(page, kind, hidden = false) {
    // Not for a page that says it is hidden: nobody sees what a fresh copy would show.
    if (!Object.hasOwn(FEEDS, kind) || hidden) return;
    // Stale once its last publish began (else its file was written) longer ago than its
    // maxAge. Not from when the file was written: a publish that took a while then made
    // the page's next ask look early, and only every other one was answered.
    const answer = (shown) => {
      if (!shown || disposed) return;
      const last = lastRun.get(kind) ?? mtime(FEEDS[kind].file);
      if (Date.now() - last > FEEDS[kind].maxAge) publish(kind);
    };
    // Its window as the loader sees it: T3's main process knows whether it is shown (a page
    // reports itself visible until its window is first shown); the service has the page's word.
    let shown;
    try { shown = inUse(page.id); } catch { return; }
    if (shown && typeof shown.then === "function") shown.then(answer, () => {});
    else answer(shown);
  }
  // Threads made bots by Option-click: the bot feed needs their ids.
  // Each window reports its own list (its bots and its open thread); the feed covers
  // all of them. One shared list, replaced by whichever window spoke last, dropped the
  // other window's previews and spend.
  let botKeys = null;
  const keysByPage = new Map(); // page id -> thread ids
  // What a window may report: a sidebar's worth of thread keys, each of a sane length.
  const MAX_KEYS = 256;
  const MAX_KEY_CHARS = 300;
  // The worker covers this many (feeds-worker.js, MAX_BOTS), the most wanted first.
  const MAX_BOTS = 64;
  function onBotKeys(page, keys, refresh) {
    const ids = (Array.isArray(keys) ? keys.slice(0, MAX_KEYS) : []).filter((k) => typeof k === "string" && k.length <= MAX_KEY_CHARS).map((k) => k.slice(k.indexOf(":") + 1));
    keysByPage.set(page.id, ids);
    // Most wanted first, for the worker's cap: every window's first key (its open
    // thread), then the rest in each window's order (its bots, top down).
    const lists = [...keysByPage.values()];
    botIds = [...new Set([...lists.map((l) => l[0]).filter(Boolean), ...lists.flat()])].slice(0, MAX_BOTS);
    // A change of status needs a fresh preview. Reordering alone can wait.
    const next = JSON.stringify([...botIds].sort());
    if (next === botKeys && !refresh) return;
    botKeys = next;
    lastRun.delete("bots");
    if (botIds.length) publish("bots");
  }
  /** A note from a page: the stand-in's "[t3plus]{...}" line (inject/page-stub.js). */
  function onNote(page, text) {
    if (disposed || typeof text !== "string" || !text.startsWith("[t3plus]")) return;
    let note;
    try { note = JSON.parse(text.slice(8)); } catch { return; }
    if (!note || typeof note !== "object") return;
    if (note.what === "ask") onAsk(page, note.kind, note.hidden === true);
    else if (note.what === "bots") onBotKeys(page, note.keys, note.refresh === true);
    else if (note.what === "health") onHealth(note.problems);
    else if (note.what === "projectColor") onProjectColor(note.key, note.color);
    else if (note.what === "searchSettled") onSearchSettled(page, note.id, note.query);
    // A task the page dismissed, or a finished one it showed for its 4 seconds: its file goes
    // (only a file the folder's last read listed).
    else if (note.what === "progress-dismiss") progress.dismiss(note.key);
  }
  // A search of T3's Settled shelf (the sidebar's search under it): answered to that page alone,
  // with the id it came with (the page keeps only its latest). One at a time per page: a newer
  // search waiting replaces the one before it.
  const searches = new Map(); // page id -> { running, next }
  function onSearchSettled(page, id, query) {
    if (!Number.isSafeInteger(id) || typeof query !== "string" || query.length > 200) return;
    const s = searches.get(page.id) ?? { running: false, next: null };
    searches.set(page.id, s);
    s.next = { id, query };
    if (!s.running) runSearch(page, s);
  }
  async function runSearch(page, s) {
    s.running = true;
    try {
      while (s.next && !disposed) {
        const { id, query } = s.next;
        s.next = null;
        let answer;
        try {
          answer = { ...(await data.searchSettled(query)), ok: true };
        } catch (err) {
          log("settled search failed:", String(err && err.message).slice(0, 200));
          answer = { ok: false, results: [], more: false };
        }
        if (!disposed) Promise.resolve(page.send({ kind: "settledSearch", id, ...answer })).catch(() => {});
      }
    } finally {
      s.running = false;
    }
  }

  // A bot given a color: its project's icon in T3 takes it too (the worker makes the change).
  // Quick picks in a row make one change per project, the last pick, a moment after it.
  const ICON_COLORS = new Set(["gray", "red", "orange", "amber", "yellow", "lime", "green", "emerald", "teal", "cyan", "sky", "blue", "indigo", "violet", "purple", "fuchsia", "pink", "rose"]);
  const colorPicks = new Map(); // thread id -> color
  let colorTimer = null;
  let coloring = false;
  function onProjectColor(key, color) {
    if (typeof key !== "string" || key.length > MAX_KEY_CHARS || !ICON_COLORS.has(color)) return;
    const id = key.slice(key.indexOf(":") + 1);
    if (!id) return;
    colorPicks.delete(id);
    colorPicks.set(id, color);
    while (colorPicks.size > 16) colorPicks.delete(colorPicks.keys().next().value);
    clearTimeout(colorTimer);
    colorTimer = setTimeout(applyColors, 75);
  }
  async function applyColors() {
    if (coloring || disposed) return;
    coloring = true;
    try {
      while (colorPicks.size && !disposed) {
        const [id, color] = colorPicks.entries().next().value;
        colorPicks.delete(id);
        try {
          const done = await data.setProjectColor(id, color);
          if (done?.projectId) log(`project icon: ${color}`);
        } catch (err) {
          log("project icon change failed:", String(err && err.message).slice(0, 200));
        }
      }
    } finally {
      coloring = false;
    }
  }
  undo.push(() => clearTimeout(colorTimer));

  // What t3+ reports it cannot find in T3's page (see src/health.js), with T3's
  // version, so a breaking T3 update is easy to pin down.
  let health = null;
  function onHealth(problems) {
    const list = (Array.isArray(problems) ? problems : [])
      .filter((p) => p && typeof p.feature === "string")
      .slice(0, 20)
      .map((p) => ({ feature: p.feature.slice(0, 80), missing: (Array.isArray(p.missing) ? p.missing : []).filter((m) => typeof m === "string").slice(0, 10).map((m) => m.slice(0, 80)) }));
    const next = JSON.stringify(list);
    if (next === health) return;
    health = next;
    let version = "unknown";
    try { version = t3Version() || version; } catch {}
    const entry = { at: new Date().toISOString(), t3Version: version, problems: list };
    try {
      fs.mkdirSync(path.join(home, "state"), { recursive: true });
      fs.writeFileSync(path.join(home, "state/health.json"), JSON.stringify(entry, null, 1));
    } catch {}
    log(list.length ? `health: ${list.map((p) => p.feature).join(", ")} not found in T3 ${entry.t3Version}` : `health: all features found (T3 ${entry.t3Version})`);
  }

  // The user's keybindings.json (T3's rules for every command: a rule for another command
  // on the same key wins over a thread shortcut, as in T3): t3+ runs T3's thread shortcuts
  // over the open profile's threads. Read as T3 reads it (comments and trailing commas
  // allowed); only each rule's key, command and `when` go to the page. null without the
  // file (T3's defaults apply). Followed as T3 follows it: a change is pushed to the page.
  const keybindingsFile = () => path.join(data.config.t3Home, "userdata", "keybindings.json");
  function threadKeybindings() {
    try {
      let text = fs.readFileSync(keybindingsFile(), "utf8");
      text = text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (m, str) => (str ? m : " "));
      text = text.replace(/("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g, (m, str, bracket) => (str ? m : (bracket ?? "")));
      const all = JSON.parse(text);
      if (!Array.isArray(all)) return null;
      return all
        .filter((b) => b && typeof b.key === "string" && typeof b.command === "string" && b.key.length <= 128 && b.command.length <= 128 && (b.when === undefined || (typeof b.when === "string" && b.when.length <= 1024)))
        .map((b) => (b.when === undefined ? { key: b.key, command: b.command } : { key: b.key, command: b.command, when: b.when }))
        .slice(-1024); // the page keeps T3's last 256 valid ones
    } catch {
      return null;
    }
  }
  // Watched, not polled: the file itself while it is there (an editor's save may put a new file
  // in its place, which is then watched), else its folder until it is there again.
  try {
    const file = keybindingsFile();
    const name = path.basename(file);
    const seen = () => { try { const s = fs.statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return "none"; } };
    let last = seen();
    let watcher = null;
    const onChange = () => {
      const now = seen();
      if (disposed || now === last) return;
      last = now;
      const rules = threadKeybindings();
      for (const page of pages()) Promise.resolve(page.send({ kind: "keybindings", rules })).catch(() => {});
    };
    const follow = () => {
      try { watcher?.close(); } catch {}
      watcher = null;
      if (disposed) return;
      try {
        watcher = fs.watch(file, { persistent: false }, (event) => {
          onChange();
          if (event === "rename") follow();
        });
      } catch {
        try {
          watcher = fs.watch(path.dirname(file), { persistent: false }, (_event, changed) => {
            if (changed && String(changed) !== name) return;
            onChange();
            if (fs.existsSync(file)) follow();
          });
        } catch {}
      }
      const own = watcher;
      own?.on("error", () => { try { own.close(); } catch {} if (watcher === own) watcher = null; });
      // A watch counts once the loop has polled again: a change made before then is looked for once, after.
      setImmediate(() => setImmediate(onChange));
    };
    follow();
    undo.push(() => { try { watcher?.close(); } catch {} watcher = null; });
  } catch {}

  // T3's description of this machine (/.well-known/t3/environment on its local server):
  // its id, its name and what kind of machine it is. Nothing else is kept from it.
  let environmentCache = null;
  async function hostEnvironment() {
    if (environmentCache) return environmentCache;
    try {
      const runtime = JSON.parse(fs.readFileSync(path.join(data.config.t3Home, "userdata", "server-runtime.json"), "utf8"));
      const response = await fetch(`http://127.0.0.1:${Number(runtime.port) || 3773}/.well-known/t3/environment`, { signal: AbortSignal.timeout(1500) });
      const env = await response.json();
      if (typeof env?.environmentId !== "string") return null;
      const short = (v, max) => (typeof v === "string" ? v.slice(0, max) : null);
      environmentCache = { id: short(env.environmentId, 64), label: short(env.label, 64), machine: short(env.platform?.machine, 16) };
      return environmentCache;
    } catch {
      return null; // T3's server not up yet: asked again at the next injection
    }
  }

  // Updates: once a day, the latest release of t3+'s public repository on GitHub. This is
  // the one request t3+ makes off this Mac; it sends nothing but the request, and keeps
  // only the release's version and page (in state/, so a restart does not ask again).
  // When it is newer, the page says so (src/updateNotice.js).
  const RELEASES = "https://api.github.com/repos/arjundgupta/t3plus/releases/latest";
  const UPDATE_FILE = "state/t3plus-update.json";
  const UPDATE_EVERY = 24 * 60 * 60 * 1000;
  let release = null;
  try {
    const saved = JSON.parse(read(UPDATE_FILE) || "null");
    if (saved && typeof saved.latest === "string") release = saved;
  } catch {}
  const releaseForPage = () => (release ? { latest: release.latest, url: release.url ?? null } : null);
  let checking = false;
  async function checkForUpdate() {
    if (disposed || checking || (release && Date.now() - (release.checkedAt || 0) < UPDATE_EVERY)) return;
    checking = true;
    try {
      const response = await fetch(RELEASES, { headers: { accept: "application/vnd.github+json", "user-agent": "t3plus" }, signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      const latest = String(body?.tag_name ?? "").replace(/^v/, "");
      if (!/^\d+\.\d+\.\d+$/.test(latest)) throw new Error("no version in the latest release");
      const url = typeof body.html_url === "string" && body.html_url.startsWith("https://github.com/") ? body.html_url : null;
      release = { latest, url, checkedAt: Date.now() };
      fs.mkdirSync(path.join(home, "state"), { recursive: true });
      fs.writeFileSync(path.join(home, UPDATE_FILE), JSON.stringify(release));
      if (disposed) return;
      const info = releaseForPage();
      for (const page of pages()) Promise.resolve(page.send({ kind: "update", info })).catch(() => {});
    } catch (e) {
      log("update check failed:", String(e && e.message).slice(0, 120)); // tried again at the next tick
    } finally {
      checking = false;
    }
  }
  // A little after start (t3+ is drawn first), then every few hours: a day after the last check.
  const firstCheck = setTimeout(checkForUpdate, 20 * 1000);
  const updateTicks = setInterval(checkForUpdate, 3 * 60 * 60 * 1000);
  firstCheck.unref?.();
  updateTicks.unref?.();
  undo.push(() => { clearTimeout(firstCheck); clearInterval(updateTicks); });

  // Older installs kept the bot list on disk for the Python publisher.
  try { fs.rmSync(path.join(home, "state/bot-keys.json"), { force: true }); } catch {}

  return {
    version: VERSION,
    FEEDS,
    bundle: () => readBundle(home),
    read,
    data,
    hostEnvironment,
    /**
     * The page's boot object and the feeds' times it carries. The times are taken before the
     * feeds are read: a publish that lands while the page is being injected is then seen as
     * newer and pushed (recorded after, its time was marked as delivered with the older text).
     */
    boot(environment) {
      const feedTimes = Object.fromEntries(Object.entries(FEEDS).map(([kind, feed]) => [kind, mtime(feed.file)]));
      const dataUrl = (text) => (text ? `data:image/svg+xml;base64,${Buffer.from(text).toString("base64")}` : "");
      let t3 = null;
      try { t3 = t3Version() || null; } catch {}
      // t3Version: T3's own version ("0.1.15-nightly.20261206.5838"), for page code that follows
      // what a T3 build does (its key rules); "unknown" when the loader could not tell.
      const boot = { version: VERSION, t3Version: t3, sampleUrl: dataUrl(read("dist/sample-spectrum.svg") || ""), sampleLightUrl: dataUrl(read("dist/sample-spectrum-light.svg") || ""), feeds: feeds(), environment, update: releaseForPage(), keybindings: threadKeybindings() };
      // progress: the text boot.feeds carries, recorded as handed over in delivered().
      return { boot, feedTimes: { ...feedTimes, progress: boot.feeds.progress } };
    },
    /** The page now holds the feeds `boot()` read, as of these times. */
    delivered(id, feedTimes) {
      for (const kind of Object.keys(FEEDS)) pushed.set(`${id}:${kind}`, feedTimes[kind]);
      if (Object.hasOwn(feedTimes, "progress")) pushedProgress.set(id, feedTimes.progress);
    },
    /** A page went away: everything kept about it goes too. */
    forget(id) {
      keysByPage.delete(id);
      searches.delete(id);
      pushedProgress.delete(id);
      for (const kind of Object.keys(FEEDS)) pushed.delete(`${id}:${kind}`);
    },
    onNote,
    publish,
    pushFeeds,
    progress,
    debug: () => ({ lastRun: Object.fromEntries(lastRun), running: [...running], botKeys, health: health && JSON.parse(health) }),
    get disposed() { return disposed; },
    dispose() {
      disposed = true;
      for (const fn of undo.splice(0)) { try { fn(); } catch {} }
    },
  };
}

module.exports = { createHub, readBundle };
