// The question pages: practice (spaced review), mock exams drawn from the held-out pool, and the
// dashboard's practice summary. The server renders each question's text once, sanitised like a lesson,
// and hands the browser a JSON block; /assets/practice.js runs the session there, so practice also
// works on the read-only public copy and on a phone.
import { practiceHref } from "./public/practice.mjs";
import { escape, runConsole } from "./views.mjs";

/** JSON inside <script type="application/json">: never executed, and `<` can't close the tag. */
const jsonScript = (id, data) =>
  `<script type="application/json" id="${id}">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;

/**
 * The bank as the browser sees it. Text is rendered HTML; links go to reader pages. `events` are
 * the answers this machine holds (local app only), `save` where new ones are sent (or null).
 */
export const bankData = (config, bank, catalog, { events = [], save = null, items = null } = {}) => {
  const html = (source, inline = false) => (source ? catalog.fragment(source, { inline }).html : "");
  const label = (href) => {
    const path = href ? href.split("#")[0] : "";
    return catalog.pages.get(path)?.title ?? path;
  };
  const list = items ?? [...bank.questions.values()];
  const place = lessonPlaces(config, catalog);
  return {
    slug: config.slug,
    exam: { code: config.exam.code, name: config.exam.name, passing: config.exam.passing, minutes: config.exam.minutes, questions: config.exam.questions ?? null },
    // Seconds the exam gives a question, or null for a hands-on exam, which asks none.
    pace: config.exam.questions ? Math.round((config.exam.minutes * 60) / config.exam.questions) : null,
    domains: config.domains.map((d) => ({ id: d.id, name: d.name, weight: d.weight })),
    tasks: Object.fromEntries([...config.tasks.values()].map((t) => [t.id, t.text])),
    // The modules whose lessons have questions, in course order, for choosing where to practise.
    modules: practiceModules(config, catalog, list),
    scenarios: Object.fromEntries(
      [...bank.scenarios.values()].map((s) => [s.id, { title: s.title, url: catalog.link(s.path), html: catalog.pages.has(s.path) ? catalog.render(s.path) : "" }]),
    ),
    questions: list.map((q) => ({
      id: q.id, hash: q.hash, domain: q.domain, task: q.task, scenario: q.scenario, pool: q.pool,
      type: q.type, select: q.select, lesson: lessonOf(q), module: place.get(lessonOf(q)) ?? null,
      stem: html(q.stem),
      options: q.options.map((o) => ({ id: o.id, html: html(o.text, true), correct: o.correct, why: html(o.why, true) })),
      sources: q.sources.map((s) => ({ url: s.url, quote: s.quote })),
      lessonUrl: q.lesson ? catalog.link(q.lesson) : null,
      lessonLabel: q.lesson ? label(q.lesson) : null,
      trap: html(q.trap ?? "", true),
      apiDrift: html(q.apiDrift ?? "", true),
    })),
    events,
    save,
  };
};

/** The page that teaches a question, without its section: docs/10-x.md, or null. */
const lessonOf = (q) => q.lesson?.split("#")[0] ?? null;

/** Lesson path → module id, for every lesson in the syllabus. */
const lessonPlaces = (config, catalog) => {
  const pathOf = new Map([...catalog.pages.keys()].map((path) => [/^docs\/(\d\d)-[^/]+\.md$/.exec(path)?.[1], path]));
  return new Map(config.modules.flatMap((m) => m.docs.map((d) => [pathOf.get(d), String(m.id)])).filter(([path]) => path));
};

const practiceModules = (config, catalog, list) => {
  const asked = new Set(list.map(lessonOf));
  const place = lessonPlaces(config, catalog);
  return config.modules
    .map((m) => ({
      id: String(m.id),
      title: m.title,
      lessons: [...place].filter(([path, id]) => id === String(m.id) && asked.has(path)).map(([path]) => ({ path, title: catalog.pages.get(path).title, url: catalog.link(path) })),
    }))
    .filter((m) => m.lessons.length);
};

const crumb = `<nav class="crumb" aria-label="Breadcrumb"><ol><li><a href="/">Study guide</a></li></ol></nav>`;
const noscript = `<noscript><p class="notice">Practice runs in your browser and needs JavaScript. In a terminal, <code>bin/course quiz</code> does the same.</p></noscript>`;

// The key under every readiness bar: each state has its own fill, and the notch is the pass mark.
const readyKey = (passing) =>
  `<p class="ready-key"><span class="key right">right on the last try</span><span class="key wrong">missed</span><span class="key unseen">not seen yet</span>${passing?.raw ? `<span class="key notch">pass mark, ${Math.round(passing.raw * 100)}%</span>` : ""}</p>`;

export const practicePage = (course, config, data, { readOnly = false } = {}) => {
  const domains = config.domains.map((d) => `<option value="domain:${escape(d.id)}">${escape(d.name)}${d.weight ? ` (${d.weight}% of the exam)` : ""}</option>`).join("");
  const tasks = [...config.tasks.values()].map((t) => `<option value="task:${escape(t.id)}">${escape(t.id)} ${escape(t.text)}</option>`).join("");
  const lessons = data.modules
    .map((m) => `<optgroup label="Module ${escape(m.id)}: ${escape(m.title)}"><option value="module:${escape(m.id)}">All of module ${escape(m.id)}</option>${m.lessons.map((l) => `<option value="lesson:${escape(l.path)}">${escape(l.title)}</option>`).join("")}</optgroup>`)
    .join("");
  const mocks = config.mocks.filter((m) => m.kind === "questions");
  const where = readOnly ? "in this browser" : "in this browser and in your answer log on this machine";
  const counts = [5, 10, 20].map((n) => `<label><input type="radio" name="count" value="${n}"${n === 10 ? " checked" : ""}><span>${n}</span></label>`).join("");
  return `<div class="page practice-page">
  <div class="page-head">${crumb}<h1>Practice questions</h1>
    <p class="lede">Questions that are due come first, mixed across the exam domains. A miss comes back tomorrow; a right answer comes back later each time.</p></div>
  <div class="practice" data-practice>
    <div class="practice-main">
      <section class="practice-setup" data-setup aria-labelledby="setup-title"><h2 id="setup-title">Start a session</h2>
        <p class="due-line" data-due-line></p>
        <div class="setup-fields">
          <label class="field">Questions from <select data-scope><option value="">All domains, mixed</option><optgroup label="Domains">${domains}</optgroup>${lessons}<optgroup label="Task statements">${tasks}</optgroup></select></label>
          <fieldset class="seg" data-count><legend>How many</legend><div class="seg-row">${counts}</div></fieldset>
          <label class="field">Which ones <select data-kind><option value="mixed">Due first, then new</option><option value="due">Due for review</option><option value="missed">Missed or guessed</option><option value="new">Not seen yet</option></select></label>
        </div>
        <p class="run-row"><button type="button" data-start>Start practising</button></p>
        <p class="recommend" data-recommend hidden></p></section>
      <section class="quiz-card" data-card hidden tabindex="-1" aria-label="Question"></section>
      <section class="readiness" aria-labelledby="ready-title"><h2 id="ready-title">Readiness by domain</h2>
        <ul class="ready-rows" data-ready-rows></ul>
        ${readyKey(config.exam.passing)}</section>
    </div>
    <div class="practice-side">
      <section class="streak-box" aria-labelledby="streak-title" data-streak-box hidden><h2 id="streak-title">Last 14 days</h2>
        <p class="streak" data-streak></p></section>
      ${mocks.length ? `<section class="mock-list" aria-labelledby="mocks-title"><h2 id="mocks-title">Mock exams</h2><ul>${mocks.map((m) => `<li><a href="/mock/${escape(m.id)}">${escape(m.title)}</a> <span class="mock-last" data-mock-last="${escape(m.id)}"></span></li>`).join("")}</ul></section>` : ""}
      <section class="answers-io" aria-labelledby="io-title"><h2 id="io-title">Your answers</h2>
        <p class="io-where">Your answers are kept ${where}.</p>
        <p class="io-status" data-io-status role="status"></p>
        <div class="run-row"><button type="button" class="secondary" data-export>Export answers</button><label class="button secondary file-pick">Import answers<input type="file" accept="application/json,.json" class="vh" data-import></label></div>
        <p class="io-help">Move your answers between browsers or machines: export here, then import there${readOnly ? "" : ", or run <code>bin/course reviews import FILE</code>"}.</p></section>
    </div>
  </div>
  ${noscript}
  ${jsonScript("bank", data)}
