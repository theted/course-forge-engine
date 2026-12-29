
import { scoreRecord, tokens } from "/assets/search.mjs";

const byId = (id) => document.getElementById(id);
const all = (selector, root = document) => [...root.querySelectorAll(selector)];
// Browser storage is a convenience; private browsing may disable it.
const storage = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {}
  },
};

// Whether a key press is text going into a field, rather than a shortcut.
const typing = (e) =>
  Boolean(e.target.closest?.("input:not([type=checkbox], [type=radio], [type=button]), textarea, select, [contenteditable]"));

// Browser state is kept per course: the server names the course on <body data-ns>.
const NS = `cf.${document.body.dataset.ns || "course"}`;
// Practice timer state (see timer() below), declared before the page code runs.
const TIMER_KEY = `${NS}.timer`;
let pill = null,
  ticker = null;


// Remember the last page read; offer it on the home page. Only links the server
// rendered into the finder are used, so a stored value cannot create a link.
const lastPage = () => {
  const key = `${NS}.last`;
  const page = document.body.dataset.page;
  if (page?.endsWith(".md")) {
    storage.set(key, page);
    return;
  }
  const card = byId("resume-card");
  const path = storage.get(key);
  if (!card || !path) return;
  const link = all("#results a").find((a) => a.pathname === "/read/" + path);
  if (!link) return;
  byId("resume").href = link.href;
  byId("resume").textContent = link.querySelector(".f-title").firstChild.textContent;
  card.hidden = false;
};

// Lessons have no checker, so "read" is the learner's own mark, kept in this browser.
const readMarks = () => {
  const key = `${NS}.read`;
  let read;
  try {
    const stored = JSON.parse(storage.get(key) ?? "[]");
    read = new Set(Array.isArray(stored) ? stored.filter((p) => typeof p === "string") : []);
  } catch {
    read = new Set();
  }
  const paint = (changed) => {
    for (const el of all("[data-lesson]")) {
      const now = read.has(el.dataset.lesson);
      if (changed && now && !el.classList.contains("read")) tick(el);
      el.classList.toggle("read", now);
    }
    for (const el of all("[data-read-label]"))
      el.textContent = read.has(el.dataset.readLabel) ? " (read)" : "";
    for (const el of all("[data-read-chip]")) el.hidden = !read.has(el.dataset.readChip);
    for (const box of all("[data-read-toggle]")) box.checked = read.has(box.dataset.readToggle);
  };
  for (const box of all("[data-read-toggle]")) {
    box.closest("label").hidden = false;
    box.addEventListener("change", () => {
      read[box.checked ? "add" : "delete"](box.dataset.readToggle);
      if (!storage.set(key, JSON.stringify([...read])))
        box.closest("section").querySelector(".muted").textContent =
          "Browser storage is unavailable, so this mark won't be kept.";
      paint(true);
    });
  }
  paint();
};

// A mark that has just been set pops in and draws its tick.
const tick = (el) => {
  if (!motion()) return;
  el.animate([{ scale: 0.55 }, { scale: 1.18, offset: 0.6 }, { scale: 1 }], {
    duration: 420,
    easing: "cubic-bezier(0.3, 1.4, 0.5, 1)",
  });
  el.querySelector("path")?.animate(
    [
      { strokeDasharray: 1, strokeDashoffset: 1 },
      { strokeDasharray: 1, strokeDashoffset: 0 },
    ],
    { duration: 300, delay: 120, easing: "ease-out", fill: "backwards" },
  );
};

