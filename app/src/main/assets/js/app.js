
// Each page instance is permanently bound to one user; switching reloads the page.
const USER_LIST_KEY='readingUsersV1', USER_ACTIVE_KEY='readingActiveUserV1';
function registeredUsers(){try{const a=JSON.parse(localStorage.getItem(USER_LIST_KEY));return Array.isArray(a)&&a.some(x=>x.id==='legacy')?a:[{id:'legacy',name:'기존 사용자'}];}catch{return [{id:'legacy',name:'기존 사용자'}];}}
const selectedUserId=sessionStorage.getItem(USER_ACTIVE_KEY)||localStorage.getItem(USER_ACTIVE_KEY)||'legacy';
const ACTIVE_USER=registeredUsers().some(x=>x.id===selectedUserId)?selectedUserId:'legacy';
const userKey=k=>ACTIVE_USER==='legacy'?k:'readingUser:'+ACTIVE_USER+':'+k;

// Versioned, lossless UTF-8 LZW blocks. Codes avoid surrogate code units.
const PACK_PREFIX='READING_LZW1:';
function packReading(text){
 const bytes=new TextEncoder().encode(text),parts=[PACK_PREFIX];
 for(let start=0;start<bytes.length;start+=48000){
  const block=bytes.subarray(start,start+48000),dict=new Map();let next=256,w='',codes=[];
  for(const byte of block){const c=String.fromCharCode(byte),wc=w+c;
   if(w===''||dict.has(wc)){w=wc;continue;}
   codes.push(w.length===1?w.charCodeAt(0):dict.get(w));dict.set(wc,next++);w=c;
  }
  if(w)codes.push(w.length===1?w.charCodeAt(0):dict.get(w));
  parts.push(String.fromCharCode(codes.length+32));
  for(let i=0;i<codes.length;i+=8000)parts.push(String.fromCharCode(...codes.slice(i,i+8000).map(n=>n+32)));
 }
 const packed=parts.join('');return packed.length<text.length?packed:text;
}
function unpackReading(text){
 if(text===null||!text.startsWith(PACK_PREFIX))return text;
 const blocks=[];let total=0;
 for(let pos=PACK_PREFIX.length;pos<text.length;){
  const count=text.charCodeAt(pos++)-32;if(count<1||pos+count>text.length)throw Error('저장 데이터 손상');
  const dict=Array.from({length:256},(_,i)=>String.fromCharCode(i));let w=dict[text.charCodeAt(pos++)-32];
  if(w===undefined)throw Error('저장 데이터 손상');const out=[w];
  for(let i=1;i<count;i++){const code=text.charCodeAt(pos++)-32;const entry=dict[code]??(code===dict.length?w+w[0]:null);if(entry===null)throw Error('저장 데이터 손상');out.push(entry);dict.push(w+entry[0]);w=entry;}
  const raw=out.join(''),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));blocks.push(bytes);total+=bytes.length;
 }
 const bytes=new Uint8Array(total);let offset=0;for(const b of blocks){bytes.set(b,offset);offset+=b.length;}
 return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}
const PACK_KEYS=new Set(['readingFutureShelf','jamsuneStyleBooks','jamsuneStyleDays','readingInputRecovery','readingFormDraft']);

const SHELF_DB_KEY='readingFutureShelf';
let shelfDb=null,shelfCache=null,shelfPending=undefined,shelfWorker=null,shelfDbError=null;
function shelfTransaction(value,readOnly=false){
 return new Promise((resolve,reject)=>{
  let tx,request;try{tx=shelfDb.transaction('shelves',readOnly?'readonly':'readwrite');const store=tx.objectStore('shelves');request=readOnly?store.get(userKey(SHELF_DB_KEY)):store.put(value,userKey(SHELF_DB_KEY));}catch(e){reject(e);return;}
  tx.oncomplete=()=>resolve(readOnly?request.result:value);
  tx.onabort=()=>reject(tx.error||Error('책장 저장이 중단되었습니다.'));tx.onerror=()=>{};
 });
}
async function initializeShelfDb(){
 try{
  shelfDb=await new Promise((resolve,reject)=>{
   const req=indexedDB.open('reading-large-bookshelves-v1',1);
   req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('shelves'))req.result.createObjectStore('shelves');};
   req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
   req.onblocked=()=>reject(Error('다른 독서기록장 창을 닫은 뒤 다시 열어 주세요.'));
  });
  const saved=await shelfTransaction(undefined,true);
  if(saved!==undefined){shelfCache=saved;}
  else{
   const legacy=unpackReading(localStorage.getItem(userKey(SHELF_DB_KEY)));
   shelfCache=legacy;
   if(legacy!==null){JSON.parse(legacy);await shelfTransaction(legacy);if(await shelfTransaction(undefined,true)!==legacy)throw Error('책장 이전 확인 실패');}
  }
  // Remove only the old shelf copy, after a successful durable read/migration.
  localStorage.removeItem(userKey(SHELF_DB_KEY));
  shelfDb.onversionchange=()=>{shelfDb.close();shelfDb=null;shelfDbError=Error('저장소가 변경되었습니다. 새로고침해 주세요.');};
 }catch(e){shelfDbError=e;if(shelfDb)shelfDb.close();shelfDb=null;shelfCache=unpackReading(localStorage.getItem(userKey(SHELF_DB_KEY)));}
}
function runShelfWrites(){
 if(shelfWorker)return shelfWorker;
 shelfWorker=(async()=>{
  while(shelfPending!==undefined){
   const value=shelfPending;
   try{await shelfTransaction(value);shelfDbError=null;if(shelfPending===value)shelfPending=undefined;}
   catch(e){shelfDbError=e;break;}
  }
 })().finally(()=>{shelfWorker=null;});
 return shelfWorker;
}
async function flushShelfWrites(){
 if(shelfPending!==undefined)await runShelfWrites();else if(shelfWorker)await shelfWorker;
 if(shelfPending!==undefined)throw shelfDbError||Error('책장 저장을 완료하지 못했습니다.');
}
const userStorage={
 getItem:k=>k===SHELF_DB_KEY?shelfCache:unpackReading(localStorage.getItem(userKey(k))),
 setItem:(k,v)=>{
  const raw=String(v);
  if(k===SHELF_DB_KEY){
   if(shelfDb){shelfCache=raw;shelfPending=raw;runShelfWrites();return;}
   // IndexedDB 를 쓸 수 없는 환경(file:// 로 연 HTML, 저장소 차단 등)에서는
   // 책장도 예전처럼 localStorage 에 압축해 저장해 기록을 잃지 않게 합니다.
   const packed=packReading(raw);if(unpackReading(packed)!==raw)throw Error('저장 압축 검증 실패');
   localStorage.setItem(userKey(k),packed);shelfCache=raw;return;
  }
  const packed=PACK_KEYS.has(k)?packReading(raw):raw;if(unpackReading(packed)!==raw)throw Error('저장 압축 검증 실패');localStorage.setItem(userKey(k),packed);
 },
 removeItem:k=>{
  if(k===SHELF_DB_KEY){
   if(shelfDb){shelfCache=null;shelfPending=null;runShelfWrites();return;}
   localStorage.removeItem(userKey(k));shelfCache=null;return;
  }
  localStorage.removeItem(userKey(k));
 }
};

function userName(u){try{return JSON.parse(localStorage.getItem(u.id==='legacy'?'readingProfile':'readingUser:'+u.id+':readingProfile'))?.name||u.name;}catch{return u.name;}}
function userPanel(){return `<section class="card"><h2>사용자 관리</h2><label class="lbl">현재 사용자</label><select id="userSelect">${registeredUsers().map(u=>`<option value="${esc(u.id)}" ${u.id===ACTIVE_USER?'selected':''}>${esc(userName(u))}</option>`).join('')}</select><button class="btn" data-act="switchUser">선택한 사용자로 전환</button><p class="muted">책장, 독서·공부 기록, 메모와 설정은 사용자별로 따로 저장됩니다. 백업은 현재 사용자 기록만 포함합니다.</p><div class="grid2"><input id="newUserName" placeholder="새 사용자 이름" aria-label="새 사용자 이름"><input id="newUserGrade" placeholder="학년 (선택)" aria-label="새 사용자 학년"></div><button class="btn primary" data-act="addUser">사용자 추가</button></section>`;}
let userSwitchRunning=false;
async function changeUser(id){
 if(userSwitchRunning||!registeredUsers().some(u=>u.id===id)||id===ACTIVE_USER)return;
 userSwitchRunning=true;flushCurrentInputs();
 try{await flushShelfWrites();}catch{userSwitchRunning=false;toast("책장 저장이 완료되지 않아 사용자 전환을 멈췄습니다.");return;}
 if(pendingWrites.size){userSwitchRunning=false;toast('저장하지 못한 내용이 있어 전환을 멈췄습니다. 백업 후 다시 시도해 주세요.');return;}
 if(backupFolder){backupDirty=true;await flushFolderBackup();while(backupRunning)await new Promise(r=>setTimeout(r,50));}
 try{sessionStorage.setItem(USER_ACTIVE_KEY,id);localStorage.setItem(USER_ACTIVE_KEY,id);location.reload();}catch{userSwitchRunning=false;toast('사용자 전환을 저장하지 못했습니다.');}
}
async function addUser(){
 const name=$('newUserName').value.trim(),grade=$('newUserGrade').value.trim();if(!name){toast('사용자 이름을 입력하세요');return;}
 const id=uid(), users=registeredUsers();
 try{localStorage.setItem('readingUser:'+id+':readingProfile',JSON.stringify({name,grade}));localStorage.setItem(USER_LIST_KEY,JSON.stringify([...users,{id,name}]));}catch{toast('저장 공간이 부족해 사용자를 추가하지 못했습니다.');return;}
 await changeUser(id);
}
const $ = id => document.getElementById(id);
const KEY_BOOK='jamsuneStyleBooks', KEY_DAY='jamsuneStyleDays', KEY_PROFILE='readingProfile',
      KEY_ICONS='readingIcons', KEY_NL='readingNlKey', KEY_DRAFT='readingFormDraft';
const BASE_CATS = [
  {key:'영어책읽기', label:'영어책', reading:true,  icon:'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PHRleHQgeD0iMzIiIHk9IjUwIiBmb250LXNpemU9IjQ5IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj7wn4e68J+HuDwvdGV4dD48L3N2Zz4='},
  {key:'한글책읽기', label:'한글책', reading:true,  icon:'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PHRleHQgeD0iMzIiIHk9IjUwIiBmb250LXNpemU9IjQ5IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj7wn4ew8J+HtzwvdGV4dD48L3N2Zz4='},
  {key:'집중듣기',   label:'집중듣기', reading:false, icon:'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PHRleHQgeD0iMzIiIHk9IjUwIiBmb250LXNpemU9IjQ5IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj7wn46nPC90ZXh0Pjwvc3ZnPg=='},
  {key:'흘려듣기',   label:'흘려듣기', reading:false, icon:'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PHRleHQgeD0iMzIiIHk9IjUwIiBmb250LXNpemU9IjQ5IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj7ilrbvuI88L3RleHQ+PC9zdmc+'}
];
let CATS = BASE_CATS.slice(); // 기본 분류 + 마이에서 만든 기록 항목 (rebuildCats로 갱신)
const ICON_SLOTS = [...CATS.map(c => ({key:c.key, label:c.label, def:c.icon})), {key:'stats', label:'독서통계', def:'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCA2NCA2NCI+PHRleHQgeD0iMzIiIHk9IjUwIiBmb250LXNpemU9IjQ5IiB0ZXh0LWFuY2hvcj0ibWlkZGxlIj7wn5OKPC90ZXh0Pjwvc3ZnPg=='}];
const catOf = k => CATS.find(c => c.key === k);
const PASTEL_PALETTES = [
  { bg: '#FCE7F3', border: '#F9A8D4', text: '#831843', sub: '#BE185D' }, // 파스텔 핑크
  { bg: '#E0F2FE', border: '#7DD3FC', text: '#0C4A6E', sub: '#0369A1' }, // 파스텔 스카이
  { bg: '#DCFCE7', border: '#86EFAC', text: '#14532D', sub: '#15803D' }, // 파스텔 민트
  { bg: '#FEF3C7', border: '#FCD34D', text: '#78350F', sub: '#B45309' }, // 파스텔 옐로우
  { bg: '#EDE9FE', border: '#C4B5FD', text: '#4C1D95', sub: '#6D28D9' }, // 파스텔 라벤더
  { bg: '#FFEDD5', border: '#FDBA74', text: '#7C2D12', sub: '#C2410C' }, // 파스텔 피치
  { bg: '#CCFBF1', border: '#5EEAD4', text: '#134E4A', sub: '#0F766E' }, // 파스텔 틸
  { bg: '#F1F5F9', border: '#CBD5E1', text: '#1E293B', sub: '#475569' }  // 파스텔 블루그레이
];

function wrapCoverTitle(title, maxChars = 7, maxLines = 4) {
  const clean = String(title || '제목 없음').trim() || '제목 없음';
  const lines = [];
  let current = '';
  for (const ch of clean) {
    if (ch === '\n') {
      if (current) lines.push(current);
      current = '';
      continue;
    }
    current += ch;
    if (current.length >= maxChars) {
      lines.push(current);
      current = '';
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines && clean.length > lines.join('').length) {
    lines[maxLines - 1] = lines[maxLines - 1].slice(0, Math.max(1, maxChars - 1)) + '…';
  }
  return lines;
}

function pastelCoverDataUrl(b) {
  const title = String(b?.title || '제목 없음').trim() || '제목 없음';
  let hash = 0;
  for (let i = 0; i < title.length; i++) {
    hash = ((hash << 5) - hash + title.charCodeAt(i)) | 0;
  }
  const pal = PASTEL_PALETTES[Math.abs(hash) % PASTEL_PALETTES.length];
  const lines = wrapCoverTitle(title, 7, 4);
  const fontSize = lines.length <= 2 ? 15 : lines.length === 3 ? 13.5 : 12;
  const lineHeight = fontSize * 1.32;
  const totalHeight = lines.length * lineHeight;
  const startY = (168 - totalHeight) / 2 + fontSize * 0.85;

  const escXml = s => String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const textNodes = lines.map((line, idx) =>
    `<text x="62" y="${(startY + idx * lineHeight).toFixed(1)}" text-anchor="middle" font-family="'Gowun Batang','Malgun Gothic',sans-serif" font-size="${fontSize}" font-weight="700" fill="${pal.text}">${escXml(line)}</text>`
  ).join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="168" viewBox="0 0 120 168">
    <rect width="120" height="168" rx="6" fill="${pal.bg}"/>
    <rect x="0" y="0" width="8" height="168" fill="${pal.border}" opacity="0.65"/>
    <rect x="13" y="10" width="97" height="148" rx="4" fill="none" stroke="${pal.border}" stroke-width="1.2"/>
    ${textNodes}
  </svg>`;

  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

const FALLBACK = pastelCoverDataUrl({ title: '독서 기록장' });

const pendingWrites = new Map();
const read = (k, d) => { try { return JSON.parse(pendingWrites.has(k)?pendingWrites.get(k):userStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => {
  const json=JSON.stringify(v); pendingWrites.set(k,json);
  try { userStorage.setItem(k,json); if(userStorage.getItem(k)!==json)throw Error('verify'); pendingWrites.delete(k); notifySaved(); return true; }
  catch { showSaveStatus('저장 실패 · 현재 화면을 닫지 마세요. 공간을 확보하면 자동 재시도합니다.'); return false; }
};
function retryPendingWrites(){
  for(const [k,json] of pendingWrites){try{userStorage.setItem(k,json);if(userStorage.getItem(k)===json)pendingWrites.delete(k);}catch{}}
  if(!pendingWrites.size)notifySaved();
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const uid = () => (crypto.randomUUID?.() || String(Date.now() + Math.random()));
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const todayStr = () => ymd(new Date());
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
const fmtMin = m => { m = Math.round(m) || 0; const h = Math.floor(m / 60), r = m % 60; return (h ? h + '시간 ' : '') + (r || !h ? r + '분' : ''); };
const normCat = v => CATS.some(c => c.key === v) ? v : v === '한글책' || v === '한글책읽기' ? '한글책읽기' : v === '집중듣기' ? '집중듣기' : v === '흘려듣기' ? '흘려듣기' : '영어책읽기';
const SHARED_ICONS_KEY='readingSharedMenuIconsV1';
function sharedIcons(){
 const raw=localStorage.getItem(SHARED_ICONS_KEY);
 if(raw!==null){try{return JSON.parse(raw)||{};}catch(e){return {};}}
 const initial=read(KEY_ICONS,{});
 localStorage.setItem(SHARED_ICONS_KEY,JSON.stringify(initial));
 return initial;
}
function saveSharedIcon(key,value){
 const m=sharedIcons();if(value===undefined)delete m[key];else m[key]=value;
 try{localStorage.setItem(SHARED_ICONS_KEY,JSON.stringify(m));render();toast('모든 사용자에게 메뉴 설정을 적용했습니다');}
 catch(e){toast('이미지 저장 공간이 부족합니다. 더 작은 사진을 선택해 주세요.');}
}
const iconSrc = key => {const m=sharedIcons();return m[key]===null?'':m[key] || (ICON_SLOTS.find(s=>s.key===key)||{}).def || customIconSrc(key);};
function menuIconHtml(key,label,style=''){
 const src=iconSrc(key);return src?`<img src="${esc(src)}" alt="${esc(label)}" style="${style}">`:`<span class="menu-text-only">${esc(label)}</span>`;
}

const DOMAINS = ['문학','사회','과학','수학','역사','예술','생활·기타'];
let state = { page:'home', date:todayStr(), filterCat:'전체', searchCat:'영어책읽기', q:'', draft:null, pickCat:null, period:'month', statDate:todayStr(), lastResults:[], nlNote:'', recCat:'', myView:'settings', booksGrid:false, studyOpen:false };
{ const saved = read(KEY_DRAFT, null); if (saved) { state.q = saved.q || ''; state.searchCat = saved.searchCat || state.searchCat; state.draft = saved.draft || null; } }

/* ---------- 표지: ISBN 보존 및 이미지 실패 시 다음 출처 사용 ---------- */
function normalizeIsbn(value) {
  const n = String(value || '').replace(/^ISBN(?:-1[03])?\s*:?\s*/i, '').replace(/[\s-]/g, '').toUpperCase();
  if (/^97[89]\d{10}$/.test(n)) {
    const sum = [...n.slice(0,12)].reduce((v,c,i) => v + Number(c) * (i % 2 ? 3 : 1), 0);
    return (10 - sum % 10) % 10 === Number(n[12]) ? n : '';
  }
  if (/^\d{9}[\dX]$/.test(n) && [...n].reduce((v,c,i) => v + (c === 'X' ? 10 : Number(c)) * (10-i), 0) % 11 === 0) {
    const base = '978' + n.slice(0,9);
    const sum = [...base].reduce((v,c,i) => v + Number(c) * (i % 2 ? 3 : 1), 0);
    return base + (10 - sum % 10) % 10;
  }
  return '';
}
function extractIsbn(value) {
  const direct = normalizeIsbn(value); if (direct) return direct;
  const parts = String(value || '').match(/97[89](?:[\s-]?\d){10}|\b\d{9}[\dX]\b/gi) || [];
  return parts.map(normalizeIsbn).find(Boolean) || '';
}
function safeCover(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  if (/^data:image\/(png|jpeg|webp|gif|svg\+xml);/i.test(s)) return s;
  const normalized = s.startsWith('//') ? 'https:' + s : s.replace(/^http:\/\//i, 'https://');
  try {
    const u = new URL(normalized);
    return u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
}
const coverCache = new Map();
function coverKey(b) { return normalizeIsbn(b.isbn) || b.id || b.title + '|' + (b.author || ''); }
function coverUrls(b) {
  const isbn = normalizeIsbn(b.isbn);
  const direct = safeCover(b.cover || b.coverUrl || b.image || b.thumbnail);
  const urls = [
    direct.startsWith('data:') ? direct : '',
    direct,
    coverCache.get(coverKey(b)),
    ...(b.coverCandidates || [])
  ];
  if (isbn) {
    urls.push('https://contents.kyobobook.co.kr/sih/fit-in/200x0/pdt/' + isbn + '.jpg');
    urls.push('https://covers.openlibrary.org/b/isbn/' + isbn + '-M.jpg?default=false');
  }
  if (b.coverGoogle) urls.push('https://books.google.com/books/content?id=' + b.coverGoogle + '&printsec=frontcover&img=1&zoom=1');
  return [...new Set(urls.map(safeCover).filter(Boolean))];
}
function coverFields(b) {
  return {
    isbn: normalizeIsbn(b.isbn),
    cover: safeCover(b.cover) || coverCache.get(coverKey(b)) || '',
    coverCandidates: coverUrls(b)
  };
}
function coverImage(b, big = false) {
  const urls = coverUrls(b);
  const pastelFallback = pastelCoverDataUrl(b);
  const hasUrl = urls.length > 0;
  return `<img class="cov${big ? ' big' : ''}${hasUrl ? '' : ' is-pastel-fallback'}" src="${esc(hasUrl ? urls[0] : pastelFallback)}" data-cover-key="${esc(coverKey(b))}" data-cover-title="${esc(b.title || '')}" data-cover-urls="${esc(JSON.stringify(urls))}" data-cover-index="0" referrerpolicy="no-referrer" alt="${esc(b.title || '책 표지')}" title="${hasUrl ? '책 표지' : '기본 표지 (링크 없음)'}">`;
}
const coverTimers = new WeakMap();
function applyPastelFallback(img) {
  clearTimeout(coverTimers.get(img));
  const title = img.dataset.coverTitle || img.alt || '제목 없음';
  img.src = pastelCoverDataUrl({ title });
  img.classList.add('is-pastel-fallback');
  img.alt = title;
  img.title = '표지 링크가 없거나 불러올 수 없어 기본 표지로 전환되었습니다.';
}
function armCover(img) {
  clearTimeout(coverTimers.get(img));
  if (!img.src.startsWith('data:')) {
    coverTimers.set(img, setTimeout(() => {
      if (img.isConnected && !img.complete) nextCover(img);
    }, 8000));
  }
}
function nextCover(img) {
  clearTimeout(coverTimers.get(img));
  const urls = JSON.parse(img.dataset.coverUrls || '[]');
  if (coverCache.get(img.dataset.coverKey) === img.src) coverCache.delete(img.dataset.coverKey);
  const i = Number(img.dataset.coverIndex || 0) + 1;
  img.dataset.coverIndex = String(i);
  if (i < urls.length) {
    img.classList.remove('is-pastel-fallback');
    img.src = urls[i];
    armCover(img);
  } else {
    applyPastelFallback(img);
  }
}
function coverLoaded(img) {
  clearTimeout(coverTimers.get(img));
  if (img.src.startsWith('data:image/svg+xml')) {
    img.classList.add('is-pastel-fallback');
    return;
  }
  // 교보의 '이미지 없음' 응답도 HTTP 200이므로 알려진 기본 이미지 크기를 걸러냅니다.
  const missingKyobo = img.src.startsWith('https://contents.kyobobook.co.kr/sih/fit-in/200x0/pdt/') && img.naturalWidth === 200 && img.naturalHeight === 187;
  if (img.naturalWidth < 10 || img.naturalHeight < 10 || missingKyobo) {
    nextCover(img);
    return;
  }
  img.classList.remove('is-pastel-fallback');
  coverCache.set(img.dataset.coverKey, img.src);
}
function mountCovers(root = document) {
  root.querySelectorAll('img[data-cover-key]').forEach(img => {
    if (img.complete) {
      if (img.naturalWidth > 0) coverLoaded(img);
      else nextCover(img);
    } else {
      armCover(img);
    }
  });
}
async function fetchBookData(url) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 10000);
  try { const r = await fetch(url, { signal: controller.signal }); if (!r.ok) throw Error('http:' + r.status); return await r.json(); }
  finally { clearTimeout(timer); }
}

/* ---------- 데이터 ---------- */
function cleanBookTitle(title) {
  return String(title || '')
    .replace(/\[(?:J|JK|JD)\s*(?:10|[0-9])\]/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
function extractStageFromTitle(b) {
  const rawTitle = String(b.title || '');
  const jk = rawTitle.match(/\[JK\s*(10|[0-9])\]/i);
  const j = rawTitle.match(/\[J\s*(10|[0-9])\]/i);
  const level = b.level || (jk ? 'JK' + Number(jk[1]) : j ? 'J' + Number(j[1]) : '');
  return { ...b, level, title: cleanBookTitle(rawTitle) };
}
function loadBooks() {
  return read(KEY_BOOK, []).map(b => ({
    ...b, isbn: normalizeIsbn(b.isbn), coverCandidates: Array.isArray(b.coverCandidates) ? b.coverCandidates : [],
    id: String(b.id || uid()), title: b.title || '제목 없음', author: b.author || '', cover: b.cover || '',
    cat: normCat(b.cat || b.recordType || b.language), pages: Number(b.pages) || 0, ar: b.ar ?? '',
    score: Number(b.score ?? b.rating) || 0, date: b.date || '', memo: b.memo || ''
  }));
}
const saveBooks = list => write(KEY_BOOK, list);
function loadDays() {
  return read(KEY_DAY, []).filter(d => d && d.date).map(d => {
    const cats = {};
    CATS.forEach(c => { const x = d.categories?.[c.key] || {}; cats[c.key] = { hours: Number(x.hours) || 0, minutes: Number(x.minutes) || 0, items: Array.isArray(x.items) ? x.items.map(String) : [] }; });
    return { date: d.date, categories: cats, studies: Array.isArray(d.studies)?d.studies:[] };
  });
}
const saveDays = list => write(KEY_DAY, list);
const blankDay = date => ({ date, categories: Object.fromEntries(CATS.map(c => [c.key, { hours:0, minutes:0, items:[] }])) });
const getDay = date => loadDays().find(d => d.date === date) || blankDay(date);
function updateDay(date, fn) {
  const days = loadDays(); let d = days.find(x => x.date === date);
  if (!d) { d = blankDay(date); days.push(d); }
  fn(d); saveDays(days);
}
const profile = () => ({ name:'우리 아이', grade:'', ...read(KEY_PROFILE, {}) });
function setBrand() { const p = profile(), el = $('brand'); if (el) el.textContent = p.name + (p.grade ? ' · ' + p.grade : ''); }

/* ---------- 기간 집계 ---------- */
function range(period, anchor) {
  const d = new Date(anchor + 'T00:00:00'); let a, z;
  if (period === 'week') { a = new Date(d); a.setDate(d.getDate() - ((d.getDay() + 6) % 7)); z = new Date(a); z.setDate(a.getDate() + 6); }
  else if (period === 'month') { a = new Date(d.getFullYear(), d.getMonth(), 1); z = new Date(d.getFullYear(), d.getMonth() + 1, 0); }
  else { a = new Date(d.getFullYear(), 0, 1); z = new Date(d.getFullYear(), 11, 31); }
  return [ymd(a), ymd(z)];
}
function summarize(period, anchor) {
  const [a, z] = range(period, anchor);
  const days = loadDays().filter(d => d.date >= a && d.date <= z);
  const byId = Object.fromEntries(loadBooks().map(b => [b.id, b]));
  const res = {};
  CATS.forEach(c => { res[c.key] = { minutes:0, ids:new Set() }; });
  days.forEach(d => CATS.forEach(c => { const x = d.categories[c.key]; res[c.key].minutes += x.hours * 60 + x.minutes; x.items.forEach(id => { if (byId[id]) res[c.key].ids.add(id); }); }));
  let readBooks = 0, readPages = 0, minutes = 0;
  CATS.forEach(c => {
    const ids = [...res[c.key].ids];
    res[c.key].books = ids.length;
    res[c.key].pages = c.reading ? ids.reduce((s, id) => s + (byId[id].pages || 0), 0) : 0;
    minutes += res[c.key].minutes;
    if (c.reading) { readBooks += ids.length; readPages += res[c.key].pages; }
  });
  return { a, z, res, minutes, readBooks, readPages };
}

/* ---------- 화면: 홈 ---------- */
/* 메인: 달력(기록한 날에 노란 동그라미) + 어제 기록 요약과 표지 */

function bookLevelPrefix(b,cat){
 if(cat==='영어책읽기'||cat==='집중듣기'){const ar=actualBookAR(b),j=personalJLevel(b),label=ar!==null?String(ar):(j!=='미분류'?j:'');return label?`<span class="book-level">[${esc(label)}]</span>`:'';}
 const level=cat==='한글책읽기'?b.level:'';
 return level&&!['미분류','단계 미입력','JK-','J-'].includes(level)?`<span class="book-level">[${esc(level)}]</span>`:'';
}
function bookGroups(list,cat,unlink=false){
 if(!list.length)return '<p class="muted">기록 없음</p>';
 const groups=[];
 for(let start=0;start<list.length;start+=5){const part=list.slice(start,start+5);
 groups.push(`<div class="book-group"><div class="home-cover-strip">${part.map((b,i)=>`<button class="home-cover-button" data-book-info="${esc(b.id)}" aria-label="${esc(b.title)} 상세 정보">${coverImage(b)}<span>${start+i+1}</span></button>`).join('')}</div><ol class="home-title-list" start="${start+1}">${part.map(b=>`<li><button data-book-info="${esc(b.id)}">${bookLevelPrefix(b,cat)} ${esc(b.title)}</button><span class="home-book-meta">${[(['영어책읽기','한글책읽기'].includes(cat)&&b.pages)?b.pages+'쪽':'',b.score?b.score+'점':''].filter(Boolean).map(esc).join(' · ')}</span>${unlink?`<button class="btn small" data-act="unlink" data-arg="${esc(cat)}|${esc(b.id)}">삭제</button>`:''}</li>`).join('')}</ol></div>`);
 }return groups.join('');
}

function viewHome() {
  const anc = state.homeAnchor || todayStr(), today = todayStr();
  const dt = new Date(anc + 'T00:00:00'), y = dt.getFullYear(), m = dt.getMonth();
  const eff = effectiveDates(), books = loadBooks(), days = loadDays();
  const yd = addDays(today, -1), selDay = state.homeDay || yd;
  const rec = new Set(books.map(b => eff(b)).filter(Boolean));
  days.forEach(d => { if ((d.studies||[]).length || CATS.some(c => d.categories[c.key].items.length || d.categories[c.key].hours || d.categories[c.key].minutes)) rec.add(d.date); });
  const first = new Date(y, m, 1).getDay(), last = new Date(y, m + 1, 0).getDate();
  const cells = [...Array(first).fill(null), ...Array.from({ length: last }, (_, i) => i + 1)];
  const grid = cells.map(d => {
    if (!d) return '<span class="cal-empty"></span>';
    const k = `${y}-${pad(m + 1)}-${pad(d)}`, wd = new Date(y, m, d).getDay(), has = rec.has(k);
    const cls = ['cal-day', has ? 'has' : '', k === selDay ? 'sel' : '', k === today ? 'today' : '', wd === 0 ? 'sun' : wd === 6 ? 'sat' : ''].filter(Boolean).join(' ');
    return `<button type="button" class="${cls}" data-act="goDay" data-arg="${k}" aria-label="${m + 1}월 ${d}일${has ? ' · 기록 있음' : ''}"><span>${d}</span>${has ? '<i></i>' : ''}</button>`;
  }).join('');

  const dc = (d, k) => getDay(d).categories[k] || { hours: 0, minutes: 0, items: [] };
  const yb = books.filter(b => eff(b) === selDay);
  const tile = c => {
    if (c.reading) { const list = yb.filter(b => b.cat === c.key); return `<b>${bookPages(list).toLocaleString()}쪽</b><span class="tile-sub">${list.length}권</span>`; }
    const [h, mm] = shownTime(dc(selDay, c.key), c.key, selDay);
    return `<b>${fmtMin(h * 60 + mm)}</b>`;
  };

  const curY = new Date().getFullYear();
  const recYears = [...rec].map(d => Number(String(d).slice(0, 4))).filter(n => n > 1990 && n < 2100);
  const minY = Math.min(curY - 5, y, ...(recYears.length ? recYears : [curY]));
  const maxY = Math.max(curY + 1, y, ...(recYears.length ? recYears : [curY]));
  const ymOptions = [];
  for (let yy = maxY; yy >= minY; yy--) {
    for (let mm = 12; mm >= 1; mm--) {
      const val = `${yy}-${pad(mm)}`;
      ymOptions.push(`<option value="${val}"${yy === y && mm === m + 1 ? ' selected' : ''}>${yy}년 ${mm}월</option>`);
    }
  }
  const dayMins = CATS.reduce((sum, c) => { const t = shownTime(dc(selDay, c.key), c.key, selDay); return sum + t[0] * 60 + t[1]; }, 0) + studyMinutes(getDay(selDay));
  const selDt = new Date(selDay + 'T00:00:00');
  const dayLabel = `${selDt.getMonth() + 1}월 ${selDt.getDate()}일 (${'일월화수목금토'[selDt.getDay()]})`;
  const covers = cat => bookGroups(yb.filter(b => b.cat === cat), cat);

  return `
  <section class="card">
    <div class="cal-head">
      <button type="button" class="icon-btn" data-act="homeShift" data-arg="-1" aria-label="지난달">‹</button>
      <div class="home-ym-wrap"><select id="homeYmPick" class="home-ym-select" aria-label="년도 및 월 선택">${ymOptions.join('')}</select></div>
      <button type="button" class="icon-btn" data-act="homeShift" data-arg="1" aria-label="다음달">›</button>
    </div>
    <div class="cal-week">${'일월화수목금토'.split('').map((w, i) => `<span class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${w}</span>`).join('')}</div>
    <div class="cal-grid">${grid}</div>
  </section>
  <section class="card">
    <div class="day-head">
      <div><b class="day-title">${dayLabel}</b>${selDay === today ? '<span class="tag">오늘</span>' : ''}</div>
      <button type="button" class="btn tiny ghost" data-act="go" data-arg="records">기록 입력</button>
    </div>
    <div class="tile-grid">
      ${CATS.map(c => `<button type="button" class="tile" data-act="cat" data-arg="${esc(c.key)}">${iconSrc(c.key) ? menuIconHtml(c.key, '', 'width:26px;height:26px;object-fit:contain') : ''}<span class="tile-lb">${esc(TILE_LABEL[c.key] || c.label)}</span>${tile(c)}</button>`).join('')}
    </div>
    ${dayMins ? timeSummary(selDay) : ''}
    ${(() => {
      const mins = c => shownTime(dc(selDay, c.key), c.key, selDay).reduce((s, v, i) => s + v * (i === 0 ? 60 : 1), 0);
      const filled = CATS.filter(c => yb.some(b => b.cat === c.key) || mins(c) || photosOf(selDay, c.key).length);
      const empty = CATS.filter(c => !filled.includes(c));
      return filled.map(c => {
        const canFold = c.key !== '흘려듣기';
        const folded = canFold && !!(state.homeFolded && state.homeFolded[c.key]);
        const toggleBtn = canFold
          ? `<button type="button" class="cover-toggle-btn" data-act="toggleHomeFold" data-arg="${esc(c.key)}">${folded ? '목록 펼치기' : '표지만 보기'}</button>`
          : '';
        return `<section class="home-category${folded ? ' covers-only' : ''}"><h2><span>${esc(c.label)}${toggleBtn}</span><span class="sector-time">${fmtMin(mins(c))}</span></h2><div class="home-category-body">${covers(c.key)}</div></section>`;
      }).join('') + (empty.length ? `<p class="muted" style="margin-top:10px">기록 없는 항목 · ${empty.map(c => esc(c.label)).join(' · ')}</p>` : '');
    })()}
    ${studyRows(getDay(selDay), true).filter(x => (Number(x.hours) || 0) * 60 + (Number(x.minutes) || 0) || String(x.memo || '').trim()).map(x => `<section class="home-category"><h2><span>${esc(x.title || '공부 내용')}</span><span class="sector-time">${fmtMin((Number(x.hours) || 0) * 60 + (Number(x.minutes) || 0))}</span></h2><div class="home-category-body"><p class="muted">${esc(x.memo || '')}</p></div></section>`).join('')}
  </section>`;
}

/* ---------- 기록 사진 ---------- */
const KEY_PHOTO = 'readingPhotos'; // { "날짜|분류": [사진 주소, ...] }
const readPhotos = () => read(KEY_PHOTO, {});
const photosOf = (date, cat) => readPhotos()[date + '|' + cat] || [];
async function photoDataUrl(file, max = 800) {
  const u = URL.createObjectURL(file), img = new Image();
  img.src = u; await img.decode();
  const r = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * r); c.height = Math.round(img.naturalHeight * r);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(u);
  return c.toDataURL('image/jpeg', 0.7);
}

/* ---------- 듣기 시간: 책 등록·수정의 듣기 시간을 매일 기록에 자동 반영 ---------- */
const listenCat = k => { if (k === '집중듣기' || k === '흘려듣기') return true; const c = CATS.find(x => x.key === k); return !!(c && c.custom && !c.reading); };
function listenOn(date, cat) {
  const eff = effectiveDates();
  return loadBooks().filter(b => b.cat === cat && eff(b) === date).reduce((t, b) => t + (Number(b.listenMin) || 0), 0);
}
// 매일 화면에 보이는 시간 = 직접 입력한 시간 + 책에서 넣은 듣기 시간
function shownTime(x, cat, date) {
  const t = x.hours * 60 + x.minutes + (listenCat(cat) ? listenOn(date, cat) : 0);
  return [Math.floor(t / 60), t % 60];
}

/* ---------- 마이: 사용자 메뉴 (홈 바로가기 · 다른 데이터 연결) ---------- */
function applyDayTime(cat, h, m) {
  if (listenCat(cat)) {
    // 입력한 전체 시간에서 책에서 들어온 듣기 시간을 뺀 값만 직접 입력으로 저장합니다.
    const manual = Math.max(0, h * 60 + m - listenOn(state.date, cat));
    updateDay(state.date, d => { d.categories[cat].hours = Math.floor(manual / 60); d.categories[cat].minutes = manual % 60; });
  } else {
    updateDay(state.date, d => { d.categories[cat].hours = Math.max(0, h); d.categories[cat].minutes = Math.max(0, Math.min(59, m)); });
  }
}
function stepTime(cat, field, delta) {
  const hEl = document.querySelector('[data-cat="' + cat + '"][data-time="hours"]');
  const mEl = document.querySelector('[data-cat="' + cat + '"][data-time="minutes"]');
  if (!hEl || !mEl) return;
  let h = Number(hEl.value) || 0, m = Number(mEl.value) || 0;
  if (field === 'h' || field === 'hours') h = Math.max(0, Math.min(24, h + delta));
  else m = Math.max(0, Math.min(59, m + delta * 5));
  applyDayTime(cat, h, m);
  render();
}

const KEY_MENU = 'readingMenus';
const MENU_TYPES = [['cat-book','매일 메뉴 · 책·교재형 (권수·시간)'], ['cat-time','매일 메뉴 · 시간형 (시간·분)'], ['books','읽은 책 분류 바로가기'], ['stats','독서통계 바로가기'], ['records','매일 기록 바로가기'], ['search','책 등록 바로가기'], ['url','외부 링크']];
// 기록 항목(마이에서 만든 메뉴)은 분류로 등록되어 매일 기록·통계·상단 메뉴에 자동으로 나옵니다.
function rebuildCats() {
  const custom = loadMenus().filter(m => m.type === 'cat-book' || m.type === 'cat-time')
    .map(m => ({ key: 'm:' + m.id, label: m.label, reading: m.type === 'cat-book', icon: m.icon || '🔗', custom: true,group:m.group }));
  CATS = [...BASE_CATS, ...custom];
  custom.forEach(c => { TILE_LABEL[c.key] = c.label; });
  // 하단 메뉴에 표시하기로 한 메뉴는 하단 메뉴 항목으로도 추가합니다.
  Object.keys(NAV_DEF).filter(k => k.startsWith('n:')).forEach(k => delete NAV_DEF[k]);
  loadMenus().filter(m => m.nav !== false).forEach(m => { NAV_DEF['n:' + m.id] = { label: m.label, icon: m.icon || '' }; });
}
function customIconSrc(key) {
  const c = CATS.find(x => x.key === key), ic = String(c?.icon || '🔗');
  if (ic.startsWith('data:')) return ic;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="20" fill="#eef2ff"/><text x="48" y="64" font-size="50" text-anchor="middle">${ic.replace(/[<&]/g, '')}</text></svg>`);
}
const loadMenus = () => read(KEY_MENU, []);
const menuIcon = (x, size = 28) => String(x.icon || '').startsWith('data:')
  ? `<img src="${esc(x.icon)}" alt="" style="width:${size}px;height:${size}px;object-fit:contain;border-radius:8px;flex:0 0 ${size}px">`
  : `<span style="font-size:${size - 6}px;line-height:1">${esc(x.icon || '🔗')}</span>`;
