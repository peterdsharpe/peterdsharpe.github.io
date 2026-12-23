import './theme.js';

// "Copy BibTeX": each button carries its entry. Where the clipboard is closed to the page, publications.bib opens instead.
document.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-bib]');
  if (!button) return;
  try { await navigator.clipboard.writeText(`${button.dataset.bib}\n`); } catch { location.href = 'publications.bib'; return; }
  button.textContent = 'Copied';
  setTimeout(() => { button.textContent = 'Copy BibTeX'; }, 1800);
});
