import { SIDEBAR_ROW_PREFIX, STORAGE_KEYS, T3PLUS, T3_ATTRS, T3_SELECTORS } from "./config.js";
import { createNavigation } from "./navigation.js";
import { themeStamp } from "./color.js";
import { LOOK, setLook } from "./composer.js";
import { findSidebarInner, readRowTitle, threadKeyFromPath } from "./sidebar.js";
import { readRowStatus } from "./statusView.js";
import { commandFor, isMac, isStepCommand, isThreadCommand, labelFor, newerT3, resolveRules, threadTarget } from "./threadShortcuts.js";
import { PROFILE_ICONS, profileIconSvg } from "./profileIcons.js";

// Profiles, like Dia's (or Arc's spaces): each one shows a set of the sidebar's
// project folders. A row of small dots at the bottom of the sidebar says which
// one is open: click a dot, or swipe sideways with two fingers on the sidebar,
// to switch. A swipe previews the next list under the fingers. A click or key
// switches directly. Drag a project folder's header and the dots open into named
// chips: drop it on one to move the project there, or on "New" to start a new
// profile with it. Right-click (or double-click) a dot to rename or delete it.
// Everything is local to t3+: T3's projects and folders are only hidden or shown.
//
// Ctrl+Shift+1..9 opens profile 1..9. Each profile has a color, worn by its dot and its
// name pill, and a sky color of its own for T3's night sky over the list (nightly builds).
//
// Each profile keeps its own open thread: switching to a profile opens the thread
// last open in it (else its most recent one), and opening a thread that belongs to
// another profile (⌘K, a link, search) switches to that profile.
//
// Stored (STORAGE_KEYS.profiles): { active, list: [{ id, name, color, sky, icon? }], projects: { projectKey: profileId },
// last?: { profileId: threadKey }, adopted? }.
// The projects there when profiles started keeping track belong to the first
// profile; one added later joins the profile that was open (placeNew).

const { folder: FOLDER_PREFIX, shelf: SHELF_PREFIX } = SIDEBAR_ROW_PREFIX;
/** The project of a folder header row (T3_SELECTORS.folderHeader). */
const folderProject = (header) => header.getAttribute(T3_ATTRS.sidebarRow).slice(FOLDER_PREFIX.length);
/** A thread row's data-sidebar-parent, "" when it has none. */
const rowParentOf = (el) => el?.getAttribute(T3_ATTRS.sidebarParent) ?? "";
// On the rows of the other profiles (hidden, and inert).
const OFF_ATTR = "data-t3plus-profile-off";
const THREAD_KEY = /^[^:\s]+:\S{1,300}$/;
// Statuses that mean a thread is active right now: the most recent of a profile's threads.
// statusView.js reads them (readRowStatus): T3's word on a row, else its status icon (T3 in
// another language), else what the row last showed; anything else is no status here.
const ACTIVE_STATUSES = new Set(["working", "preparing", "goal", "waiting", "approval", "input", "request", "woke"]);
// Newer T3 builds list unsent drafts above the threads and number them first.
const { draft: DRAFT_PREFIX } = SIDEBAR_ROW_PREFIX;
const DRAFT_ROW = `[${T3_ATTRS.sidebarRow}^="${DRAFT_PREFIX}"]`;
// The slot T3 puts a row's jump hint in (one selector or several).
const ROW_STATUS_SLOT = [].concat(T3_SELECTORS.rowStatusSlot).join(", ");
// T3's shortcut recorder (Settings > Keybindings, a script's key): a key pressed there is being
// recorded. (Read from config.js when it lists it.)
const KEYBINDING_CAPTURE = T3_SELECTORS.keybindingCapture ?? null;
// A confirmation (T3's, or t3+'s own What's New sheet): the newer builds run none of these keys
// from inside one.
const CONFIRMATION = '[role="alertdialog"]';
// t3+'s own sheet over the page (What's New): it takes the keys while it is open.
const OWN_SHEET = `[${T3PLUS.ownedAttr}][aria-modal="true"]`;
// How long after send and go to the next thread (Cmd+Enter) T3's move to the next thread is
// still taken for that key's: T3 moves once the send's uploads and round trips are done (and,
// while dictating, the transcription).
const SEND_NEXT_MS = 30000;
const MAX_PROFILES = 9;
const MAX_PROJECTS = 1000;
// When profiles first keep track, the projects T3 shows in this long (it may render
// them over a few moments) are the existing ones and go to the first profile.
const ADOPT_GRACE_MS = 10_000;
const SWIPE_PX = 70;
/** Dot colors. "default" is T3's foreground (the dots' plain white/gray). */
export const PROFILE_COLORS = Object.freeze({
  default: null,
  blue: "#3b82f6",
  purple: "#8b5cf6",
  pink: "#ec4899",
  red: "#ef4444",
  orange: "#f97316",
  yellow: "#eab308",
  green: "#22c55e",
  teal: "#14b8a6",
});
const COLOR_ORDER = ["default", "blue", "purple", "green", "orange", "pink", "teal", "yellow", "red"];
// A profile's colors (its dot, the sidebar's sky) are each one of PROFILE_COLORS' names,
// or a custom "#rrggbb" made in Settings → t3+. Its glow and chat bubble colors are its
// settings (the profile's scope, settingsScopes.js), like everything else in Settings.
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const isColorValue = (v) => typeof v === "string" && (Object.hasOwn(PROFILE_COLORS, v) || HEX_COLOR.test(v));
const colorOf = (v, fallback) => (isColorValue(v) ? v.toLowerCase() : fallback);

/** A stored color as "#rrggbb" (null for "default"). */
export function profileHex(value) {
  if (typeof value !== "string") return null;
  if (Object.hasOwn(PROFILE_COLORS, value)) return PROFILE_COLORS[value];
  return HEX_COLOR.test(value) ? value.toLowerCase() : null;
}