// The exam date, kept in this browser: days left, and the pace that passes every core task.
const examDay = () => {
  const box = document.querySelector("[data-exam]");
  if (!box) return;
  const key = `${NS}.exam`;
  const input = box.querySelector("[data-exam-date]"),
    count = box.querySelector("[data-exam-count]"),
    label = box.querySelector("[data-exam-label]"),
    pace = document.querySelector("[data-exam-pace]");
  const left = Number(box.dataset.left);
  const longDay = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" });
  const span = (cls, text) => Object.assign(document.createElement(cls === "exam-num" ? "strong" : "span"), { className: cls, textContent: text });
  const paint = () => {
    const value = storage.get(key) ?? "";
    const [y, m, d] = value.split("-").map(Number);
    const now = new Date();
    const days = d ? Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5) : -1;
    input.value = value;
    count.hidden = days < 0;
    if (pace) pace.hidden = days < 0;
    // Once set, the figure says the date; the field stays, quietly, to change it.
    box.classList.toggle("set", days >= 0);
    label.textContent = days < 0 ? "When is your exam?" : "Change the exam date";
    label.classList.toggle("vh", days >= 0);
    if (days < 0) return;
    const on = longDay.format(new Date(y, m - 1, d));
    if (days === 0) count.replaceChildren(span("exam-num", "Today"), span("exam-words", `is your exam, ${on}. Good luck.`));
    else if (days === 1) count.replaceChildren(span("exam-num", "Tomorrow"), span("exam-words", `is your exam, ${on}`));
    else count.replaceChildren(span("exam-num", String(days)), span("exam-words", `days to your exam on ${on}`));
    if (!pace) return;
    const tasks = `${left} core task${left === 1 ? "" : "s"} left`;
    pace.textContent =
      left === 0 ? "Every core task is passed." : days <= 1 ? `${tasks}.` : `${tasks}: about ${Math.ceil(left / days)} a day until the exam.`;
  };
  input.addEventListener("change", () => {
    if (input.value) storage.set(key, input.value);
    else storage.remove(key);
    paint();
  });
  paint();
};

// What Find knows about a row that isn't a command: its title, then its other words (what kind of
// page it is, its file name, words the server added).
const rowRecord = (li) => ({
  t: li.querySelector(".f-title")?.textContent ?? "",
  k: [li.dataset.words ?? "", li.querySelector(".f-path")?.textContent ?? ""],
  c: "",
  m: "",
  r: "",
  g: "",
});

const finder = () => {
  const dialog = byId("finder");
  if (!dialog) return;
  const input = byId("find"),
    empty = byId("empty"),
    results = byId("finder-results");
  const commands = JSON.parse(byId("command-data")?.textContent || "[]");
  // Every row with what it is matched on, in the order the server wrote them.
  const groups = all(".find-group", results).map((group, order) => {
    const list = group.querySelector(".results");
    const rows = [...list.children].map((li, at) => ({ li, at, record: list.id === "commands" ? commands[Number(li.dataset.i)] : rowRecord(li) }));
    return { group, list, rows, order };
  });
  all('[role="option"]', results).forEach((row, n) => (row.id = `find-${n}`));
  const rows = () => all('li:not([hidden]) > [role="option"]', results);
  // One row is always the one Enter opens. Typing stays in the field; the arrow keys and the
  // pointer move the highlight.
  let active = null;
  const choose = (row, scroll = true) => {
    if (active === row) return;
    active?.classList.remove("active");
    active?.removeAttribute("aria-selected");
    active = row ?? null;
    if (!active) return input.removeAttribute("aria-activedescendant");
    active.classList.add("active");
    active.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", active.id);
    if (scroll) active.scrollIntoView({ block: "nearest" });
  };
  // Every typed word must match a row somewhere; a near miss (a typo, a word's first letters) still
  // counts, but well below a real match, so weak rows drop out once anything matches well.
  const filter = () => {
    const words = tokens(input.value);
    const allowed = (li) => !(li.classList.contains("extra") && !extrasOn()) && (words.length > 0 || !li.classList.contains("more"));
    for (const g of groups) for (const row of g.rows) row.score = allowed(row.li) ? scoreRecord(words, row.record) : 0;
    const best = Math.max(0, ...groups.flatMap((g) => g.rows.map((row) => row.score)));
    let count = 0;
    for (const g of groups) {
      const shown = g.rows.filter((row) => row.score > 0 && (!words.length || row.score >= best * 0.4));
      for (const row of g.rows) row.li.hidden = !shown.includes(row);
      // Best match first; the written order breaks ties, and stands when nothing is typed.
      g.list.append(...[...g.rows].sort((a, b) => (words.length ? b.score - a.score : 0) || a.at - b.at).map((row) => row.li));
      g.group.hidden = !shown.length;
      g.top = Math.max(0, ...shown.map((row) => row.score));
      count += shown.length;
    }
    // The group holding the best match comes first, so Enter opens it.
    results.append(...[...groups].sort((a, b) => (words.length ? b.top - a.top : 0) || a.order - b.order).map((g) => g.group));
    empty.hidden = count > 0;
    results.scrollTop = 0;
    choose(null);
    choose(rows()[0], false);
  };
  const open = () => {
    if (dialog.open) return;
    dialog.showModal();
    input.select();
    filter();
  };
  // What a setting row does: the same controls as the Display settings panel.
  const act = (what) => {
    const [name, value] = what.split(":");
    dialog.close();
    if (value) document.querySelector(`[data-choice="${name}"] input[value="${value}"]`)?.click();
    else if (name === "extras") document.querySelector("[data-extras]")?.click();
    else if (name === "keys") document.querySelector("[data-keys]")?.click();
  };
  for (const button of all("[data-find]")) {
    button.hidden = false;
    button.addEventListener("click", open);
  }
  dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) return dialog.close();
    const row = e.target.closest("[data-do]");
    if (row) act(row.dataset.do);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && !typing(e) && !e.ctrlKey && !e.metaKey && !e.altKey && !document.querySelector("dialog[open]")) {
      e.preventDefault();
      open();
    }
    if (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      open();
    }
  });
  input.addEventListener("input", filter);
  input.addEventListener("keydown", (e) => {
    const list = rows();
    const at = list.indexOf(active);
    if (e.key === "Enter" && active) {
      e.preventDefault();
      active.click();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      choose(list[Math.max(0, Math.min(list.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))]);
    } else if (e.key === "PageDown" || e.key === "PageUp") {
      e.preventDefault();
      choose(list[Math.max(0, Math.min(list.length - 1, at + (e.key === "PageDown" ? 8 : -8)))]);
    }
  });
  // The pointer moves the same highlight (only when it really moves: a list scrolling under a
  // still pointer must not steal it).
  results.addEventListener("pointermove", (e) => {
    const row = e.target.closest('[role="option"]');
    if (row) choose(row, false);
  });
  // A row reached with Tab is the active one too.
  results.addEventListener("focusin", (e) => {
    const row = e.target.closest('[role="option"]');
    if (row) choose(row, false);
  });
};

