// A search under T3's Settled shelf in the sidebar. T3 lists only its newest settled threads
// (the rest behind "Show more"), so the search is the loader's: it looks through every settled
// thread in T3's database (inject/feeds-worker.js searchSettled) and answers with the newest
// that match. While there is something typed, T3's settled rows make way for the matches; a
// match opens its thread as its row would. The desktop app only (the Chrome extension has no
// loader to ask).
import { setAttr, setHidden, setText, createBuilder } from "./dom.js";
import { T3PLUS } from "./config.js";
import { ago } from "./statusView.js";

const HEADER = '[data-testid="sidebar-settled-header"]';
const TOGGLE = '[data-sidebar-row="shelf:settled"]';
/** On T3's list while a search has text: its settled rows and "Show more" are hidden (content.css). */
export const SEARCHING_ATTR = "data-t3plus-settled-searching";

/**
 * @param {object} o
 * @param {Document} o.doc
 * @param {Window} o.win
 * @param {(search: {id: number, query: string}) => void} o.ask  hands a search to the loader
 * @param {(key: string, row: HTMLButtonElement) => void} o.open  opens a thread
 */
export function createSettledSearch({ doc, win, ask, open }) {
  const h = createBuilder(doc);
  const input = h("input", { type: "search", class: "t3plus-settled-input", placeholder: "Search settled", "aria-label": "Search settled threads", spellcheck: "false", autocomplete: "off" });
  const list = h("div", { class: "t3plus-settled-hits", role: "list", hidden: true });
  const note = h("p", { class: "t3plus-settled-note", role: "status", "aria-live": "polite", hidden: true });
  const element = h("li", { class: "t3plus-settled-search", [T3PLUS.ownedAttr]: "", "data-thread-selection-safe": "true" }, [input, list, note]);

  let query = ""; // as typed
  let asked = 0; // the current input, including a request about to go out
  let answer = null; // the latest answer that came back for it
  let drawn = null;
  let timer = null;
  let searchingList = null; // T3's list, while its settled rows are hidden

  const trimmed = () => query.replace(/\s+/g, " ").trim().slice(0, 200);
  const hits = () => [...list.querySelectorAll(".t3plus-settled-hit")];

  function schedule() {
    win.clearTimeout(timer);
    timer = null;
    asked += 1;
    if (!trimmed()) {
      answer = null;
      return;
    }
    // Coalesce synchronous edits. The hub already runs just one query at a
    // time and keeps only the newest one waiting for it.
    timer = win.setTimeout(() => {
      timer = null;
      ask({ id: asked, query: trimmed() });
    }, 0);
  }

  function draw() {
    const q = trimmed();
    if (!q) {
      drawn = null;
      list.replaceChildren();
      setHidden(list, true);
      setText(note, "");
      setHidden(note, true);
      return;
    }
    // What came for the latest search; the last matches stay while a newer one is on its way.
    if (answer && drawn !== answer) {
      drawn = answer;
      const now = Date.now();
      list.replaceChildren(
        ...answer.results.map((r) => {
          const at = Date.parse(r.at ?? "");
          const meta = [r.project, Number.isFinite(at) ? ago(at, now) : ""].filter(Boolean).join(" · ");
          const hit = h("button", { type: "button", class: "t3plus-settled-hit", role: "listitem", "data-key": r.key, title: r.title }, [
            h("span", { class: "t3plus-settled-hit-title", text: r.title }),
            meta ? h("span", { class: "t3plus-settled-hit-meta", text: meta }) : null,
            r.snippet ? h("span", { class: "t3plus-settled-hit-snippet", text: r.snippet }) : null,
          ]);
          hit.addEventListener("click", () => open(r.key, hit));
          return hit;
        }),
      );
      setHidden(list, answer.results.length === 0);
    }
    const waiting = !answer || answer.id !== asked || timer !== null;
    const shown = answer?.results.length ?? 0;
    let text = "";
    if (waiting && !shown) text = "Searching…";
    else if (!waiting && answer.ok === false) text = "Could not search. Try again.";
    else if (!waiting && !shown) text = "No settled threads match.";
    else if (answer?.more) text = `The newest ${shown} that match.`;
    setText(note, text);
    setHidden(note, !text);
  }

  input.addEventListener("input", () => {
    query = input.value;
    schedule();
    draw();
    markList();
  });
  // Keys stay here: T3's list has its own (arrows, Enter, typing to find a row).
  element.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return; // T3's and t3+'s shortcuts
    e.stopPropagation();
    const all = hits();
    const at = all.indexOf(doc.activeElement);
    if (e.key === "Escape") {
      e.preventDefault();
      if (input.value) {
        input.value = "";
        input.dispatchEvent(new win.Event("input"));
      }
      input.focus();
    } else if (e.key === "ArrowDown" && all.length) {
      e.preventDefault();
      all[Math.min(all.length - 1, at + 1)].focus();
    } else if (e.key === "ArrowUp" && at >= 0) {
      e.preventDefault();
      (at === 0 ? input : all[at - 1]).focus();
    } else if (e.key === "Enter" && e.target === input && all.length && answer?.id === asked) {
      e.preventDefault();
      all[0].click();
    }
  });

  /** T3's list hides its settled rows while there is something typed. */
  function markList() {
    const next = element.isConnected && trimmed() ? element.parentElement : null;
    if (searchingList && searchingList !== next) searchingList.removeAttribute(SEARCHING_ATTR);
    searchingList = next;
    if (next) setAttr(next, SEARCHING_ATTR, "");
  }

  function clear() {
    win.clearTimeout(timer);
    timer = null;
    query = "";
    input.value = "";
    answer = null;
    asked += 1;
    draw();
  }

  // Opening or closing the shelf is no change t3+'s checks look at (T3 keeps its rows, only
  // its toggle says so): the toggle is watched here, and the search follows it at once.
  let last = null; // what the last check said: { inner, enabled }
  let watched = null; // the toggle watched
  const watcher = typeof win.MutationObserver === "function" ? new win.MutationObserver(() => last && place(last)) : null;
  function watch(toggle) {
    if (toggle === watched) return;
    watcher?.disconnect();
    watched = toggle;
    if (toggle) watcher?.observe(toggle, { attributes: true, attributeFilter: ["aria-expanded"] });
  }
  function place({ inner, enabled }) {
    const header = enabled ? (inner?.querySelector(HEADER) ?? null) : null;
    const toggle = header?.querySelector(TOGGLE) ?? null;
    watch(toggle);
    const expanded = toggle?.getAttribute("aria-expanded") === "true";
    if (!header || !expanded) {
      if (element.isConnected) element.remove();
      if ((header && !expanded) || !enabled) {
        if (query) clear();
      }
      markList();
      return;
    }
    if (header.nextElementSibling !== element) header.after(element);
    markList();
  }

  return {
    element,
    /**
     * Under T3's Settled header while that shelf is open. Closed, the search is cleared; not
     * found (T3 drawing its list anew, the sidebar closed), it is kept for when it is back.
     */
    sync(where) {
      last = where;
      place(where);
    },
    /** The loader's answer to a search: kept only for the latest one. */
    receive(message) {
      if (!message || message.id !== asked || !trimmed()) return;
      answer = { id: message.id, ok: message.ok !== false, more: message.more === true, results: Array.isArray(message.results) ? message.results.filter((r) => r && typeof r.key === "string" && typeof r.title === "string").slice(0, 60) : [] };
      draw();
    },
    stop() {
      last = null;
      watch(null);
      clear();
      element.remove();
      markList();
    },
  };
}
