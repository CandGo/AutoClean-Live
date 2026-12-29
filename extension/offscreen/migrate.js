async function migratePopup() {
  const state = await chrome.storage.local.get(['migrated435','words','keywordItems','allowed','delay','mask','beep','custom_words']);
  if (state.migrated435 || state.custom_words || typeof state.words !== 'string') return;
  const items = state.keywordItems || state.words.split(/\r?\n/).map(word => ({word:word.trim(), enabled:true}));
  const builtins = ['测试词', 'example'];
  const disabled = items.filter(x => !x.enabled).map(x => x.word);
  for (const word of builtins) if (!items.some(x => x.enabled && x.word === word)) disabled.push(word);
  await chrome.storage.local.set({migrated435:true, ac_delay:state.delay || '1.2',
    ac_mask:state.mask === false ? '0' : '1', ac_mute:state.beep === false ? '0' : '1',
    allow_words:(state.allowed || '').split(/\r?\n/).filter(Boolean), disabled_words:[...new Set(disabled)],
    custom_words:items.filter(x => x.word && !builtins.includes(x.word)).map(x => ({w:x.word, cat:x.group || '我的'}))});
  await chrome.storage.local.remove(['words','allowed','keywordItems','delay','mask','beep','video']);
}
