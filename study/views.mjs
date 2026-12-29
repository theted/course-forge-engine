import { commandIndexPath, headingId } from "./commands.mjs";
import { practiceHref } from "./public/practice.mjs";

export const escape = (text) => {
  return String(text).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
};

const read = (path) =>
  "/read/" + path.split("/").map(encodeURIComponent).join("/");
const anchor = (path, title, section = "") =>
  `<a href="${escape(read(path) + (section ? "#" + encodeURIComponent(section) : ""))}">${escape(title)}</a>`;
const shortTitle = (title) => title.replace(/^(?:Drill )?\d\d:\s*/i, "");
const isMock = (id) => id.startsWith("mock-");
const cli = (args) => `bin/course ${args}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
// JSON in an attribute, for a script to read back with JSON.parse(el.dataset.x).
const attrJson = (data) => escape(JSON.stringify(data));

// Status vocabulary shared with drills/progress.sh: pass [x], partial [~], nothing recorded [ ].
const CHECK =
  '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3.6 8.6 6.7 11.6 12.6 4.6" pathLength="1"/></svg>';
const mark = (cls, attrs = "") =>
  `<span class="mark ${cls}" aria-hidden="true"${attrs}>${CHECK}</span>`;
const WORDS = {
  pass: "Passed",
  partial: "Partial pass",
  none: "Not passed yet",
  unknown: "Status unknown",
};
const longDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const date = (iso) =>
  `<time datetime="${escape(iso)}">${escape(longDate.format(new Date(iso + "T00:00:00Z")))}</time>`;

const state = (view, id) => {
  if (!view?.snap) return "unknown";
  return view.snap.records[id]?.status ?? "none";
};
// The next core task is always one with no record at all (see progressSnapshot).
const upNext = (view, id) => view?.snap?.next === id;
const shortId = (id) => (isMock(id) ? "M" + id.slice(5, 7).toUpperCase() : id);
const taskName = (course, id) =>
  isMock(id) ? course.drill(id).title : shortTitle(course.drill(id).title);
const taskLabel = (course, id) =>
  isMock(id) ? taskName(course, id) : `Drill ${id}: ${taskName(course, id)}`;
const taskHref = (course, id) => {
  const p = course.drill(id);
  return read(p.path) + (p.fragment || "");
};
// A module marked `extra: true` in course.yaml goes beyond the exam: shown only with extras on.
const isExtraModule = (m) => m?.extra === true;
const moduleTasks = (m) => [
  ...m.core.map((id) => ({ id, twin: false })),
  ...m.twins.map((id) => ({ id, twin: true })),
];

// What the learner types to grade a task, as a phrase that completes "When you're done, …".
const checkPhrase = (course, id) => {
  if (isMock(id) && course.mock(id)?.kind === "questions")
    return `take it in the study app, or with <code>${escape(cli(`mock ${id}`))}</code>`;
  return `run <code>${escape(cli(`check ${id}`))}</code>`;
};

// One small line drawing per module (course.yaml: icon), on a 32-unit grid with the marks' stroke.
const ART = {
  // Layers stacking into an image.
  layers: '<path d="M16 5 28 11 16 17 4 11Z"/><path d="M4 16l12 6 12-6"/><path d="M4 21l12 6 12-6"/>',
  // A container with a running process.
  container: '<rect x="4" y="8" width="24" height="17" rx="2"/><path d="M9 8v17M23 8v17"/><path d="m14 13 5 3.5-5 3.5Z"/>',
  // A volume behind a shield.
  shield: '<ellipse cx="12" cy="8" rx="7" ry="3"/><path d="M5 8v13c0 1.7 3.1 3 7 3"/><path d="M5 14.5c0 1.7 3.1 3 7 3"/><path d="M22 13l6 2.2v4.6c0 3.6-2.6 6-6 7.2-3.4-1.2-6-3.6-6-7.2v-4.6Z"/>',
  // A tag.
  tag: '<path d="M4 6v9l13 13 11-11L15 4H6a2 2 0 0 0-2 2Z"/><circle cx="10" cy="10" r="2"/>',
  // Three boxes on one network.
  network: '<rect x="3" y="4" width="10" height="8" rx="1.5"/><rect x="19" y="4" width="10" height="8" rx="1.5"/><rect x="11" y="20" width="10" height="8" rx="1.5"/><path d="M8 12v4h16v-4M16 16v4"/>',
  // Power and restart.
  power: '<path d="M16 4v10"/><path d="M9.5 8.5a10 10 0 1 0 13 0"/>',
  // A magnifier on a log line.
  magnifier: '<path d="M4 7h12M4 12h8M4 17h6"/><circle cx="20" cy="18" r="6"/><path d="m24.5 22.5 4 4"/>',
  // A stopwatch.
  stopwatch: '<circle cx="16" cy="18" r="10"/><path d="M16 18v-5M13 4h6M16 4v4M25 9l2-2"/>',
  // Workloads in the cloud.
  cloud: '<path d="M9 24a6 6 0 0 1-.6-12A8 8 0 0 1 24 10.5 6.8 6.8 0 0 1 23 24Z"/><path d="M12 24v4M16 24v4M20 24v4"/>',
};
Object.assign(ART, {
  // A plug: tools and integrations.
  plug: '<path d="M11 4v7M21 4v7"/><path d="M7 11h18v5a9 9 0 0 1-18 0Z"/><path d="M16 25v4"/>',
  // Two speech bubbles: prompts and conversations.
  chat: '<path d="M4 6h16v11H10l-4 4v-4H4Z"/><path d="M24 11h4v11h-2v4l-4-4h-8v-2"/>',
  // A branching flow: orchestration.
  flow: '<rect x="12" y="3" width="8" height="6" rx="1.5"/><rect x="3" y="23" width="8" height="6" rx="1.5"/><rect x="21" y="23" width="8" height="6" rx="1.5"/><path d="M16 9v6M7 23v-4h18v4"/>',
  // A gear: configuration.
  gear: '<circle cx="16" cy="16" r="4.5"/><path d="M16 3v4M16 25v4M3 16h4M25 16h4M6.8 6.8l2.8 2.8M22.4 22.4l2.8 2.8M6.8 25.2l2.8-2.8M22.4 9.6l2.8-2.8"/>',
  // A stack of pages: context and memory.
  pages: '<rect x="9" y="4" width="16" height="20" rx="2"/><path d="M6 8v18a2 2 0 0 0 2 2h14"/><path d="M13 10h8M13 14h8M13 18h5"/>',
  // An open book: reading and concepts.
  book: '<path d="M16 8c-3-2.5-7-3-12-2v19c5-1 9-.5 12 2 3-2.5 7-3 12-2V6c-5-1-9-.5-12 2Z"/><path d="M16 8v19"/>',
});
const art = (m) =>
  ART[m.icon] ? `<svg class="mod-art" viewBox="0 0 32 32" aria-hidden="true" focusable="false">${ART[m.icon]}</svg>` : "";

// The share of core tasks passed, as a ring: solid for passes, hatched for partial passes.
const ring = (view) => {
  const { done, total, records } = view.snap;
  const partial = Object.entries(records).filter(([id, r]) => r.status === "partial" && view.core.has(id)).length;
  const pct = (n) => Math.round((n / total) * 1000) / 10;
  const shown = Math.round((done / total) * 100);
  const arc = (cls, len, from) =>
    len ? `<circle class="${cls}" cx="60" cy="60" r="50" pathLength="100" stroke-dasharray="${len} 100" stroke-dashoffset="${-from}" transform="rotate(-90 60 60)"/>` : "";
  const label = `${shown}% of the core course passed${partial ? `, plus ${plural(partial, "partial pass")}` : ""}`;
  return `<figure class="ring" role="img" aria-label="${label}"><svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
    <defs><pattern id="ring-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="hatch-bg" width="6" height="6"/><rect class="hatch-fg" width="3" height="6"/></pattern></defs>
    <circle class="ring-track" cx="60" cy="60" r="50"/>${arc("ring-partial", pct(partial), pct(done))}${arc("ring-pass", pct(done), 0)}</svg>
    <span class="ring-figure" aria-hidden="true"><span class="ring-num">${shown}<span class="ring-pct">%</span></span></span></figure>`;
};

// A twin repeats a drill on a new case; a mock listed among the twins is one more exam to sit.
const optional = (id) => (isMock(id) ? "optional" : "optional twin");

const taskItem = (course, view, { id, twin }, { here = false, compact = false } = {}) => {
  const st = state(view, id);
  const next = upNext(view, id);
  const rec = view?.snap?.records[id];
  const words = `${WORDS[st]}${next ? ", up next" : ""}${twin ? `, ${optional(id)}` : ""}`;
  const when =
    st === "pass" || st === "partial"
      ? `${st === "pass" ? "Passed" : "Partial"} ${date(rec.date)}`
      : next
        ? "Up next"
        : "";
  return `<li class="task ${st}${next ? " is-next" : ""}${twin ? " twin" : ""}" data-task="${escape(id)}">${mark(st + (next ? " next" : ""))}<a href="${escape(taskHref(course, id))}"${here ? ' aria-current="page"' : ""}><span class="id">${escape(shortId(id))}</span> ${escape(taskName(course, id))}${twin ? '<span class="opt" aria-hidden="true">optional</span>' : ""}${compact ? `<span class="vh">: ${words}</span>` : twin ? '<span class="vh">, optional twin</span>' : ""}</a>${!compact ? `<span class="when">${when}</span>` : ""}</li>`;
};

// `asked`: how many practice questions the lesson has. The course map then offers a session of them,
// and study.js draws how many of them you know.
const lessonItem = (page, { here = false, asked = 0 } = {}) => {
  const know = asked
    ? `<a class="know" href="${escape(practiceHref({ scope: `lesson:${page.path}`, go: true }))}" data-know-lesson="${escape(page.path)}"><span class="know-text">${plural(asked, "question")}</span><span class="vh">: practise this lesson</span></a>`
    : "";
  return `<li class="lesson">${mark("round", ` data-lesson="${escape(page.path)}"`)}<a href="${escape(read(page.path))}"${here ? ' aria-current="page"' : ""}>${escape(page.title)}<span class="vh" data-read-label="${escape(page.path)}"></span></a>${know}</li>`;
};

// The course as a row of slots, one per task, grouped by module: the signature of the guide.
const strip = (course, view) => {
  const groups = course.modules
    .filter((m) => m.core.length)
    .map((m) => {
      const tasks = moduleTasks(m);
      const cells = tasks
        .map(({ id, twin }) => {
          const st = state(view, id);
          const words = `${WORDS[st]}${upNext(view, id) ? ", up next" : ""}${twin ? `, ${optional(id)}` : ""}`;
          return `<li class="cell ${st}${twin ? " twin" : ""}${upNext(view, id) ? " next" : ""}" data-task="${escape(id)}"><a href="${escape(taskHref(course, id))}"><span class="cell-id" aria-hidden="true">${escape(shortId(id))}</span><span class="vh">${escape(taskLabel(course, id))}: ${words}</span></a></li>`;
        })
        .join("");
      return `<li class="group span-${tasks.length}"><ol class="cells">${cells}</ol><a class="group-label" href="#module-${escape(m.id)}"><span class="group-num">${escape(m.id)}</span> <span class="group-title">${escape(m.title)}</span></a></li>`;
    })
    .join("");
  return `<ol class="strip" aria-label="Drills and mock exams in syllabus order">${groups}</ol>`;
};

// The same row in miniature, for the header of every page. One link: the cells are a picture.
export const ministrip = (course, view, here) => {
  if (!view?.snap) return "";
  const groups = course.modules
    .filter((m) => m.core.length)
    .map(
      (m) =>
        `<span class="mgroup">${moduleTasks(m)
          .map(
            ({ id, twin }) =>
              `<span class="mcell ${state(view, id)}${twin ? " twin" : ""}${upNext(view, id) ? " next" : ""}${here === id ? " here" : ""}" data-task="${escape(id)}"></span>`,
          )
          .join("")}</span>`,
    )
    .join("");
  const { done, total } = view.snap;
  return `<a class="ministrip" href="/#progress"><span class="mcells" aria-hidden="true">${groups}</span><span class="mcount"><span aria-hidden="true">${done} <span class="mof">of</span> ${total}</span><span class="vh">Course progress: ${done} of ${total} core drills and mock exams passed</span></span><span class="mexam" data-header-exam hidden></span></a>`;
};

const commandRows = (course) => {
  return course.commands
    .map((e, i) => {
      const man = e.man.length ? `man ${e.man.join(", ")}` : e.help;
      const hook = e.remember ? `<span class="cmd-hook">${escape(e.remember)}</span>` : "";
      const trap = e.gotcha ? `<span class="cmd-trap"><b>Trap:</b> ${escape(e.gotcha)}</span>` : "";
      return `<li class="cmd${e.scope === "extra" ? " extra" : ""}" data-i="${i}"><a role="option" href="/read/${commandIndexPath}#${encodeURIComponent(e.anchor)}"><span class="f-title">${escape(e.title)}</span><code class="cmd-line">${escape(e.show)}</code><span class="cmd-man">${escape(man)}</span>${hook}${trap}</a></li>`;
    })
    .join("");
};

// The module a lesson or task belongs to, for the words beside a Find result.
const moduleOf = (course, path) => {
  const lesson = /^docs\/(\d\d)-[^/]+\.md$/.exec(path)?.[1];
  const task = taskOf(course, path);
  return course.modules.find((m) => (task ? [...m.core, ...m.twins].includes(task) : m.docs.includes(lesson)));
};

// Sessions Find can start: what is due, then each module, lesson, task statement and domain that has
// practice questions, and the mock exams. Only the first shows until you type for the others.
const practiceRows = (course) => {
  const asked = course.asked;
  if (!asked?.total) return "";
  const row = (href, label, count, words) =>
    `<li class="more" data-words="${escape(`practise practice questions quiz ${words}`)}"><a role="option" href="${escape(href)}"><span class="mark blank" aria-hidden="true"></span><span class="f-title">${label}</span><span class="f-path">${count}</span></a></li>`;
  const session = (scope, label, n, words = "") => row(practiceHref({ scope, go: true }), label, plural(n, "question"), words);
  const lessonRows = course.modules.flatMap((m) =>
    m.docs
      .map((d) => course.lessons.get(d))
      .filter((page) => asked.lessons.has(page.path))
      .map((page) => session(`lesson:${page.path}`, `Practise lesson ${escape(page.title)}`, asked.lessons.get(page.path), `module ${m.id}`)),
  );
  return [
    row(practiceHref({ kind: "missed", go: true }), "Practise what you missed or guessed", "Spaced review", "missed wrong guessed mistakes weak"),
    ...course.modules.filter((m) => asked.modules.has(String(m.id))).map((m) => session(`module:${m.id}`, `Practise module ${escape(m.id)}: ${escape(m.title)}`, asked.modules.get(String(m.id)))),
    ...lessonRows,
    ...[...(course.tasks?.values() ?? [])].filter((t) => asked.tasks.has(t.id)).map((t) => session(`task:${t.id}`, `Practise task ${escape(t.id)}: ${escape(t.text)}`, asked.tasks.get(t.id), "statement objective")),
    ...course.domains.filter((d) => asked.domains.has(d.id)).map((d) => session(`domain:${d.id}`, `Practise domain: ${escape(d.name)}`, asked.domains.get(d.id))),
    ...course.questionMocks.map((m) => row(`/mock/${m.id}`, `Take ${escape(lowerFirst(m.title))}`, "Mock exam", "mock exam timed test")),
  ].join("");
};

const finder = (course, view) => {
  const items = course.pages
    // A solution or start file written in Markdown is a page, but Find offers only lessons and drills.
    .filter((p) => p.path.endsWith(".md") && !p.listing && p.path !== commandIndexPath)
    .map((p) => {
      const drill = taskOf(course, p.path);
      const lesson = /^docs\/\d\d-[^/]+\.md$/.test(p.path);
      const mod = moduleOf(course, p.path);
      const glyph = drill
        ? mark(state(view, drill) + (upNext(view, drill) ? " next" : ""))
        : lesson
          ? mark("round", ` data-lesson="${escape(p.path)}"`)
          : '<span class="mark blank" aria-hidden="true"></span>';
      const status = drill ? `<span class="vh">, ${WORDS[state(view, drill)]}</span>` : "";
      const extra = lesson && isExtraModule(mod);
      // What the page is, in the learner's words; its file name still matches when typed.
      const kind = drill ? (isMock(drill) ? "Mock exam" : "Drill") : lesson && mod ? "Lesson" : "Page";
      const where = mod && kind !== "Page" ? `${kind}, module ${escape(mod.id)}` : kind;
      return `<li${extra ? ' class="extra"' : ""} data-words="${escape(p.path)}"><a role="option" href="${escape(read(p.path))}"${drill ? ` data-task="${drill}"` : ""}>${glyph}<span class="f-title">${escape(p.title)}${status}</span><span class="f-path">${where}</span></a></li>`;
    })
    .join("");
  // Places and settings, ahead of the pages. A setting shows once you type for it.
  const next = view?.snap?.next;
  const go = (href, label, words = "") => `<li data-words="${escape(words)}"><a role="option" href="${escape(href)}"><span class="mark blank" aria-hidden="true"></span><span class="f-title">${label}</span></a></li>`;
  const act = (what, label, words) => `<li class="setting more" data-words="${escape(words)}"><button type="button" role="option" data-do="${what}"><span class="mark blank" aria-hidden="true"></span><span class="f-title">${label}</span><span class="f-path">Setting</span></button></li>`;
  const actions = [
    next ? go(taskHref(course, next), `Continue with ${escape(isMock(next) ? lowerFirst(taskName(course, next)) : `drill ${next}: ${taskName(course, next)}`)}`, "next up resume") : "",
    // The review is a place to go every day, so it is offered before anything is typed.
    course.asked?.total ? go(practiceHref({ kind: "due", go: true }), "Review what is due", "practise practice questions quiz spaced review today revise repeat") : "",
    go("/", "Course map", "home dashboard progress modules today plan"),
    course.practice ? go("/practice", "Practice questions", "practise quiz review mock exam readiness") : "",
    ...course.navLinks.map(({ path, label, section }) => go(read(path) + (section ? "#" + encodeURIComponent(section) : ""), escape(label))),
    act("theme:light", "Theme: light", "display colour color paper day"),
    act("theme:dark", "Theme: dark", "display colour color board night"),
    act("theme:auto", "Theme: follow the system", "display colour color auto"),
    act("text:small", "Text size: small", "display font type"),
    act("text:medium", "Text size: medium", "display font type"),
    act("text:large", "Text size: large", "display font type bigger"),
    act("extras", "Show or hide material beyond the exam", "extras optional setting"),
    act("keys", "Keyboard shortcuts", "keys help"),
  ].join("");
  const group = (id, title, list, rows) => (rows ? `<section class="find-group" role="group" aria-labelledby="${id}"><h3 id="${id}">${title}</h3><ul id="${list}" class="results" role="presentation">${rows}</ul></section>` : "");
  const commands = course.commandRecords?.length ? group("find-commands", "Commands", "commands", commandRows(course)) : "";
  const hint = course.app.findHint ?? (course.asked?.total ? "A word, a drill number such as 03, or “practise”" : "Try a word, or a drill number such as 03");
  return `<dialog id="finder" class="finder" aria-labelledby="find-label">
  <div class="finder-bar">${icon("search")}<label id="find-label" for="find" class="vh">Find a command, lesson, drill or practice session</label>
  <input id="find" type="search" role="combobox" aria-expanded="true" aria-controls="finder-results" aria-autocomplete="list" placeholder="${escape(hint)}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" aria-describedby="find-help">
  <button type="button" class="quiet" data-close>Close</button></div>
  <div id="finder-results" class="finder-results" role="listbox" aria-label="Matches">
    ${group("find-go", "Go to", "actions", actions)}
    ${commands}${group("find-lessons", "Lessons and drills", "results", items)}<section class="find-group" role="group" aria-labelledby="find-inside" hidden><h3 id="find-inside">In the lessons</h3><ul id="inside" class="results" role="presentation"></ul></section>${group("find-practise", "Practise", "sessions", practiceRows(course))}</div>
  <p id="empty" class="finder-empty" hidden>No match. Try another word, or a drill number such as 03.</p>
  <p id="find-help" class="finder-help"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span><span class="finder-tip">Words in any order; a typo or two is fine.</span></p>
  <script type="application/json" id="command-data">${JSON.stringify(course.commandRecords ?? []).replace(/</g, "\\u003c")}</script>
