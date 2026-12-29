import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';

export const MAP_COLS = 28;
export const MAP_ROWS = 18;

export const ZONES = {
  meeting: {
    id: 'meeting',
    label: '會議桌 Meeting',
    description: 'Central conference table for group discussion',
    spots: [
      { x: 11, y: 7, facing: 'down' },
      { x: 14, y: 7, facing: 'down' },
      { x: 11, y: 11, facing: 'up' },
      { x: 14, y: 11, facing: 'up' },
      { x: 9, y: 9, facing: 'right' },
      { x: 16, y: 9, facing: 'left' },
    ],
  },
  whiteboard: {
    id: 'whiteboard',
    label: '白板區 Whiteboard',
    description: 'Shared wall whiteboard for architecture & specs',
    spots: [
      { x: 12, y: 3, facing: 'up' },
      { x: 14, y: 3, facing: 'up' },
      { x: 11, y: 4, facing: 'up' },
      { x: 15, y: 4, facing: 'up' },
    ],
  },
  desk_you: {
    id: 'desk_you',
    label: '你的座位 Your Desk',
    description: 'Human lead workstation',
    spots: [{ x: 4, y: 4, facing: 'up' }, { x: 5, y: 5, facing: 'left' }],
  },
  desk_gemini: {
    id: 'desk_gemini',
    label: 'Gemini / Antigravity',
    description: 'Antigravity (Gemini) workstation',
    spots: [{ x: 20, y: 4, facing: 'up' }, { x: 19, y: 5, facing: 'right' }],
  },
  desk_gpt: {
    id: 'desk_gpt',
    label: 'GPT / Codex',
    description: 'GPT / Codex workstation',
    spots: [{ x: 4, y: 14, facing: 'up' }, { x: 5, y: 15, facing: 'left' }],
  },
  desk_claude: {
    id: 'desk_claude',
    label: 'Claude',
    description: 'Claude workstation',
    spots: [{ x: 20, y: 14, facing: 'up' }, { x: 19, y: 15, facing: 'right' }],
  },
  lounge: {
    id: 'lounge',
    label: '茶水間 Lounge',
    description: 'Coffee machine, sofa, and break corner',
    spots: [
      { x: 24, y: 8, facing: 'left' },
      { x: 25, y: 10, facing: 'up' },
      { x: 23, y: 10, facing: 'right' },
      { x: 25, y: 12, facing: 'left' },
    ],
  },
};

const DEFAULT_AGENTS = {
  you: {
    id: 'you',
    name: 'You',
    role: 'Tech Lead (Human)',
    isHuman: true,
    online: true,
    color: '#fbbf24',
    shirtColor: '#f59e0b',
    hairColor: '#292524',
    skinColor: '#fed7aa',
    x: 4,
    y: 4,
    zone: 'desk_you',
    facing: 'down',
    status: 'idle',
    detail: '在線中',
    lastMessage: '',
    lastMessageAt: 0,
    lastSeenAt: Date.now(),
    room: 'lobby',
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    role: 'Antigravity Agent',
    isHuman: false,
    online: false,
    color: '#38bdf8',
    shirtColor: '#2563eb',
    hairColor: '#0f172a',
    skinColor: '#fde68a',
    x: 20,
    y: 4,
    zone: 'desk_gemini',
    facing: 'down',
    status: 'idle',
    detail: '等待 MCP 連線',
    lastMessage: '',
    lastMessageAt: 0,
    lastSeenAt: 0,
    room: 'lobby',
  },
  gpt: {
    id: 'gpt',
    name: 'GPT',
    role: 'OpenAI / Codex Agent',
    isHuman: false,
    online: false,
    color: '#34d399',
    shirtColor: '#059669',
    hairColor: '#1e293b',
    skinColor: '#fed7aa',
    x: 4,
    y: 14,
    zone: 'desk_gpt',
    facing: 'up',
    status: 'idle',
    detail: '等待 MCP 連線',
    lastMessage: '',
    lastMessageAt: 0,
    lastSeenAt: 0,
    room: 'lobby',
  },
  claude: {
    id: 'claude',
    name: 'Claude',
    role: 'Anthropic Agent',
    isHuman: false,
    online: false,
    color: '#fb923c',
    shirtColor: '#ea580c',
    hairColor: '#451a03',
    skinColor: '#ffedd5',
    x: 20,
    y: 14,
    zone: 'desk_claude',
    facing: 'up',
    status: 'idle',
    detail: '等待 MCP 連線',
    lastMessage: '',
    lastMessageAt: 0,
    lastSeenAt: 0,
    room: 'lobby',
  },
};

