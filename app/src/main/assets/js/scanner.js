/*!
 * 독서 기록장 · scanner.js (v1.3.1)
 *
 * ISBN 바코드 인식 통합 모듈입니다. 책장 · 읽은 책 · 책 등록 어디서 눌러도
 * 같은 화면, 같은 인식기를 씁니다.
 *
 *  1) 실시간 카메라 : html5-qrcode 2.3.8 (v로컬 vendor/html5-qrcode.min.js)
 *     - 후면 카메라({facingMode:'environment'}), EAN-13, fps 10
 *     - 가로로 넓은 인식 상자(보기 화면의 약 80% × 30%)
 *     - focusMode 는 start() 제약에 넣지 않고, 스트림이 열린 뒤
 *       getCapabilities().focusMode 에 'continuous' 가 있을 때만 applyConstraints 로 겁니다.
 *     - 플래시(토치)는 getCapabilities().torch 가 있을 때만 버튼을 보여 줍니다.
 *  2) 사진 인식 : ZXing-WASM (vendor/zxing-reader.iife.js + vendor/zxing_reader.wasm)
 *     - 사진을 3구역(위·가운데·아래 띠)으로 나눠 각각 폭 1,500px 로 늘려 읽습니다.
 *     - tryHarder / tryRotate / tryInvert 를 켜서 기울거나 어두운 사진도 읽습니다.
 *  3) 직접 입력 : ISBN 10자리/13자리를 손으로 넣어도 됩니다.
 *
 * 인식 결과는 항상 ISBN-13(978/979 + 검증 숫자)으로 돌려주고,
 * ISBN-10 으로 읽히면 978 을 붙여 ISBN-13 으로 바꿉니다.
 * 라이브러리는 앱 안에 들어 있어 인터넷 연결이 필요 없습니다(외부 CDN 없음).
 *
 * 카메라가 열리는 방식 (v1.3.1)
 *   · mode:'auto' (기본) — 📷 바코드를 누르면 '촬영'을 따로 누르지 않아도
 *     누른 그 순간(같은 클릭 안에서) 카메라가 바로 열립니다.
 *       - 앱(https://appassets.androidplatform.net)·HTTPS : 화면 속 후면 카메라(html5-qrcode)
 *       - 파일로 연 경우(file:// · content://) : 폰의 기본 카메라(<input capture>)
 *     실시간 카메라를 열지 못한 경우(권한 거부 등)에도 기본 카메라로 자동 전환합니다.
 *   · mode:'live'  — 실시간 카메라를 먼저 시도하고, 안 되면 기본 카메라로 전환
 *   · mode:'photo' — 앨범/사진 선택창을 바로 열기
 *
 * 쓰는 법
 *   BookScanner.open({ key:'shelf'|'books'|'search'|'isbn', mode:'auto'|'live'|'photo', onDone:function(isbn,key){...} })
 *   BookScanner.scanFile(file).then(function(isbn){...})   // 사진 한 장만 읽기
 *   BookScanner.isbn('979-11-1234-567-8')                  // → '9791112345678' (또는 '')
 */
