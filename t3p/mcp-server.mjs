#!/usr/bin/env node
// t3+ progress tools for agents: a tiny MCP server (stdio, newline-delimited
// JSON-RPC, no dependencies) over the same files as `t3p` (progress.mjs). For
// agents that reach for tools before shell commands, and for work only the
// agent can judge. It does not replace `t3p run`: a tool call can only report
// what the agent already knows, while the wrapper sees the work itself.
//
// Register it in T3 Code's MCP settings as a stdio server:
//   command: node   args: ["/Users/you/.t3plus/t3p/mcp-server.mjs"]  (a full path: no ~)
//
// The thread: T3CODE_THREAD_ID when T3 gives the server one, else each call's
// threadId (the agent passes its own T3CODE_THREAD_ID).
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { finishTask, moveToStep, newTask, readTask, writeTask } from "./progress.mjs";

const ID = /^[A-Za-z0-9._-]{1,64}$/;
const VERSION = "1.0.0";

const threadProp = { type: "string", description: "The thread to show it in: your T3CODE_THREAD_ID. Needed when the server cannot tell." };
const TOOLS = [
  {
    name: "progress_start",
    description: "Show a long-running task above the composer in T3 Code (t3+). Prefer wrapping a shell command in `t3p run` when you can; use this for work you track yourself.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Short id, unique in the thread: letters, digits, . _ -" },
        title: { type: "string", description: "What the work is, up to 60 characters" },
        steps: { type: "array", items: { type: "object", properties: { name: { type: "string" }, expectSec: { type: "number" } }, required: ["name"] }, description: "Known steps, in order, with expected seconds when known" },
        detail: { type: "string", description: "A short status, for a task without steps" },
        threadId: threadProp,
      },
      required: ["id", "title"],
    },
  },
  {
    name: "progress_update",
    description: "Move a task to a step, or set its percent or status line.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        step: { type: "string", description: "The step's name (an unknown name is added) or its number from 1" },
        percent: { type: "number", description: "0 to 100: the running step's own percent, or the whole task's when it has no steps" },
        detail: { type: "string" },
        threadId: threadProp,
      },
      required: ["id"],
    },
  },
  {
    name: "progress_finish",
    description: "End a task: done, or failed with a one-line reason.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        state: { type: "string", enum: ["done", "failed"] },
        message: { type: "string", description: "Why it failed, one line" },
        threadId: threadProp,
      },
      required: ["id", "state"],
    },
  },
];

/** One tool call -> the text of its result. Throws for a bad call. */
export function callTool(name, args = {}, env = process.env, dir = undefined) {
  const threadId = String(args.threadId || env.T3CODE_THREAD_ID || "").trim();
  if (!threadId) throw new Error("No thread: pass threadId (your T3CODE_THREAD_ID).");
  const id = String(args.id ?? "");
  if (!ID.test(id)) throw new Error("id: letters, digits, . _ - (up to 64).");
  if (name === "progress_start") {
    const steps = Array.isArray(args.steps) ? args.steps.filter((s) => s && typeof s.name === "string" && s.name.trim()).slice(0, 12).map((s) => ({ name: s.name, expectSec: Number(s.expectSec) > 0 ? Number(s.expectSec) : null })) : null;
    writeTask(newTask({ id, threadId, title: String(args.title || id), steps: steps?.length ? steps : null, detail: args.detail ?? null }), dir);
    return `Showing "${id}" above the composer.`;
  }
  const task = readTask(threadId, id, dir);
  if (!task) throw new Error(`No task "${id}" in this thread. Start it with progress_start.`);
  if (name === "progress_update") {
    if (args.step !== undefined && args.step !== null && args.step !== "") moveToStep(task, typeof args.step === "number" ? args.step : String(args.step));
    if (typeof args.percent === "number" && Number.isFinite(args.percent)) task.percent = Math.max(0, Math.min(100, args.percent));
    if (typeof args.detail === "string") task.detail = args.detail.slice(0, 60) || null;
    task.state = "running";
    task.endedAt = null;
    task.updatedAt = new Date().toISOString();
    writeTask(task, dir);
    return `Updated "${id}".`;
  }
  if (name === "progress_finish") {
    const state = args.state === "failed" ? "failed" : "done";
    finishTask(task, state, state === "failed" ? String(args.message || "") || null : null);
    writeTask(task, dir);
    return state === "done" ? `"${id}" is done.` : `"${id}" failed.`;
  }
  throw new Error(`Unknown tool ${name}.`);
}

/** Answers one JSON-RPC message (null for a notification). */
export function handle(message, env = process.env, dir = undefined) {
  const { id, method, params } = message ?? {};
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize") {
    return reply({ protocolVersion: params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t3plus-progress", version: VERSION } });
  }
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: TOOLS });
  if (method === "tools/call") {
    try {
      return reply({ content: [{ type: "text", text: callTool(params?.name, params?.arguments ?? {}, env, dir) }] });
    } catch (e) {
      return reply({ content: [{ type: "text", text: String(e.message || e) }], isError: true });
    }
  }
  if (id === undefined || id === null) return null; // notifications (initialized, cancelled)
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

const invoked = (() => {
  try {
    return process.argv[1] ? pathToFileURL(realpathSync(process.argv[1])).href : "";
  } catch {
    return "";
  }
})();
if (invoked && invoked === import.meta.url) {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
      return;
    }
    const out = handle(message);
    if (out) process.stdout.write(`${JSON.stringify(out)}\n`);
  });
}
