'use strict';
// Light or dark, chosen per device and kept on it: 'dark', 'light' or 'auto' (as the device is set; the default).
// Loaded in <head> before the page is drawn, so the app never flashes the other theme.
(function () {
  const sys = matchMedia('(prefers-color-scheme: light)');
  function apply() {
    let pick = 'auto';
    try { pick = localStorage.getItem('klein_theme') || 'auto'; } catch { /* private mode */ }
    const theme = pick === 'auto' ? (sys.matches ? 'light' : 'dark') : pick;
    document.documentElement.dataset.theme = theme;
    const bar = document.querySelector('meta[name=theme-color]');
    if (bar) bar.content = theme === 'light' ? '#F6F0E5' : '#1B1410';
    return pick;
  }
  window.kleinTheme = {
    get: () => { try { return localStorage.getItem('klein_theme') || 'auto'; } catch { return 'auto'; } },
    set: pick => { try { localStorage.setItem('klein_theme', pick); } catch { /* ignore */ } apply(); },
  };
  apply();
  sys.addEventListener('change', apply);
})();
