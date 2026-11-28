/*
 * common.js: small helpers used by all three pages.
 */

/** Make text safe to put inside HTML (team names come from players!). */
function esc(value) {
  return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

/** Show a score like "1 200" or "−300" (proper minus sign). */
function formatScore(n) {
  const abs = Math.abs(n).toLocaleString('en-US').replace(/,/g, ' ');
  return (n < 0 ? '−' : '') + abs;
}

/** Show "+200" / "−200" (and "±0" for zero). */
function formatDelta(n) {
  if (!n) return '±0';
  return (n > 0 ? '+' : '−') + Math.abs(n).toLocaleString('en-US').replace(/,/g, ' ');
}

/** Read/write the browser's local storage without ever crashing (private mode etc.). */
const store = {
  get(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (_) { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* ignore */ }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch (_) { /* ignore */ }
  },
};

/**
 * Shrink the font of an element until its text fits inside its parent.
 * Sizes are in "vh" (percent of the screen height).
 */
function fitText(el, maxVh, minVh) {
  const box = el.parentElement;
  let size = maxVh;
  el.style.fontSize = size + 'vh';
  while (size > minVh && (el.scrollHeight > box.clientHeight + 1 || el.scrollWidth > box.clientWidth + 1)) {
    size -= 0.5;
    el.style.fontSize = size + 'vh';
  }
}
