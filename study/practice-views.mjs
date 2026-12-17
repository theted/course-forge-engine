// The question pages: practice (spaced review), mock exams drawn from the held-out pool, and the
// dashboard's practice summary. The server renders each question's text once, sanitised like a lesson,
// and hands the browser a JSON block; /assets/practice.js runs the session there, so practice also
// works on the read-only public copy and on a phone.
import { escape } from "./views.mjs";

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
  return {
    slug: config.slug,
    exam: { code: config.exam.code, name: config.exam.name, passing: config.exam.passing, minutes: config.exam.minutes, questions: config.exam.questions },
    domains: config.domains.map((d) => ({ id: d.id, name: d.name, weight: d.weight })),
    tasks: Object.fromEntries([...config.tasks.values()].map((t) => [t.id, t.text])),
    scenarios: Object.fromEntries(
      [...bank.scenarios.values()].map((s) => [s.id, { title: s.title, url: catalog.link(s.path), html: catalog.pages.has(s.path) ? catalog.render(s.path) : "" }]),
    ),
    questions: list.map((q) => ({
      id: q.id, hash: q.hash, domain: q.domain, task: q.task, scenario: q.scenario, pool: q.pool,
      type: q.type, select: q.select,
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

const crumb = `<nav class="crumb" aria-label="Breadcrumb"><ol><li><a href="/">Study guide</a></li></ol></nav>`;
const noscript = `<noscript><p class="notice">Practice runs in your browser and needs JavaScript. In a terminal, <code>bin/course quiz</code> does the same.</p></noscript>`;

export const practicePage = (course, config, data, { readOnly = false } = {}) => {
  const domains = config.domains.map((d) => `<option value="${escape(d.id)}">${escape(d.name)} (${d.weight}% of the exam)</option>`).join("");
  const tasks = [...config.tasks.values()].map((t) => `<option value="${escape(t.id)}">${escape(t.id)} ${escape(t.text)}</option>`).join("");
  const mocks = config.mocks.filter((m) => m.kind === "questions");
  const where = readOnly ? "in this browser" : "in this browser and in your answer log on this machine";
  return `<div class="page practice-page">
  <div class="page-head">${crumb}<h1>Practice questions</h1>
    <p class="lede">Questions that are due come first, mixed across the exam domains. A miss comes back tomorrow; a right answer comes back later each time. Your answers are kept ${where}.</p></div>
  <div class="practice" data-practice>
    <section class="readiness" aria-labelledby="ready-title"><h2 id="ready-title">Readiness by domain</h2>
      <p class="due-line" data-due-line></p>
      <ul class="ready-rows" data-ready-rows></ul>
      <p class="recommend" data-recommend hidden></p></section>
    <section class="practice-setup" data-setup aria-labelledby="setup-title"><h2 id="setup-title">Start a session</h2>
      <div class="setup-fields">
        <label>Questions from <select data-scope><option value="">All domains, mixed</option><optgroup label="Domains">${domains}</optgroup><optgroup label="Task statements">${tasks}</optgroup></select></label>
        <label>How many <select data-count><option>5</option><option selected>10</option><option>20</option></select></label>
        <label class="check"><input type="checkbox" data-due-only> Only questions that are due</label>
      </div>
      <div class="run-row"><button type="button" data-start>Start practising</button></div></section>
    <section class="quiz-card" data-card hidden tabindex="-1" aria-label="Question"></section>
    ${mocks.length ? `<section class="mock-list" aria-labelledby="mocks-title"><h2 id="mocks-title">Mock exams</h2><ul>${mocks.map((m) => `<li><a href="/mock/${escape(m.id)}">${escape(m.title)}</a> <span class="mock-last" data-mock-last="${escape(m.id)}"></span></li>`).join("")}</ul></section>` : ""}
    <section class="answers-io" aria-labelledby="io-title"><h2 id="io-title">Your answers</h2>
      <p data-io-status></p>
      <div class="run-row"><button type="button" class="secondary" data-export>Export answers</button><label class="button secondary file-pick">Import answers<input type="file" accept="application/json,.json" class="vh" data-import></label></div>
      <p class="io-help">Move your answers between browsers or machines: export here, then import there${readOnly ? "" : ", or run <code>bin/course reviews import FILE</code>"}.</p></section>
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
      <div class="mock-bar"><p class="mock-pos" data-mock-pos></p><p class="mock-clock" role="timer" aria-live="off" data-mock-clock></p></div>
      <nav class="mock-grid" aria-label="Questions" data-mock-grid></nav>
      <div class="quiz-card" data-card tabindex="-1" aria-label="Question"></div>
      <div class="run-row mock-moves"><button type="button" class="secondary" data-mock-prev>Previous</button><button type="button" class="secondary" data-mock-flag aria-pressed="false">Flag for review</button><button type="button" class="secondary" data-mock-next>Next</button><button type="button" data-mock-submit>Finish and score</button></div>
      <p class="mock-confirm" data-mock-confirm hidden></p>
    </section>
    <section class="mock-report" data-mock-report hidden tabindex="-1" aria-labelledby="report-title"></section>
  </div>
  ${readOnly ? "" : `<section class="console" id="console" hidden aria-labelledby="console-title">
    <div class="console-head"><h2 id="console-title" class="console-title">Output</h2><span class="console-state" id="console-state"></span><button type="button" class="quiet" data-console-close>Hide</button></div>
    <pre class="log" id="log" tabindex="0"></pre><p class="console-verdict" id="verdict" role="status"></p></section>`}
  ${noscript}
  ${jsonScript("bank", data)}
</div>`;
};

/** What the dashboard needs to count what is due: ids, wording hashes and domains, no text. */
export const bankSummary = (config, bank, { events = [], save = null } = {}) => {
  return {
    slug: config.slug,
    exam: { passing: config.exam.passing },
    domains: config.domains.map((d) => ({ id: d.id, name: d.name, weight: d.weight })),
    questions: [...bank.questions.values()].map((q) => ({ id: q.id, hash: q.hash, domain: q.domain, pool: q.pool })),
    events,
    save,
  };
};

/** The dashboard's practice card: filled in by practice.js from the browser's answers. */
export const practiceSummary = (data) => {
  return `<section class="practice-summary" data-practice-summary aria-labelledby="practice-title"><h2 id="practice-title">Practice questions</h2>
    <p class="due-line" data-due-line>${data.questions.filter((q) => q.pool === "practice").length} questions to practise.</p>
    <div class="ready-mini" data-ready-mini hidden></div>
    <p class="streak" data-streak hidden></p>
    <p class="recommend" data-recommend hidden></p>
    <p class="run-row"><a class="button secondary" href="/practice">Practise</a></p>
    ${jsonScript("bank", data)}</section>`;
};
