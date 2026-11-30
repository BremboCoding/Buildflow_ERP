export function reconstructPdfText(items) {
  const positionedItems = items
    .filter(item =>
      item && typeof item.str === 'string' && item.str.trim() &&
      Array.isArray(item.transform) &&
      Number.isFinite(item.transform[4]) &&
      Number.isFinite(item.transform[5])
    )
    .map(item => ({
      text: item.str.trim(),
      x: item.transform[4],
      y: Math.round(item.transform[5])
    }))
    .sort((left, right) => right.y - left.y || left.x - right.x);

  const rows = [];
  for (const item of positionedItems) {
    let row = rows.at(-1);
    if (!row || Math.abs(item.y - row.y) > 2) {
      row = { y: item.y, items: [] };
      rows.push(row);
    }
    row.items.push(item);
  }

  return rows
    .map(row => row.items.map(item => item.text).join(' '))
    .join('\n');
}
