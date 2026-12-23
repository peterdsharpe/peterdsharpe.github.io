// The light and dark switch, on every page. Without a choice, the page follows the system.
document.querySelector('[data-el="theme"]').addEventListener('click', () => {
  const root = document.documentElement;
  const now = root.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  root.dataset.theme = now === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('ps-theme', root.dataset.theme); } catch {}
});
