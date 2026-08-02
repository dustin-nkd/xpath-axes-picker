/**
 * content.js — Chạy trong mọi frame.
 *   • Frame nào cũng bắt được click và sinh XPath.
 *   • Chỉ frame top dựng panel. Frame con gửi kết quả về top qua background.
 */
(function () {
  'use strict';

  // Instance cũ có thể vẫn còn trên trang sau khi extension được tải lại.
  // Nếu nó còn sống thì thôi, còn chết rồi thì gỡ sạch rồi nạp đè lên.
  if (window.__xapInjected) {
    let alive = false;
    try { alive = typeof window.__xapPing === 'function' && window.__xapPing(); } catch (e) {}
    if (alive) return;
    try { if (window.__xapTeardown) window.__xapTeardown(); } catch (e) {}
  }
  window.__xapInjected = true;

  const IS_TOP = window.top === window;
  const B = window.XPathBuilder;

  let picking = false;
  let panel = null;            // shadow root chứa UI
  let host = null;             // element host của shadow
  let overlayHost = null;
  let overlayRoot = null;
  let lastCandidates = [];
  let lastPayload = null;
  let hoverEl = null;
  let lastMouse = { x: 0, y: 0 };
  let countdownTimer = null;
  let observer = null;
  let staleTimer = null;

  const settings = { format: 'raw', left: null, top: null, collapsed: false };

  /* ================================================================== *
   * An toàn khi extension bị reload
   * ================================================================== */

  /**
   * Sau khi reload extension, content script cũ vẫn nằm trên trang nhưng
   * chrome.runtime đã chết. Không kiểm tra thì mọi thao tác sẽ throw im lặng
   * và người dùng tưởng tool hỏng.
   */
  function ctxAlive() {
    try {
      return !!(chrome && chrome.runtime && chrome.runtime.id);
    } catch (e) {
      return false;
    }
  }

  // Cho instance nạp sau kiểm tra xem instance này còn kết nối không
  window.__xapPing = ctxAlive;

  function guardContext() {
    if (ctxAlive()) return true;
    showDeadBanner();
    return false;
  }

  function showDeadBanner() {
    if (!panel) return;
    const bar = panel.querySelector('#dead');
    if (bar) bar.hidden = false;
    setPicking(false);
  }

  /* ================================================================== *
   * Overlay highlight — bám theo scroll thay vì biến mất
   * ================================================================== */

  const BOX_COLORS = {
    hover:  { border: '#6FB4FF', bg: 'rgba(111,180,255,.14)', label: '#6FB4FF' },
    target: { border: '#5EE6A8', bg: 'rgba(94,230,168,.16)',  label: '#5EE6A8' },
    anchor: { border: '#FFB454', bg: 'rgba(255,180,84,.14)',  label: '#FFB454' },
    match:  { border: '#C08BFF', bg: 'rgba(192,139,255,.12)', label: '#C08BFF' },
  };

  let boxes = [];      // [{ el, kind, label, node }]
  let rafId = null;
  let frameSkip = 0;

  function ensureOverlay() {
    if (overlayHost && document.documentElement.contains(overlayHost)) return overlayRoot;

    // Shadow DOM để CSS của trang (nhất là các rule !important) không đụng vào box.
    overlayHost = document.createElement('div');
    overlayHost.id = 'xap-overlay-host';
    overlayHost.style.cssText =
      'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483646';
    document.documentElement.appendChild(overlayHost);

    const sr = overlayHost.attachShadow({ mode: 'open' });
    overlayRoot = document.createElement('div');
    overlayRoot.style.cssText =
      'position:fixed;inset:0;pointer-events:none;contain:layout style size';
    sr.appendChild(overlayRoot);
    return overlayRoot;
  }

  function createBoxNode(kind, label) {
    const c = BOX_COLORS[kind] || BOX_COLORS.hover;
    const box = document.createElement('div');
    box.style.cssText =
      'position:fixed;box-sizing:border-box;pointer-events:none;border-radius:2px;' +
      'border:2px solid ' + c.border + ';background:' + c.bg + ';';
    if (label) {
      const tag = document.createElement('span');
      tag.textContent = label;
      tag.style.cssText =
        'position:absolute;top:-19px;left:-2px;padding:0 5px;border-radius:2px;' +
        'white-space:nowrap;color:#0C0D12;background:' + c.label + ';' +
        'font:600 11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace';
      box.appendChild(tag);
    }
    return box;
  }

  function drawBox(el, kind, label) {
    if (!el || !el.getBoundingClientRect) return;
    const node = createBoxNode(kind, label);
    ensureOverlay().appendChild(node);
    boxes.push({ el: el, kind: kind, label: label, node: node });
    positionBoxes();
    startTracking();
  }

  function positionBoxes() {
    for (const b of boxes) {
      const r = b.el.getBoundingClientRect();
      if ((r.width === 0 && r.height === 0) || !b.el.isConnected) {
        b.node.style.display = 'none';
        continue;
      }
      b.node.style.display = '';
      b.node.style.left = r.left + 'px';
      b.node.style.top = r.top + 'px';
      b.node.style.width = r.width + 'px';
      b.node.style.height = r.height + 'px';
    }
  }

  /**
   * Box bám theo phần tử qua rAF thay vì bị xoá khi scroll.
   * Chạy cách frame để đỡ tốn CPU — 30fps là quá đủ cho việc highlight.
   */
  function tick() {
    if (!boxes.length) { rafId = null; return; }
    if ((frameSkip = (frameSkip + 1) % 2) === 0) positionBoxes();
    rafId = requestAnimationFrame(tick);
  }

  function startTracking() {
    if (rafId == null && boxes.length) rafId = requestAnimationFrame(tick);
  }

  function clearOverlay() {
    boxes = [];
    if (overlayRoot) overlayRoot.innerHTML = '';
    if (rafId != null) { cancelAnimationFrame(rafId); rafId = null; }
  }

  /* ================================================================== *
   * Đếm ngược để bắt element chỉ hiện khi hover
   * ================================================================== */

  function showCountdown(n) {
    let el = overlayRoot && overlayRoot.querySelector('#xap-cd');
    if (!el) {
      el = document.createElement('div');
      el.id = 'xap-cd';
      el.style.cssText =
        'position:fixed;padding:6px 12px;border-radius:6px;pointer-events:none;' +
        'background:#C08BFF;color:#14151C;white-space:nowrap;' +
        'font:600 12px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;' +
        'box-shadow:0 4px 14px rgba(0,0,0,.4)';
      ensureOverlay().appendChild(el);
    }
    el.textContent = n > 0 ? 'Chọn sau ' + n + 's — giữ chuột trên phần tử' : 'Đang chọn…';
    el.style.left = Math.min(window.innerWidth - 220, lastMouse.x + 16) + 'px';
    el.style.top = Math.max(8, lastMouse.y - 38) + 'px';
  }

  function hideCountdown() {
    const el = overlayRoot && overlayRoot.querySelector('#xap-cd');
    if (el) el.remove();
  }

  /**
   * Dropdown, tooltip, nút ẩn trong row đều biến mất khi rời chuột, nên không
   * click vào được. Đếm ngược cho phép giữ chuột tại chỗ để chúng vẫn hiện,
   * rồi lấy phần tử ngay dưới con trỏ khi hết giờ.
   */
  function startCountdown(seconds) {
    cancelCountdown();
    let left = seconds;
    showCountdown(left);
    countdownTimer = setInterval(() => {
      left -= 1;
      if (left > 0) { showCountdown(left); return; }
      cancelCountdown();
      const el = deepElementFromPoint(lastMouse.x, lastMouse.y);
      if (el && !isOurs(el)) handlePick(el);
    }, 1000);
  }

  function cancelCountdown() {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    hideCountdown();
  }

  function deepElementFromPoint(x, y) {
    let el = document.elementFromPoint(x, y);
    // Xuyên qua shadow root lồng nhau để lấy phần tử thật sự nằm dưới con trỏ
    while (el && el.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  /* ================================================================== *
   * Pick mode
   * ================================================================== */

  function deepTarget(ev) {
    const path = ev.composedPath ? ev.composedPath() : [];
    return path.length ? path[0] : ev.target;
  }

  function isOurs(el) {
    if (!el) return false;
    if (el === host || el === overlayHost) return true;
    if (host && host.contains(el)) return true;
    if (overlayHost && overlayHost.contains(el)) return true;
    const root = el.getRootNode ? el.getRootNode() : null;
    if (root && root.host && (root.host === host || root.host === overlayHost)) return true;
    return false;
  }

  function onMouseMove(ev) {
    if (!picking) return;
    lastMouse = { x: ev.clientX, y: ev.clientY };
    if (countdownTimer) return;      // đang đếm ngược thì đừng đổi highlight
    const el = deepTarget(ev);
    if (!el || el.nodeType !== 1 || isOurs(el)) return;
    if (el === hoverEl) return;
    hoverEl = el;
    clearOverlay();
    drawBox(el, 'hover', '<' + (el.localName || '?') + '>');
  }

  function onClick(ev) {
    if (!picking) return;
    const el = deepTarget(ev);
    if (isOurs(el)) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
    handlePick(el);
  }

  /**
   * Chặn mọi event có thể khiến trang phản ứng khi đang chọn.
   * Thiếu pointerdown/touchstart là site vẫn điều hướng đi mất, mất luôn kết quả.
   */
  function swallow(ev) {
    if (!picking) return;
    if (isOurs(deepTarget(ev))) return;
    if (ev.cancelable) ev.preventDefault();
    ev.stopPropagation();
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
  }

  function onKeyDown(ev) {
    if (!picking) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      cancelCountdown();
      setPicking(false);
      broadcastPicking(false);
      return;
    }
    if (ev.key === 'f' || ev.key === 'F') {
      ev.preventDefault();
      ev.stopPropagation();
      if (countdownTimer) cancelCountdown();
      else startCountdown(3);
    }
  }

  function setPicking(on) {
    picking = !!on;
    hoverEl = null;
    if (!picking) cancelCountdown();
    clearOverlay();
    document.documentElement.style.cursor = picking ? 'crosshair' : '';
    if (IS_TOP && panel) updatePickButton();
  }

  function inShadowDom(el) {
    let node = el;
    while (node) {
      const root = node.getRootNode ? node.getRootNode() : null;
      if (root && root.nodeType === 11 && root.host) return true;
      node = root && root.host ? root.host : null;
    }
    return false;
  }

  function handlePick(el) {
    setPicking(false);
    broadcastPicking(false);

    const shadowed = inShadowDom(el);
    const candidates = shadowed ? [] : B.build(el, document, { limit: 12 });
    const info = B.describeElement(el);

    const frameInfo = IS_TOP ? null : { url: location.href, name: window.name || null };

    const payload = {
      candidates: candidates.map((c) => ({
        xpath: c.xpath, tier: c.tier, score: c.score,
        strategy: c.strategy, axis: c.axis,
        anchorLabel: c.anchorLabel, warning: c.warning,
      })),
      info: info,
      shadowed: shadowed,
      frameInfo: frameInfo,
    };

    lastCandidates = candidates;

    drawBox(el, 'target', 'target');

    if (IS_TOP) {
      renderResult(payload);
    } else if (guardContext()) {
      try {
        chrome.runtime.sendMessage({ type: 'XAP_RESULT_FROM_FRAME', payload: payload });
      } catch (e) { /* context chết giữa chừng */ }
    }
  }

  /* ================================================================== *
   * Theo dõi DOM đổi (SPA re-render)
   * ================================================================== */

  function startObserving() {
    if (observer || !IS_TOP) return;
    observer = new MutationObserver((muts) => {
      if (!lastPayload || !panel) return;

      // Chính overlay và panel của extension cũng là mutation trên
      // documentElement. Không lọc thì vừa chọn xong đã báo "DOM đã đổi".
      const relevant = muts.some((m) => {
        if (isOurs(m.target)) return false;
        const touched = [].concat(
          Array.from(m.addedNodes || []),
          Array.from(m.removedNodes || [])
        );
        if (touched.length) return !touched.every(isOurs);
        return true;
      });
      if (!relevant) return;

      clearTimeout(staleTimer);
      staleTimer = setTimeout(markStale, 500);
    });
    observer.observe(document.documentElement, {
      childList: true, subtree: true,
      attributes: true, attributeFilter: ['id', 'class', 'data-testid', 'hidden'],
    });
  }

  function stopObserving() {
    if (observer) { observer.disconnect(); observer = null; }
    clearTimeout(staleTimer);
  }

  function markStale() {
    if (!panel || !lastPayload) return;
    const bar = panel.querySelector('#stale');
    if (bar) bar.hidden = false;
  }

  /** Chạy lại toàn bộ XPath đang hiện, đánh dấu cái nào không còn trỏ đúng. */
  function reverifyAll() {
    if (!panel || !lastPayload) return;
    const results = B.reverify(lastPayload.candidates.map((c) => c.xpath), document);
    panel.querySelectorAll('.cand').forEach((art, i) => {
      const r = results[i];
      if (!r) return;
      art.classList.toggle('dead', !r.ok);
      let tagEl = art.querySelector('.livecount');
      if (!tagEl) {
        tagEl = document.createElement('span');
        tagEl.className = 'livecount';
        art.querySelector('.chead').appendChild(tagEl);
      }
      tagEl.textContent = r.matches === 1 ? '' : (r.matches === 0 ? 'không còn khớp' : r.matches + ' khớp');
    });
    const bar = panel.querySelector('#stale');
    if (bar) bar.hidden = true;
  }

  /* ================================================================== *
   * Panel (chỉ frame top)
   * ================================================================== */

  const TIER_META = {
    attribute: { label: 'ATTRIBUTE', cls: 'attr' },
    text:      { label: 'TEXT',      cls: 'text' },
    axes:      { label: 'AXES',      cls: 'axes' },
    position:  { label: 'POSITION',  cls: 'pos'  },
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  const HL_RE = new RegExp(
    "('[^']*'|\"[^\"]*\")" +
    '|(\\b(?:ancestor-or-self|ancestor|following-sibling|following|preceding-sibling|preceding' +
    '|descendant-or-self|descendant|parent|child|self|attribute|namespace)::)' +
    '|(@[\\w:.-]+)' +
    '|(\\b(?:normalize-space|contains|concat|text|starts-with|not|last|position' +
    '|count|local-name|name|string-length|translate|substring|and|or)\\b)' +
    '|(\\[|\\]|\\(|\\))' +
    '|(\\/\\/|\\/)', 'g'
  );

  function hlXPath(xp) {
    let out = '', last = 0, m;
    HL_RE.lastIndex = 0;
    while ((m = HL_RE.exec(xp)) !== null) {
      out += esc(xp.slice(last, m.index));
      const t = m[0];
      const cls = m[1] ? 'x-str' : m[2] ? 'x-axis' : m[3] ? 'x-attr'
                : m[4] ? 'x-fn' : m[5] ? 'x-punc' : 'x-slash';
      out += '<span class="' + cls + '">' + esc(t) + '</span>';
      last = m.index + t.length;
    }
    return out + esc(xp.slice(last));
  }

  function formatOutput(xpath) {
    const q = xpath.includes('"') ? "'" : '"';
    const wrap = (s) => q + s + q;
    const dq = '"' + xpath.replace(/"/g, '\\"') + '"';
    switch (settings.format) {
      case 'py':    return 'driver.find_element(By.XPATH, ' + wrap(xpath) + ')';
      case 'java':  return 'driver.findElement(By.xpath(' + dq + '));';
      case 'pw':    return 'page.locator(' + wrap('xpath=' + xpath) + ')';
      case 'cs':    return 'driver.FindElement(By.XPath(' + dq + '));';
      case 'robot': return 'Click Element    xpath:' + xpath;
      default:      return xpath;
    }
  }

  /* --- Nạp CSS: fetch → background → CSS dự phòng --------------------- */

  const FALLBACK_CSS = [
    '.wrap{position:fixed;right:18px;bottom:18px;width:412px;max-width:calc(100vw - 24px);',
    'max-height:78vh;display:flex;flex-direction:column;background:#14151C;color:#E6E8F2;',
    'border:1px solid #2E3140;border-radius:10px;box-shadow:0 18px 48px rgba(0,0,0,.55);',
    'font:13px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;overflow:hidden}',
    '*{box-sizing:border-box}.grow{flex:1}',
    '.bar{display:flex;align-items:center;gap:8px;padding:9px 12px;background:#1B1D27;',
    'border-bottom:1px solid #2E3140;cursor:grab}',
    '.ttl{font-size:12px;font-weight:650;letter-spacing:.06em;text-transform:uppercase}',
    '.dot{width:7px;height:7px;border-radius:50%;background:#C08BFF}',
    '.ico{width:22px;height:22px;border:0;border-radius:5px;background:transparent;color:#8B90A8;cursor:pointer}',
    '.body{display:flex;flex-direction:column;min-height:0}',
    '.row{display:flex;align-items:center;gap:8px}.toolbar{padding:10px 12px;border-bottom:1px solid #2E3140}',
    '.pick{flex:1;height:34px;padding:0 12px;white-space:nowrap;overflow:hidden;',
    'text-overflow:ellipsis;border:1px solid #2E3140;border-radius:6px;background:#232634;',
    'color:#E6E8F2;font:inherit;font-weight:600;cursor:pointer}.pick.on{background:#C08BFF;color:#14151C}',
    '.fmt{height:34px}',
    '.fmt{padding:7px;border:1px solid #2E3140;border-radius:6px;background:#1B1D27;color:#8B90A8;font:12px inherit}',
    '.list{overflow-y:auto;flex:1;min-height:0;padding:6px}',
    '.empty{margin:0;padding:22px 16px;text-align:center;color:#8B90A8;font-size:12px}',
    '.cand{padding:9px 10px;border:1px solid #2E3140;border-radius:7px;background:#1B1D27;margin-bottom:6px}',
    '.cand.dead{opacity:.45;border-color:#FF7A88}',
    '.chead{display:flex;align-items:center;gap:7px;margin-bottom:7px}',
    '.badge{font:600 9.5px/1 ui-monospace,Menlo,monospace;letter-spacing:.09em;padding:4px 5px;',
    'border-radius:3px;color:#14151C}.badge.attr{background:#5EE6A8}.badge.text{background:#6FB4FF}',
    '.badge.axes{background:#C08BFF}.badge.pos{background:#FFB454}',
    '.strat{font:11px ui-monospace,Menlo,monospace;color:#8B90A8}',
    '.score{font:600 11px ui-monospace,Menlo,monospace;color:#8B90A8}',
    '.meter{width:44px;height:3px;border-radius:3px;background:#2E3140;overflow:hidden}',
    '.meter i{display:block;height:100%;background:#5EE6A8}',
    '.xp{display:block;font:12px/1.6 ui-monospace,Menlo,monospace;color:#E6E8F2;background:#14151C;',
    'border:1px solid #2E3140;border-radius:5px;padding:7px 8px;overflow-wrap:anywhere;',
    'word-break:normal;user-select:all}',
    '.x-str{color:#5EE6A8}.x-axis{color:#C08BFF;font-weight:600}.x-attr{color:#6FB4FF}',
    '.x-fn{color:#F2D06B}.x-punc,.x-slash{color:#5F657E}',
    '.anchor{display:flex;align-items:center;gap:6px;margin-top:6px;font:11px ui-monospace,Menlo,monospace}',
    '.anchor .ax{color:#C08BFF}.anchor .an{color:#FFB454}.anchor .arrow{color:#5F657E}',
    '.warnline{margin-top:5px;font-size:11px;color:#C9A26B}',
    '.acts{display:flex;gap:6px;margin-top:8px}',
    '.mini{padding:4px 10px;border:1px solid #2E3140;border-radius:5px;background:#232634;',
    'color:#8B90A8;font:11px inherit;cursor:pointer}.mini.ok{background:#5EE6A8;color:#14151C}',
    '.tester{padding:10px 12px;border-top:1px solid #2E3140;background:#1B1D27}',
    '.lbl{display:block;margin-bottom:6px;font:600 10px inherit;letter-spacing:.09em;',
    'text-transform:uppercase;color:#5F657E}',
    '.q{flex:1;min-width:0;padding:7px 9px;border:1px solid #2E3140;border-radius:6px;',
    'background:#14151C;color:#E6E8F2;font:12px ui-monospace,Menlo,monospace}',
    '.cnt{min-width:66px;text-align:right;font:600 11px ui-monospace,Menlo,monospace;color:#5F657E}',
    '.cnt.good{color:#5EE6A8}.cnt.warn{color:#FFB454}.cnt.bad{color:#FF7A88}',
    '.el{padding:10px 12px;background:#1B1D27;border-bottom:1px solid #2E3140}',
    '.sel{font:12px ui-monospace,Menlo,monospace;color:#5EE6A8;word-break:break-all}',
    '.sel .dim{color:#5F657E}.txt{margin-top:4px;font-size:11.5px;color:#8B90A8}',
    '.note{padding:8px 12px;font-size:11.5px;border-bottom:1px solid #2E3140}',
    '.note.warn{background:rgba(255,180,84,.09);color:#FFCE8A}',
    '.note.bad{background:rgba(255,122,136,.09);color:#FFA3AC}',
    '.strip{display:flex;align-items:center;gap:8px;padding:7px 12px;font-size:11.5px;',
    'background:rgba(255,180,84,.1);color:#FFCE8A;border-bottom:1px solid #2E3140}',
    '.strip.err{background:rgba(255,122,136,.12);color:#FFA3AC}',
    '[hidden]{display:none !important}',
    '.livecount{font:10px ui-monospace,Menlo,monospace;color:#FF7A88}',
    'kbd{font:11px ui-monospace,Menlo,monospace;background:#232634;border:1px solid #2E3140;',
    'border-radius:4px;padding:1px 4px;color:#E6E8F2}',
  ].join('');

  async function loadPanelCss() {
    if (ctxAlive()) {
      // Đường chính. Có thể fail nếu trang có CSP chặn chrome-extension://
      try {
        const res = await fetch(chrome.runtime.getURL('src/panel.css'));
        if (res.ok) {
          const text = await res.text();
          if (text && text.length > 200) return text;
        }
      } catch (e) { /* rơi xuống đường dự phòng */ }

      // Service worker không bị CSP của trang ràng buộc
      try {
        const res = await chrome.runtime.sendMessage({ type: 'XAP_GET_CSS' });
        if (res && res.css && res.css.length > 200) return res.css;
      } catch (e) { /* rơi xuống CSS nhúng sẵn */ }
    }
    return FALLBACK_CSS;
  }

  async function loadSettings() {
    if (!ctxAlive()) return;
    try {
      const r = await chrome.storage.local.get('xap');
      if (r && r.xap) Object.assign(settings, r.xap);
    } catch (e) { /* dùng mặc định */ }
  }

  function saveSettings() {
    if (!ctxAlive()) return;
    try { chrome.storage.local.set({ xap: settings }); } catch (e) {}
  }

  async function buildPanel() {
    if (panel) return panel;
    await loadSettings();

    host = document.createElement('div');
    host.id = 'xap-host';
    host.style.cssText = 'position:fixed;z-index:2147483647;top:0;left:0;width:0;height:0';
    document.documentElement.appendChild(host);
    panel = host.attachShadow({ mode: 'open' });

    const css = await loadPanelCss();

    panel.innerHTML =
      '<style>' + css + '</style>' +
      '<div class="wrap">' +
        '<header class="bar" id="bar">' +
          '<span class="dot"></span>' +
          '<span class="ttl">XPath Axes</span>' +
          '<div class="grow"></div>' +
          '<button class="ico" id="min" title="Thu gọn">–</button>' +
          '<button class="ico" id="close" title="Đóng">×</button>' +
        '</header>' +
        '<div class="strip err" id="dead" hidden>' +
          'Extension đã được tải lại. Reload trang này để tiếp tục dùng.' +
        '</div>' +
        '<div class="body" id="body">' +
          '<div class="row toolbar">' +
            '<button class="pick" id="pick">Chọn phần tử</button>' +
            '<select class="fmt" id="fmt" title="Định dạng khi copy">' +
              '<option value="raw">XPath thuần</option>' +
              '<option value="py">Selenium Python</option>' +
              '<option value="java">Selenium Java</option>' +
              '<option value="cs">Selenium C#</option>' +
              '<option value="pw">Playwright</option>' +
              '<option value="robot">Robot Framework</option>' +
            '</select>' +
          '</div>' +
          '<div class="strip" id="stale" hidden>' +
            '<span class="grow">DOM đã thay đổi, kết quả có thể không còn đúng.</span>' +
            '<button class="mini" id="recheck">Kiểm tra lại</button>' +
          '</div>' +
          '<div id="elinfo"></div>' +
          '<div id="list" class="list">' +
            '<p class="empty">Bấm <b>Chọn phần tử</b> rồi click vào phần tử trên trang.<br>' +
            'Phần tử chỉ hiện khi hover: giữ chuột trên nó rồi nhấn <kbd>F</kbd> để đếm ngược 3 giây.<br>' +
            '<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> bật/tắt · <kbd>Esc</kbd> huỷ.</p>' +
          '</div>' +
          '<div class="tester">' +
            '<label class="lbl">Kiểm tra XPath</label>' +
            '<div class="row">' +
              '<input id="q" class="q" placeholder="//div[@id=\'app\']//button" spellcheck="false">' +
              '<span id="cnt" class="cnt">—</span>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    applySettings();
    wireEvents();
    startObserving();
    return panel;
  }

  function $(sel) { return panel.querySelector(sel); }

  function applySettings() {
    $('#fmt').value = settings.format;
    const wrap = panel.querySelector('.wrap');
    if (settings.left != null && settings.top != null) {
      // Kẹp vào trong màn hình phòng khi cửa sổ nhỏ đi so với lần trước
      const x = Math.max(0, Math.min(window.innerWidth - 120, settings.left));
      const y = Math.max(0, Math.min(window.innerHeight - 40, settings.top));
      wrap.style.right = 'auto'; wrap.style.bottom = 'auto';
      wrap.style.left = x + 'px'; wrap.style.top = y + 'px';
    }
    if (settings.collapsed) {
      $('#body').style.display = 'none';
      $('#min').textContent = '+';
    }
  }

  function updatePickButton() {
    const btn = panel && panel.querySelector('#pick');
    if (!btn) return;
    // Nhãn phải ngắn và một dòng, nếu không nút sẽ cao vọt lên khi bật chọn.
    // Hướng dẫn phím tắt để ở tooltip và ở khối trống bên dưới.
    btn.textContent = picking ? 'Đang chọn…' : 'Chọn phần tử';
    btn.title = picking
      ? 'Esc để huỷ · F để đếm ngược 3 giây'
      : 'Click vào phần tử trên trang để sinh XPath';
    btn.classList.toggle('on', picking);
  }

  function wireEvents() {
    $('#pick').addEventListener('click', () => {
      if (!guardContext()) return;
      const next = !picking;
      broadcastPicking(next);
      setPicking(next);
    });

    $('#close').addEventListener('click', () => {
      broadcastPicking(false);
      setPicking(false);
      stopObserving();
      host.remove();
      panel = null; host = null; lastPayload = null;
    });

    $('#min').addEventListener('click', () => {
      const body = $('#body');
      const hidden = body.style.display === 'none';
      body.style.display = hidden ? '' : 'none';
      $('#min').textContent = hidden ? '–' : '+';
      settings.collapsed = !hidden;
      saveSettings();
    });

    $('#fmt').addEventListener('change', (e) => {
      settings.format = e.target.value;
      saveSettings();
    });

    $('#recheck').addEventListener('click', reverifyAll);

    const q = $('#q');
    let t = null;
    q.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(() => runTest(q.value.trim()), 250);
    });

    // Kéo thả panel
    const bar = $('#bar');
    const wrap = panel.querySelector('.wrap');
    let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    bar.addEventListener('mousedown', (e) => {
      if (e.target.classList.contains('ico')) return;
      dragging = true;
      const r = wrap.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      wrap.style.right = 'auto'; wrap.style.bottom = 'auto';
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const nx = Math.max(0, Math.min(window.innerWidth - 100, ox + e.clientX - sx));
      const ny = Math.max(0, Math.min(window.innerHeight - 40, oy + e.clientY - sy));
      wrap.style.left = nx + 'px'; wrap.style.top = ny + 'px';
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      const r = wrap.getBoundingClientRect();
      settings.left = r.left; settings.top = r.top;
      saveSettings();
    });
  }

  function runTest(xp) {
    const cnt = $('#cnt');
    clearOverlay();
    if (!xp) { cnt.textContent = '—'; cnt.className = 'cnt'; return; }
    const nodes = B.evalAll(xp, document);
    if (nodes === null) {
      cnt.textContent = 'sai cú pháp';
      cnt.className = 'cnt bad';
      return;
    }
    cnt.textContent = nodes.length + ' khớp';
    cnt.className = 'cnt ' + (nodes.length === 1 ? 'good' : nodes.length === 0 ? 'bad' : 'warn');
    nodes.slice(0, 60).forEach((n, i) => {
      if (n.nodeType === 1) drawBox(n, 'match', nodes.length > 1 ? String(i + 1) : 'match');
    });
    // Box bám theo scroll nên cuộn tới nơi là đủ, không cần vẽ lại
    if (nodes.length === 1 && nodes[0].scrollIntoView) {
      nodes[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }

  function renderElementInfo(info, shadowed, frameInfo) {
    const box = $('#elinfo');
    if (!info) { box.innerHTML = ''; return; }
    const cls = info.classes.length ? '.' + info.classes.join('.') : '';
    const idPart = info.id ? '#' + esc(info.id) : '';
    let notes = '';
    if (frameInfo) {
      notes += '<div class="note warn">Phần tử nằm trong iframe. Nhớ switch_to.frame trước khi tìm.' +
               '<br><span class="mono">' + esc(frameInfo.url.slice(0, 90)) + '</span></div>';
    }
    if (shadowed) {
      notes += '<div class="note bad">Phần tử nằm trong Shadow DOM — XPath không xuyên qua được. ' +
               'Dùng shadow root piercing của framework, hoặc execute_script với shadowRoot.</div>';
    }
    box.innerHTML =
      '<div class="el">' +
        '<code class="sel">&lt;' + esc(info.tag) + '&gt;' +
        '<span class="dim">' + idPart + esc(cls) + '</span></code>' +
        (info.text ? '<div class="txt">' + esc(info.text) + '</div>' : '') +
      '</div>' + notes;
  }

  function renderResult(payload) {
    if (!panel) return;
    lastPayload = payload;
    const staleBar = $('#stale');
    if (staleBar) staleBar.hidden = true;

    renderElementInfo(payload.info, payload.shadowed, payload.frameInfo);

    const list = $('#list');
    const cands = payload.candidates || [];

    if (!cands.length) {
      list.innerHTML = '<p class="empty">Không sinh được XPath nào verify thành công cho phần tử này.</p>';
      return;
    }

    list.innerHTML = cands.map((c, i) => {
      const meta = TIER_META[c.tier] || TIER_META.position;
      const anchor = c.anchorLabel
        ? '<div class="anchor"><span class="ax">' + esc(c.axis || '') + '</span>' +
          '<span class="arrow">◄─</span><span class="an">' + esc(c.anchorLabel) + '</span></div>'
        : '';
      const warn = c.warning ? '<div class="warnline">' + esc(c.warning) + '</div>' : '';
      return (
        '<article class="cand" data-i="' + i + '">' +
          '<div class="chead">' +
            '<span class="badge ' + meta.cls + '">' + meta.label + '</span>' +
            '<span class="strat">' + esc(c.strategy || '') + '</span>' +
            '<div class="grow"></div>' +
            '<span class="score" title="Độ ổn định ước tính">' + c.score + '</span>' +
            '<div class="meter"><i style="width:' + c.score + '%"></i></div>' +
          '</div>' +
          '<code class="xp">' + hlXPath(c.xpath) + '</code>' +
          anchor + warn +
          '<div class="acts">' +
            '<button class="mini copy" data-i="' + i + '">Copy</button>' +
            '<button class="mini test" data-i="' + i + '">Kiểm tra</button>' +
          '</div>' +
        '</article>'
      );
    }).join('');

    list.querySelectorAll('.copy').forEach((btn) => {
      btn.addEventListener('click', () => {
        copyText(formatOutput(cands[+btn.dataset.i].xpath), btn);
      });
    });
    list.querySelectorAll('.test').forEach((btn) => {
      btn.addEventListener('click', () => {
        const xp = cands[+btn.dataset.i].xpath;
        $('#q').value = xp;
        runTest(xp);
      });
    });

    // Hover candidate → highlight target + anchor tương ứng
    list.querySelectorAll('.cand').forEach((art) => {
      art.addEventListener('mouseenter', () => {
        const real = lastCandidates[+art.dataset.i];
        if (!real) return;
        clearOverlay();
        const node = B.firstMatch(real.xpath, document);
        if (node && node.nodeType === 1) drawBox(node, 'target', 'target');
        if (real.anchor && real.anchor.isConnected) drawBox(real.anchor, 'anchor', 'anchor');
      });
      art.addEventListener('mouseleave', clearOverlay);
    });
  }

  function copyText(text, btn) {
    const done = () => {
      if (!btn) return;
      const old = btn.textContent;
      btn.textContent = 'Đã copy';
      btn.classList.add('ok');
      setTimeout(() => { btn.textContent = old; btn.classList.remove('ok'); }, 1200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) {}
    ta.remove();
  }

  /* ================================================================== *
   * Messaging
   * ================================================================== */

  function broadcastPicking(on) {
    if (!ctxAlive()) return;
    try { chrome.runtime.sendMessage({ type: 'XAP_SET_PICKING', value: on }); } catch (e) {}
  }

  if (ctxAlive()) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || !msg.type) return;

      if (msg.type === 'XAP_TOGGLE_PANEL') {
        if (!IS_TOP) return;
        (async () => {
          if (panel) {
            broadcastPicking(false);
            setPicking(false);
            stopObserving();
            host.remove(); panel = null; host = null; lastPayload = null;
          } else {
            await buildPanel();
            broadcastPicking(true);
            setPicking(true);
          }
          sendResponse({ ok: true });
        })();
        return true;
      }

      if (msg.type === 'XAP_START_PICK') {
        (async () => {
          if (IS_TOP) await buildPanel();
          setPicking(true);
          sendResponse({ ok: true });
        })();
        return true;
      }

      if (msg.type === 'XAP_SET_PICKING') {
        setPicking(msg.value);
        return;
      }

      if (msg.type === 'XAP_RESULT_TO_TOP') {
        if (!IS_TOP) return;
        (async () => {
          await buildPanel();
          lastCandidates = [];   // element thật ở frame khác, không highlight lại được
          renderResult(msg.payload);
          sendResponse({ ok: true });
        })();
        return true;
      }
    });
  }

  /* ================================================================== *
   * Khởi tạo listener
   * ================================================================== */

  const CAP = { capture: true, passive: false };

  document.addEventListener('mousemove', onMouseMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);

  // Mọi event có thể khiến trang phản ứng khi đang chọn
  const SWALLOWED = ['mousedown', 'mouseup', 'auxclick', 'dblclick', 'contextmenu',
                     'pointerdown', 'pointerup', 'touchstart', 'touchend', 'submit'];
  SWALLOWED.forEach((name) => document.addEventListener(name, swallow, CAP));

  window.addEventListener('resize', positionBoxes);

  /** Gỡ sạch listener, observer và DOM đã chèn để instance mới thay thế được. */
  function teardown() {
    try { cancelCountdown(); } catch (e) {}
    try { stopObserving(); } catch (e) {}
    try { clearOverlay(); } catch (e) {}

    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
    SWALLOWED.forEach((name) => document.removeEventListener(name, swallow, CAP));
    window.removeEventListener('resize', positionBoxes);

    if (host) { host.remove(); host = null; panel = null; }
    if (overlayHost) { overlayHost.remove(); overlayHost = null; overlayRoot = null; }
    document.documentElement.style.cursor = '';
    picking = false;
    window.__xapInjected = false;
  }

  window.__xapTeardown = teardown;
})();
