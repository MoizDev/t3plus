import assert from "node:assert/strict";
import { test } from "node:test";
import { createNavigation } from "../src/navigation.js";
import { createDom, virtualClock } from "./helpers.js";

function setup() {
  const { window: win } = createDom("/e/a", `
    <li data-thread-item="e:b">
      <div data-sidebar-row="e:b" role="button"><span id="label">B</span><button>Menu</button></div>
    </li>
    <button data-settings-section="/settings/chat">Chat</button>`);
  const doc = win.document;
  const clock = virtualClock(win);
  const tasks = [];
  win.scheduler = { postTask: (task) => tasks.push(task) };
  const navigation = createNavigation(win, doc);
  doc.addEventListener("click", navigation.onClick, true);
  const opened = [];
  const row = doc.querySelector("[data-sidebar-row]");
  const settings = doc.querySelector("[data-settings-section]");
  const label = doc.getElementById("label");
  for (const el of [row, settings]) el.addEventListener("click", () => opened.push(el));
  const click = (el, options) => el.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, ...options }));
  return { navigation, clock, tasks, opened, row, settings, label, click };
}

test("a native thread or settings selection paints first and opens exactly once", async () => {
  const { clock, tasks, opened, row, settings, label, click } = setup();
  for (const target of [row, settings]) {
    click(target === row ? label : target);
    assert.ok(target.hasAttribute("data-t3plus-opening"));
    assert.equal(opened.length, 0);
    await clock.frames();
    assert.equal(opened.length, 0);
    tasks.shift()();
    assert.deepEqual(opened.splice(0), [target]);
    assert.ok(!target.hasAttribute("data-t3plus-opening"));
    await clock.advance(100);
    assert.equal(opened.length, 0);
  }
});

test("another surface supersedes a pending click and a recycled row cannot open a different chat", async () => {
  const { navigation, clock, tasks, opened, row, label, click } = setup();
  click(label);
  await clock.frames();
  navigation.request({ thread: "e:c", open: () => opened.push("c") });
  tasks.shift()();
  assert.ok(!row.hasAttribute("data-t3plus-opening"));
  await clock.advance(70);
  tasks.shift()();
  assert.deepEqual(opened, ["c"]);
  click(label);
  row.setAttribute("data-sidebar-row", "e:d");
  await clock.advance(70);
  assert.deepEqual(opened, ["c"]);
});

test("row actions, modified clicks and double clicks keep the original event", () => {
  const { navigation, opened, row, label, click } = setup();
  for (const options of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { detail: 2 }, { button: 1 }]) {
    assert.equal(click(label, options), true);
  }
  assert.equal(click(row.querySelector("button")), true);
  assert.equal(opened.length, 7);
  assert.equal(navigation.pending, null);
});

test("an immediate activation or an unrelated route change cancels the old destination", async () => {
  const { clock, tasks, opened, row, settings, label, click } = setup();
  click(label);
  await clock.frames();
  settings.click();
  tasks.shift()();
  assert.deepEqual(opened, [settings]);
  click(label);
  row.ownerDocument.defaultView.history.pushState({}, "", "/e/elsewhere");
  await clock.advance(80);
  assert.deepEqual(opened, [settings]);
  assert.ok(!row.hasAttribute("data-t3plus-opening"));
});