</dialog>`;
};

// Line icons on a 20-unit grid, drawn with the same round stroke as the status marks.
const ICONS = {
  search: '<circle cx="8.6" cy="8.6" r="5.4"/><path d="m12.7 12.7 4.3 4.3"/>',
  view: '<path d="M3 6h7M14.5 6H17M3 14h2.5M10 14h7"/><circle cx="12.2" cy="6" r="2.2"/><circle cx="7.8" cy="14" r="2.2"/>',
  menu: '<rect x="2.5" y="3.5" width="15" height="13" rx="2.2"/><path d="M7.5 3.5v13"/>',
  // The course line: slots in a row, the first one passed.
  course: '<rect x="2.5" y="4" width="4.2" height="12" rx="1.2"/><rect x="7.9" y="4" width="4.2" height="12" rx="1.2"/><rect x="13.3" y="4" width="4.2" height="12" rx="1.2"/><path d="m3.7 10.2 1 1 1.3-1.8"/>',
  // A question card, answered, with the next one behind it.
  practise: '<rect x="2.5" y="5.5" width="11.5" height="11.5" rx="2.2"/><path d="m5.6 11.4 2.1 2.1 3.4-4.3"/><path d="M6.5 3h8.8a2.2 2.2 0 0 1 2.2 2.2v8.3"/>',
  contents: '<path d="M7.5 5h9.5M7.5 10h9.5M7.5 15h6.5"/><path d="M3.3 5h.4M3.3 10h.4M3.3 15h.4"/>',
};
const icon = (name) => `<svg class="icon" viewBox="0 0 20 20" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;
const choice = (name, legend, options, checked) =>
  `<fieldset class="seg" data-choice="${name}" hidden><legend>${legend}</legend><div class="seg-row">${options
    .map(([value, label]) => `<label><input type="radio" name="${name}" value="${value}"${value === checked ? " checked" : ""}><span>${label}</span></label>`)
    .join("")}</div></fieldset>`;

