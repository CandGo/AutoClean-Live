// Isolated content script. Word lists and model state never enter the page.
(() => {
  if (globalThis.autoCleanLive) return;
  globalThis.autoCleanLive = true;
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'live' || port.sender.url !== chrome.runtime.getURL('engine/index.html')) return;
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    const shadow = host.attachShadow({mode: 'closed'});
    const bar = document.createElement('div'), label = document.createElement('span');
    const caption = document.createElement('div'), stop = document.createElement('button');
    const base = 'position:absolute;color:white;background:#101923ed;border-radius:8px;font:14px/1.5 system-ui,sans-serif;';
    bar.style.cssText = base + 'right:16px;top:16px;max-width:calc(100vw - 60px);padding:8px 14px;pointer-events:auto';
    caption.style.cssText = base + 'left:50%;bottom:12%;transform:translateX(-50%);width:max-content;max-width:82vw;overflow-wrap:anywhere;text-align:center;padding:5px 16px;font-size:clamp(18px,2.1vw,36px)';
    caption.hidden = true;
    stop.style.cssText = 'margin-left:8px;cursor:pointer;background:#59e2bc;color:#0a2522;border:none;border-radius:5px;padding:4px 9px';
    stop.textContent = '停止 Stop';
    stop.onclick = () => port.postMessage({type: 'stop'});
    const manage = document.createElement('button');
    manage.style.cssText = stop.style.cssText + ';background:#183634;color:#59e2bc';
    manage.textContent = '词表 Words';
    manage.onclick = event => { if (event.isTrusted) port.postMessage({type: 'manage'}); };
    const controls = document.createElement('span');
    controls.style.whiteSpace = 'nowrap';
    controls.append(manage, stop);
    bar.append(label, controls);
    shadow.append(bar, caption);
    document.documentElement.append(host);
    let cancelVideo, running = false;
    const leave = () => { port.disconnect(); cleanup(); };
    const cleanup = () => {
      window.removeEventListener('pagehide', leave);
      cancelVideo?.();
      host.remove();
    };
    window.addEventListener('pagehide', leave, {once: true});
    port.onMessage.addListener(msg => {
      if (msg.type === 'status') label.textContent = msg.text;
      if (msg.type === 'caption') { caption.textContent = msg.text; caption.hidden = !msg.text; }
      if (msg.type === 'running') {
        running = true;
        if (msg.video) cancelVideo = delayVideo(msg.delay);
      }
    });
    port.onDisconnect.addListener(() => {
      if (running) { cleanup(); return; }
      manage.hidden = stop.hidden = true;
      if (!label.textContent || label.textContent.includes('Loading')) label.textContent = '已停止 · Stopped';
      setTimeout(cleanup, 6000);
    });
  });

  function findVideo() {
    let best = null, score = 0;
    function scan(root, depth) {
      if (!root || depth > 4) return;
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) scan(element.shadowRoot, depth + 1);
        if (element.tagName === 'IFRAME') scan(element.contentDocument, depth + 1);
        if (element.tagName !== 'VIDEO' || element.readyState < 2) continue;
        const area = element.offsetWidth * element.offsetHeight;
        const rank = area + (element.paused ? 0 : 1e6);
        if (area > 100 && rank > score) { best = element; score = rank; }
      }
    }
    scan(document, 0);
    return best;
  }

  // Bound memory and use timestamps, not frame counts: background tabs can skip frames.
  function delayVideo(seconds) {
    const delay = seconds * 1000, step = 1000 / 24, size = Math.ceil(delay / step) + 3;
    let video, canvas, timer, raf, ring = [], next = 0, last = -Infinity;
    function reset() {
      canvas?.remove();
      canvas = null;
      ring = [];
      next = 0;
    }
    function attach() {
      reset();
      video = findVideo();
      if (!video) { timer = setTimeout(attach, 2000); return; }
      canvas = video.ownerDocument.createElement('canvas');
      canvas.style.cssText = 'position:absolute;pointer-events:none;z-index:2;background:black';
      video.after(canvas);
      const scale = Math.min(1, Math.sqrt(160 * 1024 ** 2 / (4 * size * video.videoWidth * video.videoHeight)));
      canvas.width = Math.max(2, Math.floor(video.videoWidth * scale));
      canvas.height = Math.max(2, Math.floor(video.videoHeight * scale));
      raf = requestAnimationFrame(tick);
    }
    function tick(now) {
      if (!video.isConnected || video.offsetWidth < 10 || video.offsetHeight < 10) {
        reset(); timer = setTimeout(attach, 1000); return;
      }
      raf = requestAnimationFrame(tick);
      if (now - last < step) return;
      last = now;
      const style = canvas.style;
      style.left = video.offsetLeft + 'px'; style.top = video.offsetTop + 'px';
      style.width = video.offsetWidth + 'px'; style.height = video.offsetHeight + 'px';
      style.objectFit = getComputedStyle(video).objectFit;
      if (!video.paused && video.readyState >= 2) {
        const slot = ring[next] ||= {image: document.createElement('canvas')};
        if (!slot.time) { slot.image.width = canvas.width; slot.image.height = canvas.height; }
        try { slot.image.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height); }
        catch { reset(); cancelAnimationFrame(raf); return; }
        slot.time = now;
        next = (next + 1) % size;
      }
      let best;
      for (const item of ring) {
        if (item.time <= now - delay && (!best || item.time > best.time)) best = item;
      }
      if (best) canvas.getContext('2d').drawImage(best.image, 0, 0);
    }
    attach();
    return () => { clearTimeout(timer); cancelAnimationFrame(raf); reset(); };
  }
})();
