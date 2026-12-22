import { NON_THREAD_ROUTE_SEGMENTS, SIDEBAR_ROW_PREFIX, T3_SELECTORS, T3PLUS, selectorParts } from "./config.js";

// Reads T3's sidebar through its stable row hooks. t3+ never moves, re-creates
// or re-parents T3's rows; bot rows are decorated in place (bots.js).

const INNER_HOOKS = selectorParts(T3_SELECTORS.sidebarInner);
const ROWS = `${T3_SELECTORS.threadItem}, ${T3_SELECTORS.projectFolderItem}`;
const holdsRows = (inner) => inner.querySelector(ROWS) !== null;
const DOCUMENT_POSITION_PRECEDING = 2;

/**
 * The thread sidebar: the first sidebar-inner in the page that holds thread rows
 * or project folders. Null on pages where the sidebar shows something else (or
 * nothing), so nothing is read from an unrelated panel. Each hook is looked up on
 * its own (a document-wide query of the list was the slow path, in every check), and
 * the walk stops at its first match unless that one holds no rows.
 */
export function findSidebarInner(doc) {
  let found = null;
  for (const hook of INNER_HOOKS) {
    const first = doc.querySelector(hook);
    const inner = !first || holdsRows(first) ? first : ([...doc.querySelectorAll(hook)].find(holdsRows) ?? null);
    if (inner && (!found || found.compareDocumentPosition(inner) & DOCUMENT_POSITION_PRECEDING)) found = inner;
  }
  return found;
}

/**
 * Snapshot of the sidebar's rows.
 * threads: [{ key, li, row, parent, folderKey, title, titleEl, ariaLabel, current }]
 * folders: Map<logicalProjectKey, { li, row }>
 */
export function scanSidebar(inner, { textOf = null } = {}) {
  const threads = [];
  const folders = new Map();
  if (!inner) return { threads, folders };

  for (const row of inner.querySelectorAll(T3_SELECTORS.sidebarRow)) {
    const id = row.getAttribute("data-sidebar-row") ?? "";
    const li = row.closest("li");
    // T3's list motion fades removed rows out as inert, aria-hidden clones; skip them.
    if (li && li.hasAttribute("inert") && li.getAttribute("aria-hidden") === "true") continue;
    if (id.startsWith(SIDEBAR_ROW_PREFIX.folder)) {
      if (li) folders.set(id.slice(SIDEBAR_ROW_PREFIX.folder.length), { li, row });
      continue;
    }
    if (id.startsWith(SIDEBAR_ROW_PREFIX.shelf)) continue; // a shelf's heading ("Settled"), not a thread
    const item = row.closest(T3_SELECTORS.threadItem);
    if (!item || item.getAttribute("data-thread-item") !== id) continue;
    const parent = row.getAttribute("data-sidebar-parent");
    threads.push({
      key: id,
      li: item,
      parent,
      folderKey: parent?.startsWith(SIDEBAR_ROW_PREFIX.folder) ? parent.slice(SIDEBAR_ROW_PREFIX.folder.length) : null,
      ...readThreadContent(row, textOf),
    });
  }
  return { threads, folders };
}

/** A thread whose identity, position and parent stayed the same. */
export function readThreadContent(row, textOf = null) {
  return {
    row, ...readRowTitle(row, textOf),
    ariaLabel: row.getAttribute("aria-label") ?? "",
    current: row.getAttribute("aria-current") === "page",
  };
}

// While T3 writes a new title, newer builds lay a shimmering copy of it inside the title span
// (T3_SELECTORS.rowTitleShimmer, aria-hidden): the span is still the title.
const onlyHiddenChildren = (span) => [...span.children].every((child) => child.getAttribute("aria-hidden") === "true");

/** A title span's own text, without the hidden copy in it (`text` reads an element's whole text). */
function ownText(span, text) {
  let value = text(span);
  for (let child = span.lastElementChild; child; child = child.previousElementSibling) {
    const inner = text(child);
    // Not after the span's own text: its own text nodes as they are.
    if (!value.endsWith(inner)) return [...span.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join("");
    value = value.slice(0, value.length - inner.length);
  }
  return value;
}

/**
 * T3 renders the title twice: an sr-only copy (exact text) and an aria-hidden
 * visible span with a dir attribute. Returns both (visible one may be null
 * while the row is being renamed). `textOf(el)` reads an element's text (screenshot
 * mode passes one that sees through its stand-ins: read back, a stand-in title was
 * taken for the real one, and the row's status and the remembered title with it).
 */
export function readRowTitle(row, textOf = null) {
  const text = (el) => (textOf ? textOf(el) : (el.textContent ?? ""));
  const srOnly = row.querySelector(T3_SELECTORS.rowSrOnlyTitle);
  let title = srOnly ? text(srOnly) : "";
  let titleEl = null;
  if (title) {
    for (const span of row.querySelectorAll(T3_SELECTORS.rowVisibleTitle)) {
      if (span.childElementCount === 0 && text(span) === title) {
        titleEl = span;
        break;
      }
    }
  }
  if (!titleEl) {
    // T3's project-grouped rows have no sr-only copy: the visible [dir] span is the title.
    const span = row.querySelector(T3_SELECTORS.rowDirTitle);
    const value = span && onlyHiddenChildren(span) ? ownText(span, text) : null;
    if (value !== null && (!title || value === title)) {
      titleEl = span;
      title ||= value;
    }
  }
  if (!titleEl && !title) {
    // T3 leaves dir off a title with no letter in it ("2025", only emoji): then the
    // title is the plain span the row's label ("<title>, <status>, <project>") starts with.
    // Not the copy T3 shimmers over a title it is writing anew: the span it lies in.
    const label = row.getAttribute("aria-label") ?? "";
    for (const span of row.querySelectorAll("span")) {
      if (!onlyHiddenChildren(span) || span.hasAttribute("role") || span.closest(`[${T3PLUS.ownedAttr}], ${T3_SELECTORS.rowTitleShimmer}`)) continue;
      const value = ownText(span, text);
      if (value.trim() && (label === value || label.startsWith(`${value}, `))) {
        titleEl = span;
        title = value;
        break;
      }
    }
  }
  return { title, titleEl };
}

/** "/<environmentId>/<threadId>" -> "<environmentId>:<threadId>", else null. */
export function threadKeyFromPath(pathname) {
  const parts = String(pathname ?? "").split("/").filter(Boolean);
  if (parts.length !== 2 || NON_THREAD_ROUTE_SEGMENTS.includes(parts[0])) return null;
  try {
    const [environmentId, threadId] = parts.map(decodeURIComponent);
    return environmentId && threadId ? `${environmentId}:${threadId}` : null;
  } catch {
    return null;
  }
}
