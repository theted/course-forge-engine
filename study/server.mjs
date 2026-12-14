import http from "node:http";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir, release } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createCatalog } from "./catalog.mjs";
import { mergeRecords, parseModules, progressSnapshot, readProgress } from "./progress.mjs";
import { layout, indexCourse, reader, dashboard, welcome, statusPlate, ministrip, recordLine, taskStates, targetMinutes } from "./views.mjs";
import { createRunner } from "./runner.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const token = () => randomBytes(32).toString("hex");
const fonts = "./node_modules/@fontsource-variable/atkinson-hyperlegible-";
const assets = new Map([
  ["/assets/study.css", ["text/css", "./public/study.css"]],
  ["/assets/study.js", ["text/javascript", "./public/study.js"]],
  ["/assets/search.mjs", ["text/javascript", "./public/search.mjs"]],
  ["/assets/fonts/next.woff2", ["font/woff2", `${fonts}next/files/atkinson-hyperlegible-next-latin-wght-normal.woff2`]],
  ["/assets/fonts/next-italic.woff2", ["font/woff2", `${fonts}next/files/atkinson-hyperlegible-next-latin-wght-italic.woff2`]],
  ["/assets/fonts/mono.woff2", ["font/woff2", `${fonts}mono/files/atkinson-hyperlegible-mono-latin-wght-normal.woff2`]],
]);
const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "img-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const execFileAsync = promisify(execFile);

export function detectEnvironment(platform = process.platform, kernel = release(), env = process.env) {
  if (platform === "darwin") return "mac";
  if (platform === "win32") return "windows";
  if (platform === "linux") return env.WSL_DISTRO_NAME || /microsoft/i.test(kernel) ? "windows" : "linux";
  return "all";
}

// The record as ./drills/progress.sh resolves it: this machine, or the lab container where
// the terminal runs checks. Its own timeout covers the lab booting, which can take a few minutes.
async function readTerminalProgress(root) {
  const { stdout } = await execFileAsync("bash", ["drills/progress.sh", "raw"], {
    cwd: root,
    timeout: 180_000,
    maxBuffer: 1 << 20,
  });
  return stdout;
}

