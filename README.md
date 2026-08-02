# XPath Axes Picker

Click một phần tử trên trang, nhận ngay danh sách XPath đã được verify. Tool ưu tiên các phương án neo vào phần tử ổn định qua axes thay vì đếm index.

## Cài đặt

1. Mở `chrome://extensions`
2. Bật **Developer mode** (góc trên bên phải)
3. Bấm **Load unpacked**, chọn thư mục này
4. Mở một trang web bất kỳ, bấm icon extension hoặc <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd>

Chạy được trên Chrome, Edge, Brave và mọi trình duyệt Chromium hỗ trợ Manifest V3.

Mở `test/sample.html` để thử — trang này cố tình chứa các DOM pattern khó (input không id, bảng có nút trùng lặp, card lặp lại, id sinh động, cây lồng sâu, iframe).

## Cách dùng

| Thao tác | Kết quả |
|---|---|
| Bấm **Chọn phần tử** rồi click | Sinh danh sách XPath cho phần tử đó |
| Giữ chuột trên phần tử rồi nhấn <kbd>F</kbd> | Đếm ngược 3 giây rồi chọn — dùng cho dropdown, tooltip, nút chỉ hiện khi hover |
| Hover một candidate | Highlight **target** (xanh lá) và **anchor** (cam) trên trang |
| Bấm **Copy** | Copy theo định dạng đang chọn (XPath thuần, Selenium, Playwright, Robot) |
| Bấm **Kiểm tra** | Đổ XPath vào ô test, highlight mọi node khớp |
| Gõ vào ô **Kiểm tra XPath** | Chạy trực tiếp, hiện số lượng khớp |
| <kbd>Esc</kbd> | Thoát chế độ chọn |

Kéo thanh tiêu đề để di chuyển panel. Nút `–` thu gọn. Vị trí panel, trạng thái thu gọn và định dạng copy được lưu lại cho lần sau.

Khi trang là SPA và DOM thay đổi sau lúc bạn chọn, panel hiện dải cảnh báo **DOM đã thay đổi**. Bấm **Kiểm tra lại** để chạy lại toàn bộ XPath đang hiện — cái nào không còn trỏ đúng sẽ bị gạch ngang.

## Bốn tầng chiến lược

Mỗi candidate được gắn nhãn tầng và điểm ổn định ước tính (0-100).

| Tầng | Nội dung | Điểm điển hình |
|---|---|---|
| `ATTRIBUTE` | `data-testid`, `id`, `name`, `aria-label`, class ổn định | 58-96 |
| `TEXT` | Khớp nội dung hiển thị của chính phần tử | 64-76 |
| `AXES` | Neo vào phần tử gần đó rồi đi theo trục | 40-70 |
| `POSITION` | Index tuyệt đối hoặc tương đối | 12-34 |

Chấm điểm có tính đến:

- **Giá trị sinh động** — `id="btn-8827461"`, uuid, `:r1:` của React, prefix của Angular/Ember đều bị hạ khoảng 58% điểm và gắn cảnh báo.
- **Index** — phạt tăng dần theo giá trị index. `[1]` nhẹ, `[16]` gần như loại bỏ.
- **Anchor ngữ nghĩa** — neo vào `label`, `th`, `td`, heading được cộng điểm vì các thẻ này hiếm khi đổi khi refactor.
- **Class utility** — Tailwind, CSS Modules, styled-components đều bị lọc, không dùng làm định danh.

## Ví dụ kết quả thực tế

Chạy trên `test/sample.html`:

```
Input email không có id
  → //label[normalize-space(.)='Email công ty']/following-sibling::input

Nút "Duyệt" ở dòng bảng thứ 2 (3 dòng có nút giống hệt)
  → (//tr[.//td[normalize-space(.)='DH-1043']]//button)[1]

Nút "Chọn gói" trong card thứ 2 (3 card cùng class)
  → //h3[normalize-space(.)='Gói Doanh nghiệp']/following-sibling::button[normalize-space(.)='Chọn gói']

Mục "Dress" trong nhóm WOMEN, trong khi KIDS cũng có mục "Dress"
  → //div[@id='Women']/descendant::li[normalize-space(.)='Dress']
  → //a[normalize-space(.)='WOMEN']/ancestor::div[1]//li[normalize-space(.)='Dress']
```

## Những gì tool xử lý sẵn