// Code keeps its own line breaks; "Wrap lines" folds long ones for reading.
const codeTools = () => {
  for (const pre of all("article pre:has(code)")) {
    const tools = document.createElement("div");
    tools.className = "code-tools";
    const wrap = document.createElement("button");
    wrap.type = "button";
    wrap.textContent = "Wrap lines";
    wrap.setAttribute("aria-pressed", "false");
    const scrollable = () => {
      // A block that scrolls sideways must be reachable with the keyboard.
      if (pre.scrollWidth > pre.clientWidth) pre.tabIndex = 0;
      else pre.removeAttribute("tabindex");
    };
    wrap.addEventListener("click", () => {
      const wrapped = pre.classList.toggle("wrapped");
      wrap.setAttribute("aria-pressed", String(wrapped));
      scrollable();
    });
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copy code";
    // Said once by screen readers; the button's own label changes only for the eye.
    const said = document.createElement("span");
    said.className = "vh";
    said.setAttribute("role", "status");
    let reset = 0;
    copy.addEventListener("click", async () => {
      // Hold the width, so "Copied" doesn't shift the buttons beside it.
      copy.style.minWidth = `${copy.offsetWidth}px`;
      clearTimeout(reset);
      try {
        await navigator.clipboard.writeText(pre.querySelector("code").textContent);
        copy.classList.remove("copied");
        void copy.offsetWidth; // restart the tick on a second copy
        copy.classList.add("copied");
        copy.textContent = "Copied";
        said.textContent = "Copied to the clipboard";
        reset = setTimeout(() => {
          copy.classList.remove("copied");
          copy.textContent = "Copy code";
          said.textContent = "";
        }, 1800);
      } catch {
        copy.classList.remove("copied");
        copy.textContent = "Copy unavailable; select the code instead";
      }
    });
    // The fence's language (```bash), named at the bar's left.
    const lang = /(?:^|\s)language-([\w+#.-]+)/.exec(pre.querySelector("code").className)?.[1];
    if (lang) {
      const label = document.createElement("span");
      label.className = "code-lang";
      label.textContent = lang;
      tools.append(label);
    }
    tools.append(wrap, copy, said);
    pre.before(tools);
    scrollable();
  }
};

// The module list is always open beside the page on wide screens and folded above it on narrow ones.
const rail = () => {
  const nav = document.querySelector(".module-nav");
  if (!nav) return;
  const wide = matchMedia("(min-width: 64rem)");
  const fit = () => (nav.open = wide.matches);
  fit();
  wide.addEventListener("change", fit);
  nav.querySelector("summary").addEventListener("click", (e) => {
    if (wide.matches) e.preventDefault();
  });
};

// Highlight the section being read in "On this page".
const contents = () => {
  const links = all(".toc a");
  if (!links.length) return;
  const targets = links
    .map((a) => [a, document.getElementById(decodeURIComponent(a.hash.slice(1)))])
    .filter(([, h]) => h);
  let frame = 0;
  const update = () => {
    frame = 0;
    let current = targets.find(([, heading]) => !heading.closest("[hidden]") && !collapsed(heading));
    for (const t of targets) if (!t[1].closest("[hidden]") && !collapsed(t[1]) && t[1].getBoundingClientRect().top < 140) current = t;
    for (const [a] of targets) a.removeAttribute("aria-current");
    current?.[0].setAttribute("aria-current", "true");
  };
  addEventListener("scroll", () => (frame ||= requestAnimationFrame(update)), { passive: true });
  document.querySelector("[data-env-choice]")?.addEventListener("change", update);
  update();
};

// The run buttons: the course's own scripts (check, setup, mark, unmark), run by the server on
// this machine or in the lab. Output streams into one console; the result updates the page.
const RUNNING = {
  check: "Checking…",
  setup: "Setting up…",
  mark: "Recording…",
  unmark: "Removing the record…",
};
const RESULT = {
  pass: "Passed",
  partial: "Partial pass",
  fail: "Not passing yet",
  skip: "Skipped",
  done: "Done",
  error: "Didn't finish",
};

const runs = () => {
  const panel = byId("console");
  if (!panel) return;
  const log = byId("log"),
    verdict = byId("verdict"),
    badge = byId("console-state"),
    tally = byId("console-tally"),
    onlyFails = panel.querySelector("[data-console-fails]");
  const csrf = document.querySelector("meta[name=study-csrf]").content;
  let running = false,
    elapsed = 0;
  const counts = { pass: 0, fail: 0, skip: 0 };
  panel.querySelector("[data-console-close]").addEventListener("click", () => (panel.hidden = true));
  // A long output with a few failures: fold the passed and skipped checks away.
  onlyFails.addEventListener("click", () => {
    const on = log.classList.toggle("only-fails");
    onlyFails.setAttribute("aria-pressed", String(on));
  });

  const setBusy = (busy, button) => {
    for (const b of all("[data-run]")) b.disabled = busy;
    if (busy) button.setAttribute("aria-busy", "true");
    else for (const b of all("[data-run][aria-busy]")) b.removeAttribute("aria-busy");
  };
  // The count so far, each with its own shape (see .tally in the CSS): a tick, a cross, a dash.
  const paintTally = () => {
    tally.replaceChildren(
      ...["pass", "fail", "skip"]
        .filter((k) => counts[k])
        .map((k) => {
          const item = document.createElement("span");
          item.className = `tally ${k}`;
          item.textContent = `${counts[k]} ${{ pass: "passed", fail: "failed", skip: "skipped" }[k]}`;
          return item;
        }),
    );
    onlyFails.hidden = !(counts.fail && counts.pass + counts.skip);
  };
  const addLine = (line) => {
    const follow = log.scrollTop + log.clientHeight >= log.scrollHeight - 24;
    const span = document.createElement("span");
    const kind = /^\s*(PASS|FAIL|SKIP)\b/.exec(line)?.[1] ?? (/^Result:/.test(line) ? "RESULT" : "");
    if (kind) span.className = "l-" + kind.toLowerCase();
    span.textContent = line + "\n";
    log.append(span);
    if (kind && kind !== "RESULT") {
      counts[kind.toLowerCase()]++;
      paintTally();
    }
    if (follow) log.scrollTop = log.scrollHeight;
  };
  const stream = async (response) => {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "",
      final = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const event = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!event) continue;
        const data = JSON.parse(event);
        if (data.done) final = data;
        else addLine(data.line);
      }
    }
    if (!final) throw new Error("The script stopped without a result. The output above shows how far it got.");
    return final;
  };

  // A destructive button asks once more, in place, instead of a browser dialog.
  const confirmed = (button) => {
    if (button.dataset.armed) return true;
    const label = button.textContent;
    button.dataset.armed = "1";
    button.textContent = button.dataset.confirm;
    setTimeout(() => {
      delete button.dataset.armed;
      button.textContent = label;
    }, 4000);
    return false;
  };

  document.addEventListener("click", async (e) => {
    const button = e.target.closest("[data-run]");
    if (!button || running) return;
    if (button.dataset.confirm && !confirmed(button)) return;
    const { run: action, id } = button.dataset;
    running = true;
    setBusy(true, button);
    (button.closest(".plate") ?? button.closest("#record-line") ?? button.closest(".run-row") ?? button).after(panel);
    panel.hidden = false;
    panel.dataset.state = "running";
    // Says what is running and for how long: a check that calls a model can take a minute.
    const started = Date.now();
    const sayRunning = () => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      badge.textContent = seconds >= 3 ? `${RUNNING[action]} ${seconds} s` : RUNNING[action];
    };
    sayRunning();
    elapsed = setInterval(sayRunning, 1000);
    log.textContent = "";
    log.classList.remove("only-fails");
    onlyFails.setAttribute("aria-pressed", "false");
    counts.pass = counts.fail = counts.skip = 0;
    paintTally();
    verdict.textContent = "";
    panel.scrollIntoView({ block: "nearest", behavior: motion() ? "smooth" : "auto" });
    try {
      const response = await fetch(`/run/${action}/${id}`, {
        method: "POST",
        headers: { "X-Study-CSRF": csrf },
      });
      const type = response.headers.get("content-type") ?? "";
      let result;
      if (type.includes("application/x-ndjson")) result = await stream(response);
      else if (type.includes("application/json")) {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        data.output.split("\n").forEach(addLine);
        result = data;
      } else throw new Error("Your session has ended. Reload this page to continue.");
      if (result.error) throw new Error(result.error);
      finish(action, id, result);
    } catch (err) {
      clearInterval(elapsed);
      panel.dataset.state = "error";
      badge.textContent = RESULT.error;
      verdict.textContent = err.message;
    } finally {
      clearInterval(elapsed);
      running = false;
      setBusy(false);
    }
  });

  const finish = (action, id, result) => {
    const { status } = result;
    clearInterval(elapsed);
    panel.dataset.state = status;
    badge.textContent = RESULT[status] ?? status;
    const what = taskTitle(id);
    const failed = all(".l-fail", log).length;
    verdict.textContent =
      {
        pass: `${what} passed. It's recorded in your progress.`,
        partial: "Nothing failed, but some checks can't run on this machine, so it's recorded as a partial pass. The SKIP lines say what they need.",
        fail: `${failed === 1 ? "One check" : `${failed || "Some"} checks`} failed. The FAIL lines say what to fix; check again when you're ready.`,
        skip: "Nothing could be checked on this machine. The SKIP lines say where to run it.",
        error: "The script stopped with an error. The output above shows why.",
        done: {
          setup: `${what} is set up. Start the task.`,
          mark: `${what} is recorded as passed.`,
          unmark: `The record for ${what.toLowerCase()} is removed.`,
        }[action],
      }[status] ?? "";
    // A page without a status plate (a mock exam's own page) still records; there is just no plate to repaint.
    if (result.plate !== undefined && byId("plate")) {
      byId("plate").outerHTML = result.plate;
      paintTimerButtons();
    }
    if (result.recordLine !== undefined && byId("record-line")) byId("record-line").innerHTML = result.recordLine;
    if (result.ministrip) document.querySelector(".ministrip")?.replaceWith(fragment(result.ministrip));
    if (result.states) repaint(result.states);
    const recorded = status === "pass" || (action === "mark" && status === "done");
    if (recorded) {
      const lap = finishTimer(id);
      if (lap) verdict.textContent += " " + lap;
      celebrate(action !== "mark");
    }
    if (action === "unmark" && status === "done") panel.hidden = true;
  };
};

