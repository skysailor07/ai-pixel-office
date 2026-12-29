import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import http from 'node:http';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import WebSocket from 'ws';
import {imagesIn, imageKind} from '../src/images.mjs';
import {OfficeState} from '../src/office-state.mjs';
import {createSessions, terminalJob} from '../src/sessions.mjs';

const src = fileURLToPath(new URL('../src/', import.meta.url));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const temp = t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office ')));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true, maxRetries:5}));
  return dir;
};

test('image lines and contents', () => {
  assert.deepEqual(imagesIn('hi\n[檔案] C:\\a b\\x.PNG\n[檔案] C:\\a.txt\n[資料夾] C:\\x.png\n[檔案] \\\\pc\\x.png\nsee [檔案] C:\\x.png'), ['C:\\a b\\x.PNG']);
  assert.equal(imageKind(png), 'png');
  assert.equal(imageKind(Buffer.from('<svg onload=alert(1)>')), null);
});

test('server: pictures, MCP viewing and outside requests', async t => {
  const dir = temp(t), port = 3990 + Math.floor(Math.random() * 9), url = 'http://127.0.0.1:' + port;
  const server = spawn(process.execPath, [path.join(src, 'server.mjs')], {env:{...process.env, PORT:port, OFFICE_DATA:dir}});
  t.after(async () => { server.kill(); await once(server, 'exit'); });
  await once(server.stdout, 'data');
  const upload = body => fetch(url + '/api/images', {method:'POST', headers:{'Content-Type':'image/png'}, body});
  const {path:file} = await (await upload(png)).json();
  assert.ok(file.startsWith(path.join(dir, 'images')) && fs.readFileSync(file).equals(png));
  assert.equal((await upload('not a picture at all')).status, 400);

  const client = new Client({name:'t', version:'1'});
  await client.connect(new StdioClientTransport({command:process.execPath, args:[path.join(src, 'mcp-stdio.mjs'), '--agent', 'claude', '--url', url]}));
  t.after(() => client.close());
  const call = (name, args) => client.callTool({name, arguments:args});
  await call('join_office', {});
  const said = JSON.parse((await call('speak', {message:'看圖', images:[file]})).content[0].text).message;
  assert.equal(said.text, '看圖\n[檔案] ' + file);
  const seen = (await call('view_image', {message_id:said.id})).content[0];
  assert.equal(seen.mimeType, 'image/png');
  assert.equal(seen.data, png.toString('base64'));
  const fake = path.join(dir, 'fake.png');
  fs.writeFileSync(fake, 'secret words, not a picture');
  assert.ok((await call('speak', {message:'x', images:[fake]})).isError);
  const {message} = await (await fetch(url + '/api/speak', {method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({agentId:'you', message:'[檔案] ' + fake})})).json();
  assert.equal((await fetch(`${url}/api/messages/${message.id}/images/0`)).status, 404);
  assert.equal((await fetch(`${url}/api/messages/${said.id}/images/1`)).status, 404);

  const rename = name => fetch(url + '/api/rooms/lobby', {method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({name})});
  assert.equal((await (await rename('客廳')).json()).room.name, '客廳');
  assert.equal((await rename('')).status, 400);

  // Pages from other sites, and other names pointed at this computer.
  assert.equal((await fetch(url + '/api/rooms', {headers:{Origin:'http://evil.test'}})).status, 403);
  const status = await new Promise(done => http.get({port, host:'127.0.0.1', path:'/api/rooms', headers:{Host:'evil.test:' + port}}, r => { r.resume(); done(r.statusCode); }));
  assert.equal(status, 403);
  const socket = origin => new Promise(done => {
    const ws = new WebSocket(url.replace('http', 'ws') + '/ws', {origin});
    ws.on('open', () => { ws.close(); done(true); }).on('error', () => done(false));
  });
  assert.equal(await socket('http://evil.test'), false);
  assert.equal(await socket(url), true);
  assert.equal(await socket(undefined), true);
});

