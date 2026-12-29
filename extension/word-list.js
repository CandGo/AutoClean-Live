// `words` stays compatible with the original popup and engine. Only this extension
// page and the popup need the extra category / disabled state in `keywordItems`.
const defaultWords = '测试词\nexample';
const defaultGroup = '自定义 · Custom';
const maxItems = 4000;
const activeWords = items => items.filter(item => item.enabled).map(item => item.word).join('\n');
function wordSettings(items) {
  if (items.length > maxItems) throw new Error(`最多 ${maxItems} 条 · Too many keywords`);
  return {words: activeWords(items), keywordItems: items};
}
function reconcileWords(text, stored) {
  const prior = new Map(stored.map(item => [item.word.toLowerCase(), item]));
  const items = [], seen = new Set();
  for (const line of text.split(/\r?\n/)) {
    const word = line.trim(), key = word.toLowerCase();
    if (!word || seen.has(key)) continue;
    if (key.length > 80) throw new Error('单个词过长 · Limit: 80 characters per keyword');
    seen.add(key);
    items.push({word, group: prior.get(key)?.group ?? defaultGroup, enabled: true});
  }
  // Keep the full list order when opening the manager or starting playback.
  if (activeWords(stored) === activeWords(items)) return stored;
  return items.concat(stored.filter(item => !item.enabled && !seen.has(item.word.toLowerCase())));
}
function importWords(items, text, group) {
  const seen = new Set(items.map(item => item.word.toLowerCase()));
  const added = [];
  let skipped = 0, category = group;
  for (const line of text.split(/\r?\n/)) {
    const word = line.trim(), key = word.toLowerCase();
    if (!word) continue;
    const header = word.match(/^#\s*={3,}\s*(.+?)\s*={3,}$/);
    if (header) { category = header[1].trim() || group; continue; }
    if (word.startsWith('#')) continue;
    if (category.includes('⚠') || category.length > 48 || key.length > 80 || seen.has(key)) {
      skipped++;
      continue;
    }
    seen.add(key);
    added.push({word, group: category, enabled: true});
    if (items.length + added.length > maxItems) throw new Error(`最多 ${maxItems} 条 · Too many keywords`);
  }
  return {added, skipped};
}