// Display settings, behind one button: theme, text size, extras and (where a course has one) the environment.
const viewPanel = (course, extras) => {
  const toggle = `<button type="button" class="extras-toggle" role="switch" aria-checked="${extras}" data-extras title="Show material beyond the exam objectives"><span class="switch" aria-hidden="true"></span><span class="switch-text">Extras <span class="switch-note">Material beyond the exam</span></span></button>`;
  const env = course?.app.osSwitch
    ? `<label class="env-control" data-env-control hidden>Environment <select data-env-choice aria-label="Instructions for environment"><option value="mac">Mac</option><option value="windows">Windows / WSL</option><option value="linux">Linux</option><option value="all">All</option></select><span data-env-status role="status"></span></label>`
    : "";
  return `<div class="view-panel" id="view" popover aria-label="Display settings">
  ${choice("theme", "Theme", [["auto", "Auto"], ["light", "Light"], ["dark", "Dark"]], "auto")}
  ${choice("text", "Text size", [["small", "Small"], ["medium", "Medium"], ["large", "Large"]], "medium")}
  ${toggle}${env}</div>`;
};

const KEYS = [
  ["/", "Find a lesson, drill or command"],
  ["n", "Next lesson, task or mock exam question"],
  ["p", "The one before"],
  ["m", "Show or hide the side menu"],
  ["A–E", "Choose an answer (1–5 also work)"],
  ["G", "Check it as a guess: right or not, it comes back tomorrow"],
  ["Shift+A", "Rule an answer out, or bring it back (any letter)"],
  ["Enter", "Check the answer, then go on"],
  ["F", "Flag a mock exam question"],
  ["?", "Show this list"],
];
const keysDialog = `<dialog id="keys" class="keys" aria-labelledby="keys-title"><div class="keys-head"><h2 id="keys-title">Keyboard shortcuts</h2><button type="button" class="quiet" data-close>Close</button></div>
  <dl>${KEYS.map(([k, what]) => `<div><dt><kbd>${k}</kbd></dt><dd>${what}</dd></div>`).join("")}</dl></dialog>`;

export const layout = (
  title,
  body,
  { csrf = "", source = "", page = "", course = null, view = null, here = null, home = false, extras = false, environment = "all", scripts = [] } = {},
) => {
  const onPractice = page === "practice" || page.startsWith("mock/");
  const nav = (href, label, current) => `<a href="${escape(href)}"${current ? ' aria-current="page"' : ""}>${escape(label)}</a>`;
  // The course's own pages in the header (course.yaml). A phone has them in the footer instead.
  const pages = course ? course.navLinks.map(({ path, label, section }) => nav(read(path) + (section ? "#" + encodeURIComponent(section) : ""), label, path === page)).join("") : "";
  const links = course ? nav("/", "Course", home && title !== "Start here") + (course.practice ? nav("/practice", "Practice", onPractice) : "") + pages : "";
  const code = course?.exam.code ?? "Course";
  // On a phone the places you go most sit under the thumb: the course, practice, Find, and this
  // page's contents. The bar steps aside while you read down a page (study.js).
  const dockLink = (href, name, label, current) => `<a href="${href}"${current ? ' aria-current="page"' : ""}>${icon(name)}<span>${label}</span></a>`;
  const dock = course
    ? `<nav class="dock" aria-label="Quick links" data-dock>${dockLink("/", "course", "Course", home && title !== "Start here")}${course.practice ? dockLink("/practice", "practise", "Practise", onPractice) : ""}<button type="button" data-find hidden aria-haspopup="dialog" aria-controls="finder">${icon("search")}<span>Find</span></button><button type="button" data-contents hidden aria-expanded="false" aria-controls="side-menu">${icon("contents")}<span>Contents</span></button></nav>`
    : "";
  const chrome = course
    ? `<nav class="primary" aria-label="Course pages">${links}</nav>${home ? "" : ministrip(course, view, here)}<div class="tools"><button type="button" class="find-open" data-find hidden aria-haspopup="dialog" aria-controls="finder">${icon("search")}<span class="find-word">Find</span><kbd>/</kbd></button><button type="button" class="icon-btn rail-toggle" data-rail-toggle hidden aria-pressed="true" aria-controls="side-menu" aria-label="Side menu" title="Show or hide the side menu (m)">${icon("menu")}</button><button type="button" class="icon-btn view-open" popovertarget="view" aria-label="Display settings" title="Display settings">${icon("view")}</button></div>`
    : "";
  return `<!doctype html><html lang="en"${extras ? ' class="extras"' : ""}><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="study-csrf" content="${escape(csrf)}">
<meta name="color-scheme" content="light dark">
<title>${escape(title)} · ${escape(code)} study guide</title>
<link rel="icon" href="/assets/icon.svg" type="image/svg+xml">
<script src="/assets/theme.js"></script>
<link rel="preload" href="/assets/fonts/next.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/assets/fonts/display.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/study.css"><link rel="stylesheet" href="/assets/practice.css">
<script type="module" src="/assets/study.js"></script>${scripts.map((s) => `<script type="module" src="${escape(s)}"></script>`).join("")}</head><body data-page="${escape(page)}" data-ns="${escape(course?.slug ?? "course")}" data-env-default="${escape(environment)}"${home ? ' class="home"' : ""}>
<a class="skip" href="#content">Skip to content</a>
<header class="site"><div class="bar"><a class="brand" href="/"><span class="brand-code">${escape(code)}</span> <span class="brand-name">study guide</span></a>${chrome}</div></header>
${course ? viewPanel(course, extras) : ""}<main id="content">${body}</main>
<footer class="site-foot"><p>Study companion for independent ${escape(course?.exam.name ?? code)} practice.${source ? ` Drill progress from <strong>${escape(source)}</strong>; lesson read marks stay in this browser.` : ""}</p>${course ? `<p class="foot-links"><a href="/start">Start here</a>${pages ? `<span class="foot-pages">${pages}</span>` : ""}<button type="button" class="linkish" data-keys hidden>Keyboard shortcuts <kbd>?</kbd></button></p>` : ""}</footer>
${dock}${course ? finder(course, view) + keysDialog : ""}</body></html>`;
};

