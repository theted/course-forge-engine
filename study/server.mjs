import http from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { release } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createCatalog } from "./catalog.mjs";
import { loadCourse } from "../lib/course.mjs";
import { assembleForms } from "../lib/mockform.mjs";
import { parseBank } from "../lib/questions.mjs";
import { addReviews, readReviews, reviewsFile } from "../lib/reviews.mjs";
import { validEvent } from "./public/practice.mjs";
import { bankData, bankSummary, lessonPractice, mockPage, practicePage, practiceSummary } from "./practice-views.mjs";
import { mergeRecords, progressFile, progressSnapshot, readProgress } from "../lib/progress.mjs";
import { layout, indexCourse, reader, dashboard, welcome, notFound, practiceIndex, statusPlate, ministrip, recordLine, taskStates, targetMinutes, taskOf } from "./views.mjs";
import { createRunner } from "./runner.mjs";

const token = () => randomBytes(32).toString("hex");

// A request body, up to `limit` bytes.
const readBody = (req, limit) => new Promise((resolveBody, reject) => {
  const chunks = [];
  let size = 0;
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size > limit) {
      reject(Object.assign(new Error("too large"), { code: "too-large" }));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
  req.on("error", reject);
});
// Fonts are packages, found wherever npm put them: hoisted into a course's node_modules, or the
// engine's own in its repo. null when they aren't installed.
const font = (file, family = "atkinson-hyperlegible-") => {
  try {
    return import.meta.resolve(`@fontsource-variable/${family}${file}`);
  } catch {
    return null;
  }
};
const assets = new Map([
  ["/assets/study.css", ["text/css", "./public/study.css"]],
  ["/assets/practice.css", ["text/css", "./public/practice.css"]],
  ["/assets/study.js", ["text/javascript", "./public/study.js"]],
  ["/assets/search.mjs", ["text/javascript", "./public/search.mjs"]],
  ["/assets/practice.js", ["text/javascript", "./public/practice.js"]],
  ["/assets/practice.mjs", ["text/javascript", "./public/practice.mjs"]],
  ["/assets/fonts/next.woff2", ["font/woff2", font("next/files/atkinson-hyperlegible-next-latin-wght-normal.woff2")]],
  ["/assets/fonts/next-italic.woff2", ["font/woff2", font("next/files/atkinson-hyperlegible-next-latin-wght-italic.woff2")]],
  ["/assets/fonts/mono.woff2", ["font/woff2", font("mono/files/atkinson-hyperlegible-mono-latin-wght-normal.woff2")]],
  ["/assets/fonts/display.woff2", ["font/woff2", font("besley/files/besley-latin-wght-normal.woff2", "")]],
  ["/assets/theme.js", ["text/javascript", "./public/theme.js"]],
  ["/assets/icon.svg", ["image/svg+xml", "./public/icon.svg"]],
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

export const detectEnvironment = (platform = process.platform, kernel = release(), env = process.env) => {
  if (platform === "darwin") return "mac";
  if (platform === "win32") return "windows";
  if (platform === "linux") return env.WSL_DISTRO_NAME || /microsoft/i.test(kernel) ? "windows" : "linux";
  return "all";
};

export const startStudy = async ({
  // The course repository: an absolute path to a Git checkout with a course.yaml.
  root,
  port,
  file,
  spawnCli,
  progressSource,
  // The answer log for question practice (tests pass one); the public copy keeps answers in the browser only.
  reviews,
  // Public copy (behind a reverse proxy): lessons only. No scripts, no progress record.
  // Requests must carry Host: publicHost, and the server listens on bind.
  readOnly = false,
  publicHost,
  bind = "127.0.0.1",
} = {}) => {
  if (typeof root !== "string" || !isAbsolute(root)) throw new TypeError("startStudy needs the course root as an absolute path");
  if (readOnly && !publicHost) throw new Error("A read-only companion needs publicHost");
  const config = await loadCourse(root);
  const catalog = await createCatalog(root, config);
  const course = indexCourse(catalog, config);
  // The question bank, from tracked files only, like every page. A broken file is left out (the audit lists it).
  const bank = parseBank(config, catalog.data);
  if (bank.problems.length)
    console.warn(`${bank.problems.length} question file problem(s): those questions are left out. Run bin/course audit.`);
  const { forms, problems: formProblems } = assembleForms(config, bank);
  course.practice = bank.questions.size > 0;
  // Where the practice questions are, so any page can link to a session of them (Find, the course map).
  course.asked = practiceIndex(course, bank.questions.values());
  const reviewLog = readOnly ? null : (reviews ?? reviewsFile(config));
  const answers = async () => (reviewLog ? (await readReviews(reviewLog)).events : []);
  const save = readOnly ? null : "/reviews";
  // The record file when one is given (tests, or COURSE_PROGRESS), else ~/.course-forge/<slug>/progress.tsv.
  const recordFile = file ?? progressFile(config);
  const readRecord = progressSource ?? (() => readProgress(recordFile));
  const runner = readOnly ? null : await createRunner({ course: config, progressFile: recordFile, spawnCli });
  const can = runner ? (action, id) => runner.can(action, id) : () => false;
  const drillOf = (path) => taskOf(course, path);
  const cookie = (name) => `${config.slug}_${name}`;
  // A drill's reference answer: every file under drills/solutions/NN/, each listed under its name.
  const solutionListing = (id) => {
    if (id.startsWith("mock-")) return undefined;
    const prefix = `drills/solutions/${id}/`;
    const files = [...catalog.pages.values()].filter((p) => p.kind === "code" && p.path.startsWith(prefix)).map((p) => p.path).sort();
    if (!files.length) return undefined;
    return files
      .map((path) => {
        const pre = /<pre>[\s\S]*<\/pre>/.exec(catalog.render(path))?.[0] ?? "";
        const name = path.slice(prefix.length).replace(/^files\//, "");
        return `<p class="solution-file"><code>${name.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}</code></p>${pre}`;
      })
      .join("");
  };
  // Target times from the task sheets, learned as each one is shown (a run starts from its page).
  const targets = new Map();
  // What a page needs after a run: the drill's record, its plate and the header strip.
  const update = (id, view) => ({
    record: view.snap?.records[id] ?? null,
    plate: statusPlate(course, view, id, { can, minutes: targets.get(id) }),
    recordLine: recordLine(view, id, { can }),
    ministrip: ministrip(course, view, id),
    states: view.snap ? taskStates(course, view) : null,
  });
  // What Find searches inside the lessons: asked for once, when Find is first opened.
  const inside = JSON.stringify([...catalog.sections].map(([path, sections]) => ({
    href: catalog.link(path), title: catalog.pages.get(path).title,
    sections: sections.map(({ id, title, extra, often, words }) => [id, title, often, words, extra ? 1 : 0]),
  })));
  const staticFiles = new Map();
  const missingFonts = [];
  await Promise.all(
    [...assets].map(async ([path, [type, file]]) => {
      try {
        if (!file) throw Object.assign(new Error(`not installed: ${path}`), { code: "ENOENT" });
        staticFiles.set(path, [type, await readFile(new URL(file, import.meta.url))]);
      } catch (e) {
        // Fonts come from npm: when they aren't installed, fall back to system fonts.
        if (e.code === "ENOENT" && type.startsWith("font/")) missingFonts.push(path);
        else throw e;
      }
    }),
  );
  if (missingFonts.length)
    console.warn(
      "Study fonts are not installed, so the reader uses system fonts. Run: npm ci",
    );
  const source = readOnly ? "this copy of the guide" : "bin/course progress on this machine";
  const environment = detectEnvironment();
  const csrf = token();
  let busy = false;
  // Every page shows drill status, so every page reads the record. A failure never
  // falls back to another source: it is shown as unknown, with the reason.
  const progressView = async () => {
    // The public copy has no record to read; lessons still work, shown the same way as a failed read.
    if (readOnly)
      return { issue: "This copy only shows the lessons. Your progress is kept on your own machine.", source };
    try {
      // Merged, best of each line, in case the file holds rows from several environments.
      const snap = progressSnapshot(config, mergeRecords(config, await readRecord()));
      // A course that has no drills or mocks yet has no progress to show, and isn't complete either.
      return snap.total ? { snap, source } : { source };
    } catch (e) {
      return {
        issue: `Cannot read progress from ${source}: ${e.message}. Lessons are still available.`,
        source,
      };
    }
  };
  const server = http.createServer(async (req, res) => {
    const port = server.address().port;
    const fromWelcome = req.method === "GET" && req.url.startsWith("/read/") && req.url.endsWith("?from-start=1");
    const url = fromWelcome ? req.url.slice(0, -"?from-start=1".length) : req.url,
      host = req.headers.host;
    res.setHeader("content-security-policy", policy);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("cache-control", "no-store");
    const send = (code, type, body) => {
      const font = type.startsWith("font/");
      // Fonts never change while the server runs; caching them avoids a font swap on every page.
      if (font) res.setHeader("cache-control", "private, max-age=86400, immutable");
      res.writeHead(code, { "content-type": font ? type : `${type}; charset=utf-8` });
      res.end(body);
    };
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
      if (req.method === "GET" && url === "/find.json") return send(200, "application/json", inside);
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
      const extras = cookies.includes(`${cookie("extras")}=1`);
      const welcomed = cookies.includes(`${cookie("welcome")}=1`);
      // A page that isn't there, in the app's own frame: the way back is one click away.
      const missing = async () =>
        send(404, "text/html", layout("Page not found", notFound(course), { source, csrf, course, view: await progressView(), extras, environment }));
      const showWelcome = (next = "/dashboard") => {
        res.setHeader("set-cookie", `${cookie("welcome")}=1; Path=/; SameSite=Strict; HttpOnly; Max-Age=31536000`);
        return send(200, "text/html", layout("Start here", welcome(course, next), {
          source, csrf, course, home: true, extras, environment,
        }));
      };
      if (req.method === "GET" && (url === "/start" || (url === "/" && !welcomed))) {
        return showWelcome();
      }
      if (req.method === "GET" && (url === "/" || url === "/dashboard")) {
        const view = await progressView();
        const practice = course.practice ? practiceSummary(bankSummary(config, bank, catalog, { events: await answers(), save })) : "";
        return send(
          200,
          "text/html",
          layout("Your study guide", dashboard(course, view, { can, practice }), {
            source,
            csrf,
            course,
            view,
            home: true,
            extras,
            environment,
            scripts: course.practice ? ["/assets/practice.js"] : [],
          }),
        );
      }
      // A link may set the page to a lesson, a domain or a kind (practiceHref); the browser reads that.
      if (req.method === "GET" && /^\/practice(\?|$)/.test(url) && course.practice) {
        const view = await progressView();
        const data = bankData(config, bank, catalog, { events: await answers(), save, forms: Object.fromEntries([...forms].map(([id, form]) => [id, form.items])) });
        return send(200, "text/html", layout("Practice questions", practicePage(course, config, data, { readOnly }), {
          source, csrf, course, view, extras, environment, page: "practice", scripts: ["/assets/practice.js"],
        }));
      }
      const mockMatch = req.method === "GET" && /^\/mock\/(mock-[a-z0-9]+)$/.exec(url);
      const mock = mockMatch && config.mocks.find((m) => m.id === mockMatch[1] && m.kind === "questions");
      if (mock) {
        const view = await progressView();
        const form = forms.get(mock.id) ?? null;
        const items = form ? form.items.map((id) => bank.questions.get(id)) : [];
        const data = bankData(config, bank, catalog, { events: await answers(), save, items, forms: form ? { [mock.id]: form.items } : {} });
        const problem = formProblems.find((p) => p.startsWith(`${mock.id}:`)) ?? null;
        return send(200, "text/html", layout(mock.title, mockPage(course, config, mock, form, data, { readOnly, problem }), {
          source, csrf, course, view, extras, environment, page: `mock/${mock.id}`, here: mock.id, scripts: ["/assets/practice.js"],
        }));
      }
      // Answers from the browser, into this machine's log (merged by event id, so a resend is harmless).
      if (req.method === "POST" && url === "/reviews") {
        if (req.headers["x-study-csrf"] !== csrf) return text(403, "Reload your study session.");
        if (!reviewLog) return json(403, { error: "This copy keeps answers in the browser only." });
        let body;
        try {
          body = JSON.parse(await readBody(req, 1 << 20));
        } catch (e) {
          return json(e.code === "too-large" ? 413 : 400, { error: e.code === "too-large" ? "Too many answers at once." : "Expected JSON: {events: [...]}" });
        }
        const events = Array.isArray(body?.events) ? body.events.filter(validEvent) : null;
        if (!events) return json(400, { error: "Expected JSON: {events: [...]}" });
        const known = new Set([...bank.questions.keys()]);
        const added = await addReviews(reviewLog, events.filter((e) => known.has(e.qid)));
        return json(200, { added });
      }
      if (req.method === "GET" && url.startsWith("/read/")) {
        let path;
        try {
          path = decodeURIComponent(url.slice(6));
        } catch {
          return text(400, "Invalid page name.");
        }
        const page = catalog.pages.get(path);
        if (!page) return missing();
        if (!fromWelcome && !welcomed) return showWelcome(url + "?from-start=1");
        const view = await progressView();
        const html = await catalog.render(path);
        const here = drillOf(path);
        // A mock's time limit is in course.yaml; a drill's in its sheet's frontmatter (or its text).
        const mock = config.mocks.find((m) => m.id === here);
        if (here) targets.set(here, targetMinutes(html, { ...page.meta, ...(mock?.minutes ? { minutes: mock.minutes } : {}) }));
        const solution = here ? solutionListing(here) : undefined;
        // A lesson ends with its own questions.
        const own = (q) => q.lesson?.split("#")[0] === path;
        const asks = course.practice && page.path.startsWith("docs/") && [...bank.questions.values()].some((q) => own(q) && q.pool === "practice");
        const practice = asks ? lessonPractice(bankSummary(config, bank, catalog, { events: await answers(), save, only: own }), path) : "";
        const body = reader(course, page, html, view, {
          can,
          practice,
          minutes: here ? targets.get(here) : null,
          solution,
        });
        return send(
          200,
          "text/html",
          layout(page.title, body, { source, csrf, page: path, course, view, here, extras, environment, scripts: asks ? ["/assets/practice.js"] : [] }),
        );
      }
      if (req.method === "POST" && url.startsWith("/run/")) {
        if (req.headers["x-study-csrf"] !== csrf)
          return text(403, "Reload your study session.");
        if (!runner)
          return json(403, { error: "This copy runs nothing." });
        const [, action, id] = /^\/run\/([a-z]+)\/([a-z0-9-]{2,24})$/.exec(url) ?? [];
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
      return req.method === "GET" && !url.startsWith("/assets/") ? missing() : text(404, "Not found.");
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
    server.listen(port ?? config.app.port, bind, ok);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    url: origin,
    close: async () => {
      server.closeAllConnections();
      await new Promise((ok, fail) =>
        server.close((e) => (e ? fail(e) : ok())),
      );
    },
  };
};

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  // For containers: `node node_modules/course-forge-engine/study/server.mjs` in the course root. COURSE_READONLY=1 runs the
  // public copy: COURSE_HOST is its Host name, COURSE_BIND the address to listen on.
  const readOnly = process.env.COURSE_READONLY === "1";
  const app = await startStudy({
    root: resolve(process.env.COURSE_ROOT ?? process.cwd()),
    port: process.env.COURSE_PORT ? Number(process.env.COURSE_PORT) : undefined,
    readOnly,
    publicHost: process.env.COURSE_HOST,
    bind: process.env.COURSE_BIND || "127.0.0.1",
  });
  console.log(`Study guide on ${app.url}`);
  for (const sig of ["SIGINT", "SIGTERM"])
    process.once(sig, () =>
      app.close().catch((e) => {
        console.error(e.message);
        process.exitCode = 1;
      }),
    );
}
