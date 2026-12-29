import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createSessionList} from '../src/session-list.mjs';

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
const make = (home, extra) => createSessionList({dataDir:home, home, now:() => NOW, programs:async () => PROGRAMS, exists:pid => PROGRAMS.has(pid), ...extra});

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
  const closed = await make(home, {programs:async () => new Map(), exists:() => false}).list(24);
  assert.ok(closed.sessions.every(s => s.status === 'idle'));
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
  const links = [], jobs = [], focused = [], chats = [];
  let sent = {sent:true};
  const hub = make(fakeHome(t), {link:async u => links.push(u), terminal:async j => jobs.push(j), focus:async f => { focused.push(f.pid); return true; },
    gemini:async c => { chats.push(c); return sent; }});
  await hub.open('claude', 'c-app'); await hub.open('codex', 'done'); await hub.open('opencode', 'ses_idle');
  assert.deepEqual(links, ['claude://code/continue?session=local_app', 'codex://threads/done', 'opencode://session?id=ses_idle']);
  await hub.open('claude', 'c-term');
  assert.deepEqual([focused, jobs], [[2], []]);
  await hub.open('antigravity', 'ag-1');
  assert.deepEqual(chats, [{open:'ag-1', folder:'my app'}]);
  sent = {sent:false, reason:'not-listed'};
  await assert.rejects(hub.open('antigravity', 'ag-1'), /側欄/);
  await assert.rejects(hub.open('claude', 'c-hidden'), /找不到/);
  await assert.rejects(hub.open('claude', 'c-old'), /資料夾/);
});
