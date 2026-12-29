#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerOfficeTools } from './mcp-tools.mjs';

function parseArgs(argv) {
  const args = { agent: process.env.OFFICE_AGENT || null, room: process.env.OFFICE_ROOM || null, url: process.env.OFFICE_URL || 'http://127.0.0.1:3456' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--agent' && argv[i + 1]) {
      args.agent = argv[++i];
    } else if (a.startsWith('--agent=')) {
      args.agent = a.slice('--agent='.length);
    } else if (a === '--room' && argv[i + 1]) {
      args.room = argv[++i];
    } else if (a.startsWith('--room=')) {
      args.room = a.slice('--room='.length);
    } else if (a === '--url' && argv[i + 1]) {
      args.url = argv[++i];
    } else if (a.startsWith('--url=')) {
      args.url = a.slice('--url='.length);
    }
  }
  return args;
}

const { agent: defaultAgent, room: defaultRoom, url: baseUrl } = parseArgs(process.argv.slice(2));
const cleanBaseUrl = baseUrl.replace(/\/+$/, '');

async function apiRequest(endpoint, options = {}) {
  let res;
  try {
    res = await fetch(`${cleanBaseUrl}${endpoint}`, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
  } catch (err) {
    throw new Error(
      `Cannot reach AI Pixel Office server at ${cleanBaseUrl}. Start it first with "npm start". (${err.message})`,
    );
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status} from ${endpoint}`);
  }
  return data;
}

const remoteBackend = {
  joinOffice: async (agentId, { displayName, role, roomId, auto }) => {
    const res = await apiRequest('/api/join', {
      method: 'POST',
      body: JSON.stringify({ agentId, displayName, role, roomId, auto }),
    });
    return res.agent;
  },
  getState: async ({ sinceMessageId = 0, roomId, agentId }) => {
    const query = new URLSearchParams({ sinceMessageId: String(sinceMessageId) });
    if (roomId) query.set('roomId', roomId);
    if (agentId) query.set('agentId', agentId);
    return apiRequest(`/api/state?${query}`);
  },
  moveAgent: async (agentId, { zone, x, y, facing, roomId }) => {
    const res = await apiRequest('/api/move', {
      method: 'POST',
      body: JSON.stringify({ agentId, zone, x, y, facing, roomId }),
    });
    return res.agent;
  },
  setStatus: async (agentId, { status, detail }) => {
    const res = await apiRequest('/api/status', {
      method: 'POST',
      body: JSON.stringify({ agentId, status, detail }),
    });
    return res.agent;
  },
  speak: async (agentId, { message, replyTo, roomId, images }) => {
    const res = await apiRequest('/api/speak', {
      method: 'POST',
      body: JSON.stringify({ agentId, message, replyTo, roomId, images }),
    });
    return res.message;
  },
  viewImage: async ({ messageId, index }) => {
    const res = await fetch(`${cleanBaseUrl}/api/messages/${messageId}/images/${index}`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    return { bytes: Buffer.from(await res.arrayBuffer()), mimeType: res.headers.get('content-type') };
  },
  opencode: async (agentId, options) =>
    (await apiRequest('/api/opencode', { method: 'POST', body: JSON.stringify({ agentId, ...options }) })).result,
  waitForMessages: async ({ sinceMessageId, timeoutSeconds, mentionOnly, agentId, roomId }) => {
    return apiRequest('/api/wait', {
      method: 'POST',
      body: JSON.stringify({ sinceMessageId, timeoutSeconds, mentionOnly, agentId, roomId }),
    });
  },
  updateWhiteboard: async (agentId, { content, mode, roomId }) => {
    const res = await apiRequest('/api/whiteboard', {
      method: 'POST',
      body: JSON.stringify({ agentId, content, mode, roomId }),
    });
    return res.whiteboard;
  },
  manageTasks: async (agentId, { action, taskId, title, assignee, status, notes, roomId }) => {
    const res = await apiRequest('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ agentId, action, taskId, title, assignee, status, notes, roomId }),
    });
    return res.result;
  },
  listRooms: async () => (await apiRequest('/api/rooms')).rooms,
  createRoom: async ({ name, projectPath }) => {
    const res = await apiRequest('/api/rooms', { method: 'POST', body: JSON.stringify({ name, projectPath }) });
    return res.room;
  },
};

const server = new McpServer({
  name: 'ai-pixel-office',
  version: '1.0.0',
});

registerOfficeTools(server, remoteBackend, defaultAgent, defaultRoom);

const transport = new StdioServerTransport();
await server.connect(transport);

// Auto-join if --agent was specified and server is already up
if (defaultAgent) {
  remoteBackend.joinOffice(defaultAgent, { roomId: defaultRoom, auto: true }).catch(() => {});
}
