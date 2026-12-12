/*!
 * 독서 기록장 · app.js
 * 화면 렌더링 / 라우팅 / 이벤트 처리
 */
(function (global) {
  'use strict';

  var RL = global.RL = global.RL || {};
  var U = RL.util;
  var ISBN = RL.isbn;
  var LV = RL.level;
  var ST = RL.stats;
  var S = RL.store;
  var Books = RL.books;

  var ROUTES = {
    home: { tab: 'home', title: '홈' },
    search: { tab: 'add', title: '도서 검색' },
    add: { tab: 'add', title: '기록 추가' },
    records: { tab: 'records', title: '기록' },
    stats: { tab: 'stats', title: '통계' },
    calendar: { tab: 'records', title: '달력' },
    memos: { tab: 'records', title: '일기·메모' },
    my: { tab: 'my', title: '마이' }
  };

  var state = {
    route: 'home',
    params: {},
    modal: false,
    confirmResolver: null,
    stats: { mode: 'week', anchor: new Date() },
    calendar: { anchor: new Date(), selected: U.todayKey() },
    search: { title: '', author: '', isbn: '', filter: 'all', results: null, loading: false, notes: [], isbnNote: '', via: '' },
    add: null,
    recordsFilter: 'all',
    recording: false,
    busy: false
  };

  var recorder = null;
  var recorderChunks = [];
  var recorderStream = null;
  var recorderTimer = null;
  var recorderStartAt = 0;
  var toastTimer = null;

  /* ================================================================
   * 공통 헬퍼
   * ================================================================ */
  function $(id) {
    return document.getElementById(id);
  }

  function el(html) {
    var wrap = document.createElement('div');
    wrap.innerHTML = html;
    return wrap.firstElementChild;
  }

  function toast(message) {
    var box = $('toast');
    if (!box) return;
    box.textContent = String(message);
    box.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      box.classList.remove('show');
    }, 2600);
  }

  function vibrate(ms) {
    try {
      if (navigator.vibrate) navigator.vibrate(ms || 20);
    } catch (e) { /* noop */ }
  }

  function profileName() {
    return S.currentProfile().name || '우리 아이';
  }

  function tabOf(route) {
    var def = ROUTES[route];
    return def ? def.tab : 'home';
  }

  /* ================================================================
   * 공용 컴포넌트
   * ================================================================ */
  function slothSvg(className) {
    return '' +
      '<svg class="' + (className || 'sloth') + '" viewBox="0 0 120 120" aria-hidden="true" focusable="false">' +
      '<ellipse cx="60" cy="62" rx="43" ry="39" fill="#c2ad93"/>' +
      '<ellipse cx="30" cy="40" rx="10" ry="8" fill="#a8927a"/>' +
      '<ellipse cx="90" cy="40" rx="10" ry="8" fill="#a8927a"/>' +
      '<ellipse cx="60" cy="70" rx="31" ry="27" fill="#f6ecdf"/>' +
      '<ellipse cx="44" cy="60" rx="13" ry="15" fill="#8d7359"/>' +
      '<ellipse cx="76" cy="60" rx="13" ry="15" fill="#8d7359"/>' +
      '<circle cx="44" cy="60" r="5.2" fill="#2f2a25"/>' +
      '<circle cx="76" cy="60" r="5.2" fill="#2f2a25"/>' +
      '<circle cx="46" cy="58" r="1.9" fill="#ffffff"/>' +
      '<circle cx="78" cy="58" r="1.9" fill="#ffffff"/>' +
      '<ellipse cx="60" cy="74" rx="7" ry="5.2" fill="#4a3f35"/>' +
      '<path d="M52 82 q8 7 16 0" stroke="#4a3f35" stroke-width="3" fill="none" stroke-linecap="round"/>' +
      '<path d="M44 92 q16 6 32 0" stroke="#e2d3bf" stroke-width="4" fill="none" stroke-linecap="round"/>' +
      '</svg>';
  }

  function categoryChipHtml(category, active) {
    return '<button class="chip' + (active ? ' active' : '') + '" data-action="pick-category" data-id="' +
      U.escapeAttr(category.id) + '" style="--chip-bg:' + U.escapeAttr(category.bg || '#f1f1f1') +
      ';--chip-fg:' + U.escapeAttr(category.color || '#333') + '">' +
      '<span class="chip-emoji">' + U.escapeHtml(category.emoji || '📚') + '</span>' +
      U.escapeHtml(category.name) + '</button>';
  }

  function categoryChips(selected) {
    return S.categories().map(function (category) {
      return categoryChipHtml(category, category.id === selected);
    }).join('');
  }

  function categoryOf(id) {
    return S.categoryById(id);
  }

  function recordBadges(record) {
    var badges = [];
    if (record.level) badges.push('<span class="badge">' + U.escapeHtml(record.level) + '</span>');
    if (record.amountType === 'part') {
      badges.push('<span class="badge badge-soft">' + U.formatNumber(record.pagesRead) + '쪽</span>');
    } else if (U.toNumber(record.pageCount) > 0) {
      badges.push('<span class="badge badge-soft">전체 ' + U.formatNumber(record.pageCount) + '쪽</span>');
    } else {
      badges.push('<span class="badge badge-soft">전체</span>');
    }
    if (record.audio && record.audio.dataUrl) badges.push('<span class="badge badge-soft">🎙</span>');
    if (record.photos && record.photos.length) badges.push('<span class="badge badge-soft">📷 ' + record.photos.length + '</span>');
    return badges.join('');
  }

  function recordItemHtml(record) {
    var category = categoryOf(record.category);
    var cover = record.cover
      ? '<img class="rec-thumb-img" src="' + U.escapeAttr(record.cover) + '" alt="" loading="lazy" referrerpolicy="no-referrer">'
      : '<span class="rec-thumb-emoji">' + U.escapeHtml(category.emoji || '📚') + '</span>';
    return '<button class="rec-item" data-action="open-record" data-id="' + U.escapeAttr(record.id) + '">' +
      '<span class="rec-thumb" style="background:' + U.escapeAttr(category.bg || '#f3f3ec') + '">' + cover + '</span>' +
      '<span class="rec-body">' +
      '<span class="rec-title">' + U.escapeHtml(record.title || '제목 없음') + '</span>' +
      '<span class="rec-meta">' + U.escapeHtml(category.name) + ' · ' +
      U.escapeHtml(U.formatMinutes(record.minutes)) +
      (record.author ? ' · ' + U.escapeHtml(record.author) : '') + '</span>' +
      '<span class="rec-badges">' + recordBadges(record) + '</span>' +
      '</span>' +
      '<span class="rec-arrow">›</span>' +
      '</button>';
  }

  function emptyState(emoji, title, description, actionHtml) {
    return '<div class="empty">' +
      '<div class="empty-emoji">' + U.escapeHtml(emoji) + '</div>' +
      '<div class="empty-title">' + U.escapeHtml(title) + '</div>' +
      '<div class="empty-desc">' + U.escapeHtml(description) + '</div>' +
      (actionHtml || '') +
      '</div>';
  }

  function textField(label, field, value, placeholder, options) {
    var opts = options || {};
    return '<label class="field"><span class="field-label">' + U.escapeHtml(label) + '</span>' +
      '<input class="input" type="' + (opts.type || 'text') + '" data-field="' + U.escapeAttr(field) +
      '" value="' + U.escapeAttr(value === undefined || value === null ? '' : value) +
      '" placeholder="' + U.escapeAttr(placeholder || '') + '"' +
      (opts.inputmode ? ' inputmode="' + U.escapeAttr(opts.inputmode) + '"' : '') +
      (opts.min !== undefined ? ' min="' + U.escapeAttr(opts.min) + '"' : '') +
      ' autocomplete="off" spellcheck="false"></label>';
  }

  function sectionHead(title, actionHtml) {
    return '<div class="section-head"><h2>' + U.escapeHtml(title) + '</h2>' +
      (actionHtml || '') + '</div>';
  }

  /* ================================================================
   * 홈
   * ================================================================ */
  function renderHome() {
    var records = S.listRecords();
    var today = U.todayKey();
    var monthRange = ST.periodRange('month', new Date());
    var monthRecords = ST.recordsInRange(records, monthRange.startKey, monthRange.endKey);
    var todayRecords = records.filter(function (r) { return r.date === today; });
    var todayMinutes = todayRecords.reduce(function (sum, r) { return sum + U.toNumber(r.minutes); }, 0);
    var categories = S.categories();

    var catCards = categories.map(function (category) {
      var count = monthRecords.filter(function (r) { return r.category === category.id; }).length;
      return '<button class="cat-card" data-action="cat-records" data-id="' + U.escapeAttr(category.id) + '" ' +
        'style="background:' + U.escapeAttr(category.bg || '#f3f3ec') + ';color:' + U.escapeAttr(category.color || '#333') + '">' +
        '<span class="cat-emoji">' + U.escapeHtml(category.emoji || '📚') + '</span>' +
        '<span class="cat-name">' + U.escapeHtml(category.name) + '</span>' +
        '<span class="cat-count">이번 달 ' + count + '권</span>' +
        '</button>';
    }).join('');

    var recent = records.slice(0, 4);
    var recentHtml = recent.length
      ? recent.map(recordItemHtml).join('')
      : emptyState('🌱', '아직 기록이 없어요', '첫 책을 기록해 볼까요?', '<button class="btn btn-primary" data-action="tab" data-id="add">기록 추가하기</button>');

    return '<div class="home">' +
      '<div class="home-hero">' +
      '<div class="home-hero-text">' +
      '<span class="home-date">' + U.escapeHtml(U.formatKoreanDate(today)) + '</span>' +
      '<h1 class="home-title">' + U.escapeHtml(profileName()) + '의 독서 기록</h1>' +
      '<p class="home-sub">오늘 ' + todayRecords.length + '권 · ' + U.escapeHtml(U.formatMinutes(todayMinutes)) + '</p>' +
      '</div>' +
      '<div class="home-mascot">' + slothSvg('sloth') + '</div>' +
      '</div>' +

      sectionHead('분류', '<button class="link-btn" data-action="tab" data-id="add">+ 기록</button>') +
      '<div class="cat-grid">' + catCards + '</div>' +

      '<div class="quick-row">' +
      '<button class="quick-card" data-action="go-calendar"><span class="quick-emoji">📅</span><span>달력</span></button>' +
      '<button class="quick-card" data-action="go-memos"><span class="quick-emoji">📝</span><span>일기·메모</span></button>' +
      '<button class="quick-card" data-action="open-scan"><span class="quick-emoji">📷</span><span>바코드</span></button>' +
      '</div>' +

      sectionHead('최근 기록', '<button class="link-btn" data-action="go-records">전체 보기</button>') +
      '<div class="record-list">' + recentHtml + '</div>' +
      '</div>';
  }

  /* ================================================================
   * 도서 검색
   * ================================================================ */
  function filterChipsHtml(selected) {
    var items = [
      { id: 'all', name: '전체' },
      { id: 'english', name: '영어도서' },
      { id: 'korean', name: '한글도서' }
    ];
    return items.map(function (item) {
      return '<button class="chip chip-plain' + (item.id === selected ? ' active' : '') +
        '" data-action="search-filter" data-id="' + item.id + '">' + item.name + '</button>';
    }).join('');
  }

  function bookResultHtml(book, index) {
    var cover = book.cover
      ? '<img class="book-cover-img" src="' + U.escapeAttr(book.cover) + '" alt="" loading="lazy" referrerpolicy="no-referrer">'
      : '<span class="book-cover-emoji">📕</span>';
    var meta = [book.author, book.publisher, book.year].filter(Boolean).join(' · ');
    var sub = [];
    if (book.pageCount) sub.push(U.formatNumber(book.pageCount) + '쪽');
    if (book.isbn) sub.push('ISBN ' + book.isbn);
    if (book.source) sub.push(book.source);

    return '<div class="book-card">' +
      '<div class="book-cover">' + cover + '</div>' +
      '<div class="book-info">' +
      '<div class="book-title">' + U.escapeHtml(book.title) + '</div>' +
      '<div class="book-meta">' + U.escapeHtml(meta || '정보 없음') + '</div>' +
      '<div class="book-sub">' + U.escapeHtml(sub.join(' · ')) + '</div>' +
      '<div class="book-actions">' +
      '<button class="btn btn-mini btn-primary" data-action="use-book" data-id="' + index + '">이 책으로 기록</button>' +
      '<button class="btn btn-mini" data-action="search-by-title" data-id="' + index + '">같은 책 더 찾기</button>' +
      '</div></div></div>';
  }

  function renderSearch() {
    var s = state.search;
    var html = '';
    html += '<div class="screen-head">' +
      '<button class="icon-btn" data-action="go-home" aria-label="뒤로">←</button>' +
      '<h1>도서 검색</h1><span class="head-spacer"></span></div>';

    html += '<div class="card">' +
      textField('제목', 'search.title', s.title, '예: 구름빵') +
      textField('저자', 'search.author', s.author, '저자 (선택)') +
      '<div class="isbn-row">' +
      '<div class="isbn-field">' + textField('ISBN', 'search.isbn', s.isbn, '978...', { inputmode: 'numeric' }) + '</div>' +
      '<button class="btn btn-scan" data-action="open-scan">📷 바코드</button>' +
      '</div>' +
      '<div class="chips">' + filterChipsHtml(s.filter) + '</div>' +
      '<button class="btn btn-primary btn-block" data-action="do-search"' + (s.loading ? ' disabled' : '') + '>' +
      (s.loading ? '검색 중…' : '🔍 검색') + '</button>' +
      '</div>';

    if (s.isbnNote) {
      html += '<p class="note">' + U.escapeHtml(s.isbnNote) + '</p>';
    }
    if (s.notes && s.notes.length) {
      html += '<div class="notes">' + s.notes.map(function (note) {
        return '<p class="note">' + U.escapeHtml(note) + '</p>';
      }).join('') + '</div>';
    }
    if (s.loading) {
      html += '<div class="card skeleton-card"><div class="skeleton"></div><div class="skeleton small"></div></div>';
    } else if (s.results) {
      if (s.results.length === 0) {
        html += emptyState('🔍', '검색 결과가 없어요', '다른 검색어를 넣거나 ISBN을 직접 입력해 보세요.',
          '<button class="btn" data-action="tab" data-id="add">직접 입력으로 기록</button>');
      } else {
        html += '<div class="results-head">' + s.results.length + '권을 찾았어요' +
          (s.via === 'native' ? ' <span class="badge badge-soft">앱 네트워크</span>' : '') + '</div>';
        html += s.results.map(bookResultHtml).join('');
      }
    } else {
      html += '<div class="card tips">' +
        '<p>· 한글 제목은 국립중앙도서관 서지정보를 먼저 확인해요.</p>' +
        '<p>· 인증키가 없으면 구글 북스로 검색합니다. (마이 → 인증키)</p>' +
        '<p>· 쪽수가 없으면 구글 북스 → Open Library 순서로 채워요.</p>' +
        '</div>';
    }
    return html;
  }

  /* ================================================================
   * 기록 추가
   * ================================================================ */
  function newAddForm() {
    return {
      editingId: '',
      bookKey: '',
      title: '',
      author: '',
      publisher: '',
      isbn: '',
      pageCount: 0,
      cover: '',
      category: 'korean',
      date: U.todayKey(),
      amountType: 'all',
      pagesRead: 0,
      minutes: 20,
      memo: '',
      level: '',
      levelAuto: true,
      ar: '',
      photos: [],
      audio: null
    };
  }

  function formFromRecord(record) {
    return {
      editingId: record.id,
      bookKey: '',
      title: record.title || '',
      author: record.author || '',
      publisher: record.publisher || '',
      isbn: record.isbn || '',
      pageCount: U.toNumber(record.pageCount, 0),
      cover: record.cover || '',
      category: record.category || 'korean',
      date: record.date || U.todayKey(),
      amountType: record.amountType === 'part' ? 'part' : 'all',
      pagesRead: U.toNumber(record.pagesRead, 0),
      minutes: U.toNumber(record.minutes, 0),
      memo: record.memo || '',
      level: record.level || '',
      levelAuto: record.levelAuto !== false,
      ar: record.ar || '',
      photos: Array.isArray(record.photos) ? record.photos.slice() : [],
      audio: record.audio || null
    };
  }

  function levelBoxHtml() {
    var form = state.add;
    if (!form) return '';
    var system = LV.system(form.category);
    var recommendation = LV.recommend(form.category, form.title, form.pageCount, form.ar);
    var currentLevel = form.level || '';
    var description = currentLevel ? LV.describe(form.category, currentLevel) : '';

    var options = LV.list(form.category).map(function (item) {
      return '<option value="' + U.escapeAttr(item.code) + '"' +
        (item.code === currentLevel ? ' selected' : '') + '>' +
        U.escapeHtml(item.code) + ' · ' + U.escapeHtml(item.guide) + '</option>';
    }).join('');

    var recommendationHtml;
    if (recommendation) {
      var applied = currentLevel === recommendation.level;
      recommendationHtml = '<div class="recommend ' + (applied ? 'applied' : '') + '">' +
        '<span class="recommend-text">' + U.escapeHtml(LV.formatRecommendation(recommendation)) + '</span>' +
        (applied
          ? '<span class="recommend-done">적용됨</span>'
          : '<button class="btn btn-mini btn-recommend" data-action="apply-level">적용</button>') +
        '</div>';
    } else {
      recommendationHtml = '<div class="recommend muted"><span class="recommend-text">제목이나 쪽수를 입력하면 단계를 추천해 드려요.</span></div>';
    }

    return '<div class="level-box" id="level-box">' +
      '<div class="level-head">' +
      '<span class="level-chip">' + U.escapeHtml(currentLevel || '단계 미정') + '</span>' +
      '<span class="level-desc">' + U.escapeHtml(description || (system === 'jk' ? '잠수네 JK 단계' : '영어 J 단계')) + '</span>' +
      '</div>' +
      recommendationHtml +
      '<label class="field field-compact"><span class="field-label">단계 직접 선택</span>' +
      '<select class="input" data-field="add.level">' +
      '<option value=""' + (currentLevel ? '' : ' selected') + '>선택 안 함</option>' +
      options +
      '</select></label>' +
      '</div>';
  }

  function renderAdd() {
    if (!state.add) state.add = newAddForm();
    var form = state.add;
    var isEditing = !!form.editingId;
    var category = categoryOf(form.category);

    var html = '';
    html += '<div class="screen-head">' +
      '<button class="icon-btn" data-action="' + (isEditing ? 'go-records' : 'go-home') + '" aria-label="뒤로">←</button>' +
      '<h1>' + (isEditing ? '기록 수정' : '기록 추가') + '</h1><span class="head-spacer"></span></div>';

    html += '<div class="card book-pick">' +
      '<div class="book-pick-row">' +
      '<div class="book-pick-cover" style="background:' + U.escapeAttr(category.bg) + '">' +
      (form.cover
        ? '<img src="' + U.escapeAttr(form.cover) + '" alt="" referrerpolicy="no-referrer">'
        : '<span>' + U.escapeHtml(category.emoji) + '</span>') +
      '</div>' +
      '<div class="book-pick-info">' +
      '<div class="book-pick-title">' + U.escapeHtml(form.title || '책을 선택해 주세요') + '</div>' +
      '<div class="book-pick-meta">' + U.escapeHtml([form.author, form.publisher].filter(Boolean).join(' · ') || '제목을 직접 입력할 수 있어요') + '</div>' +
      '</div>' +
      '<button class="btn btn-mini" data-action="go-search">검색</button>' +
      '</div>' +
      '<div class="book-pick-fields">' +
      textField('제목', 'add.title', form.title, '책 제목') +
      '<div class="field-row">' +
      textField('저자', 'add.author', form.author, '저자') +
      textField('쪽수', 'add.pageCount', form.pageCount || '', '예: 60', { inputmode: 'numeric' }) +
      '</div>' +
      '<div class="field-row">' +
      textField('출판사', 'add.publisher', form.publisher, '출판사') +
      textField('ISBN', 'add.isbn', form.isbn, '978...', { inputmode: 'numeric' }) +
      '</div>' +
      '<button class="btn btn-scan btn-block" data-action="scan-add">📷 ISBN 바코드로 채우기</button>' +
      '</div>' +
      '</div>';

    html += '<div class="card">' +
      '<div class="field-label">분류</div>' +
      '<div class="chips">' + categoryChips(form.category) + '</div>' +
      '</div>';

    html += '<div class="card">' +
      '<label class="field"><span class="field-label">읽은 날짜</span>' +
      '<input class="input" type="date" data-field="add.date" value="' + U.escapeAttr(form.date) + '"></label>' +

      '<div class="field-label">읽은 분량</div>' +
      '<div class="chips">' +
      '<button class="chip chip-plain' + (form.amountType === 'all' ? ' active' : '') + '" data-action="amount-all">전체</button>' +
      '<button class="chip chip-plain' + (form.amountType === 'part' ? ' active' : '') + '" data-action="amount-part">일부</button>' +
      '</div>' +
      (form.amountType === 'part'
        ? '<div class="field-row">' +
        '<label class="field"><span class="field-label">읽은 쪽수</span>' +
        '<input class="input" type="number" inputmode="numeric" min="1" data-field="add.pagesRead" value="' +
        U.escapeAttr(form.pagesRead || '') + '" placeholder="예: 20"></label>' +
        '<label class="field"><span class="field-label">전체 쪽수</span>' +
        '<input class="input" type="number" inputmode="numeric" min="0" data-field="add.pageCount" value="' +
        U.escapeAttr(form.pageCount || '') + '" placeholder="예: 60"></label>' +
        '</div>'
        : '') +

      '<div class="field-label">읽은 시간</div>' +
      '<div class="stepper">' +
      '<button class="step-btn" data-action="minutes-minus" aria-label="5분 줄이기">−</button>' +
      '<input class="input step-input" type="number" inputmode="numeric" min="0" step="5" data-field="add.minutes" value="' +
      U.escapeAttr(form.minutes) + '">' +
      '<span class="step-unit">분</span>' +
      '<button class="step-btn" data-action="minutes-plus" aria-label="5분 늘리기">+</button>' +
      '</div>' +
      '</div>';

    html += '<div class="card">' + levelBoxHtml() + '</div>';

    html += '<div class="card">' +
      '<label class="field"><span class="field-label">일기 메모</span>' +
      '<textarea class="input textarea" data-field="add.memo" rows="4" placeholder="오늘 읽은 느낌을 적어 보세요.">' +
      U.escapeHtml(form.memo) + '</textarea></label>' +

      '<div class="attach-row">' +
      '<button class="attach-btn" data-action="pick-photo">📷 사진 추가</button>' +
      '<button class="attach-btn' + (state.recording ? ' recording' : '') + '" data-action="toggle-record">' +
      (state.recording ? '⏹ 녹음 중지' : '🎙 음성 메모') + '</button>' +
      '</div>' +

      (form.photos && form.photos.length
        ? '<div class="photo-grid">' + form.photos.map(function (photo, index) {
          return '<div class="photo-item">' +
            '<img src="' + U.escapeAttr(photo) + '" alt="첨부 사진">' +
            '<button class="photo-remove" data-action="remove-photo" data-id="' + index + '" aria-label="사진 삭제">✕</button>' +
            '</div>';
        }).join('') + '</div>'
        : '') +

      (form.audio && form.audio.dataUrl
        ? '<div class="audio-item">' +
        '<audio controls src="' + U.escapeAttr(form.audio.dataUrl) + '"></audio>' +
        '<button class="photo-remove" data-action="remove-audio" aria-label="음성 삭제">✕</button>' +
        '</div>'
        : '') +
      '</div>';

    html += '<div class="save-bar">' +
      (isEditing ? '<button class="btn" data-action="cancel-edit">취소</button>' : '') +
      '<button class="btn btn-primary btn-block" data-action="save-record">' +
      (isEditing ? '수정 저장' : '저장하기') + '</button>' +
      '</div>';

    return html;
  }

  /* ================================================================
   * 통계
   * ================================================================ */
  function deltaHtml(delta, unit, digits) {
    var value = digits === undefined ? Math.round(delta.value) : delta.value;
    var text;
    if (delta.value === 0) {
      text = '지난 기간과 같음';
      return '<span class="delta same">– ' + text + '</span>';
    }
    var sign = delta.value > 0 ? '+' : '';
    text = sign + (digits === undefined ? U.formatNumber(value) : value.toFixed(digits)) + unit;
    var pct = '';
    if (delta.pct !== null && isFinite(delta.pct)) {
      pct = ' (' + (delta.pct > 0 ? '+' : '') + delta.pct.toFixed(0) + '%)';
    }
    return '<span class="delta ' + (delta.value > 0 ? 'up' : 'down') + '">' +
      (delta.value > 0 ? '▲ ' : '▼ ') + U.escapeHtml(text) + U.escapeHtml(pct) + '</span>';
  }

  function svgBarChart(series, valueKey) {
    if (!series || !series.length) return '';
    var W = 320;
    var H = 150;
    var padTop = 10;
    var padBottom = 26;
    var values = series.map(function (item) { return U.toNumber(item[valueKey]); });
    var max = Math.max.apply(null, values.concat([1]));
    var n = series.length;
    var gap = n > 20 ? 1.5 : 3;
    var barW = Math.max(2.5, (W - gap * (n - 1)) / n);
    var chartH = H - padTop - padBottom;
    var bars = '';
    var labels = '';

    series.forEach(function (item, index) {
      var value = U.toNumber(item[valueKey]);
      var height = value > 0 ? Math.max(3, Math.round((value / max) * chartH)) : 2;
      var x = index * (barW + gap);
      var y = padTop + chartH - height;
      var fill = value > 0 ? '#5b9a3d' : '#e6e6d8';
      bars += '<rect x="' + x.toFixed(2) + '" y="' + y.toFixed(2) + '" width="' + barW.toFixed(2) +
        '" height="' + height + '" rx="' + Math.min(4, barW / 2).toFixed(2) + '" fill="' + fill + '"></rect>';

      var showLabel = false;
      if (n <= 8) showLabel = true;
      else if (n <= 12) showLabel = index % 2 === 0;
      else showLabel = index === 0 || index === n - 1 || (index + 1) % 5 === 0;
      if (showLabel) {
        labels += '<text x="' + (x + barW / 2).toFixed(2) + '" y="' + (H - 8) +
          '" font-size="9" text-anchor="middle" fill="#8a9585">' + U.escapeHtml(item.label) + '</text>';
      }
    });

    return '<svg class="bar-chart" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="일별 막대 그래프">' +
      '<line x1="0" y1="' + (padTop + chartH) + '" x2="' + W + '" y2="' + (padTop + chartH) +
      '" stroke="#eaeadf" stroke-width="1"></line>' +
      bars + labels + '</svg>';
  }

  function monthlySeries(range, records) {
    var year = range.start.getFullYear();
    var series = [];
    var m;
    for (m = 0; m < 12; m++) {
      series.push({ key: year + '-' + U.pad2(m + 1), label: (m + 1) + '월', minutes: 0, pages: 0, count: 0 });
    }
    (records || []).forEach(function (record) {
      if (!record.date || record.date.slice(0, 4) !== String(year)) return;
      var index = U.toNumber(record.date.slice(5, 7), 1) - 1;
      if (index < 0 || index > 11) return;
      series[index].minutes += U.toNumber(record.minutes);
      series[index].pages += ST.recordPages(record);
      series[index].count += 1;
    });
    return series;
  }

  function makeAvgDelta(currentAvg, previousAvg) {
    var value = currentAvg - previousAvg;
    var pct = previousAvg > 0 ? (value / previousAvg) * 100 : null;
    return { value: value, pct: pct };
  }

  function renderStats() {
    var records = S.listRecords();
    var range = ST.periodRange(state.stats.mode, state.stats.anchor);
    var computed = ST.computeStats(records, range);
    var current = computed.current;
    var series;
    if (state.stats.mode === 'year') {
      series = monthlySeries(range, ST.recordsInRange(records, range.startKey, range.endKey));
    } else {
      series = ST.dailySeries(range, current.daily);
    }
    var valueKey = state.stats.mode === 'year' ? 'pages' : 'minutes';

    function tabButton(mode, label) {
      return '<button class="seg-btn' + (state.stats.mode === mode ? ' active' : '') +
        '" data-action="stats-mode" data-id="' + mode + '">' + label + '</button>';
    }

    var html = '<div class="screen-head">' +
      '<button class="icon-btn" data-action="go-home" aria-label="뒤로">←</button>' +
      '<h1>통계</h1><span class="head-spacer"></span></div>';

    html += '<div class="segmented">' + tabButton('week', '주간') + tabButton('month', '월간') + tabButton('year', '연간') + '</div>';

    html += '<div class="period-head">' +
      '<button class="icon-btn" data-action="stats-prev" aria-label="이전 기간">‹</button>' +
      '<div class="period-label">' + U.escapeHtml(range.label) +
      (range.isCurrent ? '<span class="badge badge-soft">진행 중</span>' : '') + '</div>' +
      '<button class="icon-btn" data-action="stats-next" aria-label="다음 기간">›</button>' +
      '</div>';

    var avgMinutesDelta = makeAvgDelta(current.avgMinutesPerDay, computed.previous.avgMinutesPerDay);
    var avgPagesDelta = makeAvgDelta(current.avgPagesPerDay, computed.previous.avgPagesPerDay);

    html += '<div class="stat-grid">' +
      '<div class="stat-card"><span class="stat-label">총 권수</span>' +
      '<span class="stat-value">' + U.formatNumber(current.count) + '<em>권</em></span>' +
      deltaHtml(computed.delta.count, '권') + '</div>' +
      '<div class="stat-card"><span class="stat-label">일평균 독서 시간</span>' +
      '<span class="stat-value">' + Math.round(current.avgMinutesPerDay) + '<em>분</em></span>' +
      deltaHtml(avgMinutesDelta, '분') + '</div>' +
      '<div class="stat-card"><span class="stat-label">일평균 독서량</span>' +
      '<span class="stat-value">' + Math.round(current.avgPagesPerDay) + '<em>쪽</em></span>' +
      deltaHtml(avgPagesDelta, '쪽') + '</div>' +
      '<div class="stat-card"><span class="stat-label">총 독서 시간</span>' +
      '<span class="stat-value">' + Math.round(current.totalMinutes) + '<em>분</em></span>' +
      deltaHtml(computed.delta.minutes, '분') + '</div>' +
      '</div>';

    html += '<div class="card">' + sectionHead('일별 ' + (valueKey === 'minutes' ? '독서 시간(분)' : '독서량(쪽)')) +
      svgBarChart(series, valueKey) + '</div>';

    var categories = S.categories();
    var catRows = categories.map(function (category) {
      var count = current.categories[category.id] || 0;
      var pct = current.count > 0 ? Math.round((count / current.count) * 100) : 0;
      return '<div class="cat-bar-row">' +
        '<span class="cat-bar-name">' + U.escapeHtml(category.emoji + ' ' + category.name) + '</span>' +
        '<span class="cat-bar-track"><span class="cat-bar-fill" style="width:' + pct +
        '%;background:' + U.escapeAttr(category.color) + '"></span></span>' +
        '<span class="cat-bar-count">' + count + '권</span>' +
        '</div>';
    }).join('');

    html += '<div class="card">' + sectionHead('분류별 권수') + catRows + '</div>';

    html += '<div class="card compare-card">' + sectionHead('지난 기간과 비교') +
      '<div class="compare-row"><span>권수</span>' + deltaHtml(computed.delta.count, '권') + '</div>' +
      '<div class="compare-row"><span>독서 시간</span>' + deltaHtml(computed.delta.minutes, '분') + '</div>' +
      '<div class="compare-row"><span>독서량</span>' + deltaHtml(computed.delta.pages, '쪽') + '</div>' +
      '<p class="note">이전 기간: ' + U.escapeHtml(range.prevStartKey) + ' ~ ' + U.escapeHtml(range.prevEndKey) + '</p>' +
      '</div>';

    return html;
  }

  /* ================================================================
   * 달력
   * ================================================================ */
  function renderCalendar() {
    var anchor = state.calendar.anchor;
    var year = anchor.getFullYear();
    var month = anchor.getMonth();
    var records = S.listRecords();
    var byDate = {};
    records.forEach(function (record) {
      if (!byDate[record.date]) byDate[record.date] = [];
      byDate[record.date].push(record);
    });

    var firstDay = new Date(year, month, 1).getDay();
    var total = U.daysInMonth(year, month);
    var cells = '';
    var i;
    for (i = 0; i < firstDay; i++) {
      cells += '<span class="cal-cell empty"></span>';
    }
    for (i = 1; i <= total; i++) {
      var dateKey = year + '-' + U.pad2(month + 1) + '-' + U.pad2(i);
      var dayRecords = byDate[dateKey] || [];
      var isToday = dateKey === U.todayKey();
      var isSelected = dateKey === state.calendar.selected;
      cells += '<button class="cal-cell day' + (dayRecords.length ? ' has-record' : '') +
        (isToday ? ' today' : '') + (isSelected ? ' selected' : '') +
        '" data-action="cal-day" data-id="' + dateKey + '">' +
        '<span class="cal-num">' + i + '</span>' +
        (dayRecords.length ? '<span class="cal-dot"></span>' : '') +
        '</button>';
    }

    var selectedRecords = byDate[state.calendar.selected] || [];
    var selectedHtml = selectedRecords.length
      ? selectedRecords.map(recordItemHtml).join('')
      : '<p class="note">이 날은 기록이 없어요.</p>';

    return '<div class="screen-head">' +
      '<button class="icon-btn" data-action="go-home" aria-label="뒤로">←</button>' +
      '<h1>달력</h1><span class="head-spacer"></span></div>' +

      '<div class="period-head">' +
      '<button class="icon-btn" data-action="cal-prev" aria-label="이전 달">‹</button>' +
      '<div class="period-label">' + year + '년 ' + (month + 1) + '월</div>' +
      '<button class="icon-btn" data-action="cal-next" aria-label="다음 달">›</button>' +
      '</div>' +

      '<div class="card calendar">' +
      '<div class="cal-week">' + U.WEEKDAYS.map(function (name) {
        return '<span class="cal-week-name">' + name + '</span>';
      }).join('') + '</div>' +
      '<div class="cal-grid">' + cells + '</div>' +
      '</div>' +

      '<div class="card">' +
      sectionHead(U.formatKoreanDate(state.calendar.selected),
        '<button class="link-btn" data-action="add-on-date" data-id="' + U.escapeAttr(state.calendar.selected) + '">+ 기록</button>') +
      '<div class="record-list">' + selectedHtml + '</div>' +
      '</div>';
  }

  /* ================================================================
   * 기록 전체
   * ================================================================ */
  function renderRecords() {
    var records = S.listRecords();
    if (state.recordsFilter !== 'all') {
      records = records.filter(function (r) { return r.category === state.recordsFilter; });
    }

    var groups = [];
    var currentDate = '';
    records.forEach(function (record) {
      if (record.date !== currentDate) {
        currentDate = record.date;
        groups.push({ date: record.date, items: [] });
      }
      groups[groups.length - 1].items.push(record);
    });

    var chips = '<div class="chips chips-scroll">' +
      '<button class="chip chip-plain' + (state.recordsFilter === 'all' ? ' active' : '') +
      '" data-action="records-filter" data-id="all">전체</button>' +
      S.categories().map(function (category) {
        return '<button class="chip chip-plain' + (state.recordsFilter === category.id ? ' active' : '') +
          '" data-action="records-filter" data-id="' + U.escapeAttr(category.id) + '">' +
          U.escapeHtml(category.emoji + ' ' + category.name) + '</button>';
      }).join('') + '</div>';

    var body = groups.length
      ? groups.map(function (group) {
        var totalMinutes = group.items.reduce(function (sum, r) { return sum + U.toNumber(r.minutes); }, 0);
        return '<div class="date-group">' +
          '<div class="date-head"><span>' + U.escapeHtml(U.formatKoreanDate(group.date)) + '</span>' +
          '<span class="date-sum">' + group.items.length + '권 · ' + U.escapeHtml(U.formatMinutes(totalMinutes)) + '</span></div>' +
          group.items.map(recordItemHtml).join('') +
          '</div>';
      }).join('')
      : emptyState('📚', '기록이 없어요', '책을 읽고 기록을 남겨 보세요.', '<button class="btn btn-primary" data-action="tab" data-id="add">기록 추가하기</button>');

    return '<div class="screen-head">' +
      '<button class="icon-btn" data-action="go-home" aria-label="뒤로">←</button>' +
      '<h1>기록 전체</h1><span class="head-spacer"></span>' +
      '<button class="icon-btn" data-action="go-calendar" aria-label="달력">📅</button>' +
      '</div>' +
      chips +
      '<div class="records-body">' + body + '</div>';
  }

  /* ================================================================
   * 일기 · 메모
   * ================================================================ */
  function renderMemos() {
    var memos = S.listMemos();
    var cards = memos.map(function (memo) {
      return '<div class="memo-card">' +
        '<div class="memo-head">' +
        '<span class="memo-date">' + U.escapeHtml(U.formatKoreanDate(memo.date)) + '</span>' +
        '<span class="memo-actions">' +
        '<button class="icon-btn small" data-action="edit-memo" data-id="' + U.escapeAttr(memo.id) + '" aria-label="수정">✏️</button>' +
        '<button class="icon-btn small" data-action="delete-memo" data-id="' + U.escapeAttr(memo.id) + '" aria-label="삭제">🗑</button>' +
        '</span></div>' +
        '<p class="memo-text">' + U.escapeHtml(memo.text).replace(/\n/g, '<br>') + '</p>' +
        '</div>';
    }).join('');

    return '<div class="screen-head">' +
      '<button class="icon-btn" data-action="go-home" aria-label="뒤로">←</button>' +
      '<h1>일기·메모</h1><span class="head-spacer"></span>' +
      '<button class="link-btn" data-action="new-memo">+ 쓰기</button>' +
      '</div>' +
      (memos.length ? '<div class="memo-list">' + cards + '</div>'
        : emptyState('📝', '아직 메모가 없어요', '오늘의 독서 일기를 남겨 보세요.',
          '<button class="btn btn-primary" data-action="new-memo">메모 쓰기</button>'));
  }

  /* ================================================================
   * 마이
   * ================================================================ */
  function renderMy() {
    var profiles = S.loadProfiles();
    var current = S.currentProfile();
    var settings = S.getSettings();
    var usage = S.storageUsageBytes();
    var categories = S.categories();
    var customCategories = categories.filter(function (c) { return !c.fixed; });

    var profileChips = profiles.map(function (profile) {
      return '<button class="chip chip-plain' + (profile.id === current.id ? ' active' : '') +
        '" data-action="switch-profile" data-id="' + U.escapeAttr(profile.id) + '">' +
        U.escapeHtml(profile.name) + '</button>';
    }).join('');

    var guideRows = LV.list('korean').map(function (item) {
      return '<div class="guide-row"><span class="guide-level">' + U.escapeHtml(item.code) +
        '</span><span class="guide-desc">' + U.escapeHtml(item.guide) + '</span></div>';
    }).join('');

    var guideRowsEn = LV.list('english').map(function (item) {
      return '<div class="guide-row"><span class="guide-level">' + U.escapeHtml(item.code) +
        '</span><span class="guide-desc">' + U.escapeHtml(item.guide) + '</span></div>';
    }).join('');

    var certStatus = settings.certKey ? (settings.certVerifiedAt ? '✅ 연결 확인됨 (' + settings.certVerifiedAt + ')' : '• 저장됨 (연결 확인 전)') : '• 등록되지 않음';

    return '<div class="screen-head">' +
      '<button class="icon-btn" data-action="go-home" aria-label="뒤로">←</button>' +
      '<h1>마이</h1><span class="head-spacer"></span></div>' +

      '<div class="card profile-card">' +
      '<div class="profile-row">' +
      '<div class="profile-avatar">' + slothSvg('sloth avatar') + '</div>' +
      '<div class="profile-info">' +
      '<div class="profile-name">' + U.escapeHtml(current.name) + '</div>' +
      '<div class="profile-sub">프로필별로 기록이 따로 저장돼요</div>' +
      '</div>' +
      '<button class="btn btn-mini" data-action="rename-profile">이름 변경</button>' +
      '</div>' +
      '<div class="chips">' + profileChips + '</div>' +
      '<div class="row-actions">' +
      '<button class="btn" data-action="add-profile">+ 프로필 추가</button>' +
      '</div>' +
      '</div>' +

      '<div class="card">' +
      sectionHead('국립중앙도서관 인증키',
        '<a class="link-btn" href="https://www.nl.go.kr/seoji/" target="_blank" rel="noopener">발급 안내</a>') +
      '<p class="note">' + U.escapeHtml(certStatus) + '</p>' +
      '<label class="field"><span class="field-label">cert_key</span>' +
      '<input class="input" type="text" data-field="settings.certKey" value="' +
      U.escapeAttr(settings.certKey) + '" placeholder="인증키를 붙여넣으세요" autocomplete="off" spellcheck="false"></label>' +
      '<div class="row-actions">' +
      '<button class="btn btn-primary" data-action="save-cert">저장</button>' +
      '<button class="btn" data-action="test-cert">연결 확인</button>' +
      '<button class="btn btn-ghost" data-action="delete-cert">삭제</button>' +
      '</div>' +
      '<p class="note">인증키는 이 기기의 브라우저 저장소에만 보관돼요.</p>' +
      '</div>' +

      '<div class="card">' + sectionHead('데이터 백업') +
      '<div class="row-actions">' +
      '<button class="btn btn-primary" data-action="export-json">JSON 내보내기</button>' +
      '<button class="btn" data-action="import-json">JSON 가져오기</button>' +
      '</div>' +
      '<div class="row-actions">' +
      '<button class="btn" data-action="import-csv">CSV 가져오기</button>' +
      '<button class="btn btn-ghost" data-action="show-csv-help">CSV 형식</button>' +
      '</div>' +
      '<p class="note">저장 공간 사용량: ' + U.escapeHtml((usage / 1024).toFixed(1)) + ' KB</p>' +
      '</div>' +

      '<div class="card">' + sectionHead('분류 추가') +
      '<div class="field-row">' +
      '<label class="field"><span class="field-label">새 분류 이름</span>' +
      '<input class="input" type="text" data-field="my.newCategory" value="" placeholder="예: 독서 토론"></label>' +
      '<button class="btn btn-primary" data-action="add-category">추가</button>' +
      '</div>' +
      (customCategories.length
        ? '<div class="chips">' + customCategories.map(function (category) {
          return '<span class="chip chip-plain static">' + U.escapeHtml('📚 ' + category.name) +
            '<button class="chip-x" data-action="remove-category" data-id="' + U.escapeAttr(category.id) + '" aria-label="삭제">✕</button></span>';
        }).join('') + '</div>'
        : '<p class="note">기본 4개 분류 외에 원하는 분류를 추가할 수 있어요.</p>') +
      '</div>' +

      '<div class="card">' + sectionHead('단계 분류 기준 (한글책 · 잠수네 JK)') +
      guideRows +
      '<p class="note">제목 키워드 → 쪽수 구간(' + LV.PAGE_THRESHOLDS.join('·') + '쪽) 순서로 판단하고, 제목만 있으면 JK3, 둘 다 없으면 추천하지 않아요.</p>' +
      '</div>' +

      '<div class="card">' + sectionHead('단계 분류 기준 (영어책 · J 단계)') +
      guideRowsEn +
      '<p class="note">제목 키워드 → AR 지수 구간 → 쪽수 순서로 판단해요.</p>' +
      '</div>' +

      '<div class="card about-card">' +
      '<p>독서 기록장 v1.0.0</p>' +
      '<p class="note">기록은 이 기기에만 저장돼요. 가끔 JSON으로 백업해 두세요.</p>' +
      '</div>';
  }

  /* ================================================================
   * 모달
   * ================================================================ */
  function openModal(innerHtml, options) {
    var root = $('modal-root');
    if (!root) return;
    var opts = options || {};
    root.innerHTML = '<div class="modal-backdrop"' + (opts.dismissible === false ? '' : ' data-action="modal-backdrop"') + '>' +
      '<div class="modal-sheet">' + innerHtml + '</div></div>';
    root.hidden = false;
    state.modal = true;

    var focusField = root.querySelector('[data-autofocus]');
    if (focusField) {
      try { focusField.focus(); } catch (e) { /* noop */ }
    }
  }

  function closeModal() {
    var root = $('modal-root');
    if (!root) return;
    root.hidden = true;
    root.innerHTML = '';
    state.modal = false;
    if (state.confirmResolver) {
      var resolver = state.confirmResolver;
      state.confirmResolver = null;
      resolver(false);
    }
  }

  function confirmDialog(message, okLabel) {
    return new Promise(function (resolve) {
      state.confirmResolver = resolve;
      openModal('<h3 class="modal-title">확인</h3>' +
        '<p class="modal-text">' + U.escapeHtml(message) + '</p>' +
        '<div class="modal-actions">' +
        '<button class="btn" data-action="modal-cancel">취소</button>' +
        '<button class="btn btn-danger" data-action="modal-ok">' + U.escapeHtml(okLabel || '확인') + '</button>' +
        '</div>');
    });
  }

  function promptDialog(title, value, placeholder) {
    return new Promise(function (resolve) {
      state.confirmResolver = resolve;
      openModal('<h3 class="modal-title">' + U.escapeHtml(title) + '</h3>' +
        '<label class="field"><input class="input" type="text" id="prompt-input" data-autofocus value="' +
        U.escapeAttr(value || '') + '" placeholder="' + U.escapeAttr(placeholder || '') + '"></label>' +
        '<div class="modal-actions">' +
        '<button class="btn" data-action="modal-cancel">취소</button>' +
        '<button class="btn btn-primary" data-action="modal-ok">저장</button>' +
        '</div>');
      var input = $('prompt-input');
      if (input) {
        input.addEventListener('keydown', function (event) {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          var resolver = state.confirmResolver;
          state.confirmResolver = null;
          var root = $('modal-root');
          if (root) { root.hidden = true; root.innerHTML = ''; }
          state.modal = false;
          if (resolver) resolver(input.value);
        });
      }
    });
  }

  function openRecordDetail(id) {
    var record = S.getRecord(id);
    if (!record) {
      toast('기록을 찾을 수 없어요.');
      return;
    }
    var category = categoryOf(record.category);
    var photos = (record.photos || []).map(function (photo) {
      return '<img class="detail-photo" src="' + U.escapeAttr(photo) + '" alt="첨부 사진">';
    }).join('');
    var audio = record.audio && record.audio.dataUrl
      ? '<audio class="detail-audio" controls src="' + U.escapeAttr(record.audio.dataUrl) + '"></audio>'
      : '';

    openModal('<div class="detail-head">' +
      '<span class="detail-cat" style="background:' + U.escapeAttr(category.bg) + ';color:' + U.escapeAttr(category.color) + '">' +
      U.escapeHtml(category.emoji + ' ' + category.name) + '</span>' +
      '<span class="detail-date">' + U.escapeHtml(U.formatKoreanDate(record.date)) + '</span>' +
      '</div>' +
      '<h3 class="modal-title">' + U.escapeHtml(record.title || '제목 없음') + '</h3>' +
      '<p class="modal-text">' + U.escapeHtml([record.author, record.publisher].filter(Boolean).join(' · ')) + '</p>' +
      '<div class="detail-grid">' +
      '<div><span>읽은 시간</span><strong>' + U.escapeHtml(U.formatMinutes(record.minutes)) + '</strong></div>' +
      '<div><span>분량</span><strong>' +
      (record.amountType === 'part'
        ? U.formatNumber(record.pagesRead) + '쪽 / ' + U.formatNumber(record.pageCount) + '쪽'
        : '전체' + (U.toNumber(record.pageCount) > 0 ? ' (' + U.formatNumber(record.pageCount) + '쪽)' : '')) +
      '</strong></div>' +
      '<div><span>단계</span><strong>' + U.escapeHtml(record.level || '-') + '</strong></div>' +
      '<div><span>ISBN</span><strong>' + U.escapeHtml(record.isbn || '-') + '</strong></div>' +
      '</div>' +
      (record.memo ? '<p class="detail-memo">' + U.escapeHtml(record.memo).replace(/\n/g, '<br>') + '</p>' : '') +
      photos + audio +
      '<div class="modal-actions">' +
      '<button class="btn" data-action="edit-record" data-id="' + U.escapeAttr(record.id) + '">수정</button>' +
      '<button class="btn btn-danger" data-action="delete-record" data-id="' + U.escapeAttr(record.id) + '">삭제</button>' +
      '<button class="btn btn-primary" data-action="modal-close">닫기</button>' +
      '</div>');
  }

  function openMemoEditor(memo) {
    var editing = memo || { id: '', date: U.todayKey(), text: '' };
    openModal('<h3 class="modal-title">' + (memo ? '메모 수정' : '메모 쓰기') + '</h3>' +
      '<label class="field"><span class="field-label">날짜</span>' +
      '<input class="input" type="date" id="memo-date" value="' + U.escapeAttr(editing.date) + '"></label>' +
      '<label class="field"><span class="field-label">내용</span>' +
      '<textarea class="input textarea" id="memo-text" rows="6" data-autofocus placeholder="오늘 읽은 책과 느낌을 남겨 보세요.">' +
      U.escapeHtml(editing.text) + '</textarea></label>' +
      '<div class="modal-actions">' +
      '<button class="btn" data-action="modal-cancel">취소</button>' +
      '<button class="btn btn-primary" data-action="save-memo" data-id="' + U.escapeAttr(editing.id || '') + '">저장</button>' +
      '</div>');
  }

  /* ================================================================
   * 렌더 / 라우팅
   * ================================================================ */
  function render() {
    var screen = $('screen');
    if (!screen) return;
    var html = '';
    switch (state.route) {
      case 'search': html = renderSearch(); break;
      case 'add': html = renderAdd(); break;
      case 'stats': html = renderStats(); break;
      case 'calendar': html = renderCalendar(); break;
      case 'records': html = renderRecords(); break;
      case 'memos': html = renderMemos(); break;
      case 'my': html = renderMy(); break;
      case 'home':
      default: html = renderHome(); break;
    }
    screen.innerHTML = html;
    updateTabs();
    try { window.scrollTo(0, 0); } catch (e) { /* noop */ }
  }

  function updateTabs() {
    var activeTab = tabOf(state.route);
    var buttons = document.querySelectorAll('[data-tab]');
    for (var i = 0; i < buttons.length; i++) {
      var isActive = buttons[i].getAttribute('data-tab') === activeTab;
      buttons[i].classList.toggle('active', isActive);
    }
  }

  function go(route, params) {
    if (!ROUTES[route]) route = 'home';
    state.route = route;
    state.params = params || {};
    render();
  }

  /* ================================================================
   * 액션 처리
   * ================================================================ */
  function handleAction(action, id, target, event) {
    switch (action) {
      /* ---- 탭 / 이동 ---- */
      case 'tab':
        if (id === 'add') {
          if (!state.add || state.add.editingId) state.add = newAddForm();
          go('add');
        } else if (id === 'records') {
          go('records');
        } else if (id === 'stats') {
          go('stats');
        } else if (id === 'my') {
          go('my');
        } else {
          go('home');
        }
        break;
      case 'go-home':
        go('home');
        break;
      case 'go-records':
        state.recordsFilter = 'all';
        go('records');
        break;
      case 'go-calendar':
        go('calendar');
        break;
      case 'go-memos':
        go('memos');
        break;
      case 'go-search':
        go('search');
        break;
      case 'cat-records':
        state.recordsFilter = id || 'all';
        go('records');
        break;
      case 'records-filter':
        state.recordsFilter = id || 'all';
        render();
        break;

      /* ---- 검색 ---- */
      case 'search-filter':
        state.search.filter = id || 'all';
        if (state.search.results) {
          doSearch();
        } else {
          render();
        }
        break;
      case 'do-search':
        doSearch();
        break;
      case 'open-scan':
        scanForSearch();
        break;
      case 'use-book':
        useBookFromSearch(id);
        break;
      case 'search-by-title':
        searchByTitle(id);
        break;

      /* ---- 기록 추가 ---- */
      case 'pick-category':
        selectCategory(id);
        break;
      case 'amount-all':
        if (state.add) { state.add.amountType = 'all'; render(); }
        break;
      case 'amount-part':
        if (state.add) {
          state.add.amountType = 'part';
          if (!state.add.pagesRead) state.add.pagesRead = state.add.pageCount || 0;
          render();
        }
        break;
      case 'minutes-plus':
        if (state.add) { state.add.minutes = U.toNumber(state.add.minutes) + 5; refreshMinutesInput(); }
        break;
      case 'minutes-minus':
        if (state.add) { state.add.minutes = Math.max(0, U.toNumber(state.add.minutes) - 5); refreshMinutesInput(); }
        break;
      case 'apply-level':
        applyRecommendation();
        break;
      case 'scan-add':
        scanForAdd();
        break;
      case 'pick-photo':
        var photoInput = $('photo-input');
        if (photoInput) photoInput.click();
        break;
      case 'remove-photo':
        if (state.add) {
          state.add.photos.splice(U.toNumber(id, 0), 1);
          render();
        }
        break;
      case 'remove-audio':
        if (state.add) { state.add.audio = null; render(); }
        break;
      case 'toggle-record':
        if (state.recording) stopRecording(); else startRecording();
        break;
      case 'save-record':
        saveRecord();
        break;
      case 'cancel-edit':
        state.add = newAddForm();
        go('records');
        break;

      /* ---- 기록 상세 ---- */
      case 'open-record':
        openRecordDetail(id);
        break;
      case 'edit-record':
        var record = S.getRecord(id);
        if (record) {
          state.add = formFromRecord(record);
          closeModal();
          go('add');
        }
        break;
      case 'delete-record':
        deleteRecordFlow(id);
        break;

      /* ---- 통계 ---- */
      case 'stats-mode':
        state.stats.mode = id || 'week';
        state.stats.anchor = new Date();
        render();
        break;
      case 'stats-prev':
        state.stats.anchor = ST.shiftAnchor(state.stats.mode, state.stats.anchor, -1);
        render();
        break;
      case 'stats-next':
        state.stats.anchor = ST.shiftAnchor(state.stats.mode, state.stats.anchor, 1);
        render();
        break;

      /* ---- 달력 ---- */
      case 'cal-prev':
        state.calendar.anchor = new Date(state.calendar.anchor.getFullYear(), state.calendar.anchor.getMonth() - 1, 1);
        render();
        break;
      case 'cal-next':
        state.calendar.anchor = new Date(state.calendar.anchor.getFullYear(), state.calendar.anchor.getMonth() + 1, 1);
        render();
        break;
      case 'cal-day':
        state.calendar.selected = id;
        render();
        break;
      case 'add-on-date':
        state.add = newAddForm();
        state.add.date = id;
        go('add');
        break;

      /* ---- 메모 ---- */
      case 'new-memo':
        openMemoEditor(null);
        break;
      case 'edit-memo':
        var memoId = id;
        var found = S.listMemos().filter(function (m) { return m.id === memoId; })[0];
        if (found) openMemoEditor(found);
        break;
      case 'save-memo':
        saveMemo(id);
        break;
      case 'delete-memo':
        deleteMemoFlow(id);
        break;

      /* ---- 마이 ---- */
      case 'switch-profile':
        switchProfile(id);
        break;
      case 'add-profile':
        addProfileFlow();
        break;
      case 'rename-profile':
        renameProfileFlow();
        break;
      case 'save-cert':
        saveCertKey();
        break;
      case 'test-cert':
        testCertKey();
        break;
      case 'delete-cert':
        deleteCertKey();
        break;
      case 'export-json':
        exportBackup();
        break;
      case 'import-json':
        var jsonInput = $('json-input');
        if (jsonInput) jsonInput.click();
        break;
      case 'import-csv':
        var csvInput = $('csv-input');
        if (csvInput) csvInput.click();
        break;
      case 'show-csv-help':
        showCsvHelp();
        break;
      case 'add-category':
        addCategoryFlow();
        break;
      case 'remove-category':
        removeCategoryFlow(id);
        break;

      /* ---- 모달 ---- */
      case 'modal-close':
      case 'modal-cancel':
        closeModal();
        break;
      case 'modal-backdrop':
        if (event && event.target === target) closeModal();
        break;
      case 'modal-ok':
        if (state.confirmResolver) {
          var resolver = state.confirmResolver;
          state.confirmResolver = null;
          var input = $('prompt-input');
          var value = input ? input.value : true;
          var root = $('modal-root');
          if (root) { root.hidden = true; root.innerHTML = ''; }
          state.modal = false;
          resolver(value);
        }
        break;

      default:
        break;
    }
  }

  /* ================================================================
   * 동작 구현
   * ================================================================ */
  function doSearch() {
    var s = state.search;
    if (!s.title.trim() && !s.author.trim() && !s.isbn.trim()) {
      toast('제목·저자·ISBN 중 하나를 입력해 주세요.');
      return;
    }
    s.loading = true;
    s.notes = [];
    s.isbnNote = '';
    render();

    Books.search({ title: s.title, author: s.author, isbn: s.isbn, filter: s.filter })
      .then(function (result) {
        s.loading = false;
        s.results = result.results || [];
        s.notes = result.notes || [];
        s.isbnNote = result.isbnNote || '';
        s.via = result.via || '';
        render();
        if (!s.results.length) toast('검색 결과가 없어요.');
      })
      .catch(function (error) {
        s.loading = false;
        s.results = [];
        s.notes = ['검색에 실패했어요: ' + (error && error.message ? error.message : '알 수 없는 오류')];
        render();
      });
  }

  function useBookFromSearch(index) {
    var book = state.search.results ? state.search.results[U.toNumber(index, 0)] : null;
    if (!book) return;
    if (!state.add || state.add.editingId) state.add = newAddForm();
    state.add.title = book.title || state.add.title;
    state.add.author = state.add.author || book.author || '';
    state.add.publisher = state.add.publisher || book.publisher || '';
    state.add.isbn = state.add.isbn || book.isbn || '';
    state.add.pageCount = state.add.pageCount || U.toNumber(book.pageCount, 0);
    state.add.cover = book.cover || state.add.cover;
    state.add.category = guessCategory(book, state.add.category);
    state.add.level = '';
    state.add.levelAuto = true;
    S.rememberBook(book);
    go('add');
    toast('책 정보를 채웠어요.');
  }

  function searchByTitle(index) {
    var book = state.search.results ? state.search.results[U.toNumber(index, 0)] : null;
    if (!book) return;
    state.search.title = book.title || '';
    state.search.author = '';
    state.search.isbn = '';
    doSearch();
  }

  function guessCategory(book, fallback) {
    if (!book) return fallback || 'korean';
    if (book.language === 'ko') return 'korean';
    if (Books.isLikelyEnglish(book)) return 'english';
    return fallback || 'korean';
  }

  function scanForSearch() {
    RL.scan.open({
      onResult: function (isbnValue) {
        state.search.isbn = isbnValue;
        state.search.title = '';
        state.search.author = '';
        toast('ISBN ' + isbnValue + ' 인식 완료');
        doSearch();
      }
    });
  }

  function scanForAdd() {
    if (!state.add) state.add = newAddForm();
    RL.scan.open({
      onResult: function (isbnValue) {
        if (!state.add) state.add = newAddForm();
        state.add.isbn = isbnValue;
        render();
        toast('ISBN ' + isbnValue + ' 인식 완료 · 책 정보를 찾는 중…');
        Books.byIsbn(isbnValue).then(function (result) {
          if (!state.add) return;
          var book = result.book;
          if (!book) return;
          state.add.title = state.add.title || book.title || '';
          state.add.author = state.add.author || book.author || '';
          state.add.publisher = state.add.publisher || book.publisher || '';
          state.add.pageCount = state.add.pageCount || U.toNumber(book.pageCount, 0);
          state.add.cover = book.cover || state.add.cover;
          if (!state.add.title) {
            state.add.category = guessCategory(book, state.add.category);
          }
          if (!state.add.level || state.add.levelAuto) {
            var rec = LV.recommend(state.add.category, state.add.title, state.add.pageCount, state.add.ar);
            if (rec) state.add.level = rec.level;
          }
          if (book.title) S.rememberBook(book);
          render();
          toast(book.title ? ('「' + U.truncate(book.title, 24) + '」 정보를 채웠어요') : '책 정보를 찾지 못했어요. 직접 입력해 주세요.');
        }).catch(function () {
          toast('책 정보를 찾지 못했어요. 직접 입력해 주세요.');
        });
      }
    });
  }

  function selectCategory(categoryId) {
    if (!state.add) return;
    var changed = state.add.category !== categoryId;
    state.add.category = categoryId || 'korean';
    if (changed) {
      state.add.level = '';
      state.add.levelAuto = true;
      var rec = LV.recommend(state.add.category, state.add.title, state.add.pageCount, state.add.ar);
      if (rec) state.add.level = rec.level;
    }
    render();
  }

  function refreshMinutesInput() {
    var input = document.querySelector('[data-field="add.minutes"]');
    if (input && state.add) input.value = String(state.add.minutes);
  }

  function applyRecommendation() {
    if (!state.add) return;
    var rec = LV.recommend(state.add.category, state.add.title, state.add.pageCount, state.add.ar);
    if (!rec) {
      toast('제목이나 쪽수를 먼저 입력해 주세요.');
      return;
    }
    state.add.level = rec.level;
    state.add.levelAuto = true;
    render();
    toast('추천 단계 ' + rec.level + '을 적용했어요.');
  }

  function refreshLevelBox() {
    if (!state.add) return;
    var box = $('level-box');
    if (!box) return;
    var holder = document.createElement('div');
    holder.innerHTML = levelBoxHtml();
    var next = holder.firstElementChild;
    if (next) box.parentNode.replaceChild(next, box);
  }

  function updateLevelPreview() {
    refreshLevelBox();
  }

  function saveRecord() {
    var form = state.add;
    if (!form) return;
    if (!String(form.title || '').trim()) {
      toast('책 제목을 입력해 주세요.');
      var titleInput = document.querySelector('[data-field="add.title"]');
      if (titleInput) {
        try { titleInput.focus(); } catch (e) { /* noop */ }
      }
      return;
    }
    if (U.toNumber(form.minutes) < 0) {
      toast('읽은 시간을 확인해 주세요.');
      return;
    }

    var record = {
      title: String(form.title).trim(),
      author: String(form.author || '').trim(),
      publisher: String(form.publisher || '').trim(),
      isbn: String(form.isbn || '').trim(),
      cover: form.cover || '',
      pageCount: U.toNumber(form.pageCount, 0),
      category: form.category,
      date: form.date || U.todayKey(),
      amountType: form.amountType,
      pagesRead: form.amountType === 'part' ? U.toNumber(form.pagesRead, 0) : U.toNumber(form.pageCount, 0),
      minutes: U.toNumber(form.minutes, 0),
      memo: String(form.memo || '').trim(),
      level: form.level || '',
      levelAuto: !!form.levelAuto,
      ar: form.ar || '',
      photos: form.photos || [],
      audio: form.audio || null,
      source: 'app'
    };

    try {
      if (form.editingId) {
        S.updateRecord(form.editingId, record);
        toast('기록을 수정했어요.');
        state.add = newAddForm();
        go('records');
      } else {
        S.addRecord(record);
        S.rememberBook({
          title: record.title,
          author: record.author,
          publisher: record.publisher,
          isbn: record.isbn,
          cover: record.cover,
          pageCount: record.pageCount,
          category: record.category
        });
        toast('저장했어요 🌿');
        state.add = newAddForm();
        go('home');
      }
      vibrate(30);
    } catch (error) {
      toast('저장에 실패했어요. 저장 공간을 확인해 주세요.');
    }
  }

  function deleteRecordFlow(id) {
    confirmDialog('이 기록을 삭제할까요? 되돌릴 수 없어요.', '삭제').then(function (ok) {
      if (!ok) {
        // 취소하면 상세 화면으로 돌아갑니다.
        openRecordDetail(id);
        return;
      }
      S.deleteRecord(id);
      closeModal();
      render();
      toast('삭제했어요.');
    });
  }

  /* ---- 메모 ---- */
  function saveMemo(id) {
    var dateInput = $('memo-date');
    var textInput = $('memo-text');
    if (!dateInput || !textInput) return;
    var text = String(textInput.value || '').trim();
    if (!text) {
      toast('메모 내용을 입력해 주세요.');
      return;
    }
    if (id) {
      S.updateMemo(id, { date: dateInput.value || U.todayKey(), text: text });
    } else {
      S.addMemo({ date: dateInput.value || U.todayKey(), text: text });
    }
    closeModal();
    if (state.route === 'memos') render();
    toast('메모를 저장했어요.');
  }

  function deleteMemoFlow(id) {
    confirmDialog('이 메모를 삭제할까요?', '삭제').then(function (ok) {
      if (!ok) return;
      S.deleteMemo(id);
      render();
      toast('삭제했어요.');
    });
  }

  /* ---- 프로필 ---- */
  function switchProfile(id) {
    if (!id) return;
    S.setCurrentProfile(id);
    state.add = newAddForm();
    render();
    toast(S.currentProfile().name + ' 프로필로 바꿨어요.');
  }

  function addProfileFlow() {
    promptDialog('새 프로필 이름', '', '예: 지우').then(function (value) {
      if (!value) return;
      var name = String(value).trim();
      if (!name) {
        toast('이름을 입력해 주세요.');
        return;
      }
      S.addProfile(name);
      render();
      toast('프로필을 추가했어요.');
    });
  }

  function renameProfileFlow() {
    var current = S.currentProfile();
    promptDialog('프로필 이름 변경', current.name, '이름').then(function (value) {
      if (!value) return;
      var name = String(value).trim();
      if (!name) return;
      S.renameProfile(current.id, name);
      render();
      toast('이름을 바꿨어요.');
    });
  }

  /* ---- 인증키 ---- */
  function saveCertKey() {
    var input = document.querySelector('[data-field="settings.certKey"]');
    var value = input ? String(input.value || '').trim() : '';
    S.saveSettings({ certKey: value, certVerifiedAt: '' });
    render();
    toast(value ? '인증키를 저장했어요.' : '인증키를 비웠어요.');
  }

  function testCertKey() {
    var input = document.querySelector('[data-field="settings.certKey"]');
    var value = input ? String(input.value || '').trim() : S.getSettings().certKey;
    if (!value) {
      toast('인증키를 먼저 입력해 주세요.');
      return;
    }
    toast('국립중앙도서관에 연결을 확인하는 중…');
    Books.testCertKey(value).then(function (result) {
      if (result.ok) {
        S.saveSettings({ certKey: value, certVerifiedAt: U.todayKey() });
        render();
        toast('연결 확인 완료 · 결과 ' + result.count + '건');
      } else {
        toast(result.message || '인증키를 확인할 수 없어요. 키를 다시 확인해 주세요.');
      }
    }).catch(function (error) {
      toast('연결 확인 실패: ' + (error && error.message ? error.message : '네트워크 오류'));
    });
  }

  function deleteCertKey() {
    confirmDialog('저장된 인증키를 삭제할까요?', '삭제').then(function (ok) {
      if (!ok) return;
      S.saveSettings({ certKey: '', certVerifiedAt: '' });
      render();
      toast('인증키를 삭제했어요.');
    });
  }

  /* ---- 분류 ---- */
  function addCategoryFlow() {
    var input = document.querySelector('[data-field="my.newCategory"]');
    var value = input ? String(input.value || '').trim() : '';
    if (!value) {
      toast('분류 이름을 입력해 주세요.');
      return;
    }
    S.addCategory(value);
    render();
    toast('분류를 추가했어요.');
  }

  function removeCategoryFlow(id) {
    confirmDialog('이 분류를 삭제할까요? 기존 기록은 그대로 남아요.', '삭제').then(function (ok) {
      if (!ok) return;
      S.removeCategory(id);
      if (state.recordsFilter === id) state.recordsFilter = 'all';
      render();
      toast('분류를 삭제했어요.');
    });
  }

  /* ---- 백업 ---- */
  function exportBackup() {
    var text;
    try {
      text = S.exportJsonText();
    } catch (error) {
      toast('백업 데이터를 만들 수 없어요.');
      return;
    }
    var name = 'reading-log-' + U.todayKey().replace(/-/g, '') + '.json';
    saveTextFile(name, 'application/json', text);
  }

  function saveTextFile(name, mime, text) {
    if (global.AndroidBridge && typeof global.AndroidBridge.saveFile === 'function') {
      try {
        var result = String(global.AndroidBridge.saveFile(name, mime, text));
        if (result.indexOf('OK:') === 0) {
          toast('저장했어요: ' + result.slice(3));
          return;
        }
        toast('앱 저장소에 저장하지 못해 다운로드로 시도할게요.');
      } catch (error) {
        /* 브라우저 다운로드로 대체 */
      }
    }
    try {
      var blob = new Blob([text], { type: mime + ';charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = name;
      document.body.appendChild(anchor);
      anchor.click();
      setTimeout(function () {
        try {
          document.body.removeChild(anchor);
          URL.revokeObjectURL(url);
        } catch (e) { /* noop */ }
      }, 1500);
      toast('백업 파일을 만들었어요.');
    } catch (error) {
      toast('파일을 만들 수 없어요.');
    }
  }

  function decodeBuffer(buffer) {
    var bytes = new Uint8Array(buffer);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
      /* EUC-KR 시도 */
    }
    try {
      return new TextDecoder('euc-kr').decode(bytes);
    } catch (error) {
      /* 기본값 */
    }
    try {
      return new TextDecoder('utf-8').decode(bytes);
    } catch (error) {
      return '';
    }
  }

  function handleJsonFile(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var text = decodeBuffer(reader.result);
      var result;
      try {
        result = S.importPayload(text);
      } catch (error) {
        toast('가져오기에 실패했어요.');
        return;
      }
      if (result.error) {
        toast(result.error);
        return;
      }
      render();
      toast('가져오기 완료 · 기록 ' + result.addedRecords + '건, 메모 ' + result.addedMemos + '건');
    };
    reader.onerror = function () {
      toast('파일을 읽을 수 없어요.');
    };
    reader.readAsArrayBuffer(file);
  }

  function handleCsvFile(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var text = decodeBuffer(reader.result);
      var result;
      try {
        result = S.importCsv(text);
      } catch (error) {
        toast('CSV를 읽을 수 없어요.');
        return;
      }
      if (result.error) {
        toast(result.error);
        return;
      }
      render();
      toast('CSV 가져오기 완료 · ' + result.addedRecords + '건 추가, ' + result.skipped + '건 건너뜀');
    };
    reader.onerror = function () {
      toast('파일을 읽을 수 없어요.');
    };
    reader.readAsArrayBuffer(file);
  }

  function showCsvHelp() {
    openModal('<h3 class="modal-title">CSV 형식</h3>' +
      '<p class="modal-text">첫 줄은 열 이름이어야 하고, 날짜와 제목은 꼭 있어야 해요.</p>' +
      '<pre class="code-block">날짜,분류,제목,저자,ISBN,시간,쪽수,메모\n' +
      '2026-12-01,한글도서,구름빵,백희나,9788992135678,20,40,재미있어 했다</pre>' +
      '<p class="note">분류는 한글도서·영어도서·영어듣기·영어 흘려듣기 또는 직접 추가한 이름을 쓰면 돼요.</p>' +
      '<div class="modal-actions"><button class="btn btn-primary" data-action="modal-close">닫기</button></div>');
  }

  /* ---- 사진 ---- */
  function compressImage(file, maxSide, quality) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var image = new Image();
      image.onload = function () {
        URL.revokeObjectURL(url);
        try {
          var scale = Math.min(1, maxSide / Math.max(image.width, image.height));
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.width * scale));
          canvas.height = Math.max(1, Math.round(image.height * scale));
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', quality));
        } catch (error) {
          reject(error);
        }
      };
      image.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('이미지를 읽을 수 없습니다.'));
      };
      image.src = url;
    });
  }

  function handlePhotoFile(file) {
    if (!state.add) state.add = newAddForm();
    toast('사진을 준비하고 있어요…');
    compressImage(file, 1280, 0.72).then(function (dataUrl) {
      if (!state.add) return;
      if (state.add.photos.length >= 3) {
        toast('사진은 3장까지 첨부할 수 있어요.');
        return;
      }
      state.add.photos.push(dataUrl);
      render();
      toast('사진을 첨부했어요.');
    }).catch(function () {
      toast('사진을 처리할 수 없어요.');
    });
  }

  /* ---- 음성 메모 ---- */
  function startRecording() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('이 기기에서는 녹음을 지원하지 않아요.');
      return;
    }
    if (!global.MediaRecorder) {
      toast('이 기기에서는 녹음을 지원하지 않아요.');
      return;
    }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      recorderStream = stream;
      var mime = '';
      try {
        if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
          mime = 'audio/webm;codecs=opus';
        } else if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/webm')) {
          mime = 'audio/webm';
        } else if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported('audio/mp4')) {
          mime = 'audio/mp4';
        }
      } catch (error) {
        mime = '';
      }

      recorderChunks = [];
      try {
        recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      } catch (error) {
        toast('녹음을 시작할 수 없어요.');
        stopStream();
        return;
      }

      recorder.ondataavailable = function (event) {
        if (event.data && event.data.size > 0) recorderChunks.push(event.data);
      };
      recorder.onstop = function () {
        var type = recorder && recorder.mimeType ? recorder.mimeType : (mime || 'audio/webm');
        var blob = new Blob(recorderChunks, { type: type });
        var duration = Math.round((Date.now() - recorderStartAt) / 1000);
        stopStream();
        recorder = null;
        var reader = new FileReader();
        reader.onload = function () {
          if (!state.add) return;
          state.add.audio = {
            dataUrl: String(reader.result),
            mime: blob.type,
            duration: duration
          };
          state.recording = false;
          render();
          toast('음성 메모를 첨부했어요 (' + duration + '초)');
        };
        reader.readAsDataURL(blob);
      };

      recorderStartAt = Date.now();
      recorder.start();
      state.recording = true;
      render();
      toast('녹음을 시작했어요 (최대 60초)');
      recorderTimer = setTimeout(function () {
        stopRecording();
      }, 60000);
    }).catch(function () {
      toast('마이크 권한을 허용해 주세요.');
    });
  }

  function stopStream() {
    if (recorderStream) {
      try {
        recorderStream.getTracks().forEach(function (track) { track.stop(); });
      } catch (error) { /* noop */ }
      recorderStream = null;
    }
  }

  function stopRecording() {
    if (recorderTimer) {
      clearTimeout(recorderTimer);
      recorderTimer = null;
    }
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch (error) { /* noop */ }
    } else {
      state.recording = false;
      stopStream();
      render();
    }
  }

  /* ================================================================
   * 입력 처리
   * ================================================================ */
  function handleFieldInput(field, value, target) {
    var parts = String(field || '').split('.');
    var scope = parts[0];
    var key = parts[1];

    if (scope === 'add') {
      if (!state.add) return;
      if (key === 'pageCount' || key === 'pagesRead' || key === 'minutes') {
        state.add[key] = U.toNumber(value, 0);
      } else if (key === 'level') {
        state.add.level = value;
        state.add.levelAuto = false;
        render();
        return;
      } else {
        state.add[key] = value;
      }
      if (key === 'title' || key === 'pageCount' || key === 'ar') {
        updateLevelPreview();
      }
      return;
    }

    if (scope === 'search') {
      state.search[key] = value;
      return;
    }

    if (scope === 'settings') {
      state.pendingCertKey = value;
      return;
    }

    if (scope === 'my') {
      state.pendingCategoryName = value;
      return;
    }
  }

  /* ================================================================
   * 초기화
   * ================================================================ */
  function bindGlobalEvents() {
    var screen = $('screen');

    document.addEventListener('click', function (event) {
      var actionTarget = event.target.closest ? event.target.closest('[data-action]') : null;
      if (!actionTarget) return;
      var action = actionTarget.getAttribute('data-action');
      var id = actionTarget.getAttribute('data-id') || '';
      event.preventDefault();
      handleAction(action, id, actionTarget, event);
    });

    document.addEventListener('input', function (event) {
      var field = event.target.getAttribute ? event.target.getAttribute('data-field') : null;
      if (field) handleFieldInput(field, event.target.value, event.target);
    });

    document.addEventListener('change', function (event) {
      var field = event.target.getAttribute ? event.target.getAttribute('data-field') : null;
      if (field && event.target.tagName !== 'INPUT') {
        handleFieldInput(field, event.target.value, event.target);
      }
    });

    var photoInput = $('photo-input');
    if (photoInput) {
      photoInput.addEventListener('change', function (event) {
        var file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (file) handlePhotoFile(file);
      });
    }

    var jsonInput = $('json-input');
    if (jsonInput) {
      jsonInput.addEventListener('change', function (event) {
        var file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (file) handleJsonFile(file);
      });
    }

    var csvInput = $('csv-input');
    if (csvInput) {
      csvInput.addEventListener('change', function (event) {
        var file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (file) handleCsvFile(file);
      });
    }

    // 안드로이드 뒤로가기: 모달 → 스캐너 → 다른 화면 → 앱 종료 순서
    global.__androidBack = function () {
      if (state.modal) {
        closeModal();
        return true;
      }
      if (RL.scan && RL.scan.isOpen && RL.scan.isOpen()) {
        RL.scan.close();
        return true;
      }
      if (state.route !== 'home') {
        if (state.route === 'add' && state.add && state.add.editingId) {
          state.add = newAddForm();
        }
        go('home');
        return true;
      }
      return false;
    };

    if (screen && screen.parentNode) {
      document.body.setAttribute('data-ready', '1');
    }
  }

  function init() {
    if (!S.isStorageAvailable()) {
      toast('브라우저 저장소를 쓸 수 없어 이번 실행 동안만 기록이 유지돼요.');
    }
    S.currentProfile();
    state.add = newAddForm();
    bindGlobalEvents();
    if (RL.scan && RL.scan.bind) RL.scan.bind();
    render();
  }

  RL.app = {
    init: init,
    render: render,
    go: go,
    state: state,
    toast: toast,
    openModal: openModal,
    closeModal: closeModal,
    saveTextFile: saveTextFile,
    decodeBuffer: decodeBuffer,
    compressImage: compressImage
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : this);
