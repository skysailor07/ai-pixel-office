import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {mobileApp} from '../src/mobile.mjs';

test('mobile access, room isolation and identity', async t => {
  const listen = async app => {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return 'http://127.0.0.1:' + server.address().port;
  };
  const mock = express();
  mock.use(express.json());
  let sent;
  mock.post('/api/speak', (req, res) => {
    sent = req.body;
    res.json({message:{id:9}});
  });
  mock.get('/api/state',(req,res) => res.json({
    room:{id:req.query.roomId}, rooms:[{id:'room-1', name:'Test', projectPath:'private'}],
    messages:[{id:9,text:'hello'}], agents:{}, whiteboard:'private'
  }));
  const hosts = [];
  const url = await listen(mobileApp({login:'owner',hosts,backend:await listen(mock)}));
  hosts.push(new URL(url).host);
  const headers = {'Tailscale-User-Login':'owner'};
  const chat = url + '/chat/room-1';
  assert.equal((await fetch(chat)).status,403);
  assert.equal((await fetch(chat,{headers:{'Tailscale-User-Login':'other'}})).status,403);
  for (const path of ['/api/state','/mcp','/api/rooms','/src/server.mjs'])
    assert.equal((await fetch(url+path,{headers})).status,404);
  const state = await (await fetch(chat,{headers})).json();
  assert.equal(state.messages[0].text,'hello');
  assert.ok(!JSON.stringify(state).includes('private'));
  const post = origin => fetch(chat, {
    method:'POST',headers:{...headers,origin,'Content-Type':'application/json','X-Office':'mobile'},
    body:JSON.stringify({message:'@gpt 測試',agentId:'claude',roomId:'lobby'})
  });
  assert.equal((await post('http://other')).status,403);
  assert.equal(sent,undefined);
  assert.equal((await post(url)).status,200);
  assert.deepEqual(sent,{message:'@gpt 測試',roomId:'room-1',agentId:'you'});
  const answer = replyTo => fetch(chat, {
    method:'POST',headers:{...headers,origin:url,'Content-Type':'application/json','X-Office':'mobile'},
    body:JSON.stringify({message:'好',replyTo})
  });
  assert.equal((await answer('9')).status,400);
  assert.equal((await answer(9)).status,200);
  assert.deepEqual(sent,{message:'好',replyTo:9,roomId:'room-1',agentId:'you'});
});

test('pictures use opaque ids and keep the same access rules', async t => {
  const listen = async app => {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return 'http://127.0.0.1:' + server.address().port;
  };
  const mock = express();
  let sent, stored;
  mock.post('/api/images', express.raw({type:'image/*'}), (req, res) => { stored = req.body; res.json({path:'C:\\private\\a.jpg'}); });
  mock.post('/api/speak', express.json(), (req, res) => { sent = req.body; res.json({message:{id:9}}); });
  mock.get('/api/messages/:id/images/:n', (req, res) => req.params.id === '9' ? res.type('image/png').send(Buffer.from('pic')) : res.type('html').send('<b>'));
  const hosts = [], url = await listen(mobileApp({login:'owner', hosts, backend:await listen(mock)}));
  hosts.push(new URL(url).host);
  const headers = {'Tailscale-User-Login':'owner'}, own = {...headers, origin:url, 'X-Office':'mobile'};
  const upload = more => fetch(url + '/image', {method:'POST', body:Buffer.from('jpeg'), headers:{...own, 'Content-Type':'image/jpeg', ...more}});
  assert.equal((await upload({origin:'http://other'})).status, 403);
  assert.equal((await upload({'Content-Type':'text/plain'})).status, 403);
  assert.equal(stored, undefined);
  const text = await (await upload()).text(), {id} = JSON.parse(text);
  assert.ok(!text.includes('private') && stored.toString() === 'jpeg');
  const say = body => fetch(url + '/chat/room-1', {method:'POST', headers:{...own, 'Content-Type':'application/json'}, body:JSON.stringify(body)});
  assert.equal((await say({message:'', images:['C:\\Windows\\x.png']})).status, 400);
  assert.equal((await say({message:'', images:[]})).status, 400);
  assert.equal((await say({message:'', images:[id]})).status, 200);
  assert.deepEqual(sent.images, ['C:\\private\\a.jpg']);
  assert.equal((await fetch(url + '/image/9/0')).status, 403);
  assert.equal(await (await fetch(url + '/image/9/0', {headers})).text(), 'pic');
  assert.equal((await fetch(url + '/image/8/0', {headers})).status, 404);
  assert.equal((await fetch(url + '/image/9/..%2f..', {headers})).status, 400);
});