test('sessions open in the project folder, one failure at a time', async t => {
  const dir = temp(t), project = path.join(dir, 'my; "project"'.replace(/"/g, "'"));
  fs.mkdirSync(project);
  const office = new OfficeState(dir);
  t.after(() => clearTimeout(office.saveTimer));
  const room = office.createRoom({name:'房間', projectPath:project});
  const calls = [], jobs = [];
  let connected = false;
  const api = async (method, route, body) => {
    calls.push([method, route, body]);
    if (method === 'PUT') { connected = true; return {}; }
    if (route.startsWith('/api/mcp')) return {data:connected ? [{name:'ai-pixel-office', status:{status:'connected'}}] : []};
    if (route === '/api/session') return {data:{id:'ses_1'}};
    if (route === '/api/session/active') return {data:{ses_1:{type:'running'}}};
    if (route.endsWith('/permission')) return {data:[{action:'bash', resources:['rm x']}]};
    if (route.includes('/message')) return {data:[{type:'assistant', content:[{type:'text', text:'done'}]}, {type:'user', text:'hi'}]};
    return {data:{}};
  };
  let alive = true, broken = false, linked = true;
  const sessions = createSessions({office, url:'http://x', dataDir:dir, api, firstRun:() => false,
    terminal:async job => { if (job.tool === 'gpt') throw Error('壞了'); jobs.push(job); }, job:(tool, r) => ({tool, cwd:r.projectPath}),
    gemini:r => ({tool:'gemini', cwd:r.projectPath}), connected:() => linked, hidden:async job => { if (broken) throw Error('C:\\private'); jobs.push(job); return () => alive; }});
  const results = await sessions.launch(room.id, ['claude', 'gpt', 'gemini', 'opencode']);
  assert.deepEqual(results.map(r => r.ok), [true, false, true, true]);
  assert.deepEqual(jobs, [{tool:'claude', cwd:project}, {tool:'gemini', cwd:project}]);
  // One Gemini per room at a time: nobody would see a second one in the background.
  const again = async () => (await sessions.launch(room.id, ['gemini']))[0];
  assert.match((await again()).note, /已經在背景/);
  alive = false;
  assert.equal((await again()).ok, true);
  broken = true;
  assert.doesNotMatch((await again()).note, /private/);
  linked = false;
  assert.match((await again()).note, /MCP/);
  assert.equal(jobs.length, 3);
  assert.equal(calls.find(c => c[1] === '/api/session')[2].location.directory, project);
  assert.ok(calls.find(c => c[1] === '/api/session/ses_1/prompt')[2].text.includes(room.id));
  assert.ok(office.rooms.get(room.id).messages.some(m => /GPT：需要你處理。壞了/.test(m.text)));
  assert.deepEqual(new OfficeState(dir).rooms.get(room.id).opencode, ['ses_1']);

  const oc = options => sessions.opencode('claude', {roomId:room.id, ...options});
  await oc({action:'send', text:'跑測試'});
  assert.equal(calls.at(-1)[2].text, '跑測試');
  const read = await oc({action:'read'});
  assert.equal(read.running, true);
  assert.equal(read.waitingForHuman[0].action, 'bash');
  assert.deepEqual(read.messages.map(m => m.text), ['hi', 'done']);
  await assert.rejects(oc({action:'send', sessionId:'ses_private', text:'x'}));
  await assert.rejects(sessions.launch('lobby', ['claude']), /專案資料夾/);
  await assert.rejects(sessions.launch(room.id, ['cmd']), /Tools must/);
});

test('a room lists only the AIs that were invited or took part, each room on its own', async t => {
  const dir = temp(t), office = new OfficeState(dir);
  t.after(() => clearTimeout(office.saveTimer));
  const a = office.createRoom({name:'A'}).id, b = office.createRoom({name:'B'}).id;
  const here = (room, from = office) => Object.values(from.getSnapshot({roomId:room}).agents).filter(x => x.here).map(x => x.id).sort();
  assert.deepEqual(here(a), []);
  // A program that only connects was not invited.
  office.joinOffice('claude', {roomId:a, auto:true});
  assert.deepEqual(here(a), []);
  office.joinOffice('claude', {roomId:a});
  office.speak('you', {message:'hi', roomId:a});
  office.speak('gpt', {message:'hi', roomId:b});
  assert.deepEqual([here(a), here(b)], [['claude'], ['gpt']]);
  // Listening in one room says nothing about the other.
  office.joinOffice('claude', {roomId:b});
  const stop = new AbortController(), wait = office.waitForMessages({agentId:'claude', roomId:a, sinceMessageId:99, signal:stop.signal});
  office.rooms.get(b).members.claude -= 10 * 60000;
  const presence = room => office.getSnapshot({roomId:room}).agents.claude.presence;
  assert.deepEqual([presence(a), presence(b)], ['listening', 'offline']);
  stop.abort();
  await wait;
  office.rooms.get(b).members.gpt -= 25 * 3600000;
  assert.deepEqual(here(b), ['claude']);
  office.save();
  assert.deepEqual(here(a, new OfficeState(dir)), ['claude']);
  // Rooms saved before there was a list.
  const file = path.join(dir, 'office-state.json'), old = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const r of old.rooms) delete r.members;
  fs.writeFileSync(file, JSON.stringify(old));
  assert.deepEqual(here(b, new OfficeState(dir)), ['gpt']);
});

test('helpers get their own number, and give it back when they do not start', async t => {
  const dir = temp(t), office = new OfficeState(dir), jobs = [];
  t.after(() => clearTimeout(office.saveTimer));
  const room = office.rooms.get(office.createRoom({name:'A', projectPath:dir}).id);
  let broken = false;
  const sessions = createSessions({office, url:'http://x', dataDir:dir, firstRun:() => false, connected:() => true,
    terminal:async j => { if (broken) throw Error('壞了'); jobs.push(j); }, job:(tool, r, url, data, id) => id, hidden:async j => { jobs.push(j); return () => true; }, gemini:(r, id) => id});
  const launch = async (...a) => (await sessions.launch(room.id, ...a)).map(r => [r.id, r.ok]);
  assert.deepEqual(await launch(['claude']), [['claude', true]]);
  assert.deepEqual(await launch([], ['claude', 'gemini']), [['claude-2', true], ['gemini-2', true]]);
  assert.deepEqual(await launch([], ['claude']), [['claude-3', true]]);
  assert.match(room.messages.at(-1).text, /Claude 分身（@claude-3）/);
  broken = true;
  assert.deepEqual(await launch([], ['claude']), [['claude-4', false]]);
  assert.equal(office.isHere(room, 'claude-4'), false);
  broken = false;
  // Inviting one that is already listening makes a helper too, instead of two with one name.
  const stop = new AbortController(), wait = office.waitForMessages({agentId:'claude', roomId:room.id, sinceMessageId:99, signal:stop.signal});
  assert.deepEqual(await launch(['claude']), [['claude-4', true]]);
  stop.abort();
  await wait;
  assert.deepEqual(jobs, ['claude', 'claude-2', 'gemini-2', 'claude-3', 'claude-4']);
  office.speak('you', {message:'@claude-2 來', roomId:room.id});
  const heard = async id => !(await office.waitForMessages({agentId:id, roomId:room.id, mentionOnly:true, timeoutSeconds:1})).timedOut;
  assert.deepEqual([await heard('claude-2'), await heard('claude')], [true, false]);
  office.joinOffice('claude-2', {displayName:'Claude', roomId:room.id});
  assert.equal(office.agents['claude-2'].name, 'Claude-2');
  await assert.rejects(sessions.launch(room.id, [], ['cmd']), /Tools must/);
});

test('rooms can be renamed and still found by their old name', t => {
  const dir = temp(t), office = new OfficeState(dir);
  t.after(() => clearTimeout(office.saveTimer));
  const {id} = office.createRoom({name:'Old'});
  office.createRoom({name:'Other'});
  assert.equal(office.renameRoom(id, ' New ').name, 'New');
  assert.match(office.rooms.get(id).messages.at(-1).text, /「Old」已改名為「New」/);
  for (const bad of ['', '  ', 'x'.repeat(41), 'other', 'lobby']) assert.throws(() => office.renameRoom(id, bad));
  assert.throws(() => office.renameRoom('room-99', 'x'), /not found/);
  assert.equal(office.renameRoom(id, 'NEW').name, 'NEW');
  assert.equal(new OfficeState(dir).getRoom('old').id, id);
  const reused = office.createRoom({name:'Old'});
  assert.equal(office.getRoom('old').id, reused.id);
  assert.equal(office.renameRoom('lobby', '客廳').name, '客廳');
});

test('terminal jobs pass the folder and prompt untouched', {skip:process.platform !== 'win32'}, t => {
  const dir = temp(t), room = {id:'room-1', name:'a & b "c"', projectPath:dir};
  const claude = terminalJob('claude', room, 'http://x', dir);
  assert.equal(claude.cwd, dir);
  assert.ok(claude.args[0].includes(room.name) && !claude.args.some(a => /dangerous|bypass/i.test(a)));
  assert.ok(!claude.args.at(-1).includes('opencode_session'));
  const gpt = terminalJob('gpt', room, 'http://x', dir);
  assert.ok(gpt.args.at(-1).includes(room.name) && gpt.args.some(a => a.includes('"--agent","gpt"')));
  const second = terminalJob('claude', room, 'http://x', dir, 'claude-2'), config = job => job.args[job.args.indexOf('--mcp-config') + 1];
  assert.notEqual(config(second), config(claude));
  assert.deepEqual(JSON.parse(fs.readFileSync(config(second), 'utf8')).mcpServers['ai-pixel-office'].args.slice(1, 3), ['--agent', 'claude-2']);
  assert.match(second.args[0], /你的角色是 claude-2/);
});

test('a project gets the chat room tools for Claude and Codex, and keeps its own settings', async t => {
  const { connectProject } = await import('../src/project-connect.mjs');
  const dir = temp(t), at = (...p) => path.join(dir, ...p), text = (...p) => fs.readFileSync(at(...p), 'utf8');
  const options = { script:'C:\\a b\\mcp.mjs', url:'http://x' };
  fs.mkdirSync(at('new', '.git', 'info'), { recursive:true });
  fs.writeFileSync(at('new', '.git', 'info', 'exclude'), '# mine');
  assert.deepEqual(connectProject(at('new'), options), { changed:['.mcp.json', '.codex/config.toml'], failed:[] });
  assert.deepEqual(JSON.parse(text('new', '.mcp.json')).mcpServers['ai-pixel-office'], { command:process.execPath, args:['C:\\a b\\mcp.mjs', '--agent', 'claude', '--url', 'http://x'] });
  assert.match(text('new', '.codex', 'config.toml'), /^\[mcp_servers\.ai-pixel-office\]\ncommand = ".*"\nargs = \["C:\\\\a b\\\\mcp\.mjs","--agent","gpt"/);
  assert.equal(text('new', '.git', 'info', 'exclude'), '# mine\n/.mcp.json\n/.codex/config.toml\n');
  assert.deepEqual(connectProject(at('new'), options).changed, []);

  fs.mkdirSync(at('old', '.codex'), { recursive:true });
  fs.writeFileSync(at('old', '.mcp.json'), '\uFEFF{"mcpServers":{"other":{"command":"x"}},"more":1}');
  fs.writeFileSync(at('old', '.codex', 'config.toml'), 'model = "m"\n\n[tui]\na = 1\n');
  assert.equal(connectProject(at('old'), options).changed.length, 2);
  const merged = JSON.parse(text('old', '.mcp.json'));
  assert.deepEqual([merged.more, Object.keys(merged.mcpServers)], [1, ['other', 'ai-pixel-office']]);
  assert.match(text('old', '.codex', 'config.toml'), /^model = "m"\n\n\[tui\]\na = 1\n\n\[mcp_servers\.ai-pixel-office\]/);

  fs.mkdirSync(at('odd'));
  fs.writeFileSync(at('odd', '.mcp.json'), '{ broken');
  t.mock.method(console, 'error', () => {});
  assert.deepEqual(connectProject(at('odd'), options), { changed:['.codex/config.toml'], failed:['claude'] });
  assert.equal(text('odd', '.mcp.json'), '{ broken');
});
