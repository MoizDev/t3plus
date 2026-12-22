import { STORAGE_KEYS, T3PLUS } from "./config.js";

// What's New: what changed in each t3+ version, in plain words. After an update it
// opens once on its own (a sheet over T3, like an editor's "What's New" tab); every
// version's notes are in Settings → t3+ → Changelog too. A fresh install opens nothing.
//
// For a release: name the "Unreleased" entry after the new version (package.json),
// as in CHANGELOG.md. Each note is [lead, text]: "Lead: text."

export const WHATS_NEW = Object.freeze([
  {
    version: "0.26.0",
    notes: [
      ["Quicker responses", "text and code appear as they stream. Typing, scrolling and filtering results leave the rest of the page alone."],
      ["Smoother navigation", "profiles, threads, Status, Settled results and Settings show your selection before the page loads. Quick switches skip intermediate chats."],
      ["Faster Settings and charts", "picking a bot leaves the rest of the page alone. Charts redraw faster."],
      ["Profiles only", "a switch in Settings that turns off everything but profiles. Your other choices come back when you turn it off."],
      ["Bot filters", "the Bots list in Settings filters by profile, and by settled or not."],
      ["Settled search", "a search under Settled in the sidebar finds any settled thread, by title, project or what was said."],
      ["Project icons follow bots", "pick a color for a bot and its project's icon in T3 takes it too."],
      ["Smoother swipes", "past the first or last profile the list only nudges, and a scroll can no longer leave it stuck to one side."],
    ],
  },
  {
    version: "0.25.1",
    notes: [
      ["Subagents", "a bot no longer keeps its row of subagents after they finish."],
    ],
  },
  {
    version: "0.25.0",
    notes: [
      ["Newer T3 Code", "on 0.1.16-nightly.20261208.5927 and later, t3+ loads through T3's custom frontend. T3 no longer restarts when it opens. Installed before this? Run steps 3 and 4 of the install again."],
      ["0.1.14 to before 0.1.16-nightly.20261208.5927", "these T3 versions can't load t3+ anymore. Update T3 Code."],
    ],
  },
  {
    version: "0.24.2",
    notes: [
      ["Comes back", "on newer T3 versions, t3+ returns within 20 seconds if it went away while T3 runs. Installed before this? Run the launch agent step of the install again."],
    ],
  },
  {
    version: "0.24.1",
    notes: [
      ["Stays after sleep", "on newer T3 versions, t3+ no longer goes away when the Mac sleeps."],
    ],
  },
  {
    version: "0.24.0",
    notes: [
      ["Newer T3 Code", "t3+ works with T3 Code 0.1.14 and later. T3 restarts once when it opens, so t3+ can load."],
      ["Made for the newer T3", "bots in rearranged rows, the Status view's new states, T3's new thread keys and usage access on the Usage card."],
      ["Fixes", "no false warnings on empty threads or on Usage, and Ctrl+Shift+1-9 can be recorded in T3's keybinding settings."],
    ],
  },
  {
    version: "0.23.6",
    notes: [
      ["Faster", "Usage logs, charts, Settings and profiles do less work. Nothing else changed."],
    ],
  },
  {
    version: "0.23.5",
    notes: [
      ["Pool charts after a reset", "The new week's line fills the chart instead of starting partway across."],
    ],
  },
  {
    version: "0.23.4",
    notes: [
      ["Thread keys per profile", "Cmd+1-9 and Cmd+Shift+[ / ] only reach the open profile's threads."],
    ],
  },
  {
    version: "0.23.3",
    notes: [
      ["Update notices", "t3+ tells you when a new version is out, with the command to update."],
      ["Developer", "Screenshot mode moved to a Developer section at the bottom of Settings → t3+."],
    ],
  },
  {
    version: "0.23.2",
    notes: [
      ["Light themes", "t3+ looks right on every light theme: a soft glow in the theme's color, with tinted glass, widgets and settings."],
      ["Centered prompt bar", "the prompt bar always lines up with the messages."],
    ],
  },
  {
    version: "0.23.1",
    notes: [
      ["Simpler settings", "every row in Settings → t3+ is one short line, with small previews where a picture helps."],
      ["Changelog", "every version's notes, from the button at the bottom of Settings → t3+."],
    ],
  },
  {
    version: "0.23.0",
    notes: [
      ["Settings per profile", "pick a profile or machine at the top of Settings → t3+ to give it its own settings."],
      ["Status view", "the button beside the profile dots sorts threads into Needs you, Working, Done and Idle. Turn on Status colors to color bots by status."],
      ["Subagents", "their faces match their bot, or get a shape and color of their own."],
      ["Faster", "switching profiles is quicker and uses less memory."],
      ["Swipes", "switch profiles as fast as you can swipe."],
      ["Chat bubbles", "pick a color for your messages. The text stays readable."],
      ["Move to profile", "right-click a project folder to move it to another profile."],
    ],
  },
  {
    version: "0.22.3",
    notes: [
      ["Blobs", "a new bot style: soft, solid blobs in the bot's color with two black capsule eyes. They're always gently alive: the eyes glance around and blink, the body breathes, and the mood shows (quick glances while working, a hop when it needs you, a smile when done). Pick it in Bot style, or one blob per bot."],
    ],
  },
  {
    version: "0.22.2",
    date: "2026-11-20",
    notes: [
      ["Bots in Settings", "a list of your bots (face, name, latest message, with a search) beside the one you pick, shown big with its shapes in their sets (Classic, Sports, Space, Fruit) and its colors. Arrow keys move through the list."],
    ],
  },
  {
    version: "0.22.1",
    date: "2026-11-20",
    notes: [
      ["Profiles hold on to changes", "quick changes, or ones made in another window, are no longer lost or undone, and Settings can no longer change them before they have loaded."],
      ["Fixes", "a thread deleted earlier is no longer reopened, a name being typed is kept when you right-click another dot, a switch made on the Settings page stays when you go back to the chat, and the Settings profile card follows changes made in the sidebar."],
      ["What's New", "T3's shortcuts stay out of the way behind it, and the notes scroll with the keyboard."],
    ],
  },
  {
    version: "0.22.0",
    date: "2026-11-20",
    notes: [
      ["What's New", "after t3+ updates, this list opens once to show what changed. It's always in Settings → t3+ too."],
      ["Threads swap smoothly", "switching profiles fades the chat out and the profile's thread in, instead of cutting over."],
      ["Roomier Settled rows", "bot rows under Settled have space above and below their two lines."],
      ["Which profile you're in", "its name sits beside the dots in its color, with an icon if you pick one."],
      ["Profile colors", "each profile has a dot color, a sky color (the sky at the top of the sidebar) and a dither color (the glow behind the chat), picked on their own. Right-click a dot for them, or use Settings → t3+ → Profiles for your own colors and a live preview."],
    ],
  },
  {
    version: "0.21.0",
    date: "2026-11-19",
    notes: [
      ["Profiles slide", "the open profile's list slides away as the next one slides in beside it. The sidebar is never blank."],
      ["Swipe with your fingers", "a two-finger swipe on the sidebar moves the lists as you go. Let go past a third of the way (or flick) to switch, or it springs back. One swipe is one switch, however long its momentum."],
      ["Smoother switching", "the profile's thread opens while the list slides, and T3 drawing it no longer stalls the slide. Each profile keeps its place in the list."],
      ["Keyboard", "Enter or Space on a profile dot keeps the focus on the dots, and holding Ctrl+Shift+1–9 switches once."],
    ],
  },
  {
    version: "0.20.0",
    date: "2026-11-19",
    notes: [
      ["Profiles keep their thread", "switching opens the thread you last had open in that profile (else its most recent), and opening another profile's thread (⌘K, a link) switches to that profile."],
      ["Bots in Settings", "a row of chips, A to Z. Click one to change its shape or color; Escape closes it."],
      ["Saturn faces", "no longer sit on a colored square."],
    ],
  },
  {
    version: "0.19.0",
    date: "2026-11-17",
    notes: [
      ["Shortcuts", "t3+'s shortcuts are for profiles only. Screenshot mode is off by default and set in Settings."],
      ["Exact thread spend", "priced the way T3's Usage page prices it: long-context and fast rates, and each message once per thread."],
      ["Screenshot mode covers more", "branch and machine names, side chats, T3's tooltips, menus, toasts and dialogs, and the window title."],
      ["Fixes", "from a full code review: two endless loops, new projects vanishing from a profile, bot faces changing when other rows come and go, and more."],
    ],
  },
]);

