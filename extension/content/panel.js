// panel.js — 纯插件版面板: 从v3 panel.js逐字复制,适配点: 标题/🔑Key按钮/润色随开关联动
(() => {
  // Keep the original floating panel inside a private shadow tree. Settings are
  // extension-local, not read from or mirrored into the visited website.
  if (window.__acPanelHost?.isConnected) return;
  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none';
  const ui = host.attachShadow({mode:'closed'});
  window.__acPanelHost = host;
  document.documentElement.appendChild(host);
  const prefs = new Map();
  function acSet(k, v) {
    prefs.set(k, String(v));
    if (k !== 'ac_trans' && k !== 'ac_polish') chrome.storage.local.set({[k]: String(v)}).catch(() => {});
  }
  const acReady = Promise.all([chrome.storage.local.get(['ac_delay','ac_mask','ac_mute','ac_fs','ac_fc','ac_tfs','ac_tfc',
    'ac_voffset','ac_float_pos','ac_float_sub','ac_float_h','ac_float_w','ac_panel_w','ac_panel_h','ac_pos','ac_sveng',
    'ac_wm_pos','ac_h_ac-sub','ac_h_ac-draft','ac_h_ac-log']), chrome.runtime.sendMessage({type:'PANEL_STYLE'})])
    .then(([saved, css]) => {
      for (const [k,v] of Object.entries(saved)) if (k.startsWith('ac_') && !['ac_trans','ac_polish'].includes(k)) prefs.set(k, String(v));
      const style = document.createElement('style');
      style.textContent = css + '\n#ac-panel,#ac-words-ov,#ac-subtitle-float {pointer-events:auto}';
      ui.appendChild(style);
      ensurePanel();
    });

  let panel, btn, dot, logBox, status, sub;
  let running = false;

  // ── UI ──
  function ensurePanel() {
    if (panel && ui.contains(panel)) return;
    panel = document.createElement('div');
    panel.id = 'ac-panel';
    panel.innerHTML = `
      <div class="ac-head">
        <div class="ac-head-row">
          <span class="ac-dot" id="ac-dot"></span>
          <span class="ac-title">直播消音·纯插件</span>
          <button id="ac-float" class="ac-btn ac-mini" title="弹出独立字幕到画面上">字幕</button>
          <button id="ac-btn" class="ac-btn">开启</button>
        </div>
        <div class="ac-head-row">
          <button id="ac-key" class="ac-btn ac-mini" title="扩展设置：放行短语 / 可选云服务">🔑</button>
          <button id="ac-polish" class="ac-btn ac-mini" title="LLM字幕润色开关(需🔑Key)">✨润色</button>
          <button id="ac-trans" class="ac-btn ac-mini" title="翻译成中文：本地日/英需另装模型，云端需配置。翻译时暂停消音，延迟至少 2 秒。">🌐译</button>
          <button id="ac-words" class="ac-btn ac-mini" title="违禁词管理(每行一个,保存即生效)">📝词</button>
          <button id="ac-arch" class="ac-btn ac-mini" title="对比采样: 录音频+字幕(≤10分钟),再点下载wav+json——供回放喂竞品插件做同源对比">⏺样</button>
          <label title="字幕里违禁词打··(消音不受影响)" style="display:flex;align-items:center;gap:3px;color:#8fa3c0;cursor:pointer;font-size:11px;margin:0 2px"><input type="checkbox" id="ac-mask" checked style="accent-color:#4a7d5e">脱敏</label>
          <label title="哔声/克隆替换开关(关=纯字幕模式,检测和字幕脱敏照常)" style="display:flex;align-items:center;gap:3px;color:#8fa3c0;cursor:pointer;font-size:11px;margin:0 2px"><input type="checkbox" id="ac-mute" checked style="accent-color:#a55">🔇哔</label>
        </div>
      </div>
      <div class="ac-status" id="ac-status">未运行</div>
      <div class="ac-sub" id="ac-sub">字幕:等待引擎…</div>
      <div class="ac-div" data-a="ac-sub" data-b="ac-draft"></div>
      <div class="ac-draft" id="ac-draft"></div>
      <div class="ac-sinkrow">
        <span class="ac-sinklabel">画音微调</span>
        <button id="ac-vminus" class="ac-btn ac-mini">-100</button>
        <span id="ac-voff" style="color:#ffd866;font-size:11px;min-width:48px;text-align:center">0ms</span>
        <button id="ac-vplus" class="ac-btn ac-mini">+100</button>
      </div>
      <div class="ac-sinkrow">
        <span class="ac-sinklabel">延迟/同步</span>
        <select id="ac-delay" class="ac-sink">
          <option value="0.6">0.6 秒(极速·实验)</option>
          <option value="0.8">0.8 秒(极限)</option>
          <option value="1.0">1.0 秒(快速)</option>
          <option value="1.2">1.2 秒(标准)</option>
          <option value="1.5">1.5 秒</option>
          <option value="2.0">2.0 秒(字幕同步)</option>
          <option value="3.0">3.0 秒(品质优先)</option>
        </select>
        <span class="ac-sinklabel" style="margin-left:6px">字幕引擎</span>
        <select id="ac-sveng" class="ac-sink" title="SenseVoice=自带标点更快;Paraformer=高精度;Seaco=热词增强(行话漂移克星,词表读hotwords.txt)">
          <option value="sensevoice">SenseVoice(标点)</option>
          <option value="paraformer">Paraformer(高精度)</option>
          <option value="seaco">Seaco(热词增强)</option>
        </select>
      </div>
      <div class="ac-sinkrow">
        <span class="ac-sinklabel">字幕字号</span>
        <select id="ac-fs" class="ac-sink">
          <option value="16">16</option><option value="20">20</option>
          <option value="24">24</option><option value="28">28</option>
          <option value="32">32</option><option value="40">40</option><option value="48">48</option>
        </select>
        <span class="ac-sinklabel" style="margin-left:6px">颜色</span>
        <select id="ac-fc" class="ac-sink">
          <option value="#ffffff">白</option><option value="#ffd866">黄</option>
          <option value="#66e0ff">青</option><option value="#ff9ecb">粉</option>
          <option value="#9dff8a">绿</option>
        </select>
        <span class="ac-sinklabel" style="margin-left:6px">译文号</span>
        <select id="ac-tfs" class="ac-sink">
          <option value="16">16</option><option value="20">20</option>
          <option value="24">24</option><option value="28">28</option>
          <option value="32">32</option><option value="40">40</option><option value="48">48</option>
        </select>
        <span class="ac-sinklabel" style="margin-left:6px">译色</span>
        <select id="ac-tfc" class="ac-sink">
          <option value="#7fd8ff">青</option><option value="#ffd866">黄</option>
          <option value="#ffffff">白</option><option value="#ff9ecb">粉</option>
          <option value="#9dff8a">绿</option>
        </select>
      </div>
      <div class="ac-div" data-a="ac-draft" data-b="ac-log"></div>
      <div class="ac-log" id="ac-log"></div>`;
    ui.appendChild(panel);
    dot = panel.querySelector('#ac-dot');
    btn = panel.querySelector('#ac-btn');
    status = panel.querySelector('#ac-status');
    sub = panel.querySelector('#ac-sub');
    logBox = panel.querySelector('#ac-log');
    panel.querySelectorAll('.ac-div').forEach(g => {
      g.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const A = panel.querySelector('#' + g.dataset.a);
        const B = panel.querySelector('#' + g.dataset.b);
        const y0 = e.clientY, a0 = A.offsetHeight, b0 = B.offsetHeight;
        g.setPointerCapture(e.pointerId);
        const move = (ev) => {
          const dy = ev.clientY - y0;
          const ha = Math.max(13, Math.min(500, a0 + dy));
          const hb = Math.max(13, b0 - dy);
          A.style.height = ha + 'px'; A.style.maxHeight = ha + 'px';
          B.style.height = hb + 'px'; B.style.maxHeight = hb + 'px';
        };
        const up = () => {
          g.removeEventListener('pointermove', move);
          g.removeEventListener('pointerup', up);
          try {
            acSet('ac_h_' + g.dataset.a, A.offsetHeight);
            acSet('ac_h_' + g.dataset.b, B.offsetHeight);
          } catch (err) {}
        };
        g.addEventListener('pointermove', move);
        g.addEventListener('pointerup', up);
      });
    });
    // 恢复记忆的面板尺寸和位置
    try {
      const pos = prefs.get('ac_pos');
      if (pos) {
        const [px, py] = pos.split(',').map(Number);
        if (px >= 0 && py >= 0) {
          panel.style.left = px + 'px'; panel.style.top = py + 'px';
          panel.style.right = 'auto'; panel.style.bottom = 'auto';
        }
      }
      const pw = prefs.get('ac_panel_w'), ph = prefs.get('ac_panel_h');
      if (pw) panel.style.width = pw + 'px';
      if (ph) panel.style.height = ph + 'px';
      new ResizeObserver(() => {
        acSet('ac_panel_w', Math.round(panel.offsetWidth));
        acSet('ac_panel_h', Math.round(panel.offsetHeight));
      }).observe(panel);
    } catch (e) {}
    // 恢复记忆的区域高度
    panel.querySelectorAll('.ac-sub, .ac-draft').forEach(el => {
      const h = prefs.get('ac_h_' + el.id);
      if (h) { el.style.height = h + 'px'; el.style.maxHeight = h + 'px'; }
    });
    panel.querySelector('.ac-log').style.height = 'auto';   // 日志区flex吃满,不设固定高
    // 按住标题栏拖动整个面板(位置记忆)
    const head = panel.querySelector('.ac-head');
    head.style.cursor = 'move';
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, select, input')) return;
      e.preventDefault();
      const r = panel.getBoundingClientRect();
      const ox = e.clientX - r.left, oy = e.clientY - r.top;
      panel.style.left = r.left + 'px'; panel.style.top = r.top + 'px';
      panel.style.right = 'auto'; panel.style.bottom = 'auto';
      head.setPointerCapture(e.pointerId);
      const move = (ev) => {
        panel.style.left = Math.max(0, Math.min(innerWidth - 60, ev.clientX - ox)) + 'px';
        panel.style.top = Math.max(0, Math.min(innerHeight - 40, ev.clientY - oy)) + 'px';
      };
      const up = () => {
        head.removeEventListener('pointermove', move);
        head.removeEventListener('pointerup', up);
        try { acSet('ac_pos', panel.offsetLeft + ',' + panel.offsetTop); } catch (err) {}
      };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', up);
    });
    // ── 独立字幕浮层: 原生拉伸(同面板) + 字号/颜色面板可调 + 拖动移动 ──
    let floatSub = ui.getElementById('ac-subtitle-float');
    const ensureFloat = () => {
      if (floatSub && ui.contains(floatSub)) return floatSub;
      floatSub = document.createElement('div');
      floatSub.id = 'ac-subtitle-float';
      const pos = prefs.get('ac_float_pos');
      if (pos) { const [fx, fy] = pos.split(',').map(Number); floatSub.style.left = fx + 'px'; floatSub.style.top = fy + 'px'; }
      else { floatSub.style.left = '30%'; floatSub.style.bottom = '12%'; }
      const fw2 = prefs.get('ac_float_w'), fh2 = prefs.get('ac_float_h');
      if (fw2) floatSub.style.width = fw2 + 'px';
      if (fh2) floatSub.style.height = fh2 + 'px';
      applyFloatStyle(floatSub);
      new ResizeObserver(() => {
        try {
          acSet('ac_float_w', floatSub.offsetWidth);
          acSet('ac_float_h', floatSub.offsetHeight);
        } catch (err) {}
      }).observe(floatSub);
      ui.appendChild(floatSub);
      floatSub.addEventListener('pointerdown', (e) => {
        // 右下角16px=原生resize拉手区,不抢拖动
        const r0 = floatSub.getBoundingClientRect();
        if (e.clientX > r0.right - 18 && e.clientY > r0.bottom - 18) return;
        const r = floatSub.getBoundingClientRect();
        const ox = e.clientX - r.left, oy = e.clientY - r.top;
        floatSub.setPointerCapture(e.pointerId);
        const mv = (ev) => {
          floatSub.style.left = Math.max(0, ev.clientX - ox) + 'px';
          floatSub.style.top = Math.max(0, ev.clientY - oy) + 'px';
          floatSub.style.bottom = 'auto';
        };
        const up = () => {
          floatSub.removeEventListener('pointermove', mv); floatSub.removeEventListener('pointerup', up);
          try { acSet('ac_float_pos', Math.round(r.left) + ',' + Math.round(r.top)); } catch (err) {}
        };
        floatSub.addEventListener('pointermove', mv); floatSub.addEventListener('pointerup', up);
      });
      return floatSub;
    };
    // Never prompt for or read a key on a website. Only the settings page can save it.
    panel.querySelector('#ac-key').onclick = () => chrome.runtime.sendMessage({type:'OPEN_SETTINGS'}).catch(() => {});
    const polishBtn = panel.querySelector('#ac-polish');
    const transBtn = panel.querySelector('#ac-trans');
    async function toggleLanguageFeature(button, pref, type) {
      const on = prefs.get(pref) !== '1';
      let cloud = false;
      if (on) {
        const state = await chrome.runtime.sendMessage({type:'LLM_READY'}).catch(() => null);
        if (!state) return setStatus('请先点扩展图标打开引擎舱', '#fa5');
        if (state.mode === 'local' && pref === 'ac_polish') return setStatus('润色需先点 🔑 在扩展设置中配置', '#fa5');
        cloud = state.mode === 'deepseek';
        if (cloud && !confirm('启用后会向 DeepSeek 发送识别文本及相关上下文，可能产生费用。继续？')) return;
        if (pref === 'ac_trans') {
          setStatus('翻译模式暂停消音，使用 2 秒或更长延迟', '#fa5');
          panel.querySelector('#ac-sveng').value = 'sensevoice';
          acSet('ac_sveng', 'sensevoice');
        }
      }
      acSet(pref, on ? '1' : '0');
      if (pref === 'ac_trans') prefs.set('cloudTranslation', cloud);
      button.classList.toggle('ac-on', on);
      chrome.runtime.sendMessage({type, on, cloud}).catch(() => {});
    }
    polishBtn.onclick = () => toggleLanguageFeature(polishBtn, 'ac_polish', 'PANEL_POLISH');
    transBtn.onclick = () => toggleLanguageFeature(transBtn, 'ac_trans', 'TRANSLATE_TOGGLE');
    // 脱敏开关
    const maskCb = panel.querySelector('#ac-mask');
    maskCb.checked = prefs.get('ac_mask') !== '0';
    maskCb.addEventListener('change', () => {
      acSet('ac_mask', maskCb.checked ? '1' : '0');
      chrome.runtime.sendMessage({ type: 'MASK_TOGGLE', on: maskCb.checked }).catch(() => {});
    });
    // 消音开关(关=纯字幕模式:不哔不替换;检测/脱敏/日志照常)
    const muteCb = panel.querySelector('#ac-mute');
    muteCb.checked = prefs.get('ac_mute') !== '0';
    muteCb.addEventListener('change', () => {
      acSet('ac_mute', muteCb.checked ? '1' : '0');
      chrome.runtime.sendMessage({ type: 'MUTE_TOGGLE', on: muteCb.checked }).catch(() => {});
    });
    // 违禁词管理器(分类/逐词开关/增删改/搜索,即存即生效)
    panel.querySelector('#ac-words').addEventListener('click', openWordsManager);

    function openWordsManager() {
      let ov = ui.getElementById('ac-words-ov');
      if (ov) { ov.remove(); return; }
      ov = document.createElement('div');
      ov.id = 'ac-words-ov';
      // 锚点定位(不居中——内容高矮变化会"瞬移")+ 位置记忆
      const posSaved = (prefs.get('ac_wm_pos') || '90,70').split(',').map(Number);
      ov.style.cssText = `position:fixed;left:${Math.max(8,Math.min(posSaved[0],innerWidth-574))}px;top:${Math.max(8,Math.min(posSaved[1],innerHeight-240))}px;z-index:999999;background:#171b28;color:#dfe6f5;padding:14px;border-radius:10px;width:min(540px,calc(100vw - 64px));max-height:82vh;display:flex;flex-direction:column;box-shadow:0 10px 44px rgba(0,0,0,.7);font-size:13px`;
      ov.innerHTML =
        '<div id="ac-wm-head" style="display:flex;gap:6px;align-items:center;margin-bottom:8px;cursor:move">'
        + '<b>违禁词管理</b>'
        + '<input id="ac-wm-add" placeholder="新词，回车添加" style="flex:1;background:#12141d;color:#dfe6f5;border:1px solid #3a4258;border-radius:6px;padding:4px 8px;font-size:12px">'
        + '<select id="ac-wm-cat" style="background:#12141d;color:#dfe6f5;border:1px solid #3a4258;border-radius:6px;padding:4px;font-size:11px;max-width:90px"></select>'
        + '<input id="ac-wm-q" placeholder="搜索" style="width:64px;background:#12141d;color:#dfe6f5;border:1px solid #3a4258;border-radius:6px;padding:4px 8px;font-size:12px">'
        + '<button id="ac-wm-pack" class="ac-btn ac-mini" title="导入本地 UTF-8 TXT 词包">📥包</button>'
        + '<button id="ac-wm-close" class="ac-btn ac-mini">✕</button></div>'
        + '<div id="ac-wm-cats" style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px"></div>'
        + '<div id="ac-wm-list" style="flex:1;overflow-y:auto;background:#12141d;border:1px solid #2a3040;border-radius:6px;padding:4px"></div>'
        + '<div id="ac-wm-foot" style="margin-top:8px;color:#8fa3c0;font-size:12px"></div>';
      ui.appendChild(ov);

      const st = { words: [], cat: '全部', q: '' };   // words: {w, cat, src, on}

      async function loadAll() {
        const baseTxt = await chrome.runtime.sendMessage({type:'BASE_WORDS'}).catch(() => '') || '';
        const custom = (await chrome.storage.local.get(['custom_words'])).custom_words || [];
        const disabled = new Set((await chrome.storage.local.get(['disabled_words'])).disabled_words || []);
        st.words = [];
        let cat = '其他';
        for (const ln of baseTxt.split('\n')) {
          const t = ln.trim();
          if (!t) continue;
          if (t.startsWith('# =====')) { cat = t.replace(/[#=\s]|=====|====/g, '').replace(/^====/, '') || '其他'; continue; }
          if (t.startsWith('#')) continue;
          if (t.length >= 2) st.words.push({ w: t, cat, src: '内置', on: !disabled.has(t) });
        }
        for (const it of custom) {
          const w = typeof it === 'string' ? it : it.w;          // 兼容旧字符串形态
          const c = typeof it === 'string' ? '我的' : (it.cat || '我的');
          if (w && w.length >= 1) st.words.push({ w, cat: c, src: '自定义', on: !disabled.has(w) });
        }
      }

      async function persist() {
        const custom = st.words.filter(x => x.src === '自定义').map(x => ({ w: x.w, cat: x.cat }));
        const disabled = st.words.filter(x => !x.on).map(x => x.w);
        await chrome.storage.local.set({ custom_words: custom, disabled_words: disabled });
        chrome.runtime.sendMessage({ type: 'WORDS_UPDATE' }).catch(() => {});
        render();
      }

      function render() {
        // 分类chips: ☑=组开关(整组启停,一键批量;"全部"的勾=全选/全不选);点名字仍是过滤
        const cats = ['全部', ...new Set(st.words.map(x => x.cat))];
        const counts = Object.create(null);
        for (const x of st.words) counts[x.cat] = (counts[x.cat] || 0) + 1;
        const catBox = ov.querySelector('#ac-wm-cats');
        catBox.innerHTML = '';
        for (const c of cats) {
          const wrap = document.createElement('div');
          wrap.style.cssText = `display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:10px;cursor:pointer;font-size:11px;border:1px solid ${st.cat === c ? '#5b8f6e' : '#3a4258'};background:${st.cat === c ? '#2c4a38' : 'transparent'}`;
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.style.cssText = 'accent-color:#5b8f6e;cursor:pointer;margin:0';
          const pool = c === '全部' ? st.words : st.words.filter(x => x.cat === c);
          const onN = pool.filter(x => x.on).length;
          if (onN === 0) { cb.checked = false; }
          else if (onN === pool.length) { cb.checked = true; }
          else { cb.checked = false; cb.indeterminate = true; }   // 混合态:半选
          cb.title = c === '全部' ? '全选/全不选' : `整组启停(该组${onN}/${pool.length}启用中)`;
          cb.addEventListener('click', e => e.stopPropagation());
          cb.addEventListener('change', () => {
            const on = cb.checked;
            for (const x of pool) x.on = on;
            persist();   // disabled_words词级存储,组级展开写入——hub零改动自动生效
          });
          const name = document.createElement('span');
          name.textContent = c === '全部' ? `全部 ${st.words.length}` : `${c} ${counts[c]}`;
          name.addEventListener('click', () => { st.cat = c; render(); });
          wrap.appendChild(cb); wrap.appendChild(name);
          catBox.appendChild(wrap);
        }
        // 加词分类下拉(记住上次选择;含新建)
        const sel = ov.querySelector('#ac-wm-cat');
        const lastCat = sel.value;
        sel.innerHTML = '';
        for (const c of [...new Set(['我的', ...st.words.map(x => x.cat)])]) {
          const o = document.createElement('option');
          o.value = o.textContent = c;
          sel.appendChild(o);
        }
        const oNew = document.createElement('option');
        oNew.value = '__new__'; oNew.textContent = '＋新建…';
        sel.appendChild(oNew);
        if ([...sel.options].some(o => o.value === lastCat)) sel.value = lastCat;
        else sel.value = '我的';
        // 列表
        const list = ov.querySelector('#ac-wm-list');
        list.innerHTML = '';
        const rows = st.words.filter(x => (st.cat === '全部' || x.cat === st.cat) && (!st.q || x.w.toLowerCase().includes(st.q.toLowerCase())));
        for (const x of rows) {
          const r = document.createElement('div');
          r.style.cssText = 'display:flex;align-items:center;gap:8px;padding:4px 6px;border-bottom:1px solid #1e2331';
          const cb = document.createElement('input');
          cb.type = 'checkbox'; cb.checked = x.on;
          cb.style.cssText = 'accent-color:#4a7d5e;cursor:pointer';
          cb.addEventListener('change', () => { x.on = cb.checked; persist(); });
          const wt = document.createElement('span');
          wt.textContent = x.w;
          wt.style.cssText = `flex:1;cursor:pointer;${x.on ? '' : 'color:#5a627a;text-decoration:line-through'}`;
          wt.title = '点击改名';
          wt.addEventListener('click', () => {
            const nv = prompt('修改词汇(内置词改名=禁用原词+存为自定义)', x.w);
            if (!nv || nv.trim() === x.w) return;
            const v = nv.trim();
            if (!v.length || v.length > 80 || v.startsWith('#') || st.words.some(y => y !== x && y.w.toLowerCase() === v.toLowerCase())) return;
            if (x.src === '自定义') x.w = v;
            else {
              x.on = false;
              st.words.push({ w: v, cat: '我的', src: '自定义', on: true });
            }
            persist();
          });
          const tag = document.createElement('span');
          tag.textContent = x.cat + '·' + x.src;
          tag.style.cssText = 'font-size:10px;color:#5f6b85;white-space:nowrap';
          const del = document.createElement('span');
          del.textContent = x.src === '自定义' ? '🗑' : '×';
          del.title = x.src === '自定义' ? '删除' : '禁用';
          del.style.cssText = 'cursor:pointer;opacity:.6;font-size:12px';
          del.addEventListener('click', () => {
            if (x.src === '自定义') st.words = st.words.filter(y => y !== x);
            else x.on = false;
            persist();
          });
          r.append(cb, wt, tag, del);
          list.appendChild(r);
        }
        const on = st.words.filter(x => x.on).length;
        ov.querySelector('#ac-wm-foot').textContent = `启用 ${on} / 共 ${st.words.length} 条 · 勾选=启用 · 点词=改名 · ×=禁用/🗑=删除 · 改动即时生效`;
      }

      ov.querySelector('#ac-wm-close').addEventListener('click', () => ov.remove());
      // Keep the pack button, but read user-selected text instead of shipping private lists.
      const picker = document.createElement('input');
      picker.type = 'file'; picker.accept = '.txt,text/plain'; picker.multiple = true;
      ov.querySelector('#ac-wm-pack').onclick = () => picker.click();
      picker.onchange = async () => {
        const seen = new Set(st.words.map(x => x.w.toLowerCase()));
        const added = [];
        try {
          for (const file of picker.files) {
            if (file.size > 500000) throw new Error('500 KB');
            let cat = '我的';
            for (const line of (await file.text()).split(/\r?\n/)) {
              const w = line.trim(), header = w.match(/^#\s*={3,}\s*(.+?)\s*={3,}$/);
              if (header) { cat = header[1].trim() || '我的'; continue; }
              if (w.startsWith('#') || w.length < 2 || w.length > 80 || cat.includes('⚠') || cat.length > 48 ||
                  cat === '全部' || cat === '__new__' || seen.has(w.toLowerCase())) continue;
              seen.add(w.toLowerCase());
              added.push({w, cat, src:'自定义', on:true});
              if (added.length + st.words.length > 4000) throw new Error('4000');
            }
          }
          if (!added.length) return setStatus('没有可新增的词', '#fa5');
          if (!confirm(`导入 ${added.length} 个词并立即生效？已跳过重复、超长及 ⚠ 分类。`)) return;
          st.words.push(...added);
          st.cat = '全部';
          await persist();
        } catch { setStatus('导入失败：请检查 TXT 文件（每个 ≤500 KB，合计 ≤4000 词）', '#f66'); }
        finally { picker.value = ''; }
      };
      const head = ov.querySelector('#ac-wm-head');
      head.addEventListener('pointerdown', (e) => {
        if (e.target.closest('input,select,button')) return;
        const r = ov.getBoundingClientRect();
        const ox = e.clientX - r.left, oy = e.clientY - r.top;
        head.setPointerCapture(e.pointerId);
        const mv = (ev) => {
          ov.style.left = Math.max(0, Math.min(innerWidth - 80, ev.clientX - ox)) + 'px';
          ov.style.top = Math.max(0, Math.min(innerHeight - 40, ev.clientY - oy)) + 'px';
        };
        const up = () => {
          head.removeEventListener('pointermove', mv);
          head.removeEventListener('pointerup', up);
          acSet('ac_wm_pos', ov.offsetLeft + ',' + ov.offsetTop);
        };
        head.addEventListener('pointermove', mv);
        head.addEventListener('pointerup', up);
      });
      ov.querySelector('#ac-wm-q').addEventListener('input', (e) => { st.q = e.target.value.trim(); render(); });
      const addBox = ov.querySelector('#ac-wm-add');
      const doAdd = () => {
        const v = addBox.value.trim();
        if (!v.length || v.length > 80 || v.startsWith('#') || st.words.some(x => x.w.toLowerCase() === v.toLowerCase())) { addBox.value = ''; return; }
        let cat = ov.querySelector('#ac-wm-cat').value;
        if (cat === '__new__') {
          cat = (prompt('新分类名称(如: 医疗敏感/金融风控)') || '').trim();
          if (!cat || cat === '全部' || cat === '__new__' || cat.length > 48) return;
        }
        st.words.push({ w: v, cat, src: '自定义', on: true });
        addBox.value = '';
        persist();
      };
      addBox.addEventListener('keydown', (e) => { if (e.key === 'Enter') doAdd(); });

      loadAll().then(render);
    }
    // 字幕样式(字号/颜色)应用 + 面板控件
    const applyFloatStyle = (el) => {
      if (!el) return;
      el.style.fontSize = (prefs.get('ac_fs') || 24) + 'px';
      el.style.color = prefs.get('ac_fc') || '#fff';
    };
    const fsSel = panel.querySelector('#ac-fs');
    const fcSel = panel.querySelector('#ac-fc');
    fsSel.value = prefs.get('ac_fs') || '24';
    fcSel.value = prefs.get('ac_fc') || '#ffffff';
    // 译文独立样式(默认比原文小两档+青色,与content.css的.ac-tr呼应但以内联为准)
    const applyTransStyle = (el) => {
      if (!el) return;
      el.style.fontSize = (prefs.get('ac_tfs') || 24) + 'px';
      el.style.color = prefs.get('ac_tfc') || '#7fd8ff';
    };
    const applyAllTransStyle = () => {
      const f = ui.getElementById('ac-subtitle-float');
      if (f) f.querySelectorAll('.ac-tr').forEach(applyTransStyle);
    };
    const tfsSel = panel.querySelector('#ac-tfs');
    const tfcSel = panel.querySelector('#ac-tfc');
    tfsSel.value = prefs.get('ac_tfs') || '24';
    tfcSel.value = prefs.get('ac_tfc') || '#7fd8ff';
    tfsSel.addEventListener('change', () => { acSet('ac_tfs', tfsSel.value); applyAllTransStyle(); });
    tfcSel.addEventListener('change', () => { acSet('ac_tfc', tfcSel.value); applyAllTransStyle(); });
    const onStyle = () => {
      acSet('ac_fs', fsSel.value);
      acSet('ac_fc', fcSel.value);
      applyFloatStyle(ui.getElementById('ac-subtitle-float'));
    };
    fsSel.addEventListener('change', onStyle);
    fcSel.addEventListener('change', onStyle);
    const floatBtn = panel.querySelector('#ac-float');
    // 对比采样: 开=录16k流+字幕留档, 关=下载wav+json(供回放喂竞品插件做同源对比)
    const archBtn = panel.querySelector('#ac-arch');
    archBtn.addEventListener('click', () => {
      const on = !archBtn.classList.contains('ac-on');
      if (on && (!running || !confirm('采样会下载未消音的标签页原声和字幕，最长 10 分钟。确认有权录制并继续？'))) return;
      archBtn.classList.toggle('ac-on', on);
      archBtn.title = on ? '采样中(≤10分钟)——再点结束并下载wav+字幕json' : '对比采样: 录音频+字幕,供回放喂竞品插件做同源对比';
      chrome.runtime.sendMessage({ type: 'ARCHIVE_TOGGLE', on }).catch(() => {});
      addLog(`<span class="ac-sys">${on ? '⏺对比采样开始(≤10分钟,字幕自动留档;停机也会自动落盘)' : '⏺采样结束,wav+json 下载中…'}</span>`);
    });
    const applyFloatMode = () => {
      const on = prefs.get('ac_float_sub') === '1';
      const f = ensureFloat();
      f.style.display = on ? 'block' : 'none';
      floatBtn.classList.toggle('ac-on', on);
      panel.querySelector('.ac-sub').style.display = on ? 'none' : 'block';
      panel.querySelector('.ac-div[data-a="ac-sub"]').style.display = on ? 'none' : 'block';
    };
    floatBtn.addEventListener('click', () => {
      acSet('ac_float_sub', prefs.get('ac_float_sub') === '1' ? '0' : '1');
      applyFloatMode();
    });
    applyFloatMode();
    // 画音微调: 画面延迟±100ms(音频不动),双击数值归零
    const voffEl = panel.querySelector('#ac-voff');
    const showVoff = () => { voffEl.textContent = (parseInt(prefs.get('ac_voffset') || '0')) + 'ms'; };
    const bumpVoff = (d) => {
      acSet('ac_voffset', (parseInt(prefs.get('ac_voffset') || '0') + d));
      showVoff();
      if (running) { deactivateVideoDelay(); activateVideoDelay(); }
    };
    panel.querySelector('#ac-vminus').addEventListener('click', () => bumpVoff(-100));
    panel.querySelector('#ac-vplus').addEventListener('click', () => bumpVoff(100));
    voffEl.addEventListener('dblclick', () => { acSet('ac_voffset', '0'); showVoff(); if (running) { deactivateVideoDelay(); activateVideoDelay(); } });
    showVoff();
    const delaySel = panel.querySelector('#ac-delay');
    delaySel.value = prefs.get('ac_delay') || '1.2';
    if (!delaySel.value) delaySel.value = '1.2';
    delaySel.addEventListener('change', () => {
      if (prefs.get('ac_trans') === '1' && Number(delaySel.value) < 2) delaySel.value = '2.0';
      acSet('ac_delay', delaySel.value);
      // 画面环即时重建(不等PANEL_RESTART→RUN_STATE回环:那有1-2s空窗,画面还用旧延迟)
      if (running) { deactivateVideoDelay(); activateVideoDelay(); }
      if (running) chrome.runtime.sendMessage({ type: 'PANEL_RESTART', delay: parseFloat(delaySel.value) }).catch(() => {});
    });
    // 字幕引擎切换(SenseVoice↔Paraformer): hub杀worker按新引擎重建,不用重开采集
    const svEngSel = panel.querySelector('#ac-sveng');
    svEngSel.value = prefs.get('ac_sveng') || 'sensevoice';
    svEngSel.addEventListener('change', () => {
      if (prefs.get('ac_trans') === '1') { svEngSel.value = 'sensevoice'; return; }
      // 扩展重载后旧面板context已死: chrome.storage/消息全废,只写缓存会造成
      // "面板显示≠hub实际引擎"的持久分歧(hub只认chrome.storage) — 拒切+回滚显示(toggle()同款死检测)
      let dead = !chrome.runtime || !chrome.runtime.sendMessage;
      if (!dead) { try { void chrome.runtime.id; } catch (e) { dead = true; } }
      if (dead) {
        addLog('<span class="ac-err">扩展已更新,引擎切换未生效 — 请刷新页面后重试</span>');
        svEngSel.value = prefs.get('ac_sveng') || 'sensevoice';
        return;
      }
      acSet('ac_sveng', svEngSel.value);
      chrome.storage.local.set({ sv_engine: svEngSel.value }).catch(() => {});   // 双写: hub启动时读chrome.storage(未起hub时切的也不丢)
      chrome.runtime.sendMessage({ type: 'SV_ENGINE', engine: svEngSel.value }).catch(() => {});
      const engName = { sensevoice: 'SenseVoice(标点)', paraformer: 'Paraformer-large(高精度)', seaco: 'Seaco(热词增强,345MB)' }[svEngSel.value] || svEngSel.value;
      addLog(`<span class="ac-sys">字幕引擎切换: ${engName},后台加载中…</span>`);
    });
    btn.addEventListener('click', toggle);   // 真实点击 = 页面用户手势(激活AudioContext用)
  }

  function setStatus(text, color) {
    ensurePanel();
    status.textContent = text;
    status.style.color = color || '#888';
  }

  function addLog(html) {
    ensurePanel();
    const line = document.createElement('div');
    line.className = 'ac-line';
    line.innerHTML = html;
    logBox.appendChild(line);
    while (logBox.children.length > 30) logBox.removeChild(logBox.firstChild);
    logBox.scrollTop = logBox.scrollHeight;
  }

  // ── 挤行: 内容超出框高从最旧行挤掉(新建/合并/润色替换后都要跑) ──
  function evictLines(f) {
    let guard = 0;
    while (guard++ < 20) {
      const lines = f.querySelectorAll('.ac-sub-line:not(.ac-live)');
      if (lines.length <= 1) break;
      if (f.scrollHeight <= f.clientHeight) break;
      lines[0].remove();
    }
  }

  // ── 渐进揭示(本地版同款): 真时间戳压缩到≤1.2s逐字浮现, 完毕定稿 ──
  function revealProgressive(f, m) {
    const text = m.text || '';
    const chars = Array.from(text);
    if (!chars.length) return;
    const fl = document.createElement('div');
    fl.className = 'ac-sub-line ac-grow';
    fl.dataset.by = m.by || 'timer';
    fl.textContent = '';
    f.appendChild(fl);
    evictLines(f);
    let times;
    if (m.words && m.words.length === chars.length) {
      const t0 = m.words[0], tN = m.words[m.words.length - 1] - t0 || 1;
      const k = Math.min(1, 1.2 / tN);
      times = m.words.map(t => (t - t0) * k * 1000);
    } else {
      times = chars.map((_, i) => i / chars.length * 1000);
    }
    chars.forEach((ch, i) => {
      setTimeout(() => {
        if (!fl.parentNode) return;
        fl.textContent += ch;
        if (i === chars.length - 1) {
          fl._fadeT = setTimeout(() => {
            fl.style.opacity = '0';
            setTimeout(() => { if (fl.parentNode) fl.remove(); }, 700);
          }, 6000);
        }
      }, times[i]);
    });
  }

  // ── 字幕行文本设置: 标点后插软换行点<wbr> — 浏览器优先在标点处断行,行首不再出现
  // "想都想不/到,"这类断字顶格(左对齐后断字显眼);wbr是空元素不污染textContent(润色匹配不受影响)
  function setLineHTML(el, text) {
    const esc = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    el.innerHTML = esc.replace(/([，。、！？；：,.!?;:])/g, '$1<wbr>');
  }

  function onSubFinal(m) {
    // 翻译模式:原文淡出窗加倍(长句SV定稿+MT可能>6s,原文走了译文就成孤行)
    const FADE = prefs.get('ac_trans') === '1' ? 12000 : 6000;
    ensurePanel();
    {
      const line = document.createElement('div');
      line.textContent = m.punct || m.text || '';
      sub.appendChild(line);
      while (sub.children.length > 3) sub.removeChild(sub.firstChild);
      sub.scrollTop = sub.scrollHeight;
    }
    // 浮层同步: 3.0逻辑 — 按句上屏+短句合并;sensevoice/vad=真句尾只缝碎词,timer强切吞伪影句号
    const f = ui.getElementById('ac-subtitle-float');
    if (f && f.style.display !== 'none') {
      const sentences = (m.punct || m.text || '').split(/(?<=[。！？!?；;])/).map(t => t.trim()).filter(t => t);
      // hub已按"首字被播放的时刻"投递,这里到达即显
      sentences.forEach((sent, idx) => {
        setTimeout(() => {
          const cjkLen = (t) => t.replace(/[^一-鿿 a-zA-Z0-9]/g, '').length;
          const prev = f.querySelector('.ac-sub-line:not(.ac-live):last-of-type');
          // 3.0分级: sensevoice/vad=真停顿(句号保真,只缝<6字碎词);timer=说话中强切(吞伪影句号,18字内缝合)
          const prevPaused = prev && (prev.dataset.by === 'sensevoice' || prev.dataset.by === 'paraformer' || prev.dataset.by === 'seaco' || prev.dataset.by === 'vad' || prev.dataset.by === 'pause');
          const mergeOK = prev && (prevPaused ? cjkLen(prev.textContent) < 6 : cjkLen(prev.textContent) < 18);
          if (mergeOK) {
            const tail = (prev.dataset.by === 'timer') ? prev.textContent.replace(/[。..]+$/, '') : prev.textContent;
            setLineHTML(prev, tail + sent);
            prev.dataset.by = m.by || 'timer';
            evictLines(f);
            if (prev._fadeT) clearTimeout(prev._fadeT);
            prev._fadeT = setTimeout(() => {
              prev.style.opacity = '0';
              setTimeout(() => { if (prev.parentNode) prev.remove(); }, 700);
            }, FADE);
            return;
          }
          const fl = document.createElement('div');
          fl.className = 'ac-sub-line' + (cjkLen(sent) < 18 ? ' ac-grow' : '');
          fl.dataset.by = m.by || 'timer';
          setLineHTML(fl, sent);
          fl._fadeT = setTimeout(() => {
            fl.style.opacity = '0';
            setTimeout(() => { if (fl.parentNode) fl.remove(); }, 700);
          }, FADE);
          f.appendChild(fl);
          evictLines(f);
        }, 0);
      });
    }
  }
  // 🌐翻译回程: 模糊匹配原声行→行内追加译文(双语);原声行已滚走→补纯译文行
  function onSubTrans(m) {
    ensurePanel();
    const f = ui.getElementById('ac-subtitle-float');
    if (!f || f.style.display === 'none' || !m.text) return;
    let best = null, bestScore = 0;
    if (m.ref) {
      f.querySelectorAll('.ac-sub-line').forEach(el => {
        if (el.classList.contains('ac-tr')) return;   // 不匹配译文行自身
        const t = el.textContent || '';
        let hit = 0;
        for (const ch of m.ref) if (t.includes(ch)) hit++;
        const score = hit / Math.max(1, m.ref.length);
        if (score > bestScore) { bestScore = score; best = el; }
      });
    }
    if (best && bestScore >= 0.6) {
      if (!best.querySelector('.ac-tr')) {
        const tr = document.createElement('div');
        tr.className = 'ac-tr';
        setLineHTML(tr, m.text);
        tr.style.fontSize = (prefs.get('ac_tfs') || 24) + 'px';
        tr.style.color = prefs.get('ac_tfc') || '#7fd8ff';
        best.appendChild(tr);
        evictLines(f);
      }
      if (best._fadeT) clearTimeout(best._fadeT);
      best._fadeT = setTimeout(() => {   // 译文到了多留2s(读完中文再走)
        best.style.opacity = '0';
        setTimeout(() => { if (best.parentNode) best.remove(); }, 700);
      }, 8000);
    } else {
      const fl = document.createElement('div');
      fl.className = 'ac-sub-line ac-tr';
      fl.dataset.by = 'trans';
      setLineHTML(fl, m.text);
      fl.style.fontSize = (prefs.get('ac_tfs') || 24) + 'px';
      fl.style.color = prefs.get('ac_tfc') || '#7fd8ff';
      f.appendChild(fl);
      evictLines(f);
      fl._fadeT = setTimeout(() => { fl.style.opacity = '0'; setTimeout(() => { if (fl.parentNode) fl.remove(); }, 700); }, FADE);
    }
  }
  function onSubPolish(m) {
    ensurePanel();
    const f = ui.getElementById('ac-subtitle-float');
    if (!f || f.style.display === 'none' || !m.ref || !m.text) return;
    // 找重叠度最高的行(显示端可能已合并/微调,模糊匹配)
    let best = null, bestScore = 0;
    f.querySelectorAll('.ac-sub-line').forEach(el => {
      const t = el.textContent || '';
      let hit = 0;
      for (const ch of m.ref) if (t.includes(ch)) hit++;
      const score = hit / Math.max(1, m.ref.length);
      if (score > bestScore) { bestScore = score; best = el; }
    });
    if (best && bestScore >= 0.6) {
      setLineHTML(best, m.text);
      // 整句润色版落位后,同一句的其余分段行(其内容的子集)一并清掉——
      // 否则"半句先出"的分段行与整句润色版并存=两行重复字幕
      f.querySelectorAll('.ac-sub-line').forEach(el => {
        if (el === best || !el.parentNode) return;
        const t = (el.textContent || '').trim();
        if (t.length >= 4 && m.text.includes(t)) { clearTimeout(el._fadeT); el.remove(); }
      });
      evictLines(f);
    } else if (!m._rt) {
      // 润色到得比字幕早(hub按播放时刻定时投递,字幕可能还在setTimeout里):1.2s后补试一次
      setTimeout(() => onSubPolish({ ...m, _rt: 1 }), 1200);
    }
  }

  window.addEventListener('pagehide', () => {
    if (running) chrome.runtime.sendMessage({type:'PANEL_LEAVE'}).catch(() => {});
    deactivateVideoDelay();
  });
  // ── 开关(hub处理,面板只发消息;润色状态随行) ──
  function toggle() {
    let dead = !chrome.runtime || !chrome.runtime.sendMessage;
    if (!dead) { try { void chrome.runtime.id; } catch (e) { dead = true; } }
    if (dead) { setStatus('扩展已更新,1秒后自动刷新…', '#fa5'); setTimeout(() => location.reload(), 1000); return; }
    const d = parseFloat(prefs.get('ac_delay') || '1.2');
    const polish = prefs.get('ac_polish') === '1';
    const mask = prefs.get('ac_mask') !== '0';
    const mute = prefs.get('ac_mute') !== '0';
    chrome.runtime.sendMessage({ type: 'PANEL_TOGGLE', delay: d, polish, mask, mute, trans:prefs.get('ac_trans') === '1', cloud:prefs.get('cloudTranslation') === true }).then((r) => {
      if (r && r.error) setStatus('启动失败: ' + r.error, '#f66');
    }).catch(() => { setStatus('中枢无响应——点一下浏览器工具栏的扩展图标(它会重建引擎舱),再点开启', '#f66'); addLog('<span class="ac-err">hub不在:工具栏点一次插件图标即重建</span>'); });
  }

  // ── hub消息驱动(防护:扩展重载后chrome.runtime死,旧脚本此监听会炸) ──
  try {
  chrome.runtime.onMessage.addListener((m) => {
    if (!host.isConnected) return;   // 旧context(接管前注入)自哑,防止PANEL_CLICK被N个活context处理N次
    if (!chrome.runtime || !chrome.runtime.id) return;   // context invalidated
    if (!m || !m.type) return;
    acReady.then(() => {   // 水合完成后再分发: 早到的RUN_STATE不再读到默认值;then按注册序回调=消息顺序不变
    if (m.type === 'PANEL_CLICK') { toggle(); return; }
    if (m.type === 'RUN_STATE') {
      if (!m.on) panel.querySelector('#ac-arch').classList.remove('ac-on');
      running = !!m.on;
      ensurePanel();
      btn.textContent = running ? '停止' : '开启';
      dot.className = 'ac-dot' + (running ? ' on' : '');
      if (running) { activateVideoDelay(); } else { deactivateVideoDelay(); }
      return;
    }
    if (m.type === 'STATUS') { setStatus(m.text, m.color); return; }
    if (m.type === 'ARCHIVE_DONE') { panel.querySelector('#ac-arch').classList.remove('ac-on'); return; }
    if (m.type === 'VIDEO_DELAY_SYNC') {   // 音频钳制权威值→面板档位联动+画面环同源重建(修音画脱钩)
      panel.querySelector('#ac-delay').value = Number(m.sec).toFixed(1);
      acSet('ac_delay', Number(m.sec).toFixed(1));
      if (running) { deactivateVideoDelay(); activateVideoDelay(); }
      return;
    }
    if (m.type === 'POLISH_AUTH_BAD') {
      // 运行时认证失败，关闭润色。
      acSet('ac_polish', '0');
      ensurePanel();
      const pb = panel.querySelector('#ac-polish');
      if (pb) pb.classList.remove('ac-on');
      chrome.runtime.sendMessage({ type: 'PANEL_POLISH', on: false }).catch(() => {});
      setStatus('✨润色已自动关闭:DeepSeek Key无效(401)——点🔑重填', '#f66');
      return;
    }
    if (m.type === 'MUTE') {
      const t = new Date().toTimeString().slice(0, 8);
      const safe = document.createElement('span'); safe.textContent = m.word;
      addLog(`<span class="ac-hit">🔇 ${safe.innerHTML}</span> <span class="ac-time">${t}</span>`);
      return;
    }
    if (m.type === 'subtitle_final') { onSubFinal(m); return; }
    if (m.type === 'subtitle_polish') { onSubPolish(m); return; }
    if (m.type === 'subtitle_trans') { onSubTrans(m); return; }
    if (m.type === 'transcript') {
      ensurePanel();
      const d = panel.querySelector('#ac-draft');
      if (d) d.textContent = m.text || '';
      return;
    }
    });
  });
  } catch (e) { /* 扩展已重载,旧脚本的chrome.runtime死了 — 静默 */ }

  // ── 通用画面延迟: 最大video+ShadowDOM+canvas帧环(v3同款) ──
  let vd = null;
  function findVideo() {
    let best = null, score = 0;
    (function scan(el, depth) {
      if (!el || depth > 4) return;   // 防环
      const vs = el.querySelectorAll ? el.querySelectorAll('video') : [];
      for (const v of vs) {
        const r = v.getBoundingClientRect();
        const s2 = r.width * r.height + (v.readyState >= 2 ? 1e6 : 0) + (!v.paused ? 1e5 : 0);
        if (s2 > score && (v.videoWidth > 0 || v.readyState >= 2)) { best = v; score = s2; }
      }
      const all = el.querySelectorAll ? el.querySelectorAll('*') : [];
      for (const e of all) {
        if (e.shadowRoot) scan(e.shadowRoot, depth + 1);
        // 同源iframe(B站播放器在iframe里;跨源的contentDocument读取抛异常→跳过)
        if (e.tagName === 'IFRAME') {
          try { if (e.contentDocument) scan(e.contentDocument, depth + 1); } catch (_) {}
        }
      }
    })(document, 0);
    return best;
  }
  // 视频元素重试(播放器慢加载/切直播间后才出现):最多15次×2s
  let videoRetryN = 0;
  function scheduleVideoRetry() {
    if (videoRetryN >= 15) {
      addLog('<span class="ac-sys">未发现视频元素(纯音频模式)——播放器可能在封闭Shadow DOM或跨源iframe</span>');
      return;
    }
    videoRetryN++;
    addLog(`<span class="ac-sys">未发现视频,重试${videoRetryN}/15(每2s;iframe/慢加载)…</span>`);
    clearTimeout(window.__vrT);
    window.__vrT = setTimeout(() => { if (running) activateVideoDelay(); }, 2000);
  }
  function activateVideoDelay() {
    deactivateVideoDelay();
    const v = findVideo();
    if (!v) { scheduleVideoRetry(); return; }
    videoRetryN = 0;
    try {
      const canvas = document.createElement('canvas');
      const parent = v.parentElement || document.body;
      if (v.nextSibling) parent.insertBefore(canvas, v.nextSibling); else parent.appendChild(canvas);
      canvas.style.cssText = 'position:absolute;pointer-events:none;z-index:2';
      const DELAY_MS = Math.max(0, Math.round(parseFloat(prefs.get('ac_delay') || '1.2') * 1000) + parseInt(prefs.get('ac_voffset') || '0')), FPS = 30, STEP = 1000 / FPS, SCALE = 0.5;
      const N = Math.ceil(DELAY_MS / 1000 * FPS) + 6;
      let ring = null, ri = 0, lastT = 0;
      const c2d = canvas.getContext('2d');
      const tick = () => {
        if (!vd) return;
        // v.isConnected而非document.contains(v): B站播放器在同源iframe里,iframe内元素对主文档contains永远false
        // (曾致"找到→立即判失效→重找"死循环刷日志;isConnected对任意document内的连接元素都为true)
        if (!v.paused && v.offsetWidth > 10 && v.isConnected) {
          // 同值style不重写(防layout churn),几何变了才碰style系统
          // CSS几何=内容区(letterbox后的真实画面区)而非整个video框: 竖屏流时框是横的,
          // 把竖画布拉到横框=横向拉宽变形(黑边一起糊满)。contain→居中内容区;cover→整框
          let cLeft = v.offsetLeft, cTop = v.offsetTop, cW = v.offsetWidth, cH = v.offsetHeight;
          if (v.videoWidth && v.videoHeight && (getComputedStyle(v).objectFit || 'contain') !== 'cover') {
            const fitC = Math.min(v.offsetWidth / v.videoWidth, v.offsetHeight / v.videoHeight);
            cW = v.videoWidth * fitC; cH = v.videoHeight * fitC;
            cLeft = v.offsetLeft + (v.offsetWidth - cW) / 2;
            cTop = v.offsetTop + (v.offsetHeight - cH) / 2;
          }
          if (canvas.style.left !== cLeft + 'px') canvas.style.left = cLeft + 'px';
          if (canvas.style.top !== cTop + 'px') canvas.style.top = cTop + 'px';
          if (canvas.style.width !== cW + 'px') canvas.style.width = cW + 'px';
          if (canvas.style.height !== cH + 'px') canvas.style.height = cH + 'px';
          // 显示层/采帧环分辨率 = 内容区(letterbox后实际画面)×0.75,且不超过源分辨率(不上采样浪费显存);
          // 旧0.5按整框算:竖屏流letterbox后实际只采到~0.48x源,比横屏间更糊 — 0.75+内容区感知后:
          // 竖屏720源→520宽(0.72x,旧347),横屏1080p源→1516宽(0.79x,旧1011)
          // 动态采样系数(显存预算): 用户实测放开档——全档位1.0无损(3s档96帧≈1.2GB纹理);
          // 若再现层驱逐(视频/页面/面板齐闪透明)把预算降回 500*1024*1024
          let VD_SCALE = 1.0;
          if (v.videoWidth && v.videoHeight) {
            const fit0 = Math.min(v.offsetWidth / v.videoWidth, v.offsetHeight / v.videoHeight);
            const cw = v.videoWidth * fit0, ch = v.videoHeight * fit0;   // 内容区
            VD_SCALE = Math.max(0.4, Math.min(1.0, Math.sqrt(1300 * 1024 * 1024 / (cw * ch * 4 * N * 1.4))));
          }
          let iw, ih;
          if (v.videoWidth && v.videoHeight) {
            const fit = Math.min(v.offsetWidth / v.videoWidth, v.offsetHeight / v.videoHeight);
            iw = Math.max(2, Math.round(Math.min(v.videoWidth, v.videoWidth * fit * VD_SCALE)));
            ih = Math.max(2, Math.round(Math.min(v.videoHeight, v.videoHeight * fit * VD_SCALE)));
          } else { iw = Math.max(2, Math.round(v.offsetWidth * VD_SCALE)); ih = Math.max(2, Math.round(v.offsetHeight * VD_SCALE)); }
          if (canvas.width !== iw || canvas.height !== ih) {
            canvas.width = iw; canvas.height = ih;   // 重设即清空——立即补画上一显示帧,不开透明窗
            if (vd.lastShown) { try { c2d.drawImage(vd.lastShown, 0, 0, iw, ih); } catch (_) {} }
          }
          const now = performance.now();
          if (!ring) {
            ring = [];
            for (let i = 0; i < N; i++) { const c = document.createElement('canvas'); c.width = iw; c.height = ih; ring.push({ c, t: 0 }); }
            ri = 0;
            console.log('[ac4] 画面环建立: N=' + N + ' 容量=' + (N / 60).toFixed(2) + 's DELAY=' + DELAY_MS + 'ms');
          }
          // 绝对网格采帧: 槽位对齐wall-clock网格。短停摆(≤3槽)回填当前帧(视觉无感);
          // 长停摆/后台节流作废槽位(t=0)→显示层落到旧帧=定格——延迟量绝不塌陷
          // (v2教训: 长停摆回填当前帧=漏拍的时间位被塞进新画面=画面超前声音,永久失步)
          const slotIdx = Math.floor(now / STEP);
          if (lastT === 0) lastT = slotIdx;
          if (slotIdx > lastT) {
            const gap = slotIdx - lastT;
            const fillN = Math.min(gap, 3);
            const voidN = Math.min(Math.max(gap - fillN, 0), N - fillN);
            for (let k = 0; k < voidN; k++) { ring[ri % N].t = 0; ri++; }   // 旧槽作废(没拍到的就是没有,不造假帧)
            for (let k = fillN; k >= 1; k--) {
              const slot = ring[ri % N]; ri++;
              const s2d = slot.c.getContext('2d');
              s2d.fillStyle = '#000'; s2d.fillRect(0, 0, slot.c.width, slot.c.height);
              const vw = v.videoWidth, vh = v.videoHeight;
              if (vw && vh) {
                const fit = (getComputedStyle(v).objectFit || 'contain');
                const sc = fit === 'cover' ? Math.max(slot.c.width / vw, slot.c.height / vh) : Math.min(slot.c.width / vw, slot.c.height / vh);
                const dw = vw * sc, dh = vh * sc;
                try { s2d.drawImage(v, (slot.c.width - dw) / 2, (slot.c.height - dh) / 2, dw, dh); } catch (e) {}
              }
              slot.t = now - (k - 1) * STEP;   // 近端补帧的网格时刻
            }
            lastT = slotIdx;
          }
          const target = now - DELAY_MS;
          let bestF = null;
          for (let i = 0; i < N; i++) { const sl = ring[i]; if (sl.t && sl.t <= target && (!bestF || sl.t > bestF.t)) bestF = sl; }
          // 只在显示帧变化时重绘(60rAF→30fps有效,GPU负载减半)
          if (bestF) { c2d.drawImage(bestF.c, 0, 0, canvas.width, canvas.height); vd.lastShown = bestF.c; }
        } else if (!v.isConnected || (v.offsetWidth <= 10 && v.offsetHeight <= 10)) {
          // video已被SPA替换/尺寸塌死 — 停环自动重找(旧版:display:none空转到天荒地老,音画失步无提示)
          addLog('<span class="ac-sys">视频元素失效,自动重找…</span>');
          deactivateVideoDelay();
          scheduleVideoRetry();
          return;
        }
        // 瞬时paused(切清晰度/缓冲):定格上一帧,不藏canvas — 旧版display:none会露出未延迟原画闪一下
        vd.rafId = requestAnimationFrame(tick);
      };
      vd = { canvas, video: v, rafId: 0 };
      vd.rafId = requestAnimationFrame(tick);
      addLog(`<span class="ac-sys">画面延迟 ${(DELAY_MS / 1000).toFixed(1)}s 已激活(通用视频探测)</span>`);
    } catch (e) { addLog(`<span class="ac-err">画面延迟失败: ${e.message}</span>`); }
  }
  function deactivateVideoDelay() {
    clearTimeout(window.__vrT);   // 撤销挂起的视频重试
    if (!vd) return;
    cancelAnimationFrame(vd.rafId);
    if (vd.canvas) vd.canvas.remove();
    vd = null;
  }

})();
