import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { acceptWebSockets, MAX_MESSAGE } from "../../inject/websocket.mjs";
import { sleep, until, world, writeBundle } from "./folder-world.mjs";

// t3+'s service (inject/service.mjs) for T3 builds that load a custom frontend, run as its own
// process in the folder world: a stand-in T3 shows the built frontend, whose boot script
// connects to the service, which loads t3+ into it.

/** A world whose frontend is built for the running service, and a T3 window showing it, t3+ in it. */
async function running(t, options) {
  const w = await world(t, options);
  const service = await w.startService();
  const built = await w.control("rebuild", { bundle: w.bundle });
  const t3 = w.t3();
  const win = t3.open();
  assert.ok(await until(() => win.page.__t3plusInjected === true), "t3+ loaded");
  return { w, service, built, t3, win };
}
const key = (page, init) => {
  page.__order.length = 0;
  page.dispatchEvent(new page.KeyboardEvent("keydown", { cancelable: true, ...init }));
  return [...page.__order];
};
const status = (w) => w.json("state/service-status.json");
const log = (w) => { try { return readFileSync(w.file("state/service.log"), "utf8"); } catch { return ""; } };

/**
 * A WebSocket client by hand, for what a browser cannot send (any Origin) and the frames it
 * does not make (fragments, pings): the response head, and the frames that came, unmasked.
 */
