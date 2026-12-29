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
export const bankData = (config, bank, catalog, { events = [], save = null, items = null, forms = {} } = {}) => {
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
    // The question ids of each mock exam's form, in order: an attempt can go on only while they hold.
    forms,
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
  `<p class="ready-key"><span class="key right">known: right on the last try</span><span class="key wrong">missed or guessed</span><span class="key unseen">not seen yet</span>${passing?.raw ? `<span class="key notch">pass mark, ${Math.round(passing.raw * 100)}%</span>` : ""}</p>`;

/** A row of radio buttons that reads as one control (study.css `.seg`). */
const seg = (name, legend, options, checked, attrs = "") =>
  `<fieldset class="seg" ${attrs}><legend>${escape(legend)}</legend><div class="seg-row">${options.map(([value, label]) => `<label><input type="radio" name="${name}" value="${escape(value)}"${value === checked ? " checked" : ""}><span>${escape(label)}</span></label>`).join("")}</div></fieldset>`;

/** How long a questions mock is: its own numbers, or the exam's. The form itself is drawn elsewhere. */
const mockFacts = (config, mock) => {
  const count = mock.questions ?? config.exam.questions;
  const minutes = mock.minutes ?? Math.max(1, Math.round((config.exam.minutes * count) / config.exam.questions));
  return `${count} questions, ${minutes} minutes`;
};

/**
 * The practice overview. The server sends the frame; practice.js fills in what depends on the
 * answers: what to practise next, where the learner stands, each mock's results.
 */
export const practicePage = (course, config, data, { readOnly = false } = {}) => {
  const mocks = config.mocks.filter((m) => m.kind === "questions");
  const where = readOnly ? "in this browser" : "in this browser and in your answer log on this machine";
  const total = data.questions.filter((q) => q.pool === "practice").length;
  return `<div class="page practice-page">
  <div class="page-head">${crumb}<h1>Practice questions</h1>
    <p class="lede">A few questions at a time, the ones you need most first. A miss comes back tomorrow; a right answer comes back later each time.</p></div>
  <div class="practice" data-practice>
    <div class="practice-main">
      <p class="notice" data-practice-note role="status" hidden></p>
      <section class="upnext" data-upnext aria-labelledby="upnext-title">
        <div class="upnext-head"><h2 id="upnext-title">Up next</h2>${seg("count", "Questions a session", [["5", "5"], ["10", "10"], ["20", "20"]], "10", "data-count")}</div>
        <div class="upnext-body" data-choices><p class="due-line">${total} questions to practise.</p></div>
      </section>
      <section class="quiz-card" data-card hidden tabindex="-1" aria-label="Question"></section>
      <section class="where" aria-labelledby="where-title">
        <div class="where-head"><h2 id="where-title">Where you stand</h2>${data.modules.length ? seg("by", "Show", [["domains", "Exam domains"], ["modules", "Course modules"]], "domains", "data-by") : ""}</div>
        <p class="where-sum" data-where-sum hidden></p>
        <div class="where-take">${seg("kind", "Practise any part. Take", [["mixed", "The best mix"], ["due", "Due"], ["missed", "Missed"], ["new", "New"]], "mixed", "data-kind")}<p class="where-kind" data-kind-says></p></div>
        <ul class="where-rows" data-where="domains"></ul>
        <ul class="where-rows" data-where="modules" hidden></ul>
        ${readyKey(config.exam.passing)}</section>
    </div>
    <div class="practice-side">
      <section class="streak-box" aria-labelledby="streak-title" data-streak-box hidden><h2 id="streak-title">Last 14 days</h2>
        <p class="streak" data-streak></p></section>
      ${mocks.length ? `<section class="mock-list" aria-labelledby="mocks-title"><h2 id="mocks-title">Mock exams</h2><ul>${mocks.map((m) => `<li class="mock-row"><p class="mock-name"><a href="/mock/${escape(m.id)}">${escape(m.title)}</a> <span class="mock-facts">${mockFacts(config, m)}</span></p><div class="mock-last" data-mock-last="${escape(m.id)}"></div></li>`).join("")}</ul></section>` : ""}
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
      <div class="mock-resume" data-mock-resume hidden></div>
      <div class="mock-past" data-mock-past hidden></div>
      <ul class="mock-rules"><li>You can move between questions, flag any to come back to, and rule out options you are sure are wrong.</li><li>Answers are shown only at the end. When time runs out, the mock is scored as it stands.</li><li>The clock keeps running if you close the page. Come back before it runs out and you go on where you were.</li><li>Every question you miss or skip goes into your review, due tomorrow; one you never open does not.</li><li>${escape(record)}</li></ul>
      <div class="run-row"><button type="button" data-mock-start>Start the mock exam</button></div>
    </section>
    <section class="mock-run" data-mock-run hidden>
      <div class="mock-bar"><p class="mock-pos" data-mock-pos></p><p class="mock-count" data-mock-count></p><p class="mock-clock" role="timer" aria-live="off" data-mock-clock></p><span class="mock-drain" aria-hidden="true"><span data-mock-drain></span></span></div>
      <p class="vh" role="status" data-mock-say></p>
      <div class="mock-body">
        <div class="quiz-card mock-sheet" data-card tabindex="-1" aria-label="Question">
          <div class="mock-q" data-q></div>
          <div class="q-actions mock-moves"><button type="button" class="secondary" data-mock-prev>Previous</button><button type="button" class="secondary flag" data-mock-flag aria-pressed="false"><span>Flag<span class="flag-more"> for review</span></span></button><button type="button" data-mock-next data-main>Next</button></div>
        </div>
        <div class="mock-nav">
          <h2 id="mock-nav-title">All questions</h2>
          <nav class="mock-grid" aria-labelledby="mock-nav-title" data-mock-grid></nav>
          <p class="mock-key"><span class="key answered">answered</span><span class="key flagged">flagged</span><span class="key open">open</span></p>
          <div class="run-row"><button type="button" class="secondary" data-mock-submit>Finish and score</button></div>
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
    // Task statements by id, so a card can name the learner's weakest one.
    tasks: Object.fromEntries([...config.tasks.values()].map((t) => [t.id, t.text])),
    questions: [...bank.questions.values()].filter(only).map((q) => ({ id: q.id, hash: q.hash, domain: q.domain, task: q.task, pool: q.pool, lesson: lessonOf(q), module: place.get(lessonOf(q)) ?? null })),
    events,
    save,
  };
};

/** The dashboard's practice card: what to practise next, filled in by practice.js from the browser's answers. */
export const practiceSummary = (data) => {
  return `<section class="practice-summary" data-practice-summary aria-labelledby="practice-title"><h2 id="practice-title">Practice questions</h2>
    <div class="card-next" data-card-next><p class="due-line">${data.questions.filter((q) => q.pool === "practice").length} questions to practise.</p>
      <p class="run-row"><a class="button secondary" href="/practice">Practise</a></p></div>
    <ul class="ready-rows mini" data-ready-rows></ul>
    <p class="ready-note" data-ready-note hidden>How much you know of each domain.${data.exam.passing?.raw ? ` The mark is the pass mark, ${Math.round(data.exam.passing.raw * 100)}%.` : ""}</p>
    <p class="streak" data-streak hidden></p>
    ${jsonScript("bank", data)}</section>`;
};

/**
 * The end of a lesson: how its own questions stand, and a button that starts a session of them. The
 * counts are filled in by practice.js; "" when the lesson has no practice questions.
 */
export const lessonPractice = (data, lesson) => {
  const total = data.questions.filter((q) => q.pool === "practice").length;
  if (!total) return "";
  return `<section class="lesson-practice" data-lesson-practice="${escape(lesson)}" aria-labelledby="lesson-practice-title"><h2 id="lesson-practice-title">Questions on this lesson</h2>
    <div class="lesson-stand" data-lesson-stand><p class="lesson-practice-line">${total === 1 ? "1 question" : `${total} questions`} on what you have just read.</p></div>
    <p class="run-row" data-lesson-go><a class="button" href="${escape(practiceHref({ scope: `lesson:${lesson}`, count: Math.min(total, 10), go: true }))}">Practise this lesson</a></p>
    ${jsonScript("bank", data)}</section>`;
};
