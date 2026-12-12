/*!
 * 독서 기록장 · android.js
 * 안드로이드 WebView 안에서만 필요한 작은 보정들.
 *  - 기록 사진(data: 이미지) 링크는 앱 안의 사진 보기로 (웹뷰가 페이지를 갈아치우지 않게)
 *  - 외부 링크(window.open, target=_blank)는 안드로이드 브라우저로
 *  - 뒤로가기: 사진 보기 → 스캐너 → 팝업 → 홈 순서로 닫고, 홈에서는 앱을 종료
 */
(function (global) {
  'use strict';

  var bridge = global.AndroidBridge;
  var viewer = null;

  /* 1. 사진 보기 (data: 이미지) */
  function closeViewer() {
    if (viewer) { viewer.remove(); viewer = null; }
  }

  function showImage(src) {
    closeViewer();
    viewer = document.createElement('div');
    viewer.className = 'rlviewer';
    viewer.innerHTML = '<img alt="기록 사진"><button type="button" aria-label="닫기">✕</button>';
    viewer.querySelector('img').src = src;
    viewer.addEventListener('click', closeViewer);
    document.body.appendChild(viewer);
  }

  /* 2. 링크 처리 */
  document.addEventListener('click', function (event) {
    var link = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (!link) return;
    var href = link.getAttribute('href') || '';
    if (/^data:image\//i.test(href)) {
      event.preventDefault();
      showImage(href);
      return;
    }
    if (!/^https?:/i.test(href)) return;
    var external = link.target === '_blank' ||
      /arbookfind|openlibrary|google\.|nl\.go\.kr|kyobobook/i.test(href);
    if (!external || !bridge) return;
    event.preventDefault();
    try { bridge.openUrl(href); } catch (e) { /* noop */ }
  }, true);

  if (!bridge) return;

  /* 3. window.open → 안드로이드 브라우저 */
  var nativeOpen = global.open;
  global.open = function (url) {
    if (url) {
      try { bridge.openUrl(String(url)); return null; } catch (e) { /* 아래 기본 동작 */ }
    }
    return nativeOpen ? nativeOpen.apply(global, arguments) : null;
  };

  /* 4. 뒤로가기 (MainActivity 가 window.__androidBack 을 부릅니다) */
  global.__androidBack = function () {
    try {
      if (viewer) { closeViewer(); return true; }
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

  /* 5. 내 파일 → 공유/열기로 들어온 백업 파일 가져오기
   *  - MainActivity 가 파일을 다 읽으면 window.__checkPendingImport() 를 부릅니다.
   *  - 콜드 스타트에서는 app.js 가 부팅을 마칠 때 직접 부릅니다(그때까지 기다립니다).
   *  - 가져오기는 파일 선택(#restoreFile)과 같은 importBackupText 를 씁니다. */
  var queuedImport = null;
  var importWaits = 0;
  function runPendingImport(raw) {
    if (typeof global.importBackupText !== 'function') {
      // app.js 가 아직 준비 전이면 잠시 뒤에 다시 시도합니다(최대 12초).
      queuedImport = raw;
      if (importWaits < 40) {
        importWaits += 1;
        setTimeout(function () { if (queuedImport !== null) global.__checkPendingImport(); }, 300);
      }
      return;
    }
    queuedImport = null;
    importWaits = 0;
    try {
      var pending = global.importBackupText(raw);
      if (pending && typeof pending.then === 'function') pending.catch(function () {});
    } catch (e) { /* importBackupText 가 직접 알립니다 */ }
  }
  global.__checkPendingImport = function () {
    var raw = null;
    try {
      raw = typeof bridge.consumePendingImportJson === 'function' ? bridge.consumePendingImportJson() : null;
    } catch (e) { raw = null; }
    if (typeof raw === 'string' && raw.length) queuedImport = raw;
    if (queuedImport === null) return false;
    runPendingImport(queuedImport);
    return true;
  };
})(typeof window !== 'undefined' ? window : this);
