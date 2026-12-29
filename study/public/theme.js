// Runs before the first paint, so the saved theme and text size never flash. A plain script, not a
// module: modules wait for the document. The choices are cookies on this host, so every course
// served from it (each on its own port) shares them; study.js writes them.
(() => {
  const saved = (name, values) => {
    const value = new RegExp(`(?:^|; )cf_${name}=([a-z]+)`).exec(document.cookie)?.[1];
    return values.includes(value) ? value : null;
  };
  const root = document.documentElement;
  // Scripts run here: the style sheet may then lay out what they complete (today's plan, the
  // Contents sheet) without it showing half-done first.
  root.classList.add("js");
  const theme = saved("theme", ["light", "dark"]);
  const text = saved("text", ["small", "large"]);
  if (theme) root.dataset.theme = theme;
  if (text) root.dataset.text = text;
})();
