#!/usr/bin/env node
// Smoke test of the built server (dist/): starts `node dist/index.js` with fake credentials, speaks MCP over stdio
// (initialize → initialized → tools/list) and checks the tool count against the number written in package.json's
// description and the server version against package.json. No network: listing tools never calls the API.
// Usage (from mcp-server/): npm run build && node scripts/smoke-tools-list.mjs
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const documented = Number(/(\d+) tools/.exec(pkg.description)?.[1]);

const child = spawn(process.execPath, [path.join(root, "dist/index.js")], {
  env: { PATH: process.env.PATH, HNBCRM_API_URL: "http://127.0.0.1:9", HNBCRM_API_KEY: "smoke-test-fake-key" },
  stdio: ["pipe", "pipe", "inherit"],
});

const fail = (msg) => {
  console.error(`smoke: FAIL — ${msg}`);
  child.kill();
  process.exit(1);
};
const timer = setTimeout(() => fail("no answer within 15 s"), 15_000);

const pending = new Map();
let buffer = "";
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});
child.on("exit", (code) => fail(`server exited early (code ${code})`));

let nextId = 1;
const send = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, ...(params ? { params } : {}) }) + "\n");
const call = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });

const init = await call("initialize", {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "hnbcrm-smoke", version: "0.0.0" },
});
if (init.error) fail(`initialize: ${JSON.stringify(init.error)}`);
if (init.result.serverInfo?.version !== pkg.version) {
  fail(`serverInfo.version ${init.result.serverInfo?.version} != package.json ${pkg.version}`);
}
send("notifications/initialized");

const tools = [];
let cursor;
do {
  const res = await call("tools/list", cursor ? { cursor } : {});
  if (res.error) fail(`tools/list: ${JSON.stringify(res.error)}`);
  tools.push(...res.result.tools);
  cursor = res.result.nextCursor;
} while (cursor);

if (tools.length !== documented) {
  fail(`tools/list returned ${tools.length} tools, package.json description says ${documented}`);
}
// Directories (Claude, ChatGPT) reject tools without a title and explicit behaviour hints.
const unannotated = tools
  .filter((t) => !t.annotations?.title || ["readOnlyHint", "destructiveHint", "openWorldHint"].some((h) => typeof t.annotations?.[h] !== "boolean"))
  .map((t) => t.name);
if (unannotated.length) fail(`tools without title/hints: ${unannotated.join(", ")}`);
clearTimeout(timer);
child.removeAllListeners("exit");
child.kill();
console.log(`smoke: OK — ${tools.length} tools, version ${pkg.version}`);
process.exit(0);
