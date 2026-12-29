// Fuzzy matching for the Find dialog. Every word typed must match something about an entry, in
// any order. A word can match a whole word, the start of a word, a part of a field, a near miss
// (one or two typos) or, in titles and keywords only, its letters in order. Better matches score
// higher; an entry with no match for some word scores 0 and is hidden.

const fold = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
export const words = (s) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
export const tokens = (query) => words(query);

// Optimal string alignment distance: insert, delete, replace, and swap two neighbouring letters
// (so "restrat" is one typo from "restart"). Stops early once it is clearly above the limit.
const distance = (a, b, limit) => {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let twoBack = null;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = row[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        row[j] = Math.min(row[j], twoBack[j - 2] + 1);
      best = Math.min(best, row[j]);
    }
    if (best > limit) return limit + 1;
    twoBack = previous;
    previous = row;
  }
  return previous[b.length];
};

const typoLimit = (term) => (term.length >= 8 ? 2 : term.length >= 4 ? 1 : 0);

// The term's letters in order, close together and from the start of a word: "rstrt" finds "restart",
// but a long title that happens to hold them far apart is no match.
const subsequence = (term, text) => {
  for (let from = 0; from < text.length; from++) {
    if (text[from] !== term[0] || /[\p{L}\p{N}]/u.test(text[from - 1] ?? ' ')) continue;
    let i = 0;
    for (const ch of text.slice(from, from + term.length * 2)) if (ch === term[i] && ++i === term.length) return true;
  }
  return false;
};

// Score one term against one field. `weights` are [exact word, word prefix, substring, typo, letters].
const fieldScore = (term, text, weights) => {
  if (!text) return 0;
  const [exact, prefix, inside, typo, letters] = weights;
  const ws = words(text);
  if (ws.includes(term)) return exact;
  if (ws.some((w) => w.startsWith(term))) return prefix;
  // Short words match only at the start of a word, so "rm" doesn't find "permanent".
  if (term.length >= 3 && fold(text).includes(term)) return inside;
  const limit = typoLimit(term);
  if (limit && typo && ws.some((w) => distance(w, term, limit) <= limit)) return typo;
  if (letters && term.length >= 3 && subsequence(term, fold(text))) return letters;
  return 0;
};

const TITLE = [100, 80, 60, 40, 15];
const KEYWORD = [90, 70, 50, 30, 10];
const COMMAND = [40, 35, 30, 0, 0];
const MAN = [25, 25, 20, 0, 0];
const NOTE = [20, 20, 12, 0, 0];
// The text of a lesson's section: a word it keeps coming back to, or one it has somewhere. A real
// word there says more than a title's letters in order.
const OFTEN = [45, 38, 30, 0, 0];
const TEXT = [35, 30, 0, 0, 0];

// `record` is one entry from searchRecords(): t title, k keywords, c commands, m man pages,
// r remember line, g gotcha. A section of a lesson has o and w instead: the words it has often, and
// the others.
export const scoreRecord = (terms, record) => {
  if (!terms.length) return 1;
  let total = 0;
  for (const term of terms) {
    // A word counts once per kind of field it appears in: the title, the keywords and the rest.
    // So an entry that names the word in its title and its keywords outranks one that only
    // mentions it in a trap line.
    const title = fieldScore(term, record.t, TITLE);
    const keyword = Math.max(0, ...record.k.map((k) => fieldScore(term, k, KEYWORD)));
    const elsewhere = Math.max(
      fieldScore(term, record.c, COMMAND),
      fieldScore(term, record.m, MAN),
      fieldScore(term, record.r, NOTE),
      fieldScore(term, record.g, NOTE),
      fieldScore(term, record.o, OFTEN),
      fieldScore(term, record.w, TEXT),
    );
    if (!title && !keyword && !elsewhere) return 0;
    total += title + keyword + elsewhere;
  }
  // Reward the whole phrase appearing in the title, e.g. "log in" or "restart container".
  const phrase = terms.join(' ');
  if (terms.length > 1 && fold(record.t).includes(phrase)) total += 50;
  return total;
};
