import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { LOBBY_ID, OfficeState } from './office-state.mjs';
import { registerOfficeTools } from './mcp-tools.mjs';
import { MAX_IMAGE_BYTES, imagesIn, readImage, saveImage, withImages } from './images.mjs';
import { createSessions } from './sessions.mjs';
import { createSessionList } from './session-list.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.resolve(process.env.OFFICE_DATA || path.join(ROOT_DIR, 'data'));

const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '127.0.0.1';

const office = new OfficeState(DATA_DIR);
const sessions = createSessions({ office, url: `http://127.0.0.1:${PORT}`, dataDir: DATA_DIR });
const sessionList = createSessionList({ dataDir: DATA_DIR });
const app = express();

// The office can start programs, so web pages from elsewhere must not reach it, not even by pointing a domain here.
const localHosts = new Set(['127.0.0.1', 'localhost', HOST].map((h) => `${h}:${PORT}`));
const isLocal = (req) => {
  const { host, origin } = req.headers;
  return localHosts.has(host) && (!origin || [...localHosts].some((h) => origin === `http://${h}`));
};
app.use((req, res, next) => (isLocal(req) ? next() : res.status(403).json({ ok: false, error: 'Local access only.' })));
app.use(express.json({ limit: '2mb' }));
app.use(express.static(PUBLIC_DIR));

// Local in-process backend adapter for Streamable HTTP MCP
const localBackend = {
  joinOffice: async (id, opts) => office.joinOffice(id, opts),
  getState: async (opts) => office.getSnapshot(opts),
  moveAgent: async (id, opts) => office.moveAgent(id, opts),
  setStatus: async (id, opts) => office.setStatus(id, opts),
  speak: async (id, { images, ...opts }) => office.speak(id, { ...opts, message: await withImages(opts.message, images) }),
  viewImage: async (opts) => viewImage(opts),
  opencode: async (id, opts) => sessions.opencode(id, opts),
  waitForMessages: async (opts) => office.waitForMessages(opts),
  updateWhiteboard: async (id, opts) => office.updateWhiteboard(id, opts),
  manageTasks: async (id, opts) => office.manageTasks(id, opts),
  listRooms: async () => office.listRooms(),
  createRoom: async (opts) => office.createRoom(opts),
};

async function viewImage({ messageId, index = 0 }) {
  const files = imagesIn(office.findMessage(messageId).msg.text);
  if (!files[index]) throw new Error(`Message #${messageId} has ${files.length} image(s).`);
  return { path: files[index], ...(await readImage(files[index])) };
}

// --- REST API (used by mcp-stdio.mjs & browser) ---
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, projectRoot: ROOT_DIR, port: PORT });
});

