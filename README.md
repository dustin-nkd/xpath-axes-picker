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
| Hover một candidate | Highlight **target** (xanh lá) và **anchor** (cam) trên trang |
| Bấm **Copy** | Copy theo định dạng đang chọn (XPath thuần, Selenium, Playwright, Robot) |
| Bấm **Kiểm tra** | Đổ XPath vào ô test, highlight mọi node khớp |
| Gõ vào ô **Kiểm tra XPath** | Chạy trực tiếp, hiện số lượng khớp |
| <kbd>Esc</kbd> | Thoát chế độ chọn |

Kéo thanh tiêu đề để di chuyển panel. Nút `–` thu gọn.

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
  → //h3[normalize-space(.)='Gói Doanh nghiệp']/following-sibling::button
```

## Những gì tool xử lý sẵn

- **Reverse axes** — `ancestor`, `preceding`, `preceding-sibling` đánh index ngược chiều document order. `document.evaluate` luôn trả về document order nên phải đảo mảng trước khi tính index. Đây là nguồn lỗi phổ biến ở các tool tương tự.
- **Escape dấu nháy** — XPath 1.0 không có escape character. Chuỗi chứa cả `'` và `"` được tự động chuyển sang `concat()`.
- **iframe** — content script chạy trong mọi frame. Chọn phần tử trong iframe vẫn ra kết quả, kèm cảnh báo cần `switch_to.frame` trước.
- **Shadow DOM** — phát hiện và báo rõ XPath không xuyên qua được, thay vì sinh ra XPath sai.
- **SVG** — dùng `local-name()` vì tên thẻ SVG phân biệt hoa thường.
- **Verify trước khi hiện** — mọi candidate đều chạy qua `document.evaluate` và phải trả về đúng 1 node đúng phần tử. Candidate fail bị loại, không bao giờ hiện ra.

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
- Trang có DOM rất lớn (trên 10.000 node) sẽ chậm hơn vì mỗi candidate cần một lượt `//tag` quét toàn tài liệu.
- Điểm ổn định là ước lượng dựa trên heuristic, không phải đảm bảo. Bạn biết trang của mình sẽ thay đổi thế nào, tool thì không.