</div>`;
};

export const mockPage = (course, config, mock, form, data, { readOnly = false, problem = null } = {}) => {
  const head = `<div class="page-head"><nav class="crumb" aria-label="Breadcrumb"><ol><li><a href="/">Study guide</a></li><li><a href="/practice">Practice</a></li></ol></nav><h1>${escape(mock.title)}</h1></div>`;
  if (!form)
    return `<div class="page mock-page">${head}<p class="notice">This mock exam has no form yet: ${escape(problem ?? "its question pool is too small")}. <code>bin/course audit</code> says what is missing.</p></div>`;
  const { passing } = config.exam;
  const mark = passing.score ? `${passing.score} on the ${passing.scale?.join("-") ?? ""} scale (about ${Math.round(passing.raw * 100)}% right)` : `${Math.round(passing.raw * 100)}% right`;
  const record = readOnly
    ? "A pass here is kept in this browser only: the public copy has no progress record."
    : "A passing score is recorded in your progress, like a passed drill.";
  return `<div class="page mock-page">${head}
  <div class="mock" data-mock="${escape(mock.id)}" data-minutes="${form.minutes}" data-local="${readOnly ? "0" : "1"}">
    <section class="mock-intro" data-mock-intro>
      <p class="lede">${form.items.length} questions in ${form.minutes} minutes, drawn from questions held out of practice and weighted like the exam. The pass mark is ${escape(mark)}.</p>
      <ul class="mock-rules"><li>You can move between questions and flag any to come back to.</li><li>Answers are shown only at the end. When time runs out, the mock is scored as it stands.</li><li>Every question you miss or skip goes into your review, due tomorrow.</li><li>${escape(record)}</li></ul>
      <p class="mock-last" data-mock-last="${escape(mock.id)}"></p>
      <div class="run-row"><button type="button" data-mock-start>Start the mock exam</button></div>
    </section>
    <section class="mock-run" data-mock-run hidden>
      <div class="mock-bar"><p class="mock-pos" data-mock-pos></p><p class="mock-count" data-mock-count></p><p class="mock-clock" role="timer" aria-live="off" data-mock-clock></p><span class="mock-drain" aria-hidden="true"><span data-mock-drain></span></span></div>
      <p class="vh" role="status" data-mock-say></p>
      <div class="mock-body">
        <div class="mock-question">
          <div class="quiz-card" data-card tabindex="-1" aria-label="Question"></div>
          <div class="run-row mock-moves"><button type="button" class="secondary" data-mock-prev>Previous</button><button type="button" class="secondary flag" data-mock-flag aria-pressed="false">Flag for review</button><button type="button" class="secondary" data-mock-next>Next</button></div>
        </div>
        <div class="mock-nav">
          <h2 id="mock-nav-title">All questions</h2>
          <nav class="mock-grid" aria-labelledby="mock-nav-title" data-mock-grid></nav>
          <p class="mock-key"><span class="key answered">answered</span><span class="key flagged">flagged</span><span class="key open">open</span></p>
          <div class="run-row"><button type="button" data-mock-submit>Finish and score</button></div>
          <p class="mock-confirm" data-mock-confirm role="status" hidden></p>
        </div>
      </div>
    </section>
    <section class="mock-report" data-mock-report hidden tabindex="-1" aria-labelledby="report-title"></section>
  </div>
  ${readOnly ? "" : runConsole}
  ${noscript}
  ${jsonScript("bank", data)}
