// Copies each table's column headings onto its cells (data-label) so that
// responsive.css can show rows as cards on phones. Also tags the Actions column.
function labelTable(table) {
  const head = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!head) return;
  // join child nodes with a space so "Sun" + "12-13" does not become "Sun12-13"
  const labels = [...head.cells].map((th) =>
    [...th.childNodes].map((n) => n.textContent.trim()).filter(Boolean).join(' '));
  table.classList.add('rt');
  const rows = [...table.tBodies, table.tFoot].filter(Boolean).flatMap((s) => [...s.rows]);
  [head, ...rows].forEach((row) => {
    let col = 0;
    [...row.cells].forEach((cell) => {
      const text = cell.colSpan > 1 ? '' : labels[col] || '';
      if (cell.tagName === 'TD') {
        if (!text) cell.removeAttribute('data-label');
        else if (cell.getAttribute('data-label') !== text) cell.setAttribute('data-label', text);
      }
      cell.classList.toggle('col-actions', /^actions?$/i.test(text));
      col += cell.colSpan;
    });
  });
}

export function initResponsiveTables() {
  let queued = false;
  const run = () => {
    queued = false;
    document.querySelectorAll('table').forEach(labelTable);
  };
  // Only child/text changes are watched, so setting classes here cannot loop.
  new MutationObserver(() => {
    if (!queued) { queued = true; requestAnimationFrame(run); }
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  run();
}
