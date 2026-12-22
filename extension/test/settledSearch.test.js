import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { createSettledSearch, SEARCHING_ATTR } from "../src/settledSearch.js";

// T3's list with its Settled shelf: the header, its placeholder, two settled rows and "Show more".
function setup(t, { expanded = true } = {}) {
  const dom = new JSDOM(`<!doctype html><body><div data-slot="sidebar-inner"><ul id="list">
    <li data-testid="sidebar-settled-header"><button data-sidebar-row="shelf:settled" aria-expanded="${expanded}">Settled</button></li>
    <li data-testid="sidebar-settled-placeholder"></li>
    <li><div data-sidebar-row="e:1" data-sidebar-parent="shelf:settled">One</div></li>
    <li><div data-sidebar-row="e:2" data-sidebar-parent="shelf:settled">Two</div></li>
    <li><button data-sidebar-row="settled:more">Show 15 more</button></li>
  </ul></div></body>`, { pretendToBeVisual: true });
  t.after(() => dom.window.close());
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const win = dom.window;
  const doc = win.document;
  const asked = [];
  const opened = [];
  const search = createSettledSearch({ doc, win, ask: (s) => asked.push(s), open: (key) => opened.push(key) });
  const inner = doc.querySelector('[data-slot="sidebar-inner"]');
  const sync = (enabled = true) => search.sync({ inner, enabled });
  const type = (text) => {
    const input = search.element.querySelector("input");
    input.value = text;
    input.dispatchEvent(new win.Event("input"));
  };
  const key = (k) => search.element.querySelector("input").dispatchEvent(new win.KeyboardEvent("keydown", { key: k, bubbles: true }));
  const hits = () => [...search.element.querySelectorAll(".t3plus-settled-hit")].map((b) => b.querySelector(".t3plus-settled-hit-title").textContent);
  const note = () => search.element.querySelector(".t3plus-settled-note");
  return { win, doc, search, asked, opened, sync, type, key, hits, note, list: doc.getElementById("list"), header: doc.querySelector('[data-testid="sidebar-settled-header"]') };
}

test("settled search: under T3's Settled header while that shelf is open; coalesces edits in the same task; the matches take the settled rows' place; one opens its thread", (t) => {
  const s = setup(t);
  s.sync();
  assert.equal(s.header.nextElementSibling, s.search.element, "right under the header");
  assert.ok(s.search.element.hasAttribute("data-t3plus-owned"));
  s.type("wri");
  s.type("write");
  assert.deepEqual(s.asked, [], "not while typing");
  assert.equal(s.note().textContent, "Searching…");
  assert.ok(s.list.hasAttribute(SEARCHING_ATTR), "T3's settled rows make way");
  t.mock.timers.tick(0);
  assert.deepEqual(s.asked, [{ id: s.asked[0].id, query: "write" }], "one search, the last typed");
  s.search.receive({ id: s.asked[0].id - 1, results: [{ key: "e:old", title: "Old" }] });
  assert.deepEqual(s.hits(), [], "an answer to an older search is dropped");
  s.search.receive({ id: s.asked[0].id, ok: true, more: false, results: [{ key: "e:1", title: "writeup", project: "streams", at: new Date().toISOString() }, { key: "e:9", title: "pw", project: "pw", snippet: "…its writeup…" }] });
  assert.deepEqual(s.hits(), ["writeup", "pw"]);
  assert.equal(s.note().hidden, true);
  assert.match(s.search.element.querySelector(".t3plus-settled-hit-meta").textContent, /^streams · now$/);
  s.search.element.querySelectorAll(".t3plus-settled-hit")[1].click();
  s.key("Enter");
  assert.deepEqual(s.opened, ["e:9", "e:1"], "a click opens that one; Enter in the field, the first");
});

test("a newer search keeps the previous hits in place until its own reply and never opens an outdated result on Enter", (t) => {
  const s = setup(t);
  s.sync();
  s.type("re");
  t.mock.timers.tick(0);
  const first = s.asked[0].id;
  s.search.receive({ id: first, results: [{ key: "e:1", title: "Review" }] });
  const hit = s.search.element.querySelector(".t3plus-settled-hit");
  s.type("repo");
  s.search.receive({ id: first, results: [] });
  assert.equal(s.search.element.querySelector(".t3plus-settled-hit"), hit);
  s.key("Enter");
  assert.deepEqual(s.opened, []);
  t.mock.timers.tick(0);
  s.search.receive({ id: s.asked[1].id, results: [{ key: "e:2", title: "Reports" }] });
  s.key("Enter");
  assert.deepEqual(s.opened, ["e:2"]);
  s.type("a".repeat(300));
  t.mock.timers.tick(0);
  assert.equal(s.asked[2].query.length, 200, "stays within the loader's limit");
});