</div>`;
};

/**
 * What a page needs to count what is due: ids, wording hashes and places, no text. With `only`, just
 * the questions it accepts, such as one lesson's.
 */
export const bankSummary = (config, bank, catalog, { events = [], save = null, only = () => true } = {}) => {
  const place = lessonPlaces(config, catalog);
  return {
    slug: config.slug,
    exam: { passing: config.exam.passing },
    domains: config.domains.map((d) => ({ id: d.id, name: d.name, weight: d.weight })),
    questions: [...bank.questions.values()].filter(only).map((q) => ({ id: q.id, hash: q.hash, domain: q.domain, task: q.task, pool: q.pool, lesson: lessonOf(q), module: place.get(lessonOf(q)) ?? null })),
    events,
    save,
  };
};

/** The dashboard's practice card: filled in by practice.js from the browser's answers. */
export const practiceSummary = (data) => {
  return `<section class="practice-summary" data-practice-summary aria-labelledby="practice-title"><h2 id="practice-title">Practice questions</h2>
    <p class="due-line" data-due-line>${data.questions.filter((q) => q.pool === "practice").length} questions to practise.</p>
    <ul class="ready-rows mini" data-ready-rows></ul>
    <p class="streak" data-streak hidden></p>
    <p class="recommend" data-recommend hidden></p>
    <p class="run-row"><a class="button secondary" href="/practice">Practise</a></p>
    ${jsonScript("bank", data)}</section>`;
};

/**
 * The end of a lesson: how its own questions stand, and a button that starts a session of them. The
 * counts are filled in by practice.js; "" when the lesson has no practice questions.
 */
export const lessonPractice = (data, lesson) => {
  const total = data.questions.filter((q) => q.pool === "practice").length;
  if (!total) return "";
  return `<section class="lesson-practice" data-lesson-practice aria-labelledby="lesson-practice-title"><h2 id="lesson-practice-title">Questions on this lesson</h2>
    <p class="lesson-practice-line" data-lesson-line>${total === 1 ? "1 question" : `${total} questions`} to practise.</p>
    <p class="run-row"><a class="button" href="${escape(practiceHref({ scope: `lesson:${lesson}`, count: Math.min(total, 10), go: true }))}">Practise this lesson</a></p>
    ${jsonScript("bank", data)}</section>`;
};
