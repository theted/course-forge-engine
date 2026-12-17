// Runs the course's own CLI for the reader's buttons, on the machine where the server runs, as the
// learner. Requests choose from a fixed list of (action, task) pairs; nothing from the request
// reaches a command line except an id that course.yaml already lists.
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { allTasks, MOCK_ID } from "../lib/course.mjs";
import { checkerFor } from "../lib/harness.mjs";

const CLI = fileURLToPath(new URL("../cli.mjs", import.meta.url));
const MAX_LINES = 4000;
const MAX_LINE = 2000;
const LIMITS = { check: 10 * 60_000, setup: 10 * 60_000, mark: 30_000, unmark: 30_000 };
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const exists = (path) => access(path).then(() => true, () => false);

const defaultSpawn = (args, options) => {
  // Its own process group, so stopping a check also stops whatever the checker started.
  return spawn(process.execPath, [CLI, ...args], { ...options, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
};

/** The harness's Result line decides the outcome, as it does for the CLI's progress record. */
export const outcome = (action, code, lines) => {
  if (action !== "check") return code === 0 ? "done" : "error";
  const m = /Result: (\d+) passed, (\d+) failed, (\d+) skipped/.exec(lines.join("\n"));
  if (!m) return "error";
  const [pass, fail, skip] = m.slice(1).map(Number);
  if (fail > 0) return "fail";
  if (pass === 0) return "skip";
  return skip > 0 ? "partial" : "pass";
};

export const createRunner = async ({ course, progressFile, spawnCli = defaultSpawn }) => {
  const ids = new Set(allTasks(course).map((t) => t.id));
  const checks = new Set();
  const setups = new Set();
  for (const id of ids) {
    if (MOCK_ID.test(id)) {
      if (course.mocks.find((m) => m.id === id)?.kind === "drills") checks.add(id);
      continue;
    }
    if (await checkerFor(course.root, id)) checks.add(id);
    const fixtures = join(course.root, "drills", "fixtures", id);
    if ((await exists(join(fixtures, "start"))) || (await exists(join(fixtures, "setup.sh")))) setups.add(id);
  }

  const command = (action, id) => {
    if (!ids.has(id)) return null;
    if (action === "check") return checks.has(id) ? ["check", id] : null;
    if (action === "setup") return setups.has(id) ? ["setup", id] : null;
    if (action === "mark" || action === "unmark") return ["progress", action, id];
    return null;
  };

  return {
    can: (action, id) => command(action, id) !== null,
    /** Starts the CLI. onLine gets each output line without colour codes. */
    run(action, id, onLine) {
      const child = spawnCli(command(action, id), {
        cwd: course.root,
        // The same record the reader shows.
        env: { ...process.env, COURSE_PROGRESS: progressFile },
      });
      const lines = [];
      let finished = false;
      const stop = () => {
        if (finished) return;
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
      };
      const timer = setTimeout(stop, LIMITS[action]);
      const done = new Promise((resolve, reject) => {
        const streams = [child.stdout, child.stderr].filter(Boolean);
        for (const stream of streams) {
          let pending = "";
          stream.setEncoding("utf8");
          const emit = (raw) => {
            if (lines.length >= MAX_LINES) return;
            const line = raw.replace(ANSI, "").replace(/\r$/, "").slice(0, MAX_LINE);
            lines.push(line);
            onLine(line);
          };
          stream.on("data", (chunk) => {
            pending += chunk;
            const parts = pending.split("\n");
            pending = parts.pop();
            parts.forEach(emit);
          });
          stream.on("end", () => pending && emit(pending));
        }
        child.on("error", (e) => {
          finished = true;
          clearTimeout(timer);
          reject(e);
        });
        child.on("close", (code, signal) => {
          finished = true;
          clearTimeout(timer);
          resolve({ code, signal, lines, status: signal ? "error" : outcome(action, code, lines) });
        });
      });
      return { done, stop };
    },
  };
};
