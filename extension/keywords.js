const $ = id => document.getElementById(id);
let items = [], group = '', visible = [], editing, busy = false;
const editor = $('editor');
function notify(text, error = false) {
  $('message').textContent = text;
  $('message').classList.toggle('error', error);
}
function button(text, click, style = '') {
  const el = document.createElement('button');
  el.textContent = text;
  el.className = style;
  el.onclick = click;
  return el;
}
function render() {
  const groups = new Map([['', items.length]]);
  for (const item of items) groups.set(item.group, (groups.get(item.group) || 0) + 1);
  if (!groups.has(group)) group = '';
  $('groups').replaceChildren();
  $('categories').replaceChildren();
  for (const [name, count] of groups) {
    const chip = button(`${name || '全部 · All'}  ${count}`, () => {
      group = name;
      render();
    });
    chip.setAttribute('aria-pressed', name === group);
    $('groups').append(chip);
    if (name) $('categories').append(new Option(name, name));
  }
  $('clear').disabled = !items.length;
  renderRows();
}
function renderRows() {
  const query = $('query').value.trim().toLowerCase(), filter = $('filter').value;
  visible = items.filter(item => (!group || item.group === group) && item.word.toLowerCase().includes(query)
    && (filter === 'all' || item.enabled === (filter === 'on')));
  const enabled = visible.filter(item => item.enabled).length;
  $('count').textContent = `已启用 · Enabled  ${enabled} / ${visible.length}`;
  $('toggle').disabled = !visible.length;
  $('toggle').checked = !!enabled && enabled === visible.length;
  $('toggle').indeterminate = !!enabled && enabled < visible.length;
  const rows = $('rows');
  const top = rows.scrollTop;
  rows.replaceChildren();
  if (!visible.length) {
    const empty = document.createElement('p');
    empty.textContent = items.length ? '没有匹配的词 · No results' : '添加或导入屏蔽词 · Add or import keywords';
    rows.append(empty);
  }
  for (const item of visible) {
    const row = document.createElement('div'), label = document.createElement('label');
    const cb = document.createElement('input'), tag = document.createElement('span');
    row.className = 'row entry';
    cb.type = 'checkbox';
    cb.checked = item.enabled;
    cb.onchange = () => enable([item], cb.checked);
    label.append(cb, item.word);
    tag.textContent = item.group;
    row.append(label, tag, button('编辑 · Edit', () => openEditor(item)),
      button('删除 · Delete', () => {
        if (confirm(`删除 · Delete “${item.word}”?`)) save(items.filter(x => x !== item));
      }, 'danger'));
    rows.append(row);
  }
  rows.scrollTop = top;
}
function enable(selection, enabled) {
  const targets = new Set(selection);
  save(items.map(item => targets.has(item) ? {...item, enabled} : item));
}
async function save(next, note = '', reset = false) {
  if (busy) return;
  busy = true;
  $('main').inert = $('save').disabled = true;
  try {
    await chrome.storage.local.set(wordSettings(next));
    items = next;
    if (reset) {
      group = $('query').value = '';
      $('filter').value = 'all';
      $('rows').scrollTop = 0;
    }
    editor.close();
    notify(note || '已保存到本机 · Saved locally');
  } catch (error) {
    if (editor.open) $('error').textContent = error.message;
    else notify(error.message, true);
  } finally {
    busy = $('main').inert = $('save').disabled = false;
    render();
  }
}
function openEditor(item, batch = false) {
  editing = item;
  $('form').reset();
  $('error').textContent = '';
  $('heading').textContent = batch ? '批量导入 · Import' : item ? '编辑屏蔽词 · Edit' : '添加屏蔽词 · Add';
  $('single').hidden = batch;
  $('batch').hidden = !batch;
  $('word').value = item?.word ?? '';
  $('group').value = item?.group || group || defaultGroup;
  editor.showModal();
  $(batch ? 'lines' : 'word').focus();
}
$('file').onchange = async () => {
  const file = $('file').files[0];
  if (!file) return;
  $('save').disabled = true;
  $('error').textContent = $('lines').value = '';
  try {
    if (file.size > 500000) throw new Error('文件过大 · Max 500 KB');
    const text = await file.text();
    if ($('file').files[0] === file) $('lines').value = text;
  } catch (error) { $('error').textContent = error.message; }
  finally { $('save').disabled = false; }
};
$('form').onsubmit = event => {
  event.preventDefault();
  const category = $('group').value.trim() || defaultGroup;
  try {
    if (!$('batch').hidden) {
      const {added, skipped} = importWords(items, $('lines').value, category);
      if (!added.length) throw new Error(`没有可新增的词 · No new keywords (${skipped} skipped)`);
      save(added.concat(items), `已导入 ${added.length}，跳过 ${skipped} · Imported ${added.length}, skipped ${skipped}`, true);
      return;
    }
    const word = $('word').value.trim(), key = word.toLowerCase();
    if (!word || key.length > 80) throw new Error('请输入屏蔽词 · Enter a keyword (1–80)');
    if (items.some(item => item !== editing && item.word.toLowerCase() === key)) {
      throw new Error('该词已存在 · Duplicate keyword');
    }
    const entry = {word, group: category, enabled: editing?.enabled ?? true};
    save(editing ? items.map(item => item === editing ? entry : item) : [entry, ...items], '', !editing);
  } catch (error) { $('error').textContent = error.message; }
};
$('toggle').onchange = () => enable(visible, $('toggle').checked);
$('query').oninput = $('filter').onchange = renderRows;
$('add').onclick = () => openEditor(null);
$('import').onclick = () => openEditor(null, true);
$('cancel').onclick = () => editor.close();
editor.onclose = () => $('form').reset();
$('clear').onclick = () => {
  if (confirm(`清空全部 ${items.length} 条（包括已停用和未显示的词）？\nDelete ALL keywords, including hidden and disabled entries?`)) save([], '', true);
};
function load(state) {
  items = reconcileWords(state.words, state.keywordItems);
  render();
  notify('按分类或搜索结果批量启停 · Filter by category or search to toggle a group.');
  $('main').inert = false;
}
chrome.storage.local.onChanged.addListener(({keywordItems}) => {
  if (busy || !keywordItems) return;
  const next = keywordItems.newValue ?? [];
  if (JSON.stringify(next) === JSON.stringify(items)) return;
  editor.close();
  load(wordSettings(next));
  notify('词表已在其他窗口更新 · Updated in another window');
});
chrome.storage.local.get({words: defaultWords, keywordItems: []}).then(load).catch(error => notify(error.message, true));