/** -1, 0 or 1 for two "1.2.3" versions. */
export function compareVersions(a, b) {
  const pa = String(a).split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b).split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0) ? -1 : 1;
  return 0;
}

/** Opens on its own only after an update to a version with notes (not on a fresh install). */
export function shouldShowWhatsNew(seen, version, entries = WHATS_NEW) {
  if (!seen || !version || !/^\d+\.\d+\.\d+$/.test(seen)) return false;
  return compareVersions(version, seen) > 0 && entries.some((e) => e.version === version);
}

/** The notes as headings and lists; the installed version is marked. */
export function renderNotes(doc, { version, entries = WHATS_NEW, headingLevel = "h3" } = {}) {
  const root = doc.createElement("div");
  root.className = "t3plus-notes";
  for (const entry of entries) {
    const block = doc.createElement("section");
    block.className = "t3plus-notes-version";
    const head = doc.createElement(headingLevel);
    head.className = "t3plus-notes-title";
    head.textContent = entry.version === "Unreleased" ? "Next update" : entry.version;
    const badge = entry.version === version ? "Installed" : entry.version === "Unreleased" ? "In this build" : null;
    if (badge) {
      const b = doc.createElement("span");
      b.className = "t3plus-notes-badge";
      b.textContent = badge;
      head.append(" ", b);
    }
    const list = doc.createElement("ul");
    for (const [lead, text] of entry.notes) {
      const li = doc.createElement("li");
      const strong = doc.createElement("strong");
      strong.textContent = `${lead}:`;
      li.append(strong, ` ${text}`);
      list.append(li);
    }
    block.append(head, list);
    root.append(block);
  }
  return root;
}