const menuTargetLabel = x => x.type === 'books' ? '읽은 책 · ' + (catOf(x.arg)?.label || '') : x.type === 'url' ? x.arg : ((MENU_TYPES.find(t => t[0] === x.type) || [])[1] || '');
function menuGo(id) {
  const x = loadMenus().find(m => m.id === id); if (!x) return;
  if (x.type === 'url') {
    if (window.AndroidBridge && typeof window.AndroidBridge.openUrl === 'function') { window.AndroidBridge.openUrl(x.arg); return; }
    window.open(x.arg, '_blank', 'noopener'); return;
  }
  if (x.type === 'books' || x.type === 'cat-book' || x.type === 'cat-time') { state.filterCat = x.type === 'books' ? x.arg : 'm:' + x.id; state.page = 'books'; }
  else state.page = x.type;
  render(); window.scrollTo(0, 0);
}
function menuRowHtml() {
  const list = loadMenus(); if (!list.length) return '';
  return `<section class="card"><div style="display:flex;gap:9px;flex-wrap:wrap;justify-content:center">${list.map(x => `<button data-act="menuGo" data-arg="${x.id}" style="border:0;background:none;cursor:pointer;text-align:center;font:inherit;width:76px">${menuIcon(x, 44)}<div style="font-size:13.8px;margin-top:1.8px;overflow-wrap:anywhere">${esc(x.label)}</div></button>`).join('')}</div></section>`;
}
function menuSection() {
  const list = loadMenus(), ed = state.menuEditId ? list.find(x => x.id === state.menuEditId) : null, m = ed || {};
  const hasPhoto = String(m.icon || '').startsWith('data:');
  return `<section class="card"><h2>매일 메뉴 추가 · 수정 · 삭제</h2>
    <p class="muted">책·교재형은 영어책·한글책처럼, 시간형은 집중듣기·흘려듣기처럼 기록합니다. 추가한 메뉴는 매일과 홈에 같은 구역으로 표시되며 입력한 시간은 홈 공부 시간에 합산됩니다.</p>
    <div class="grid2">
      <div><label class="lbl">메뉴 이름</label><input id="mName" value="${esc(m.label || '')}" placeholder="예: 추천 도서"></div>
      <div><label class="lbl">이모티콘</label><input id="mIcon" value="${esc(hasPhoto ? '' : (m.icon || ''))}" placeholder="예: 📚"></div>
      <div><label class="lbl">시간 분류</label>${groupPick('id="mGroup"',m.group)}</div><div><label class="lbl">연결 대상</label><select id="mType">${MENU_TYPES.map(([k, l]) => `<option value="${k}" ${(m.type || 'cat-book') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div><label class="lbl">분류 (읽은 책일 때)</label><select id="mCat">${CATS.map(c => `<option value="${c.key}" ${m.type === 'books' && m.arg === c.key ? 'selected' : ''}>${c.label}</option>`).join('')}</select></div>
      <div class="full"><label class="lbl">외부 링크 (외부 링크일 때)</label><input id="mUrl" value="${esc(m.type === 'url' ? m.arg : '')}" placeholder="https://..."></div>
    </div>
    <div class="row" style="margin-top:7.2px"><label class="lbl" style="display:flex;align-items:center;gap:5.4px;margin:0"><input type="checkbox" id="mNav" style="width:auto;min-height:auto" ${m.nav !== false ? 'checked' : ''}> 하단 메뉴에도 표시</label></div>
    <div class="row" style="margin-top:7.2px"><label class="btn small">🖼 사진 선택<input type="file" id="mFile" accept="image/*" hidden></label><span class="muted">${state.menuPhoto ? '새 사진을 골랐습니다' : (hasPhoto ? '현재 사진 사용 중' : '')}</span></div>
    <div class="row" style="margin-top:7.2px"><button class="btn" data-act="menuCancel">새로 만들기</button><button class="btn primary" data-act="menuSave">${ed ? '수정 저장' : '메뉴 추가'}</button></div>
    <div style="margin-top:9px">${list.map(x => `<div class="icon-row">${menuIcon(x, 36)}<div class="bt"><b>${esc(x.label)}</b><small>${esc(menuTargetLabel(x))}</small></div><button class="btn small" data-act="menuEdit" data-arg="${x.id}">수정</button><button class="btn small danger" data-act="menuDel" data-arg="${x.id}">삭제</button></div>`).join('') || '<p class="muted">추가한 메뉴가 없습니다.</p>'}</div>
  </section>`;
}

/* ---------- 화면: 기록(날짜별) ---------- */
function viewRecord() {
  const d = getDay(state.date), byId = Object.fromEntries(loadBooks().map(b => [b.id, b]));
  const dt = new Date(state.date + 'T00:00:00'), week = '일월화수목금토'[dt.getDay()];
  const sel = CATS.find(c => c.key === state.recCat) || CATS[0];
  state.recCat = sel.key;
  const x = d.categories[sel.key] || { hours: 0, minutes: 0, items: [] };
  const items = (x.items || []).map(id => byId[id]).filter(Boolean);
  const [sh, sm] = shownTime(x, sel.key, state.date);
  const photos = photosOf(state.date, sel.key);
  const has = c => { const cc = d.categories[c.key]; return !!((cc && cc.items || []).length || (cc && (cc.hours || cc.minutes))); };
  const stepper = (field, val, max, label) => `<div class="step"><button type="button" data-act="timeStep" data-arg="${esc(sel.key)}|${field}|-1" aria-label="${label} 줄이기">−</button><span class="val"><input type="number" inputmode="numeric" min="0" max="${max}" data-time="${field}" data-cat="${esc(sel.key)}" value="${val}" aria-label="${label}"><small>${label}</small></span><button type="button" data-act="timeStep" data-arg="${esc(sel.key)}|${field}|1" aria-label="${label} 늘리기">+</button></div>`;
  return `
  <section class="card date-card">
    <button type="button" class="icon-btn" data-act="shift" data-arg="-1" aria-label="이전 날">‹</button>
    <div class="date-mid"><input type="date" id="dayPick" value="${state.date}" aria-label="기록 날짜"><small>${dt.getFullYear()}년 ${dt.getMonth() + 1}월 ${dt.getDate()}일 (${week})</small></div>
    <button type="button" class="icon-btn" data-act="shift" data-arg="1" aria-label="다음 날">›</button>
  </section>
  <div class="cat-pills">
    ${CATS.map(c => `<button type="button" class="cat-pill${c.key === sel.key ? ' on' : ''}" data-act="recCat" data-arg="${esc(c.key)}">${iconSrc(c.key) ? menuIconHtml(c.key, '', 'width:20px;height:20px;object-fit:contain') : ''}<span>${esc(c.label)}</span>${has(c) ? '<i class="dot"></i>' : ''}</button>`).join('')}
  </div>
  <section class="card">
    <div class="entry-head"><h2>${esc(sel.label)}</h2><button type="button" class="link" data-act="registerCategory" data-arg="${esc(sel.key)}">＋ 책 등록</button></div>
    <div class="time-entry">${stepper('hours', sh, 24, '시간')}${stepper('minutes', sm, 59, '분')}</div>
    <div class="entry-tools">
      <label class="btn ghost small">📷 찍기<input type="file" accept="image/*" capture="environment" hidden data-photo-cat="${esc(sel.key)}"></label>
      <label class="btn ghost small">🖼 갤러리<input type="file" accept="image/*" hidden data-photo-cat="${esc(sel.key)}"></label>
    </div>
    ${photos.length ? `<div class="photo-row">${photos.map((u, i) => `<div class="photo-item"><a href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="기록 사진"></a><button type="button" data-act="delPhoto" data-arg="${esc(sel.key)}|${i}" aria-label="사진 삭제">✕</button></div>`).join('')}</div>` : ''}
    ${bookGroups(items, sel.key, true)}
  </section>
  ${studyPanel(d)}`;
}

/* ---------- 화면: 검색·등록 ---------- */
function viewSearch() { return categoryNav() + (state.myTab === 'my' ? viewMyRecords() : viewSearchInput()); }
function viewSearchInput() {
  const cats = CATS.filter(c => state.page !== 'shelf' || ['영어책읽기', '한글책읽기'].includes(c.key));
  return `
  <section class="card">
    <div class="cat-chips">
      ${cats.map(c => `<button type="button" class="chip-pill${c.key === state.searchCat ? ' on' : ''}" data-act="registerCategory" data-arg="${esc(c.key)}">${iconSrc(c.key) ? menuIconHtml(c.key, '', 'width:18px;height:18px;object-fit:contain') : ''}${esc(c.label)}</button>`).join('')}
    </div>
    <div class="search-bar">
      <input id="sQ" class="search-input" value="${esc(state.q)}" placeholder="책 제목 또는 ISBN" aria-label="책 제목 또는 ISBN">
      <button type="button" class="icon-btn" data-scan="search" aria-label="바코드 · 카메라 열기">📷</button>
    </div>
    ${toolsFor('sQ')}
    <div class="row" style="margin-top:8px">
      <button type="button" class="btn primary" data-act="search">검색</button>
      <button type="button" class="btn ghost" data-act="manual">직접 등록</button>
    </div>
    <p class="muted" id="sStatus" style="margin-top:8px">${esc(state.nlNote || '제목이나 ISBN을 넣으면 책 정보를 찾습니다. (Google Books · Open Library)')}</p>
    <div class="res-list">${state.lastResults.map((b, i) => `<div class="row" style="flex-wrap:nowrap"><button type="button" class="res" data-act="result" data-arg="${i}">${coverImage(b)}<span class="bt"><b>${esc(b.title)}</b><small>${esc(b.author || '저자 미상')}${b.pub ? ' · ' + esc(b.pub) : ''}${b.pages ? ' · ' + b.pages + '쪽' : ''}</small></span></button><button type="button" class="btn tiny" style="flex:0 0 auto" data-act="copyTitle" data-arg="${i}" aria-label="책 제목 복사">복사</button></div>`).join('')}</div>
    ${!state.lastResults.length && state.nlNote && state.q ? `<div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px"><a class="btn tiny ghost" style="text-decoration:none" target="_blank" rel="noopener" href="https://search.kyobobook.co.kr/search?keyword=${esc(encodeURIComponent(state.q))}">교보문고에서 찾기</a><a class="btn tiny ghost" style="text-decoration:none" target="_blank" rel="noopener" href="https://www.aladin.co.kr/search/wsearchresult.aspx?SearchWord=${esc(encodeURIComponent(state.q))}">알라딘에서 찾기</a><a class="btn tiny ghost" style="text-decoration:none" target="_blank" rel="noopener" href="https://search.naver.com/search.naver?where=book&query=${esc(encodeURIComponent(state.q))}">네이버 책에서 찾기</a></div>` : ''}
    <p class="muted" id="autoNote" style="margin-top:8px">입력은 자동으로 저장됩니다.</p>
  </section>
  <section class="card" id="formCard" style="display:none"></section>`;
}

function renderForm() {
  const b = state.draft, el = $('formCard');
  if (!el) return;
  if (!b) { el.style.display = 'none'; return; }
  el.style.display = 'block';
  el.innerHTML = `
    <h2>등록 정보</h2><div class="grid2"><div><label class="lbl">책 제목</label><input id="fTitle" value="${esc(b.title)}"></div><div><label class="lbl">저자</label><input id="fAuthor" value="${esc(b.author||'')}"></div></div>
    <div class="bookhead">${coverImage(b, true)}<div><b>${esc(b.title)}</b><div class="muted">${esc(b.author || '저자 미상')}</div></div></div>
    <div style="margin-top:7.2px"><label class="lbl">ISBN (표지 검색용)</label><input id="fIsbn" value="${esc(b.isbn || '')}" placeholder="책 뒤의 978 또는 979로 시작하는 번호"><div class="form-tools"><button type="button" class="btn small ghost" data-scan="isbn" aria-label="ISBN 바코드 · 카메라 열기">📷 ISBN 바코드</button><label class="btn small ghost">📷 표지 찍기<input type="file" id="fCover" accept="image/*" capture="environment" hidden></label><label class="btn small ghost">🖼 표지 사진<input type="file" id="fCover2" accept="image/*" hidden></label><button type="button" class="btn small ghost" data-act="draftCover">표지 다시 확인</button></div></div>
    <div class="grid2" style="margin-top:10.8px">
      <div><label class="lbl">분류</label><select id="fCat">${CATS.filter(c=>state.page!=='shelf'||['영어책읽기','한글책읽기'].includes(c.key)).map(c => `<option value="${c.key}" ${c.key === b.cat ? 'selected' : ''}>${c.label}</option>`).join('')}</select></div>
      <div><label class="lbl">평점</label><input type="hidden" id="fScore" value="${Number(b.score) || 0}"><div class="star-row" id="fScoreRow">${[1,2,3,4,5].map(n => `<button type="button" class="star${Number(b.score) >= n ? ' on' : ''}" data-act="setScore" data-arg="${n}" aria-label="${n}점">★</button>`).join('')}<button type="button" class="star-clear" data-act="setScore" data-arg="0" aria-label="평점 지우기">없음</button></div></div>
      ${b.cat === '한글책읽기' ? `<div class="full" id="fDomainWrap" aria-label="한글책 분류"><div class="domain-row">${DOMAINS.map(d => `<button type="button" class="chip-pill${b.domain === d ? ' on' : ''}" data-act="setDomain" data-arg="${esc(d)}">${esc(d)}</button>`).join('')}</div></div>` : ''}
      ${listenCat(b.cat) ?`<div><label class="lbl">듣기 시간 (분) · 통계 반영</label><input id="fListen" type="number" min="0" value="${b.listen ?? ''}" placeholder="예: 80"></div>` : ''}
      ${levelInput(b,"f")}<div data-reading-field ${listenCat(b.cat)?'hidden':''}><label class="lbl">쪽수</label><input id="fPages" type="number" min="0" value="${b.pages || ''}"></div>
      <div><label class="lbl">등록 날짜</label><input type="date" id="fDate" value="${b.date || state.date}"></div>
      <div class="full"><label class="lbl">한 줄 감상</label><textarea id="fMemo" rows="2">${esc(b.memo || '')}</textarea></div>
    </div>
    <button type="button" class="btn primary" data-act="save" style="width:100%;margin-top:12px;min-height:48px">${state.page==='shelf'?'책장에 등록하기':'책 등록하기'}</button>`;
}

/* ---------- 자주 가는 도서관 · 실시간 대출현황 ----------
 * 수원시도서관(search.suwonlib.go.kr)과 군포시도서관(www.gunpolib.go.kr)은
 * 두 곳 모두 응답에 Access-Control-Allow-Origin: * 를 붙여 줍니다.
 * 그래서 깃허브 페이지(브라우저)에서도, 앱 안에서도 도서관 서버에 바로 물어
 * 소장·대출가능·대출중을 가져올 수 있습니다. 서버가 답하지 않으면 값을
 * 지어내지 않고 '열기' 링크로 물러섭니다.
 */
const SUWON_BRANCHES=[
 ['141025','선경도서관','선경'],['141549','창룡도서관','창룡'],['141572','화서다산도서관','화서다산'],
 ['141552','호매실도서관','호매실'],['141093','서수원도서관','서수원'],['141542','한림도서관','한림'],
 ['141550','버드내도서관','버드내'],['141092','북수원도서관','북수원'],['141537','대추골도서관','대추골'],
 ['141551','광교홍재도서관','광교홍재'],['141301','태장마루도서관','태장마루'],['141595','광교푸른숲도서관','광교푸른숲'],
 ['141596','매여울도서관','매여울'],['141612','망포글빛도서관','망포글빛'],['141085','슬기샘어린이도서관','슬기샘어린이'],
 ['141086','지혜샘어린이도서관','지혜샘어린이'],['141087','바른샘어린이도서관','바른샘어린이'],['141064','한아름도서관','한아름'],
 ['141138','반달어린이도서관','반달어린이'],['341147','사랑샘도서관','사랑샘'],['141107','희망샘도서관','희망샘'],
 ['141108','화홍어린이도서관','화홍어린이'],['741159','인도래작은도서관','인도래']
];
const GUNPO_BRANCHES=[['중앙도서관','central'],['산본도서관','sanbon'],['당동도서관','dangdong'],['대야도서관','daeya'],['어린이도서관','child'],['부곡도서관','bugok']];
const LOAN_CATALOG=[
 {id:'suwon-all',sys:'suwon',name:'수원시 전체 도서관',short:'수원 전체'},
 ...SUWON_BRANCHES.map(([code,name,nick])=>({id:'suwon-'+code,sys:'suwon',code,name,short:nick})),
 {id:'gunpo-all',sys:'gunpo',name:'군포시 전체 도서관',short:'군포 전체'},
 ...GUNPO_BRANCHES.map(([name,key])=>({id:'gunpo-'+key,sys:'gunpo',branch:name,name:'군포시 '+name,short:'군포 '+name.replace(/도서관$/,'')}))
];
const LOAN_DEFAULT_IDS=['suwon-all','gunpo-central','gunpo-child'];
const SUWON_CODES=SUWON_BRANCHES.map(x=>x[0]).join(',');
const LOAN_LIBS_KEY='readingLoanLibs',LOAN_CACHE_KEY='readingLoanCache';
const LOAN_TTL=10*60*1000;
const loanIsIsbn=q=>/^97[89]\d{10}$/.test(String(q||''));
function loanLibIds(){
 const raw=read(LOAN_LIBS_KEY,null);
 if(!Array.isArray(raw))return LOAN_DEFAULT_IDS.slice();
 return raw.filter(id=>LOAN_CATALOG.some(e=>e.id===id));
}
function loanEntries(){return loanLibIds().map(id=>LOAN_CATALOG.find(e=>e.id===id)).filter(Boolean);}
function loanQueryOf(b){
 const isbn=normalizeIsbn(b&&(b.isbn||b.rawBarcode));
 if(isbn)return isbn;
 const title=String(b&&b.title||'').trim();
 return title;
}
function loanCacheAll(){const v=read(LOAN_CACHE_KEY,{});return v&&typeof v==='object'&&!Array.isArray(v)?v:{};}
function loanCached(sys,q){
 const v=loanCacheAll()[sys+'|'+q];
 return v&&Array.isArray(v.rows)?v:null;
}
function loanStore(sys,q,rows,total){
 const all=loanCacheAll();
 all[sys+'|'+q]={at:Date.now(),rows,total:Number(total)||rows.length};
 const keys=Object.keys(all);
 if(keys.length>60)keys.sort((a,b)=>(all[a].at||0)-(all[b].at||0)).slice(0,keys.length-60).forEach(k=>delete all[k]);
 write(LOAN_CACHE_KEY,all);
}
function loanAgo(ts){
 const m=Math.floor((Date.now()-ts)/60000);
 if(m<1)return '방금 조회';
 if(m<60)return m+'분 전 조회';
 return Math.floor(m/60)+'시간 전 조회';
}
const loanStrip=s=>String(s||'').replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim();
function loanLink(entry,q){
 if(!q)return '';
 if(entry.sys==='suwon'){
  const p=new URLSearchParams({historyChk:'Y',isSearchType:'normal',searchTxt:q,kCid:'',kdcValue:'',searchKind:'book',
   manageCode:entry.code||SUWON_CODES,isInnerSearch:'F',innerSearchTxt:'',keywordSearch:'false',displayNo:'20',
   orderbyItem:'ACCURACY_SORT',orderby:'DESC',pageNo:'1'});
  return 'https://search.suwonlib.go.kr/search?'+p.toString();
 }
 return 'https://www.gunpolib.go.kr/#/search/si?all=1%7Ck%7Ca%7C'+encodeURIComponent(q);
}
function loanFetchJson(url,opt,ms){
 const ctrl=typeof AbortController!=='undefined'?new AbortController():null;
 const timer=ctrl?setTimeout(()=>ctrl.abort(),ms||15000):null;
 const options=Object.assign({},opt||{});
 if(ctrl)options.signal=ctrl.signal;
 return fetch(url,options).then(r=>{
  if(!r.ok)throw Error('HTTP '+r.status);
  return r.json();
 }).finally(()=>{if(timer)clearTimeout(timer);});
}
function loanSuwonData(q){
 const body=new URLSearchParams({searchTxt:q,searchKind:'book',manageCode:SUWON_CODES,kCid:'',kdcValue:'',pageNo:'1',displayNo:'100'});
 return loanFetchJson('https://search.suwonlib.go.kr/getSearchResult/normal',
  {method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:body.toString()},15000
 ).then(d=>{
  const res=(d&&d.SEARCH_RESULT)||{},list=Array.isArray(res.SEARCH_LIST)?res.SEARCH_LIST:[];
  const rows=list.map(x=>({isbn:loanStrip(x.ISBN||x.ST_CODE),lib:loanStrip(x.LIB_NAME),manage:String(x.MANAGE_CODE||''),
   code:String(x.LOAN_CODE||''),ret:loanStrip(x.RETURN_PLAN_DATE),loc:loanStrip(x.SHELF_LOC_NAME||x.SHELF_LOC_GROUP),
   call:loanStrip(x.CALL_NO),title:loanStrip(x.TITLE_INFO)}));
  return {total:Number(res.SEARCH_COUNT)||rows.length,rows};
 });
}
function loanGunpoData(q){
 return loanFetchJson('https://www.gunpolib.go.kr/pyxis-api/1/collections/1/search?all=1%7Ck%7Ca%7C'+encodeURIComponent(q)+'&max=100',
  {method:'GET'},15000
 ).then(d=>{
  const rows=[];
  if(d&&d.success===true&&d.data&&Array.isArray(d.data.list)){
   for(const it of d.data.list)for(const v of (it.branchVolumes||[])){
    rows.push({isbn:loanStrip(it.isbn),branch:loanStrip(v.name),state:loanStrip(v.cState),
     code:String(v.cStateCode||''),call:loanStrip(v.volume),title:loanStrip(it.titleStatement)});
   }
  }
  return {total:d&&d.data?Number(d.data.totalCount)||rows.length:rows.length,rows};
 });
}
const loanFlat=s=>String(s||'').toLowerCase().replace(/[\s\-:·.,()\[\]'"~!?·…]/g,'');
function loanTitleOk(q,title){
 const a=loanFlat(q),b=loanFlat(title);
 if(a.length<2||!b)return false;
 if(b.includes(a)||a.includes(b))return true;
 const head=a.slice(0,Math.min(a.length,8));
 return head.length>=4&&b.includes(head);
}
function loanRowsFor(entry,q,data){
 const rows=(data&&data.rows)||[];
 let kept=rows;
 if(loanIsIsbn(q))kept=rows.filter(r=>!r.isbn||r.isbn===q);
 else kept=rows.filter(r=>loanTitleOk(q,r.title));
 return entry.sys==='suwon'
  ?kept.filter(r=>!entry.code||r.manage===entry.code)
  :kept.filter(r=>!entry.branch||r.branch===entry.branch);
}
const LOAN_LABEL_SUWON={OK:'대출가능',OUT_ON_LOAN:'대출중',OTHER_LOAN:'대출중',RESERVE_LOAN_READY:'예약중'};
function loanStateLabel(sys,row){
 return sys==='suwon'?(LOAN_LABEL_SUWON[row.code]||'대출불가'):(row.state||(row.code==='READY'?'대출가능':'대출중'));
}
function loanHoldRank(sys,row){
 if(sys==='suwon'){if(row.code==='OK')return 0;if(row.code==='RESERVE_LOAN_READY')return 1;return 2;}
 return row.code==='READY'?0:2;
}
function loanRoomOf(row){return loanStrip(String(row.loc||'').replace(/^\[[^\]]*\]\s*/,''));}
function loanRetShort(v){const m=String(v||'').match(/(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})/);return m?(Number(m[2])+'/'+m[3]):loanStrip(v);}
/* 청구기호까지 한 줄씩: 같은 지점·같은 청구기호·같은 상태는 권수로 묶습니다. */
function loanHoldGroups(entry,q,data){
 const rows=loanRowsFor(entry,q,data),map=new Map();
 for(const r of rows){
  const name=entry.sys==='suwon'?(r.lib||entry.short):(r.branch||entry.short);
  const call=loanStrip(r.call||''),label=loanStateLabel(entry.sys,r),kind=loanHoldRank(entry.sys,r);
  const room=entry.sys==='suwon'?loanRoomOf(r):'';
  const key=[name,call,kind,room].join('|');
  let g=map.get(key);
  if(!g){g={name,call,label,kind,room,count:0,ret:''};map.set(key,g);}
  g.count++;
  const ret=loanStrip(r.ret||'');
  if(ret&&(!g.ret||ret<g.ret))g.ret=ret;
 }
 return [...map.values()].sort((a,b)=>a.kind-b.kind||a.name.localeCompare(b.name,'ko'));
}
function loanEntryStatus(entry,q,data){
 const groups=loanHoldGroups(entry,q,data);
 if(!groups.length)return {kind:'none',text:'소장 없음'};
 const ok=groups.filter(g=>g.kind===0),okCount=ok.reduce((n,g)=>n+g.count,0);
 const calls=[...new Set(groups.map(g=>g.call).filter(Boolean))];
 const single=!!(entry.code||entry.branch);
 const callTxt=single&&calls.length?(' · '+calls.slice(0,2).join(' / ')+(calls.length>2?' 외':'')):'';
 if(okCount){
  const where=!single&&ok.length?(' · '+ok.slice(0,2).map(g=>g.name).join('·')+(ok.length>2?' 외 '+(ok.length-2)+'곳':'')):'';
  const cnt=single&&okCount===1?'':' '+okCount+'권';
  return {kind:'ok',text:'대출가능'+cnt+callTxt+where};
 }
 const outCount=groups.filter(g=>g.kind===2).reduce((n,g)=>n+g.count,0);
 const resCount=groups.filter(g=>g.kind===1).reduce((n,g)=>n+g.count,0);
 const allCount=groups.reduce((n,g)=>n+g.count,0);
 const rets=groups.map(g=>g.ret).filter(Boolean).sort();
 const head=outCount?('대출중 '+outCount+'권'):(resCount?('예약중 '+resCount+'권'):('대출불가 '+allCount+'권'));
 return {kind:'no',text:head+callTxt+(rets.length?' · '+loanRetShort(rets[0])+' 반납':'')};
}
function loanErrOf(sys){return state.loanErr&&state.loanErr[sys]?String(state.loanErr[sys]):'';}
function loanHoldHtml(g){
 const stateTxt=g.label+(g.count>1?' '+g.count+'권':'')+(g.kind===2&&g.ret?' · '+loanRetShort(g.ret)+' 반납':'');
 const cls=g.kind===0?'ok':g.kind===1?'res':'no';
 return `<div class="loan-hold ${cls}"><div class="loan-hold-top"><span class="loan-hold-name">${esc(g.name)}</span><span class="loan-hold-state">${esc(stateTxt)}</span></div>`
  +(g.call||g.room?`<div class="loan-hold-sub">${g.call?`<span class="loan-hold-call">${esc(g.call)}</span>`:'<span class="loan-hold-call loan-hold-nocall">청구기호 없음</span>'}${g.room?`<span class="loan-hold-room">${esc(g.room)}</span>`:''}</div>`:'')
  +`</div>`;
}
function loanEntryHtml(entry,q){
 const data=loanCached(entry.sys,q);
 const url=loanLink(entry,q);
 const busy=state.loanBusy&&state.loanBusy[q];
 const st=data?loanEntryStatus(entry,q,data):null;
 const err=loanErrOf(entry.sys);
 const cls=st?(st.kind==='ok'?'loan-ok':st.kind==='none'?'loan-none':'loan-no'):'loan-none';
 const text=st?st.text:(busy?'조회 중…':err?'연결 안 됨 · 열기로 확인':'아직 조회 전');
 let holds='';
 if(data){
  const groups=loanHoldGroups(entry,q,data),LIMIT=6;
  if(groups.length){
   holds='<div class="loan-holds">'+groups.slice(0,LIMIT).map(loanHoldHtml).join('')+'</div>';
   if(groups.length>LIMIT)holds+=`<details class="loan-more"><summary>${esc(entry.short)} ${groups.length-LIMIT}곳 더 보기</summary><div class="loan-holds">${groups.slice(LIMIT).map(loanHoldHtml).join('')}</div></details>`;
  }
 }
 return `<div class="loan-entry"><div class="loan-row"><span class="loan-lib">${esc(entry.short)}</span>`
  +`<span class="loan-state ${cls}">${esc(text)}</span>`
  +(url?`<a class="loan-open" href="${esc(url)}" target="_blank" rel="noopener">열기</a>`:'')+`</div>`+holds+`</div>`;
}
function loanBlockHtml(b){
 const q=loanQueryOf(b),entries=loanEntries();
 if(!entries.length)return '<p class="muted loan-empty">자주 가는 도서관을 골라 두면 대출현황을 보여 줍니다.</p>';
 if(!q)return '<p class="muted loan-empty">ISBN이나 제목이 있어야 대출현황을 찾을 수 있습니다.</p>';
 const times=entries.map(e=>loanCached(e.sys,q)).filter(Boolean).map(d=>d.at);
 const latest=times.length?Math.max(...times):0;
 const isbnq=loanIsIsbn(q);
 return `<div class="loan-title"><b>🏛 대출현황</b><span>${latest?esc(loanAgo(latest)):'조회 전'}${isbnq?'':' · 제목으로 찾음'}</span>`
  +`<button type="button" class="btn tiny ghost" data-act="libFetch" data-arg="${esc(b.id)}">새로고침</button></div>`
  +entries.map(e=>loanEntryHtml(e,q)).join('')
  +(entries.some(e=>loanCached(e.sys,q))?'<p class="muted loan-note">지점 이름 아래 굵은 글씨가 그 지점의 청구기호입니다.</p>':'');
}
function loanSumHtml(b){
 const q=loanQueryOf(b),entries=loanEntries();
 if(!q||!entries.length)return '';
 const sts=entries.map(e=>{const d=loanCached(e.sys,q);return d?loanEntryStatus(e,q,d):null;}).filter(Boolean);
 if(!sts.length)return '';
 if(sts.some(s=>s.kind==='ok'))return '<span class="loan-sum ok">대출가능</span>';
 if(sts.every(s=>s.kind==='none'))return '<span class="loan-sum none">없음</span>';
 return '<span class="loan-sum no">대출불가</span>';
}
function loanRepaint(id){
 const b=loadShelf().find(x=>x.id===id);
 if(!b)return;
 const body=document.querySelector('[data-loan-body="'+id+'"]');
 if(body)body.innerHTML=loanBlockHtml(b);
 const sum=document.querySelector('[data-loan-sum="'+id+'"]');
 if(sum)sum.innerHTML=loanSumHtml(b);
}
function loanNeedsFetch(b){
 const q=loanQueryOf(b);
 if(!q)return false;
 const entries=loanEntries();
 if(!entries.length)return false;
 return entries.some(e=>{
  if(loanErrOf(e.sys)&&!loanCached(e.sys,q))return false;
  const d=loanCached(e.sys,q);
  return !d||Date.now()-d.at>LOAN_TTL;
 });
}
async function loanFetchBook(id,force){
 const b=loadShelf().find(x=>x.id===id);
 if(!b)return;
 const q=loanQueryOf(b);
 if(!q)return;
 const sysSet=[...new Set(loanEntries().map(e=>e.sys))];
 if(!sysSet.length)return;
 state.loanBusy=state.loanBusy||{};state.loanErr=state.loanErr||{};
 if(state.loanBusy[q])return;
 state.loanBusy[q]=true;
 loanRepaint(id);
 try{
  for(const sys of sysSet){
   const cached=loanCached(sys,q);
   if(!force&&cached&&Date.now()-cached.at<LOAN_TTL)continue;
   if(!force&&loanErrOf(sys)&&!cached)continue;
   try{
    const data=sys==='suwon'?await loanSuwonData(q):await loanGunpoData(q);
    loanStore(sys,q,data.rows,data.total);
    delete state.loanErr[sys];
   }catch(e){
    state.loanErr[sys]=(e&&e.name==='AbortError')?'시간 초과':'조회 실패';
   }
  }
 }finally{
  delete state.loanBusy[q];
  loanRepaint(id);
 }
}
function shelfPageItems(){
 const cat=state.shelfCat||state.searchCat||'영어책읽기';
 const list=sortShelfList(loadShelf().filter(b=>b.cat===cat).filter(b=>matchesList(b,state.shelfQuery)));
 return pageBookList(list,'shelf').items;
}
async function loanFetchPage(){
 const items=shelfPageItems();
 if(!items.length){toast('이 페이지에 책이 없습니다');return;}
 if(state.loanRunning){toast('이미 조회하고 있습니다');return;}
 state.loanRunning=true;state.loanStop=false;state.loanProgress='조회 준비 중';
 render();window.scrollTo(0,0);
 let done=0,fresh=0;
 for(const b of items){
  if(state.loanStop)break;
  if(!loanQueryOf(b)){done++;continue;}
  const q=loanQueryOf(b);
  const before=loanCached('suwon',q)&&loanCached('gunpo',q);
  await loanFetchBook(b.id,false);
  const after=loanCached('suwon',q)&&loanCached('gunpo',q);
  if(!before&&after)fresh++;
  done++;
  const pg=$('loanProgress');
  if(pg)pg.textContent=`${done}/${items.length}권 조회 중`;
  await new Promise(r=>setTimeout(r,120));
 }
 state.loanRunning=false;
 const stopBtn=document.querySelector('[data-act="libStop"]');if(stopBtn){stopBtn.style.display='none';stopBtn.textContent='멈추기';}
 const runBtn=document.querySelector('[data-act="libFetchPage"]');if(runBtn)runBtn.style.display='';
 const failed=!!(state.loanErr&&Object.keys(state.loanErr).length);
 const msg=state.loanStop?`${done}권에서 멈췄습니다`:`${items.length}권 조회 완료`;
 const pg=$('loanProgress');
 if(pg)pg.textContent=failed?msg+' · 못 받은 곳은 열기로 확인':msg;
 toast(failed?msg+' · 도서관 열기로 확인':msg);
}
function loanBar(){
 const entries=loanEntries();
 const progress=state.loanRunning?(state.loanProgress||'조회 준비 중'):'';
 return `<section class="card loan-card">
   <div class="loan-head"><h2>🏛 자주 가는 도서관</h2><button type="button" class="btn tiny ghost" data-act="libSet">도서관 설정</button></div>
   <div class="loan-chips">${entries.map(e=>`<button type="button" class="chip-pill on" data-act="libToggle" data-arg="${esc(e.id)}">${esc(e.short)}</button>`).join('')||'<span class="muted">고른 도서관이 없습니다.</span>'}${entries.length?'<button type="button" class="chip-pill loan-add" data-act="libSet">＋ 도서관</button>':''}</div>
   <div class="loan-tools"><button type="button" class="btn small primary" data-act="libFetchPage" ${state.loanRunning?'style="display:none"':''}>이 페이지 대출현황 조회</button><button type="button" class="btn small ghost" data-act="libStop" ${state.loanRunning?'':'style="display:none"'}>멈추기</button><span class="muted" id="loanProgress">${esc(progress)}</span></div>
   <p class="muted loan-note">책을 펼치면 그 책의 소장·대출가능·대출중을 수원·군포 도서관 서버에서 바로 가져옵니다. 조회 시각과 함께 표시하고, 10분이 지나면 새로 조회합니다.</p>
 </section>`;
}
function openLoanSheet(){
 const picked=new Set(loanLibIds());
 const box=e=>`<label class="loan-pick"><input type="checkbox" data-loan-pick="${esc(e.id)}" ${picked.has(e.id)?'checked':''}><span>${esc(e.name)}</span></label>`;
 const all=LOAN_CATALOG.filter(e=>e.id==='suwon-all'||e.id==='gunpo-all').map(box).join('');
 const su=LOAN_CATALOG.filter(e=>e.sys==='suwon'&&e.code).map(box).join('');
 const gu=LOAN_CATALOG.filter(e=>e.sys==='gunpo'&&e.branch).map(box).join('');
 $('infoSheet').innerHTML=`<h2>자주 가는 도서관</h2>
  <p class="muted">대출현황을 볼 도서관을 골라 주세요. 고른 도서관은 책장 위에 칩으로 남습니다.</p>
  <div class="loan-pick-scroll">
   <div class="loan-pick-group"><b>수원시</b><div class="loan-pick-list">${LOAN_CATALOG.filter(e=>e.sys==='suwon'&&e.id==='suwon-all').map(box).join('')}</div>
    <details class="loan-pick-more"><summary>수원 지점 하나씩 고르기 (${SUWON_BRANCHES.length}곳)</summary><div class="loan-pick-list">${su}</div></details></div>
   <div class="loan-pick-group"><b>군포시</b><div class="loan-pick-list">${gu}${LOAN_CATALOG.filter(e=>e.id==='gunpo-all').map(box).join('')}</div></div>
  </div>
  <p class="muted" style="margin-top:6px">값은 수원·군포 도서관 홈페이지에서 그때그때 가져옵니다. 응답이 없으면 표시하지 않고 '열기'로 도서관 화면을 엽니다.</p>
  <div class="row" style="margin-top:12px"><button type="button" class="btn" data-act="infoClose">닫기</button><button type="button" class="btn primary" data-act="libSave">적용</button></div>`;
 $('infoModal').classList.add('show');
}

/* ---------- 책장에서 골라 인쇄 · 엑셀 ----------
 * 책장의 책을 체크해 고르면 번호·레벨·표지·도서명·도서관명·청구기호·체크 칸으로
 * 종이 목록을 인쇄하거나 엑셀(.xlsx)로 받습니다. 도서관명·청구기호는
 * '자주 가는 도서관' 대출현황에서 이미 받아 둔 값(대출가능 지점 우선)을 씁니다.
 */
function shelfPickIds(){return Array.isArray(state.shelfPick)?state.shelfPick.slice():[];}
function shelfPickSet(id,on){
 const set=new Set(shelfPickIds());
 if(on)set.add(id);else set.delete(id);
 state.shelfPick=[...set];
 shelfPickSync();
}
function shelfFilteredList(){
 const cat=state.shelfCat||state.searchCat||'영어책읽기';
 return sortShelfList(loadShelf().filter(b=>b.cat===cat).filter(b=>matchesList(b,state.shelfQuery)));
}
function shelfPickBooks(){const set=new Set(shelfPickIds());return loadShelf().filter(b=>set.has(b.id));}
function shelfPickTargets(){
 const picked=shelfPickBooks();
 return picked.length?{list:picked,all:false}:{list:shelfFilteredList(),all:true};
}
function shelfPickSync(){
 const ids=shelfPickIds();
 const count=$('shelfPickCount');if(count)count.textContent='선택 '+ids.length+'권';
 const list=shelfFilteredList();
 const all=$('shelfPickAll');if(all)all.checked=list.length>0&&list.every(b=>ids.includes(b.id));
 const allLabel=document.querySelector('.pick-all span');if(allLabel)allLabel.textContent=(all&&all.checked)?'전체 해제':'전체 선택';
 document.querySelectorAll('[data-shelf-card]').forEach(card=>{
  const cb=card.querySelector('[data-shelf-pick]');
  if(cb)card.classList.toggle('picked',!!cb.checked);
 });
}
function loanPickInfo(b){
 const q=loanQueryOf(b),entries=loanEntries(),none={libs:'-',call:'-'};
 if(!q||!entries.length)return none;
 let fetched=false;const avail=[],other=[];
 for(const e of entries){
  const d=loanCached(e.sys,q);if(!d)continue;
  fetched=true;
  for(const g of loanHoldGroups(e,q,d))(g.kind===0?avail:other).push({lib:g.name,call:g.call||''});
 }
 if(!fetched)return none;
 const use=avail.length?avail:other;
 if(!use.length)return {libs:'소장 없음',call:'-'};
 const libs=[...new Set(use.map(x=>x.lib).filter(Boolean))];
 const calls=[...new Set(use.map(x=>x.call).filter(Boolean))];
 const libTxt=libs.slice(0,3).join(' · ')+(libs.length>3?' 외 '+(libs.length-3)+'곳':'');
 const callTxt=calls.length?calls.slice(0,3).join(' · ')+(calls.length>3?' 외':''):'-';
 return {libs:libTxt,call:callTxt,avail:!!avail.length};
}
function shelfPickLevel(b){return String(shelfValue(b,'arStage')||b.level||'').trim()||'미분류';}
function shelfPickCover(b){return coverUrls(b).find(u=>/^https?:/.test(u))||'';}
async function shelfPreparePicked(list){
 const entries=loanEntries();
 if(!entries.length)return 0;
 const need=list.filter(b=>{
  const q=loanQueryOf(b);if(!q)return false;
  return entries.some(e=>!loanCached(e.sys,q)&&!(state.loanErr&&state.loanErr[e.sys]));
 });
 const todo=need.slice(0,12);
 if(need.length>todo.length)toast('대출현황은 '+todo.length+'권까지만 미리 조회합니다');
 for(let i=0;i<todo.length;i++){
  const pg=$('loanProgress');if(pg)pg.textContent='선택한 책 대출현황 조회 중 '+(i+1)+'/'+todo.length;
  await loanFetchBook(todo[i].id,false);
 }
 const pg=$('loanProgress');if(pg)pg.textContent='';
 return todo.length;
}
function shelfPickRows(list){
 return list.map((b,i)=>{
  const info=loanPickInfo(b);
  return {no:i+1,level:shelfPickLevel(b),cover:shelfPickCover(b),title:b.title||'',author:b.author||'',libs:info.libs,call:info.call};
 });
}
function buildPrintSheet(list,all){
 const rows=shelfPickRows(list);
 const cat=state.shelfCat==='한글책읽기'?'한글 책장':'영어 책장';
 const head='<tr><th>번호</th><th>레벨</th><th>표지</th><th>도서명</th><th>도서관명</th><th>청구기호</th><th>체크</th></tr>';
 const body=rows.map(r=>`<tr><td class="c">${r.no}</td><td class="c">${esc(r.level)}</td><td class="c cv">${r.cover?`<img src="${esc(r.cover)}" alt="" referrerpolicy="no-referrer">`:'<span>-</span>'}</td><td class="tt"><b>${esc(r.title)}</b>${r.author?`<small>${esc(r.author)}</small>`:''}</td><td class="lb">${esc(r.libs)}</td><td class="cl">${esc(r.call)}</td><td class="c ck">☐</td></tr>`).join('');
 return `<div id="printArea"><h1>${esc(profile().name)} · 읽을 책 ${rows.length}권</h1><p class="sub">${cat} · ${todayStr()}${all?' · 선택한 책이 없어 목록 전체':''} · 도서관에서 빌릴 책에 체크하세요</p><table class="print-table"><colgroup><col style="width:6%"><col style="width:9%"><col style="width:8%"><col style="width:25%"><col style="width:18%"><col style="width:26%"><col style="width:8%"></colgroup><thead>${head}</thead><tbody>${body}</tbody></table></div>`;
}
async function shelfPrint(){
 const {list,all}=shelfPickTargets();
 if(!list.length){toast('인쇄할 책이 없습니다');return;}
 if(all)toast('선택한 책이 없어 목록 전체 '+list.length+'권을 인쇄합니다');
 await shelfPreparePicked(list);
 const old=document.getElementById('printArea');if(old)old.remove();
 const holder=document.createElement('div');holder.innerHTML=buildPrintSheet(list,all);
 document.body.appendChild(holder.firstElementChild);
 document.body.classList.add('printing');
 setTimeout(()=>{window.print();},250);
 setTimeout(()=>{document.body.classList.remove('printing');const el=document.getElementById('printArea');if(el)el.remove();},5000);
}
async function shelfPickExcel(){
 const {list,all}=shelfPickTargets();
 if(!list.length){toast('내려받을 책이 없습니다');return;}
 if(all)toast('선택한 책이 없어 목록 전체 '+list.length+'권을 내려받습니다');
 await shelfPreparePicked(list);
 const rows=[['번호','레벨','표지','도서명','도서관명','청구기호','체크']];
 for(const r of shelfPickRows(list))rows.push([r.no,r.level,r.cover||'-',r.title,r.libs,r.call,'☐']);
 const ws=XLSX.utils.aoa_to_sheet(rows);
 ws['!cols']=[{wch:6},{wch:10},{wch:40},{wch:32},{wch:22},{wch:20},{wch:6}];
 const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'읽을 책');
 saveWorkbook(wb,'읽을책_도서관목록_'+todayStr()+'.xlsx');
}
function shelfPickBar(){
 const list=shelfFilteredList(),ids=shelfPickIds();
 const allOn=list.length>0&&list.every(b=>ids.includes(b.id));
 return `<div class="pick-bar">
  <label class="pick-all"><input type="checkbox" id="shelfPickAll" ${allOn?'checked':''}><span>${allOn?'전체 해제':'전체 선택'}</span></label>
  <span class="pick-count" id="shelfPickCount">선택 ${ids.length}권</span>
  <button type="button" class="btn primary pick-btn" data-act="shelfPrint">🖨 선택 인쇄</button>
  <button type="button" class="btn pick-btn" data-act="shelfPickExcel">📊 엑셀 다운로드</button>
 </div><p class="muted pick-note">책을 골라 <b>도서관명 · 청구기호</b>가 담긴 목록을 인쇄하거나 엑셀로 받습니다. 고른 책이 없으면 지금 목록 전체로 만듭니다.</p>`;
}
document.addEventListener('change',e=>{
 const t=e.target;
 if(t&&t.dataset&&t.dataset.shelfPick){shelfPickSet(t.dataset.shelfPick,t.checked);return;}
 if(t&&t.id==='shelfPickAll'){
  const ids=shelfFilteredList().map(b=>b.id),on=!!t.checked,set=new Set(shelfPickIds());
  ids.forEach(id=>{on?set.add(id):set.delete(id);});
  state.shelfPick=[...set];
  document.querySelectorAll('[data-shelf-pick]').forEach(cb=>{if(ids.includes(cb.dataset.shelfPick))cb.checked=on;});
  shelfPickSync();
 }
});

/* ---------- 화면: 책장 ---------- */
const LIST_SORTS=[['original','기존 순서'],['title-asc','제목 · 오름차순'],['title-desc','제목 · 내림차순'],['author-asc','저자 · 오름차순'],['author-desc','저자 · 내림차순'],['ar-asc','AR 지수 · 오름차순'],['ar-desc','AR 지수 · 내림차순'],['j-asc','J 단계 · 오름차순'],['j-desc','J 단계 · 내림차순'],['date-desc','날짜 · 최신순'],['date-asc','날짜 · 오래된순'],['score-desc','평점 · 높은순'],['score-asc','평점 · 낮은순']];
function listSize(kind){return [30,50,100].includes(Number(state[kind+'Size']))?Number(state[kind+'Size']):50;}
function listSortValue(kind){return state[kind+'Sort']||(kind==='books'?'date-desc':'original');}
function sortBookList(list,value){
 const [key,dir]=value.split('-');if(key==='original')return list.slice();
 const val=b=>key==='ar'||key==='j'?shelfSortNumber(b,key):key==='score'?(Number(b.score)>0?Number(b.score):null):key==='date'?(b.date||b.scannedAt||null):(String(b[key]||'').trim()||null);
 return list.slice().sort((a,b)=>{const x=val(a),y=val(b);if(x===null)return y===null?0:1;if(y===null)return -1;return (typeof x==='number'?x-y:String(x).localeCompare(String(y),'ko',{numeric:true,sensitivity:'base'}))*(dir==='desc'?-1:1);});
}
function listControls(kind){return `<div class="list-controls"><label><span>정렬</span><select data-list-sort="${kind}" aria-label="정렬 기준">${LIST_SORTS.map(([v,t])=>`<option value="${v}" ${v===listSortValue(kind)?'selected':''}>${t}</option>`).join('')}</select></label><label><span>목록 보기</span><select data-list-size="${kind}" aria-label="한 페이지 목록 수">${[30,50,100].map(n=>`<option value="${n}" ${n===listSize(kind)?'selected':''}>${n}개씩 보기</option>`).join('')}</select></label></div>`;}
function pageBookList(list,kind){
 const size=listSize(kind),signature=JSON.stringify([listSortValue(kind),size,state[kind+'Query'],state.filterCat,state.shelfCat,list.map(b=>b.id)]);
 if(state[kind+'PageSignature']!==signature){state[kind+'PageSignature']=signature;state[kind+'Page']=0;}
 const pages=Math.max(1,Math.ceil(list.length/size)),page=Math.max(0,Math.min(state[kind+'Page']||0,pages-1));state[kind+'Page']=page;
 const pager=pages>1?`<div class="pager"><button class="btn small" data-list-page="${kind}" data-step="-1" ${page===0?'disabled':''}>이전</button><span>${page+1} / ${pages} 페이지 · ${list.length}권</span><button class="btn small" data-list-page="${kind}" data-step="1" ${page>=pages-1?'disabled':''}>다음</button></div>`:'';
 return {items:list.slice(page*size,(page+1)*size),pager};
}
document.addEventListener('change',e=>{const t=e.target,kind=t.dataset.listSize||t.dataset.listSort;if(!['books','shelf'].includes(kind))return;if(t.dataset.listSize){const n=Number(t.value);if(![30,50,100].includes(n))return;state[kind+'Size']=n;}else state[kind+'Sort']=LIST_SORTS.some(([v])=>v===t.value)?t.value:'original';state[kind+'Page']=0;render();});
document.addEventListener('click',e=>{const t=e.target.closest('[data-list-page]');if(!t||t.disabled)return;const kind=t.dataset.listPage;if(!['books','shelf'].includes(kind))return;state[kind+'Page']=Math.max(0,(state[kind+'Page']||0)+Number(t.dataset.step));render();});
function libraryNav() {
  const on = state.page === 'books' ? 'books' : 'shelf';
  return `<div class="seg seg-top"><button data-act="go" data-arg="shelf" class="${on === 'shelf' ? 'on' : ''}">읽을 책</button><button data-act="go" data-arg="books" class="${on === 'books' ? 'on' : ''}">읽은 책</button></div>`;
}
function viewBooks() {
  const list = sortBookList(loadBooks().filter(b => matchesList(b, state.booksQuery)).filter(b => state.filterCat === '전체' || b.cat === state.filterCat), listSortValue('books'));
  const page = pageBookList(list, 'books');
  const grid = !!state.booksGrid;
  const sel = state.shelfSelected || [];
  const empty = '<div class="empty">등록된 책이 없습니다.</div>';
  const rows = page.items.map(b => `<div class="brow"><input type="checkbox" style="width:20px;height:20px" data-to-shelf="${esc(b.id)}" aria-label="${esc(b.title)} 책장에 추가 선택" ${sel.includes(b.id) ? 'checked' : ''}>${coverImage(b)}<div class="bt"><b>${esc(b.title)}</b><small>${esc(catOf(b.cat)?.label || '')} · ${esc(b.date || '')}${b.domain ? ' · ' + esc(b.domain) : ''}${b.pages ? ' · ' + b.pages + '쪽' : ''}${b.score ? ' · ' + b.score + '점' : ''}</small>${b.memo ? `<small>${esc(b.memo)}</small>` : ''}</div><div class="row tight" style="flex-direction:column;gap:4px"><button type="button" class="btn tiny" data-act="editBook" data-arg="${esc(b.id)}">수정</button><button type="button" class="btn tiny danger" data-act="delBook" data-arg="${esc(b.id)}">삭제</button></div></div>`).join('') || empty;
  const cards = page.items.map(b => `<div class="book-card"><label class="pick"><input type="checkbox" data-to-shelf="${esc(b.id)}" aria-label="${esc(b.title)} 책장에 추가 선택" ${sel.includes(b.id) ? 'checked' : ''}></label><button type="button" class="book-open" data-act="editBook" data-arg="${esc(b.id)}">${coverImage(b)}<b>${esc(b.title)}</b><small>${esc(catOf(b.cat)?.label || '')}${b.domain ? ' · ' + esc(b.domain) : ''}${b.pages ? ' · ' + b.pages + '쪽' : ''}</small></button></div>`).join('') || empty;
  return `${libraryNav()}
  <div class="chips">${['전체', ...CATS.map(c => c.key)].map(k => `<button type="button" class="chip ${state.filterCat === k ? 'on' : ''}" data-act="cat" data-arg="${esc(k)}">${k === '전체' ? '전체' : esc(catOf(k).label)}</button>`).join('')}</div>
  <section class="card">
    <div class="list-head"><span class="muted">${list.length}권</span><div class="row tight"><button type="button" class="icon-btn${grid ? ' on' : ''}" data-act="booksView" data-arg="${grid ? 'list' : 'grid'}" aria-label="${grid ? '목록으로 보기' : '표지로 보기'}">${grid ? '☰' : '▦'}</button><button type="button" class="btn tiny ghost" data-act="printList">🖨 인쇄</button></div></div>
    ${listSearch('books')}
    ${listControls('books')}
    ${page.pager}
    ${grid ? `<div class="book-grid">${cards}</div>` : rows}
    ${page.pager}
    <details class="tool-box"><summary>선택한 책을 책장으로 보내기</summary><div class="tool-body"><button type="button" class="btn primary" data-act="selectedBooksToShelf" style="width:100%">선택한 책을 책장에 추가 (<span id="shelfSelectedCount">${sel.length}</span>)</button><p class="muted" style="margin-top:6px">체크한 책만 책장에 추가합니다. 읽은 기록은 유지되며 이미 책장에 있는 책은 제외합니다.</p></div></details>
  </section>`;
}

/* ---------- 화면: 통계 ---------- */
/* ---------- 통계 계산 ---------- */
function bookPages(list){return list.reduce((n,b)=>n+Math.max(0,Number(String(b.pages||0).replace(/,/g,''))||0),0);}
function readingAmount(pages,count){return `<span class="reading-amount"><strong>${pages.toLocaleString()}쪽</strong><strong class="reading-count">(${count.toLocaleString()}권)</strong></span>`;}
const TILE_LABEL = { '영어책읽기':'영어도서', '한글책읽기':'한글도서', '집중듣기':'집중듣기', '흘려듣기':'흘려듣기' };
const PREV_LABEL = { week:'지난주', month:'지난달', year:'작년' };
const BANNER_LABEL = { week:'이번 주의 독서', month:'이달의 독서', year:'올해의 독서' };
function periodLabel(period, anchor) {
  const d = new Date(anchor + 'T00:00:00');
  if (period === 'week') { const [a, z] = range('week', anchor); return a.slice(5).replace('-', '/') + ' ~ ' + z.slice(5).replace('-', '/'); }
  if (period === 'month') return `${d.getFullYear()}년 ${d.getMonth() + 1}월`;
  return `${d.getFullYear()}년`;
}
function shiftAnchor(period, anchor, n) {
  const d = new Date(anchor + 'T00:00:00');
  if (period === 'week') d.setDate(d.getDate() + 7 * n);
  else if (period === 'month') d.setMonth(d.getMonth() + n);
  else d.setFullYear(d.getFullYear() + n);
  return ymd(d);
}
// 등록 날짜가 비어 있는 책은 날짜별 기록에 연결된 날짜로 통계에 넣습니다.
function effectiveDates() {
  const m = {};
  loadDays().forEach(d => CATS.forEach(c => d.categories[c.key].items.forEach(id => { if (!m[id]) m[id] = d.date; })));
  return b => b.date || m[b.id] || '';
}
function statsFor(period, anchor) {
  // 책 수는 '읽은 책' 목록의 등록(읽은) 날짜 기준으로 셉니다. 시간은 매일 기록에서 셉니다.
  const s = summarize(period, anchor);
  const eff = effectiveDates(), books = loadBooks().filter(b => { const x = eff(b); return x >= s.a && x <= s.z; });
  const cnt = {}, pages = {};
  // 읽는 책은 권 수, 듣기(집중듣기·흘려듣기)는 매일 기록에 입력한 시간을 분으로 셉니다.
  // 듣기 시간 = 매일 기록의 시간 + 책 등록·수정에서 넣은 듣기 시간
  const listenBook = c => books.filter(b => b.cat === c.key).reduce((t, b) => t + (Number(b.listenMin) || 0), 0);
  const listenTotal = CATS.filter(c => !c.reading).reduce((t, c) => t + listenBook(c), 0);
  CATS.forEach(c => { cnt[c.key] = c.reading ? books.filter(b => b.cat === c.key).length : s.res[c.key].minutes + listenBook(c); });
  CATS.filter(c=>c.reading).forEach(c=>{pages[c.key]=bookPages(books.filter(b=>b.cat===c.key));});
  const readPages=Object.values(pages).reduce((a,b)=>a+b,0);
  const readBooks = CATS.filter(c => c.reading).reduce((n, c) => n + cnt[c.key], 0);
  const today = todayStr(), end = s.z < today ? s.z : today;
  const n = s.a <= end ? Math.round((new Date(end + 'T00:00:00') - new Date(s.a + 'T00:00:00')) / 86400000) + 1 : 1;
  const minutes = s.minutes + listenTotal;
  return { s, cnt, pages, readPages, readBooks, minutes, avgMin: minutes / n, avgBooks: readBooks / n };
}
function barsFor(period, anchor) {
  const s = summarize(period, anchor), dayMap = {};
  const eff = effectiveDates();
  loadBooks().forEach(b => { const x = eff(b); if (x) dayMap[x] = (dayMap[x] || 0) + 1; });
  const count = date => dayMap[date] || 0;
  if (period === 'week') return [0,1,2,3,4,5,6].map(i => ({ label: '월화수목금토일'[i], v: count(addDays(s.a, i)) }));
  if (period === 'month') {
    const len = Math.round((new Date(s.z + 'T00:00:00') - new Date(s.a + 'T00:00:00')) / 86400000) + 1;
    return Array.from({ length: len }, (_, i) => ({ label: String(i + 1), v: count(addDays(s.a, i)) }));
  }
  const y = s.a.slice(0, 4);
  return Array.from({ length: 12 }, (_, m) => {
    const pre = `${y}-${pad(m + 1)}`;
    return { label: (m + 1) + '월', v: Object.keys(dayMap).filter(k => k.startsWith(pre)).reduce((sum, k) => sum + dayMap[k], 0) };
  });
}

/* ---------- 화면: 통계 ---------- */

function koreanLevel(b){
 const raw=String(b.level||b.jkLevel||'').trim().toUpperCase();
 if(raw==='미분류')return '미분류';
 const m=raw.match(/^(?:JK)?(10|[0-9])$/)||String(b.title||'').match(/^\s*\[JK(10|[0-9])\]/i)||String(b.arStage||'').match(/\bJK(10|[0-9])\b/i);
 return m?'JK'+Number(m[1]):'미분류';
}
function stageOptionsHtml(b){
  const isKo=b.cat==='한글책읽기';
  const cur=isKo?koreanLevel(b):personalJLevel(b);
  const items=isKo?['미분류',...Array.from({length:11},(_,i)=>'JK'+i)]:['미분류',...Array.from({length:11},(_,i)=>'J'+i)];
  return items.map(k=>`<option value="${k}" ${k===cur?'selected':''}>${!isKo&&/^J\d+$/.test(k)?personalJLabel(k):k}</option>`).join('');
}
function stageHintHtml(b,p){
  const rec=recommendStage(b);
  if(!rec)return '<small class="muted">제목을 입력하면 추천 단계(영어 J0~J10 · 한글 JK0~JK10)가 자동 표시됩니다.</small>';
  const cur=(b.cat==='한글책읽기'?koreanLevel(b):personalJLevel(b));
  const applied=cur===rec.stage;
  return `<div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:4px;padding:5px 8px;border-radius:8px;background:#eef6ff;font-size:0.82rem;color:#1e3a8a"><span>✨ 추천 단계: <b>${esc(rec.stage)}</b> (${esc(rec.reason)})</span><button type="button" class="btn small" data-apply-rec="${p}" data-rec-stage="${esc(rec.stage)}" style="padding:2px 8px;font-size:0.78rem">${applied?'적용됨':'적용'}</button></div>`;
}
function updateStageRecommendUI(p){
  const catEl=$(p+'Cat'),titleEl=$(p+'Title'),pagesEl=$(p+'Pages'),arEl=$(p+'Ar'),box=$(p+'StageRec'),sel=$(p+'Level');
  if(!catEl||!box)return;
  const cat=catEl.value;
  const probe={cat,title:titleEl?.value||'',pages:Number(pagesEl?.value)||0,ar:arEl?.value||'',level:sel?.value||''};
  const rec=recommendStage(probe);
  box.innerHTML=stageHintHtml({...probe,level:sel?.value||''},p);
}
document.addEventListener('change',e=>{
  if(e.target.id==='fLevel'||e.target.id==='eLevel'){
    e.target.dataset.userTouched='1';
    updateStageRecommendUI(e.target.id[0]);
    return;
  }
  if(!['fCat','eCat'].includes(e.target.id))return;
  const p=e.target.id[0];
  if(p==='e'){const arBox=$('editSheet').querySelector('[data-edit-ar]');if(arBox)arBox.hidden=['한글책읽기','흘려듣기','집중듣기'].includes(e.target.value);
    const domWrap=$('eDomainWrap');if(domWrap)domWrap.hidden=e.target.value!=='한글책읽기';}
  document.querySelectorAll('[data-reading-field]').forEach(el=>{if(el.querySelector('input,select')?.id.startsWith(p))el.hidden=listenCat(e.target.value);});
  document.querySelectorAll('[data-stage-box]').forEach(el=>{
    if(el.dataset.stageBox!==p)return;
    const isBookStage=['영어책읽기','한글책읽기','집중듣기'].includes(e.target.value);
    el.hidden=!isBookStage;
    const lbl=el.querySelector('label.lbl'),sel=$(p+'Level');
    if(lbl)lbl.textContent=e.target.value==='한글책읽기'?'한글책 단계 (JK0~JK10)':'영어책 단계 (J0~J10)';
    if(sel){delete sel.dataset.userTouched;sel.innerHTML=stageOptionsHtml({cat:e.target.value,level:''});}
    updateStageRecommendUI(p);
  });
});
function levelInput(b,p){
  const isBookStage=['영어책읽기','한글책읽기','집중듣기'].includes(b.cat);
  const lblText=b.cat==='한글책읽기'?'한글책 단계 (JK0~JK10)':'영어책 단계 (J0~J10)';
  return `<div data-reading-field ${listenCat(b.cat)?'hidden':''}><label class="lbl">책 종류</label><select id="${p}Kind">${(b.cat==='한글책읽기'?KO_KINDS:BOOK_KINDS).map(k=>`<option ${kindOf(b)===k?'selected':''}>${k}</option>`).join('')}</select></div><input type="hidden" id="${p}ListenLevel" value="${esc(b.listenLevel||'미분류')}"><div class="full" data-stage-box="${p}" ${isBookStage?'':'hidden'}><label class="lbl">${lblText}</label><select id="${p}Level">${stageOptionsHtml(b)}</select><div id="${p}StageRec">${stageHintHtml(b,p)}</div></div><input type="hidden" id="${p}Words" value="${b.wordCount||''}">`;
}

function actualBookAR(b){
 for(const raw of [b.ar,b.arStage]){if(raw==null)continue;const str=String(raw).trim();const m=str.match(/^(?:AR\s*)?(\d+(?:\.\d+)?)$/i)||str.match(/\bAR\s*(\d+(?:\.\d+)?)(?=\s|\/|$)/i);if(m)return Number(m[1]);}return null;
}
function arGroup(raw){
 if(raw===null || raw===undefined || String(raw).trim()==='')return '미분류';
 const str=String(raw).trim();if(!/^\d+(?:\.\d+)?$/.test(str))return '미분류';
 const n=Number(str);if(!Number.isFinite(n)||n<0)return '미분류';return n>=10?'10.0 이상':Math.floor(n)+'.0–'+Math.floor(n)+'.9';
}
function schoolPeriod(date){
 if(!importDate(date))return null;const [y,m]=date.split('-').map(Number);return {year:m<3?y-1:y,quarter:Math.floor(((m+9)%12)/3)};
}
const PERSONAL_J_AR=['0.3~1.0','0.8~1.6','1.2~2.2','1.6~2.7','2.0~3.2','2.5~3.7','3.0~4.2','3.5~4.7','4.0~5.2','4.5~5.8','5.0~7.0'];
const EN_TITLE_STAGE_RULES=[
  {stage:'J0',reason:'원드리스·유아 그림책 키워드',re:/\b(flotsam|journey|quest|return|chalk|wave|shadow|goodnight moon|brown bear|dear zoo|where'?s spot|pat the bunny|touch and feel|first words|baby)\b/i},
  {stage:'J1',reason:'초기 리더스·기초 그림책 시리즈',re:/\b(biscuit|pete the cat|clifford|mais[ey]|spot|peppa pig|little critter|step into reading 1|i can read my first|bob books|froggy|curious george|corduroy|tiddler|gruffalo|very hungry caterpillar)\b/i},
  {stage:'J2',reason:'초기 리더스 2단계·짧은 대화문 시리즈',re:/\b(elephant\s*&\s*piggie|piggie|fly guy|henry and mudge|frog and toad|danny and the dinosaur|amelia bedelia|biscuit|mr\.?\s*putter|arthur|berenstain bears|dr\.?\s*seuss|cat in the hat|green eggs|fox in socks|one fish two fish|you are \(?not\)? small|llama llama|pigeon|don'?t let the pigeon)\b/i},
  {stage:'J3',reason:'얼리 챕터북 입문 시리즈',re:/\b(nate the great|mercy watson|young cam jansen|horrible harry|junie b\.?\s*jones|marvin redpost|flat stanley|ivy\s*&\s*bean|ivy and bean|judy moody|stink|princess in black|rainbow magic|baghead|owl diaries|dragon masters|heidi heckelbeck|bad guys)\b/i},
  {stage:'J4',reason:'대표 챕터북·그림책 심화 시리즈',re:/\b(magic tree house|cam jansen|boxcar children|amber brown|ramona|cleary|beverly cleary|clementine|knuffle bunny|olivia|eloise|madeline|lilly'?s purple|stuart little|charlotte'?s web|magic school bus|who was|what was|where is)\b/i},
  {stage:'J5',reason:'중급 챕터북·문고판 시리즈',re:/\b(a to z mysteries|geronimo stilton|thea stilton|roald dahl|matilda|bfg|charlie and the chocolate|james and the giant peach|fantastic mr fox|wayside school|diary of a wimpy kid|wimpy kid|dork diaries|captain underpants|dog man|room on the broom|encyclopedia brown|frindle|andrew clements)\b/i},
  {stage:'J6',reason:'중·고학년 소설·지식 논픽션 시리즈',re:/\b(narnia|lion,? the witch|chronicles of narnia|little house|laura ingalls|anne of green gables|secret garden|wind in the willows|holes|louis sachar|wonder|rj palacio|because of winn-dixie|kate dicamillo|tale of despereaux|miss alaineus|percy jackson|lightning thief|series of unfortunate events)\b/i},
  {stage:'J7',reason:'장편 판타지·청소년 소설 시리즈',re:/\b(harry potter|hobbit|keeper of the lost cities|wings of fire|warriors|erin hunter|artemis fowl|alex rider|divergent|maze runner|giver|lois lowry|number the stars|hatchet|gary paulsen|queen of the falls)\b/i},
  {stage:'J8',reason:'중등 이상 장편 소설·심화 논픽션',re:/\b(hunger games|lord of the rings|eragon|his dark materials|golden compass|sherlock holmes|agatha christie|animal farm|fahrenheit 451|to kill a mockingbird|catcher in the rye|tales from outer suburbia)\b/i},
  {stage:'J9',reason:'청소년·성인 교양 원서 수준',re:/\b(1984|brave new world|pride and prejudice|jane eyre|great gatsby|of mice and men|lord of the flies|frankestein|frankenstein|dracula|little women|sapiens|guns,? germs)\b/i},
  {stage:'J10',reason:'성인 문학·전문 원서 수준',re:/\b(ulysses|moby[-\s]dick|war and peace|crime and punishment|les miserables|brothers karamazov|silmarillion|brief history of time)\b/i}
];
const KO_TITLE_STAGE_RULES=[
  {stage:'JK1',reason:'영유아 보드북·첫 그림책·말놀이 키워드',re:/(보드북|사운드북|촉감책|초점책|까꿍|돌잡이|베이비|아기그림책|말놀이|의성어|의태어|잠자리\s*그림책|생활동화|똥|방귀|배변|양치|목욕|사과가\s*쿵|달님\s*안녕|구름빵)/},
  {stage:'JK2',reason:'기초 그림책 (기승전결이 단순한 일상 그림책)',re:/(백희나|앤서니\s*브라운|존\s*버닝햄|레오\s*리오니|알사탕|수박\s*수영장|무지개\s*물고기|괴물들이\s*사는\s*나라)/},
  {stage:'JK3',reason:'본격 그림책·초기 읽기책 키워드',re:/(첫\s*읽기|읽기\s*독립|그림책\s*버스|비룡소\s*물들숲|웅진\s*주니어|강아지똥|마당을\s*나온\s*암탉|내\s*짝꿍\s*최영대|만희네\s*집|지각대장\s*존)/},
  {stage:'JK4',reason:'저학년 문고·전래 옛이야기 그림책 키워드',re:/(저학년|1학년|2학년|읽기책|문고|책읽는곰|온고지신|고릴라박스|아홉\s*살|열\s*살|몽실\s*언니|가방\s*들어주는\s*아이|건방진\s*도도|엉덩이\s*탐정|신비아파트|마법천자문|전래동화|전래\s*그림책|옛이야기|명작동화|깜냥)/},
  {stage:'JK5',reason:'중학년 문고·추리·위인·지식입문 키워드',re:/(3학년|4학년|중학년|추리|탐정|과학\s*상식|why\?|와이\s*시리즈|그리스\s*로마\s*신화|이상한\s*과자\s*가게|전천당|푸른\s*사자\s*와니니|위인전|인물\s*이야기)/},
  {stage:'JK6',reason:'중·고학년 문고·한국사·생물도감 키워드',re:/(5학년|6학년|고학년|한국사|세계사|역사\s*신문|과학\s*공화국|어린이\s*과학|용선생|설민석|삼국유사|삼국사기|초등\s*인문|생물\s*도감|동물\s*도감|멸종|어린\s*왕자|나의\s*라임\s*오렌지나무|모모)/},
  {stage:'JK7',reason:'고학년 문고·청소년 입문 키워드',re:/(청소년\s*입문|과학\s*콘서트|수학\s*귀신|역사\s*동화|수학\s*여왕)/},
  {stage:'JK8',reason:'청소년 도서 입문·중학 연계 장편 소설',re:/(중학\s*국어|해리\s*포터|나니아|반지의\s*제왕|갈매기의\s*꿈|연금술사|동물농장|중학생|중등|청소년\s*문학|창비\s*청소년|사계절\s*청소년|문학과지성|완득이|아몬드|페인트|시간을\s*파는\s*상점|위저드\s*베이커리|난장이가\s*쏘아올린|우리들의\s*일그러진)/},
  {stage:'JK9',reason:'청소년 권장도서·문학 고전·인문 교양서',re:/(권장도서|필독서|톰\s*소여|허클베리|15소년\s*표류기|80일간|고전\s*문학|세계문학전집|민음사|펭귄클래식|정의란\s*무엇인가|코스모스|이기적\s*유전자|데미안|수레바퀴\s*아래서|이방인|변신|노인과\s*바다|고등학생)/},
  {stage:'JK10',reason:'성인 수준 교양·인문·학술·고전 심화서',re:/(사피엔스|총\s*균\s*쇠|파리\s*대왕|제인\s*에어|사기열전|논어|맹자|장자|국가론|군주론|자본론|순수이성비판|역사란\s*무엇인가|과학혁명의\s*구조|불안|침묵의\s*봄)/}
];
function recommendStage(b){
  const cat=b?.cat==='집중듣기'?'영어책읽기':(b?.cat||'영어책읽기');
  if(!['영어책읽기','한글책읽기'].includes(cat))return null;
  const rawTitle=String(b?.title||'').trim();
  const pages=Number(b?.pages)||0;
  const ar=parseFloat(String(b?.ar||'').trim());
  const bracket=rawTitle.match(/\[(J(?:K)?\s*(?:10|[0-9]))\]/i);
  if(bracket){
    const code=bracket[1].replace(/\s+/g,'').toUpperCase();
    if((cat==='한글책읽기'&&code.startsWith('JK'))||(cat==='영어책읽기'&&/^J\d+$/.test(code))){
      return {stage:code,reason:'제목 대괄호 표기 자동 인식'};
    }
  }
  if(cat==='영어책읽기'){
    if(!Number.isNaN(ar)&&ar>0){
      const ranges=[[0.3,1.0],[0.8,1.6],[1.2,2.2],[1.6,2.7],[2.0,3.2],[2.5,3.7],[3.0,4.2],[3.5,4.7],[4.0,5.2],[4.5,5.8],[5.0,99]];
      let best=0,bestDist=999;
      ranges.forEach(([lo,hi],idx)=>{
        const mid=(lo+Math.min(hi,7.0))/2;
        const inRange=ar>=lo&&ar<=hi;
        const dist=inRange?Math.abs(ar-mid)*0.2:Math.abs(ar-mid)+10;
        if(dist<bestDist){bestDist=dist;best=idx;}
      });
      return {stage:'J'+best,reason:`AR ${ar} 기준 추천 (개인 기준 ${PERSONAL_J_AR[best]})`};
    }
    if(!rawTitle&&!pages)return null;
    for(const r of EN_TITLE_STAGE_RULES){
      if(r.re.test(rawTitle))return {stage:r.stage,reason:r.reason};
    }
    return null;
  }
  if(cat==='한글책읽기'){
    if(!rawTitle&&!pages)return null;
    for(const r of KO_TITLE_STAGE_RULES){
      if(r.re.test(rawTitle))return {stage:r.stage,reason:'개인 기록용 추정 · '+r.reason};
    }
    if(/기후|환경|지구온난화|탄소|생태|에너지/.test(rawTitle)){
      return {stage:'JK5',reason:'개인 기록용 추정 · 환경·과학 주제어 기준 (공식 단계 아님)'};
    }
    if(pages>0){
      const limits=[[20,'JK1'],[44,'JK2'],[72,'JK3'],[120,'JK4'],[160,'JK5'],[220,'JK6'],[300,'JK7'],[360,'JK8'],[450,'JK9']];
      const stage=(limits.find(([max])=>pages<=max)||[Infinity,'JK10'])[1];
      return {stage,reason:'개인 기록용 추정 · '+pages+'쪽 분량 기준 (내용 난이도 확인 필요)'};
    }
    return {stage:'JK3',reason:'개인 기록용 임시 추천 · 제목만으로 정확한 단계 판정은 어려워요. 쪽수를 입력하거나 단계를 직접 선택해 주세요.'};
  }
  return null;
}

function personalJLevel(b){const m=[b.level,b.arStage,b.ar,b.title].map(x=>String(x||'')).join(' ').match(/\bJ\s*(10|[0-9])\b/i);return m?'J'+Number(m[1]):'미분류';}
function personalJLabel(k){return /^J\d+$/.test(k)?k+' · AR '+PERSONAL_J_AR[Number(k.slice(1))]:k;}
function levelSummary(books,cat,year,mode,metric,basis='ar'){
 const keys=basis==='kind'?(cat==='한글책읽기'?KO_KINDS:BOOK_KINDS):cat!=='한글책읽기'&&basis==='j'?[...Array.from({length:11},(_,i)=>'J'+(10-i)),'미분류']:cat==='한글책읽기'?[...Array.from({length:11},(_,i)=>'JK'+(10-i)),'미분류']:[...Array.from({length:10},(_,i)=>i+'.0–'+i+'.9'),'10.0 이상','미분류'];
 const labels=mode==='year'?Array.from({length:5},(_,i)=>String(year-4+i)):mode==='month'?Array.from({length:12},(_,i)=>((i+2)%12+1)+'월'):['3~5월','6~8월','9~11월','12~2월'];
 const values=Object.fromEntries(keys.map(k=>[k,labels.map(()=>0)]));let undated=0;
 books.filter(b=>b.cat===cat).forEach(b=>{const p=schoolPeriod(b.date);if(!p){undated++;return;}const col=mode==='year'?p.year-(year-4):p.year===year?(mode==='month'?(Number(b.date.slice(5,7))+9)%12:p.quarter):-1;if(col<0||col>=labels.length)return;
 const k=basis==='kind'?kindOf(b):cat==='한글책읽기'?koreanLevel(b):basis==='j'?personalJLevel(b):arGroup(actualBookAR(b));values[k][col]+=metric==='pages'?bookPages([b]):1;});
 return {keys,labels,values,undated,totals:labels.map((_,i)=>keys.reduce((n,k)=>n+values[k][i],0))};
}
function viewBookKinds(books,cat,year,mode){
 const d=levelSummary(books,cat,year,mode,'pages','kind'),counts=levelSummary(books,cat,year,mode,'count','kind');
 return `<section class="card"><h2>${cat==='한글책읽기'?'한글책':'영어책'} 종류별 분석</h2>
 <p class="muted">위에서 선택한 기간 기준 · 책 등록·수정의 ‘책 종류’로 집계합니다. 쪽수 아래에 (권수)를 표시합니다.</p>
 <div style="overflow:auto"><table class="tbl level-reading-table" style="min-width:${mode==='month'?'1160':'600'}px"><thead><tr><th>책 종류</th>${d.labels.map(l=>`<th>${l}</th>`).join('')}<th>합계</th></tr></thead><tbody>${d.keys.map(k=>`<tr><th>${esc(k)}</th>${d.values[k].map((n,i)=>`<td>${readingAmount(n,counts.values[k][i])}</td>`).join('')}<td>${readingAmount(d.values[k].reduce((a,b)=>a+b,0),counts.values[k].reduce((a,b)=>a+b,0))}</td></tr>`).join('')}<tr><th>합계</th>${d.totals.map((n,i)=>`<td>${readingAmount(n,counts.totals[i])}</td>`).join('')}<td>${readingAmount(d.totals.reduce((a,b)=>a+b,0),counts.totals.reduce((a,b)=>a+b,0))}</td></tr></tbody></table></div>
 <p class="muted">종류를 지정하지 않은 책은 미분류에 포함합니다. 날짜 미확인 ${d.undated}건은 제외합니다.</p></section>`;
}
function viewStats(){
 const tab=state.levelTab||'overview';
 const menu=`<div class="seg">${[['overview','독서통계'],['ko','한글책 단계'],['en','영어책 단계']].map(([v,t])=>`<button type="button" data-act="levelTab" data-arg="${v}" class="${tab===v?'on':''}">${t}</button>`).join('')}</div>`;
 return menu+(tab==='overview'?viewStatsOverview():viewLevels(tab));
}
function viewLevels(tab){
 const year=state.levelYear||schoolPeriod(todayStr()).year,mode=state.levelMode||'month',metric=state.levelMetric||'count',cat=tab==='ko'?'한글책읽기':'영어책읽기';
 const basis=state.levelBasis||'j';const books=loadBooks(),d=levelSummary(books,cat,year,mode,'pages',basis),counts=levelSummary(books,cat,year,mode,'count',basis);
 return `<section class="card"><h2>${tab==='ko'?'한글책 단계별':basis==='j'?'영어책 J단계·AR 범위별':'영어책 AR 지수별'} 분석</h2><div class="row"><button class="btn" data-act="levelYear" data-arg="-1">◀</button><b>${year}학년도</b><button class="btn" data-act="levelYear" data-arg="1">▶</button></div><p class="muted">${mode==='year'?(year-4)+'년 3월 ~ '+(year+1)+'년 2월':year+'년 3월 ~ '+(year+1)+'년 2월'} · 학년도 기준 · 실제 기록 날짜 기준</p>
 <div class="seg">${[['month','월별'],['year','연도별'],['quarter','분기별']].map(([v,t])=>`<button class="${mode===v?'on':''}" data-act="levelMode" data-arg="${v}">${t}</button>`).join('')}</div>
 <p class="muted">쪽수 아래에 (권수)를 함께 표시합니다. 월별 표는 옆으로 밀어 볼 수 있습니다.</p>
 ${tab==='en'?`<div class="seg"><button data-act="levelBasis" data-arg="j" class="${basis==='j'?'on':''}">J단계·AR 범위</button><button data-act="levelBasis" data-arg="ar" class="${basis==='ar'?'on':''}">실제 AR별</button></div><p class="muted">${basis==='j'?'개인 기록용 기준 · 등록한 J단계로 집계합니다.':'입력된 실제 AR 지수로 집계합니다.'}</p>`:''}
 <div style="overflow:auto"><table class="tbl level-reading-table" style="min-width:${mode==='month'?'1160':'600'}px"><thead><tr><th>${tab==='ko'?'단계':basis==='j'?'J단계 / 개인 AR 범위':'AR'}</th>${d.labels.map(l=>`<th>${l}</th>`).join('')}<th>합계</th></tr></thead><tbody>${d.keys.map(k=>`<tr><th>${tab==='en'&&basis==='j'?personalJLabel(k):k}</th>${d.values[k].map((n,i)=>`<td>${readingAmount(n,counts.values[k][i])}</td>`).join('')}<td>${readingAmount(d.values[k].reduce((a,b)=>a+b,0),counts.values[k].reduce((a,b)=>a+b,0))}</td></tr>`).join('')}<tr><th>합계</th>${d.totals.map((n,i)=>`<td>${readingAmount(n,counts.totals[i])}</td>`).join('')}<td>${readingAmount(d.totals.reduce((a,b)=>a+b,0),counts.totals.reduce((a,b)=>a+b,0))}</td></tr></tbody></table></div>
 <p class="muted">날짜 미확인 ${d.undated}건은 기간 통계에서 제외했습니다. 듣기 활동은 읽은 권수·쪽수에 포함하지 않습니다. 미분류도 합계와 비율에 포함합니다. 연도별은 선택 학년도까지 최근 5개 학년도입니다.</p>
 <details><summary>단계·AR 분류 기준</summary><p>한글책은 등록·수정 화면의 JK0~JK10을 사용합니다. 기존 제목의 [JK6] 같은 표기도 읽습니다. 영어책은 입력된 실제 AR을 0점대, 1점대 등으로 구분합니다. AR이 없으면 미분류로 남깁니다. J단계에서 AR을 추정하지 않습니다.</p><p>등록 한 건을 1권으로 집계합니다. 재독을 따로 등록했다면 각각 포함합니다. Word Count는 단어 수로, 쪽수가 아닙니다. 이전에 단어 수를 쪽수에 넣은 기록은 실제 쪽수로 수정해 주세요.</p><p>첨부 목록은 J0~J8의 일부 그림책 표본입니다. 제목 옆 괄호 숫자를 AR로 읽지 않습니다. J단계별 공식 AR 환산 범위는 이 자료로 확정할 수 없습니다. 같은 시리즈라도 권마다 AR을 따로 확인합니다.</p>
<table class="tbl"><tr><th>첨부 J단계</th><th>대조 도서</th><th>AR / 확인 상태</th></tr>
<tr><td>J0</td><td>Flotsam, Journey 등</td><td>미확인 · 0으로 대입 금지</td></tr>
<tr><td>J1</td><td>Lemons Are Not Red 등</td><td>미확인</td></tr>
<tr><td>J2</td><td>You Are (Not) Small 등</td><td>미확인</td></tr>
<tr><td>J3</td><td>Baghead</td><td>1.8 · TeachingBooks 검색자료, 공식 재확인 필요</td></tr>
<tr><td>J4</td><td>Knuffle Bunny: A Cautionary Tale (1권)</td><td>1.6 · AR Bookfinder 확인</td></tr>
<tr><td>J5</td><td>Room on the Broom</td><td>3.7 · AR Bookfinder 확인</td></tr>
<tr><td>J6</td><td>Miss Alaineus: A Vocabulary Disaster</td><td>5.3 · TeachingBooks 검색자료, 공식 재확인 필요</td></tr>
<tr><td>J7</td><td>Queen of the Falls</td><td>5.7 · AR Bookfinder 확인</td></tr>
<tr><td>J8</td><td>Tales from Outer Suburbia</td><td>6.5 · OverDrive 전자책 판본 확인</td></tr></table>
<p>위 값은 각 책의 사례이며 단계 전체의 평균·최솟값·최댓값이 아닙니다. 확인일: 2026-12-07. 등록된 책에 자동으로 덮어쓰지 않습니다. J3 사례 1.8보다 J4 사례 1.6이 낮으므로 J가 높다고 모든 책의 AR이 높아지는 것은 아닙니다.</p>
<p>영어 통계 구간: AR 0.0–0.9, 1.0–1.9, …, 9.0–9.9, 10.0 이상, 미분류. 이 구간은 앱의 집계 기준이며 잠수네 공식 환산표가 아닙니다. AR 숫자가 확인된 책만 해당 구간에 넣습니다.</p>
<p>데이터 관리: ISBN·정확한 제목·저자·판본을 맞춘 뒤 AR(ATOS Book Level), J단계, 출처 URL, 확인일을 별도로 관리하세요. AR Points는 AR 지수와 다르며 Word Count는 쪽수가 아닙니다. 출처와 확인일은 현재 비고에 기록할 수 있습니다.</p>
<p><a target="_blank" rel="noopener" href="https://www.arbookfind.com/bookdetailprint.aspx?l=EN&q=82297">Knuffle Bunny 공식</a> · <a target="_blank" rel="noopener" href="https://www.arbookfind.com/bookdetail.aspx?client=WKAR&l=EN&q=61672">Room on the Broom 공식</a> · <a target="_blank" rel="noopener" href="https://www.arbookfind.com/bookdetailprint.aspx?l=EN&q=143316">Queen of the Falls 공식</a> · <a target="_blank" rel="noopener" href="https://school.teachingbooks.net/tb.cgi?tid=19577">Baghead 참고</a> · <a target="_blank" rel="noopener" href="https://school.teachingbooks.net/tb.cgi?tid=4577">Miss Alaineus 참고</a> · <a target="_blank" rel="noopener" href="https://centralcoast.overdrive.com/media/326260">Tales from Outer Suburbia 참고</a></p></details></section>`+viewBookKinds(books,cat,year,mode);
}

function viewStatsOverview() {
  const p = state.period, anc = state.statDate;
  const cur = statsFor(p, anc), prev = statsFor(p, shiftAnchor(p, anc, -1)), pl = PREV_LABEL[p];
  const dm = Math.round(cur.avgMin - prev.avgMin), dk = (cur.avgBooks - prev.avgBooks).toFixed(1);
  const bars = barsFor(p, anc), max = Math.max(1, ...bars.map(b => b.v));
  const chartTitle = p === 'week' ? '주간 독서 기록' : p === 'month' ? `일별 독서 기록 (${new Date(anc + 'T00:00:00').getMonth() + 1}월)` : '월별 독서 기록';
  return `
  <section class="card">
    <div class="mini-seg">${[['week','주간'],['month','월간'],['year','연간']].map(([k, l]) => `<button type="button" class="${p === k ? 'on' : ''}" data-act="period" data-arg="${k}">${l}</button>`).join('')}</div>
    <div class="date-card" style="margin-top:8px"><button type="button" class="icon-btn" data-act="statShift" data-arg="-1" aria-label="이전 기간">‹</button><b class="stat-period">${periodLabel(p, anc)}</b><button type="button" class="icon-btn" data-act="statShift" data-arg="1" aria-label="다음 기간">›</button></div>
  </section>
  <section class="card" style="background:var(--accent-soft);text-align:center"><div class="muted">${BANNER_LABEL[p]}</div><b style="font-size:24px;color:var(--accent)">총 ${cur.readPages.toLocaleString()}쪽</b><span class="muted" style="margin-left:6px">${cur.readBooks}권</span></section>
  <section class="card"><div class="tile-grid">
    ${CATS.map(c => `<div class="tile">${iconSrc(c.key) ? menuIconHtml(c.key, '', 'width:26px;height:26px;object-fit:contain') : ''}<span class="tile-lb">${esc(TILE_LABEL[c.key] || c.label)}</span>${c.reading ? `<b>${(cur.pages[c.key] || 0).toLocaleString()}쪽</b><span class="tile-sub">${cur.cnt[c.key]}권</span>` : `<b>${fmtMin(cur.cnt[c.key])}</b>`}</div>`).join('')}
  </div></section>
  <section class="card" style="display:grid;grid-template-columns:1fr 1fr;gap:7.2px;text-align:center">
    <div><div class="muted">일평균 독서시간</div><b style="font-size:19.55px">${fmtMin(cur.avgMin)}</b><div class="muted">(${pl} 대비 ${dm >= 0 ? '+' : ''}${dm}분)</div></div>
    <div><div class="muted">일평균 독서량</div><b style="font-size:19.55px">${cur.avgBooks.toFixed(1)}권</b><div class="muted">(${pl} 대비 ${dk >= 0 ? '+' : ''}${dk}권)</div></div>
  </section>
  <section class="card"><b>${chartTitle}</b>
    <div style="display:flex;align-items:flex-end;gap:2.7px;height:120px;margin-top:9px;border-bottom:1px solid var(--line)">
      ${bars.map(b => `<div style="flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center"><small class="muted" style="font-size:11.5px">${b.v || ''}</small><div style="width:100%;max-width:18px;height:${Math.round(b.v / max * 100)}%;background:var(--accent);border-radius:5px 5px 0 0"></div></div>`).join('')}
    </div>
    <div style="display:flex;gap:2.7px;margin-top:3.6px">${bars.map(b => `<div style="flex:1;text-align:center;font-size:11.5px;color:var(--sub)">${b.label}</div>`).join('')}</div>
  </section>`;
}

/* ---------- 화면: 마이 ---------- */
const settingsExpanded=new Set();
document.addEventListener('toggle',e=>{
 const k=e.target.dataset?.settingsGroup;
 if(!k||!e.target.isConnected)return;
 if(e.target.open)settingsExpanded.add(k);else settingsExpanded.delete(k);
},true);
function viewSettings() {
  const tab = state.myView === 'stats' ? 'stats' : 'settings';
  return `<div class="seg seg-top"><button data-act="myView" data-arg="stats" class="${tab === 'stats' ? 'on' : ''}">독서 통계</button><button data-act="myView" data-arg="settings" class="${tab === 'settings' ? 'on' : ''}">마이 · 백업</button></div>`
    + (tab === 'stats' ? viewStats() : myPage());
}
function myPage() {
  const p = profile(), users = registeredUsers();
  return `
  <section class="card profile-card">
    <div class="avatar" aria-hidden="true">📖</div>
    <div class="profile-main"><b>${esc(p.name)}</b><small>${esc(p.grade || '학년 미입력')} · ${users.length > 1 ? users.length + '명 사용 중' : '기록 1명'}</small></div>
    <button type="button" class="btn tiny ghost" data-act="openUsers">사용자 전환</button>
  </section>
  ${backupCard()}
  ${settingsGroups()}`;
}
function settingsGroups(){
 const root=document.createElement('div');root.innerHTML=settingsContent();
 const titles={
 '사용자 관리':['👤','사용자'],
 '저장 · 백업':['💾','저장·백업'],
 '기록장 설정':['📝','이름·학년'],
 '국립중앙도서관 검색':['🔎','도서 검색 연결'],
 '엑셀·CSV 가져오기':['📊','엑셀 가져오기'],
 '하단 메뉴 관리':['📱','하단 메뉴'],
 '시스템 설정':['⚙️','화면·글씨'],
 '분류 아이콘 사진·이모티콘':['🖼️','분류 아이콘'],
 '매일 메뉴 추가 · 수정 · 삭제':['📚','매일 공부 메뉴']
 };
 const notes={
 '사용자 관리':'독서 기록은 사용자별로 저장됩니다.',
 '저장 · 백업':'입력 즉시 자동 저장 · 백업은 현재 사용자 기록만 포함합니다.',
 '엑셀·CSV 가져오기':'같은 제목·분류·날짜는 중복 제외',
 '하단 메뉴 관리':'이름을 비우면 그림만 표시',
 '분류 아이콘 사진·이모티콘':'홈·매일·등록의 분류 아이콘 · 모든 사용자 공통',
 '매일 메뉴 추가 · 수정 · 삭제':'한 번 추가하면 매일 표시됩니다.'
 };
 [...root.children].forEach(card=>{
 const h=card.querySelector('h2');if(!h)return;
 const title=h.textContent.trim();
 if(title==='백업 · 복원'){card.remove();return;}
 card.querySelectorAll('p').forEach(p=>{
  if(p.id==='saveStatus')return;
  if(title==='저장 · 백업'&&p.querySelector('strong'))return;
  p.remove();
 });
 const info=titles[title]||['🔧',title],details=document.createElement('details');
 details.className='card my-settings-group';details.dataset.settingsGroup=title;
 if(settingsExpanded.has(title))details.open=true;
 const summary=document.createElement('summary');
 summary.innerHTML='<span aria-hidden="true">'+info[0]+'</span><b>'+esc(info[1])+'</b><span class="settings-chevron" aria-hidden="true">⌄</span>';
 details.append(summary);h.remove();
 const body=document.createElement('div');body.className='my-settings-body';
 if(notes[title]){const note=document.createElement('p');note.className='muted';note.textContent=notes[title];body.append(note);}
 while(card.firstChild)body.append(card.firstChild);
 if(title==='저장 · 백업'&&state.mergeReport){const report=document.createElement('p');report.setAttribute('role','status');report.textContent=state.mergeReport;body.append(report);}
 details.append(body);card.replaceWith(details);
 });
 const labels={chooseFolder:'📁 백업 폴더',disconnectFolder:'연결 해제',backup:'⬇ 백업 저장',restore:'⬆ 복원·병합',beforeMergeBackup:'병합 전 백업',switchUser:'사용자 전환',addUser:'＋ 사용자 추가',linkAll:'통계에 반영',cleanTitles:'제목 정리'};
 root.querySelectorAll('[data-act]').forEach(b=>{if(labels[b.dataset.act])b.textContent=labels[b.dataset.act];});
 return root.innerHTML;
}
function settingsContent() {
  const p = profile();
  return `${userPanel()}
  <section class="card"><h2>저장 · 백업</h2>
<p id="saveStatus" role="status">${esc(saveMessage)}</p>
<p>자동 백업 폴더: <strong>${esc(read('readingFolderName', '미지정'))}</strong></p>
<button class="btn" data-act="chooseFolder">백업 폴더 선택</button>
<button class="btn" data-act="disconnectFolder">폴더 연결 해제</button>
<button class="btn" data-act="beforeMergeBackup">합치기 전 기록 다운로드</button>${state.mergeFallback ? '<button class="btn" data-act="mergeFallbackDownload">합친 기록 파일 다운로드</button>' : ''}
<button class="btn" id="recoverInputButton" type="button">마지막 입력 복원</button>
<p class="muted">입력한 글자와 숫자는 이 기기에 바로 저장됩니다. HTML 파일 자체에는 기록이 저장되지 않으니 백업 파일을 따로 보관해 주세요.</p>
<p class="muted">${esc(state.mergeReport || '백업을 가져오면 기존 기록과 합칩니다. 적용 전에 변경 건수를 확인합니다.')}</p>
<p class="muted">폴더 지정이 되는 브라우저에서는 사용자별 자동 백업 파일에 변경 내용을 저장합니다. 휴대폰에서는 내려받은 뒤 파일 앱에서 원하는 폴더로 옮겨 주세요.</p>
</section>
<section class="card"><h2>기록장 설정</h2>
    <div class="grid2"><div><label class="lbl">이름</label><input data-profile="name" value="${esc(p.name)}"></div><div><label class="lbl">학년</label><input data-profile="grade" value="${esc(p.grade)}"></div></div>
  </section>
  <section class="card"><h2>엑셀·CSV 가져오기</h2>
    <div class="grid2"><div><label class="lbl">가져올 분류</label><select id="impCat"><option value="auto">파일의 분류 열 사용</option>${CATS.map(c => `<option value="${c.key}">${c.label}</option>`).join('')}</select></div><div style="align-self:end"><button class="btn primary" style="width:100%" data-act="imp">파일 선택</button></div></div>
    <p class="muted">제목(도서명), 저자, 쪽수, AR, 평점, 날짜 열을 인식합니다. 같은 제목·분류·날짜는 중복으로 건너뜁니다. 가져온 책은 날짜별 기록에도 들어가 독서 통계에 바로 반영됩니다.</p>
    <button class="btn" style="width:100%;margin-top:6px" data-act="linkAll">이전에 가져온 책을 독서 통계에 반영</button>
    <button class="btn" style="width:100%;margin-top:6px" data-act="cleanTitles">제목 불필요 문자(J2, JK) 일괄 정리</button>
  </section>
  ${bottomSettings()}
  ${displaySection()}
  ${iconSection()}
  ${menuSection()}`;
}

/* ---------- 하단 메뉴 이름·이모티콘 ---------- */
const KEY_NAV = 'readingNav';
const NAV_DEF = {
  home:{label:'홈', icon:''},
  records:{label:'매일', icon:''},
  search:{label:'등록', icon:''},
  shelf:{label:'책장', icon:''},
  settings:{label:'마이', icon:''}
};
/* 화면마다 하나씩만 있는 선 아이콘 (그림 파일 없이도 선명하게 보입니다) */
const NAV_SVG = {
  home:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 10.7 12 3.8l8.5 6.9"/><path d="M5.6 9.6V20h12.8V9.6"/><path d="M9.8 20v-5.4h4.4V20"/></svg>',
  records:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.6A1.6 1.6 0 0 1 5.6 4H19v16H5.6A1.6 1.6 0 0 1 4 18.4Z"/><path d="M8 8.5h7M8 12.5h7M8 16.5h4"/></svg>',
  search:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m20 20-4.4-4.4"/></svg>',
  shelf:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4.5h4.6V19H4z"/><path d="M10.2 4.5h4.6V19h-4.6z"/><path d="m16.6 5.6 3.3 1.2-3 12.2-3.2-1.1z"/></svg>',
  books:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.6A1.6 1.6 0 0 1 5.6 4H19v16H5.6A1.6 1.6 0 0 1 4 18.4Z"/><path d="M8.4 4v16"/></svg>',
  stats:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5V11"/><path d="M10 19.5V4.5"/><path d="M16 19.5v-6"/><path d="M21.5 19.5h-19"/></svg>',
  settings:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.2" r="3.7"/><path d="M4.8 20c1.1-3.4 3.9-5.1 7.2-5.1s6.1 1.7 7.2 5.1"/></svg>'
};
const navCfg = () => { const s = read(KEY_NAV, {}); return Object.fromEntries(Object.keys(NAV_DEF).map(k => [k, { ...NAV_DEF[k], ...(s[k] || {}) }])); };
function setNav(key, field, value) { const s = read(KEY_NAV, {}); s[key] = { ...(s[key] || {}), [field]: value }; write(KEY_NAV, s); renderNav(); }
function renderNav() {
  const c = navCfg(), nav = $('bottomNav');
  if (!nav) return;
  nav.innerHTML = Object.keys(NAV_DEF).filter(k => !c[k]?.hidden).map(k => {
    const x = c[k] || NAV_DEF[k], label = String(x.label ?? NAV_DEF[k].label).trim();
    const icon = x.icon
      ? (String(x.icon).startsWith('data:')
          ? `<img src="${esc(x.icon)}" alt="">`
          : `<span class="ni">${esc(x.icon)}</span>`)
      : (NAV_SVG[k] || NAV_SVG.home);
    const dot = k === 'settings' && backupDue() ? '<i class="dot" aria-hidden="true"></i>' : '';
    return `<button type="button" data-act="go" data-arg="${k}" data-nav="${k}" aria-label="${esc(label || NAV_DEF[k].label)}" class="${state.page === k ? 'on' : ''} ${label ? '' : 'icon-only'}">${icon}${label ? `<span class="nav-label">${esc(label)}</span>` : ''}${dot}</button>`;
  }).join('');
  requestAnimationFrame(syncMenuSpacing);
}

/* ---------- 라우터 ---------- */


const STUDY_TEMPLATES='readingStudyTemplates';
function studyTemplates(){
 let list=read(STUDY_TEMPLATES,null);if(list!==null)return list;
 list=[];for(const d of loadDays().sort((a,b)=>a.date.localeCompare(b.date)))for(const x of d.studies||[]){
  if(!list.some(t=>t.id===x.id||t.title===x.title))list.push({id:x.id,title:x.title||'',start:d.date,active:true});
 }write(STUDY_TEMPLATES,list);return list;
}
function studyRows(d,home=false){
 const records=d.studies||[],templates=studyTemplates(),rows=[];
 for(const t of templates){
  const actual=records.find(x=>x.id===t.id||x.title===t.title);
  if(t.active!==false&&(!t.start||d.date>=t.start))rows.push({...t,hours:0,minutes:0,memo:'',...actual,id:t.id,title:t.title});
  else if(actual)rows.push({...actual,retired:true});
 }
 for(const x of records)if(!templates.some(t=>t.id===x.id||t.title===x.title))rows.push(x);
 return rows;
}
function updateStudyField(t){
 const key=t.dataset.study;if(!key)return;
 const templates=studyTemplates(),template=templates.find(x=>x.id===t.dataset.id);
 if(['title','group'].includes(key)&&template){template[key]=t.value;write(STUDY_TEMPLATES,templates);}
 updateDay(state.date,d=>{d.studies ||= [];let x=d.studies.find(x=>x.id===t.dataset.id||(template&&x.title===template.title));if(!x){x={id:t.dataset.id,title:template?.title||'',hours:0,minutes:0,memo:''};d.studies.push(x);}x[key]=['hours','minutes'].includes(key)?Math.max(0,Math.min(key==='minutes'?59:9999,Number(t.value)||0)):t.value;});
}

function studyMinutes(d){return (d.studies||[]).reduce((s,x)=>s+(Number(x.hours)||0)*60+(Number(x.minutes)||0),0);}
function studyPanel(d){
 const rows=studyRows(d).filter(x=>!x.retired),mins=studyMinutes(d);
 return `<details class="study-card"${(mins||state.studyOpen||!rows.length)?' open':''}><summary><span>공부 기록</span><span class="muted">${mins?fmtMin(mins):rows.length?'접힘':'비어 있음'}</span></summary><div class="study-body"><button type="button" class="btn ghost small" data-study-add>＋ 공부 추가</button><p class="muted" style="margin-top:6px">한 번 추가한 항목은 매일 표시됩니다. 시간·메모는 날짜별로 자동 저장됩니다.</p>${rows.map(x=>`<div class="study-summary"><label class="lbl">공부할 내용</label><input data-study="title" data-id="${esc(x.id)}" value="${esc(x.title||'')}" placeholder="예: 수학 문제집, 과학 탐구">${groupPick('data-study="group" data-id="'+esc(x.id)+'"',x.group)}<div class="time-row"><input type="number" min="0" data-study="hours" data-id="${esc(x.id)}" value="${Number(x.hours)||0}" aria-label="공부 시간">시간 <input type="number" min="0" max="59" data-study="minutes" data-id="${esc(x.id)}" value="${Number(x.minutes)||0}" aria-label="공부 분">분</div><label class="lbl">메모</label><textarea data-study="memo" data-id="${esc(x.id)}" rows="2">${esc(x.memo||'')}</textarea><button type="button" class="btn tiny danger" data-study-delete="${esc(x.id)}">매일 항목 삭제</button></div>`).join('')||'<p class="muted">공부 추가를 눌러 기록을 만들어 주세요.</p>'}</div></details>`;
}
function matchesList(b,q){q=String(q||'').trim().toLocaleLowerCase();return !q||(normalizeIsbn(q)&&[b.isbn,b.rawBarcode].some(x=>normalizeIsbn(x)===normalizeIsbn(q)))||[b.rawBarcode,b.isbn,b.title,b.author].some(v=>String(v||'').toLocaleLowerCase().includes(q));}
function listSearch(kind,withScan=true){return `<div class="list-search"><div class="search-bar"><input id="${kind}ListQuery" class="search-input" value="${esc(state[kind+'Query']||'')}" placeholder="제목 · 저자 · 바코드" aria-label="목록 검색">${withScan?`<button type="button" class="icon-btn" data-scan="${kind}" aria-label="바코드 · 카메라 열기">📷</button>`:''}<button type="button" class="btn primary" data-list-search="${kind}">찾기</button></div>${toolsFor(kind+'ListQuery')}</div>`;}
document.addEventListener('input',e=>updateStudyField(e.target));
document.addEventListener('click',e=>{const t=e.target.closest('button');if(!t)return;if(t.hasAttribute('data-study-add')){const templates=studyTemplates();templates.push({id:uid(),title:'',start:state.date,active:true});write(STUDY_TEMPLATES,templates);render();}if(t.dataset.studyDelete&&confirm('매일 표시되는 이 공부 항목을 삭제할까요? 이미 입력한 날짜별 기록은 보관합니다.')){write(STUDY_TEMPLATES,studyTemplates().map(x=>x.id===t.dataset.studyDelete?{...x,active:false}:x));render();}if(t.dataset.listSearch){const k=t.dataset.listSearch;state[k+'Query']=$(k+'ListQuery').value;render();}if(t.dataset.listClear){state[t.dataset.listClear+'Query']='';render();}});
document.addEventListener('toggle',e=>{const d=e.target;if(!d||!d.open||!d.dataset||!d.dataset.shelfDetails)return;const b=loadShelf().find(x=>x.id===d.dataset.shelfDetails);if(b&&loanNeedsFetch(b))loanFetchBook(b.id,false);},true);
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&/^(shelf|books)ListQuery$/.test(e.target.id)){e.preventDefault();state[e.target.id.replace('ListQuery','')+'Query']=e.target.value;render();}});


const views = { shelf:viewShelf, home:viewHome, search:viewSearch, records:viewRecord, books:viewBooks, stats:viewStats, settings:viewSettings };
function render() {
  document.querySelectorAll('[data-nav]').forEach(b => b.classList.toggle('on', b.dataset.nav === state.page));
  $('app').innerHTML = (views[state.page] || viewHome)();
  if (state.page === 'search' || state.page === 'shelf') renderForm();
  renderNav();
  restoreExtraInputs();
  mountSaveIndicator();
  setBrand();
  mountCovers($('app'));
}


/* ---------- 자동 저장 ---------- */
function syncMenuSpacing(){
 const header=document.querySelector('header'),nav=$('bottomNav');
 const safe=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe'))||0;
 document.body.style.paddingTop=((header?.getBoundingClientRect().height||56)+10)+'px';
 document.body.style.paddingBottom=((nav?.getBoundingClientRect().height||68)+14)+'px';
}
window.addEventListener('resize',syncMenuSpacing);
if(typeof ResizeObserver!=='undefined'){const menuObserver=new ResizeObserver(syncMenuSpacing);['bottomNav'].forEach(id=>menuObserver.observe($(id)));}
function syncDraft() {
  if ($('sQ')) state.q = $('sQ').value;
  if ($('sCat')) state.searchCat = $('sCat').value;
  if (state.draft && $('fIsbn') && normalizeIsbn($('fIsbn').value) !== normalizeIsbn(state.draft.isbn)) { coverCache.delete(coverKey(state.draft)); if (!String(state.draft.cover || '').startsWith('data:')) state.draft.cover = ''; state.draft.coverCandidates = []; }
  if (state.draft && $('fCat')) Object.assign(state.draft, { title:$('fTitle')?.value||'',author:$('fAuthor')?.value||'',bookKind:$('fKind')?.value||'미분류', listenLevel:$('fListenLevel')?.value||'미분류', level:$('fLevel')?.value || '', wordCount:Number($('fWords')?.value)||0, cat:$('fCat').value, score:Number($('fScore')?.value) || 0, pages:Number($('fPages')?.value) || 0, ar:$('fAr')?.value || state.draft.ar || '', domain:$('fCat').value === '한글책읽기' ? (state.draft.domain || '') : '' , date:$('fDate').value, memo:$('fMemo').value, isbn:$('fIsbn').value, listen:Number($('fListen')?.value) || 0 });
  const draftSaved = write(KEY_DRAFT, { q:state.q, searchCat:state.searchCat, draft:state.draft });
  if ($('autoNote') && draftSaved) $('autoNote').textContent = '자동 저장됨 · ' + new Date().toLocaleTimeString('ko-KR', { hour:'2-digit', minute:'2-digit' });
}

/* ---------- 책 선택 팝업 ---------- */
function openPicker() {
  const day = getDay(state.date), books = loadBooks(), eff = effectiveDates();
  $('pickTitle').textContent = '책 불러오기 · ' + state.date;
  $('pickList').innerHTML = CATS.map(c => {
    const sel = new Set(day.categories[c.key].items), list = books.filter(b => b.cat === c.key && (state.pickAll || eff(b) === state.date || sel.has(b.id)));
    return `<div style="margin-top:9px"><b>${c.label}</b>` + (list.length ? list.map(b => `<label class="prow"><input type="checkbox" data-cat="${c.key}" value="${b.id}" ${sel.has(b.id) ? 'checked' : ''} style="width:20px;min-height:20px">${coverImage(b)}<span class="bt"><b>${esc(b.title)}</b><small>${b.pages ? b.pages + '쪽' : ''}${b.score ? ' · ' + b.score + '점' : ''}</small></span></label>`).join('') : '<p class="muted">이 날짜에 등록된 책이 없습니다.</p>') + '</div>';
  }).join('');
  mountCovers($('pickList'));
  $('picker').classList.add('show');
}
function applyPick() {
  const boxes = [...$('pickList').querySelectorAll('input[data-cat]')];
  updateDay(state.date, d => {
    CATS.forEach(c => {
      if (!boxes.some(i => i.dataset.cat === c.key)) return; // 등록된 책이 없는 섹터는 그대로 둠
      d.categories[c.key].items = boxes.filter(i => i.dataset.cat === c.key && i.checked).map(i => i.value);
    });
  });
  $('picker').classList.remove('show'); render();
}

/* ---------- 검색: Google Books(레거시 피드 · API) + Open Library 통합 ----------
 * 폰에서 HTML 파일을 file:// · content:// 주소로 바로 열면 서버가 없어 브라우저가 CORS를 적용합니다.
 * 그래서 '키 없이' CORS를 허용하는 곳만 씁니다.
 *  1) Google Books 레거시 피드(books.google.com/books/feeds) — Access-Control-Allow-Origin: *,
 *     한국 도서 수록률이 높고 ISBN·제목 모두 찾아 줍니다. fetch가 막히면 JSONP(script 태그)로 재시도합니다.
 *  2) Google Books API(v1) — 키 없이 부르면 하루 할당량이 자주 소진(429)됩니다. 될 때만 보탭니다.
 *  3) Open Library — 영문·해외 도서 보완용.
 */
const hasHangul = s => /[가-힣]/.test(s);
const normTitle = s => String(s || '').replace(/[\s\-:·()\[\]'"]/g, '').toLowerCase();

function googleIsbn(v) {
  const ids = v.industryIdentifiers || [];
  const isbn13 = ids.find(x => x.type === 'ISBN_13')?.identifier;
  const isbn10 = ids.find(x => x.type === 'ISBN_10')?.identifier;
  return normalizeIsbn(isbn13 || isbn10 || ids[0]?.identifier || '');
}
function googleCover(v) {
  const raw = v.imageLinks?.thumbnail || v.imageLinks?.smallThumbnail || v.imageLinks?.medium || '';
  return safeCover(raw.replace(/^http:\/\//i, 'https://'));
}

/* ---------- Google Books 레거시 피드 (키 없음 · 한국 도서 검색용) ---------- */
let gfeedSeq = 0;
function gfeedJsonp(params) {
  return new Promise((resolve, reject) => {
    const cb = '__gbFeedCb' + (++gfeedSeq);
    const script = document.createElement('script');
    let done = false;
    const clean = () => { done = true; try { delete window[cb]; } catch {} script.remove(); };
    const timer = setTimeout(() => { if (!done) { clean(); reject(new Error('timeout')); } }, 12000);
    window[cb] = data => { if (done) return; clearTimeout(timer); clean(); resolve(data); };
    script.onerror = () => { if (done) return; clearTimeout(timer); clean(); reject(new Error('script')); };
    const p = new URLSearchParams({ ...params, alt: 'json-in-script', callback: cb });
    script.src = 'https://books.google.com/books/feeds/volumes?' + p.toString();
    document.head.appendChild(script);
  });
}
async function gfeedFetch(params) {
  const p = new URLSearchParams({ ...params, alt: 'json' });
  const url = 'https://books.google.com/books/feeds/volumes?' + p.toString();
  try {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 9000);
    try {
      const r = await fetch(url, { signal: controller.signal });
      if (!r.ok) throw new Error('http:' + r.status);
      return await r.json();
    } finally { clearTimeout(timer); }
  } catch (e) {
    return await gfeedJsonp(params); // CORS·네트워크가 막히면 script 태그로 한 번 더
  }
}
const gval = v => v == null ? '' : Array.isArray(v) ? v.map(gval).filter(Boolean).join(', ') : typeof v === 'object' ? String(v.$t || '') : String(v);
const FORMAT_WORDS = /^(양장본|양장|반양장|HardCover|Hardcover|hardcover|Hard cover|빅북|더책|보드북|팝업북|개정판|전자책|eBook|E-book|세트|합본|특별판|한정판)/i;
function tidySearchTitle(raw) {
  let t = String(raw || '').replace(/^\uFEFF/, '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  // "(양장본 HardCover)", "(빅북)"처럼 책 형태만 적은 꼬리표는 떼어 냅니다. (똑똑한 책꽂이 12) 같은 시리즈 표기는 남깁니다.
  for (let i = 0; i < 3; i++) {
    const next = t.replace(/\s*[\(\[]([^\)\]]{1,30})[\)\]]\s*$/, (m, inner) => FORMAT_WORDS.test(inner.trim()) ? '' : m);
    if (next === t) break;
    t = next.trim();
  }
  return t;
}
function gfeedPages(e) {
  const m = (e['dc$format'] || []).map(gval).join(' ').match(/(\d{1,5})\s*pages?/i);
  return m ? Number(m[1]) || 0 : 0;
}
function gfeedIsbn(e) {
  const list = (e['dc$identifier'] || []).map(gval).map(x => normalizeIsbn(x)).filter(Boolean);
  return list.find(x => /^97[89]/.test(x)) || list[0] || '';
}
function gfeedBook(e) {
  const title = tidySearchTitle(gval(e['dc$title']) || gval(e.title));
  if (!title) return null;
  const gid = gval(e.id).split('/').pop();
  const date = gval(e['dc$date']);
  return {
    title,
    author: gval(e['dc$creator']).replace(/\s*,\s*/g, ', '),
    cover: '',
    coverGoogle: gid,
    pages: gfeedPages(e),
    isbn: gfeedIsbn(e),
    pub: gval(e['dc$publisher']),
    year: (date.match(/\d{4}/) || [''])[0],
    desc: gval(e['dc$description']).slice(0, 1500),
    lang: gval(e['dc$language'])
  };
}
async function searchGoogleFeed(q, max) {
  const d = await gfeedFetch({ q, 'max-results': String(max || 20) });
  const feed = d && d.feed;
  if (!feed) return [];
  const entries = Array.isArray(feed.entry) ? feed.entry : feed.entry ? [feed.entry] : [];
  return entries.map(gfeedBook).filter(Boolean);
}

/* ---------- Google Books API(v1) — 할당량이 남아 있을 때만 ---------- */
async function searchGoogleApi(q, isISBN, clean, ko) {
  const p = new URLSearchParams({ q: isISBN ? 'isbn:' + clean : q, maxResults: '20', printType: 'books' });
  if (ko && !isISBN) p.set('langRestrict', 'ko');
  const d = await fetchBookData('https://www.googleapis.com/books/v1/volumes?' + p);
  const out = [];
  for (const i of (d.items || [])) {
    const v = i.volumeInfo;
    if (!v?.title) continue;
    out.push({
      title: tidySearchTitle(v.subtitle ? `${v.title} : ${v.subtitle}` : v.title),
      author: (v.authors || []).join(', '),
      cover: googleCover(v),
      pages: Number(v.pageCount) || 0,
      isbn: googleIsbn(v) || (isISBN ? clean : ''),
      pub: v.publisher || '',
      year: String(v.publishedDate || '').slice(0, 4),
      desc: v.description || '',
      lang: v.language || ''
    });
  }
  return out;
}

/* ---------- Open Library (영문·해외 도서 보완) ---------- */
async function searchOpenLibrary(q, isISBN, clean) {
  const olParams = isISBN ? { q: 'isbn:' + clean, limit: '10' } : { q: q, limit: '15' };
  let d = await fetchBookData('https://openlibrary.org/search.json?' + new URLSearchParams(olParams));
  if (isISBN && !(d.docs || []).length) {
    d = await fetchBookData('https://openlibrary.org/search.json?' + new URLSearchParams({ isbn: clean, limit: '10' }));
  }
  const out = [];
  for (const v of (d.docs || []).slice(0, 15)) {
    const isbnList = v.isbn || [];
    const docIsbn = normalizeIsbn(isbnList.find(x => String(x).replace(/\D/g, '').length === 13) || isbnList[0] || '') || (isISBN ? clean : '');
    out.push({
      title: v.title || '',
      author: (v.author_name || []).join(', '),
      cover: v.cover_i ? `https://covers.openlibrary.org/b/id/${v.cover_i}-M.jpg?default=false` : '',
      pages: Number(v.number_of_pages_median) || 0,
      isbn: docIsbn,
      coverEdition: v.cover_edition_key || '',
      pub: (v.publisher || [])[0] || '',
      year: v.first_publish_year ? String(v.first_publish_year) : '',
      desc: '',
      lang: (v.language || [])[0] || ''
    });
  }
  return out.filter(b => b.title);
}

async function enrichMissingPages(items) {
  const targets = items.filter(b => !b.pages && b.isbn).slice(0, 4);
  await Promise.allSettled(targets.map(async b => {
    try {
      const ol = await fetchBookData('https://openlibrary.org/api/books?' + new URLSearchParams({
        bibkeys: 'ISBN:' + b.isbn, format: 'json', jscmd: 'data'
      }));
      const k = ol['ISBN:' + b.isbn];
      if (!k) return;
      if (k.number_of_pages) b.pages = Number(k.number_of_pages) || 0;
      if (!b.cover && (k.cover?.medium || k.cover?.small)) b.cover = safeCover(k.cover.medium || k.cover.small);
      if (!b.pub && k.publishers?.[0]?.name) b.pub = k.publishers[0].name;
    } catch {}
  }));
  return items;
}

function mergeBookResults(groups, q, exactIsbn, clean, isbnKey) {
  const out = [], seen = new Map();
  for (const list of groups) {
    for (const b of list || []) {
      if (!b || !b.title) continue;
      const key = b.isbn ? 'i:' + b.isbn + '|' + normTitle(b.title) : 't:' + normTitle(b.title) + '|' + normTitle(b.author);
      const hit = seen.get(key);
      if (hit) {
        ['author', 'pub', 'pages', 'cover', 'desc', 'year', 'isbn', 'coverGoogle'].forEach(k => { if (!hit[k] && b[k]) hit[k] = b[k]; });
        continue;
      }
      seen.set(key, b); out.push(b);
    }
  }
  const nq = normTitle(q);
  return out.map((b, i) => {
    let score = i * 0.01;
    const nt = normTitle(b.title);
    if (b.isbn && b.isbn === (clean || isbnKey)) score -= 100;
    if (nq && nt === nq) score -= 50;
    else if (nq && nt.startsWith(nq)) score -= 20;
    else if (nq && nt.includes(nq)) score -= 10;
    if (b.cover) score -= 1;   // 표지가 있는 쪽을 조금 앞으로
    if (b.pages) score -= 0.5;
    if (hasHangul(q) && b.lang === 'ko') score -= 5;   // 한글 검색이면 국내판을 먼저
    if (state.searchCat === '한글책읽기' && hasHangul(b.title)) score -= 4;   // 한글책 서랍에서 ISBN으로 찾을 때 국내판 우선
    return { b, score };
  }).sort((x, y) => x.score - y.score).map(x => x.b);
}

async function searchBooks(q) {
  const clean = normalizeIsbn(q);
  const digits = String(q).replace(/[\s-]/g, '');
  // 체크섬이 맞는 ISBN이면 그 번호로, 978·979로 시작하는 13자리면 그것도 ISBN으로 시도합니다.
  const isbnKey = clean || (/^97[89]\d{10}$/.test(digits) ? digits : '');
  const isISBN = Boolean(isbnKey), exactIsbn = Boolean(clean);
  const ko = hasHangul(q) || state.searchCat === '한글책읽기';
  state.nlNote = '';
  const jobs = [
    isISBN ? searchGoogleFeed('isbn:' + isbnKey, 20) : searchGoogleFeed('intitle:' + q, 20),
    searchGoogleApi(q, isISBN, isbnKey, ko),
    searchOpenLibrary(q, isISBN, isbnKey)
  ];
  const settled = await Promise.allSettled(jobs);
  const ok = settled.filter(r => r.status === 'fulfilled');
  if (!ok.length) throw new Error('offline');   // 모든 곳이 응답하지 않음
  let groups = ok.map(r => r.value).filter(Array.isArray);

  // 첫 조회가 비었으면 한 번 더 넓게 찾습니다 (ISBN 숫자만 / 제목만).
  if (!mergeBookResults(groups, q, isISBN, clean).length) {
    try {
      groups.push(isISBN ? await searchGoogleFeed(isbnKey, 15) : await searchGoogleFeed(q, 20));
    } catch {}
  }
  // 제목 검색에서 결과가 너무 적으면 제목 외 검색도 보탭니다.
  else if (!isISBN && groups[0].length < 3) {
    try { groups.push(await searchGoogleFeed(q, 20)); } catch {}
  }

  let items = mergeBookResults(groups, q, exactIsbn, clean, isbnKey);
  await enrichMissingPages(items.slice(0, 8));
  return items.map(b => ({ ...b, coverCandidates: coverUrls(b) }));
}

let lookupSeq = 0;
async function runSearch() {
  const raw = $('sQ')?.value.trim() || '';
  const clean = normalizeIsbn(raw), q = clean || raw;
  if (!q) { toast('제목 또는 ISBN을 입력하세요'); return; }
  if (q !== raw) { $('sQ').value = q; syncDraft(); }
  const seq = ++lookupSeq;
  if ($('sStatus')) $('sStatus').textContent = '책 정보를 찾는 중… (Google Books · Open Library)';
  let data = [], failed = false;
  try { data = await searchBooks(q); } catch { failed = true; }
  if (seq !== lookupSeq || state.q !== q) return;
  state.lastResults = data;
  state.nlNote = data.length
    ? `검색 결과 ${data.length}건 · 책을 선택하세요`
    : failed
      ? '도서 정보를 불러오지 못했습니다. 인터넷 연결을 확인한 뒤 다시 검색해 주세요.'
      : '검색 결과가 없습니다. 제목을 줄이거나 직접 등록해 주세요.';
  render();
}

async function copyBookTitle(index){
 const title=state.lastResults[index]?.title;if(!title)return;
 try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(title);toast('책 제목을 복사했습니다');return;}}catch{}
 const box=document.createElement('textarea');box.value=title;box.style='position:fixed;top:0;left:0;width:1px;height:1px';document.body.append(box);box.focus();box.select();box.setSelectionRange(0,title.length);
 let ok=false;try{ok=document.execCommand('copy');}catch{}box.remove();
 if(ok)toast('책 제목을 복사했습니다');else prompt('복사가 제한되어 있습니다. 아래 제목을 길게 눌러 복사하세요.',title);
}
function timeGroup(label,group){
 return group || (/취미/.test(label)?'취미':/수학/.test(label)?'수학':'공부')
}
function groupPick(attrs,v){
 return '<select aria-label="시간 분류" '+attrs+'>'+['','공부','취미','수학'].map(g=>'<option value="'+g+'" '+(g===v?'selected':'')+'>'+(g||'자동 분류')+'</option>').join('')+'</select>'
}
function timeSummary(day){
 const sum={공부:0,취미:0,영어:0,수학:0,한글책:0};
 function add(g,n){if(g!=='취미')sum.공부+=n;if(g!=='공부')sum[g]+=n}
 const d=getDay(day);
 for(const c of CATS){
 const [h,m]=shownTime(d.categories[c.key]||{hours:0,minutes:0,items:[]},c.key,day);
 add(c.custom?timeGroup(c.label,c.group):c.key==='한글책읽기'?'한글책':'영어',60*h+Number(m))
 }
 const ts=studyTemplates();
 for(const x of d.studies||[]){const t=ts.find(t=>x.id?t.id===x.id:t.title===x.title);add(timeGroup(t?.title||x.title,x.group||t?.group),60*(+x.hours||0)+(+x.minutes||0))}
 return '<div class="totals">'+Object.entries(sum).map(([g,n])=>'<div>'+g+'<b>'+Math.floor(n/60)+'시 '+n%60+'분</b></div>').join('')+'</div>'
}
function toolsFor(id){
 return '<div class="qtools"><button type="button" data-copyq="'+id+'">복사</button><button type="button" data-clearq="'+id+'">× 지우기</button></div>'
}
document.addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.dataset.scan)return startScan(b.dataset.scan,b.dataset.mode);
 if(b.dataset.scankey)return startScan(b.dataset.scankey);
 const id=b.dataset.copyq||b.dataset.clearq;if(!id)return;
 const el=$(id);if(b.dataset.copyq){
 if(!el.value)return toast('검색어를 입력하세요');
 try{await navigator.clipboard.writeText(el.value)}catch{el.focus();el.select();if(!document.execCommand('copy'))return toast('선택한 글자를 길게 눌러 복사하세요')}
 return toast('복사했어요')
 }
 el.value='';
 if(id==='sQ'){state.q='';state.lastScan=null;state.lastResults=[];state.nlNote='';syncDraft()}
 else{const k=id.replace('ListQuery','');state[k+'Query']='';state[k+'Page']=0}
 el.dispatchEvent(new Event('input',{bubbles:true}));render();$(id)?.focus()
});
/* ---------- ISBN 바코드: 책장 · 읽은 책 · 등록 공통 ----------
 * 실시간 카메라와 사진 인식은 js/scanner.js(BookScanner)가 맡고, 여기서는
 *  - 어느 화면의 버튼이 눌렸는지(key)에 따라 그 목록에서 먼저 찾고
 *  - 없으면 책 정보를 검색해 등록 화면으로 이어 줍니다.
 */
