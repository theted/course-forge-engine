// Question practice in the browser: what to practise next, spaced review sessions, timed mock exams,
// readiness you can press, and export/import of answers. The page carries the bank as JSON (#bank);
// answers are kept in localStorage, and on the local app also sent to this machine's answer log.
import { activity, bookmark, inScope, isCorrect, mergeEvents, newEvent, practiceHref, practiceSet, readiness, readPracticeQuery, reopen, reviewPool, reviewState, scoreForm, seeded, sessionSize, shuffle, tally, tallyBy } from "/assets/practice.mjs";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const MINUTE = 60_000;
const DAY = 86_400_000;
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight"];
const LETTERS = "ABCDEFGH";
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const list = (words) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);
const percent = (share) => `${Math.round(share * 100)}%`;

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

/** Replaces a node's children; like el(), it leaves out null and false (replaceChildren would print them). */
const put = (node, ...children) => node.replaceChildren(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));

const day = (ts) => new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const when = (ts, now = Date.now()) => {
  const days = Math.round((ts - now) / DAY);
  if (ts <= now) return "now";
  if (days <= 0) return "later today";
  if (days === 1) return "tomorrow";
  return days < 14 ? `in ${days} days` : `on ${day(ts)}`;
};
const ago = (ts, now = Date.now()) => {
  const minutes = Math.round((now - ts) / MINUTE);
  if (minutes < 2) return "a moment ago";
  if (minutes < 90) return `${minutes} minutes ago`;
  return minutes < 36 * 60 ? `${Math.round(minutes / 60)} hours ago` : `on ${day(ts)}`;
};
const clock = (ms) => `${Math.floor(ms / MINUTE)}:${String(Math.floor((ms % MINUTE) / 1000)).padStart(2, "0")}`;
const span = (secs) => (secs < 100 ? plural(secs, "second") : secs % 60 ? `${Math.floor(secs / 60)} min ${secs % 60} s` : plural(secs / 60, "minute"));
/** The start of a question as plain text, for a folded row. */
const clip = (html, max = 110) => {
  const text = el("div", { html }).textContent.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, "").replace(/[\s.,;:]+$/, "")}…` : text;
};

// Milliseconds this page has been in view: a clock that stops while the tab is hidden, so a question
// left open over lunch doesn't count against the learner's pace.
const inView = (() => {
  let hidden = 0;
  let since = document.hidden ? performance.now() : null;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) since = performance.now();
    else if (since !== null) {
      hidden += performance.now() - since;
      since = null;
    }
  });
  return () => (since ?? performance.now()) - hidden;
})();

/**
 * Docks a sheet under whatever sticks above it. The sheet is at least as tall as the room that is
 * left, so the action bar along its bottom edge stays where it is from question to question, and an
 * explanation opens into the sheet instead of pushing the page. Returns rise(), which brings the
 * sheet's top back under the bars.
 */
const dock = (sheet, bars = []) => {
  const top = () => {
    const stuck = [$(".site"), ...bars].filter((bar) => bar && getComputedStyle(bar).position === "sticky");
    return Math.max(0, ...stuck.map((bar) => (parseFloat(getComputedStyle(bar).top) || 0) + bar.offsetHeight)) + 12;
  };
  return () => {
    const under = top();
    // On the root, so what sticks beside the sheet (a scenario, the answer grid) can use it too.
    document.documentElement.style.setProperty("--dock-top", `${under}px`);
    window.scrollTo({ top: Math.max(0, Math.round(sheet.getBoundingClientRect().top + window.scrollY - under)), behavior: "instant" });
  };
};

const start = (bank) => {
  const keys = {
    reviews: `cf.${bank.slug}.reviews`,
    mocks: `cf.${bank.slug}.mocks`,
    session: `cf.${bank.slug}.session`,
    prefs: `cf.${bank.slug}.practice`,
    attempt: (id) => `cf.${bank.slug}.mock.${id}`,
    report: (id) => `cf.${bank.slug}.mock.${id}.report`,
  };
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
    drop(k) {
      try {
        localStorage.removeItem(k);
      } catch {
        // Nothing was kept, so there is nothing to drop.
      }
    },
  };
  const questions = bank.questions;
  const byId = new Map(questions.map((q) => [q.id, q]));
  const onPractice = Boolean($("[data-practice]"));
  let events = mergeEvents(bank.events, storage.get(keys.reviews, []));
  storage.set(keys.reviews, events);
  // While a session or a mock runs, the overview behind it isn't redrawn at every answer.
  let busy = false;

  const send = async (batch) => {
    if (!bank.save || !batch.length) return;
    try {
      await fetch(bank.save, { method: "POST", headers: { "content-type": "application/json", "x-study-csrf": csrf }, body: JSON.stringify({ events: batch }) });
    } catch {
      // Kept in this browser; the next page load offers them again.
    }
  };
  // Answers this browser holds that the machine's log lacks, such as ones given while offline.
  if (bank.save) {
    const known = new Set(bank.events.map((e) => e.eid));
    send(events.filter((e) => !known.has(e.eid) && byId.has(e.qid)));
  }
  const status = (text) => {
    const p = $("[data-io-status]");
    if (p) p.textContent = text;
  };
  // Once the browser refuses to keep something, a line at the top of the page says so and stays, and
  // leaving in the middle of a session or a mock asks first.
  const unsaved = () => {
    if ($("[data-unsaved]")) return;
    const way = bank.save ? "Your answers still go to the log on this machine, but a session or mock exam can't be picked up after a reload." : "Finish what you are doing without leaving this page, then export your answers from the practice page.";
    const seen = el("button", { type: "button", class: "secondary", text: "Got it" });
    const box = el("div", { class: "notice unsaved new", role: "alert", "data-unsaved": true }, el("p", { text: `This browser can't save (its storage is full or blocked). ${way}` }), seen);
    seen.addEventListener("click", () => {
      box.classList.remove("new");
      seen.remove();
      $(".practice.in-session [data-card], .mock.running [data-card]")?.focus({ preventScroll: true });
    });
    $("main").prepend(box);
    addEventListener("beforeunload", (e) => {
      if (busy) e.preventDefault();
    });
  };
  const save = (k, v) => {
    const kept = storage.set(k, v);
    if (!kept) unsaved();
    return kept;
  };
  const record = (batch) => {
    // Another tab may have stored answers since this page loaded: add to them, never write over them.
    events = mergeEvents(events, storage.get(keys.reviews, []), batch);
    save(keys.reviews, events);
    send(batch);
    if (!busy) paint();
  };
  addEventListener("storage", (e) => {
    if (e.key !== keys.reviews) return;
    events = mergeEvents(events, storage.get(keys.reviews, []));
    if (!busy) paint();
  });
  const states = () => reviewState(events, questions);
  // How many questions a session takes: the learner's last choice, kept in this browser.
  const size = () => sessionSize(storage.get(keys.prefs, {}).count);
  const taskText = (id) => (bank.tasks?.[id] ?? "").replace(/\.$/, "");
  const passRaw = bank.exam?.passing?.raw ?? null;

  // A measure against its mark: the share known, the share missed, and (as a notch) the pass mark.
  // Widths are set through the CSSOM, which the page's CSP allows.
  const meter = (right, wrong, { notch = passRaw, grow = false, extra = 0 } = {}) => {
    const part = (cls, share) => {
      const bar = el("span", { class: cls });
      const width = `${Math.round(share * 1000) / 10}%`;
      if (grow) requestAnimationFrame(() => requestAnimationFrame(() => (bar.style.width = width)));
      else bar.style.width = width;
      return bar;
    };
    const mark = notch ? el("span", { class: "meter-notch" }) : null;
    if (mark) mark.style.left = `${notch * 100}%`;
    return el("span", { class: "meter", "aria-hidden": "true" }, part("meter-right", right), extra > 0 ? part("meter-best", extra) : null, part("meter-wrong", wrong), mark);
  };
  const standing = (t) => meter(t.total ? t.known / t.total : 0, t.total ? (t.seen - t.known) / t.total : 0);

  // ---- What to practise next ----

  // The task statement the learner knows least of what they have seen of it. One or two answers say
  // little, so it takes three, or all the questions of a task that has fewer.
  const weakestTask = (pool, st) => {
    const rows = [...tallyBy(pool, st, (q) => q.task)].map(([task, t]) => ({ task, ...t })).filter((t) => t.seen >= Math.min(3, Math.max(2, t.total)) && t.known < t.seen);
    rows.sort((a, b) => a.known / a.seen - b.known / b.seen || b.seen - b.known - (a.seen - a.known) || (a.task < b.task ? -1 : 1));
    return rows[0] ?? null;
  };

  /**
   * What one press can start now, the most useful first: the reviews that are due, the ones to win
   * back, new questions, the weakest task statement. Each has a real count; an empty one is left out.
   */
  const choices = (st = states(), n = size()) => {
    const pool = reviewPool(questions, st);
    const t = tally(pool, st);
    const take = (count, one, all, some) => (count === 1 ? one : count <= n ? all(count) : some(n));
    const lost = t.missed + t.guessed;
    const weak = weakestTask(pool, st);
    const out = [];
    if (t.due)
      out.push({ id: "due", figure: t.due, words: "due for review", note: "You have seen these before, and their time has come round. The longest overdue come first.", brief: "Seen before; their time has come round.", go: take(t.due, "Review it", (c) => `Review all ${c}`, (c) => `Review ${c} of them`), ask: { kind: "due" } });
    if (lost)
      out.push({ id: "missed", figure: lost, words: t.guessed ? "missed or guessed, to win back" : "missed, to win back", note: "Wrong or unsure on the last try. Get one right now and it counts as known.", brief: "Wrong or unsure on the last try.", go: take(lost, "Win it back", (c) => `Win back all ${c}`, (c) => `Win back ${c} of them`), ask: { kind: "missed" } });
    if (t.fresh)
      out.push({ id: "new", figure: t.fresh, words: t.seen ? "new to you" : "questions to practise", note: t.seen ? "Not seen yet, mixed across the exam." : "None answered yet. Start anywhere: the mix follows the exam.", brief: "Not seen yet, mixed across the exam.", go: take(t.fresh, "Try it", (c) => `Try all ${c}`, (c) => (t.seen ? `Try ${c} new ones` : `Start with ${c}`)), ask: { kind: "new" } });
    if (weak)
      out.push({ id: "weak", figure: weak.task, words: "is your weakest task statement", note: `${taskText(weak.task)}. You know ${weak.known} of the ${weak.seen} you have seen there.`, brief: `${taskText(weak.task)}: you know ${weak.known} of ${weak.seen}.`, go: `Practise task ${weak.task}`, ask: { scope: `task:${weak.task}` } });
    const seen = pool.filter((q) => st.get(q.id).seen);
    const next = seen.length ? when(Math.min(...seen.map((q) => st.get(q.id).due))) : null;
    if (!out.length && pool.length)
      out.push({ id: "any", figure: null, words: "Nothing is due", note: `You know every question here. The next review is ${next}.`, brief: "", go: "Practise anyway", ask: {} });
    // Said under the first choice when it isn't the reviews: the learner may wonder where they went.
    const calm = seen.length && !t.due && out[0]?.id !== "any" ? `Nothing is due right now. The next review is ${next}.` : "";
    return { list: out, calm, tally: t };
  };

  // Something to press that starts a session: a button on the practice page, a link into it elsewhere.
  const starter = (ask, attrs, ...children) =>
    onPractice
      ? el("button", { type: "button", "data-ask": JSON.stringify(ask), ...attrs }, ...children)
      : el("a", { href: practiceHref({ scope: ask.scope ?? "", kind: ask.kind ?? "mixed", count: ask.count ?? size(), go: true }), ...attrs }, ...children);

  /** The session this browser kept, with its questions, or null: none, too old, or a question changed. */
  const keptSession = () => {
    const saved = reopen(storage.get(keys.session, null), byId);
    if (saved && Array.isArray(saved.results) && saved.results.length <= saved.items.length) return saved;
    // The practice page knows every question, so what it can't reopen is stale: let it go.
    if (onPractice) storage.drop(keys.session);
    return null;
  };
  const sessionWords = (saved) => {
    const done = saved.results.length;
    const right = saved.results.filter((r) => r.ok).length;
    const what = saved.ask?.label ? `A session of ${saved.ask.label}` : "A session";
    if (done >= saved.items.length) return { title: "Your session is finished", note: `${what}, started ${ago(saved.t0)}: all ${done} answered, ${right} right.`, go: "See how it went" };
    return { title: `Question ${done + 1} of ${saved.items.length} is waiting`, note: `${what}, started ${ago(saved.t0)}${done ? `: ${right} of ${done} right so far` : ""}.`, go: "Pick up where you left off" };
  };

  const figure = (c) => (c.figure === null ? null : el("strong", { class: "choice-n", text: String(c.figure) }));
  // The first choice as a line to read: its count, where it has one, then its words.
  const title = (c) => el("p", { class: "choice-title" }, figure(c), c.figure === null ? null : " ", el("span", { class: "choice-words", text: c.words }));
  const choiceRow = (c) =>
    el("li", {}, starter(c.ask, { class: "choice" }, figure(c), el("span", { class: "choice-text" }, el("span", { class: "choice-name", text: c.words }), c.brief ? el("span", { class: "choice-note", text: c.brief }) : null), el("span", { class: "choice-go", "aria-hidden": "true" })));

  // The overview's first block: one choice in the highlighter, the others a press away.
  const paintToday = () => {
    const box = $("[data-choices]");
    if (!box) return;
    const { list: all, calm } = choices();
    const saved = keptSession();
    const [first, ...rest] = all;
    const hero = saved
      ? (() => {
          const words = sessionWords(saved);
          return [
            el("p", { class: "choice-title" }, el("span", { class: "choice-words", text: words.title })),
            el("p", { class: "choice-lede", text: words.note }),
            el("p", { class: "run-row" }, el("button", { type: "button", "data-resume": true, "data-main": true, text: words.go }), el("button", { type: "button", class: "linkish", "data-discard": true, text: "Discard it" })),
          ];
        })()
      : first
        ? [
            title(first),
            el("p", { class: "choice-lede", text: first.note }),
            calm ? el("p", { class: "choice-calm", text: calm }) : null,
            el("p", { class: "run-row" }, starter(first.ask, { class: first.id === "any" ? "secondary" : null, "data-main": true, text: first.go })),
          ]
        : [el("p", { class: "due-line", text: "No questions to practise yet." })];
    const others = saved ? all : rest;
    put(box,
      el("div", { class: "choice-main" }, ...hero),
      others.length ? el("ul", { class: "choice-list", "aria-label": saved ? "Or start something new" : "Other good choices" }, others.filter((c) => c.id !== "any").map(choiceRow)) : null,
    );
  };

  // The dashboard's card: the same first choice, as a link into the practice page.
  const paintCardNext = () => {
    const box = $("[data-card-next]");
    if (!box) return;
    const { list: all, calm } = choices();
    const saved = keptSession();
    const [first, ...rest] = all;
    if (!first) return;
    const lead = saved && saved.results.length < saved.items.length
      ? [el("p", { class: "choice-title" }, el("span", { class: "choice-words", text: sessionWords(saved).title })), el("p", { class: "run-row" }, el("a", { class: "button secondary", href: "/practice#resume", text: "Pick up where you left off" }))]
      : [
          title(first),
          calm ? el("p", { class: "choice-calm", text: calm }) : null,
          el("p", { class: "run-row" }, starter(first.ask, { class: "button secondary", text: first.go }), el("a", { class: "card-all", href: "/practice", text: "All practice" })),
        ];
    const others = (saved ? all : rest).filter((c) => c.id !== "any" && c.id !== "weak");
    put(box, ...lead, others.length ? el("ul", { class: "choice-list", "aria-label": "Other good choices" }, others.map(choiceRow)) : null);
  };

  // The end of a lesson: how its own questions stand, and the press that fits.
  const paintLesson = () => {
    const box = $("[data-lesson-practice]");
    if (!box) return;
    const st = states();
    const own = reviewPool(questions, st);
    const t = tally(own, st);
    const scope = `lesson:${box.dataset.lessonPractice}`;
    const count = Math.min(t.total, 10);
    const lost = t.missed + t.guessed;
    const seen = own.filter((q) => st.get(q.id).seen);
    const words = !t.seen
      ? `${capital(plural(t.total, "question"))} on what you have just read. None answered yet.`
      : `You know ${t.known} of ${t.total}.${t.due ? ` ${capital(plural(t.due, "review"))} ${t.due === 1 ? "is" : "are"} due.` : lost ? ` ${capital(WORDS[lost] ?? String(lost))} to win back.` : t.fresh ? ` ${capital(WORDS[t.fresh] ?? String(t.fresh))} not seen yet.` : ` The next review is ${when(Math.min(...seen.map((q) => st.get(q.id).due)))}.`}`;
    put($("[data-lesson-stand]", box), standing(t), el("p", { class: "lesson-practice-line", text: words }));
    const link = (ask, cls, text) => el("a", { class: cls, href: practiceHref({ scope, count, go: true, ...ask }), text });
    const all = t.known === t.total && !t.due;
    put($("[data-lesson-go]", box), 
      t.due && t.seen ? link({ kind: "due" }, "button", t.due === 1 ? "Review the one that is due" : `Review the ${t.due} that are due`) : link({}, all ? "button secondary" : "button", !t.seen ? (t.total === 1 ? "Try its question" : `Try ${count === t.total ? `its ${count}` : count} questions`) : all ? "Practise them again" : "Practise this lesson"),
      t.due && t.seen && t.due < t.total ? link({}, "button secondary", "Practise this lesson") : null,
    );
  };

  // Where the learner stands, as rows to press: each exam domain with its task statements, each
  // course module with its lessons.
  const KINDS = {
    mixed: { says: "Reviews that are due come first, then new questions.", none: "No questions", count: (t) => t.total, go: () => "Practise" },
    due: { says: "Only reviews whose time has come round.", none: "None due", count: (t) => t.due, go: (n) => `${n} due` },
    missed: { says: "Only what you missed or guessed on the last try.", none: "None missed", count: (t) => t.missed + t.guessed, go: (n) => `${n} to win back` },
    new: { says: "Only questions you have not seen yet.", none: "None new", count: (t) => t.fresh, go: (n) => `${n} new` },
  };
  const paintWhere = () => {
    const root = $("[data-practice]");
    if (!root) return;
    const st = states();
    const pool = reviewPool(questions, st);
    const kind = $("[data-kind] input:checked", root)?.value ?? "mixed";
    const K = KINDS[kind];
    $("[data-kind-says]", root).textContent = K.says;
    // How far along, in a line: questions seen and known, and the best mock against the pass mark.
    const all = tally(pool, st);
    const held = pool.filter((q) => q.pool === "mock").length;
    const best = Math.max(-1, ...storage.get(keys.mocks, []).map((h) => (typeof h?.raw === "number" ? h.raw : -1)));
    const sum = $("[data-where-sum]", root);
    sum.hidden = !all.seen;
    sum.textContent = [
      `You have seen ${all.seen} of ${plural(all.total, "question")} and know ${all.known}.`,
      held ? `${held} of the ${all.total} ${held === 1 ? "has" : "have"} come in from mock exams you have taken.` : "",
      !passRaw || !Object.keys(bank.forms ?? {}).length ? "" : best < 0 ? held ? `The pass mark is ${percent(passRaw)}.` : `You have not taken a mock exam yet; the pass mark is ${percent(passRaw)}.` : `Your best mock exam is ${percent(best)}, ${best >= passRaw ? "over" : "under"} the pass mark of ${percent(passRaw)}.`,
    ].filter(Boolean).join(" ");
    const text = (t) => (t.seen ? `${t.seen} of ${t.total} seen, ${t.known} known` : `${plural(t.total, "question")}, none answered yet`);
    const press = (scope, t) => {
      const n = K.count(t);
      return el("button", { type: "button", class: "secondary where-go", "data-ask": JSON.stringify({ scope, kind }), disabled: !n, text: n ? K.go(n) : K.none });
    };
    const sub = (scope, id, name, t) => {
      const n = K.count(t);
      return el("li", {}, el("button", { type: "button", class: "where-sub", "data-ask": JSON.stringify({ scope, kind }), disabled: !n },
        id ? el("span", { class: "sub-id", text: id }) : null,
        el("span", { class: "sub-name", text: name }),
        standing(t),
        el("span", { class: "sub-count", text: kind === "mixed" ? (t.seen ? `${t.known} of ${t.total} known` : `${t.total} new`) : n ? K.go(n) : K.none })));
    };
    const row = ({ scope, name, aside, tag, t, subs, subsWord }) =>
      el("li", { class: "where-row", "data-scope": scope },
        el("div", { class: "where-top" }, el("span", { class: "ready-name" }, el("strong", { text: name }), aside ? el("span", { class: "ready-weight", text: aside }) : null, tag ? el("span", { class: "where-tag", text: tag }) : null), press(scope, t)),
        standing(t),
        el("span", { class: "ready-text", text: text(t) }),
        subs.length ? el("details", { class: "where-more" }, el("summary", { text: plural(subs.length, subsWord) }), el("ul", { class: "where-subs" }, subs)) : null);
    const open = new Set($$(".where-more[open]", root).map((d) => d.closest("[data-scope]").dataset.scope));
    const byTask = tallyBy(pool, st, (q) => q.task);
    const byLesson = tallyBy(pool, st, (q) => q.lesson);
    const { rows, recommend } = readiness(bank.domains, pool, st);
    const domains = rows.filter((r) => r.total).map((r) => {
      const own = pool.filter((q) => q.domain === r.id);
      const tasks = Object.keys(bank.tasks).filter((id) => own.some((q) => q.task === id));
      return row({
        scope: `domain:${r.id}`, name: r.name, aside: r.weight ? `${r.weight}% of the exam` : null, tag: r.id === recommend && rows.length > 1 && r.seen ? "Most to gain here" : null, t: tally(own, st),
        subs: tasks.map((id) => sub(`task:${id}`, id, taskText(id), byTask.get(id))), subsWord: "task statement",
      });
    });
    const modules = bank.modules.filter((m) => pool.some((q) => q.module === m.id)).map((m) =>
      row({
        scope: `module:${m.id}`, name: m.title, aside: `Module ${m.id}`, t: tally(pool.filter((q) => q.module === m.id), st),
        subs: m.lessons.filter((l) => byLesson.has(l.path)).map((l) => sub(`lesson:${l.path}`, null, l.title, byLesson.get(l.path))), subsWord: "lesson",
      }));
    put($('[data-where="domains"]', root), ...domains);
    put($('[data-where="modules"]', root), ...modules);
    for (const d of $$(".where-more", root)) d.open = open.has(d.closest("[data-scope]").dataset.scope);
    const by = $("[data-by] input:checked", root)?.value ?? "domains";
    for (const ul of $$("[data-where]", root)) ul.hidden = ul.dataset.where !== by;
  };

  // The dashboard's small bars: one line a domain.
  const paintReady = () => {
    const lists = $$("[data-ready-rows]");
    if (!lists.length) return;
    const st = states();
    const { rows } = readiness(bank.domains, reviewPool(questions, st), st);
    for (const ul of lists)
      put(ul, ...rows.filter((r) => r.total).map((r) =>
        el("li", { class: "ready-row" }, el("span", { class: "ready-name" }, el("strong", { text: r.name })), meter(r.right / r.total, (r.seen - r.right) / r.total), el("span", { class: "vh", text: `${r.right} of ${r.total} known` }))));
    for (const p of $$("[data-ready-note]")) p.hidden = !rows.some((r) => r.total);
  };

  // Days practised: a square a day, filled when it has answers, and the run in words. It says what
  // was done, never what was not.
  const paintStreak = () => {
    const days = activity(events);
    for (const p of $$("[data-streak]")) {
      const box = p.closest("[data-streak-box]") ?? p;
      box.hidden = !events.length;
      p.hidden = !events.length;
      if (!events.length) continue;
      const words =
        days.streak >= 2
          ? [el("strong", { text: `${days.streak} days in a row` }), days.today ? "." : `. Today would make it ${days.streak + 1}.`]
          : days.today
            ? [el("strong", { text: "Practised today" }), days.active > 1 ? `, and on ${days.active} of the last 14 days.` : "."]
            : [`Practised on ${days.active} of the last 14 days.`];
      put(p,
        el("span", { class: "days", "aria-hidden": "true" }, days.days.map((d, i) => el("span", { class: `day${d.count ? " on" : ""}${i === days.days.length - 1 ? " today" : ""}` }))),
        el("span", { class: "streak-words" }, ...words));
    }
  };

  // ---- Mock exams: where each one stands ----
  const attempts = (id) => storage.get(keys.mocks, []).filter((h) => h && h.id === id && typeof h.raw === "number");
  /**
   * A mock attempt this browser kept, or null: none, or the mock's questions have changed since. It
   * may be past its deadline: then it is to be scored, unless nothing in it was answered.
   */
  const keptAttempt = (id) => {
    const saved = reopen(storage.get(keys.attempt(id), null), byId, { maxAge: 30 * DAY });
    if (!saved || typeof saved.deadline !== "number" || !saved.answers || typeof saved.answers !== "object") return null;
    const form = bank.forms?.[id] ?? [];
    return saved.items.length === form.length && saved.items.every((q, i) => q.id === form[i]) ? saved : null;
  };
  /** The last scored attempt, with its answers, so that its report can be read again; or null. */
  const keptReport = (id) => {
    const saved = reopen(storage.get(keys.report(id), null), byId, { maxAge: Infinity });
    return saved && typeof saved.at === "number" && saved.answers && typeof saved.answers === "object" ? saved : null;
  };
  const begun = (answers) => Object.values(answers).some((ids) => ids.length > 0);
  // The last result as a bar against the pass mark, and how far the best one reached.
  const mockStanding = (past) => {
    const last = past.at(-1);
    const best = past.reduce((a, b) => (b.raw > a.raw ? b : a));
    const passed = past.some((h) => h.passed);
    return [
      meter(last.raw, 0, { extra: best.raw - last.raw }),
      el("p", { class: "mock-words" },
        el("span", { class: `mock-state ${passed ? "pass" : "open"}`, text: passed ? "Passed" : "Not passed yet" }),
        ` Last: ${percent(last.raw)} on ${day(last.ts)}.`,
        past.length > 1 ? ` Best: ${percent(best.raw)}${best === last ? ", this one" : ""}.` : ""),
    ];
  };
  const paintMocks = () => {
    for (const box of $$("[data-mock-last]")) {
      const id = box.dataset.mockLast;
      const past = attempts(id);
      const kept = keptAttempt(id);
      const saved = kept && (kept.deadline > Date.now() || begun(kept.answers)) ? kept : null;
      const under = saved
        ? el("p", { class: "mock-under" }, saved.deadline > Date.now() ? `An attempt is under way, with ${plural(Math.max(1, Math.round((saved.deadline - Date.now()) / MINUTE)), "minute")} left. ` : "Time ran out on an attempt. ", el("a", { href: `/mock/${id}`, text: saved.deadline > Date.now() ? "Go on with it" : "See its score" }))
        : null;
      const report = past.length && keptReport(id) ? el("p", { class: "mock-again" }, el("a", { href: `/mock/${id}#report`, text: "See the last report" })) : null;
      put(box, past.length ? mockStanding(past) : el("p", { class: "mock-words", text: "Not taken yet." }), report, under);
    }
  };

  const paint = () => {
    paintToday();
    paintWhere();
    paintCardNext();
    paintLesson();
    paintReady();
    paintStreak();
    paintMocks();
    status(`${plural(events.length, "answer")} so far.`);
  };

  // ---- A question ----

  /**
   * One question: scenario, stem, and options as native radio buttons or checkboxes, each with a
   * letter (its key) and a control that rules it out. `live` marks the one the keys act on.
   */
  const questionView = (q, order, { meta = [], chosen = [], struck = new Set(), live = false, scenarioOpen = true, onChange, onStrike } = {}) => {
    const multi = q.select > 1;
    const left = el("span", { class: "pick-left" });
    const fields = el("fieldset", { class: `options${multi ? " multi" : ""}`, "data-live": live },
      el("legend", {}, el("span", { class: "pick", text: multi ? `Choose ${WORDS[q.select] ?? q.select}` : "Choose one" }), multi ? left : null));
    const picked = () => $$("input:checked", fields).map((i) => i.value);
    const strike = (row, on) => {
      row.classList.toggle("struck", on);
      const button = $(".strike", row);
      button?.setAttribute("aria-pressed", String(on));
      button?.setAttribute("aria-label", `${on ? "Bring back" : "Rule out"} ${row.dataset.letter}`);
      $(".struck-word", row).textContent = on ? " (ruled out)" : "";
    };
    const count = () => {
      const n = picked().length;
      left.textContent = n > q.select ? `${n} picked: ${WORDS[n - q.select] ?? n - q.select} too many` : n === q.select ? `${n === 2 ? "both" : `all ${WORDS[n] ?? n}`} picked` : n ? `${n} picked, ${WORDS[q.select - n] ?? q.select - n} more to pick` : "";
      fields.classList.toggle("over", n > q.select);
    };
    order.forEach((o, n) => {
      const letter = LETTERS[n] ?? "";
      const input = el("input", { type: multi ? "checkbox" : "radio", name: `q-${q.id}${live ? "" : "-shown"}`, value: o.id });
      input.checked = chosen.includes(o.id);
      const row = el("div", { class: "option", "data-option": o.id, "data-letter": letter },
        el("label", { class: "option-pick" }, input, el("span", { class: "option-key", "aria-hidden": "true", text: letter }), el("span", { class: "option-text" }, el("span", { html: o.html }), el("span", { class: "vh struck-word" }))),
        onStrike ? el("button", { type: "button", class: "strike", tabindex: "-1", "aria-pressed": "false", title: `Rule out, or bring back (Shift+${letter})` }) : null);
      strike(row, struck.has(o.id));
      fields.append(row);
    });
    // Ruling out is a note to yourself: choosing a ruled-out option brings it back.
    const toggle = (row) => {
      if ($("input", row).disabled) return;
      const on = !row.classList.contains("struck");
      strike(row, on);
      onStrike?.(row.dataset.option, on);
    };
    fields.addEventListener("click", (e) => {
      const button = e.target.closest(".strike");
      if (button) toggle(button.closest(".option"));
    });
    if (onStrike)
      fields.addEventListener("contextmenu", (e) => {
        const row = e.target.closest(".option");
        if (!row || $("input", row).disabled) return;
        e.preventDefault();
        toggle(row);
      });
    fields.addEventListener("change", (e) => {
      const row = e.target.closest(".option");
      if (e.target.checked && row.classList.contains("struck")) toggle(row);
      count();
      onChange?.(picked());
    });
    count();
    const scenario = q.scenario && bank.scenarios[q.scenario];
    return el("div", { class: `q-body${scenario ? " has-scenario" : ""}`, "data-question": q.id },
      scenario ? el("details", { class: "scenario", open: scenarioOpen }, el("summary", {}, el("span", { class: "scenario-word", text: "Scenario" }), scenario.title.replace(/^Scenario\s*\d*:\s*/i, "")), el("div", { class: "scenario-body", html: scenario.html.replace(/^\s*<h1\b[\s\S]*?<\/h1>/, "") })) : null,
      el("div", { class: "q-main" },
        meta.length ? el("p", { class: "q-meta" }, meta.filter(Boolean).map((text) => el("span", { text }))) : null,
        el("div", { class: "stem", html: q.stem }),
        fields));
  };
  // Beside the question when the sheet is wide enough, the scenario stays open: there is room.
  const settleScenario = (sheet) => {
    const body = $(".q-body.has-scenario", sheet);
    if (body && getComputedStyle(body).gridTemplateColumns.split(" ").length > 1) $(".scenario", body).open = true;
  };

  // After an answer: each option says why it is right or wrong, then the lesson and the sources.
  const explain = (q, root, chosen) => {
    for (const row of $$(".option", root)) {
      const o = q.options.find((x) => x.id === row.dataset.option);
      const picked = chosen.includes(o.id);
      const struck = row.classList.contains("struck");
      row.classList.add(o.correct ? "is-correct" : picked ? "is-wrong" : "is-other");
      // A right answer that was ruled out is shown plainly again; a wrong one stays struck.
      if (o.correct) row.classList.remove("struck");
      $("input", row).disabled = true;
      $(".strike", row)?.remove();
      const tag = o.correct ? (picked ? "Right, and your answer" : struck ? "Right answer, which you had ruled out" : "Right answer") : picked ? "Your answer" : struck ? "Ruled out" : "";
      row.append(el("div", { class: "why" }, tag ? el("strong", { class: "why-tag", text: tag }) : null, el("span", { html: o.why })));
    }
    const more = el("div", { class: "explain" });
    if (q.trap) more.append(el("p", { class: "callout trap" }, el("strong", { text: "Exam trap: " }), el("span", { html: q.trap })));
    if (q.apiDrift) more.append(el("p", { class: "callout note" }, el("strong", { text: "Today: " }), el("span", { html: q.apiDrift })));
    if (q.lessonUrl) more.append(el("p", { class: "explain-read" }, el("span", { text: "Read: " }), el("a", { href: q.lessonUrl, text: q.lessonLabel })));
    for (const s of q.sources)
      more.append(el("p", { class: "source" }, el("span", { text: "Source: " }), el("a", { href: s.url, rel: "noopener noreferrer", text: new URL(s.url).hostname + new URL(s.url).pathname }), s.quote ? el("q", { text: s.quote }) : null));
    return more;
  };
  // A question after the fact, folded: what was asked, what was chosen, what is right and why.
  const lookBack = (q, order, chosen, { state, tag }) => {
    const view = questionView(q, order, { chosen, scenarioOpen: false });
    $(".q-main", view).append(explain(q, view, chosen));
    return el("details", { class: "missed-q" }, el("summary", {}, el("span", { class: `pip ${state}`, "aria-hidden": "true" }), el("span", { class: "missed-stem", text: clip(q.stem) }), el("span", { class: "missed-tag", text: tag })), el("div", { class: "missed" }, view));
  };

  // Keys for a question: A to E (or 1 to 5) choose, Shift and a letter rules out, Enter does the
  // sheet's main action.
  const questionKeys = (sheet, more = () => false) => {
    document.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || sheet.hidden || sheet.closest("[hidden]") || document.querySelector("dialog[open], :popover-open")) return;
      const tag = e.target.tagName;
      if (tag === "SELECT" || tag === "TEXTAREA" || (tag === "INPUT" && !["radio", "checkbox"].includes(e.target.type))) return;
      const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
      const lettered = key.length === 1 && LETTERS.includes(key);
      const n = /^[1-8]$/.test(key) ? Number(key) - 1 : lettered ? LETTERS.indexOf(key) : -1;
      const row = n >= 0 ? $$("[data-live] .option", sheet)[n] : null;
      const input = row ? $("input", row) : null;
      if (input && !input.disabled) {
        e.preventDefault();
        if (e.shiftKey && lettered) return $(".strike", row)?.click();
        input.click();
        input.focus();
      } else if (key === "Enter" && !e.repeat && !["BUTTON", "A", "SUMMARY"].includes(tag)) {
        const main = $("[data-main]", sheet);
        if (main && !main.disabled) {
          e.preventDefault();
          main.click();
        }
      } else if (more(key)) e.preventDefault();
    });
  };

  // One mark a question: a tick, a cross, a half-filled box for a right guess, a ring for the one
  // in front of you.
  const pips = (results, total, at = -1) =>
    el("span", { class: "pips", "aria-hidden": "true" }, Array.from({ length: total }, (_, i) => el("span", { class: `pip${i < results.length ? (results[i].ok ? (results[i].guess ? " guess" : " right") : " wrong") : i === at ? " at" : ""}` })));

  // ---- A practice session ----
  const practice = () => {
    const root = $("[data-practice]");
    const sheet = $("[data-card]", root);
    const note = $("[data-practice-note]", root);
    const rise = dock(sheet);
    // {items, results: [{ok, guess, chosen, secs}], seed, ask, t0}; null on the overview.
    let session = null;
    let onGuess = null;

    const scopeName = (scope) => {
      const [type, id] = [scope.slice(0, scope.indexOf(":")), scope.slice(scope.indexOf(":") + 1)];
      if (type === "domain") return bank.domains.find((d) => d.id === id)?.name ?? id;
      if (type === "module") return `module ${id}`;
      if (type === "lesson") return bank.modules.flatMap((m) => m.lessons).find((l) => l.path === id)?.title ?? "this lesson";
      return `task ${id}`;
    };
    const say = (text) => {
      note.textContent = text;
      note.hidden = !text;
    };
    const keep = () => save(keys.session, bookmark(session.items, { results: session.results, seed: session.seed, ask: session.ask, t0: session.t0 }));
    // During a session the page is the sheet and nothing else.
    const enter = (next) => {
      session = next;
      busy = true;
      say("");
      root.classList.add("in-session");
      sheet.hidden = false;
      keep();
      show();
    };
    const leave = () => {
      session = onGuess = null;
      busy = false;
      storage.drop(keys.session);
      root.classList.remove("in-session");
      sheet.hidden = true;
      sheet.replaceChildren();
      paint();
      window.scrollTo({ top: 0, behavior: "instant" });
      $("[data-choices] [data-main]", root)?.focus();
    };
    const begin = (ask = {}) => {
      const { scope = "", kind = "mixed", count = size(), ids = null, label = null } = ask;
      const st = states();
      const items = ids ? shuffle(ids.map((id) => byId.get(id)).filter(Boolean)) : practiceSet(reviewPool(questions, st), st, { count, kind, filter: (q) => inScope(scope, q) });
      if (!items.length) {
        const where = scope ? ` in ${scopeName(scope)}` : "";
        const met = questions.some((q) => st.get(q.id).seen && inScope(scope, q));
        return say({ due: `Nothing is due for review${where} right now.`, missed: met ? `Nothing to win back${where}: you got each one right on the last try.` : `Nothing to win back${where} yet: you have not answered any questions${scope ? " there" : ""}.`, new: `You have seen every question${where}.` }[kind] ?? "No questions match.");
      }
      enter({ items, results: [], seed: crypto.randomUUID().slice(0, 8), ask: { scope, kind, count, ...(ids ? { ids } : {}), ...(label ? { label } : {}) }, t0: Date.now() });
    };
    const resume = (saved) => enter({ items: saved.items, results: saved.results, seed: saved.seed ?? "", ask: saved.ask ?? {}, t0: saved.t0 ?? saved.ts });

    // The run of clean right answers up to now: said from three on, and simply gone after a miss.
    const run = () => {
      let n = 0;
      for (let i = session.results.length - 1; i >= 0 && session.results[i].ok && !session.results[i].guess; i--) n++;
      return n >= 3 ? el("span", { class: "run-on", text: `${n} in a row` }) : null;
    };
    const bar = (i) => {
      const stop = el("button", { type: "button", class: "quiet", text: "End session" });
      stop.addEventListener("click", () => (session.results.length ? end() : leave()));
      return el("div", { class: "session-bar" }, el("p", { class: "session-pos" }, "Question ", el("strong", { text: String(i + 1) }), ` of ${session.items.length}`), pips(session.results, session.items.length, session.results.length === i ? i : -1), run(), stop);
    };

    const show = () => {
      const i = session.results.length;
      if (i >= session.items.length) return end();
      const q = session.items[i];
      const s = states().get(q.id);
      const order = shuffle(q.options, seeded(`${session.seed}/${q.id}`));
      const multi = q.select > 1;
      const domain = bank.domains.find((d) => d.id === q.domain)?.name ?? q.domain;
      const before = !s.seen ? "New to you" : !s.lastCorrect ? "Missed last time" : s.guessed ? "Guessed last time" : "Right last time";
      const need = (n) => (n === q.select ? "Check answer" : n > q.select ? `${capital(WORDS[n - q.select] ?? String(n - q.select))} too many` : multi ? (n ? `Pick ${WORDS[q.select - n]} more` : `Pick ${WORDS[q.select]}`) : "Choose an answer");
      const words = el("span", { text: need(0) });
      const check = el("button", { type: "button", disabled: true, "data-main": true, "data-check": true }, words, el("kbd", { text: "Enter" }));
      const guess = el("button", { type: "button", class: "secondary", disabled: true, "data-guess": true }, "It's a guess", el("kbd", { text: "G" }));
      const verdict = el("p", { class: "verdict", role: "status" });
      const buttons = el("div", { class: "q-buttons" }, check, guess);
      const hint = el("p", { class: "q-hint", text: "Not sure? A right guess comes back tomorrow, to make sure." });
      const actions = el("div", { class: "q-actions" }, verdict, buttons, hint);
      const spoken = el("p", { class: "vh", role: "status" });
      const shown = inView();
      let chosen = [];
      let answered = false;
      const view = questionView(q, order, {
        live: true,
        meta: [domain, `Task ${q.task}`, before],
        scenarioOpen: !session.items.slice(0, i).some((x) => x.scenario === q.scenario),
        onStrike: () => {},
        onChange: (ids) => {
          chosen = ids;
          words.textContent = need(ids.length);
          check.disabled = guess.disabled = ids.length !== q.select;
          if (multi) spoken.textContent = $(".pick-left", view).textContent;
        },
      });
      const answer = (asGuess) => {
        if (answered || chosen.length !== q.select) return;
        answered = true;
        const ok = isCorrect(q, chosen);
        record([newEvent(q, ok, "practice", new Date(), { guess: asGuess })]);
        session.results.push({ ok, guess: asGuess, chosen, secs: Math.max(1, Math.round((inView() - shown) / 1000)) });
        keep();
        const back = when(states().get(q.id).due);
        const right = order.flatMap((o, n) => (o.correct ? [LETTERS[n]] : []));
        const state = ok ? (asGuess ? "guess" : "ok") : "miss";
        const next = el("button", { type: "button", "data-main": true }, i + 1 < session.items.length ? "Next question" : "See how it went", el("kbd", { text: "Enter" }));
        next.addEventListener("click", show);
        $(".session-bar", sheet).replaceWith(bar(i));
        $(".q-main", view).append(explain(q, view, chosen));
        verdict.className = `verdict ${state}`;
        put(verdict,
          el("span", { class: "verdict-mark", "aria-hidden": "true" }),
          el("strong", { text: ok ? (asGuess ? "Right, by a guess." : "Right.") : "Not quite." }),
          el("span", { text: ok ? ` It comes back ${back}${asGuess ? ", to make sure" : ""}.` : ` The answer is ${list(right)}. It comes back ${back}.` }));
        actions.classList.add("answered", state);
        sheet.dataset.landed = state;
        put(buttons, next);
        hint.remove();
        // The bar is in view already, so focus moves there without moving the page.
        next.focus({ preventScroll: true });
      };
      check.addEventListener("click", () => answer(false));
      guess.addEventListener("click", () => answer(true));
      onGuess = () => guess.click();
      delete sheet.dataset.landed;
      sheet.setAttribute("aria-label", `Question ${i + 1} of ${session.items.length}`);
      put(sheet, bar(i), view, spoken, actions);
      settleScenario(sheet);
      rise();
      sheet.focus({ preventScroll: true });
    };

    // The pace of the session against the exam's: seconds a question, drawn against that mark.
    const paceView = (results) => {
      if (!bank.pace || !results.length) return null;
      const mean = Math.round(results.reduce((n, r) => n + (r.secs ?? 0), 0) / results.length);
      if (!mean) return null;
      const over = mean > bank.pace;
      const fill = el("span", { class: over ? "meter-wrong" : "meter-right" });
      fill.style.width = `${Math.min(100, (mean / (bank.pace * 2)) * 100)}%`;
      const notch = el("span", { class: "meter-notch" });
      notch.style.left = "50%";
      return el("div", { class: "end-block pace" },
        el("h3", { text: "Your pace" }),
        el("p", {}, el("strong", { text: span(mean) }), " a question. ", `The exam allows ${span(bank.pace)}${over ? ", so this was slower than you can afford on the day." : ", so you are inside its pace."}`),
        el("span", { class: "meter pace-meter", "aria-hidden": "true" }, fill, notch),
        el("p", { class: "pace-key" }, el("span", { class: "key notch", text: `the exam's pace, ${bank.pace} s` })));
    };
    // When each answered question comes back, and how many moved a step up.
    const returnsView = (answered, before, after) => {
      const groups = new Map();
      for (const q of [...answered].sort((a, b) => after.get(a.id).due - after.get(b.id).due)) {
        const label = when(after.get(q.id).due);
        groups.set(label, (groups.get(label) ?? 0) + 1);
      }
      const up = answered.filter((q) => after.get(q.id).box > before.get(q.id).box && after.get(q.id).lastCorrect && !after.get(q.id).guessed).length;
      const pool = reviewPool(questions, after);
      const [was, now] = [tally(pool, before).known, tally(pool, after).known];
      return el("div", { class: "end-block returns" },
        el("h3", { text: "When they come back" }),
        el("ul", { class: "returns-list" }, [...groups].map(([label, n]) => el("li", {}, el("strong", { text: String(n) }), ` ${label}`))),
        el("p", { class: "returns-note" },
          up ? `${capital(up === answered.length && up > 1 ? `all ${up}` : WORDS[up] ?? String(up))} moved up a step, so ${up === 1 ? "it comes" : "they come"} back later than last time. ` : "",
          `You know ${now} of ${pool.length} questions now${now > was ? `, ${now - was} more than before this session` : ""}.`));
    };

    const end = () => {
      onGuess = null;
      const { items, results, ask, t0 } = session;
      storage.drop(keys.session);
      const answered = items.slice(0, results.length);
      const right = results.filter((r) => r.ok).length;
      const guessed = results.filter((r) => r.ok && r.guess).length;
      const lost = answered.filter((q, i) => !results[i].ok || results[i].guess);
      const misses = results.length - right;
      const before = reviewState(events.filter((e) => Date.parse(e.ts) < t0), questions);
      const after = states();
      // What to do next: the misses again first, then more of the same, then the best new thing.
      const { list: all } = choices(after);
      const more = all.find((c) => c.id === "due") ?? all.find((c) => c.id === "new");
      const lostWord = misses && guessed ? "missed or guessed" : misses ? "missed" : "guessed";
      // Each step has short words and a tail that a narrow bar leaves out.
      const steps = [
        lost.length ? { text: lost.length === 1 ? `Practise the one I ${lostWord}` : `Practise the ${lost.length} I ${lostWord}`, tail: " again now", ask: { ids: lost.map((q) => q.id), label: `what you ${lostWord}` }, rerun: true } : null,
        ask.scope ? { text: "Another round", tail: ` of ${scopeName(ask.scope)}`, ask: { scope: ask.scope, count: ask.count } } : null,
        more ? { text: more.id === "due" ? `Review ${Math.min(more.figure, size())} more` : `Try ${Math.min(more.figure, size())} new ${more.figure === 1 ? "one" : "ones"}`, tail: more.id === "due" ? ` that ${more.figure === 1 ? "is" : "are"} due` : "", ask: more.ask } : null,
      ].filter(Boolean).slice(0, 2);
      // One child, so the button's own gap (meant for an icon) does not part the words.
      const words = (text, rest) => el("span", {}, text, rest ? el("span", { class: "tail", text: rest }) : null);
      const buttons = steps.map((step, n) => {
        const button = el("button", { type: "button", class: n ? "secondary" : null, "data-main": !n, "data-rerun": step.rerun }, words(step.text, step.tail));
        button.addEventListener("click", () => begin(step.ask));
        return button;
      });
      const back = el("button", { type: "button", class: steps.length ? "quiet" : null, "data-main": !steps.length, "data-leave": true }, words("Back", " to the overview"));
      back.addEventListener("click", leave);
      const title = results.length < items.length ? "Session ended early" : ask.label ? `Done: ${ask.label}` : "Session done";
      delete sheet.dataset.landed;
      sheet.setAttribute("aria-label", "How the session went");
      put(sheet,
        el("div", { class: "end" },
          el("h2", { class: "session-title", text: title }),
          el("p", { class: "session-score" }, el("strong", { text: String(right) }), ` of ${results.length} right`, guessed ? `, ${guessed} by a guess` : "", !lost.length && results.length > 1 ? ". Nothing missed." : ""),
          pips(results, results.length),
          lost.length ? el("div", { class: "end-block" }, el("h3", { text: `${capital(lostWord)} (${lost.length})` }), el("p", { class: "end-note", text: "Open one to see what was right, and why." }),
            ...answered.flatMap((q, i) => (results[i].ok && !results[i].guess ? [] : [lookBack(q, shuffle(q.options, seeded(`${session.seed}/${q.id}`)), results[i].chosen, { state: results[i].ok ? "guess" : "wrong", tag: results[i].ok ? "guessed" : "missed" })]))) : null,
          returnsView(answered, before, after),
          paceView(results)),
        el("div", { class: "q-actions end-actions" }, el("div", { class: "q-buttons" }, ...buttons, back)));
      rise();
      sheet.focus({ preventScroll: true });
    };

    // The button that comes next stands where Check was, so the second half of a double-click, or an
    // Enter held down, would press it before you have read anything.
    sheet.addEventListener("click", (e) => {
      if (e.detail > 1 && e.target.closest(".q-actions button:not([data-check], [data-guess])")) e.stopPropagation();
    }, true);
    sheet.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.repeat) e.preventDefault();
    });

    root.addEventListener("click", (e) => {
      const press = e.target.closest("[data-ask]");
      if (press) return begin(JSON.parse(press.dataset.ask));
      const saved = e.target.closest("[data-resume]") ? keptSession() : null;
      if (saved) return resume(saved);
      if (e.target.closest("[data-discard]")) {
        storage.drop(keys.session);
        paintToday();
        $("[data-choices] [data-main]", root)?.focus();
      }
    });
    // Session length is remembered; the kind and the view only redraw the rows.
    for (const input of $$("[data-count] input", root)) input.checked = Number(input.value) === size();
    $("[data-count]", root).addEventListener("change", (e) => {
      storage.set(keys.prefs, { ...storage.get(keys.prefs, {}), count: Number(e.target.value) });
      paintToday();
    });
    $("[data-kind]", root).addEventListener("change", paintWhere);
    $("[data-by]", root)?.addEventListener("change", paintWhere);
    questionKeys(sheet, (key) => {
      if (key !== "G" || !session || !onGuess) return false;
      onGuess();
      return true;
    });

    // A link from a lesson, the dashboard or a mock's report sets the page, and may start at once.
    const asked = readPracticeQuery(location.search);
    const saved = keptSession();
    if (location.hash === "#resume") {
      history.replaceState(null, "", location.pathname + location.search);
      if (saved) return resume(saved);
    }
    // A reload in the middle of a session goes on with it; coming from elsewhere, the page offers it.
    if (saved && performance.getEntriesByType("navigation")[0]?.type === "reload") return resume(saved);
    if (asked.kind !== "mixed") {
      $(`[data-kind] input[value="${asked.kind}"]`, root).checked = true;
      paintWhere();
    }
    if (asked.go) {
      // Without `go`, a reload offers the session that is under way instead of starting another.
      history.replaceState(null, "", practiceHref({ scope: asked.scope, kind: asked.kind, count: asked.count }));
      return begin({ scope: asked.scope, kind: asked.kind, count: asked.count ?? undefined });
    }
    if (!asked.scope) return;
    // A link to a part of the exam or course opens on its row.
    const tab = /^(module|lesson):/.test(asked.scope) ? "modules" : "domains";
    const radio = $(`[data-by] input[value="${tab}"]`, root);
    if (radio) radio.checked = true;
    paintWhere();
    const target = $$("[data-ask]", $(`[data-where="${tab}"]`, root)).find((b) => JSON.parse(b.dataset.ask).scope === asked.scope);
    const fold = target?.closest(".where-more");
    if (fold) fold.open = true;
    target?.focus();
  };

  // ---- A mock exam ----
  const mock = () => {
    const root = $("[data-mock]");
    const id = root.dataset.mock;
    const items = questions;
    const total = Number(root.dataset.minutes) * MINUTE;
    const sheet = $("[data-card]", root);
    const body = $("[data-q]", root);
    const grid = $("[data-mock-grid]", root);
    const face = $("[data-mock-clock]", root);
    const drain = $("[data-mock-drain]", root);
    const confirm = $("[data-mock-confirm]", root);
    const flagButton = $("[data-mock-flag]", root);
    const nextButton = $("[data-mock-next]", root);
    const submit = $("[data-mock-submit]", root);
    const intro = $("[data-mock-intro]", root);
    const startRow = $("[data-mock-start]", root).closest(".run-row");
    const rise = dock(sheet, [$(".mock-bar", root)]);
    // {deadline, at, answers, flags, strikes, seen, seed, t0}: all of it is kept, so a reload loses
    // nothing. `seen` has the questions that were opened.
    let run = null;
    let timer = 0, done = false, said = "";
    const orders = new Map();
    const orderOf = (q) => {
      if (!orders.has(q.id)) orders.set(q.id, shuffle(q.options, seeded(`${run.seed}/${q.id}`)));
      return orders.get(q.id);
    };
    const complete = (q) => (run.answers[q.id] ?? []).length === q.select;
    // Keeps the current box in sight inside the answer sheet's own scroller, never by moving the page.
    const reveal = (cell) => {
      const nav = grid.closest(".mock-nav");
      if (!cell || !nav || nav.scrollHeight <= nav.clientHeight) return;
      const [box, frame] = [cell.getBoundingClientRect(), nav.getBoundingClientRect()];
      if (box.top < frame.top) nav.scrollTop -= frame.top - box.top + 8;
      else if (box.bottom > frame.bottom) nav.scrollTop += box.bottom - frame.bottom + 8;
    };
    // Whether the browser holds this attempt: then what it holds tells if another tab has ended it.
    let held = false;
    const keep = () => {
      held = save(keys.attempt(id), bookmark(items, {
        deadline: run.deadline, at: run.at, answers: run.answers, flags: [...run.flags], seen: [...run.seen], seed: run.seed, t0: run.t0,
        strikes: Object.fromEntries([...run.strikes].filter(([, set]) => set.size).map(([qid, set]) => [qid, [...set]])),
      }));
    };
    const ended = () => held && storage.get(keys.attempt(id), null)?.seed !== run.seed;
    const wake = (saved) => ({
      deadline: saved.deadline, at: Math.min(Math.max(0, saved.at ?? 0), items.length - 1), answers: saved.answers, flags: new Set(saved.flags ?? []), seen: new Set(saved.seen ?? items.map((q) => q.id)), seed: saved.seed ?? "", t0: saved.t0 ?? saved.deadline - total,
      strikes: new Map(Object.entries(saved.strikes ?? {}).map(([qid, ids]) => [qid, new Set(ids)])),
    });

    const paintGrid = () => {
      put(grid, ...items.map((q, i) => {
        const answered = complete(q);
        const label = `Question ${i + 1}${answered ? ", answered" : ""}${run.flags.has(q.id) ? ", flagged" : ""}`;
        return el("button", { type: "button", class: `qcell${answered ? " answered" : ""}${run.flags.has(q.id) ? " flagged" : ""}${i === run.at ? " current" : ""}`, "aria-label": label, "aria-current": i === run.at ? "step" : null, "data-go": String(i), text: String(i + 1) });
      }));
      const answered = items.filter(complete).length;
      $("[data-mock-count]", root).textContent = `${answered} answered${run.flags.size ? `, ${run.flags.size} flagged` : ""}`;
      // Once every question has an answer, finishing is the main thing left to do.
      submit.classList.toggle("secondary", answered < items.length);
      nextButton.classList.toggle("secondary", answered === items.length);
      reveal($(".qcell.current", grid));
    };
    const draw = () => {
      const i = run.at;
      const q = items[i];
      if (!run.strikes.has(q.id)) run.strikes.set(q.id, new Set());
      $("[data-mock-pos]", root).textContent = `Question ${i + 1} of ${items.length}`;
      put(body, questionView(q, orderOf(q), {
        live: true,
        chosen: run.answers[q.id] ?? [],
        struck: run.strikes.get(q.id),
        scenarioOpen: i === 0 || items[i - 1].scenario !== q.scenario,
        onStrike: (option, on) => {
          run.strikes.get(q.id)[on ? "add" : "delete"](option);
          keep();
        },
        onChange: (ids) => {
          run.answers[q.id] = ids;
          keep();
          paintGrid();
        },
      }));
      settleScenario(sheet);
      sheet.setAttribute("aria-label", `Question ${i + 1} of ${items.length}`);
      flagButton.setAttribute("aria-pressed", String(run.flags.has(q.id)));
      $("[data-mock-prev]", root).disabled = i === 0;
      nextButton.disabled = i === items.length - 1;
      confirm.hidden = true;
      paintGrid();
      rise();
    };
    const show = (i) => {
      run.at = i;
      run.seen.add(items[i].id);
      keep();
      draw();
    };
    const tick = () => {
      const left = run.deadline - Date.now();
      if (left <= 0) return finish({ timeUp: true });
      put(face, el("strong", { text: clock(left) }), " left");
      face.classList.toggle("low", left < 5 * MINUTE);
      drain.style.width = `${(left / total) * 100}%`;
      // Said once each, politely, for anyone not watching the clock.
      const say = left < MINUTE ? "One minute left." : left < 5 * MINUTE && total > 5 * MINUTE ? "Five minutes left." : "";
      if (say && say !== said) $("[data-mock-say]", root).textContent = said = say;
    };
    const toggleFlag = () => {
      const q = items[run.at];
      run.flags[run.flags.has(q.id) ? "delete" : "add"](q.id);
      flagButton.setAttribute("aria-pressed", String(run.flags.has(q.id)));
      keep();
      paintGrid();
    };
    const go = (state) => {
      run = state;
      busy = true;
      intro.hidden = true;
      $("[data-mock-run]", root).hidden = false;
      root.classList.add("running");
      keep();
      tick();
      if (done) return;
      timer = setInterval(tick, 1000);
      show(run.at);
      sheet.focus({ preventScroll: true });
    };

    // Back to the first page of the mock, with a line that says why.
    const drop = (why) => {
      clearInterval(timer);
      storage.drop(keys.attempt(id));
      run = null;
      busy = held = false;
      $("[data-mock-run]", root).hidden = true;
      root.classList.remove("running");
      intro.hidden = startRow.hidden = false;
      const box = $("[data-mock-resume]", root);
      box.hidden = false;
      put(box, el("p", { role: "status", text: why }));
    };
    const lapse = () => drop("Time ran out on an attempt in which nothing was answered, so it wasn't scored.");
    // The same attempt in two tabs: this one follows the answers given in the other, and starts over when
    // the other has ended it.
    addEventListener("storage", (e) => {
      if (e.key !== keys.attempt(id) || !run || done) return;
      if (ended()) return location.reload();
      const other = keptAttempt(id);
      if (!other) return;
      run = { ...wake(other), at: run.at };
      draw();
    });

    // Scores the attempt and keeps the result. Every question counts in the score, as in the exam; one
    // that was never opened is not a miss to review, since nothing was learned about it.
    const finish = ({ timeUp = false, away = false } = {}) => {
      if (done) return;
      // Scored or dropped in another tab: this page starts over from what is stored now.
      if (ended()) return location.reload();
      if (timeUp && !begun(run.answers)) return lapse();
      done = true;
      busy = false;
      clearInterval(timer);
      const at = away ? run.deadline : Date.now();
      const report = scoreForm({ exam: bank.exam, domains: bank.domains, tasks: bank.tasks }, items, run.answers);
      record(items.filter((q) => run.seen.has(q.id)).map((q) => newEvent(q, isCorrect(q, run.answers[q.id] ?? []), "mock", new Date(at))));
      const secs = Math.round((Math.min(at, run.deadline) - run.t0) / 1000);
      const entry = { id, ts: at, raw: report.raw, scaled: report.scaled, passed: report.passed, correct: report.correct, total: report.total, secs, domains: report.domains.map((d) => [d.id, d.correct, d.total]), missed: report.missed };
      save(keys.mocks, [...storage.get(keys.mocks, []), entry].slice(-50));
      storage.drop(keys.attempt(id));
      save(keys.report(id), bookmark(items, { answers: run.answers, flags: [...run.flags], seen: [...run.seen], seed: run.seed, t0: run.t0, deadline: run.deadline, at, timeUp, away }));
      // The address says it is the report, so Back from a lesson comes to it again.
      history.replaceState(null, "", "#report");
      tell({ report, at, secs, timeUp, away, fresh: true });
    };
    const reread = (kept) => {
      run = wake(kept);
      done = true;
      const report = scoreForm({ exam: bank.exam, domains: bank.domains, tasks: bank.tasks }, items, run.answers);
      tell({ report, at: kept.at, secs: Math.round((Math.min(kept.at, run.deadline) - run.t0) / 1000), timeUp: kept.timeUp, away: kept.away });
    };

    // The report: the score against the pass mark and against the attempt before it, then what to do.
    const tell = ({ report, at, secs, timeUp = false, away = false, fresh = false }) => {
      const before = attempts(id).filter((h) => h.ts < at);
      const unopened = items.filter((q) => !run.seen.has(q.id)).length;
      intro.hidden = true;
      $("[data-mock-run]", root).hidden = true;
      root.classList.remove("running");
      const out = $("[data-mock-report]", root);
      out.hidden = false;
      const pct = Math.round(report.raw * 100);
      const passPct = Math.round(bank.exam.passing.raw * 100);
      const passMark = bank.exam.passing.score ?? `${passPct}%`;
      const last = before.at(-1);
      const best = before.length ? before.reduce((a, b) => (b.raw > a.raw ? b : a)) : null;
      const moved = last ? pct - Math.round(last.raw * 100) : 0;
      const lastDomains = new Map((last?.domains ?? []).map(([d, correct, of]) => [d, { correct, of }]));
      // The pass mark's label sits under its notch, on whichever side has the room.
      const scale = el("p", { class: "score-scale" }, el("span", { class: `score-pass${passPct > 60 ? " before" : ""}`, text: `Pass mark ${passPct}%` }));
      $(".score-pass", scale).style.left = `${passPct}%`;
      const again = el("button", { type: "button", class: "secondary", "data-retake": true, text: "Take it again" });
      again.addEventListener("click", () => {
        history.replaceState(null, "", location.pathname);
        location.reload();
      });
      // The misses go to the practice page as a session that is ready to pick up.
      const rerun = report.missed.length ? el("button", { type: "button", "data-mock-rerun": true, text: report.missed.length === 1 ? "Practise the one you missed" : `Practise the ${report.missed.length} you missed` }) : null;
      rerun?.addEventListener("click", () => {
        const title = $("h1")?.textContent ?? "the mock exam";
        save(keys.session, bookmark(shuffle(report.missed.map((qid) => byId.get(qid))), { results: [], seed: crypto.randomUUID().slice(0, 8), ask: { ids: report.missed, label: `what you missed in ${title}` }, t0: Date.now() }));
        location.href = "/practice#resume";
      });
      const used = bank.pace && secs >= items.length ? el("p", { class: "report-pace" }, `You used ${plural(Math.max(1, Math.round(secs / 60)), "minute")} of ${total / MINUTE}: ${span(Math.round(secs / items.length))} a question, and the exam allows ${span(bank.pace)}.`) : null;
      const domainRow = (d) => {
        const was = lastDomains.get(d.id);
        const step = was && was.of === d.total ? d.correct - was.correct : null;
        return el("li", { class: "ready-row" },
          el("span", { class: "ready-name" }, el("strong", { text: d.name }), d.weight ? el("span", { class: "ready-weight", text: `${d.weight}% of the exam` }) : null),
          meter(d.correct / d.total, (d.total - d.correct) / d.total),
          el("span", { class: "ready-text", text: `${d.correct} of ${d.total} right${step === null ? "" : step > 0 ? `, ${step} more than last time` : step < 0 ? `, ${-step} fewer than last time` : ", the same as last time"}` }));
      };
      const weakRow = (t) => {
        // One link a lesson: several missed questions often point at sections of the same page.
        const lessons = [...new Map(t.lessons.map((l) => [l.label, l])).values()];
        return el("li", {},
          el("p", { class: "weakest-what" }, el("strong", { text: t.task }), ` ${t.text.replace(/\.$/, "")} `, el("span", { class: "weakest-score", text: `${t.correct} of ${t.total}` })),
          el("p", { class: "weakest-do" }, el("a", { href: practiceHref({ scope: `task:${t.task}`, go: true }), text: `Practise task ${t.task}` }), lessons.length ? el("span", { class: "weakest-read" }, "Read: ", ...lessons.flatMap((l, n) => [n ? ", " : "", el("a", { href: l.url, text: l.label })])) : null));
      };
      put(out,
        el("div", { class: `report-head ${report.passed ? "pass" : "miss"}` },
          el("h2", { id: "report-title", text: report.passed ? "Passed" : "Not passed yet" }),
          el("p", { class: "report-score" }, el("strong", { text: `${report.correct} of ${report.total}` }), ` right, ${pct}%`),
          meter(report.raw, 0, { grow: fresh }),
          scale,
          last ? el("p", { class: "report-then" }, moved > 0 ? el("strong", { text: `Up ${plural(moved, "point")}` }) : moved < 0 ? el("strong", { text: `Down ${plural(-moved, "point")}` }) : el("strong", { text: "The same" }), ` ${moved ? "on" : "as"} your last attempt, ${percent(last.raw)} on ${day(last.ts)}.`, best && best !== last && best.raw > report.raw ? ` Your best is ${percent(best.raw)}.` : best && report.raw > best.raw ? " This is your best so far." : "") : null,
          report.passed ? el("span", { class: "stamp", "aria-hidden": "true", text: "Passed" }) : null),
        timeUp ? el("p", { class: "notice", text: away ? "Time ran out while you were away, so the mock was scored as it stood." : "Time ran out, so the mock was scored as it stood." }) : null,
        unopened ? el("p", { class: "report-unopened", text: `You never opened ${plural(unopened, "question")}. The score counts ${unopened === 1 ? "it" : "them"} as wrong, as the exam would, but ${unopened === 1 ? "it isn't" : "they aren't"} among your misses to review.` }) : null,
        report.scaled !== null ? el("p", { class: "report-scaled", text: `Estimated scaled score: ${report.scaled}, against a pass mark of ${passMark}. An estimate from your share of right answers, not the vendor's formula.` }) : null,
        used,
        el("div", { class: "run-row report-next" },
          report.passed && root.dataset.local === "1" ? el("button", { type: "button", "data-run": "mark", "data-id": id, text: "Record this mock as passed" }) : null,
          rerun,
          again,
          el("a", { class: "button secondary", href: "/practice", text: "Back to practice" })),
        el("h3", { text: "By domain" }),
        el("ul", { class: "ready-rows" }, report.domains.map(domainRow)),
        report.weakest.length ? el("h3", { text: "Weakest task statements" }) : null,
        report.weakest.length ? el("ul", { class: "weakest" }, report.weakest.slice(0, 6).map(weakRow)) : null,
        report.missed.length ? el("h3", { text: `What you missed (${report.missed.length})` }) : null,
        ...report.missed.map((qid) => {
          const q = byId.get(qid);
          const chosen = run.answers[q.id] ?? [];
          return lookBack(q, orderOf(q), chosen, { state: "wrong", tag: chosen.length ? (run.flags.has(q.id) ? "missed, flagged" : "missed") : "not answered" });
        }),
      );
      // Only one filled button: recording a pass comes first, then practising the misses.
      const [main, ...rest] = $$(".report-next button:not(.secondary)", out);
      for (const b of rest) b.classList.add("secondary");
      main?.setAttribute("data-main", "");
      if (!fresh) return;
      if (report.passed) $(".report-head", out).classList.add("just-passed");
      out.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: "instant" });
    };

    // Before the clock starts: earlier attempts against the pass mark, and one that is under way.
    const past = attempts(id);
    if (past.length) {
      const box = $("[data-mock-past]", root);
      box.hidden = false;
      put(box,
        el("h2", { text: past.length === 1 ? "Your attempt so far" : `Your ${past.length} attempts` }),
        ...mockStanding(past),
        el("ol", { class: "attempts" }, past.slice(-5).reverse().map((h) =>
          el("li", {}, el("span", { class: "attempt-day", text: day(h.ts) }), el("span", { class: "attempt-score", text: h.total ? `${h.correct} of ${h.total}, ${percent(h.raw)}` : percent(h.raw) }), el("span", { class: `mock-state ${h.passed ? "pass" : "open"}`, text: h.passed ? "Passed" : "Not passed" })))),
        keptReport(id) ? el("p", {}, el("button", { type: "button", class: "secondary", "data-mock-reread": true, text: "See the last report" })) : null);
      $("[data-mock-reread]", box)?.addEventListener("click", () => {
        history.replaceState(null, "", "#report");
        reread(keptReport(id));
        window.scrollTo({ top: 0, behavior: "instant" });
        $("[data-mock-report]", root).focus({ preventScroll: true });
      });
    }
    const fresh = () => go({ deadline: Date.now() + total, at: 0, answers: {}, flags: new Set(), seen: new Set(), strikes: new Map(), seed: crypto.randomUUID().slice(0, 8), t0: Date.now() });
    const saved = keptAttempt(id);
    const scored = location.hash === "#report" && !storage.get(keys.attempt(id), null) ? keptReport(id) : null;
    if (scored) reread(scored);
    else if (!saved && storage.get(keys.attempt(id), null)) {
      drop("The questions of this mock exam have changed since you started an attempt, so it can't go on, and it wasn't scored.");
    } else if (saved && saved.deadline <= Date.now()) {
      // The clock ran out while the page was closed: scored as it stood, at the time it ended.
      run = wake(saved);
      held = true;
      finish({ timeUp: true, away: true });
    } else if (saved) {
      const box = $("[data-mock-resume]", root);
      const answered = items.filter((q) => (saved.answers[q.id] ?? []).length === q.select).length;
      const left = el("strong", { text: clock(saved.deadline - Date.now()) });
      const onward = el("button", { type: "button", "data-mock-resume-go": true, "data-main": true, text: "Go on with it" });
      const anew = el("button", { type: "button", class: "secondary", "data-mock-anew": true, text: "Start anew" });
      const watch = setInterval(() => {
        const ms = saved.deadline - Date.now();
        if (ms <= 0) return location.reload();
        left.textContent = clock(ms);
      }, 1000);
      box.hidden = false;
      startRow.hidden = true;
      put(box,
        el("p", {}, el("strong", { text: "An attempt is under way. " }), `${answered} of ${items.length} answered, and the clock has `, left, " left."),
        el("div", { class: "run-row" }, onward, anew),
        el("p", { class: "mock-resume-note", text: "Starting anew drops that attempt without scoring it." }));
      onward.addEventListener("click", () => {
        // As it is now, not as it was when this page loaded: another tab may have gone on with it.
        const now = keptAttempt(id);
        if (!now || now.seed !== saved.seed) return location.reload();
        clearInterval(watch);
        go(wake(now));
      });
      anew.addEventListener("click", () => {
        clearInterval(watch);
        storage.drop(keys.attempt(id));
        box.hidden = true;
        startRow.hidden = false;
        $("[data-mock-start]", root).focus();
      });
    }
    $("[data-mock-start]", root).addEventListener("click", () => {
      $("[data-mock-resume]", root).hidden = true;
      fresh();
    });
    grid.addEventListener("click", (e) => {
      const b = e.target.closest("[data-go]");
      if (!b) return;
      show(Number(b.dataset.go));
      sheet.focus({ preventScroll: true });
    });
    const move = (step) => {
      const to = run.at + step;
      if (to < 0 || to >= items.length) return;
      show(to);
      sheet.focus({ preventScroll: true });
    };
    $("[data-mock-prev]", root).addEventListener("click", () => move(-1));
    nextButton.addEventListener("click", () => move(1));
    flagButton.addEventListener("click", toggleFlag);
    submit.addEventListener("click", (e) => {
      // The second half of a double-click is not a second decision.
      if (e.detail > 1) return;
      const open = items.filter((q) => !complete(q)).length;
      if (!open || confirm.dataset.armed) return finish();
      // Asks once more in place, instead of a browser dialog.
      confirm.dataset.armed = "1";
      confirm.hidden = false;
      confirm.textContent = `${open} question${open === 1 ? " has" : "s have"} no complete answer and will count as wrong. Select “Finish and score” again to score it now.`;
      setTimeout(() => delete confirm.dataset.armed, 8000);
    });
    // n and p move between questions, f flags this one; Enter is Next.
    questionKeys(sheet, (key) => {
      if (done || !run) return false;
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

  paint();
  if (onPractice) practice();
  if ($("[data-mock]") && questions.length) mock();
  io();
};

const bankNode = document.getElementById("bank");
if (bankNode) start(JSON.parse(bankNode.textContent));