/** A page that isn't in the course: says so, and offers the two ways back. */
export const notFound = (course) =>
  `<div class="page lost"><p class="lost-code" aria-hidden="true">404</p><h1>This page isn't in the course</h1>
  <p class="lede">No lesson, drill or file has this address. It may have been renamed, or the link was mistyped.</p>
  <div class="lost-near" data-lost-near hidden><h2>The closest pages</h2><ul class="results"></ul></div>
  <p class="run-row"><a class="button" href="/">Go to the course map</a><button type="button" class="secondary" data-find hidden>Find a page</button></p></div>`;

/** The task a page grades: a drill sheet listed in a module, or a mock's page. */
export const taskOf = (course, path) => {
  const d = /^drills\/(\d\d)-[^/]+\.md$/.exec(path)?.[1];
  if (d) return course.modules.some((m) => [...m.core, ...m.twins].includes(d)) ? d : null;
  const mk = /^mocks\/(mock-[a-z0-9]+)\.md$/.exec(path)?.[1];
  return mk && course.mock(mk) ? mk : null;
};

/**
 * How many practice questions each lesson, module, task statement and domain has: the places a
 * session can be started from. The server sets it as course.asked once the bank is read.
 */
export const practiceIndex = (course, questions) => {
  const moduleOfLesson = new Map(course.modules.flatMap((m) => m.docs.map((d) => [course.lessons.get(d)?.path, String(m.id)])));
  const asked = { total: 0, lessons: new Map(), modules: new Map(), tasks: new Map(), domains: new Map() };
  const count = (map, key) => key !== null && key !== undefined && map.set(key, (map.get(key) ?? 0) + 1);
  for (const q of questions) {
    if (q.pool !== "practice") continue;
    const lesson = q.lesson?.split("#")[0] ?? null;
    asked.total++;
    count(asked.lessons, lesson);
    count(asked.modules, moduleOfLesson.get(lesson));
    count(asked.tasks, q.task);
    count(asked.domains, q.domain);
  }
  return asked;
};

/** Joins the rendered catalog with course.yaml. Fails at startup rather than dropping a listed task. */
export const indexCourse = (catalog, config) => {
  const pages = Array.from(catalog.pages.values());
  const drills = new Map(),
    lessons = new Map();
  for (const p of pages) {
    const match = /^(drills|docs)\/(\d\d)-[^/]+\.md$/.exec(p.path);
    if (match) (match[1] === "docs" ? lessons : drills).set(match[2], p);
  }
  const mocks = new Map(config.mocks.map((m) => [m.id, m]));
  const drill = (id) => {
    const mock = mocks.get(id);
    if (mock) {
      const page = catalog.pages.get(`mocks/${id}.md`);
      return page && { path: page.path, title: mock.title, meta: page.meta ?? {} };
    }
    return drills.get(id);
  };
  for (const m of config.modules) {
    for (const id of [...m.core, ...m.twins])
      if (!drill(id)) throw new Error(`Missing task sheet: ${id}${mocks.has(id) ? ` (mocks/${id}.md)` : ""}`);
    for (const id of m.docs)
      if (!lessons.has(id)) throw new Error(`Missing lesson: ${id}`);
  }
  const has = (path) => catalog.pages.has(path);
  const links = (list, defaults) =>
    (list.length ? list : defaults.map(([path, label]) => ({ path, label, section: "", env: "" }))).filter((l) => has(l.path));
  return {
    pages,
    has,
    hasSection: catalog.hasSection,
    modules: config.modules,
    drill,
    mock: (id) => mocks.get(id),
    questionMocks: config.mocks.filter((m) => m.kind === "questions"),
    lessons,
    slug: config.slug,
    title: config.title,
    exam: config.exam,
    domains: config.domains,
    tasks: config.tasks,
    app: config.app,
    navLinks: links(config.app.links, [["docs/81-cheat-sheet.md", "Cheat sheet"], [commandIndexPath, "Command index"], ["docs/references.md", "References"]]),
    tools: links(config.app.tools, [["docs/00-roadmap.md", "Syllabus"], ["docs/01-setup.md", "Set up your environment"], ["docs/self-check.md", "Recall questions"]]),
    setup: links(config.app.setup, [["docs/01-setup.md", "Set up your machine"]]),
    images: catalog.images ?? new Map(),
    commands: catalog.commands ?? [],
    commandRecords: catalog.commandRecords ?? [],
  };
};

// The exam in a line: how long, how many questions, what passes.
const examFacts = ({ questions, minutes, passing }) => {
  const length = questions && minutes ? `${questions} questions in ${minutes} minutes` : minutes ? `hands-on tasks in ${minutes} minutes` : "";
  const pass = passing?.score && passing.scale ? `pass mark ${passing.score} of ${passing.scale[1]}` : passing?.raw ? `pass mark ${Math.round(passing.raw * 100)}%` : "";
  return [length, pass].filter(Boolean).join(", ");
};

// The parts of the course, each under the mark it earns: a circle you tick yourself, a square that
// fills as you get questions right, a square the checker ticks.
const welcomeParts = (course) => {
  const part = (cls, glyph, name, text) => `<li class="part part-${cls}"><span class="part-mark" aria-hidden="true">${glyph}</span><h3>${name}</h3><p>${text}</p></li>`;
  const read = part("read", mark("round read"), "Read", "A lesson says what the exam asks and where it sets traps. Mark it as read when you have finished it.");
  const drill = part("drill", mark("pass"), "Drill", "A drill makes you use what you read, in your own editor and terminal. Its checker grades what you built, and a pass is recorded.");
  if (!course.practice)
    return `<h2 id="how-title">Two parts, one loop</h2><ol class="parts two">${read}${drill}</ol>
      <p class="parts-how">Read a module's lessons, then do its drills without the hints. The course page always shows the next one.</p>`;
  const practise = part("practise", mark("partial"), "Practise", "Every lesson has questions, explained option by option. A miss comes back tomorrow, a right answer later each time.");
  return `<h2 id="how-title">Three parts, one loop</h2><ol class="parts">${read}${practise}${drill}</ol>
      <p class="parts-how">They feed each other. Reading makes the questions answerable, the questions show what didn't stick, and the drill proves you can use it. Each day the course page puts them in order: the reviews that are due, the next lesson, the next drill.${course.questionMocks.length ? " Mock exams at the end set it all against the clock." : ""}</p>`;
};