function barcodeOf(book){
  return normalizeIsbn(book && (book.isbn || book.rawBarcode)) ||
    String((book && (book.isbn || book.rawBarcode)) || '').replace(/[\s-]/g,'');
}
function matchByIsbn(list,isbn){
  const key=normalizeIsbn(isbn)||String(isbn||'').replace(/[\s-]/g,'');
  if(!key)return [];
  return (list||[]).filter(b=>barcodeOf(b)===key);
}
function startScan(key,mode){
  syncDraft();
  if(!window.BookScanner||typeof window.BookScanner.open!=='function'){
    toast('바코드 인식 기능을 불러오지 못했습니다. 앱을 다시 열어 주세요.');
    return;
  }
  // 📷 바코드를 누르면 '촬영' 버튼을 또 누르지 않아도 카메라가 바로 열립니다.
  //  앱·HTTPS 에서는 화면 속 후면 카메라, 파일로 연 경우(file:// · content://)에는
  //  폰의 기본 카메라가 같은 클릭 안에서 열립니다(scanner.js 의 mode:'auto').
  window.BookScanner.open({key,mode:mode==='photo'?'photo':'auto',onDone:applyScannedIsbn});
}
async function searchAfterScan(isbn,note){
  state.q=isbn;
  state.lastScan={barcode:isbn,at:new Date().toISOString()};
  state.lastResults=[];
  state.nlNote='ISBN '+isbn+' · 책 정보를 찾고 있습니다.';
  render();
  const field=$('sQ');
  if(field){field.value=isbn;syncDraft();field.scrollIntoView({block:'center'});}
  try{await runSearch()}catch{toast('번호는 확인했습니다. 인터넷 연결을 확인한 뒤 다시 검색해 주세요');}
  // 검색이 끝난 뒤에도 "책장에 없는 책" 같은 안내가 남도록 다시 붙입니다.
  if(note){state.nlNote=note+(state.nlNote?' '+state.nlNote:'');render();}
}
function applyScannedIsbn(isbn,key){
  const code=normalizeIsbn(isbn);
  if(!code){toast('ISBN 번호를 확인해 주세요');return;}
  toast('ISBN '+code);
  if(key==='isbn'){
    if(!state.draft){state.draft={title:'',author:'',cover:'',pages:0,cat:state.searchCat,level:'',score:0,date:state.date,memo:'',ar:''};}
    state.draft.isbn=code;
    if(!String(state.draft.cover||'').startsWith('data:')){state.draft.cover='';state.draft.coverCandidates=[];}
    coverCache.delete(coverKey(state.draft));
    renderForm();
    if($('fIsbn'))$('fIsbn').value=code;
    syncDraft();
    $('fIsbn')?.scrollIntoView({block:'center'});
    return;
  }
  if(key==='eisbn'){
    if(!state.editId)return;
    if($('eIsbn'))$('eIsbn').value=code;
    try{acts.editCover()}catch(e){toast('ISBN '+code+' 을 넣었습니다');}
    return;
  }
  if(key==='shelf'){
    const list=loadShelf(),hits=matchByIsbn(list,code);
    if(hits.length){
      state.shelfCat=hits[0].cat||state.shelfCat;
      state.shelfQuery=code;
      state.shelfPage=0;
      state.page='shelf';
      render();
      const box=$('shelfListQuery');if(box){box.value=code;box.scrollIntoView({block:'center'});}
      toast('책장에서 찾았습니다 · '+(hits[0].title||code));
      return;
    }
    state.page='shelf';
    searchAfterScan(code,'책장에 없는 책입니다. 아래 검색 결과에서 골라 책장에 등록하세요.');
    return;
  }
  if(key==='books'){
    const hits=matchByIsbn(loadBooks(),code);
    if(hits.length){
      state.booksQuery=code;
      state.filterCat='전체';
      state.booksPage=0;
      state.page='books';
      render();
      const box=$('booksListQuery');if(box){box.value=code;box.scrollIntoView({block:'center'});}
      toast('읽은 책에서 찾았습니다 · '+(hits[0].title||code));
      return;
    }
    state.page='search';
    searchAfterScan(code,'읽은 책에 없는 책입니다. 아래 검색 결과에서 골라 등록하세요.');
    return;
  }
  state.page='search';
  searchAfterScan(code);
}