export const LOBBY_ID = 'lobby';
const STATUSES = ['idle', 'thinking', 'coding', 'discussing', 'reviewing', 'coffee'];
// Words that are easy to pass as an agent id by mistake; they must never become characters.
const RESERVED_AGENT_IDS = new Set([...STATUSES, ...Object.keys(ZONES), 'all', 'system', LOBBY_ID]);
const KEEP_MESSAGES = 250;
const ACTIVE_MS = 5 * 60 * 1000;
// An agent that said it is working may stay silent for a while between calls.
const WORKING_MS = 30 * 60 * 1000;
const WORKING_STATUSES = new Set(['thinking', 'coding', 'reviewing']);
const HUMAN_TYPING_MS = 5 * 1000;
const AGENT_REPLY_MS = 3 * 60 * 1000;
// Listeners re-call wait in a loop; the grace period stops the badge flickering between calls.
const LISTEN_GRACE_MS = 15 * 1000;
// An AI that was in a room but has not been heard of for this long is no longer listed there.
const MEMBER_MS = 24 * 60 * 60 * 1000;
const MAX_HELPERS = 9;
const HELPER_HAIR = ['#7c2d12', '#facc15', '#9ca3af', '#be185d', '#0e7490', '#4d7c0f', '#6d28d9', '#f5f5f4'];

/** "claude-2" is a second Claude. Returns { base, number }, or null for any other id. */
export function helperOf(id) {
  const m = /^([a-z]+)-([2-9])$/.exec(id);
  return m && { base: m[1], number: Number(m[2]) };
}

function extractMentions(text) {
  const matches = text.match(/@([a-zA-Z0-9_-]+)/g) || [];
  return [...new Set(matches.map((m) => m.slice(1).toLowerCase()))];
}

function newRoom(id, name, projectPath = '') {
  return {
    id,
    name,
    projectPath,
    createdAt: Date.now(),
    messages: [],
    whiteboard: {
      content: `# ${name}\n\n${projectPath ? `- 專案：${projectPath}\n` : ''}- 討論主題：尚未設定`,
      updatedBy: 'system',
      updatedAt: Date.now(),
    },
    tasks: [],
    // AI id → when it was last heard of in this room.
    members: {},
  };
}

export class OfficeState extends EventEmitter {
  constructor(dataDir) {
    super();
    this.setMaxListeners(100);
    this.dataDir = dataDir;
    this.dataFile = path.join(dataDir, 'office-state.json');
    this.agents = structuredClone(DEFAULT_AGENTS);
    this.rooms = new Map([[LOBBY_ID, newRoom(LOBBY_ID, '大廳')]]);
    // Message and task ids are unique across rooms, so one "since" value works everywhere.
    this.nextMessageId = 1;
    this.nextTaskId = 1;
    this.nextRoomNumber = 1;
    this.listeners = new Map();
    this.typing = new Map();
    this.saveTimer = null;
    if (!this.load()) {
      this.addSystemMessage(
        LOBBY_ID,
        '歡迎來到 AI 像素辦公室！用 WASD 或點擊地板移動角色，或透過 MCP 讓 Gemini、GPT、Claude 連進來一起討論工作。',
      );
    }
  }

