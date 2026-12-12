/*!
 * 독서 기록장 · books.js
 * 도서 검색: 국립중앙도서관 ISBN 서지정보 → 구글 북스 → Open Library
 *  - 모든 요청은 AbortController로 10초 제한
 *  - CORS가 막히면 안드로이드 네이티브 브리지(AndroidBridge.httpGet)로 재시도
 *  - 표지·저자·출판사·ISBN은 비어 있는 값만 보충 (기존 값 덮어쓰지 않음)
 */
(function (global) {
  'use strict';

  var RL = global.RL = global.RL || {};
  var U = RL.util;
  var ISBN = RL.isbn;

  var NL_ENDPOINT = 'https://www.nl.go.kr/seoji/SearchApi.do';
  var GOOGLE_ENDPOINT = 'https://www.googleapis.com/books/v1/volumes';
  var OPENLIB_BOOKS = 'https://openlibrary.org/api/books';
  var OPENLIB_SEARCH = 'https://openlibrary.org/search.json';
  var TIMEOUT_MS = 10000;
  var MAX_RESULTS = 20;

  var nativePending = {};
  var nativeSeq = 0;

  if (typeof global.__nativeHttpResult !== 'function') {
    global.__nativeHttpResult = function (id, status, body) {
      var entry = nativePending[id];
      if (!entry) return;
      delete nativePending[id];
      try {
        entry.resolve({ status: Number(status) || 0, body: String(body === undefined ? '' : body) });
      } catch (e) {
        entry.reject(e);
      }
    };
  }

  function hasBridge() {
    return !!(global.AndroidBridge && typeof global.AndroidBridge.httpGet === 'function');
  }

  function nativeGet(url) {
    return new Promise(function (resolve, reject) {
      if (!hasBridge()) {
        reject(new Error('네이티브 브리지를 사용할 수 없습니다.'));
        return;
      }
      var id = 'h' + (++nativeSeq) + '_' + Date.now();
      var timer = setTimeout(function () {
        delete nativePending[id];
        reject(new Error('요청 시간이 초과되었습니다.'));
      }, TIMEOUT_MS + 5000);
      nativePending[id] = {
        resolve: function (result) {
          clearTimeout(timer);
          resolve(result);
        },
        reject: function (error) {
          clearTimeout(timer);
          reject(error);
        }
      };
      try {
        global.AndroidBridge.httpGet(id, url);
      } catch (e) {
        clearTimeout(timer);
        delete nativePending[id];
        reject(e);
      }
    });
  }

  /** 텍스트 응답을 가져옵니다. fetch를 먼저 시도하고, 실패하면 네이티브 브리지로 재시도합니다. */
  function requestText(url) {
    var fetchAttempt = Promise.resolve(null);

    if (typeof global.fetch === 'function') {
      fetchAttempt = new Promise(function (resolve) {
        var controller = null;
        var timer = null;
        var done = false;

        function finish(value) {
          if (done) return;
          done = true;
          if (timer) clearTimeout(timer);
          resolve(value);
        }

        if (typeof global.AbortController === 'function') {
          controller = new global.AbortController();
          timer = setTimeout(function () {
            try { controller.abort(); } catch (e) { /* noop */ }
          }, TIMEOUT_MS);
        }

        global.fetch(url, {
          method: 'GET',
          mode: 'cors',
          credentials: 'omit',
          cache: 'no-store',
          signal: controller ? controller.signal : undefined
        }).then(function (response) {
          if (!response) {
            finish(null);
            return;
          }
          if (!response.ok) {
            finish({ error: 'HTTP ' + response.status });
            return;
          }
          response.text().then(function (text) {
            finish({ text: text, via: 'fetch' });
          }).catch(function () {
            finish(null);
          });
        }).catch(function () {
          finish(null);
        });
      });
    }

    return fetchAttempt.then(function (result) {
      if (result && typeof result.text === 'string') return result;

      var fetchError = result && result.error ? String(result.error) : '';

      if (!hasBridge()) {
        throw new Error(fetchError ? ('서버 응답 오류 (' + fetchError + ')') : '네트워크에 연결할 수 없습니다.');
      }

      return nativeGet(url).then(function (native) {
        if (!native || native.status < 200 || native.status >= 300) {
          var status = native ? native.status : 0;
          throw new Error(status > 0 ? ('서버 응답 오류 (HTTP ' + status + ')') : '네트워크에 연결할 수 없습니다.');
        }
        return { text: native.body, via: 'native' };
      });
    });
  }

  function requestJson(url) {
    return requestText(url).then(function (res) {
      try {
        return { data: JSON.parse(res.text), via: res.via };
      } catch (e) {
        throw new Error('응답을 해석할 수 없습니다.');
      }
    });
  }

  function pickString(source, keys) {
    if (!source || typeof source !== 'object') return '';
    for (var i = 0; i < keys.length; i++) {
      var value = source[keys[i]];
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) value = value.length ? value[0] : '';
      if (typeof value === 'string' && value.trim()) return value.trim();
      if (typeof value === 'number') return String(value);
    }
    return '';
  }

  function pickNumber(source, keys) {
    var text = pickString(source, keys);
    var n = Number(String(text).replace(/[^0-9]/g, ''));
    return isFinite(n) && n > 0 ? n : 0;
  }

  function upgradeUrl(url) {
    var s = String(url || '').trim();
    if (!s) return '';
    if (s.indexOf('//') === 0) return 'https:' + s;
    return s.replace(/^http:\/\//i, 'https://');
  }

  /* ---------------------------------------------------------------
   * 국립중앙도서관 ISBN 서지정보
   * --------------------------------------------------------------- */
  function buildNlUrl(params) {
    var query = [
      'cert_key=' + encodeURIComponent(params.certKey || ''),
      'result_style=json',
      'page_no=1',
      'page_size=' + MAX_RESULTS
    ];
    if (params.isbn) query.push('isbn=' + encodeURIComponent(params.isbn));
    if (params.title) query.push('title=' + encodeURIComponent(params.title));
    if (params.author) query.push('author=' + encodeURIComponent(params.author));
    return NL_ENDPOINT + '?' + query.join('&');
  }

  function nlDocs(data) {
    if (!data || typeof data !== 'object') return [];
    var candidates = [
      data.docs,
      data.result ? data.result.docs : null,
      data.DOCS,
      data.result && Array.isArray(data.result) ? data.result : null
    ];
    for (var i = 0; i < candidates.length; i++) {
      if (Array.isArray(candidates[i])) return candidates[i];
    }
    return [];
  }

  function normalizeNlDoc(doc) {
    var isbnRaw = pickString(doc, ['ISBN', 'isbn', 'ISBN13', 'ISBN_THIRTEEN_NO']);
    var normalized = ISBN.normalize(isbnRaw);
    var isbnValue = normalized.ok ? normalized.isbn13 : (normalized.isbn13 || ISBN.clean(isbnRaw));
    var title = pickString(doc, ['TITLE', 'title', 'TITLE_NM', 'BOOK_TITLE']);
    var author = pickString(doc, ['AUTHOR', 'author', 'AUTHOR_NM']);
    var publisher = pickString(doc, ['PUBLISHER', 'publisher', 'PUBLISHER_NM', 'PUBL_NM']);
    var year = pickString(doc, ['PUBLISH_PREDATE', 'PUBLISH_DATE', 'PUBL_YEAR']);
    var cover = pickString(doc, ['BOOK_IMAGE', 'BOOK_IMAGE_URL', 'IMAGE_URL', 'IMAGE']);
    var pages = pickNumber(doc, ['PAGE', 'PAGE_CNT', 'BOOK_PAGE', 'PAGE_COUNT']);

    return {
      id: 'nl:' + (isbnValue || title),
      title: title || '제목 없음',
      author: author,
      publisher: publisher,
      year: year ? String(year).slice(0, 4) : '',
      isbn: isbnValue,
      cover: upgradeUrl(cover),
      pageCount: pages,
      source: '국립중앙도서관',
      language: /[가-힣]/.test(title) ? 'ko' : ''
    };
  }

  function searchNl(params) {
    return requestJson(buildNlUrl(params)).then(function (res) {
      return { docs: nlDocs(res.data).map(normalizeNlDoc), via: res.via };
    });
  }

  /* ---------------------------------------------------------------
   * 구글 북스 (API 키 없이)
   * --------------------------------------------------------------- */
  function buildGoogleUrl(params) {
    var terms = [];
    var isbnValue = (params.isbn || '').trim();
    if (isbnValue) terms.push('isbn:' + isbnValue);
    if ((params.title || '').trim()) terms.push('intitle:' + params.title.trim());
    if ((params.author || '').trim()) terms.push('inauthor:' + params.author.trim());
    if (!terms.length) return '';
    return GOOGLE_ENDPOINT +
      '?q=' + encodeURIComponent(terms.join(' ')) +
      '&maxResults=' + MAX_RESULTS +
      '&printType=books&country=KR';
  }

  function normalizeGoogleItem(item) {
    var info = (item && item.volumeInfo) || {};
    var identifiers = info.industryIdentifiers || [];
    var isbn13 = '';
    var isbn10 = '';
    identifiers.forEach(function (id) {
      var type = String(id.type || '').toUpperCase();
      if (type === 'ISBN_13') isbn13 = String(id.identifier || '');
      if (type === 'ISBN_10') isbn10 = String(id.identifier || '');
    });
    if (!isbn13 && isbn10) isbn13 = ISBN.isbn10To13(isbn10);
    var links = info.imageLinks || {};
    var cover = links.thumbnail || links.smallThumbnail || links.large || '';
    var authors = info.authors || [];

    return {
      id: 'gb:' + (item.id || isbn13 || (info.title || '')),
      title: String(info.title || info.subtitle || '제목 없음').trim(),
      author: authors.length ? String(authors[0]) : '',
      publisher: String(info.publisher || ''),
      year: String(info.publishedDate || '').slice(0, 4),
      isbn: isbn13,
      isbn10: isbn10,
      cover: upgradeUrl(cover),
      pageCount: Number(info.pageCount) > 0 ? Number(info.pageCount) : 0,
      source: '구글 북스',
      language: String(info.language || '')
    };
  }

  function searchGoogle(params) {
    var url = buildGoogleUrl(params);
    if (!url) return Promise.resolve({ items: [], via: '' });
    return requestJson(url).then(function (res) {
      var items = res.data && Array.isArray(res.data.items) ? res.data.items : [];
      return { items: items.map(normalizeGoogleItem), via: res.via };
    });
  }

  /* ---------------------------------------------------------------
   * Open Library (키 없음)
   * --------------------------------------------------------------- */
  function searchOpenLibrary(params) {
    var isbnValue = (params.isbn || '').trim();
    if (isbnValue) {
      var url = OPENLIB_BOOKS + '?bibkeys=' + encodeURIComponent('ISBN:' + isbnValue) +
        '&format=json&jscmd=data';
      return requestJson(url).then(function (res) {
        var key = 'ISBN:' + isbnValue;
        var entry = res.data ? res.data[key] : null;
        if (!entry) {
          return { items: [], via: res.via };
        }
        return {
          items: [{
            id: 'ol:' + isbnValue,
            title: String(entry.title || '제목 없음'),
            author: entry.authors && entry.authors.length ? String(entry.authors[0].name || '') : '',
            publisher: entry.publishers && entry.publishers.length ? String(entry.publishers[0].name || '') : '',
            year: String(entry.publish_date || '').match(/\d{4}/) ? String(entry.publish_date).match(/\d{4}/)[0] : '',
            isbn: isbnValue,
            cover: upgradeUrl(entry.cover ? (entry.cover.medium || entry.cover.small || '') : ''),
            pageCount: Number(entry.number_of_pages) > 0 ? Number(entry.number_of_pages) : 0,
            source: 'Open Library',
            language: ''
          }],
          via: res.via
        };
      });
    }

    var query = [params.title, params.author].filter(function (v) { return v; }).join(' ');
    if (!query) return Promise.resolve({ items: [], via: '' });
    var searchUrl = OPENLIB_SEARCH + '?q=' + encodeURIComponent(query) +
      '&limit=20&fields=key,title,author_name,publisher,first_publish_year,isbn,number_of_pages_median,cover_i,language';
    return requestJson(searchUrl).then(function (res) {
      var docs = res.data && Array.isArray(res.data.docs) ? res.data.docs : [];
      return {
        items: docs.map(function (doc) {
          var isbns = doc.isbn || [];
          var isbnValue = '';
          for (var i = 0; i < isbns.length; i++) {
            if (isbns[i].length === 13) { isbnValue = isbns[i]; break; }
          }
          return {
            id: 'ol:' + (doc.key || doc.title),
            title: String(doc.title || '제목 없음'),
            author: doc.author_name && doc.author_name.length ? String(doc.author_name[0]) : '',
            publisher: doc.publisher && doc.publisher.length ? String(doc.publisher[0]) : '',
            year: doc.first_publish_year ? String(doc.first_publish_year) : '',
            isbn: isbnValue,
            cover: doc.cover_i ? ('https://covers.openlibrary.org/b/id/' + doc.cover_i + '-M.jpg') : '',
            pageCount: Number(doc.number_of_pages_median) > 0 ? Number(doc.number_of_pages_median) : 0,
            source: 'Open Library',
            language: ''
          };
        }),
        via: res.via
      };
    });
  }

  /* ---------------------------------------------------------------
   * 보충 / 중복 제거
   * --------------------------------------------------------------- */
  function mergeBook(target, extra) {
    if (!target || !extra) return target;
    if (!target.cover && extra.cover) target.cover = extra.cover;
    if (!target.author && extra.author) target.author = extra.author;
    if (!target.publisher && extra.publisher) target.publisher = extra.publisher;
    if (!target.isbn && extra.isbn) target.isbn = extra.isbn;
    if (!target.pageCount && extra.pageCount) target.pageCount = extra.pageCount;
    if (!target.year && extra.year) target.year = extra.year;
    return target;
  }

  function dedupe(list) {
    var seen = {};
    var output = [];
    list.forEach(function (book) {
      if (!book || !book.title) return;
      var key = book.isbn ? 'i:' + book.isbn : 't:' + String(book.title).replace(/\s+/g, '').toLowerCase();
      if (seen[key]) {
        mergeBook(seen[key], book);
        return;
      }
      seen[key] = book;
      output.push(book);
    });
    return output;
  }

  function matchesFilter(book, filter) {
    if (!filter || filter === 'all') return true;
    var isEnglish = isLikelyEnglish(book);
    if (filter === 'english') return isEnglish;
    if (filter === 'korean') return !isEnglish;
    return true;
  }

  function isLikelyEnglish(book) {
    if (!book) return false;
    var text = String(book.title || '') + ' ' + String(book.author || '');
    if (/[가-힣]/.test(text)) return false;
    if (book.language === 'ko') return false;
    return /[a-zA-Z]/.test(text);
  }

  /** 쪽수가 0인 책의 분량을 구글 북스 → Open Library 순서로 보충합니다. */
  function supplementPageCount(book) {
    if (!book || book.pageCount > 0) return Promise.resolve(book);
    var isbnValue = book.isbn || '';
    if (!isbnValue) return Promise.resolve(book);

    return searchGoogle({ isbn: isbnValue }).then(function (res) {
      var found = null;
      (res.items || []).forEach(function (item) {
        if (!found && item.isbn === isbnValue && item.pageCount > 0) found = item;
      });
      if (found) {
        mergeBook(book, found);
        if (book.pageCount > 0) return book;
      }
      return searchOpenLibrary({ isbn: isbnValue }).then(function (ol) {
        if (ol.items && ol.items.length) mergeBook(book, ol.items[0]);
        return book;
      }).catch(function () {
        return book;
      });
    }).catch(function () {
      return searchOpenLibrary({ isbn: isbnValue }).then(function (ol) {
        if (ol.items && ol.items.length) mergeBook(book, ol.items[0]);
        return book;
      }).catch(function () {
        return book;
      });
    });
  }

  /**
   * 도서 검색
   * @param {{title?:string, author?:string, isbn?:string, filter?:string}} params
   * @returns {Promise<{results:Array, notes:Array, via:string, isbnNote:string}>}
   */
  function search(params) {
    var options = params || {};
    var title = String(options.title || '').trim();
    var author = String(options.author || '').trim();
    var isbnRaw = String(options.isbn || '').trim();
    var filter = options.filter || 'all';

    var notes = [];
    var isbnNote = '';
    var isbnValue = '';
    var isbnInfo = null;

    if (isbnRaw) {
      isbnInfo = ISBN.normalize(isbnRaw);
      isbnNote = isbnInfo.message || '';
      if (isbnInfo.ok) {
        isbnValue = isbnInfo.isbn13;
      } else {
        notes.push('입력한 ISBN: ' + isbnInfo.message);
        isbnValue = ISBN.clean(isbnRaw);
      }
    }

    if (!title && !author && !isbnValue) {
      return Promise.resolve({
        results: [],
        notes: ['제목·저자·ISBN 중 하나를 입력해 주세요.'],
        via: '',
        isbnNote: isbnNote
      });
    }

    var settings = RL.store.getSettings();
    var certKey = settings.certKey || '';
    var hasKoreanQuery = /[가-힣]/.test(title + author);
    var collected = [];
    var usedNative = false;

    var chain = Promise.resolve();

    // 1) 국립중앙도서관 (인증키가 있고, 한글 검색어이거나 ISBN 검색일 때)
    if (certKey && (hasKoreanQuery || isbnValue)) {
      chain = chain.then(function () {
        return searchNl({ certKey: certKey, title: title, author: author, isbn: isbnValue })
          .then(function (res) {
            collected = collected.concat(res.docs);
            if (res.via === 'native') usedNative = true;
            if (!res.docs.length) notes.push('국립중앙도서관 결과가 없습니다.');
          })
          .catch(function (error) {
            notes.push('국립중앙도서관 검색 실패: ' + (error && error.message ? error.message : '오류'));
          });
      });
    } else if (!certKey && hasKoreanQuery) {
      notes.push('국립중앙도서관 인증키가 없어 구글 북스로 검색했습니다. (마이 → 인증키 입력)');
    }

    // 2) 구글 북스
    chain = chain.then(function () {
      return searchGoogle({ title: title, author: author, isbn: isbnValue })
        .then(function (res) {
          collected = collected.concat(res.items);
          if (res.via === 'native') usedNative = true;
        })
        .catch(function (error) {
          notes.push('구글 북스 검색 실패: ' + (error && error.message ? error.message : '오류'));
        });
    });

    // 3) Open Library
    chain = chain.then(function () {
      if (collected.length >= 5) return null;
      return searchOpenLibrary({ title: title, author: author, isbn: isbnValue })
        .then(function (res) {
          collected = collected.concat(res.items);
          if (res.via === 'native') usedNative = true;
        })
        .catch(function () { /* Open Library는 보조 수단이므로 조용히 무시 */ });
    });

    return chain.then(function () {
      var merged = dedupe(collected).filter(function (book) {
        return matchesFilter(book, filter);
      });
      merged = merged.slice(0, MAX_RESULTS);
      return {
        results: merged,
        notes: notes,
        via: usedNative ? 'native' : 'fetch',
        isbnNote: isbnNote
      };
    });
  }

  /** ISBN 하나로 책 정보를 가져옵니다. (바코드 스캔 후 자동 검색) */
  function byIsbn(isbn) {
    var info = ISBN.normalize(isbn);
    var value = info.ok ? info.isbn13 : ISBN.clean(isbn);
    return search({ isbn: value, filter: 'all' }).then(function (res) {
      var best = res.results.length ? res.results[0] : null;
      if (!best) {
        best = {
          id: 'manual:' + value,
          title: '',
          author: '',
          publisher: '',
          year: '',
          isbn: value,
          cover: '',
          pageCount: 0,
          source: '직접 입력',
          language: ''
        };
      }
      return supplementPageCount(best).then(function (book) {
        return { book: book, notes: res.notes, isbnNote: res.isbnNote, info: info };
      });
    });
  }

  /** 국립중앙도서관 인증키 연결 확인 */
  function testCertKey(certKey) {
    var key = String(certKey || '').trim();
    if (!key) return Promise.reject(new Error('인증키를 입력해 주세요.'));
    return requestJson(buildNlUrl({ certKey: key, title: '그림책' })).then(function (res) {
      var data = res.data;
      var docs = nlDocs(data);
      var hasError = false;
      var message = '';
      if (data && typeof data === 'object') {
        var raw = JSON.stringify(data).slice(0, 400);
        if (/error|ERROR|인증|실패/.test(raw) && docs.length === 0) {
          hasError = true;
          message = '인증키가 올바르지 않거나 사용할 수 없습니다.';
        }
      }
      return { ok: !hasError && docs.length > 0, count: docs.length, message: message, via: res.via };
    });
  }

  RL.books = {
    search: search,
    byIsbn: byIsbn,
    supplementPageCount: supplementPageCount,
    testCertKey: testCertKey,
    isLikelyEnglish: isLikelyEnglish,
    mergeBook: mergeBook,
    dedupe: dedupe,
    endpoints: {
      nl: NL_ENDPOINT,
      google: GOOGLE_ENDPOINT,
      openLibrary: OPENLIB_BOOKS
    }
  };
})(typeof window !== 'undefined' ? window : this);