function saveDraft() {
  const b = state.draft; if (!b) return;
  syncDraft();
  if(!b.title.trim()){toast('책 제목을 입력하세요');return;}
  const cat = $('fCat').value, list = state.page==='shelf'?loadShelf():loadBooks();
  if(state.page==='shelf'&&!['영어책읽기','한글책읽기'].includes(cat)){toast('책장은 영어책 또는 한글책으로 선택해 주세요');return;}
  if (list.some(x => x.title === b.title && x.cat === cat) && !confirm('같은 분류에 같은 제목이 있습니다. 한 번 더 등록할까요?')) return;
  const stagedDraft = extractStageFromTitle({ title: b.title, level: b.level });
  const recDraft = recommendStage({ cat, title: stagedDraft.title, pages: Number($('fPages').value) || 0, ar: ($('fAr')?.value || b.ar || '').trim() });
  const chosenLevel = (stagedDraft.level && stagedDraft.level !== '미분류') ? stagedDraft.level : (b.level && b.level !== '미분류' ? b.level : (recDraft?.stage || ''));
  const entryDate = $('fDate').value || state.date;
  const dayForBook = importDate(entryDate) || state.date || todayStr();
  const newItem = { id: uid(), title: stagedDraft.title, author: b.author || '', ...coverFields(b), rawBarcode:b.rawBarcode||b.isbn||'', publisher:b.publisher||b.pub||'', scannedAt:b.scannedAt||'', arStage:b.arStage||'', kdc:b.kdc||'', callNumber:b.callNumber||'', notes:b.notes||'', cat, pages: Number($('fPages').value) || 0,
    bookKind:b.bookKind||'미분류',listenLevel:b.listenLevel||'미분류',level:chosenLevel, wordCount:b.wordCount || 0, ar: ($('fAr')?.value || b.ar || '').trim(), score: Number($('fScore').value) || 0, domain: b.domain || '', date: entryDate, memo: $('fMemo').value.trim(), listenMin: Number(b.listen) || 0 };
  list.unshift(newItem);
  if(state.page==='shelf'){
    // 앞으로 읽을 책장: 책장에만 넣습니다(읽은 책·매일 기록은 '다 읽었어요'로 옮길 때 들어갑니다).
    if(!write(KEY_SHELF,list))return;
    state.shelfAdding=false;state.shelfCat=cat;state.page='shelf';
  }else{
    // 책 등록: 읽은 책에 저장하고, 그 날짜의 '매일' 기록에도 바로 넣습니다.
    if(!saveBooks(list))return;
    updateDay(dayForBook, d => {
      if (d.categories[cat] && !d.categories[cat].items.includes(newItem.id)) d.categories[cat].items.push(newItem.id);
    });
  }
  state.draft = null; const recovery=read('readingInputRecovery',{});delete recovery[inputScope()];write('readingInputRecovery',recovery); state.q = ''; state.lastResults = []; state.nlNote = '';
  write(KEY_DRAFT, { q:'', searchCat:state.searchCat, draft:null });
  render(); toast(state.page === 'shelf' ? '책장에 넣었습니다' : (state.page === 'search' ? '책을 등록하고 ' + (dayForBook || entryDate) + ' 기록에 넣었습니다' : '책을 등록했습니다'));
}