- **Reverse axes** — `ancestor`, `preceding`, `preceding-sibling` đánh index ngược chiều document order. `document.evaluate` luôn trả về document order nên phải đảo mảng trước khi tính index. Đây là nguồn lỗi phổ biến ở các tool tương tự.
- **Escape dấu nháy** — XPath 1.0 không có escape character. Chuỗi chứa cả `'` và `"` được tự động chuyển sang `concat()`.
- **iframe** — content script chạy trong mọi frame. Chọn phần tử trong iframe vẫn ra kết quả, kèm cảnh báo cần `switch_to.frame` trước.
- **Shadow DOM** — phát hiện và báo rõ XPath không xuyên qua được, thay vì sinh ra XPath sai.
- **SVG** — dùng `local-name()` vì tên thẻ SVG phân biệt hoa thường.
- **Verify trước khi hiện** — mọi candidate đều chạy qua `document.evaluate` và phải trả về đúng 1 node đúng phần tử. Candidate fail bị loại, không bao giờ hiện ra.
- **CSP chặt** — panel nạp CSS theo ba đường: fetch trực tiếp, rồi qua service worker (không chịu CSP của trang), cuối cùng là CSS nhúng sẵn trong content script. Không có trường hợp panel hiện ra mà không có style.
- **Extension bị reload lúc đang dev** — content script cũ phát hiện `chrome.runtime` đã chết và hiện thông báo yêu cầu reload trang, thay vì im lặng không phản hồi.
- **Trang tự điều hướng khi click** — chặn cả `pointerdown`, `touchstart`, `dblclick`, `contextmenu`, `submit` chứ không chỉ `click`, nên click chọn không làm trang nhảy đi mất.
- **Highlight bám theo scroll** — box vẽ theo `requestAnimationFrame` ở 30fps, cuộn trang vẫn dính đúng phần tử.

## Cấu trúc

```
manifest.json
src/
  xpathBuilder.js   Lõi sinh XPath. Thuần logic, không phụ thuộc chrome.*
  content.js        Picker, overlay highlight, panel UI
  panel.css         Style cho panel (nạp vào Shadow DOM)
  background.js     Service worker: relay message giữa các frame, phím tắt
popup/
test/
  sample.html       Trang mẫu với DOM pattern khó
  run-tests.js      Test bằng Node + jsdom
```

`xpathBuilder.js` cố ý tách rời khỏi mọi API của extension để tune thuật toán mà không cần reload extension liên tục:

```bash
cd test
npm install jsdom
node run-tests.js
```

Test kiểm 3 lớp: kết quả kỳ vọng cho từng pattern, xử lý reverse axis index, và stress test quét toàn bộ element trong trang khẳng định mọi candidate đều verify đúng.

## Tinh chỉnh cho dự án của bạn

Phần lớn việc tùy biến nằm ở đầu file `src/xpathBuilder.js`:

- `IDENTIFYING_ATTRS` — thêm attribute riêng của dự án. Nếu team dùng `data-e2e` chẳng hạn, thêm vào đầu danh sách với score 96.
- `DYNAMIC_VALUE_PATTERNS` — thêm pattern id sinh động của framework bạn đang dùng.
- `UNSTABLE_CLASS_PATTERNS` — thêm quy ước class cần bỏ qua.
- `LABELISH_TAGS` / `SEMANTIC_ANCHOR_TAGS` — thẻ nào trong dự án hay mang text định danh.
- `MAX_ANCESTOR_DEPTH`, `MAX_SIBLING_SCAN` — tăng nếu DOM lồng sâu, giảm nếu thấy chậm.

Thêm định dạng copy mới: sửa `formatOutput()` trong `src/content.js` và thêm `<option>` tương ứng trong `buildPanel()`.

## Giới hạn

- XPath 1.0 (giới hạn của trình duyệt). Không có `ends-with`, `matches`, hàm regex của 2.0. Muốn đủ thì phải bundle `fontoxpath`, đánh đổi bằng kích thước bundle.
- Không chạy trên `chrome://`, Chrome Web Store, và trang PDF viewer — Chrome chặn content script ở đó.
- Trang có DOM rất lớn (trên 10.000 node) sẽ chậm hơn vì mỗi candidate cần một lượt `//tag` quét toàn tài liệu. Mỗi lần chọn tốn khoảng 43 lượt `document.evaluate`.
- Điểm ổn định là ước lượng dựa trên heuristic, không phải đảm bảo. Bạn biết trang của mình sẽ thay đổi thế nào, tool thì không.

## Ghi chú về hiệu năng

Có thử thay việc verify bằng `count(...)` với `NUMBER_TYPE`, kỳ vọng tránh dựng mảng node cho các candidate bị loại. Đo lại thì **chậm hơn khoảng 1.8 lần**: một lượt snapshot đã trả về cả số lượng lẫn node, tách thành `count()` rồi `firstMatch()` thành hai lượt evaluate. Đã giữ nguyên cách cũ, ghi chú lại trong code để không ai thử lại.

Tối ưu thật sự đến từ việc giảm số lượt evaluate chứ không phải đổi cách evaluate:

- Cache kết quả trong phạm vi một lần `build()` — cùng một anchor bị đánh giá lại nhiều lần qua các attempt khác nhau.
- Bỏ candidate `//tag[@attr]` khi `//*[@attr]` đã unique.
- Trần 24 anchor mỗi lần, cắt theo thứ tự gần → xa.
- Đã có định danh mạnh (`data-testid`, id tĩnh) thì chỉ sinh 4 phương án axes để tham khảo thay vì quét hết.