/** The OKLCH hue (degrees) of a "#rrggbb". */
export function oklchHue(hex) {
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(Number.parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360;
}

/** The turn (degrees, the short way round) from a sky of hue `base` to the color `value`; null for default. */
export function skyTurn(value, base) {
  const hex = profileHex(value);
  if (!hex) return null;
  return ((((oklchHue(hex) - base) % 360) + 540) % 360) - 180;
}

export function normalizeProfiles(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  const seen = new Set();
  const list = (Array.isArray(value.list) ? value.list : [])
    .filter((p) => p && typeof p.id === "string" && /^[a-z0-9-]{1,40}$/i.test(p.id))
    // One entry per id (a hand-edited backup can repeat one): a second made a second dot
    // for the same profile, and deleting either deleted both.
    .filter((p) => !seen.has(p.id) && seen.add(p.id))
    .slice(0, MAX_PROFILES)
    .map((p, i) => ({
      id: p.id,
      name: String(p.name ?? "").replace(/\s+/g, " ").trim().slice(0, 32) || "Profile",
      color: colorOf(p.color, COLOR_ORDER[i % COLOR_ORDER.length]),
      // The sidebar's sky (the same choices); default: T3's own.
      sky: colorOf(p.sky, "default"),
      ...(Object.hasOwn(PROFILE_ICONS, p.icon ?? "") ? { icon: p.icon } : {}),
    }));
  if (!list.length) list.push({ id: "main", name: "Main", color: "default", sky: "default" });
  const ids = new Set(list.map((p) => p.id));
  const projects = {};
  // First-profile entries are kept too: a project in the map is one t3+ has placed,
  // and a project not in it is new (placeNew). Most recently placed last: past the cap
  // the oldest go (t3+'s own saves make room first, roomFor).
  for (const [key, id] of Object.entries(value.projects && typeof value.projects === "object" ? value.projects : {}).slice(-MAX_PROJECTS)) {
    if (typeof key === "string" && key.length <= 400 && ids.has(id)) projects[key] = id;
  }
  const last = {};
  for (const [id, thread] of Object.entries(value.last && typeof value.last === "object" ? value.last : {})) {
    if (ids.has(id) && typeof thread === "string" && THREAD_KEY.test(thread)) last[id] = thread;
  }
  return {
    active: ids.has(value.active) ? value.active : list[0].id,
    list,
    projects,
    ...(Object.keys(last).length ? { last } : {}),
    ...(value.adopted === true ? { adopted: true } : {}),
  };
}

/** `obj[key]` when it is the object's own (a key like "constructor" is no inherited function). */
const getOwn = (obj, key) => (obj && Object.hasOwn(obj, key) ? obj[key] : undefined);

/** The profile a project folder belongs to. */
export function profileOf(state, projectKey) {
  return getOwn(state.projects, projectKey) ?? state.list[0].id;
}

/**
 * How far an animation has eased along its keyframes (0..1), as the browser has it (no
 * style read); one that has ended, or a stand-in that cannot say: 1.
 */
const eased = (anim) => anim?.effect?.getComputedTiming?.().progress ?? 1;

// The units of the age T3 shows on a row, in minutes: its English ones, and those it writes
// in its other languages (its catalogs: "5 Min.", "3 j", "2 д", "3時間").
const AGE_UNITS = new Map(
  [
    [1 / 60, ["s", "с", "秒", "초"]],
    [1, ["m", "min", "Min.", "мин", "分", "분", "分钟"]],
    [60, ["h", "Std.", "ч", "時間", "시간", "小时"]],
    [1440, ["d", "T.", "j", "д", "日", "일", "天"]],
    [10080, ["w"]],
    [43200, ["mo"]],
    [525600, ["y"]],
  ].flatMap(([minutes, units]) => units.map((unit) => [unit, minutes])),
);
/** "17h" / "3d" / "5 min" -> minutes; null for anything else (a unit it does not know included). */
function ageMinutes(text) {
  const m = /^(\d+)\s*(\S{1,4})$/u.exec(String(text).trim());
  const unit = m ? AGE_UNITS.get(m[2]) : undefined;
  return unit === undefined ? null : Number(m[1]) * unit;
}

/**
 * deps: win, doc, area + changedEvent (storage), isEnabled(), isDemo(),
 *   onShown(id)   the profile on screen changed: the app draws its settings,
 *   onChange()    profiles loaded or changed (Settings follows),
 *   onDelete(id)  a profile was deleted here (its settings go with it),
 *   scoped?       { get(profileId, path), set(profileId, path, value | null) }: a profile's own
 *                 settings (its glow and bubble colors in the dot's editor), settingsScopes.js,
 *   trackpad?     { onBegin(fn), onEnd?(fn) -> unsubscribe }: T3's reports of each touch on the
 *                 trackpad, and of its end (the fingers lifted and the momentum over),
 *   threadKeybindings()  the rules of the user's keybindings.json (null without the file),
 *   t3Version()   T3's version as the loader read it ("0.1.15-nightly.20261206.5838"; null or
 *                 "unknown" when it could not): which of T3's key rules apply.
 */
export function createProfiles({ win, doc, area, changedEvent, isEnabled = () => true, isDemo = () => false, onShown = null, onChange = null, onDelete = null, scoped = null, trackpad = null, threadKeybindings = () => null, t3Version = () => null }) {
  // Screenshot mode: profile names are the user's own words ("Acme work"), so the
  // dots, chips and name pill say "Profile 1", "Profile 2". The rename field,
  // opened on purpose, keeps the real name.
  const shownName = (p, i) => (isDemo() ? `Profile ${i + 1}` : p.name);
  let state = normalizeProfiles(null);
  let loaded = false;
  let running = false; // between start() and stop(): a load that lands after stop() changes nothing
  const key = STORAGE_KEYS.profiles;

  // Storage changes seen so far: a load that read before one of them is stale.
  let changes = 0;
  async function load() {
    const seen = changes;
    const stored = (await area.get(key))?.[key];
    if (!running) return;
    if (changes === seen) {
      // (else onChanged has the newer one)
      state = normalizeProfiles(stored);
      storedJson = stored === undefined ? null : JSON.stringify(state);
    }
    loaded = true;
    sync();
    onChange?.();
  }
  let saving = Promise.resolve();
  // This window's writes not yet seen coming back (their JSON). Its own echo is not news
  // from another window: taken as such, an older write's echo undid a newer save, which
  // the queued write then lost for good.
  const echoes = [];
  // What storage holds now, as far as this window knows: a write of the same is skipped
  // (storage reports no change for it, so its echo would never come back and would stay
  // to swallow another window's write of that value).
  let storedJson = null;
  function write() {
    const value = normalizeProfiles(state); // its JSON is the echo's (key order and all)
    const json = JSON.stringify(value);
    if (json === storedJson) return Promise.resolve();
    const before = storedJson;
    storedJson = json;
    echoes.push(json);
    if (echoes.length > 20) echoes.shift();
    // Turned down (T3's storage full, an extension reloaded under this copy; thrown or
    // rejected): storage still holds what it did, and no echo of this is coming. Taken as
    // stored, the next save of the same was skipped and lost.
    return new Promise((resolve) => resolve(area.set({ [key]: value }))).catch((error) => {
      if (storedJson === json) storedJson = before;
      const echo = echoes.lastIndexOf(json);
      if (echo >= 0) echoes.splice(echo, 1);
      throw error;
    });
  }
  function save(next) {
    state = normalizeProfiles(next);
    saving = saving.catch(() => {}).then(write); // queued first: a check that throws loses no save
    // Most callers do not wait for it. A write storage turns down is not lost (the next save
    // of the same state writes it), so it is no unhandled rejection either; a caller that
    // waits still sees it.
    saving.catch(() => {});
    sync();
    onChange?.();
    return saving;
  }
  const onChanged = (changes_, areaName) => {
    if (!running || (areaName && areaName !== "local")) return;
    if (!changes_?.[key]) return;
    changes += 1;
    const next = normalizeProfiles(changes_[key].newValue);
    const json = JSON.stringify(next);
    storedJson = json;
    // This window's own save coming back (the latest, or an older one): nothing to redo.
    const own = echoes.indexOf(json);
    if (own >= 0) {
      echoes.splice(0, own + 1);
      return;
    }
    if (json === JSON.stringify(state)) return;
    // During a preview, keep any recent thread notes not yet written by persistSoon().
    state = slide ? normalizeProfiles({ ...next, last: { ...(next.last ?? {}), ...(state.last ?? {}) } }) : next;
    sync();
    onChange?.();
  };

  // ---------- The dots ----------
  const bar = doc.createElement("div");
  bar.className = "t3plus-profiles";
  bar.setAttribute(T3PLUS.ownedAttr, "");
  // A toolbar of buttons (the open profile pressed), not a tablist: "New" and the
  // rename editor are no tabs. Arrow keys move between the dots (onDotKey).
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "t3+ profiles");
  // The name shown on a switch is announced too.
  const name = doc.createElement("div");
  name.className = "t3plus-profiles-name";
  name.setAttribute(T3PLUS.ownedAttr, "");
  name.setAttribute("role", "status");
  const dots = doc.createElement("div");
  dots.className = "t3plus-profiles-dots";
  dots.setAttribute("role", "toolbar");
  dots.setAttribute("aria-label", "Profiles");
  bar.append(name, dots);
  let dotsSignature = "";
  let tabShown = null; // the profile the Tab stop was last given to

  function renderDots() {
    const signature = JSON.stringify([state.list, dragging ? 1 : 0, isDemo()]);
    const shown = state.active;
    flashName(shown);
    if (signature === dotsSignature) {
      // Only the open profile changed: the dots stay (a rebuild dropped keyboard focus).
      // The Tab stop goes to the open profile (a switch moves it), but not back while the
      // arrows move it around the dots.
      const roving = dots.contains(doc.activeElement) && shown === tabShown;
      tabShown = shown;
      for (const dot of dots.querySelectorAll(".t3plus-profile-dot")) {
        const on = dot.dataset.profile === shown;
        if (!dot.classList.contains("t3plus-profile-add") && dot.getAttribute("aria-pressed") !== String(on)) dot.setAttribute("aria-pressed", String(on));
        if (!roving && dot.tabIndex !== (on ? 0 : -1)) dot.tabIndex = on ? 0 : -1;
      }
      return;
    }
    dotsSignature = signature;
    tabShown = shown;
    dots.replaceChildren();
    for (const [i, p] of state.list.entries()) {
      const dot = doc.createElement("button");
      dot.type = "button";
      dot.className = "t3plus-profile-dot";
      dot.setAttribute(T3PLUS.ownedAttr, "");
      dot.setAttribute("aria-pressed", String(p.id === shown));
      // One stop in the Tab order (the open profile); arrows reach the rest.
      dot.tabIndex = p.id === shown ? 0 : -1;
      const name = shownName(p, i);
      dot.setAttribute("aria-label", `${name} (profile ${i + 1})`);
      dot.setAttribute("aria-keyshortcuts", i < 9 ? `Control+Shift+${i + 1}` : "");
      dot.title = i < 9 ? `${name}  ⌃⇧${i + 1}` : name;
      dot.dataset.profile = p.id;
      if (profileHex(p.color)) dot.style.setProperty("--t3plus-profile-color", profileHex(p.color));
      const label = doc.createElement("span");
      label.className = "t3plus-profile-chip";
      label.textContent = name;
      if (p.icon) label.insertAdjacentHTML("afterbegin", profileIconSvg(p.icon, 11));
      dot.append(label);
      dots.append(dot);
    }
    if (state.list.length < MAX_PROFILES) {
      const add = doc.createElement("button");
      add.type = "button";
      add.className = "t3plus-profile-dot t3plus-profile-add";
      add.setAttribute(T3PLUS.ownedAttr, "");
      add.setAttribute("aria-label", "New profile");
      add.tabIndex = -1;
      add.title = "New profile";
      add.dataset.profile = "+new";
      const label = doc.createElement("span");
      label.className = "t3plus-profile-chip";
      label.textContent = "New";
      add.append(label);
      dots.append(add);
    }
  }

  // The open profile's name, always beside the dots, in its color (announced when it
  // changes). T3's sky at the top of the sidebar takes the profile's sky color.
  function flashName(id = state.active) {
    const i = state.list.findIndex((p) => p.id === id);
    if (i < 0) return;
    const p = state.list[i];
    const text = shownName(p, i);
    const shownKey = `${p.icon ?? ""}|${text}`;
    if (name.dataset.shown !== shownKey) {
      name.dataset.shown = shownKey;
      const label = doc.createElement("span");
      label.className = "t3plus-profiles-name-text";
      label.textContent = text;
      name.replaceChildren(label);
      if (p.icon) name.insertAdjacentHTML("afterbegin", profileIconSvg(p.icon, 11));
    }
    const color = profileHex(p.color) ?? "";
    if (name.style.getPropertyValue("--t3plus-profile-color") !== color) {
      if (color) name.style.setProperty("--t3plus-profile-color", color);
      else name.style.removeProperty("--t3plus-profile-color");
    }
    tintSky(p.sky);
    setShown(p.id);
  }
  // The profile on screen: its settings are drawn.
  let shown = null;
  function setShown(id) {
    if (id === shown) return;
    shown = id;
    onShown?.(id);
  }
  /** T3's night art at the top of the sidebar, when this T3 shows it (nightly builds). */
  const nightSky = () => doc.querySelector(T3_SELECTORS.nightSky);
  /** The hue of the theme's own sky (its middle color), read from T3's CSS. */
  // Some themes mix it (color-mix(in oklch, the art's color 38%, the sky's)): the resolved
  // color is read from a probe, once per theme. Only T3's theme counts (color.js
  // themeStamp): taken for a theme change, t3+'s own values on <html> had it probed on
  // every switch, each probe a forced style recalc.
  let skyProbe = null;
  let skyBaseKey = "";
  let skyBaseHue = 278;
  function skyBase() {
    const stamp = themeStamp(doc.documentElement);
    if (stamp === skyBaseKey) return skyBaseHue;
    // From the art's container: on the art itself t3+ has turned the colors already.
    const host = nightSky()?.closest(T3_SELECTORS.skyBackdrop);
    if (!host) return skyBaseHue;
    if (!skyProbe) {
      skyProbe = doc.createElement("span");
      skyProbe.setAttribute(T3PLUS.ownedAttr, "");
      skyProbe.setAttribute("aria-hidden", "true");
      skyProbe.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;color:var(--stage-night-mid)";
    }
    host.parentElement?.append(skyProbe);
    const color = win.getComputedStyle(skyProbe).color;
    skyProbe.remove();
    const m = /oklch\(\s*[\d.]+%?\s+[\d.]+\s+([\d.]+)/i.exec(color);
    const hue = m ? Number.parseFloat(m[1]) : /^#[0-9a-f]{6}$/i.test(color) ? oklchHue(color) : rgbHue(color);
    skyBaseKey = stamp; // also when unreadable: not probed again until the theme changes
    if (Number.isFinite(hue)) skyBaseHue = hue;
    return skyBaseHue;
  }
  /** The OKLCH hue of "rgb(r, g, b)" (how some colors come back computed). */
  function rgbHue(color) {
    const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(color ?? "");
    if (!m) return Number.NaN;
    return oklchHue(`#${[m[1], m[2], m[3]].map((v) => Math.round(Number(v)).toString(16).padStart(2, "0")).join("")}`);
  }
  let skyApplied = "";
  const skyTint = Boolean(win.CSS?.supports?.("color", "oklch(from red l c h)"));
  function tintSky(color) {
    const root = doc.documentElement;
    if (color === null || !skyTint) {
      if (!skyApplied) return;
      skyApplied = "";
      root.removeAttribute("data-t3plus-sky");
      root.removeAttribute("data-t3plus-sky-ready");
      setLook(doc, LOOK.sky, { "--t3plus-sky-turn": null, "--t3plus-sky-mix": null });
      return;
    }
    // The turn from the theme's sky to the profile's sky color, the short way round.
    const t = profileHex(color) ? skyTurn(color, skyBase()) : null; // default: nothing to measure
    const turn = t ?? 0;
    const mix = t === null ? "0" : "1"; // default: T3's sky (a switch to it glides back too)
    const key = `${turn.toFixed(1)}|${mix}`;
    if (key === skyApplied) return; // checked on every DOM check: written only on a change
    const first = !skyApplied;
    skyApplied = key;
    if (!root.hasAttribute("data-t3plus-sky")) root.setAttribute("data-t3plus-sky", "");
    // On the sky itself (composer.js setLook), where the glide runs: on <html>, each
    // switch between two skies restyled the whole page for two values only it reads.
    setLook(doc, LOOK.sky, { ...(t !== null ? { "--t3plus-sky-turn": turn.toFixed(1) } : {}), "--t3plus-sky-mix": mix });
    // Glides between profiles, not in from T3's sky on every load.
    if (first) win.requestAnimationFrame?.(() => skyApplied && root.setAttribute("data-t3plus-sky-ready", ""));
  }

  function nextColor(list) {
    const used = new Set(list.map((p) => p.color));
    return COLOR_ORDER.find((c) => !used.has(c)) ?? COLOR_ORDER[list.length % COLOR_ORDER.length];
  }

  /** "4" for a fourth profile, or the next number no profile is called yet (after a delete). */
  function nextName(list) {
    let n = list.length + 1;
    while (list.some((p) => p.name === String(n))) n += 1;
    return String(n);
  }

  function newProfileId() {
    let id;
    do id = `p${Math.random().toString(36).slice(2, 8)}`;
    while (state.list.some((p) => p.id === id));
    return id;
  }

  /**
   * Switch the live rows in the input event. Give the browser a chance to paint
   * them before T3 mounts the next timeline, which can take several frames.
   * A link already opened the right thread (open: false). Only a swipe has a
   * preview to remove and a direction to remember for the rest of the gesture.
   */
  function switchTo(id, { open = true, add = null, swipeDirection = 0 } = {}) {
    useUp(gesture, swipeDirection);
    if (id === state.active || (!add && !state.list.some((p) => p.id === id))) {
      landNow(); // e.g. a profile removed elsewhere during a swipe
      return;
    }
    finishLanding?.();
    const { el, view } = slide ?? slideSurface();
    const scroller = slide ? slide.scroller : el?.closest(T3_SELECTORS.sidebarScroller);
    const at = slide ? slide.scrollTop : scroller?.scrollTop;
    const landing = swipeDirection && slide?.painted && Math.abs(slide.x + slide.dir * slide.distance) > 2
      ? prepareLanding(slide) : null;
    if (slide) clearSlide(slide);
    if (scroller) scrollTops.set(state.active, at);
    openLater = open && !onThreadPage() ? id : null;

    // A pinned or settled thread belongs to the profile we are leaving too, unless
    // T3 is still on the way to that profile's thread from the one before it.
    const current = currentThread();
    const pending = navigation.pending?.thread ?? pendingThread();
    navigation.cancel();
    if (current && current !== getOwn(state.last, state.active) && (!pending || pending === current) && (threadProfile(current) ?? state.active) === state.active) {
      state = { ...state, last: { ...state.last, [state.active]: current } };
    }
    const target = open && threadFor(id);
    if (target) openAfterPaint(id, target);
    save({ ...state, active: id, list: add ? [...state.list, add] : state.list });
    if (!bar.isConnected) flashName(id);
    view?.show(); // redraw Status now, before restoring its scroll position
    placeList(scroller, id, open, at);
    landing?.();
  }

  // ---------- The profile's own thread ----------
  const routeThread = () => {
    const hash = win.location.hash ?? "";
    return threadKeyFromPath(hash.startsWith("#/") ? hash.slice(1).split(/[?#]/)[0] : win.location.pathname);
  };
  const currentThread = () => routeThread();
  // On a page that is not a thread (Settings, a draft, Usage), switching profiles
  // leaves it open; on a thread or the start page, the profile's thread opens.
  const onThreadPage = () => {
    const hash = win.location.hash ?? "";
    const path = hash.startsWith("#/") ? hash.slice(1).split(/[?#]/)[0] : win.location.pathname;
    return path === "/" || path === "" || routeThread() !== null;
  };
  // What this window last asked T3 to open, until the address shows it. A switch made
  // while T3 is still opening the previous one compares against it, and the late
  // arrival of that previous one is not taken for a thread opened from elsewhere.
  let opening = null; // { thread, at }
  const navigation = createNavigation(win, doc);
  function openAfterPaint(id, thread, row = null) {
    navigation.request({ thread, row, profile: id, valid: () => running && isEnabled() && state.active === id, open: () => navigate(thread) });
  }
  // A switch made where no thread shows (Settings, a draft): coming back to the chat (T3
  // reopens the thread it had) opens the profile's own thread, instead of switching back.
  let openLater = null;
  // thread key -> project key, for threads seen in a folder (their rows go when a
  // folder is collapsed; the profile of a thread opened from there is still known). One
  // seen outside any folder since (settled, snoozed, pinned, T3's flat list) has none.
  const threadProjects = new Map();
  const cssEscape = (v) => (win.CSS?.escape ? win.CSS.escape(v) : String(v).replace(/["\\]/g, "\\$&"));
  const rowOf = (inner, thread) => inner?.querySelector(`${T3_SELECTORS.threadItem}[${T3_ATTRS.threadItem}="${cssEscape(thread)}"] ${T3_SELECTORS.sidebarRow}`) ?? null;
  /** A draft's row ("draft:<id>"), not a copy of t3+'s. */
  const draftRowOf = (inner, key) => [...(inner?.querySelectorAll(`${DRAFT_ROW}[${T3_ATTRS.sidebarRow}="${cssEscape(key)}"]`) ?? [])].find((el) => !el.closest(`[${T3PLUS.ownedAttr}]`)) ?? null;
  /** Whether `inner` shows T3's list of threads (not Settings' own sidebar, a search's results, or no sidebar at all). */
  const listShown = (inner) => Boolean(inner?.querySelector(T3_SELECTORS.projectFolderItem) ?? inner?.querySelector(T3_SELECTORS.threadItem));
  /**
   * The project of a thread row whose data-sidebar-parent is `parent`: its folder's, or, for a
   * row T3 nests under another thread (a fork, a subagent, a side chat), that thread's as
   * sync() last noted it (T3 lists it above the rows nested under it). Null in a shelf or
   * in no folder.
   */
  function parentProject(parent) {
    if (parent.startsWith(FOLDER_PREFIX)) return parent.slice(FOLDER_PREFIX.length);
    return parent && !parent.startsWith(SHELF_PREFIX) ? (threadProjects.get(parent) ?? null) : null;
  }
  /** The profile a thread belongs to, or null for one in no folder (pinned, settled, the flat sidebar). */
  function threadProfile(thread) {
    const row = rowOf(sidebarInner(), thread);
    // Where T3 shows its row, that decides; else the folder it was seen in (collapsed since).
    const project = row ? parentProject(rowParentOf(row)) : (threadProjects.get(thread) ?? null);
    return project === null ? null : profileOf(state, project);
  }
  /** Most recent first: a thread at work or waiting on you, then by the age T3 shows ("17h"), then list order. */
  function recentThreadOf(id) {
    const inner = sidebarInner();
    let best = null;
    for (const item of inner?.querySelectorAll(T3_SELECTORS.threadItem) ?? []) {
      const row = item.querySelector(T3_SELECTORS.sidebarRow);
      const project = parentProject(rowParentOf(row));
      if (project === null || profileOf(state, project) !== id) continue;
      // The status after the title (a title can hold ", "), and the age from T3's slot,
      // never the title itself (a thread titled "3m"). A read only: what a row last showed is
      // the Status view's to keep, and this read has no folder name to tell "Pending" by.
      const { title, titleEl } = readRowTitle(row);
      const status = readRowStatus({ key: item.getAttribute(T3_ATTRS.threadItem), row, ariaLabel: row.getAttribute("aria-label") ?? "", title }, null, null, false);
      let age = ACTIVE_STATUSES.has(status) ? 0 : Infinity;
      if (age) for (const el of row.querySelectorAll("span")) {
        if (el.childElementCount || el === titleEl || el.closest(`[${T3PLUS.ownedAttr}]`)) continue;
        const minutes = ageMinutes(el.textContent);
        if (minutes !== null) {
          age = minutes;
          break;
        }
      }
      if (!best || age < best.age) best = { thread: item.getAttribute(T3_ATTRS.threadItem), age };
    }
    return best?.thread ?? null;
  }
  const pendingThread = () => (opening && Date.now() - opening.at < 1500 ? opening.thread : null);
  /** The thread profile `id` should show, when it is not the one open already (else null). */
  function threadFor(id) {
    // Nothing opens off a thread page, nor is anything judged there: back in the chat it is
    // asked for again (openLater).
    if (!onThreadPage()) return null;
    const inner = sidebarInner();
    let target = getOwn(state.last, id) ?? null;
    if (target) {
      const owner = threadProfile(target);
      // Moved to another profile since, or gone: its folder is open, yet its row is not there.
      const project = threadProjects.get(target);
      // Its row may be missing because its folder is collapsed (then it opens by address),
      // or because T3 shows no list (Settings, a search, a window too narrow for the
      // sidebar): kept. Known folder: that one is open. Unknown (seen in an earlier
      // session): none of the profile's folders is collapsed. Either way the thread is
      // gone: forgotten.
      const gone = !rowOf(inner, target) && listShown(inner) && (project !== undefined
        ? Boolean(inner.querySelector(`[${T3_ATTRS.sidebarRow}="${cssEscape(FOLDER_PREFIX + project)}"][aria-expanded="true"]`))
        : ![...inner.querySelectorAll(`${T3_SELECTORS.folderHeader}[aria-expanded="false"]`)].some((h) => profileOf(state, folderProject(h)) === id));
      if ((owner !== null && owner !== id) || gone) {
        if (gone) {
          const { [id]: _gone, ...rest } = state.last ?? {};
          state = { ...state, last: rest };
          persistSoon();
        }
        target = null;
      }
    }
    target ??= recentThreadOf(id);
    return target !== (pendingThread() ?? currentThread()) ? target : null;
  }
  function openThreadOf(id) {
    const target = threadFor(id);
    if (target) navigate(target);
  }
  function navigate(thread) {
    navigation.cancel();
    // A draft (newer builds number them with the threads) is no thread the address shows:
    // nothing to wait for. Its address is /draft/<id>, as the one built below.
    const draft = thread.startsWith(DRAFT_PREFIX);
    if (!draft) opening = { thread, at: Date.now() };
    const row = draft ? draftRowOf(sidebarInner(), thread) : rowOf(sidebarInner(), thread);
    // A row in another profile (or under the Status view) is still inert here.
    // Lift our own inert attributes just for T3's click.
    const lifted = row ? ownInert(row) : null;
    if (lifted) {
      for (const el of lifted) el.removeAttribute("inert");
      try {
        row.click(); // T3's own navigation, as if clicked
      } finally {
        for (const el of lifted) el.setAttribute("inert", "");
      }
      return;
    }
    // Not in the list (its folder is collapsed): by its address.
    const i = thread.indexOf(":");
    const path = `/${encodeURIComponent(thread.slice(0, i))}/${encodeURIComponent(thread.slice(i + 1))}`;
    if ((win.location.hash ?? "").startsWith("#/")) win.location.hash = `#${path}`;
    else {
      win.history.pushState(win.history.state, "", path);
      win.dispatchEvent(new win.PopStateEvent("popstate", { state: win.history.state }));
    }
  }
  /** The inert ancestors of a row, when t3+ set every one of them (else null: T3's own). */
  function ownInert(row) {
    const lifted = [];
    for (let el = row.closest("[inert]"); el; el = el.parentElement?.closest("[inert]") ?? null) {
      if (!el.hasAttribute(OFF_ATTR) && !el.hasAttribute("data-t3plus-status-hidden")) return null;
      lifted.push(el);
    }
    return lifted;
  }
  // A thread opened from anywhere (⌘K, a link, search, the sidebar): remembered for
  // its profile, and when it belongs to another profile, that profile opens.
  let routeSeen = null;
  let routeSettled = false;
  function followRoute() {
    // The old address is still on screen for the sidebar's first frame.
    // It must not pull the user back if its row was only just mounted.
    if (navigation.pending?.from === win.location.href) return;
    const thread = currentThread();
    if (thread !== routeSeen) {
      routeSeen = thread;
      routeSettled = false;
    }
    if (!thread || routeSettled || slide) return;
    const owner = threadProfile(thread);
    if (owner === null) return; // pinned, settled, not rendered yet: decided when known
    routeSettled = true;
    // One this window opened for a switch: not a thread opened from elsewhere. Only the
    // newest such request counts as current; an older one landing late is overtaken.
    const own = pendingThread();
    // T3's next thread after send and go to the next thread, in another profile: the open
    // profile's next one opens instead (nothing is noted for the other profile). Where T3's
    // router holds that move back first (holdSend), a move it let through is no such one.
    if (owner !== state.active && !own && !unblockSend && followSend(thread)) return;
    dropNote();
    if (openLater !== null) {
      const wanted = openLater;
      openLater = null;
      if (wanted === state.active && owner !== state.active && !(opening && opening.thread === thread)) {
        openThreadOf(state.active);
        return;
      }
    }
    if (own && own !== thread) return;
    if (own) opening = null;
    if (getOwn(state.last, owner) !== thread) {
      state = { ...state, last: { ...(state.last ?? {}), [owner]: thread } };
      persistSoon();
    }
    // One this window opened for a switch that a later switch overtook (it opened no
    // thread of its own, or not yet): no switching back to it.
    if (owner !== state.active && !own) switchTo(owner, { open: false });
  }
  // The open thread is written down a moment later, not on every navigation.
  let persistTimer = null;
  function persistSoon() {
    win.clearTimeout(persistTimer);
    persistTimer = win.setTimeout(() => {
      persistTimer = null;
      if (!running) return;
      saving = saving.catch(() => {}).then(write);
      saving.catch(() => {}); // turned down: written with the next save (as in save())
    }, 400);
  }

  // ---------- Swipe preview ----------
  // The next profile's rows move with the fingers. As soon as a swipe commits,
  // the live, clickable list takes over. Only a cancelled swipe animates back.
  const SLIDE_GAP = 12;
  const SLIDE_EASE = "cubic-bezier(0.25, 1, 0.5, 1)";
  const SLIDING_ATTR = "data-t3plus-profile-sliding";
  // Nothing in the copy can be found, focused or clicked: T3's and t3+'s own lookups
  // (rows, folders, ids, the Status view's threads) find the real one only.
  // data-sidebar-parent stays (styles).
  const COPY_DROP = ["id", T3_ATTRS.threadItem, "data-testid", T3_ATTRS.sidebarRow, T3PLUS.statusThreadAttr, "tabindex", "aria-controls", "aria-labelledby", "aria-describedby", "aria-owns", "aria-activedescendant"];
  const DROPPED = new Set(COPY_DROP);
  const HAS_DROPPED = COPY_DROP.map((name) => `[${name}]`).join(", ");
  let slide = null;
  // Each profile's place in the list (this window only): back to where you were.
  const scrollTops = new Map();
  const reducedMotion = () => Boolean(win.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  // The app's own view in T3's list's place, when it has one (setSlideView).
  let slideView = null;
  /** What a switch slides: the app's view while it shows (the Status view), else T3's list. */
  function slideSurface() {
    const own = slideView?.element() ?? null;
    return own ? { el: own, view: slideView } : { el: folderList(), view: null };
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  // Past the first or last profile there is nothing to go to: like Dia, the list only
  // nudges, a few px against stiff resistance and never more than RUBBER_MAX_PX, and
  // settles back. (Up to a third of its width, and then half, was a long pull to nowhere.)
  const RUBBER_GIVE = 0.4;
  const RUBBER_MAX_PX = 24;
  // ...and settles back unhurried: timed by its few px it took the shortest slide, 120 ms.
  const RUBBER_BACK_MS = 340;
  const rubber = (x) => Math.sign(x) * (1 - 1 / ((Math.abs(x) * RUBBER_GIVE) / RUBBER_MAX_PX + 1)) * RUBBER_MAX_PX;
  const unrubber = (x) => {
    const k = 1 / Math.max(0.05, 1 - Math.abs(x) / RUBBER_MAX_PX) - 1;
    return (Math.sign(x) * k * RUBBER_MAX_PX) / RUBBER_GIVE;
  };

  /** Starts a slide toward profile `id` (null: none that way, the list only gives). */
  function beginSlide(id, dir) {
    finishLanding?.();
    const { el, view } = slideSurface();
    const group = el?.parentElement;
    if (!el?.animate || !group || reducedMotion() || el.checkVisibility?.() === false) return null;
    // Everything measured before anything is written: each read after a write was a
    // forced style recalc (and layout) of its own.
    const box = el.getBoundingClientRect();
    if (!(box.width > 0)) return null;
    const outer = group.getBoundingClientRect();
    const scroller = el.closest(T3_SELECTORS.sidebarScroller);
    const placed = win.getComputedStyle(group).position !== "static";
    const s = {
      // `el`: what slides out (T3's list, or the app's `view` in its place).
      id: null, dir, el, view, group, scroller, ghost: null, anims: [], timer: null,
      phase: "drag",
      pairs: [], copies: new Map(), watch: null, changed: new Set(), redraw: null,
      left: box.left - outer.left - group.clientLeft, top: box.top - outer.top - group.clientTop,
      width: box.width, height: el.offsetHeight, distance: Math.round(box.width) + SLIDE_GAP,
      // Read before any preview writes. Only later wheel events need to read it again.
      scrollTop: scroller?.scrollTop ?? 0,
      x: 0, y: 0, raw: 0, v: 0, moves: [], position: null,
    };
    group.setAttribute(SLIDING_ATTR, "");
    if (!placed) {
      s.position = group.style.position;
      group.style.position = "relative";
    }
    el.style.willChange = "transform";
    if (view) view.hold(); // it goes out as it is
    else {
      // A row shown in the copy that changes while it slides (T3 moves the open-thread
      // highlight; the app draws the profile's own bot look): its copy follows (refreshCopy).
      s.watch = win.MutationObserver ? new win.MutationObserver((records) => noteChanges(s, records)) : null;
      s.watch?.observe(el, { subtree: true, childList: true, attributes: true, characterData: true });
    }
    slide = s;
    s.frame = win.requestAnimationFrame?.(() => { s.painted = true; });
    setTarget(s, id, dir);
    return s;
  }
  /** The profile coming in from side `dir`: a copy of the list (or the app's view) as it would show. */
  function setTarget(s, id, dir) {
    // The changes so far are the copy's going out (each kept copy has its own).
    noteChanges(s, s.watch?.takeRecords() ?? []);
    if (s.ghost) s.copies.set(s.id, { ghost: s.ghost, pairs: s.pairs, changed: s.changed, redraw: s.redraw });
    s.ghost?.remove();
    s.ghost = null;
    s.pairs = [];
    s.changed = new Set();
    s.redraw = null;
    s.id = id;
    s.dir = dir;
    if (!id) return;
    // Back and forth across the start of a swipe: the copy made the first time, with
    // what changed in its rows while another was shown.
    const kept = s.copies.get(id);
    if (kept) {
      s.ghost = kept.ghost;
      s.pairs = kept.pairs;
      s.changed = kept.changed;
      s.redraw = kept.redraw;
      s.group.append(s.ghost);
      refreshCopy(s);
      return;
    }
    const ghost = s.view ? viewCopy(s, id) : listCopy(s, id);
    unfind(ghost);
    ghost.setAttribute(T3PLUS.ownedAttr, "");
    ghost.setAttribute("data-t3plus-profile-next", "");
    ghost.setAttribute("aria-hidden", "true");
    ghost.setAttribute("inert", "");
    ghost.removeAttribute("style");
    Object.assign(ghost.style, {
      position: "absolute", left: `${s.left}px`, top: `${s.top}px`, width: `${s.width}px`,
      minHeight: `${s.height}px`, margin: "0", pointerEvents: "none", willChange: "transform",
    });
    s.group.append(ghost);
    s.ghost = ghost;
  }
  /** T3's list as profile `id` shows it: its rows, each paired with its copy (refreshCopy). */
  function listCopy(s, id) {
    const ghost = s.el.cloneNode(false);
    // The rows that profile shows; the others (most of the list) as empty hidden
    // stand-ins, so first-child and sibling styles come out as in the real list.
    for (const item of s.el.children) {
      if (shownIn(item, id)) {
        const copy = copyItem(item, true);
        s.pairs?.push([item, copy]); // only the incoming preview follows live updates
        ghost.append(copy);
      } else {
        const stub = item.cloneNode(false);
        unfind(stub);
        stub.setAttribute(OFF_ATTR, "");
        ghost.append(stub);
      }
    }
    return ghost;
  }
  /** The app's view as profile `id` shows it, drawn by the app (and again by `redraw`). */
  function viewCopy(s, id) {
    const { element, redraw } = s.view.copyFor(id);
    s.redraw = redraw;
    unfindInside(element);
    return element;
  }
  /** The project a row of the list belongs to: a folder's, or a thread's in a folder (directly or nested under one of its threads; else null). */
  function rowProject(item) {
    if (item.matches(T3_SELECTORS.projectFolderItem)) {
      const header = item.querySelector(T3_SELECTORS.folderHeader);
      return header ? folderProject(header) : null;
    }
    if (!item.matches(T3_SELECTORS.threadItem)) return null;
    return parentProject(rowParentOf(item.querySelector(T3_SELECTORS.rowParent)));
  }
  // Rows of no project (pinned and settled threads, headings) show in every profile.
  const shownIn = (item, id) => {
    const project = rowProject(item);
    return project === null || profileOf(state, project) === id;
  };
  /** Drops what lets `el` itself be found, focused or clicked (COPY_DROP). */
  function unfind(el) {
    const { attributes } = el;
    for (let i = attributes.length - 1; i >= 0; i -= 1) if (DROPPED.has(attributes[i].name)) el.removeAttribute(attributes[i].name);
  }
  /** The same for everything inside `root`: only the elements that carry one of them (most carry none). */
  function unfindInside(root) {
    for (const el of root.querySelectorAll(HAS_DROPPED)) unfind(el);
  }
  /** A row of the list (a folder, a thread, a heading) as it shows in the profile coming in (`shown`: it is one of its). */
  function copyItem(item, shown) {
    const copy = item.cloneNode(true);
    copy.toggleAttribute(OFF_ATTR, !shown);
    unfind(copy);
    unfindInside(copy);
    return copy;
  }
  /** Marks the rows of the list a change happened in (the slide's watch reports it), for
   *  the copy shown and the ones kept from earlier in the swipe. */
  function noteChanges(s, records) {
    for (const record of records) {
      let el = record.target;
      while (el && el.parentNode !== s.el) el = el.parentNode;
      if (!el) continue;
      s.changed.add(el);
      for (const kept of s.copies.values()) kept.changed.add(el);
    }
  }
  /** What the copy shows changed (T3 moved the open-thread highlight as the thread opened
   *  mid-slide; the profile's own settings decorated a row another way): a row shown in it
   *  is copied again, so the real list takes over with nothing on it changing. */
  function refreshCopy(s) {
    if (s.redraw) {
      // A copy of the app's view: the app draws it again, its new parts unfindable too.
      if (s.redraw()) unfindInside(s.ghost);
      return;
    }
    noteChanges(s, s.watch?.takeRecords() ?? []);
    if (!s.changed.size) return;
    // Screenshot mode covers T3's text after this check: a fresh copy could show it.
    if (!isDemo()) {
      for (const pair of s.pairs) {
        const [item, copy] = pair;
        if (!s.changed.has(item) || !item.isConnected) continue;
        pair[1] = copyItem(item, shownIn(item, s.id));
        copy.replaceWith(pair[1]);
      }
    }
    s.changed.clear();
  }
  const shift = (x, y = 0) => `translate3d(${x}px, ${y}px, 0)`;
  function placeSlide(s) {
    s.el.style.transform = shift(s.x);
    if (s.ghost) s.ghost.style.transform = shift(s.x + s.dir * s.distance, s.y);
  }
  // A release partway across used to jump the remaining distance in one
  // frame. Move the real, already clickable list from the preview's position.
  // Only the outgoing rows need a temporary, inert copy during the handoff.
  let finishLanding = null;
  function prepareLanding(s) {
    const { el, group, dir, distance, x, y } = s;
    const offset = x + dir * distance;
    const outgoing = s.view ? el.cloneNode(true) : listCopy({ el }, state.active);
    if (s.view) unfindInside(outgoing);
    unfind(outgoing);
    outgoing.setAttribute(T3PLUS.ownedAttr, "");
    outgoing.setAttribute("data-t3plus-profile-next", "");
    outgoing.setAttribute("aria-hidden", "true");
    outgoing.setAttribute("inert", "");
    outgoing.style.cssText = s.ghost.style.cssText;
    outgoing.style.transform = shift(x, -y);
    return () => {
      if (!el.isConnected || el.parentElement !== group) return;
      group.setAttribute(SLIDING_ATTR, "");
      if (s.position !== null) group.style.position = "relative";
      group.append(outgoing);
      const duration = Math.round(clamp(Math.abs(offset) / Math.max(1.4, Math.abs(s.v)), 55, 115));
      const options = { duration, easing: SLIDE_EASE, fill: "both" };
      const enter = el.animate([{ transform: shift(offset) }, { transform: shift(0) }], options);
      const leave = outgoing.animate([{ transform: shift(x, -y) }, { transform: shift(-dir * distance, -y) }], options);
      const done = () => {
        if (finishLanding !== done) return;
        finishLanding = null;
        win.clearTimeout(timer);
        enter.cancel();
        leave.cancel();
        outgoing.remove();
        group.removeAttribute(SLIDING_ATTR);
        if (s.position !== null) group.style.position = s.position;
      };
      finishLanding = done;
      enter.onfinish = done;
      const timer = win.setTimeout(done, duration + 100);
    };
  }
  /** A cancelled swipe or a nudge at the edge. No navigation is pending. */
  function springBack(s) {
    s.phase = "settle";
    const ms = s.id ? Math.round(clamp(Math.abs(s.x) / Math.max(Math.abs(s.v), 0.9), 120, 260)) : RUBBER_BACK_MS;
    const run = (el, offset, y) =>
      el.animate([{ transform: shift(s.x + offset, y) }, { transform: shift(offset, y) }], { duration: ms, easing: SLIDE_EASE, fill: "forwards" });
    s.anims = [run(s.el, 0, 0)];
    if (s.ghost) s.anims.push(run(s.ghost, s.dir * s.distance, s.y));
    const finish = () => {
      if (slide === s && s.phase === "settle") landNow();
    };
    s.anims[0].onfinish = finish;
    s.timer = win.setTimeout(finish, ms + 150); // background windows may miss the finish event
  }
  function clearSlide(s) {
    slide = null;
    if (s.frame != null) win.cancelAnimationFrame?.(s.frame);
    s.watch?.disconnect();
    win.clearTimeout(s.timer);
    for (const a of s.anims) a.cancel();
    s.el.style.removeProperty("transform");
    s.el.style.removeProperty("will-change");
    s.ghost?.remove();
    s.group.removeAttribute(SLIDING_ATTR);
    if (s.position !== null) s.group.style.position = s.position;
  }
  /** Discard a preview, including one springing back. */
  function landNow() {
    finishLanding?.();
    if (!slide) return;
    const s = slide;
    clearSlide(s);
    s.view?.show();
  }
  /** The list where it was left in profile `id` (`at`: where it is scrolled to now, kept
   *  without a write, which forced a layout even unchanged); switched because one of its
   *  threads opened (⌘K, a link), that thread's row in view. */
  function placeList(scroller, id, open, at) {
    const top = scrollTops.get(id) ?? 0;
    if (scroller && top !== at) scroller.scrollTop = top;
    if (!open) rowOf(sidebarInner(), currentThread() ?? "")?.scrollIntoView?.({ block: "nearest" });
  }
  /** Fingers back on the pad while the list springs back: it carries on from where it is. */
  function resume(s) {
    // Where it is on screen, from how far the spring back has eased (its computed
    // transform, read mid-gesture right after a write, was a forced style recalc).
    const x = s.x * (1 - eased(s.anims[0]));
    for (const a of s.anims) a.cancel();
    s.anims = [];
    win.clearTimeout(s.timer);
    s.phase = "drag";
    s.x = x;
    s.raw = s.id ? x : unrubber(x);
    s.moves = [];
    s.v = 0;
  }

  // ---------- Rename / delete (right-click or double-click a dot) ----------
  let editor = null;
  let editorCommit = null;
  function closeEditor(refocus = false) {
    const id = editor?.dataset.profile;
    const hadFocus = editor?.contains(doc.activeElement);
    editor?.remove();
    editor = null;
    editorCommit = null;
    // Closed from the keyboard (Escape, Enter): back to the profile's dot, not lost to
    // <body> (the open profile's, when its own was deleted).
    if (refocus || hadFocus) (dots.querySelector(`.t3plus-profile-dot[data-profile="${id}"]`) ?? dots.querySelector('.t3plus-profile-dot[tabindex="0"]'))?.focus();
  }
  function openEditor(id) {
    if (editorCommit) editorCommit(); // the name being typed in the open one is kept
    else closeEditor();
    const profile = state.list.find((p) => p.id === id);
    if (!profile) return;
    editor = doc.createElement("div");
    editor.className = "t3plus-profile-editor";
    editor.setAttribute(T3PLUS.ownedAttr, "");
    editor.dataset.profile = id;
    const input = doc.createElement("input");
    input.type = "text";
    input.value = profile.name;
    input.maxLength = 32;
    input.setAttribute("aria-label", "Profile name");
    const remove = doc.createElement("button");
    remove.type = "button";
    remove.className = "t3plus-profile-delete";
    remove.setAttribute("aria-label", "Delete profile");
    // lucide "trash-2", T3's icon set.
    remove.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>';
    // The first profile holds every project nobody moved: it cannot be deleted.
    const isFirst = state.list[0].id === id;
    remove.title = `Delete (its projects move to ${shownName(state.list[0], 0)})`;
    const self = editor;
    const commit = (refocus = false) => {
      if (editor !== self) return;
      editorCommit = null;
      const value = input.value.trim();
      if (value && value !== profile.name) save({ ...state, list: state.list.map((p) => (p.id === id ? { ...p, name: value } : p)) });
      closeEditor(refocus);
    };
    editorCommit = commit;
    // For the whole editor, not just the name field: tabbing on through the delete
    // button and the swatches left it open for good, and dropped the typed name.
    editor.addEventListener("keydown", (e) => {
      e.stopPropagation(); // typing here is not a T3 shortcut
      if (e.key === "Escape") {
        e.preventDefault();
        closeEditor(true);
      } else if (e.key === "Enter" && e.target === input) {
        e.preventDefault();
        commit(true);
      }
    });
    editor.addEventListener("focusout", () => win.setTimeout(() => editor === self && !self.contains(doc.activeElement) && commit(), 0));
    remove.addEventListener("click", () => {
      if (state.list[0].id === id) return;
      const list = state.list.filter((p) => p.id !== id);
      // Its projects go back to the first profile (still placed: they are not new).
      const projects = Object.fromEntries(Object.entries(state.projects).map(([k, pid]) => [k, pid === id ? list[0].id : pid]));
      const wasActive = state.active === id;
      const last = { ...(state.last ?? {}) };
      delete last[id];
      save({ ...state, list, projects, last, active: wasActive ? list[0].id : state.active });
      onDelete?.(id);
      closeEditor();
      if (wasActive) openThreadOf(list[0].id);
    });
    // Arrow keys move (and pick) within a row of choices; one Tab stop each.
    const roving = (group, selector) => {
      group.addEventListener("keydown", (e) => {
        const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const all = [...group.querySelectorAll(selector)];
        const next = all[(all.indexOf(doc.activeElement) + step + all.length) % all.length];
        next.focus();
        next.click();
      });
    };
    const keepFocus = (el) => el.addEventListener("pointerdown", (e) => e.preventDefault()); // the name field keeps it
    const pick = (group, chosen) => {
      for (const el of group.querySelectorAll("[role=radio]")) {
        el.setAttribute("aria-checked", String(el === chosen));
        el.tabIndex = el === chosen ? 0 : -1;
      }
      if (!group.contains(doc.activeElement)) input.focus();
    };
    const change = (patch) => {
      Object.assign(profile, patch);
      save({ ...state, list: state.list.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
    };

    // Its icon, shown before its name.
    const icons = doc.createElement("div");
    icons.className = "t3plus-profile-icons";
    icons.setAttribute("role", "radiogroup");
    icons.setAttribute("aria-label", "Icon");
    for (const key of [null, ...Object.keys(PROFILE_ICONS)]) {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "t3plus-profile-icon-pick";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-label", key ? PROFILE_ICONS[key].label : "No icon");
      b.title = b.getAttribute("aria-label");
      const on = (profile.icon ?? null) === key;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
      if (key) b.innerHTML = profileIconSvg(key, 13);
      keepFocus(b);
      b.addEventListener("click", () => {
        change({ icon: key });
        pick(icons, b);
      });
      icons.append(b);
    }
    roving(icons, "[role=radio]");

    // One row of colors for the dot, the sky, the glow or the chat bubbles (the same
    // choices), and which of them it colors. The dot and the sky are the profile's own;
    // the glow and bubble colors are its settings (shown in Settings too), so "Default"
    // there means the one set for all profiles.
    const SCOPED_FIELDS = { glow: "composerGradient.accent", bubble: "chat.bubble" };
    const fields = [["color", "Dot"], ...(skyTint && nightSky() ? [["sky", "Sky"]] : []), ...(scoped ? [["glow", "Glow"], ["bubble", "Bubble"]] : [])];
    const presetOf = (hex) => Object.entries(PROFILE_COLORS).find(([, h]) => h === hex)?.[0] ?? null;
    // As stored now (Settings or another window may have changed it since it opened).
    const valueOf = (f) => {
      if (!Object.hasOwn(SCOPED_FIELDS, f)) return (state.list.find((p) => p.id === id) ?? profile)[f] ?? "default";
      const value = scoped.get(id, SCOPED_FIELDS[f]);
      return typeof value === "string" && HEX_COLOR.test(value) ? (presetOf(value) ?? value) : "default";
    };
    const setValue = (f, value) => {
      if (Object.hasOwn(SCOPED_FIELDS, f)) scoped.set(id, SCOPED_FIELDS[f], value === "default" ? null : profileHex(value));
      else change({ [f]: value });
    };
    let field = "color";
    const tabs = doc.createElement("div");
    tabs.className = "t3plus-profile-tabs";
    tabs.setAttribute("role", "group");
    tabs.setAttribute("aria-label", "Color of");
    const swatches = doc.createElement("div");
    swatches.className = "t3plus-profile-colors";
    swatches.setAttribute("role", "radiogroup");
    roving(swatches, "[role=radio]");
    const paint = () => {
      const label = fields.find(([f]) => f === field)[1];
      for (const t of tabs.children) t.setAttribute("aria-pressed", String(t.dataset.field === field));
      swatches.dataset.field = field;
      swatches.setAttribute("aria-label", `${label} color`);
      swatches.replaceChildren();
      const current = valueOf(field);
      const choices = Object.entries(PROFILE_COLORS);
      // A custom color (made in Settings → t3+) shows as one more choice, picked.
      if (HEX_COLOR.test(current)) choices.push([current, current]);
      for (const [value, hex] of choices) {
        const swatch = doc.createElement("button");
        swatch.type = "button";
        swatch.className = "t3plus-profile-swatch";
        swatch.setAttribute("role", "radio");
        const name = value === "default" ? "Default" : HEX_COLOR.test(value) ? "Custom" : value[0].toUpperCase() + value.slice(1);
        swatch.setAttribute("aria-label", name);
        swatch.title = value !== "default" ? name : field === "sky" ? "Default (T3's sky)" : Object.hasOwn(SCOPED_FIELDS, field) ? "Default (the one for all profiles, Settings → t3+)" : name;
        swatch.setAttribute("aria-checked", String(current === value));
        swatch.tabIndex = current === value ? 0 : -1;
        if (hex) swatch.style.setProperty("--t3plus-profile-color", hex);
        keepFocus(swatch);
        swatch.addEventListener("click", () => {
          setValue(field, value);
          pick(swatches, swatch);
        });
        swatches.append(swatch);
      }
    };
    for (const [f, label] of fields) {
      const t = doc.createElement("button");
      t.type = "button";
      t.className = "t3plus-profile-tab";
      t.dataset.field = f;
      t.textContent = label;
      keepFocus(t);
      t.addEventListener("click", () => {
        field = f;
        paint();
      });
      tabs.append(t);
    }
    paint();
    const row = doc.createElement("div");
    row.className = "t3plus-profile-editor-row";
    row.append(input);
    if (!isFirst) row.append(remove);
    editor.append(row, icons, tabs, swatches);
    bar.append(editor);
    input.focus();
    input.select();
  }
  dots.addEventListener("click", (event) => {
    const dot = event.target.closest?.(".t3plus-profile-dot");
    if (!dot) return;
    if (dot.dataset.profile === "+new") {
      if (event.detail > 1 || state.list.length >= MAX_PROFILES) return;
      const id = newProfileId();
      const profile = { id, name: nextName(state.list), color: nextColor(state.list) };
      switchTo(id, { open: false, add: profile });
      openEditor(id);
      return;
    }
    // Pressed from the keyboard (Enter or Space on a focused dot: a click with no detail).
    const fromKeys = event.detail === 0 && doc.activeElement === dot;
    switchTo(dot.dataset.profile);
    if (fromKeys) holdFocus();
  });
  // T3 puts the focus in the composer when it opens a thread. A switch made from the
  // keyboard on the dots keeps it on them (the arrows go on to the next profile),
  // unless you click or press a key first.
  // (Checked each frame: in a window without the system focus, focus moves fire no events.)
  let releaseFocus = null;
  function holdFocus() {
    releaseFocus?.();
    const until = win.performance.now() + 1500;
    let frame = 0;
    let times = 0;
    const check = () => {
      const active = doc.activeElement;
      // Not from a dialog T3 opened (an approval, a prompt), and not over and over.
      if (win.performance.now() > until || times >= 2 || active?.closest?.('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) {
        releaseFocus?.();
        return;
      }
      if (!bar.contains(active)) {
        times += 1;
        dots.querySelector('.t3plus-profile-dot[aria-pressed="true"]')?.focus({ preventScroll: true });
      }
      frame = win.requestAnimationFrame(check);
    };
    frame = win.requestAnimationFrame(check);
    const done = () => releaseFocus?.();
    doc.addEventListener("pointerdown", done, true);
    doc.addEventListener("keydown", done, true);
    releaseFocus = () => {
      win.cancelAnimationFrame(frame);
      doc.removeEventListener("pointerdown", done, true);
      doc.removeEventListener("keydown", done, true);
      releaseFocus = null;
    };
  }
  dots.addEventListener("dblclick", (event) => {
    const dot = event.target.closest?.(".t3plus-profile-dot");
    if (dot && dot.dataset.profile !== "+new") openEditor(dot.dataset.profile);
  });
  dots.addEventListener("contextmenu", (event) => {
    const dot = event.target.closest?.(".t3plus-profile-dot");
    if (!dot || dot.dataset.profile === "+new") return;
    event.preventDefault();
    openEditor(dot.dataset.profile);
  });
  // Keyboard: arrows (and Home/End) move between the dots, Enter or Space opens one
  // (a button's click), F2 renames it (the context-menu key opens the editor too).
  dots.addEventListener("keydown", (event) => {
    const dot = event.target.closest?.(".t3plus-profile-dot");
    if (!dot || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "F2" && dot.dataset.profile !== "+new") {
      event.preventDefault();
      openEditor(dot.dataset.profile);
      return;
    }
    const all = [...dots.querySelectorAll(".t3plus-profile-dot")];
    const i = all.indexOf(dot);
    const to = { ArrowLeft: i - 1, ArrowUp: i - 1, ArrowRight: i + 1, ArrowDown: i + 1, Home: 0, End: all.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    event.stopPropagation(); // T3's sidebar arrow-key navigation is for its rows
    const next = all[(to + all.length) % all.length];
    for (const el of all) el.tabIndex = el === next ? 0 : -1;
    next.focus();
  });

  // ---------- Swipe (two-finger horizontal scroll on the sidebar) ----------
  // The listener sits on the sidebar, and only while profiles are on. It is passive:
  // it never cancels a wheel event. The sidebar has nothing to scroll sideways, and a
  // canceled first event kept Chromium from starting its scroll gesture, so T3 never
  // reported the touch (trackpad.onBegin) that tells one swipe from the next.
  let wheelHost = null;
  function watchWheel(host) {
    if (host === wheelHost) return;
    wheelHost?.removeEventListener("wheel", onWheel, { capture: true });
    wheelHost = host;
    wheelHost?.addEventListener("wheel", onWheel, { capture: true, passive: true });
  }
  // One gesture: wheel events with no pause longer than this. After it, the
  // fingers (and the momentum that follows them) have stopped. Wheel events cannot
  // tell fingers resting on the pad from lifted ones: long enough for a hesitation.
  const SWIPE_IDLE_MS = 140;
  // A swipe that has switched swallows what follows it (the momentum, and events T3's
  // drawing of the thread held back) until the fingers touch the trackpad again: T3's
  // desktop app reports each touch (trackpad.onBegin, as its own back/forward swipe
  // uses). Without that report (the Chrome extension), until a pause this long, or
  // until the fingers go the other way. A pause alone made a quick second swipe part
  // of the first one's momentum: it moved nothing until you stopped (or clicked).
  const SWIPE_DONE_MS = 260;
  // Each touch is reported once, and separately from the wheel events: before a
  // gesture's first event (then the gesture starts at most this long after it) or
  // after it (T3 busy). A gesture takes the first report that is its own; only a
  // report after that is a new touch. A report that came late for its own gesture,
  // taken for a new touch, ended a fast flick early: its momentum switched twice.
  const TOUCH_LEAD_MS = 120;
  // ...counted in painted frames as well: while T3 draws the thread no frames are
  // painted, and the momentum it held back arrives all at once afterwards.
  const SWIPE_DONE_FRAMES = 8;
  function countQuiet(g) {
    win.cancelAnimationFrame?.(g.frame);
    if (!win.requestAnimationFrame) {
      g.quiet = SWIPE_DONE_FRAMES; // no frames to count: the time alone
      return;
    }
    g.quiet = 0;
    const tick = () => {
      g.quiet += 1;
      if (gesture === g && g.quiet < SWIPE_DONE_FRAMES) g.frame = win.requestAnimationFrame(tick);
    };
    g.frame = win.requestAnimationFrame(tick);
  }
  /** The swipe in progress has done its switch (or another switch replaced it): the rest of it moves nothing. */
  function useUp(g, sign = 0) {
    if (!g) return;
    g.done = true;
    g.sign = sign;
    countQuiet(g);
  }
  // ---------- T3's own trackpad back/forward swipe ----------
  // T3 turns a two-finger swipe anywhere outside a dialog or a sideways scroller into a
  // step back or forward in history (window.history.back / forward), with an arrow at
  // the window's edge. Over the sidebar that swipe switches profiles here: while one
  // lasts (and its momentum, and T3's end of it), T3's arrow is hidden and its step is
  // not taken. It went back a thread (another profile's) under a profile switch.
  // T3 takes its step when the gesture ends (fingers lifted, momentum over), which may be
  // long after the last wheel event (fingers resting): with T3's report of that end the
  // guard holds until it (and a moment more); without it, a while after the last event.
  const SWIPE_GUARD_MS = 400;
  const GUARD_HOLD_MAX_MS = 15_000; // never stuck if an end report is lost
  let guardUntil = -Infinity;
  let guardHeld = false;
  let guardTimer = null;
  let endReports = false; // T3's end reports are subscribed to
  // No touch in progress: none reported yet, or this gesture's end was (wheel events held
  // back may come after it). A sideways wheel with no touch reported is a mouse's (a thumb
  // wheel, Shift+wheel): no end report follows it (held for one, T3's own back and forward
  // were dropped for 15 s).
  let ended = true;
  function guardSwipe() {
    guardHeld = endReports && !ended;
    guardUntil = win.performance.now() + (guardHeld ? GUARD_HOLD_MAX_MS : SWIPE_GUARD_MS);
    if (!doc.documentElement.hasAttribute("data-t3plus-profile-swipe")) doc.documentElement.setAttribute("data-t3plus-profile-swipe", "");
    win.clearTimeout(guardTimer);
    guardTimer = win.setTimeout(endGuard, (guardHeld ? GUARD_HOLD_MAX_MS : SWIPE_GUARD_MS) + 20);
  }
  /** T3 reports the gesture's end: the guard lasts a moment more (T3 steps right then), then ends. */
  function onTouchEnd() {
    ended = true;
    if (gesture) gesture.ended = true; // a touch reported after this is another gesture's
    if (!guardHeld) return;
    guardHeld = false;
    guardUntil = win.performance.now() + 150;
    win.clearTimeout(guardTimer);
    guardTimer = win.setTimeout(endGuard, 170);
    // The bridge can report the end without a final zero-delta wheel event.
    // Let go now instead of waiting for the idle timer in that case.
    if (gesture?.axis === "x" && !gesture.done && slide?.phase === "drag") lifted(slide);
  }
  function endGuard() {
    guardHeld = false;
    win.clearTimeout(guardTimer);
    guardTimer = null;
    guardUntil = -Infinity;
    doc.documentElement.removeAttribute("data-t3plus-profile-swipe");
  }
  let historyHooks = null; // { back, forward }: what t3+ put on window.history
  function hookHistory() {
    const history = win.history;
    if (!history || historyHooks) return;
    historyHooks = {};
    for (const name of ["back", "forward"]) {
      const step = history[name];
      if (typeof step !== "function") continue;
      // Its own property, over History's: deleted again on stop (unless replaced since).
      const hook = function (...args) {
        if (win.performance.now() < guardUntil) return undefined;
        return step.apply(this, args);
      };
      history[name] = hook;
      historyHooks[name] = hook;
    }
  }
  function unhookHistory() {
    for (const [name, hook] of Object.entries(historyHooks ?? {})) if (win.history?.[name] === hook) delete win.history[name];
    historyHooks = null;
    endGuard();
  }

  let gesture = null; // { at, touched, ended, axis, sx, sy, raw, last, slows, pulls, tx, ty, done, sign, quiet, frame }
  let swipeTimer = null;
  let touchAt = -Infinity;
  /** Fingers on the trackpad: a swipe that has switched is over, and the next one is new. */
  function onTouchBegin() {
    touchAt = win.performance.now();
    ended = false;
    const g = gesture;
    if (!g) return;
    if (!g.touched && !g.ended) {
      g.touched = true; // its own touch, reported after its first event
      // A sideways swipe's own touch, late (maybe no event after it: fingers resting): the
      // guard holds again until this gesture's end. Not for a later touch (another gesture).
      if (g.axis === "x") guardSwipe();
      return;
    }
    if (!g.done) return;
    win.cancelAnimationFrame?.(g.frame);
    gesture = null;
  }
  let stopTouch = null;
  function onWheel(event) {
    if (!isEnabled() || state.list.length < 2 || event.ctrlKey) return; // ctrl: pinch-zoom
    if (!event.target.closest?.(T3_SELECTORS.sidebarInner)) return;
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    const dx = event.deltaX * scale;
    const dy = event.deltaY * scale;
    const t = win.performance.now();
    const g0 = gesture;
    const fresh = !g0
      || (g0.done ? t - g0.at > SWIPE_DONE_MS && g0.quiet >= SWIPE_DONE_FRAMES : t - g0.at > SWIPE_IDLE_MS)
      // After a switch, the other way or up and down: a new gesture (the momentum
      // goes on the way the swipe went).
      || (g0.done && g0.sign && Math.sign(dx) === -g0.sign && Math.abs(dx) >= 3)
      || (g0.done && Math.abs(dy) > Math.abs(dx) * 1.2 && Math.abs(dy) >= 3);
    if (fresh) {
      if (g0) win.cancelAnimationFrame?.(g0.frame);
      gesture = { at: t, touched: t - touchAt < TOUCH_LEAD_MS, ended: false, axis: null, sx: 0, sy: 0, raw: 0, last: 0, slows: 0, pulls: [], tx: 0, ty: 0, done: false, sign: 0, quiet: 0, frame: 0 };
    }
    const g = gesture;
    g.at = t;
    if (g.axis === null) {
      // Sideways or up and down, decided over the first few pixels and kept to the end:
      // scrolling the list never turns into a switch halfway. Sideways only when clearly
      // so (T3's test for its own swipe): a scroll that set off a little aslant was taken
      // for a swipe, and held the list out for as long as it scrolled.
      g.sx += dx;
      g.sy += dy;
      if (Math.abs(g.sx) + Math.abs(g.sy) < AXIS_PX) return;
      g.axis = Math.abs(g.sx) > Math.abs(g.sy) && !aslant(Math.abs(g.sx), Math.abs(g.sy)) ? "x" : "y";
      if (g.axis === "y") return;
      g.tx = Math.abs(g.sx);
      g.ty = Math.abs(g.sy);
      guardSwipe();
      armSwipeEnd();
      if (g.done) countQuiet(g);
      else drag(-g.sx, t);
      return;
    }
    if (g.axis !== "x") return;
    guardSwipe();
    armSwipeEnd();
    if (g.done) {
      countQuiet(g);
      return;
    }
    // A swipe that turns into scrolling up and down (T3 lets its own go the same way): the
    // list goes back, and the rest of the gesture is left to scroll it.
    g.tx += Math.abs(dx);
    g.ty += Math.abs(dy);
    if (aslant(g.tx, g.ty)) {
      g.axis = "y";
      win.clearTimeout(swipeTimer);
      if (slide?.phase === "drag") springBack(slide);
      return;
    }
    // Chromium's report that the fingers lifted (T3's own swipe ends on it too): the slide
    // decides now, where the fingers left it and how fast they went, and the momentum that
    // follows moves nothing. Waiting for the momentum to die out held the list still,
    // half way, for a second or more.
    if (dx === 0 && dy === 0) {
      if (slide?.phase === "drag") lifted(slide);
      return;
    }
    drag(-dx, t);
  }
  // Movement this far decides a gesture's way (T3's own swipe: 8 px).
  const AXIS_PX = 8;
  /** Too much of it up and down for a sideways swipe (T3's: past 30 px, not twice as much sideways). */
  const aslant = (x, y) => x + y >= 30 && x <= 2 * y;
  /**
   * Momentum, not fingers, over the last five pulls: each a steady 70-100% of the one before
   * (T3's test for its own swipe); or none bigger than the one before, smaller at least
   * twice and down by a quarter or more (whole pixels: 6, 5, 5, 4, 4 failed T3's test); or its
   * tail, a px or two each. One small step among steady ones (9, 9, 9, 9, 3) is a finger's.
   */
  function momentum(pulls) {
    if (pulls.length < 5 || pulls.some((p) => p <= 0)) return false;
    const ratios = pulls.slice(1).map((p, i) => p / pulls[i]);
    if (ratios.every((q) => q >= 0.7 && q < 1) && Math.max(...ratios) - Math.min(...ratios) < 0.1) return true;
    if (pulls.every((p) => p <= 2)) return true;
    return ratios.every((q) => q <= 1) && ratios.filter((q) => q < 1).length >= 2 && pulls[4] <= pulls[0] * 0.75;
  }
  /** Where a slide let go goes: on, a third of the way or flung toward the next profile; else back. */
  function goesOn(s) {
    const toward = -s.dir;
    return Boolean(s.id) && (Math.abs(s.x) > s.distance * 0.3 || (s.v * toward > 0.5 && Math.abs(s.x) > 16));
  }
  /** The fingers lifted: on to the next profile, or back. */
  function lifted(s) {
    if (goesOn(s)) commitSwipe(s);
    else letGo(s);
  }
  /** Let go past the first or last profile: back it springs, and the momentum left moves nothing. */
  function letGo(s) {
    useUp(gesture, -Math.sign(s.raw)); // the way the fingers went (as DOM deltaX)
    springBack(s);
  }
  function armSwipeEnd() {
    win.clearTimeout(swipeTimer);
    swipeTimer = win.setTimeout(endSwipe, SWIPE_IDLE_MS);
  }
  /** The fingers moved the list by `delta` px at time `t` (left is negative: the next profile). */
  function drag(delta, t) {
    const g = gesture;
    g.slows = Math.abs(delta) < Math.abs(g.last) ? g.slows + 1 : 0;
    g.last = -delta;
    if (slide?.phase === "settle") resume(slide);
    const i = state.list.findIndex((p) => p.id === state.active);
    const neighbor = (dir) => state.list[i + dir]?.id ?? null;
    const startDir = delta < 0 ? 1 : -1;
    const s = slide ?? beginSlide(neighbor(startDir), startDir);
    if (!s) {
      // Reduced motion or a hidden list: switch once the fingers have gone far enough.
      g.raw += delta;
      if (Math.abs(g.raw) >= SWIPE_PX) {
        const sign = g.raw < 0 ? 1 : -1;
        const id = neighbor(sign);
        if (id) switchTo(id, { swipeDirection: sign });
        else useUp(g, sign);
      }
      return;
    }
    s.raw += delta;
    // Speed over the last 80 ms of movement (px/ms): a single event says little.
    s.moves.push([t, s.raw]);
    while (s.moves.length > 2 && t - s.moves[0][0] > 80) s.moves.shift();
    const [t0, raw0] = s.moves[0];
    s.v = t - t0 >= 8 ? (s.raw - raw0) / (t - t0) : 0;
    // A diagonal swipe can scroll the list. Read once, before any copy writes.
    if (s.moves.length > 1 && s.scroller) s.scrollTop = s.scroller.scrollTop;
    // Back past where it started: the profile on the other side comes in instead.
    const dir = s.raw < 0 ? 1 : s.raw > 0 ? -1 : s.dir;
    if (dir !== s.dir) setTarget(s, neighbor(dir), dir);
    s.x = s.id ? clamp(s.raw, -s.distance, s.distance) : rubber(s.raw);
    if (s.ghost) s.y = s.scrollTop - (scrollTops.get(s.id) ?? 0);
    placeSlide(s);
    if (!s.id) {
      // Past the first or last profile: the momentum after the fingers lift (when Chromium's
      // report of that is missed) only stretches it further, and it held the list out until
      // the last of it, a second or more: it springs back as soon as the momentum shows.
      g.pulls = [...g.pulls.slice(-4), Math.sign(s.raw) === Math.sign(delta) ? Math.abs(delta) : 0];
      if (momentum(g.pulls)) letGo(s);
      return;
    }
    // All the way over, or let go with the list well on its way (the momentum slowing
    // down): no need to wait for the last of the momentum.
    // (A finger slowing down looks the same as momentum dying out: only well past half.)
    if (s.id && (Math.abs(s.x) >= s.distance || (g.slows >= 6 && Math.abs(s.x) > s.distance * 0.6))) commitSwipe(s);
  }
  function commitSwipe(s) {
    switchTo(s.id, { swipeDirection: -Math.sign(s.raw) });
  }
  function endSwipe() {
    const s = slide;
    if (s && s.phase === "drag") {
      // A commit keeps the gesture (done): what it held back still moves nothing.
      if (goesOn(s)) {
        commitSwipe(s);
        return;
      }
      springBack(s);
    }
    if (!gesture?.done) gesture = null; // a done one swallows the rest until a longer pause
  }

  // ---------- Drag a folder onto a profile ----------
  let pending = null; // { x, y, project, title, header }
  let dragging = null; // { project, ghost, shield, over }
  let swallowClick = false;
  // While a folder is dragged, a shield over the page holds the grabbing cursor and no
  // text is selected. (A rule for every element did both: each drag's start and drop
  // restyled the whole page.) The dot under the pointer is found through it.
  const dotAt = (x, y, shield) => (doc.elementsFromPoint?.(x, y) ?? []).find((el) => el !== shield)?.closest?.(".t3plus-profile-dot") ?? null;
  const onSelectStart = (event) => {
    if (pending || dragging) event.preventDefault();
  };
  function onPointerDown(event) {
    dropNote(); // clicked since a send: what opens next is the user's
    if (!isEnabled() || event.button !== 0 || event.altKey || event.metaKey || event.ctrlKey) return;
    const header = event.target.closest?.(T3_SELECTORS.folderHeader);
    if (!header || header.closest(`[${T3PLUS.ownedAttr}]`)) return;
    const project = folderProject(header);
    const title = (header.querySelector(T3_SELECTORS.folderTitle)?.textContent || header.textContent || "Project").trim().slice(0, 40);
    pending = { x: event.clientX, y: event.clientY, project, title };
  }
  function onPointerMove(event) {
    if (dragging) {
      // The button is up but no pointerup came (released outside the window, or the
      // app lost focus mid-drag): end the drag instead of dragging the ghost along.
      if ((event.buttons & 1) === 0) {
        endDrag(event, false);
        return;
      }
      dragging.ghost.style.transform = `translate(${event.clientX + 12}px, ${event.clientY + 10}px)`;
      const over = dotAt(event.clientX, event.clientY, dragging.shield);
      for (const dot of dots.children) dot.toggleAttribute("data-over", dot === over);
      dragging.over = over;
      return;
    }
    if (!pending || (event.buttons & 1) === 0) {
      pending = null;
      return;
    }
    if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < 6) return;
    const shield = doc.createElement("div");
    shield.className = "t3plus-profile-shield";
    shield.setAttribute(T3PLUS.ownedAttr, "");
    const ghost = doc.createElement("div");
    ghost.className = "t3plus-profile-ghost";
    ghost.setAttribute(T3PLUS.ownedAttr, "");
    ghost.textContent = pending.title;
    ghost.style.transform = `translate(${event.clientX + 12}px, ${event.clientY + 10}px)`;
    doc.body.append(shield, ghost);
    win.getSelection?.()?.removeAllRanges();
    dragging = { project: pending.project, ghost, shield, over: null };
    pending = null;
    doc.documentElement.setAttribute("data-t3plus-profile-drag", "");
    dotsSignature = "";
    renderDots();
  }
  function endDrag(event, drop) {
    if (!dragging) {
      pending = null;
      return;
    }
    const { project, ghost, shield, over } = dragging;
    // Where it was dropped, found while the dots are still open as named chips:
    // closing them first shrank "Main" and "New" away from under the pointer, so
    // a drop on most of their label landed on nothing.
    const hit = drop && Number.isFinite(event.clientX) ? dotAt(event.clientX, event.clientY, shield) : null;
    const target = drop ? (hit && dots.contains(hit) ? hit : over) : null;
    dragging = null;
    ghost.remove();
    shield.remove();
    doc.documentElement.removeAttribute("data-t3plus-profile-drag");
    // The pointerup ends T3's click on the header: keep it from toggling the folder.
    swallowClick = true;
    win.setTimeout(() => (swallowClick = false), 0);
    dotsSignature = "";
    if (!target) {
      renderDots();
      return;
    }
    moveProject(project, target.dataset.profile);
  }
  /** Moves a project folder to the profile `to` ("+new": a new one, its editor opened). */
  function moveProject(project, to) {
    let id = to;
    let list = state.list;
    if (id === "+new") {
      if (list.length >= MAX_PROFILES) return false;
      id = newProfileId();
      list = [...list, { id, name: nextName(list), color: nextColor(list) }];
    } else if (!list.some((p) => p.id === id)) return false;
    // Placed last, as the most recently placed (roomFor); one new to the map may need room.
    const { [project]: _moved, ...rest } = state.projects;
    save({ ...state, list, projects: { ...roomFor(rest, 1), [project]: id } });
    if (to === "+new") openEditor(id);
    return true;
  }

  // ---------- Right-click a folder: "Move to profile" ----------
  // T3's menu for a project folder is a native one, built in the app's main process.
  // The desktop loader adds this submenu to it (inject/main-loader.js): it asks for
  // projectMenu() as the menu opens, and hands back the pick (projectMenuPick).
  const MENU_ID = "t3plus:move:";
  let menuProject = null; // { project, at }: the folder right-clicked last
  function onContextMenu(event) {
    const header = isEnabled() ? event.target.closest?.(T3_SELECTORS.folderHeader) : null;
    menuProject = header && !header.closest(`[${T3PLUS.ownedAttr}]`) ? { project: folderProject(header), at: Date.now() } : null;
  }
  /** The submenu for the folder just right-clicked, or null (none, or profiles off). */
  function projectMenu() {
    if (!running || !loaded || !isEnabled() || !menuProject || Date.now() - menuProject.at > 3000) return null;
    const current = profileOf(state, menuProject.project);
    return {
      id: `${MENU_ID}menu`,
      label: "Move to profile",
      separatorBefore: true,
      children: [
        ...state.list.map((p, i) => ({ id: `${MENU_ID}${p.id}`, label: shownName(p, i), checked: p.id === current, disabled: p.id === current })),
        ...(state.list.length < MAX_PROFILES ? [{ id: `${MENU_ID}+new`, label: "New profile", separatorBefore: true }] : []),
      ],
    };
  }
  /** A pick from that submenu (a menu item id): the folder moves there. */
  function projectMenuPick(itemId) {
    const pending = menuProject;
    menuProject = null;
    if (!running || !loaded || !isEnabled() || !pending || typeof itemId !== "string" || !itemId.startsWith(MENU_ID)) return false;
    const to = itemId.slice(MENU_ID.length);
    if (to === profileOf(state, pending.project)) return false;
    return moveProject(pending.project, to);
  }
  const onPointerUp = (event) => endDrag(event, true);
  // A cancelled pointer (the system took it over) is not a drop.
  const onPointerCancel = (event) => endDrag(event, false);
  // ---------- T3's thread shortcuts, in the open profile (threadShortcuts.js) ----------
  const mac = isMac(win.navigator?.platform);
  // Which of T3's key rules apply: by T3's version, as the loader read it. When it could not
  // tell, by the loader: the one that hands t3+ the keys first (inject/page-hooks.js
  // KEYS_FIRST_SOURCE, inlined into the boot script inject/frontend-boot.js) loads the newer
  // builds, which turned the older loader's way in off.
  let newerFor = { version: undefined, newer: null };
  function newerRules() {
    const version = t3Version?.() ?? null;
    if (newerFor.version !== version) newerFor = { version, newer: newerT3(version) };
    return newerFor.newer ?? Boolean(win.__t3plusKeysFirst);
  }
  let rulesFor = { from: undefined, newer: undefined, rules: [] };
  const threadRules = () => {
    const from = threadKeybindings?.() ?? null;
    const newer = newerRules();
    if (rulesFor.from !== from || rulesFor.newer !== newer) {
      const rules = resolveRules(from, newer);
      // Ordinary typing never invokes a default thread command. Check the
      // user's bindings once, including single letters and Shift + letter.
      const plain = rules.some(({ command, shortcut: s }) =>
        (isThreadCommand(command) || command === "composer.sendAndNextThread") && !s.metaKey && !s.ctrlKey && !s.modKey && !s.altKey);
      rulesFor = { from, newer, rules, plain };
    }
    return rulesFor.rules;
  };
  function couldBeShortcut(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return true;
    threadRules();
    return rulesFor.plain;
  }
  /** Whether `el` is in T3's shortcut recorder, where the key is being recorded. */
  const recording = (el) => Boolean(KEYBINDING_CAPTURE && el?.closest?.(KEYBINDING_CAPTURE));
  const inConfirmation = (el) => Boolean(el?.closest?.(CONFIRMATION));
  /** Whether profiles keep any project out of the open profile: then t3+ runs the keys. */
  const splitsProjects = () => isEnabled() && state.list.length > 1 && Object.values(state.projects).some((id) => id !== state.active);
  /** Whether a thread (its key) is the open profile's: by its project, not by what is
   *  marked hidden (a row T3 has just drawn is not marked yet). Pinned and settled threads,
   *  out of any folder, are in every profile. */
  const inOpenProfile = (project) => project === null || profileOf(state, project) === state.active;
  // The open profile's threads as last seen in T3's list: used while the list is not
  // drawn (T3's search shows its results instead, and still jumps over the list).
  let lastListed = [];
  /** The open profile's rows in T3's list order, as its keys number them: { key, row,
   *  project }. Its threads, not other profiles' threads, not the copies a switch slides. In
   *  the newer builds the unsent drafts above them come first, as T3 numbers them (none while
   *  its search shows: T3 hides them then). A draft's row does not say its project and t3+
   *  hides none: every profile lists them all. null where T3 has no thread list to jump over
   *  (Settings). Only the first `withRows` have their row looked up (the hints number nine;
   *  the keys and the search go by key): the others have row null. `project`: a thread's
   *  folder's, null for a draft and for a thread out of any folder (pinned, settled). */
  function profileThreads(withRows = Infinity) {
    const inner = sidebarInner();
    const items = inner ? [...inner.querySelectorAll(T3_SELECTORS.threadItem)] : [];
    if (!items.length) {
      // T3's search shows its results in place of the list, and its keys still jump over
      // the list: the open profile's threads as last listed. Anywhere else with no list
      // (Settings) T3's keys do nothing, and t3+'s neither: null.
      if (!doc.querySelector(T3_SELECTORS.threadSearchResults)) return null;
      return lastListed.filter((key) => inOpenProfile(threadProjects.get(key) ?? null)).map((key) => ({ key, row: null, project: threadProjects.get(key) ?? null }));
    }
    const rows = [];
    const seen = new Set();
    if (newerRules()) {
      for (const row of inner.querySelectorAll(DRAFT_ROW)) {
        const key = row.getAttribute(T3_ATTRS.sidebarRow);
        if (seen.has(key) || row.closest(`[${T3PLUS.ownedAttr}]`)) continue;
        seen.add(key);
        rows.push({ key, row: rows.length < withRows ? row : null, project: null });
      }
    }
    // Each row's project, for the rows nested under it (a fork, a subagent): their parent
    // may be a thread drawn since the last sync, not yet in threadProjects.
    const projectOf = new Map();
    for (const item of items) {
      if (item.closest(`[${T3PLUS.ownedAttr}]`)) continue;
      const key = item.getAttribute(T3_ATTRS.threadItem);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const parent = rowParentOf(item.querySelector(T3_SELECTORS.rowParent));
      const project = projectOf.has(parent) ? projectOf.get(parent) : parentProject(parent);
      projectOf.set(key, project);
      if (!inOpenProfile(project)) continue;
      rows.push({ key, row: rows.length < withRows ? item.querySelector(T3_SELECTORS.sidebarRow) : null, project });
    }
    lastListed = rows.filter((r) => !r.key.startsWith(DRAFT_PREFIX)).map((r) => r.key);
    return rows;
  }
  /** The open row's key: T3's marked row in the list (a thread, or in the newer builds a draft
   *  numbered with them), else the address; null on a page that is no thread (settings, a
   *  draft T3 does not list, a project page). */
  function currentThreadKey() {
    const inner = sidebarInner();
    const open = inner?.querySelector(`${T3_SELECTORS.threadItem} ${T3_SELECTORS.sidebarRow}[aria-current="page"]`);
    const item = open?.closest(T3_SELECTORS.threadItem);
    if (item) return item.getAttribute(T3_ATTRS.threadItem);
    if (newerRules()) {
      const draft = [...(inner?.querySelectorAll(`${DRAFT_ROW}[aria-current="page"]`) ?? [])].find((el) => !el.closest(`[${T3PLUS.ownedAttr}]`));
      if (draft) return draft.getAttribute(T3_ATTRS.sidebarRow);
    }
    const hash = win.location.hash ?? "";
    return threadKeyFromPath(hash.startsWith("#/") ? hash.slice(1).split(/[?#]/)[0] : win.location.pathname);
  }
  /** What T3's `when` clauses see for this key (Sidebar.logic.ts threadShortcutContext). */
  function shortcutContext(target) {
    const el = target?.nodeType === 1 ? target : doc.activeElement;
    return {
      terminalFocus: Boolean(el?.closest?.(T3_SELECTORS.terminal)),
      terminalOpen: Boolean(doc.querySelector(T3_SELECTORS.terminalDrawer)),
      previewFocus: false,
      previewOpen: false,
      modelPickerOpen: Boolean(doc.querySelector(T3_SELECTORS.modelPickerOpen)),
      editableFocus: Boolean(el?.closest?.(T3_SELECTORS.editable)),
      isWeb: false,
      isDesktop: true,
      ...newerContext(),
    };
  }
  /** The keys the newer builds add to every context: the platform, and whether the right panel is open. */
  const newerContext = () => (newerRules() ? { isMac: mac, rightPanelOpen: Boolean(T3_SELECTORS.rightPanelOpen && doc.querySelector(T3_SELECTORS.rightPanelOpen)) } : {});
  /** What T3 reads its hints' labels with: no context of the moment (shortcutLabelForCommand), its defaults. */
  const labelContext = () => ({ terminalFocus: false, terminalOpen: false, previewFocus: false, previewOpen: false, isWeb: false, isDesktop: true, editableFocus: false, ...(newerRules() ? { isMac: mac } : {}) });
  /**
   * T3's thread keys over the open profile's rows. True when the key was one of them (T3's
   * own run of it is then skipped). `phase`: "step" from the window's first listener (the
   * newer builds step with Cmd+Shift+[ and ] in the capture phase, at the window), "jump" in
   * the document's capture phase after that (they jump in the bubble phase), "any" without a
   * first listener (the older builds run both in the bubble phase).
   */
  function onThreadKey(event, phase = "any") {
    if (event.defaultPrevented || !couldBeShortcut(event) || !splitsProjects()) return false;
    if (editor?.contains(event.target)) return false; // typing a profile's name
    if (recording(event.target)) return false;
    const command = commandFor(event, threadRules(), mac, () => shortcutContext(event.target));
    if (!isThreadCommand(command)) return false;
    if (phase !== "any" && isStepCommand(command) !== (phase === "step")) return false;
    // T3 does nothing with these while its command palette or model picker is open (the
    // picker's own Cmd+digit picks a model): neither does t3+.
    if (doc.querySelector(`${T3_SELECTORS.commandPaletteOpen}, ${T3_SELECTORS.modelPickerOpen}`)) return false;
    // Nor behind t3+'s own sheet (What's New), which has the keys while it is open. The newer
    // builds run none of them from inside a confirmation: T3 holds the key there itself. The
    // older ones still step and jump from one, so t3+ does too, in the profile.
    if (doc.querySelector(OWN_SHEET) || (newerRules() && inConfirmation(event.target))) return false;
    const threads = profileThreads(0);
    if (!threads) return false; // no thread list here (Settings): T3 has none either
    event.preventDefault(); // T3 skips a key that is handled
    if (event.repeat) return true; // T3 does not repeat them either
    // A preview under the fingers hasn't switched profiles.
    landNow();
    const target = threadTarget(command, threads.map((t) => t.key), navigation.pending?.thread ?? currentThreadKey());
    // Past the profile's last thread: nowhere, never into another profile. Else opened as
    // a profile switch opens one: its row clicked, or by its address when the row is out
    // of reach (a collapsed sidebar is inert, and T3's keys still work there).
    if (target) {
      const view = slideView?.element();
      const row = view ? view.querySelector(`[${T3PLUS.statusThreadAttr}="${cssEscape(target)}"]`) : rowOf(sidebarInner(), target);
      openAfterPaint(state.active, target, row);
    }
    return true;
  }
  // T3's ⌘ hints (shown while the keys are held) number the rows of every profile. While
  // they show, each of the open profile's first nine threads carries its own number (in
  // T3's slot, styled as T3's, labelled as T3 labels that key), and T3's are hidden.
  let hintsShown = false;
  const HINT = "t3plus-jump-hint";
  const HINT_SLOT = "data-t3plus-jump-slot";
  function clearHints() {
    for (const el of doc.querySelectorAll(`.${HINT}`)) el.remove();
    for (const el of doc.querySelectorAll(`[${HINT_SLOT}]`)) el.removeAttribute(HINT_SLOT);
    doc.documentElement.removeAttribute("data-t3plus-jump-hints");
    hintsShown = false;
  }
  /** Brings t3+'s hints in line with T3's; false when T3 shows none. */
  function syncHints() {
    const theirs = splitsProjects() ? doc.querySelector(`${T3_SELECTORS.jumpHint}:not(.${HINT})`) : null;
    if (!theirs) {
      if (hintsShown) clearHints();
      return false;
    }
    const context = labelContext();
    const want = new Map();
    for (const [i, t] of (profileThreads(9) ?? []).slice(0, 9).entries()) {
      const label = t.row && labelFor(`thread.jump.${i + 1}`, threadRules(), mac, context);
      if (label) want.set(t.row, label);
    }
    for (const el of doc.querySelectorAll(`.${HINT}`)) {
      const row = el.closest(T3_SELECTORS.sidebarRow);
      if (want.get(row) !== el.textContent) {
        el.parentElement?.removeAttribute(HINT_SLOT);
        el.remove();
      }
    }
    for (const [row, label] of want) {
      const slot = row.querySelector(`${T3_SELECTORS.jumpHint}:not(.${HINT})`)?.parentElement ?? row.querySelector("[data-t3plus-bot-status]") ?? row.querySelector(ROW_STATUS_SLOT);
      if (!slot || slot.querySelector(`:scope > .${HINT}`)) continue;
      const hint = doc.createElement("kbd");
      hint.className = `${theirs.className} ${HINT}`.trim();
      hint.setAttribute("aria-hidden", "true");
      hint.setAttribute(T3_SELECTORS.jumpHint.slice(1, -1), ""); // shown by T3's slot rule, which hides the rest
      hint.textContent = label;
      slot.setAttribute(HINT_SLOT, "");
      slot.append(hint);
    }
    doc.documentElement.setAttribute("data-t3plus-jump-hints", "");
    hintsShown = true;
    return true;
  }
  // T3 shows its hints a moment after the keys' modifiers are pressed, and redraws them as
  // rows change: looked at often while a modifier is held, and once after it is let go.
  // Without T3's hints for 2 s (a release this window never heard of), the look stops.
  let hintTimer = 0;
  let quietSince = 0;
  function watchHints(on) {
    if (on) {
      quietSince = Date.now();
      if (!hintTimer) {
        hintTimer = win.setInterval(() => {
          if (syncHints()) quietSince = Date.now();
          else if (Date.now() - quietSince > 2000) watchHints(false);
        }, 50);
      }
      return;
    }
    if (hintTimer) win.clearInterval(hintTimer);
    hintTimer = 0;
    win.setTimeout(syncHints, 60); // T3 takes its hints away on the keys' release
  }
  const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift"]);
  const onKeyUp = (event) => {
    if (MODIFIER_KEYS.has(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) watchHints(false);
  };
  const onBlur = () => {
    watchHints(false);
    dropNote(); // a notification or a link opens a thread while T3 is in the background
  };
  const onPopState = () => dropNote(); // back or forward: never T3's move after a send

  // Send and go to the next thread (the newer builds' Cmd+Enter in a thread's composer): T3
  // sends, then opens the thread after this one in its whole list, often another profile's.
  // That move, made within a moment of the key and with nothing pressed or clicked since,
  // opens the open profile's next thread instead. T3's router holds the move back before T3
  // shows the thread (holdSend); without one to ask, followRoute takes it back after.
  let sendNext = null; // { from, anchor, next, t3Next, profile, at }: the thread sent from (its address, its row), the open profile's rows after it then, T3's own, in which profile
  let unblockSend = null; // lets T3's router go again (holdSend)
  let sendTimer = 0; // drops the note once it is too old to count, and its hold with it
  /** Lets T3's router go again. */
  function liftHold() {
    const unblock = unblockSend;
    unblockSend = null;
    try {
      unblock?.();
    } catch {
      // T3's router went with the page
    }
  }
  /** Forgets the send noted (and lets T3's router go). */
  function dropNote() {
    sendNext = null;
    win.clearTimeout(sendTimer);
    liftHold();
  }
  /** Whether a row is on T3's Settled or Snoozed shelf: T3's next thread is never one. */
  const parked = (r) => [`${SHELF_PREFIX}settled`, `${SHELF_PREFIX}snoozed`].includes(rowParentOf(r.row));
  /** Whether `thread` is T3's own pick now: the first of the rows T3 had after the sent one when
   *  the key was pressed that is still listed and neither settled nor snoozed (T3 checks its
   *  own again as it moves). Any thread when T3 drew no list then (its search in its place). */
  function t3Pick(sent, thread) {
    if (sent.t3Next === null) return true;
    const inner = sidebarInner();
    return thread === sent.t3Next.find((key) => {
      const row = rowOf(inner, key);
      return row !== null && !parked({ row });
    });
  }
  /** Whether T3's move to `thread`, made at `at`, is its move after the send `sent`: in time,
   *  away from the thread sent from, to T3's own pick, with the profile sent from still open. */
  const afterSend = (sent, thread, at = Date.now()) => sent !== null && at - sent.at <= SEND_NEXT_MS && sent.from !== thread && sent.profile === state.active && t3Pick(sent, thread);
  function noteSend(event) {
    // A key pressed since (not the send key still held: T3 does not repeat it either): what
    // opens next is the user's.
    if (sendNext && !event.repeat && !MODIFIER_KEYS.has(event.key)) dropNote();
    if (event.repeat || event.isComposing || !couldBeShortcut(event) || !newerRules() || !splitsProjects()) return;
    const el = event.target;
    if (!el?.closest?.(T3_SELECTORS.composerEditor) || !el.closest(T3_SELECTORS.chatComposerArea) || !sendsToNext(event)) return;
    const from = currentThread();
    if (!from) return;
    // The open profile's rows after this one, read now, as T3 reads its own: the send moves this
    // thread to the top of its folder (T3 sorts a folder by the last message sent) before T3 moves.
    const anchor = currentThreadKey();
    const rows = profileThreads() ?? [];
    const at = rows.findIndex((r) => r.key === anchor);
    const next = at < 0 ? [] : rows.slice(at + 1).filter((r) => !r.key.startsWith(DRAFT_PREFIX) && !parked(r)).map((r) => r.key);
    // T3's own: every row after this one in its whole list (every profile's), nothing settled or
    // snoozed. Not known (null) while T3 draws no list: its search shows in the list's place (and
    // opening a result keeps it), yet T3 still moves by its whole list.
    const items = [...(sidebarInner()?.querySelectorAll(T3_SELECTORS.threadItem) ?? [])].filter((item) => !item.closest(`[${T3PLUS.ownedAttr}]`));
    const i = items.findIndex((item) => item.getAttribute(T3_ATTRS.threadItem) === anchor);
    const t3Next = !items.length ? null : i < 0 ? [] : items.slice(i + 1).map((item) => ({ key: item.getAttribute(T3_ATTRS.threadItem), row: item.querySelector(T3_SELECTORS.sidebarRow) })).filter((r) => !parked(r)).map((r) => r.key);
    sendNext = { from, anchor, next, t3Next, profile: state.active, at: Date.now() };
    win.clearTimeout(sendTimer);
    sendTimer = win.setTimeout(dropNote, SEND_NEXT_MS);
    holdSend();
  }
  // T3's router (window.__TSR_ROUTER__) asks each of its blockers before it moves: T3's move into
  // another profile after the send is held back there, before T3 shows the thread, since showing
  // it marks it seen (its Completed and Woke marks go). The open profile's next one opens instead.
  function holdSend() {
    if (unblockSend) return; // held already: the hold reads the note when asked
    try {
      const history = win.__TSR_ROUTER__?.history;
      if (typeof history?.block !== "function") return; // no router to ask: followRoute takes T3's move back after it
      const unblock = history.block({ enableBeforeUnload: false, blockerFn: holdsMove });
      if (typeof unblock === "function") unblockSend = unblock;
    } catch {
      // not held: followRoute takes T3's move back after it
    }
  }
  /** T3's router asks before a move: true holds it back (T3's move after the send into another
   *  profile, its own pick). Never throws: T3 drops a move its blocker throws on. */
  function holdsMove(move) {
    try {
      const sent = sendNext;
      const thread = move?.action === "PUSH" ? threadKeyFromPath(move.nextLocation?.pathname ?? "") : null;
      // Never while previewing another profile or opening a thread ourselves.
      if (!running || !sent || !thread || slide || pendingThread()) return false;
      const owner = threadProfile(thread);
      const at = Date.now();
      if (owner === null || owner === state.active || !afterSend(sent, thread, at)) return false;
      // Held: the note waits for the follow, a task later (once T3's router has dropped the move),
      // which judges the move as at its time, however late it runs.
      win.clearTimeout(sendTimer);
      win.setTimeout(() => {
        if (running && !followSend(thread, at)) dropNote();
      }, 0);
      return true;
    } catch {
      liftHold(); // every move goes through, and followRoute takes T3's back after it
      return false;
    }
  }
  /** Whether `event` is send and go to the next thread in a thread's composer, by the rules in
   *  force: with no turn running (with one, T3 sends alongside it and stays), and under either
   *  send setting (Enter or Cmd+Enter sends), which t3+ cannot see. The page is read only for
   *  a key some rule has. */
  function sendsToNext(event) {
    let context = null;
    const read = (composerRequiresModifier) => () => ({
      ...(context ??= { ...shortcutContext(event.target), composerFocus: true, editableFocus: true, draftThreadRoute: false, turnRunning: false, composerEmpty: false }),
      composerRequiresModifier,
    });
    return [false, true].some((modifier) => commandFor(event, threadRules(), mac, read(modifier)) === "composer.sendAndNextThread");
  }
  /**
   * T3 opened `thread`, another profile's, after send and go to the next thread (or is about
   * to: held back): the open profile's next thread opens instead, as T3 picks it. That is the
   * first of the rows noted after the sent one when the key was pressed (no draft, nothing
   * settled or snoozed) that is still listed and still neither, as T3 checks its own again.
   * Past its last, a new thread in the same project (its folder's button), as T3 does past the
   * end of its list; failing that, the thread sent from (still open where T3's move was held
   * back: nothing to open). The note is used up. False when the move, made at `at`, was no such
   * one (not T3's own pick, too late, or the profile changed since the send).
   */
  function followSend(thread, at = Date.now()) {
    const sent = sendNext;
    dropNote();
    if (!afterSend(sent, thread, at)) return false;
    const listed = new Set((profileThreads() ?? []).filter((r) => !parked(r)).map((r) => r.key));
    const next = sent.next.find((key) => listed.has(key));
    if (next) navigate(next);
    else if (!newThreadIn(threadProjects.get(sent.anchor) ?? threadProjects.get(sent.from)) && currentThread() !== sent.from) navigate(sent.from);
    return true;
  }
  /** Asks T3 for a new thread in `project`, by its folder's own button (newer builds); false without one in reach. */
  function newThreadIn(project) {
    const attr = T3_ATTRS.sidebarActionFor;
    if (!project || !attr) return false;
    const button = [...(sidebarInner()?.querySelectorAll(`[${attr}="${cssEscape(FOLDER_PREFIX + project)}"]`) ?? [])].find((el) => !el.closest(`[${T3PLUS.ownedAttr}]`));
    const lifted = button ? ownInert(button) : null;
    if (!lifted) return false;
    for (const el of lifted) el.removeAttribute("inert");
    try {
      button.click();
    } finally {
      for (const el of lifted) el.setAttribute("inert", "");
    }
    return true;
  }
  // The newer builds step at the window in the capture phase and stop the key there: the
  // document never hears it. Where the loader hands t3+ each key before T3's own listeners
  // (window.__t3plusKeysFirst: inject/page-hooks.js KEYS_FIRST_SOURCE, inlined into the boot
  // script inject/frontend-boot.js), t3+ steps from there (start()). The jumps
  // (T3 runs them in the bubble phase) and t3+'s own keys stay in the document's capture
  // phase, which skips a key already run first: no key runs twice.
  const firstSeen = new WeakMap(); // keydown event -> whether its step was run
  const onKeyFirst = (event) => {
    if (firstSeen.has(event)) return;
    // T3 may stop a key at the window (its steps, a send while dictating): noted here first.
    noteSend(event);
    firstSeen.set(event, onThreadKey(event, "step"));
  };
  const onKeyDown = (event) => {
    if (event.key === "Escape" && dragging) endDrag(event, false);
    if (MODIFIER_KEYS.has(event.key) && splitsProjects()) watchHints(true);
    if (!firstSeen.has(event)) noteSend(event); // (else noted first, onKeyFirst)
    const first = firstSeen.get(event);
    if (first || onThreadKey(event, first === undefined ? "any" : "jump")) return;
    // Ctrl+Shift+1..9: open that profile. Cmd+digit stays T3's. Not while the
    // rename field is in use (the editor belongs to the profile being renamed).
    if (!isEnabled() || !event.ctrlKey || !event.shiftKey || event.metaKey || event.altKey) return;
    if (editor?.contains(event.target)) return;
    // In T3's terminal the keys belong to the program running there (vim's Ctrl+^), in its
    // shortcut recorder to the shortcut being recorded.
    if (event.target?.closest?.(T3_SELECTORS.terminal) || recording(event.target)) return;
    // None behind t3+'s own sheet, nor in the newer builds from inside a confirmation (T3 runs
    // no shortcut there; the older ones still do, and so does this key there).
    if (doc.querySelector(OWN_SHEET) || (newerRules() && inConfirmation(event.target))) return;
    const n = /^Digit([1-9])$/.exec(event.code)?.[1];
    const target = n && state.list[Number(n) - 1];
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return; // held down: one switch
    switchTo(target.id);
  };
  const onClick = (event) => {
    if (navigation.pending?.profile != null && !event.defaultPrevented && event.target.closest?.(`${T3_SELECTORS.sidebarRow}, [${T3PLUS.statusThreadAttr}], a[href]`)) navigation.cancel();
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopPropagation();
  };

  // ---------- Projects nobody has placed ----------
  // Those T3 shows when profiles first keep track go to the first profile, where
  // every project used to belong. One that shows up after that was just added, so it
  // joins the open profile: put in the first one, it vanished as soon as it was made.
  let adoptUntil = null;
  function placeNew(projects) {
    if (!projects.length) return false;
    const t = Date.now();
    // A list without the mark (an older backup imported, a window still on an older
    // t3+) starts a new grace period: its unplaced projects are the existing ones.
    if (state.adopted) adoptUntil = null;
    else adoptUntil ??= t + ADOPT_GRACE_MS;
    const adopting = !state.adopted && t < adoptUntil;
    let fresh = [...new Set(projects)].filter((project) => !Object.hasOwn(state.projects, project));
    let placed = state.projects;
    if (fresh.length) {
      // Past the cap, as many as there is room for (roomFor): the others stay unplaced.
      placed = roomFor(placed, fresh.length);
      fresh = fresh.slice(0, MAX_PROJECTS - Object.keys(placed).length);
    }
    if (!fresh.length && (state.adopted || adopting)) return false;
    const to = adopting ? state.list[0].id : state.active;
    save({ ...state, projects: { ...placed, ...Object.fromEntries(fresh.map((project) => [project, to])) }, ...(adopting ? {} : { adopted: true }) });
    return true;
  }
  // The folders T3 has shown this session (sync). Placed folders are kept up to a cap and
  // nothing else removes one, so the map fills up with deleted projects' and other machines'.
  const seenProjects = new Set();
  /**
   * `projects` (most recently placed last) with room made for `n` more where it is full:
   * the least recently placed of the folders not seen this session go. A folder seen stays
   * (dropped, it would come back as a new one and join the open profile), so with too few
   * others to drop there is less room.
   */
  function roomFor(projects, n) {
    let over = Object.keys(projects).length + n - MAX_PROJECTS;
    if (over <= 0) return projects;
    const kept = {};
    for (const [project, id] of Object.entries(projects)) {
      if (over > 0 && !seenProjects.has(project)) over -= 1;
      else kept[project] = id;
    }
    return kept;
  }

  // ---------- Applying it to T3's sidebar ----------
  // The sidebar with the thread rows (there can be a second, right-hand one), or the
  // first one while it has none yet: the dots show in an empty sidebar too. Looked up
  // once a task: a switch asks for it a dozen times, and each lookup searches the page.
  let innerFound = null;
  let innerKept = false;
  function sidebarInner() {
    if (!innerKept || !innerFound?.isConnected) keepInner(findSidebarInner(doc) ?? doc.querySelector(T3_SELECTORS.sidebarInner));
    return innerFound;
  }
  function keepInner(inner) {
    innerFound = inner;
    if (innerKept) return;
    innerKept = true;
    queueMicrotask(() => {
      innerKept = false;
      innerFound = null;
    });
  }
  // Whether this copy may have hidden rows (from the start: an orphaned copy may have).
  let hidAny = true;
  /** Shows every row t3+ hid: profiles off, or no footer to put the dots in. */
  function showAll() {
    if (!hidAny) return;
    hidAny = false;
    for (const el of doc.querySelectorAll(`[${OFF_ATTR}]`)) {
      el.removeAttribute(OFF_ATTR);
      el.removeAttribute("inert");
    }
  }
  function folderList() {
    const inner = sidebarInner();
    return inner?.querySelector(T3_SELECTORS.projectFolderItem)?.parentElement ?? null;
  }

  // The app replaces positions whenever the list, its order or a parent
  // changes. A new title or status alone cannot change profile membership.
  let filtered = null;
  function sync(found = null, positions = null) {
    const previous = filtered;
    filtered = null;
    if (found) keepInner(found);
    if (!isEnabled() || !loaded) {
      if (navigation.pending?.profile != null) navigation.cancel();
      finishLanding?.();
      watchWheel(null);
      if (slide) {
        landNow();
        gesture = null;
      }
      if (bar.isConnected) bar.remove();
      tintSky(null);
      setShown(null);
      showAll();
      return;
    }
    const inner = sidebarInner();
    const footer = inner?.querySelector(T3_SELECTORS.sidebarFooter);
    watchWheel(inner);
    if (!footer) {
      if (bar.isConnected) bar.remove();
      showAll();
      return;
    }
    if (bar.parentElement !== footer || footer.firstElementChild !== bar) footer.prepend(bar);
    renderDots();
    if (positions && previous?.positions === positions && previous.state === state && previous.footer === footer && !slide) {
      filtered = previous;
      followRoute();
      return;
    }
    // Hidden rows are also inert: T3's arrow-key navigation in the sidebar skips
    // [inert] rows, and stopped at a hidden one (display: none takes no focus).
    const hide = (el, off) => {
      if (el.hasAttribute(OFF_ATTR) === off) return;
      el.toggleAttribute(OFF_ATTR, off);
      el.toggleAttribute("inert", off);
      if (off) hidAny = true;
    };
    const folders = [];
    for (const folder of inner.querySelectorAll(T3_SELECTORS.projectFolderItem)) {
      const header = folder.querySelector(T3_SELECTORS.folderHeader);
      if (!header) continue;
      const project = folderProject(header);
      folders.push([folder, project]);
      seenProjects.add(project);
    }
    if (placeNew(folders.map(([, project]) => project))) return; // saved, and synced again with it
    for (const [folder, project] of folders) hide(folder, profileOf(state, project) !== state.active);
    if (slide?.ghost) refreshCopy(slide);
    // A folder's threads are its next siblings, not its children: each row names
    // its folder in data-sidebar-parent, or the thread T3 nests it under (a fork, a
    // subagent: in that thread's folder, noted just above). Pinned and settled threads
    // stay everywhere.
    // Remember the keyboard order in this same walk. While T3's search is
    // showing instead, keep the previous list for its thread shortcuts.
    const items = inner.querySelectorAll(T3_SELECTORS.threadItem);
    const listed = new Set();
    for (const item of items) {
      const project = parentProject(rowParentOf(item.querySelector(T3_SELECTORS.rowParent)));
      const thread = item.getAttribute(T3_ATTRS.threadItem);
      if (thread && (threadProjects.get(thread) ?? null) !== project) {
        // Noted again (most recent last, for the bound below), or no more once out of any
        // folder (settled, pinned, T3's flat list): the folder it was in no longer says.
        threadProjects.delete(thread);
        if (project !== null) {
          threadProjects.set(thread, project);
          if (threadProjects.size > 3000) threadProjects.delete(threadProjects.keys().next().value);
        }
      }
      const visible = inOpenProfile(project);
      hide(item, !visible);
      if (visible && thread && !thread.startsWith(DRAFT_PREFIX) && !item.closest(`[${T3PLUS.ownedAttr}]`)) listed.add(thread);
    }
    if (items.length) lastListed = [...listed];
    if (positions) filtered = { positions, footer, state };
    followRoute();
  }

  return {
    sync,
    navigation,
    get state() {
      return state;
    },
    start() {
      running = true;
      changedEvent?.addListener?.(onChanged);
      doc.addEventListener("pointerdown", onPointerDown, true);
      doc.addEventListener("pointermove", onPointerMove, true);
      doc.addEventListener("pointerup", onPointerUp, true);
      doc.addEventListener("pointercancel", onPointerCancel, true);
      doc.addEventListener("keydown", onKeyDown, true);
      // Handed each key before T3's own listeners, where the loader does that (onKeyFirst).
      if (win.__t3plusKeysFirst) win.__t3plusKeydown = onKeyFirst;
      doc.addEventListener("keyup", onKeyUp, true);
      win.addEventListener("blur", onBlur);
      win.addEventListener("popstate", onPopState);
      doc.addEventListener("click", onClick, true);
      doc.addEventListener("contextmenu", onContextMenu, true);
      doc.addEventListener("selectstart", onSelectStart, true);
      hookHistory();
      try {
        const stopBegin = trackpad?.onBegin(onTouchBegin) ?? null;
        const stopEnd = trackpad?.onEnd?.(onTouchEnd) ?? null;
        endReports = typeof stopEnd === "function";
        stopTouch = stopBegin || stopEnd ? () => (stopBegin?.(), stopEnd?.()) : null;
      } catch {
        stopTouch = null; // no report: the pause decides, as in the Chrome extension
      }
      return load();
    },
    stop() {
      navigation.cancel();
      filtered = null;
      changedEvent?.removeListener?.(onChanged);
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("pointermove", onPointerMove, true);
      doc.removeEventListener("pointerup", onPointerUp, true);
      doc.removeEventListener("pointercancel", onPointerCancel, true);
      doc.removeEventListener("keydown", onKeyDown, true);
      // Only while it is this copy's (another copy of t3+ may have set its own since).
      if (win.__t3plusKeydown === onKeyFirst) win.__t3plusKeydown = null;
      dropNote(); // the note, and its hold on T3's router
      doc.removeEventListener("keyup", onKeyUp, true);
      win.removeEventListener("blur", onBlur);
      win.removeEventListener("popstate", onPopState);
      if (hintTimer) win.clearInterval(hintTimer);
      hintTimer = 0;
      clearHints();
      doc.removeEventListener("click", onClick, true);
      doc.removeEventListener("contextmenu", onContextMenu, true);
      doc.removeEventListener("selectstart", onSelectStart, true);
      try {
        stopTouch?.();
      } catch {
        // T3's bridge went with the window
      }
      stopTouch = null;
      endReports = false;
      ended = true; // the end of a touch begun now is no longer reported
      unhookHistory();
      menuProject = null;
      running = false;
      win.clearTimeout(swipeTimer);
      const flush = persistTimer !== null;
      if (flush) {
        win.clearTimeout(persistTimer);
        persistTimer = null;
      }
      landNow();
      if (gesture) win.cancelAnimationFrame?.(gesture.frame);
      gesture = null;
      for (const el of doc.querySelectorAll("[data-t3plus-profile-next]")) el.remove();
      releaseFocus?.();
      dragging?.ghost.remove();
      dragging?.shield.remove();
      dragging = null;
      pending = null;
      doc.documentElement.removeAttribute("data-t3plus-profile-drag");
      closeEditor();
      loaded = false;
      sync();
      // The thread note not yet written. Storage may turn it down (an extension reloaded
      // under this copy): write() reports that as a rejection, never a throw.
      if (flush) write().catch(() => {});
    },
    /**
     * The app's own view in T3's list's place (the Status view), which a switch slides
     * instead of the list (null: none). view: {
     *   element() -> Element | null    that view, while it is the one on screen,
     *   copyFor(id) -> { element, redraw() -> boolean }
     *                                  a copy of it as profile `id` shows it (made inert and
     *                                  unfindable here), drawn again by redraw() where what it
     *                                  shows has changed (true: something was),
     *   hold()                         a slide moves it: it goes out as it is,
     *   show()                         draw the open profile now, releasing any hold }
     */
    setSlideView(view) {
      slideView = view;
    },
    /** Drop the preview when the app changes the view it was moving. */
    landNow,
    /** A swipe in progress or a project being dragged to a dot:
     *  other main-thread work waits for it (the app's glow warming). */
    busy: () => slide !== null || dragging !== null,
    /** For tests and the settings panel. */
    switchTo,
    save,
    /** Settings → t3+: a profile's icon or colors (checked as stored values are). */
    update(id, patch) {
      // Before the stored profiles have loaded, the one default profile here is not them:
      // saving it would replace them all.
      if (!loaded || !state.list.some((p) => p.id === id)) return Promise.resolve();
      return save({ ...state, list: state.list.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
    },
    projectMenu,
    projectMenuPick,
    /** Whether the stored profiles have loaded (until then Settings shows none). */
    isLoaded: () => loaded,
    /** Whether this T3 draws the night sky a profile can color (and the browser can turn it). */
    hasSky: () => skyTint && Boolean(nightSky()),
    /** For a preview: the turn that gives the sky the color `value` (null: T3's sky). */
    skyTurnFor: (value) => (skyTint && profileHex(value) ? skyTurn(value, skyBase()) : null),
  };
}
