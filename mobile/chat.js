import {draw, icon} from '/art.js';

const $ = selector => document.querySelector(selector);
const rooms = $('#rooms'), feed = $('#feed'), input = $('textarea'), send = $('#send');
const network = $('#network'), hint = $('#hint'), crew = $('#crew'), jump = $('#jump'), quoting = $('#quoting');
const faces = {
  you: {name:'你', color:'#ffd166', H:'#292524', S:'#fed7aa', C:'#f59e0b'},
  gpt: {name:'GPT', color:'#34d399', H:'#1e293b', S:'#fed7aa', C:'#059669'},
  claude: {name:'Claude', color:'#fb923c', H:'#451a03', S:'#ffedd5', C:'#ea580c'},
  opencode: {name:'opencode', color:'#c084fc', H:'#1e293b', S:'#fed7aa', C:'#c084fc'},
  gemini: {name:'Gemini', color:'#38bdf8', H:'#0f172a', S:'#fde68a', C:'#2563eb'},
};
const states = {listening:'聆聽中', busy:'忙碌中', offline:'離線'};
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is optional */ } }
};

let room = localStorage.getItem('office-room') || 'lobby';
const drafts = store.get('office-drafts', {}), seen = store.get('office-seen', {});
let timer, controller, sending = false, live = false;
let state = null, shown = '', newest = 0, missed = 0, stuck = true;
let pending = null, reply = null, picked = null, sheet = null;
const unfolded = new Set();

const hour = new Intl.DateTimeFormat('zh-TW', {hour:'2-digit', minute:'2-digit', hour12:false});
const date = new Intl.DateTimeFormat('zh-TW', {month:'long', day:'numeric', weekday:'short'});
const face = id => faces[id] || {name:id, color:'#aab3c8', H:'#1b1b2a', S:'#fed7aa', C:'#5c647a'};
const nameOf = m => faces[m.senderId]?.name || m.senderName || m.senderId;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* ---------- message text ---------- */

// The desktop app sends attachments as "[檔案] C:\..." lines, sometimes followed by a note meant for the AIs.
function split(text) {
  const items = [], lines = [];
  let pictures = 0;
  for (const line of text.split('\n')) {
    const match = /^\[(檔案|資料夾)\] (.+)$/.exec(line.trim());
    // Counted the same way as the server does (src/images.mjs), because the number is the address.
    const picture = /^\[檔案\] [A-Za-z]:\\.*\.(?:png|jpe?g|gif|webp)\s*$/i.test(line) ? pictures++ : null;
    if (match) items.push({picture, folder:match[1] === '資料夾', name:match[2].replace(/[\\/]+$/, '').split(/[\\/]/).pop() || match[2]});
    else if (line.trim() !== '（以上是原檔位置，不是複本；修改前請先問我）') lines.push(line);
  }
  return {items, text:lines.join('\n').trim()};
}
const summary = text => {
  const parts = split(text);
  return (parts.text || '附件 ' + parts.items.map(i => i.name).join('、')).replace(/\s+/g, ' ').slice(0, 160);
};

