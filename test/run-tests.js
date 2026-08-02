/**
 * Test lõi xpathBuilder bằng Node + jsdom, không cần mở Chrome.
 *   cd test && npm i jsdom && node run-tests.js
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, 'sample.html'), 'utf8');
const dom = new JSDOM(html);
const { window } = dom;
const doc = window.document;

// Nạp builder vào scope của jsdom window
global.Node = window.Node;
const builderSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'xpathBuilder.js'), 'utf8');
const sandbox = { window: window, globalThis: window, module: { exports: {} } };
new Function('window', 'module', 'Node', builderSrc)(window, sandbox.module, window.Node);
const B = window.XPathBuilder;

// jsdom gọi console.assert từ bên trong bộ XPath của nó với vài biểu thức
// hoàn toàn hợp lệ. Chrome không có vấn đề này. Tắt đi cho sạch output.
console.assert = () => {};

let pass = 0, fail = 0;

function check(name, el, assertions) {
  if (!el) { console.log(`  ✗ ${name} — không tìm thấy element trong sample.html`); fail++; return; }
  const cands = B.build(el, doc, { limit: 12 });

  const problems = [];

  // Bất biến 1: mọi candidate phải trỏ đúng 1 node và đúng element đó
  for (const c of cands) {
    const nodes = B.evalAll(c.xpath, doc);
    if (!nodes || nodes.length !== 1 || nodes[0] !== el) {
      problems.push(`XPath không verify được: ${c.xpath} (${nodes ? nodes.length : 'lỗi cú pháp'} khớp)`);
    }
  }

  // Bất biến 2: phải sinh được ít nhất 1 phương án
  if (!cands.length) problems.push('Không sinh được candidate nào');

  // Assertion riêng của từng case
  if (assertions) {
    const r = assertions(cands);
    if (r) problems.push(r);
  }

  if (problems.length) {
    console.log(`  ✗ ${name}`);
    problems.forEach((p) => console.log(`      ${p}`));
    cands.slice(0, 4).forEach((c) => console.log(`      [${c.tier}/${c.score}] ${c.xpath}`));
    fail++;
  } else {
    console.log(`  ✓ ${name}`);
    console.log(`      → [${cands[0].tier}/${cands[0].score}] ${cands[0].xpath}`);
    const ax = cands.find((c) => c.tier === 'axes');
    if (ax && ax !== cands[0]) console.log(`      axes: [${ax.score}] ${ax.xpath}`);
    pass++;
  }
}

const hasAxis = (cands, axis) => cands.some((c) => c.axis === axis);
const anyMatch = (cands, re) => cands.some((c) => re.test(c.xpath));

console.log('\nxpathBuilder — kiểm thử trên sample.html\n');

// 1. Input chỉ có label đứng trước
const emailInput = doc.querySelectorAll('#form-section input')[1];
check('Input không id, chỉ có label đứng trước', emailInput, (c) =>
  hasAxis(c, 'following-sibling') || anyMatch(c, /following/)
    ? null : 'Không sinh được phương án dùng axis từ label'
);

// 2. Nút trong dòng bảng giữa
const row2Approve = doc.querySelectorAll('tbody tr')[1].querySelector('button');
check('Nút "Duyệt" ở dòng bảng thứ 2', row2Approve, (c) =>
  c.some((x) => x.tier === 'axes') ? null : 'Không có phương án axes nào'
);

// 3. Nút trong card thứ 2 (3 card giống hệt)
const card2Btn = doc.querySelectorAll('.card')[1].querySelector('button');
check('Nút "Chọn gói" trong card thứ 2', card2Btn, (c) =>
  c.some((x) => x.tier === 'axes' && /Gói Doanh nghiệp/.test(x.xpath))
    ? null : 'Không neo được vào tiêu đề card'
);

// 4. id động phải bị hạ điểm
const dynBtn = doc.querySelector('#btn-8827461');
check('Nút có id sinh động', dynBtn, (c) => {
  const idCand = c.find((x) => x.xpath.includes('btn-8827461'));
  if (!idCand) return null;
  if (!idCand.warning) return 'Không cảnh báo id động';
  if (idCand.score > 55) return `Điểm id động còn quá cao: ${idCand.score}`;
  return null;
});

// 5. Nút trong cây lồng sâu
const deepBtn = Array.from(doc.querySelectorAll('li'))
  .find((li) => li.textContent.trim().startsWith('Quận 7'))
  .querySelector('button');
check('Nút "Xem" của Quận 7 (lồng 3 cấp)', deepBtn, (c) =>
  c.length ? null : 'Không sinh được phương án nào'
);

// 6. Escape dấu nháy đơn trong text
const tricky = doc.createElement('button');
tricky.textContent = "It's a test";
doc.body.appendChild(tricky);
check('Text chứa dấu nháy đơn', tricky, (c) =>
  c.length ? null : 'Không xử lý được nháy đơn'
);

// 7. Element sâu nhất vẫn phải có fallback
const deepestTd = doc.querySelectorAll('tbody tr')[2].querySelectorAll('td')[0];
check('Ô đầu dòng bảng thứ 3', deepestTd, null);

// 8b. Accordion trùng tên: XPath phải neo cả hai đầu bằng nội dung
const womenDress = doc.querySelector('#Women li');
check('Mục "Dress" trong nhóm WOMEN (KIDS cũng có Dress)', womenDress, (c) => {
  const best = c[0];
  const bothEnds = c.find((x) =>
    /Women|WOMEN/.test(x.xpath) && /Dress/.test(x.xpath) && !/\[\d+\]/.test(x.xpath)
  );
  if (!bothEnds) return 'Không có phương án nào neo cả hai đầu mà không dùng index';
  if (!/Dress/.test(best.xpath)) {
    return 'Phương án tốt nhất không mang text của target: ' + best.xpath;
  }
  return null;
});

// 8c. Card sản phẩm có overlay: phải neo theo tên hàng, không đếm index
{
  const card = doc.querySelectorAll('.product-wrapper')[1];
  check('"View Product" của Sleeveless Dress', card.querySelector('.choose a'), (c) => {
    const byName = c.find((x) => /Sleeveless Dress/.test(x.xpath) && !/\[\d+\]$/.test(x.xpath));
    if (!byName) return 'Không có phương án nào neo theo tên sản phẩm mà bỏ được index';
    if (c.indexOf(byName) > 3) return 'Phương án theo tên xếp quá thấp: hạng ' + (c.indexOf(byName) + 1);
    return null;
  });

  check('"Add to cart" bản overlay', card.querySelector('.product-overlay a'), (c) => {
    const clean = c.find((x) =>
      /Sleeveless Dress/.test(x.xpath) && /overlay/.test(x.xpath) && !/\[\d+\]$/.test(x.xpath)
    );
    return clean ? null : 'Không tách được bản overlay khỏi bản thường mà không dùng index';
  });
}

// 8. Reverse axis index tính đúng chiều
console.log('\nKiểm tra riêng: index trên reverse axes\n');
const lastRowFirstTd = doc.querySelectorAll('tbody tr')[2].querySelector('td');
const revCands = B.build(lastRowFirstTd, doc, { limit: 12 })
  .filter((c) => /preceding|ancestor/.test(c.xpath));
if (revCands.length) {
  let ok = true;
  for (const c of revCands) {
    const n = B.evalAll(c.xpath, doc);
    if (!n || n.length !== 1 || n[0] !== lastRowFirstTd) {
      console.log(`  ✗ reverse axis sai index: ${c.xpath}`);
      ok = false;
    }
  }
  if (ok) { console.log(`  ✓ ${revCands.length} phương án reverse axis đều verify đúng`); pass++; }
  else fail++;
} else {
  console.log('  – không có phương án reverse axis trong case này (bỏ qua)');
}

// 9. Stress: mọi element trong trang, mọi candidate đều phải verify đúng.
//    Đây là bất biến quan trọng nhất — tool gợi ý XPath sai còn tệ hơn không gợi ý.
console.log('\nStress test: quét toàn bộ element\n');
{
  const all = Array.from(doc.querySelectorAll('*'))
    .filter((el) => !['SCRIPT', 'STYLE', 'HTML', 'HEAD', 'META', 'TITLE', 'LINK'].includes(el.tagName));
  let broken = 0, empty = 0, total = 0, axesCount = 0;
  const t0 = Date.now();

  for (const el of all) {
    const cands = B.build(el, doc, { limit: 12 });
    if (!cands.length) { empty++; continue; }
    for (const c of cands) {
      total++;
      if (c.tier === 'axes') axesCount++;
      const nodes = B.evalAll(c.xpath, doc);
      if (!nodes || nodes.length !== 1 || nodes[0] !== el) {
        if (broken < 5) console.log(`  ✗ <${el.tagName.toLowerCase()}> → ${c.xpath}`);
        broken++;
      }
    }
  }

  const ms = Date.now() - t0;
  console.log(`  ${all.length} element · ${total} candidate · ${axesCount} dùng axes`);
  console.log(`  ${ms}ms tổng (${(ms / all.length).toFixed(1)}ms mỗi element)`);
  if (empty) console.log(`  ${empty} element không sinh được candidate nào`);

  if (broken === 0) { console.log('  ✓ Không có candidate nào sai'); pass++; }
  else { console.log(`  ✗ ${broken} candidate sai`); fail++; }
}

console.log(`\nKết quả: ${pass} pass, ${fail} fail\n`);
process.exit(fail ? 1 : 0);
