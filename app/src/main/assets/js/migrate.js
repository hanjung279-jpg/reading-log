/*!
 * 독서 기록장 · migrate.js
 * 이전 버전(reading-log 1.0.0 APK)이 기기에 저장해 둔 기록을 새 형식으로 한 번만 옮깁니다.
 *  - 이전 저장 키: readinglog.data.v1.<프로필ID>  { records: [...] }
 *  - 새 저장 키: jamsuneStyleBooks / jamsuneStyleDays (없을 때만 옮김)
 *  - 옮긴 뒤에도 이전 키는 지우지 않습니다(문제가 생기면 되돌릴 수 있게).
 */
(function (global) {
  'use strict';

  var LEGACY_PREFIX = 'readinglog.data.v1.';
  var NEW_BOOKS = 'jamsuneStyleBooks';
  var NEW_DAYS = 'jamsuneStyleDays';
  var CATS = ['영어책읽기', '한글책읽기', '집중듣기', '흘려듣기'];
  var CAT_MAP = { english: '영어책읽기', korean: '한글책읽기', listening: '집중듣기', shadowing: '흘려듣기' };

  function safeGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function safeSet(key, value) {
    try { localStorage.setItem(key, value); return true; } catch (e) { return false; }
  }

  function normalizeIsbn(value) {
    var n = String(value || '').replace(/^ISBN(?:-1[03])?\s*:?\s*/i, '').replace(/[\s-]/g, '').toUpperCase();
    if (/^97[89]\d{10}$/.test(n)) {
      var sum = 0;
      for (var i = 0; i < 12; i += 1) sum += Number(n[i]) * (i % 2 ? 3 : 1);
      return (10 - sum % 10) % 10 === Number(n[12]) ? n : '';
    }
    return '';
  }

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function run() {
    if (!global.localStorage) return;
    if (safeGet(NEW_BOOKS) !== null) return; // 새 앱에 이미 기록이 있으면 손대지 않습니다.

    var legacyKeys = [];
    try {
      for (var i = 0; i < localStorage.length; i += 1) {
        var key = localStorage.key(i);
        if (key && key.indexOf(LEGACY_PREFIX) === 0) legacyKeys.push(key);
      }
    } catch (e) { return; }
    if (!legacyKeys.length) return;

    var records = [];
    legacyKeys.forEach(function (key) {
      try {
        var data = JSON.parse(safeGet(key) || '{}');
        if (data && Array.isArray(data.records)) records = records.concat(data.records);
      } catch (e) { /* 깨진 항목은 건너뜀 */ }
    });
    if (!records.length) return;

    var books = [];
    var dayMap = {};
    records.forEach(function (r, index) {
      if (!r || typeof r !== 'object') return;
      var title = String(r.title || '').trim();
      if (!title) return;
      var cat = CAT_MAP[r.category] || (CATS.indexOf(r.category) >= 0 ? r.category : '한글책읽기');
      var date = /^\d{4}-\d{2}-\d{2}$/.test(String(r.date || '')) ? String(r.date) : '';
      var minutes = Math.max(0, Number(r.minutes) || 0);
      var id = String(r.id || ('legacy-' + index));
      var pages = Number(r.pageCount || r.pagesRead) || 0;
      books.push({
        id: id,
        title: title,
        author: String(r.author || '').trim(),
        publisher: String(r.publisher || '').trim(),
        isbn: normalizeIsbn(r.isbn),
        cover: /^https:\/\//.test(String(r.cover || '')) ? String(r.cover) : '',
        pages: pages,
        cat: cat,
        date: date,
        memo: String(r.memo || '').trim(),
        level: String(r.level || ''),
        ar: String(r.ar || ''),
        score: 0,
        listenMin: (cat === '집중듣기' || cat === '흘려듣기') ? minutes : 0,
        src: 'old-app'
      });
      if (!date) return;
      var day = dayMap[date] || { date: date, categories: {} };
      var bucket = day.categories[cat] || { hours: 0, minutes: 0, items: [] };
      bucket.hours = Math.max(bucket.hours, Math.floor(minutes / 60));
      bucket.minutes = Math.max(bucket.minutes, minutes % 60);
      if (bucket.items.indexOf(id) === -1) bucket.items.push(id);
      day.categories[cat] = bucket;
      dayMap[date] = day;
    });
    if (!books.length) return;

    var days = Object.keys(dayMap).sort().map(function (k) { return dayMap[k]; });

    if (!safeSet(NEW_BOOKS, JSON.stringify(books))) return;
    safeSet(NEW_DAYS, JSON.stringify(days));

    // 이름도 옮겨 둡니다(새 앱에 프로필이 없을 때만).
    if (safeGet('readingProfile') === null) {
      var name = '';
      try {
        var profiles = JSON.parse(safeGet('readinglog.profiles.v1') || '[]');
        var currentId = JSON.parse(safeGet('readinglog.currentProfile.v1') || '"default"');
        var found = (profiles || []).find(function (p) { return p && p.id === currentId; }) || (profiles || [])[0];
        if (found && found.name) name = String(found.name);
      } catch (e) { /* 이름은 없어도 됨 */ }
      if (name) safeSet('readingProfile', JSON.stringify({ name: name, grade: '' }));
    }
    safeSet('readingMigratedAt', todayKey());
  }

  try { run(); } catch (e) { /* 기록이 없으면 아무 일도 하지 않음 */ }
})(typeof window !== 'undefined' ? window : this);