test("settled search: nothing matching says so; Escape clears it and T3's rows are back; closing the shelf or turning it off clears it", (t) => {
  const s = setup(t);
  s.sync();
  s.type("zzz");
  t.mock.timers.tick(150);
  s.search.receive({ id: s.asked.at(-1).id, ok: true, results: [], more: false });
  assert.equal(s.note().textContent, "No settled threads match.");
  s.search.receive({ id: s.asked.at(-1).id, ok: false, results: [] });
  assert.equal(s.note().textContent, "Could not search. Try again.");
  s.key("Escape");
  assert.equal(s.search.element.querySelector("input").value, "");
  assert.equal(s.list.hasAttribute(SEARCHING_ATTR), false);
  assert.equal(s.note().hidden, true);

  s.type("abc");
  s.sync();
  s.header.remove(); // T3 drawing its list anew: kept for when the header is back
  s.sync();
  assert.equal(s.search.element.isConnected, false);
  assert.equal(s.search.element.querySelector("input").value, "abc");
  assert.equal(s.list.hasAttribute(SEARCHING_ATTR), false, "T3's rows are not left hidden");
  s.list.prepend(s.header);
  s.sync();
  assert.ok(s.list.hasAttribute(SEARCHING_ATTR));
  s.header.querySelector("button").setAttribute("aria-expanded", "false");
  s.sync();
  assert.equal(s.search.element.isConnected, false, "gone while the shelf is closed");
  assert.equal(s.search.element.querySelector("input").value, "", "and cleared");
  assert.equal(s.list.hasAttribute(SEARCHING_ATTR), false);

  s.header.querySelector("button").setAttribute("aria-expanded", "true");
  s.sync();
  s.type("x");
  s.sync(false);
  assert.equal(s.search.element.isConnected, false, "turned off");
  assert.equal(s.list.hasAttribute(SEARCHING_ATTR), false);
});

test("settled search: keys stay in it (T3's list has its own); arrows move between the field and the matches", (t) => {
  const s = setup(t);
  s.sync();
  let reached = 0;
  s.list.addEventListener("keydown", () => (reached += 1));
  s.type("w");
  t.mock.timers.tick(150);
  s.search.receive({ id: s.asked.at(-1).id, ok: true, results: [{ key: "e:1", title: "A" }, { key: "e:2", title: "B" }] });
  const input = s.search.element.querySelector("input");
  const [a, b] = s.search.element.querySelectorAll(".t3plus-settled-hit");
  input.focus();
  s.key("ArrowDown");
  assert.equal(s.doc.activeElement, a);
  a.dispatchEvent(new s.win.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  assert.equal(s.doc.activeElement, b);
  b.dispatchEvent(new s.win.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  a.dispatchEvent(new s.win.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  assert.equal(s.doc.activeElement, input);
  s.key("j");
  assert.equal(reached, 0, "T3's list heard none of them");
});

test("settled search: opening and closing the shelf is followed at once, with no check of t3+'s in between", async (t) => {
  const s = setup(t, { expanded: false });
  s.sync();
  assert.equal(s.search.element.isConnected, false);
  const toggle = s.header.querySelector("button");
  toggle.setAttribute("aria-expanded", "true");
  await Promise.resolve();
  assert.equal(s.search.element.isConnected, true, "there once the shelf opens");
  s.type("abc");
  toggle.setAttribute("aria-expanded", "false");
  await Promise.resolve();
  assert.equal(s.search.element.isConnected, false, "gone once it closes");
  assert.equal(s.list.hasAttribute(SEARCHING_ATTR), false, "and T3's rows are back");
  s.search.stop();
  toggle.setAttribute("aria-expanded", "true");
  await Promise.resolve();
  assert.equal(s.search.element.isConnected, false, "stopped: no longer followed");
});