/* ---------- 엑셀·CSV 가져오기 ---------- */
function loadXlsx() {
  return window.XLSX ? Promise.resolve(window.XLSX) : Promise.reject(new Error('엑셀 읽기 기능이 누락되었습니다. 수정된 HTML 파일을 다시 열어 주세요.'));
}
const importHeader = s => String(s ?? '').replace(/\uFEFF/g,'').replace(/[\s_()（）·.\-]/g,'').toLowerCase();
const IMPORT_COLUMNS = {
 rawBarcode:['원본바코드'],arStage:['AR 지수 / J 단계'],publisher:['출판사','publisher'],scannedAt:['스캔일시'],kdc:['주제분류(KDC)','KDC'],callNumber:['완성청구기호','청구기호'],notes:['비고'],
  title:['도서명','제목','책제목','책이름','책명','도서제목','원서명','자료명','영상명','영상제목','콘텐츠명','컨텐츠명','프로그램명','DVD명','DVD제목','CD명','음원명','흘려듣기제목','서명','title','booktitle','bookname'],
  level:['단계','책단계','한글단계','JK','level'],wordCount:['단어수','wordcount'],author:['저자','작가','지은이','author'], date:['날짜','읽은날짜','읽은날','독서일','학습일','학습날짜','등록일','등록날짜','date','readdate'],
  cat:['분류','구분','활동','활동종류','기록종류','category','type'], pages:['쪽수','읽은쪽수','페이지','페이지수','pages','pagecount'],
  ar:['AR','AR지수','AR레벨','ATOS','ATOSlevel'], score:['평점','점수','평가','별점','score','rating'],
  isbn:['원본바코드','ISBN','ISBN13','국제표준도서번호'], cover:['도서 표지','표지','표지주소','cover'],
  focus:['집듣시간','집중듣기시간','집중듣기시간분','집중듣기분'], passive:['흘듣시간','흘려듣기시간','흘려듣기시간분','흘려듣기분'],
  time:['시간','재생시간','총시간','duration','듣기시간','듣기시간분','학습시간분','시간분','소요시간','분','minutes','listenmin'], memo:['메모','감상','한줄감상','memo']
};
function importColumn(row, names) { const set=new Set(names.map(importHeader)); return row.findIndex(x=>set.has(importHeader(x))); }
function importDate(v, date1904 = false) {
  const valid=(y,m,d)=>{const t=new Date(Date.UTC(y,m-1,d));return y>=1900 && y<=2100 && t.getUTCFullYear()===y && t.getUTCMonth()===m-1 && t.getUTCDate()===d ? `${y}-${pad(m)}-${pad(d)}` : '';};
  if(v instanceof Date && !isNaN(v))return valid(v.getFullYear(),v.getMonth()+1,v.getDate());
  const raw=String(v ?? '').trim();
  const compact=raw.match(/^(\d{4})(\d{2})(\d{2})$/);
  if(compact)return valid(+compact[1],+compact[2],+compact[3]);
  if(typeof v==='number' && v>=1 && v<100000){const d=XLSX.SSF.parse_date_code(v,{date1904});return d ? valid(d.y,d.m,d.d) : '';}
  const m=raw.match(/^(\d{4})[년.\/\-\s]+(\d{1,2})[월.\/\-\s]+(\d{1,2})(?:일|\b)/);
  return m ? valid(+m[1],+m[2],+m[3]) : '';
}
const parseDate = v => importDate(v);
function importMinutes(value) {
  if(typeof value==='number')return Number.isFinite(value) ? Math.max(0,Math.round(value)) : 0;
  const s=String(value ?? '').trim().toLowerCase().replace(/,/g,'');
  if(/^\d{1,3}:\d{2}(?::\d{2})?$/.test(s)){const [h,m,sec=0]=s.split(':').map(Number);return m<60 && sec<60 ? Math.round(h*60+m+sec/60) : 0;}
  const h=s.match(/(\d+(?:\.\d+)?)\s*(?:시간|h(?:ours?)?)/),m=s.match(/(\d+(?:\.\d+)?)\s*(?:분|m(?:in(?:utes?)?)?)/);
  if(h || m)return Math.round(Number(h?.[1]||0)*60+Number(m?.[1]||0));
  return /^\d+(?:\.\d+)?$/.test(s) ? Math.round(Number(s)) : 0;
}
function importCategory(raw, sheet, selected) {
  if(selected!=='auto')return selected;
  const v=importHeader(raw || sheet);
  const exact=CATS.find(c=>[c.key,c.label].some(x=>importHeader(x)===v));if(exact)return exact.key;
  if(/집듣|집중듣기/.test(v))return '집중듣기';if(/흘듣|흘려듣기/.test(v))return '흘려듣기';
  if(/한글|한국|국내|korean/.test(v))return '한글책읽기';return '영어책읽기';
}
async function importBuffer(file) {
  if(typeof file.arrayBuffer==='function')return await file.arrayBuffer();
  return await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('파일을 열지 못했습니다. 휴대폰에 저장한 파일을 다시 선택해 주세요.'));reader.readAsArrayBuffer(file);});
}
function importWorkbook(buffer, filename) {
  const bytes=new Uint8Array(buffer);
  const binary=(bytes[0]===0x50 && bytes[1]===0x4b) || (bytes[0]===0xd0 && bytes[1]===0xcf);
  if(binary)return XLSX.read(buffer,{type:'array',cellDates:false,cellNF:true});
  let text;
  if(bytes[0]===0xff && bytes[1]===0xfe)text=new TextDecoder('utf-16le').decode(bytes);
  else if(bytes[0]===0xfe && bytes[1]===0xff)text=new TextDecoder('utf-16be').decode(bytes);
  else {try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{text=new TextDecoder('euc-kr').decode(bytes);}}
  if(!text.trim())throw Error('빈 파일입니다. 기록이 들어 있는 파일을 선택해 주세요.');
  return XLSX.read(text.replace(/^\uFEFF/,''),{type:'string',raw:true,cellDates:false});
}
function showImportMapping(wb,file,selected){
 const box=document.createElement('div');box.style='position:fixed;inset:0;background:#0008;z-index:1000;overflow:auto;padding:18px';
 box.innerHTML=`<section class="card" style="max-width:620px;margin:auto;background:white;color:#222"><h2>엑셀 열 선택</h2><p>제목 열 이름이 달라 직접 연결이 필요합니다. 원본 파일은 바꾸지 않습니다.</p><label>시트<select id="mapSheet">${wb.SheetNames.map((n,i)=>`<option value="${i}">${esc(n)}</option>`).join('')}</select></label><label>데이터 시작 행<input id="mapStart" type="number" min="1" value="2"></label><div id="mapFields"></div><div id="mapPreview" style="overflow:auto;font-size:13px"></div><button id="mapApply" class="btn primary">선택한 시트 가져오기</button><button id="mapCancel" class="btn">취소</button></section>`;
 document.body.append(box);
 function draw(){
  const ws=wb.Sheets[wb.SheetNames[Number($('mapSheet').value)]],rows=XLSX.utils.sheet_to_json(ws,{header:1,defval:''});
  const count=Math.max(0,...rows.slice(0,30).map(r=>r.length));
  $('mapFields').innerHTML=Object.keys(IMPORT_COLUMNS).map(k=>`<label>${({level:'한글 단계',wordCount:'단어 수',title:'제목 (필수)',date:'실제 학습 날짜',time:'듣기 시간',focus:'집중듣기 시간',passive:'흘려듣기 시간',pages:'쪽수',score:'평점',author:'저자',cat:'분류',ar:'AR',isbn:'ISBN',cover:'표지 주소',memo:'메모'})[k]}<select data-map="${k}"><option value="-1">사용 안 함</option>${Array.from({length:count},(_,i)=>`<option value="${i}">${XLSX.utils.encode_col(i)}열 · ${esc(String(rows[0]?.[i]||rows[1]?.[i]||'').slice(0,50))}</option>`).join('')}</select></label>`).join('');
  $('mapPreview').innerHTML='<p>처음 5행 미리보기 (날짜가 없으면 오늘 기록에 넣지 않습니다)</p><table>'+rows.slice(0,5).map((r,i)=>'<tr><th>'+(i+1)+'</th>'+r.map(v=>'<td>'+esc(String(v))+'</td>').join('')+'</tr>').join('')+'</table>';
 }
 $('mapSheet').onchange=draw;draw();$('mapCancel').onclick=()=>box.remove();
 $('mapApply').onclick=()=>{
  const cols=Object.fromEntries([...box.querySelectorAll('[data-map]')].map(e=>[e.dataset.map,Number(e.value)]));
  if(cols.title<0){toast('제목으로 사용할 열을 선택해 주세요.');return;}
  const start=Number($('mapStart').value);if(!Number.isInteger(start)||start<1){toast('시작 행을 1 이상의 숫자로 입력해 주세요.');return;}
  const name=wb.SheetNames[Number($('mapSheet').value)];box.remove();if($('impCat'))$('impCat').value=selected;
  importFile(file,{...wb,SheetNames:[name]},{header:start-2,cols});
 };
}
let importingFile = false;
async function importFile(file, prepared=null, mapping=null) {
  if(!file || importingFile)return;
  importingFile=true;state.importReport='파일을 읽는 중…';
  if($('impStatus'))$('impStatus').textContent=state.importReport;
  try {
    if(file.size>50*1024*1024)throw Error('파일이 50MB보다 큽니다. 사진을 제외한 도서 목록을 저장해 주세요.');
    await loadXlsx();
    let wb;
    try {wb=prepared || importWorkbook(await importBuffer(file),file.name);}catch(e){throw Error('엑셀 파일을 해석하지 못했습니다. 암호가 걸렸거나 손상된 파일인지 확인해 주세요. 엑셀에서 새 xlsx 파일로 저장한 뒤 다시 선택할 수 있습니다.');}
    const shelfImport=state.importDestination==='shelf';
    const selected=$('impCat')?.value || 'auto',list=shelfImport?loadShelf():loadBooks(),newIds=new Set();
    const shelfIdentity=b=>{const barcode=String(b.rawBarcode||b.isbn||'').replace(/[\s-]/g,'');return JSON.stringify([b.cat,barcode?'barcode':'title',barcode||b.title,...(barcode?[]:[b.author||''])]);};
    const shelfIndex=new Map(list.map((b,i)=>[shelfIdentity(b),i]));
    const seen=new Set(list.map(b=>b.title.trim()+'|'+b.cat+'|'+b.date));
    let added=0,duplicates=0,skipped=0,undated=0,matchedSheets=0;const ignoredSheets=[];
    for(const sheetName of wb.SheetNames){
      const ws=wb.Sheets[sheetName];if(!ws || !ws['!ref'])continue;
      const rows=XLSX.utils.sheet_to_json(ws,{header:1,raw:true,defval:'',blankrows:true});
      const hi=mapping ? mapping.header : rows.slice(0,100).findIndex(r=>importColumn(r,IMPORT_COLUMNS.title)>=0);
      if(hi<0){ignoredSheets.push(sheetName);continue;}
      matchedSheets++;const cols=mapping ? mapping.cols : Object.fromEntries(Object.entries(IMPORT_COLUMNS).map(([k,v])=>[k,importColumn(rows[hi],v)]));
      const baseRow=XLSX.utils.decode_range(ws['!ref']).s.r;
      for(let ri=hi+1;ri<rows.length;ri++){
        const row=rows[ri],get=k=>cols[k]>=0 ? row[cols[k]] ?? '' : '';
        const title=String(get('title')).trim()||(shelfImport&&String(get('rawBarcode')||get('isbn')).trim()?'제목 미입력 · '+String(get('rawBarcode')||get('isbn')).trim():'');if(!row.some(v=>String(v).trim()))continue;
        if(!title || IMPORT_COLUMNS.title.map(importHeader).includes(importHeader(title))){skipped++;continue;}
        const cat=importCategory(get('cat'),sheetName,selected),date=importDate(get('date'),!!wb.Workbook?.WBProps?.date1904);
        if(shelfImport&&!['영어책읽기','한글책읽기'].includes(cat)){skipped++;continue;}
        const key=title+'|'+cat+'|'+date;if(!shelfImport&&seen.has(key)){duplicates++;continue;}seen.add(key);
        let listenMin=0;
        if(listenCat(cat)){
          const k=cat==='집중듣기' && cols.focus>=0 ? 'focus' : cat==='흘려듣기' && cols.passive>=0 ? 'passive' : 'time';
          const cell=cols[k]>=0 ? ws[XLSX.utils.encode_cell({r:baseRow+ri,c:cols[k]})] : null;
          const timeValue=typeof cell?.v==='number' && /[hms]/i.test(cell.z||'') && !/[yd]/i.test(cell.z||'') ? XLSX.SSF.format(cell.z,cell.v) : get(k);
          listenMin=importMinutes(timeValue);
        }
        const number=k=>Number(String(get(k)).replace(/,/g,'').replace(/(?:쪽|페이지|점)\s*$/,''))||0;
        const stagedImp = extractStageFromTitle({ title, level: String(get('level')).trim() });
        const b={id:uid(),title:stagedImp.title,author:String(get('author')).trim(),cover:safeCover(get('cover')),isbn:extractIsbn(get('isbn')),cat,
          level:stagedImp.level,wordCount:Math.max(0,number('wordCount')),pages:listenCat(cat)?0:Math.max(0,number('pages')),ar:String(get('ar')).trim(),score:Math.min(5,Math.max(0,number('score'))),date,memo:String(get('memo')).trim(),listenMin,src:'excel'};
        for(const k of ['rawBarcode','arStage','publisher','scannedAt','kdc','callNumber','notes'])if(cols[k]>=0)b[k]=String(get(k));
        if(b.arStage){const ar=b.arStage.match(/AR\s*(\d+(?:\.\d+)?)/i),lv=b.arStage.match(/\bJ[KD]?\d+\b/i);if(ar)b.ar=ar[1];if(lv)b.level=lv[0].toUpperCase();}
        if(shelfImport){const identity=shelfIdentity(b),idx=shelfIndex.get(identity)??-1;if(idx>=0){b.id=list[idx].id;b.lastRead=list[idx].lastRead;for(const k of ['cover','isbn','author','pages'])if(!b[k])b[k]=list[idx][k];list[idx]={...list[idx],...b};}else {shelfIndex.set(identity,list.length);list.push(b);}}else list.push(b);newIds.add(b.id);added++;if(!date)undated++;
      }
    }
    if(!matchedSheets){showImportMapping(wb,file,selected);return;}
    if(!added && !duplicates)throw Error('제목 열 아래에 불러올 책이 없습니다. 책 제목이 입력되어 있는지 확인해 주세요.');
    if(added){
      const destKey=shelfImport?KEY_SHELF:KEY_BOOK;
      const oldBooks=userStorage.getItem(destKey),oldDays=userStorage.getItem(KEY_DAY);
      try {userStorage.setItem(destKey,JSON.stringify(list));if(shelfImport)await flushShelfWrites();if(!shelfImport)linkBooks(b=>newIds.has(b.id),true);notifySaved();}
      catch(e){for(const [k,v] of [[destKey,oldBooks],[KEY_DAY,oldDays]]){if(v===null)userStorage.removeItem(k);else userStorage.setItem(k,v);}try{await flushShelfWrites();}catch{}throw e;}
    }
    state.importReport=`${added}건 ${shelfImport?'추가·갱신':'추가'} · 중복 ${duplicates}건 제외${skipped ? ' · 제목 없는 행 등 '+skipped+'건 제외' : ''}.`+(undated ? ` 날짜 미확인 ${undated}건은 목록에만 저장했습니다. 오늘 기록에 넣지 않았습니다.` : '')+(ignoredSheets.length ? ` 제목 열이 없는 시트 ${ignoredSheets.length}개는 제외했습니다.` : '');
    render();toast(`${added}건 추가 · 중복 ${duplicates}건 제외`);
  } catch(e) {
    const msg=e?.name==='QuotaExceededError' ? '기기 저장소에 저장하지 못했습니다. 이번 가져오기는 취소했으며 기존 기록을 유지합니다. 기기의 여유 공간을 확인해 주세요.' : (e?.message || '파일을 읽지 못했습니다. 파일을 다시 선택해 주세요.');
    state.importReport=msg;render();if($('impStatus'))$('impStatus').textContent=msg;alert(msg);
  } finally {importingFile=false;if($('impFile'))$('impFile').value='';}
}

