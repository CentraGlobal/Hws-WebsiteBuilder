try {
  const appearance = localStorage.getItem('hws-studio-appearance');
  if (appearance === 'light' || appearance === 'dark') document.documentElement.dataset.appearance = appearance;
} catch {
  // Storage can be unavailable. CSS will follow the system preference instead.
}
