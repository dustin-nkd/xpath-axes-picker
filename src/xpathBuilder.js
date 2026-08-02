/**
 * xpathBuilder.js — Lõi sinh XPath.
 * Thuần logic, không phụ thuộc chrome.* API. Có thể test bằng Node + jsdom.
 *
 * Chiến lược 4 tầng:
 *   Tier 1 — Attribute định danh trực tiếp (id, data-testid, name, aria-label...)
 *   Tier 2 — Text của chính element
 *   Tier 3 — Axes: mượn anchor gần nhất rồi nối tới target bằng axis
 *   Tier 4 — Positional fallback (fragile, chỉ dùng khi bí)
 *
 * Mọi candidate đều được verify bằng document.evaluate trước khi trả về.
 */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Cấu hình
   * ------------------------------------------------------------------ */

  // Attribute có khả năng định danh, xếp theo độ tin cậy giảm dần.
  const IDENTIFYING_ATTRS = [
    { name: 'data-testid', score: 96 },
    { name: 'data-test-id', score: 96 },
    { name: 'data-test', score: 95 },
    { name: 'data-qa', score: 95 },
    { name: 'data-qa-id', score: 95 },
    { name: 'data-cy', score: 95 },
    { name: 'data-automation-id', score: 94 },
    { name: 'data-automationid', score: 94 },
    { name: 'data-track-id', score: 88 },
    { name: 'id', score: 90 },
    { name: 'name', score: 84 },
    { name: 'aria-label', score: 80 },
    { name: 'for', score: 78 },
    { name: 'placeholder', score: 76 },
    { name: 'alt', score: 72 },
    { name: 'title', score: 70 },
    { name: 'role', score: 40 },
  ];

  // Giá trị attribute trông như được sinh động → giảm mạnh điểm ổn định.
  const DYNAMIC_VALUE_PATTERNS = [
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i,     // uuid
    /\d{4,}/,                                     // chuỗi số dài
    /^:[a-z0-9]+:$/i,                             // React useId → :r1:
    /^(ember|ext-gen|yui|mat-|cdk-|ng-|radix-|headlessui-|downshift-)/i,
    /^[a-z]+[-_][0-9a-f]{6,}$/i,                  // prefix + hash
    /^[0-9a-f]{16,}$/i,                           // hash thuần
  ];

  // Class trông như utility / hash → không dùng làm định danh.
  const UNSTABLE_CLASS_PATTERNS = [
    /\d{3,}/,
    /^[a-z]+_[a-z0-9]+__[a-z0-9]{4,}$/i,          // CSS Modules
    /^(css|sc|jsx|emotion)-[0-9a-z]{4,}$/i,       // styled-components / emotion
    /^(m|p)[trblxy]?-\d+(\.\d+)?$/,               // tailwind spacing
    /^(w|h|min-w|min-h|max-w|max-h)-/,
    /^(text|bg|border|ring|shadow|rounded|font|leading|tracking|opacity|z)-/,
    /^(flex|grid|block|inline|inline-block|hidden|table|contents|flow-root)$/,
    /^(items|justify|content|self|place|gap|space|order|col|row)-/,
    /^(absolute|relative|fixed|sticky|static)$/,
    /^(hover|focus|active|group|peer|dark|sm|md|lg|xl|2xl):/,
    /^(overflow|cursor|select|pointer|transition|duration|ease|transform|scale|rotate|translate)-/,
  ];

  // Thẻ hay đóng vai anchor mang text mô tả.
  const LABELISH_TAGS = ['label', 'th', 'td', 'legend', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
                         'dt', 'dd', 'caption', 'summary', 'figcaption', 'strong', 'b', 'a'];

  // Anchor thuộc nhóm này mang ý nghĩa ngữ nghĩa rõ → cộng điểm.
  const SEMANTIC_ANCHOR_TAGS = new Set(
    ['label', 'th', 'td', 'legend', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dt', 'caption']
  );

  // Thẻ container hay bao quanh một "cụm" logic.
  const CONTAINER_TAGS = ['form', 'fieldset', 'tr', 'li', 'article', 'section',
                          'nav', 'aside', 'header', 'footer', 'dialog', 'tbody',
                          'table', 'div', 'span', 'td', 'main', 'ul', 'ol', 'dl'];

  const MAX_ANCESTOR_DEPTH = 6;   // số cấp cha tối đa khi đi tìm anchor
  const MAX_SIBLING_SCAN   = 4;   // số sibling mỗi hướng khi quét
  const MAX_TEXT_LEN       = 60;  // text dài hơn thì cắt và dùng contains()

  const REVERSE_AXES = new Set([
    'ancestor', 'ancestor-or-self', 'preceding', 'preceding-sibling',
  ]);

  /* ------------------------------------------------------------------ *
   * Tiện ích XPath
   * ------------------------------------------------------------------ */

  /** Escape chuỗi cho XPath 1.0 (không có escape char → phải dùng concat). */
  function xpStr(value) {
    const s = String(value);
    if (!s.includes("'")) return "'" + s + "'";
    if (!s.includes('"')) return '"' + s + '"';
    const parts = s.split("'").map((p) => "'" + p + "'");
    return 'concat(' + parts.join(', "\'", ') + ')';
  }

  /** Tên thẻ dùng trong XPath. SVG/MathML cần local-name() vì phân biệt hoa thường. */
  function tagFor(el) {
    const isHtml = !el.namespaceURI || el.namespaceURI === 'http://www.w3.org/1999/xhtml';
    if (isHtml) return el.tagName.toLowerCase();
    return "*[local-name()=" + xpStr(el.localName) + ']';
  }

  /** Tên thẻ ngắn để hiển thị. */
  function displayTag(el) {
    return (el.localName || el.tagName || '?').toLowerCase();
  }

  // Cache trong phạm vi một lần build(). Cùng một anchor bị đánh giá lại
  // nhiều lần qua các attempt khác nhau, cache cắt được phần lớn chi phí.
  let _cache = null;

  /** Chạy XPath, trả về mảng node theo document order. */
  function evalAll(xpath, doc, contextNode) {
    if (_cache && !contextNode && _cache.has(xpath)) return _cache.get(xpath);
    const res = evalAllUncached(xpath, doc, contextNode);
    if (_cache && !contextNode) _cache.set(xpath, res);
    return res;
  }

  function evalAllUncached(xpath, doc, contextNode) {
    try {
      const result = doc.evaluate(
        xpath,
        contextNode || doc,
        null,
        // ORDERED_NODE_SNAPSHOT_TYPE = 7
        7,
        null
      );
      const out = [];
      for (let i = 0; i < result.snapshotLength; i++) out.push(result.snapshotItem(i));
      return out;
    } catch (err) {
      return null; // XPath sai cú pháp
    }
  }

  /** XPath này có trỏ đúng 1 node và đúng target không? */
  function isUniqueMatch(xpath, target, doc) {
    const nodes = evalAll(xpath, doc);
    return !!nodes && nodes.length === 1 && nodes[0] === target;
  }

  function normalizeText(str) {
    return String(str || '').replace(/\s+/g, ' ').trim();
  }

  function isDynamicValue(value) {
    return DYNAMIC_VALUE_PATTERNS.some((re) => re.test(value));
  }

  function stableClasses(el) {
    if (!el.classList) return [];
    return Array.from(el.classList).filter(
      (c) => c.length >= 3 && c.length <= 40 && !UNSTABLE_CLASS_PATTERNS.some((re) => re.test(c))
    );
  }

  /* ------------------------------------------------------------------ *
   * Candidate
   * ------------------------------------------------------------------ */

  function makeCandidate(xpath, opts) {
    return {
      xpath: xpath,
      tier: opts.tier,                 // 'attribute' | 'text' | 'axes' | 'position'
      score: Math.max(1, Math.min(100, Math.round(opts.score))),
      strategy: opts.strategy,         // mô tả ngắn hiển thị trên badge
      axis: opts.axis || null,         // tên axis đã dùng (nếu có)
      anchor: opts.anchor || null,     // element neo, để highlight trên trang
      anchorLabel: opts.anchorLabel || null,
      warning: opts.warning || null,
      matches: opts.matches || 1,
    };
  }

  /* ------------------------------------------------------------------ *
   * Tier 1 — Attribute định danh
   * ------------------------------------------------------------------ */

  function tier1_attributes(el, doc) {
    const out = [];
    const tag = tagFor(el);

    for (const spec of IDENTIFYING_ATTRS) {
      const raw = el.getAttribute && el.getAttribute(spec.name);
      if (!raw) continue;
      const value = raw.trim();
      if (!value || value.length > 120) continue;

      const dynamic = isDynamicValue(value);
      const score = dynamic ? spec.score * 0.42 : spec.score;
      const warning = dynamic ? 'Giá trị trông như được sinh động, có thể đổi sau mỗi lần load' : null;

      // Dạng ngắn: //*[@attr='value']
      const anyTag = '//*[@' + spec.name + '=' + xpStr(value) + ']';
      if (isUniqueMatch(anyTag, el, doc)) {
        out.push(makeCandidate(anyTag, {
          tier: 'attribute', score: score,
          strategy: '@' + spec.name, warning: warning,
        }));
      }

      // Dạng có thẻ: //button[@attr='value'] — dài hơn nhưng rõ ràng hơn
      const withTag = '//' + tag + '[@' + spec.name + '=' + xpStr(value) + ']';
      if (isUniqueMatch(withTag, el, doc)) {
        out.push(makeCandidate(withTag, {
          tier: 'attribute', score: score - 1,
          strategy: displayTag(el) + ' + @' + spec.name, warning: warning,
        }));
      }
    }

    // Kết hợp nhiều attribute yếu để tạo định danh mạnh (vd: input[@type][@name])
    const combo = [];
    for (const name of ['type', 'role', 'name', 'value']) {
      const v = el.getAttribute && el.getAttribute(name);
      if (v && v.length <= 40 && !isDynamicValue(v)) {
        combo.push('@' + name + '=' + xpStr(v));
      }
    }
    if (combo.length >= 2) {
      const xp = '//' + tag + '[' + combo.join(' and ') + ']';
      if (isUniqueMatch(xp, el, doc)) {
        out.push(makeCandidate(xp, {
          tier: 'attribute', score: 74, strategy: 'Kết hợp attribute',
        }));
      }
    }

    // Class ổn định
    const classes = stableClasses(el);
    for (const cls of classes.slice(0, 3)) {
      const xp = '//' + tag + "[contains(concat(' ', normalize-space(@class), ' '), " +
                 xpStr(' ' + cls + ' ') + ')]';
      if (isUniqueMatch(xp, el, doc)) {
        out.push(makeCandidate(xp, {
          tier: 'attribute', score: 58, strategy: 'class .' + cls,
          warning: 'Class có thể đổi khi refactor CSS',
        }));
        break;
      }
    }

    return out;
  }

  /* ------------------------------------------------------------------ *
   * Tier 2 — Text
   * ------------------------------------------------------------------ */

  function tier2_text(el, doc) {
    const out = [];
    const tag = tagFor(el);

    const fullText = normalizeText(el.textContent);
    if (!fullText || fullText.length > 200) return out;

    // Text trực tiếp (không tính con) — chính xác hơn khi element có con
    const directText = normalizeText(
      Array.from(el.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.nodeValue)
        .join(' ')
    );

    const variants = [];
    if (directText && directText.length <= MAX_TEXT_LEN) {
      variants.push({
        expr: 'normalize-space(text())=' + xpStr(directText),
        label: 'text() khớp chính xác', score: 76,
      });
    }
    if (fullText.length <= MAX_TEXT_LEN) {
      variants.push({
        expr: 'normalize-space(.)=' + xpStr(fullText),
        label: 'text khớp chính xác', score: 74,
      });
    }
    const snippet = fullText.slice(0, 32).trim();
    if (snippet.length >= 3) {
      variants.push({
        expr: 'contains(normalize-space(.), ' + xpStr(snippet) + ')',
        label: 'text chứa đoạn', score: 64,
      });
    }

    for (const v of variants) {
      const xp = '//' + tag + '[' + v.expr + ']';
      if (isUniqueMatch(xp, el, doc)) {
        out.push(makeCandidate(xp, {
          tier: 'text', score: v.score, strategy: v.label,
          warning: 'Sẽ vỡ nếu trang đổi ngôn ngữ hoặc sửa nội dung',
        }));
      }
    }

    return out;
  }

  /* ------------------------------------------------------------------ *
   * Tier 3 — Axes (phần chính)
   * ------------------------------------------------------------------ */

  /**
   * Sinh XPath định danh cho một anchor. Chỉ nhận anchor thực sự unique.
   * Trả về { xpath, label, score } hoặc null.
   */
  function anchorExpression(el, doc) {
    const tag = tagFor(el);

    for (const spec of IDENTIFYING_ATTRS) {
      const raw = el.getAttribute && el.getAttribute(spec.name);
      if (!raw) continue;
      const value = raw.trim();
      if (!value || value.length > 100 || isDynamicValue(value)) continue;
      const xp = '//' + tag + '[@' + spec.name + '=' + xpStr(value) + ']';
      if (isUniqueMatch(xp, el, doc)) {
        return { xpath: xp, label: displayTag(el) + '[@' + spec.name + ']', score: spec.score };
      }
    }

    // Text làm anchor — nhưng chỉ khi nó thực sự "thuộc về" element này.
    // Element có con mà lấy normalize-space(.) sẽ nối text của mọi con lại,
    // sinh ra thứ như //tr[normalize-space(.)='DH-1043Lê Thu HàĐang giao Duyệt Huỷ'].
    const hasElementChild = el.children && el.children.length > 0;

    if (!hasElementChild) {
      const text = normalizeText(el.textContent);
      if (text && text.length <= MAX_TEXT_LEN && text.length >= 2) {
        const xp = '//' + tag + '[normalize-space(.)=' + xpStr(text) + ']';
        if (isUniqueMatch(xp, el, doc)) {
          return { xpath: xp, label: displayTag(el) + ' "' + text.slice(0, 24) + '"', score: 72 };
        }
      }
    } else {
      const direct = normalizeText(
        Array.from(el.childNodes)
          .filter((n) => n.nodeType === 3)
          .map((n) => n.nodeValue)
          .join(' ')
      );
      if (direct && direct.length >= 2 && direct.length <= MAX_TEXT_LEN) {
        const xp = '//' + tag + '[normalize-space(text())=' + xpStr(direct) + ']';
        if (isUniqueMatch(xp, el, doc)) {
          return { xpath: xp, label: displayTag(el) + ' "' + direct.slice(0, 24) + '"', score: 68 };
        }
      }
    }

    const classes = stableClasses(el);
    for (const cls of classes.slice(0, 2)) {
      const xp = '//' + tag + "[contains(concat(' ', normalize-space(@class), ' '), " +
                 xpStr(' ' + cls + ' ') + ')]';
      if (isUniqueMatch(xp, el, doc)) {
        return { xpath: xp, label: displayTag(el) + '.' + cls, score: 56 };
      }
    }

    return null;
  }

  /**
   * Nối anchor → target qua một axis, tự tính index nếu cần.
   * Xử lý đúng thứ tự ngược cho các reverse axes.
   */
  function joinByAxis(anchorXPath, axis, targetTagExpr, target, doc) {
    const base = anchorXPath + '/' + axis + '::' + targetTagExpr;
    let nodes = evalAll(base, doc);
    if (!nodes || nodes.length === 0) return null;

    // document.evaluate luôn trả document order; reverse axes đánh index ngược lại.
    if (REVERSE_AXES.has(axis)) nodes = nodes.slice().reverse();

    const idx = nodes.indexOf(target);
    if (idx === -1) return null;
    if (nodes.length === 1) return { xpath: base, index: 0 };
    return { xpath: base + '[' + (idx + 1) + ']', index: idx + 1 };
  }

  /**
   * Mức phạt cho việc phải dùng index.
   * Index càng lớn thì XPath càng phụ thuộc số lượng phần tử xung quanh,
   * nên phạt tăng dần thay vì phạt cố định.
   */
  function indexPenalty(index) {
    if (!index) return 0;
    return Math.min(34, 7 + index * 3);
  }

  /** Thu thập các anchor tiềm năng quanh target, kèm quan hệ với target. */
  function collectAnchors(el, doc) {
    const anchors = [];
    const seen = new Set();

    function push(node, relation, meta) {
      if (!node || node === el || seen.has(node)) return;
      if (node.nodeType !== 1) return;
      seen.add(node);
      anchors.push(Object.assign({ node: node, relation: relation }, meta || {}));
    }

    // 1. label[for] trỏ tới id của target — quan hệ mạnh nhất trong form
    const id = el.getAttribute && el.getAttribute('id');
    if (id) {
      const labels = evalAll('//label[@for=' + xpStr(id) + ']', doc);
      if (labels && labels.length) push(labels[0], 'label-for');
    }

    // 2. Sibling hai hướng
    let prev = el.previousElementSibling;
    for (let i = 0; i < MAX_SIBLING_SCAN && prev; i++, prev = prev.previousElementSibling) {
      push(prev, 'preceding-sibling');
    }
    let next = el.nextElementSibling;
    for (let i = 0; i < MAX_SIBLING_SCAN && next; i++, next = next.nextElementSibling) {
      push(next, 'following-sibling');
    }

    // 3. Đi lên cây cha
    let parent = el.parentElement;
    for (let depth = 1; depth <= MAX_ANCESTOR_DEPTH && parent && parent.tagName !== 'HTML'; depth++) {
      push(parent, 'ancestor', { depth: depth });

      // 3b. Node mang text mô tả nằm trong cùng container (label, th, heading...)
      const sel = LABELISH_TAGS.join(',');
      let descendants = [];
      try {
        descendants = Array.from(parent.querySelectorAll(sel));
      } catch (e) { /* ignore */ }

      for (const d of descendants.slice(0, 12)) {
        if (d === el || d.contains(el)) continue;
        const t = normalizeText(d.textContent);
        if (!t || t.length < 2 || t.length > MAX_TEXT_LEN) continue;
        const before = !!(d.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
        push(d, before ? 'preceding' : 'following', { container: parent, depth: depth });
      }

      parent = parent.parentElement;
    }

    return anchors;
  }

  function tier3_axes(el, doc, budget) {
    const out = [];
    const limit = budget == null ? 14 : budget;
    const targetTag = tagFor(el);
    const anchors = collectAnchors(el, doc);

    for (const a of anchors) {
      if (out.length >= limit) break;
      const expr = anchorExpression(a.node, doc);
      if (!expr) continue;

      const attempts = [];

      switch (a.relation) {
        case 'label-for':
          attempts.push({ axis: 'following', tag: targetTag, bonus: 6,
                          note: 'label[@for] → field tương ứng' });
          attempts.push({ axis: 'following-sibling', tag: targetTag, bonus: 8 });
          break;

        case 'preceding-sibling':
          attempts.push({ axis: 'following-sibling', tag: targetTag, bonus: 10 });
          break;

        case 'following-sibling':
          attempts.push({ axis: 'preceding-sibling', tag: targetTag, bonus: 8 });
          break;

        case 'ancestor':
          attempts.push({ axis: 'descendant', tag: targetTag,
                          bonus: 6 - Math.min(a.depth, 5) });
          break;

        case 'preceding':
          attempts.push({ axis: 'following', tag: targetTag,
                          bonus: 2 - Math.min(a.depth, 4) });
          break;

        case 'following':
          attempts.push({ axis: 'preceding', tag: targetTag,
                          bonus: 0 - Math.min(a.depth, 4) });
          break;
      }

      const semanticBonus = SEMANTIC_ANCHOR_TAGS.has(displayTag(a.node)) ? 7 : 0;

      for (const at of attempts) {
        const joined = joinByAxis(expr.xpath, at.axis, at.tag, el, doc);
        if (!joined || !isUniqueMatch(joined.xpath, el, doc)) continue;

        const penalty = indexPenalty(joined.index);
        const score = Math.round(expr.score * 0.72) + (at.bonus || 0) + semanticBonus - penalty;

        out.push(makeCandidate(joined.xpath, {
          tier: 'axes',
          score: score,
          strategy: at.axis + '::',
          axis: at.axis,
          anchor: a.node,
          anchorLabel: expr.label,
          warning: joined.index
            ? 'Dùng index [' + joined.index + '], sẽ lệch nếu thêm/bớt phần tử cùng cấp'
            : null,
        }));
      }

      // Biến thể: neo vào container rồi lọc bằng predicate chứa anchor.
      // Ví dụ: //div[contains(@class,'card')][.//h3[text()='A']]//button
      if (a.container && (a.relation === 'preceding' || a.relation === 'following')) {
        const anchorIsLeaf = !a.node.children || a.node.children.length === 0;
        const cTag = tagFor(a.container);
        const cText = normalizeText(a.node.textContent);

        if (anchorIsLeaf && cText && cText.length <= MAX_TEXT_LEN &&
            CONTAINER_TAGS.includes(displayTag(a.container))) {
          const inner = displayTag(a.node);
          const scoped = '//' + cTag + '[.//' + inner + '[normalize-space(.)=' + xpStr(cText) + ']]' +
                         '//' + targetTag;
          const nodes = evalAll(scoped, doc);
          if (nodes && nodes.length) {
            let xp = scoped;
            let usedIndex = 0;
            if (nodes.length > 1) {
              const i = nodes.indexOf(el);
              if (i === -1) continue;
              usedIndex = i + 1;
              xp = '(' + scoped + ')[' + usedIndex + ']';
            }
            if (isUniqueMatch(xp, el, doc)) {
              const semantic = SEMANTIC_ANCHOR_TAGS.has(inner) ? 7 : 0;
              out.push(makeCandidate(xp, {
                tier: 'axes',
                score: 64 + semantic - Math.min(a.depth, 4) * 2 - indexPenalty(usedIndex),
                strategy: 'container + predicate',
                axis: 'descendant',
                anchor: a.node,
                anchorLabel: displayTag(a.container) + ' chứa "' + cText.slice(0, 20) + '"',
                warning: usedIndex
                  ? 'Dùng index [' + usedIndex + '] trong container'
                  : null,
              }));
            }
          }
        }
      }
    }

    return out;
  }

  /* ------------------------------------------------------------------ *
   * Tier 4 — Positional fallback
   * ------------------------------------------------------------------ */

  function indexAmongSiblings(el) {
    let i = 1;
    let sib = el.previousElementSibling;
    while (sib) {
      if (sib.localName === el.localName) i++;
      sib = sib.previousElementSibling;
    }
    return i;
  }

  function absolutePath(el) {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1) {
      const tag = displayTag(node);
      if (tag === 'html') { parts.unshift('html'); break; }
      parts.unshift(tag + '[' + indexAmongSiblings(node) + ']');
      node = node.parentElement;
    }
    return '/' + parts.join('/');
  }

  function tier4_position(el, doc) {
    const out = [];

    // Đường dẫn rút gọn từ tổ tiên gần nhất có định danh
    let node = el.parentElement;
    const trail = [displayTag(el) + '[' + indexAmongSiblings(el) + ']'];
    for (let d = 0; d < MAX_ANCESTOR_DEPTH && node && node.tagName !== 'HTML'; d++) {
      const expr = anchorExpression(node, doc);
      if (expr) {
        const xp = expr.xpath + '/' + trail.join('/');
        if (isUniqueMatch(xp, el, doc)) {
          out.push(makeCandidate(xp, {
            tier: 'position',
            score: 34 - d * 2,
            strategy: 'Đường dẫn từ tổ tiên',
            anchor: node,
            anchorLabel: expr.label,
            warning: 'Phụ thuộc cấu trúc DOM, dễ vỡ khi layout đổi',
          }));
          break;
        }
      }
      trail.unshift(displayTag(node) + '[' + indexAmongSiblings(node) + ']');
      node = node.parentElement;
    }

    const abs = absolutePath(el);
    if (isUniqueMatch(abs, el, doc)) {
      out.push(makeCandidate(abs, {
        tier: 'position',
        score: 12,
        strategy: 'Đường dẫn tuyệt đối',
        warning: 'Rất dễ vỡ. Chỉ dùng tạm khi không còn cách nào khác',
      }));
    }

    return out;
  }

  /* ------------------------------------------------------------------ *
   * Điều phối
   * ------------------------------------------------------------------ */

  function dedupe(candidates) {
    const seen = new Map();
    for (const c of candidates) {
      const existing = seen.get(c.xpath);
      if (!existing || c.score > existing.score) seen.set(c.xpath, c);
    }
    return Array.from(seen.values());
  }

  /**
   * Sinh danh sách XPath cho một element, đã verify và xếp hạng.
   * @param {Element} el
   * @param {Document} doc
   * @param {{limit?: number}} [options]
   * @returns {Array} candidates
   */
  function build(el, doc, options) {
    const opts = options || {};
    const limit = opts.limit || 12;
    if (!el || el.nodeType !== 1) return [];
    doc = doc || el.ownerDocument;

    _cache = new Map();
    let all = [];
    try {
      try { all = all.concat(tier1_attributes(el, doc)); } catch (e) {}
      try { all = all.concat(tier2_text(el, doc)); } catch (e) {}

      // Đã có định danh rất mạnh (data-testid, id tĩnh) thì không cần quét
      // hết anchor — chỉ lấy vài phương án axes để tham khảo.
      const strong = all.some((c) => c.score >= 88);
      try { all = all.concat(tier3_axes(el, doc, strong ? 4 : 14)); } catch (e) {}

      // Chỉ chạy fallback khi chưa có phương án nào đủ tốt
      const best = all.reduce((m, c) => Math.max(m, c.score), 0);
      if (best < 55) {
        try { all = all.concat(tier4_position(el, doc)); } catch (e) {}
      }
    } finally {
      _cache = null;
    }

    all = dedupe(all);

    all.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.xpath.length - b.xpath.length;
    });

    // Giữ đa dạng: ưu tiên có mặt ít nhất 1 phương án mỗi tier trong top
    const byTier = { attribute: [], text: [], axes: [], position: [] };
    for (const c of all) byTier[c.tier].push(c);

    const picked = [];
    const pushUnique = (c) => {
      if (c && !picked.includes(c) && picked.length < limit) picked.push(c);
    };
    pushUnique(all[0]);
    pushUnique(byTier.axes[0]);
    pushUnique(byTier.attribute[0]);
    pushUnique(byTier.text[0]);
    for (const c of all) pushUnique(c);

    picked.sort((a, b) => b.score - a.score);
    return picked;
  }

  /** Mô tả ngắn gọn element để hiển thị trên panel. */
  function describeElement(el) {
    if (!el || el.nodeType !== 1) return null;
    const classes = el.classList ? Array.from(el.classList).slice(0, 4) : [];
    return {
      tag: displayTag(el),
      id: el.getAttribute ? el.getAttribute('id') : null,
      classes: classes,
      text: normalizeText(el.textContent).slice(0, 80),
      attrs: Array.from(el.attributes || [])
        .filter((a) => a.name !== 'class' && a.name !== 'style')
        .slice(0, 8)
        .map((a) => ({ name: a.name, value: a.value.slice(0, 60) })),
    };
  }

  const api = {
    build: build,
    evalAll: evalAll,
    isUniqueMatch: isUniqueMatch,
    describeElement: describeElement,
    xpStr: xpStr,
    absolutePath: absolutePath,
    normalizeText: normalizeText,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.XPathBuilder = api;
})(typeof window !== 'undefined' ? window : globalThis);
