import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {createSessionList, readPrograms} from '../src/session-list.mjs';
import {agyJob, claudeJob, cleanEnv, codexJob, runHidden} from '../src/session-send.mjs';

const NOW = Date.parse('2026-12-29T12:00:00Z'), MIN = 60000;
const jsonl = lines => lines.map(l => JSON.stringify(l)).join('\n') + '\n';

function fakeHome(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hub ')));
  t.after(() => fs.rmSync(home, {recursive:true, force:true, maxRetries:5}));
  const put = (file, text, at = NOW - MIN) => {
    const full = path.join(home, file);
    fs.mkdirSync(path.dirname(full), {recursive:true});
    fs.writeFileSync(full, typeof text === 'string' ? text : JSON.stringify(text));
    fs.utimesSync(full, at / 1000, at / 1000);
    return full;
  };
  const db = (file, sql) => {
    fs.mkdirSync(path.dirname(path.join(home, file)), {recursive:true});
    const d = new DatabaseSync(path.join(home, file)); d.exec(sql); d.close();
  };

  // Claude: one busy in the app, one in a terminal, one behind opencode, one left by a crash, one asleep, one archived.
  const live = (pid, id, extra) => put(`.claude/sessions/${pid}.json`, {pid, sessionId:id, cwd:'C:\\p', updatedAt:NOW - MIN, ...extra});
  live(1, 'c-app', {entrypoint:'claude-desktop', hostSessionId:'local_app', status:'busy', name:'x'});
  live(2, 'c-term', {entrypoint:'cli', status:'idle', name:'終端'});
  live(3, 'c-hidden', {entrypoint:'opencode', status:'busy', name:'hidden'});
  live(4, 'c-crashed', {entrypoint:'cli', status:'busy', name:'crashed'});
  const store = s => put(`AppData/Local/Claude-Data/x/claude-code-sessions/a/b/${s.sessionId}.json`, {cwd:'C:\\p', lastActivityAt:NOW - 5 * MIN, ...s});
  store({sessionId:'local_app', cliSessionId:'c-app', title:'桌面'});
  store({sessionId:'local_sleep', cliSessionId:'c-sleep', title:'休眠'});
  store({sessionId:'local_gone', cliSessionId:'c-gone', title:'封存', isArchived:true});
  const log = (id, entrypoint) => put(`.claude/projects/p/${id}.jsonl`, jsonl([
    {type:'user', entrypoint, cwd:'C:\\p', message:{content:'<system-reminder>x</system-reminder>問題'}, timestamp:'2026-12-29T11:00:00Z'},
    {type:'assistant', message:{content:[{type:'tool_use', name:'Bash'}, {type:'tool_use', name:'Bash'}]}, timestamp:'2026-12-29T11:01:00Z'},
    {type:'user', message:{content:[{type:'tool_result', content:'secret output'}]}},
    {type:'assistant', message:{content:[{type:'text', text:'答案'}]}, timestamp:'2026-12-29T11:02:00Z'}]));
  log('c-old', 'cli'); log('c-script', 'sdk-cli'); log('c-gone', 'claude-desktop');

  // Codex: a long open turn whose start is far back, a finished one, a silent one and a helper.
  const mark = type => ({type:'event_msg', payload:{type}});
  const filler = Array.from({length:30}, () => ({type:'response_item', payload:{type:'function_call_output', output:'x'.repeat(100000)}}));
  const rollout = {
    open: put('r/open.jsonl', jsonl([mark('task_complete'), mark('task_started'), ...filler])),
    done: put('r/done.jsonl', jsonl([mark('task_started'), {type:'response_item', payload:{type:'message', role:'user', content:[{text:'<environment_context>e</environment_context>'}, {text:'嗨'}]}}, mark('task_complete')])),
    silent: put('r/silent.jsonl', jsonl([mark('task_started')]), NOW - 40 * MIN),
  };
  db('.codex/state_5.sqlite', `create table threads (id, name, title, cwd, source, rollout_path, updated_at_ms, archived);` +
    ['open', 'done', 'silent'].map(id => `insert into threads values ('${id}', '${id}', '', '\\\\?\\C:\\p', 'vscode', '\\\\?\\${rollout[id]}', ${NOW - 40 * MIN}, 0);`).join('') +
    `insert into threads values ('helper', 'Guardian', '', '', '{"subagent":{}}', '', ${NOW}, 0);`);

  db('.local/share/opencode/opencode.db', `create table session_v2 (id, parent_id, title, slug, directory, time_updated, time_busy, time_idle, time_compacting, time_archived);
    insert into session_v2 values ('ses_parent', null, '主', '', 'C:/p', ${NOW}, 1, 2, null, null), ('ses_child', 'ses_parent', '子', '', 'C:/p', ${NOW}, 5, 2, null, null), ('ses_idle', null, '閒', '', 'C:/p', ${NOW}, 1, 2, null, null);`);
  db('.gemini/antigravity/conversation_summaries.db', `create table conversation_summaries (conversation_id, title, preview, status, not_fully_idle, last_modified_time, workspace_uris, killed, parent_conversation_id);
    insert into conversation_summaries values ('ag-1', '重力', '', 'CASCADE_RUN_STATUS_RUNNING', 0, '2026-12-29 11:50:00.1234567+00:00', '["file:///c%3A/Users/x/my%20app"]', 0, ''),
    ('ag-2', '', '預覽', 'CASCADE_RUN_STATUS_IDLE', 0, '2026-12-01 00:00:00+00:00', '[]', 0, '');`);
  return home;
}

