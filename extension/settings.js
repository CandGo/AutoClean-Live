const $ = id => document.getElementById(id);
const permission = {origins:['https://api.deepseek.com/*']};
const show = text => { $('status').textContent = text; };
chrome.storage.local.get({allow_words:[]}).then(data => { $('allow').value = data.allow_words.join('\n'); });
chrome.storage.session.get('ds_key').then(data => show(data.ds_key ? '本次会话已配置 · Configured' : '云服务关闭 · Cloud off'));
$('save').onclick = async () => {
  const phrases = $('allow').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  await chrome.storage.local.set({allow_words:[...new Set(phrases)]});
  show('放行短语已保存 · Saved');
};
$('enable').onclick = async () => {
  const key = $('key').value.trim();
  if (!key) return show('请输入密钥 · Enter a key');
  if (!await chrome.permissions.request(permission)) return show('未授权 · Permission denied');
  await chrome.storage.session.set({ds_key:key});
  $('key').value = '';
  show('本次会话已配置 · Configured for this session');
};
$('remove').onclick = async () => {
  $('key').value = '';
  await chrome.storage.session.remove('ds_key');
  await chrome.permissions.remove(permission);
  show('已清除 · Cloud off');
};