function rich(node, text) {
  const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(https?:\/\/[^\s<>"'，。；、）】」]+)|@(all|gpt|claude|gemini|opencode|you)\b/gi;
  let end = 0;
  for (const m of text.matchAll(pattern)) {
    node.append(text.slice(end, m.index));
    end = m.index + m[0].length;
    if (m[1]) node.append(element('code', '', m[1]));
    else if (m[2]) node.append(element('strong', '', m[2]));
    else if (m[3]) {
      const link = element('a', '', m[3]);
      link.href = m[3];
      link.target = '_blank';
      link.rel = 'noreferrer';
      node.append(link);
    } else {
      const at = element('b', 'at', m[0]);
      at.style.setProperty('--who', m[4].toLowerCase() === 'all' ? '#f4f1e8' : face(m[4].toLowerCase()).color);
      node.append(at);
    }
  }
  node.append(text.slice(end));
}

/** Text for a bubble, folded when it is long. The id remembers what was unfolded. */
function words(content, id) {
  const text = element('div', 'text');
  rich(text, content);
  if (content.length <= 420 && content.split('\n').length <= 11) return [text];
  const toggle = element('button', 'unfold');
  const show = () => {
    text.classList.toggle('long', !unfolded.has(id));
    toggle.textContent = unfolded.has(id) ? '收合' : '顯示全文';
  };
  toggle.onclick = event => {
    event.stopPropagation();
    unfolded.has(id) ? unfolded.delete(id) : unfolded.add(id);
    show();
  };
  show();
  return [text, toggle];
}

function article(m, previous, byId) {
  if (m.senderId === 'system') return element('div', 'system', m.text);
  const who = face(m.senderId);
  const more = previous && previous.senderId === m.senderId && m.timestamp - previous.timestamp < 300000 && !m.replyTo;
  const item = element('article', m.senderId + (more ? ' more' : '') + (m.pending ? ' pending' : ''));
  item.dataset.id = m.id;
  item.style.setProperty('--who', who.color);
  const body = element('div', 'body'), by = element('div', 'by', m.senderId === 'you' ? '' : nameOf(m));
  by.append(element('time', '', m.pending ? '傳送中…' : hour.format(m.timestamp)));
  const bubble = element('div', 'bubble');
  const target = m.replyTo && byId.get(m.replyTo);
  if (target) {
    const quote = element('span', 'quote');
    quote.style.setProperty('--who', face(target.senderId).color);
    quote.append(element('b', '', nameOf(target)), summary(target.text));
    bubble.append(quote);
  }
  const parts = split(m.text);
  if (parts.text) {
    bubble.append(...words(parts.text, m.id));
  }
  for (const file of parts.items) {
    if (file.picture !== null && !m.pending) { bubble.append(photo(m.id, file)); continue; }
    const row = element('div', 'item');
    row.append(icon(file.folder ? 'folder' : 'file'), element('span', '', file.name));
    bubble.append(row);
  }
  if (!m.pending) bubble.onclick = event => {
    if (!event.target.closest('a,button') && getSelection().isCollapsed) choose(m);
  };
  body.append(by, bubble);
  item.append(icon('avatar', who), body);
  return item;
}

// Kept between redraws, so pictures do not flash or load again whenever a message arrives.
const photos = new Map();
function photo(id, file) {
  const key = id + '/' + file.picture;
  if (photos.has(key)) return photos.get(key);
  const button = element('button', 'photo'), image = element('img');
  button.setAttribute('aria-label', '放大圖片 ' + file.name);
  image.alt = file.name;
  image.onload = () => { if (stuck) toBottom(); };
  image.onerror = () => {
    const row = element('div', 'item');
    row.append(icon('file'), element('span', '', file.name + '（無法顯示）'));
    button.replaceWith(row);
    photos.delete(key);
  };
  image.src = '/image/' + key;
  button.append(image);
  button.onclick = () => {
    if (sheet) return;
    $('#viewer img').src = image.src;
    $('#viewer img').alt = file.name;
    openSheet($('#viewer'));
  };
  photos.set(key, button);
  if (photos.size > 200) photos.delete(photos.keys().next().value);
  return button;
}

/* ---------- drawing the page ---------- */

const atBottom = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 70;
function toBottom(smooth) {
  stuck = true;
  missed = 0;
  jump.hidden = true;
  feed.scrollTo({top:feed.scrollHeight, behavior:smooth ? 'smooth' : 'instant'});
}

function renderFeed() {
  const messages = [...state.messages];
  if (pending?.room === room) messages.push(pending);
  const typing = state.people.filter(p => p.typing).map(p => p.id);
  const key = [room, messages.at(-1)?.id, messages.length, typing].join(':');
  if (shown === key) return;
  const first = !shown;
  shown = key;

  // Old messages drop off the top as new ones arrive, so hold on to whatever the reader is looking at.
  const top = feed.getBoundingClientRect().top;
  const anchor = !stuck && [...feed.querySelectorAll('article')].find(a => a.getBoundingClientRect().bottom > top);
  const offset = anchor && anchor.getBoundingClientRect().top;

  const byId = new Map(messages.map(m => [m.id, m]));
  const nodes = [];
  let previous, day;
  for (const m of messages) {
    const today = new Date(m.timestamp).toDateString();
    if (today !== day) {
      nodes.push(element('div', 'day', today === new Date().toDateString() ? '今天' : date.format(m.timestamp)));
      day = today;
      previous = null;
    }
    const node = article(m, previous, byId);
    if (!first && (m.pending || m.id > newest && m.senderId !== 'you')) node.classList.add('new');
    nodes.push(node);
    previous = m;
  }
  const latest = state.messages.at(-1)?.id || 0;
  if (!first && !stuck) missed += state.messages.filter(m => m.id > newest && m.senderId !== 'you').length;
  newest = Math.max(newest, latest);
  if (!messages.some(m => m.senderId !== 'system')) {
    const empty = element('div', 'empty'), words = element('div');
    words.append(element('b', '', '這裡還很安靜'), room === 'lobby' ? '點名一位夥伴，開始聊天吧。' :
      'AI 要先加入這個房間才會回覆。' + (state.canInvite ? '按左上角房間名稱，再按「邀請 AI」。' : '這間沒有專案資料夾，要在 AI 那邊請它加入。'));
    empty.append(icon('discussing'), words);
    nodes.push(empty);
  }
  for (const id of typing) {
    const item = element('article', 'writer'), body = element('div', 'body'), by = element('div', 'by', face(id).name);
    const dots = element('div', 'bubble typing');
    dots.setAttribute('aria-label', '正在輸入');
    dots.append(element('i'), element('i'), element('i'));
    item.style.setProperty('--who', face(id).color);
    body.append(by, dots);
    item.append(icon('avatar', face(id)), body);
    nodes.push(item);
  }
  feed.replaceChildren(...nodes);
  if (stuck) toBottom();
  else {
    const same = anchor && feed.querySelector(`article[data-id="${anchor.dataset.id}"]`);
    if (same) feed.scrollTop += same.getBoundingClientRect().top - offset;
    showJump();
  }
}

function showJump() {
  jump.hidden = stuck;
  $('#jump-text').textContent = missed ? missed + ' 則新訊息' : '最新訊息';
}

const crewButtons = new Map();
for (const id of ['all', 'gpt', 'claude', 'gemini', 'opencode']) {
  const button = element('button', id === 'all' ? '' : 'offline'), label = element('span', '', id === 'all' ? '@all' : face(id).name);
  button.type = 'button';
  button.hidden = id === 'opencode'; // appears once it has joined the office
  button.setAttribute('aria-label', '點名 @' + id);
  if (id !== 'all') {
    label.append(element('em', '', '…'));
    button.append(icon('avatar', face(id)));
  }
  button.append(label);
  button.onclick = () => mention(id);
  crewButtons.set(id, button);
  crew.append(button);
}
function renderCrew() {
  for (const person of state.people) {
    const button = crewButtons.get(person.id);
    if (!button) continue;
    const text = person.typing ? '輸入中…' : states[person.presence] || '離線';
    button.hidden = false;
    button.className = person.typing ? 'writing' : person.presence;
    button.querySelector('em').textContent = text;
    button.setAttribute('aria-label', `點名 @${person.id}，${text}`);
  }
}

function renderRooms() {
  const here = state.rooms.find(r => r.id === room);
  if (here) $('#room-name').textContent = here.name;
  draw($('#switch canvas'), room === 'lobby' ? 'office' : 'room');
  seen[room] = Math.max(seen[room] || 0, state.messages.at(-1)?.id || 0);
  // The first visit has nothing to compare with, so start counting from now.
  for (const r of state.rooms) seen[r.id] ??= r.lastMessageId || 0;
  store.set('office-seen', seen);
  const unread = r => r.id !== room && (r.lastMessageId || 0) > seen[r.id];
  $('#elsewhere').hidden = !state.rooms.some(unread);
  $('#add-room').hidden = !state.canAddRoom;
  if ($('#sessions').hidden && state.canSessions) { $('#sessions').hidden = false; loadSessions(); }
  $('#rename').hidden = !state.canRename;
  $('#invite').hidden = !state.canInvite;
  $('#room-tools').hidden = !state.canRename && !state.canInvite;
  const key = JSON.stringify([room, state.rooms.map(r => [r.id, r.name, unread(r)])]);
  if (rooms.dataset.key === key) return;
  rooms.dataset.key = key;
  rooms.replaceChildren(...state.rooms.map(r => {
    const button = element('button', r.id === room ? 'here' : '');
    button.append(icon(r.id === 'lobby' ? 'office' : 'room'), element('span', '', r.name));
    if (r.id === room) button.setAttribute('aria-current', 'true');
    if (unread(r)) {
      const dot = element('i', 'unread');
      dot.setAttribute('role', 'img');
      dot.setAttribute('aria-label', '有新訊息');
      button.append(dot);
    }
    button.onclick = () => { closeSheet(); if (r.id !== room) change(r.id); };
    return button;
  }));
}

function render() { renderRooms(); renderCrew(); renderFeed(); }

function skeleton() {
  const box = element('div', 'skeleton');
  box.append(element('i'), element('i'), element('i'), element('i'));
  feed.replaceChildren(box);
}

/* ---------- sheets ---------- */

const sessionSheet = $('#session-sheet'), talkSheet = $('#talk-sheet');

// Opening a sheet adds a history entry, so the phone's back gesture closes it instead of leaving the page.
function openSheet(node) {
  if (sheet) return;
  sheet = node;
  node.hidden = $('#shade').hidden = false;
  history.pushState({sheet:true}, '');
  node.querySelector('button')?.focus({preventScroll:true});
}
function hideSheet() {
  if (!sheet) return;
  sheet.hidden = $('#shade').hidden = true;
  sheet = null;
}
function swapSheet(node) {
  sheet.hidden = true;
  sheet = node;
  node.hidden = false;
}
function closeSheet() {
  if (!sheet) return false;
  // A conversation goes back to the list it was opened from.
  if (sheet === talkSheet) { history.back(); return true; }
  hideSheet();
  history.back();
  return true;
}
window.officeBack = closeSheet;
window.officeToast = text => toast(text);
window.addEventListener('popstate', () => sheet === talkSheet ? leaveTalk() : hideSheet());
window.addEventListener('keydown', event => { if (event.key === 'Escape') closeSheet(); });
$('#shade').onclick = closeSheet;
$('#viewer').onclick = event => { if (event.target.tagName !== 'IMG') closeSheet(); };
$('#switch').onclick = () => openSheet($('#room-sheet'));

/* ---------- a new room for a project folder ---------- */

const newName = $('#new-name'), makeRoom = $('#make-room'), makeError = $('#make-error');
let place = null, looking = 0;

async function look(where) {
  const turn = ++looking;
  makeRoom.disabled = true;
  makeError.textContent = '';
  try {
    const res = await fetch('/folders?in=' + encodeURIComponent(where), {signal:AbortSignal.timeout(8000)});
    if (turn !== looking) return;
    // The desktop folder may live elsewhere, so fall back to the home folder.
    if (res.status === 400 && where) return look('');
    if (!res.ok) throw Error();
    const found = await res.json();
    if (turn === looking) showPlace(found);
  } catch {
    if (turn === looking) makeError.textContent = '讀不到資料夾，請稍後再試。';
  }
}
function showPlace(found) {
  place = found;
  const parts = found.in ? found.in.split('/') : [];
  $('#place').textContent = ['電腦', ...parts.map(p => p === 'Desktop' ? '桌面' : p)].join(' › ');
  const row = (text, glyph, where, className = '') => {
    const button = element('button', className);
    button.append(icon(glyph), element('span', '', text));
    button.onclick = () => look(where);
    return button;
  };
  const rows = found.folders.map(name => row(name, 'folder', [...parts, name].join('/')));
  if (!rows.length) rows.push(element('p', '', '裡面沒有其他資料夾'));
  if (parts.length) rows.unshift(row('回上一層', 'reply', parts.slice(0, -1).join('/'), 'up'));
  $('#folders').replaceChildren(...rows);
  $('#folders').scrollTop = 0;
  newName.value = found.in === 'Desktop' ? '桌面' : (parts.at(-1) || '').slice(0, 40);
  showMake();
}
function showMake() {
  newName.disabled = !place?.in || !!place.room;
  $('#tools').classList.toggle('off', newName.disabled);
  makeRoom.disabled = !place?.in || !place.room && !newName.value.trim();
  makeRoom.textContent = !place?.in ? '先點選一個資料夾' : place.room ? '前往這個資料夾的聊天室' : '用這個資料夾開聊天室';
}
const chosen = new Set(store.get('office-tools', ['claude', 'gpt', 'gemini']));
/** Fills a box with one on/off button per AI, kept in the given set. */
function toolButtons(box, set, onchange) {
  box.replaceChildren(...['claude', 'gpt', 'gemini', 'opencode'].map(id => {
    const button = element('button', '', face(id).name);
    button.type = 'button';
    button.setAttribute('aria-pressed', set.has(id));
    button.onclick = () => {
      set.has(id) ? set.delete(id) : set.add(id);
      button.setAttribute('aria-pressed', set.has(id));
      onchange();
    };
    return button;
  }));
}
toolButtons($('#tools'), chosen, () => store.set('office-tools', [...chosen]));
newName.oninput = () => { makeError.textContent = ''; showMake(); };
$('#add-room').onclick = () => {
  swapSheet($('#folder-sheet'));
  place = null;
  newName.value = $('#place').textContent = '';
  $('#folders').replaceChildren();
  showMake();
  look('Desktop');
};
makeRoom.onclick = async () => {
  const known = place.room;
  let id = known;
  makeRoom.disabled = true;
  makeError.textContent = '';
  if (!id) {
    try {
      const res = await fetch('/folders', {
        method:'POST', headers:{'Content-Type':'application/json', 'X-Office':'mobile'},
        body:JSON.stringify({in:place.in, name:newName.value.trim(), tools:[...chosen]}), signal:AbortSignal.timeout(10000)
      });
      if (res.status === 409) throw Error('已經有同名的聊天室，請換個名稱。');
      if (!res.ok) throw Error();
      id = (await res.json()).id;
    } catch (error) {
      makeError.textContent = /名稱/.test(error.message) ? error.message : '無法確認是否建立，請先看看聊天室清單。';
      return showMake();
    }
  }
  closeSheet();
  if (id !== room) change(id);
  if (!known) toast(chosen.size ? '聊天室已建立，電腦正在開 session' : '聊天室已建立');
};

/* ---------- the room you are in ---------- */

const post = (route, body) => fetch(route, {
  method:'POST', headers:{'Content-Type':'application/json', 'X-Office':'mobile'},
  body:JSON.stringify(body), signal:AbortSignal.timeout(10000)
});

const title = $('#room-title'), saveName = $('#rename-sheet .go'), nameError = $('#rename-sheet .error');
let target = null; // the room the open sheet is about
title.oninput = () => { nameError.textContent = ''; saveName.disabled = !title.value.trim(); };
$('#rename').onclick = () => {
  target = room;
  title.value = $('#room-name').textContent;
  title.oninput();
  swapSheet($('#rename-sheet'));
  title.focus();
  title.select();
};
$('#rename-sheet form').onsubmit = async event => {
  event.preventDefault();
  if (saveName.disabled) return;
  const id = target;
  saveName.disabled = true;
  nameError.textContent = '';
  try {
    const res = await post('/rooms/' + id + '/name', {name:title.value.trim()});
    if (!res.ok) {
      nameError.textContent = res.status === 409 ? '已經有同名的聊天室，請換個名稱。' : '沒有改成，請稍後再試。';
      saveName.disabled = false;
      return;
    }
    if (sheet === $('#rename-sheet')) closeSheet();
    toast('名稱已更改');
    refresh();
  } catch {
    nameError.textContent = '無法確認是否改好，請先看看聊天室清單。';
    saveName.disabled = false;
  }
};

const invited = new Set(), sendInvite = $('#invite-sheet .go'), inviteError = $('#invite-sheet .error');
$('#invite').onclick = () => {
  target = room;
  invited.clear();
  inviteError.textContent = '';
  sendInvite.disabled = true;
  toolButtons($('#invite-sheet .tools'), invited, () => { sendInvite.disabled = !invited.size; });
  swapSheet($('#invite-sheet'));
};
sendInvite.onclick = async () => {
  sendInvite.disabled = true;
  inviteError.textContent = '';
  try {
    if (!(await post('/rooms/' + target + '/sessions', {tools:[...invited]})).ok) throw Error();
    if (sheet === $('#invite-sheet')) closeSheet();
    toast('電腦正在開 session，結果會顯示在聊天室');
  } catch {
    // Not enabled again: a second press could open the same sessions twice.
    inviteError.textContent = '無法確認是否送出，請先看看聊天室裡的訊息，再決定要不要重來。';
  }
};

function choose(m) {
  picked = m;
  $('#picked').textContent = nameOf(m) + '：' + summary(m.text);
  $('#do-reply').hidden = !state.canReply;
  openSheet($('#message-sheet'));
}
$('#do-reply').onclick = () => {
  closeSheet();
  setReply(picked);
  if (!['you', 'system'].includes(picked.senderId) && !new RegExp('@' + picked.senderId + '\\b', 'i').test(input.value)) mention(picked.senderId, 0);
  input.focus();
};
$('#do-copy').onclick = async () => {
  closeSheet();
  toast(await copy(picked.text) ? '已複製' : '無法複製，請長按文字選取');
};
// The private address is plain http, where browsers withhold the clipboard API.
async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  const box = element('textarea');
  box.value = text;
  box.readOnly = true;
  box.style.cssText = 'position:fixed;opacity:0';
  document.body.append(box);
  box.select();
  const done = document.execCommand('copy');
  box.remove();
  return done;
}
let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  $('#toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('on'), 1800);
}

/* ---------- every AI conversation on the computer ---------- */

const apps = {antigravity:['Antigravity', 'gemini'], claude:['Claude', 'claude'], codex:['Codex', 'gpt'], opencode:['opencode', 'opencode']};
const appName = s => apps[s.tool][0] + (s.where === 'terminal' ? '（終端機）' : '');
const sessionList = $('#session-list'), sessionError = sessionSheet.querySelector('.error');
const talk = $('#talk'), talkError = talkSheet.querySelector('.error'), openTalk = talkSheet.querySelector('.go');
let sessions = null, onlyTool = '', sessionTimer, loadingSessions = false;
let talking = null, talkVersion = '', talkStuck = true; // the conversation on screen

function ago(time) {
  const minutes = Math.floor((Date.now() - time) / 60000);
  return minutes < 1 ? '剛剛' : minutes < 60 ? minutes + ' 分鐘前' : Math.floor(minutes / 60) + ' 小時前';
}
const statusOf = s => s.status === 'running' ? '執行中' : s.status === 'waiting' ? '等你回覆' : ago(s.updated);

$('#session-tools').append(...[['', '全部'], ...Object.entries(apps).map(([id, [name]]) => [id, name])].map(([id, name]) => {
  const button = element('button', '', name);
  button.setAttribute('aria-pressed', id === onlyTool);
  button.onclick = () => {
    onlyTool = id;
    for (const other of button.parentNode.children) other.setAttribute('aria-pressed', other === button);
    renderSessions();
    sessionList.scrollTop = 0;
  };
  return button;
}));

function renderSessions() {
  if (!sessions) return;
  const running = sessions.filter(s => s.status !== 'idle').length;
  $('#sessions b').textContent = running || '';
  $('#sessions').setAttribute('aria-label', '所有 Session' + (running ? `，${running} 個執行中` : ''));
  const wanted = sessions.filter(s => !onlyTool || s.tool === onlyTool);
  // Redraw only when something visible changed, so a refresh does not swallow a tap.
  const key = JSON.stringify([onlyTool, wanted.map(s => [s.tool, s.id, s.title, s.folder, s.where, statusOf(s), s.status])]);
  if (sessionList.dataset.key === key) return;
  sessionList.dataset.key = key;
  const nodes = [];
  for (const [name, group] of [['執行中', wanted.filter(s => s.status !== 'idle')], ['最近 24 小時', wanted.filter(s => s.status === 'idle')]]) {
    if (!group.length) continue;
    nodes.push(element('div', 'day', name + ' ' + group.length), ...group.map(sessionRow));
  }
  if (!nodes.length) nodes.push(element('p', 'none', '最近 24 小時沒有對話'));
  const top = sessionList.scrollTop;
  sessionList.replaceChildren(...nodes);
  sessionList.scrollTop = top;
}
function sessionRow(s) {
  const button = element('button', 'session ' + s.status), text = element('span'), about = element('small');
  const who = face(apps[s.tool][1]);
  const app = element('b', '', appName(s));
  app.style.color = who.color;
  about.append(app, element('span', '', s.folder), element('em', '', statusOf(s)));
  text.append(element('strong', '', s.title), about);
  button.append(icon('avatar', who), text);
  button.onclick = () => showTalk(s);
  return button;
}

async function loadSessions() {
  clearTimeout(sessionTimer);
  if (loadingSessions || $('#sessions').hidden) return;
  loadingSessions = true;
  try {
    const res = await fetch('/sessions', {signal:AbortSignal.timeout(20000)});
    if (!res.ok) throw Error();
    const found = await res.json();
    sessions = found.sessions;
    sessionError.textContent = found.errors.length ? '讀不到 ' + found.errors.join('、') + ' 的對話' : '';
    renderSessions();
    if (talking) {
      talking = sessions.find(s => s.tool === talking.tool && s.id === talking.id) || talking;
      talkHeader();
    }
  } catch {
    sessionError.textContent = '讀不到 Session，請稍後再試。';
    if (!sessions) sessionList.replaceChildren();
  }
  if (talking) await loadTalk();
  loadingSessions = false;
  clearTimeout(sessionTimer);
  // The number on the button may lag a little; an open list should feel live.
  if (!document.hidden) sessionTimer = setTimeout(loadSessions, sheet === sessionSheet || sheet === talkSheet ? 3000 : 20000);
}
$('#sessions').onclick = () => {
  if (!sessions) sessionList.replaceChildren(element('p', 'none', '讀取中…'));
  openSheet(sessionSheet);
  renderSessions();
  loadSessions();
};
sessionSheet.querySelector('.close').onclick = talkSheet.querySelector('.close').onclick = closeSheet;

function talkHeader() {
  talkSheet.querySelector('.bar strong').textContent = talking.title;
  talkSheet.querySelector('.bar span').textContent = [appName(talking), talking.folder, statusOf(talking)].filter(Boolean).join(' · ');
}
function showTalk(s) {
  talking = s;
  talkVersion = '';
  talkStuck = true;
  talkError.textContent = '';
  openTalk.disabled = false;
  talkHeader();
  talk.replaceChildren(element('p', 'none', '讀取中…'));
  swapSheet(talkSheet);
  // Its own history entry, so going back lands on the list.
  history.pushState({sheet:true}, '');
  loadTalk();
}
function leaveTalk() {
  talking = null;
  swapSheet(sessionSheet);
  renderSessions();
}
async function loadTalk() {
  const target = talking;
  const same = () => talking?.tool === target.tool && talking.id === target.id;
  try {
    const res = await fetch(`/sessions/${target.tool}/${target.id}?have=${talkVersion}`, {signal:AbortSignal.timeout(20000)});
    if (!res.ok) throw Error();
    const found = res.status === 204 ? null : await res.json();
    if (!same()) return; // another one was opened meanwhile
    if (talkError.dataset.reading) talkError.textContent = talkError.dataset.reading = '';
    if (!found || found.version === talkVersion) return;
    talkVersion = found.version;
    renderTalk(found.messages, target);
  } catch {
    if (!same()) return;
    talkError.textContent = '讀不到這個對話的內容。';
    talkError.dataset.reading = '1';
    if (!talkVersion) talk.replaceChildren();
  }
}
function renderTalk(messages, s) {
  // Hold on to the line being read while older ones drop off the top.
  const top = talk.getBoundingClientRect().top;
  const anchor = !talkStuck && [...talk.querySelectorAll('[data-id]')].find(a => a.getBoundingClientRect().bottom > top);
  const offset = anchor && anchor.getBoundingClientRect().top;
  const nodes = [], who = face(apps[s.tool][1]);
  let day;
  messages.forEach((m, i) => {
    const today = m.time && new Date(m.time).toDateString();
    if (today && today !== day) {
      nodes.push(element('div', 'day', today === new Date().toDateString() ? '今天' : date.format(m.time)));
      day = today;
    }
    const id = [s.id, m.role, m.time || i].join(':');
    let node;
    if (m.role === 'tool') node = element('div', 'used', '使用工具：' + m.text);
    else {
      const mine = m.role === 'user', body = element('div', 'body'), by = element('div', 'by', mine ? '' : apps[s.tool][0]);
      const bubble = element('div', 'bubble');
      node = element('article', mine ? 'you' : '');
      node.style.setProperty('--who', who.color);
      if (m.time) by.append(element('time', '', hour.format(m.time)));
      bubble.append(...words(m.text, id));
      body.append(by, bubble);
      node.append(icon('avatar', who), body);
    }
    node.dataset.id = id;
    nodes.push(node);
  });
  if (!nodes.length) nodes.push(element('p', 'none', '這個對話沒有可以讀取的紀錄，請在電腦上開啟。'));
  talk.replaceChildren(...nodes);
  const same = anchor && [...talk.querySelectorAll('[data-id]')].find(a => a.dataset.id === anchor.dataset.id);
  if (talkStuck) talk.scrollTop = talk.scrollHeight;
  else if (same) talk.scrollTop += same.getBoundingClientRect().top - offset;
}
talk.addEventListener('scroll', () => { talkStuck = talk.scrollHeight - talk.scrollTop - talk.clientHeight < 70; }, {passive:true});
openTalk.onclick = async () => {
  const target = talking;
  openTalk.disabled = true;
  openTalk.textContent = '開啟中…';
  talkError.textContent = talkError.dataset.reading = '';
  let problem = '';
  try {
    const res = await fetch(`/sessions/${target.tool}/${target.id}/open`, {
      method:'POST', headers:{'Content-Type':'application/json', 'X-Office':'mobile'}, body:'{}', signal:AbortSignal.timeout(105000)
    });
    if (res.status === 409) problem = (await res.json()).error;
    else if (!res.ok) throw Error();
  } catch { problem ||= '無法確認有沒有開成，請看一下電腦。'; }
  openTalk.disabled = false;
  openTalk.textContent = '在電腦上開啟';
  if (!problem) toast('已在電腦上開啟');
  else if (talking?.id === target.id) talkError.textContent = problem;
  else toast(problem);
};

/* ---------- composer ---------- */

// Pictures waiting to be sent: {room, url, id}. The id arrives when the upload is done.
let pictures = [];
const here = () => pictures.filter(p => p.room === room);
function renderPictures() {
  $('#pictures').hidden = !here().length;
  $('#pictures').replaceChildren(...here().map(p => {
    const box = element('div', p.id ? '' : 'loading'), image = element('img'), remove = element('button');
    image.src = p.url;
    image.alt = '要傳送的圖片';
    remove.type = 'button';
    remove.setAttribute('aria-label', '移除圖片');
    remove.append(icon('close'));
    remove.onclick = () => drop([p]);
    box.append(image, remove);
    return box;
  }));
  update();
}
function drop(gone) {
  for (const p of gone) URL.revokeObjectURL(p.url);
  pictures = pictures.filter(p => !gone.includes(p));
  renderPictures();
}
// Phone photos are huge and sometimes in formats the AIs cannot read, so send a reasonable JPEG.
async function shrink(file) {
  const image = new Image(), url = URL.createObjectURL(file);
  try {
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = element('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#fff';
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((done, fail) => canvas.toBlob(b => b ? done(b) : fail(Error()), 'image/jpeg', .9));
  } finally { URL.revokeObjectURL(url); }
}
async function addPictures(files) {
  const list = [...files].filter(f => f.type.startsWith('image/'));
  const space = 6 - here().length;
  if (list.length > space) toast('一次最多 6 張圖片');
  for (const file of list.slice(0, space)) {
    const p = {room, url:''};
    try {
      const small = await shrink(file);
      p.url = URL.createObjectURL(small);
      pictures.push(p);
      renderPictures();
      const res = await fetch('/image', {method:'POST', headers:{'Content-Type':'image/jpeg', 'X-Office':'mobile'}, body:small, signal:AbortSignal.timeout(60000)});
      if (!res.ok) throw Error();
      p.id = (await res.json()).id;
      renderPictures();
    } catch {
      drop([p]);
      toast('圖片沒有加入，請再試一次');
    }
  }
}
$('#attach').onclick = () => $('#files').click();
$('#files').onchange = event => { addPictures(event.target.files); event.target.value = ''; };
input.onpaste = event => {
  if (event.clipboardData.files.length) { event.preventDefault(); addPictures(event.clipboardData.files); }
};

function update() {
  send.disabled = !live || sending || here().some(p => !p.id) || !input.value.trim() && !here().length;
  draw(send.firstElementChild, 'send', {tint:send.disabled ? '#a5adc6' : '#1b1b2a'});
  input.style.height = 'auto';
  input.style.height = input.scrollHeight + 4 + 'px';
}
function setReply(m) {
  reply = m;
  quoting.hidden = !m;
  if (!m) return;
  quoting.style.setProperty('--who', face(m.senderId).color);
  quoting.querySelector('b').textContent = '回覆 ' + nameOf(m);
  quoting.querySelector('span').textContent = summary(m.text);
}
quoting.querySelector('button').onclick = () => setReply(null);

function mention(id, at = input.selectionStart) {
  const before = input.value.slice(0, at), space = before && !/\s$/.test(before) ? ' ' : '';
  input.setRangeText(space + '@' + id + ' ', at, Math.max(at, at ? input.selectionEnd : 0), 'end');
  input.focus();
  changed();
}
function changed() {
  drafts[room] = input.value;
  store.set('office-drafts', drafts);
  update();
}
input.oninput = changed;

$('footer form').onsubmit = async event => {
  event.preventDefault();
  if (send.disabled) return;
  const from = room, text = input.value, answering = reply, photosSent = here();
  sending = true;
  hint.textContent = '';
  pending = {id:'pending', room:from, pending:true, senderId:'you', text:[text, ...photosSent.map(() => '[檔案] 圖片')].join('\n').trim(), timestamp:Date.now(), replyTo:answering?.id};
  input.value = '';
  setReply(null);
  changed();
  stuck = true;
  if (state) renderFeed();
  let sent = false;
  try {
    const r = await fetch('/chat/' + from, {
      method:'POST', headers:{'Content-Type':'application/json', 'X-Office':'mobile'},
      body:JSON.stringify({message:text, ...(answering && {replyTo:answering.id}), ...(photosSent.length && {images:photosSent.map(p => p.id)})}), signal:AbortSignal.timeout(10000)
    });
    sent = r.ok;
  } catch { /* handled below */ }
  sending = false;
  if (sent) { drop(photosSent); await refresh(); }
  pending = null;
  if (!sent) {
    // Put the words back in the room they were written for, ahead of anything typed since.
    drafts[from] = [text, drafts[from]].filter(Boolean).join('\n');
    store.set('office-drafts', drafts);
    if (room === from) {
      input.value = drafts[from];
      if (answering) setReply(answering);
      hint.textContent = '無法確認是否送達，請先看看訊息有沒有出現，再決定要不要重送。';
    } else toast('剛才的訊息可能沒有送達，已存回草稿');
    refresh();
  }
  shown &&= 'stale';
  if (state) renderFeed();
  update();
};

/* ---------- talking to the office ---------- */

function change(id) {
  room = id;
  localStorage.setItem('office-room', id);
  input.value = drafts[id] || '';
  live = false;
  shown = hint.textContent = '';
  newest = missed = 0;
  stuck = true;
  const known = state?.rooms.find(r => r.id === id);
  if (known) $('#room-name').textContent = known.name;
  state = null;
  jump.hidden = true;
  setReply(null);
  skeleton();
  renderPictures();
  refresh();
}

async function refresh() {
  clearTimeout(timer);
  controller?.abort();
  const own = controller = new AbortController();
  const timeout = setTimeout(() => own.abort(), 8000);
  try {
    const res = await fetch('/chat/' + encodeURIComponent(room), {signal:own.signal});
    if (controller !== own) return;
    if (res.status === 400 && room !== 'lobby') return change('lobby');
    if (!res.ok) throw Error();
    const next = await res.json();
    if (controller !== own) return;
    state = next;
    if (!sending && pending && next.messages.at(-1)?.senderId) pending = null;
    render();
    live = true;
  } catch {
    if (controller === own) live = false;
  } finally {
    clearTimeout(timeout);
    if (controller === own) {
      network.textContent = live ? '已連線' : '重新連線中';
      network.classList.toggle('live', live);
      update();
      if (!document.hidden) timer = setTimeout(refresh, live ? 2200 : 4500);
    }
  }
}

let feedHeight = 0;
feed.addEventListener('scroll', () => {
  // A picture that just loaded made the page longer; that is not the reader scrolling away.
  const grew = feed.scrollHeight !== feedHeight;
  feedHeight = feed.scrollHeight;
  if (grew && stuck) return toBottom();
  stuck = atBottom();
  if (stuck) missed = 0;
  showJump();
}, {passive:true});
jump.onclick = () => toBottom(true);
// Keep the newest message in view when the keyboard opens or the composer grows.
new ResizeObserver(() => { if (stuck) feed.scrollTop = feed.scrollHeight; }).observe(feed);
new ResizeObserver(() => document.body.style.setProperty('--foot', $('footer').offsetHeight + 'px')).observe($('footer'));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearTimeout(timer); clearTimeout(sessionTimer); }
  else { refresh(); loadSessions(); }
});
window.addEventListener('online', refresh);

for (const canvas of document.querySelectorAll('[data-glyph]'))
  draw(canvas, canvas.dataset.glyph, {tint:canvas.closest('#jump') ? '#1b1b2a' : '#a5adc6'});
input.value = drafts[room] || '';
skeleton();
update();
refresh();