const PROGRAMS = new Map([[1, 'claude.exe'], [2, 'claude.exe'], [3, 'claude.exe'], [4, 'notepad.exe'], [5, 'codex.exe'], [6, 'opencode-cli.exe'], [7, 'antigravity.exe']]);
const make = (home, extra) => createSessionList({dataDir:home, home, now:() => NOW, programs:async () => ({names:PROGRAMS, shells:new Set()}), exists:pid => PROGRAMS.has(pid), ...extra});

test('lists only real conversations, with the right state', async t => {
  const home = fakeHome(t), {sessions, errors} = await make(home).list(24);
  assert.deepEqual(errors, []);
  const states = Object.fromEntries(sessions.map(s => [s.id, s.status]));
  assert.deepEqual(states, {'c-app':'running', 'c-term':'idle', 'c-sleep':'idle', 'c-old':'idle', open:'running', done:'idle', silent:'idle',
    ses_parent:'running', ses_idle:'idle', 'ag-1':'running'});
  const get = id => sessions.find(s => s.id === id);
  assert.equal(get('c-app').title, '桌面');
  assert.equal(get('c-old').title, '問題');
  assert.equal(get('open').cwd, 'C:\\p');
  assert.equal(get('ag-1').cwd, 'C:\\Users\\x\\my app');
  const firstIdle = sessions.findIndex(s => s.status === 'idle');
  assert.ok(sessions.slice(firstIdle).every(s => s.status === 'idle'));
  const closed = await make(home, {programs:async () => ({names:new Map(), shells:new Set()}), exists:() => false}).list(24);
  assert.ok(closed.sessions.every(s => s.status === 'idle'));
});

test('a Claude conversation that left a command running is on standby, and still takes no text', async t => {
  const home = fakeHome(t);
  const live = (pid, extra) => fs.writeFileSync(path.join(home, `.claude/sessions/${pid}.json`),
    JSON.stringify({pid, sessionId:'c-' + pid, cwd:'C:\\p', entrypoint:'claude-desktop', hostSessionId:'local_' + pid, status:'idle', name:'n', updatedAt:NOW - 72 * 60 * MIN, ...extra}));
  live(11); live(12, {status:'busy'}); live(13); live(14, {entrypoint:'opencode'}); live(15, {statusUpdatedAt:NOW + 1}); live(16); live(17, {entrypoint:'cli'});
  const names = new Map([...PROGRAMS, ...[11, 12, 13, 14, 15, 17].map(pid => [pid, 'claude.exe'])]); // 16 has ended
  const {sessions} = await make(home, {exists:pid => names.has(pid), programs:async () => ({names, shells:new Set([1, 2, 11, 12, 14, 15, 16, 17])})}).list(24);
  const state = id => sessions.find(s => s.id === id)?.status;
  assert.deepEqual(['c-11', 'c-12', 'c-13', 'c-14', 'c-15', 'c-16', 'c-17', 'c-app', 'c-term'].map(state),
    ['standby', 'running', 'idle', undefined, 'idle', undefined, 'standby', 'running', 'standby']);
  assert.match(sessions.find(s => s.id === 'c-11').send.blocked, /桌面版/);
  for (const id of ['c-17', 'c-term']) assert.match(sessions.find(s => s.id === id).send.blocked, /終端機/);
  const order = sessions.map(s => (s.status === 'idle' ? 2 : s.status === 'standby' ? 1 : 0));
  assert.deepEqual(order, order.toSorted());
});

test('Codex and Antigravity conversations that only wait are on standby', async t => {
  const home = fakeHome(t), at = min => new Date(NOW - min * MIN).toISOString();
  const call = (min, name, args) => ({timestamp:at(min), type:'response_item', payload:{type:'function_call', name, arguments:JSON.stringify(args)}});
  const add = (id, silent, ...items) => {
    const file = path.join(home, 'r', id + '.jsonl');
    fs.writeFileSync(file, jsonl([{type:'event_msg', payload:{type:'task_started'}}, ...items, {type:'event_msg', payload:{type:'token_count'}}]));
    fs.utimesSync(file, (NOW - silent * MIN) / 1000, (NOW - silent * MIN) / 1000);
    const d = new DatabaseSync(path.join(home, '.codex/state_5.sqlite'));
    d.prepare("insert into threads values (?, ?, '', 'C:\\p', 'vscode', ?, ?, 0)").run(id, id, file, NOW - silent * MIN);
    d.close();
  };
  const hour = {cell_id:'6', yield_time_ms:3600000};
  add('w-long', 40, call(40, 'wait', hour));
  add('w-dead', 70, call(70, 'wait', hour));
  add('w-chat', 2, call(2, 'mcp__ai-pixel-office__wait_for_messages', {timeout_seconds:120}));
  add('w-short', 0, call(0.5, 'wait', {yield_time_ms:1000}));
  add('w-back', 0, call(5, 'wait', hour), {timestamp:at(0), type:'response_item', payload:{type:'function_call_output', output:'x'}});
  add('w-work', 5, call(5, 'exec', {cmd:'build'}));
  add('w-done', 5, call(5, 'wait', hour), {type:'event_msg', payload:{type:'task_complete'}});

  const d = new DatabaseSync(path.join(home, '.gemini/antigravity/conversation_summaries.db'));
  const put = (id, status, busy, last) => {
    d.prepare("insert into conversation_summaries values (?, ?, '', ?, ?, '2026-12-29 11:50:00+00:00', '[]', 0, '')").run(id, id, status, busy);
    const logs = path.join(home, '.gemini/antigravity/brain', id, '.system_generated/logs');
    fs.mkdirSync(logs, {recursive:true});
    fs.writeFileSync(path.join(logs, 'transcript.jsonl'), jsonl([{type:'USER_INPUT', content:'x'}, ...last]));
  };
  const listen = {type:'PLANNER_RESPONSE', tool_calls:[{name:'call_mcp_tool', args:{ToolName:'"wait_for_messages"'}}]};
  put('g-chat', 'CASCADE_RUN_STATUS_RUNNING', 1, [listen]);
  put('g-woke', 'CASCADE_RUN_STATUS_RUNNING', 1, [listen, {type:'GENERIC', content:'x'}]);
  put('g-task', 'CASCADE_RUN_STATUS_IDLE', 1, []);
  put('g-done', 'CASCADE_RUN_STATUS_IDLE', 0, []);
  d.close();

  const {sessions, errors} = await make(home).list(24), state = Object.fromEntries(sessions.map(s => [s.id, s.status]));
  assert.deepEqual(errors, []);
  assert.deepEqual(['w-long', 'w-dead', 'w-chat', 'w-short', 'w-back', 'w-work', 'w-done'].map(id => state[id]),
    ['standby', 'idle', 'standby', 'running', 'running', 'running', 'idle']);
  assert.deepEqual(['g-chat', 'g-woke', 'g-task', 'g-done'].map(id => state[id]), ['standby', 'running', 'standby', 'idle']);
  // Codex queues what is sent meanwhile; pictures have to wait.
  const rule = sessions.find(s => s.id === 'w-long').send;
  assert.deepEqual([rule.blocked, rule.images], [undefined, undefined]);
  assert.match(rule.hint, /排隊/);
  const closed = await make(home, {programs:async () => ({names:new Map(), shells:new Set()}), exists:() => false}).list(24);
  assert.ok(closed.sessions.every(s => s.status === 'idle'));
});