test('the phone can rename a room and invite AIs, nothing more', async t => {
  const listen = async app => {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return 'http://127.0.0.1:' + server.address().port;
  };
  const mock = express();
  mock.use(express.json());
  const rooms = [{id:'lobby',name:'大廳',projectPath:''}, {id:'room-1',name:'Game',projectPath:'C:\\private'}];
  const calls = [];
  mock.get('/api/state', (req, res) => res.json({room:{id:req.query.roomId}, rooms, messages:[], agents:{}}));
  mock.get('/api/rooms', (_req, res) => res.json({rooms}));
  mock.patch('/api/rooms/:id', (req, res) => { calls.push(['name', req.params.id, req.body]); res.json({room:{id:req.params.id, name:req.body.name, projectPath:'C:\\private'}}); });
  mock.post('/api/rooms/:id/sessions', (req, res) => { calls.push(['sessions', req.params.id, req.body]); res.json({}); });
  mock.delete('/api/rooms/:id', (req, res) => { calls.push(['delete']); res.json({}); });
  const hosts = [], url = await listen(mobileApp({login:'owner', hosts, backend:await listen(mock)}));
  hosts.push(new URL(url).host);
  const headers = {'Tailscale-User-Login':'owner'};
  const post = (route, body, more = {}) => fetch(url + route, {method:'POST', body:JSON.stringify(body),
    headers:{...headers, origin:url, 'Content-Type':'application/json', 'X-Office':'mobile', ...more}});
  const state = async id => (await fetch(url + '/chat/' + id, {headers})).json();
  assert.equal((await state('room-1')).canInvite, true);
  assert.equal((await state('lobby')).canInvite, false);
  assert.ok(!JSON.stringify(await state('room-1')).includes('private'));
  assert.equal((await post('/rooms/room-1/name', {name:'x'}, {origin:'http://other'})).status, 403);
  assert.equal((await post('/rooms/room-1/sessions', {tools:['gpt']}, {'Tailscale-User-Login':'other'})).status, 403);
  for (const name of [undefined, 5, ' ', 'x'.repeat(41)]) assert.equal((await post('/rooms/room-1/name', {name})).status, 400);
  assert.equal((await post('/rooms/room-1%2f..%2flobby/name', {name:'x'})).status, 400);
  assert.equal((await post('/rooms/lobby/name', {name:'game'})).status, 409);
  for (const tools of [undefined, [], ['cmd'], 'gpt']) assert.equal((await post('/rooms/room-1/sessions', {tools})).status, 400);
  assert.equal((await post('/rooms/lobby/sessions', {tools:['gpt']})).status, 400);
  await fetch(url + '/rooms/room-1', {method:'DELETE', headers:{...headers, origin:url, 'X-Office':'mobile'}});
  assert.deepEqual(calls, []);
  assert.deepEqual(await (await post('/rooms/room-1/name', {name:' GAME '})).json(), {id:'room-1', name:'GAME'});
  assert.equal((await post('/rooms/room-1/sessions', {tools:['gpt']})).status, 200);
  for (let i = 0; i < 40 && calls.length < 2; i++) await new Promise(r => setTimeout(r, 25));
  assert.deepEqual(calls, [['name', 'room-1', {name:'GAME'}], ['sessions', 'room-1', {tools:['gpt']}]]);
});