export function createWhatsNew({ win, doc, area, version, entries = WHATS_NEW }) {
  const key = STORAGE_KEYS.whatsNew;
  let sheet = null;
  let returnFocus = null;
  let openTimer = null;
  let autoOpen = null; // the open after an update (start): its next attempt, until called off
  let running = false;
  let lastKey = -Infinity;
  let walled = []; // the page behind the sheet, made inert while it is open
  const onType = () => (lastKey = win.performance.now());

  /** The open after an update is called off: it opened, the sheet was opened by hand, or t3+ stopped. */
  function cancelAutoOpen() {
    if (!autoOpen) return;
    win.clearTimeout(openTimer);
    win.removeEventListener("keydown", onType, true);
    doc.removeEventListener("visibilitychange", autoOpen);
    autoOpen = null;
  }

  function close() {
    if (!sheet) return;
    sheet.remove();
    sheet = null;
    bodyWatch?.disconnect();
    bodyWatch = null;
    doc.removeEventListener("focusin", onFocus, true);
    for (const el of walled) el.removeAttribute("inert");
    walled = [];
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }
  // Keys while the sheet is open are the sheet's, without taking keys from the sheet
  // itself (scrolling, copying, the app's own ⌘Q stay): T3 skips a key that comes from
  // inside an alertdialog (its shortcuts) or a modal (its other key handlers), and the
  // focus is kept inside the sheet. On the window from the start, so handlers added
  // later (the extension loads before T3) never see one.
  function onKey(event) {
    if (!sheet) return;
    event.stopImmediatePropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") {
      event.preventDefault();
      const focusable = [...sheet.querySelectorAll("button, a[href]")];
      if (!focusable.length) return;
      const at = focusable.indexOf(doc.activeElement);
      const next = at < 0 ? (event.shiftKey ? focusable.length - 1 : 0) : (at + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length;
      focusable[next].focus();
    }
  }
  win.addEventListener("keydown", onKey, true);
  // Focus leaving the sheet (a click on its text, T3 focusing its composer) comes back to it.
  function onFocus(event) {
    if (sheet && !sheet.contains(event.target)) sheet.querySelector(".t3plus-whatsnew-page")?.focus({ preventScroll: true });
  }
  // What T3 adds to the page while the sheet is open (a toast, a popover) is out of reach too.
  let bodyWatch = null;

  /** The sheet with every version's notes, over T3. */
  function open() {
    if (sheet) return;
    // Opened by hand first: it is not opened again on its own once closed.
    cancelAutoOpen();
    returnFocus = doc.activeElement instanceof win.HTMLElement ? doc.activeElement : null;
    sheet = doc.createElement("div");
    sheet.className = "t3plus-whatsnew";
    sheet.setAttribute(T3PLUS.ownedAttr, "");
    // An alertdialog: T3's shortcuts skip keys from inside one.
    sheet.setAttribute("role", "alertdialog");
    sheet.setAttribute("aria-modal", "true");
    sheet.setAttribute("aria-labelledby", "t3plus-whatsnew-title");
    const page = doc.createElement("div");
    page.className = "t3plus-whatsnew-page";
    page.tabIndex = -1; // takes the focus when its text is clicked (else <body>, outside the sheet)
    const header = doc.createElement("header");
    header.className = "t3plus-whatsnew-header";
    const title = doc.createElement("h2");
    title.id = "t3plus-whatsnew-title";
    title.textContent = "What's New";
    const sub = doc.createElement("p");
    sub.textContent = `t3+ ${version}`;
    const heading = doc.createElement("div");
    heading.append(title, sub);
    const closeButton = doc.createElement("button");
    closeButton.type = "button";
    closeButton.className = "t3plus-whatsnew-close";
    closeButton.setAttribute("aria-label", "Close What's New");
    closeButton.textContent = "×";
    closeButton.addEventListener("click", close);
    header.append(heading, closeButton);
    page.append(header, renderNotes(doc, { version, entries }));
    sheet.append(page);
    // A click on the dimmed space around the page closes it.
    sheet.addEventListener("click", (event) => {
      if (event.target === sheet) close();
    });
    // The page behind is out of reach (Tab, a screen reader) while it is open.
    walled = [...doc.body.children].filter((el) => !el.hasAttribute("inert"));
    for (const el of walled) el.setAttribute("inert", "");
    doc.body.append(sheet);
    bodyWatch = new win.MutationObserver((records) => {
      for (const r of records) {
        for (const el of r.addedNodes) {
          if (el.nodeType === 1 && el !== sheet && !el.hasAttribute("inert")) {
            el.setAttribute("inert", "");
            walled.push(el);
          }
        }
      }
    });
    bodyWatch.observe(doc.body, { childList: true });
    doc.addEventListener("focusin", onFocus, true);
    if (!win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      sheet.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "cubic-bezier(0, 0, 0.2, 1)" });
    }
    closeButton.focus({ preventScroll: true });
  }

  return {
    open,
    close,
    get isOpen() {
      return Boolean(sheet);
    },
    async start() {
      running = true;
      win.addEventListener("keydown", onKey, true); // again after a stop (the same listener once)
      if (!version || !area) return;
      let got;
      try {
        got = await area.get([key, STORAGE_KEYS.settings, STORAGE_KEYS.profiles]);
      } catch {
        return; // unreadable: try again next start, nothing marked seen
      }
      if (!running) return;
      let seen = got?.[key] ?? null;
      // No record, but t3+ was here before (its settings or profiles): an update from a
      // version before What's New, or a reinstall that brought them back.
      if (!seen && (got?.[STORAGE_KEYS.settings] !== undefined || got?.[STORAGE_KEYS.profiles] !== undefined)) seen = "0.0.0";
      const show = shouldShowWhatsNew(seen, version, entries);
      // Several windows starting at once: the last to claim it opens it.
      const claim = show ? `${version}:${Math.random().toString(36).slice(2)}` : null;
      if (got?.[key] !== version || claim) {
        try {
          await area.set({ [key]: version, ...(claim ? { [STORAGE_KEYS.whatsNewClaim]: claim } : {}) });
        } catch {
          return;
        }
      }
      if (!show || !running) return;
      win.addEventListener("keydown", onType, true);
      // Once T3 has settled in, where it can be seen, and not while you type (its close
      // button takes the focus).
      const attempt = async () => {
        if (autoOpen !== attempt) return; // called off
        if (doc.visibilityState === "hidden") {
          doc.addEventListener("visibilitychange", attempt, { once: true });
          return;
        }
        if (win.performance.now() - lastKey < 2000) {
          openTimer = win.setTimeout(attempt, 1000);
          return;
        }
        const mine = (await area.get(STORAGE_KEYS.whatsNewClaim).catch(() => ({})))?.[STORAGE_KEYS.whatsNewClaim] === claim;
        if (autoOpen !== attempt) return; // called off while the claim was read
        cancelAutoOpen();
        if (mine) open();
      };
      autoOpen = attempt;
      openTimer = win.setTimeout(attempt, 1500);
    },
    stop() {
      running = false;
      cancelAutoOpen();
      win.removeEventListener("keydown", onKey, true);
      close();
    },
  };
}