test('an opencode conversation that waits for the chat room is on standby', async t => {
  const home = fakeHome(t), d = new DatabaseSync(path.join(home, '.local/share/opencode/opencode.db'));
  d.exec(`create table session_message (id, session_id, type, seq, time_created, data); create table session_part (message_id, session_id, ordinal, type, time_created, data);`);
  const add = (id, call, ago = 120000, child = false) => {
    d.prepare("insert into session_v2 values (?, null, ?, '', 'C:/p', ?, 5, null, null, null)").run(id, id, NOW);
    if (child) d.prepare("insert into session_v2 values (?, ?, '子', '', 'C:/p', ?, 5, null, null, null)").run(id + '_c', id, NOW);
    for (const [seq, data] of [[1, {name:'read', state:{status:'completed'}}], [2, call]]) {
      d.prepare("insert into session_message values (?, ?, 'assistant', ?, 1, '{}')").run(id + seq, id, seq);
      d.prepare("insert into session_part values (?, ?, 0, 'tool', ?, ?)").run(id + seq, id, NOW - ago, JSON.stringify(data));
    }
  };
  const script = status => ({name:'execute', state:{status, input:{code:'await o.wait_for_messages({room:"room-4"})'}}});
  add('ses_wait', script('running'));
  add('ses_tool', {name:'ai-pixel-office_wait_for_messages', state:{status:'running', input:{}}});
  add('ses_new', script('running'), 5000);
  add('ses_done', script('completed'));
  add('ses_work', {name:'shell', state:{status:'running', input:{command:'npm test'}}});
  add('ses_help', script('running'), 120000, true);
  d.close();
  const {sessions, errors} = await make(home).list(24), find = id => sessions.find(s => s.id === id);
  assert.deepEqual(errors, []);
  assert.deepEqual(['ses_wait', 'ses_tool', 'ses_new', 'ses_done', 'ses_work', 'ses_help'].map(id => find(id).status),
    ['standby', 'standby', 'running', 'running', 'running', 'running']);
  assert.match(find('ses_wait').send.hint, /聊天室點名/);
});

test('only a closed terminal conversation of Claude moves to the desktop app, and it is seen to arrive', async t => {
  const home = fakeHome(t), jobs = [], folders = [];
  let arrives = false;
  const hub = make(home, {moveWait:1, desktopJob:(id, title, cwd) => ({id, title, cwd}), terminal:async job => {
    jobs.push(job.id);
    folders.push(job.cwd);
    if (arrives) fs.writeFileSync(path.join(home, 'AppData/Local/Claude-Data/x/claude-code-sessions/a/b/local_moved.json'), JSON.stringify({sessionId:'local_moved', cliSessionId:job.id, title:'t', cwd:job.cwd, lastActivityAt:NOW}));
  }});
  assert.deepEqual((await hub.list(24)).sessions.filter(s => s.move).map(s => s.id), ['c-old']);
  for (const [tool, id] of [['claude', 'c-app'], ['claude', 'c-term'], ['claude', 'c-sleep'], ['codex', 'done'], ['claude', 'gone']]) await assert.rejects(hub.move(tool, id));
  assert.deepEqual(jobs, []);
  await assert.rejects(hub.move('claude', 'c-old'), /還沒有/);
  arrives = true;
  assert.equal((await hub.move('claude', 'c-old')).moved, true);
  const moved = (await hub.list(24)).sessions.find(s => s.id === 'c-old');
  // It stays in the project it was started in.
  assert.deepEqual([moved.where, moved.move, moved.cwd, folders], ['app', undefined, 'C:\\p', ['C:\\p', 'C:\\p']]);
  assert.match(moved.send.blocked, /桌面版/);
});

test('only a shell that Claude started for a command counts as a command left running', () => {
  const {names, shells} = readPrograms('10,1,0,claude.exe\r\n11,10,0,node.exe\r\n12,10,0,powershell.exe\r\n20,1,0,Claude.exe\r\n21,20,1,bash.exe\r\n22,21,1,bash.exe\r\n30,1,1,notepad.exe\r\n');
  assert.equal(names.get(20), 'claude.exe');
  assert.deepEqual([...shells], [20, 21]);
});

