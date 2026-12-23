import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { T3PLUS, T3_SELECTORS } from "../src/config.js";
import { createDemoMode } from "../src/demoMode.js";
import { projectInitials } from "../src/demoText.js";
import { createHealth, GRACE_MS } from "../src/health.js";
import { threadProjectColor } from "../src/projectColor.js";
import { createApp, createDom, ruleBody, settle } from "./helpers.js";

// T3 builds after 2026-11-16 (0.1.14, the 2026-12 nightlies) next to the 2026-11-16 one:
// the new-thread hero, row lines, the hover card's model icon, translated labels and the
// contrast tokens. Every fixture keeps T3's own classes from its sources (ChatView.tsx,
// SidebarThreadRow.tsx, ThreadDetailsSection.tsx, routes/_chat.settings.tsx).

/** The overlay's classes: OLD's hero, NEW's hero (a column with a ::before spacer), docked (both). */
const OLD_HERO = "pointer-events-none absolute inset-0 z-20 flex items-center";
const NEW_HERO =
  "pointer-events-none absolute inset-0 z-20 flex flex-col before:basis-[max(0px,calc(50%-5rem))] *:shrink-0 [@media(max-height:34rem)]:before:basis-[max(0px,calc(100%-12rem))]";
const DOCKED = "pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2";

/** The new-thread page: the overlay holds the lane, the stack, the hanging headline and the composer. */
const draftPage = (overlayClass) => `
  <main><div data-chat-canvas>
    <div data-workspace-area="conversation"></div>
    <div data-chat-composer-overlay="true" class="${overlayClass}">
      <div class="chat-composer-lane w-full"><div data-chat-composer-stack="true" class="group/composer-stack pointer-events-auto relative z-10 mx-auto w-full">
        <div class="absolute inset-x-0 bottom-full"><div class="pb-4"><h1>What should we build?</h1></div></div>
        <div class="relative z-10"><div data-chat-composer-surface="true"><div data-chat-composer-body="true"><div data-testid="composer-editor"></div></div></div></div>
      </div></div>
    </div>
  </div></main>`;

const noFeed = { homeFeed: { readCache: async () => null, load: async () => null } };

/** A health check whose clock the test sets. */
function healthAt(doc, path) {
  let now = 0;
  const win = { performance: { now: () => now }, setTimeout: () => 1, clearTimeout: () => {} };
  const health = createHealth({ win, doc, routePath: () => path });
  return {
    /** The problems once a part missing now would be past its grace period. */
    settled() {
      health.check();
      now += GRACE_MS + 1;
      return health.check();
    },
  };
}

test("the hero overlay is found on both builds (OLD centers it, NEW fills the pane with a spacer column); a docked one is not", () => {
  const doc = createDom("/draft/abc", "").window.document;
  for (const [cls, hero] of [[OLD_HERO, true], [NEW_HERO, true], [DOCKED, false]]) {
    doc.body.innerHTML = `<div data-chat-composer-overlay="true" class="${cls}"></div>`;
    assert.equal(doc.body.firstElementChild.matches(T3_SELECTORS.heroOverlay), hero, cls);
  }
});

test("on NEW's new-thread page the cards mount, t3+ places the composer, and docking it leaves the hero at once", async () => {
  const dom = createDom("/draft/abc", draftPage(NEW_HERO));
  const doc = dom.window.document;
  const overlay = doc.querySelector(T3_SELECTORS.composerOverlay);
  Object.defineProperty(overlay, "clientHeight", { configurable: true, value: 900 }); // jsdom lays nothing out
  const { app } = createApp(dom, undefined, noFeed);
  await app.start();
  app.watcher.flush();
  const html = doc.documentElement;
  assert.ok(html.hasAttribute(T3PLUS.homeAttr), "the new-thread page is seen without items-center");
  assert.ok(overlay.hasAttribute(T3PLUS.heroAttr), "the overlay t3+ lays out is marked (the CSS hides its spacer by it)");
  assert.equal(doc.getElementById(T3PLUS.homeId)?.parentElement, doc.querySelector(T3_SELECTORS.composerStack), "the cards hang from the composer stack");
  assert.match(overlay.style.getPropertyValue("padding-top"), /^\d+px$/, "t3+ sets the composer's place itself");

  overlay.className = DOCKED; // the first message sent
  await settle();
  assert.equal(html.hasAttribute(T3PLUS.homeAttr), false);
  assert.equal(overlay.hasAttribute(T3PLUS.heroAttr), false);
  assert.equal(overlay.style.getPropertyValue("padding-top"), "", "its padding goes with it");
  assert.equal(doc.getElementById(T3PLUS.homeId), null);
  app.watcher.flush();
  assert.equal(html.hasAttribute(T3PLUS.homeAttr), false, "a docked overlay is no hero on the next check either");
  app.stop();
});

