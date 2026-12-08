// Applies the saved theme before first paint (external file: the CSP forbids
// inline scripts). Mirrors src/lib/theme.tsx.
(function () {
  try {
    var saved = localStorage.getItem('specagentify.theme');
    var dark =
      saved === 'dark' ||
      ((saved === null || saved === 'system') &&
        window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (dark) document.documentElement.classList.add('dark');
  } catch (e) {
    /* storage blocked: default light */
  }
})();
