// Question practice in the browser: spaced review sessions, timed mock exams, readiness per domain,
// and export/import of answers. The page carries the bank as JSON (#bank); answers are kept in
// localStorage, and on the local app also sent to this machine's answer log.
import { activity, bookmark, inScope, isCorrect, mergeEvents, newEvent, practiceSet, readiness, readPracticeQuery, reviewPool, reviewState, scoreForm, shuffle, tally } from "/assets/practice.mjs";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const DAY = 86_400_000;
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight"];
const LETTERS = "ABCDEFGH";
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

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

  // A measure against its mark: the share right on the last try, the share missed, and (as a
  // notch) the pass mark. Widths are set through the CSSOM, which the page's CSP allows.
  const meter = (right, wrong, { notch = bank.exam?.passing?.raw, grow = false } = {}) => {
    const part = (cls, share) => {
      const span = el("span", { class: cls });
      const width = `${Math.round(share * 1000) / 10}%`;
      if (grow) requestAnimationFrame(() => requestAnimationFrame(() => (span.style.width = width)));
      else span.style.width = width;
      return span;
    };
    const mark = notch ? el("span", { class: "meter-notch" }) : null;
    if (mark) mark.style.left = `${notch * 100}%`;
    return el("span", { class: "meter", "aria-hidden": "true" }, part("meter-right", right), part("meter-wrong", wrong), mark);
  };

  // Due count, readiness per domain, days practised, and where to practise next.
  const summary = () => {
    const st = states();
    const pool = reviewPool(questions, st);
    const { due, fresh } = tally(pool, st);
    const seen = pool.filter((q) => st.get(q.id).seen);
    const next = Math.min(...seen.map((q) => st.get(q.id).due));
    for (const p of $$("[data-due-line]"))
      p.replaceChildren(
        ...(due && seen.length
          ? [el("strong", { text: String(due) }), ` due for review${fresh ? `, and ${fresh} you haven't seen yet` : ""}.`]
          : seen.length
            ? [`Nothing is due right now. The next review is ${when(next)}${fresh ? `, and there are ${fresh} new ones` : ""}.`]
            : [el("strong", { text: String(pool.length) }), " questions to practise. None answered yet."]),
      );
    const { rows, recommend } = readiness(bank.domains, pool, st);
    for (const list of $$("[data-ready-rows]")) {
      list.replaceChildren(...rows.filter((r) => r.total).map((r) =>
        el("li", { class: "ready-row" },
          el("span", { class: "ready-name" }, el("strong", { text: r.name }), r.weight ? el("span", { class: "ready-weight", text: `${r.weight}% of the exam` }) : null),
          meter(r.right / r.total, (r.seen - r.right) / r.total),
          el("span", { class: "ready-text", text: r.seen ? `${r.seen} of ${r.total} seen, ${r.right} right on the last try` : `${plural(r.total, "question")}, none answered yet` }))));
    }
    const domain = bank.domains.find((d) => d.id === recommend);
    for (const p of $$("[data-recommend]")) {
      p.hidden = !domain || !questions.length;
      if (!domain) continue;
      const parts = [el("span", { text: "Practise next: " }), el("strong", { text: domain.name }), el("span", { text: domain.weight ? `, ${domain.weight}% of the exam. ` : ". " })];
      // On the practice page it starts a session; elsewhere the card's own button leads there.
      if ($("[data-practice]")) parts.push(el("button", { type: "button", class: "linkish", "data-practise": `domain:${domain.id}`, text: "Practise this domain" }));
      p.replaceChildren(...parts);
    }
    // The end of a lesson: how its own questions stand.
    for (const p of $$("[data-lesson-line]")) {
      const t = tally(pool, st);
      p.textContent = t.seen ? `You know ${t.known} of ${t.total}.${t.due ? ` ${t.due} due for review.` : ""}` : `${plural(t.total, "question")} to practise. None answered yet.`;
    }
    // Days practised: a square a day, filled when it has answers, and the run in words.
    const days = activity(events);
    for (const p of $$("[data-streak]")) {
      const box = p.closest("[data-streak-box]") ?? p;
      box.hidden = !events.length;
      p.hidden = !events.length;
      if (!events.length) continue;
      const words =
        days.streak >= 2
          ? [el("strong", { text: `${days.streak} days in a row` }), days.today ? "." : ". Practise today to keep it going."]
          : days.today
            ? [el("strong", { text: "Practised today" }), `, and on ${days.active} of the last 14 days.`]
            : [`Practised on ${days.active} of the last 14 days. `, el("strong", { text: "Not yet today." })];
      p.replaceChildren(
        el("span", { class: "days", "aria-hidden": "true" }, days.days.map((d, i) => el("span", { class: `day${d.count ? " on" : ""}${i === days.days.length - 1 ? " today" : ""}` }))),
        el("span", { class: "streak-words" }, ...words));
    }
    status(`${plural(events.length, "answer")} so far.`);
    for (const span of $$("[data-mock-last]")) {
      const last = storage.get(historyKey, []).filter((h) => h.id === span.dataset.mockLast).at(-1);
      span.textContent = last ? `Last attempt: ${Math.round(last.raw * 100)}% on ${day(last.ts)}${last.scaled ? ` (estimated ${last.scaled})` : ""}${last.passed ? ", passed" : ""}.` : "";
    }
  };

  // One question: stem, scenario, and options as native radio buttons or checkboxes, each with
  // a letter (its key).
  const questionView = (q, order, { meta = [], chosen = [], onChange, scenarioOpen = true }) => {
    const multi = q.select > 1;
    const fields = el("fieldset", { class: `options${multi ? " multi" : ""}` }, el("legend", { text: multi ? `Choose ${WORDS[q.select] ?? q.select}` : "Choose one" }));
    order.forEach((o, n) => {
      const input = el("input", { type: multi ? "checkbox" : "radio", name: `q-${q.id}`, value: o.id });
      input.checked = chosen.includes(o.id);
      fields.append(el("label", { class: "option", "data-option": o.id }, input, el("span", { class: "option-key", "aria-hidden": "true", text: LETTERS[n] ?? "" }), el("span", { class: "option-text", html: o.html })));
    });
    fields.addEventListener("change", () => onChange?.($$("input:checked", fields).map((i) => i.value)));
    const scenario = q.scenario && bank.scenarios[q.scenario];
    // replaceChildren() would print a null as the text "null": only real nodes go back.
    return [
      meta.length ? el("p", { class: "q-meta" }, meta.filter(Boolean).map((text) => el("span", { text }))) : null,
      scenario ? el("details", { class: "scenario", open: scenarioOpen }, el("summary", {}, el("span", { class: "scenario-word", text: "Scenario" }), scenario.title), el("div", { class: "scenario-body", html: scenario.html.replace(/^\s*<h1\b[\s\S]*?<\/h1>/, "") })) : null,
      el("div", { class: "stem", html: q.stem }),
      fields,
    ].filter(Boolean);
  };

  // After an answer: each option says why it is right or wrong, then the lesson and the sources.
  const explain = (q, card, chosen) => {
    for (const label of $$("[data-option]", card)) {
      const o = q.options.find((x) => x.id === label.dataset.option);
      const picked = chosen.includes(o.id);
      label.classList.add(o.correct ? "is-correct" : picked ? "is-wrong" : "is-other");
      $("input", label).disabled = true;
      const tag = o.correct ? (picked ? "Right, and your answer" : "Right answer") : picked ? "Your answer" : "";
      label.append(el("span", { class: "why" }, tag ? el("strong", { class: "why-tag", text: tag }) : null, el("span", { html: o.why })));
    }
    const more = el("div", { class: "explain" });
    if (q.trap) more.append(el("p", { class: "callout trap" }, el("strong", { text: "Exam trap: " }), el("span", { html: q.trap })));
    if (q.apiDrift) more.append(el("p", { class: "callout note" }, el("strong", { text: "Today: " }), el("span", { html: q.apiDrift })));
    if (q.lessonUrl) more.append(el("p", { class: "explain-read" }, el("span", { text: "Read: " }), el("a", { href: q.lessonUrl, text: q.lessonLabel })));
    for (const s of q.sources)
      more.append(el("p", { class: "source" }, el("span", { text: "Source: " }), el("a", { href: s.url, rel: "noopener noreferrer", text: new URL(s.url).hostname + new URL(s.url).pathname }), s.quote ? el("q", { text: s.quote }) : null));
    return more;
  };

  // Keys for a question: A to E (or 1 to 5) choose, Enter does the card's main action.
  const questionKeys = (card, more = () => false) => {
    document.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || card.hidden || card.closest("[hidden]") || document.querySelector("dialog[open], :popover-open")) return;
      const tag = e.target.tagName;
      if (tag === "SELECT" || tag === "TEXTAREA" || (tag === "INPUT" && !["radio", "checkbox"].includes(e.target.type))) return;
      const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      const n = /^[1-8]$/.test(key) ? Number(key) - 1 : key.length === 1 ? LETTERS.indexOf(key) : -1;
      const input = n >= 0 ? $$(":scope > .options .option input", card)[n] : null;
      if (input && !input.disabled) {
        e.preventDefault();
        input.click();
        input.focus();
      } else if (key === "Enter" && !["BUTTON", "A", "SUMMARY"].includes(tag)) {
        const main = $("[data-main]", card);
        if (main && !main.disabled) {
          e.preventDefault();
          main.click();
        }
      } else if (more(key)) e.preventDefault();
    });
  };

  // One mark a question of the session: a tick, a cross, or a ring for the one in front of you.
  const pips = (results, total, at = -1) =>
    el("span", { class: "pips", "aria-hidden": "true" }, Array.from({ length: total }, (_, i) => el("span", { class: `pip${i < results.length ? (results[i] ? " right" : " wrong") : i === at ? " at" : ""}` })));

  const practice = () => {
    const root = $("[data-practice]");
    const card = $("[data-card]", root);
    let settings = null;
    // During a session the page shows only the question.
    const focusMode = (on) => {
      root.classList.toggle("in-session", on);
      if (on) window.scrollTo(0, 0);
    };
    const begin = ({ scope = $("[data-scope]", root).value, kind = $("[data-kind]", root).value, count = Number($("[data-count] input:checked", root).value) } = {}) => {
      settings = { scope, kind, count };
      const st = states();
      const set = practiceSet(reviewPool(questions, st), st, { count, kind, filter: (q) => inScope(scope, q) });
      card.hidden = false;
      if (!set.length) {
        card.replaceChildren(el("p", { class: "session-empty", text: { due: "Nothing is due for review here right now.", missed: "Nothing missed here: you got each one right on the last try.", new: "You have seen every question here." }[kind] ?? "No questions match." }));
        return;
      }
      focusMode(true);
      run(set, 0, [], new Set());
    };
    const leave = () => {
      focusMode(false);
      card.hidden = true;
      card.replaceChildren();
      $("[data-start]", root).focus();
    };
    const end = (set, results) => {
      const right = results.filter(Boolean).length;
      const missed = results.length - right;
      const stopped = results.length < set.length;
      card.replaceChildren(
        el("h2", { class: "session-title", text: stopped ? "Session ended" : "Session done" }),
        el("p", { class: "session-score" }, el("strong", { text: String(right) }), ` of ${results.length} right`),
        pips(results, results.length),
        missed ? el("p", { text: `${missed === 1 ? "The one you missed comes" : `The ${missed} you missed come`} back tomorrow.` }) : el("p", { text: "Nothing missed. Each of these comes back later than last time." }),
        el("p", { class: "due-line", "data-due-line": true }),
        el("div", { class: "run-row" }, el("button", { type: "button", "data-again": true, "data-main": true, text: "Practise again" }), el("button", { type: "button", class: "secondary", "data-leave": true, text: "Back to the overview" })));
      $("[data-again]", card).addEventListener("click", () => begin(settings));
      $("[data-leave]", card).addEventListener("click", leave);
      summary();
      card.focus();
    };
    const run = (set, i, results, shownScenarios) => {
      if (i >= set.length) return end(set, results);
      const q = set[i];
      const s = states().get(q.id);
      const order = shuffle(q.options);
      const domain = bank.domains.find((d) => d.id === q.domain)?.name ?? q.domain;
      const check = el("button", { type: "button", disabled: true, "data-main": true, text: "Check answer" });
      const stop = el("button", { type: "button", class: "quiet", text: "End session" });
      stop.addEventListener("click", () => (results.length ? end(set, results) : leave()));
      let chosen = [];
      const firstSight = q.scenario && !shownScenarios.has(q.scenario);
      if (q.scenario) shownScenarios.add(q.scenario);
      card.replaceChildren(
        el("div", { class: "session-bar" }, el("p", { class: "session-pos", text: `Question ${i + 1} of ${set.length}` }), pips(results, set.length, i), stop),
        ...questionView(q, order, {
          meta: [domain, `Task ${q.task}`, s.seen ? `Seen ${s.seen === 1 ? "once" : `${s.seen} times`}` : "New to you"],
          scenarioOpen: firstSight,
          onChange: (ids) => {
            chosen = ids;
            check.disabled = ids.length !== q.select;
          },
        }),
        el("div", { class: "run-row" }, check, el("span", { class: "key-hint", "aria-hidden": "true" }, el("kbd", { text: `A–${LETTERS[q.options.length - 1]}` }), " choose, ", el("kbd", { text: "Enter" }), " check")),
      );
      card.focus();
      check.addEventListener("click", () => {
        const ok = isCorrect(q, chosen);
        record([newEvent(q, ok, "practice")]);
        const back = when(states().get(q.id).due);
        const next = el("button", { type: "button", "data-main": true, text: i + 1 < set.length ? "Next question" : "See how it went" });
        next.addEventListener("click", () => run(set, i + 1, [...results, ok], shownScenarios));
        $(".pips", card).replaceWith(pips([...results, ok], set.length));
        check.closest(".run-row").replaceWith(
          el("p", { class: `verdict ${ok ? "ok" : "miss"}`, role: "status" }, el("strong", { text: ok ? "Right." : "Not quite." }), ok ? ` This one comes back ${back}.` : ` The right answer is marked. This one comes back ${back}.`),
          explain(q, card, chosen),
          el("div", { class: "run-row" }, next));
        next.focus();
      });
    };
    $("[data-start]", root).addEventListener("click", () => begin());
    root.addEventListener("click", (e) => {
      const b = e.target.closest("[data-practise]");
      if (!b) return;
      $("[data-scope]", root).value = b.dataset.practise;
      begin();
    });
    // A link from a lesson or the course map sets the page, and may start the session at once.
    const asked = readPracticeQuery(location.search);
    if (asked.scope) $("[data-scope]", root).value = asked.scope;
    if (asked.kind !== "mixed") $("[data-kind]", root).value = asked.kind;
    if (asked.go) begin({ ...asked, count: asked.count ?? undefined });
    questionKeys(card);
  };

  const mock = () => {
    const root = $("[data-mock]");
    const id = root.dataset.mock;
    const items = questions;
    const orders = new Map(items.map((q) => [q.id, shuffle(q.options)]));
    const answers = {};
    const flags = new Set();
    const total = Number(root.dataset.minutes) * 60_000;
    let at = 0, deadline = 0, timer = 0, done = false, said = "";
    const card = $("[data-card]", root);
    const grid = $("[data-mock-grid]", root);
    const clock = $("[data-mock-clock]", root);
    const drain = $("[data-mock-drain]", root);
    const confirm = $("[data-mock-confirm]", root);
    const flagButton = $("[data-mock-flag]", root);
    const complete = (q) => (answers[q.id] ?? []).length === q.select;
    // Leaving the page would lose the attempt: the browser asks first.
    const guard = (e) => e.preventDefault();

    const paintGrid = () => {
      grid.replaceChildren(...items.map((q, i) => {
        const answered = complete(q);
        const label = `Question ${i + 1}${answered ? ", answered" : ""}${flags.has(q.id) ? ", flagged" : ""}`;
        return el("button", { type: "button", class: `qcell${answered ? " answered" : ""}${flags.has(q.id) ? " flagged" : ""}${i === at ? " current" : ""}`, "aria-label": label, "aria-current": i === at ? "step" : null, "data-go": String(i), text: String(i + 1) });
      }));
      const answered = items.filter(complete).length;
      $("[data-mock-count]", root).textContent = `${answered} answered${flags.size ? `, ${flags.size} flagged` : ""}`;
      $(".qcell.current", grid)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    const show = (i) => {
      at = i;
      const q = items[i];
      $("[data-mock-pos]", root).textContent = `Question ${i + 1} of ${items.length}`;
      card.replaceChildren(...questionView(q, orders.get(q.id), {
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
      clock.replaceChildren(el("strong", { text: `${m}:${String(s).padStart(2, "0")}` }), " left");
      clock.classList.toggle("low", left < 5 * 60_000);
      drain.style.width = `${(left / total) * 100}%`;
      // Said once each, politely, for anyone not watching the clock.
      const say = left < 60_000 ? "One minute left." : left < 5 * 60_000 && total > 5 * 60_000 ? "Five minutes left." : "";
      if (say && say !== said) $("[data-mock-say]", root).textContent = said = say;
    };
    const toggleFlag = () => {
      const q = items[at];
      if (flags.has(q.id)) flags.delete(q.id);
      else flags.add(q.id);
      flagButton.setAttribute("aria-pressed", String(flags.has(q.id)));
      paintGrid();
    };
    const finish = (timeUp = false) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      removeEventListener("beforeunload", guard);
      const report = scoreForm({ exam: bank.exam, domains: bank.domains, tasks: bank.tasks }, items, answers);
      record(items.map((q) => newEvent(q, isCorrect(q, answers[q.id] ?? []), "mock")));
      const history = storage.get(historyKey, []);
      storage.set(historyKey, [...history, { id, ts: Date.now(), raw: report.raw, scaled: report.scaled, passed: report.passed }].slice(-50));
      $("[data-mock-run]", root).hidden = true;
      root.classList.remove("running");
      const out = $("[data-mock-report]", root);
      out.hidden = false;
      const pct = Math.round(report.raw * 100);
      const passPct = Math.round(bank.exam.passing.raw * 100);
      const passMark = bank.exam.passing.score ?? `${passPct}%`;
      // The pass mark's label sits under its notch, on whichever side has the room.
      const scale = el("p", { class: "score-scale" }, el("span", { class: `score-pass${passPct > 60 ? " before" : ""}`, text: `Pass mark ${passPct}%` }));
      $(".score-pass", scale).style.left = `${passPct}%`;
      out.replaceChildren(...[
        el("div", { class: `report-head ${report.passed ? "pass" : "miss"}` },
          el("h2", { id: "report-title", text: report.passed ? "Passed" : "Not passed yet" }),
          el("p", { class: "report-score" }, el("strong", { text: `${report.correct} of ${report.total}` }), ` right, ${pct}%`),
          meter(report.raw, 0, { grow: true }),
          scale,
          report.passed ? el("span", { class: "stamp", "aria-hidden": "true", text: "Passed" }) : null),
        timeUp ? el("p", { class: "notice", text: "Time ran out, so the mock was scored as it stood." }) : null,
        report.scaled !== null ? el("p", { class: "report-scaled", text: `Estimated scaled score: ${report.scaled}, against a pass mark of ${passMark}. An estimate from your share of right answers, not the vendor's formula.` }) : null,
        report.passed && root.dataset.local === "1" ? el("div", { class: "run-row" }, el("button", { type: "button", "data-run": "mark", "data-id": id, text: "Record this mock as passed" })) : null,
        el("h3", { text: "By domain" }),
        el("ul", { class: "ready-rows" }, report.domains.map((d) =>
          el("li", { class: "ready-row" },
            el("span", { class: "ready-name" }, el("strong", { text: d.name }), el("span", { class: "ready-weight", text: `${d.weight}% of the exam` })),
            meter(d.correct / d.total, (d.total - d.correct) / d.total),
            el("span", { class: "ready-text", text: `${d.correct} of ${d.total} right` })))),
        report.weakest.length ? el("h3", { text: "Weakest task statements" }) : null,
        report.weakest.length ? el("ul", { class: "weakest" }, report.weakest.slice(0, 6).map((t) => el("li", {}, el("strong", { text: t.task }), ` ${t.text} `, el("span", { class: "weakest-score", text: `${t.correct} of ${t.total}` }), t.lessons.length ? el("span", { class: "weakest-read" }, "Read: ", ...t.lessons.flatMap((l, n) => [n ? ", " : "", el("a", { href: l.url, text: l.label })])) : null))) : null,
        report.missed.length ? el("h3", { text: `What you missed (${report.missed.length})` }) : null,
        ...report.missed.map((qid) => {
          const q = byId.get(qid);
          const box = el("div", { class: "missed" }, ...questionView(q, orders.get(q.id), { chosen: answers[q.id] ?? [], scenarioOpen: false }));
          box.append(explain(q, box, answers[q.id] ?? []));
          return el("details", { class: "missed-q" }, el("summary", { text: q.stem.replace(/<[^>]+>/g, "").slice(0, 120) }), box);
        }),
        el("div", { class: "run-row" }, el("a", { class: "button secondary", href: "/practice", text: "Back to practice" }), el("button", { type: "button", class: "secondary", "data-retake": true, text: "Take it again" })),
      ].filter(Boolean));
      if (report.passed) $(".report-head", out).classList.add("just-passed");
      $("[data-retake]", out).addEventListener("click", () => location.reload());
      out.focus();
      window.scrollTo(0, 0);
    };
    $("[data-mock-start]", root).addEventListener("click", () => {
      $("[data-mock-intro]", root).hidden = true;
      $("[data-mock-run]", root).hidden = false;
      root.classList.add("running");
      deadline = Date.now() + total;
      addEventListener("beforeunload", guard);
      tick();
      timer = setInterval(tick, 1000);
      show(0);
      card.focus();
    });
    grid.addEventListener("click", (e) => {
      const b = e.target.closest("[data-go]");
      if (b) show(Number(b.dataset.go));
    });
    const move = (step) => {
      const to = at + step;
      if (to < 0 || to >= items.length) return;
      show(to);
      card.focus();
    };
    $("[data-mock-prev]", root).addEventListener("click", () => move(-1));
    $("[data-mock-next]", root).addEventListener("click", () => move(1));
    flagButton.addEventListener("click", toggleFlag);
    $("[data-mock-submit]", root).addEventListener("click", () => {
      const open = items.filter((q) => !complete(q)).length;
      if (!open || confirm.dataset.armed) return finish();
      // Asks once more in place, instead of a browser dialog.
      confirm.dataset.armed = "1";
      confirm.hidden = false;
      confirm.textContent = `${open} question${open === 1 ? " has" : "s have"} no complete answer and will count as wrong. Select “Finish and score” again to score it now.`;
      setTimeout(() => delete confirm.dataset.armed, 8000);
    });
    // n and p move between questions, f flags this one.
    questionKeys(card, (key) => {
      if (done || !deadline) return false;
      if (key === "N") move(1);
      else if (key === "P") move(-1);
      else if (key === "F") toggleFlag();
      else return false;
      return true;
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