test("the composer's lane is the overlay's own; an empty timeline's lane (NEW) is not it", () => {
  const doc = createDom(
    "/env1/a1",
    `<div data-chat-canvas><div class="chat-composer-lane pointer-events-none absolute inset-x-0 top-0" id="timeline-lane"></div>
     <div data-chat-composer-overlay="true" class="${DOCKED}"><div class="chat-composer-lane w-full" id="composer-lane"></div></div></div>`,
  ).window.document;
  assert.equal(doc.querySelector(T3_SELECTORS.composerLane)?.id, "composer-lane");
  assert.deepEqual([...doc.querySelectorAll(T3_SELECTORS.composerLane)].map((el) => el.id), ["composer-lane"]);
});

test("health sees NEW's new-thread page and still reports a hero overlay T3 renamed", () => {
  for (const cls of [OLD_HERO, NEW_HERO]) {
    const doc = createDom("/draft/abc", draftPage(cls)).window.document;
    assert.deepEqual(healthAt(doc, "/draft/abc").settled(), [], cls);
  }
  // Neither hero class: the headline still says this is the new-thread page.
  const doc = createDom("/draft/abc", draftPage("pointer-events-none absolute z-20 flex flex-col")).window.document;
  assert.deepEqual(healthAt(doc, "/draft/abc").settled(), [{ feature: "New-thread page widgets", missing: ["new-thread composer"] }]);
  // A draft T3 docked (a worktree being set up) has no headline: nothing to check.
  const docked = createDom("/draft/abc", draftPage(DOCKED).replace(/<div class="absolute inset-x-0 bottom-full">.*?<\/h1><\/div><\/div>/, "")).window.document;
  assert.equal(docked.querySelector(T3_SELECTORS.overlayHeadline), null);
  assert.deepEqual(healthAt(docked, "/draft/abc").settled(), []);
});

test("a T3 shown in another language reads as whole (health finds every part by markup)", () => {
  const thread = createDom(
    "/env1/a1",
    `<div data-workspace-area="conversation"><div class="messages-timeline-scroll"></div></div>
     <div data-chat-composer-overlay="true" class="${DOCKED}"><div class="chat-composer-lane w-full"><div data-chat-composer-stack="true"><div data-chat-composer-surface="true"></div></div></div></div>
     <aside data-thread-details-panel="inline"><div data-thread-details-card>
       <section aria-label="Nutzungslimits"><div><h3 id="thread-details-usage-heading" class="sr-only">Nutzungslimits</h3></div></section>
     </div></aside>`,
  ).window.document;
  thread.documentElement.lang = "de";
  assert.deepEqual(healthAt(thread, "/env1/a1").settled(), []);

  const settings = createDom("/settings/appearance", `<nav><a data-settings-section="/settings/appearance">Darstellung</a></nav>`).window.document;
  settings.documentElement.lang = "de";
  assert.deepEqual(healthAt(settings, "/settings/appearance").settled(), []);
});

