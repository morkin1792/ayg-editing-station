// The page's theme (auto, light, dark), cycled by the bar's button and
// remembered in this browser. Views that draw their own colours redraw on
// the `themechange` event.
const THEMES = ['auto', 'light', 'dark'];
const button = document.getElementById('themeBtn');
let current = 'auto';

function apply(theme) {
  current = theme;
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  try { localStorage.setItem('theme', theme); } catch (error) { /* private window */ }
  button.textContent = theme === 'auto' ? '◐' : theme === 'light' ? '☀' : '☾';
  button.title = 'Theme: ' + theme;
  document.dispatchEvent(new Event('themechange'));
}
function saved() {
  try { return THEMES.includes(localStorage.getItem('theme')) ? localStorage.getItem('theme') : 'auto'; }
  catch (error) { return 'auto'; }
}
button.onclick = () => apply(THEMES[(THEMES.indexOf(current) + 1) % THEMES.length]);
apply(saved());
