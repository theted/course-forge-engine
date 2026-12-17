#!/usr/bin/env node
// Screenshots of a running study app, in both themes at desktop and phone widths, to check a
// design change by eye. No dependency: it drives an installed Chromium over the DevTools protocol.
//
//   npm run demo:study -- --port 4310        # in one terminal
//   node scripts/screenshots.mjs http://127.0.0.1:4310 /tmp/shots [page ...]
//
// Pages default to the demo course's: the course map, a lesson, a drill, practice, a mock, the
// welcome page. Files are named <page>-<theme>-<width>.png. Set CHROME to another browser binary.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [origin, out = "screenshots", ...asked] = process.argv.slice(2);
if (!origin) {
  console.error("usage: node scripts/screenshots.mjs <app origin> [output folder] [page path ...]");
  process.exit(2);
}
const pages = asked.length ? asked : ["/dashboard", "/read/docs/10-tool-design.md", "/read/drills/01-tool-schema.md", "/practice", "/mock/mock-b", "/start"];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const name = (path) => path.replace(/^\/(read\/)?/, "").replace(/\.md$/, "").replace(/[^a-z0-9]+/gi, "-") || "home";

await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), "study-shots-"));
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(process.env.CHROME ?? "chromium", ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--hide-scrollbars", "--no-first-run", "about:blank"], { stdio: "ignore" });

let target;
for (let i = 0; i < 60 && !target; i++) {
  await sleep(150);
  target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((list) => list.find((t) => t.type === "page")).catch(() => null);
}
if (!target) throw new Error("Chromium did not start. Is it installed, or CHROME set?");
const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((open) => (socket.onopen = open));
let sent = 0;
const waiting = new Map();
socket.onmessage = (message) => {
  const reply = JSON.parse(message.data);
  waiting.get(reply.id)?.(reply);
  waiting.delete(reply.id);
};
const send = (method, params = {}) =>
  new Promise((done, fail) => {
    const id = ++sent;
    waiting.set(id, (reply) => (reply.error ? fail(new Error(`${method}: ${reply.error.message}`)) : done(reply.result)));
    socket.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
const open = async (url) => {
  await send("Page.navigate", { url });
  for (let i = 0; i < 80 && (await evaluate("document.readyState")) !== "complete"; i++) await sleep(100);
  await evaluate("document.fonts.ready.then(() => 1)");
  await sleep(300);
};

await send("Page.enable");
await send("Runtime.enable");
// The first visit shows the welcome page and sets the cookie that lets the others through.
await open(origin + "/start");
for (const path of pages)
  for (const theme of ["dark", "light"])
    for (const width of [1440, 390]) {
      const phone = width < 600;
      await send("Emulation.setDeviceMetricsOverride", { width, height: phone ? 844 : 900, deviceScaleFactor: phone ? 2 : 1, mobile: phone });
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }] });
      await open(origin + path);
      const height = Math.min(await evaluate("document.documentElement.scrollHeight"), 6000);
      const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
      const file = join(out, `${name(path)}-${theme}-${width}.png`);
      await writeFile(file, Buffer.from(data, "base64"));
      console.log(file);
    }

socket.close();
chrome.kill();
await sleep(300);
await rm(profile, { recursive: true, force: true });