test("translated labels: the usage section, the thread breadcrumb and Settings' actions are found by markup", () => {
  const doc = createDom(
    "/env1/a1",
    `<header data-chat-header><nav aria-label="Thread-Brotkrumen" id="thread-nav"><ol>
       <li><span data-slot="workspace-breadcrumb-text">acme</span></li>
       <li aria-current="page"><h2 id="heading">Lohnabrechnung</h2></li>
     </ol></nav></header>
     <div data-thread-details-card>
       <section id="usage" aria-labelledby="thread-details-usage-heading"><div><h3 id="thread-details-usage-heading">Nutzungslimits</h3></div></section>
       <section id="other" aria-label="Automatisierungen"><div><h3 id="thread-details-automations-heading">Automatisierungen</h3></div></section>
     </div>
     <div data-workspace-area="settings"><header>
       <nav aria-label="Einstellungen-Brotkrumen" id="settings-nav"><ol><li aria-current="page">Allgemein</li></ol></nav>
       <div id="actions"><button>Gerätestandards wiederherstellen</button><button aria-label="Schließen" id="close"></button></div>
     </header></div>`,
  ).window.document;
  doc.documentElement.lang = "de";
  assert.deepEqual([...doc.querySelectorAll(T3_SELECTORS.threadDetailsUsage)].map((el) => el.id), ["usage"]);
  assert.equal(doc.querySelector(T3_SELECTORS.breadcrumbNav)?.id, "thread-nav");
  assert.equal(doc.querySelector(T3_SELECTORS.breadcrumbHeading)?.id, "heading");
  assert.equal(doc.querySelector(T3_SELECTORS.settingsHeaderActions)?.id, "actions");
  assert.equal(doc.querySelector(T3_SELECTORS.settingsBreadcrumb)?.id, "settings-nav");
  // bots.js extends the heading's selector with one more attribute: it stays one complex selector.
  doc.getElementById("heading").setAttribute("data-t3plus-bot-breadcrumb", "");
  assert.equal(doc.querySelector(`${T3_SELECTORS.breadcrumbHeading}[data-t3plus-bot-breadcrumb]`)?.id, "heading");
  // The English labels (OLD, or NEW in English) still match.
  doc.getElementById("thread-nav").removeAttribute("aria-label");
  doc.getElementById("thread-nav").closest("header").removeAttribute("data-chat-header");
  assert.equal(doc.querySelector(T3_SELECTORS.breadcrumbNav), null);
  doc.getElementById("thread-nav").setAttribute("aria-label", "Thread breadcrumb");
  assert.equal(doc.querySelector(T3_SELECTORS.breadcrumbNav)?.id, "thread-nav");
});

