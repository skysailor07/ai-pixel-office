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
import {antigravityProject, createSessions, terminalJob} from '../src/sessions.mjs';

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
  const calls = [], chats = [], jobs = [];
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
  const sessions = createSessions({office, url:'http://x', dataDir:dir, api, firstRun:() => false,
    terminal:async job => { if (job.tool === 'gpt') throw Error('壞了'); jobs.push(job); },
    gemini:async chat => { chats.push(chat); return {sent:true}; }, job:(tool, r) => ({tool, cwd:r.projectPath})});
  const results = await sessions.launch(room.id, ['claude', 'gpt', 'gemini', 'opencode']);
  assert.deepEqual(results.map(r => r.ok), [true, false, true, true]);
  assert.deepEqual(jobs, [{tool:'claude', cwd:project}]);
  assert.ok(chats[0].prompt.includes(room.id) && chats[0].project === null);
  assert.equal(calls.find(c => c[1] === '/api/session')[2].location.directory, project);
  assert.ok(calls.find(c => c[1] === '/api/session/ses_1/prompt')[2].text.includes(room.id));
  assert.match(office.rooms.get(room.id).messages.at(-1).text, /GPT：需要你處理。壞了/);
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

test('Antigravity projects match by exact folder', t => {
  const dir = temp(t);
  const add = (id, uri) => fs.writeFileSync(path.join(dir, id + '.json'), '\uFEFF' + JSON.stringify({id, projectResources:{resources:[{gitFolder:{folderUri:uri}}]}}));
  add('one', 'file:///c%3A/Users/x/my%20app');
  add('two', 'file:///c%3A/Users/x/%E5%B0%88%E6%A1%88');
  fs.writeFileSync(path.join(dir, 'plain.json'), JSON.stringify({id:'plain', projectResources:{resources:[{folderUri:'file:///c%3A/Users/x/no%20git'}]}}));
  fs.writeFileSync(path.join(dir, 'bad.json'), '{');
  assert.equal(antigravityProject('C:\\Users\\X\\my app', dir), 'one');
  assert.equal(antigravityProject('C:\\Users\\x\\專案', dir), 'two');
  assert.equal(antigravityProject('C:\\Users\\x\\no git', dir), 'plain');
  assert.equal(antigravityProject('C:\\Users\\x\\my', dir), null);
});

test('terminal jobs pass the folder and prompt untouched', {skip:process.platform !== 'win32'}, t => {
  const dir = temp(t), room = {id:'room-1', name:'a & b "c"', projectPath:dir};
  const claude = terminalJob('claude', room, 'http://x', dir);
  assert.equal(claude.cwd, dir);
  assert.ok(claude.args[0].includes(room.name) && !claude.args.some(a => /dangerous|bypass/i.test(a)));
  assert.ok(!claude.args.at(-1).includes('opencode_session'));
  const gpt = terminalJob('gpt', room, 'http://x', dir);
  assert.ok(gpt.args.at(-1).includes(room.name) && gpt.args.some(a => a.includes('"--agent","gpt"')));
});