const motion = () => !matchMedia("(prefers-reduced-motion: reduce)").matches;
const fragment = (html) => {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
};

// Every mark for a drill on the page (sidebar, pager, finder) follows the new record.
const repaint = (states) => {
  for (const el of all("[data-task]")) {
    const st = states[el.dataset.task];
    if (!st) continue;
    const target = el.matches(".cell, .mcell") ? el : el.querySelector(".mark");
    if (!target) continue;
    target.classList.remove("pass", "partial", "none", "next", "unknown");
    target.classList.add(...st.split(" "));
    if (el.matches(".task")) {
      el.classList.remove("pass", "partial", "none", "unknown", "is-next");
      el.classList.add(st.split(" ")[0]);
      if (st.includes("next")) el.classList.add("is-next");
    }
  }
};

// A pass: the stamp lands on the plate, and a handful of the course's own slots scatter from it.
const celebrate = (burst) => {
  const plate = byId("plate");
  if (!plate) return;
  plate.classList.add("just-passed");
  document.querySelector(".mcell.here")?.classList.add("just");
  if (!burst || !motion()) return;
  const origin = (plate.querySelector(".stamp") ?? plate).getBoundingClientRect();
  const layer = document.createElement("div");
  layer.className = "burst";
  layer.setAttribute("aria-hidden", "true");
  document.body.append(layer);
  const tones = ["pass", "pass", "pass", "accent", "accent", "ink"];
  for (let i = 0; i < 30; i++) {
    const bit = document.createElement("span");
    bit.className = `bit ${tones[i % tones.length]}${i % 3 ? "" : " tall"}`;
    bit.style.left = `${origin.left + origin.width / 2}px`;
    bit.style.top = `${origin.top + origin.height / 2}px`;
    layer.append(bit);
    const angle = Math.random() * Math.PI * 2;
    const reach = 80 + Math.random() * 240;
    const dx = Math.cos(angle) * reach;
    const dy = Math.sin(angle) * reach * 0.75 - 70;
    const spin = (Math.random() - 0.5) * 720;
    bit.animate(
      [
        { transform: "translate(-50%, -50%) rotate(0deg) scale(0.4)", opacity: 1 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) rotate(${spin * 0.7}deg) scale(1)`, opacity: 1, offset: 0.55 },
        { transform: `translate(calc(-50% + ${dx * 1.15}px), calc(-50% + ${dy + 160}px)) rotate(${spin}deg) scale(0.9)`, opacity: 0 },
      ],
      { duration: 1200 + Math.random() * 700, delay: 230, easing: "cubic-bezier(.12,.72,.3,1)", fill: "both" },
    );
  }
  setTimeout(() => layer.remove(), 2600);
};

// A practice timer against the task sheet's target time. It keeps running across pages and
// reloads (one at a time), and stops when the task is recorded as passed.
const taskTitle = (id) => (id.startsWith("mock-") ? `Mock exam ${id.slice(5).toUpperCase()}` : `Drill ${id}`);
const readTimer = () => {
  try {
    const t = JSON.parse(storage.get(TIMER_KEY));
    if (/^(\d\d|mock-[a-z0-9]+)$/.test(t?.id) && Number.isFinite(t.start) && t.minutes > 0 && t.minutes <= 600) return t;
  } catch {}
  return null;
};
const clock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return h ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
};
const paintTimerButtons = () => {
  const t = readTimer();
  for (const b of all("[data-timer]")) {
    const running = t?.id === b.dataset.timer;
    b.textContent = running ? "Stop the timer" : `Start a ${b.dataset.minutes}-minute timer`;
    b.setAttribute("aria-pressed", String(running));
  }
};

const timerPill = () => {
  if (pill) return pill;
  pill = document.createElement("aside");
  pill.className = "timer-pill";
  pill.setAttribute("aria-label", "Practice timer");
  pill.innerHTML =
    '<span class="t-task"></span><span class="t-time" role="timer"><span class="t-elapsed"></span><span class="t-target"></span></span><button type="button" class="quiet t-stop">Stop</button><span class="t-bar" aria-hidden="true"><span class="t-fill"></span></span>';
  pill.querySelector(".t-stop").addEventListener("click", () => {
    storage.remove(TIMER_KEY);
    showTimer();
  });
  document.body.append(pill);
  return pill;
};
const showTimer = () => {
  clearInterval(ticker);
  paintTimerButtons();
  const t = readTimer();
  if (!t) {
    pill?.remove();
    pill = null;
    return;
  }
  const el = timerPill();
  el.className = "timer-pill";
  // Link back to the task, using only links the server rendered (as the resume card does).
  const link = document.querySelector(`#results a[data-task="${t.id}"]`);
  const task = el.querySelector(".t-task");
  task.replaceChildren();
  if (link && link.pathname !== location.pathname) {
    const a = document.createElement("a");
    a.href = link.href;
    a.textContent = taskTitle(t.id);
    task.append(a);
  } else task.textContent = taskTitle(t.id);
  el.querySelector(".t-stop").textContent = "Stop";
  const target = t.minutes * 60_000;
  el.querySelector(".t-target").textContent = ` / ${clock(target)}`;
  const tick = () => {
    const elapsed = Date.now() - t.start;
    el.querySelector(".t-elapsed").textContent = clock(elapsed);
    el.querySelector(".t-fill").style.width = `${Math.min(100, (elapsed / target) * 100)}%`;
    el.classList.toggle("over", elapsed > target);
  };
  tick();
  ticker = setInterval(tick, 1000);
};
// On a recorded pass of the timed task: stop, show the time, and return it for the verdict.
const finishTimer = (id) => {
  const t = readTimer();
  if (t?.id !== id) return "";
  const elapsed = Date.now() - t.start;
  storage.remove(TIMER_KEY);
  showTimer();
  const el = timerPill();
  el.classList.add("done");
  el.querySelector(".t-task").textContent = `${taskTitle(id)} passed in`;
  el.querySelector(".t-elapsed").textContent = clock(elapsed);
  el.querySelector(".t-target").textContent = "";
  el.querySelector(".t-fill").style.width = "100%";
  el.querySelector(".t-stop").textContent = "Close";
  setTimeout(() => {
    if (pill === el && el.classList.contains("done")) showTimer();
  }, 12000);
  const minutes = Math.floor(elapsed / 60000),
    seconds = Math.floor(elapsed / 1000) % 60;
  return `Time: ${minutes} min ${seconds} s, ${elapsed <= t.minutes * 60000 ? "inside" : "over"} the ${t.minutes}-minute target.`;
};
const timer = () => {
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-timer]");
    if (!b) return;
    const fresh = !pill;
    if (readTimer()?.id === b.dataset.timer) storage.remove(TIMER_KEY);
    else storage.set(TIMER_KEY, JSON.stringify({ id: b.dataset.timer, minutes: Number(b.dataset.minutes), start: Date.now() }));
    showTimer();
    // A timer just started rises into its corner; one restored on a new page is simply there.
    if (fresh && pill && motion())
      pill.animate([{ opacity: 0, transform: "translateY(0.75rem)" }, { opacity: 1, transform: "none" }], {
        duration: 220,
        easing: "cubic-bezier(0.2, 0.8, 0.3, 1)",
      });
  });
  // Another tab started or stopped a timer.
  addEventListener("storage", (e) => e.key === TIMER_KEY && showTimer());
  showTimer();
};