test("content.css: NEW's hero spacer gives way to t3+'s padding; translated pages, bot cards and contrast tokens", () => {
  const css = readFileSync(new URL("../src/styles/content.css", import.meta.url), "utf8");
  const hero = '[data-chat-composer-overlay="true"][data-t3plus-hero]:is([class~="items-center"], [class~="inset-0"])';
  assert.match(ruleBody(`html[data-t3plus-widgets] ${hero}`), /align-items: flex-start !important;/);
  assert.match(ruleBody(`html[data-t3plus-widgets] ${hero}::before`), /display: none !important;/, "NEW's spacer would push the composer down again");
  // The usage section hides by its label or its heading, in any language.
  assert.match(
    ruleBody('html[data-t3plus-home] [data-thread-details-card] section[aria-label="Usage limits"],\nhtml[data-t3plus-home] [data-thread-details-card] section:has(> div > #thread-details-usage-heading)'),
    /display: none !important;/,
  );
  // The Settings breadcrumb in the CSS is config.js's.
  assert.ok(css.includes(`html[data-t3plus-settings] ${T3_SELECTORS.settingsBreadcrumb} li[aria-current="page"] {`));
  assert.match(ruleBody('[data-t3plus-settings-hide="actions"] > :not([aria-label="Close"]):not(:last-child)'), /display: none !important;/);
  // A bot's card is as tall as its lines, also where NEW holds it at a min-height.
  const bot = ruleBody("[data-t3plus-bot-body]");
  assert.match(bot, /height: auto !important;/);
  assert.match(bot, /min-height: 0 !important;/);
  // NEW paints rows, rings and the accent through --contrast-* (OLD lacks them: its tokens are the fallback).
  assert.doesNotMatch(css, /(?<!--contrast-ring, )var\(--ring\b/, "every ring tries --contrast-ring first");
  assert.doesNotMatch(css, /(?<!--contrast-accent, )var\(--accent\b/, "every accent tries --contrast-accent first");
  assert.doesNotMatch(css, /(?<!--contrast-sidebar-row-(?:active|hover), )var\(--sidebar-row-(?:active|hover)\b/, "every row shade tries the contrast one first");
  assert.ok(css.includes("var(--contrast-ring, var(--ring, var(--primary)))"));
  assert.ok(css.includes("var(--contrast-sidebar-row-active, var(--sidebar-row-active, "));
  assert.ok(css.includes("var(--contrast-sidebar-row-hover, var(--sidebar-row-hover, "));
});

// A card row in NEW's markup: the top line holds its items in a div (the status slot stays
// beside it) and is h-10 when a wrapping title shares it; the default layout puts the machine
// first on the meta line, its icon and name in one span.
const badgeSrc = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#059669"/><text>NO</text></svg>').toString("base64")}`;
const newCardRow = ({ key = "env1:n1", title = "Pay rent to landlord", project = "notes", topLine = "h-5 items-center", badge = "img", slot = "min-w-8" } = {}) => `
  <li data-thread-item="${key}"><div role="button" data-sidebar-row="${key}" aria-label="${title}, ${project}">
    <span class="sr-only">${title}</span>
    <div class="relative z-10 px-(--sidebar-row-content-inset) py-(--sidebar-content-inset) h-(--sidebar-card-height)">
      <div class="flex min-w-0 gap-1.5 ${topLine}">
        <div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-clip -mr-0.75 pr-0.75">
          ${
            badge === "img"
              ? `<img src="${badgeSrc}" alt="" class="size-3.5 shrink-0 rounded-[25%] object-contain size-4">`
              : `<span aria-hidden="true" data-slot="project-monogram" class="inline-flex size-4 shrink-0 items-center justify-center size-4"><svg viewBox="0 0 16 16" class="size-full text-lime-600"><text x="8" y="10.8">NO</text></svg></span>`
          }
          <span class="truncate font-normal text-secondary-label text-xs">${project}</span>
        </div>
        <span class="group/sidebar-status-slot relative ml-auto flex h-5 shrink-0 items-stretch justify-end text-xs ${slot}"><span>2d</span></span>
      </div>
      <div class="mt-1 flex min-w-0 gap-1.5 overflow-hidden h-5 items-center"><span aria-hidden="true" dir="ltr">${title}</span></div>
      <div class="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 overflow-x-clip text-secondary-label text-xs">
        <span class="flex items-center gap-1.5 text-secondary-label text-xs" id="machine"><svg aria-hidden="true" class="size-3.5 shrink-0 text-icon-muted"></svg><span class="min-w-0 truncate">Sam's MacBook Pro</span></span>
        <span class="flex items-center gap-1.5 text-secondary-label text-xs" id="branch"><span class="flex min-w-0"><span>sam/</span><span>rent-fix</span></span></span>
      </div>
    </div>
  </div></li>`;

test("row selectors find NEW's top line (h-5 or h-10), its project and badge in the wrapper, and the status slot with or without min-w-8", () => {
  const doc = createDom("/", `<ul>${newCardRow({ topLine: "h-10 items-start", slot: "" })}</ul>`).window.document;
  const row = doc.querySelector("[data-sidebar-row]");
  const top = row.querySelector(T3_SELECTORS.cardRowTopLine);
  assert.ok(top?.classList.contains("h-10"), "a top line a wrapping title shares");
  const body = row.querySelector(T3_SELECTORS.cardRowBody);
  assert.equal(body.querySelector(T3_SELECTORS.rowTopLine), top);
  assert.equal(top.querySelector(T3_SELECTORS.rowLineProject)?.textContent, "notes");
  assert.equal(top.querySelector(T3_SELECTORS.rowLineBadge)?.getAttribute("src"), badgeSrc);
  assert.ok(row.querySelector(T3_SELECTORS.rowStatusSlot)?.classList.contains("group/sidebar-status-slot"), "the slot without min-w-8 (no time shown)");
  // A project icon still loading is a hidden <img> beside T3's fallback: not the badge.
  top.querySelector("img").setAttribute("hidden", "");
  assert.equal(top.querySelector(T3_SELECTORS.rowLineBadge), null);
  // OLD's top line holds its items directly.
  const old = createDom("/", `<div class="flex h-5"><img class="size-4" src="${badgeSrc}"><span class="truncate">notes</span><span class="group/sidebar-status-slot relative ml-auto flex h-5 min-w-8 shrink-0">2d</span></div>`).window.document;
  const line = old.body.firstElementChild;
  assert.equal(line.querySelector(T3_SELECTORS.rowLineProject)?.textContent, "notes");
  assert.equal(line.querySelector(T3_SELECTORS.rowLineBadge)?.tagName, "IMG");
  assert.equal(old.querySelector(T3_SELECTORS.rowStatusSlot), line.lastElementChild);
});

test("the project color is read from the badge in NEW's top line wrapper", () => {
  const doc = createDom("/", `<ul>${newCardRow({ topLine: "h-10 items-start" })}</ul>`).window.document;
  const row = doc.querySelector("[data-sidebar-row]");
  assert.equal(threadProjectColor({ folders: new Map() }, { folderKey: null, row }), "#059669");
});

test("screenshot mode covers NEW's card row: project name, its letter badge or monogram, and the machine as a machine", () => {
  for (const badge of ["img", "monogram"]) {
    const doc = createDom("/", `<div data-slot="sidebar-inner"><ul>${newCardRow({ badge })}</ul></div>`).window.document;
    const row = doc.querySelector("[data-sidebar-row]");
    const project = () => row.querySelector("span.truncate.font-normal").textContent;
    const machine = () => doc.getElementById("machine").textContent;
    const branch = () => doc.getElementById("branch").textContent;
    const demo = createDemoMode(doc);
    demo.apply({ sidebarInner: doc.querySelector(T3_SELECTORS.sidebarInner) });
    assert.notEqual(project(), "notes", badge);
    assert.notEqual(row.querySelector("[dir]").textContent, "Pay rent to landlord");
    if (badge === "img") assert.equal(row.querySelector("img").getAttribute("data-t3plus-demo-badge"), "", "the letter badge is redrawn");
    else assert.notEqual(row.querySelector("svg text").textContent, "NO", "the monogram's letters are the stand-in's");
    assert.ok(!machine().includes("MacBook") && !machine().includes("/"), `a machine's stand-in, not a branch's: ${machine()}`);
    assert.ok(!branch().includes("rent-fix") && branch().includes("/"), `the branch keeps a branch's stand-in: ${branch()}`);
    demo.restore();
    assert.equal(project(), "notes");
    assert.equal(machine(), "Sam's MacBook Pro");
    assert.equal(branch(), "sam/rent-fix");
    if (badge === "img") assert.equal(row.querySelector("img").hasAttribute("data-t3plus-demo-badge"), false);
    else assert.equal(row.querySelector("svg text").textContent, "NO");
  }
});

test("screenshot mode keeps OLD's meta line: a leading icon makes its name a machine, else a branch", () => {
  const meta = (inner) => `<div data-slot="sidebar-inner"><ul><li><div role="button" data-sidebar-row="env1:o1" aria-label="Fix login, notes">
    <div class="relative z-10"><div class="flex h-5"><span class="truncate">notes</span></div>
      <div class="mt-1 flex"><span aria-hidden="true" dir="ltr">Fix login</span></div>
      <div class="mt-0.5 flex min-w-0 items-center gap-1.5 text-secondary-label text-xs">${inner}</div></div></div></li></ul></div>`;
  const machineDoc = createDom("/", meta('<svg aria-hidden="true" class="size-3 shrink-0"></svg><span class="min-w-0 flex-1 truncate" id="item">build-mac-01</span>')).window.document;
  createDemoMode(machineDoc).apply({ sidebarInner: machineDoc.querySelector(T3_SELECTORS.sidebarInner) });
  const machine = machineDoc.getElementById("item").textContent;
  assert.ok(machine !== "build-mac-01" && !machine.includes("/"), machine);
  const branchDoc = createDom("/", meta('<span class="flex min-w-0 flex-1" id="item"><span>me/</span><span>login-fix</span></span>')).window.document;
  createDemoMode(branchDoc).apply({ sidebarInner: branchDoc.querySelector(T3_SELECTORS.sidebarInner) });
  const branch = branchDoc.getElementById("item").textContent;
  assert.ok(branch !== "me/login-fix" && branch.includes("/"), branch);
});

test("screenshot mode reads NEW's hover card model line by its .opacity-60 icon: the model stays, the instance name is covered", () => {
  const line = (inner) => `<div class="flex min-w-0 items-center gap-2">${inner}</div>`;
  const doc = createDom("/", `<div data-slot="tooltip-popup"><div class="flex min-w-0 max-w-80 flex-col gap-2 px-1 py-2">
    <div class="min-w-0 truncate text-xs leading-tight font-medium text-foreground">Rotate the payroll keys</div>
    <div class="grid gap-1.5 pl-0.5 text-xs text-muted-foreground">
      ${line('<span class="relative inline-flex"><svg class="size-3 shrink-0 opacity-60"></svg></span><div class="min-w-0 truncate text-foreground/75" id="model">GPT-5.5 · Acme work</div>')}
      ${line('<span class="relative inline-flex"><svg class="size-3 shrink-0 opacity-60"></svg></span><div class="min-w-0 truncate text-foreground/75" id="plain">Opus 5.5</div>')}
    </div></div></div>`).window.document;
  const demo = createDemoMode(doc);
  demo.apply({});
  const model = doc.getElementById("model").textContent;
  assert.ok(model.startsWith("GPT-5.5 · ") && !model.includes("Acme"), model);
  assert.equal(doc.getElementById("plain").textContent, "Opus 5.5", "a model is no machine");
  demo.restore();
  assert.equal(doc.getElementById("model").textContent, "GPT-5.5 · Acme work");
});

// NEW lets the rows be arranged (Settings > Appearance; threadRowLayout.ts): every item can go on
// any line, or be hidden. The items as SidebarThreadRow.tsx (itemNode) draws them.
const ITEM = {
  monogram: `<span aria-hidden="true" data-slot="project-monogram" class="inline-flex size-4 shrink-0 items-center justify-center"><svg viewBox="0 0 16 16" class="size-full overflow-hidden rounded-[25%] font-mono select-none text-lime-600"><text x="8" y="10.8">AP</text></svg></span>`,
  icon: `<img src="${badgeSrc}" alt="" class="size-3.5 shrink-0 rounded-[25%] object-contain size-4">`,
  project: `<span class="truncate font-normal text-secondary-label text-xs min-w-0 max-w-max basis-0 grow-[100]" id="project">acme-payroll</span>`,
  machine: `<span class="flex items-center gap-1.5 text-secondary-label text-xs min-w-0 max-w-max basis-0 grow-[100]" id="machine"><svg aria-hidden="true" class="size-3.5 shrink-0 text-icon-muted"></svg><span class="min-w-0 truncate">Sam's MacBook Pro</span></span>`,
  // A worktree's icon, then MiddleTruncate's head and tail.
  branch: `<span class="flex items-center gap-1.5 text-secondary-label text-xs min-w-0 max-w-max basis-0 grow-[100]" id="branch"><span role="img" aria-label="Worktree" class="inline-flex items-center justify-center"><svg class="size-3.5 shrink-0 text-icon-muted"></svg></span><span class="flex min-w-0"><span class="inline-flex min-w-0 max-w-full overflow-hidden whitespace-nowrap"><span class="peer min-w-0 overflow-hidden whitespace-pre">sam/</span><span class="shrink-0 whitespace-pre">payroll-keys</span></span></span></span>`,
  title: `<span class="min-w-0 text-start text-sm font-medium truncate text-foreground min-w-12 max-w-max basis-0 grow-[100]" dir="ltr" id="title">Rotate payroll keys</span>`,
  // The title while T3 writes a new one: its shimmering copy holds the text again.
  shimmerTitle: `<span class="min-w-0 text-start text-sm font-medium relative truncate text-muted-foreground" dir="ltr" id="title">Rotate payroll keys<span aria-hidden="true" class="live-activity-focus pointer-events-none absolute inset-y-0 select-none"><span class="live-activity-focus-counter block"><span class="live-activity-focus-aligned block text-foreground truncate" id="shimmer">Rotate payroll keys</span></span></span></span>`,
  // The time's place, showing the status (its working time in an aria-hidden span).
  working: `<span class="min-w-0 shrink-[0.01] truncate text-secondary-label text-xs tabular-nums [&_svg]:size-3.5" id="time"><span class="inline-flex items-center gap-1 font-medium text-sky-600"><svg class="lucide lucide-circle-dashed size-4"></svg>Working<span aria-hidden="true"><span class="tabular-nums">2m</span></span></span></span>`,
  spacer: `<span class="min-w-0 flex-1"></span>`,
};

/** A NEW card row with these items on its top, middle and meta lines (null: a line that folds). */
const arrangedRow = ({ top = [], middle = null, bottom = null, label = "Rotate payroll keys, acme-payroll" }) => `
  <div data-slot="sidebar-inner"><ul><li data-thread-item="env1:a1"><div role="button" data-sidebar-row="env1:a1" aria-label="${label}">
    <div class="relative z-10 px-(--sidebar-row-content-inset) py-(--sidebar-content-inset) h-(--sidebar-card-height)">
      <div class="flex min-w-0 gap-1.5 h-5 items-center">
        <div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-clip -mr-0.75 pr-0.75">${top.join("")}</div>
        <span class="group/sidebar-status-slot relative ml-auto flex h-5 shrink-0 items-stretch justify-end text-xs"><span class="flex items-center self-center justify-self-end tabular-nums text-secondary-label"></span></span>
      </div>
      ${middle ? `<div class="mt-1 flex min-w-0 gap-1.5 overflow-hidden -mr-0.75 pr-0.75 h-5 items-center">${middle.join("")}</div>` : ""}
      ${bottom ? `<div class="mt-0.5 flex min-h-4 min-w-0 items-center gap-1.5 overflow-x-clip text-secondary-label text-xs -mr-0.75 pr-0.75">${bottom.join("")}</div>` : ""}
    </div>
  </div></li></ul></div>`;

/** Screenshot mode on `html`, and a reader for an element's text by id. */
function demoOn(html) {
  const doc = createDom("/", html).window.document;
  const demo = createDemoMode(doc);
  const text = (id) => doc.getElementById(id)?.textContent;
  return { doc, demo, text, apply: () => demo.apply({ sidebarInner: doc.querySelector(T3_SELECTORS.sidebarInner) }) };
}

test("screenshot mode covers a machine and a branch an arranged NEW row shows on its top or middle line", () => {
  for (const [name, layout] of [
    ["machine and branch on the top line", { top: [ITEM.monogram, ITEM.project, ITEM.machine, ITEM.branch], middle: [ITEM.title] }],
    ["title on top, machine and branch on the middle line", { top: [ITEM.title], middle: [ITEM.machine, ITEM.branch], bottom: [ITEM.project] }],
  ]) {
    const { demo, text, apply } = demoOn(arrangedRow(layout));
    apply();
    assert.ok(!text("machine").includes("MacBook") && !text("machine").includes("/"), `${name}: a machine's stand-in, ${text("machine")}`);
    assert.ok(!text("branch").includes("payroll-keys") && text("branch").includes("/"), `${name}: a branch's stand-in, ${text("branch")}`);
    assert.notEqual(text("project"), "acme-payroll", name);
    assert.notEqual(text("title"), "Rotate payroll keys", name);
    demo.restore();
    assert.equal(text("machine"), "Sam's MacBook Pro", name);
    assert.equal(text("branch"), "sam/payroll-keys", name);
    assert.equal(text("project"), "acme-payroll", name);
  }
});

test("screenshot mode gives a project badge on another line the stand-in's letters, and leaves the status in the time's place as it is", () => {
  const { doc, demo, text, apply } = demoOn(arrangedRow({ top: [ITEM.spacer], middle: [ITEM.title], bottom: [ITEM.monogram, ITEM.project, ITEM.working] }));
  const letters = () => doc.querySelector("svg text").textContent;
  apply();
  assert.equal(letters(), projectInitials(demo.label("project", "acme-payroll")), "the monogram's letters are the stand-in's");
  assert.notEqual(letters(), "AP");
  assert.equal(text("project"), demo.label("project", "acme-payroll"));
  assert.equal(text("time"), "Working2m", "T3's status is no branch");
  demo.restore();
  assert.equal(letters(), "AP");

  // A project icon (an <img> letter badge) on the middle line.
  const icon = demoOn(arrangedRow({ top: [ITEM.project], middle: [ITEM.icon, ITEM.title] }));
  icon.apply();
  const img = icon.doc.querySelector("img");
  assert.equal(img.getAttribute("data-t3plus-demo-badge"), "");
  assert.match(decodeURIComponent(img.style.getPropertyValue("--t3plus-demo-badge")), new RegExp(`>${projectInitials(icon.demo.label("project", "acme-payroll"))}</text>`));
  icon.demo.restore();
  assert.equal(img.hasAttribute("data-t3plus-demo-badge"), false);
});

test("screenshot mode reads the project from the row's label when a layout hides its name", () => {
  const { doc, demo, apply } = demoOn(arrangedRow({ top: [ITEM.monogram, ITEM.title], bottom: [ITEM.machine], label: "Rotate payroll keys, Working, acme-payroll" }));
  apply();
  assert.equal(doc.querySelector("svg text").textContent, projectInitials(demo.label("project", "acme-payroll")));
  demo.restore();
  assert.equal(doc.querySelector("svg text").textContent, "AP");
});

test("screenshot mode keeps the title's own stand-in on the meta line, also while T3 writes a new one", () => {
  const { demo, text, apply } = demoOn(arrangedRow({ top: [ITEM.monogram, ITEM.project], bottom: [ITEM.machine, ITEM.shimmerTitle] }));
  apply();
  const stand = demo.label("title", "Rotate payroll keys");
  assert.equal(text("shimmer"), stand, "the shimmering copy");
  assert.equal(text("title"), stand + stand, "the title and its copy, each a title's stand-in, not a branch's");
  assert.ok(!text("machine").includes("MacBook"));
  demo.restore();
  assert.equal(text("shimmer"), "Rotate payroll keys");
});

test("screenshot mode covers a machine and a branch NEW shows beside a folder row's title", () => {
  const { demo, text, apply } = demoOn(`<div data-slot="sidebar-inner"><ul><li data-thread-item="env1:f1">
    <div role="button" data-sidebar-row="env1:f1" data-sidebar-parent="folder:p1" data-testid="sidebar-row-folder" aria-label="Rotate payroll keys, acme-payroll" class="flex flex-col justify-center px-2.5 py-1.5 ps-9">
      <div class="flex h-6 min-w-0 items-center gap-2.5">${ITEM.title}${ITEM.machine}${ITEM.branch}
        <span class="relative ml-auto flex h-6 min-w-8 shrink-0 items-center justify-end"><span class="inline-flex justify-end tabular-nums text-secondary-label"><span class="text-xs" id="time">2d</span></span></span>
      </div>
    </div></li></ul></div>`);
  apply();
  assert.ok(!text("machine").includes("MacBook") && !text("machine").includes("/"), text("machine"));
  assert.ok(!text("branch").includes("payroll-keys") && text("branch").includes("/"), text("branch"));
  assert.equal(text("time"), "2d");
  demo.restore();
  assert.equal(text("machine"), "Sam's MacBook Pro");
  assert.equal(text("branch"), "sam/payroll-keys");
});

test("screenshot mode covers OLD's card row as before: badge, project, title, branch; the time, PR number and diff stay", () => {
  const { doc, demo, text, apply } = demoOn(`<div data-slot="sidebar-inner"><ul><li data-thread-item="env1:o1">
    <div role="button" data-sidebar-row="env1:o1" aria-label="Rotate payroll keys, acme-payroll"><div class="relative z-10 h-[4.875rem]">
      <div class="flex h-5 min-w-0 items-center gap-1.5"><img src="${badgeSrc}" alt="" class="size-3.5 shrink-0 rounded-[25%] object-contain size-4">
        <span class="min-w-0 flex-1 truncate font-normal text-secondary-label text-xs" id="project">acme-payroll</span>
        <span class="group/sidebar-status-slot relative ml-auto flex h-5 min-w-8 shrink-0 items-stretch justify-end text-xs"><span class="flex items-center tabular-nums" id="time">2d</span></span></div>
      <div class="mt-1 flex min-w-0 items-center gap-1.5"><span class="min-w-0 flex-1 text-start text-sm font-medium truncate" dir="ltr" id="title">Rotate payroll keys</span></div>
      <div class="mt-0.5 flex min-w-0 items-center gap-1.5 text-secondary-label text-xs">
        <span role="img" aria-label="Worktree" class="inline-flex items-center justify-center"><svg class="size-3.5"></svg></span>
        <span class="flex min-w-0 flex-1" id="branch"><span class="inline-flex min-w-0"><span>sam/</span><span>payroll-keys</span></span></span>
        <a data-slot="inline-button" class="inline-flex shrink-0 items-center gap-0.5 font-medium" id="pr"><span class="contents font-normal text-xs tabular-nums"><svg class="size-3"></svg><span class="text-secondary-label">#412</span></span></a>
        <span class="shrink-0 font-mono" id="diff"><span>+12</span> <span>−3</span></span>
        <span aria-hidden="true" class="pointer-events-none ml-auto inline-flex shrink-0 items-center gap-1"><span>C</span></span>
      </div></div></div></li></ul></div>`);
  apply();
  assert.equal(text("project"), demo.label("project", "acme-payroll"));
  assert.equal(doc.querySelector("img").getAttribute("data-t3plus-demo-badge"), "");
  assert.equal(text("title"), demo.label("title", "Rotate payroll keys"));
  assert.equal(text("branch"), demo.label("branch", "sam/payroll-keys"));
  assert.deepEqual([text("time"), text("pr"), text("diff")], ["2d", "#412", "+12 −3"]);
  demo.restore();
  assert.deepEqual([text("project"), text("title"), text("branch")], ["acme-payroll", "Rotate payroll keys", "sam/payroll-keys"]);
});
