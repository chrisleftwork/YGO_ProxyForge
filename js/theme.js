/**
 * UI colour theme: the toolbar select sets data-theme on <html> (see css/style.css)
 * and the choice is remembered. It never changes how a card is drawn or exported.
 */

// Also read by the inline script in index.html, which applies the theme before first paint
const STORAGE_KEY = 'gprx_theme';

function applyTheme(theme) {
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

export function initTheme() {
  const select = document.getElementById('theme-select');

  let stored = null;
  try {
    stored = localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage blocked: the default theme
  }
  if ([...select.options].some((option) => option.value === stored)) select.value = stored;
  applyTheme(select.value);

  select.addEventListener('change', () => {
    applyTheme(select.value);
    try {
      localStorage.setItem(STORAGE_KEY, select.value);
    } catch {
      // Storage blocked or full: the theme lasts until the page closes
    }
  });
}