test('a busy computer that cannot name its programs does not hold up the list', async t => {
  const hub = make(fakeHome(t), {programs:() => new Promise(() => {}), patience:50}), at = Date.now();
  const {sessions} = await hub.list(24);
  assert.ok(Date.now() - at < 2000);
  assert.equal(sessions.find(s => s.id === 'open').status, 'running');
});

test('one broken tool does not hide the others', async t => {
  const home = fakeHome(t);
  fs.writeFileSync(path.join(home, '.codex/state_9.sqlite'), 'not a database');
  const {sessions, errors} = await make(home).list(24);
  assert.match(errors.join(), /^Codex：/);
  assert.ok(sessions.some(s => s.tool === 'opencode') && !sessions.some(s => s.tool === 'codex'));
});

test('reads what was said, without tool output or added context', t => {
  const hub = make(fakeHome(t));
  assert.deepEqual(hub.messages('claude', 'c-old').map(m => [m.role, m.text]), [['user', '問題'], ['tool', 'Bash ×2'], ['assistant', '答案']]);
  assert.deepEqual(hub.messages('codex', 'done').map(m => m.text), ['嗨']);
  assert.deepEqual(hub.messages('claude', 'missing'), []);
  for (const bad of ['../x', 'a b', '']) assert.throws(() => hub.messages('claude', bad));
  assert.throws(() => hub.messages('constructor', 'x'));
});

test('opens each conversation in its own app', async t => {
  const links = [], jobs = [], focused = [];
  let shown = 0;
  const hub = make(fakeHome(t), {link:async u => links.push(u), terminal:async j => jobs.push(j), focus:async f => { focused.push(f.pid); return true; },
    antigravity:async () => { shown++; }});
  await hub.open('claude', 'c-app'); await hub.open('codex', 'done'); await hub.open('opencode', 'ses_idle');
  assert.deepEqual(links, ['claude://code/continue?session=local_app', 'codex://threads/done', 'opencode://session?id=ses_idle']);
  await hub.open('claude', 'c-term');
  assert.deepEqual([focused, jobs], [[2], []]);
  assert.match((await hub.open('antigravity', 'ag-1')).note, /請在裡面點「.+」/);
  assert.deepEqual([shown, links.length], [1, 3]);
  await assert.rejects(hub.open('claude', 'c-hidden'), /找不到/);
  await assert.rejects(hub.open('claude', 'c-old'), /資料夾/);
});

const wait = async (check, tries = 200) => { for (let i = 0; i < tries && !check(); i++) await new Promise(r => setTimeout(r, 5)); };
const said = (text, id = 'request-1') => ({text, requestId:id});

test('says beforehand which conversations take text', async t => {
  const {sessions} = await make(fakeHome(t)).list(24), rule = id => sessions.find(s => s.id === id).send;
  for (const id of ['c-app', 'c-sleep']) assert.match(rule(id).blocked, /桌面版/);
  assert.match(rule('c-term').blocked, /終端機/);
  assert.match(rule('c-old').hint, /背景/);
  assert.match(rule('ag-1').blocked, /在 Antigravity 回覆/);
  assert.match(rule('open').hint, /排隊/);
  for (const id of ['done', 'ses_idle', 'ses_parent']) assert.equal(rule(id).blocked, undefined);
});

test('sends once, even when asked twice, and checks the text first', async t => {
  const calls = [];
  let answer = async () => ({});
  const hub = make(fakeHome(t), {pause:1, api:async (...call) => { calls.push(call); return answer(); }});
  for (const bad of [said('  '), said('x'.repeat(4001)), said(5), {text:'x'}, said('x', 'a b')]) await assert.rejects(hub.send('opencode', 'ses_idle', bad));
  for (const [tool, id] of [['opencode', '../x'], ['constructor', 'x'], ['opencode', 'missing']]) await assert.rejects(hub.send(tool, id, said('x')));
  assert.deepEqual(calls, []);

  let finish;
  answer = () => new Promise(r => { finish = r; });
  const first = hub.send('opencode', 'ses_idle', said(' 一\r\n二\u0007 ')), again = hub.send('opencode', 'ses_idle', said('一\n二'));
  await assert.rejects(hub.send('opencode', 'ses_idle', said('另一則', 'request-2')), /傳送中/);
  await wait(() => finish);
  finish({});
  assert.equal((await first).state, 'sent');
  assert.deepEqual(await again, await first);
  assert.deepEqual(calls, [['POST', '/api/session/ses_idle/prompt', {text:'一\n二', delivery:'queue'}]]);
  await assert.rejects(hub.send('opencode', 'ses_idle', said('換了內容')), /另一段/);

  answer = async () => ({});
  assert.equal((await hub.send('opencode', 'ses_parent', said('忙'))).state, 'queued');
});

test('a clear failure can be tried again, an unclear one is not repeated', async t => {
  let calls = 0, problem = new Error('C:\\private\\secret');
  const hub = make(fakeHome(t), {pause:1, api:async () => { calls++; if (problem) throw problem; }});
  const send = () => hub.send('opencode', 'ses_idle', said('x'));
  await assert.rejects(send(), err => !err.unsure && !err.message.includes('private'));
  problem = Object.assign(new Error('x'), {timedOut:true});
  await assert.rejects(send(), err => err.unsure);
  problem = null;
  await assert.rejects(send(), err => err.unsure);
  assert.equal(calls, 2);
});

