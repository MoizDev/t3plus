import { T3_ATTRS, T3_SELECTORS, T3PLUS } from "./config.js";

// One choice per window. Let Chromium paint the selected row before T3's
// routing and timeline mount occupy the main thread. A later choice, even
// from another surface, supersedes a request that hasn't started yet.
export function createNavigation(win, doc) {
  let pending = null;
  const available = () => !doc.hidden && win.scheduler?.postTask && win.requestAnimationFrame;
  function cancel() {
    if (!pending) return;
    win.cancelAnimationFrame(pending.frame);
    win.clearTimeout(pending.timer);
    pending.row?.removeAttribute("data-t3plus-opening");
    pending = null;
  }
  function request({ thread, row, profile, open, valid }) {
    cancel();
    if (!available()) return open();
    const choice = { thread, row, profile, from: win.location.href };
    pending = choice;
    row?.setAttribute("data-t3plus-opening", "");
    const run = () => {
      if (pending !== choice) return;
      cancel();
      if (win.location.href === choice.from && (!valid || valid())) open();
    };
    choice.frame = win.requestAnimationFrame(() => win.scheduler.postTask(run, { priority: "user-blocking" }));
    choice.timer = win.setTimeout(run, 60); // a window hidden before its frame
  }

  // Plain clicks on T3's navigation buttons only. Leave modified clicks,
  // drags, double clicks, row actions and links to T3. The button's own
  // click runs with detail zero, so it never enters the queue a second time.
  function onClick(event) {
    if (event.defaultPrevented) return;
    if (pending && event.target.closest?.(`${T3_SELECTORS.sidebarRow}, [data-settings-section], a[href]`)) cancel();
    if (!available() || !event.cancelable || event.button !== 0 || event.detail !== 1 ||
        event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
    const row = event.target.closest?.(`${T3_SELECTORS.threadButton}, ${T3_SELECTORS.settingsButton}`);
    if (!row || event.target.closest(T3_SELECTORS.threadControl) !== row ||
        row.closest(`[inert], [${T3PLUS.ownedAttr}], [aria-disabled="true"]`)) return;
    const thread = row.closest(T3_SELECTORS.threadItem)?.getAttribute(T3_ATTRS.threadItem);
    const attr = thread ? T3_ATTRS.sidebarRow : "data-settings-section";
    const key = row.getAttribute(attr);
    if (!key || (thread && key !== thread)) return;
    event.stopPropagation();
    event.preventDefault();
    request({
      thread, row,
      valid: () => row.isConnected && !row.closest('[inert], [aria-disabled="true"]') && row.getAttribute(attr) === key,
      open: () => row.click(),
    });
  }
  return { request, cancel, onClick, get pending() { return pending; } };
}