app.get('/api/state', (req, res) => {
  try {
    const { sinceMessageId, roomId, agentId } = req.query;
    res.json(office.getSnapshot({ sinceMessageId: Number(sinceMessageId || 0), roomId, agentId }));
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/rooms', (_req, res) => {
  res.json({ ok: true, rooms: office.listRooms() });
});

app.post('/api/rooms', (req, res) => {
  try {
    const { name, projectPath } = req.body || {};
    res.json({ ok: true, room: office.createRoom({ name, projectPath }) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.patch('/api/rooms/:id', (req, res) => {
  try {
    res.json({ ok: true, room: office.renameRoom(req.params.id, req.body?.name) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/rooms/:id', (req, res) => {
  try {
    res.json({ ok: true, room: office.deleteRoom(req.params.id) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/rooms/:id/sessions', async (req, res) => {
  try {
    const { tools = [], helpers = [] } = req.body || {};
    if (!Array.isArray(tools) || !Array.isArray(helpers)) throw new Error('tools and helpers must be lists.');
    res.json({ ok: true, results: await sessions.launch(req.params.id, tools, helpers) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/rooms/:id/connect', (req, res) => {
  try {
    res.json({ ok: true, ...sessions.connect(req.params.id) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/opencode', async (req, res) => {
  try {
    const { agentId, action, sessionId, text, roomId } = req.body || {};
    res.json({ ok: true, result: await sessions.opencode(agentId, { action, sessionId, text, roomId }) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// Every AI conversation on this computer, whichever app it lives in.
app.get('/api/sessions', async (req, res) => {
  try {
    const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 24 * 30);
    res.json({ ok: true, ...(await sessionList.list(hours)) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/sessions/:tool/:id/messages', (req, res) => {
  try {
    res.json({ ok: true, messages: sessionList.messages(req.params.tool, req.params.id) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// Only pictures that are part of that conversation, named by their place in it and never by a path.
app.get('/api/sessions/:tool/:id/images/:key', async (req, res) => {
  try {
    const { bytes, mimeType } = await sessionList.picture(req.params.tool, req.params.id, req.params.key);
    res.set({ 'Content-Type': mimeType, 'X-Content-Type-Options': 'nosniff' }).send(bytes);
  } catch {
    res.status(404).json({ ok: false, error: '找不到這張圖片。' });
  }
});

app.post('/api/sessions/:tool/:id/open', async (req, res) => {
  try {
    res.json({ ok: true, ...(await sessionList.open(req.params.tool, req.params.id)) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/sessions/:tool/:id/move', async (req, res) => {
  try {
    res.json({ ok: true, ...(await sessionList.move(req.params.tool, req.params.id)) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/sessions/:tool/:id/send', async (req, res) => {
  try {
    const { text, requestId, images } = req.body || {};
    res.json({ ok: true, ...(await sessionList.send(req.params.tool, req.params.id, { text, requestId, images })) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message, unsure: Boolean(err.unsure) });
  }
});

// Pictures: upload one to get a path to attach, or read one that is attached to a message.
app.post('/api/images', express.raw({ type: 'image/*', limit: MAX_IMAGE_BYTES }), async (req, res) => {
  try {
    res.json({ ok: true, path: await saveImage(DATA_DIR, req.body) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/messages/:id/images/:index', async (req, res) => {
  try {
    const { bytes, mimeType } = await viewImage({ messageId: req.params.id, index: Number(req.params.index) });
    res.set({ 'Content-Type': mimeType, 'X-Content-Type-Options': 'nosniff' }).send(bytes);
  } catch (err) {
    res.status(404).json({ ok: false, error: err.message });
  }
});

app.post('/api/join', (req, res) => {
  try {
    const { agentId, displayName, role, roomId, auto } = req.body || {};
    res.json({ ok: true, agent: office.joinOffice(agentId, { displayName, role, roomId, auto: auto === true }) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/move', (req, res) => {
  try {
    const { agentId, zone, x, y, facing, roomId } = req.body || {};
    res.json({ ok: true, agent: office.moveAgent(agentId, { zone, x, y, facing, roomId }) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/status', (req, res) => {
  try {
    const { agentId, status, detail } = req.body || {};
    res.json({ ok: true, agent: office.setStatus(agentId, { status, detail }) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/speak', async (req, res) => {
  try {
    const { agentId, message, replyTo, roomId, images } = req.body || {};
    res.json({ ok: true, message: await localBackend.speak(agentId, { message, replyTo, roomId, images }) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/wait', async (req, res) => {
  try {
    const { sinceMessageId, timeoutSeconds, mentionOnly, agentId, roomId } = req.body || {};
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const result = await office.waitForMessages({
      sinceMessageId,
      timeoutSeconds,
      mentionOnly,
      agentId,
      roomId,
      signal: gone.signal,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/whiteboard', (req, res) => {
  try {
    const { agentId, content, mode, roomId } = req.body || {};
    res.json({ ok: true, whiteboard: office.updateWhiteboard(agentId, { content, mode, roomId }) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/tasks', (req, res) => {
  try {
    const { agentId, action, taskId, title, assignee, status, notes, roomId } = req.body || {};
    const result = office.manageTasks(agentId, {
      action,
      taskId,
      title,
      assignee,
      status,
      notes,
      roomId,
    });
    res.json({ ok: true, result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// --- Streamable HTTP MCP Endpoint (/mcp) ---
// Stateless per-request transport so any HTTP-capable MCP client can connect directly
// Example: http://127.0.0.1:3456/mcp?agent=gemini
app.post('/mcp', async (req, res) => {
  const defaultAgent = req.query.agent ? String(req.query.agent) : null;
  const server = new McpServer({
    name: 'ai-pixel-office',
    version: '1.0.0',
  });
  registerOfficeTools(server, localBackend, defaultAgent);

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });

  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: err.message || 'Internal MCP server error' },
        id: null,
      });
    }
  }
});

app.get('/mcp', (_req, res) => {
  res.status(405).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Use POST /mcp for Streamable HTTP MCP requests.' },
    id: null,
  });
});

// --- HTTP + WebSocket Server ---
const httpServer = http.createServer(app);
const wss = new WebSocketServer({ server: httpServer, path: '/ws', verifyClient: ({ req }) => isLocal(req) });

// Each browser or desktop window watches one room; clients that never pick one stay in the lobby.
const stateMessage = (type, roomId, extra = {}) =>
  JSON.stringify({ type, state: office.getSnapshot({ roomId }), ...extra });

wss.on('connection', (ws) => {
  ws.roomId = LOBBY_ID;
  ws.send(stateMessage('init', ws.roomId, { meta: { projectRoot: ROOT_DIR, port: PORT } }));

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      const roomId = msg.roomId || ws.roomId;
      if (msg.type === 'room') {
        ws.roomId = office.getRoom(msg.roomId).id;
        office.joinOffice('you', { roomId: ws.roomId });
      } else if (msg.type === 'typing') {
        office.setTyping('you', roomId, Boolean(msg.typing));
      } else if (msg.type === 'move') {
        office.moveAgent(msg.agentId || 'you', {
          zone: msg.zone,
          x: msg.x,
          y: msg.y,
          facing: msg.facing,
          roomId,
        });
      } else if (msg.type === 'speak') {
        office.speak(msg.agentId || 'you', {
          message: msg.message,
          replyTo: msg.replyTo ?? null,
          roomId,
        });
      } else if (msg.type === 'status') {
        office.setStatus(msg.agentId || 'you', {
          status: msg.status,
          detail: msg.detail,
        });
      } else if (msg.type === 'whiteboard') {
        office.updateWhiteboard(msg.agentId || 'you', {
          content: msg.content,
          mode: msg.mode || 'replace',
          roomId,
        });
      } else if (msg.type === 'task') {
        office.manageTasks(msg.agentId || 'you', { ...msg, roomId });
      }
    } catch (err) {
      ws.send(JSON.stringify({ type: 'error', error: err.message }));
    }
  });
});

office.on('room_deleted', (id) => {
  for (const client of wss.clients) {
    if (client.roomId === id) client.roomId = LOBBY_ID;
  }
});

office.on('change', (type) => {
  const byRoom = new Map();
  for (const client of wss.clients) {
    if (client.readyState !== 1) continue;
    if (!byRoom.has(client.roomId)) byRoom.set(client.roomId, stateMessage(type, client.roomId));
    client.send(byRoom.get(client.roomId));
  }
});

setInterval(() => office.refreshPresence(), 2000).unref();

httpServer.listen(PORT, HOST, () => {
  console.log(`AI Pixel Office running at http://${HOST}:${PORT}`);
  console.log(`Streamable HTTP MCP endpoint: http://${HOST}:${PORT}/mcp`);
});
