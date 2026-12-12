/*!
 * 독서 기록장 · compat.js
 * 기기 WebView 버전이 낮아도 앱 코드가 멈추지 않도록 최소 보완.
 * (문법 자체가 필요한 ?. ??= 등은 여기서 해결할 수 없고, 그런 WebView 는 2021년 이전 것입니다.)
 */
(function (global) {
  'use strict';

  if (typeof Object.hasOwn !== 'function') {
    Object.hasOwn = function (target, key) {
      return Object.prototype.hasOwnProperty.call(target, key);
    };
  }

  if (typeof Object.fromEntries !== 'function') {
    Object.fromEntries = function (entries) {
      var out = {};
      var list = entries || [];
      for (var i = 0; i < list.length; i += 1) out[list[i][0]] = list[i][1];
      return out;
    };
  }

  if (typeof global.queueMicrotask !== 'function') {
    global.queueMicrotask = function (fn) { Promise.resolve().then(fn); };
  }

  if (!String.prototype.padStart) {
    String.prototype.padStart = function (length, pad) {
      var s = String(this);
      var filler = pad === undefined ? ' ' : String(pad);
      while (s.length < length) s = filler + s;
      return s;
    };
  }

  if (!Array.prototype.flatMap) {
    Array.prototype.flatMap = function (fn) {
      return Array.prototype.concat.apply([], this.map(fn));
    };
  }
})(typeof window !== 'undefined' ? window : this);