async function raw(port, path, headers = {}) {
  const socket = connect(port, "127.0.0.1");
  await new Promise((r) => socket.once("connect", r));
  let data = Buffer.alloc(0);
  let ended = false;
  socket.on("data", (d) => (data = Buffer.concat([data, d])));
  socket.on("close", () => (ended = true));
  const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${extra}\r\n`);
  const frames = () => {
    const out = [];
    let at = data.indexOf("\r\n\r\n") + 4;
    while (at > 3 && at + 2 <= data.length) {
      let len = data[at + 1] & 0x7f;
      let start = at + 2;
      if (len === 126) { len = data.readUInt16BE(at + 2); start = at + 4; }
      if (start + len > data.length) break;
      out.push({ op: data[at] & 0x0f, data: data.subarray(start, start + len) });
      at = start + len;
    }
    return out;
  };
  return {
    head: () => data.toString("latin1", 0, Math.max(0, data.indexOf("\r\n\r\n"))),
    frames,
    closedWith: () => { const f = frames().find((x) => x.op === 8); return f ? f.data.readUInt16BE(0) : null; },
    get ended() { return ended; },
    /** A frame, masked as a client must send it (or not, with `mask` false). */
    send(op, text, { fin = true, mask = true } = {}) {
      const payload = Buffer.from(text);
      const key = Buffer.from([1, 2, 3, 4]);
      const head = Buffer.from([(fin ? 0x80 : 0) | op, (mask ? 0x80 : 0) | payload.length]);
      socket.write(mask ? Buffer.concat([head, key, Buffer.from(payload.map((b, i) => b ^ key[i & 3]))]) : Buffer.concat([head, payload]));
    },
    /** Bytes as they are: a frame's head alone, say. */
    write: (bytes) => socket.write(bytes),
    end: () => socket.destroy(),
  };
}

test("service: a page's hello gets t3+ loaded, styles first and keys first; its notes reach the hub", async (t) => {
  const { w, built, win } = await running(t, { envDelay: 600 });
  assert.equal(built.swapped, true);
  assert.deepEqual(built.frontend, { built: true, upToDate: true, chosen: false, menu: "rewritten" });
  const page = win.page;
  const doc = page.document;
  assert.deepEqual([...doc.head.children].map((el) => el.id || el.tagName.toLowerCase()), ["t3plus-css", "t3plus-boot", "meta", "title", "script", "script", "t3"]);
  assert.equal(page.getComputedStyle(doc.getElementById("root")).getPropertyValue("--t3plus-test").trim(), "1");
  assert.deepEqual([page.__runs, page.__t3Build, page.__t3plusBoot.version, page.__t3plusBoot.t3Version], [1, "1", "9.9.9", "0.1.16-nightly.20261208.5927"]);
  assert.deepEqual(key(page, { key: "]", metaKey: true, shiftKey: true }), ["t3plus", "t3 skipped"]);
  assert.deepEqual(key(page, { key: "k", metaKey: true }), ["t3plus", "t3"]);
  // T3's own menu call reaches t3+, which adds Move to profile before T3's destructive items.
  page.__pick = "t3plus:move:p2";
  assert.equal(await page.__t3Menu([{ id: "copy-path" }, { id: "project-settings" }, { id: "remove", destructive: true }], { x: 1, y: 1 }, "mouse"), "t3plus:move:p2");
  assert.deepEqual(JSON.parse(JSON.stringify([page.__menus, page.__picks])), [[["copy-path", "project-settings", "t3plus:move:menu", "remove|"]], ["t3plus:move:p2"]]);
  // T3's server answered late: the environment comes after t3+ loaded.
  assert.equal(page.__t3plusBoot.environment, null);
  assert.ok(await until(() => page.__t3plusBoot.environment), "the environment arrived");
  assert.deepEqual(JSON.parse(JSON.stringify(page.__t3plusBoot.environment)), { id: "env-test", label: "Test Mac", machine: "arm64" });
  // The health note went over the socket, not to the console.
  assert.ok(await until(() => w.json("state/health.json")), "health written");
  assert.deepEqual(w.json("state/health.json").problems, []);
  assert.deepEqual(page.__debug, []);
});

test("service: a feed is published only while the page's window is shown, and handed to it", async (t) => {
  const { w, win } = await running(t);
  const page = win.page;
  const asked = () => log(w).match(/threads feed|feed publish/g)?.length ?? 0;
  win.hide();
  assert.ok(await until(() => status(w).pages[0].visible === false), "the service heard it");
  page.chrome.runtime.sendMessage({ url: "https://x/t3plus-threads.json" }, () => {});
  // Even when the page's own ask says it is shown: the service goes by what the window reported.
  page.__t3plusTell("ask", { kind: "threads", hidden: false });
  await sleep(500);
  assert.equal(existsSync(w.file("feeds/t3plus-threads.json")), false, "nothing published for a hidden window");
  assert.equal(asked(), 0);
  win.show();
  assert.ok(await until(() => status(w).pages[0].visible === true));
  page.chrome.runtime.sendMessage({ url: "https://x/t3plus-threads.json" }, () => {});
  assert.ok(await until(() => page.__pushed.includes("threads"), 8000), "the fresh feed handed to the page");
  assert.equal(JSON.parse(page.__t3plusFeeds.threads).environmentId, "env-test");
});

test("service: on replaces t3+ in place; off takes it out and reloads the page, which stays off; on brings it back in place", async (t) => {
  const { w, win } = await running(t);
  let page = win.page;
  page.__mark = "same document";
  writeFileSync(w.file("extension/package.json"), JSON.stringify({ version: "9.9.10" }));
  assert.deepEqual(await w.control("on"), { rebuilt: false, results: ["1:re-injected"] });
  assert.ok(await until(() => page.__runs === 2));
  assert.deepEqual([page.__stops, page.__mark, page.__t3plusBoot.version, page.document.querySelectorAll("#t3plus-css").length, win.reloads], [1, "same document", "9.9.10", 1, 0]);
  assert.deepEqual(key(page, { key: "]" }), ["t3plus", "t3 skipped"]);

  // Off: t3+ stopped and its styles gone, then the page reloads (as main-loader.js does), and
  // the new one stays off.
  const doc = page.document;
  assert.deepEqual(await w.control("off"), { results: ["1:removed"] });
  assert.ok(await until(() => win.reloads === 1), "the page reloaded");
  assert.deepEqual([page.__stops, page.__t3plusInjected, page.__t3plusApp, doc.getElementById("t3plus-css")], [2, false, null, null]);
  page = win.page;
  assert.ok(await until(() => status(w).pages.some((p) => p.id === 2)));
  await sleep(300);
  assert.deepEqual([page.__runs, page.__t3plusInjected, page.document.getElementById("t3plus-css"), page.__mark], [undefined, undefined, null, undefined]);
  assert.deepEqual(key(page, { key: "]" }), ["t3"]);
  assert.equal(status(w).off, true);
  // A reload by T3 stays off too, and a second off reloads nothing.
  win.reload();
  page = win.page;
  assert.ok(await until(() => status(w).pages.some((p) => p.id === 3)));
  assert.deepEqual(await w.control("off"), { results: ["3:removed"] });
  await sleep(300);
  assert.deepEqual([page.__runs, page.__t3plusInjected, win.reloads, status(w).pages.map((p) => p.id)], [undefined, false, 2, [3]]);

  // On: in the same document, no reload.
  page.__mark = "same document";
  assert.deepEqual(await w.control("on"), { rebuilt: false, results: ["3:injected"] });
  assert.ok(await until(() => page.__t3plusInjected === true));
  assert.deepEqual([page.__runs, status(w).off, page.__mark, win.reloads], [1, false, "same document", 2]);
});

test("service: eval answers with a page's value or its error", async (t) => {
  const { w, win } = await running(t);
  assert.equal(await w.control("eval", { code: "window.__runs + 1" }), 2);
  assert.deepEqual(await w.control("eval", { code: "new Promise((r) => setTimeout(() => r({ a: [1, 'x'] }), 20))" }), { a: [1, "x"] });
  assert.equal(await w.control("eval", { code: "undefined", page: 1 }), undefined);
  await assert.rejects(w.control("eval", { code: "(() => { throw new Error('boom'); })()" }), /Error: boom/);
  await assert.rejects(w.control("eval", { code: "1", page: 9 }), /no T3 window is connected/);
  await assert.rejects(w.control("reboot"), /unknown command reboot/);
  // Names every object has are no commands either.
  await assert.rejects(w.control("constructor"), /unknown command constructor/);
  await assert.rejects(w.control("__proto__"), /unknown command __proto__/);
  await assert.rejects(w.control("eval", { code: 5 }), /no code to run/);
  // Code that is no expression runs as a function body; an error it throws is not run again.
  assert.equal(await w.control("eval", { code: "const a = 2; return a * window.__runs * 3;" }), 6);
  assert.equal(await w.control("eval", { code: "document.title;" }), undefined);
  await assert.rejects(w.control("eval", { code: "window.__n = (window.__n || 0) + 1, JSON.parse('{')" }), /SyntaxError/);
  assert.equal(await w.control("eval", { code: "window.__n" }), 1);
  // A window closed while its answer is awaited.
  const waiting = assert.rejects(w.control("eval", { code: "new Promise(() => {})" }), /the page went away/);
  await sleep(100);
  win.close();
  await waiting;
});

test("service: its state file is private; its status file says what runs, and so does status", async (t) => {
  const { w, service } = await running(t);
  const saved = w.json("state/service.json");
  assert.equal(statSync(w.file("state/service.json")).mode & 0o777, 0o600);
  assert.match(saved.token, /^[0-9a-f]{64}$/);
  // T3 told to use the folder (setup does that): chosen.
  writeFileSync(join(w.t3Home, "userdata", "desktop-settings.json"), JSON.stringify({ customFrontend: { directory: realpathSync(w.frontend) } }));
  assert.deepEqual(await w.control("rebuild"), { swapped: false, frontend: { built: true, upToDate: true, chosen: true, menu: "rewritten" } });
  const s = status(w);
  assert.deepEqual({ ...s, startedAt: typeof s.startedAt, log: s.log.length > 0 && s.log.length <= 12 }, {
    pid: service.child.pid, startedAt: "string", version: "9.9.9", t3Version: "0.1.16-nightly.20261208.5927", mode: "folder", port: saved.port,
    pages: [{ id: 1, visible: true, injected: true }], off: false, log: true,
    frontend: { built: true, upToDate: true, chosen: true, menu: "rewritten" },
  });
  assert.ok(s.log.some((l) => l.endsWith(" injected into 1")));
  assert.deepEqual(await w.control("status"), s);
  await assert.rejects(w.control("rebuild", { bundle: join(w.dir, "nothing.app") }), /ENOENT/);
});

test("service: two windows, each loaded; a save in one reaches t3+ in the other", async (t) => {
  const { w, t3, win } = await running(t);
  const second = t3.open();
  assert.ok(await until(() => second.page.__t3plusInjected === true));
  assert.deepEqual(status(w).pages.map((p) => [p.id, p.injected]), [[1, true], [2, true]]);
  const seen = [];
  second.page.chrome.storage.onChanged.addListener((changes) => seen.push([Object.keys(changes), changes.shared?.newValue]));
  await win.page.chrome.storage.local.set({ shared: { n: 1 } });
  assert.deepEqual(JSON.parse(JSON.stringify(seen)), [[["shared"], { n: 1 }]]);
  second.close();
  assert.ok(await until(() => status(w).pages.length === 1));
  assert.deepEqual(await w.control("eval", { code: "window.__runs" }), 1);
});

test("service: only T3's page and the CLI get in, each with the token as its subprotocol; anything else is refused before a WebSocket opens", async (t) => {
  const w = await world(t);
  // Its log is kept small: one too big is started anew. So is launchd's file for its stderr.
  writeFileSync(w.file("state/service.log"), "x".repeat(250_000));
  writeFileSync(w.file("state/service.err"), "x".repeat(250_000));
  await w.startService();
  assert.ok(statSync(w.file("state/service.log")).size < 1000);
  assert.equal(statSync(w.file("state/service.err")).size, 0);
  const { port, token } = w.json("state/service.json");
  const closed = async (path, headers) => {
    const c = await raw(port, path, headers);
    await until(() => c.ended);
    t.after(c.end);
    return [c.head().split("\r\n")[0], c.closedWith()];
  };
  const proto = (tok) => ({ "Sec-WebSocket-Protocol": `t3plus.${tok}` });
  const refused = ["HTTP/1.1 403 Forbidden", null];
  assert.deepEqual(await closed("/page", proto("0".repeat(64))), refused, "a wrong token");
  assert.deepEqual(await closed("/page"), refused, "no token");
  assert.deepEqual(await closed(`/page?token=${token}`), refused, "the token in the URL is not taken");
  assert.deepEqual(await closed(`/control?token=${token}`), refused, "nor the CLI's");
  assert.deepEqual(await closed("/page", { ...proto(token), Origin: "https://example.com" }), refused, "a web page");
  assert.deepEqual(await closed("/page", { ...proto(token), Origin: "null" }), refused, "a file or sandboxed page");
  assert.deepEqual(await closed("/control", { ...proto(token), Origin: "t3code://app" }), refused, "a page at the CLI's door");
  assert.deepEqual(await closed("/other", proto(token)), refused);
  // Not a WebSocket at all.
  const plain = connect(port, "127.0.0.1");
  let reply = "";
  plain.on("data", (d) => (reply += d));
  plain.write("GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
  assert.ok(await until(() => reply.startsWith("HTTP/1.1 400")));
  plain.destroy();

  // T3's page (its Origin, or none) stays connected and is answered. Its token comes as the
  // subprotocol, which the answer names (a browser fails the connection otherwise).
  for (const headers of [proto(token), { ...proto(token), Origin: "t3code://app" }]) {
    const path = "/page";
    const c = await raw(port, path, headers);
    t.after(c.end);
    c.send(1, JSON.stringify({ type: "hello", visible: true, focused: true, href: "t3code://app/", t3plusLoaded: false }));
    assert.ok(await until(() => c.frames().some((f) => f.op === 1)), "answered");
    assert.equal(JSON.parse(c.frames().find((f) => f.op === 1).data).type, "load");
    assert.equal(c.ended, false);
  }
  // The CLI's socket: the RFC's accept key; a message in two fragments with a ping between.
  const c = await raw(port, "/control", proto(token));
  t.after(c.end);
  const body = JSON.stringify({ id: 7, cmd: "status" });
  c.send(1, body.slice(0, 9), { fin: false });
  c.send(9, "hi");
  c.send(0, body.slice(9));
  assert.ok(await until(() => c.frames().length >= 2));
  assert.match(c.head(), /\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=\r\n/);
  const [pong, answer] = c.frames();
  assert.deepEqual([pong.op, String(pong.data)], [10, "hi"]);
  assert.deepEqual([answer.op, JSON.parse(answer.data).id, JSON.parse(answer.data).result.mode], [1, 7, "folder"]);
  // Unmasked frames break the protocol: closed with 1002.
  const bad = await raw(port, "/control", proto(token));
  t.after(bad.end);
  bad.send(1, body, { mask: false });
  assert.ok(await until(() => bad.ended));
  assert.equal(bad.closedWith(), 1002);
  // A message over the cap is refused at its frame's head, with 1009: nothing of it is held.
  const big = await raw(port, "/control", proto(token));
  t.after(big.end);
  const head = Buffer.alloc(14);
  head[0] = 0x81;
  head[1] = 0x80 | 127;
  head.writeBigUInt64BE(BigInt(48 * 1024 * 1024), 2);
  big.write(head);
  assert.ok(await until(() => big.ended));
  assert.equal(big.closedWith(), 1009);
});

/** A frame as a client sends it: masked. */
function clientFrame(op, payload, { fin = true } = {}) {
  const n = payload.length;
  const head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
  head[0] = (fin ? 0x80 : 0) | op;
  if (n < 126) head[1] = 0x80 | n;
  else if (n < 65536) { head[1] = 0x80 | 126; head.writeUInt16BE(n, 2); }
  else { head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(n), 2); }
  const key = Buffer.from([9, 8, 7, 6]);
  const body = Buffer.from(payload);
  for (let i = 0; i < n; i += 1) body[i] ^= key[i & 3];
  return Buffer.concat([head, key, body]);
}

test("websocket: a message in many small pieces arrives whole; one over the cap is closed with 1009; a connection with no request head is dropped", async (t) => {
  const got = [];
  const conns = [];
  const server = createServer(acceptWebSockets((conn) => { conns.push(conn); conn.onmessage = (text) => got.push(text); }, { headMs: 300 }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => { for (const c of conns) c.close(1001); server.close(r); }));
  const { port } = server.address();
  const c = await raw(port, "/x");
  t.after(c.end);
  // 3 MB in 1 KB writes, a ping between two fragments of the next message, all cut across frames.
  const large = "a".repeat(3 * 1024 * 1024 - 1) + "z";
  const bytes = Buffer.concat([clientFrame(1, large), clientFrame(1, "one ", { fin: false }), clientFrame(9, "hi"), clientFrame(0, "two")]);
  for (let at = 0; at < bytes.length; at += 1024) c.write(bytes.subarray(at, at + 1024));
  assert.ok(await until(() => got.length === 2, 10_000), `got ${got.length}`);
  assert.deepEqual([got[0].length, got[0].endsWith("z"), got[1]], [large.length, true, "one two"]);
  // The pong is sent before "two" is taken in, but may reach this side a moment after.
  assert.ok(await until(() => c.frames().some((f) => f.op === 10 && String(f.data) === "hi"), 2000), "the ping answered");
  // Over the cap across fragments: closed once their sizes say so.
  const over = await raw(port, "/x");
  t.after(over.end);
  const half = "b".repeat(MAX_MESSAGE / 2 + 1);
  over.write(clientFrame(1, half, { fin: false }));
  over.write(clientFrame(0, half, { fin: false }));
  assert.ok(await until(() => over.ended));
  assert.equal(over.closedWith(), 1009);
  // Empty continuations count too: a flood of them is closed with 1009, not held one by one.
  const empty = await raw(port, "/x");
  t.after(empty.end);
  empty.write(Buffer.concat([clientFrame(1, "x", { fin: false }), ...Array.from({ length: MAX_MESSAGE / 64 + 1 }, () => clientFrame(0, "", { fin: false }))]));
  assert.ok(await until(() => empty.ended, 5000));
  assert.equal(empty.closedWith(), 1009);
  // Out of order: a continuation with no message begun, a new message inside one, a ping in pieces.
  for (const bytes of [clientFrame(0, "x"), Buffer.concat([clientFrame(1, "a", { fin: false }), clientFrame(1, "b")]), clientFrame(9, "p", { fin: false })]) {
    const bad = await raw(port, "/x");
    t.after(bad.end);
    bad.write(bytes);
    assert.ok(await until(() => bad.ended));
    assert.equal(bad.closedWith(), 1002);
  }
  // Connected, saying nothing: dropped after headMs, not before.
  const opened = Date.now();
  const quiet = connect(port, "127.0.0.1");
  let closedAt = null;
  quiet.on("close", () => (closedAt = Date.now()));
  quiet.on("error", () => {});
  assert.ok(await until(() => closedAt, 3000), "dropped");
  assert.ok(closedAt - opened >= 290, `dropped after ${closedAt - opened} ms`);
});

test("websocket: a head trickled in a byte at a time is dropped by its deadline; past maxPending the oldest waiting is dropped; a refused or closed client that never ends its side is cut off", async (t) => {
  const server = createServer(acceptWebSockets((conn) => conn.close(1008), { headMs: 400, maxPending: 2, authorize: (path) => path !== "/no" }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const { port } = server.address();
  const connections = () => new Promise((r) => server.getConnections((_e, n) => r(n)));
  const open = async (options = {}) => {
    const s = connect({ port, host: "127.0.0.1", ...options });
    const state = { s, closed: false };
    s.on("error", () => {});
    s.on("close", () => (state.closed = true));
    t.after(() => s.destroy());
    await new Promise((r) => s.once("connect", r));
    return state;
  };
  // A byte every 50 ms: still dropped once 400 ms are up.
  const slow = await open();
  const opened = Date.now();
  const timer = setInterval(() => slow.s.write("G"), 50);
  t.after(() => clearInterval(timer));
  assert.ok(await until(() => slow.closed, 2000), "dropped");
  clearInterval(timer);
  assert.ok(Date.now() - opened < 1000, `dropped after ${Date.now() - opened} ms`);
  // Three waiting, two kept: the first one goes.
  const quiet = [await open(), await open(), await open()];
  assert.ok(await until(() => quiet[0].closed, 300), "the oldest dropped");
  assert.deepEqual(quiet.map((q) => q.closed), [true, false, false]);
  assert.ok(await until(() => quiet.every((q) => q.closed), 2000));
  // Clients that keep their side open: one refused (403), one closed by whoever took it (1008).
  const head = (path) => `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`;
  for (const path of ["/no", "/yes"]) {
    const c = await open({ allowHalfOpen: true });
    c.s.write(head(path));
  }
  assert.ok(await until(async () => (await connections()) === 2, 500));
  assert.ok(await until(async () => (await connections()) === 0, 2500), "both cut off");
});

test("service: connections that never finish their request head cannot keep the CLI out; at most 64 are let in at once", async (t) => {
  const w = await world(t);
  await w.startService();
  const { port, token } = w.json("state/service.json");
  const sockets = [];
  t.after(() => { for (const s of sockets) s.destroy(); });
  const closed = new Set();
  // 100 that say nothing, and one that sends its head a byte at a time.
  for (let i = 0; i < 100; i += 1) {
    const s = connect(port, "127.0.0.1");
    s.on("error", () => {});
    s.on("close", () => closed.add(i));
    sockets.push(s);
    await new Promise((r) => s.once("connect", r));
  }
  const slow = connect(port, "127.0.0.1");
  let slowClosed = false;
  slow.on("error", () => {});
  slow.on("close", () => (slowClosed = true));
  sockets.push(slow);
  const head = "GET /control HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n";
  let at = 0;
  const trickle = setInterval(() => { if (at < head.length) slow.write(head[at++]); }, 100);
  t.after(() => clearInterval(trickle));
  // Only the newest few are kept waiting for their heads: the CLI gets in at once.
  assert.ok(await until(() => closed.size >= 84), `closed ${closed.size}`);
  assert.equal((await w.control("status")).mode, "folder");
  // Each is dropped by its deadline, the trickling one too.
  assert.ok(await until(() => closed.size === 100 && slowClosed, 4000), `closed ${closed.size}, the slow one ${slowClosed}`);
  // Let in: 64 at once. One more gets a 503 and is let go; once some are gone, the CLI gets in again.
  const proto = { "Sec-WebSocket-Protocol": `t3plus.${token}` };
  const ins = [];
  for (let i = 0; i < 64; i += 1) ins.push(await raw(port, "/control", proto));
  t.after(() => { for (const c of ins) c.end(); });
  assert.ok(await until(() => ins.every((c) => c.head().startsWith("HTTP/1.1 101"))));
  const over = await raw(port, "/control", proto);
  t.after(over.end);
  assert.ok(await until(() => over.ended));
  assert.equal(over.head().split("\r\n")[0], "HTTP/1.1 503 Service Unavailable");
  for (const c of ins.splice(0, 2)) c.end();
  assert.ok(await until(async () => { try { return (await w.control("status")).mode === "folder"; } catch { return false; } }));
});

test("service: ended by SIGTERM it leaves t3+ in the page; the next one finds the page connected again and t3+ back", async (t) => {
  const { w, service, win } = await running(t);
  let page = win.page;
  const built = [statSync(w.frontend).ino, statSync(join(w.frontend, "index.html")).mtimeMs];
  assert.deepEqual(await service.stop(), { code: 0, signal: null });
  assert.equal(service.stderr, "");
  assert.deepEqual([status(w).pid, status(w).pages, typeof status(w).endedAt], [null, [], "string"]);
  await sleep(300);
  assert.equal(page.__t3plusInjected, true, "t3+ stays while the service is away");
  const second = await w.startService();
  assert.ok(await until(() => page.__runs === 2), "loaded again in place");
  assert.deepEqual([page.__stops, win.reloads, status(w).pages], [1, 0, [{ id: 1, visible: true, injected: true }]]);
  assert.match(log(w), / re-injected into 1\n/);
  // Nothing changed, so nothing was built: T3 had no reason to reload.
  assert.deepEqual([statSync(w.frontend).ino, statSync(join(w.frontend, "index.html")).mtimeMs], built);

  // Off lasts across a restart too, until on: t3+ stays out of the page (reloaded by the off) after it.
  await w.control("off");
  assert.ok(await until(() => win.reloads === 1), "off reloaded the page");
  assert.equal(page.__stops, 2);
  page = win.page;
  await second.stop();
  const third = await w.startService();
  assert.ok(await until(() => status(w).pages.length === 1));
  await sleep(300);
  assert.deepEqual([page.__t3plusInjected, page.__runs, status(w).off, win.reloads], [undefined, undefined, true, 1]);
  await w.control("on");
  assert.ok(await until(() => page.__runs === 1));
  // An off the page missed (it was away): t3+ is taken out once it is back, and the page reloads,
  // once: the new page stays off.
  const doc = page.document;
  await third.stop();
  writeFileSync(w.file("state/off-asked"), "1");
  await w.startService();
  assert.ok(await until(() => win.reloads === 2), "taken out, then reloaded");
  assert.deepEqual([page.__stops, page.__t3plusInjected, page.__t3plusApp, doc.getElementById("t3plus-css")], [1, false, null, null]);
  assert.ok(await until(() => status(w).pages.length === 1 && win.page.__t3plusKeysFirst));
  await sleep(300);
  assert.deepEqual([win.page.__runs, win.page.__t3plusInjected, win.reloads], [undefined, undefined, 2]);
});

test("service: T3 updated (a new app in place of the old, no T3 of the old build running): the frontend is built again and T3 reloads into it; the same app again builds nothing", async (t) => {
  const { w, win } = await running(t);
  const built = statSync(w.frontend).ino;
  // The app moved away and back, as it is: looked at, nothing built.
  renameSync(w.bundle, `${w.bundle}.moved`);
  renameSync(`${w.bundle}.moved`, w.bundle);
  await sleep(1800);
  assert.deepEqual([statSync(w.frontend).ino, win.reloads], [built, 0]);
  w.updateBundle({ version: "0.1.16-nightly.20261209.6001", build: "2" });
  assert.ok(await until(() => win.reloads === 1 && win.page.__t3plusInjected === true, 8000), "T3 reloaded into the new build, t3+ in it");
  const page = win.page;
  assert.deepEqual([page.__t3Build, page.__t3plusBoot.t3Version, page.__runs], ["2", "0.1.16-nightly.20261209.6001", 1]);
  assert.deepEqual(key(page, { key: "]" }), ["t3plus", "t3 skipped"]);
  assert.equal(await page.__t3Menu([{ id: "copy-path" }, { id: "project-settings" }], { x: 1, y: 1 }, "mouse"), null);
  assert.deepEqual(JSON.parse(JSON.stringify(page.__menus)), [["copy-path", "project-settings", "t3plus:move:menu"]]);
  assert.deepEqual([status(w).t3Version, status(w).frontend.upToDate], ["0.1.16-nightly.20261209.6001", true]);
  assert.match(log(w), /frontend built for T3 0\.1\.16-nightly\.20261209\.6001\n/);
  await sleep(500);
  assert.equal(win.reloads, 1, "one reload");
});

test("service: T3 changed under a running T3 (app.asar touched, a new app put in its place): the frontend waits until T3 starts again, and no window reloads for it", async (t) => {
  const w = await world(t);
  await w.startService();
  // T3 has run a while; ps sees its main process.
  await w.openApp({ startedAgo: 30 });
  await w.control("rebuild", { bundle: w.bundle });
  const t3 = w.t3();
  const win = t3.open();
  assert.ok(await until(() => win.page.__t3plusInjected === true));
  const built = statSync(w.frontend).ino;
  // app.asar changed in place: a reload of the window gets the same build, and is the only reload.
  const now = new Date();
  utimesSync(join(w.bundle, "Contents", "Resources", "app.asar"), now, now);
  win.reload();
  assert.ok(await until(() => win.page.__t3plusInjected === true));
  await sleep(800);
  assert.deepEqual([win.reloads, statSync(w.frontend).ino], [1, built]);
  // A new app put in place of the running one (dragged in, say): its main process is still the old one.
  w.updateBundle({ version: "0.1.16-nightly.20261209.6001", build: "2" });
  await sleep(1800);
  assert.deepEqual([win.reloads, statSync(w.frontend).ino, win.page.__t3Build, status(w).frontend.upToDate], [1, built, "1", false]);
  assert.equal(log(w).match(/T3 Code changed while it runs: t3\+'s frontend follows when it starts again\n/g)?.length, 1, "said once");
  // T3 quits: a little after its last window, the frontend is built for the new app.
  t3.quit();
  w.quitApp();
  assert.ok(await until(() => /frontend built for T3 0\.1\.16-nightly\.20261209\.6001\n/.test(log(w)), 8000), "built once T3 quit");
  // T3 starts again: the new app's page, t3+ in it, no reload.
  await w.openApp();
  const again = w.t3().open();
  assert.ok(await until(() => again.page.__t3plusInjected === true));
  assert.deepEqual([again.page.__t3Build, again.reloads, status(w).frontend.upToDate], ["2", 0, true]);
});

test("service: on loads only the pages that said hello; one that has not yet gets t3+ once, from its own hello", async (t) => {
  const w = await world(t);
  await w.startService();
  await w.control("rebuild", { bundle: w.bundle });
  const { port, token } = w.json("state/service.json");
  const c = await raw(port, "/page", { "Sec-WebSocket-Protocol": `t3plus.${token}` });
  t.after(c.end);
  assert.ok(await until(() => status(w).pages.length === 1));
  assert.deepEqual(await w.control("on"), { rebuilt: false, results: [] });
  c.send(1, JSON.stringify({ type: "hello", visible: true, focused: true, href: "t3code://app/", t3plusLoaded: false }));
  const loads = () => c.frames().filter((f) => f.op === 1 && JSON.parse(f.data).type === "load").length;
  assert.ok(await until(() => loads() === 1));
  await sleep(300);
  assert.equal(loads(), 1);
  assert.doesNotMatch(log(w), /re-injected/);
  assert.deepEqual(await w.control("on"), { rebuilt: false, results: ["1:re-injected"] });
});

test("service: a window's focus alone does not write the status file again; being hidden does", async (t) => {
  const { w, win } = await running(t);
  await sleep(300);
  const file = () => statSync(w.file("state/service-status.json")).ino;
  const before = file();
  const page = win.page;
  page.document.hasFocus = () => false;
  page.dispatchEvent(new page.Event("blur"));
  page.document.hasFocus = () => true;
  page.dispatchEvent(new page.Event("focus"));
  await sleep(300);
  assert.equal(file(), before);
  win.hide();
  assert.ok(await until(() => status(w).pages[0].visible === false));
});

test("service: rebuild refuses what it can't build from; told to build from another app in the same folder, it follows that one's updates", async (t) => {
  const w = await world(t);
  await w.startService();
  await assert.rejects(w.control("rebuild", {}), /no T3 Code app known yet/);
  await assert.rejects(w.control("rebuild", { bundle: 5 }), /bundle must be a path/);
  await assert.rejects(w.control("rebuild", { bundle: join(w.dir, "gone.app") }), /ENOENT/);
  assert.equal((await w.control("status")).mode, "folder", "still there");
  await w.control("rebuild", { bundle: w.bundle });
  const stable = writeBundle(join(w.dir, "apps", "T3 Code.app"), { build: "s1" });
  assert.equal((await w.control("rebuild", { bundle: stable })).swapped, true);
  assert.equal(w.json("frontend/t3plus-frontend.json").bundlePath, stable);
  // That app updated, no window open to ask: built for it all the same.
  const next = writeBundle(join(w.dir, "staging", "T3 Code.app"), { version: "0.1.16-nightly.20261209.6001", build: "s2" });
  rmSync(stable, { recursive: true });
  renameSync(next, stable);
  assert.ok(await until(() => /frontend built for T3 0\.1\.16-nightly\.20261209\.6001\n/.test(log(w)), 5000), log(w));
});

test("service: T3 replaced while it runs with no window open: the frontend waits all the same, and the next window after T3 started again gets the new one", async (t) => {
  const w = await world(t);
  await w.startService();
  await w.openApp({ startedAgo: 30 });
  await w.control("rebuild", { bundle: w.bundle });
  const built = statSync(w.frontend).ino;
  w.updateBundle({ version: "0.1.16-nightly.20261209.6001", build: "2" });
  // The status is written a moment after the log line.
  assert.ok(await until(() => /T3 Code changed while it runs/.test(log(w)) && status(w).frontend.upToDate === false, 5000));
  assert.equal(statSync(w.frontend).ino, built);
  w.quitApp();
  await w.openApp();
  const win = w.t3().open();
  assert.ok(await until(() => win.page.__t3Build === "2" && win.page.__t3plusInjected === true, 8000), "the new app's page, t3+ in it");
  assert.equal(status(w).frontend.upToDate, true);
});

test("service: started anew while T3 runs from an app since replaced, it holds the frontend too, even when the new app kept its old file times", async (t) => {
  const w = await world(t);
  const first = await w.startService();
  await w.openApp({ startedAgo: 30 });
  await w.control("rebuild", { bundle: w.bundle });
  const t3 = w.t3();
  const win = t3.open();
  assert.ok(await until(() => win.page.__t3plusInjected === true));
  const built = statSync(w.frontend).ino;
  await first.stop();
  // Replaced while the service was away (`on` restarts it after an update, launchd after a crash).
  w.updateBundle({ version: "0.1.16-nightly.20261209.6001", build: "2" });
  const second = await w.startService();
  assert.ok(await until(() => win.page.__runs === 2), "t3+ loaded again in place");
  await sleep(500);
  assert.deepEqual([win.reloads, statSync(w.frontend).ino, status(w).frontend.upToDate], [0, built, false]);
  assert.match(log(w), /T3 Code changed while it runs/);
  // Again, its app.asar dated from before T3 started (an app renamed in keeps its times): the
  // binary T3 runs from is no longer the app's, and that tells.
  await second.stop();
  const old = new Date(Date.now() - 120_000);
  utimesSync(join(w.bundle, "Contents", "Resources", "app.asar"), old, old);
  await w.startService();
  assert.ok(await until(() => win.page.__runs === 3), "t3+ loaded again in place");
  await sleep(500);
  assert.deepEqual([win.reloads, statSync(w.frontend).ino, status(w).frontend.upToDate], [0, built, false]);
  assert.equal(log(w).match(/T3 Code changed while it runs/g)?.length, 2);
  // T3 quits: then the frontend follows.
  t3.quit();
  w.quitApp();
  assert.ok(await until(() => /frontend built for T3 0\.1\.16-nightly\.20261209\.6001\n/.test(log(w)), 8000), "built once T3 quit");
});

test("service: an app.asar dated in the future does not hold the frontend back", async (t) => {
  const w = await world(t);
  const first = await w.startService();
  await w.openApp({ startedAgo: 30 });
  await w.control("rebuild", { bundle: w.bundle });
  const win = w.t3().open();
  assert.ok(await until(() => win.page.__t3plusInjected === true));
  await first.stop();
  const later = new Date(Date.now() + 3600e3);
  utimesSync(join(w.bundle, "Contents", "Resources", "app.asar"), later, later);
  await w.startService();
  assert.ok(await until(() => win.reloads === 1 && win.page.__t3plusInjected === true, 8000), "built, and T3 reloaded into it");
  assert.doesNotMatch(log(w), /changed while it runs/);
  assert.equal(status(w).frontend.upToDate, true);
});

test("service: its port taken at start, it takes another and builds the frontend with it; T3 reloads and t3+ is back", async (t) => {
  const { w, service, win } = await running(t);
  const before = w.json("state/service.json");
  await service.stop();
  const taken = createServer((s) => s.destroy()).listen(before.port, "127.0.0.1");
  t.after(() => taken.close());
  await new Promise((r) => taken.once("listening", r));
  await w.startService();
  const now = w.json("state/service.json");
  assert.notEqual(now.port, before.port);
  assert.equal(now.token, before.token);
  assert.match(readFileSync(join(w.frontend, "index.html"), "utf8"), new RegExp(`"port":${now.port},`));
  assert.ok(await until(() => win.reloads === 1 && win.page.__t3plusInjected === true, 8000), "T3 reloaded into the new build, t3+ in it");
  assert.match(log(w), new RegExp(`port ${before.port} is taken: now ${now.port}`));
});

test("service: its port taken at start while T3 runs from an app since replaced: the build only needs the new port, not a new app, so it is built all the same", async (t) => {
  const w = await world(t);
  const first = await w.startService();
  await w.openApp({ startedAgo: 30 });
  await w.control("rebuild", { bundle: w.bundle });
  const win = w.t3().open();
  assert.ok(await until(() => win.page.__t3plusInjected === true));
  const before = w.json("state/service.json");
  await first.stop();
  // T3 runs from a binary that is no longer the app's (as after a replace): the hold would apply.
  writeFileSync(join(w.dir, "app.ino"), "1");
  const taken = createServer((s) => s.destroy()).listen(before.port, "127.0.0.1");
  t.after(() => taken.close());
  await new Promise((r) => taken.once("listening", r));
  await w.startService();
  const now = w.json("state/service.json");
  assert.notEqual(now.port, before.port);
  assert.match(readFileSync(join(w.frontend, "index.html"), "utf8"), new RegExp(`"port":${now.port},`));
  assert.ok(await until(() => win.reloads === 1 && win.page.__t3plusInjected === true, 8000), "T3 reloaded into the new build, t3+ in it");
  assert.doesNotMatch(log(w), /changed while it runs/);
});

test("service: T3 replaced while it runs and the service's port taken at its start: T3's page is kept, only its boot stub follows the new port", async (t) => {
  const w = await world(t);
  const first = await w.startService();
  await w.openApp({ startedAgo: 30 });
  await w.control("rebuild", { bundle: w.bundle });
  const win = w.t3().open();
  assert.ok(await until(() => win.page.__t3plusInjected === true));
  const build = win.page.__t3Build;
  const builtFor = w.json("frontend/t3plus-frontend.json").t3Version;
  const before = w.json("state/service.json");
  await first.stop();
  w.updateBundle({ version: "0.1.16-nightly.20261209.6001", build: "2" });
  const taken = createServer((s) => s.destroy()).listen(before.port, "127.0.0.1");
  t.after(() => taken.close());
  await new Promise((r) => taken.once("listening", r));
  await w.startService();
  const now = w.json("state/service.json");
  assert.notEqual(now.port, before.port);
  assert.match(readFileSync(join(w.frontend, "index.html"), "utf8"), new RegExp(`"port":${now.port},`));
  assert.ok(await until(() => win.reloads === 1 && win.page.__t3plusInjected === true, 8000), `T3 reloaded, t3+ back from the new port: reloads ${win.reloads} injected ${win.page.__t3plusInjected}\n${log(w)}`);
  assert.equal(win.page.__t3Build, build, "T3's old page, not the new app's");
  assert.equal(w.json("frontend/t3plus-frontend.json").t3Version, builtFor, "still built for the old app");
  assert.match(log(w), /T3 Code changed while it runs/);
  assert.match(log(w), /boot stub made new for this service/);
  assert.equal(status(w).frontend.upToDate, false);
});

test("service: with no page connected it has no timers and nothing polling, only its watch of the app's folder", async (t) => {
  const w = await world(t);
  const service = await w.startService({ probe: true });
  const kinds = async () => {
    const r = await service.resources();
    return { timers: (r.Timeout ?? 0) + (r.Immediate ?? 0), polls: r.STATWATCHER ?? 0, watches: r.FSEVENTWRAP ?? 0, workers: r.WORKER ?? 0 };
  };
  const idle = { timers: 0, polls: 0, watches: 1, workers: 0 };
  assert.deepEqual(await kinds(), { ...idle, watches: 0 }, "no app known yet: nothing at all");
  await w.control("rebuild", { bundle: w.bundle });
  // The CLI's connection ends a moment after its answer (its close handshake), its timer with it.
  assert.ok(await until(async () => JSON.stringify(await kinds()) === JSON.stringify(idle), 3000), JSON.stringify(await kinds()));
  // A page: the hub runs, with its timers, its watch of the keybindings and the feeds' worker.
  const win = w.t3().open();
  assert.ok(await until(() => win.page.__t3plusInjected === true));
  win.page.chrome.runtime.sendMessage({ url: "https://x/t3plus-threads.json" }, () => {});
  assert.ok(await until(() => win.page.__pushed.includes("threads"), 8000));
  const busy = await kinds();
  // Its keybindings.json and the progress folder watched, not polled.
  assert.ok(busy.timers > 0 && busy.polls === 0 && busy.watches === 3 && busy.workers === 1, JSON.stringify(busy));
  // The feeds' worker loaded node:sqlite without Node's warning on stderr (launchd's file).
  assert.equal(service.stderr, "");
  // Gone: a little later, all of that is gone too.
  win.close();
  assert.ok(await until(async () => JSON.stringify(await kinds()) === JSON.stringify(idle), 10_000), "idle again");
});
