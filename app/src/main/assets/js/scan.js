/*!
 * 독서 기록장 · scan.js
 * ISBN 바코드 인식
 *  - html5-qrcode: 실시간 인식 (후면 카메라, 연속 자동 초점, 플래시, EAN-13 가로 영역, 10fps)
 *  - ZXing-WASM: 사진 촬영 보조 인식 (3개 영역 분할, 가로 1500px 재표본화, tryHarder/tryRotate/tryInvert)
 *  - ISBN 978·979 접두사 + 체크섬 검증, ISBN-10 → ISBN-13 변환, 진동, 중복 방지, 자동 종료
 */
(function (global) {
  'use strict';

  var RL = global.RL = global.RL || {};
  var ISBN = RL.isbn;
  var U = RL.util;

  var els = null;
  var scanner = null;
  var started = false;
  var starting = false;
  var torchOn = false;
  var facing = 'environment';
  var lastCode = '';
  var lastCodeAt = 0;
  var lastInvalidAt = 0;
  var busyPhoto = false;
  var onResult = null;
  var onClose = null;
  var zxingPrepared = false;

  function $(id) {
    return document.getElementById(id);
  }

  function ensureElements() {
    if (els) return els;
    els = {
      root: $('scan-root'),
      reader: $('scan-reader'),
      hint: $('scan-hint'),
      torch: $('scan-torch'),
      manual: $('scan-manual'),
      manualInput: $('scan-manual-input'),
      photoInput: $('scan-photo-input')
    };
    return els;
  }

  function setHint(message) {
    if (!els || !els.hint) return;
    els.hint.textContent = message;
  }

  function vibrate(ms) {
    try {
      if (global.navigator && typeof global.navigator.vibrate === 'function') {
        global.navigator.vibrate(ms);
      }
    } catch (e) { /* 진동 미지원 기기는 무시 */ }
  }

  function supportedFormats() {
    var Formats = global.Html5QrcodeSupportedFormats;
    var list = [];
    if (!Formats) return undefined;
    ['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'CODE_128', 'QR_CODE'].forEach(function (name) {
      if (Formats[name] !== undefined) list.push(Formats[name]);
    });
    return list.length ? list : undefined;
  }

  /* ---------------------------------------------------------------
   * ZXing WASM 준비
   * --------------------------------------------------------------- */
  function prepareZxing() {
    if (zxingPrepared) return Promise.resolve();
    return new Promise(function (resolve) {
      var lib = global.ZXingWASM;
      if (!lib || typeof lib.readBarcodes !== 'function') {
        resolve();
        return;
      }
      try {
        if (typeof lib.setZXingModuleOverrides === 'function') {
          lib.setZXingModuleOverrides({
            locateFile: function (path) {
              return new URL('vendor/' + path, document.baseURI).href;
            }
          });
        }
        zxingPrepared = true;
      } catch (e) {
        zxingPrepared = false;
      }
      resolve();
    });
  }

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var image = new Image();
      image.onload = function () {
        URL.revokeObjectURL(url);
        resolve(image);
      };
      image.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('이미지를 불러올 수 없습니다.'));
      };
      image.src = url;
    });
  }

  /** 사진을 3개 영역으로 나누고 가로 1500px로 확대·재표본화해 ZXing으로 검사합니다. */
  function recognizePhoto(file) {
    var regions = [
      [0, 0, 1, 0.42],
      [0, 0.29, 1, 0.42],
      [0, 0.58, 1, 0.42]
    ];
    var canvas = document.createElement('canvas');
    var ctx = canvas.getContext('2d');

    return prepareZxing()
      .then(function () { return loadImage(file); })
      .then(function (image) {
        var index = 0;
        var found = '';

        function nextRegion() {
          if (found || index >= regions.length) return Promise.resolve(found);
          if (!global.ZXingWASM || typeof global.ZXingWASM.readBarcodes !== 'function') {
            return Promise.resolve('');
          }
          var region = regions[index];
          index += 1;

          var sx = Math.floor(image.width * region[0]);
          var sy = Math.floor(image.height * region[1]);
          var sw = Math.max(1, Math.floor(image.width * region[2]));
          var sh = Math.max(1, Math.floor(image.height * region[3]));

          var targetWidth = 1500;
          var scale = targetWidth / sw;
          var targetHeight = Math.max(1, Math.min(2400, Math.round(sh * scale)));

          canvas.width = targetWidth;
          canvas.height = targetHeight;
          ctx.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

          var imageData;
          try {
            imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          } catch (e) {
            return Promise.resolve('');
          }

          return global.ZXingWASM.readBarcodes(imageData, {
            formats: ['EAN-13', 'EAN-8', 'UPC-A', 'UPC-E', 'Code-128'],
            tryHarder: true,
            tryRotate: true,
            tryInvert: true,
            tryDownscale: true,
            maxNumberOfSymbols: 5,
            returnErrors: false
          }).then(function (results) {
            var list = Array.isArray(results) ? results : [];
            for (var i = 0; i < list.length; i++) {
              var text = String(list[i] && list[i].text ? list[i].text : '');
              var info = ISBN.normalize(text.replace(/[^0-9Xx]/g, ''));
              if (info.ok) {
                found = info.isbn13 || info.isbn;
                break;
              }
            }
            return nextRegion();
          }).catch(function () {
            return nextRegion();
          });
        }

        return nextRegion();
      });
  }

  /* ---------------------------------------------------------------
   * 카메라
   * --------------------------------------------------------------- */
  function stopScanner() {
    return new Promise(function (resolve) {
      if (!scanner) {
        started = false;
        resolve();
        return;
      }
      var local = scanner;
      scanner = null;
      var finish = function () {
        started = false;
        torchOn = false;
        updateTorchButton();
        try { local.clear(); } catch (e) { /* 이미 정리됨 */ }
        resolve();
      };
      if (!started) {
        finish();
        return;
      }
      try {
        local.stop().then(finish).catch(finish);
      } catch (e) {
        finish();
      }
    });
  }

  function updateTorchButton() {
    if (!els || !els.torch) return;
    els.torch.textContent = torchOn ? '🔅 플래시 끄기' : '🔆 플래시';
    els.torch.classList.toggle('active', torchOn);
  }

  function applyContinuousFocus() {
    if (!scanner || !started) return;
    try {
      var result = scanner.applyVideoConstraints({
        advanced: [{ focusMode: 'continuous' }]
      });
      if (result && typeof result.catch === 'function') result.catch(function () { /* 미지원 기기 */ });
    } catch (e) { /* 미지원 기기 */ }
  }

  function handleDecoded(text) {
    var cleaned = String(text || '').replace(/[^0-9Xx]/g, '');
    var info = ISBN.normalize(cleaned);
    if (!info.ok) {
      var now = Date.now();
      if (now - lastInvalidAt > 2500) {
        lastInvalidAt = now;
        setHint('ISBN이 아닌 바코드예요 (' + U.truncate(cleaned || text, 20) + ')');
      }
      return;
    }
    var value = info.isbn13 || info.isbn;
    var stamp = Date.now();
    if (value === lastCode && stamp - lastCodeAt < 3000) return;
    lastCode = value;
    lastCodeAt = stamp;
    succeed(value, 'camera');
  }

  function startCamera() {
    if (!global.Html5Qrcode) {
      setHint('스캔 라이브러리를 불러오지 못했어요. 사진 인식이나 직접 입력을 사용해 주세요.');
      return;
    }
    if (starting) return;
    starting = true;

    try {
      scanner = new global.Html5Qrcode(els.reader.id, {
        formatsToSupport: supportedFormats(),
        verbose: false,
        useBarCodeDetectorIfSupported: true
      });
    } catch (e) {
      starting = false;
      setHint('스캔을 시작할 수 없어요. 사진 인식이나 직접 입력을 사용해 주세요.');
      return;
    }

    var config = {
      fps: 10,
      disableFlip: false,
      aspectRatio: 1.777,
      qrbox: function (viewfinderWidth, viewfinderHeight) {
        var width = Math.max(180, Math.floor(viewfinderWidth * 0.82));
        var height = Math.max(80, Math.min(Math.floor(viewfinderHeight * 0.4), Math.floor(width * 0.42)));
        return { width: width, height: height };
      }
    };

    var camera = { facingMode: { ideal: facing } };

    scanner.start(camera, config, handleDecoded, function () { /* 프레임마다 실패는 정상 */ })
      .then(function () {
        starting = false;
        started = true;
        if (els.root) els.root.classList.remove('no-camera');
        setHint('ISBN 바코드를 가로로 맞춰 주세요');
        applyContinuousFocus();
      })
      .catch(function (error) {
        starting = false;
        started = false;
        try { scanner.clear(); } catch (e) { /* noop */ }
        scanner = null;
        if (els.root) els.root.classList.add('no-camera');
        setHint('카메라를 열 수 없어요. 사진으로 인식하거나 ISBN을 직접 입력해 주세요.');
        if (global.console) global.console.warn('camera start failed', error);
      });
  }

  function toggleTorch() {
    if (!scanner || !started) {
      setHint('카메라가 켜진 뒤에 플래시를 사용할 수 있어요.');
      return;
    }
    var next = !torchOn;
    var caps = null;
    try {
      caps = scanner.getRunningTrackCapabilities();
    } catch (e) {
      caps = null;
    }
    Promise.resolve(caps).then(function (capabilities) {
      if (next && capabilities && typeof capabilities === 'object' && !('torch' in capabilities)) {
        setHint('이 기기에서는 플래시를 지원하지 않아요.');
        return null;
      }
      return scanner.applyVideoConstraints({ advanced: [{ torch: next }] }).then(function () {
        torchOn = next;
        updateTorchButton();
        setHint(torchOn ? '플래시를 켰어요' : '플래시를 껐어요');
      });
    }).catch(function () {
      setHint('이 기기에서는 플래시를 제어할 수 없어요.');
    });
  }

  function switchCamera() {
    facing = facing === 'environment' ? 'user' : 'environment';
    setHint('카메라를 바꾸는 중…');
    stopScanner().then(function () {
      startCamera();
    });
  }

  /* ---------------------------------------------------------------
   * 결과 처리
   * --------------------------------------------------------------- */
  function succeed(isbn13, source) {
    vibrate(160);
    var callback = onResult;
    onResult = null;
    onClose = null;
    stopScanner().then(function () {
      if (els && els.root) {
        els.root.hidden = true;
        els.root.classList.remove('open');
      }
      hideManual();
      if (callback) callback(isbn13, source || 'camera');
    });
  }

  function open(options) {
    var opts = options || {};
    onResult = typeof opts.onResult === 'function' ? opts.onResult : null;
    onClose = typeof opts.onClose === 'function' ? opts.onClose : null;
    lastCode = '';
    lastCodeAt = 0;
    torchOn = false;

    ensureElements();
    if (!els.root) return;

    els.root.hidden = false;
    els.root.classList.add('open');
    els.root.classList.remove('no-camera');
    hideManual();
    updateTorchButton();
    setHint('카메라를 준비하고 있어요…');
    startCamera();
  }

  function close() {
    stopScanner().then(function () {
      if (els && els.root) {
        els.root.hidden = true;
        els.root.classList.remove('open');
      }
      hideManual();
      var callback = onClose;
      onResult = null;
      onClose = null;
      if (callback) callback();
    });
  }

  function isOpen() {
    return !!(els && els.root && !els.root.hidden);
  }

  /* ---------------------------------------------------------------
   * 직접 입력
   * --------------------------------------------------------------- */
  function showManual() {
    ensureElements();
    if (!els.manual) return;
    els.manual.hidden = false;
    if (els.manualInput) {
      els.manualInput.value = '';
      try { els.manualInput.focus(); } catch (e) { /* noop */ }
    }
  }

  function hideManual() {
    if (els && els.manual) els.manual.hidden = true;
  }

  function submitManual() {
    if (!els || !els.manualInput) return;
    var info = ISBN.normalize(els.manualInput.value);
    if (!info.ok) {
      setHint('ISBN을 확인해 주세요: ' + info.message);
      return;
    }
    succeed(info.isbn13 || info.isbn, 'manual');
  }

  /* ---------------------------------------------------------------
   * 이벤트 연결
   * --------------------------------------------------------------- */
  function bind() {
    ensureElements();
    if (!els || !els.root || els.root.getAttribute('data-bound') === '1') return;
    els.root.setAttribute('data-bound', '1');

    els.root.addEventListener('click', function (event) {
      var target = event.target.closest('[data-scan]');
      if (!target) return;
      var action = target.getAttribute('data-scan');
      if (action === 'close') {
        close();
      } else if (action === 'torch') {
        toggleTorch();
      } else if (action === 'switch') {
        switchCamera();
      } else if (action === 'photo') {
        if (els.photoInput) els.photoInput.click();
      } else if (action === 'manual') {
        showManual();
      } else if (action === 'manual-cancel') {
        hideManual();
      } else if (action === 'manual-submit') {
        submitManual();
      }
    });

    if (els.photoInput) {
      els.photoInput.addEventListener('change', function (event) {
        var file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (!file || busyPhoto) return;
        busyPhoto = true;
        setHint('사진에서 바코드를 찾고 있어요…');
        recognizePhoto(file).then(function (code) {
          busyPhoto = false;
          if (code) {
            succeed(code, 'photo');
          } else {
            setHint('사진에서 ISBN 바코드를 찾지 못했어요. 바코드가 크게 보이게 다시 찍어 주세요.');
          }
        }).catch(function (error) {
          busyPhoto = false;
          setHint('사진 인식에 실패했어요. 다시 시도해 주세요.');
          if (global.console) global.console.warn('photo scan failed', error);
        });
      });
    }

    if (els.manualInput) {
      els.manualInput.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          submitManual();
        }
      });
    }
  }

  function isbnFromText(text) {
    var info = ISBN.normalize(String(text || '').replace(/[^0-9Xx]/g, ''));
    return info.ok ? (info.isbn13 || info.isbn) : '';
  }

  RL.scan = {
    open: open,
    close: close,
    isOpen: isOpen,
    bind: bind,
    isbnFromText: isbnFromText,
    recognizePhoto: recognizePhoto,
    prepareZxing: prepareZxing
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})(typeof window !== 'undefined' ? window : this);
