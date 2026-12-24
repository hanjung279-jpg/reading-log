/* ============================================================================
 * 북쑥 공용 서버(Supabase) 연동 모듈 — v1.0.0
 *   · 모두의 책장(shared_books / notes / likes) + 커뮤니티(posts / comments)
 *   · 카카오·구글 OAuth + 닉네임 + 초대코드 + 관리자 승인(둘 다 통과해야 이용)
 *   · 개인 독서 기록·출석 달력·학교 PDF·아이 정보는 절대 서버로 보내지 않는다(100% 로컬).
 *   · 프론트에는 Project URL 과 공개 Publishable key 만 들어 있다. 비밀 키 없음.
 *   · 이 파일 하나만 고치면 되도록 index.html 쪽은 head link + script 2줄만 연결한다.
 * ========================================================================== */
(function () {
  'use strict';

  const SUPABASE_URL = 'https://pclxzaklrbxeymftzvnj.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_dFncdJbV5uaQY6WijAZr6A_nOL_mBy1';
  const REDIRECT_TO = 'https://hanjung279-jpg.github.io/reading-log/bookssuk/';

  const CATS = ['한글책', '영어책', '문제집', '학습교재', '듣기자료', '학습영상', '교육활동', '교육정보'];
  const GRADES = ['미설정', '유치원 4세', '유치원 5세', '유치원 6세', '유치원 7세', '초1', '초2', '초3', '초4', '초5', '초6', '중1', '중2', '중3'];
  const BOARDS = [['all', '전체'], ['reading', '독서 이야기'], ['recommend', '책 추천'], ['group', '독서모임'], ['challenge', '챌린지'], ['notice', '공지']];
  const STATUS_LABEL = { pending: '승인 대기', approved: '승인됨', rejected: '거절됨', banned: '이용 제한' };

  const E = (s) => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s));
  const p2 = (n) => String(n).padStart(2, '0');
  const say = (msg) => { try { if (typeof toast === 'function') toast(msg); } catch (_) {} };

  /* ---------- Supabase 클라이언트 ---------- */
  let client = null;
  let clientError = '';
  if (window.supabase && typeof window.supabase.createClient === 'function') {
    try {
      client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
          flowType: 'pkce',
          redirectTo: REDIRECT_TO
        }
      });
    } catch (e) { clientError = e && e.message ? e.message : String(e); }
  } else {
    clientError = '공용 서버 라이브러리를 불러오지 못했어요.';
  }

  /* ---------- 상태 ---------- */
  const S = {
    ready: false, auth: 'loading', server: 'checking', serverCode: 0,
    providers: { google: null, kakao: null },
    me: null, userId: null, busy: '', error: '', notice: '',
    books: [], notes: [], likes: [], profiles: {}, posts: [], comments: [],
    dataLoaded: false, dataLoading: false, dataError: '',
    board: 'all', postId: '', commentDrafts: {},
    bookId: '', brBookId: '', bookQuery: '', bookCat: '전체', bookSort: 'recent',
    brMode: 'live',
    adminTab: 'members', adminMembers: [], adminCodes: [], adminError: '', adminLoading: false,
    onboardAutoOpened: false, authSubscribed: false, inited: false
  };

  const myId = () => (S.me && S.me.id) || S.userId || '';
  const nick = (id) => (id && S.profiles[id] && S.profiles[id].nickname) || (S.me && S.me.id === id ? S.me.nickname : '회원');
  const boardLabel = (k) => (BOARDS.find((b) => b[0] === k) || [k, k])[1];
  const statusClass = (st) => st === 'approved' ? 'green' : st === 'pending' ? 'amber' : (st === 'rejected' || st === 'banned') ? 'red' : 'gray';
  const countLikes = (id) => S.likes.filter((l) => l.book_id === id).length;

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 10);
    const diff = (Date.now() - d.getTime()) / 1000;
    if (diff >= 0 && diff < 60) return '방금 전';
    if (diff >= 0 && diff < 3600) return Math.floor(diff / 60) + '분 전';
    if (diff >= 0 && diff < 86400) return Math.floor(diff / 3600) + '시간 전';
    if (diff >= 0 && diff < 172800) return '어제';
    return d.getFullYear() + '.' + p2(d.getMonth() + 1) + '.' + p2(d.getDate());
  }
  function fmtDate(iso) { if (!iso) return ''; const d = new Date(iso); if (isNaN(d.getTime())) return String(iso).slice(0, 10); return d.getFullYear() + '.' + p2(d.getMonth() + 1) + '.' + p2(d.getDate()); }

  function niceError(e) {
    const m = String((e && (e.message || e.msg || e.error_description)) || e || '').trim();
    if (!m) return '잠시 후 다시 시도해 주세요.';
    if (/provider is not enabled|unsupported provider/i.test(m)) return '관리자 설정 후 이용할 수 있어요.';
    if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(m)) return '인터넷 연결을 확인해 주세요.';
    if (/JWT|not authenticated|로그인이 필요/i.test(m)) return '로그인이 필요해요.';
    if (/duplicate key|unique constraint|23505/i.test(m)) return '이미 사용 중이에요. 다른 값을 입력해 주세요.';
    if (/row-level security|42501/i.test(m) && !/[가-힣]/.test(m)) return '권한이 없어요. 관리자 승인 상태를 확인해 주세요.';
    return m;
  }

  function setNotice(msg) { S.notice = msg || ''; }
  function noticeBox() { return S.notice ? '<p class="sbx-notice" role="status">' + E(S.notice) + '</p>' : ''; }
  function rerender() { try { if (['home', 'br416', 'community411'].includes(state.page)) render(); } catch (_) {} }
  function clearData() {
    S.books = []; S.notes = []; S.likes = []; S.profiles = {}; S.posts = []; S.comments = [];
    S.dataLoaded = false; S.dataError = ''; S.bookId = ''; S.brBookId = ''; S.postId = '';
  }

  /* ========================================================================
   * 인증 · 가입 신청 · 데이터
   * ====================================================================== */
  async function loadProviders() {
    S.server = 'checking';
    try {
      const r = await fetch(SUPABASE_URL + '/auth/v1/settings', { headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY } });
      S.serverCode = r.status;
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      S.providers = { google: !!(j.external && j.external.google), kakao: !!(j.external && j.external.kakao) };
      S.server = 'ok';
    } catch (_) {
      S.serverCode = 0; S.server = 'error';
      S.providers = { google: null, kakao: null };
    }
  }

  async function refreshAuth() {
    if (!client) {
      S.ready = true; S.auth = 'error'; S.error = clientError || '공용 서버를 준비하지 못했어요.'; rerender(); return;
    }
    try {
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      const session = data && data.session;
      if (!session || !session.user) {
        S.auth = 'logged_out'; S.me = null; S.userId = null; S.error = ''; S.ready = true; clearData(); rerender(); return;
      }
      S.userId = session.user.id;
      const { data: rows, error: perr } = await client.from('profiles')
        .select('id,nickname,role,status,created_at,approved_at')
        .eq('id', session.user.id).limit(1);
      if (perr) throw perr;
      const profile = Array.isArray(rows) && rows[0] ? rows[0] : null;
      if (!profile) {
        S.me = null; clearData(); S.auth = 'onboarding'; S.error = ''; S.ready = true; rerender(); return;
      }
      S.me = profile; S.error = '';
      if (profile.status === 'approved') {
        S.auth = 'approved';
        await loadAll();
      } else {
        clearData();
        S.auth = profile.status === 'pending' ? 'pending' : profile.status === 'rejected' ? 'rejected' : profile.status === 'banned' ? 'banned' : 'pending';
      }
      S.ready = true; rerender();
    } catch (e) {
      S.ready = true; S.auth = 'error'; S.error = niceError(e); rerender();
    }
  }

  async function loadAll() {
    if (!client || S.auth !== 'approved') return;
    S.dataLoading = true;
    try {
      const [b, n, l, pp, p, c] = await Promise.all([
        client.from('shared_books').select('id,isbn,isbn_normalized,title,author,publisher,cover_url,category,ar_level,recommended_grade,pages,summary,created_by,created_at,updated_at').order('created_at', { ascending: false }).limit(300),
        client.from('shared_book_notes').select('id,book_id,user_id,rating,one_liner,review,read_grade,read_age,created_at,updated_at').order('created_at', { ascending: false }).limit(1000),
        client.from('shared_book_likes').select('book_id,user_id').limit(1000),
        client.from('public_profiles').select('id,nickname,role').limit(1000),
        client.from('community_posts').select('id,board,title,body,book_id,author_id,created_at,updated_at').order('created_at', { ascending: false }).limit(300),
        client.from('community_comments').select('id,post_id,author_id,body,created_at,updated_at').order('created_at', { ascending: true }).limit(1000)
      ]);
      const firstErr = [b, n, l, pp, p, c].map((r) => r.error).find(Boolean);
      if (firstErr) throw firstErr;
      S.books = b.data || []; S.notes = n.data || []; S.likes = l.data || [];
      S.profiles = {}; (pp.data || []).forEach((x) => { S.profiles[x.id] = x; });
      if (S.me) S.profiles[S.me.id] = { id: S.me.id, nickname: S.me.nickname, role: S.me.role };
      S.posts = p.data || []; S.comments = c.data || [];
      S.dataLoaded = true; S.dataError = '';
    } catch (e) {
      S.dataError = '공용 자료를 불러오지 못했어요: ' + niceError(e);
    } finally { S.dataLoading = false; }
  }

  async function reloadData(showToast) {
    if (S.auth !== 'approved') {
      await loadProviders(); await refreshAuth();
      if (showToast) say(S.auth === 'pending' ? '아직 승인 대기 중이에요.' : '상태를 새로 확인했어요.');
      return;
    }
    S.dataLoading = true; rerender();
    await loadAll(); rerender();
    if (showToast) say(S.dataError ? '불러오지 못했어요. 잠시 후 다시 시도해 주세요.' : '새로 불러왔어요.');
  }

  function consumeUrlAuthError() {
    try {
      const sp = new URLSearchParams(location.search || '');
      const hp = new URLSearchParams(String(location.hash || '').replace(/^#/, ''));
      const err = sp.get('error') || hp.get('error') || '';
      const desc = sp.get('error_description') || hp.get('error_description') || '';
      if (!err && !desc) return '';
      if (sp.get('code') || hp.get('access_token')) return '';
      let msg;
      if (err === 'access_denied' || /access_denied|denied/i.test(desc + ' ' + err)) msg = '로그인이 취소되었어요. 다시 시도해 주세요.';
      else if (/provider is not enabled|unsupported provider/i.test(desc + ' ' + err)) msg = '구글/카카오 로그인은 관리자 설정 후 이용할 수 있어요.';
      else msg = '로그인에 실패했어요. 다시 시도해 주세요.';
      try { history.replaceState(null, '', location.pathname); } catch (_) {}
      return msg;
    } catch (_) { return ''; }
  }

  async function signIn(provider) {
    if (provider !== 'google' && provider !== 'kakao') return;
    const label = provider === 'google' ? '구글' : '카카오';
    if (!client) { setNotice(clientError || '공용 서버를 준비하지 못했어요.'); rerender(); return; }
    if (S.busy) return;
    if (S.providers[provider] === false) {
      setNotice(label + ' 로그인은 관리자 설정 후 이용할 수 있어요.');
      say(label + ' 로그인은 관리자 설정 후 이용할 수 있어요.');
      rerender(); return;
    }
    S.busy = provider; setNotice(''); rerender();
    try {
      if (S.providers[provider] === true) {
        const { error } = await client.auth.signInWithOAuth({ provider, options: { redirectTo: REDIRECT_TO } });
        if (error) throw error;
        return;
      }
      // 서버 설정을 확인하지 못했을 때: authorize 주소를 먼저 살펴 막힌 제공자면 친절하게 안내
      const { data, error } = await client.auth.signInWithOAuth({ provider, options: { redirectTo: REDIRECT_TO, skipBrowserRedirect: true } });
      if (error || !data || !data.url) throw error || new Error('로그인 주소를 만들지 못했어요.');
      let res = null;
      try { res = await fetch(data.url, { method: 'GET', redirect: 'manual', headers: { apikey: SUPABASE_KEY } }); } catch (_) { res = null; }
      if (res && res.type !== 'opaqueredirect' && res.status >= 400) {
        let j = {};
        try { j = await res.json(); } catch (_) {}
        const m = String(j.msg || j.error_description || '');
        if (/provider is not enabled|unsupported provider/i.test(m)) {
          S.busy = ''; setNotice(label + ' 로그인은 관리자 설정 후 이용할 수 있어요.');
          say(label + ' 로그인은 관리자 설정 후 이용할 수 있어요.'); rerender(); return;
        }
        throw new Error(m || ('HTTP ' + res.status));
      }
      window.location.assign(data.url);
    } catch (e) {
      S.busy = '';
      setNotice(label + ' 로그인을 시작하지 못했어요. ' + niceError(e));
      say(label + ' 로그인을 시작하지 못했어요.');
      rerender();
    }
  }

  async function signOut() {
    try { if (client) await client.auth.signOut(); } catch (_) {}
    closeModal('sbxAdminDialog'); closeModal('sbxNickDialog');
    S.auth = 'logged_out'; S.me = null; S.userId = null; S.notice = ''; S.error = '';
    clearData(); say('로그아웃했어요.'); rerender();
  }

  /* ========================================================================
   * 모달 공통
   * ====================================================================== */
  function ensureModal(id, cls) {
    const old = document.getElementById(id);
    if (old) old.remove();
    const el = document.createElement('dialog');
    el.id = id;
    el.className = 'sbx-dialog ' + (cls || '');
    document.body.appendChild(el);
    el.addEventListener('cancel', (ev) => { ev.preventDefault(); closeModal(id); });
    return el;
  }
  function openDialog(el) {
    if (typeof el.showModal === 'function') { try { el.showModal(); return; } catch (_) {} }
    el.setAttribute('open', '');
  }
  function closeModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    try { if (typeof el.close === 'function' && el.open) el.close(); } catch (_) {}
    el.remove();
  }

  function openOnboarding(prefill) {
    if (!client) { say(clientError || '공용 서버를 준비하지 못했어요.'); return; }
    const el = ensureModal('sbxOnboardDialog');
    const nickname = prefill || (S.me && S.me.nickname) || '';
    el.innerHTML =
      '<div class="sbx-dialoghead"><b>북쑥 함께 쓰기 가입 신청</b><button type="button" data-sbx-close aria-label="닫기">×</button></div>' +
      '<div class="sbx-dialogbody">' +
        '<p class="sbx-note">관리자 승인 후 <b>모두의 책장</b>과 <b>커뮤니티</b>를 함께 쓸 수 있어요.<br>내 아이 독서 기록은 이 기기에만 비공개로 남아요.</p>' +
        '<label>닉네임 <small>2~20자 · 다른 회원에게 보이는 이름</small><input id="sbxOnboardNick" maxlength="20" value="' + E(nickname) + '" placeholder="예: 책읽는친구" autocomplete="nickname"></label>' +
        '<label>초대코드 <small>관리자에게 받은 코드</small><input id="sbxOnboardCode" maxlength="32" placeholder="예: BOOKSSUK-2026" autocapitalize="characters" autocomplete="off"></label>' +
        '<p role="alert" class="sbx-error" id="sbxOnboardError"></p>' +
      '</div>' +
      '<div class="sbx-dialogfoot"><button type="button" class="sbx-btn" data-sbx-close>나중에</button><button type="button" class="sbx-btn primary" id="sbxOnboardSubmit">가입 신청</button></div>';
    el.querySelectorAll('[data-sbx-close]').forEach((b) => { b.onclick = () => closeModal('sbxOnboardDialog'); });
    const submit = async () => {
      const errEl = el.querySelector('#sbxOnboardError');
      const nickInput = el.querySelector('#sbxOnboardNick');
      const codeInput = el.querySelector('#sbxOnboardCode');
      const nicknameV = String(nickInput.value || '').trim();
      const codeV = String(codeInput.value || '').trim().toUpperCase();
      errEl.textContent = '';
      if (nicknameV.length < 2 || nicknameV.length > 20) { errEl.textContent = '닉네임은 2~20자로 입력해 주세요.'; return; }
      if (!codeV) { errEl.textContent = '초대코드를 입력해 주세요.'; return; }
      const btn = el.querySelector('#sbxOnboardSubmit');
      btn.disabled = true; btn.textContent = '신청 중…';
      try {
        const { data, error } = await client.rpc('register_with_invite', { p_nickname: nicknameV, p_invite_code: codeV });
        if (error) throw error;
        if (data && data.ok === false && data.reason === 'already_pending') {
          closeModal('sbxOnboardDialog'); say(data.message || '이미 가입 신청한 닉네임이에요.'); await refreshAuth(); return;
        }
        if (data && data.ok === false && data.reason === 'already_approved') {
          closeModal('sbxOnboardDialog'); await refreshAuth(); return;
        }
        closeModal('sbxOnboardDialog');
        say((data && data.message) || '가입 신청이 완료되었습니다. 관리자 승인 후 이용할 수 있어요.');
        await refreshAuth();
      } catch (e) {
        errEl.textContent = niceError(e);
        btn.disabled = false; btn.textContent = '가입 신청';
      }
    };
    el.querySelector('#sbxOnboardSubmit').onclick = submit;
    el.querySelector('#sbxOnboardCode').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); submit(); } });
    openDialog(el);
    setTimeout(() => { try { el.querySelector('#sbxOnboardNick').focus(); } catch (_) {} }, 40);
  }

  function openNickModal() {
    if (!S.me) return;
    const el = ensureModal('sbxNickDialog');
    el.innerHTML =
      '<div class="sbx-dialoghead"><b>닉네임 변경</b><button type="button" data-sbx-close aria-label="닫기">×</button></div>' +
      '<div class="sbx-dialogbody">' +
        '<label>닉네임 <small>2~20자 · 다른 회원에게 보이는 이름</small><input id="sbxNickInput" maxlength="20" value="' + E(S.me.nickname) + '"></label>' +
        '<p role="alert" class="sbx-error" id="sbxNickError"></p>' +
      '</div>' +
      '<div class="sbx-dialogfoot"><button type="button" class="sbx-btn" data-sbx-close>취소</button><button type="button" class="sbx-btn primary" id="sbxNickSave">저장</button></div>';
    el.querySelectorAll('[data-sbx-close]').forEach((b) => { b.onclick = () => closeModal('sbxNickDialog'); });
    const save = async () => {
      const errEl = el.querySelector('#sbxNickError');
      const v = String(el.querySelector('#sbxNickInput').value || '').trim();
      errEl.textContent = '';
      if (v.length < 2 || v.length > 20) { errEl.textContent = '닉네임은 2~20자로 입력해 주세요.'; return; }
      const btn = el.querySelector('#sbxNickSave'); btn.disabled = true; btn.textContent = '저장 중…';
      try {
        const { error } = await client.rpc('update_my_nickname', { p_nickname: v });
        if (error) throw error;
        closeModal('sbxNickDialog'); say('닉네임을 변경했어요.');
        await refreshAuth();
      } catch (e) { errEl.textContent = niceError(e); btn.disabled = false; btn.textContent = '저장'; }
    };
    el.querySelector('#sbxNickSave').onclick = save;
    openDialog(el);
  }

  /* ---------- 커뮤니티 글/댓글 모달 ---------- */
  function openPostModal(post) {
    const editing = !!(post && post.id);
    const admin = S.me && S.me.role === 'admin';
    const boards = BOARDS.filter(([k]) => k !== 'all' && (k !== 'notice' || admin || (post && post.board === 'notice')));
    const el = ensureModal('sbxPostDialog');
    el.innerHTML =
      '<div class="sbx-dialoghead"><b>' + (editing ? '글 수정' : '새 글 작성') + '</b><button type="button" data-sbx-close aria-label="닫기">×</button></div>' +
      '<div class="sbx-dialogbody">' +
        '<label>게시판<select id="sbxPostBoard">' + boards.map(([k, t]) => '<option value="' + k + '"' + (((post && post.board) || 'reading') === k ? ' selected' : '') + '>' + E(t) + '</option>').join('') + '</select></label>' +
        '<label>제목<input id="sbxPostTitle" maxlength="100" value="' + E((post && post.title) || '') + '" placeholder="제목을 입력하세요"></label>' +
        '<label>내용<textarea id="sbxPostBody" maxlength="3000" rows="6" placeholder="책 이야기나 독서 목표를 적어 주세요.">' + E((post && post.body) || '') + '</textarea></label>' +
        '<p class="sbx-muted small">닉네임만 다른 회원에게 보여요. 이름·학교·연락처 등 개인 정보는 쓰지 마세요.</p>' +
        '<p role="alert" class="sbx-error" id="sbxPostError"></p>' +
      '</div>' +
      '<div class="sbx-dialogfoot"><button type="button" class="sbx-btn" data-sbx-close>취소</button><button type="button" class="sbx-btn primary" id="sbxPostSave">' + (editing ? '수정' : '등록') + '</button></div>';
    el.querySelectorAll('[data-sbx-close]').forEach((b) => { b.onclick = () => closeModal('sbxPostDialog'); });
    const save = async () => {
      const errEl = el.querySelector('#sbxPostError');
      const board = el.querySelector('#sbxPostBoard').value;
      const title = String(el.querySelector('#sbxPostTitle').value || '').trim();
      const body = String(el.querySelector('#sbxPostBody').value || '').trim();
      errEl.textContent = '';
      if (!title) { errEl.textContent = '제목을 입력해 주세요.'; return; }
      if (title.length > 100) { errEl.textContent = '제목은 100자까지 쓸 수 있어요.'; return; }
      if (!body) { errEl.textContent = '내용을 입력해 주세요.'; return; }
      if (body.length > 3000) { errEl.textContent = '내용은 3000자까지 쓸 수 있어요.'; return; }
      if (!BOARDS.some(([k]) => k === board && k !== 'all')) { errEl.textContent = '게시판을 선택해 주세요.'; return; }
      const btn = el.querySelector('#sbxPostSave'); btn.disabled = true; btn.textContent = '저장 중…';
      try {
        let res;
        if (editing) res = await client.from('community_posts').update({ board, title, body }).eq('id', post.id);
        else res = await client.from('community_posts').insert({ board, title, body, author_id: myId() });
        if (res.error) throw res.error;
        await loadAll(); closeModal('sbxPostDialog'); say(editing ? '글을 수정했어요.' : '글을 등록했어요.'); rerender();
      } catch (e) { errEl.textContent = niceError(e); btn.disabled = false; btn.textContent = editing ? '수정' : '등록'; }
    };
    el.querySelector('#sbxPostSave').onclick = save;
    openDialog(el);
  }

  function openCommentModal(comment) {
    if (!comment) return;
    const el = ensureModal('sbxCommentDialog');
    el.innerHTML =
      '<div class="sbx-dialoghead"><b>댓글 수정</b><button type="button" data-sbx-close aria-label="닫기">×</button></div>' +
      '<div class="sbx-dialogbody">' +
        '<label>댓글<textarea id="sbxCommentEditBody" maxlength="1000" rows="4">' + E(comment.body || '') + '</textarea></label>' +
        '<p role="alert" class="sbx-error" id="sbxCommentEditError"></p>' +
      '</div>' +
      '<div class="sbx-dialogfoot"><button type="button" class="sbx-btn" data-sbx-close>취소</button><button type="button" class="sbx-btn primary" id="sbxCommentEditSave">저장</button></div>';
    el.querySelectorAll('[data-sbx-close]').forEach((b) => { b.onclick = () => closeModal('sbxCommentDialog'); });
    el.querySelector('#sbxCommentEditSave').onclick = async () => {
      const errEl = el.querySelector('#sbxCommentEditError');
      const body = String(el.querySelector('#sbxCommentEditBody').value || '').trim();
      errEl.textContent = '';
      if (!body) { errEl.textContent = '댓글 내용을 입력해 주세요.'; return; }
      if (body.length > 1000) { errEl.textContent = '댓글은 1000자까지 쓸 수 있어요.'; return; }
      const btn = el.querySelector('#sbxCommentEditSave'); btn.disabled = true; btn.textContent = '저장 중…';
      try {
        const { error } = await client.from('community_comments').update({ body }).eq('id', comment.id);
        if (error) throw error;
        await loadAll(); closeModal('sbxCommentDialog'); say('댓글을 수정했어요.'); rerender();
      } catch (e) { errEl.textContent = niceError(e); btn.disabled = false; btn.textContent = '저장'; }
    };
    openDialog(el);
  }

  async function addComment(postId, form) {
    const ta = form.querySelector('textarea[name="body"]');
    const body = String((ta && ta.value) || '').trim();
    if (!body) { say('댓글 내용을 입력해 주세요.'); return; }
    if (body.length > 1000) { say('댓글은 1000자까지 쓸 수 있어요.'); return; }
    try {
      const { error } = await client.from('community_comments').insert({ post_id: postId, author_id: myId(), body });
      if (error) throw error;
      S.commentDrafts[postId] = '';
      await loadAll(); say('댓글을 등록했어요.'); rerender();
    } catch (e) { say('댓글 등록 실패: ' + niceError(e)); }
  }
  async function deletePost(id) {
    if (!confirm('이 글을 삭제할까요? 댓글도 함께 삭제됩니다.')) return;
    try {
      const { error } = await client.from('community_posts').delete().eq('id', id);
      if (error) throw error;
      if (S.postId === id) S.postId = '';
      await loadAll(); say('글을 삭제했어요.'); rerender();
    } catch (e) { say('삭제 실패: ' + niceError(e)); }
  }
  async function deleteComment(id) {
    if (!confirm('이 댓글을 삭제할까요?')) return;
    try {
      const { error } = await client.from('community_comments').delete().eq('id', id);
      if (error) throw error;
      await loadAll(); say('댓글을 삭제했어요.'); rerender();
    } catch (e) { say('삭제 실패: ' + niceError(e)); }
  }

  /* ---------- 모두의 책장: 책 추가 / 공유 / 한줄평 / 좋아요 ---------- */
  function openBookModal() {
    if (!client || S.auth !== 'approved') return;
    const el = ensureModal('sbxBookDialog');
    el.innerHTML =
      '<div class="sbx-dialoghead"><b>모두의 책장에 책 추가</b><button type="button" data-sbx-close aria-label="닫기">×</button></div>' +
      '<div class="sbx-dialogbody">' +
        '<p class="sbx-note">책 정보만 올라가요. 읽은 날짜·메모·아이 정보는 올리지 않아요.</p>' +
        '<label>제목 *<input id="sbxBTitle" maxlength="300" placeholder="책 제목"></label>' +
        '<div class="sbx-two"><label>저자<input id="sbxBAuthor" maxlength="200" placeholder="저자"></label><label>출판사<input id="sbxBPublisher" maxlength="200" placeholder="출판사"></label></div>' +
        '<div class="sbx-two"><label>ISBN<input id="sbxBIsbn" maxlength="32" placeholder="978…"></label><label>분류<select id="sbxBCat">' + CATS.map((c) => '<option>' + E(c) + '</option>').join('') + '</select></label></div>' +
        '<div class="sbx-two"><label>AR 지수<input id="sbxBAr" type="number" min="0" max="20" step="0.01" placeholder="예: 2.5"></label><label>추천 학년<select id="sbxBGrade">' + GRADES.map((g) => '<option>' + E(g) + '</option>').join('') + '</select></label></div>' +
        '<div class="sbx-two"><label>쪽수<input id="sbxBPages" type="number" min="1" step="1" placeholder="예: 32"></label><label>표지 주소 (https)<input id="sbxBCover" placeholder="https://…"></label></div>' +
        '<label>소개 (선택)<textarea id="sbxBSummary" maxlength="5000" rows="3" placeholder="책 소개를 적어 주세요"></textarea></label>' +
        '<p role="alert" class="sbx-error" id="sbxBError"></p>' +
      '</div>' +
      '<div class="sbx-dialogfoot"><button type="button" class="sbx-btn" data-sbx-close>취소</button><button type="button" class="sbx-btn primary" id="sbxBSave">등록</button></div>';
    el.querySelectorAll('[data-sbx-close]').forEach((b) => { b.onclick = () => closeModal('sbxBookDialog'); });
    el.querySelector('#sbxBSave').onclick = async () => {
      const errEl = el.querySelector('#sbxBError');
      const q = (id) => String((el.querySelector('#' + id) || {}).value || '').trim();
      const title = q('sbxBTitle');
      const author = q('sbxBAuthor');
      const publisher = q('sbxBPublisher');
      const isbn = q('sbxBIsbn');
      const category = q('sbxBCat');
      const arRaw = q('sbxBAr');
      const grade = q('sbxBGrade');
      const pagesRaw = q('sbxBPages');
      const cover = q('sbxBCover');
      const summary = q('sbxBSummary');
      errEl.textContent = '';
      if (!title) { errEl.textContent = '책 제목을 입력해 주세요.'; return; }
      if (title.length > 300) { errEl.textContent = '제목은 300자까지 쓸 수 있어요.'; return; }
      if (cover && !/^https?:\/\//i.test(cover)) { errEl.textContent = '표지 주소는 http:// 또는 https://로 시작해야 해요.'; return; }
      let ar = null;
      if (arRaw !== '') { ar = Number(arRaw); if (!Number.isFinite(ar) || ar < 0 || ar > 20) { errEl.textContent = 'AR 지수는 0~20 사이 숫자로 입력해 주세요.'; return; } }
      let pages = null;
      if (pagesRaw !== '') { pages = Number(pagesRaw); if (!Number.isInteger(pages) || pages <= 0) { errEl.textContent = '쪽수는 1 이상의 정수로 입력해 주세요.'; return; } }
      const args = {
        p_title: title, p_author: author || null, p_publisher: publisher || null, p_isbn: isbn || null,
        p_cover_url: cover || null, p_category: category || null, p_ar_level: ar,
        p_recommended_grade: grade === '미설정' ? null : grade, p_pages: pages, p_summary: summary || null
      };
      const btn = el.querySelector('#sbxBSave'); btn.disabled = true; btn.textContent = '등록 중…';
      try {
        const { data, error } = await client.rpc('upsert_shared_book', args);
        if (error) throw error;
        await loadAll();
        closeModal('sbxBookDialog');
        say(data && data.created === false ? '이미 있는 책의 빈 정보를 채웠어요.' : '모두의 책장에 책을 등록했어요.');
        rerender();
      } catch (e) { errEl.textContent = niceError(e); btn.disabled = false; btn.textContent = '등록'; }
    };
    openDialog(el);
  }

  function bookMetaFromLocal(b) {
    const cat = b.cat === '영어책읽기' ? '영어책' : b.cat === '한글책읽기' ? '한글책' : (b.cat === '집중듣기' || b.cat === '흘려듣기') ? '듣기자료' : '학습교재';
    const cands = [b.cover].concat(Array.isArray(b.coverCandidates) ? b.coverCandidates : []).filter((u) => typeof u === 'string');
    const cover = cands.find((u) => /^https?:\/\//i.test(u)) || '';
    let grade = String(b.level || '').trim(); if (!GRADES.includes(grade)) grade = '';
    const arNum = (b.ar === '' || b.ar == null) ? NaN : Number(b.ar);
    const pages = Number(b.pages) > 0 ? Math.round(Number(b.pages)) : null;
    // 개인 정보(읽은 날짜·메모·평점·아이 정보)는 절대 넣지 않는다 — 책 메타데이터만.
    return {
      p_title: String(b.title || '').trim(),
      p_author: b.author ? String(b.author).trim() : null,
      p_publisher: b.publisher ? String(b.publisher).trim() : null,
      p_isbn: b.isbn ? String(b.isbn).trim() : null,
      p_cover_url: cover || null,
      p_category: cat,
      p_ar_level: Number.isFinite(arNum) ? Math.max(0, Math.min(20, arNum)) : null,
      p_recommended_grade: grade || null,
      p_pages: pages,
      p_summary: null
    };
  }

  function openShareModal() {
    if (!client || S.auth !== 'approved') return;
    const local = (typeof loadBooks === 'function' ? loadBooks() : []).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const el = ensureModal('sbxShareDialog');
    el.innerHTML =
      '<div class="sbx-dialoghead"><b>내 책장에서 공유하기</b><button type="button" data-sbx-close aria-label="닫기">×</button></div>' +
      '<div class="sbx-dialogbody">' +
        '<p class="sbx-note">책 제목·저자·ISBN·추천 학년·AR·쪽수·표지만 올라가요. 읽은 날짜, 메모, 아이 정보는 올리지 않아요.</p>' +
        '<p role="alert" class="sbx-error" id="sbxShareError"></p>' +
        (local.length
          ? '<div class="sbx-adminlist" id="sbxShareList">' + local.slice(0, 200).map((b, i) =>
              '<div class="sbx-adminrow sbx-share-row"><div class="sbx-adminrow-top"><b>' + E(b.title) + '</b></div>' +
              '<small class="sbx-muted">' + E([b.author || '저자 미입력', b.level || '', b.ar ? 'AR ' + b.ar : ''].filter(Boolean).join(' · ')) + '</small>' +
              '<div class="sbx-row"><button type="button" class="sbx-btn small primary" data-sbx-share="' + i + '">공유</button></div></div>').join('') + '</div>'
          : '<p class="sbx-empty">이 기기에 등록된 책이 없어요. 먼저 책을 등록해 주세요.</p>') +
      '</div>' +
      '<div class="sbx-dialogfoot"><button type="button" class="sbx-btn" data-sbx-close>닫기</button></div>';
    el.querySelectorAll('[data-sbx-close]').forEach((b) => { b.onclick = () => closeModal('sbxShareDialog'); });
    el.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('[data-sbx-share]');
      if (!btn) return;
      const b = local[Number(btn.dataset.sbxShare)];
      if (!b) return;
      const errEl = el.querySelector('#sbxShareError'); errEl.textContent = '';
      btn.disabled = true; btn.textContent = '공유 중…';
      try {
        const { data, error } = await client.rpc('upsert_shared_book', bookMetaFromLocal(b));
        if (error) throw error;
        await loadAll(); closeModal('sbxShareDialog');
        say(data && data.created === false ? '이미 있는 책의 빈 정보를 채웠어요.' : '모두의 책장에 공유했어요.');
        rerender();
      } catch (e) { errEl.textContent = niceError(e); btn.disabled = false; btn.textContent = '공유'; }
    });
    openDialog(el);
  }

  async function toggleLike(bookId) {
    if (!client || S.auth !== 'approved') return;
    const uid = myId();
    const existing = S.likes.find((l) => l.book_id === bookId && l.user_id === uid);
    try {
      let res;
      if (existing) res = await client.from('shared_book_likes').delete().eq('book_id', bookId).eq('user_id', uid);
      else res = await client.from('shared_book_likes').insert({ book_id: bookId, user_id: uid });
      if (res.error) throw res.error;
      if (existing) S.likes = S.likes.filter((l) => !(l.book_id === bookId && l.user_id === uid));
      else S.likes.push({ book_id: bookId, user_id: uid });
      rerender();
    } catch (e) { say('좋아요 처리 실패: ' + niceError(e)); }
  }

  async function saveNote(bookId, form) {
    const rating = Number(form.querySelector('[name="rating"]')?.value || 0);
    const one_liner = String(form.querySelector('[name="one_liner"]')?.value || '').trim();
    const gradeRaw = String(form.querySelector('[name="read_grade"]')?.value || '미설정');
    const review = String(form.querySelector('[name="review"]')?.value || '').trim();
    if (!(rating >= 1 && rating <= 5)) { say('별점을 선택해 주세요.'); return; }
    if (one_liner.length > 200) { say('한줄평은 200자까지 쓸 수 있어요.'); return; }
    if (review.length > 1500) { say('후기는 1500자까지 쓸 수 있어요.'); return; }
    const existing = S.notes.find((n) => n.book_id === bookId && n.user_id === myId());
    try {
      let res;
      if (existing) {
        res = await client.from('shared_book_notes').update({ rating, one_liner: one_liner || null, review: review || null, read_grade: gradeRaw === '미설정' ? null : gradeRaw }).eq('id', existing.id);
      } else {
        res = await client.from('shared_book_notes').insert({ book_id: bookId, user_id: myId(), rating, one_liner: one_liner || null, review: review || null, read_grade: gradeRaw === '미설정' ? null : gradeRaw });
      }
      if (res.error) throw res.error;
      await loadAll(); say('한줄평을 저장했어요.'); rerender();
    } catch (e) { say('한줄평 저장 실패: ' + niceError(e)); }
  }
  async function deleteNote(id) {
    if (!confirm('이 한줄평을 삭제할까요?')) return;
    try {
      const { error } = await client.from('shared_book_notes').delete().eq('id', id);
      if (error) throw error;
      await loadAll(); say('한줄평을 삭제했어요.'); rerender();
    } catch (e) { say('삭제 실패: ' + niceError(e)); }
  }
  async function deleteBook(id) {
    if (!confirm('모두의 책장에서 이 책을 삭제할까요? 한줄평과 좋아요도 함께 삭제됩니다.')) return;
    try {
      const { error } = await client.from('shared_books').delete().eq('id', id);
      if (error) throw error;
      S.brBookId = ''; await loadAll(); say('책을 삭제했어요.'); rerender();
    } catch (e) { say('삭제 실패: ' + niceError(e)); }
  }

  /* ---------- 관리자 ---------- */
  async function loadAdmin() {
    S.adminLoading = true; S.adminError = '';
    try {
      const [m, c] = await Promise.all([
        client.rpc('admin_list_members'),
        client.from('invite_codes').select('code,label,max_uses,used_count,expires_at,active,created_at').order('created_at', { ascending: false })
      ]);
      if (m.error) throw m.error;
      if (c.error) throw c.error;
      S.adminMembers = Array.isArray(m.data) ? m.data : [];
      S.adminCodes = Array.isArray(c.data) ? c.data : [];
    } catch (e) { S.adminError = niceError(e); }
    finally { S.adminLoading = false; }
  }

  function adminMembersHtml() {
    if (!S.adminMembers.length) return '<p class="sbx-muted">회원이 없어요.</p>';
    return '<div class="sbx-adminlist">' + S.adminMembers.map((m) => {
      const self = m.id === myId();
      const st = m.status;
      let btns = '';
      if (st === 'pending') btns += '<button type="button" class="sbx-btn small primary" data-sbx-admin="status" data-id="' + E(m.id) + '" data-arg="approved">승인</button><button type="button" class="sbx-btn small danger" data-sbx-admin="status" data-id="' + E(m.id) + '" data-arg="rejected">거절</button>';
      else if (st === 'approved') btns += '<button type="button" class="sbx-btn small danger" data-sbx-admin="status" data-id="' + E(m.id) + '" data-arg="banned">정지</button>';
      else if (st === 'rejected') btns += '<button type="button" class="sbx-btn small primary" data-sbx-admin="status" data-id="' + E(m.id) + '" data-arg="approved">승인</button>';
      else if (st === 'banned') btns += '<button type="button" class="sbx-btn small" data-sbx-admin="status" data-id="' + E(m.id) + '" data-arg="approved">승인</button>';
      if (!self && st === 'approved') {
        btns += m.role === 'admin'
          ? '<button type="button" class="sbx-btn small" data-sbx-admin="role" data-id="' + E(m.id) + '" data-arg="member">관리자 해제</button>'
          : '<button type="button" class="sbx-btn small" data-sbx-admin="role" data-id="' + E(m.id) + '" data-arg="admin">관리자 임명</button>';
      }
      return '<div class="sbx-adminrow"><div class="sbx-adminrow-top"><b>' + E(m.nickname) + '</b>' +
        '<span class="sbx-pill ' + statusClass(st) + '">' + E(STATUS_LABEL[st] || st) + '</span>' +
        (m.role === 'admin' ? '<span class="sbx-pill dark">관리자</span>' : '') +
        (self ? '<span class="sbx-pill gray">나</span>' : '') + '</div>' +
        '<small class="sbx-muted">신청 ' + E(fmtDate(m.created_at)) + (m.invite_code_used ? ' · 코드 ' + E(m.invite_code_used) : '') + (m.approved_at ? ' · 승인 ' + E(fmtDate(m.approved_at)) : '') + '</small>' +
        '<div class="sbx-row">' + btns + '</div></div>';
    }).join('') + '</div>';
  }

  function adminCodesHtml() {
    return '<form id="sbxCodeForm" class="sbx-form sbx-codeform">' +
        '<label>새 초대코드<input name="code" maxlength="32" placeholder="예: BOOKSSUK-2026" autocapitalize="characters" required></label>' +
        '<div class="sbx-two"><label>메모 (선택)<input name="label" maxlength="100" placeholder="가족·지인 초대"></label><label>최대 사용 횟수 (선택)<input name="max_uses" type="number" min="0" step="1" placeholder="비우면 무제한"></label></div>' +
        '<label>만료일 (선택)<input name="expires" type="date"></label>' +
        '<button type="submit" class="sbx-btn primary">초대코드 만들기</button>' +
      '</form>' +
      '<div class="sbx-adminlist">' + (S.adminCodes.length ? S.adminCodes.map((c) =>
        '<div class="sbx-adminrow"><div class="sbx-adminrow-top"><b>' + E(c.code) + '</b><span class="sbx-pill ' + (c.active ? 'green' : 'gray') + '">' + (c.active ? '사용 중' : '중지됨') + '</span></div>' +
        '<small class="sbx-muted">' + E([c.label, (c.used_count || 0) + '/' + (c.max_uses == null ? '무제한' : c.max_uses) + '회 사용', c.expires_at ? '만료 ' + fmtDate(c.expires_at) : '기한 없음'].filter(Boolean).join(' · ')) + '</small>' +
        '<div class="sbx-row"><button type="button" class="sbx-btn small" data-sbx-admin="code-toggle" data-code="' + E(c.code) + '" data-arg="' + (c.active ? '0' : '1') + '">' + (c.active ? '사용 중지' : '다시 사용') + '</button></div></div>').join('')
        : '<p class="sbx-muted">아직 초대코드가 없어요. 위에서 첫 초대코드를 만들어 보세요.</p>') + '</div>';
  }

  function renderAdminBody() {
    const body = document.getElementById('sbxAdminBody');
    if (!body) return;
    if (S.adminLoading && !S.adminMembers.length && !S.adminCodes.length) {
      body.innerHTML = '<p class="sbx-muted">불러오는 중…</p>'; return;
    }
    const pendingCount = S.adminMembers.filter((m) => m.status === 'pending').length;
    const tabs = '<div class="sbx-chips" role="tablist">' +
      '<button type="button" class="sbx-chip ' + (S.adminTab === 'members' ? 'on' : '') + '" data-sbx-admin="tab" data-arg="members" role="tab" aria-selected="' + (S.adminTab === 'members') + '">회원 승인 (' + pendingCount + ')</button>' +
      '<button type="button" class="sbx-chip ' + (S.adminTab === 'codes' ? 'on' : '') + '" data-sbx-admin="tab" data-arg="codes" role="tab" aria-selected="' + (S.adminTab === 'codes') + '">초대코드 (' + S.adminCodes.length + ')</button>' +
      '</div>';
    body.innerHTML = tabs + '<p class="sbx-error" role="alert">' + E(S.adminError || '') + '</p>' + (S.adminTab === 'codes' ? adminCodesHtml() : adminMembersHtml());
  }

  async function onAdminClick(ev) {
    const b = ev.target.closest('[data-sbx-admin]');
    if (!b) return;
    const kind = b.dataset.sbxAdmin;
    if (kind === 'tab') { S.adminTab = b.dataset.arg === 'codes' ? 'codes' : 'members'; S.adminError = ''; renderAdminBody(); return; }
    S.adminError = '';
    b.disabled = true;
    try {
      if (kind === 'status') {
        const { error } = await client.rpc('admin_set_member_status', { target_id: b.dataset.id, new_status: b.dataset.arg });
        if (error) throw error;
        say('회원 상태를 변경했어요.');
        await loadAdmin(); await loadAll();
      } else if (kind === 'role') {
        const { error } = await client.rpc('admin_set_member_role', { target_id: b.dataset.id, new_role: b.dataset.arg });
        if (error) throw error;
        say('회원 역할을 변경했어요.');
        await loadAdmin();
      } else if (kind === 'code-toggle') {
        const active = b.dataset.arg === '1';
        const { error } = await client.from('invite_codes').update({ active }).eq('code', b.dataset.code);
        if (error) throw error;
        say(active ? '초대코드를 다시 사용할 수 있게 했어요.' : '초대코드를 중지했어요.');
        await loadAdmin();
      }
    } catch (e) { S.adminError = niceError(e); }
    renderAdminBody(); rerender();
  }

  async function createInviteCode(form) {
    const val = (name) => String((form.querySelector('[name="' + name + '"]') || {}).value || '').trim();
    const code = val('code').toUpperCase();
    const label = val('label');
    const maxRaw = val('max_uses');
    const expRaw = val('expires');
    S.adminError = '';
    if (code.length < 4 || code.length > 32) { S.adminError = '초대코드는 4~32자로 입력해 주세요.'; renderAdminBody(); return; }
    let maxUses = null;
    if (maxRaw !== '') {
      const v = Number(maxRaw);
      if (!Number.isInteger(v) || v < 0) { S.adminError = '최대 사용 횟수는 0 이상의 정수로 입력해 주세요.'; renderAdminBody(); return; }
      maxUses = v;
    }
    let expires = null;
    if (expRaw) {
      const d = new Date(expRaw + 'T23:59:59+09:00');
      if (isNaN(d.getTime())) { S.adminError = '만료일을 확인해 주세요.'; renderAdminBody(); return; }
      expires = d.toISOString();
    }
    try {
      const { error } = await client.from('invite_codes').insert({ code, label: label || null, max_uses: maxUses, expires_at: expires, active: true });
      if (error) throw error;
      await loadAdmin();
      S.adminError = '';
      say('초대코드를 만들었어요: ' + code);
    } catch (e) {
      S.adminError = /duplicate key|unique constraint|23505/i.test(String((e && (e.code || e.message)) || '')) ? '이미 같은 초대코드가 있어요.' : niceError(e);
    }
    renderAdminBody();
  }

  async function openAdmin() {
    if (!S.me || S.me.role !== 'admin' || S.auth !== 'approved') { say('관리자만 열 수 있어요.'); return; }
    const el = ensureModal('sbxAdminDialog', 'sbx-admin-dialog');
    el.innerHTML = '<div class="sbx-dialoghead"><b>관리자 관리</b><button type="button" data-sbx-close aria-label="닫기">×</button></div>' +
      '<div class="sbx-dialogbody" id="sbxAdminBody"><p class="sbx-muted">불러오는 중…</p></div>';
    el.querySelector('[data-sbx-close]').onclick = () => closeModal('sbxAdminDialog');
    el.addEventListener('click', onAdminClick);
    openDialog(el);
    S.adminTab = 'members'; S.adminMembers = []; S.adminCodes = []; S.adminError = '';
    await loadAdmin(); renderAdminBody();
  }

  /* ========================================================================
   * 화면 렌더링
   * ====================================================================== */
  function connectionBadge() {
    if (S.server === 'checking') return '<span class="sbx-badge"><i class="dot wait"></i>공용 서버 연결 확인 중…</span>';
    if (S.server === 'error') return '<span class="sbx-badge warn"><i class="dot warn"></i>공용 서버 연결 안 됨</span>';
    let label = '공용 서버 연결됨 · 로그인 필요';
    if (S.auth === 'approved') label = '공용 서버 연결됨 · ' + (S.me && S.me.nickname ? S.me.nickname + ' 님' : '회원');
    else if (S.auth === 'pending') label = '공용 서버 연결됨 · 관리자 승인 대기 중';
    else if (S.auth === 'onboarding') label = '공용 서버 연결됨 · 가입 신청 필요';
    else if (S.auth === 'rejected') label = '공용 서버 연결됨 · 가입 거절됨';
    else if (S.auth === 'banned') label = '공용 서버 연결됨 · 이용 제한';
    return '<span class="sbx-badge ok"><i class="dot ok"></i>' + E(label) + '</span>';
  }

  function oauthButtons() {
    const dis = S.busy ? ' disabled' : '';
    const gWait = S.providers.google === false ? '<em>준비 중</em>' : '';
    const kWait = S.providers.kakao === false ? '<em>준비 중</em>' : '';
    return '<div class="sbx-oauth">' +
      '<button type="button" class="sbx-oauth-btn google" data-act="sbxSignIn" data-arg="google"' + dis + '><span class="sbx-oauth-ico">G</span><span>구글로 계속하기</span>' + gWait + '</button>' +
      '<button type="button" class="sbx-oauth-btn kakao" data-act="sbxSignIn" data-arg="kakao"' + dis + '><span class="sbx-oauth-ico">K</span><span>카카오로 계속하기</span>' + kWait + '</button>' +
      '</div>';
  }

  function gateCard(ctx) {
    const badge = '<div class="sbx-gate-head">' + connectionBadge() + '</div>';
    if (!S.ready || S.auth === 'loading') {
      return '<section class="sbx-card sbx-gate">' + badge + '<p class="sbx-muted">공용 서버 상태를 확인하고 있어요…</p></section>';
    }
    if (S.auth === 'error') {
      return '<section class="sbx-card sbx-gate">' + badge + '<h2>공용 서버에 연결하지 못했어요</h2>' +
        '<p class="sbx-muted">' + E(S.error || '잠시 후 다시 시도해 주세요.') + '</p>' +
        '<div class="sbx-row"><button type="button" class="sbx-btn primary" data-act="sbxRetry">다시 시도</button></div></section>';
    }
    if (S.auth === 'logged_out') {
      return '<section class="sbx-card sbx-gate">' + badge + noticeBox() +
        '<h2>로그인하고 함께 써 보세요</h2>' +
        '<p class="sbx-gate-desc">초대코드와 관리자 승인 후 <b>모두의 책장</b>·<b>커뮤니티</b>를 함께 쓸 수 있어요.<br>내 아이 독서 기록은 내 기기에만 비공개로 남아요.</p>' +
        oauthButtons() +
        '<p class="sbx-muted small">로그인하면 닉네임만 다른 회원에게 보여요. 이메일은 공개되지 않아요.</p></section>';
    }
    if (S.auth === 'onboarding') {
      return '<section class="sbx-card sbx-gate">' + badge + noticeBox() +
        '<h2>가입 신청이 필요해요</h2>' +
        '<p class="sbx-gate-desc">로그인되었어요. <b>닉네임</b>과 <b>초대코드</b>를 입력하면 관리자 승인 후 함께 쓸 수 있어요.</p>' +
        '<div class="sbx-row"><button type="button" class="sbx-btn primary" data-act="sbxOpenOnboard">닉네임 · 초대코드 입력</button><button type="button" class="sbx-btn small" data-act="sbxSignOut">로그아웃</button></div></section>';
    }
    if (S.auth === 'pending') {
      return '<section class="sbx-card sbx-gate">' + badge + noticeBox() +
        '<span class="sbx-pill amber" style="justify-self:start">승인 대기</span>' +
        '<h2>관리자 승인 대기 중이에요</h2>' +
        '<p class="sbx-gate-desc"><b>' + E((S.me && S.me.nickname) || '') + '</b> 님의 가입 신청을 관리자가 확인하고 있어요. 승인되면 모두의 책장과 커뮤니티를 함께 쓸 수 있어요.</p>' +
        '<div class="sbx-row"><button type="button" class="sbx-btn small" data-act="sbxEditNick">닉네임 변경</button><button type="button" class="sbx-btn small" data-act="sbxSignOut">로그아웃</button></div>' +
        '<button type="button" class="sbx-btn primary" data-act="sbxRetry">승인 상태 확인</button></section>';
    }
    if (S.auth === 'rejected') {
      return '<section class="sbx-card sbx-gate">' + badge + noticeBox() +
        '<span class="sbx-pill red" style="justify-self:start">가입 거절</span>' +
        '<h2>가입 신청이 거절되었어요</h2>' +
        '<p class="sbx-gate-desc">새 초대코드를 받았다면 다시 신청할 수 있어요. 궁금한 점은 관리자에게 문의해 주세요.</p>' +
        '<div class="sbx-row"><button type="button" class="sbx-btn primary" data-act="sbxOpenOnboard">다시 신청하기</button><button type="button" class="sbx-btn small" data-act="sbxSignOut">로그아웃</button></div></section>';
    }
    if (S.auth === 'banned') {
      return '<section class="sbx-card sbx-gate">' + badge + noticeBox() +
        '<span class="sbx-pill red" style="justify-self:start">이용 제한</span>' +
        '<h2>이용이 제한된 계정이에요</h2>' +
        '<p class="sbx-gate-desc">자세한 내용은 관리자에게 문의해 주세요.</p>' +
        '<div class="sbx-row"><button type="button" class="sbx-btn small" data-act="sbxSignOut">로그아웃</button></div></section>';
    }
    return '';
  }

  function gatePage(ctx) {
    const title = ctx === 'library' ? '모두의 책장' : '커뮤니티';
    const backAct = ctx === 'library' ? 'sbxBrBack' : 'co411Back';
    const localBtn = ctx === 'library' ? '<div class="sbx-center"><button type="button" class="sbx-btn small" data-act="sbxBrMode" data-arg="local">내 자료 (이 기기) 보기</button></div>' : '';
    return '<div class="sbx-page sbx-gatepage">' +
      '<div class="sbx-pagehead"><button type="button" class="sbx-btn" data-act="' + backAct + '">‹ 돌아가기</button><h1>' + title + '</h1><span class="sbx-headspace"></span></div>' +
      gateCard(ctx) + localBtn + '</div>';
  }

  function accountBar() {
    const me = S.me || {};
    return '<div class="sbx-account">' +
      '<div class="sbx-account-id"><span class="sbx-avatar">' + E(String(me.nickname || '?').slice(0, 1)) + '</span>' +
      '<div><b>' + E(me.nickname || '') + '</b><small>' + (me.role === 'admin' ? '관리자 · ' : '') + '승인된 회원</small></div></div>' +
      '<div class="sbx-account-actions">' +
        (me.role === 'admin' ? '<button type="button" class="sbx-btn small dark" data-act="sbxAdminOpen">관리자 관리</button>' : '') +
        '<button type="button" class="sbx-btn small" data-act="sbxEditNick">닉네임 변경</button>' +
        '<button type="button" class="sbx-btn small" data-act="sbxSignOut">로그아웃</button>' +
      '</div></div>';
  }

  /* ---------- 커뮤니티 ---------- */
  function filteredPosts() {
    let list = S.posts.slice();
    if (S.board !== 'all') list = list.filter((p) => p.board === S.board);
    return list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  function commentsSection(p, comments) {
    const admin = S.me && S.me.role === 'admin';
    return '<div class="sbx-comments">' +
      (comments.length ? comments.map((c) => {
        const mine = c.author_id === myId();
        return '<div class="sbx-comment" data-comment-id="' + E(c.id) + '">' +
          '<div class="sbx-comment-top"><b>' + E(nick(c.author_id)) + '</b><small>' + E(fmtTime(c.created_at)) + ((c.updated_at && c.updated_at !== c.created_at) ? ' · 수정됨' : '') + '</small></div>' +
          '<p>' + E(c.body) + '</p>' +
          ((mine || admin) ? '<div class="sbx-comment-actions"><button type="button" class="sbx-btn small" data-act="sbxCommentEdit" data-arg="' + E(c.id) + '">수정</button><button type="button" class="sbx-btn small danger" data-act="sbxCommentDelete" data-arg="' + E(c.id) + '">삭제</button></div>' : '') +
          '</div>';
      }).join('') : '<p class="sbx-muted small">첫 댓글을 남겨 보세요.</p>') +
      '<form class="sbx-comment-form" data-sbx-comment-form="' + E(p.id) + '">' +
        '<textarea name="body" maxlength="1000" rows="2" placeholder="댓글을 입력하세요 (1000자 이내)" aria-label="댓글">' + E(S.commentDrafts[p.id] || '') + '</textarea>' +
        '<button type="submit" class="sbx-btn primary small">댓글 등록</button>' +
      '</form></div>';
  }

  function postCard(p) {
    const mine = p.author_id === myId();
    const admin = S.me && S.me.role === 'admin';
    const comments = S.comments.filter((c) => c.post_id === p.id).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    const open = S.postId === p.id;
    return '<article class="sbx-card sbx-post" data-post-id="' + E(p.id) + '">' +
      '<div class="sbx-post-top"><span class="sbx-pill">' + E(boardLabel(p.board)) + '</span><span class="sbx-meta">' + E(nick(p.author_id)) + ' · ' + E(fmtTime(p.created_at)) + ((p.updated_at && p.updated_at !== p.created_at) ? ' · 수정됨' : '') + '</span></div>' +
      '<h3 class="sbx-post-title">' + E(p.title) + '</h3>' +
      '<p class="sbx-post-body' + (open ? '' : ' clamp') + '">' + E(p.body) + '</p>' +
      '<div class="sbx-post-actions">' +
        '<button type="button" class="sbx-btn small" data-act="sbxPostToggle" data-arg="' + E(p.id) + '">' + (open ? '접기' : '펼치기') + ' · 댓글 ' + comments.length + '</button>' +
        ((mine || admin) ? '<button type="button" class="sbx-btn small" data-act="sbxPostEdit" data-arg="' + E(p.id) + '">수정</button><button type="button" class="sbx-btn small danger" data-act="sbxPostDelete" data-arg="' + E(p.id) + '">삭제</button>' : '') +
      '</div>' + (open ? commentsSection(p, comments) : '') + '</article>';
  }

  function communityLive() {
    const list = filteredPosts();
    return '<div class="sbx-page sbx-community">' +
      '<div class="sbx-pagehead"><button type="button" class="sbx-btn" data-act="co411Back">‹ 돌아가기</button><h1>커뮤니티</h1><button type="button" class="sbx-btn primary" data-act="sbxPostNew">+ 글 작성</button></div>' +
      accountBar() + noticeBox() +
      '<button type="button" class="sbx-worldlink" data-act="br416Challenge"><span>🌱</span><div><b>북쑥 월드</b><small>공동 탐험 · 모임 · 개인 목표</small></div><strong>›</strong></button>' +
      '<div class="sbx-chips" role="tablist">' + BOARDS.map(([k, t]) => '<button type="button" class="sbx-chip ' + (S.board === k ? 'on' : '') + '" role="tab" aria-selected="' + (S.board === k) + '" data-act="sbxBoard" data-arg="' + k + '">' + E(t) + '</button>').join('') + '</div>' +
      '<div class="sbx-listhead"><b>' + (S.board === 'all' ? '전체 글' : E(boardLabel(S.board))) + '</b><span>' + list.length + '개</span><button type="button" class="sbx-btn small" data-act="sbxReload">새로고침</button></div>' +
      (S.dataError ? '<p class="sbx-error" role="alert">' + E(S.dataError) + '</p>' : '') +
      (S.dataLoading && !S.dataLoaded ? '<p class="sbx-muted">불러오는 중…</p>' : '') +
      (list.length ? list.map(postCard).join('') : '<section class="sbx-card"><p class="sbx-empty">아직 글이 없어요. 첫 이야기를 남겨 보세요.</p></section>') +
      '</div>';
  }

  /* ---------- 모두의 책장 ---------- */
  function filteredBooks() {
    let list = S.books.slice();
    if (S.bookCat !== '전체') list = list.filter((b) => b.category === S.bookCat);
    const q = String(S.bookQuery || '').trim().toLowerCase();
    if (q) list = list.filter((b) => [b.title, b.author, b.publisher, b.isbn].join(' ').toLowerCase().includes(q));
    if (S.bookSort === 'title') list.sort((a, b) => String(a.title).localeCompare(String(b.title), 'ko'));
    else if (S.bookSort === 'like') list.sort((a, b) => countLikes(b.id) - countLikes(a.id));
    else list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return list;
  }

  function bookCoverFor(b, big) {
    try {
      return coverImage({ id: 'sbx-' + b.id, title: b.title, author: b.author || '', isbn: b.isbn || '', cover: b.cover_url || '' }, !!big);
    } catch (_) {
      return '<span class="sbx-placeholder">📘</span>';
    }
  }

  function bookCard(b) {
    const likes = countLikes(b.id);
    const liked = S.likes.some((l) => l.book_id === b.id && l.user_id === myId());
    const notes = S.notes.filter((n) => n.book_id === b.id);
    const avg = notes.length ? (notes.reduce((a, n) => a + Number(n.rating || 0), 0) / notes.length).toFixed(1) : '';
    const tags = [b.category, b.ar_level != null ? 'AR ' + b.ar_level : '', b.recommended_grade || '', b.pages ? b.pages + '쪽' : ''].filter(Boolean);
    return '<article class="sbx-card sbx-book" data-book-id="' + E(b.id) + '">' +
      '<button type="button" class="sbx-book-main" data-act="sbxBookOpen" data-arg="' + E(b.id) + '">' +
        '<span class="sbx-book-cover">' + bookCoverFor(b, false) + '</span>' +
        '<span class="sbx-book-info"><b>' + E(b.title) + '</b>' +
        '<small>' + E([b.author, b.publisher].filter(Boolean).join(' · ') || '저자 정보 없음') + '</small>' +
        '<span class="sbx-tags">' + tags.map((t) => '<em>' + E(t) + '</em>').join('') + '</span>' +
        '<small class="sbx-note-line">' + (notes.length ? '★ ' + avg + ' · 한줄평 ' + notes.length + '개' : '아직 한줄평이 없어요') + '</small>' +
        '</span></button>' +
      '<div class="sbx-book-actions">' +
        '<button type="button" class="sbx-like' + (liked ? ' on' : '') + '" data-act="sbxLike" data-arg="' + E(b.id) + '" aria-pressed="' + liked + '">' + (liked ? '♥' : '♡') + ' 좋아요 ' + likes + '</button>' +
        '<button type="button" class="sbx-btn small" data-act="sbxBookOpen" data-arg="' + E(b.id) + '">한줄평 · 상세</button>' +
      '</div></article>';
  }

  function bookDetailView() {
    const b = S.books.find((x) => x.id === S.brBookId);
    if (!b) { S.brBookId = ''; return libraryLive(); }
    const notes = S.notes.filter((n) => n.book_id === b.id).sort((x, y) => String(y.updated_at || y.created_at).localeCompare(String(x.updated_at || x.created_at)));
    const mineNote = notes.find((n) => n.user_id === myId());
    const liked = S.likes.some((l) => l.book_id === b.id && l.user_id === myId());
    const mineBook = b.created_by === myId() || (S.me && S.me.role === 'admin');
    const admin = S.me && S.me.role === 'admin';
    const stars = (n) => '★'.repeat(Math.max(0, Math.min(5, n))) + '☆'.repeat(Math.max(0, 5 - n));
    const tags = [b.category, b.ar_level != null ? 'AR ' + b.ar_level : '', b.recommended_grade || '', b.pages ? b.pages + '쪽' : '', b.isbn ? 'ISBN ' + b.isbn : ''].filter(Boolean);
    return '<div class="sbx-page sbx-bookpage">' +
      '<div class="sbx-pagehead"><button type="button" class="sbx-btn" data-act="sbxBookBack">‹ 모두의 책장</button><h1>책 상세</h1><span class="sbx-headspace"></span></div>' +
      noticeBox() +
      '<section class="sbx-card sbx-bookdetail">' +
        '<div class="sbx-bookdetail-top"><div class="sbx-bookdetail-cover">' + bookCoverFor(b, true) + '</div>' +
          '<div class="sbx-bookdetail-meta"><h2>' + E(b.title) + '</h2>' +
            '<p class="sbx-muted">' + E([b.author, b.publisher].filter(Boolean).join(' · ') || '저자 정보 없음') + '</p>' +
            '<div class="sbx-tags">' + tags.map((t) => '<em>' + E(t) + '</em>').join('') + '</div>' +
            '<small class="sbx-muted">올린 사람 ' + E(nick(b.created_by)) + ' · ' + E(fmtTime(b.created_at)) + '</small>' +
          '</div></div>' +
        (b.summary ? '<p class="sbx-book-summary">' + E(b.summary) + '</p>' : '') +
        '<div class="sbx-row">' +
          '<button type="button" class="sbx-like big' + (liked ? ' on' : '') + '" data-act="sbxLike" data-arg="' + E(b.id) + '" aria-pressed="' + liked + '">' + (liked ? '♥' : '♡') + ' 좋아요 ' + countLikes(b.id) + '</button>' +
          (mineBook ? '<button type="button" class="sbx-btn small danger" data-act="sbxBookDelete" data-arg="' + E(b.id) + '">책 삭제</button>' : '') +
        '</div>' +
      '</section>' +
      '<section class="sbx-card"><h3>내 한줄평 ' + (mineNote ? '· 수정' : '') + '</h3>' +
        '<form id="sbxNoteForm" class="sbx-form" data-book-id="' + E(b.id) + '">' +
          '<label>별점<select name="rating">' + [5, 4, 3, 2, 1].map((v) => '<option value="' + v + '"' + (String((mineNote && mineNote.rating) || 5) === String(v) ? ' selected' : '') + '>' + '★'.repeat(v) + ' ' + v + '점</option>').join('') + '</select></label>' +
          '<label>읽은 학년 (선택)<select name="read_grade">' + ['미설정'].concat(GRADES.slice(1)).map((g) => '<option' + (((mineNote && mineNote.read_grade) || '미설정') === g ? ' selected' : '') + '>' + E(g) + '</option>').join('') + '</select></label>' +
          '<label>한줄평<input name="one_liner" maxlength="200" value="' + E((mineNote && mineNote.one_liner) || '') + '" placeholder="한 줄로 느낌을 남겨 보세요 (200자)"></label>' +
          '<details class="sbx-more"><summary>자세한 후기 (선택)</summary><label>후기<textarea name="review" maxlength="1500" rows="3" placeholder="더 자세한 후기를 남겨 보세요">' + E((mineNote && mineNote.review) || '') + '</textarea></label></details>' +
          '<button type="submit" class="sbx-btn primary">' + (mineNote ? '한줄평 수정' : '한줄평 남기기') + '</button>' +
        '</form></section>' +
      '<section class="sbx-card"><h3>회원 한줄평 <small>' + notes.length + '개</small></h3>' +
        (notes.length ? notes.map((n) => {
          const mine = n.user_id === myId();
          return '<div class="sbx-noteitem"><div class="sbx-noteitem-top"><b>' + E(nick(n.user_id)) + '</b><span class="sbx-stars" aria-label="' + E(n.rating) + '점">' + stars(Math.round(Number(n.rating) || 0)) + '</span></div>' +
            (n.one_liner ? '<p class="sbx-oneliner">' + E(n.one_liner) + '</p>' : '') +
            (n.review ? '<p class="sbx-review">' + E(n.review) + '</p>' : '') +
            '<small class="sbx-muted">' + (n.read_grade ? E(n.read_grade) + ' · ' : '') + E(fmtTime(n.updated_at || n.created_at)) + '</small>' +
            ((mine || admin) ? '<div class="sbx-row"><button type="button" class="sbx-btn small danger" data-act="sbxNoteDelete" data-arg="' + E(n.id) + '">삭제</button></div>' : '') +
            '</div>';
        }).join('') : '<p class="sbx-muted">아직 한줄평이 없어요. 첫 한줄평을 남겨 보세요.</p>') +
      '</section></div>';
  }

  function libraryLive() {
    if (S.brBookId) return bookDetailView();
    const list = filteredBooks();
    return '<div class="sbx-page sbx-library">' +
      '<div class="sbx-pagehead"><button type="button" class="sbx-btn" data-act="sbxBrBack">‹ 돌아가기</button><h1>모두의 책장</h1><button type="button" class="sbx-btn primary" data-act="sbxBookAdd">+ 책 추가</button></div>' +
      accountBar() + noticeBox() +
      '<div class="sbx-scope" role="group" aria-label="책장 범위"><button type="button" class="on" aria-pressed="true" data-act="sbxBrMode" data-arg="live">모두의 책장</button><button type="button" aria-pressed="false" data-act="sbxBrMode" data-arg="local">내 자료 (이 기기)</button></div>' +
      '<div class="sbx-tools">' +
        '<button type="button" class="sbx-btn small" data-act="sbxShareLocal">내 책장에서 공유하기</button>' +
        '<button type="button" class="sbx-btn small" data-act="sbxReload">새로고침</button>' +
        '<select data-sbx-sort aria-label="정렬"><option value="recent"' + (S.bookSort === 'recent' ? ' selected' : '') + '>최근순</option><option value="like"' + (S.bookSort === 'like' ? ' selected' : '') + '>좋아요순</option><option value="title"' + (S.bookSort === 'title' ? ' selected' : '') + '>제목순</option></select>' +
      '</div>' +
      '<form id="sbxSearchForm" class="sbx-search"><input name="q" value="' + E(S.bookQuery) + '" placeholder="도서명 · 저자 · ISBN 검색" aria-label="모두의 책장 검색"><button type="submit" class="sbx-btn primary">검색</button></form>' +
      '<div class="sbx-chips sbx-chips-wrap">' + ['전체'].concat(CATS).map((c) => '<button type="button" class="sbx-chip ' + (S.bookCat === c ? 'on' : '') + '" data-act="sbxBookCat" data-arg="' + E(c) + '">' + E(c) + '</button>').join('') + '</div>' +
      '<p class="sbx-muted small">승인된 회원 ' + Object.keys(S.profiles).length + '명 · 공유된 책 ' + S.books.length + '권 · 책 정보만 공개돼요</p>' +
      (S.dataError ? '<p class="sbx-error" role="alert">' + E(S.dataError) + '</p>' : '') +
      (S.dataLoading && !S.dataLoaded ? '<p class="sbx-muted">불러오는 중…</p>' : '') +
      (list.length ? list.map(bookCard).join('') : '<section class="sbx-card"><p class="sbx-empty">' + (S.books.length ? '조건에 맞는 책이 없어요. 검색어나 분류를 바꿔 보세요.' : '아직 공유된 책이 없어요. 첫 책을 올려 보세요.') + '</p></section>') +
      '</div>';
  }

  /* ---------- 로컬 '내 자료' 화면 보정 ---------- */
  function patchLocalHtml(html) {
    let h = String(html || '');
    h = h.replace(/<div class="br427-scope"[\s\S]*?<\/div>/, '');
    h = h.replace(/아직 회원 인증과 클라우드 서버가 연결되지 않았습니다\. 실제 회원 데이터가 연결되면 공개 동의한 자료만 표시됩니다\./g, '승인된 회원이 함께 보는 자료는 모두의 책장에서 불러옵니다.');
    h = h.replace(/공개 서버 연결 전에는 외부로 전송하지 않습니다\./g, '이 기기의 자료는 자동으로 서버에 올라가지 않아요. 모두의 책장에서 직접 공유하기로만 올려요.');
    h = h.replace(/현재는 내 기기에만 저장됩니다\./g, '내 기기에만 저장돼요. 모두의 책장에 올리려면 직접 공유하기를 눌러 주세요.');
    h = h.replace(/공유 동의 저장 · 미게시/g, '내 기기에만 저장됨');
    const head = '<div class="sbx-page sbx-localbar">' +
      '<div class="sbx-pagehead"><button type="button" class="sbx-btn" data-act="sbxBrBack">‹ 돌아가기</button><h1>모두의 책장</h1><span class="sbx-headspace"></span></div>' +
      '<div class="sbx-scope" role="group" aria-label="책장 범위"><button type="button" aria-pressed="false" data-act="sbxBrMode" data-arg="live">모두의 책장</button><button type="button" class="on" aria-pressed="true" data-act="sbxBrMode" data-arg="local">내 자료 (이 기기)</button></div>' +
      (S.auth === 'approved' ? accountBar() : '') + '</div>';
    return head + h;
  }

  /* ========================================================================
   * 액션 · 기존 화면 연결
   * ====================================================================== */
  function bookMetaListForCount() { return S.books.length; }

  if (typeof acts === 'object' && acts) {
    Object.assign(acts, {
      sbxSignIn: (p) => { signIn(p); },
      sbxRetry: async () => {
        S.notice = '';
        await loadProviders(); await refreshAuth();
        rerender();
        say(S.auth === 'pending' ? '아직 승인 대기 중이에요.' : '상태를 새로 확인했어요.');
      },
      sbxOpenOnboard: () => openOnboarding(),
      sbxEditNick: () => openNickModal(),
      sbxSignOut: () => { signOut(); },
      sbxAdminOpen: () => { openAdmin(); },
      sbxReload: () => { reloadData(true); },
      sbxBoard: (k) => { S.board = BOARDS.some(([x]) => x === k) ? k : 'all'; S.postId = ''; rerender(); },
      sbxPostToggle: (id) => { S.postId = S.postId === id ? '' : id; rerender(); },
      sbxPostNew: () => openPostModal(),
      sbxPostEdit: (id) => openPostModal(S.posts.find((p) => p.id === id)),
      sbxPostDelete: (id) => { deletePost(id); },
      sbxCommentEdit: (id) => openCommentModal(S.comments.find((c) => c.id === id)),
      sbxCommentDelete: (id) => { deleteComment(id); },
      sbxBookOpen: (id) => { S.brBookId = id; S.bookId = id; rerender(); window.scrollTo(0, 0); },
      sbxBookBack: () => { S.brBookId = ''; S.bookId = ''; rerender(); window.scrollTo(0, 0); },
      sbxBookCat: (c) => { S.bookCat = c === '전체' ? '전체' : (CATS.includes(c) ? c : '전체'); rerender(); },
      sbxBookAdd: () => openBookModal(),
      sbxLike: (id) => { toggleLike(id); },
      sbxNoteDelete: (id) => { deleteNote(id); },
      sbxBookDelete: (id) => { deleteBook(id); },
      sbxShareLocal: () => openShareModal(),
      sbxBrBack: () => {
        const to = (brReturn && brReturn !== 'br416' && views[brReturn]) ? brReturn : 'home';
        state.page = to; rerender(); window.scrollTo(0, 0);
      },
      sbxBrMode: (m) => { S.brMode = m === 'local' ? 'local' : 'live'; S.brBookId = ''; rerender(); window.scrollTo(0, 0); }
    });
  }

  let brReturn = 'home';

  /* views.community411 — 로그인/승인 전에는 게이트, 승인 후에는 실시간 커뮤니티 */
  const origCommunity = views.community411;
  views.community411 = function () {
    if (S.auth === 'approved') return communityLive();
    return gatePage('community');
  };

  /* views.br416 — 목록만 실시간 모두의 책장으로 바꾸고, 등록·상세·설정 하위 패널은 기존 화면 유지 */
  const origBr416 = views.br416;
  views.br416 = function () {
    const out = origBr416();
    const isList = typeof out === 'string' && out.indexOf('<h1>모두의 책장</h1>') >= 0;
    if (!isList) return out;
    if (S.brMode === 'local') return patchLocalHtml(out);
    if (S.auth === 'approved') return libraryLive();
    return gatePage('library');
  };

  /* 모두의 책장 진입 기록 + 카테고리 타일 필터 연결 */
  const origBrOpen = acts.br416Open;
  if (typeof origBrOpen === 'function') {
    acts.br416Open = function (arg) {
      if (state.page !== 'br416') brReturn = state.page;
      if (CATS.includes(arg)) S.bookCat = arg; else S.bookCat = '전체';
      S.brBookId = ''; S.bookQuery = '';
      if (S.brMode !== 'local') S.brMode = 'live';
      return origBrOpen(arg);
    };
  }
  const origScope = acts.br416Scope;
  if (typeof origScope === 'function') {
    acts.br416Scope = function (s) {
      if (s === 'public') { S.brMode = 'live'; S.brBookId = ''; rerender(); return; }
      return origScope(s);
    };
  }

  /* 홈 '모두의 책장' 카드의 '공개 미연결 · 내 자료' 문구를 실제 연결 상태로 교체 */
  if (window.br416 && typeof window.br416.top === 'function') {
    const origTop = window.br416.top;
    window.br416.top = function (m) {
      let html = origTop(m);
      try {
        let label = '공용 서버 연결 확인 중…';
        if (S.server === 'error') label = '공용 서버 연결 안 됨';
        else if (S.auth === 'approved') label = '함께 보는 중 · ' + ((S.me && S.me.nickname) || '회원');
        else if (S.auth === 'pending') label = '관리자 승인 대기 중';
        else if (S.auth === 'onboarding') label = '가입 신청 필요';
        else if (S.auth === 'rejected') label = '가입 거절됨';
        else if (S.auth === 'banned') label = '이용 제한';
        else if (S.auth === 'logged_out') label = '공용 서버 연결됨 · 로그인 필요';
        html = html.replace(/<small>공개 미연결 · 내 자료<\/small>/g, '<small>' + E(label) + '</small>');
      } catch (_) {}
      return html;
    };
  }

  /* ---------- 폼 제출 · 입력 · 변경 이벤트 ---------- */
  document.addEventListener('submit', (ev) => {
    const f = ev.target;
    if (!f || !f.id && !(f.dataset && f.dataset.sbxCommentForm)) return;
    if (f.dataset && f.dataset.sbxCommentForm) { ev.preventDefault(); addComment(f.dataset.sbxCommentForm, f); return; }
    if (f.id === 'sbxSearchForm') { ev.preventDefault(); const inp = f.querySelector('input[name="q"]'); S.bookQuery = inp ? String(inp.value || '').trim() : ''; rerender(); return; }
    if (f.id === 'sbxNoteForm') { ev.preventDefault(); saveNote(f.dataset.bookId, f); return; }
    if (f.id === 'sbxCodeForm') { ev.preventDefault(); createInviteCode(f); return; }
  });
  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (!t) return;
    if (t.closest && t.closest('[data-sbx-comment-form]')) {
      const pid = t.closest('[data-sbx-comment-form]').dataset.sbxCommentForm;
      if (t.name === 'body') S.commentDrafts[pid] = t.value;
    }
  });
  document.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t && t.dataset && t.dataset.sbxSort) { S.bookSort = ['recent', 'like', 'title'].includes(t.value) ? t.value : 'recent'; rerender(); }
  });

  /* ---------- 초기화 ---------- */
  async function init() {
    if (S.inited) return; S.inited = true;
    rerender(); // '공개 미연결' 문구를 바로 '연결 확인 중'으로 교체
    const urlErr = consumeUrlAuthError();
    if (urlErr) setNotice(urlErr);
    await loadProviders();
    await refreshAuth();
    if (urlErr) { setNotice(urlErr); rerender(); }
    if (client && !S.authSubscribed) {
      S.authSubscribed = true;
      try {
        client.auth.onAuthStateChange((event) => {
          if (event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') return;
          setTimeout(() => {
            refreshAuth().then(() => {
              if (S.auth === 'onboarding' && !S.onboardAutoOpened) { S.onboardAutoOpened = true; openOnboarding(); }
            });
          }, 0);
        });
      } catch (_) {}
    }
    if (S.auth === 'onboarding' && !S.onboardAutoOpened) { S.onboardAutoOpened = true; openOnboarding(); }
  }

  /* ---------- 외부에서 점검할 수 있는 진단 창구 ---------- */
  window.BookssukShared = {
    version: '1.0.0',
    config: { url: SUPABASE_URL, redirectTo: REDIRECT_TO },
    get client() { return client; },
    diag() {
      return {
        auth: S.auth, ready: S.ready, server: S.server, serverCode: S.serverCode,
        providers: { google: S.providers.google, kakao: S.providers.kakao },
        me: S.me ? { id: S.me.id, nickname: S.me.nickname, role: S.me.role, status: S.me.status } : null,
        counts: { books: S.books.length, notes: S.notes.length, likes: S.likes.length, posts: S.posts.length, comments: S.comments.length, profiles: Object.keys(S.profiles).length },
        dataLoaded: S.dataLoaded, dataError: S.dataError, notice: S.notice, error: S.error,
        ui: { brMode: S.brMode, brBookId: S.brBookId, bookCat: S.bookCat, bookQuery: S.bookQuery, board: S.board, postId: S.postId, adminTab: S.adminTab },
        hasSupabaseLib: !!(window.supabase && window.supabase.createClient), clientReady: !!client,
        assetLinks: { css: SUPPORTED_CSS, js: SUPPORTED_JS }
      };
    },
    refresh: refreshAuth, reload: () => reloadData(false),
    openOnboarding, openAdmin, openSyncAdmin: () => openAdmin(),
    _state: S
  };
  const SUPPORTED_CSS = './supabase-shared.css';
  const SUPPORTED_JS = './supabase-shared.js';

  init();
})();