/* 책장의 책을 날짜별 독서 기록에 연결합니다. 이미 어느 날짜에든 연결된 책은 건너뜁니다. */
function linkBooks(filter, strict = false) {
  const books = loadBooks(), days = loadDays(), byDate = new Map(days.map(d => [d.date, d]));
  const linked = new Set(days.flatMap(d => CATS.flatMap(c => d.categories[c.key].items)));
  let n = 0;
  books.filter(b => filter(b) && !linked.has(b.id)).forEach(b => {
    const dd = importDate(b.date);
    if (!dd) return;
    let day = byDate.get(dd);
    if (!day) { day = blankDay(dd); days.push(day); byDate.set(dd, day); }
    day.categories[b.cat].items.push(b.id); linked.add(b.id); n++;
  });
  if (n) { if (strict) userStorage.setItem(KEY_DAY, JSON.stringify(days)); else saveDays(days); }
  return n;
}

/* ---------- 이미지 ---------- */
async function toDataUrl(file, max = 512) {
  const img = new Image(); img.src = URL.createObjectURL(file); await img.decode();
  const r = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas'); c.width = img.naturalWidth * r; c.height = img.naturalHeight * r;
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(img.src);
  return c.toDataURL('image/png');
}

/* ---------- 파일 저장 (안드로이드 앱은 다운로드/ReadingLog 폴더에 저장) ---------- */
function saveTextFile(name,mime,text){
  const bridge=window.AndroidBridge;
  if(bridge&&typeof bridge.saveFile==='function'){
    try{
      const result=String(bridge.saveFile(name,mime||'application/json',text));
      if(result.indexOf('OK:')===0){toast('저장했습니다 · '+result.slice(3));return true;}
      toast('파일을 저장하지 못했습니다. '+result.replace(/^ERR:/,''));return false;
    }catch(e){toast('파일을 저장하지 못했습니다.');return false;}
  }
  const u=URL.createObjectURL(new Blob([text],{type:mime||'application/json'}));
  const a=document.createElement('a');a.href=u;a.download=name;
  document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(u),1000);
  return true;
}
function saveWorkbook(wb,name){
  const bridge=window.AndroidBridge;
  if(bridge&&typeof bridge.saveBase64File==='function'){
    try{
      const b64=XLSX.write(wb,{bookType:'xlsx',type:'base64'});
      const result=String(bridge.saveBase64File(name,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',b64));
      if(result.indexOf('OK:')!==0)throw Error(result.replace(/^ERR:/,''));
      toast('엑셀 파일을 저장했습니다 · '+result.slice(3));return true;
    }catch(e){toast('엑셀 저장에 실패했습니다. '+(e.message||''));return false;}
  }
  XLSX.writeFile(wb,name);
  return true;
}
function readFileText(file){
  return new Promise((resolve,reject)=>{
    if(typeof file.text==='function'){file.text().then(t=>resolve(String(t).replace(/^\uFEFF/,'')),reject);return;}
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result).replace(/^\uFEFF/,''));
    reader.onerror=()=>reject(Error('파일을 읽지 못했습니다.'));
    reader.readAsText(file,'UTF-8');
  });
}

/* ---------- 백업 ---------- */
function downloadBackup() {
  const data = backupSnapshot();
  if(!saveTextFile('독서기록_백업_' + todayStr() + '.json','application/json',JSON.stringify(data, null, 2)))return;
  write('readingLastBackup', todayStr());
  if (state.page === 'settings') render();
  setTimeout(() => { const b = document.querySelector('#backupNote'); if (b) b.remove(); }, 0);
}
/* 기록이 있는데 오늘 백업하지 않았는지 (하단 마이 메뉴 점 표시에도 씁니다) */
function backupDue() {
  const has = loadBooks().length || loadDays().length;
  return !!has && read('readingLastBackup', '') !== todayStr();
}
/* 마이 › 백업 카드: 앱을 열 때마다 화면을 덮던 노란 띠 대신 여기 한 곳에서만 알려 줍니다 */
function backupCard() {
  const last = read('readingLastBackup', '') || '', due = backupDue();
  return `<section class="card backup-card${due ? ' due' : ''}">
    <div class="bk-head">
      <div><b>백업</b><small>${last ? '마지막 백업 ' + esc(last.replace(/-/g, '.')) : '아직 백업한 적이 없어요'}</small></div>
      <span class="status-dot${due ? ' warn' : ' ok'}" aria-hidden="true"></span>
    </div>
    <div class="row"><button type="button" class="btn primary" data-act="backup">⬇ 백업 저장</button><button type="button" class="btn" data-act="restore">⬆ 복원 · 병합</button></div>
    <p class="muted" style="margin-top:8px">${due ? '기록이 있는데 오늘 백업하지 않았어요. 잠깐 사이에 저장해 두면 안심이에요.' : '최근 백업이 최신입니다. 백업 파일은 다른 휴대폰에서도 그대로 열립니다.'}</p>
  </section>`;
}
function mergeBackupData(current, incoming){
 const obj=x=>x&&typeof x==='object'&&!Array.isArray(x);
 if(!obj(incoming)||!['books','days','shelf'].some(k=>Array.isArray(incoming[k])))throw Error('독서기록 JSON 백업 파일이 아닙니다.');
 for(const k of ['books','days','shelf'])if(incoming[k]!==undefined&&(!Array.isArray(incoming[k])||incoming[k].some(x=>!obj(x))))throw Error(k+' 데이터 형식을 확인해 주세요.');
 const stats={added:0,updated:0,duplicates:0},maps={old:new Map(),incoming:new Map()};
 const norm=x=>String(x??'').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
 const meaningful=x=>x!==undefined&&x!==null&&x!=='';
 function mergeList(key,shelf){
  const out=[],ids=new Map(),identities=new Map(),remap={old:new Map(),incoming:new Map()};
  for(const [side,items]of [['old',current[key]||[]],['incoming',incoming[key]||[]]])for(const original of items){
   if(!obj(original)||typeof original.title!=='string')throw Error('책 제목 형식을 확인해 주세요.');
   const b={...original},id=String(b.id||uid()),cat=b.cat||'영어책읽기';
   const isbn=normalizeIsbn(b.isbn||b.rawBarcode),identity=JSON.stringify([cat,shelf?'':b.date||'',isbn?'isbn:'+isbn:'title:'+norm(b.title)+'|'+norm(b.author)]);
   // Same ID on a different reading date must remain a separate reading.
   const idKey=JSON.stringify([id,cat,shelf?'':b.date||'']);
   let target=ids.get(idKey)||identities.get(identity);
   if(target){
    stats.duplicates++;
    const before=JSON.stringify(target);
    for(const [k,v]of Object.entries(b))if(k!=='id'&&meaningful(v)&&(side==='incoming'||!meaningful(target[k])))target[k]=v;
    if(side==='incoming'&&JSON.stringify(target)!==before)stats.updated++;
   }else{target={...b,id:out.some(x=>x.id===id)?uid():id};out.push(target);if(side==='incoming')stats.added++;}
   ids.set(idKey,target);identities.set(identity,target);remap[side].set(id,target.id);
  }
  return {list:out,remap};
 }
 const shelf=mergeList('shelf',true),books=mergeList('books',false);
 for(const b of books.list)if(b.shelfId)b.shelfId=shelf.remap.incoming.get(String(b.shelfId))||shelf.remap.old.get(String(b.shelfId))||b.shelfId;
 const valid=new Set(books.list.map(b=>b.id)),days=new Map();
 for(const [side,items]of [['old',current.days||[]],['incoming',incoming.days||[]]])for(const day of items){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day.date)||!obj(day.categories))throw Error('날짜별 기록 형식이 올바르지 않습니다.');
  const dest=days.get(day.date)||{date:day.date,categories:{}};
  for(const [cat,x]of Object.entries(day.categories)){
   if(!obj(x)||!Array.isArray(x.items))throw Error('날짜별 책 연결 형식이 올바르지 않습니다.');
   const old=dest.categories[cat]||{hours:0,minutes:0,items:[]};
   const items=x.items.map(id=>books.remap[side].get(String(id))||String(id)).filter(id=>valid.has(id));
   // Use the greater daily manual duration, never add duplicate backups together.
   const minutes=Math.max((Number(old.hours)||0)*60+(Number(old.minutes)||0),(Number(x.hours)||0)*60+(Number(x.minutes)||0));
   dest.categories[cat]={...old,hours:Math.floor(minutes/60),minutes:minutes%60,items:[...new Set([...old.items,...items])]};
  }
  const studyMap=new Map((dest.studies||[]).map(x=>[x.id,x]));
  for(const x of day.studies||[])if(x&&x.id)studyMap.set(x.id,{...studyMap.get(x.id),...x});
  dest.studies=[...studyMap.values()];
  days.set(day.date,dest);
 }
 return {books:books.list,shelf:shelf.list,days:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date)),stats};
}
let beforeMergeMemory=null;
function downloadJsonText(raw,name){saveTextFile(name,'application/json',raw);}
/* 내 파일 → 공유/열기로 들어온 백업도 #restoreFile 과 똑같은 병합 경로를 씁니다. */
async function restoreBackup(file){
 if(!file)return;
 let raw=null;
 try{raw=await readFileText(file);}catch(e){alert('가져오기를 완료하지 못했습니다. '+(e.message||'백업 파일을 확인해 주세요.'));}
 if(raw!==null)await importBackupText(raw);
 if($('restoreFile'))$('restoreFile').value='';
}
async function importBackupText(rawText){
 try{
  const incoming=JSON.parse(String(rawText||''));
  const current=backupSnapshot(),result=mergeBackupData(current,incoming),n=result.stats;
  if(!confirm('현재 사용자 '+profile().name+'의 기록에 백업을 합칠까요?\n\n새 책 기록 '+n.added+'건\n정보 업데이트 '+n.updated+'건\n중복 통합 '+n.duplicates+'건\n\n같은 분류·날짜의 ISBN(없으면 제목·저자)이 같은 기록을 합칩니다. 다른 날짜의 재독은 유지합니다. 같은 날짜의 시간은 더 큰 값을 유지합니다. 같은 책의 입력된 정보는 가져온 파일을 우선합니다. 기존 설정은 유지합니다.'))return;
  if(pendingWrites.size)throw Error('저장하지 못한 입력이 있습니다. 저장 문제를 해결한 뒤 다시 가져와 주세요.');
  const entries=[[KEY_BOOK,result.books],[KEY_DAY,result.days],[KEY_SHELF,result.shelf]];
  if(Array.isArray(incoming.studyTemplates)){const templates=new Map(studyTemplates().map(x=>[x.id,x]));for(const t of incoming.studyTemplates)if(t&&t.id)templates.set(t.id,{...templates.get(t.id),...t});entries.push([STUDY_TEMPLATES,[...templates.values()]]);}
  // Import settings only into an empty installation; never overwrite existing preferences.
  for(const [k,v]of [[KEY_PROFILE,incoming.profile],[KEY_NAV,incoming.nav],[KEY_ICONS,incoming.icons],[KEY_PHOTO,incoming.photos],[KEY_MENU,incoming.menus],['readingBenchmarks',incoming.benchmarks]])if(v!==undefined&&userStorage.getItem(k)===null)entries.push([k,v]);
  const previous=entries.map(([k])=>[k,userStorage.getItem(k)]);
  // Persist an undo copy before touching records, so a failed merge cannot silently erase data.
  beforeMergeMemory=JSON.stringify(current);
  downloadJsonText(beforeMergeMemory,'독서기록_합치기전_'+todayStr()+'.json');
  try{for(const [k,v]of entries){const json=JSON.stringify(v);userStorage.setItem(k,json);if(userStorage.getItem(k)!==json)throw Error('저장 확인 실패');}}
  catch(e){
   // Free the attempted values first so rollback has the original amount of space.
   for(const [k]of previous)userStorage.removeItem(k);
   for(const [k,v]of previous)if(v!==null)userStorage.setItem(k,v);
   state.mergeFallback=JSON.stringify({...current,books:result.books,days:result.days,shelf:result.shelf});
   render();throw Error('합친 기록을 저장할 공간이 부족합니다. 기존 기록은 유지했습니다. 마이의 ‘합친 기록 파일 다운로드’로 결과를 보관할 수 있습니다.');
  }
  state.mergeFallback=null;rebuildCats();notifySaved();state.mergeReport='가져오기 완료 · 추가 '+n.added+'건 · 업데이트 '+n.updated+'건 · 중복 통합 '+n.duplicates+'건';render();alert(state.mergeReport);
 }catch(e){alert('가져오기를 완료하지 못했습니다. '+(e.message||'백업 파일을 확인해 주세요.'));}
 finally{if($('restoreFile'))$('restoreFile').value='';}
}

/* ---------- 토스트 ---------- */
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1800); }

/* ---------- 책 정보 수정 ---------- */
function openEdit(id) {
  const b = loadBooks().find(x => x.id === id); if (!b) return;
  state.editId = id; state.editCover = coverFields(b); state.editDomain = b.domain || '';
  $('editSheet').innerHTML = `
    <h2>책 정보 수정</h2>
    <div id="editCoverPreview">${coverImage(b, true)}</div>
    <label class="lbl">ISBN (표지 검색용)</label><input id="eIsbn" value="${esc(b.isbn || '')}" placeholder="978 또는 979로 시작하는 번호">
    <div class="row" style="margin-top:5.4px;gap:5.4px"><button class="btn small" data-scan="eisbn" aria-label="ISBN 바코드 · 카메라 열기">📷 ISBN 바코드</button><label class="btn small">📷 표지 찍기<input type="file" id="eCover" accept="image/*" capture="environment" hidden></label><label class="btn small">🖼 표지 사진<input type="file" id="eCover2" accept="image/*" hidden></label><button class="btn small" data-act="editCover">표지 다시 확인</button></div>
    <div class="grid2">
      <div class="full"><label class="lbl">제목</label><input id="eTitle" value="${esc(b.title)}"></div>
      <div><label class="lbl">저자</label><input id="eAuthor" value="${esc(b.author)}"></div>
      ${levelInput(b,"e")}<div><label class="lbl">분류</label><select id="eCat">${CATS.filter(c=>state.page!=='shelf'||['영어책읽기','한글책읽기'].includes(c.key)).map(c => `<option value="${c.key}" ${c.key === b.cat ? 'selected' : ''}>${c.label}</option>`).join('')}</select></div>
      <div><label class="lbl">평점</label><input type="hidden" id="eScore" value="${Number(b.score) || 0}"><div class="star-row" id="eScoreRow">${[1,2,3,4,5].map(n => `<button type="button" class="star${Number(b.score) >= n ? ' on' : ''}" data-act="setScoreEdit" data-arg="${n}" aria-label="${n}점">★</button>`).join('')}<button type="button" class="star-clear" data-act="setScoreEdit" data-arg="0" aria-label="평점 지우기">없음</button></div></div>
      <div class="full" id="eDomainWrap" ${b.cat === '한글책읽기' ? '' : 'hidden'} aria-label="한글책 분류"><div class="domain-row" id="eDomainRow">${DOMAINS.map(d => `<button type="button" class="chip-pill${(b.domain || '') === d ? ' on' : ''}" data-act="setDomainEdit" data-arg="${esc(d)}">${esc(d)}</button>`).join('')}</div></div>
      <div><label class="lbl">듣기 시간 (분) · 통계 반영</label><input id="eListen" type="number" min="0" value="${b.listenMin || ''}" placeholder="집중듣기·흘려듣기만"></div>
      <div data-reading-field ${listenCat(b.cat)?'hidden':''}><label class="lbl">쪽수</label><input id="ePages" type="number" min="0" value="${b.pages || ''}"></div>
      <div><label class="lbl">등록 날짜</label><input type="date" id="eDate" value="${esc(b.date)}"></div>
      <div class="full"><label class="lbl">한 줄 감상</label><textarea id="eMemo" rows="2">${esc(b.memo)}</textarea></div>
    </div>
    <div class="row" style="margin-top:10.8px"><button class="btn" data-act="editCancel">취소</button><button class="btn primary" data-act="editSave">저장</button></div>`;
  const stage=$('editSheet').querySelector('[data-stage-box="e"]');
  if(stage&&$('editSheet').querySelector('[data-edit-ar]'))$('editSheet').querySelector('[data-edit-ar]').before(stage);
  mountCovers($('editSheet'));
  $('editModal').classList.add('show');
}
/* 책 수정 창: 입력할 때마다 바로 저장 (창은 닫지 않습니다) */
function autoSaveEdit() {
  const list = loadBooks(), i = list.findIndex(x => x.id === state.editId);
  const title = $('eTitle')?.value.trim();
  if (i < 0 || !state.editCover) return;
  list[i] = { ...list[i], ...state.editCover, isbn: $('eIsbn').value, title, author: $('eAuthor').value, cat: $('eCat').value, score: Number($('eScore').value) || 0,
    bookKind:$('eKind')?.value||'미분류', listenLevel:$('eListenLevel')?.value||'미분류', level:$('eLevel')?.value || '', wordCount:Number($('eWords')?.value)||0, pages: Number($('ePages').value) || 0, ar: $('eAr')?.value.trim() || list[i].ar || '', domain: $('eCat').value === '한글책읽기' ? (state.editDomain !== undefined ? state.editDomain : (list[i].domain || '')) : '', date: $('eDate').value || list[i].date || todayStr(), memo: $('eMemo').value.trim(), listenMin: Number($('eListen').value) || 0 };
  saveBooks(list);
}
function saveEdit() {
  const list = loadBooks(), i = list.findIndex(x => x.id === state.editId);
  if (i < 0) return;
  const title = $('eTitle').value.trim();
  if (!title) { toast('제목을 입력하세요'); return; }
  acts.editCover();
  list[i] = { ...list[i], ...state.editCover, isbn: $('eIsbn').value, title, author: $('eAuthor').value, cat: $('eCat').value, score: Number($('eScore').value) || 0,
    bookKind:$('eKind')?.value||'미분류', listenLevel:$('eListenLevel')?.value||'미분류', level:$('eLevel')?.value || '', wordCount:Number($('eWords')?.value)||0, pages: Number($('ePages').value) || 0, ar: $('eAr')?.value.trim() || list[i].ar || '', domain: $('eCat').value === '한글책읽기' ? (state.editDomain !== undefined ? state.editDomain : (list[i].domain || '')) : '', date: $('eDate').value || list[i].date || todayStr(), memo: $('eMemo').value.trim(), listenMin: Number($('eListen').value) || 0 };
  saveBooks(list); state.editId = null;
  $('editModal').classList.remove('show'); render(); toast('책 정보를 수정했습니다');
}

/* ---------- 이벤트 ---------- */
/* 검색 결과 상세 팝업: 책을 누르면 위쪽에 상세 정보가 뜹니다 */
function openInfo() {
  const b = state.lastResults[state.infoIdx]; if (!b) return;
  const cat = CATS.find(c => c.key === state.searchCat);
  const row = (k, v) => `<tr><th style="text-align:left;width:30%;color:var(--sub);font-weight:500;padding:5.4px 3.6px">${k}</th><td style="padding:5.4px 3.6px">${v ? esc(v) : '<span class="muted">정보 없음</span>'}</td></tr>`;
  $('infoSheet').innerHTML = `
    <div style="display:flex;gap:10.8px;align-items:flex-start">${coverImage(b, true)}
      <div style="flex:1;min-width:0"><b style="font-size:16px;line-height:1.4;word-break:keep-all">${esc(b.title)}</b><div class="muted" style="margin-top:3.6px">${esc(b.author || '저자 미상')}</div></div>
    </div>
    <table style="width:100%;margin-top:10.8px;border-collapse:collapse;font-size:13px">
      ${row('출판사', b.pub)}${row('출간연도', b.year)}${row('쪽수', b.pages ? b.pages + '쪽' : '')}${row('ISBN', b.isbn)}${row('분류', cat ? cat.label : '')}
    </table>
    <div style="margin-top:9px"><div class="muted">책 소개</div><p style="font-size:13px;max-height:160px;overflow:auto;margin:3.6px 0 0;white-space:pre-wrap">${b.desc ? esc(b.desc) : '<span class="muted">소개 정보가 없습니다.</span>'}</p></div>
    <div class="row" style="margin-top:12.6px"><button class="btn" data-act="infoClose" style="flex:1">닫기</button><button class="btn primary" data-act="infoPick" style="flex:1">이 책으로 등록</button></div>`;
  $('infoModal').classList.add('show');
  mountCovers($('infoSheet'));
}

function openSavedBookInfo(id){
 const b=loadBooks().find(x=>x.id===id);if(!b)return;
 const row=(label,value)=>`<dt>${label}</dt><dd>${esc(value||'미입력')}</dd>`;
 $('infoSheet').innerHTML=`<h2 id="savedInfoTitle">책 정보</h2><div class="home-book">${coverImage(b,true)}<div><b>${esc(b.title)}</b><small>${esc(b.author||'저자 미입력')}</small></div></div><dl class="saved-book-details">${row('분류',(catOf(b.cat)?.label||'')+(b.domain?' · '+b.domain:''))}${row('출판사',b.publisher||b.pub)}${row('ISBN',b.isbn||b.rawBarcode)}${row('읽은 날짜',b.date)}${row('평점',b.score?b.score+'점':'')}${['영어책읽기','한글책읽기'].includes(b.cat)?row('쪽수',b.pages?b.pages+'쪽':''):''}${b.ar?row('AR 지수',b.ar):''}${row('단계',b.level||b.listenLevel)}${row('책 종류',b.bookKind)}${row('듣기 시간',b.listenMin?fmtMin(b.listenMin):'')}${row('메모',b.memo||b.notes)}</dl>${b.desc?`<p>${esc(b.desc)}</p>`:''}<button class="btn primary" data-act="infoClose" style="width:100%">닫기</button>`;
 $('infoModal').classList.add('show');mountCovers($('infoSheet'));$('infoSheet').querySelector('[data-act="infoClose"]').focus();
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-book-info]');if(b)openSavedBookInfo(b.dataset.bookInfo);});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('infoModal').classList.contains('show'))closeInfo();});

