/** @param {unknown} rows */
export function benchmarkSeries(rows) {
  if (!Array.isArray(rows) || rows.some(row => row._isFallback)) return [];
  const scales = new Map();
  for (const row of rows) {
    const count = Number(row.Scale);
    const seconds = Number(row['Time (s)']);
    if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(seconds) || seconds <= 0 ||
        !['pandas', 'cudf'].includes(row.Backend)) continue;
    const pair = scales.get(count) || { count, scale: `${count.toLocaleString('en-IN')} rows` };
    pair[row.Backend] = seconds;
    pair.unverified ||= row.provenance !== 'pipeline-run';
    scales.set(count, pair);
  }
  return [...scales.values()].filter(pair => pair.pandas && pair.cudf).sort((a, b) => a.count - b.count);
}