// Extras: material beyond the exam objectives. Off by default; the server renders the page in
// the saved state (a cookie), so nothing flashes, and the CSS animates each change.
const extrasOn = () => document.documentElement.classList.contains("extras");
const collapsed = (el) => {
  const extra = el.closest(".extra");
  return Boolean(extra) && !extrasOn() && !extra.classList.contains("open");
};
const extras = () => {
  const paint = () => {
    for (const b of all('[role="switch"][data-extras]')) b.setAttribute("aria-checked", String(extrasOn()));
  };
  document.addEventListener("click", (e) => {
    if (!e.target.closest("[data-extras]")) return;
    const on = !extrasOn();
    document.documentElement.classList.toggle("extras", on);
    document.cookie = `${document.body.dataset.ns || "course"}_extras=${on ? 1 : 0}; Path=/; SameSite=Strict; Max-Age=31536000`;
    if (!on) for (const x of all(".extra.open")) x.classList.remove("open");
    paint();
  });
  // A link to a section beyond the exam opens that one section, even with extras off.
  const reveal = () => {
    const id = decodeURIComponent(location.hash.slice(1));
    const target = id && document.getElementById(id);
    if (!target || !collapsed(target)) return;
    target.closest(".extra").classList.add("open");
    setTimeout(() => target.scrollIntoView({ behavior: motion() ? "smooth" : "auto" }), 450);
  };
  addEventListener("hashchange", reveal);
  reveal();
  // From now on, extras that appear animate in (see @starting-style in the CSS).
  requestAnimationFrame(() => document.documentElement.classList.add("ready"));
};

