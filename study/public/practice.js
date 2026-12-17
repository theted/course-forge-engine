// Question practice in the browser: spaced review sessions, timed mock exams, readiness per domain,
// and export/import of answers. The page carries the bank as JSON (#bank); answers are kept in
// localStorage, and on the local app also sent to this machine's answer log.
import { isCorrect, isDue, mergeEvents, newEvent, practiceSet, readiness, reviewPool, reviewState, scoreForm, shuffle } from "/assets/practice.mjs";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const DAY = 86_400_000;
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight"];

// Builds an element. Text children are text; only fields the server rendered and sanitised use html.
const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "html") node.innerHTML = v;
    else if (k === "text") node.textContent = v;
    else if (k === "class") node.className = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
};

const day = (ts) => new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const when = (ts, now = Date.now()) => {
  const days = Math.round((ts - now) / DAY);
  if (ts <= now) return "now";
  if (days <= 0) return "later today";
  if (days === 1) return "tomorrow";
  return days < 14 ? `in ${days} days` : `on ${day(ts)}`;
};

const start = (bank) => {
  const key = `cf.${bank.slug}.reviews`;
  const historyKey = `cf.${bank.slug}.mocks`;
  const csrf = $("meta[name=study-csrf]")?.content ?? "";
  const storage = {
    get(k, fallback) {
      try {
        const v = JSON.parse(localStorage.getItem(k) ?? "null");
        return v ?? fallback;
      } catch {
        return fallback;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, JSON.stringify(v));
        return true;
      } catch {
        return false;
      }
    },
  };
  const questions = bank.questions;
  const byId = new Map(questions.map((q) => [q.id, q]));
  let events = mergeEvents(bank.events, storage.get(key, []));
  storage.set(key, events);

  const send = async (list) => {
    if (!bank.save || !list.length) return;
    try {
      await fetch(bank.save, { method: "POST", headers: { "content-type": "application/json", "x-study-csrf": csrf }, body: JSON.stringify({ events: list }) });
    } catch {
      // Kept in this browser; the next page load offers them again.
    }
  };
  // Answers this browser holds that the machine's log lacks, such as ones given while offline.
  if (bank.save) {
    const known = new Set(bank.events.map((e) => e.eid));
    send(events.filter((e) => !known.has(e.eid) && byId.has(e.qid)));
  }
  const record = (list) => {
    events = mergeEvents(events, list);
    if (!storage.set(key, events)) status("This browser could not save your answers (storage is full or blocked). Export them to keep them.");
    send(list);
    summary();
  };
  const states = () => reviewState(events, questions);
  const status = (text) => {
    const p = $("[data-io-status]");
    if (p) p.textContent = text;
  };

  // Due count, readiness per domain, and where to practise next.
  const summary = () => {
    const st = states();
    const pool = reviewPool(questions, st);
    const due = pool.filter((q) => isDue(st.get(q.id))).length;
    const seen = pool.filter((q) => st.get(q.id).seen);
    const next = Math.min(...seen.map((q) => st.get(q.id).due));
    for (const p of $$("[data-due-line]"))
      p.textContent = due && seen.length
        ? `${due} of ${pool.length} questions are due now.`
        : seen.length
          ? `Nothing is due right now. The next review is ${when(next)}.`
          : `${pool.length} questions to practise. None answered yet.`;
    const { rows, recommend } = readiness(bank.domains, pool, st);
    for (const list of $$("[data-ready-rows]")) {
      list.replaceChildren(...rows.map((r) => {
        const bar = el("span", { class: "ready-fill" });
        bar.style.width = `${Math.round(r.accuracy * (r.total ? r.seen / r.total : 0) * 100)}%`;
        return el("li", { class: "ready-row" },
          el("span", { class: "ready-name" }, el("strong", { text: r.name }), ` · ${r.weight}% of the exam`),
          el("span", { class: "ready-bar", "aria-hidden": "true" }, bar),
          el("span", { class: "ready-text", text: r.seen ? `${r.seen} of ${r.total} seen, ${r.right} right on the last try` : `${r.total} questions, none answered yet` }));
      }));
    }
    const domain = bank.domains.find((d) => d.id === recommend);
    for (const p of $$("[data-recommend]")) {
      p.hidden = !domain || !questions.length;
      if (!domain) continue;
      const parts = [el("span", { text: "Practise next: " }), el("strong", { text: domain.name }), el("span", { text: `, ${domain.weight}% of the exam. ` })];
      // On the practice page it starts a session; elsewhere the card's own button leads there.
      if ($("[data-practice]")) parts.push(el("button", { type: "button", class: "linkish", "data-practise-domain": domain.id, text: "Practise this domain" }));
      p.replaceChildren(...parts);
    }
    status(`${events.length} answer${events.length === 1 ? "" : "s"} in this browser${bank.save ? ", also kept on this machine" : ""}.`);
    for (const span of $$("[data-mock-last]")) {
      const last = storage.get(historyKey, []).filter((h) => h.id === span.dataset.mockLast).at(-1);
      span.textContent = last ? `Last attempt: ${Math.round(last.raw * 100)}% on ${day(last.ts)}${last.scaled ? ` (estimated ${last.scaled})` : ""}${last.passed ? ", passed" : ""}.` : "";
    }
  };

  // One question: stem, scenario, and options as native radio buttons or checkboxes.
  const questionView = (q, order, { header, chosen = [], onChange, scenarioOpen = true }) => {
    const multi = q.select > 1;
    const fields = el("fieldset", { class: "options" }, el("legend", { text: multi ? `Choose ${WORDS[q.select] ?? q.select}` : "Choose one" }));
    for (const o of order) {
      const input = el("input", { type: multi ? "checkbox" : "radio", name: `q-${q.id}`, value: o.id });
      input.checked = chosen.includes(o.id);
      fields.append(el("label", { class: "option", "data-option": o.id }, input, el("span", { class: "option-text", html: o.html })));
    }
    fields.addEventListener("change", () => onChange?.($$("input:checked", fields).map((i) => i.value)));
    const scenario = q.scenario && bank.scenarios[q.scenario];
    // replaceChildren() would print a null as the text "null": only real nodes go back.
    return [
      header ? el("p", { class: "q-meta", text: header }) : null,
      scenario ? el("details", { class: "scenario", open: scenarioOpen }, el("summary", { text: scenario.title }), el("div", { class: "scenario-body", html: scenario.html.replace(/^\s*<h1\b[\s\S]*?<\/h1>/, "") })) : null,
      el("div", { class: "stem", html: q.stem }),
      fields,
    ].filter(Boolean);
  };

  // After an answer: each option says why it is right or wrong, then the lesson and the sources.
  const explain = (q, card, chosen) => {
    for (const label of $$("[data-option]", card)) {
      const o = q.options.find((x) => x.id === label.dataset.option);
      label.classList.add(o.correct ? "is-correct" : chosen.includes(o.id) ? "is-wrong" : "is-other");
      $("input", label).disabled = true;
      label.append(el("span", { class: "why" }, el("strong", { text: o.correct ? "Right: " : chosen.includes(o.id) ? "Your answer: " : "" }), el("span", { html: o.why })));
    }
    const more = el("div", { class: "explain" });
    if (q.trap) more.append(el("p", { class: "trap" }, el("strong", { text: "Exam trap: " }), el("span", { html: q.trap })));
    if (q.apiDrift) more.append(el("p", { class: "drift" }, el("strong", { text: "API drift: " }), el("span", { html: q.apiDrift })));
    if (q.lessonUrl) more.append(el("p", {}, el("span", { text: "Read: " }), el("a", { href: q.lessonUrl, text: q.lessonLabel })));
    for (const s of q.sources)
      more.append(el("p", { class: "source" }, el("span", { text: "Source: " }), el("a", { href: s.url, rel: "noopener noreferrer", text: new URL(s.url).hostname + new URL(s.url).pathname }), s.quote ? el("q", { text: s.quote }) : null));
    return more;
  };

  const practice = () => {
    const root = $("[data-practice]");
    const card = $("[data-card]", root);
    let settings = null;
    const begin = (scope = $("[data-scope]", root).value) => {
      settings = { scope, count: Number($("[data-count]", root).value), dueOnly: $("[data-due-only]", root).checked };
      const st = states();
      const filter = (q) => !scope || q.domain === scope || q.task === scope;
      const set = practiceSet(reviewPool(questions, st), st, { count: settings.count, dueOnly: settings.dueOnly, filter });
      card.hidden = false;
      if (!set.length) {
        card.replaceChildren(el("p", { text: settings.dueOnly ? "Nothing is due here right now. Untick “Only questions that are due” to practise anyway." : "No questions match." }));
        return;
      }
      run(set, 0, 0, new Set());
    };
    const run = (set, i, right, shownScenarios) => {
      if (i >= set.length) {
        card.replaceChildren(
          el("h2", { text: "Session done" }),
          el("p", { text: `${right} of ${set.length} right.` }),
          el("p", { "data-due-line": true }),
          el("div", { class: "run-row" }, el("button", { type: "button", "data-again": true, text: "Practise again" })));
        $("[data-again]", card).addEventListener("click", () => begin(settings.scope));
        summary();
        card.focus();
        return;
      }
      const q = set[i];
      const s = states().get(q.id);
      const order = shuffle(q.options);
      const domain = bank.domains.find((d) => d.id === q.domain)?.name ?? q.domain;
      const check = el("button", { type: "button", disabled: true, text: "Check answer" });
      let chosen = [];
      const firstSight = q.scenario && !shownScenarios.has(q.scenario);
      if (q.scenario) shownScenarios.add(q.scenario);
      card.replaceChildren(
        ...questionView(q, order, {
          header: `Question ${i + 1} of ${set.length} · ${domain} · task ${q.task} · ${s.seen ? `box ${s.box}` : "new"}`,
          scenarioOpen: firstSight,
          onChange: (ids) => {
            chosen = ids;
            check.disabled = ids.length !== q.select;
          },
        }),
        el("div", { class: "run-row" }, check),
      );
      card.focus();
      check.addEventListener("click", () => {
        const ok = isCorrect(q, chosen);
        record([newEvent(q, ok, "practice")]);
        const next = el("button", { type: "button", text: i + 1 < set.length ? "Next question" : "See how it went" });
        next.addEventListener("click", () => run(set, i + 1, right + (ok ? 1 : 0), shownScenarios));
        check.closest(".run-row").replaceWith(
          el("p", { class: `verdict ${ok ? "ok" : "miss"}`, role: "status", text: ok ? "Right." : "Not quite: the right answer is marked." }),
          explain(q, card, chosen),
          el("div", { class: "run-row" }, next));
        next.focus();
      });
    };
    $("[data-start]", root).addEventListener("click", () => begin());
    root.addEventListener("click", (e) => {
      const b = e.target.closest("[data-practise-domain]");
      if (!b) return;
      $("[data-scope]", root).value = b.dataset.practiseDomain;
      begin(b.dataset.practiseDomain);
      card.scrollIntoView({ block: "start" });
    });
  };

  const mock = () => {
    const root = $("[data-mock]");
    const id = root.dataset.mock;
    const items = questions;
    const orders = new Map(items.map((q) => [q.id, shuffle(q.options)]));
    const answers = {};
    const flags = new Set();
    let at = 0, deadline = 0, timer = 0, done = false;
    const card = $("[data-card]", root);
    const grid = $("[data-mock-grid]", root);
    const clock = $("[data-mock-clock]", root);
    const confirm = $("[data-mock-confirm]", root);
    const flagButton = $("[data-mock-flag]", root);

    const paintGrid = () => {
      grid.replaceChildren(...items.map((q, i) => {
        const answered = (answers[q.id] ?? []).length === q.select;
        const label = `Question ${i + 1}${answered ? ", answered" : ""}${flags.has(q.id) ? ", flagged" : ""}`;
        return el("button", { type: "button", class: `qcell${answered ? " answered" : ""}${flags.has(q.id) ? " flagged" : ""}${i === at ? " current" : ""}`, "aria-label": label, "aria-current": i === at ? "step" : null, "data-go": String(i), text: String(i + 1) });
      }));
    };
    const show = (i) => {
      at = i;
      const q = items[i];
      $("[data-mock-pos]", root).textContent = `Question ${i + 1} of ${items.length}`;
      card.replaceChildren(...questionView(q, orders.get(q.id), {
        header: q.scenario ? `Scenario: ${bank.scenarios[q.scenario]?.title ?? q.scenario}` : "",
        chosen: answers[q.id] ?? [],
        scenarioOpen: i === 0 || items[i - 1].scenario !== q.scenario,
        onChange: (ids) => {
          answers[q.id] = ids;
          paintGrid();
        },
      }));
      flagButton.setAttribute("aria-pressed", String(flags.has(q.id)));
      $("[data-mock-prev]", root).disabled = i === 0;
      $("[data-mock-next]", root).disabled = i === items.length - 1;
      confirm.hidden = true;
      paintGrid();
    };
    const tick = () => {
      const left = deadline - Date.now();
      if (left <= 0) return finish(true);
      const m = Math.floor(left / 60_000), s = Math.floor((left % 60_000) / 1000);
      clock.textContent = `${m}:${String(s).padStart(2, "0")} left`;
      clock.classList.toggle("low", left < 5 * 60_000);
    };
    const finish = (timeUp = false) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      const report = scoreForm({ exam: bank.exam, domains: bank.domains, tasks: bank.tasks }, items, answers);
      record(items.map((q) => newEvent(q, isCorrect(q, answers[q.id] ?? []), "mock")));
      const history = storage.get(historyKey, []);
      storage.set(historyKey, [...history, { id, ts: Date.now(), raw: report.raw, scaled: report.scaled, passed: report.passed }].slice(-50));
      $("[data-mock-run]", root).hidden = true;
      const out = $("[data-mock-report]", root);
      out.hidden = false;
      const pct = Math.round(report.raw * 100);
      const passMark = bank.exam.passing.score ?? `${Math.round(bank.exam.passing.raw * 100)}%`;
      out.replaceChildren(...[
        el("h2", { id: "report-title", text: `${report.passed ? "Passed" : "Not passed yet"}: ${report.correct} of ${report.total} right (${pct}%)` }),
        timeUp ? el("p", { class: "notice", text: "Time ran out, so the mock was scored as it stood." }) : null,
        report.scaled !== null ? el("p", { text: `Estimated scaled score: ${report.scaled}, against a pass mark of ${passMark}. An estimate from your share of right answers, not the vendor's formula.` }) : null,
        el("table", { class: "domain-table" },
          el("thead", {}, el("tr", {}, el("th", { scope: "col", text: "Domain" }), el("th", { scope: "col", text: "Share of the exam" }), el("th", { scope: "col", text: "Right" }))),
          el("tbody", {}, report.domains.map((d) => el("tr", {}, el("th", { scope: "row", text: d.name }), el("td", { text: `${d.weight}%` }), el("td", { text: `${d.correct} of ${d.total}` }))))),
        report.weakest.length ? el("h3", { text: "Weakest task statements" }) : null,
        report.weakest.length ? el("ul", { class: "weakest" }, report.weakest.slice(0, 6).map((t) => el("li", {}, el("strong", { text: t.task }), ` ${t.text} (${t.correct} of ${t.total})`, ...t.lessons.map((l) => [" · ", el("a", { href: l.url, text: l.label })])))) : null,
        report.passed && root.dataset.local === "1" ? el("div", { class: "run-row" }, el("button", { type: "button", "data-run": "mark", "data-id": id, text: "Record this mock as passed" })) : null,
        report.missed.length ? el("h3", { text: `What you missed (${report.missed.length})` }) : null,
        ...report.missed.map((qid) => {
          const q = byId.get(qid);
          const box = el("div", { class: "missed" }, ...questionView(q, orders.get(q.id), { header: "", chosen: answers[q.id] ?? [], scenarioOpen: false }));
          box.append(explain(q, box, answers[q.id] ?? []));
          return el("details", { class: "missed-q" }, el("summary", { text: q.stem.replace(/<[^>]+>/g, "").slice(0, 120) }), box);
        }),
        el("div", { class: "run-row" }, el("a", { class: "button secondary", href: "/practice", text: "Back to practice" }), el("button", { type: "button", class: "secondary", "data-retake": true, text: "Take it again" })),
      ].filter(Boolean));
      $("[data-retake]", out).addEventListener("click", () => location.reload());
      out.focus();
      out.scrollIntoView({ block: "start" });
    };
    $("[data-mock-start]", root).addEventListener("click", () => {
      $("[data-mock-intro]", root).hidden = true;
      $("[data-mock-run]", root).hidden = false;
      deadline = Date.now() + Number(root.dataset.minutes) * 60_000;
      tick();
      timer = setInterval(tick, 1000);
      show(0);
      card.focus();
    });
    grid.addEventListener("click", (e) => {
      const b = e.target.closest("[data-go]");
      if (b) show(Number(b.dataset.go));
    });
    $("[data-mock-prev]", root).addEventListener("click", () => at > 0 && show(at - 1));
    $("[data-mock-next]", root).addEventListener("click", () => at < items.length - 1 && show(at + 1));
    flagButton.addEventListener("click", () => {
      const q = items[at];
      if (flags.has(q.id)) flags.delete(q.id);
      else flags.add(q.id);
      flagButton.setAttribute("aria-pressed", String(flags.has(q.id)));
      paintGrid();
    });
    $("[data-mock-submit]", root).addEventListener("click", () => {
      const open = items.filter((q) => (answers[q.id] ?? []).length !== q.select).length;
      if (!open || confirm.dataset.armed) return finish();
      // Asks once more in place, instead of a browser dialog.
      confirm.dataset.armed = "1";
      confirm.hidden = false;
      confirm.textContent = `${open} question${open === 1 ? " has" : "s have"} no complete answer and will count as wrong. Select “Finish and score” again to score it now.`;
      setTimeout(() => delete confirm.dataset.armed, 8000);
    });
  };

  const io = () => {
    $("[data-export]")?.addEventListener("click", () => {
      const blob = new Blob([JSON.stringify({ course: bank.slug, events }, null, 1)], { type: "application/json" });
      const a = el("a", { href: URL.createObjectURL(blob), download: `${bank.slug}-answers-${new Date().toISOString().slice(0, 10)}.json` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    });
    $("[data-import]")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      let data;
      try {
        data = JSON.parse(await file.text());
      } catch {
        status(`${file.name} is not an answers export.`);
        return;
      }
      if (data?.course !== bank.slug) {
        status(`${file.name} holds answers for ${JSON.stringify(data?.course ?? "another course")}, not this course.`);
        return;
      }
      const known = new Set(events.map((x) => x.eid));
      const fresh = mergeEvents(data.events).filter((x) => !known.has(x.eid));
      record(fresh);
      status(`Imported ${fresh.length} new answer${fresh.length === 1 ? "" : "s"} from ${file.name}. ${events.length} in all.`);
      e.target.value = "";
    });
  };

  summary();
  if ($("[data-practice]")) practice();
  if ($("[data-mock]") && questions.length) mock();
  io();
};

const bankNode = document.getElementById("bank");
if (bankNode) start(JSON.parse(bankNode.textContent));
