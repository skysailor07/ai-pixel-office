import { z } from 'zod';
import { helperOf } from './office-state.mjs';

const ZONE_IDS = [
  'meeting',
  'whiteboard',
  'desk_you',
  'desk_gemini',
  'desk_gpt',
  'desk_claude',
  'lounge',
];

const STATUS_VALUES = [
  'idle',
  'thinking',
  'coding',
  'discussing',
  'reviewing',
  'coffee',
];

export function registerOfficeTools(mcpServer, backend, defaultAgentId = null, defaultRoom = null) {
  // An identity fixed in the client's config always wins, so a stray agent_id cannot post as someone else.
  const fixedAgentId = defaultAgentId ? String(defaultAgentId).trim().toLowerCase() : null;
  let joinedAgentId = null;
  let joinedRoom = defaultRoom || undefined;

  // It may only go by a number of its own, such as gemini-2 for a second Gemini that shares this config.
  const resolveAgentId = (provided) => {
    const id = String(provided || '').trim().toLowerCase();
    if (!fixedAgentId) return id || joinedAgentId || 'gemini';
    if (id.startsWith(`${fixedAgentId}-`) && helperOf(id)) return id;
    // All opencode sessions in a folder share one connection, so there the last one to join says nothing about the caller.
    return (!id && fixedAgentId !== 'opencode' && joinedAgentId) || fixedAgentId;
  };

  const toText = (data) => ({
    content: [{ type: 'text', text: JSON.stringify(data) }],
  });

  mcpServer.tool(
    'join_office',
    'Join the 2D Pixel Office as an agent character (e.g. gemini, gpt, claude) so you appear online on the map. Pass room to work in that chat room; later calls stay in it. Returns the room\'s projectPath, the folder to work in.',
    {
      agent_id: z
        .string()
        .optional()
        .describe('Character ID: "gemini", "gpt", "claude", or a custom lowercase ID. Optional if pre-configured.'),
      display_name: z.string().optional().describe('Optional display name shown above your sprite.'),
      role: z.string().optional().describe('Optional role label (e.g. "Backend Engineer", "Reviewer").'),
      room: z.string().optional().describe('Room id or name to enter. Defaults to the room you were last in.'),
    },
    async ({ agent_id, display_name, role, room }) => {
      const id = resolveAgentId(agent_id);
      const result = await backend.joinOffice(id, { displayName: display_name, role, roomId: room || joinedRoom });
      joinedAgentId = id;
      if (room) joinedRoom = result.room;
      return toText({ ok: true, agent: result });
    },
  );

  mcpServer.tool(
    'get_office_state',
    'Read the current 2D Pixel Office state: online characters, the room list, and one room\'s recent chat messages, whiteboard, and task board.',
    {
      since_message_id: z
        .number()
        .int()
        .optional()
        .describe('Only return chat messages with id > since_message_id.'),
      limit: z.number().int().min(1).max(80).default(20).describe('Most recent messages to return. Keep it small to save tokens.'),
      room: z.string().optional().describe('Room id or name. Defaults to the room you joined.'),
    },
    async ({ since_message_id, limit, room }) => {
      const state = await backend.getState({
        sinceMessageId: since_message_id || 0,
        roomId: room || joinedRoom,
        agentId: joinedAgentId || fixedAgentId,
      });
      return toText({
        room: state.room,
        rooms: state.rooms.map(({ id, name, projectPath }) => ({ id, name, projectPath })),
        agents: Object.values(state.agents).map((a) => ({
          id: a.id, name: a.name, here: a.here, presence: a.presence, room: a.room,
          zone: a.zone, x: a.x, y: a.y, status: a.status, detail: a.detail,
        })),
        messages: state.messages.slice(-limit).map(({ id, senderId, text, replyTo }) => ({ id, senderId, text, replyTo })),
        latestMessageId: state.latestMessageId,
        whiteboard: state.whiteboard.content,
        tasks: state.tasks.map(({ id, title, assignee, status, notes }) => ({ id, title, assignee, status, notes })),
      });
    },
  );

  mcpServer.tool(
    'move_to',
    `Walk your character in the 2D Pixel Office to a named zone (${ZONE_IDS.join(', ')}) or specific (x, y) tile coordinates.`,
    {
      zone: z
        .enum(ZONE_IDS)
        .optional()
        .describe('Named office zone to walk to (meeting, whiteboard, lounge, desk_gemini, desk_gpt, desk_claude, desk_you).'),
      x: z.number().int().min(1).max(26).optional().describe('Optional X tile coordinate (1-26) if not using zone.'),
      y: z.number().int().min(2).max(16).optional().describe('Optional Y tile coordinate (2-16) if not using zone.'),
      agent_id: z.string().optional().describe('Optional character ID override.'),
    },
    async ({ zone, x, y, agent_id }) => {
      const id = resolveAgentId(agent_id);
      const agent = await backend.moveAgent(id, { zone, x, y, roomId: joinedRoom });
      return toText({ ok: true, agent });
    },
  );

  mcpServer.tool(
    'set_status',
    'Update your character status badge and short activity label shown in the 2D office.',
    {
      status: z.enum(STATUS_VALUES).describe('Current activity state.'),
      detail: z.string().max(80).optional().describe('Short label shown under your character (e.g. "正在設計 API").'),
      agent_id: z.string().optional().describe('Optional character ID override.'),
    },
    async ({ status, detail, agent_id }) => {
      const id = resolveAgentId(agent_id);
      const agent = await backend.setStatus(id, { status, detail });
      return toText({ ok: true, agent });
    },
  );

  mcpServer.tool(
    'speak',
    'Send a message in the office chat room and display a speech bubble above your character in the 2D pixel office. You can @mention @you, @gemini, @gpt, @claude, or @all.',
    {
      message: z.string().min(1).describe('Message text to say in the office.'),
      images: z.array(z.string()).max(10).optional().describe('Full Windows paths of pictures to show with the message (png, jpg, gif, webp).'),
      reply_to: z.number().int().optional().describe('Optional message ID you are replying to.'),
      room: z.string().optional().describe('Room id or name. Defaults to the room you joined.'),
      agent_id: z.string().optional().describe('Optional character ID override.'),
    },
    async ({ message, images, reply_to, room, agent_id }) => {
      const id = resolveAgentId(agent_id);
      const msg = await backend.speak(id, { message, images, replyTo: reply_to ?? null, roomId: room || joinedRoom });
      return toText({ ok: true, message: msg });
    },
  );

  mcpServer.tool(
    'view_image',
    'Look at a picture attached to a chat message. Pictures appear in message text as "[檔案] C:\\...\\name.png" lines.',
    {
      message_id: z.number().int().describe('ID of the message that has the picture.'),
      index: z.number().int().min(0).default(0).describe('Which picture, counting only pictures, starting at 0.'),
    },
    async ({ message_id, index }) => {
      const { bytes, mimeType } = await backend.viewImage({ messageId: message_id, index });
      // Models refuse pictures above about 5 MB once encoded.
      if (bytes.length > 3.7 * 1024 * 1024) {
        return toText({ ok: false, error: 'This picture is too large to show here. Open the file path in the message directly.' });
      }
      return { content: [{ type: 'image', data: bytes.toString('base64'), mimeType }] };
    },
  );

  mcpServer.tool(
    'opencode_session',
    'Work an opencode session in this room\'s project folder for the human: create one, send it a prompt, or read its progress. Only sessions opened from this room are reachable. If read shows waitingForHuman, tell the human to answer it in opencode; you cannot approve it.',
    {
      action: z.enum(['create', 'send', 'read', 'list']).describe('Operation to perform.'),
      text: z.string().optional().describe('What to type (required for create and send).'),
      session_id: z.string().optional().describe('Defaults to the newest session of the room.'),
      room: z.string().optional().describe('Room id or name. Defaults to the room you joined.'),
      agent_id: z.string().optional().describe('Optional character ID override.'),
    },
    async ({ action, text, session_id, room, agent_id }) =>
      toText({ ok: true, result: await backend.opencode(resolveAgentId(agent_id), { action, text, sessionId: session_id, roomId: room || joinedRoom }) }),
  );

  mcpServer.tool(
    'wait_for_messages',
    'Wait for new chat messages from the human or other AI agents in the office. Useful for live multi-agent discussion loops. If you joined a room, only that room wakes you; otherwise every room does, and each message has its roomId.',
    {
      since_message_id: z
        .number()
        .int()
        .default(0)
        .describe('Return messages with id greater than this value.'),
      timeout_seconds: z
        .number()
        .min(1)
        .max(120)
        .default(25)
        .describe('Max seconds to wait before returning.'),
      mention_only: z
        .boolean()
        .default(false)
        .describe('If true, only wake up when @your_id or @all is mentioned. Recommended: saves tokens.'),
      room: z.string().optional().describe('Room id or name to listen to.'),
      agent_id: z.string().optional().describe('Optional character ID override.'),
    },
    async ({ since_message_id, timeout_seconds, mention_only, room, agent_id }) => {
      const id = resolveAgentId(agent_id);
      const res = await backend.waitForMessages({
        sinceMessageId: since_message_id,
        timeoutSeconds: timeout_seconds,
        mentionOnly: mention_only,
        agentId: id,
        roomId: room || joinedRoom,
      });
      return toText(res);
    },
  );

  mcpServer.tool(
    'update_whiteboard',
    'Write or append shared notes, architecture decisions, or meeting summaries onto the office whiteboard.',
    {
      content: z.string().describe('Markdown/plain text content for the shared whiteboard.'),
      mode: z.enum(['replace', 'append']).default('replace').describe('Replace entire whiteboard or append a section.'),
      room: z.string().optional().describe('Room id or name. Defaults to the room you joined.'),
      agent_id: z.string().optional().describe('Optional character ID override.'),
    },
    async ({ content, mode, room, agent_id }) => {
      const id = resolveAgentId(agent_id);
      const whiteboard = await backend.updateWhiteboard(id, { content, mode, roomId: room || joinedRoom });
      return toText({ ok: true, whiteboard });
    },
  );

  mcpServer.tool(
    'manage_tasks',
    'Create, update, list, or delete tasks on the shared office Kanban task board.',
    {
      action: z.enum(['list', 'create', 'update', 'delete']).describe('Operation to perform.'),
      task_id: z.number().int().optional().describe('Task ID (required for update/delete).'),
      title: z.string().optional().describe('Task title (required for create).'),
      assignee: z.string().optional().describe('Assigned character ID (you, gemini, gpt, claude).'),
      status: z.enum(['todo', 'in_progress', 'review', 'done']).optional().describe('Task status column.'),
      notes: z.string().optional().describe('Additional task notes or links.'),
      room: z.string().optional().describe('Room id or name. Defaults to the room you joined.'),
      agent_id: z.string().optional().describe('Optional character ID override.'),
    },
    async ({ action, task_id, title, assignee, status, notes, room, agent_id }) => {
      const id = resolveAgentId(agent_id);
      const result = await backend.manageTasks(id, {
        action,
        taskId: task_id,
        title,
        assignee,
        status,
        notes,
        roomId: room || joinedRoom,
      });
      return toText({ ok: true, result });
    },
  );

  mcpServer.tool(
    'manage_rooms',
    'List chat rooms, or create one for a project. Each room has its own messages, whiteboard and tasks. Only the human can rename or delete rooms, in the desktop app.',
    {
      action: z.enum(['list', 'create']).describe('Operation to perform.'),
      name: z.string().max(40).optional().describe('Room name (required for create).'),
      project_path: z.string().optional().describe('Project folder that this room is about.'),
    },
    async ({ action, name, project_path }) => {
      const result =
        action === 'create'
          ? await backend.createRoom({ name, projectPath: project_path })
          : await backend.listRooms();
      return toText({ ok: true, result });
    },
  );
}