// Stands in for a command that runs in the background: `says` its events, then goes on until `end` is called.
function worker() {
  const w = {jobs:[], says:[], problem:'', ends:[]};
  w.run = (job, onEvent) => new Promise(resolve => {
    w.jobs.push(job.args);
    w.says.forEach(onEvent);
    if (w.problem) resolve(w.problem); else w.ends.push(() => resolve(''));
  });
  return w;
}
const jobs = {codex:(s, text) => ({args:[s.id, text]}), claude:(s, text) => ({args:[s.id, text]})};
/** The made-up conversations live in folders that do not exist here. */
const inFolder = (t, home) => {
  const real = fs.statSync;
  t.mock.method(fs, 'statSync', (file, options) => /^[A-Z]:\\[^\\]*$|my app/i.test(String(file)) && !String(file).startsWith(home) ? {isDirectory:() => true} : real(file, options));
};

test('Codex goes on in the background, or through its queue when it is open, and never opens a window', async t => {
  const home = fakeHome(t), links = [], queued = [], codex = worker();
  inFolder(t, home);
  let left = 3;
  const hub = make(home, {pause:1, jobs, run:codex.run, link:async u => links.push(u), terminal:async () => links.push('terminal'),
    queue:async (id, text) => { queued.push([id, text]); return 'item'; }, waiting:() => left-- > 0});
  codex.says = [{type:'thread.started'}, {type:'turn.started'}];
  assert.equal((await hub.send('codex', 'done', said('嗨'))).state, 'sent');
  assert.deepEqual([codex.jobs, queued], [[['done', '嗨']], []]);
  // Its answer is still being written, so nothing else may write or open the conversation.
  await assert.rejects(hub.send('codex', 'done', said('再來', 'request-2')), /背景/);
  await assert.rejects(hub.open('codex', 'done'), /背景/);
  assert.match((await hub.list(24)).sessions.find(s => s.id === 'done').send.blocked, /背景/);
  codex.ends[0]();
  await wait(() => false, 2);
  // Open somewhere: Codex refuses a second writer, and the one that has it takes the message from the queue.
  codex.says = []; codex.problem = 'thread done already has an active writer';
  assert.equal((await hub.send('codex', 'done', said('嗨', 'request-3'))).state, 'sent');
  left = Infinity;
  assert.match((await hub.send('codex', 'done', said('嗨', 'request-4'))).note, /佇列/);
  assert.equal(codex.jobs.length, 3);
  assert.equal((await hub.send('codex', 'open', said('嗨'))).state, 'queued');
  assert.deepEqual([codex.jobs.length, queued.length], [3, 3]);
  // Anything else is a clear failure and never reaches the queue.
  codex.problem = 'Not inside a trusted directory C:\\private';
  await assert.rejects(hub.send('codex', 'done', said('嗨', 'request-5')), err => /Git/.test(err.message) && !err.unsure);
  codex.problem = 'C:\\private went wrong';
  await assert.rejects(hub.send('codex', 'done', said('嗨', 'request-5')), err => !err.unsure && !err.message.includes('private'));
  codex.problem = '';
  await assert.rejects(hub.send('codex', 'done', said('嗨', 'request-6')), err => err.unsure);
  assert.deepEqual([queued.length, links], [3, []]);
});

/** Adds the conversations of Antigravity's command agy, which live in a folder of their own. */
function withAgy(home) {
  const dir = path.join(home, '.gemini/antigravity-cli');
  fs.mkdirSync(dir, {recursive:true});
  const d = new DatabaseSync(path.join(dir, 'conversation_summaries.db'));
  d.exec(`create table conversation_summaries (conversation_id, title, preview, status, not_fully_idle, last_modified_time, workspace_uris, killed, parent_conversation_id);
    insert into conversation_summaries values ('agy-1', '', '終端', 'CASCADE_RUN_STATUS_IDLE', 0, '2026-12-29 11:50:00+00:00', '["file:///C:/game"]', 0, ''),
    ('agy-2', '', '待命', 'CASCADE_RUN_STATUS_RUNNING', 1, '2026-12-29 11:50:00+00:00', '["file:///C:/game"]', 0, '');`);
  d.close();
  const shown = path.join(home, 'agy pic.png');
  fs.writeFileSync(shown, png(11));
  const logs = path.join(dir, 'brain/agy-1/.system_generated/logs');
  fs.mkdirSync(logs, {recursive:true});
  fs.writeFileSync(path.join(logs, 'transcript.jsonl'), jsonl([
    {step_index:0, type:'USER_INPUT', content:`<USER_REQUEST>\n看 @"note.txt"\n@"${shown}"\n</USER_REQUEST>`},
    {step_index:1, type:'PLANNER_RESPONSE', content:'好'}]));
  return shown;
}
const PLUS = new Map([...PROGRAMS, [8, 'agy.exe']]);