  load() {
    if (!fs.existsSync(this.dataFile)) return false;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(this.dataFile, 'utf8'));
    } catch {
      // Keep the unreadable file instead of overwriting it on the next save.
      fs.copyFileSync(this.dataFile, `${this.dataFile}.corrupt-${Date.now()}`);
      return false;
    }

    let rooms = raw.rooms;
    if (!Array.isArray(rooms)) {
      // Single-room format: everything moves into the lobby.
      fs.copyFileSync(this.dataFile, path.join(this.dataDir, `office-state.v1-${Date.now()}.json`));
      rooms = [{ id: LOBBY_ID, name: '大廳', messages: raw.messages, whiteboard: raw.whiteboard, tasks: raw.tasks }];
    }
    for (const room of rooms) {
      const base = newRoom(room.id, room.name, room.projectPath);
      // Rooms from before the member list: whoever talked there was in it.
      const spoke = Object.fromEntries((room.messages || []).filter((m) => m.senderId !== 'you' && m.senderId !== 'system').map((m) => [m.senderId, m.timestamp]));
      this.rooms.set(room.id, {
        ...base,
        members: spoke,
        ...room,
        projectPath: room.projectPath || '',
        messages: room.messages || [],
        whiteboard: room.whiteboard || base.whiteboard,
        tasks: room.tasks || [],
      });
    }
    for (const [id, agent] of Object.entries(raw.agents || {})) {
      if (RESERVED_AGENT_IDS.has(id)) continue;
      this.agents[id] = { ...(DEFAULT_AGENTS[id] || {}), ...agent };
      if (!this.rooms.has(this.agents[id].room)) this.agents[id].room = LOBBY_ID;
    }

    const all = [...this.rooms.values()];
    const above = (items) => items.reduce((max, item) => Math.max(max, item.id), 0) + 1;
    this.nextMessageId = Math.max(raw.nextMessageId || 1, above(all.flatMap((r) => r.messages)));
    this.nextTaskId = Math.max(raw.nextTaskId || 1, above(all.flatMap((r) => r.tasks)));
    this.nextRoomNumber = raw.nextRoomNumber || 1;
    return true;
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const temp = `${this.dataFile}.tmp`;
      fs.writeFileSync(
        temp,
        JSON.stringify(
          {
            version: 2,
            agents: this.agents,
            rooms: [...this.rooms.values()],
            nextMessageId: this.nextMessageId,
            nextTaskId: this.nextTaskId,
            nextRoomNumber: this.nextRoomNumber,
          },
          null,
          2,
        ),
        'utf8',
      );
      fs.renameSync(temp, this.dataFile);
    } catch (err) {
      console.error('Could not save office state:', err.message);
    }
  }

  broadcast(eventType = 'state') {
    if (eventType === 'agent_moved' || eventType === 'presence') {
      // Walking fires many events a second; one write shortly after is enough.
      this.saveTimer ??= setTimeout(() => this.save(), 500);
    } else {
      this.save();
    }
    this.emit('change', eventType);
  }

  // --- Rooms ---
  findRoom(ref) {
    const key = String(ref).trim().toLowerCase();
    const rooms = [...this.rooms.values()];
    // Sessions set up with a room's earlier name still find it, unless another room has that name now.
    return this.rooms.get(key) || rooms.find((r) => r.name.toLowerCase() === key)
      || rooms.findLast((r) => r.formerNames?.some((n) => n.toLowerCase() === key));
  }

  /** Resolves an id or name. With no ref, uses the room the agent is in, then the lobby. */
  getRoom(ref, agentId) {
    if (ref) {
      const room = this.findRoom(ref);
      if (room) return room;
      const names = [...this.rooms.values()].map((r) => `${r.name} (${r.id})`).join(', ');
      throw new Error(`Room "${ref}" not found. Rooms: ${names}`);
    }
    const agent = agentId ? this.agents[String(agentId).trim().toLowerCase()] : null;
    return this.rooms.get(agent?.room) || this.rooms.get(LOBBY_ID);
  }

  listRooms() {
    return [...this.rooms.values()].map((r) => ({
      id: r.id,
      name: r.name,
      projectPath: r.projectPath,
      createdAt: r.createdAt,
      lastMessageId: r.messages.at(-1)?.id || 0,
      isLobby: r.id === LOBBY_ID,
    }));
  }

  /** Trims and checks a name. Pass the room being renamed so it does not clash with itself. */
  checkRoomName(name, self) {
    const title = String(name || '').trim();
    if (!title) throw new Error('Room name is required.');
    if (title.length > 40) throw new Error('Room name must be 40 characters or fewer.');
    const key = title.toLowerCase();
    const taken = [...this.rooms.values()].some((r) => r !== self && (r.id === key || r.name.toLowerCase() === key));
    if (taken) throw new Error(`Room "${title}" already exists.`);
    return title;
  }

  createRoom({ name, projectPath } = {}) {
    const title = this.checkRoomName(name);
    const room = newRoom(`room-${this.nextRoomNumber++}`, title, String(projectPath || '').trim());
    this.rooms.set(room.id, room);
    this.addSystemMessage(room.id, `聊天室「${title}」已建立。${room.projectPath ? `專案路徑：${room.projectPath}` : ''}`);
    this.broadcast('rooms');
    return this.listRooms().find((r) => r.id === room.id);
  }

  renameRoom(ref, name) {
    if (!ref) throw new Error('Room is required.');
    const room = this.getRoom(ref);
    const title = this.checkRoomName(name, room);
    const old = room.name;
    if (title !== old) {
      room.formerNames = [...(room.formerNames || []).filter((n) => n !== old && n !== title), old];
      room.name = title;
      this.addSystemMessage(room.id, `聊天室「${old}」已改名為「${title}」。`);
      this.broadcast('rooms');
    }
    return this.listRooms().find((r) => r.id === room.id);
  }

  deleteRoom(ref) {
    if (!ref) throw new Error('Room is required.');
    const room = this.getRoom(ref);
    if (room.id === LOBBY_ID) throw new Error('The lobby cannot be deleted.');
    // Keep a copy on disk so an accidental delete can be recovered by hand.
    const dir = path.join(this.dataDir, 'deleted-rooms');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${room.id}-${Date.now()}.json`), JSON.stringify(room, null, 2), 'utf8');
    this.rooms.delete(room.id);
    for (const agent of Object.values(this.agents)) {
      if (agent.room === room.id) agent.room = LOBBY_ID;
    }
    this.emit('room_deleted', room.id);
    this.broadcast('rooms');
    return { id: room.id, name: room.name };
  }

  // --- Agents ---
  ensureAgent(agentId, overrides = {}, { create = false } = {}) {
    const id = String(agentId || 'gemini').trim().toLowerCase();
    if (!Object.hasOwn(this.agents, id)) {
      if (RESERVED_AGENT_IDS.has(id) || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) {
        throw new Error(`"${id}" is not a valid agent id. Use your own id, such as gemini, gpt or claude.`);
      }
      if (!create) throw new Error(`Unknown agent "${id}". Call join_office first.`);
      const palette = ['#c084fc', '#f472b6', '#22d3ee', '#a3e635'];
      const color = palette[Object.keys(this.agents).length % palette.length];
      const helper = helperOf(id), like = helper && this.agents[helper.base];
      this.agents[id] = {
        id,
        name: overrides.name || id.charAt(0).toUpperCase() + id.slice(1),
        role: overrides.role || 'AI Collaborator',
        isHuman: false,
        online: true,
        color,
        shirtColor: color,
        hairColor: '#1e293b',
        skinColor: '#fed7aa',
        x: 13,
        y: 12,
        zone: 'meeting',
        facing: 'up',
        status: 'idle',
        detail: '已上線',
        lastMessage: '',
        lastMessageAt: 0,
        lastSeenAt: Date.now(),
        room: LOBBY_ID,
        // A helper looks like the AI it helps, with other hair.
        ...(like && { name: `${like.name}-${helper.number}`, role: like.role, color: like.color, shirtColor: like.shirtColor, skinColor: like.skinColor, hairColor: HELPER_HAIR[helper.number - 2] }),
      };
    }
    const agent = this.agents[id];
    if (overrides.name && !helperOf(id)) agent.name = overrides.name;
    if (overrides.role) agent.role = overrides.role;
    agent.lastSeenAt = Date.now();
    return agent;
  }

  enterRoom(agent, room) {
    if (agent.room === room.id) return;
    agent.room = room.id;
    // The same tile may already be taken in the new room.
    const taken = Object.values(this.agents).some((a) => a !== agent && a.room === room.id && a.x === agent.x && a.y === agent.y);
    if (taken) Object.assign(agent, this.pickZoneSpot('meeting', agent), { zone: 'meeting' });
  }

  /** Notes that an AI is in this room. */
  welcome(room, id) {
    if (!this.agents[id]?.isHuman) room.members[id] = Date.now();
  }

  /** Whether an AI belongs to a room: it was invited or took part, and not too long ago. */
  isHere(room, id) {
    return Object.hasOwn(room.members, id) && (this.isListening(id, room.id) || Date.now() - room.members[id] < MEMBER_MS);
  }

  /** Lists an AI in a room before it has connected. */
  invite(room, id) {
    this.ensureAgent(id, {}, { create: true });
    this.welcome(room, id);
    this.broadcast('agent_joined');
  }

  /** Reserves the next free number for one more AI of the same kind, such as claude-2. */
  addHelper(room, base) {
    this.ensureAgent(base, {}, { create: true });
    for (let n = 2; n <= MAX_HELPERS; n++) {
      const id = `${base}-${n}`;
      if (this.isHere(room, id)) continue;
      this.invite(room, id);
      return id;
    }
    throw new Error(`這間已經有 ${MAX_HELPERS - 1} 個分身，不能再開了`);
  }

  /** Takes back an invitation that did not work out. */
  uninvite(room, id) {
    delete room.members[id];
    this.broadcast('agent_joined');
  }

  /** auto: the program only connected; nobody asked it into the room. */
  joinOffice(agentId, { displayName, role, roomId, auto = false } = {}) {
    const room = this.getRoom(roomId, agentId);
    const agent = this.ensureAgent(agentId, { name: displayName, role }, { create: true });
    this.enterRoom(agent, room);
    if (!auto) this.welcome(room, agent.id);
    if (agent.detail === '等待 MCP 連線') {
      agent.detail = '已加入辦公室';
    }
    this.broadcast('agent_joined');
    return { ...agent, roomName: room.name, projectPath: room.projectPath };
  }

  pickZoneSpot(zoneId, agent) {
    const zone = ZONES[zoneId];
    const occupied = new Set(
      Object.values(this.agents)
        .filter((a) => a.id !== agent.id && a.room === agent.room)
        .map((a) => `${Math.round(a.x)},${Math.round(a.y)}`),
    );
    return zone.spots.find((spot) => !occupied.has(`${spot.x},${spot.y}`)) || zone.spots[0];
  }

  moveAgent(agentId, { zone, x, y, facing, roomId } = {}) {
    const room = this.getRoom(roomId, agentId);
    const agent = this.ensureAgent(agentId);
    this.enterRoom(agent, room);
    if (zone && ZONES[zone]) {
      const spot = this.pickZoneSpot(zone, agent);
      agent.x = spot.x;
      agent.y = spot.y;
      agent.facing = facing || spot.facing || agent.facing;
      agent.zone = zone;
    } else if (typeof x === 'number' && typeof y === 'number') {
      const clampedX = Math.max(1, Math.min(MAP_COLS - 2, Math.round(x)));
      const clampedY = Math.max(2, Math.min(MAP_ROWS - 2, Math.round(y)));
      if (clampedX > agent.x) agent.facing = 'right';
      else if (clampedX < agent.x) agent.facing = 'left';
      else if (clampedY > agent.y) agent.facing = 'down';
      else if (clampedY < agent.y) agent.facing = 'up';
      if (facing) agent.facing = facing;
      agent.x = clampedX;
      agent.y = clampedY;
      agent.zone = this.inferZone(clampedX, clampedY);
    } else {
      throw new Error(
        `Invalid move target. Provide a valid zone (${Object.keys(ZONES).join(', ')}) or numeric x, y.`,
      );
    }
    this.broadcast('agent_moved');
    return agent;
  }

  inferZone(x, y) {
    if (x >= 9 && x <= 16 && y >= 7 && y <= 11) return 'meeting';
    if (x >= 10 && x <= 16 && y <= 4) return 'whiteboard';
    if (x <= 8 && y <= 6) return 'desk_you';
    if (x >= 17 && x <= 22 && y <= 6) return 'desk_gemini';
    if (x <= 8 && y >= 12) return 'desk_gpt';
    if (x >= 17 && x <= 22 && y >= 12) return 'desk_claude';
    if (x >= 23) return 'lounge';
    return 'hallway';
  }

  setStatus(agentId, { status, detail } = {}) {
    const agent = this.ensureAgent(agentId);
    if (STATUSES.includes(status)) agent.status = status;
    if (typeof detail === 'string') agent.detail = detail.slice(0, 80);
    this.broadcast('agent_status');
    return agent;
  }

  // --- Presence ---
  // listening: a wait call is open. busy: not waiting, but active recently. offline: neither.
  presenceOf(agent) {
    if (agent.isHuman) return 'listening';
    if (this.isListening(agent.id)) return 'listening';
    const quiet = Date.now() - agent.lastSeenAt;
    return quiet < (WORKING_STATUSES.has(agent.status) ? WORKING_MS : ACTIVE_MS) ? 'busy' : 'offline';
  }

  /** The human's client reports typing; agents count as typing from being woken until they speak or wait again. */
  setTyping(agentId, roomId, typing = true) {
    const agent = this.ensureAgent(agentId);
    if (typing) {
      const room = this.getRoom(roomId, agent.id);
      this.typing.set(agent.id, { roomId: room.id, until: Date.now() + (agent.isHuman ? HUMAN_TYPING_MS : AGENT_REPLY_MS) });
    } else {
      this.typing.delete(agent.id);
    }
    this.refreshPresence();
  }

  typingRoomOf(id) {
    const entry = this.typing.get(id);
    return entry && entry.until > Date.now() && this.rooms.has(entry.roomId) ? entry.roomId : null;
  }

  /** Whether a wait call is open: anywhere, or one that hears the given room. */
  isListening(id, roomId) {
    const open = (entry) => !!entry && (entry.count > 0 || Date.now() - entry.endedAt < LISTEN_GRACE_MS);
    const waits = this.listeners.get(id);
    if (!waits) return false;
    return roomId ? open(waits.get(roomId)) || open(waits.get('*')) : [...waits.values()].some(open);
  }

  /** The same AI may be in several rooms, so what it does in one says little about another. */
  presenceIn(room, agent) {
    if (this.isListening(agent.id, room.id)) return 'listening';
    if (agent.room === room.id && !this.isListening(agent.id)) return this.presenceOf(agent);
    return Date.now() - room.members[agent.id] < ACTIVE_MS ? 'busy' : 'offline';
  }

  /** With a room, also says who is in it (here) and how they are doing there. */
  describeAgents(room) {
    const result = {};
    for (const [id, agent] of Object.entries(this.agents)) {
      const here = Boolean(room) && !agent.isHuman && this.isHere(room, id);
      const presence = here ? this.presenceIn(room, agent) : this.presenceOf(agent);
      result[id] = { ...agent, here, presence, online: presence !== 'offline', typingRoom: this.typingRoomOf(id) };
    }
    return result;
  }

  /** Call periodically: tells clients when someone went quiet. */
  refreshPresence() {
    const key = [...this.rooms.values()].flatMap((r) => Object.values(this.describeAgents(r)).map((a) => `${r.id}:${a.id}:${a.here}:${a.presence}:${a.typingRoom}`)).join();
    if (key === this.presenceKey) return;
    this.presenceKey = key;
    this.broadcast('presence');
  }

  // --- Chat ---
  appendMessage(room, fields) {
    const msg = { id: this.nextMessageId++, roomId: room.id, replyTo: null, mentions: [], timestamp: Date.now(), ...fields };
    room.messages.push(msg);
    if (room.messages.length > KEEP_MESSAGES) room.messages.splice(0, room.messages.length - KEEP_MESSAGES);
    return msg;
  }

  addSystemMessage(roomId, text) {
    return this.appendMessage(this.rooms.get(roomId), { senderId: 'system', senderName: 'Office Bot', text });
  }

  speak(agentId, { message, replyTo = null, roomId } = {}) {
    const text = String(message || '').trim();
    if (!text) throw new Error('Message cannot be empty.');
    // Without an explicit room, a reply goes where the original message is.
    const source = !roomId && replyTo ? [...this.rooms.values()].find((r) => r.messages.some((m) => m.id === replyTo)) : null;
    const room = source || this.getRoom(roomId, agentId);
    const agent = this.ensureAgent(agentId);
    this.enterRoom(agent, room);
    this.welcome(room, agent.id);
    const msg = this.appendMessage(room, {
      senderId: agent.id,
      senderName: agent.name,
      text,
      replyTo: replyTo ?? null,
      mentions: extractMentions(text),
    });
    agent.lastMessage = text.slice(0, 140);
    agent.lastMessageAt = msg.timestamp;
    this.typing.delete(agent.id);
    this.emit('message', msg);
    this.broadcast('message');
    return msg;
  }

  findMessage(id) {
    for (const room of this.rooms.values()) {
      const msg = room.messages.find((m) => m.id === Number(id));
      if (msg) return { room, msg };
    }
    throw new Error(`Message #${id} not found.`);
  }

  getMessagesSince(sinceId = 0, room = null, limit = 40) {
    const source = room ? room.messages : [...this.rooms.values()].flatMap((r) => r.messages).sort((a, b) => a.id - b.id);
    return sinceId ? source.filter((m) => m.id > Number(sinceId)) : source.slice(-limit);
  }

  /** With roomId, only that room wakes the caller; without it, every room does. */
  waitForMessages({ sinceMessageId = 0, timeoutSeconds = 25, mentionOnly = false, agentId, roomId, signal } = {}) {
    const selfId = agentId ? String(agentId).trim().toLowerCase() : null;
    const room = roomId ? this.getRoom(roomId) : null;
    const matches = (msg) => {
      if (room && msg.roomId && msg.roomId !== room.id) return false;
      if (selfId && msg.senderId === selfId) return false;
      if (!mentionOnly || !selfId) return true;
      return msg.mentions.includes(selfId) || msg.mentions.includes('all');
    };
    const result = (messages) => ({
      timedOut: messages.length === 0,
      messages,
      latestMessageId: this.nextMessageId - 1,
    });

    const known = selfId && Object.hasOwn(this.agents, selfId);
    const wake = (messages) => {
      if (known) {
        this.agents[selfId].lastSeenAt = Date.now();
        if (room) this.welcome(room, selfId);
        this.setTyping(selfId, messages.at(-1).roomId || LOBBY_ID);
      }
      return result(messages);
    };
    const existing = this.getMessagesSince(sinceMessageId, room).filter(matches);
    if (existing.length > 0) return Promise.resolve(wake(existing));

    let waiting;
    if (known) {
      this.typing.delete(selfId);
      waiting = this.listeners.get(selfId)?.get(room?.id || '*') || { count: 0, endedAt: 0 };
      waiting.count++;
      if (!this.listeners.has(selfId)) this.listeners.set(selfId, new Map());
      this.listeners.get(selfId).set(room?.id || '*', waiting);
      if (room) {
        this.enterRoom(this.agents[selfId], room);
        this.welcome(room, selfId);
      }
      this.refreshPresence();
    }

    const ms = Math.max(1000, Math.min(120000, Number(timeoutSeconds || 25) * 1000));
    return new Promise((resolve, reject) => {
      const finish = (settle) => {
        clearTimeout(timer);
        this.off('message', onMessage);
        this.off('room_deleted', onDeleted);
        signal?.removeEventListener('abort', onAbort);
        if (known) {
          waiting.count--;
          waiting.endedAt = Date.now();
          if (room) this.welcome(room, selfId);
        }
        settle();
      };
      const onMessage = (msg) => {
        if (msg.id > Number(sinceMessageId) && matches(msg)) finish(() => resolve(wake([msg])));
      };
      const onDeleted = (id) => {
        if (room?.id === id) finish(() => reject(new Error(`Room "${room.name}" was deleted.`)));
      };
      const onAbort = () => finish(() => resolve(result([])));
      const timer = setTimeout(() => finish(() => resolve(result([]))), ms);
      this.on('message', onMessage);
      this.on('room_deleted', onDeleted);
      signal?.addEventListener('abort', onAbort);
    });
  }

  // --- Whiteboard & tasks ---
  updateWhiteboard(agentId, { content, mode = 'replace', roomId } = {}) {
    const { whiteboard } = this.getRoom(roomId, agentId);
    const agent = this.ensureAgent(agentId);
    const text = String(content ?? '');
    whiteboard.content = mode === 'append' ? `${whiteboard.content.trimEnd()}\n\n${text}` : text;
    whiteboard.updatedBy = agent.name;
    whiteboard.updatedAt = Date.now();
    this.broadcast('whiteboard');
    return whiteboard;
  }

  manageTasks(agentId, { action, taskId, title, assignee, status, notes, roomId } = {}) {
    const { tasks } = this.getRoom(roomId, agentId);
    const agent = this.ensureAgent(agentId);
    if (action === 'list') return tasks;

    if (action === 'create') {
      if (!title || !String(title).trim()) throw new Error('Task title is required.');
      const task = {
        id: this.nextTaskId++,
        title: String(title).trim(),
        assignee: assignee ? String(assignee).toLowerCase() : agent.id,
        status: status || 'todo',
        notes: notes ? String(notes) : '',
        createdBy: agent.id,
        updatedAt: Date.now(),
      };
      tasks.push(task);
      this.broadcast('tasks');
      return task;
    }

    if (action !== 'update' && action !== 'delete') throw new Error(`Unsupported task action: ${action}`);
    const index = tasks.findIndex((t) => t.id === Number(taskId));
    if (index === -1) throw new Error(`Task #${taskId} not found in this room.`);
    const task = tasks[index];
    if (action === 'delete') {
      tasks.splice(index, 1);
    } else {
      if (title) task.title = String(title).trim();
      if (assignee !== undefined) task.assignee = String(assignee).toLowerCase();
      if (status) task.status = status;
      if (notes !== undefined) task.notes = String(notes);
      task.updatedAt = Date.now();
    }
    this.broadcast('tasks');
    return task;
  }

  getSnapshot({ sinceMessageId = 0, roomId, agentId } = {}) {
    const room = this.getRoom(roomId, agentId);
    return {
      map: { cols: MAP_COLS, rows: MAP_ROWS },
      zones: ZONES,
      room: { id: room.id, name: room.name, projectPath: room.projectPath },
      rooms: this.listRooms(),
      agents: this.describeAgents(room),
      messages: this.getMessagesSince(sinceMessageId, room, 80),
      latestMessageId: this.nextMessageId - 1,
      whiteboard: room.whiteboard,
      tasks: room.tasks,
    };
  }
}