// A link to a section of this page glides there (CSS: html.glide). Only links followed here:
// opening a page at a #section jumps straight to it rather than scrolling down from the top.
const glide = () => {
  document.addEventListener("click", (e) => {
    const a = e.target.closest?.("a[href*='#']");
    if (a && a.origin === location.origin && a.pathname === location.pathname)
      document.documentElement.classList.add("glide");
  });
};

const environment = () => {
  const control = document.querySelector("[data-env-control]");
  const choice = document.querySelector("[data-env-choice]");
  if (!control || !choice) return;
  const status = control.querySelector("[data-env-status]");
  const key = `${NS}.environment`;
  const valid = new Set(["mac", "windows", "linux", "all"]);
  const paint = (value) => {
    choice.value = value;
    for (const item of all("[data-env]")) item.hidden = value !== "all" && item.dataset.env !== value;
    for (const link of all(".toc a[href^='#']")) {
      const target = byId(decodeURIComponent(link.hash.slice(1)));
      const group = target?.closest("[data-env]");
      if (group) link.closest("li").hidden = group.hidden;
    }
  };
  const saved = storage.get(key);
  const detected = document.body.dataset.envDefault;
  paint(valid.has(saved) ? saved : valid.has(detected) ? detected : "all");
  control.hidden = false;
  const remember = (value) => {
    status.textContent = storage.set(key, value) ? "" : "Selection is not saved in this browser.";
  };
  choice.addEventListener("change", () => {
    paint(choice.value);
    remember(choice.value);
  });
  const reveal = () => {
    const target = byId(decodeURIComponent(location.hash.slice(1)));
    const group = target?.closest("[data-env]");
    if (group?.hidden) {
      paint(group.dataset.env);
      remember(group.dataset.env);
      target.scrollIntoView();
    }
  };
  addEventListener("hashchange", reveal);
  reveal();
};