test('agy conversations are listed beside those of the app, take text and pictures, and open in a terminal', async t => {
  const home = fakeHome(t), shown = withAgy(home), agy = worker(), windows = [];
  inFolder(t, home);
  const hub = make(home, {pause:1, programs:async () => ({names:PLUS, shells:new Set()}), run:agy.run, terminal:async j => windows.push(j), antigravity:async () => {},
    jobs:{antigravity:(s, text, images) => ({args:[s.id, text, images.length]})}});
  const rules = Object.fromEntries((await hub.list(24)).sessions.filter(s => s.tool === 'antigravity').map(s => [s.id, [s.where, s.status, s.send]]));
  assert.deepEqual(rules['agy-1'].slice(0, 2), ['terminal', 'idle']);
  assert.equal(rules['agy-1'][2].images, true);
  assert.match(rules['agy-1'][2].hint, /背景/);
  assert.match(rules['agy-2'][2].blocked, /正在執行/);
  assert.match(rules['ag-1'][2].blocked, /桌面版/);
  const [asked, answer] = hub.messages('antigravity', 'agy-1');
  assert.deepEqual([asked.text, answer.text], ['看 @"note.txt"', '好']);
  assert.equal((await hub.picture('antigravity', 'agy-1', asked.images[0])).bytes[8], 11);
  await assert.rejects(hub.picture('antigravity', 'agy-1', '0.1'));

  agy.says = [{event:'init'}]; agy.problem = 'C:\\private went wrong';
  await assert.rejects(hub.send('antigravity', 'agy-1', said('x')), err => !err.unsure && !err.message.includes('private'));
  agy.problem = ''; agy.says = [{event:'init'}, {event:'step_update', step_update:{step_type:'user_input', state:'DONE'}}];
  assert.equal((await hub.send('antigravity', 'agy-1', {...said('/x'), images:[shown]})).state, 'sent');
  assert.deepEqual(agy.jobs.at(-1), ['agy-1', '/x', 1]);
  await assert.rejects(hub.send('antigravity', 'agy-1', said('再', 'request-2')), /背景/);
  await assert.rejects(hub.open('antigravity', 'agy-1'), /背景/);
  await assert.rejects(hub.send('antigravity', 'agy-2', said('x')), /正在執行/);
  await assert.rejects(hub.open('antigravity', 'agy-2'), /背景/);
  assert.deepEqual([agy.jobs.length, windows], [2, []]);
  agy.ends[0]();
});

test('conversations of the Antigravity app are only read', async t => {
  const hub = make(fakeHome(t), {pause:1});
  for (const id of ['ag-1', 'ag-2']) await assert.rejects(hub.send('antigravity', id, said('x')), err => /在 Antigravity 回覆/.test(err.message) && !err.unsure);
});

test('Claude continues only a closed terminal conversation, in the background', async t => {
  const home = fakeHome(t), claude = worker(), windows = [];
  inFolder(t, home);
  const hub = make(home, {pause:1, jobs, run:claude.run, terminal:async j => windows.push(j)});
  for (const id of ['c-app', 'c-sleep', 'c-term']) await assert.rejects(hub.send('claude', id, said('x')));
  await assert.rejects(hub.send('claude', 'c-old', said('/clear')), /指令/);
  assert.deepEqual(claude.jobs, []);
  claude.problem = 'C:\\private went wrong';
  await assert.rejects(hub.send('claude', 'c-old', said('--繼續')), err => !err.unsure && !err.message.includes('private'));
  claude.problem = ''; claude.says = [{type:'system'}, {type:'assistant'}];
  assert.equal((await hub.send('claude', 'c-old', said('--繼續'))).state, 'sent');
  assert.deepEqual(claude.jobs.at(-1), ['c-old', '--繼續']);
  // It stays in the list while it is answered, and cannot be opened a second time.
  fs.writeFileSync(path.join(home, '.claude/sessions/3.json'), JSON.stringify({pid:3, sessionId:'c-old', cwd:'C:\\p', entrypoint:'sdk-cli', status:'busy'}));
  const busy = (await hub.list(24)).sessions.find(s => s.id === 'c-old');
  assert.deepEqual([busy.status, busy.where], ['running', 'terminal']);
  assert.match(busy.send.blocked, /背景/);
  await assert.rejects(hub.open('claude', 'c-old'), /背景/);
  claude.ends[0]();
  await wait(() => false, 2);
  // Another program opened it after the list was made.
  fs.writeFileSync(path.join(home, '.claude/sessions/3.json'), JSON.stringify({pid:3, sessionId:'c-old', entrypoint:'other'}));
  await assert.rejects(hub.send('claude', 'c-old', said('x', 'request-3')));
  assert.deepEqual([claude.jobs.length, windows], [2, []]);
});

test('a hidden command reports its lines and errors, without a separately billed key', async () => {
  assert.deepEqual(cleanEnv({PATH:'p', ANTHROPIC_API_KEY:'k', CLAUDECODE:'1', CLAUDE_CODE_ENTRYPOINT:'x', CLAUDE_CODE_GIT_BASH_PATH:'b'}), {PATH:'p', CLAUDE_CODE_GIT_BASH_PATH:'b'});
  const events = [], code = 'console.log("not json"); console.log(JSON.stringify({said:process.argv[1]})); console.error("bad")';
  const errors = await runHidden({command:process.execPath, args:['-e', code, '--', '引號 " & 換\n行']}, e => events.push(e));
  assert.deepEqual(events, [{said:'引號 " & 換\n行'}]);
  assert.match(errors, /bad/);
  assert.match(await runHidden({command:'no-such-program-here', args:[]}, () => {}), /ENOENT/);
});

/* ---------- pictures ---------- */

const png = n => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), Buffer.alloc(8, n)]);
const b64 = n => png(n).toString('base64'), url64 = n => 'data:image/png;base64,' + b64(n);

