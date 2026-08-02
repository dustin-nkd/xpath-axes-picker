/**
 * background.js — Service worker.
 * Vai trò duy nhất: chuyển tiếp message giữa các frame trong cùng tab,
 * và xử lý phím tắt.
 */

function sendToFrame(tabId, frameId, message) {
  return chrome.tabs.sendMessage(tabId, message, { frameId: frameId }).catch(() => {});
}

function sendToAllFrames(tabId, message) {
  return chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

let cssCache = null;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab && sender.tab.id;
  if (!msg || !msg.type) return;

  // Đường dự phòng khi trang có CSP chặn content script fetch chrome-extension://.
  // Service worker không chịu ràng buộc CSP của trang.
  if (msg.type === 'XAP_GET_CSS') {
    if (cssCache) { sendResponse({ css: cssCache }); return; }
    fetch(chrome.runtime.getURL('src/panel.css'))
      .then((r) => r.text())
      .then((css) => { cssCache = css; sendResponse({ css: css }); })
      .catch(() => sendResponse({ css: null }));
    return true;
  }

  // Frame con bắt được element → đẩy kết quả lên frame top để hiển thị
  if (msg.type === 'XAP_RESULT_FROM_FRAME' && tabId != null) {
    sendToFrame(tabId, 0, { type: 'XAP_RESULT_TO_TOP', payload: msg.payload });
    return;
  }

  // Panel bật/tắt pick mode → đồng bộ cho mọi frame
  if (msg.type === 'XAP_SET_PICKING' && tabId != null) {
    sendToAllFrames(tabId, { type: 'XAP_SET_PICKING', value: msg.value });
    return;
  }

  // Popup yêu cầu mở panel trên tab đang xem
  if (msg.type === 'XAP_OPEN_FROM_POPUP') {
    chrome.tabs.query({ active: true, currentWindow: true }).then(async (tabs) => {
      const tab = tabs[0];
      if (!tab) { sendResponse({ ok: false, reason: 'no-tab' }); return; }
      const ok = await ensureInjected(tab.id);
      if (!ok) { sendResponse({ ok: false, reason: 'restricted' }); return; }
      await sendToFrame(tab.id, 0, { type: 'XAP_START_PICK' });
      await sendToAllFrames(tab.id, { type: 'XAP_SET_PICKING', value: true });
      sendResponse({ ok: true });
    });
    return true;
  }
});

/**
 * Trang đã mở từ trước khi cài extension sẽ chưa có content script.
 * Inject thủ công để không phải reload tab.
 */
async function ensureInjected(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tabId, allFrames: true },
      files: ['src/xpathBuilder.js', 'src/content.js'],
    });
    return true;
  } catch (e) {
    return false; // chrome://, Web Store, PDF viewer...
  }
}

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-picker') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  await ensureInjected(tab.id);
  await sendToFrame(tab.id, 0, { type: 'XAP_TOGGLE_PANEL' });
});