const welcomeLink = () => {
  const link = document.querySelector("[data-welcome-continue]");
  if (link && location.pathname.startsWith("/read/") && location.hash) link.hash = location.hash;
};

// Display settings: theme and text size. Kept as cookies on this host, so every course served from
// it shares them; theme.js applies them before the first paint.
const display = () => {
  const root = document.documentElement;
  const keep = (name, value) =>
    (document.cookie = `cf_${name}=${value}; Path=/; SameSite=Strict; Max-Age=${value ? 31536000 : 0}`);
  for (const [name, standard] of [["theme", "auto"], ["text", "medium"]]) {
    const group = document.querySelector(`[data-choice="${name}"]`);
    if (!group) continue;
    group.hidden = false;
    const current = root.dataset[name] ?? standard;
    for (const input of all("input", group)) input.checked = input.value === current;
    group.addEventListener("change", (e) => {
      const { value } = e.target;
      if (value === standard) delete root.dataset[name];
      else root.dataset[name] = value;
      keep(name, value === standard ? "" : value);
    });
  }
};

// Single keys, when nothing is being typed and no dialog is open: n and p turn the page, m folds
// the side menu, ? lists the shortcuts.
const shortcuts = () => {
  const dialog = byId("keys");
  if (!dialog) return;
  const open = () => !dialog.open && dialog.showModal();
  for (const button of all("[data-keys]")) {
    button.hidden = false;
    button.addEventListener("click", open);
  }
  dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => e.target === dialog && dialog.close());
  document.addEventListener("keydown", (e) => {
    if (typing(e) || e.ctrlKey || e.metaKey || e.altKey || document.querySelector("dialog[open]")) return;
    if (e.key === "?") {
      e.preventDefault();
      open();
    } else if (e.key === "n" || e.key === "p") {
      const link = document.querySelector(`a[rel="${e.key === "n" ? "next" : "prev"}"]`);
      if (link) location.href = link.href;
    } else if (e.key === "m") document.querySelector("[data-rail-toggle]:not([hidden])")?.click();
  });
};

