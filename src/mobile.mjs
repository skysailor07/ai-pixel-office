import express from 'express';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const office = 'http://127.0.0.1:3456';
const tools = ['claude', 'gpt', 'gemini', 'opencode'];
const sessionApps = { antigravity: 1, claude: 1, codex: 1, opencode: 1 };
const maxImage = 20 * 1024 * 1024;
const roomPattern = /^(lobby|room-[0-9]+)$/;

const hidden = name => /^[.$]/.test(name) || /^(appdata|node_modules)$/i.test(name);
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** The phone may only look at ordinary folders inside the user's own home folder. Returns null for anything else. */
async function insideHome(home, place) {
  if (typeof place !== 'string' || place.length > 1000 || /[\\:\0]/.test(place)) return null;
  const parts = place.split('/').filter(Boolean);
  if (parts.some(hidden)) return null;
  try {
    const base = await fs.realpath(home);
    const full = path.join(base, ...parts);
    // A link that leads somewhere else resolves to a different path.
    if (!samePath(await fs.realpath(full), full) || !(await fs.stat(full)).isDirectory()) return null;
    return { full, parts };
  } catch { return null; }
}

export function mobileApp({ login, hosts, backend = office, home = os.homedir() }) {
  const app = express();
  // Uploaded pictures by a random name, so the phone never handles paths on the computer.
  const uploads = new Map();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    });
    if (!login || req.get('Tailscale-User-Login') !== login || !hosts.includes(req.get('host')))
      return res.status(403).send('請使用與辦公室電腦相同的 Tailscale 帳號。');
    if (req.method === 'POST' && (req.get('origin') !== 'http://' + req.get('host') ||
        !req.is(req.path === '/image' ? 'image/*' : 'application/json') || req.get('X-Office') !== 'mobile')) return res.sendStatus(403);
    next();
  });
  app.use(express.static(path.join(root, 'mobile'), { redirect: false }));
  app.use(express.json({ limit: '32kb' }));
  async function request(route, data, type = 'application/json', wait = 5000, method = data ? 'POST' : 'GET') {
    const result = await fetch(backend + route, {
      method, redirect: 'error', signal: AbortSignal.timeout(wait),
      headers: { 'Content-Type': type }, body: Buffer.isBuffer(data) ? data : JSON.stringify(data)
    });
    if (!result.ok) throw Object.assign(new Error(), { status: result.status, ...(await result.json().then(({ error, unsure }) => ({ reason: error, unsure }), () => null)) });
    return result.json();
  }
  app.get('/chat/:room', async (req, res) => {
    if (!roomPattern.test(req.params.room)) return res.sendStatus(400);
    const state = await request('/api/state?roomId=' + req.params.room);
    res.json({
      canReply: true,
      canAddRoom: true,
      canRename: true,
      canSessions: true,
      canInvite: Boolean(state.rooms.find(r => r.id === state.room.id)?.projectPath),
      rooms: state.rooms.map(({id, name, lastMessageId}) => ({id, name, lastMessageId})),
      messages: state.messages.map(({id, senderId, senderName, timestamp, text, replyTo}) =>
        ({id, senderId, senderName, timestamp, text, replyTo})),
      people: Object.values(state.agents).filter(a => a.here).map(a => ({
        id: a.id, name: a.name, presence: a.presence, typing: a.typingRoom === state.room.id
      }))
    });
  });
  app.post('/chat/:room', async (req, res) => {
    const { message, replyTo, images = [] } = req.body ?? {};
    if (!roomPattern.test(req.params.room) || typeof message !== 'string' ||
        !Array.isArray(images) || images.length > 6 || !images.every(i => uploads.has(i)) ||
        !message.trim() && !images.length || message.length > 4000 ||
        (replyTo !== undefined && !Number.isSafeInteger(replyTo))) return res.sendStatus(400);
    const result = await request('/api/speak', { roomId: req.params.room, agentId: 'you', message, replyTo,
      ...(images.length && { images: images.map(i => uploads.get(i)) }) });
    for (const i of images) uploads.delete(i);
    res.json({ id: result.message.id });
  });
  app.post('/image', express.raw({ type: 'image/*', limit: maxImage }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.sendStatus(400);
    const saved = await request('/api/images', req.body, 'image/jpeg', 20000), id = randomUUID();
    uploads.set(id, saved.path);
    if (uploads.size > 100) uploads.delete(uploads.keys().next().value);
    res.json({ id });
  });
  async function picture(route, res) {
    const found = await fetch(backend + route, { redirect: 'error', signal: AbortSignal.timeout(15000) });
    const type = found.headers.get('content-type');
    if (!found.ok || !/^image\/(png|jpeg|gif|webp)$/.test(type)) return res.sendStatus(404);
    res.set({ 'Content-Type': type, 'Cache-Control': 'private, max-age=86400' }).send(Buffer.from(await found.arrayBuffer()));
  }
  app.get('/image/:message/:index', async (req, res) => {
    if (![req.params.message, req.params.index].every(n => /^[0-9]{1,9}$/.test(n))) return res.sendStatus(400);
    await picture(`/api/messages/${req.params.message}/images/${req.params.index}`, res);
  });
  const sameName = (r, name) => [r.id, r.name].some(n => n.toLowerCase() === name.toLowerCase());
  app.post('/rooms/:room/name', async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!roomPattern.test(req.params.room) || !name || name.length > 40) return res.sendStatus(400);
    const { rooms } = await request('/api/rooms');
    if (rooms.some(r => r.id !== req.params.room && sameName(r, name))) return res.sendStatus(409);
    const { room } = await request('/api/rooms/' + req.params.room, { name }, undefined, undefined, 'PATCH');
    res.json({ id: room.id, name: room.name });
  });
  app.post('/rooms/:room/sessions', async (req, res) => {
    const { tools: start = [], helpers = [] } = req.body ?? {};
    if (!roomPattern.test(req.params.room) || !Array.isArray(start) || !Array.isArray(helpers) ||
        !start.length && !helpers.length || ![...start, ...helpers].every(t => tools.includes(t))) return res.sendStatus(400);
    const { rooms } = await request('/api/rooms');
    if (!rooms.find(r => r.id === req.params.room)?.projectPath) return res.sendStatus(400);
    startSessions(req.params.room, start, helpers);
    res.json({ started: true });
  });
  // Opening apps takes a while; how it went shows up as a message in the room.
  const startSessions = (id, start, helpers = []) =>
    void request(`/api/rooms/${id}/sessions`, { tools: start, ...(helpers.length && { helpers }) }, undefined, 120000).catch(() => {});
  const roomFor = (rooms, folder) => rooms.find(r => r.projectPath && samePath(r.projectPath, folder));
  app.get('/folders', async (req, res) => {
    const place = await insideHome(home, req.query.in ?? '');
    if (!place) return res.sendStatus(400);
    const [entries, { rooms }] = await Promise.all([
      fs.readdir(place.full, { withFileTypes: true }).catch(() => []), request('/api/rooms')]);
    res.json({
      in: place.parts.join('/'),
      room: roomFor(rooms, place.full)?.id ?? null,
      folders: entries.filter(e => e.isDirectory() && !hidden(e.name)).map(e => e.name)
        .sort((a, b) => a.localeCompare(b, 'zh-TW', { numeric: true }))
    });
  });
  app.post('/folders', async (req, res) => {
    const place = await insideHome(home, req.body?.in);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const start = req.body?.tools ?? [];
    if (!Array.isArray(start) || !start.every(t => tools.includes(t))) return res.sendStatus(400);
    if (!place?.parts.length || !name || name.length > 40) return res.sendStatus(400);
    const { rooms } = await request('/api/rooms');
    if (rooms.some(r => sameName(r, name))) return res.sendStatus(409);
    const { room } = await request('/api/rooms', { name, projectPath: place.full });
    if (start.length) startSessions(room.id, start);
    res.json({ id: room.id });
  });
  // The AI conversations of every app on the computer. Full paths and process numbers stay there.
  app.get('/sessions', async (_req, res) => {
    const { sessions, errors } = await request('/api/sessions', undefined, undefined, 15000);
    res.json({
      sessions: sessions.map(({ tool, id, title, cwd, status, where, updated, send, move }) =>
        ({ tool, id, title, folder: path.win32.basename(cwd), status, where, updated, send, move })),
      errors: errors.map(e => e.split('：')[0])
    });
  });
  const sessionRoute = ({ tool, id }) => Object.hasOwn(sessionApps, tool) && /^[A-Za-z0-9_-]{1,100}$/.test(id) && `/api/sessions/${tool}/${id}`;
  app.get('/sessions/:tool/:id', async (req, res) => {
    const route = sessionRoute(req.params);
    if (!route) return res.sendStatus(400);
    const all = (await request(route + '/messages', undefined, undefined, 15000)).messages;
    const messages = all.slice(-80).map(({ role, text, time, images }) => ({ role, text, time, ...(images?.length && { images }) }));
    // The page asks every few seconds, so only send a conversation again when it changed.
    const version = createHash('sha1').update(JSON.stringify(messages)).digest('hex');
    if (req.query.have === version) return res.sendStatus(204);
    res.json({ version, messages });
  });
  app.get('/sessions/:tool/:id/images/:key', async (req, res) => {
    const route = sessionRoute(req.params);
    if (!route || !/^[A-Za-z0-9_-]{1,100}\.[0-9]{1,3}$/.test(req.params.key)) return res.sendStatus(400);
    await picture(`${route}/images/${req.params.key}`, res);
  });
  app.post('/sessions/:tool/:id/open', async (req, res) => {
    const route = sessionRoute(req.params);
    if (!route) return res.sendStatus(400);
    try {
      const { note } = await request(route + '/open', {}, undefined, 100000);
      res.json({ opened: true, note });
    } catch (error) {
      if (!error.reason) throw error;
      res.status(409).json({ error: error.reason });
    }
  });
  app.post('/sessions/:tool/:id/move', async (req, res) => {
    const route = sessionRoute(req.params);
    if (!route) return res.sendStatus(400);
    try {
      const { note } = await request(route + '/move', {}, undefined, 60000);
      res.json({ note });
    } catch (error) {
      if (!error.reason) throw error;
      res.status(409).json({ error: error.reason });
    }
  });
  app.post('/sessions/:tool/:id/send', async (req, res) => {
    const route = sessionRoute(req.params), { text, requestId, images = [] } = req.body ?? {};
    if (!route || typeof text !== 'string' || !Array.isArray(images) || images.length > 6 || !images.every(i => typeof i === 'string') ||
        !text.trim() && !images.length || text.length > 4000 ||
        typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(requestId)) return res.sendStatus(400);
    // The names are kept after sending: a phone that lost the answer asks again with the same ones.
    if (!images.every(i => uploads.has(i))) return res.sendStatus(410);
    try {
      const { state, note } = await request(route + '/send', { text, requestId, ...(images.length && { images: images.map(i => uploads.get(i)) }) }, undefined, 150000);
      res.json({ state, note });
    } catch (error) {
      if (!error.reason) throw error;
      res.status(409).json({ error: error.reason, unsure: Boolean(error.unsure) });
    }
  });
  app.use((_req, res) => res.sendStatus(404));
  app.use((error, _req, res, _next) => res.sendStatus(error.status === 400 ? 400 : 503));
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const status = JSON.parse(execFileSync('tailscale.exe', ['status', '--json'], {encoding:'utf8'}));
  const login = status.User?.[status.Self.UserID]?.LoginName;
  if (!login || status.BackendState !== 'Running') throw Error('請先登入 Tailscale');
  const dns = status.Self.DNSName.replace(/\.$/, '');
  const hosts = [dns, dns.split('.')[0], status.Self.TailscaleIPs[0]].map(h => h + ':8787');
  const health = await (await fetch(office + '/api/health', {signal:AbortSignal.timeout(4000)})).json();
  if (path.resolve(health.projectRoot) !== path.resolve(root)) throw Error('請先啟動本專案的辦公室');
  mobileApp({login, hosts}).listen(3457, '127.0.0.1', () => console.log('Mobile gateway ready'));
}
