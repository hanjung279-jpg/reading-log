/*!
 * 독서 기록장 · scanner.js
 * ISBN 바코드 실시간 카메라 인식 (WebView 안에서 직접 getUserMedia 사용)
 *  - html5-qrcode 없이 navigator.mediaDevices.getUserMedia 로 바로 카메라를 연다
 *    (Android WebView 에서 html5-qrcode 의 getCameras/enumerateDevices 경로가 실패해
 *     "카메라를 열 수 없어요" 가 났기 때문)
 *  - 프레임 해석: BarcodeDetector(있으면) → ZXing(EAN-13) 순서, 실패해도 다음 프레임 계속
 *  - 실패하면 기기에서 실제로 난 오류 이름을 작게 보여 주고, 사진 인식·직접 입력으로 넘어간다
 */
(function (global) {
  'use strict';

  var els = null;
  var stream = null;
  var track = null;
  var running = false;
  var starting = false;
  var timer = null;
  var facing = 'environment';
  var torchOn = false;
  var torchSupported = false;
  var zxReader = null;
  var zxHints = null;
  var detector = null;
  var detectorBroken = false;
  var lastCode = '';
  var lastAt = 0;

  function $(id) { return document.getElementById(id); }

  function build() {
    if (els) return els;
    var root = document.createElement('div');
    root.id = 'rlscan';
    root.className = 'rlscan';
    root.hidden = true;
    root.innerHTML = [
      '<div class="rlscan-bar">',
      '<button type="button" class="rlscan-icon" data-a="close" aria-label="닫기">✕</button>',
      '<b>ISBN 바코드</b>',
      '<button type="button" class="rlscan-icon rlscan-torch is-off" data-a="torch" aria-label="플래시">🔆<span>플래시</span></button>',
      '</div>',
      '<div class="rlscan-stage">',
      '<video id="rlscan-video" playsinline muted autoplay></video>',
      '<div class="rlscan-frame" aria-hidden="true"></div>',
      '<p class="rlscan-note" id="rlscan-note" hidden></p>',
      '</div>',
      '<p class="rlscan-hint" id="rlscan-hint">책 뒤의 978·979로 시작하는 바코드를 가로로 맞춰 주세요</p>',
      '<div class="rlscan-actions">',
      '<label class="rlscan-btn">🖼 사진으로<input type="file" id="rlscan-file" accept="image/*" hidden></label>',
      '<button type="button" class="rlscan-btn" data-a="manual">⌨ 직접 입력</button>',
      '<button type="button" class="rlscan-btn" data-a="switch">🔄 카메라 전환</button>',
      '</div>',
      '<div class="rlscan-manual" id="rlscan-manual" hidden>',
      '<input id="rlscan-isbn" inputmode="numeric" autocomplete="off" placeholder="ISBN 13자리 (978… / 979…)">',
      '<button type="button" class="rlscan-btn primary" data-a="manual-ok">확인</button>',
      '<button type="button" class="rlscan-btn" data-a="manual-cancel">취소</button>',
      '</div>'
    ].join('');
    document.body.appendChild(root);

    els = {
      root: root,
      video: $('rlscan-video'),
      note: $('rlscan-note'),
      hint: $('rlscan-hint'),
      file: $('rlscan-file'),
      manual: $('rlscan-manual'),
      isbn: $('rlscan-isbn'),
      torch: root.querySelector('[data-a="torch"]')
    };

    root.addEventListener('click', function (event) {
      var button = event.target.closest('[data-a]');
      if (!button) return;
      var action = button.getAttribute('data-a');
      if (action === 'close') close();
      else if (action === 'torch') toggleTorch();
      else if (action === 'switch') switchCamera();
      else if (action === 'manual') showManual();
      else if (action === 'manual-cancel') hideManual();
      else if (action === 'manual-ok') submitManual();
    });

    els.file.addEventListener('change', function (event) {
      var file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      close(true);
      if (global.scanPhoto) {
        try { global.scanPhoto(file).catch(function () {}); } catch (e) { /* 아래 안내로 대체 */ }
      }
    });

    if (els.isbn) {
      els.isbn.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') { event.preventDefault(); submitManual(); }
      });
    }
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

  /* ---------------- 카메라 ---------------- */

  function stopStream() {
    running = false;
    if (timer) { clearTimeout(timer); timer = null; }
    if (stream) {
      stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { /* 이미 종료 */ } });
    }
    stream = null;
    track = null;
    torchOn = false;
    torchSupported = false;
    if (els && els.video) { try { els.video.srcObject = null; } catch (e) { /* noop */ } }
  }

  function requestStream() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      var missing = new Error('mediaDevices 없음');
      missing.name = 'NotSupportedError';
      return Promise.reject(missing);
    }
    var attempts = [
      { video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } } },
      { video: { facingMode: { ideal: facing } } },
      { video: { facingMode: facing } },
      { video: true }
    ];
    var errors = [];
    function next(index) {
      if (index >= attempts.length) {
        var last = errors[errors.length - 1] || new Error('camera');
        last.attempts = errors.map(function (e) { return e && e.name; });
        return Promise.reject(last);
      }
      return navigator.mediaDevices.getUserMedia(attempts[index]).catch(function (error) {
        errors.push(error);
        return next(index + 1);
      });
    }
    return next(0);
  }

  function applyFocus() {
    if (!track || typeof track.applyConstraints !== 'function') return;
    try {
      var caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
      var modes = caps && caps.focusMode ? caps.focusMode : null;
      if (!modes || modes.indexOf('continuous') !== -1) {
        Promise.resolve(track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }))
          .catch(function () { /* 지원하지 않는 기기 */ });
      }
    } catch (e) { /* 지원하지 않는 기기 */ }
  }

  function checkTorch() {
    try {
      var caps = track && typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
      torchSupported = !!(caps && caps.torch);
    } catch (e) { torchSupported = false; }
    if (els && els.torch) els.torch.classList.toggle('is-off', !torchSupported);
  }

  function start() {
    if (starting) return;
    starting = true;
    hideNote();
    els.hint.textContent = '카메라를 준비하고 있어요…';
    requestStream().then(function (opened) {
      stream = opened;
      track = opened.getVideoTracks()[0] || null;
      els.video.srcObject = opened;
      return Promise.resolve(els.video.play()).catch(function () { /* 자동재생 정책 */ });
    }).then(function () {
      starting = false;
      running = true;
      els.hint.textContent = '책 뒤의 978·979로 시작하는 바코드를 가로로 맞춰 주세요';
      applyFocus();
      checkTorch();
      scheduleDecode();
    }).catch(function (error) {
      starting = false;
      stopStream();
      var reason = error && error.name ? error.name : 'error';
      showNote('카메라를 열 수 없어요 (' + reason + '). 사진으로 인식하거나 ISBN을 직접 입력해 주세요.');
      els.hint.textContent = '사진으로 인식하거나 ISBN을 직접 입력해 주세요.';
      if (global.console) global.console.warn('camera start failed', reason, error && error.attempts);
    });
  }

  function toggleTorch() {
    if (!track) { showNote('카메라가 켜진 뒤에 플래시를 사용할 수 있어요.'); return; }
    var next = !torchOn;
    Promise.resolve(track.applyConstraints({ advanced: [{ torch: next }] })).then(function () {
      torchOn = next;
      if (els && els.torch) {
        els.torch.classList.toggle('on', torchOn);
        els.torch.classList.toggle('is-off', !torchSupported && !torchOn);
      }
    }).catch(function () {
      showNote('이 기기에서는 플래시를 켤 수 없어요.');
    });
  }

  function switchCamera() {
    facing = facing === 'environment' ? 'user' : 'environment';
    stopStream();
    start();
  }

  /* ---------------- 프레임 해석 ---------------- */

  function validIsbn(value) {
    var n = String(value || '').replace(/\D/g, '');
    if (!/^(978|979)\d{10}$/.test(n)) return '';
    var sum = 0;
    for (var i = 0; i < 13; i += 1) sum += Number(n[i]) * (i % 2 ? 3 : 1);
    return sum % 10 === 0 ? n : '';
  }

  function detectCanvas(canvas) {
    if (detectorBroken || !global.BarcodeDetector) return Promise.resolve('');
    if (!detector) {
      try { detector = new global.BarcodeDetector({ formats: ['ean_13'] }); }
      catch (e) { detectorBroken = true; return Promise.resolve(''); }
    }
    var run;
    try { run = detector.detect(canvas); }
    catch (e) { detectorBroken = true; return Promise.resolve(''); }
    return Promise.resolve(run).then(function (codes) {
      var list = codes || [];
      for (var i = 0; i < list.length; i += 1) {
        var found = validIsbn(list[i] && list[i].rawValue);
        if (found) return found;
      }
      return '';
    }).catch(function () {
      detectorBroken = true;
      return '';
    });
  }

  function zxingCanvas(canvas) {
    if (!global.ZXing || !global.ZXing.MultiFormatReader) return Promise.resolve('');
    try {
      if (!zxReader) {
        zxHints = new Map();
        if (global.ZXing.DecodeHintType && global.ZXing.BarcodeFormat) {
          zxHints.set(global.ZXing.DecodeHintType.POSSIBLE_FORMATS, [global.ZXing.BarcodeFormat.EAN_13]);
          zxHints.set(global.ZXing.DecodeHintType.TRY_HARDER, false);
        }
        zxReader = new global.ZXing.MultiFormatReader();
      }
      var luminance = new global.ZXing.HTMLCanvasElementLuminanceSource(canvas);
      var bitmap = new global.ZXing.BinaryBitmap(new global.ZXing.HybridBinarizer(luminance));
      if (typeof zxReader.reset === 'function') zxReader.reset();
      var result = zxReader.decode(bitmap, zxHints);
      return Promise.resolve(validIsbn(result && result.getText ? result.getText() : ''));
    } catch (e) {
      return Promise.resolve('');
    }
  }

  function decodeFrame() {
    if (!running) return;
    timer = null;
    var video = els.video;
    if (!video.videoWidth || !video.videoHeight) { scheduleDecode(); return; }

    var canvas = decodeFrame.canvas || (decodeFrame.canvas = document.createElement('canvas'));
    var vw = video.videoWidth;
    var vh = video.videoHeight;
    var bandTop = Math.round(vh * 0.22);
    var bandHeight = Math.round(vh * 0.56);
    var width = Math.min(880, vw);
    canvas.width = width;
    canvas.height = Math.max(1, Math.round(bandHeight * width / vw));
    var ctx = canvas.getContext('2d');
    try {
      ctx.drawImage(video, 0, bandTop, vw, bandHeight, 0, 0, canvas.width, canvas.height);
    } catch (e) { scheduleDecode(); return; }

    detectCanvas(canvas).then(function (code) {
      return code || zxingCanvas(canvas);
    }).then(function (code) {
      if (code) { succeed(code); return; }
      scheduleDecode();
    }).catch(function () {
      scheduleDecode();
    });
  }

  function scheduleDecode() {
    if (!running) return;
    if (timer) return;
    timer = setTimeout(decodeFrame, 150);
  }

  /* ---------------- 결과 ---------------- */

  function succeed(isbn) {
    var stamp = Date.now();
    if (isbn === lastCode && stamp - lastAt < 2500) return;
    lastCode = isbn;
    lastAt = stamp;
    try { if (navigator.vibrate) navigator.vibrate(70); } catch (e) { /* 진동 미지원 */ }
    close(true);
    if (global.applyScannedIsbn) {
      try { global.applyScannedIsbn(isbn).catch(function () {}); }
      catch (e) { if (global.toast) global.toast('ISBN ' + isbn); }
    } else if (global.toast) {
      global.toast('ISBN ' + isbn);
    }
  }

  /* ---------------- 직접 입력 ---------------- */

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
    var isbn = validIsbn(raw);
    if (!isbn) isbn = validIsbn('978' + String(raw || '').replace(/\D/g, ''));
    if (!isbn) {
      showNote('978 또는 979로 시작하는 13자리 ISBN을 확인해 주세요.');
      return;
    }
    succeed(isbn);
  }

  /* ---------------- 열기/닫기 ---------------- */

  function open() {
    build();
    els.root.hidden = false;
    els.root.classList.add('show');
    document.body.classList.add('rlscan-open');
    hideManual();
    hideNote();
    lastCode = '';
    lastAt = 0;
    start();
  }

  function close(silent) {
    stopStream();
    if (els) {
      els.root.classList.remove('show');
      els.root.hidden = true;
      hideManual();
      hideNote();
    }
    document.body.classList.remove('rlscan-open');
    if (!silent && global.console) global.console.info('scanner closed');
  }

  function isOpen() {
    return !!(els && !els.root.hidden);
  }

  global.RLScanner = {
    open: open,
    close: close,
    isOpen: isOpen,
    recognizePhoto: function (file) { return global.scanPhoto ? global.scanPhoto(file) : Promise.resolve(); },
    validIsbn: validIsbn
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', build);
  } else {
    build();
  }
})(typeof window !== 'undefined' ? window : this);