/** Adds one conversation with pictures to every tool of the fake home. */
function withPictures(home) {
  const put = (file, data) => { const full = path.join(home, file); fs.mkdirSync(path.dirname(full), {recursive:true}); fs.writeFileSync(full, data); return full; };
  const db = (file, sql) => { const d = new DatabaseSync(path.join(home, file)); d.exec(sql); d.close(); };
  const shown = put('shown (1).png', png(9)), note = put('secret.txt', 'secret');
  const block = n => ({type:'image', source:{type:'base64', media_type:'image/png', data:b64(n)}});
  put('.claude/projects/p/c-pic.jsonl', jsonl([
    {type:'user', uuid:'u1', message:{content:[block(1), {type:'text', text:'看'}]}},
    {type:'api-request-blob', message:{content:[block(1)]}},
    {type:'assistant', uuid:'u2', message:{content:[{type:'tool_use', name:'Read', input:{}}]}},
    {type:'user', uuid:'u3', message:{content:[{type:'tool_result', content:[{type:'text', text:'x'}, block(2)]}]}},
    {type:'assistant', uuid:'u4', message:{content:[{type:'text', text:'好了'}, {type:'tool_use', name:'SendUserFile', input:{files:[shown, note, '\\\\server\\x.png']}}]}},
    {type:'user', uuid:'u5', message:{content:`這張\n@"${shown}"`}},
    {type:'attachment', uuid:'u6', attachment:{type:'file', filename:shown, content:{type:'image', file:{base64:b64(3)}}}},
    {type:'user', uuid:'u7', isSidechain:true, message:{content:[block(4)]}},
    {type:'user', uuid:'u8', message:{content:[{type:'image', source:{type:'base64', data:Buffer.from('MZ not a picture').toString('base64')}}]}}]));
  const message = (id, role, content) => ({type:'response_item', payload:{type:'message', id, role, content}});
  const rollout = put('r/pic.jsonl', jsonl([
    message('msg_1', 'user', [{type:'input_text', text:'看'}, {type:'input_text', text:'<image name=[Image #1] path="C:\\x.png">'}, {type:'input_image', image_url:url64(5)}, {type:'input_text', text:'</image>'}]),
    {type:'response_item', ordinal:7, payload:{type:'custom_tool_call_output', output:[{type:'input_image', image_url:url64(6)}]}},
    message('msg_2', 'assistant', [{type:'output_text', text:`圖：![結果](<${shown}>) ![遠端](https://x/y.png) ![共用](//server/z.png)`}]),
    {type:'response_item', payload:{type:'message', id:'msg_3', role:'user', content:[{type:'input_image', image_url:'https://x/y.png'}]}}]));
  db('.codex/state_5.sqlite', `insert into threads values ('pic', 'pic', '', 'C:\\p', 'vscode', '${rollout}', ${NOW}, 0);`);
  db('.local/share/opencode/opencode.db', `create table session_message (id, session_id, type, seq, time_created, data);
    create table session_part (message_id, session_id, ordinal, type, time_created, data);`);
  const d = new DatabaseSync(path.join(home, '.local/share/opencode/opencode.db'));
  d.prepare('insert into session_message values (?, ?, ?, 1, 1, ?)').run('msg_u', 'ses_idle', 'user', JSON.stringify({text:'', files:[{mime:'text/plain', data:'eA=='}, {mime:'image/png', data:b64(7)}]}));
  d.prepare('insert into session_message values (?, ?, ?, 2, 2, ?)').run('msg_a', 'ses_idle', 'assistant', '{}');
  d.prepare('insert into session_part values (?, ?, 3, ?, 3, ?)').run('msg_a', 'ses_idle', 'tool', JSON.stringify({name:'read', state:{content:[{type:'file', mime:'image/png', uri:url64(8)}]}}));
  d.close();
  const brain = path.join(home, '.gemini/antigravity/brain/ag-2');
  const own = put('.gemini/antigravity/brain/ag-2/.user_uploaded/m.png', png(10));
  put('.gemini/antigravity/brain/ag-2/.system_generated/logs/transcript.jsonl', jsonl([
    {step_index:0, type:'USER_INPUT', content:'<USER_REQUEST>看</USER_REQUEST>', media:[{uri:own.replaceAll('\\', '/')}, {uri:shown}, {uri:path.join(brain, '..', '..', '..', '..', 'shown (1).png')}]},
    {step_index:1, type:'PLANNER_RESPONSE', content:`![圖](file:///${encodeURI(shown.replaceAll('\\', '/'))})`}]));
  return {shown, note};
}

test('finds the pictures of every tool, on both sides', async t => {
  const home = fakeHome(t);
  withPictures(home);
  const hub = make(home), view = async (tool, id) => Promise.all(hub.messages(tool, id).map(async m => [m.role, m.text,
    await Promise.all((m.images || []).map(async key => (await hub.picture(tool, id, key).then(p => p.bytes[8], () => '壞'))))]));
  assert.deepEqual(await view('claude', 'c-pic'), [['user', '看', [1]], ['tool', 'Read', [2]], ['assistant', '好了', [9]], ['tool', 'SendUserFile', []],
    ['user', '這張', [3]], ['user', '', ['壞']]]);
  assert.deepEqual(await view('codex', 'pic'), [['user', '看', [5]], ['tool', '', [6]], ['assistant', '圖：結果 ![遠端](https://x/y.png) ![共用](//server/z.png)', [9]], ['user', '', ['壞']]]);
  assert.deepEqual(await view('opencode', 'ses_idle'), [['user', '', [7]], ['tool', 'read', [8]]]);
  assert.deepEqual(await view('antigravity', 'ag-2'), [['user', '看', [10]], ['assistant', '圖', [9]]]);
  assert.equal((await hub.picture('claude', 'c-pic', 'u1.0')).mimeType, 'image/png');
});

test('a picture address only leads to pictures of that conversation', async t => {
  const home = fakeHome(t), {shown, note} = withPictures(home), hub = make(home);
  for (const key of ['u1.1', 'u7.0', 'u9.0', 'msg_1.0', shown, note, '../secret.txt', 'u1', '', undefined, '__proto__.0'])
    for (const [tool, id] of [['claude', 'c-pic'], ['codex', 'done'], ['opencode', 'ses_parent'], ['antigravity', 'ag-2']])
      await assert.rejects(hub.picture(tool, id, key), undefined, `${tool} ${key}`);
  await assert.rejects(hub.picture('opencode', 'ses_parent', 'msg_u.0'));
  await assert.rejects(hub.picture('cmd', 'x', 'u1.0'));
});