// Start last, once every declaration above is initialized.
display();
shortcuts();
lastPage();
readMarks();
finder();
codeTools();
rail();
environment();
welcomeLink();
contents();
runs();
timer();
extras();
examDay();

// The exam countdown in the header, from the same date the dashboard keeps, so it shows on every page.
const headerExam = () => {
  const el = document.querySelector("[data-header-exam]");
  if (!el) return;
  const [y, m, d] = (storage.get(`${NS}.exam`) ?? "").split("-").map(Number);
  if (!d) return;
  const now = new Date();
  const days = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
  if (days < 0) return;
  el.textContent = days === 0 ? "Exam day" : days === 1 ? "Exam tomorrow" : `${days} days to exam`;
  el.hidden = false;
};
headerExam();

// The lesson's side menu can slide away, and the reading column takes the full width. The choice is kept in this browser.
const railToggle = () => {
  const page = document.querySelector(".page.with-rail");
  const button = document.querySelector("[data-rail-toggle]");
  if (!page || !button) return;
  button.hidden = false;
  const show = (open) => {
    page.classList.toggle("rail-off", !open);
    button.setAttribute("aria-pressed", String(open));
  };
  let open = storage.get(`${NS}.rail`) !== "off";
  show(open);
  button.addEventListener("click", () => {
    open = !open;
    storage.set(`${NS}.rail`, open ? "on" : "off");
    show(open);
  });
};
railToggle();
glide();
