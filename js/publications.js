import './theme.js';

// "Copy BibTeX": the entry comes from publications.bib, which is fetched once, when first needed.
let file;
document.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-cite]');
  if (!button) return;
  file ??= fetch('publications.bib').then((r) => r.text());
  const entry = (await file).split(/\n\n(?=@)/).find((t) => t.includes(`{${button.dataset.cite},`));
  try { await navigator.clipboard.writeText(`${entry.trim()}\n`); button.textContent = 'Copied'; } catch { location.href = 'publications.bib'; }
  setTimeout(() => { button.textContent = 'Copy BibTeX'; }, 1800);
});