Từ ~50 xuống ~43 lượt evaluate mỗi element.

## Nhật ký sửa lỗi

**1.1.1**

- Hai dải cảnh báo (`DOM đã thay đổi`, `Extension đã được tải lại`) luôn hiện dù đã đặt `hidden`. Nguyên nhân: rule `.strip { display: flex }` có specificity cao hơn `[hidden] { display: none }` của trình duyệt nên vô hiệu hoá thuộc tính `hidden`. Đã thêm `[hidden] { display: none !important }`.
- Nút **Chọn phần tử** cao vọt lên khi bật vì nhãn dài xuống hai dòng. Đã rút ngắn nhãn còn "Đang chọn…", khoá chiều cao 34px, hướng dẫn phím tắt chuyển vào tooltip.
- XPath bị ngắt giữa tên axis (`followin g::a[3]`) do `word-break: break-all`. Đổi sang `overflow-wrap: anywhere`.
- Extension bị tải lại thì cờ `window.__xapInjected` chặn luôn script mới, tool chết hẳn tới khi F5. Instance mới giờ gọi `__xapPing()` của instance cũ, thấy chết thì `__xapTeardown()` rồi nạp đè.
- Không neo vào phần tử đang ẩn nữa (modal đóng, tab không active). XPath kiểu vậy verify được lúc chọn nhưng chạy automation lại tìm không ra.

**1.2.0 — neo cả hai đầu**

Trước đây khi nối anchor sang target, tool chỉ dùng tên thẻ rồi rơi thẳng xuống index: `//div[@id='Women']/descendant::li[1]`. Thêm một mục vào danh mục là XPath trỏ sai.

Giờ tool thử gắn nội dung của chính target vào sau axis trước, chỉ dùng index khi không còn cách:

```
//div[@id='Women']/descendant::li[normalize-space(.)='Dress']
//a[normalize-space(.)='WOMEN']/ancestor::div[1]//li[normalize-space(.)='Dress']
```

Ba thay đổi kèm theo:

- **Leo bằng `ancestor[k]`** — `//div[.//a[..'WOMEN']]` khớp cả `div.panel` lẫn `div#accordian` bao ngoài nên vẫn phải thêm index. Leo từ chính anchor lên container gần nhất thì trúng đúng một tầng.
- **Ưu tiên anchor dạng tiêu đề** — trong mỗi cấp cha, `h1`-`h6`, `caption`, `th` và link nằm trong tiêu đề được xét trước. Chúng mô tả cả nhóm nên ổn định hơn một mục bất kỳ nằm cạnh target.
- **Cân bằng lại điểm** — thưởng cho refinement đặt ở mức 3-6 điểm. Đặt 12 thì phương án axes dài dòng thắng cả `//td[normalize-space(text())='DH-1044']` vốn đã đủ unique và ngắn hơn nhiều.

**1.3.0 — anchor không cần unique**

Card sản phẩm thường lặp tên hàng ở cả bản thường lẫn bản overlay hover, nên `//p[.='Sleeveless Dress']` khớp 2 node. Code cũ đòi anchor phải unique tuyệt đối nên bỏ qua luôn, rơi về đếm index trong danh sách.

Ba thay đổi:

- **Chấp nhận anchor khớp tối đa 3 node.** Node-set trong XPath tự khử trùng, nên `//p[.='Sleeveless Dress']/ancestor::div[2]//a[.='View Product']` vẫn ra đúng một kết quả dù anchor khớp hai chỗ. Kết quả cuối cùng luôn được verify.
- **Thu hẹp anchor bằng class tổ tiên.** Khi anchor khớp nhiều node, thử bọc `//div[contains(@class,'product-overlay')]//` phía trước. Đây là cách tách bản overlay khỏi bản thường mà không đụng tới index. Bản gốc vẫn được giữ để cạnh tranh bằng độ ngắn khi axis phía sau đã đủ tách bạch.
- **Không bỏ qua anchor chỉ vì không dựng được biểu thức riêng.** Chiến lược container + predicate vốn không cần anchor unique — trước đây nó bị `continue` chặn mất.

Kèm theo: `p` được xét làm anchor (rất hay mang tên sản phẩm), và tăng phạt khoảng cách trong container + predicate để loại các phương án neo vào sản phẩm khác rồi đếm index.

Kết quả cho card sản phẩm:

```
//div[contains(@class,'product-overlay')]//p[normalize-space(.)='Sleeveless Dress']
  /following-sibling::a[normalize-space(.)='Add to cart']

//p[normalize-space(.)='Sleeveless Dress']/ancestor::div[2]//a[normalize-space(.)='View Product']
```
