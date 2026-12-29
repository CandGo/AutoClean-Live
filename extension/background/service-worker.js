// The toolbar click grants access to this tab only. The hub is a pinned extension page.
const hubURL = chrome.runtime.getURL('offscreen/hub.html');
async function hubReady() {
  const contexts = await chrome.runtime.getContexts({contextTypes:['TAB'], documentUrls:[hubURL]});
  if (!contexts.length) await chrome.tabs.create({url:hubURL, active:false, pinned:true});
  for (let n=0; n<60; n++) {
    const reply = await chrome.runtime.sendMessage({type:'HUB_PING'}).catch(() => null);
    if (reply?.alive) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Engine unavailable');
}
async function startPanel(tab) {
  if (!tab?.id || !/^https?:/.test(tab.url || '')) throw new Error('Unsupported tab');
  await chrome.action.setBadgeText({text:''});
  await hubReady();
  await chrome.scripting.executeScript({target:{tabId:tab.id}, files:['content/panel.js']});
  await chrome.tabs.sendMessage(tab.id, {type:'PANEL_CLICK'}, {frameId:0});
}
let queue = Promise.resolve();
chrome.action.onClicked.addListener(tab => {
  queue = queue.then(() => startPanel(tab)).catch(() => chrome.action.setBadgeText({text:'ERR'}));
});
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return;
  if (msg.type === 'OPEN_SETTINGS') { chrome.runtime.openOptionsPage(); return; }
  if (msg.type === 'BASE_WORDS') {
    fetch(chrome.runtime.getURL('lists/words.txt')).then(r => r.text()).then(reply);
    return true;
  }
  if (msg.type === 'PANEL_STYLE') {
    fetch(chrome.runtime.getURL('content/content.css')).then(r => r.text()).then(reply);
    return true;
  }
});
