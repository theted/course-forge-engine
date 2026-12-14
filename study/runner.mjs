// Runs the course's own scripts for the reader's buttons, on the machine where the server runs,
// as the learner. Requests choose from a fixed list of (action, drill) pairs; nothing from the
// request reaches a command line except an ID that is already known to drills/modules.tsv.
import { spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const MAX_LINES = 4000;
const MAX_LINE = 2000;
const LIMITS = { check: 10 * 60_000, setup: 10 * 60_000, mark: 30_000, unmark: 30_000 };
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

function defaultSpawn(script, args, options) {
  // Its own process group, so stopping a check also stops the podman commands it started.
  return spawn("bash", [script, ...args], { ...options, stdio: ["ignore", "pipe", "pipe"], detached: true });
}

/** The checker's summary decides the result, as it does for the CLI's progress record. */
export function outcome(action, code, lines) {
  if (action !== "check") return code === 0 ? "done" : "error";
  const text = lines.join("\n");
  let pass, fail, skip, m;
  if ((m = /Result: (\d+) passed, (\d+) failed, (\d+) skipped/.exec(text))) {
    [pass, fail, skip] = m.slice(1).map(Number);
  } else if ((m = /Result: (\d+) \/ (\d+) passed.*?, (\d+) skipped/.exec(text))) {
    // Mock exam 2 reports "P / T passed (N%), S skipped".
    [pass, fail, skip] = [Number(m[1]), Number(m[2]) - Number(m[1]), Number(m[3])];
  } else return "error";
  if (fail > 0) return "fail";
  if (pass === 0) return "skip";
  return skip > 0 ? "partial" : "pass";
}

export async function createRunner({ root, modules, progressFile, spawnScript = defaultSpawn }) {
  const ids = new Set(modules.flatMap((m) => [...m.core, ...m.twins]));
  const checks = new Set(
    (await readdir(join(root, "drills/checks")).catch(() => []))
      .map((f) => /^(\d\d)\.sh$/.exec(f)?.[1])
      .filter(Boolean),
  );
  const setupScript = await readFile(join(root, "drills/setup.sh"), "utf8").catch(() => "");
  const setups = new Set([...setupScript.matchAll(/^setup(\d\d)\(\)/gm)].map((m) => m[1]));

  function command(action, id) {
    if (!ids.has(id)) return null;
    if (action === "check")
      return id === "mock2" ? ["drills/mock2/check.sh"] : checks.has(id) ? ["drills/check.sh", id] : null;
    if (action === "setup")
      return id === "mock2" ? ["drills/mock2/setup.sh"] : setups.has(id) ? ["drills/setup.sh", id] : null;
    if (action === "mark" || action === "unmark") return ["drills/progress.sh", action, id];
    return null;
  }

  return {
    can: (action, id) => command(action, id) !== null,
    /** Starts a script. onLine gets each output line without colour codes. */
    run(action, id, onLine) {
      const [script, ...args] = command(action, id);
      const child = spawnScript(join(root, script), args, {
        cwd: root,
        // The same record the reader shows. On a non-RHEL machine the scripts hand off to the lab, which
        // keeps its own record; ./drills/progress.sh raw reads that one, so the reader agrees.
        env: { ...process.env, EX188_PROGRESS: progressFile },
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
}