export const welcome = (course, next = "/dashboard") => {
  const label = next === "/dashboard" ? "Open the study guide" : "Continue to the requested page";
  const { name, code } = course.exam;
  const intro = course.app.welcome
    ? course.app.welcome.split(/\n\s*\n/).map((p) => `<p>${escape(p.trim())}</p>`).join("")
    : `<p>Prepare for ${escape(name)} with lessons, drills that grade what you build, recall questions and mock exams. Do the work in your own editor and terminal, then use the checkers to track your progress.</p>
      <p>Set up your machine, then follow the course map at your own pace. The guide keeps optional material behind Extras.</p>`;
  const more = [["docs/00-roadmap.md", "Read the syllabus"], ["docs/80-exam-strategy.md", "How the exam works"]]
    .filter(([p]) => course.has(p))
    .map(([p, t]) => `<li>${anchor(p, t)}</li>`)
    .join("");
  // What the course holds, counted from course.yaml and the question bank.
  const modules = course.modules.filter((m) => !isExtraModule(m));
  const core = modules.flatMap((m) => m.core);
  const count = (n, one, many = one + "s") => (n ? `${n} ${n === 1 ? one : many}` : "");
  const drills = core.filter((id) => !isMock(id)).length;
  const facts = [count(modules.length, "module"), count(modules.flatMap((m) => m.docs).length, "lesson"), count(drills, "graded drill"), count(course.asked?.total ?? 0, "practice question"), count(core.length - drills, "mock exam")]
    .filter(Boolean)
    .map((f) => `<span class="fact">${f}</span>`)
    .join("");
  const exam = examFacts(course.exam);
  return `<div class="welcome">
    <section class="welcome-hero">
      <p class="welcome-kicker">Independent practice for ${escape(code)}</p>
      <h1>Welcome to your study guide</h1>
      ${intro}
      <p class="drill-facts">${facts}</p>
      ${exam ? `<p class="welcome-exam">The exam: ${escape(exam)}.</p>` : ""}
      <p class="run-row"><a class="button" href="${escape(next)}" data-welcome-continue>${label}</a></p>
    </section>
    <section class="welcome-how" aria-labelledby="how-title">
      ${welcomeParts(course)}
    </section>
    <section class="welcome-setup" aria-labelledby="setup-title">
      <h2 id="setup-title">Set up your environment</h2>
      ${course.setup.length ? `<ul class="toolbox">${course.setup.map(({ path, label, section, env }) => `<li${env ? ` data-env="${escape(env)}"` : ""}>${anchor(path, label, section)}</li>`).join("")}</ul>` : "<p>This course needs nothing beyond the study app to start reading.</p>"}
      ${more ? `<ul class="toolbox welcome-more">${more}</ul>` : ""}
    </section>
  </div>`;
};

// Mermaid draws each diagram at the reader's text size, but its SVG says width="100%", so an
// <img> of it fills the column: a narrow flowchart grew to four times its size. The viewBox
// gives the drawn size; with width and height set, CSS shows it at that size or smaller.
const sizeDiagrams = (html, images) => {
  return html.replace(/<img src="\/image\/([^"]+)"([^>]*)>/g, (tag, src, rest) => {
    let path;
    try {
      path = decodeURIComponent(src);
    } catch {
      return tag;
    }
    const box = /viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/.exec(String(images.get(path) ?? ""));
    return box ? `<img src="/image/${src}"${rest} width="${Math.round(box[1])}" height="${Math.round(box[2])}" class="diagram">` : tag;
  });
};

// A quote that opens with a bold label ("Exam trap:", "Remember:") is a callout. Traps are the ones
// the exam sets, and get their own look; the rest are notes. Other quotes stay quotes.
const callouts = (html) =>
  html.replace(/<blockquote>(\s*<p><strong>)([^<]{1,60})(<\/strong>)/g, (all, open, label, close) =>
    /[:.]$/.test(label.trim())
      ? `<blockquote class="callout ${/\btrap\b/i.test(label) ? "trap" : "note"}">${open}${label}${close}`
      : all,
  );

const headline = (course, view) => {
  if (!view.snap) return "Your study guide";
  const { done, total, next } = view.snap;
  if (done === total) return `All ${total} core drills and mock exams passed`;
  if (done === 0 && next === view.firstCore) return `Your ${course.exam.code} course starts here`;
  return `${done} of ${total} core drills and mock exams passed`;
};

// ---- Home: today's plan ----
// Three steps in the order a day goes: review what has come round, read the next lesson, do the next
// drill. The server writes what it knows (the drill record); study.js fills in what only the browser
// knows (lessons read, answers given) and makes the first open step the loud one.
const isoDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const planStep = (kind, label, glyph, body, { now = false, done = false, attrs = "" } = {}) =>
  `<li class="plan-step${now ? " is-now" : ""}${done ? " is-done" : ""}" data-step="${kind}"${attrs}><p class="plan-label">${glyph}<span>${label}</span></p><div class="plan-body">${body}</div></li>`;

// Reviews are counted from the answers in this browser, so the step waits for study.js.
const reviewStep = () =>
  planStep(
    "review",
    "Review",
    mark("none"),
    `<p class="plan-title"><a href="/practice" data-plan-link>Practice questions</a></p><p class="plan-note" data-plan-note></p>
      <p class="run-row plan-go"><a class="button" href="/practice" data-plan-go>Start the review</a></p>`,
    { attrs: " hidden" },
  );

// The lessons to choose from, in order: study.js offers the first one not yet marked as read.
const readStep = (lessons, mod, now) => {
  if (!lessons.length) return "";
  const [first] = lessons;
  const where = mod ? `module ${mod.id}` : "the course";
  const candidates = lessons.map((page) => ({ path: page.path, href: read(page.path), title: page.title }));
  return planStep(
    "read",
    "Read",
    mark("round", ` data-lesson="${escape(first.path)}"`),
    `<p class="plan-title"><a href="${escape(read(first.path))}" data-plan-link>${escape(first.title)}</a></p>
      <p class="plan-note" data-plan-note>${lessons.length === 1 ? `The lesson of ${escape(where)}` : `Lesson 1 of ${lessons.length} in ${escape(where)}`}${mod ? `: ${escape(mod.title)}` : ""}.</p>
      <p class="run-row plan-go"><a class="button" href="${escape(read(first.path))}" data-plan-go>Read this lesson</a></p>`,
    { now, attrs: ` data-candidates="${attrJson(candidates)}" data-where="${escape(where)}"${mod ? ` data-where-title="${escape(mod.title)}"` : ""}` },
  );
};

const drillStep = (course, view, now, today) => {
  const { snap } = view;
  if (!snap) return "";
  const id = snap.next;
  if (!id) {
    const allPassed = snap.done === snap.total;
    return planStep(
      "drill",
      "Drill",
      mark(allPassed ? "pass" : "partial"),
      `<p class="plan-title">${allPassed ? "Course complete" : "Every core task has a record"}</p>
      <p class="plan-note">${
        allPassed
          ? "Every core drill and mock exam is done. Book the exam, keep your recall fresh with the practice questions, and retake a mock a few days before it."
          : "Finish the partial passes listed here, then sit the mock exams again before you book the exam."
      }</p>`,
      { done: true },
    );
  }
  const sheet = course.drill(id);
  const mock = course.mock(id);
  const minutes = mock?.minutes ?? (Number.isInteger(sheet.meta?.minutes) ? sheet.meta.minutes : null);
  const name = isMock(id) ? lowerFirst(taskName(course, id)) : `drill ${id}`;
  const link = (text) => `<a href="${escape(taskHref(course, id))}">${text}</a>`;
  const title = `<span class="id">${escape(shortId(id))}</span> ${escape(taskName(course, id))}`;
  // A core task passed today: the day's drill is done, and the next one is offered without the push.
  const passed = course.modules.flatMap((m) => m.core).filter((t) => snap.records[t]?.status === "pass" && snap.records[t].date === today);
  if (passed.length)
    return planStep(
      "drill",
      isMock(passed.at(-1)) ? "Mock" : "Drill",
      mark("pass"),
      `<p class="plan-title">${escape(taskLabel(course, passed.at(-1)))} passed today</p>
      <p class="plan-note">Next when you are ready: ${link(escape(isMock(id) ? name : `${name}: ${taskName(course, id)}`))}</p>`,
      { done: true },
    );
  const facts = mock
    ? `<p class="drill-facts">${[mock.questions ? `${mock.questions} questions` : "", minutes ? `${minutes} minutes` : ""].filter(Boolean).map((f) => `<span class="fact">${f}</span>`).join("")}</p>`
    : drillFacts(course, id, sheet.meta, minutes);
  return planStep(
    "drill",
    isMock(id) ? "Mock" : "Drill",
    mark("none next"),
    `<p class="plan-title">${link(title)}</p>${facts}
      <p class="run-row plan-go"><a class="button" href="${escape(taskHref(course, id))}">Open ${escape(name)}</a></p>`,
    { now },
  );
};

const todayPlan = (course, view, { practice = "", today = isoDay() } = {}) => {
  const { snap, issue } = view;
  const mod = snap?.next ? course.modules.find((m) => m.core.includes(snap.next)) : null;
  // The lessons of the module your next drill is in; with no drill record to go by, the course in order.
  const docs = mod ? mod.docs : snap ? [] : course.modules.filter((m) => !isExtraModule(m)).flatMap((m) => m.docs);
  const lessons = docs.map((d) => course.lessons.get(d));
  const steps = [course.practice ? reviewStep() : "", readStep(lessons, mod, true), drillStep(course, view, !lessons.length, today)].join("");
  const partials = snap ? course.modules.flatMap(moduleTasks).filter(({ id }) => snap.records[id]?.status === "partial") : [];
  const exam = snap
    ? `<div class="exam-day" data-exam data-left="${snap.total - snap.done}"><p class="exam-count" data-exam-count hidden></p><label class="exam-set"><span data-exam-label>When is your exam?</span><input type="date" data-exam-date></label></div>`
    : "";
  const side =
    exam || practice || partials.length
      ? `<div class="side">${exam}${practice}${
          partials.length
            ? `<section aria-labelledby="partial-title"><h2 id="partial-title">Partial passes to finish</h2><ul class="tasks">${partials.map((t) => taskItem(course, view, t)).join("")}</ul></section>`
            : ""
        }</div>`
      : "";
  return `<section class="today" aria-labelledby="today-title">
    ${issue ? `<p class="issue" role="status">${escape(issue)}</p>` : ""}${snap?.warning ? `<p class="issue" role="status">${escape(snap.warning)}</p>` : ""}
    <div class="${side ? "cols" : "cols one"}"><div class="main-col"><h1 id="today-title" class="today-kicker">Today<span class="today-date" data-today-date></span></h1>
      ${steps ? `<ol class="plan" data-plan>${steps}</ol>` : ""}
      <p class="plan-done" data-plan-done hidden>That is today's plan done. Come back tomorrow, or carry on with the course below.</p>
      <p class="resume" id="resume-card" hidden>Last page you read: <a id="resume" href="/"></a></p></div>${side}</div></section>`;
};