(function (global) {
  'use strict';

  /* ---------- ISBN 규칙 ---------- */

  function ean13Check(digits12) {
    var sum = 0;
    for (var i = 0; i < 12; i += 1) sum += Number(digits12[i]) * (i % 2 ? 3 : 1);
    return String((10 - (sum % 10)) % 10);
  }

  // ISBN-13(978/979, EAN-13 검증 숫자)과 ISBN-10(→ISBN-13 변환)만 통과시킵니다.
  function normalizeIsbn(value) {
    var n = String(value == null ? '' : value)
      .replace(/^ISBN(?:-1[03])?\s*:?\s*/i, '')
      .replace(/[^0-9Xx]/g, '')
      .toUpperCase();

    if (/^97[89]\d{10}$/.test(n)) {
      return ean13Check(n.slice(0, 12)) === n[12] ? n : '';
    }
    if (/^\d{9}[\dX]$/.test(n)) {
      var sum = 0;
      for (var i = 0; i < 10; i += 1) {
        var digit = n[i] === 'X' ? 10 : Number(n[i]);
        sum += digit * (10 - i);
      }
      if (sum % 11 !== 0) return '';
      var base = '978' + n.slice(0, 9);
      return base + ean13Check(base);
    }
    return '';
  }

  // 읽힌 글자에서 ISBN-13 이 될 수 있는 부분을 찾습니다(앞뒤에 글자가 붙은 경우 대비).
  function extractIsbn(value) {
    var direct = normalizeIsbn(value);
    if (direct) return direct;
    var text = String(value == null ? '' : value);
    var match = text.match(/97[89](?:[\s-]?\d){10}/g) || [];
    for (var i = 0; i < match.length; i += 1) {
      var found = normalizeIsbn(match[i]);
      if (found) return found;
    }
    return '';
  }

  /* ---------- 사진 인식 구역 (3구역 × 폭 1500px) ---------- */

  var PHOTO_WIDTH = 1500;
  // [사진 높이에서 시작 위치(0~1), 잘라 낼 높이 비율]
  //  위 띠 0~45% · 가운데 띠 27.5~72.5% · 아래 띠 55~100% → 사진 전체를 겹치며 덮습니다.
  var PHOTO_REGIONS = [
    { name: '위', start: 0, part: 0.45 },
    { name: '가운데', start: 0.275, part: 0.45 },
    { name: '아래', start: 0.55, part: 0.45 }
  ];

  function regionHeight(imageWidth, imageHeight, region) {
    var ratio = (imageHeight * region.part) / Math.max(1, imageWidth);
    return Math.max(1, Math.min(3500, Math.round(PHOTO_WIDTH * ratio)));
  }

  /* ---------- ZXing-WASM ---------- */

  var zxingReady = null;

  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function base64ToBytes(b64) {
    if (typeof global.atob === 'function') {
      var binary = global.atob(b64);
      var out = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
      return out;
    }
    // atob 이 없는 아주 오래된 웹뷰를 위한 최소 디코더
    var clean = String(b64).replace(/[^A-Za-z0-9+/=]/g, '');
    var length = Math.floor((clean.length * 3) / 4);
    if (clean.charAt(clean.length - 1) === '=') length -= 1;
    if (clean.charAt(clean.length - 2) === '=') length -= 1;
    var bytes = new Uint8Array(length);
    var buffer = 0, bits = 0, at = 0;
    for (var c = 0; c < clean.length; c += 1) {
      var ch = clean.charAt(c);
      if (ch === '=') break;
      buffer = (buffer << 6) | B64.indexOf(ch);
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        bytes[at] = (buffer >> bits) & 0xFF;
        at += 1;
      }
    }
    return bytes;
  }

  // vendor/zxing_reader.wasm 을 그대로 읽습니다(외부 CDN 없음).
  // 한 파일로 묶은 HTML 에서는 window.__ZXING_WASM_BASE64 에 wasm 이 들어 있어
  // 인터넷도, 같은 폴더의 wasm 파일도 필요 없습니다.
  function zxingOptions() {
    var overrides = {};
    if (typeof global.__ZXING_WASM_BASE64 === 'string' && global.__ZXING_WASM_BASE64.length > 1000) {
      overrides.wasmBinary = base64ToBytes(global.__ZXING_WASM_BASE64);
    }
    overrides.locateFile = function (path) {
      try { return new URL('vendor/zxing_reader.wasm', global.document.baseURI).href; }
      catch (e) { return 'vendor/zxing_reader.wasm'; }
    };
    return { overrides: overrides };
  }

  function ensureZXing() {
    if (zxingReady) return zxingReady;
    zxingReady = Promise.resolve().then(function () {
      var lib = global.ZXingWASM;
      if (!lib || typeof lib.prepareZXingModule !== 'function') {
        throw new Error('ZXing-WASM 을 불러오지 못했습니다');
      }
      return Promise.resolve(lib.prepareZXingModule(zxingOptions())).then(function () { return lib; });
    }).catch(function (error) {
      zxingReady = null;
      throw error;
    });
    return zxingReady;
  }

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = global.URL.createObjectURL(file);
      var img = new global.Image();
      img.onload = function () { resolve({ image: img, url: url }); };
      img.onerror = function () {
        try { global.URL.revokeObjectURL(url); } catch (e) { /* noop */ }
        reject(new Error('사진을 읽지 못했습니다'));
      };
      img.src = url;
    });
  }

  // 사진 한 장을 3구역으로 나눠 ISBN-13 을 찾습니다.
  // 3구역 모두 놓쳤을 때만 원본 해상도(폭 2,000px 이하)로 한 번 더 읽습니다.
  async function scanFile(file) {
    if (!file) return '';
    const lib = await ensureZXing();
    const loaded = await loadImage(file);
    try {
      const image = loaded.image;
      const width = image.naturalWidth || image.width || PHOTO_WIDTH;
      const height = image.naturalHeight || image.height || PHOTO_WIDTH;
      const canvas = global.document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      async function readRegion(targetWidth, start, part) {
        canvas.width = targetWidth;
        canvas.height = Math.max(1, Math.min(3500, Math.round(targetWidth * (height * part) / Math.max(1, width))));
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        try {
          ctx.drawImage(
            image,
            0, Math.round(start * height), width, Math.round(part * height),
            0, 0, canvas.width, canvas.height
          );
        } catch (e) { return ''; }
        let pixels;
        try { pixels = ctx.getImageData(0, 0, canvas.width, canvas.height); } catch (e) { return ''; }
        let codes;
        try {
          codes = await lib.readBarcodes(pixels, {
            formats: ['EAN13'],
            tryHarder: true,
            tryRotate: true,
            tryInvert: true
          });
        } catch (e) { return ''; }
        const list = codes || [];
        for (let i = 0; i < list.length; i += 1) {
          const found = extractIsbn(list[i] && (list[i].text || list[i].rawValue));
          if (found) return found;
        }
        return '';
      }

      for (let i = 0; i < PHOTO_REGIONS.length; i += 1) {
        const region = PHOTO_REGIONS[i];
        const found = await readRegion(PHOTO_WIDTH, region.start, region.part);
        if (found) return found;
      }
      // 마지막 시도: 사진 전체를 원본 해상도(너무 크면 2,000px)로 한 번 더.
      const wide = Math.min(2000, Math.max(1, width));
      return await readRegion(wide, 0, 1);
    } finally {
      try { global.URL.revokeObjectURL(loaded.url); } catch (e) { /* noop */ }
    }
  }

  /* ---------- 화면 ---------- */

  var els = null;
  var scanner = null;
  var stream = null;
  var track = null;
  var running = false;
  var starting = false;
  var done = false;
  var sequence = 0;
  var lastCode = '';
  var lastAt = 0;
  var torchOn = false;
  var facing = 'environment';
  var options = null;

  function id(name) { return global.document.getElementById(name); }

  function build() {
    if (els) return els;
    var root = global.document.createElement('div');
    root.id = 'rlscan';
    root.className = 'rlscan';
    root.hidden = true;
    root.innerHTML = [
      '<div class="rlscan-bar">',
      '<button type="button" class="rlscan-icon" data-a="close" aria-label="닫기">✕</button>',
      '<b>바코드 · QR로 책 넣기</b>',
      '<button type="button" class="rlscan-icon rlscan-torch is-off" data-a="torch" aria-label="플래시">🔆</button>',
      '</div>',
      '<div class="rlscan-stage">',
      '<div id="rlscan-reader" class="rlscan-reader"></div>',
      '<div class="rlscan-frame" aria-hidden="true"><i class="tl"></i><i class="tr"></i><i class="bl"></i><i class="br"></i></div>',
      '<p class="rlscan-note" id="rlscan-note" hidden></p>',
      '</div>',
      '<p class="rlscan-hint" id="rlscan-hint">책 뒤의 978·979 바코드를 가로로 맞춰 주세요</p>',
      '<div class="rlscan-actions">',
      '<label class="rlscan-pill" id="rlscan-capture-btn">📷 사진으로<input type="file" id="rlscan-capture" accept="image/*" capture="environment" hidden></label>',
      '<button type="button" class="rlscan-round" data-a="flip" aria-label="카메라 전환">⟳</button>',
      '</div>',
      '<div class="rlscan-sub">',
      '<label class="rlscan-link">🖼 앨범에서<input type="file" id="rlscan-file" accept="image/*" hidden></label>',
      '<button type="button" class="rlscan-link" data-a="manual">⌨ ISBN 직접 입력</button>',
      '</div>',
      '<div class="rlscan-manual" id="rlscan-manual" hidden>',
      '<input id="rlscan-isbn" inputmode="numeric" autocomplete="off" placeholder="ISBN 10자리 또는 13자리 (978… / 979…)">',
      '<button type="button" class="rlscan-btn primary" data-a="manual-ok">확인</button>',
      '<button type="button" class="rlscan-btn" data-a="manual-cancel">취소</button>',
      '</div>'
    ].join('');
    global.document.body.appendChild(root);

    els = {
      root: root,
      reader: id('rlscan-reader'),
      note: id('rlscan-note'),
      hint: id('rlscan-hint'),
      capture: id('rlscan-capture'),
      file: id('rlscan-file'),
      manual: id('rlscan-manual'),
      isbn: id('rlscan-isbn'),
      torch: root.querySelector('[data-a="torch"]')
    };

    root.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('[data-a]') : null;
      if (!button) return;
      var action = button.getAttribute('data-a');
      if (action === 'close') close();
      else if (action === 'torch') toggleTorch();
      else if (action === 'flip') flipCamera();
      else if (action === 'manual') showManual();
      else if (action === 'manual-cancel') hideManual();
      else if (action === 'manual-ok') submitManual();
    });

    els.capture.addEventListener('change', function (event) {
      var file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (file) usePhoto(file);
    });
    els.file.addEventListener('change', function (event) {
      var file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (file) usePhoto(file);
    });
    els.isbn.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); submitManual(); }
    });
    return els;
  }

  function showNote(message) {
    if (!els || !els.note) return;
    els.note.textContent = message;
    els.note.hidden = false;
  }

  function hideNote() {
    if (els && els.note) els.note.hidden = true;
  }

  function setHint(message) {
    if (els && els.hint) els.hint.textContent = message;
  }

  function vibrate() {
    try { if (global.navigator && typeof global.navigator.vibrate === 'function') global.navigator.vibrate(50); }
    catch (e) { /* 진동을 지원하지 않는 기기 */ }
  }

  /* ---------- 카메라 열기 (자동) ---------- */

  // 화면 속 실시간 카메라(html5-qrcode · getUserMedia)를 쓸 수 있는 환경인지 봅니다.
  //  · 앱(https://appassets.androidplatform.net) · HTTPS 웹 : 쓸 수 있음
  //  · 폰에서 파일을 직접 연 경우(file:// · content:// · about: 등) : 쓸 수 없음 → 기본 카메라로
  //  ※ 주소 종류를 직접 보는 이유: 파일로 열면 isSecureContext 가 true 로 보이는
  //    브라우저도 있어서, 그대로 두면 실패를 기다리다가 '누른 직후'라는 카메라 열기
  //    기회(사용자 동작)를 놓치게 됩니다.
  function canUseLiveCamera() {
    try {
      if (!global.navigator || !global.navigator.mediaDevices ||
          typeof global.navigator.mediaDevices.getUserMedia !== 'function') return false;
      if (global.isSecureContext === false) return false;
      var protocol = (global.location && global.location.protocol) || '';
      // HTTPS 웹·앱만 화면 속 카메라를 켭니다(http 는 localhost 뿐이고 보통 isSecureContext=false).
      return protocol === 'https:' || protocol === 'http:';
    } catch (e) { return false; }
  }

  // 폰의 기본 카메라를 바로 엽니다(사진 촬영 → 바코드 인식).
  //  브라우저는 <input type="file" capture> 를 '손가락으로 누른 직후'에만 열어 주므로
  //  📷 바코드 클릭과 같은 동작 안에서(await·setTimeout 없이) 불러야 합니다.
  function openNativeCapture(message) {
    if (!els || !els.capture) return false;
    if (message) showNote(message);
    setHint('찍은 사진에서 바코드를 바로 읽습니다 · 📷 사진으로 또 찍을 수 있어요');
    try { els.capture.click(); return true; } catch (e) { return false; }
  }

  /* ---------- 카메라 ---------- */

  function stopTracks() {
    if (stream) {
      var tracks = stream.getTracks ? stream.getTracks() : [];
      for (var i = 0; i < tracks.length; i += 1) { try { tracks[i].stop(); } catch (e) { /* noop */ } }
    }
    stream = null;
    track = null;
    if (els && els.reader) {
      var videos = els.reader.querySelectorAll ? els.reader.querySelectorAll('video') : [];
      for (var v = 0; v < videos.length; v += 1) { try { videos[v].srcObject = null; } catch (e) { /* noop */ } }
    }
  }

  function stopCamera() {
    running = false;
    stopTracks();
    if (!scanner) return Promise.resolve();
    var current = scanner;
    scanner = null;
    return Promise.resolve()
      .then(function () { return current.stop(); })
      .catch(function () { /* 이미 멈춤 */ })
      .then(function () { try { current.clear(); } catch (e) { /* noop */ } })
      .then(stopTracks);
  }

  function cameraConstraints(attempt) {
    if (attempt === 0) return { facingMode: facing };
    if (attempt === 1) return { facingMode: { ideal: facing } };
    return { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } };
  }

  // 손가락으로 화면을 누르면 그 자리에서 다시 초점을 잡습니다(지원하는 기기만).
  function focusAtTap() {
    if (!track) return;
    var modes = ['single-shot', 'continuous', 'manual'];
    for (var i = 0; i < modes.length; i += 1) {
      try {
        var caps = (typeof track.getCapabilities === 'function' && track.getCapabilities()) || {};
        if (!caps.focusMode || caps.focusMode.indexOf(modes[i]) === -1) continue;
        Promise.resolve(track.applyConstraints({ advanced: [{ focusMode: modes[i] }] })).catch(function () {});
        return;
      } catch (e) { /* 이 기기에서는 지원하지 않음 */ }
    }
  }

  function flipCamera() {
    facing = facing === 'environment' ? 'user' : 'environment';
    torchOn = false;
    if (els && els.torch) { els.torch.classList.add('is-off'); els.torch.classList.remove('on'); }
    if (!canUseLiveCamera()) { setHint('이 기기에서는 카메라를 바꿀 수 없어요. 사진으로 찍어 주세요.'); return; }
    setHint(facing === 'environment' ? '뒤 카메라 · 책 뒤 바코드를 맞춰 주세요' : '앞 카메라 · 바코드를 맞춰 주세요');
    stopCamera().then(function () { if (!done) startCamera(0); });
  }

  function applyFocusAndTorch() {
    var video = els.reader ? els.reader.querySelector('video') : null;
    var opened = video && video.srcObject;
    stream = opened || stream;
    var tracks = opened && opened.getVideoTracks ? opened.getVideoTracks() : [];
    track = tracks[0] || track;
    if (!track) return;
    var caps = {};
    try { caps = (typeof track.getCapabilities === 'function' && track.getCapabilities()) || {}; } catch (e) { caps = {}; }
    // 초점: start() 제약에 넣으면 일부 안드로이드 웹뷰에서 OverconstrainedError 가 나므로
    // 스트림이 열린 뒤 지원하는 기기에서만 겁니다.
    if (caps.focusMode && caps.focusMode.indexOf('continuous') !== -1) {
      try {
        Promise.resolve(track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] })).catch(function () {});
      } catch (e) { /* 지원하지 않는 기기 */ }
    }
    if (video) {
      try {
        if (!video.dataset.focusBound) {
          video.dataset.focusBound = '1';
          video.addEventListener('click', focusAtTap, { passive: true });
        }
      } catch (e) { /* noop */ }
    }
    if (caps.torch && els.torch) els.torch.classList.remove('is-off');
  }

  function toggleTorch() {
    if (!track) { showNote('카메라가 켜진 뒤에 플래시를 쓸 수 있어요.'); return; }
    var next = !torchOn;
    try {
      Promise.resolve(track.applyConstraints({ advanced: [{ torch: next }] })).then(function () {
        torchOn = next;
        if (els && els.torch) {
          els.torch.classList.toggle('on', torchOn);
          els.torch.classList.toggle('is-off', false);
        }
      }).catch(function () { showNote('이 기기에서는 플래시를 켤 수 없어요.'); });
    } catch (e) { showNote('이 기기에서는 플래시를 켤 수 없어요.'); }
  }

  function onLiveCode(text) {
    if (!running || done) return;
    var isbn = extractIsbn(text);
    if (!isbn) return;
    var stamp = Date.now();
    // 같은 바코드가 연속으로 잡혀도 한 번만 처리합니다.
    if (isbn === lastCode && stamp - lastAt < 2000) return;
    lastCode = isbn;
    lastAt = stamp;
    succeed(isbn);
  }

  function startCamera(attempt) {
    if (done) return;
    var lib = global.Html5Qrcode;
    if (!lib) {
      showNote('카메라 인식 기능을 불러오지 못했어요. 사진으로 인식하거나 ISBN 을 직접 입력해 주세요.');
      return;
    }
    if (!canUseLiveCamera()) {
      // 파일로 연 경우: 누른 그 순간 기본 카메라를 엽니다(별도 '촬영' 버튼 없이).
      openNativeCapture('📷 기본 카메라를 열었어요. 책 뒤 바코드를 찍어 주세요.');
      return;
    }
    starting = true;
    hideNote();
    setHint('카메라를 준비하고 있어요…');
    var instance;
    try {
      var formats = global.Html5QrcodeSupportedFormats;
      var settings = { verbose: false };
      if (formats && typeof formats.EAN_13 !== 'undefined') settings.formatsToSupport = [formats.EAN_13];
      instance = new lib('rlscan-reader', settings);
    } catch (e) {
      starting = false;
      showNote('카메라 인식기를 열지 못했어요. 사진으로 인식해 주세요.');
      return;
    }
    scanner = instance;
    var config = {
      fps: 10,
      qrbox: function (viewWidth, viewHeight) {
        return {
          width: Math.max(160, Math.floor(viewWidth * 0.84)),
          height: Math.max(80, Math.floor(viewHeight * 0.4))
        };
      }
    };
    Promise.resolve(instance.start(cameraConstraints(attempt), config, onLiveCode, function () {}))
      .then(function () {
        starting = false;
        if (done) { stopCamera(); return; }
        running = true;
        setHint('책 뒤의 978·979 바코드를 가로로 맞춰 주세요');
        applyFocusAndTorch();
      })
      .catch(function (error) {
        starting = false;
        if (done) return;
        var name = (error && error.name) || '';
        if (attempt < 2) { stopCamera().then(function () { startCamera(attempt + 1); }); return; }
        running = false;
        stopCamera();
        // 화면 속 카메라를 끝내 열 수 없으면(권한 거부·구형 웹뷰) 기본 카메라로 자동 전환합니다.
        openNativeCapture('화면 속 카메라를 열지 못했어요' + (name ? ' (' + name + ')' : '') +
          '. 기본 카메라로 찍으면 바코드를 바로 읽습니다.');
      });
  }

  /* ---------- 결과 ---------- */

  function succeed(isbn) {
    if (done) return;
    done = true;
    sequence += 1;
    vibrate();
    if (els && els.isbn) els.isbn.value = isbn;
    stopCamera();
    closePanel();
    var callback = options && options.onDone;
    var key = options && options.key;
    options = null;
    if (typeof callback === 'function') {
      try { callback(isbn, key); } catch (e) { /* 콜백 오류로 화면이 멈추지 않게 */ }
    }
  }

  function usePhoto(file) {
    if (!els) return;
    var token = ++sequence;
    hideManual();
    showNote('사진에서 바코드를 찾고 있어요…');
    scanFile(file).then(function (isbn) {
      if (token !== sequence || done) return;
      if (isbn) { succeed(isbn); return; }
      showNote('바코드를 찾지 못했어요. 바코드에 가까이 대고 다시 찍거나 ISBN 을 직접 입력해 주세요.');
      setHint('바코드가 크게 보이도록 다시 찍어 주세요');
    }).catch(function () {
      if (token !== sequence || done) return;
      showNote('사진을 읽지 못했어요. 다시 찍거나 ISBN 을 직접 입력해 주세요.');
    });
  }

  /* ---------- 직접 입력 ---------- */

  function showManual() {
    if (!els || !els.manual) return;
    els.manual.hidden = false;
    if (els.isbn) {
      els.isbn.value = '';
      try { els.isbn.focus(); } catch (e) { /* noop */ }
    }
  }

  function hideManual() {
    if (els && els.manual) els.manual.hidden = true;
  }

  function submitManual() {
    var raw = els.isbn ? els.isbn.value : '';
    var isbn = extractIsbn(raw) || normalizeIsbn('978' + String(raw || '').replace(/[^0-9Xx]/g, ''));
    if (!isbn) {
      showNote('978 또는 979로 시작하는 13자리 ISBN 인지 확인해 주세요.');
      return;
    }
    succeed(isbn);
  }

  /* ---------- 열기 / 닫기 ---------- */

  function open(next) {
    // 이미 열려 있으면(버튼을 두 번 눌렀을 때) 먼저 닫고 새로 시작합니다.
    if (isOpen()) close();
    build();
    options = next || {};
    done = false;
    running = false;
    lastCode = '';
    lastAt = 0;
    torchOn = false;
    hideManual();
    hideNote();
    if (els.torch) els.torch.classList.add('is-off');
    els.root.hidden = false;
    els.root.classList.add('show');
    global.document.body.classList.add('rlscan-open');
    setHint('책 뒤의 978·979 바코드를 가로로 맞춰 주세요');
    var mode = options.mode || 'auto';
    if (mode === 'photo') {
      // 사진 버튼으로 열었으면 바로 사진 선택창을 띄웁니다(카메라는 켜지 않음).
      showNote('ISBN 바코드가 보이는 사진을 골라 주세요.');
      try { els.file.click(); } catch (e) { /* 사용자가 아래 버튼을 누를 수 있음 */ }
      return;
    }
    if (!canUseLiveCamera()) {
      // 파일로 연 경우(file:// · content://)와 카메라가 없는 환경:
      //  📷 바코드를 누른 그 클릭 안에서 폰의 기본 카메라를 바로 엽니다.
      openNativeCapture('📷 기본 카메라를 열었어요. 책 뒤 바코드를 찍어 주세요.');
      return;
    }
    // 앱·HTTPS: 화면 속 후면 카메라를 바로 켭니다. 실패하면 startCamera 안에서 기본 카메라로 넘어갑니다.
    startCamera(0);
  }

  function closePanel() {
    if (els) {
      els.root.classList.remove('show');
      els.root.hidden = true;
      hideManual();
      hideNote();
    }
    try { global.document.body.classList.remove('rlscan-open'); } catch (e) { /* noop */ }
  }

  function close() {
    done = true;
    sequence += 1;
    options = null;
    stopCamera();
    closePanel();
  }

  function isOpen() {
    return !!(els && !els.root.hidden);
  }

  global.BookScanner = {
    open: open,
    close: close,
    isOpen: isOpen,
    canUseLiveCamera: canUseLiveCamera,
    openNativeCapture: openNativeCapture,
    scanFile: scanFile,
    isbn: normalizeIsbn,
    extractIsbn: extractIsbn,
    toIsbn13: normalizeIsbn,
    PHOTO_WIDTH: PHOTO_WIDTH,
    PHOTO_REGIONS: PHOTO_REGIONS,
    regionHeight: regionHeight,
    zxingOptions: zxingOptions
  };

  // 예전 이름(1.2.0)으로 부르는 곳이 있어도 같이 동작합니다.
  global.RLScanner = {
    open: function () { open({ key: 'search', mode: 'live' }); },
    close: close,
    isOpen: isOpen,
    recognizePhoto: scanFile,
    validIsbn: normalizeIsbn,
    scan: function (key, mode) { open({ key: key, mode: mode || 'auto' }); }
  };
})(typeof window !== 'undefined' ? window : this);