test('looks further back when pictures fill the end of a log', t => {
  const home = fakeHome(t), big = 'A'.repeat(3 * 1024 * 1024);
  const shot = i => ({type:'user', uuid:'s' + i, message:{content:[{type:'tool_result', content:[{type:'image', source:{type:'base64', data:big}}]}]}});
  fs.writeFileSync(path.join(home, '.claude/projects/p/c-long.jsonl'), jsonl([{type:'user', uuid:'q', message:{content:'最前面'}}, shot(0), shot(1), shot(2)]));
  const [first, tool] = make(home).messages('claude', 'c-long');
  assert.equal(first.text, '最前面');
  assert.deepEqual(tool.images, ['s0.0', 's1.0', 's2.0']);
});

test('sends pictures through each tool that can take them, checked and once', async t => {
  const home = fakeHome(t), {shown, note} = withPictures(home), calls = [], queued = [], codex = worker(), claude = worker();
  inFolder(t, home);
  const hub = make(home, {pause:1, api:async (...a) => { calls.push(a); return {}; }, queue:async (...a) => { queued.push(a); return 'item'; }, waiting:() => false,
    jobs:{codex:(s, text, images) => ({args:[s.id, text, images], by:codex}), claude:(s, text, images) => ({args:[s.id, text, images], by:claude})},
    run:(job, onEvent) => job.by.run(job, onEvent)});
  const wants = (text, images, requestId = 'request-1') => ({text, images, requestId});
  const saved = file => path.dirname(file) === path.join(home, 'images') && fs.readFileSync(file).equals(png(9));
  const rules = Object.fromEntries((await hub.list(24)).sessions.map(s => [s.id, s.send]));
  assert.deepEqual(['ses_idle', 'done', 'c-old', 'open', 'ag-1', 'c-app'].map(id => Boolean(rules[id].images)), [true, true, true, false, false, false]);
  assert.match(rules.open.hint, /只收文字/);

  assert.equal((await hub.send('opencode', 'ses_idle', wants('', [shown]))).state, 'sent');
  await hub.send('opencode', 'ses_idle', wants('', [shown]));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2].text, '');
  assert.ok(saved(fileURLToPath(calls[0][2].files[0].uri)));
  await assert.rejects(hub.send('opencode', 'ses_idle', wants('', [note])), /圖片/);
  await assert.rejects(hub.send('opencode', 'ses_idle', wants('', [shown, shown])), /另一段/);

  // Bad pictures are refused before any tool hears of the message.
  const fake = path.join(home, 'fake.png');
  fs.writeFileSync(fake, 'MZ this is a program');
  for (const [images, why] of [[[fake], /不能傳/], [[path.join(home, 'gone.png')], /讀不到/], [['\\\\server\\a.png'], /位置/], [['a.png'], /位置/], ['x', /位置/], [[{}], /位置/], [Array(7).fill(shown), /最多 6/], [[], /請先/]])
    for (const [tool, id] of [['opencode', 'ses_idle'], ['codex', 'done'], ['claude', 'c-old']])
      await assert.rejects(hub.send(tool, id, wants('', images, 'request-bad')), err => why.test(err.message) && !err.unsure);
  assert.deepEqual([calls.length, codex.jobs.length, claude.jobs.length], [1, 0, 0]);

  // Codex's queue only takes text, so a picture never silently disappears there.
  await assert.rejects(hub.send('codex', 'open', wants('看', [shown])), err => /只收文字/.test(err.message) && !err.unsure);
  codex.problem = 'thread done already has an active writer';
  await assert.rejects(hub.send('codex', 'done', wants('看', [shown])), err => /只能傳文字/.test(err.message) && !err.unsure);
  assert.deepEqual(queued, []);
  codex.problem = ''; codex.says = [{type:'turn.started'}];
  assert.equal((await hub.send('codex', 'done', wants('看', [shown]))).state, 'sent');
  assert.ok(saved(codex.jobs.at(-1)[2][0]));
  claude.says = [{type:'assistant'}];
  assert.equal((await hub.send('claude', 'c-old', wants('', [shown]))).state, 'sent');
  assert.ok(saved(claude.jobs[0][2][0]));
  await assert.rejects(hub.send('claude', 'c-app', wants('', [shown])), /桌面版/);
  await assert.rejects(hub.send('antigravity', 'ag-2', wants('', [shown])), /在 Antigravity 回覆/);
  codex.ends[0](); claude.ends[0]();
});

test('the commands name the pictures, and nothing loosens approvals', () => {
  const s = {id:'11111111-2222-4333-8444-555555555555', title:'t', cwd:'C:\\p'}, files = ['C:\\a b.png', 'C:\\c.png'];
  let codex, claude, agy;
  try { agy = agyJob({...s, cwd:os.tmpdir()}, '--看', files).args; } catch { /* agy is not installed here */ }
  if (agy) assert.deepEqual(agy, ['--conversation', s.id, '--output-format', 'stream-json', '--disable-slash-commands', '--print=--看\n@"C:\\a b.png"\n@"C:\\c.png"']);
  try { codex = codexJob(s, '--看', files).args; } catch { /* Codex is not installed here */ }
  try { claude = claudeJob(s, '看', files).args; } catch { /* Claude is not installed here */ }
  if (codex) assert.deepEqual(codex.slice(-8), ['exec', 'resume', '--json', '--image=C:\\a b.png', '--image=C:\\c.png', s.id, '--', '--看']);
  if (claude) assert.deepEqual(claude.slice(-4), ['--permission-prompts', 'none', '--', '看\n@"C:\\a b.png"\n@"C:\\c.png"']);
  assert.doesNotMatch(JSON.stringify([codex, claude, agy]), /bypass|dangerous|skip/);
});