// ---- Home: the course map ----
// One row a module, folded: lessons read, drills passed, and how many of its questions you know
// (study.js draws that against the pass mark). The module your next task is in is open.
const moduleRow = (course, view, m) => {
  const { snap } = view;
  const passed = m.core.filter((id) => state(view, id) === "pass").length;
  const complete = Boolean(snap) && m.core.length > 0 && passed === m.core.length;
  const current = Boolean(snap?.next) && m.core.includes(snap.next);
  const extra = isExtraModule(m);
  const lessons = m.docs.map((d) => course.lessons.get(d));
  const asked = course.asked?.modules.get(String(m.id)) ?? 0;
  const drills = !m.core.length
    ? `<span class="mod-none">${extra ? "Beyond the exam" : "No drills"}</span>`
    : snap
      ? `${passed} of ${m.core.length} <span class="mod-word">passed</span>`
      : plural(m.core.length, "drill");
  const know = course.asked?.total
    ? `<span class="mod-fact mod-know"${asked ? ` data-know-module="${escape(m.id)}"` : ""}><span class="vh">Questions: </span>${asked ? `<span class="know-text">${plural(asked, "question")}</span>` : '<span class="mod-none">No questions</span>'}</span>`
    : "";
  const head = `<summary><span class="mod-num" aria-hidden="true">${complete ? CHECK : escape(m.id)}</span>
      <h3><span class="vh">Module ${escape(m.id)}: </span>${escape(m.title)}${complete ? '<span class="vh">, module complete</span>' : ""}${current ? ' <span class="mod-here">You are here<span class="vh">: your next task is in this module</span></span>' : ""}</h3>
      <span class="mod-fact mod-read"><span class="vh">Lessons: </span><span data-mod-read>${plural(lessons.length, "lesson")}</span></span>
      <span class="mod-fact mod-drills"><span class="vh">Drills: </span>${drills}</span>${know}
      ${art(m)}<span class="mod-chevron" aria-hidden="true"></span></summary>`;
  const body = `<div class="mod-body"><ul class="lessons">${lessons.map((page) => lessonItem(page, { asked: course.asked?.lessons.get(page.path) ?? 0 })).join("")}</ul>
      ${m.core.length ? `<ul class="tasks">${moduleTasks(m).map((t) => taskItem(course, view, t)).join("")}</ul>` : ""}
      ${asked ? `<p class="mod-practise"><a class="button secondary" href="${escape(practiceHref({ scope: `module:${m.id}`, go: true }))}">Practise module ${escape(m.id)}</a><span class="mod-practise-note" data-practise-note="${escape(m.id)}"></span></p>` : ""}</div>`;
  // Without a record there is no "current" module: the map is a plain table of contents, all open.
  const fold = `<details${current || !snap ? " open" : ""}>${head}${body}</details>`;
  return extra
    ? `<li class="extra mod-extra" id="module-${escape(m.id)}"><div class="extra-in"><div class="mod">${fold}</div></div></li>`
    : `<li class="mod${complete ? " complete" : ""}${current ? " current" : ""}" id="module-${escape(m.id)}">${fold}</li>`;
};

export const dashboard = (course, view, { practice = "", today } = {}) => {
  const { snap } = view;
  const core = new Set(course.modules.flatMap((m) => m.core));
  const twins = course.modules.some((m) => m.twins.length);
  const legend = `<ul class="legend" aria-label="Legend">
    <li>${mark("pass")}Passed</li><li>${mark("partial")}Partial pass</li><li>${mark("none")}Not passed yet</li>
    <li>${mark("none next")}Up next</li>${twins ? `<li><span class="mark none twin" aria-hidden="true"></span>${course.modules.some((m) => m.twins.some(isMock)) ? "Optional" : "Optional twin"}, not counted in the ${snap?.total ?? "core"}</li>` : ""}</ul>`;
  const tools = `<section class="course-tools" aria-labelledby="tools-title"><h2 id="tools-title">Course tools</h2><ul class="toolbox">${course.tools.map(({ path, label, section }) => `<li>${anchor(path, label, section)}</li>`).join("")}<li><button type="button" class="linkish" data-find hidden>Find any page <kbd>/</kbd></button></li></ul></section>`;
  const heads = `<p class="map-heads" aria-hidden="true"><span>Module</span><span>Lessons</span><span>Drills</span>${course.asked?.total ? "<span data-know-head>Questions</span>" : ""}</p>`;
  return `${todayPlan(course, view, { practice, today })}
    <section class="course${course.asked?.total ? " asks" : ""}" id="course" aria-labelledby="progress-title">
    <div class="course-head" id="progress">${snap ? ring({ ...view, core }) : ""}<div class="course-text">
      <h2 id="progress-title"><span class="vh">Course map: </span>${escape(headline(course, { ...view, firstCore: course.modules.flatMap((m) => m.core)[0] }))}</h2>
      <p class="pace" data-exam-pace hidden></p>
      <p class="course-intro">${course.asked?.total ? "Read the lessons, practise their questions, then do the drills, module by module." : "Read the lessons, then do the drills, module by module."}${course.has("docs/00-roadmap.md") ? ` ${anchor("docs/00-roadmap.md", "The syllabus")} explains the route.` : ""}</p></div>
      <button type="button" class="quiet map-all" data-map-all hidden aria-pressed="false">Open every module</button></div>
    ${snap ? strip(course, view) + legend : ""}
    ${heads}<ol class="map">${course.modules.map((m) => moduleRow(course, view, m)).join("")}</ol>
    ${tools}</section>`;
};

// "Mock exam A" reads "mock exam A" mid-sentence: only the first letter changes.
const lowerFirst = (text) => text.replace(/^./, (c) => c.toLowerCase());
const taskWord = (course, id) => (isMock(id) ? lowerFirst(course.drill(id).title) : `drill ${id}`);
const cliCheck = (course, id) =>
  isMock(id) && course.mock(id)?.kind === "questions" ? cli(`mock ${id}`) : cli(`check ${id}`);
const runButton = (action, id, label, primary) =>
  `<button type="button"${primary ? "" : ' class="secondary"'} data-run="${action}" data-id="${escape(id)}">${escape(label)}</button>`;

// What a learner can do for a task from the browser: the course's own CLI, run on this machine.
const runOptions = (id, { can }) => {
  return { check: can("check", id), setup: can("setup", id), record: can("mark", id) };
};

// A mock drawn from the question bank is taken on its own page, which keeps its own time.
const questionsMock = (course, id) => isMock(id) && course.mock(id)?.kind === "questions";
const takeMock = (course, id) => `<a class="button" href="/mock/${escape(id)}">Take ${escape(taskWord(course, id))}</a>`;

const timerButton = (course, id, minutes) =>
  minutes
    ? `<button type="button" class="secondary timer-start" data-timer="${escape(id)}" data-minutes="${minutes}" data-label="${escape(taskWord(course, id).replace(/^./, (c) => c.toUpperCase()))}">Start a ${minutes}-minute timer</button>`
    : "";

/** The target time for a task: the sheet's `minutes` frontmatter, else "Target time: 15 min" in its text. */
export const targetMinutes = (html, meta = {}) => {
  if (Number.isInteger(meta.minutes)) return meta.minutes;
  const m = /<strong>(?:Target time|Time):<\/strong>\s*(\d+)\s*min/.exec(html);
  return m ? Number(m[1]) : null;
};

const runRow = (course, id, st, opts, { again = st === "pass", before = "", extra = "" } = {}) => {
  const buttons = before ? [before] : [];
  if (opts.setup && st !== "pass") buttons.push(runButton("setup", id, `Set up ${taskWord(course, id)}`, false));
  if (opts.check) buttons.push(runButton("check", id, again ? "Check again" : `Check ${taskWord(course, id)}`, !again));
  if (extra) buttons.push(extra);
  return buttons.length ? `<div class="run-row">${buttons.join("")}</div>` : "";
};

/** Each drill's mark classes, for repainting a page after its record changes. */
export const taskStates = (course, view) => {
  return Object.fromEntries(
    course.modules.flatMap(moduleTasks).map(({ id }) => [id, state(view, id) + (upNext(view, id) ? " next" : "")]),
  );
};

