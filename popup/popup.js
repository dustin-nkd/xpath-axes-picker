const startBtn = document.getElementById('start');
const errBox = document.getElementById('err');

startBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'XAP_OPEN_FROM_POPUP' }, (res) => {
    if (chrome.runtime.lastError || !res || !res.ok) {
      errBox.hidden = false;
      errBox.textContent =
        res && res.reason === 'restricted'
          ? 'Trang này không cho phép extension chạy (chrome://, Web Store, hoặc trang PDF). Mở một trang web thường rồi thử lại.'
          : 'Không mở được panel. Thử reload trang rồi bấm lại.';
      return;
    }
    window.close();
  });
});