export async function startStudy({

  port = 4188,
  lab = null,
  file,
  spawnScript,
  progressSource,
  // Public copy (behind a reverse proxy): lessons only. No scripts, no lab, no progress record.
  // Requests must carry Host: publicHost, and the server listens on bind.
  readOnly = false,
  publicHost,
  bind = "127.0.0.1",
} = {}) {
  if (readOnly && !publicHost) throw new Error("A read-only companion needs publicHost");
  const catalog = await createCatalog(root);
  const modules = parseModules(
    await readFile(join(root, "drills/modules.tsv"), "utf8"),
  );
  const course = indexCourse(catalog, modules);
  // The record file when one is given (tests, or EX188_PROGRESS). Otherwise the record that
  // ./drills/progress.sh shows in the terminal, wherever the terminal's checks write it.
  const recordFile = file ?? process.env.EX188_PROGRESS ?? join(homedir(), ".ex188-progress");
  const readRecord =
    progressSource ??
    (file !== undefined || process.env.EX188_PROGRESS !== undefined
      ? () => readProgress(recordFile)
      : () => readTerminalProgress(root));
  // With the lab selected, progress lives in the lab, so nothing runs on this machine.
  const runner = lab || readOnly
    ? null
    : await createRunner({ root, modules, progressFile: recordFile, spawnScript });
  const can = runner ? (action, id) => runner.can(action, id) : () => false;
  const drillOf = (path) =>
    /^drills\/(\d\d)-[^/]+\.md$/.exec(path)?.[1] ??
    (path === "drills/mock2/README.md" ? "mock2" : null);
  // Target times from the task sheets, learned as each one is shown (a run starts from its page).
  const targets = new Map();
  // What a page needs after a run: the drill's record, its plate and the header strip.
  const update = (id, view) => ({
    record: view.snap?.records[id] ?? null,
    plate: statusPlate(course, view, id, { labMode: Boolean(lab), can, minutes: targets.get(id) }),
    recordLine: recordLine(view, id, { labMode: Boolean(lab), can }),
    ministrip: ministrip(course, view, id),
    states: view.snap ? taskStates(course, view) : null,
  });
  const staticFiles = new Map();
  const missingFonts = [];
  await Promise.all(
    [...assets].map(async ([path, [type, file]]) => {
      try {
        staticFiles.set(path, [type, await readFile(new URL(file, import.meta.url))]);
      } catch (e) {
        // Fonts come from npm: after a pull that added them, fall back to system fonts.
        if (e.code === "ENOENT" && type.startsWith("font/")) missingFonts.push(path);
        else throw e;
      }
    }),
  );
  if (missingFonts.length)
    console.warn(
      "Study fonts are not installed, so the reader uses system fonts. Run: npm --prefix study ci",
    );
  const source = readOnly
    ? "this copy of the guide"
    : lab
      ? "the practice lab and this machine"
      : "./drills/progress.sh and this machine";
  const environment = detectEnvironment();
  const csrf = token();
  let busy = false;
  // Every page shows drill status, so every page reads the record. A failure never
  // falls back to another source: it is shown as unknown, with the reason. The one
  // exception: while a lab check runs, the lab is busy but alive, so its last reading stands.
  let lastSnap = null;
  async function progressView() {
    // The public copy has no record to read; lessons still work, shown the same way as a failed read.
    if (readOnly)
      return { issue: "This copy only shows the lessons. Your progress is kept on your own machine.", source };
    try {
      const snap = progressSnapshot(
        modules,
        // Drills record where they run, so the lab's and this machine's records are merged, best of each.
        mergeRecords(
          lab ? await lab.progress() : await readRecord(),
          await readProgress(recordFile),
        ),
      );
      lastSnap = snap;
      return { snap, source };
    } catch (e) {
      if (e.code === "busy" && lastSnap) return { snap: lastSnap, source };
      return {
        issue: `Cannot read progress from ${source}: ${e.message}. Lessons are still available.`,
        source,
      };
    }
  }
  const server = http.createServer(async (req, res) => {
    const port = server.address().port;
    const fromWelcome = req.method === "GET" && req.url.startsWith("/read/") && req.url.endsWith("?from-start=1");
    const url = fromWelcome ? req.url.slice(0, -"?from-start=1".length) : req.url,
      host = req.headers.host;
    res.setHeader("content-security-policy", policy);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("cache-control", "no-store");
    function send(code, type, body) {
      const font = type.startsWith("font/");
      // Fonts never change while the server runs; caching them avoids a font swap on every page.
      if (font) res.setHeader("cache-control", "private, max-age=86400, immutable");
      res.writeHead(code, { "content-type": font ? type : `${type}; charset=utf-8` });
      res.end(body);
    }
    const text = (code, msg) => send(code, "text/plain", msg);
    const json = (code, obj) =>
      send(code, "application/json", JSON.stringify(obj));
    try {
      const allowedHost = readOnly
        ? host === publicHost
        : host === `127.0.0.1:${port}` || host === `localhost:${port}`;
      if (!allowedHost) return text(403, "Invalid local host.");
      if (readOnly && req.method === "POST")
        return text(403, "This copy only shows the lessons.");
      if (req.method === "POST" && req.headers.origin !== `http://${host}`)
        return text(403, "Same-origin requests only.");
      if (req.method === "GET" && staticFiles.has(url))
        return send(200, ...staticFiles.get(url));
      // Diagrams from the manifest only. An SVG shown through <img> runs no scripts.
      if (req.method === "GET" && url.startsWith("/image/")) {
        let path;
        try {
          path = decodeURIComponent(url.slice(7));
        } catch {
          return text(400, "Invalid image name.");
        }
        const image = catalog.images.get(path);
        return image === undefined ? text(404, "No such diagram.") : send(200, "image/svg+xml", image);
      }
      // A display preference only: extras (material beyond the exam) shown or hidden.
      const cookies = (req.headers.cookie ?? "").split(";").map((s) => s.trim());
      const extras = cookies.includes("ex188_extras=1");
      const showWelcome = (next = "/dashboard") => {
        res.setHeader("set-cookie", "ex188_welcome=1; Path=/; SameSite=Strict; HttpOnly; Max-Age=31536000");
        return send(200, "text/html", layout("Start here", welcome(next), {
          source, csrf, course, home: true, extras, environment,
        }));
      };
      if (req.method === "GET" && (url === "/start" || (url === "/" && !cookies.includes("ex188_welcome=1")))) {
        return showWelcome();
      }
      if (req.method === "GET" && (url === "/" || url === "/dashboard")) {
        const view = await progressView();
        return send(
          200,
          "text/html",
          layout("Your study guide", dashboard(course, view, { labMode: Boolean(lab), can }), {
            source,
            csrf,
            course,
            view,
            home: true,
            extras,
            environment,
          }),
        );
      }
      if (req.method === "GET" && url.startsWith("/read/")) {
        let path;
        try {
          path = decodeURIComponent(url.slice(6));
        } catch {
          return text(400, "Invalid page name.");
        }
        const page = catalog.pages.get(path);
        if (!page) return text(404, "Not in the course catalog.");
        if (!fromWelcome && !cookies.includes("ex188_welcome=1")) return showWelcome(url + "?from-start=1");
        const view = await progressView();
        const html = await catalog.render(path);
        const here = drillOf(path);
        if (here) targets.set(here, targetMinutes(html));
        const solutionPath = here === "mock2" ? "drills/mock2/solution.sh" : here ? `drills/solutions/${here}.sh` : null;
        const solution = solutionPath && catalog.pages.has(solutionPath)
          ? /<pre>[\s\S]*<\/pre>/.exec(await catalog.render(solutionPath))?.[0]
          : undefined;
        const body = reader(course, page, html, view, {
          labMode: Boolean(lab),
          can,
          minutes: here ? targets.get(here) : null,
          solution,
        });
        return send(
          200,
          "text/html",
          layout(page.title, body, { source, csrf, page: path, course, view, here, extras, environment }),
        );
      }
      if (req.method === "POST" && url.startsWith("/check/")) {
        if (req.headers["x-study-csrf"] !== csrf)
          return text(403, "Reload your study session.");
        if (!lab)
          return json(403, {
            error: "Browser checks are off. Use the terminal checker.",
          });
        if (!["/check/01", "/check/13"].includes(url))
          return json(400, { error: "Unsupported drill." });
        if (busy)
          return json(409, { error: "Another check is running. Please wait." });
        busy = true;
        let result;
        try {
          result = await lab.check(url.slice(7));
        } catch (e) {
          return json(503, { error: `Lab check unavailable: ${e.message}` });
        } finally {
          busy = false;
        }
        return json(200, { ...result, ...update(url.slice(7), await progressView()) });
      }
      if (req.method === "POST" && url.startsWith("/run/")) {
        if (req.headers["x-study-csrf"] !== csrf)
          return text(403, "Reload your study session.");
        if (!runner)
          return json(403, {
            error: "The companion is showing the practice lab, so it doesn't run scripts on this machine.",
          });
        const [, action, id] = /^\/run\/([a-z]+)\/(\d\d|mock[12])$/.exec(url) ?? [];
        if (!action || !runner.can(action, id))
          return json(400, { error: "Unsupported action." });
        if (busy)
          return json(409, { error: "Another script is running. Wait for it to finish." });
        busy = true;
        // Newline-delimited JSON: one {line} per output line, then {done, status, ...update}.
        res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" });
        const emit = (event) => res.write(JSON.stringify(event) + "\n");
        let job;
        try {
          job = runner.run(action, id, (line) => emit({ line }));
          // Leaving the page stops the script rather than leaving it running unseen.
          res.on("close", job.stop);
          const result = await job.done;
          emit({ done: true, status: result.status, code: result.code, ...update(id, await progressView()) });
        } catch (e) {
          emit({ done: true, status: "error", error: `Could not run the script: ${e.message}` });
        } finally {
          busy = false;
          res.end();
        }
        return;
      }
      return text(404, "Not found.");
    } catch (error) {
      console.error("Study request failed:", error.message);
      if (!res.headersSent)
        text(
          500,
          "Could not display this page. See the study terminal for details.",
        );
      else res.end();
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(port, bind, ok);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    url: origin,
    close: async () => {
      lab?.close?.();
      server.closeAllConnections();
      await new Promise((ok, fail) =>
        server.close((e) => (e ? fail(e) : ok())),
      );
    },
  };
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--lab"))
    throw new Error("Usage: npm start [-- --lab]");
  // EX188_READONLY=1 runs the public copy: EX188_HOST is its Host name, EX188_BIND the address to listen on.
  const readOnly = process.env.EX188_READONLY === "1";
  if (readOnly && args.length) throw new Error("The read-only copy takes no --lab");
  const lab = args.length ? (await import("./lab.mjs")).createLab() : null;
  const app = await startStudy({
    lab,
    readOnly,
    publicHost: process.env.EX188_HOST,
    bind: process.env.EX188_BIND || "127.0.0.1",
  });
  console.log(
    `Open this local link in your browser:\n${app.url}\nCtrl-C stops the companion.`,
  );
  for (const sig of ["SIGINT", "SIGTERM"])
    process.once(sig, () =>
      app.close().catch((e) => {
        console.error(e.message);
        process.exitCode = 1;
      }),
    );
}
