const $ = id => document.getElementById(id);
const action = $('action'), fields = document.querySelector('fieldset');
const defaults = {words: '测试词\nexample', allowed: '', delay: '1.2', beep: true, mask: true, video: false};
const engineURL = chrome.runtime.getURL('engine/index.html');
const engineTabs = async () => (await chrome.runtime.getContexts({contextTypes: ['TAB']}))
  .filter(c => c.documentUrl === engineURL && c.frameId === 0);
let engineId;
function show(text) { $('status').textContent = text; }
async function refresh() {
  const [engine] = await engineTabs();
  engineId = engine?.tabId;
  fields.disabled = !!engine;
  action.textContent = engine ? '停止 · Stop' : '开始 · Start';
  action.classList.toggle('stop', !!engine);
  action.disabled = false;
  show(engine ? '引擎已打开，停止后可编辑 · Stop to edit' : '仅当前标签页 · Current tab only');
}
async function init() {
  const saved = await chrome.storage.local.get(defaults);
  for (const [id, value] of Object.entries(saved)) {
    $(id)[typeof value === 'boolean' ? 'checked' : 'value'] = value;
  }
  await refresh();
}
action.onclick = async () => {
  action.disabled = true;
  let opened;
  try {
    if (engineId != null) {
      if ((await engineTabs()).some(c => c.tabId === engineId)) await chrome.tabs.remove(engineId);
      await refresh();
      return;
    }
    if ((await engineTabs()).length) return await refresh();
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    if (!tab || !/^https?:/.test(tab.url || '')) throw new Error('请在普通网页启动 · Open an HTTP(S) tab');
    const settings = {};
    for (const id of Object.keys(defaults)) {
      settings[id] = $(id)[typeof defaults[id] === 'boolean' ? 'checked' : 'value'];
    }
    fields.disabled = true;
    await chrome.storage.local.set(settings);
    const [doc] = await chrome.scripting.executeScript({target: {tabId: tab.id}, files: ['overlay.js']});
    opened = await chrome.tabs.create({url: engineURL, active: false, pinned: true});
    for (let i = 0; i < 50; i++) {
      const ok = await chrome.runtime.sendMessage({engineId: opened.id,
        type: 'START', tabId: tab.id, documentId: doc.documentId
      }).catch(() => false);
      if (ok) { window.close(); return; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('引擎未启动 · Check setup.py --check');
  } catch (error) {
    if (opened) await chrome.tabs.remove(opened.id).catch(() => {});
    await refresh();
    show(error.message);
  }
};
init().catch(error => show(error.message));