function closeInfo() { $('infoModal').classList.remove('show'); }
/* 마이 › 시스템 설정: 글자 크기와 배경색(시스템 따라가기 · 밝게 · 어둡게) */
const KEY_DISPLAY = 'readingDisplay';
const APP_FONTS={system:['기기 기본','system-ui, sans-serif'],gothic:['깔끔한 고딕 (첨부 화면 느낌)','Arial, "Noto Sans KR", "Malgun Gothic", sans-serif'],serif:['명조','"Noto Serif KR", "Batang", serif']};
const dispCfg = () => { const s = read(KEY_DISPLAY, {}); return { font:'system', scale: 100, theme: 'system', pick: 'bg', ...s, colors: { ...(s.bg ? { bg: s.bg } : {}), ...(s.colors || {}) } }; };
/* 배경색 팔레트 (Material 색상표) */
const PALETTE = [
  ['Red', ['ffebee','ffcdd2','ef9a9a','e57373','ef5350','f44336','e53935','d32f2f','c62828','b71c1c']],
  ['Pink', ['fce4ec','f8bbd0','f48fb1','f06292','ec407a','e91e63','d81b60','c2185b','ad1457','880e4f']],
  ['Purple', ['f3e5f5','e1bee7','ce93d8','ba68c8','ab47bc','9c27b0','8e24aa','7b1fa2','6a1b9a','4a148c']],
  ['Deep Purple', ['ede7f6','d1c4e9','b39ddb','9575cd','7e57c2','673ab7','5e35b1','512da8','4527a0','311b92']],
  ['Indigo', ['e8eaf6','c5cae9','9fa8da','7986cb','5c6bc0','3f51b5','3949ab','303f9f','283593','1a237e']],
  ['Blue', ['e3f2fd','bbdefb','90caf9','64b5f6','42a5f5','2196f3','1e88e5','1976d2','1565c0','0d47a1']],
  ['Light Blue', ['e1f5fe','b3e5fc','81d4fa','4fc3f7','29b6f6','03a9f4','039be5','0288d1','0277bd','01579b']],
  ['Cyan', ['e0f7fa','b2ebf2','80deea','4dd0e1','26c6da','00bcd4','00acc1','0097a7','00838f','006064']],
  ['Teal', ['e0f2f1','b2dfdb','80cbc4','4db6ac','26a69a','009688','00897b','00796b','00695c','004d40']],
  ['Green', ['e8f5e9','c8e6c9','a5d6a7','81c784','66bb6a','4caf50','43a047','388e3c','2e7d32','1b5e20']],
  ['Light Green', ['f1f8e9','dcedc8','c5e1a5','aed581','9ccc65','8bc34a','7cb342','689f38','558b2f','33691e']],
  ['Lime', ['f9fbe7','f0f4c3','e6ee9c','dce775','d4e157','cddc39','c0ca33','afb42b','9e9d24','827717']],
  ['Yellow', ['fffde7','fff9c4','fff59d','fff176','ffee58','ffeb3b','fdd835','fbc02d','f9a825','f57f17']],
  ['Amber', ['fff8e1','ffecb3','ffe082','ffd54f','ffca28','ffc107','ffb300','ffa000','ff8f00','ff6f00']],
  ['Orange', ['fff3e0','ffe0b2','ffcc80','ffb74d','ffa726','ff9800','fb8c00','f57c00','ef6c00','e65100']],
  ['Deep Orange', ['fbe9e7','ffccbc','ffab91','ff8a65','ff7043','ff5722','f4511e','e64a19','d84315','bf360c']],
  ['Brown', ['efebe9','d7ccc8','bcaaa4','a1887f','8d6e63','795548','6d4c41','5d4037','4e342e','3e2723']],
  ['Grey', ['fafafa','f5f5f5','eeeeee','e0e0e0','bdbdbd','9e9e9e','757575','616161','424242','212121']],
  ['Blue Grey', ['eceff1','cfd8dc','b0bec5','90a4ae','78909c','607d8b','546e7a','455a64','37474f','263238']],
];
function paletteHtml(cur) {
  return `<div>${PALETTE.map(([name, arr]) => `<div class="pal-row"><span class="muted">${name}</span><div class="pal-sw">${arr.map(h => { const hex = '#' + h; return `<button class="sw${cur === hex ? ' on' : ''}" style="background:${hex}" title="${name} ${hex}" data-act="dispColor" data-arg="${hex}"></button>`; }).join('')}</div></div>`).join('')}
    <button class="btn small" style="margin-top:7.2px" data-act="dispReset">모든 색 기본값으로</button></div>`;
}
const darkMQ = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
function applyDisplay() {
  try {
    const c = dispCfg();
    document.documentElement.style.setProperty("--app-font",(APP_FONTS[c.font]||APP_FONTS.system)[1]);
    const dark = c.theme === 'dark' || (c.theme === 'system' && !!(darkMQ && darkMQ.matches));
    document.documentElement.classList.toggle('dk', dark);
    const root = document.documentElement, cols = c.colors || {};
    [['bg', '--bg'], ['card', '--card'], ['ink', '--ink'], ['teal', '--teal'], ['btn', '--btn']].forEach(([k, v]) => { if (cols[k]) root.style.setProperty(v, cols[k]); else root.style.removeProperty(v); });
    const lum = h => { const n = parseInt(String(h).slice(1), 16); return ((n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114) / 255; };
    if (cols.teal) root.style.setProperty('--on-teal', lum(cols.teal) < 0.6 ? '#fff' : '#111827'); else root.style.removeProperty('--on-teal');
    document.body.style.zoom = String((Number(c.scale) || 100) / 100);
  } catch {}
}
if (darkMQ && darkMQ.addEventListener) darkMQ.addEventListener('change', applyDisplay);
function displaySection() {
  const c = dispCfg();
  const scales = [[75, '아주 작게'], [85, '작게'], [100, '보통'], [115, '크게'], [130, '아주 크게']];
  const themes = [['system', '시스템 따라가기'], ['light', '밝게'], ['dark', '어둡게']];
  return `<section class="card"><h2>시스템 설정</h2>
    <p class="muted">글자 크기와 배경색을 고르면 바로 적용되고 저장됩니다.</p>
    <div class="lbl">글씨체</div><div class="seg">${Object.entries(APP_FONTS).map(([k,v])=>`<button data-act="dispFont" data-arg="${k}" class="${c.font===k?'on':''}">${v[0]}</button>`).join('')}</div><p style="margin:10.8px 0"><b>즐거운 독서 기록 · Reading Books</b><br>한글 ABC 1234567890</p><p class="muted">고딕은 첨부 화면과 비슷한 계열이며 기기에 설치된 글씨체로 표시됩니다.</p><div class="lbl">글자 크기</div>
    <div class="seg">${scales.map(([v, l]) => `<button class="${c.scale === v ? 'on' : ''}" data-act="dispScale" data-arg="${v}">${l}</button>`).join('')}</div>
    <div class="lbl" style="margin-top:7.2px">화면 밝기</div>
    <div class="seg">${themes.map(([v, l]) => `<button class="${c.theme === v ? 'on' : ''}" data-act="dispTheme" data-arg="${v}">${l}</button>`).join('')}</div>
    <div class="lbl" style="margin-top:7.2px">바꿀 곳을 고르고 색을 누르세요</div>
    <div class="seg">${[['bg', '바탕'], ['card', '카드'], ['ink', '글자'], ['teal', '포인트'], ['btn', '버튼']].map(([v, l]) => `<button class="${(c.pick || 'bg') === v ? 'on' : ''}" data-act="dispPick" data-arg="${v}">${l}</button>`).join('')}</div>
    <details open style="margin-top:7.2px"><summary>색상 팔레트</summary>${paletteHtml((c.colors || {})[c.pick || 'bg'])}</details>
  </section>`;
}
/* 마이: 상단 메뉴 사진 수정·삭제 (삭제하면 기본 이미지로 돌아갑니다) */
function iconSection() {
 const slots=[...CATS.map(c=>({key:c.key,label:c.label})),{key:'stats',label:'독서통계'}];
 return `<section class="card"><h2>분류 아이콘 사진·이모티콘</h2><p class="muted">홈·매일·등록 화면의 분류 아이콘입니다. 모든 사용자가 같은 이미지를 사용하며, 이미지 없음은 이름만 표시합니다.</p>
 ${slots.map(s=>`<div class="icon-row" style="flex-wrap:wrap"><div style="width:52px">${menuIconHtml(s.key,s.label,'width:48px;height:48px;object-fit:contain')}</div><b>${esc(s.label)}</b><label class="btn small">사진<input type="file" accept="image/*" hidden data-icon-file="${esc(s.key)}"></label><button class="btn small" data-act="iconEmoji" data-arg="${esc(s.key)}">이모티콘</button><button class="btn small" data-act="iconNone" data-arg="${esc(s.key)}">이미지 없음</button><button class="btn small" data-act="iconReset" data-arg="${esc(s.key)}">기본</button></div>`).join('')}</section>`;
}
const KO_KINDS=['문학','사회','과학','수학','고전','기타','미분류'];
const BOOK_KINDS=['그림책','그림책 같은 리더스북','리더스북','챕터북','소설책','지식책','미분류'];
function kindOf(b){return (b.cat==='한글책읽기'?KO_KINDS:BOOK_KINDS).includes(b.bookKind)?b.bookKind:'미분류';}
function recordStage(b,cat){if(cat==='한글책읽기')return koreanLevel(b);if(cat==='영어책읽기')return arGroup(b.ar);const pre=cat==='흘려듣기'?'JD':'J';return new RegExp('^'+pre+'(10|[0-9])$').test(b.listenLevel||'')?b.listenLevel:'미분류';}
function categoryNav(){return `<div class="seg seg-top"><button data-act="myTab" data-arg="input" class="${state.myTab!=='my'?'on':''}">책 등록</button><button data-act="myTab" data-arg="my" class="${state.myTab==='my'?'on':''}">분류별 기록</button></div>`;}
function myData(cat,year,metric){
 const months=Array.from({length:12},(_,i)=>`${year+(i>9?1:0)}-${pad((i+2)%12+1)}`), listening=listenCat(cat);
 const stages=cat==='한글책읽기'?Array.from({length:11},(_,i)=>'JK'+(10-i)):cat==='영어책읽기'?[...Array.from({length:10},(_,i)=>i+'.0–'+i+'.9'),'10.0 이상']:Array.from({length:11},(_,i)=>(cat==='흘려듣기'?'JD':'J')+(10-i));stages.push('미분류');
 const rows=Object.fromEntries(stages.map(k=>[k,Array(12).fill(0)])), entries=[];
 for(const b of loadBooks().filter(b=>b.cat===cat)){const i=months.indexOf(String(b.date||'').slice(0,7));if(i<0)continue;const value=listening?Math.max(0,Number(b.listenMin)||0):metric==='pages'?Math.max(0,Number(b.pages)||0):1;const stage=recordStage(b,cat);rows[stage][i]+=value;entries.push({b,i,value,stage});}
 if(listening)for(const d of loadDays()){const i=months.indexOf(d.date.slice(0,7));if(i<0)continue;const x=d.categories[cat];rows['미분류'][i]+=Math.max(0,(x?.hours||0)*60+(x?.minutes||0));}
 const totals=months.map((_,i)=>stages.reduce((n,k)=>n+rows[k][i],0));return {months,stages,rows,entries,totals,total:totals.reduce((a,b)=>a+b,0)};
}
function viewMyRecords(){
 const cat=state.searchCat,y=state.myYear||schoolPeriod(todayStr()).year,metric=state.myMetric||'count',listen=listenCat(cat),unit=listen?'분':metric==='pages'?'쪽':'권',d=myData(cat,y,metric),month=state.myMonth??'all',selected=month==='all'?d.total:d.totals[Number(month)],grade=state.myGrade||profile().grade;
 const key=[cat,y,month,listen?'minutes':metric,grade].join('|'),refs=read('readingBenchmarks',{}),ref=refs[key]||{},labels=[['average','학년 평균'],['top10','상위 10%'],['top20','11~20%'],['top30','21~30%']];
 const bars=[['나의 기록',selected],...labels.map(([k,l])=>[l,ref[k]===undefined||ref[k]===''?null:Number(ref[k])])],max=Math.max(1,...bars.map(x=>x[1]||0));
 const n=v=>Number(v).toLocaleString('ko-KR'),table=(heads,rs)=>`<div style="overflow:auto"><table class="mytable"><thead><tr>${heads.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rs.map(r=>`<tr>${r.map((v,i)=>`<${i?'td':'th'}>${v}</${i?'td':'th'}>`).join('')}</tr>`).join('')}</tbody></table></div>`;
 let html=`<section class="card"><h2>${esc(catOf(cat)?.label||cat)} · 마이 기록</h2><div class="row"><button class="btn" data-act="myYear" data-arg="-1">◀</button><b>${y}년 3월 ~ ${y+1}년 2월</b><button class="btn" data-act="myYear" data-arg="1">▶</button></div><p class="muted">등록 날짜 기준 · 듣기 시간은 직접 입력 시간과 책별 시간을 합산합니다.</p><div class="row"><select id="myMonth"><option value="all">연간 전체</option>${d.months.map((m,i)=>`<option value="${i}" ${String(month)===String(i)?'selected':''}>${m}</option>`).join('')}</select>${listen?'':`<select id="myMetric"><option value="count" ${metric==='count'?'selected':''}>권수</option><option value="pages" ${metric==='pages'?'selected':''}>쪽수</option></select>`}</div><h2>${month==='all'?'연간':'선택 월'} 합계 ${n(selected)}${unit}</h2></section>`;
 html+=`<section class="card"><h2>나의 기록 · 학년 비교</h2><label class="lbl">비교 학년</label><input id="myGrade" value="${esc(grade)}">${bars.map(([l,v],i)=>`<div style="margin:10.8px 0"><div>${l} <b>${v===null?'자료 없음':n(v)+unit}</b></div><div style="height:12px;background:#f1f3f5;border-radius:6px"><div style="height:100%;width:${(v||0)/max*100}%;background:${i?'#60bfc5':'#e64b87'};border-radius:6px"></div></div></div>`).join('')}<p class="muted">입력한 비교값이며 전체 학생 통계나 나의 실제 백분위가 아닙니다. 같은 학년·기간·단위의 자료를 입력해 주세요.</p><details><summary>학년 평균·상위 구간 기준 입력</summary><div class="grid2">${labels.map(([k,l])=>`<div><label class="lbl">${l} (${unit})</label><input type="number" min="0" data-benchmark="${k}" data-bench-key="${esc(key)}" value="${esc(ref[k]??'')}"></div>`).join('')}</div><label class="lbl">자료 출처·기준일</label><input data-benchmark="source" data-bench-key="${esc(key)}" value="${esc(ref.source||'')}" placeholder="예: 직접 확인한 학년 통계, 확인 날짜"><button class="btn" data-act="myRefresh">비교표 반영</button></details>${ref.source?`<p class="muted">출처: ${esc(ref.source)}</p>`:''}</section>`;
 html+=`<section class="card"><h2>월별 기록 (${unit})</h2>${d.months.map((m,i)=>`<div style="display:flex;gap:9px;align-items:center;margin:9px 0"><small style="min-width:62px">${m}</small><div style="flex:1;background:#edf0f3"><div style="background:#6b87d5;height:14px;width:${d.totals[i]/Math.max(1,...d.totals)*100}%"></div></div><b>${n(d.totals[i])}</b></div>`).join('')}</section>`;
 html+=`<section class="card"><h2>${cat==='영어책읽기'?'AR별':'단계별'} 보기 (${unit})</h2>${table(['단계',...d.months,'연간 합계'],[...d.stages.map(k=>[esc(k),...d.rows[k].map(n),n(d.rows[k].reduce((a,b)=>a+b,0))]),['합계',...d.totals.map(n),n(d.total)]])}<p class="muted">단계가 없거나 책과 연결되지 않은 직접 입력 듣기 시간은 미분류로 표시합니다.</p></section>`;
 html+=`<section class="card"><h2>연도별 총기록 (${unit})</h2>${table(['학년도','합계'],Array.from({length:5},(_,i)=>{const yr=y-4+i;return [yr+'년',n(myData(cat,yr,metric).total)];}))}</section>`;
 if(cat==='영어책읽기'||cat==='한글책읽기'){
 const kinds=cat==='한글책읽기'?KO_KINDS:BOOK_KINDS;
 const es=d.entries.filter(e=>month==='all'||e.i===Number(month)),totals=kinds.map(k=>es.filter(e=>kindOf(e.b)===k).reduce((a,e)=>a+e.value,0)),sum=totals.reduce((a,b)=>a+b,0),colors=['#ed5374','#f5b93a','#7eaf42','#739bd4','#a276bd','#42b6a9','#b5bac2'];
 html+=`<section class="card"><h2>${cat==='한글책읽기'?'한글책':'영어책'} 종류별 분포</h2><div style="display:flex;height:24px;border-radius:8px;overflow:hidden">${totals.map((v,i)=>`<div style="width:${sum?v/sum*100:0}%;background:${colors[i]}"></div>`).join('')}</div>${kinds.map((k,i)=>`<p><span style="color:${colors[i]}">■</span> ${k}: ${n(totals[i])}${unit} · ${sum?(totals[i]/sum*100).toFixed(1):0}%</p>`).join('')}<h2>${cat==='한글책읽기'?'단계':'AR'} × 종류별 분석표 (${unit})</h2>${table([cat==='한글책읽기'?'단계':'AR',...kinds,'합계'],d.stages.map(k=>{const vs=kinds.map(t=>es.filter(e=>e.stage===k&&kindOf(e.b)===t).reduce((a,e)=>a+e.value,0));return [esc(k),...vs.map(n),n(vs.reduce((a,b)=>a+b,0))];}))}</section>`;
 }
 return html;
}

function bottomSettings(){const c=navCfg();return `<section class="card"><h2>하단 메뉴 관리</h2><p class="muted">수정·추가·삭제는 확인 팝업에서 확인을 눌러야 적용됩니다. 메뉴를 삭제해도 독서 기록은 유지됩니다. 이름을 비운 뒤 수정하면 그림만 표시됩니다.</p>${Object.keys(NAV_DEF).map(k=>`<div class="card"><input data-navlabel="${esc(k)}" value="${esc(c[k].label)}" aria-label="메뉴 이름" placeholder="비우면 그림만 표시"><input data-navicon="${esc(k)}" value="${String(c[k].icon).startsWith('data:')?'':esc(c[k].icon)}" placeholder="이모티콘 (비워두면 기존 사진 유지)"><div class="row"><button class="btn" data-act="bottomEdit" data-arg="${esc(k)}">수정</button><button class="btn" data-act="bottomDelete" data-arg="${esc(k)}">${c[k].hidden?'추가':'삭제'}</button><label class="btn">사진<input type="file" accept="image/*" hidden data-navfile="${esc(k)}"></label></div>${c[k].hidden?'<small>하단에서 삭제됨</small>':''}</div>`).join('')}<label class="lbl">새 메뉴 이름</label><input id="bottomName" placeholder="예: 독서통계"><label class="lbl">연결할 화면</label><select id="bottomTarget">${[['home','홈'],['search','책 등록'],['records','매일'],['books','읽은 책'],['stats','독서통계'],['settings','마이']].map(([k,l])=>`<option value="${k}">${l}</option>`).join('')}</select><button class="btn primary" data-act="bottomAdd">추가</button></section>`;}
const KEY_SHELF='readingFutureShelf';
const loadShelf=()=>read(KEY_SHELF,[]);

const SHELF_COLUMNS=[['rawBarcode','원본바코드'],['arStage','AR 지수 / J 단계'],['cover','도서 표지'],['title','도서명'],['author','저자'],['publisher','출판사'],['scannedAt','스캔일시'],['kdc','주제분류(KDC)'],['callNumber','완성청구기호'],['notes','비고']];
function shelfValue(b,k){
 if(k==='rawBarcode')return b.rawBarcode||b.isbn||'';
 if(k==='arStage')return b.arStage||[b.ar!==''&&b.ar!=null?'AR '+b.ar:'',b.level||''].filter(Boolean).join(' / ');
 if(k==='publisher')return b.publisher||b.pub||'';
 if(k==='notes')return b.notes??b.memo??'';
 return b[k]??'';
}

async function copyShelfField(id,key){
 const b=loadShelf().find(x=>x.id===id);if(!b)return;
 const value=String(shelfValue(b,key));if(!value){toast('복사할 내용이 없습니다');return;}
 try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(value);toast('복사했습니다');return;}}catch{}
 const active=document.activeElement,box=document.createElement('textarea');box.value=value;box.readOnly=true;
 box.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;opacity:0';document.body.append(box);box.focus();box.select();box.setSelectionRange(0,value.length);
 let ok=false;try{ok=document.execCommand('copy');}catch{}box.remove();active?.focus?.({preventScroll:true});
 if(ok)toast('복사했습니다');else prompt('자동 복사가 제한되어 있습니다. 아래 글자를 길게 눌러 복사하세요.',value);
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-copy-shelf]');if(b)copyShelfField(b.dataset.copyShelf,b.dataset.copyField);});


