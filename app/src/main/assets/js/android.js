/*!
 * 독서 기록장 · android.js
 * 안드로이드 WebView 안에서만 필요한 작은 보정들.
 *  - 외부 링크(window.open, target=_blank)는 안드로이드 브라우저로
 *  - 뒤로가기: 스캐너 → 팝업 → 홈 순서로 닫고, 홈에서는 앱을 종료
 */
(function (global) {
  'use strict';

  var bridge = global.AndroidBridge;
  if (!bridge) return;

  /* 1. 외부 링크 */
  var nativeOpen = global.open;
  global.open = function (url) {
    if (url) {
      try { bridge.openUrl(String(url)); return null; } catch (e) { /* 아래 기본 동작 */ }
    }
    return nativeOpen ? nativeOpen.apply(global, arguments) : null;
  };

  document.addEventListener('click', function (event) {
    var link = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (!link) return;
    var href = link.getAttribute('href') || '';
    if (!/^https?:/i.test(href)) return;
    var external = link.target === '_blank' || /arbookfind|openlibrary|google\.|nl\.go\.kr|kyobobook/i.test(href);
    if (!external) return;
    event.preventDefault();
    try { bridge.openUrl(href); } catch (e) { /* noop */ }
  }, true);

  /* 2. 뒤로가기 (MainActivity 가 window.__androidBack 을 부릅니다) */
  global.__androidBack = function () {
    try {
      if (global.RLScanner && global.RLScanner.isOpen && global.RLScanner.isOpen()) {
        global.RLScanner.close();
        return true;
      }
      var openModal = document.querySelector('.modal.show');
      if (openModal) { openModal.classList.remove('show'); return true; }
      if (global.state && global.state.page !== 'home') {
        global.state.page = 'home';
        if (global.render) global.render();
        global.scrollTo(0, 0);
        return true;
      }
    } catch (e) { /* noop */ }
    return false;
  };

  /* 3. 안드로이드에서는 폴더 선택 API 가 없으므로 안내만 (앱 자체는 다운로드 폴더 사용) */
  if (!global.showDirectoryPicker) {
    global.showDirectoryPicker = undefined;
  }

  /* 4. 화면을 오래 켜 두어도 저장이 밀리지 않도록 주기적 재시도 (앱 코드가 이미 처리) */
})(typeof window !== 'undefined' ? window : this);
