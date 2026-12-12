/*!
 * 독서 기록장 · store.js
 * localStorage 기반 저장소 (프로필별 분리 저장, 모든 접근은 try/catch)
 */
(function (global) {
  'use strict';

  var RL = global.RL = global.RL || {};
  var U = RL.util;

  var KEYS = {
    profiles: 'readinglog.profiles.v1',
    current: 'readinglog.currentProfile.v1',
    settings: 'readinglog.settings.v1',
    dataPrefix: 'readinglog.data.v1.'
  };

  var DEFAULT_CATEGORIES = [
    { id: 'english', name: '영어도서', emoji: '📘', color: '#3b82f6', bg: '#dbeafe', bookType: 'english', fixed: true },
    { id: 'korean', name: '한글도서', emoji: '📗', color: '#ec4899', bg: '#fce7f3', bookType: 'korean', fixed: true },
    { id: 'listening', name: '영어듣기', emoji: '🎧', color: '#f59e0b', bg: '#fef3c7', bookType: 'english', fixed: true },
    { id: 'shadowing', name: '영어 흘려듣기', emoji: '🎵', color: '#8b5cf6', bg: '#ede9fe', bookType: 'english', fixed: true }
  ];

  var CATEGORY_PALETTE = [
    { color: '#0d9488', bg: '#ccfbf1' },
    { color: '#e11d48', bg: '#ffe4e6' },
    { color: '#7c3aed', bg: '#f3e8ff' },
    { color: '#ca8a04', bg: '#fef9c3' },
    { color: '#2563eb', bg: '#dbeafe' },
    { color: '#db2777', bg: '#fce7f3' },
    { color: '#16a34a', bg: '#dcfce7' },
    { color: '#ea580c', bg: '#ffedd5' }
  ];

  var memoryFallback = {};
  var storageAvailable = null;

  function rawGet(key) {
    try {
      var value = global.localStorage.getItem(key);
      storageAvailable = true;
      return value;
    } catch (e) {
      storageAvailable = false;
      return Object.prototype.hasOwnProperty.call(memoryFallback, key) ? memoryFallback[key] : null;
    }
  }

  function rawSet(key, value) {
    try {
      global.localStorage.setItem(key, value);
      storageAvailable = true;
      return true;
    } catch (e) {
      storageAvailable = false;
      memoryFallback[key] = value;
      return false;
    }
  }

  function rawRemove(key) {
    try {
      global.localStorage.removeItem(key);
    } catch (e) {
      delete memoryFallback[key];
    }
  }

  function readJson(key, fallback) {
    var raw = rawGet(key);
    if (!raw) return fallback;
    try {
      var parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (e) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      return rawSet(key, JSON.stringify(value));
    } catch (e) {
      return false;
    }
  }

  function isStorageAvailable() {
    if (storageAvailable === null) {
      rawGet(KEYS.settings);
    }
    return storageAvailable !== false;
  }

  /* ---------------------------------------------------------------
   * 프로필
   * --------------------------------------------------------------- */
  function loadProfiles() {
    var profiles = readJson(KEYS.profiles, null);
    if (!Array.isArray(profiles) || profiles.length === 0) {
      profiles = [{ id: 'default', name: '우리 아이', createdAt: new Date().toISOString() }];
      writeJson(KEYS.profiles, profiles);
    }
    return profiles.filter(function (p) {
      return p && typeof p.id === 'string';
    }).map(function (p) {
      return {
        id: p.id,
        name: String(p.name || '우리 아이'),
        createdAt: p.createdAt || new Date().toISOString()
      };
    });
  }

  function saveProfiles(profiles) {
    return writeJson(KEYS.profiles, profiles);
  }

  function currentProfileId() {
    var profiles = loadProfiles();
    var id = rawGet(KEYS.current);
    for (var i = 0; i < profiles.length; i++) {
      if (profiles[i].id === id) return id;
    }
    var first = profiles[0].id;
    rawSet(KEYS.current, first);
    return first;
  }

  function setCurrentProfile(id) {
    rawSet(KEYS.current, id);
    return id;
  }

  function currentProfile() {
    var id = currentProfileId();
    var profiles = loadProfiles();
    for (var i = 0; i < profiles.length; i++) {
      if (profiles[i].id === id) return profiles[i];
    }
    return { id: id, name: '우리 아이' };
  }

  function addProfile(name) {
    var profiles = loadProfiles();
    var clean = String(name || '').trim() || ('아이 ' + (profiles.length + 1));
    var profile = { id: U.uid('p'), name: clean, createdAt: new Date().toISOString() };
    profiles.push(profile);
    saveProfiles(profiles);
    return profile;
  }

  function renameProfile(id, name) {
    var profiles = loadProfiles();
    var clean = String(name || '').trim();
    if (!clean) return false;
    for (var i = 0; i < profiles.length; i++) {
      if (profiles[i].id === id) {
        profiles[i].name = clean;
        saveProfiles(profiles);
        return true;
      }
    }
    return false;
  }

  /* ---------------------------------------------------------------
   * 프로필별 데이터
   * --------------------------------------------------------------- */
  function emptyData() {
    return {
      version: 1,
      records: [],
      memos: [],
      books: [],
      categories: [],
      createdAt: new Date().toISOString()
    };
  }

  function normalizeData(data) {
    var d = data && typeof data === 'object' ? data : {};
    if (!Array.isArray(d.records)) d.records = [];
    if (!Array.isArray(d.memos)) d.memos = [];
    if (!Array.isArray(d.books)) d.books = [];
    if (!Array.isArray(d.categories)) d.categories = [];
    d.records = d.records.filter(function (r) { return r && typeof r === 'object' && r.id; });
    d.memos = d.memos.filter(function (m) { return m && typeof m === 'object' && m.id; });
    d.version = 1;
    return d;
  }

  function dataKey(profileId) {
    return KEYS.dataPrefix + (profileId || currentProfileId());
  }

  function loadData(profileId) {
    return normalizeData(readJson(dataKey(profileId), emptyData()));
  }

  function saveData(data, profileId) {
    return writeJson(dataKey(profileId), normalizeData(data));
  }

  function categories(profileId) {
    var data = loadData(profileId);
    return DEFAULT_CATEGORIES.concat(data.categories.map(function (c) {
      return {
        id: c.id,
        name: c.name,
        emoji: c.emoji || '📚',
        color: c.color,
        bg: c.bg,
        bookType: c.bookType || 'korean',
        fixed: false
      };
    }));
  }

  function categoryById(id, profileId) {
    var list = categories(profileId);
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return list[1] || list[0];
  }

  function addCategory(name, profileId) {
    var clean = String(name || '').trim();
    if (!clean) return null;
    var data = loadData(profileId);
    var palette = CATEGORY_PALETTE[data.categories.length % CATEGORY_PALETTE.length];
    var category = {
      id: U.uid('cat'),
      name: clean,
      emoji: '📚',
      color: palette.color,
      bg: palette.bg,
      bookType: 'korean',
      createdAt: new Date().toISOString()
    };
    data.categories.push(category);
    saveData(data, profileId);
    return category;
  }

  function removeCategory(id, profileId) {
    var data = loadData(profileId);
    data.categories = data.categories.filter(function (c) { return c.id !== id; });
    return saveData(data, profileId);
  }

  /* ---------------------------------------------------------------
   * 기록
   * --------------------------------------------------------------- */
  function sortRecords(records) {
    return records.slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      var ac = a.createdAt || '';
      var bc = b.createdAt || '';
      return ac < bc ? 1 : (ac > bc ? -1 : 0);
    });
  }

  function listRecords(profileId) {
    return sortRecords(loadData(profileId).records);
  }

  function getRecord(id, profileId) {
    var records = loadData(profileId).records;
    for (var i = 0; i < records.length; i++) {
      if (records[i].id === id) return records[i];
    }
    return null;
  }

  function addRecord(record, profileId) {
    var data = loadData(profileId);
    var now = new Date().toISOString();
    var next = Object.assign({}, record);
    next.id = next.id || U.uid('r');
    next.createdAt = next.createdAt || now;
    next.updatedAt = now;
    data.records.push(next);
    saveData(data, profileId);
    return next;
  }

  function updateRecord(id, patch, profileId) {
    var data = loadData(profileId);
    for (var i = 0; i < data.records.length; i++) {
      if (data.records[i].id === id) {
        data.records[i] = Object.assign({}, data.records[i], patch, {
          id: id,
          updatedAt: new Date().toISOString()
        });
        saveData(data, profileId);
        return data.records[i];
      }
    }
    return null;
  }

  function deleteRecord(id, profileId) {
    var data = loadData(profileId);
    var before = data.records.length;
    data.records = data.records.filter(function (r) { return r.id !== id; });
    saveData(data, profileId);
    return data.records.length < before;
  }

  function recordsByDate(dateKey, profileId) {
    return sortRecords(loadData(profileId).records.filter(function (r) {
      return r.date === dateKey;
    }));
  }

  /* ---------------------------------------------------------------
   * 도서 (최근 사용한 책)
   * --------------------------------------------------------------- */
  function rememberBook(book, profileId) {
    if (!book || (!book.title && !book.isbn)) return;
    var data = loadData(profileId);
    var key = book.isbn || (book.title || '').toLowerCase();
    data.books = data.books.filter(function (b) {
      var bk = b.isbn || (b.title || '').toLowerCase();
      return bk !== key;
    });
    data.books.unshift(Object.assign({}, book, {
      key: key,
      savedAt: new Date().toISOString()
    }));
    data.books = data.books.slice(0, 60);
    saveData(data, profileId);
  }

  function listBooks(profileId) {
    return loadData(profileId).books || [];
  }

  /* ---------------------------------------------------------------
   * 일기 · 메모
   * --------------------------------------------------------------- */
  function listMemos(profileId) {
    return loadData(profileId).memos.slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      var ac = a.createdAt || '';
      var bc = b.createdAt || '';
      return ac < bc ? 1 : (ac > bc ? -1 : 0);
    });
  }

  function addMemo(memo, profileId) {
    var data = loadData(profileId);
    var next = Object.assign({}, memo);
    next.id = next.id || U.uid('m');
    next.createdAt = next.createdAt || new Date().toISOString();
    data.memos.push(next);
    saveData(data, profileId);
    return next;
  }

  function updateMemo(id, patch, profileId) {
    var data = loadData(profileId);
    for (var i = 0; i < data.memos.length; i++) {
      if (data.memos[i].id === id) {
        data.memos[i] = Object.assign({}, data.memos[i], patch, { id: id });
        saveData(data, profileId);
        return data.memos[i];
      }
    }
    return null;
  }

  function deleteMemo(id, profileId) {
    var data = loadData(profileId);
    data.memos = data.memos.filter(function (m) { return m.id !== id; });
    return saveData(data, profileId);
  }

  /* ---------------------------------------------------------------
   * 설정 (기기 공통)
   * --------------------------------------------------------------- */
  function getSettings() {
    var s = readJson(KEYS.settings, {});
    return {
      certKey: typeof s.certKey === 'string' ? s.certKey : '',
      certVerifiedAt: s.certVerifiedAt || '',
      lastRoute: s.lastRoute || 'home',
      onboarded: !!s.onboarded
    };
  }

  function saveSettings(patch) {
    var next = Object.assign(getSettings(), patch || {});
    writeJson(KEYS.settings, next);
    return next;
  }

  /* ---------------------------------------------------------------
   * 백업 / 복원 / CSV
   * --------------------------------------------------------------- */
  function exportPayload(profileId) {
    var profile = currentProfile();
    var data = loadData(profileId || profile.id);
    return {
      app: 'reading-log',
      appVersion: '1.0.0',
      formatVersion: 2,
      exportedAt: new Date().toISOString(),
      profile: { id: profile.id, name: profile.name },
      data: data
    };
  }

  function exportJsonText(profileId) {
    return JSON.stringify(exportPayload(profileId), null, 2);
  }

  function importPayload(payload, profileId) {
    var result = { addedRecords: 0, addedMemos: 0, addedCategories: 0, skipped: 0, error: '' };
    var data = null;

    if (typeof payload === 'string') {
      try {
        data = JSON.parse(payload);
      } catch (e) {
        result.error = 'JSON 형식이 올바르지 않습니다.';
        return result;
      }
    } else {
      data = payload;
    }

    if (!data || typeof data !== 'object') {
      result.error = '가져올 데이터가 없습니다.';
      return result;
    }

    var source = data.data && typeof data.data === 'object' ? data.data : data;
    if (!Array.isArray(source.records) && !Array.isArray(source.memos)) {
      result.error = '독서 기록 형식이 아닙니다.';
      return result;
    }

    var target = loadData(profileId);
    var existingIds = {};
    target.records.forEach(function (r) { existingIds[r.id] = true; });

    (source.records || []).forEach(function (record) {
      if (!record || typeof record !== 'object') return;
      var copied = Object.assign({}, record);
      if (copied.id && existingIds[copied.id]) {
        result.skipped += 1;
        return;
      }
      copied.id = copied.id || U.uid('r');
      if (!copied.date && copied.createdAt) {
        copied.date = String(copied.createdAt).slice(0, 10);
      }
      if (!copied.date) {
        result.skipped += 1;
        return;
      }
      existingIds[copied.id] = true;
      target.records.push(copied);
      result.addedRecords += 1;
    });

    var memoIndex = {};
    target.memos.forEach(function (m) { memoIndex[m.id] = true; });
    (source.memos || []).forEach(function (memo) {
      if (!memo || typeof memo !== 'object') return;
      var copied = Object.assign({}, memo);
      if (copied.id && memoIndex[copied.id]) {
        result.skipped += 1;
        return;
      }
      copied.id = copied.id || U.uid('m');
      copied.date = copied.date || U.todayKey();
      memoIndex[copied.id] = true;
      target.memos.push(copied);
      result.addedMemos += 1;
    });

    var catNames = {};
    target.categories.forEach(function (c) { catNames[c.name] = true; });
    (source.categories || []).forEach(function (cat) {
      if (!cat || !cat.name || catNames[cat.name]) return;
      target.categories.push(cat);
      catNames[cat.name] = true;
      result.addedCategories += 1;
    });

    saveData(target, profileId);
    return result;
  }

  function parseCsv(text) {
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var source = String(text || '').replace(/^\uFEFF/, '');

    for (var i = 0; i < source.length; i++) {
      var ch = source.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (source.charAt(i + 1) === '"') {
            field += '"';
            i += 1;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (ch === '\r') {
        // 무시 (CRLF)
      } else {
        field += ch;
      }
    }
    if (field !== '' || row.length > 0) {
      row.push(field);
      rows.push(row);
    }
    return rows.filter(function (r) {
      return r.some(function (cell) { return String(cell).trim() !== ''; });
    });
  }

  function normalizeDateCell(value) {
    var s = String(value || '').trim();
    var m;
    if (!s) return '';
    if ((m = /^(\d{4})[-.\/](\d{1,2})[-.\/](\d{1,2})$/.exec(s))) {
      return m[1] + '-' + U.pad2(Number(m[2])) + '-' + U.pad2(Number(m[3]));
    }
    if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) {
      return m[1] + '-' + m[2] + '-' + m[3];
    }
    if ((m = /^(\d{1,2})[-.\/](\d{1,2})[-.\/](\d{4})$/.exec(s))) {
      return m[3] + '-' + U.pad2(Number(m[1])) + '-' + U.pad2(Number(m[2]));
    }
    return '';
  }

  var CSV_HEADER_MAP = {
    '날짜': 'date', 'date': 'date', '읽은날짜': 'date', '읽은 날짜': 'date',
    '분류': 'category', 'category': 'category', '카테고리': 'category', '종류': 'category',
    '제목': 'title', 'title': 'title', '도서명': 'title', '책제목': 'title',
    '저자': 'author', 'author': 'author', '글쓴이': 'author',
    '출판사': 'publisher', 'publisher': 'publisher',
    'isbn': 'isbn', 'ISBN': 'isbn',
    '시간': 'minutes', '분': 'minutes', '독서시간': 'minutes', '읽은시간': 'minutes', 'minutes': 'minutes',
    '쪽수': 'pageCount', '페이지': 'pageCount', '권수': 'pageCount', 'pages': 'pageCount', 'pagecount': 'pageCount',
    '읽은분량': 'pagesRead', '분량': 'pagesRead', 'pagesread': 'pagesRead',
    '메모': 'memo', 'memo': 'memo', '일기': 'memo', 'note': 'memo',
    '단계': 'level', 'level': 'level'
  };

  function importCsv(text, profileId) {
    var rows = parseCsv(text);
    var result = { addedRecords: 0, skipped: 0, error: '', headers: [] };
    if (rows.length === 0) {
      result.error = 'CSV 내용이 비어 있습니다.';
      return result;
    }

    var header = rows[0].map(function (cell) {
      var key = String(cell).trim();
      return CSV_HEADER_MAP[key] || CSV_HEADER_MAP[key.toLowerCase()] || '';
    });
    result.headers = header;

    if (header.indexOf('date') === -1 || header.indexOf('title') === -1) {
      result.error = '첫 줄에 날짜와 제목 열이 필요합니다. (예: 날짜,분류,제목,저자,ISBN,시간,쪽수,메모)';
      return result;
    }

    var records = [];
    for (var i = 1; i < rows.length; i++) {
      var cells = rows[i];
      var item = {};
      for (var c = 0; c < header.length; c++) {
        if (!header[c]) continue;
        item[header[c]] = String(cells[c] === undefined ? '' : cells[c]).trim();
      }
      var date = normalizeDateCell(item.date);
      if (!date || !item.title) {
        result.skipped += 1;
        continue;
      }
      var categoryId = 'korean';
      var categoryName = String(item.category || '');
      var allCategories = categories(profileId);
      for (var k = 0; k < allCategories.length; k++) {
        if (allCategories[k].name === categoryName || allCategories[k].id === categoryName) {
          categoryId = allCategories[k].id;
          break;
        }
      }
      if (categoryName && categoryId === 'korean' && categoryName !== '한글도서') {
        categoryId = 'english';
        for (var k2 = 0; k2 < allCategories.length; k2++) {
          if (allCategories[k2].name === categoryName) {
            categoryId = allCategories[k2].id;
            break;
          }
        }
      }
      records.push({
        id: U.uid('r'),
        date: date,
        title: item.title,
        author: item.author || '',
        publisher: item.publisher || '',
        isbn: item.isbn || '',
        category: categoryId,
        minutes: U.toNumber(item.minutes, 0),
        pageCount: U.toNumber(item.pageCount, 0),
        pagesRead: U.toNumber(item.pagesRead, 0),
        amountType: U.toNumber(item.pagesRead, 0) > 0 ? 'part' : 'all',
        memo: item.memo || '',
        level: item.level || '',
        levelAuto: false,
        source: 'csv',
        createdAt: new Date().toISOString()
      });
    }

    if (records.length > 0) {
      var data = loadData(profileId);
      data.records = data.records.concat(records);
      saveData(data, profileId);
    }
    result.addedRecords = records.length;
    return result;
  }

  function storageUsageBytes() {
    var total = 0;
    try {
      for (var i = 0; i < global.localStorage.length; i++) {
        var key = global.localStorage.key(i);
        if (!key || key.indexOf('readinglog.') !== 0) continue;
        var value = global.localStorage.getItem(key) || '';
        total += key.length + value.length;
      }
    } catch (e) {
      return 0;
    }
    return total * 2; // UTF-16 근사치
  }

  function clearAll(profileId) {
    var data = emptyData();
    return saveData(data, profileId);
  }

  RL.store = {
    KEYS: KEYS,
    DEFAULT_CATEGORIES: DEFAULT_CATEGORIES,
    isStorageAvailable: isStorageAvailable,
    // 프로필
    loadProfiles: loadProfiles,
    currentProfile: currentProfile,
    currentProfileId: currentProfileId,
    setCurrentProfile: setCurrentProfile,
    addProfile: addProfile,
    renameProfile: renameProfile,
    // 데이터
    loadData: loadData,
    saveData: saveData,
    emptyData: emptyData,
    categories: categories,
    categoryById: categoryById,
    addCategory: addCategory,
    removeCategory: removeCategory,
    // 기록
    listRecords: listRecords,
    getRecord: getRecord,
    addRecord: addRecord,
    updateRecord: updateRecord,
    deleteRecord: deleteRecord,
    recordsByDate: recordsByDate,
    // 도서
    rememberBook: rememberBook,
    listBooks: listBooks,
    // 메모
    listMemos: listMemos,
    addMemo: addMemo,
    updateMemo: updateMemo,
    deleteMemo: deleteMemo,
    // 설정
    getSettings: getSettings,
    saveSettings: saveSettings,
    // 백업
    exportPayload: exportPayload,
    exportJsonText: exportJsonText,
    importPayload: importPayload,
    parseCsv: parseCsv,
    importCsv: importCsv,
    normalizeDateCell: normalizeDateCell,
    storageUsageBytes: storageUsageBytes,
    clearAll: clearAll
  };
})(typeof window !== 'undefined' ? window : this);