function coverPageUrl(url){try{const u=new URL(url);return /(^|\.)arbookfind\.com$/i.test(u.hostname)||(/(^|\.)openlibrary\.org$/i.test(u.hostname)&&!u.hostname.startsWith('covers.'))||(/google\./i.test(u.hostname)&&u.pathname.includes('/search'));}catch{return false;}}
function probeShelfCover(url){return new Promise(resolve=>{if(!safeCover(url)||coverPageUrl(url))return resolve(false);const img=new Image();let done=false;const finish=ok=>{if(done)return;done=true;clearTimeout(timer);img.onload=img.onerror=null;resolve(ok);};const timer=setTimeout(()=>finish(false),5000);img.referrerPolicy='no-referrer';img.onload=()=>finish(img.naturalWidth>10&&img.naturalHeight>10&&!(url.includes('kyobobook')&&img.naturalWidth===200&&img.naturalHeight===187));img.onerror=()=>finish(false);img.src=url;});}
async function findShelfCover(b){
 for(const url of coverUrls(b)){if(await probeShelfCover(url))return url;}
 const titleKey=s=>String(s||'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
 const sameAuthor=(author)=>!b.author||titleKey(author)===titleKey(b.author);
 let candidates=[];
 try{const d=await fetchBookData('https://www.googleapis.com/books/v1/volumes?'+new URLSearchParams({q:normalizeIsbn(b.isbn)?'isbn:'+normalizeIsbn(b.isbn):'intitle:'+b.title+(b.author?' inauthor:'+b.author:''),maxResults:'10'}));candidates=(d.items||[]).map(x=>x.volumeInfo).filter(v=>v&&((normalizeIsbn(b.isbn)&&googleIsbn(v)===normalizeIsbn(b.isbn))||(titleKey(v.title)===titleKey(b.title)&&sameAuthor((v.authors||[]).join(' '))))).map(googleCover);}catch{}
 for(const url of candidates)if(await probeShelfCover(url))return url;
 try{const d=await fetchBookData('https://openlibrary.org/search.json?'+new URLSearchParams({title:b.title,author:b.author||'',limit:'10'}));for(const v of d.docs||[]){if(v.cover_i&&titleKey(v.title)===titleKey(b.title)&&sameAuthor((v.author_name||[]).join(' '))){const url='https://covers.openlibrary.org/b/id/'+v.cover_i+'-M.jpg?default=false';if(await probeShelfCover(url))return url;}}}catch{}
 return '';
}
async function repairShelfCovers(){
 if(state.coverRepairBusy)return;state.coverRepairBusy=true;state.coverRepairStop=false;
 const books=loadShelf().map(b=>({...b}));let done=0,ok=0,missing=0;
 const status=()=>{state.coverRepairReport=`표지 확인 ${done}/${books.length}권 · 이미지 확인 ${ok}권 · 찾지 못함 ${missing}권`;if($('shelfCoverStatus'))$('shelfCoverStatus').textContent=state.coverRepairReport;};
 status();try{for(const original of books){if(state.coverRepairStop)break;
 const url=await findShelfCover(original);const current=loadShelf(),b=current.find(x=>x.id===original.id);
 if(url&&b&&b.cover===original.cover&&b.title===original.title&&b.author===original.author){b.coverSource=b.coverSource||b.cover||'';b.cover=url;b.coverCandidates=[url];coverCache.set(coverKey(b),url);if(!write(KEY_SHELF,current))break;ok++;}else missing++;
 done++;status();if(state.page==='shelf'){const card=[...document.querySelectorAll('[data-shelf-card]')].find(x=>x.dataset.shelfCard===original.id);if(card&&url){const img=card.querySelector('img');if(img){img.src=url;img.dataset.coverUrls=JSON.stringify([url]);img.dataset.coverIndex='0';}}}
 }}finally{state.coverRepairBusy=false;status();if(state.page==='shelf')render();toast('표지 확인이 끝났습니다. 찾지 못한 책은 원래 주소를 유지합니다.');}
}
document.addEventListener('click',e=>{if(e.target.closest('[data-repair-covers]'))repairShelfCovers();if(e.target.closest('[data-stop-covers]')){state.coverRepairStop=true;toast('현재 책 확인 후 중지합니다');}});

function shelfSortNumber(b,type){
 const combined=String(b.arStage||'');
 if(type==='ar'){
  const explicit=String(b.ar??'').trim();
  if(/^\d+(?:\.\d+)?$/.test(explicit))return Number(explicit);
  const m=combined.match(/\bAR\s*(\d+(?:\.\d+)?)/i)||combined.match(/^\s*(\d+(?:\.\d+)?)\s*$/);
  return m?Number(m[1]):null;
 }
 const m=(combined+' '+String(b.level||'')).match(/\bJ(?:K|D)?\s*(\d+)\b/i);
 return m?Number(m[1]):null;
}
function sortShelfList(list){return sortBookList(list,listSortValue('shelf'));}
function shelfSortBox(){return listControls('shelf');}
function shelfTable(list){
 const {items,pager}=pageBookList(list,'shelf');
 return items.map(b=>{const editing=state.shelfEdit===b.id;const picked=shelfPickIds().includes(b.id);return `<article class="shelf-card compact-shelf${picked?' picked':''}" data-shelf-card="${esc(b.id)}"><div class="shelf-row-head"><label class="shelf-pick"><input type="checkbox" data-shelf-pick="${esc(b.id)}" aria-label="${esc(b.title)} 선택·인쇄" ${picked?'checked':''}></label><details data-shelf-details="${esc(b.id)}" ${editing?'open':''}><summary class="compact-shelf-title">${coverImage(b)}<span class="compact-level">${esc(shelfValue(b,'arStage')||'미분류')}</span><span data-loan-sum="${esc(b.id)}">${loanSumHtml(b)}</span><span>${esc(b.title)}</span></summary><div class="compact-shelf-body"><div class="home-book">${coverImage(b)}<div><b>${esc(b.title)}</b><small>${esc(b.author||'저자 미입력')}</small><small>${esc(b.publisher||'')}</small><small>${esc(shelfValue(b,'arStage')||'')} ${b.pages?' · '+b.pages+'쪽':''}</small></div></div><div class="loan-block" data-loan-body="${esc(b.id)}">${loanBlockHtml(b)}</div><div class="shelf-actions"><button class="btn small" data-copy-shelf="${esc(b.id)}" data-copy-field="title">제목 복사</button><button class="btn small" data-act="shelfEdit" data-arg="${esc(b.id)}">${editing?'수정 완료':'수정'}</button><button class="btn small danger" data-act="shelfRemove" data-arg="${esc(b.id)}">삭제</button><label><input type="checkbox" data-shelf-read="${esc(b.id)}" > 읽음</label></div><p class="muted">도서 상세 정보${editing?' · 입력 즉시 저장':''}</p><div class="shelf-fields">${SHELF_COLUMNS.map(([k,label])=>`<div><label class="lbl">${label}</label>${editing?`<input data-shelf-id="${esc(b.id)}" data-shelf-field="${k}" aria-label="${label}" value="${esc(shelfValue(b,k))}">`:`<span>${k==='cover'?'표지 표시 중':esc(shelfValue(b,k)||'—')}</span>`}${k!=='cover'?`<button class="btn small" data-copy-shelf="${esc(b.id)}" data-copy-field="${k}">복사</button>`:''}</div>`).join('')}</div></div></details></div></article>`;}).join('')+pager+(!list.length?'<p class="muted">목록에 해당하는 책이 없습니다.</p>':'');
}
function shelfWorkbook(){
 const wb=XLSX.utils.book_new();
 for(const [cat,name] of [['영어책읽기','영어 책장'],['한글책읽기','한글 책장']]){
  const rows=[SHELF_COLUMNS.map(x=>x[1]),...loadShelf().filter(b=>b.cat===cat).map(b=>SHELF_COLUMNS.map(([k])=>String(k==='cover'?(coverUrls(b).find(u=>/^https?:/.test(u))||''):shelfValue(b,k))))];
  const ws=XLSX.utils.aoa_to_sheet(rows);ws['!cols']=SHELF_COLUMNS.map(([k])=>({wch:k==='title'||k==='cover'?35:22}));
  XLSX.utils.book_append_sheet(wb,ws,name);
 }
 return wb;
}
function shelfEditInput(t){
 if(!t.dataset.shelfField)return;
 const list=loadShelf(),b=list.find(x=>x.id===t.dataset.shelfId);if(!b)return;
 const k=t.dataset.shelfField;b[k]=t.value;
 if(k==='title'&&!b.level){const rec=recommendStage(b);if(rec)b.level=rec.stage;}
 if(k==='rawBarcode')b.isbn=normalizeIsbn(t.value);
 if(k==='arStage'){
  const ar=t.value.match(/AR\s*(\d+(?:\.\d+)?)/i),level=t.value.match(/\bJ[KD]?\d+\b/i);
  b.ar=ar?ar[1]:'';b.level=level?level[0].toUpperCase():'';
 }
 if (k === 'cover' || k === 'title') {
  if (k === 'cover') {
    b.cover = t.value.trim();
    b.coverCandidates = [];
  }
  coverCache.delete(coverKey(b));
  const card = t.closest('[data-shelf-card]');
  if (card) {
    const newHtml = coverImage(b);
    card.querySelectorAll('img.cov').forEach(oldImg => {
      oldImg.outerHTML = newHtml;
    });
    mountCovers(card);
  }
 }
 write(KEY_SHELF,list);
}
document.addEventListener('input',e=>shelfEditInput(e.target));

function viewShelf() {
  state.shelfAdding = true;
  state.searchCat = state.shelfCat || '영어책읽기';
  const cat = state.searchCat;
  const list = sortShelfList(loadShelf().filter(b => b.cat === cat).filter(b => matchesList(b, state.shelfQuery)));
  return `${libraryNav()}
  <div class="chips">${[['영어책읽기', '영어 책장'], ['한글책읽기', '한글 책장']].map(([k, l]) => `<button type="button" class="chip ${k === cat ? 'on' : ''}" data-act="shelfCat" data-arg="${k}">${l}</button>`).join('')}</div>
  ${loanBar()}
  ${shelfPickBar()}
  <section class="card">
    <div class="entry-head">
      <h2>${esc(navCfg().shelf.label || '책장')} · ${list.length}권</h2>
      <button type="button" class="btn ghost small" data-scan="shelf" aria-label="책장 바코드 · 카메라 열기">📷 바코드</button>
    </div>
    <p class="muted">책장을 채워 두고 <b>읽음</b>을 누르면 읽은 책과 매일 기록에 저장됩니다. 책장에만 있는 책은 독서 통계에 포함되지 않습니다.</p>
    ${listSearch('shelf',false)}${shelfSortBox()}${shelfTable(list)}
    <details class="tool-box"><summary>엑셀 · 표지 도구</summary><div class="tool-body">
      <label class="lbl">가져올 분류</label>
      <select id="impCat"><option value="auto">분류 열·시트 이름으로 영어/한글 구분</option><option value="영어책읽기">영어 책장</option><option value="한글책읽기">한글 책장</option></select>
      <label class="btn" style="width:100%;margin-top:8px">엑셀·CSV 파일 선택<input type="file" id="shelfFile" accept=".xlsx,.xls,.csv" hidden></label>
      <p class="muted" style="margin-top:6px">제목, 저자, 쪽수, ISBN, 표지 URL, 분류 열을 읽습니다. 같은 바코드·분류의 책은 갱신하며, 바코드가 없으면 제목·저자를 함께 비교합니다.</p>
      <p id="impStatus">${esc(state.importReport || '')}</p>
      <label class="lbl">읽은 날짜</label><input type="date" id="shelfDate" value="${state.date}">
      <label class="row" style="margin-top:6px;font-size:12px;cursor:pointer"><input type="checkbox" id="shelfKeepOnRead" ${state.shelfKeepOnRead ? 'checked' : ''} style="width:18px;height:18px"><span>읽음 체크 시 책장에도 유지 (읽은 책과 동시 보관)</span></label>
      <div class="row" style="margin-top:8px"><button type="button" class="btn primary" data-act="shelfUpload">📂 엑셀 가져오기 · 책 추가</button><button type="button" class="btn ghost" data-act="shelfTemplate">양식 다운로드</button></div>
      <div class="row" style="margin-top:8px"><button type="button" class="btn ghost" data-act="shelfExcel">📥 엑셀(.xlsx) 저장</button><button type="button" class="btn ghost" data-act="shelfSettings">책장 이름·아이콘</button></div>
      <div class="row" style="margin-top:8px"><button type="button" class="btn ghost" data-repair-covers ${state.coverRepairBusy ? 'disabled' : ''}>🖼 전체 표지 이미지 찾기</button><button type="button" class="btn ghost" data-stop-covers>중지</button></div>
      <p class="muted" id="shelfCoverStatus">${esc(state.coverRepairReport || '영어·한글 책장 전체의 표지를 ISBN 또는 제목·저자로 찾습니다. 인터넷 연결이 필요합니다.')}</p>
    </div></details>
  </section>`;
}
function shelfToRead(id){
 const b=loadShelf().find(b=>b.id===id);if(!b)return;
 const date=state.date;if(!importDate(date)){toast('읽은 날짜를 선택하세요');return;}
 const rec=recommendStage(b);
 const effectiveLevel=(b.level&&b.level!=='미분류')?b.level:(rec?.stage||'');
 const list=loadBooks();let done=list.find(x=>x.shelfId===id&&x.date===date);
 if(!done){done={...b,level:effectiveLevel,id:uid(),shelfId:id,date};delete done.lastRead;list.unshift(done);if(!saveBooks(list)){toast('읽은 책 저장에 실패하여 책장에 유지했습니다');return;}}
 const days=loadDays();let d=days.find(x=>x.date===date);if(!d){d=blankDay(date);days.push(d);}
 const x=d.categories[b.cat];if(!x){toast('분류를 확인해 주세요');return;}if(!x.items.includes(done.id))x.items.push(done.id);
 if(!saveDays(days)){toast('매일 기록 저장에 실패하여 책장에 유지했습니다');return;}
 const keepInShelf=Boolean($('shelfKeepOnRead')?.checked);
 if(!keepInShelf){
  if(!write(KEY_SHELF,loadShelf().filter(x=>x.id!==id))){toast('읽은 기록은 저장했지만 책장 정리가 아직 완료되지 않았습니다');return;}
 }else if(!b.level&&effectiveLevel){
  write(KEY_SHELF,loadShelf().map(x=>x.id===id?{...x,level:effectiveLevel}:x));
 }
 state.page='shelf';state.filterCat=b.cat;render();toast(keepInShelf?'책장을 유지하면서 읽은 책과 매일 기록에 동시 저장했습니다':'읽은 책과 매일 기록에 저장하고 책장에서 옮겼습니다');
}
function selectedBooksToShelf(){
 const chosen=loadBooks().filter(b=>(state.shelfSelected||[]).includes(b.id));
 if(!chosen.length){toast('책장에 추가할 책을 선택해 주세요');return;}
 const shelf=loadShelf();let added=0,skipped=0;
 for(const b of chosen){
  const cat=b.cat==='한글책읽기'?'한글책읽기':'영어책읽기';
  const barcode=String(b.rawBarcode||b.isbn||'').replace(/[\s-]/g,'');
  const same=shelf.some(x=>x.cat===cat&&(x.sourceReadId===b.id||(barcode&&barcode===String(x.rawBarcode||x.isbn||'').replace(/[\s-]/g,''))||(String(x.title||'').trim().toLowerCase()===String(b.title||'').trim().toLowerCase()&&String(x.author||'').trim().toLowerCase()===String(b.author||'').trim().toLowerCase())));
  if(same){skipped++;continue;}
  const copy={...b,id:uid(),cat,sourceReadId:b.id};delete copy.date;delete copy.shelfId;delete copy.lastRead;
  shelf.push(copy);added++;
 }
 if(!write(KEY_SHELF,shelf)){toast('책장 저장에 실패했습니다. 선택은 유지됩니다');return;}
 state.shelfSelected=[];render();toast(added+'권을 책장에 추가했습니다'+(skipped?' · 이미 있는 '+skipped+'권 제외':''));
}
document.addEventListener('change',e=>{const id=e.target.dataset.toShelf;if(!id)return;const set=new Set(state.shelfSelected||[]);e.target.checked?set.add(id):set.delete(id);state.shelfSelected=[...set];const n=document.getElementById('shelfSelectedCount');if(n)n.textContent=set.size;});


const acts = {
  addUser, switchUser:()=>changeUser($('userSelect').value),
 levelBasis:v=>{state.levelBasis=v;render();},
 selectedBooksToShelf:()=>selectedBooksToShelf(),
 shelfPrevPage:()=>{state.shelfPage=Math.max(0,(state.shelfPage||0)-1);render();},
 shelfNextPage:()=>{state.shelfPage=(state.shelfPage||0)+1;render();},
 shelfSettings:()=>{state.page='settings';render();document.querySelector('[data-navlabel="shelf"]')?.scrollIntoView({block:'center'});},
 shelfCat:v=>{syncDraft();state.shelfCat=v;state.searchCat=v;if(state.draft)state.draft.cat=v;render();},
 shelfRegister:()=>{state.shelfAdding=true;state.myTab='input';state.searchCat=state.shelfCat||'영어책읽기';state.draft=null;state.page='shelf';render();},
 shelfCancel:()=>{state.shelfAdding=false;state.page='shelf';render();},
 shelfRead:id=>shelfToRead(id),
 shelfEdit:id=>{state.shelfEdit=state.shelfEdit===id?null:id;render();},
 shelfUpload:()=>{state.importDestination='shelf';$('shelfFile').click();},
 shelfTemplate:()=>{const wb=XLSX.utils.book_new();for(const name of ['영어 책장','한글 책장']){const ws=XLSX.utils.aoa_to_sheet([SHELF_COLUMNS.map(x=>x[1]).concat(['쪽수','분류'])]);XLSX.utils.book_append_sheet(wb,ws,name);}saveWorkbook(wb,'책장_입력양식.xlsx');},
 shelfExcel:()=>{try{saveWorkbook(shelfWorkbook(),'책장_목록_'+todayStr()+'.xlsx');}catch{toast('엑셀 저장에 실패했습니다. 다시 시도해 주세요.');}},
 shelfRemove:id=>{if(confirm('책장에서 삭제할까요? 읽은 기록은 유지됩니다.')){write(KEY_SHELF,loadShelf().filter(b=>b.id!==id));render();}},
 pickAll:()=>{state.pickAll=true;openPicker();},

 bottomEdit:k=>{const label=[...document.querySelectorAll('[data-navlabel]')].find(x=>x.dataset.navlabel===k)?.value.trim();const icon=[...document.querySelectorAll('[data-navicon]')].find(x=>x.dataset.navicon===k)?.value.trim();if(!confirm(label?'하단 메뉴를 “'+label+'”로 수정할까요?':'메뉴 이름을 숨기고 그림만 표시할까요?'))return;setNav(k,'label',label);if(icon)setNav(k,'icon',icon);render();},
 bottomDelete:k=>{const c=navCfg()[k];if(!confirm('“'+c.label+'” 메뉴를 하단에'+(c.hidden?' 추가':'서 삭제')+'할까요? 독서 기록은 유지됩니다.'))return;setNav(k,'hidden',!c.hidden);render();},
 bottomAdd:()=>{const label=$('bottomName').value.trim(),type=$('bottomTarget').value;if(!label){toast('메뉴 이름을 입력하세요');return;}if(!confirm('“'+label+'” 메뉴를 추가할까요?'))return;write(KEY_MENU,[...loadMenus(),{id:uid(),label,type,nav:true,icon:''}]);rebuildCats();render();},

 myTab:v=>{syncDraft();state.myTab=v;render();},
 myYear:v=>{state.myYear=(state.myYear||schoolPeriod(todayStr()).year)+Number(v);render();},
 myRefresh:()=>render(),

 levelTab:v=>{state.levelTab=v;render();},
 levelMode:v=>{state.levelMode=v;render();},
 levelMetric:v=>{state.levelMetric=v;render();},
 levelYear:v=>{state.levelYear=(state.levelYear||schoolPeriod(todayStr()).year)+Number(v);render();},
camera:()=>{syncDraft();startScan(state.page==='shelf'?'shelf':state.page==='books'?'books':'search','live')},
  copyTitle: i => copyBookTitle(Number(i)),
  registerCategory: v => {if(state.page==='shelf'&&['영어책읽기','한글책읽기'].includes(v)){acts.shelfCat(v);return;}syncDraft();state.searchCat=v;if(state.draft)state.draft.cat=v;state.page='search';render();syncDraft();window.scrollTo(0,0);},
  go: v => { if (String(v).startsWith('n:')) { menuGo(String(v).slice(2)); return; } state.page = v; if (v === 'settings') state.myView = 'settings'; render(); window.scrollTo(0, 0); },
  cat: v => {
    // 책 등록 화면에서는 분류만 바꿉니다.
    if (state.page === 'search') { syncDraft(); state.searchCat = v; render(); return; }
    // 홈의 하루 요약은 그 날 그 분류 기록으로 바로 이어집니다.
    if (state.page === 'home') { state.recCat = v; state.date = state.homeDay || addDays(todayStr(), -1); state.page = 'records'; render(); window.scrollTo(0, 0); return; }
    state.filterCat = v; state.page = 'books'; render(); window.scrollTo(0, 0);
  },
  shift: v => { state.date = addDays(state.date, Number(v)); render(); },
  pick: () => {state.pickAll=false;openPicker();},
  pickOk: () => applyPick(),
  pickCancel: () => $('picker').classList.remove('show'),
  unlink: v => { const [cat, id] = v.split('|'); updateDay(state.date, d => { d.categories[cat].items = d.categories[cat].items.filter(x => x !== id); }); render(); },
  delBook: id => {
    if (!confirm('이 책 기록을 삭제할까요? 날짜별 기록에서도 함께 빠집니다.')) return;
    saveBooks(loadBooks().filter(b => b.id !== id));
    saveDays(loadDays().map(d => { CATS.forEach(c => { d.categories[c.key].items = d.categories[c.key].items.filter(x => x !== id); }); return d; }));
    render();
  },
  search: () => { syncDraft(); runSearch(); },
  result: i => { state.infoIdx = Number(i); openInfo(); },
  infoClose: () => closeInfo(),
  infoPick: () => {
    const b = { ...state.lastResults[state.infoIdx] }; if (!b.title) return;
    delete b.desc; closeInfo();
    const extracted = extractStageFromTitle({ title: b.title, level: b.level });
    const rec = recommendStage({ cat: state.searchCat, title: extracted.title, pages: b.pages, ar: b.ar || '' });
    state.draft = { ...b, title: extracted.title, level: extracted.level || rec?.stage || '', rawBarcode:state.lastScan?.barcode===normalizeIsbn(b.isbn)?state.lastScan.barcode:(b.isbn||''),scannedAt:state.lastScan?.barcode===normalizeIsbn(b.isbn)?state.lastScan.at:'', cat: state.searchCat, score: 0, date: state.date, memo: '', ar: b.ar || '' };
    render(); syncDraft(); $('formCard').scrollIntoView({ behavior: 'smooth' });
  },
  manual: () => {
    const t = prompt('책 제목을 입력하세요'); if (!t?.trim()) return;
    const extracted = extractStageFromTitle({ title: t.trim(), level: '' });
    const rec = recommendStage({ cat: state.searchCat, title: extracted.title, pages: 0, ar: '' });
    state.draft = { title: extracted.title, author: '', cover: '', pages: 0, cat: state.searchCat, level: extracted.level || rec?.stage || '', score: 0, date: state.date, memo: '', ar: '' };
    render(); syncDraft();
  },
  draftCover: () => { syncDraft(); if (state.draft) { coverCache.delete(coverKey(state.draft)); renderForm(); mountCovers($('formCard')); } },
  editCover: () => {
    const b = { ...loadBooks().find(b => b.id === state.editId), ...state.editCover };
    if (b.isbn !== normalizeIsbn($('eIsbn').value)) { if (!String(b.cover || '').startsWith('data:')) b.cover = ''; b.coverCandidates = []; }
    b.isbn = normalizeIsbn($('eIsbn').value);
    coverCache.delete(coverKey(b)); state.editCover = coverFields(b);
    $('editCoverPreview').innerHTML = coverImage(b, true); mountCovers($('editCoverPreview'));
  },
  save: () => saveDraft(),
  setScore: v => {
    if (!state.draft) return;
    const n = Number(v) || 0;
    state.draft.score = n;
    if ($('fScore')) $('fScore').value = String(n);
    document.querySelectorAll('#fScoreRow .star').forEach(s => s.classList.toggle('on', Number(s.dataset.arg) <= n));
    syncDraft();
    // 평점을 고르면 다음 칸(쪽수, 쪽수가 없으면 단계)으로 저절로 넘어갑니다.
    const pagesEl = $('fPages'), field = pagesEl && pagesEl.closest('[data-reading-field]');
    const next = (pagesEl && !(field && field.hidden)) ? pagesEl : ($('fLevel') || $('fAuthor'));
    if (next) {
      try { next.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { try { next.scrollIntoView({ block: 'center' }); } catch {} }
      setTimeout(() => { try { next.focus({ preventScroll: true }); } catch {} }, 80);
    }
  },
  setDomain: v => {
    if (!state.draft) return;
    syncDraft();
    state.draft.domain = state.draft.domain === v ? '' : v;
    syncDraft(); renderForm(); mountCovers($('formCard'));
  },
  setScoreEdit: v => {
    const n = Number(v) || 0;
    if ($('eScore')) $('eScore').value = String(n);
    document.querySelectorAll('#eScoreRow .star').forEach(s => s.classList.toggle('on', Number(s.dataset.arg) <= n));
    const pagesEl = $('ePages'), field = pagesEl && pagesEl.closest('[data-reading-field]');
    const next = (pagesEl && !(field && field.hidden)) ? pagesEl : ($('eLevel') || $('eTitle'));
    if (next) {
      try { next.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch { try { next.scrollIntoView({ block: 'center' }); } catch {} }
      setTimeout(() => { try { next.focus({ preventScroll: true }); } catch {} }, 80);
    }
    autoSaveEdit();
  },
  setDomainEdit: v => {
    state.editDomain = state.editDomain === v ? '' : v;
    document.querySelectorAll('#eDomainRow .chip-pill').forEach(b => b.classList.toggle('on', b.dataset.arg === (state.editDomain || '')));
    autoSaveEdit();
  },
  period: v => { state.period = v; render(); },
  imp: () => $('impFile').click(),
  dispFont:v=>{if(APP_FONTS[v]){write(KEY_DISPLAY,{...dispCfg(),font:v});applyDisplay();render();}},
  dispScale: v => { write(KEY_DISPLAY, { ...dispCfg(), scale: Number(v) }); applyDisplay(); render(); },
  dispTheme: v => { write(KEY_DISPLAY, { ...dispCfg(), theme: v }); applyDisplay(); render(); },
  dispPick: v => { write(KEY_DISPLAY, { ...dispCfg(), pick: v }); render(); },
  dispColor: v => { const c = dispCfg(), role = c.pick || 'bg'; write(KEY_DISPLAY, { ...c, colors: { ...(c.colors || {}), [role]: v || '' } }); applyDisplay(); render(); },
  dispReset: () => { write(KEY_DISPLAY, { ...dispCfg(), colors: {} }); applyDisplay(); render(); },
  iconReset:key=>saveSharedIcon(key,undefined),
  iconNone:key=>saveSharedIcon(key,null),
  iconEmoji:key=>{const emoji=prompt('메뉴에 표시할 이모티콘을 입력하세요. 예: 📚 🎧','');if(emoji===null||!emoji.trim())return;const svg='<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><text x="48" y="68" text-anchor="middle" font-size="62">'+esc(emoji.trim())+'</text></svg>';saveSharedIcon(key,'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg));},
  chooseFolder: () => chooseBackupFolder(),
  disconnectFolder: () => disconnectBackupFolder(),
  backup: () => downloadBackup(),
  mergeFallbackDownload:()=>{if(state.mergeFallback)downloadJsonText(state.mergeFallback,'독서기록_병합결과_'+todayStr()+'.json');},
  beforeMergeBackup:()=>{const raw=beforeMergeMemory||userStorage.getItem('readingBeforeMerge');if(!raw){toast('아직 백업을 합친 적이 없습니다.');return;}downloadJsonText(raw,'독서기록_합치기전.json');},
  restore: () => $('restoreFile').click(),
  editBook: id => openEdit(id),
  editSave: () => saveEdit(),
  editCancel: () => { state.editId = null; $('editModal').classList.remove('show'); },
  menuSave: () => {
    const name = $('mName').value.trim(); if (!name) { toast('메뉴 이름을 입력하세요'); return; }
    const type = $('mType').value, arg = type === 'books' ? $('mCat').value : type === 'url' ? $('mUrl').value.trim() : '';
    if (type === 'url' && !/^https?:\/\//i.test(arg)) { toast('http 또는 https로 시작하는 주소를 입력하세요'); return; }
    const list = loadMenus(), i = list.findIndex(x => x.id === state.menuEditId), old = i >= 0 ? list[i] : null;
    const icon = state.menuPhoto || $('mIcon').value.trim() || old?.icon || '🔗';
    const item = { id: old ? old.id : uid(), group: $("mGroup").value, label: name, icon, type, arg, nav: $('mNav').checked };
    if(!confirm(old?"이 메뉴를 수정할까요?":"이 메뉴를 추가할까요?"))return;
    if (old) list[i] = item; else list.push(item);
    write(KEY_MENU, list); rebuildCats(); state.menuEditId = null; state.menuPhoto = null; render(); toast('메뉴를 저장했습니다');
  },
  menuEdit: id => { state.menuEditId = id; state.menuPhoto = null; render(); },
  menuCancel: () => { state.menuEditId = null; state.menuPhoto = null; render(); },
  menuDel: id => {
    if (!confirm('이 메뉴를 삭제할까요?')) return;
    write(KEY_MENU, loadMenus().filter(x => x.id !== id)); rebuildCats();
    if (state.menuEditId === id) state.menuEditId = null;
    render();
  },
  menuGo: id => menuGo(id),
  sort: v => { state.sortBy = v; render(); },
  printList: () => window.print(),
  shelfPrint: () => { shelfPrint(); },
  shelfPickExcel: () => { shelfPickExcel(); },
  goDay: v => { state.homeDay = v; render(); },
  toggleHomeFold: v => { state.homeFolded = state.homeFolded || {}; state.homeFolded[v] = !state.homeFolded[v]; render(); },
  homeShift: v => { state.homeAnchor = shiftAnchor('month', state.homeAnchor || todayStr(), Number(v)); render(); },
  statShift: v => { state.statDate = shiftAnchor(state.period, state.statDate, Number(v)); render(); },
  arParse: () => {
    syncDraft();
    const t = $('arPaste')?.value || '';
    const atos = t.match(/ATOS[^0-9]{0,40}(\d+(?:\.\d+)?)/i), wc = t.match(/Word\s*Count[^0-9]{0,40}([\d,]+)/i);
    if (!atos) { toast('ATOS Level을 찾지 못했습니다'); return; }
    if (atos) state.draft.ar = atos[1];

    renderForm(); mountCovers($('formCard')); syncDraft(); toast('AR 지수를 채웠습니다');
  },
  delPhoto: v => {
    const [cat, i] = v.split('|');
    if (!confirm('이 사진을 삭제할까요?')) return;
    const all = readPhotos(), k = state.date + '|' + cat;
    all[k] = (all[k] || []).filter((_, n) => n !== Number(i));
    if (!all[k].length) delete all[k];
    write(KEY_PHOTO, all); render();
  },
  cleanTitles: () => {
    const books = loadBooks();
    const shelf = loadShelf();
    let changedBooks = 0, changedShelf = 0;
    const nextBooks = books.map(b => {
      const cleaned = extractStageFromTitle(b);
      if (cleaned.title !== b.title) changedBooks++;
      return cleaned;
    });
    const nextShelf = shelf.map(b => {
      const cleaned = extractStageFromTitle(b);
      if (cleaned.title !== b.title) changedShelf++;
      return cleaned;
    });
    const total = changedBooks + changedShelf;
    if (!total) {
      toast('정리할 [J2], [JK] 문자가 포함된 제목이 없습니다.');
      return;
    }
    if (!confirm(`읽은 책 ${changedBooks}권, 책장 ${changedShelf}권의 제목에서 [J2], [JK] 표기를 제거할까요? (단계 정보는 유지됩니다)`)) return;
    if (changedBooks) saveBooks(nextBooks);
    if (changedShelf) write(KEY_SHELF, nextShelf);
    render();
    toast(`총 ${total}권의 책 제목을 정리했습니다.`);
  },
  linkAll: () => {
    if (!confirm('어느 날짜 기록에도 없는 책을 모두 해당 날짜의 독서 기록으로 넣어 통계에 반영할까요?')) return;
    const n = linkBooks(() => true); render(); toast(n ? `${n}권을 독서 통계에 반영했습니다` : '반영할 책이 없습니다');
  },
  navReset: key => { const s = read(KEY_NAV, {}); delete s[key]; write(KEY_NAV, s); render(); },
  libFetch: id => { loanFetchBook(id, true); },
  libFetchPage: () => { loanFetchPage(); },
  libStop: () => { state.loanStop = true; const b = document.querySelector('[data-act="libStop"]'); if (b) b.textContent = '멈추는 중…'; },
  libSet: () => openLoanSheet(),
  libSave: () => {
    const ids = [...document.querySelectorAll('[data-loan-pick]')].filter(x => x.checked).map(x => x.dataset.loanPick);
    write(LOAN_LIBS_KEY, ids); closeInfo(); render();
    toast(ids.length ? '도서관 ' + ids.length + '곳을 골랐습니다' : '도서관을 모두 껐습니다');
  },
  libToggle: id => {
    const list = loanLibIds(), e = LOAN_CATALOG.find(x => x.id === id);
    const next = list.includes(id) ? list.filter(x => x !== id) : list.concat(id);
    write(LOAN_LIBS_KEY, next); render();
    if (e) toast(list.includes(id) ? e.name + ' 대출현황을 껐습니다' : e.name + ' 대출현황을 켰습니다');
  },
  recCat: v => { syncDraft(); state.recCat = v; render(); },
  myView: v => { state.myView = v === 'stats' ? 'stats' : 'settings'; render(); window.scrollTo(0, 0); },
  booksView: v => { state.booksGrid = v === 'grid'; render(); },
  timeStep: v => { const [cat, field, delta] = String(v).split('|'); stepTime(cat, field, Number(delta)); },
  openUsers: () => {
    state.myView = 'settings'; settingsExpanded.add('사용자 관리'); render();
    const d = document.querySelector('[data-settings-group="사용자 관리"]');
    if (d) { d.open = true; d.scrollIntoView({ block: 'center' }); }
  }
};
document.addEventListener('click', e => {
  const recBtn = e.target.closest('[data-apply-rec]');
  if (recBtn) {
    const p = recBtn.dataset.applyRec, stg = recBtn.dataset.recStage, sel = $(p + 'Level');
    if (sel && stg) {
      sel.value = stg;
      sel.dataset.userTouched = '1';
      updateStageRecommendUI(p);
      if (p === 'f') syncDraft();
      if (p === 'e') autoSaveEdit();
      toast('추천 단계 ' + stg + '을(를) 적용했습니다');
    }
    return;
  }
  const el = e.target.closest('[data-act]'); if (!el) return;
  acts[el.dataset.act]?.(el.dataset.arg);
});
document.addEventListener('input', e => {
  const t = e.target;
  if(t.dataset.benchmark){const refs=read('readingBenchmarks',{}),k=t.dataset.benchKey;refs[k]??={};refs[k][t.dataset.benchmark]=t.value;write('readingBenchmarks',refs);}
  else if (t.dataset.navlabel !== undefined) { /* 수정 버튼에서 확인 후 반영 */ }
  else if (t.dataset.navicon !== undefined) { /* 수정 버튼에서 확인 후 반영 */ }
  else if (t.dataset.profile) { const p = profile(); p[t.dataset.profile] = t.value; write(KEY_PROFILE, p); setBrand(); }
  else if (t.dataset.nlkey !== undefined) write(KEY_NL, t.value.trim());
  else if (t.dataset.time) {
    const cat = t.dataset.cat, k = t.dataset.time;
    if (listenCat(cat)) {
      // 입력한 전체 시간에서 책에서 넣은 듣기 시간을 뺀 값만 직접 입력으로 저장합니다.
      const h = Number(document.querySelector(`[data-cat="${cat}"][data-time="hours"]`).value) || 0;
      const m = Number(document.querySelector(`[data-cat="${cat}"][data-time="minutes"]`).value) || 0;
      const manual = Math.max(0, h * 60 + m - listenOn(state.date, cat));
      updateDay(state.date, d => { d.categories[cat].hours = Math.floor(manual / 60); d.categories[cat].minutes = manual % 60; });
    } else updateDay(state.date, d => { d.categories[cat][k] = Math.max(0, Number(t.value) || 0); });
  }
  else if (t.id && t.closest('#app') && ['sQ','fCat','fScore','fPages','fAr','fDate','fMemo','fIsbn','fListen','fLevel','fWords','fKind','fListenLevel','fTitle','fAuthor','sCat','nlPaste'].includes(t.id)) {
    if (t.id === 'nlPaste') return;
    if (['fTitle','fPages','fAr'].includes(t.id)) updateStageRecommendUI('f');
    syncDraft();
  }
  if (state.editId && t.closest && t.closest('#editSheet')) {
    if (['eTitle','ePages','eAr'].includes(t.id)) updateStageRecommendUI('e');
    autoSaveEdit();
  }
});
document.addEventListener('change', async e => {
  const t = e.target;
  if(t.dataset.shelfRead){if(t.checked)shelfToRead(t.dataset.shelfRead);render();}
  else if(t.id==='myMonth'){state.myMonth=t.value;render();}
  else if(t.id==='myMetric'){state.myMetric=t.value;render();}
  else if(t.id==='myGrade'){state.myGrade=t.value;render();}
  else if (t.id === 'dayPick' && t.value) { state.date = t.value; render(); }
  else if (t.dataset.time) { /* 입력 중 저장 완료 */ }
  else if (t.id === 'fCat') { syncDraft(); renderForm(); mountCovers($('formCard')); }
  else if (t.id === 'sCat') { syncDraft();if(state.page==='shelf'){state.shelfCat=t.value;if(state.draft)state.draft.cat=t.value;render();} }
  else if (t.id === 'homeYmPick' && t.value) {
    const [ny, nm] = t.value.split('-').map(Number);
    const cur = new Date((state.homeAnchor || todayStr()) + 'T00:00:00');
    const maxD = new Date(ny, nm, 0).getDate();
    const nd = Math.min(cur.getDate() || 1, maxD);
    state.homeAnchor = `${ny}-${pad(nm)}-${pad(nd)}`;
    render();
  }
  else if (t.id === 'statDate' && t.value) { state.statDate = t.value; render(); }
  else if (/^(fCover|eCover)2?$/.test(t.id) && t.files[0]) {
    try {
      const url = await photoDataUrl(t.files[0], 480);
      if (t.id.startsWith('fCover')) { syncDraft(); state.draft.cover = url; state.draft.coverCandidates = []; coverCache.delete(coverKey(state.draft)); syncDraft(); renderForm(); mountCovers($('formCard')); }
      else { state.editCover.cover = url; state.editCover.coverCandidates = []; const b = { ...loadBooks().find(b => b.id === state.editId), ...state.editCover }; coverCache.delete(coverKey(b)); $('editCoverPreview').innerHTML = coverImage(b, true); mountCovers($('editCoverPreview')); }
      toast('표지 사진을 넣었습니다');
    } catch { toast('사진을 읽지 못했습니다. 다른 사진을 선택해 주세요'); }
  }

  else if (t.id === 'restoreFile') restoreBackup(t.files[0]);
  else if (t.id === 'impFile'){state.importDestination='read';await importFile(t.files[0]);if(t)t.value='';}
  else if(t.id==='shelfFile'){state.importDestination='shelf';importFile(t.files[0]);}
  else if(t.id==='shelfDate'&&t.value){state.date=t.value;render();}
  else if(t.id==='shelfKeepOnRead'){state.shelfKeepOnRead=t.checked;}
  else if (t.dataset.photoCat && t.files[0]) {
    const cat = t.dataset.photoCat, k = state.date + '|' + cat;
    try {
      const url = await photoDataUrl(t.files[0]);
      const all = readPhotos(); all[k] = [...(all[k] || []), url];
      write(KEY_PHOTO, all); render(); toast('사진을 넣었습니다');
    } catch { toast('사진을 저장하지 못했습니다. 저장 공간이 부족하면 오래된 사진을 지워 주세요'); }
    t.value = '';
  }
  else if (t.id === 'mFile' && t.files[0]) {
    try { state.menuPhoto = await toDataUrl(t.files[0], 96); toast('사진을 골랐습니다. 저장을 눌러 주세요'); }
    catch { toast('사진을 읽지 못했습니다'); }
  }
  else if (t.dataset.navfile && t.files[0]) { const url = await toDataUrl(t.files[0], 96); if(confirm('이 사진으로 하단 메뉴를 수정할까요?')){setNav(t.dataset.navfile, 'icon', url); render(); toast('하단 메뉴 사진을 바꿨습니다');} }
  else if (t.dataset.iconFile && t.files[0]) { const url = await toDataUrl(t.files[0],256); saveSharedIcon(t.dataset.iconFile,url); }
  else if (t.dataset.nlkey !== undefined) { write(KEY_NL, t.value.trim()); toast('인증키를 저장했습니다'); }
  else if (t.dataset.profile) { const p = profile(); p[t.dataset.profile] = t.value; write(KEY_PROFILE, p); setBrand(); }
  if (state.editId && t.closest && t.closest('#editSheet')) autoSaveEdit();
});
/* 오류가 난 표지는 ISBN 기반의 다음 출처로 넘어갑니다. */
document.addEventListener('error', e => {
  const img = e.target; if (img.tagName !== 'IMG' || img.src === FALLBACK) return;
  if (img.hasAttribute('data-cover-key')) {
    if (img.src.startsWith('data:image/svg+xml')) return;
    nextCover(img);
  } else {
    img.src = FALLBACK;
  }
}, true);
document.addEventListener('load', e => { if (e.target.tagName === 'IMG' && e.target.hasAttribute('data-cover-key')) coverLoaded(e.target); }, true);
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'sQ') { syncDraft(); runSearch(); } });


// Local writes are synchronous; folder backups are serialized so older writes cannot win.
let backupFolder = null, backupRunning = false, backupDirty = false;
let saveMessage = '이 브라우저에 자동 저장됩니다.';
function showSaveStatus(message) {
  saveMessage = message;
  if(pendingWrites.size)message='저장 실패 · '+pendingWrites.size+'건 재시도 대기. 화면을 닫지 말고 백업해 주세요.';
  saveMessage=message;
  if ($('saveStatus')) $('saveStatus').textContent = message;
  if ($('recoverInputButton')) { $('recoverInputButton').title=message; $('recoverInputButton').style.color=pendingWrites.size?'#b91c1c':''; }
}
function notifySaved() {
  if(shelfPending!==undefined||shelfWorker){showSaveStatus('책장 저장 중 · 완료될 때까지 화면을 닫지 마세요.');flushShelfWrites().then(()=>notifySaved()).catch(()=>showSaveStatus('책장 저장 실패 · 화면을 닫지 말고 백업해 주세요. 자동 재시도합니다.'));return;}
  showSaveStatus('브라우저 저장 완료 · ' + new Date().toLocaleTimeString('ko-KR'));
  if (backupFolder) { backupDirty = true; queueMicrotask(flushFolderBackup); }
}
function backupSnapshot() {
  return {userId:ACTIVE_USER,createdAt:new Date().toISOString(), books:loadBooks(), days:loadDays(),
    profile:profile(), icons:read(KEY_ICONS,{}), photos:readPhotos(), menus:loadMenus(),
    studyTemplates:studyTemplates(),inputRecovery:read('readingInputRecovery',{}),shelf:loadShelf(),nav:read(KEY_NAV,{}),benchmarks:read('readingBenchmarks',{}),draft:read(KEY_DRAFT,null)};
}
function folderStore(mode, value) {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(ACTIVE_USER==='legacy'?'reading-backup-location':'reading-backup-location-'+ACTIVE_USER,1);
    request.onupgradeneeded=()=>request.result.createObjectStore('settings');
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const db=request.result, tx=db.transaction('settings',mode==='get'?'readonly':'readwrite');
      const store=tx.objectStore('settings');
      const op=mode==='get'?store.get('folder'):mode==='delete'?store.delete('folder'):store.put(value,'folder');
      tx.oncomplete=()=>{resolve(op.result);db.close()};tx.onerror=()=>{reject(tx.error);db.close()};
    };
  });
}
async function flushFolderBackup() {
  if(backupRunning || !backupFolder)return;
  backupRunning=true;
  try {
    while(backupDirty && backupFolder){
      backupDirty=false;
      const handle=await backupFolder.getFileHandle('독서기록_'+ACTIVE_USER+'_자동백업.json',{create:true});
      const stream=await handle.createWritable();
      await stream.write(JSON.stringify(backupSnapshot(),null,2));await stream.close();
    }
    showSaveStatus('브라우저·폴더 저장 완료 · '+new Date().toLocaleTimeString('ko-KR'));
  } catch(e){
    backupFolder=null;
    showSaveStatus('브라우저 저장 완료 · 폴더 백업 실패: 폴더를 다시 연결해 주세요.');
  } finally {backupRunning=false;}
}
async function chooseBackupFolder(){
  if(!window.showDirectoryPicker){toast('이 브라우저는 폴더 지정을 지원하지 않습니다. 백업 파일 다운로드를 이용해 주세요.');return;}
  try{
    const folder=await window.showDirectoryPicker({mode:'readwrite'});
    backupFolder=folder;
    try{await folderStore('put',folder);}catch{toast('폴더 연결은 현재 실행 중에만 유지됩니다.');}
    write('readingFolderName',folder.name);render();
    backupDirty=true;await flushFolderBackup();
  }catch(e){if(e.name!=='AbortError')toast('폴더를 연결하지 못했습니다. 백업 파일 다운로드를 이용해 주세요.');}
}
async function disconnectBackupFolder(){
  backupFolder=null;backupDirty=false;
  try{await folderStore('delete');}catch{}
  write('readingFolderName','미지정');render();
}
async function restoreBackupFolder(){
  try{
    const folder=await folderStore('get');if(!folder)return;
    if(await folder.queryPermission({mode:'readwrite'})==='granted'){
      backupFolder=folder;backupDirty=true;await flushFolderBackup();
    }else showSaveStatus('브라우저 자동 저장 중 · 폴더 백업을 사용하려면 다시 연결해 주세요.');
  }catch{}
}


const KEY_INPUTS='readingInputRecovery';
function inputScope(){return state.page+'|'+state.date+'|'+(state.editId||'');}
function fieldKey(t){
  if(!t.matches?.('input,textarea,select')||['file','password','checkbox','radio','button','submit'].includes(t.type))return '';
  if(t.id)return '#'+t.id;
  for(const k of ['navlabel','navicon','profile','time','benchmark']){
    if(t.dataset[k]!==undefined)return JSON.stringify([k,t.dataset[k],t.dataset.cat||'',t.dataset.benchKey||'']);
  }
  return '';
}
function captureInput(t){
  const k=fieldKey(t);if(!k)return;
  const all=read(KEY_INPUTS,{}),scope=inputScope();all[scope]??={};all[scope][k]=t.value;
  write(KEY_INPUTS,all);
}
function restoreExtraInputs(){
  const fields=read(KEY_INPUTS,{})[inputScope()]||{};
  document.querySelectorAll('input,textarea,select').forEach(t=>{
    if(t.dataset.navlabel!==undefined||t.dataset.navicon!==undefined||['nlPaste','bottomName','bottomTarget'].includes(t.id)){
      const k=fieldKey(t);if(Object.hasOwn(fields,k))t.value=fields[k];
    }
  });
}
function recoverInputs(){
  const fields=read(KEY_INPUTS,{})[inputScope()]||{};
  const targets=[...document.querySelectorAll('input,textarea,select')].filter(t=>Object.hasOwn(fields,fieldKey(t)));
  if(!targets.length){toast('이 화면에 복원할 입력이 없습니다.');return;}
  if(!confirm('이 화면의 마지막 입력 내용을 복원할까요?'))return;
  targets.forEach(t=>{t.value=fields[fieldKey(t)];t.dispatchEvent(new Event('input',{bubbles:true}));});
  toast('마지막 입력을 복원했습니다');
}
function mountSaveIndicator(){
  $('saveIndicator')?.remove();
  const button=$('recoverInputButton');
  if(button){button.onclick=recoverInputs;button.title=saveMessage;}
}
function flushCurrentInputs(){
  document.querySelectorAll('input,textarea,select').forEach(t=>{
    // File inputs and confirmation-controlled checkboxes are never replayed.
    if(fieldKey(t))captureInput(t);
  });
  if($('sQ')||$('fTitle'))syncDraft();
  if(state.editId&&$('eTitle'))autoSaveEdit();
  if(pendingWrites.size)retryPendingWrites();
}
document.addEventListener('input',e=>captureInput(e.target),true);
document.addEventListener('change',e=>captureInput(e.target),true);
document.addEventListener('compositionend',e=>{
  e.target.dispatchEvent(new Event('input',{bubbles:true}));
});
window.addEventListener('pagehide',flushCurrentInputs);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flushCurrentInputs();});
window.addEventListener('beforeunload',e=>{
  flushCurrentInputs();
  if(pendingWrites.size||shelfPending!==undefined||shelfWorker){e.preventDefault();e.returnValue='저장하지 못한 내용이 있습니다.';}
});
setInterval(()=>{if(pendingWrites.size)retryPendingWrites();if(shelfPending!==undefined&&!shelfWorker)flushShelfWrites().then(()=>notifySaved()).catch(()=>{});},3000);

const storageLoading=document.createElement('div');storageLoading.style='position:fixed;inset:0;z-index:99999;background:white;display:grid;place-items:center';storageLoading.textContent='책장 저장소를 확인하고 있습니다…';document.body.append(storageLoading);
/* android.js(뒤로가기·공유 파일)가 쓰는 전역 */
window.state = state;
window.render = render;

initializeShelfDb().then(()=>{rebuildCats();applyDisplay();render();restoreBackupFolder();storageLoading.remove();if(!shelfDb)showSaveStatus('대용량 책장 저장소를 쓰지 못해 책장을 브라우저 저장소에 저장합니다 · 기록은 백업해 두세요.');try{if(typeof window.__checkPendingImport==='function')window.__checkPendingImport();}catch(e){}});
