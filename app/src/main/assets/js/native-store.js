/*!
 * 독서 기록장 · native-store.js
 * compat.js 다음, app.js 앞에서 불러옵니다.
 *
 * 안드로이드 앱에서는 localStorage 와 함께 앱 내부 파일 저장소를 씁니다.
 *  - WebView 의 localStorage 는 한 사이트당 5~10MB 로 막혀 있어, 10MB 가 넘는 백업을
 *    합치면 QuotaExceededError 가 나고 병합이 통째로 되돌아갔습니다.
 *  - AndroidBridge.readStore / writeStore / removeStore 가 있으면
 *    500,000자 이상인 값은 앱 내부 파일에만 두고 localStorage 에서는 지워,
 *    예전 값이 다시 읽히거나 할당량이 차는 일이 없게 합니다.
 *  - 작은 값은 예전처럼 localStorage 에도 남겨, 파일 저장소가 문제가 생겨도
 *    기본 기록(이름·설정 등)은 그대로 읽힙니다.
 *  - getItem 은 파일 저장소 → localStorage 순서로 보고, 한 번 읽은 값은 기억합니다.
 *  - removeItem 은 두 곳 모두에서 지웁니다.
 */
(function (global) {
  'use strict';

  var bridge = global.AndroidBridge;
  if (!bridge || typeof bridge.readStore !== 'function' || typeof bridge.writeStore !== 'function') return;

  var local = global.localStorage;
  var StorageProto = global.Storage && global.Storage.prototype;
  if (!local || !StorageProto || typeof StorageProto.getItem !== 'function') return;

  // 이 길이(문자 수) 이상이면 localStorage 에 넣지 않습니다.
  var LOCAL_LIMIT = 500000;

  var base = {
    getItem: StorageProto.getItem,
    setItem: StorageProto.setItem,
    removeItem: StorageProto.removeItem,
    clear: StorageProto.clear
  };

  var cache = Object.create(null); // 키 → 파일 저장소에서 읽은 값(문자열 또는 null)
  var known = Object.create(null); // 키 → cache 값이 유효한지

  function nativeRead(key) {
    try {
      var value = bridge.readStore(key);
      return typeof value === 'string' ? value : null;
    } catch (e) {
      return null;
    }
  }

  function nativeWrite(key, value) {
    try {
      var result = String(bridge.writeStore(key, value));
      return result.indexOf('OK') === 0;
    } catch (e) {
      return false;
    }
  }

  function nativeRemove(key) {
    try {
      if (typeof bridge.removeStore === 'function') bridge.removeStore(key);
    } catch (e) { /* noop */ }
  }

  function localRemove(key) {
    try { base.removeItem.call(local, key); } catch (e) { /* noop */ }
  }

  function localWrite(key, value) {
    try {
      base.setItem.call(local, key, value);
      return true;
    } catch (e) {
      // 할당량 초과 등: 파일 저장소에 이미 있으므로 예전 값은 남기지 않습니다.
      localRemove(key);
      return false;
    }
  }

  StorageProto.getItem = function (key) {
    if (this !== local) return base.getItem.call(this, key);
    var k = String(key);
    if (known[k]) return cache[k];
    // 1.2.0 이전 버전이 localStorage 에만 저장해 둔 값도 그대로 읽힙니다.
    var value = nativeRead(k);
    if (value === null) value = base.getItem.call(this, k);
    cache[k] = value;
    known[k] = true;
    return value;
  };

  StorageProto.setItem = function (key, value) {
    if (this !== local) return base.setItem.call(this, key, value);
    var k = String(key);
    var v = String(value);
    var storedNative = nativeWrite(k, v);
    var storedLocal = v.length < LOCAL_LIMIT ? localWrite(k, v) : (localRemove(k), false);
    if (!storedNative && !storedLocal) {
      throw new Error('저장 공간이 부족해 기록을 저장하지 못했습니다.');
    }
    cache[k] = v;
    known[k] = true;
  };

  StorageProto.removeItem = function (key) {
    if (this !== local) return base.removeItem.call(this, key);
    var k = String(key);
    nativeRemove(k);
    localRemove(k);
    cache[k] = null;
    known[k] = true;
  };

  StorageProto.clear = function () {
    if (this === local) {
      cache = Object.create(null);
      known = Object.create(null);
    }
    return base.clear ? base.clear.call(this) : undefined;
  };

  // 테스트/점검용: 파일 저장소에 실제로 남아 있는지 확인할 때 씁니다.
  global.__nativeStore = {
    limit: LOCAL_LIMIT,
    peek: function (key) { return nativeRead(String(key)); }
  };
})(typeof window !== 'undefined' ? window : this);