test('rooms for project folders stay inside the home folder', async t => {
  const listen = async app => {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return 'http://127.0.0.1:' + server.address().port;
  };
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pocket-')));
  t.after(() => fs.rmSync(top, {recursive:true, force:true}));
  const home = path.join(top, 'home');
  for (const dir of ['home/Desktop/新專案', 'home/Desktop/used', 'home/.ssh', 'home/AppData', 'outside/secret'])
    fs.mkdirSync(path.join(top, dir), {recursive:true});
  fs.writeFileSync(path.join(home, 'Desktop', 'private.txt'), 'x');
  fs.symlinkSync(path.join(top, 'outside'), path.join(home, 'Desktop', 'link'), 'junction');
  const mock = express();
  mock.use(express.json());
  const made = [];
  let started;
  mock.post('/api/rooms/room-2/sessions', (req, res) => { started = req.body; res.json({}); });
  mock.get('/api/rooms', (_req, res) => res.json({rooms:[{id:'lobby',name:'大廳',projectPath:''},
    {id:'room-1',name:'Used',projectPath:path.join(home,'Desktop','used')}]}));
  mock.post('/api/rooms', (req, res) => { made.push(req.body); res.json({room:{id:'room-2'}}); });
  const hosts = [], url = await listen(mobileApp({login:'owner', hosts, home, backend:await listen(mock)}));
  hosts.push(new URL(url).host);
  const headers = {'Tailscale-User-Login':'owner'};
  const look = where => fetch(url + '/folders?in=' + encodeURIComponent(where), {headers});
  assert.equal((await fetch(url + '/folders')).status, 403);
  assert.deepEqual((await (await look('')).json()).folders, ['Desktop']);
  const desktop = await look('Desktop'), text = await desktop.text();
  assert.deepEqual(new Set(JSON.parse(text).folders), new Set(['新專案', 'used']));
  assert.ok(!text.includes('private') && !text.includes('pocket-'));
  assert.equal((await (await look('Desktop/used')).json()).room, 'room-1');
  for (const bad of ['..', '../outside', 'Desktop/../../outside', 'Desktop\\..\\..', 'C:/', 'Desktop/link',
    'Desktop/link/secret', '.ssh', 'appdata', 'Desktop/private.txt', 'Desktop/none'])
    assert.equal((await look(bad)).status, 400, bad);
  const add = (body, more = {}) => fetch(url + '/folders', {method:'POST', body:JSON.stringify(body),
    headers:{...headers, origin:url, 'Content-Type':'application/json', 'X-Office':'mobile', ...more}});
  assert.equal((await add({in:'Desktop/新專案', name:'a'}, {origin:'http://other'})).status, 403);
  for (const bad of [{in:'', name:'a'}, {name:'a'}, {in:'../outside', name:'a'}, {in:'Desktop/link', name:'a'},
    {in:'Desktop/新專案', name:' '}, {in:'Desktop/新專案', name:'x'.repeat(41)}])
    assert.equal((await add(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await add({in:'Desktop/新專案', name:'used'})).status, 409);
  assert.deepEqual(await (await add({in:'Desktop/used', name:'again'})).json(), {id:'room-1'});
  assert.deepEqual(made, []);
  assert.deepEqual(await (await add({in:'Desktop/新專案', name:' 新專案 '})).json(), {id:'room-2'});
  assert.deepEqual(made, [{name:'新專案', projectPath:path.join(home,'Desktop','新專案')}]);
  assert.equal(started, undefined);
  assert.equal((await add({in:'Desktop/新專案', name:'b', tools:['cmd']})).status, 400);
  assert.equal((await add({in:'Desktop/新專案', name:'b', tools:['gpt']})).status, 200);
  for (let i = 0; i < 40 && !started; i++) await new Promise(r => setTimeout(r, 25));
  assert.deepEqual(started, {tools:['gpt']});
});

test('the phone can read and open AI conversations without seeing where they live', async t => {
  const listen = async app => {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return 'http://127.0.0.1:' + server.address().port;
  };
  const mock = express();
  const opened = [];
  let messages = Array.from({length:100}, (_, i) => ({role:'user', text:'m' + i, time:i, extra:'private'}));
  mock.get('/api/sessions', (_req, res) => res.json({ok:true, errors:['Codex：C:\\private\\db'], sessions:[
    {tool:'claude', id:'a-1', title:'T', cwd:'C:\\private\\game', status:'running', where:'terminal', updated:5, pid:77, host:'local_private'}]}));
  mock.get('/api/sessions/:tool/:id/messages', (_req, res) => res.json({ok:true, messages}));
  mock.post('/api/sessions/:tool/:id/open', (req, res) => {
    opened.push(req.params.tool + '/' + req.params.id);
    if (req.params.id === 'gone') return res.status(400).json({ok:false, error:'找不到這個對話'});
    res.json({ok:true, opened:true});
  });
  const hosts = [], url = await listen(mobileApp({login:'owner', hosts, backend:await listen(mock)}));
  hosts.push(new URL(url).host);
  const headers = {'Tailscale-User-Login':'owner'}, get = route => fetch(url + route, {headers});
  for (const route of ['/sessions', '/sessions/claude/a-1']) assert.equal((await fetch(url + route)).status, 403);
  assert.deepEqual(await (await get('/sessions')).json(), {errors:['Codex'],
    sessions:[{tool:'claude', id:'a-1', title:'T', folder:'game', status:'running', where:'terminal', updated:5}]});
  const talk = await (await get('/sessions/claude/a-1')).json();
  assert.equal(talk.messages.length, 80);
  assert.deepEqual(talk.messages.at(-1), {role:'user', text:'m99', time:99});
  assert.equal((await get('/sessions/claude/a-1?have=' + talk.version)).status, 204);
  messages = [...messages, {role:'assistant', text:'new', time:200}];
  assert.equal((await get('/sessions/claude/a-1?have=' + talk.version)).status, 200);
  for (const bad of ['/sessions/cmd/a-1', '/sessions/toString/a-1', '/sessions/claude/..%2f..%2frooms', '/sessions/claude/a%20b'])
    assert.equal((await get(bad)).status, 400, bad);
  const open = (route, more = {}) => fetch(url + route, {method:'POST', body:'{}',
    headers:{...headers, origin:url, 'Content-Type':'application/json', 'X-Office':'mobile', ...more}});
  assert.equal((await open('/sessions/claude/a-1/open', {origin:'http://other'})).status, 403);
  assert.equal((await open('/sessions/cmd/a-1/open')).status, 400);
  assert.deepEqual(opened, []);
  assert.equal((await open('/sessions/claude/a-1/open')).status, 200);
  const failed = await open('/sessions/codex/gone/open');
  assert.equal(failed.status, 409);
  assert.deepEqual(await failed.json(), {error:'找不到這個對話'});
  assert.deepEqual(opened, ['claude/a-1', 'codex/gone']);
});
