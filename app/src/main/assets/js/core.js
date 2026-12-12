/*!
 * 독서 기록장 · core.js
 * DOM에 의존하지 않는 순수 함수 모음
 *  - 문자열 이스케이프 / id / 날짜
 *  - ISBN-10·13 정규화 및 체크섬
 *  - 잠수네 JK 단계 / 영어 J 단계 추천 규칙
 *  - 기간별 통계 계산
 */
(function (global) {
  'use strict';

  var RL = global.RL = global.RL || {};
  var util = {};
  var isbnApi = {};
  var level = {};
  var stats = {};

  /* ================================================================
   * 1. 문자열 / 공통 유틸
   * ================================================================ */
  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/`/g, '&#96;');
  }

  function uid(prefix) {
    var head = prefix ? String(prefix) + '_' : '';
    return head + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function toDateKey(date) {
    var d = date instanceof Date ? date : new Date(date);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function todayKey() {
    return toDateKey(new Date());
  }

  function parseDateKey(key) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
    if (!m) return null;
    var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isNaN(d.getTime()) ? null : d;
  }

  function startOfDay(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function addDays(d, n) {
    var x = new Date(d.getTime());
    x.setDate(x.getDate() + n);
    return x;
  }

  function startOfWeek(d) {
    var x = startOfDay(d);
    var offset = (x.getDay() + 6) % 7; // 월요일 시작
    return addDays(x, -offset);
  }

  function daysBetween(a, b) {
    return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / 86400000);
  }

  function daysInMonth(year, monthIndex) {
    return new Date(year, monthIndex + 1, 0).getDate();
  }

  var WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

  function weekdayName(date) {
    return WEEKDAYS[date.getDay()];
  }

  function formatKoreanDate(key) {
    var d = parseDateKey(key);
    if (!d) return String(key || '');
    return d.getFullYear() + '년 ' + (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' +
      weekdayName(d) + ')';
  }

  function formatShortDate(key) {
    var d = parseDateKey(key);
    if (!d) return String(key || '');
    return (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
  }

  function formatMonthDay(date) {
    return (date.getMonth() + 1) + '월 ' + date.getDate() + '일';
  }

  function formatMinutes(total) {
    var m = Math.round(Number(total) || 0);
    if (m <= 0) return '0분';
    var h = Math.floor(m / 60);
    var r = m % 60;
    if (h > 0 && r > 0) return h + '시간 ' + r + '분';
    if (h > 0) return h + '시간';
    return r + '분';
  }

  function formatNumber(n) {
    var v = Math.round(Number(n) || 0);
    return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  function toNumber(value, fallback) {
    var n = Number(value);
    return isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
  }

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      var args = arguments;
      var self = this;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        fn.apply(self, args);
      }, wait || 200);
    };
  }

  function truncate(text, max) {
    var s = String(text === null || text === undefined ? '' : text);
    if (s.length <= max) return s;
    return s.slice(0, Math.max(0, max - 1)) + '…';
  }

  /* ================================================================
   * 2. ISBN
   * ================================================================ */
  function cleanIsbn(raw) {
    return String(raw === null || raw === undefined ? '' : raw)
      .replace(/[^0-9Xx]/g, '')
      .toUpperCase();
  }

  function isbn13CheckDigit(body12) {
    var sum = 0;
    for (var i = 0; i < 12; i++) {
      sum += Number(body12.charAt(i)) * (i % 2 === 0 ? 1 : 3);
    }
    return (10 - (sum % 10)) % 10;
  }

  function isbn13Checksum(value) {
    var s = cleanIsbn(value);
    if (s.length !== 13 || /[^0-9]/.test(s)) return false;
    return isbn13CheckDigit(s.slice(0, 12)) === Number(s.charAt(12));
  }

  function isbn10Checksum(value) {
    var s = cleanIsbn(value);
    if (s.length !== 10) return false;
    var sum = 0;
    for (var i = 0; i < 10; i++) {
      var c = s.charAt(i);
      var n;
      if (c === 'X') {
        if (i !== 9) return false;
        n = 10;
      } else {
        n = Number(c);
        if (isNaN(n)) return false;
      }
      sum += n * (10 - i);
    }
    return sum % 11 === 0;
  }

  function isbn10To13(value) {
    var s = cleanIsbn(value);
    if (s.length !== 10 || !isbn10Checksum(s)) return '';
    var body = '978' + s.slice(0, 9);
    return body + String(isbn13CheckDigit(body));
  }

  /** ISBN 문자열을 검사하고 ISBN-13으로 정규화합니다. */
  function normalize(value) {
    var raw = String(value === null || value === undefined ? '' : value).trim();
    var s = cleanIsbn(raw);
    var result = { ok: false, raw: raw, isbn13: '', isbn10: '', message: '' };

    if (!s) {
      result.message = 'ISBN이 비어 있습니다.';
      return result;
    }

    if (s.length === 13) {
      if (!/^97[89]/.test(s)) {
        result.isbn13 = s;
        result.message = 'ISBN-13은 978 또는 979로 시작해야 합니다.';
      } else if (isbn13Checksum(s)) {
        result.ok = true;
        result.isbn13 = s;
        result.message = '정상 ISBN-13';
      } else {
        result.isbn13 = s;
        result.message = '체크섬이 맞지 않는 ISBN-13입니다.';
      }
      return result;
    }

    if (s.length === 10) {
      if (isbn10Checksum(s)) {
        result.ok = true;
        result.isbn10 = s;
        result.isbn13 = isbn10To13(s);
        result.message = 'ISBN-10을 ISBN-13으로 변환했습니다.';
      } else {
        result.isbn10 = s;
        result.message = '체크섬이 맞지 않는 ISBN-10입니다.';
      }
      return result;
    }

    result.message = 'ISBN은 10자리 또는 13자리여야 합니다.';
    return result;
  }

  function looksLikeIsbn(value) {
    var s = cleanIsbn(value);
    return s.length === 10 || s.length === 13;
  }

  function formatIsbn(value) {
    var s = String(value || '').trim();
    return s || '';
  }

  /* ================================================================
   * 3. 단계 분류 (잠수네 JK / 영어 J)
   * ================================================================ */
  var PAGE_THRESHOLDS = [20, 44, 72, 120, 160, 220, 300, 360, 450];

  var JK_INFO = {
    JK1: { desc: '영유아 보드북·첫 그림책', guide: '영유아 보드북·첫 그림책·말놀이·의성어·의태어',
      keywords: ['보드북', '말놀이', '의성어', '의태어', '첫그림책', '까꿍', '아기', '사랑해', '목욕', '응가', '잘자'] },
    JK2: { desc: '기초 그림책', guide: '기초 그림책(기승전결이 단순한 일상)',
      keywords: ['생활', '습관', '유치원', '어린이집', '배변', '양치', '이불', '인사', '동생', '형제', '정리', '약속'] },
    JK3: { desc: '본격 그림책', guide: '본격 그림책·초기 읽기책',
      keywords: ['그림책', '읽기책', '동화', '이야기', '모험'] },
    JK4: { desc: '저학년 문고·전래 옛이야기', guide: '저학년 문고·전래 옛이야기 그림책',
      keywords: ['전래', '옛이야기', '명작', '저학년', '문고', '이솝', '탈무드'] },
    JK5: { desc: '중학년 문고·추리·위인', guide: '중학년 문고·추리·위인전·지식 입문',
      keywords: ['추리', '위인', '지식', '중학년', '탐험', '과학', '수학', '발명'] },
    JK6: { desc: '중·고학년 문고·한국사·도감', guide: '중·고학년 문고·한국사·생물도감',
      keywords: ['한국사', '역사', '생물도감', '도감', '사회', '세계사', '지리', '문화재'] },
    JK7: { desc: '고학년 장편 동화', guide: '고학년 장편 동화·청소년 입문',
      keywords: ['장편', '고학년', '판타지', '성장동화', '모험담'] },
    JK8: { desc: '청소년 도서 입문', guide: '청소년 도서 입문·중학 연계 장편 소설',
      keywords: ['청소년', '성장소설', '중학생', '하이틴', '청소년소설'] },
    JK9: { desc: '청소년 권장도서·고전', guide: '청소년 권장도서·문학 고전·인문 교양',
      keywords: ['고전', '인문', '교양', '권장도서', '세계문학', '문학'] },
    JK10: { desc: '성인 수준 교양·학술', guide: '성인 수준 교양·학술·고전 심화',
      keywords: ['학술', '철학', '사상', '대학', '전문', '논문', '성인', '교과서'] }
  };

  var J_INFO = {
    J1: { desc: '리더스 입문', guide: '리더스 입문 · 알파벳·사이트워드·보드북',
      keywords: ['board book', 'alphabet', 'sight words', 'first words', '파닉스', '알파벳'] },
    J2: { desc: '쉬운 리더스', guide: '쉬운 리더스 · 한 줄 문장',
      keywords: ['i can read', 'step into reading', 'easy reader', '리더스', 'first reader'] },
    J3: { desc: '그림책·소리 내어 읽기', guide: '그림책 · 소리 내어 읽는 책',
      keywords: ['picture book', 'read aloud', '그림책'] },
    J4: { desc: '얼리 챕터북', guide: '얼리 챕터북 · 짧은 장으로 이루어진 책',
      keywords: ['early chapter', 'chapter book', 'magic tree house', 'junie b', 'fly guy', '챕터북'] },
    J5: { desc: '챕터북·시리즈 읽기', guide: '챕터북 · 시리즈 읽기',
      keywords: ['chapter', 'nate the great', 'geronimo', 'boxcar', '시리즈'] },
    J6: { desc: '미들그레이드 입문', guide: '미들그레이드 입문 · 일상 코미디',
      keywords: ['middle grade', 'wimpy kid', 'dork diaries', 'my weird school', '미들그레이드'] },
    J7: { desc: '미들그레이드 장편', guide: '미들그레이드 장편 · 수상작',
      keywords: ['newbery', 'wonder', 'hoot', 'holes', '장편'] },
    J8: { desc: '영어 청소년 소설 입문', guide: '영어 청소년(YA) 소설 입문',
      keywords: ['young adult', 'ya novel', 'percy jackson', 'hunger games', '청소년'] },
    J9: { desc: '청소년·고전 읽기', guide: '청소년 권장 · 고전 읽기',
      keywords: ['classic', 'to kill a mockingbird', '고전'] },
    J10: { desc: '성인 수준 원서·비문학', guide: '성인 수준 원서·비문학',
      keywords: ['adult', 'nonfiction', 'academic', 'essay', '성인'] }
  };

  var J_AR_BANDS = [
    { level: 'J1', max: 1.0 },
    { level: 'J2', max: 1.5 },
    { level: 'J3', max: 2.0 },
    { level: 'J4', max: 2.5 },
    { level: 'J5', max: 3.0 },
    { level: 'J6', max: 3.5 },
    { level: 'J7', max: 4.2 },
    { level: 'J8', max: 4.8 },
    { level: 'J9', max: 5.5 },
    { level: 'J10', max: 99 }
  ];

  var LEVEL_DESCENDING = ['JK10', 'JK9', 'JK8', 'JK7', 'JK6', 'JK5', 'JK4', 'JK3', 'JK2', 'JK1'];

  function normalizeTitle(title) {
    return String(title || '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function levelFromPages(pages) {
    var p = toNumber(pages, 0);
    if (p <= 0) return '';
    for (var i = 0; i < PAGE_THRESHOLDS.length; i++) {
      if (p <= PAGE_THRESHOLDS[i]) return 'JK' + (i + 1);
    }
    return 'JK10';
  }

  function levelFromTitle(title) {
    var t = normalizeTitle(title).replace(/\s+/g, '');
    if (!t) return null;
    for (var i = 0; i < LEVEL_DESCENDING.length; i++) {
      var code = LEVEL_DESCENDING[i];
      var info = JK_INFO[code];
      for (var j = 0; j < info.keywords.length; j++) {
        var keyword = info.keywords[j];
        if (t.indexOf(keyword.toLowerCase().replace(/\s+/g, '')) !== -1) {
          return { level: code, keyword: keyword };
        }
      }
    }
    return null;
  }

  function levelFromAr(ar) {
    var value = Number(String(ar).replace(/[^0-9.]/g, ''));
    if (!isFinite(value) || value <= 0) return '';
    for (var i = 0; i < J_AR_BANDS.length; i++) {
      if (value <= J_AR_BANDS[i].max) return J_AR_BANDS[i].level;
    }
    return 'J10';
  }

  function jLevelFromPages(pages) {
    var p = toNumber(pages, 0);
    if (p <= 0) return '';
    for (var i = 0; i < PAGE_THRESHOLDS.length; i++) {
      if (p <= PAGE_THRESHOLDS[i]) return 'J' + (i + 1);
    }
    return 'J10';
  }

  function jLevelFromTitle(title) {
    var t = normalizeTitle(title);
    if (!t) return null;
    var codes = ['J10', 'J9', 'J8', 'J7', 'J6', 'J5', 'J4', 'J3', 'J2', 'J1'];
    for (var i = 0; i < codes.length; i++) {
      var info = J_INFO[codes[i]];
      for (var j = 0; j < info.keywords.length; j++) {
        if (t.indexOf(info.keywords[j].toLowerCase()) !== -1) {
          return { level: codes[i], keyword: info.keywords[j] };
        }
      }
    }
    return null;
  }

  /** 한글책 JK 단계 추천 */
  function recommendJk(title, pages) {
    var hasTitle = !!String(title || '').trim();
    var hasPages = toNumber(pages, 0) > 0;

    if (hasTitle) {
      var byKeyword = levelFromTitle(title);
      if (byKeyword) {
        return {
          system: 'jk',
          level: byKeyword.level,
          source: 'keyword',
          detail: JK_INFO[byKeyword.level].desc,
          reason: '제목 키워드 "' + byKeyword.keyword + '" 기준 ' + JK_INFO[byKeyword.level].desc + ' 추천'
        };
      }
    }
    if (hasPages) {
      var byPage = levelFromPages(pages);
      if (byPage) {
        return {
          system: 'jk',
          level: byPage,
          source: 'page',
          detail: JK_INFO[byPage].desc,
          reason: '분량(' + Math.round(toNumber(pages)) + '쪽) 기준 ' + JK_INFO[byPage].desc + ' 추천'
        };
      }
    }
    if (hasTitle) {
      return {
        system: 'jk',
        level: 'JK3',
        source: 'title',
        detail: JK_INFO.JK3.desc,
        reason: '제목만 입력됨 · 기본값 ' + JK_INFO.JK3.desc + ' 추천'
      };
    }
    return null;
  }

  /** 영어책 J 단계 추천 (제목 키워드 → AR 지수 → 분량 → 제목만) */
  function recommendJ(title, pages, ar) {
    var hasTitle = !!String(title || '').trim();
    var hasPages = toNumber(pages, 0) > 0;
    var hasAr = Number(String(ar === null || ar === undefined ? '' : ar).replace(/[^0-9.]/g, '')) > 0;

    if (hasTitle) {
      var byKeyword = jLevelFromTitle(title);
      if (byKeyword) {
        return {
          system: 'j',
          level: byKeyword.level,
          source: 'keyword',
          detail: J_INFO[byKeyword.level].desc,
          reason: '제목 키워드 "' + byKeyword.keyword + '" 기준 ' + J_INFO[byKeyword.level].desc + ' 추천'
        };
      }
    }
    if (hasAr) {
      var byAr = levelFromAr(ar);
      if (byAr) {
        return {
          system: 'j',
          level: byAr,
          source: 'ar',
          detail: J_INFO[byAr].desc,
          reason: 'AR ' + String(ar).replace(/[^0-9.]/g, '') + ' 기준 ' + J_INFO[byAr].desc + ' 추천'
        };
      }
    }
    if (hasPages) {
      var byPage = jLevelFromPages(pages);
      if (byPage) {
        return {
          system: 'j',
          level: byPage,
          source: 'page',
          detail: J_INFO[byPage].desc,
          reason: '분량(' + Math.round(toNumber(pages)) + '쪽) 기준 ' + J_INFO[byPage].desc + ' 추천'
        };
      }
    }
    if (hasTitle) {
      return {
        system: 'j',
        level: 'J3',
        source: 'title',
        detail: J_INFO.J3.desc,
        reason: '제목만 입력됨 · 기본값 ' + J_INFO.J3.desc + ' 추천'
      };
    }
    return null;
  }

  var KOREAN_BOOK_CATEGORIES = ['korean'];
  var ENGLISH_BOOK_CATEGORIES = ['english', 'listening', 'shadowing'];

  function isKoreanCategory(categoryId) {
    return KOREAN_BOOK_CATEGORIES.indexOf(String(categoryId || '')) !== -1;
  }

  /** 분류에 맞는 단계 추천을 돌려줍니다. */
  function recommend(categoryId, title, pages, ar) {
    if (isKoreanCategory(categoryId)) {
      return recommendJk(title, pages);
    }
    return recommendJ(title, pages, ar);
  }

  function levelSystem(categoryId) {
    return isKoreanCategory(categoryId) ? 'jk' : 'j';
  }

  function levelList(categoryId) {
    var system = levelSystem(categoryId);
    var list = [];
    for (var i = 1; i <= 10; i++) {
      var code = (system === 'jk' ? 'JK' : 'J') + i;
      var info = system === 'jk' ? JK_INFO[code] : J_INFO[code];
      list.push({ code: code, label: code, guide: info ? info.guide : '' });
    }
    return list;
  }

  function describeLevel(categoryId, code) {
    if (!code) return '';
    var system = levelSystem(categoryId);
    if (system === 'jk') {
      return JK_INFO[code] ? JK_INFO[code].guide : '';
    }
    return J_INFO[code] ? J_INFO[code].guide : '';
  }

  function formatRecommendation(rec) {
    if (!rec || !rec.level) return '';
    return '✨ 추천 단계: ' + rec.level + ' (' + rec.reason + ')';
  }

  /* ================================================================
   * 4. 통계
   * ================================================================ */
  function recordPages(record) {
    if (!record) return 0;
    if (record.amountType === 'part') {
      return Math.max(0, toNumber(record.pagesRead, 0));
    }
    var total = toNumber(record.pageCount, 0);
    if (total > 0) return total;
    return Math.max(0, toNumber(record.pagesRead, 0));
  }

  function periodRange(mode, anchorDate) {
    var base = anchorDate instanceof Date ? startOfDay(anchorDate) : startOfDay(new Date());
    var start;
    var end;
    var label;
    var prevStart;
    var prevEnd;
    var days;

    if (mode === 'month') {
      start = new Date(base.getFullYear(), base.getMonth(), 1);
      end = new Date(base.getFullYear(), base.getMonth() + 1, 0);
      label = base.getFullYear() + '년 ' + (base.getMonth() + 1) + '월';
      prevStart = new Date(base.getFullYear(), base.getMonth() - 1, 1);
      prevEnd = new Date(base.getFullYear(), base.getMonth(), 0);
      days = daysInMonth(base.getFullYear(), base.getMonth());
    } else if (mode === 'year') {
      start = new Date(base.getFullYear(), 0, 1);
      end = new Date(base.getFullYear(), 11, 31);
      label = base.getFullYear() + '년';
      prevStart = new Date(base.getFullYear() - 1, 0, 1);
      prevEnd = new Date(base.getFullYear() - 1, 11, 31);
      days = Math.round((new Date(base.getFullYear() + 1, 0, 1).getTime() -
        new Date(base.getFullYear(), 0, 1).getTime()) / 86400000);
    } else {
      start = startOfWeek(base);
      end = addDays(start, 6);
      label = formatMonthDay(start) + ' ~ ' + formatMonthDay(end);
      prevStart = addDays(start, -7);
      prevEnd = addDays(start, -1);
      days = 7;
    }

    var today = todayKey();
    var startKey = toDateKey(start);
    var endKey = toDateKey(end);

    return {
      mode: mode || 'week',
      start: start,
      end: end,
      startKey: startKey,
      endKey: endKey,
      prevStart: prevStart,
      prevEnd: prevEnd,
      prevStartKey: toDateKey(prevStart),
      prevEndKey: toDateKey(prevEnd),
      label: label,
      days: days,
      isCurrent: today >= startKey && today <= endKey
    };
  }

  function shiftAnchor(mode, anchorDate, direction) {
    var d = new Date((anchorDate instanceof Date ? anchorDate : new Date()).getTime());
    var dir = direction < 0 ? -1 : 1;
    if (mode === 'month') {
      d.setDate(1);
      d.setMonth(d.getMonth() + dir);
    } else if (mode === 'year') {
      d.setFullYear(d.getFullYear() + dir);
    } else {
      d.setDate(d.getDate() + 7 * dir);
    }
    return d;
  }

  function recordsInRange(records, startKey, endKey) {
    return (records || []).filter(function (record) {
      if (!record || !record.date) return false;
      return record.date >= startKey && record.date <= endKey;
    });
  }

  function summarize(records, days) {
    var totalMinutes = 0;
    var totalPages = 0;
    var categories = {};
    var daily = {};

    (records || []).forEach(function (record) {
      var minutes = Math.max(0, toNumber(record.minutes, 0));
      var pages = recordPages(record);
      totalMinutes += minutes;
      totalPages += pages;
      var cat = record.category || 'etc';
      categories[cat] = (categories[cat] || 0) + 1;
      if (!daily[record.date]) {
        daily[record.date] = { minutes: 0, pages: 0, count: 0 };
      }
      daily[record.date].minutes += minutes;
      daily[record.date].pages += pages;
      daily[record.date].count += 1;
    });

    var dayCount = Math.max(1, toNumber(days, 1));
    return {
      count: (records || []).length,
      totalMinutes: totalMinutes,
      totalPages: totalPages,
      avgMinutesPerDay: totalMinutes / dayCount,
      avgPagesPerDay: totalPages / dayCount,
      categories: categories,
      daily: daily,
      days: dayCount
    };
  }

  function makeDelta(current, previous) {
    var value = current - previous;
    var pct = previous > 0 ? (value / previous) * 100 : null;
    return { value: value, pct: pct, up: value > 0, same: value === 0 };
  }

  function computeStats(records, range) {
    var currentRecords = recordsInRange(records, range.startKey, range.endKey);
    var previousRecords = recordsInRange(records, range.prevStartKey, range.prevEndKey);

    var elapsed = range.days;
    if (range.isCurrent) {
      var startDate = parseDateKey(range.startKey);
      var elapsedDays = startDate ? daysBetween(startDate, new Date()) + 1 : range.days;
      elapsed = clamp(elapsedDays, 1, range.days);
    }

    var current = summarize(currentRecords, elapsed);
    var previous = summarize(previousRecords, range.days);

    return {
      range: range,
      current: current,
      previous: previous,
      delta: {
        count: makeDelta(current.count, previous.count),
        minutes: makeDelta(current.totalMinutes, previous.totalMinutes),
        pages: makeDelta(current.totalPages, previous.totalPages)
      }
    };
  }

  function dailySeries(range, dailyMap) {
    var series = [];
    var cursor = parseDateKey(range.startKey);
    if (!cursor) return series;
    var limit = range.days;
    for (var i = 0; i < limit; i++) {
      var key = toDateKey(cursor);
      var day = dailyMap ? dailyMap[key] : null;
      series.push({
        key: key,
        label: String(cursor.getDate()),
        weekday: WEEKDAYS[cursor.getDay()],
        minutes: day ? day.minutes : 0,
        pages: day ? day.pages : 0,
        count: day ? day.count : 0
      });
      cursor = addDays(cursor, 1);
    }
    return series;
  }

  /* ================================================================
   * 내보내기
   * ================================================================ */
  util.escapeHtml = escapeHtml;
  util.escapeAttr = escapeAttr;
  util.uid = uid;
  util.pad2 = pad2;
  util.toDateKey = toDateKey;
  util.todayKey = todayKey;
  util.parseDateKey = parseDateKey;
  util.startOfDay = startOfDay;
  util.addDays = addDays;
  util.startOfWeek = startOfWeek;
  util.daysBetween = daysBetween;
  util.daysInMonth = daysInMonth;
  util.weekdayName = weekdayName;
  util.WEEKDAYS = WEEKDAYS;
  util.formatKoreanDate = formatKoreanDate;
  util.formatShortDate = formatShortDate;
  util.formatMonthDay = formatMonthDay;
  util.formatMinutes = formatMinutes;
  util.formatNumber = formatNumber;
  util.clamp = clamp;
  util.toNumber = toNumber;
  util.debounce = debounce;
  util.truncate = truncate;

  isbnApi.clean = cleanIsbn;
  isbnApi.normalize = normalize;
  isbnApi.isbn10To13 = isbn10To13;
  isbnApi.isbn13Checksum = isbn13Checksum;
  isbnApi.isbn10Checksum = isbn10Checksum;
  isbnApi.checkDigit13 = isbn13CheckDigit;
  isbnApi.looksLikeIsbn = looksLikeIsbn;
  isbnApi.format = formatIsbn;

  level.JK_INFO = JK_INFO;
  level.J_INFO = J_INFO;
  level.PAGE_THRESHOLDS = PAGE_THRESHOLDS;
  level.J_AR_BANDS = J_AR_BANDS;
  level.recommendJk = recommendJk;
  level.recommendJ = recommendJ;
  level.recommend = recommend;
  level.system = levelSystem;
  level.list = levelList;
  level.describe = describeLevel;
  level.formatRecommendation = formatRecommendation;
  level.levelFromPages = levelFromPages;
  level.levelFromAr = levelFromAr;
  level.isKoreanCategory = isKoreanCategory;

  stats.recordPages = recordPages;
  stats.periodRange = periodRange;
  stats.shiftAnchor = shiftAnchor;
  stats.recordsInRange = recordsInRange;
  stats.computeStats = computeStats;
  stats.dailySeries = dailySeries;

  RL.util = util;
  RL.isbn = isbnApi;
  RL.level = level;
  RL.stats = stats;
})(typeof window !== 'undefined' ? window : this);
