/**
 * content.js — Chạy trong mọi frame.
 *   • Frame nào cũng bắt được click và sinh XPath.
 *   • Chỉ frame top dựng panel. Frame con gửi kết quả về top qua background.
 */
(function () {
  'use strict';

  if (window.__xapInjected) return;
  window.__xapInjected = true;

  const IS_TOP = window.top === window;
  const B = window.XPathBuilder;

  let picking = false;
  let panel = null;          // shadow root chứa UI
  let host = null;           // element host của shadow
  let overlayRoot = null;
  let lastCandidates = [];
  let lastFrameInfo = null;
  let hoverEl = null;
  let outputFormat = 'raw';

  /* ================================================================== *
   * Overlay highlight
   * ================================================================== */

  let overlayHost = null;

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

  const BOX_COLORS = {
    hover:  { border: '#6FB4FF', bg: 'rgba(111,180,255,.14)', label: '#6FB4FF' },
    target: { border: '#5EE6A8', bg: 'rgba(94,230,168,.16)',  label: '#5EE6A8' },
    anchor: { border: '#FFB454', bg: 'rgba(255,180,84,.14)',  label: '#FFB454' },
    match:  { border: '#C08BFF', bg: 'rgba(192,139,255,.12)', label: '#C08BFF' },
  };

  function drawBox(el, kind, label) {
    if (!el || !el.getBoundingClientRect) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return;
    const c = BOX_COLORS[kind] || BOX_COLORS.hover;
    const box = document.createElement('div');
    Object.assign(box.style, {
      position: 'fixed',
      left: r.left + 'px', top: r.top + 'px',
      width: r.width + 'px', height: r.height + 'px',
      border: '2px solid ' + c.border,
      background: c.bg,
      borderRadius: '2px',
      boxSizing: 'border-box',
      pointerEvents: 'none',
    });
    if (label) {
      const tag = document.createElement('span');
      tag.textContent = label;
      Object.assign(tag.style, {
        position: 'absolute', top: '-19px', left: '-2px',
        font: '600 11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace',
        color: '#0C0D12', background: c.label,
        padding: '0 5px', borderRadius: '2px', whiteSpace: 'nowrap',
      });
      box.appendChild(tag);
    }
    ensureOverlay().appendChild(box);
  }

  function clearOverlay(kindClass) {
    if (!overlayRoot) return;
    overlayRoot.innerHTML = '';
    void kindClass;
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
    // Phần tử nằm trong shadow root của chúng ta
    const root = el.getRootNode ? el.getRootNode() : null;
    if (root && root.host && (root.host === host || root.host === overlayHost)) return true;
    return false;
  }

  function onMouseMove(ev) {
    if (!picking) return;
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

  function swallow(ev) {
    if (!picking) return;
    if (isOurs(deepTarget(ev))) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
  }

  function onKeyDown(ev) {
    if (ev.key === 'Escape' && picking) {
      ev.preventDefault();
      setPicking(false);
    }
  }

  function setPicking(on) {
    picking = !!on;
    hoverEl = null;
    clearOverlay();
    document.documentElement.style.cursor = picking ? 'crosshair' : '';
    if (IS_TOP && panel) updatePickButton();
  }

  function inShadowDom(el) {
    let node = el;
    while (node) {
      const root = node.getRootNode ? node.getRootNode() : null;
      if (root && root.nodeType === 11 && root.host) return true;      // DocumentFragment
      node = root && root.host ? root.host : null;
    }
    return false;
  }

  function handlePick(el) {
    setPicking(false);
    broadcastPicking(false);   // frame khác cũng phải thoát chế độ chọn

    const shadowed = inShadowDom(el);
    const candidates = shadowed ? [] : B.build(el, document, { limit: 12 });
    const info = B.describeElement(el);

    const frameInfo = IS_TOP ? null : {
      url: location.href,
      name: window.name || null,
    };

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

    // Giữ tham chiếu element thật để highlight lại khi hover candidate
    lastCandidates = candidates;
    lastFrameInfo = frameInfo;

    drawBox(el, 'target', 'target');

    if (IS_TOP) {
      renderResult(payload);
    } else {
      try {
        chrome.runtime.sendMessage({ type: 'XAP_RESULT_FROM_FRAME', payload: payload });
      } catch (e) { /* extension context invalidated */ }
    }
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
    '|(\\b(?:normalize-space|contains|concat|text|starts-with|ends-with|not|last|position' +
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
    switch (outputFormat) {
      case 'py':
        return 'driver.find_element(By.XPATH, ' + wrap(xpath) + ')';
      case 'java':
        return 'driver.findElement(By.xpath(' + '"' + xpath.replace(/"/g, '\\"') + '"' + '));';
      case 'pw':
        return 'page.locator(' + wrap('xpath=' + xpath) + ')';
      case 'cs':
        return 'driver.FindElement(By.XPath(' + '"' + xpath.replace(/"/g, '\\"') + '"' + '));';
      case 'robot':
        return 'Click Element    xpath:' + xpath;
      default:
        return xpath;
    }
  }

  async function buildPanel() {
    if (panel) return panel;
    host = document.createElement('div');
    host.id = 'xap-host';
    Object.assign(host.style, {
      position: 'fixed', zIndex: '2147483647', top: '0', left: '0',
      width: '0', height: '0',
    });
    document.documentElement.appendChild(host);
    panel = host.attachShadow({ mode: 'open' });

    let css = '';
    try {
      css = await fetch(chrome.runtime.getURL('src/panel.css')).then((r) => r.text());
    } catch (e) { /* ignore */ }

    panel.innerHTML =
      '<style>' + css + '</style>' +
      '<div class="wrap" part="wrap">' +
        '<header class="bar" id="bar">' +
          '<span class="dot"></span>' +
          '<span class="ttl">XPath Axes</span>' +
          '<div class="grow"></div>' +
          '<button class="ico" id="min" title="Thu gọn">–</button>' +
          '<button class="ico" id="close" title="Đóng">×</button>' +
        '</header>' +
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
          '<div id="elinfo"></div>' +
          '<div id="list" class="list">' +
            '<p class="empty">Bấm <b>Chọn phần tử</b> rồi click vào phần tử trên trang.<br>' +
            'Phím tắt: <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> · <kbd>Esc</kbd> để thoát.</p>' +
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

    wireEvents();
    return panel;
  }

  function $(sel) { return panel.querySelector(sel); }

  function updatePickButton() {
    const btn = $('#pick');
    if (!btn) return;
    btn.textContent = picking ? 'Đang chọn… (Esc để huỷ)' : 'Chọn phần tử';
    btn.classList.toggle('on', picking);
  }

  function wireEvents() {
    $('#pick').addEventListener('click', () => {
      const next = !picking;
      broadcastPicking(next);
      setPicking(next);
    });

    $('#close').addEventListener('click', () => {
      broadcastPicking(false);
      setPicking(false);
      host.remove();
      panel = null; host = null;
    });

    $('#min').addEventListener('click', () => {
      const body = $('#body');
      const hidden = body.style.display === 'none';
      body.style.display = hidden ? '' : 'none';
      $('#min').textContent = hidden ? '–' : '+';
    });

    $('#fmt').addEventListener('change', (e) => {
      outputFormat = e.target.value;
    });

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
    window.addEventListener('mouseup', () => { dragging = false; });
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
    if (nodes.length === 1 && nodes[0].scrollIntoView) {
      nodes[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
      setTimeout(() => { clearOverlay(); drawBox(nodes[0], 'match', 'match'); }, 400);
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
               'Dùng shadow root piercing của framework (Playwright, hoặc execute_script với shadowRoot).</div>';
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
        const c = cands[+btn.dataset.i];
        copyText(formatOutput(c.xpath), btn);
      });
    });
    list.querySelectorAll('.test').forEach((btn) => {
      btn.addEventListener('click', () => {
        const c = cands[+btn.dataset.i];
        $('#q').value = c.xpath;
        runTest(c.xpath);
      });
    });

    // Hover candidate → highlight target + anchor tương ứng
    list.querySelectorAll('.cand').forEach((art) => {
      art.addEventListener('mouseenter', () => {
        const i = +art.dataset.i;
        const real = lastCandidates[i];
        if (!real) return;
        clearOverlay();
        const nodes = B.evalAll(real.xpath, document);
        if (nodes && nodes[0]) drawBox(nodes[0], 'target', 'target');
        if (real.anchor) drawBox(real.anchor, 'anchor', 'anchor');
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
    try {
      chrome.runtime.sendMessage({ type: 'XAP_SET_PICKING', value: on });
    } catch (e) {}
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === 'XAP_TOGGLE_PANEL') {
      if (!IS_TOP) return;
      (async () => {
        if (panel) {
          broadcastPicking(false);
          setPicking(false);
          host.remove(); panel = null; host = null;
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
        if (IS_TOP) { await buildPanel(); }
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
        lastCandidates = [];       // element thật nằm ở frame khác, không highlight lại được
        renderResult(msg.payload);
        sendResponse({ ok: true });
      })();
      return true;
    }
  });

  /* ================================================================== *
   * Khởi tạo listener
   * ================================================================== */

  document.addEventListener('mousemove', onMouseMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('mousedown', swallow, true);
  document.addEventListener('mouseup', swallow, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('scroll', () => { if (picking) clearOverlay(); }, true);
  window.addEventListener('resize', () => clearOverlay());
})();