/** The answer to "have I done this?" under a drill's title, with what to do next. */
export const statusPlate = (course, view, id, { can = () => false, minutes = null } = {}) => {
  const mod = course.modules.find((m) => [...m.core, ...m.twins].includes(id));
  const twin = Boolean(mod?.twins.includes(id));
  const opts = runOptions(id, { can });
  const st = state(view, id);
  const rec = view.snap?.records[id];
  const next = upNext(view, id);
  const whenDone = opts.check
    ? "When you're done, check your work."
    : `When you're done, ${checkPhrase(course, id)}.`;
  let title, text;
  if (st === "unknown") {
    title = WORDS.unknown;
    text = escape(view.issue);
  } else if (st === "pass") {
    title = "Passed";
    text = `You passed this on ${date(rec.date)}. ${opts.check ? "Check again any time; a" : "A"} later failure never removes a pass.`;
  } else if (st === "partial") {
    title = "Partial pass";
    text = `On ${date(rec.date)} everything that could be checked passed, but some checks were skipped on that machine. Run the check again where they can run: the SKIP lines say what they need.`;
  } else if (next) {
    title = "Up next";
    text = `This is your next core task. ${whenDone}`;
  } else {
    title = WORDS.none;
    text = whenDone;
  }
  const after = view.snap?.next;
  // After a pass the main action is the next task; checking again steps back to an outline.
  const onward =
    st === "pass" && after && after !== id
      ? `<a class="button plate-onward" href="${escape(taskHref(course, after))}">Continue with ${escape(isMock(after) ? lowerFirst(taskName(course, after)) : `drill ${after}: ${taskName(course, after)}`)}</a>`
      : "";
  const elsewhere =
    opts.record && (st === "none" || st === "partial")
      ? `<p class="plate-elsewhere">${st === "partial" ? "Ran the skipped checks somewhere else?" : "Passed it on another machine?"} <button type="button" class="linkish" data-run="mark" data-id="${escape(id)}">Mark it as passed</button></p>`
      : "";
  return `<section class="plate ${st}${next ? " next" : ""}" id="plate" data-plate="${escape(id)}" aria-labelledby="plate-title"><span class="plate-mark">${mark(st + (next ? " next" : ""))}</span>
    <div class="plate-body"><h2 id="plate-title" class="plate-title">${title}</h2><p class="plate-text">${text}</p>
    ${twin ? `<p class="plate-note">${isMock(id) ? "Optional mock exam" : "Optional twin"}: it doesn't count toward the ${view.snap?.total ?? "core"} core tasks or change your next step.</p>` : ""}${
      st === "unknown" ? "" : runRow(course, id, st, opts, { before: onward, extra: questionsMock(course, id) ? takeMock(course, id) : timerButton(course, id, minutes) })
    }${elsewhere}</div>${st === "pass" ? '<span class="stamp" aria-hidden="true">Passed</span>' : ""}</section>`;
};

/** One output panel a page; the client moves it next to whichever button ran. */
export const runConsole = `<section class="console" id="console" hidden aria-labelledby="console-title">
    <div class="console-head"><h2 id="console-title" class="console-title">Output</h2><span class="console-state" id="console-state"></span><span class="console-tally" id="console-tally"></span><button type="button" class="quiet" data-console-fails hidden aria-pressed="false">Failures only</button><button type="button" class="quiet" data-console-close>Hide</button></div>
    <pre class="log" id="log" tabindex="0"></pre><p class="console-verdict" id="verdict" role="status"></p></section>`;

/** The drill's record, with a way to remove it, under "Check your work". */
export const recordLine = (view, id, { can = () => false } = {}) => {
  const rec = view.snap?.records[id];
  if (!rec) return "";
  const remove = can("unmark", id)
    ? ` <button type="button" class="linkish" data-run="unmark" data-id="${escape(id)}" data-confirm="Remove this record? Select again to confirm">Remove this record</button>`
    : "";
  return `<p class="record-line">${mark(rec.status)}<span>Recorded as ${rec.status === "pass" ? "passed" : "a partial pass"} on ${date(rec.date)}.</span>${remove}</p>`;
};

// What kind of work a drill is, in the learner's words.
const KIND_WORDS = {
  host: "Hands-on on this machine",
  artifact: "Build files; graded offline",
  "aws-live": "Live AWS lab: creates real resources",
  "claude-api": "Calls the Claude API",
};

// A drill proves you can do it; the exam also asks about it. One line under the check offers the
// questions on the drill's own exam tasks.
const drillPractice = (course, id, meta) => {
  if (!meta || isMock(id)) return "";
  const asked = (Array.isArray(meta.tasks) ? meta.tasks : []).map(String).filter((t) => course.asked?.tasks.has(t));
  if (!asked.length) return "";
  const link = (t) => `<a href="${escape(practiceHref({ scope: `task:${t}`, go: true }))}">${plural(course.asked.tasks.get(t), "question")} on exam task ${escape(t)}</a>`;
  return `<p class="drill-practise">The exam asks about this too. Practise ${asked.map(link).join(" or ")}.</p>`;
};

const drillFacts = (course, id, meta, minutes) => {
  if (!meta || isMock(id)) return "";
  const chips = [];
  if (meta.kind && KIND_WORDS[meta.kind]) chips.push(`<span class="fact fact-${escape(meta.kind)}">${escape(KIND_WORDS[meta.kind])}</span>`);
  if (minutes) chips.push(`<span class="fact">Target time ${minutes} min</span>`);
  if (Number(meta.cost_usd) > 0) chips.push(`<span class="fact fact-cost">Costs about $${escape(Number(meta.cost_usd).toFixed(2))} a check</span>`);
  const tasks = (Array.isArray(meta.tasks) ? meta.tasks : []).map(String);
  if (tasks.length) chips.push(`<span class="fact">Exam task${tasks.length === 1 ? "" : "s"} ${tasks.map(escape).join(", ")}</span>`);
  return chips.length ? `<p class="drill-facts">${chips.join("")}</p>` : "";
};

// The end of a lesson is one path, each step under the mark it earns: tick the lesson as read,
// practise its questions, then go on to the next lesson, or to the module's drill after its last one.
// The onward link is rel="next", so `n` follows the same path.
const lessonEnding = (course, view, { mod, lessonPath, practice, before, after }) => {
  const next = after ? course.lessons.get(after) : null;
  const prev = before ? course.lessons.get(before) : null;
  const openDrill = mod?.core.find((t) => state(view, t) !== "pass") ?? null;
  // After a module's last lesson comes its first drill not yet passed.
  const toDrill = openDrill && !(after && mod.docs.includes(after)) ? openDrill : null;
  const lessonLink = (page, rel) => `<a rel="${rel}" href="${escape(read(page.path))}">${escape(page.title)}</a>`;
  const drills = mod?.core.length
    ? `<p class="path-sub">${toDrill ? "All the drills of this module" : openDrill ? "Then the drills of this module" : "The drills of this module"}</p><ul class="tasks">${moduleTasks(mod).map((t) => taskItem(course, view, t)).join("")}</ul>`
    : "";
  const onward = toDrill
    ? `<li class="path-step path-on" data-task="${escape(toDrill)}">${mark(state(view, toDrill) + (upNext(view, toDrill) ? " next" : ""))}<div class="path-body">
        <p class="path-label">${isMock(toDrill) ? "Now sit the mock exam" : "Now use it in a drill"}</p>
        <p class="path-title"><a href="${escape(taskHref(course, toDrill))}"><span class="id">${escape(shortId(toDrill))}</span> ${escape(taskName(course, toDrill))}</a></p>
        ${drills}${next ? `<p class="path-also">Or read on: ${lessonLink(next, "next")}</p>` : ""}</div></li>`
    : next
      ? `<li class="path-step path-on">${mark("round", ` data-lesson="${escape(next.path)}"`)}<div class="path-body">
        <p class="path-label">Next lesson</p><p class="path-title">${lessonLink(next, "next")}</p>${drills}</div></li>`
      : `<li class="path-step path-on">${mark("round")}<div class="path-body">
        <p class="path-label">That was the last lesson</p><p class="path-title"><a href="/#course">Back to the course map</a></p>${drills}</div></li>`;
  return `<section class="lesson-end" aria-labelledby="end-title"><h2 id="end-title">After this lesson</h2>
    <ol class="path">
      <li class="path-step path-read"><label class="read-toggle" hidden><input type="checkbox" class="vh" data-read-toggle="${escape(lessonPath)}">${mark("round", ` data-lesson="${escape(lessonPath)}"`)}<span class="read-words">I've read this lesson</span></label>
        <p class="muted">Read marks are saved in this browser only. Drills record your real progress.</p></li>
      ${practice ? `<li class="path-step path-practise">${mark("none", " data-know-mark")}<div class="path-body">${practice}</div></li>` : ""}
      ${onward}
    </ol>
    ${prev ? `<p class="path-back">Previous lesson: ${lessonLink(prev, "prev")}</p>` : ""}</section>`;
};

export const reader = (course, page, rendered, view, { can = () => false, minutes = null, solution, practice = "" } = {}) => {
  const id = taskOf(course, page.path) ?? undefined;
  const solutionPath = id && !isMock(id) ? `drills/solutions/${id}` : null;
  const lesson = /^docs\/(\d\d)-[^/]+\.md$/.exec(page.path)?.[1];
  const mod = course.modules.find((m) =>
    id ? [...m.core, ...m.twins].includes(id) : m.docs.includes(lesson),
  );
  const opts = id ? runOptions(id, { can }) : {};

  // Lift the page title out of the article so the status plate sits right under it.
  const title = /^\s*<h1\b[\s\S]*?<\/h1>/.exec(rendered);
  const h1 = title ? title[0] : "";
  const rest = callouts(sizeDiagrams(title ? rendered.slice(title[0].length) : rendered, course.images ?? new Map()));
  const sections = [...rest.matchAll(/<h2 id="([^"]+)"( class="extra-h")?>([\s\S]*?)<\/h2>/g)].map(
    ([, hid, extra, inner]) => [hid, inner.replace(/<[^>]*>/g, "").trim(), Boolean(extra)],
  );
  const hidden = (rest.match(/<section class="extra">/g) ?? []).length;
  const words = (html) =>
    (html.replace(/<[^>]*>/g, " ").replace(/&[#\w]+;/g, " ").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
  const inExtras = [...rest.matchAll(/<section class="extra">([\s\S]*?)<\/section>/g)].reduce((n, [, x]) => n + words(x), 0);
  // About 180 words a minute: technical prose, read with a terminal open.
  const readFor = (n) => {
    const m = Math.max(1, Math.round(n / 180));
    return `About ${m} minute${m === 1 ? "" : "s"} to read`;
  };
  const shortRead = readFor(words(rest) - inExtras),
    fullRead = readFor(words(rest));
  const readTime = lesson
    ? `<p class="read-time">${shortRead === fullRead ? shortRead : `<span class="rt-core">${shortRead}</span><span class="rt-all">${fullRead}</span>`}</p>`
    : "";
  const extraPage = isExtraModule(mod)
    ? `<p class="extra-page">Optional extra: this module goes beyond the ${escape(course.exam.code)} objectives. <button type="button" class="linkish" data-extras>Show extras</button></p>`
    : "";
  const extraNote = !extraPage && hidden
    ? `<p class="extras-note">${hidden === 1 ? "One section" : `${hidden} sections`} beyond the exam ${hidden === 1 ? "is" : "are"} hidden. <button type="button" class="linkish" data-extras>Show extras</button></p>`
    : "";

  const crumb = `<nav class="crumb" aria-label="Breadcrumb"><ol><li><a href="/">Study guide</a></li>${
    mod ? `<li><a href="/#module-${escape(mod.id)}">Module ${escape(mod.id)}: ${escape(mod.title)}</a></li>` : ""
  }</ol></nav>`;
  const lessonPath = lesson ? course.lessons.get(lesson).path : "";
  const readChip = lesson
    ? `<p class="read-chip" data-read-chip="${escape(lessonPath)}" hidden>${mark("round read")}You marked this lesson as read</p>`
    : "";
  // Where you stopped reading last time, offered rather than jumped to (study.js keeps the place).
  const resume = lesson
    ? `<p class="resume-here" data-resume hidden><span data-resume-text></span> <button type="button" class="linkish" data-resume-go>Carry on from there</button></p>`
    : "";
  const console_ = id && (opts.check || opts.record) ? runConsole : "";
  const facts = id ? drillFacts(course, id, page.meta, minutes) : "";
  const meta = readTime || extraNote || facts ? `<div class="page-meta">${facts}${readTime}${extraNote}</div>` : "";
  const head = `<div class="page-head">${crumb}${h1}${meta}${extraPage}${id ? statusPlate(course, view, id, { can, minutes }) + console_ : readChip + resume}</div>`;

  const passed = mod ? mod.core.filter((t) => state(view, t) === "pass").length : 0;
  const moduleNav = mod
    ? `<details class="module-nav" open><summary><span class="rail-kicker">Module ${escape(mod.id)}</span> <span class="rail-title">${escape(mod.title)}</span>${
        mod.core.length && view.snap
          ? `<span class="rail-count">${passed} of ${mod.core.length} passed</span>`
          : ""
      }</summary><nav aria-label="Module navigation">${
        id ? "" : `<p class="rail-sub">Lessons</p><ul class="lessons">${mod.docs.map((d) => lessonItem(course.lessons.get(d), { here: d === lesson })).join("")}</ul>`
      }${
        mod.core.length
          ? `<p class="rail-sub">Drills</p><ul class="tasks">${moduleTasks(mod)
              .map((t) => taskItem(course, view, t, { here: t.id === id, compact: true }))
              .join("")}</ul>`
          : ""
      }<p class="rail-back"><a href="/#module-${escape(mod.id)}">Course map</a></p></nav></details>`
    : "";
  // The module's own part of the reading list, or the list itself where it has none.
  const further = mod ? headingId(`Module ${mod.id}: ${mod.title}`) : "";
  const related =
    id && mod
      ? `<nav class="related" aria-label="Related reading"><p class="rail-sub">Related reading</p>
    <ul class="lessons">${mod.docs.map((d) => lessonItem(course.lessons.get(d))).join("")}${course.has("docs/references.md") ? `<li class="plain">${anchor("docs/references.md", "Manuals and further reading", course.hasSection("docs/references.md", further) ? further : "")}</li>` : ""}</ul></nav>`
      : "";
  const toc =
    sections.length >= 2
      ? `<nav class="toc${isExtraModule(mod) ? " extra-toc" : ""}" aria-label="On this page"><p class="rail-sub">On this page</p><ul>${sections
          .map(([hid, text, extra]) => `<li${extra || isExtraModule(mod) ? ' class="extra"' : ""}><a href="#${escape(encodeURIComponent(hid))}">${text}</a></li>`)
          .join("")}</ul></nav>`
      : "";
  const rail = moduleNav || related || toc ? `<aside class="rail" id="side-menu" aria-label="Contents"><p class="sheet-head"><span>Contents</span><button type="button" class="quiet" data-sheet-close>Close</button></p>${moduleNav || related ? `<div class="rail-main">${moduleNav}${related}</div>` : ""}${toc}</aside>` : "";

  const command = id ? cliCheck(course, id) : "";
  const workDir = id && !isMock(id) ? `work/${id}/` : "";
  const explain = !id
    ? ""
    : opts.check
      ? `<p>Runs <code>${escape(command)}</code> on this machine, as you, and shows its output here. It grades what you built${workDir ? ` in <code>${escape(workDir)}</code>` : ""}, not the steps you took. A pass is recorded in your progress.</p>`
      : `<p>This drill is graded in your terminal. From the course repository:</p><pre><code>${escape(command)}</code></pre>`;
  const spoiler = solutionPath
    ? `<details class="spoiler"><summary>Reference solution (spoilers)</summary><p>Reading it doesn't record a pass, and it's never executed here. ${solution || !course.has(solutionPath) ? "" : anchor(solutionPath, "Read the solution")}</p>${
        solution ? `<div class="solution-box">${solution}${course.has(solutionPath) ? `<p class="solution-open">${anchor(solutionPath, "Browse the solution files")}</p>` : ""}</div>` : ""
      }</details>`
    : "";
  const actions = id
    ? `<section class="actions" aria-labelledby="check-title"><h2 id="check-title">Check your work</h2>
    ${explain}${runRow(course, id, state(view, id), opts, { again: false })}<div id="record-line">${recordLine(view, id, { can })}</div>
    ${spoiler}</section>`
    : "";

  const core = course.modules.flatMap((m) => m.core);
  const index = core.indexOf(id);
  const pagerLink = (t, rel) =>
    `<a class="${rel}" rel="${rel}" href="${escape(taskHref(course, t))}" data-task="${escape(t)}"><span class="pager-label">${rel === "prev" ? "Previous" : "Next"} core task</span><span class="pager-title">${mark(state(view, t) + (upNext(view, t) ? " next" : ""))}<span class="id">${escape(shortId(t))}</span> ${escape(taskName(course, t))}<span class="vh">: ${WORDS[state(view, t)]}</span></span></a>`;
  const pager =
    index >= 0
      ? `<nav aria-label="Core drill navigation" class="pager">${index > 0 ? pagerLink(core[index - 1], "prev") : ""}${index + 1 < core.length ? pagerLink(core[index + 1], "next") : ""}</nav>`
      : "";

  // Lessons turn like pages, in course order; a module beyond the exam only from inside it.
  const reading = course.modules.filter((m) => !isExtraModule(m) || m === mod).flatMap((m) => m.docs);
  const at = lesson ? reading.indexOf(lesson) : -1;
  const lessonEnd = lesson ? lessonEnding(course, view, { mod, lessonPath, practice, before: at > 0 ? reading[at - 1] : null, after: at >= 0 && at + 1 < reading.length ? reading[at + 1] : null }) : "";

  const content = isExtraModule(mod)
    ? `<section class="extra"><div class="extra-in">${rest}${lessonEnd}</div></section>`
    : `${rest}${lessonEnd}`;
  return `<div class="page${rail ? " with-rail" : ""}${rail && !moduleNav && !related ? " toc-only" : ""}">${head}${rail}<article class="reading">${content}${actions}${id ? drillPractice(course, id, page.meta) : ""}${pager}</article></div>`;
};
