import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { helperOf } from './office-state.mjs';
import { connectProject } from './project-connect.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MCP_SCRIPT = path.join(HERE, 'mcp-stdio.mjs');
const SERVER = 'ai-pixel-office';
export const TOOLS = { claude: 'Claude', gpt: 'GPT', gemini: 'Gemini', opencode: 'opencode' };
// Chatting needs no approval. opencode_session is left out on purpose: typing into another AI should still ask.
const CHAT_TOOLS = ['join_office', 'get_office_state', 'move_to', 'set_status', 'speak', 'view_image', 'wait_for_messages', 'update_whiteboard', 'manage_tasks'];

const npm = (...parts) => path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', ...parts);
const local = (...parts) => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', ...parts);
function find(name, files) {
  const file = files.find((f) => fs.existsSync(f));
  if (!file) throw new Error(`這台電腦找不到 ${name}。`);
  return file;
}

export function inviteText(room, agentId) {
  const helper = helperOf(agentId), shared = ['gemini', 'opencode'].includes(helper?.base ?? agentId);
  return `請用 ai-pixel-office 的 join_office 加入聊天室「${room.name}」（room: "${room.id}"），你的角色是 ${agentId}。\n`
    // These get their connection from a config that all their sessions share, so they have to say who they are.
    + (shared && (helper || agentId === 'opencode') ? `每次用 ai-pixel-office 的工具，只要有 agent_id 參數就一定要填 "${agentId}"。\n` : '')
    + (helper ? `你是 ${helper.base} 的分身，來多一個幫手。別人也在改同一個資料夾，動手前先在聊天室說你要改哪些檔案，不要改別人正在改的。\n` : '')
    + `專案資料夾：${room.projectPath}，請在這裡工作。\n`
    + '先用 get_office_state 看最近的訊息、白板和任務，再用 wait_for_messages（mention_only: true）等訊息；'
    + '訊息裡有圖片時用 view_image 看。有人 @你 或 @all 時都要用 speak 回覆，然後繼續等，直到我叫你停。'
    // opencode sessions in one folder share a connection, so its default room may be that of another session.
    + ((helper?.base ?? agentId) === 'opencode' ? `\n每次用 ai-pixel-office 的工具，只要有 room 參數就一定要填 "${room.id}"，因為同一個資料夾可能有別的聊天室。` : '');
}

const claudeProgram = () => find('Claude Code', [npm('@anthropic-ai', 'claude-code', 'bin', 'claude.exe'), path.join(os.homedir(), '.local', 'bin', 'claude.exe')]);

/** The Codex command, run through node so that no shell ever sees the arguments. */
export const codexProgram = () => ({ command: process.execPath, args: [find('Codex', [npm('@openai', 'codex', 'bin', 'codex.js')])] });

/** Antigravity's own command. Its conversations are kept apart from the ones in the Antigravity app. */
const AGY = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe');
export const agyProgram = () => find('Antigravity 的指令工具 agy', [AGY]);

/** Continues an earlier agy conversation in a terminal. */
export const agyResumeJob = (id, title, cwd) => {
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error('這個對話的資料夾已經不在了，無法繼續。');
  return { title: `Antigravity - ${title}`, cwd, command: agyProgram(), args: ['--conversation', id] };
};

/** Continues an earlier terminal conversation. */
export function claudeResumeJob(id, title, cwd) {
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error('這個對話的資料夾已經不在了，無法繼續。');
  return { title: `Claude - ${title}`, cwd, command: claudeProgram(), args: ['--resume', id] };
}

/** Claude's own way to hand a closed terminal conversation to its desktop app. It insists on a real terminal, which closes when it is done. */
export const claudeDesktopJob = (id, title, cwd) => ({ ...claudeResumeJob(id, title, cwd), title: '搬到 Claude 桌面 App', args: ['--desktop', '--resume', id] });

const mcpArgs = (agentId, room, url) => [MCP_SCRIPT, '--agent', agentId, '--room', room.id, '--url', url];

/** The exact program and arguments for a terminal tool. Kept separate so it can be tested without opening windows. */
export function terminalJob(tool, room, url, dataDir, id = tool) {
  const prompt = inviteText(room, id), name = id === tool ? room.name : `${room.name} (${id})`;
  const args = mcpArgs(id, room, url);
  if (tool === 'claude') {
    const config = path.join(dataDir, 'launch', `${id}-${room.id}.json`);
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify({ mcpServers: { [SERVER]: { command: process.execPath, args } } }));
    return {
      title: `Claude - ${name}`,
      cwd: room.projectPath,
      command: claudeProgram(),
      // The prompt comes first because the two list options would swallow it.
      args: [prompt, '--name', name, '--mcp-config', config,
        // A project may list the office itself; skip that copy, or Claude stops to ask about it before starting.
        '--settings', JSON.stringify({ disabledMcpjsonServers: [SERVER] }), '--allowedTools', CHAT_TOOLS.map((t) => `mcp__${SERVER}__${t}`).join(',')],
    };
  }
  const key = `mcp_servers.${SERVER}`;
  return {
    title: `GPT - ${name}`,
    cwd: room.projectPath,
    command: codexProgram().command,
    // A JSON string or array of strings is also valid TOML.
    args: [...codexProgram().args,
      '-c', `${key}.command=${JSON.stringify(process.execPath)}`, '-c', `${key}.args=${JSON.stringify(args)}`,
      '-c', `${key}.tool_timeout_sec=135`, prompt],
  };
}

/** Starts Gemini in the background. Only the chat room's own tools are allowed beforehand, for this one session; the person's settings stay as they are. */
export function geminiJob(room, id = 'gemini') {
  const allow = CHAT_TOOLS.map((t) => `mcp(${SERVER}/${t})`);
  return { command: agyProgram(), cwd: room.projectPath, args: ['--no-server', '--settings', JSON.stringify({ permissions: { allow } }), `--print=${inviteText(room, id)}`] };
}

/** Whether Antigravity knows the chat room's tools. The app and agy share this file. */
function geminiConnected() {
  try { return Boolean(JSON.parse(fs.readFileSync(path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json'), 'utf8').replace(/^\uFEFF/, '')).mcpServers[SERVER]); } catch { return false; }
}

/** Runs a job without a window, also after this server stops. Resolves with a function that tells whether it still runs; rejects when it ends at once. */
export function openHidden(job, dataDir, patience = 4000) {
  const dir = path.join(dataDir, 'launch'), log = path.join(dir, `${randomBytes(6).toString('hex')}.log`);
  fs.mkdirSync(dir, { recursive: true });
  const out = fs.openSync(log, 'w');
  return new Promise((resolve, reject) => {
    const child = spawn(job.command, job.args, { cwd: job.cwd, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
    fs.closeSync(out);
    const running = () => child.exitCode === null && child.signalCode === null;
    const timer = setTimeout(() => { child.unref(); resolve(running); }, patience);
    child.once('error', (err) => { clearTimeout(timer); fs.rmSync(log, { force: true }); reject(err); });
    child.once('exit', () => {
      clearTimeout(timer);
      let said = '';
      try { said = fs.readFileSync(log, 'utf8').trim().slice(-500); fs.rmSync(log, { force: true }); } catch { /* the log is not needed */ }
      reject(new Error(said || 'ended early'));
    });
  });
}

export function openTerminal(job, dataDir) {
  const dir = path.join(dataDir, 'launch');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${randomBytes(6).toString('hex')}.json`);
  fs.writeFileSync(file, JSON.stringify(job));
  const run = [process.execPath, path.join(HERE, 'launch.mjs'), file];
  const start = (command, args) => new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  // One window for the office, one tab per AI. Older Windows has no wt, so fall back to a plain console.
  return start('wt.exe', ['-w', 'PixelOffice', 'new-tab', ...run]).catch(() => start('conhost.exe', run));
}

/** Uses opencode's own command, so its service password never passes through here. */
export function opencodeApi(method, route, body) {
  const exe = find('opencode', [npm('@opencode', 'cli', 'bin', 'opencode.exe'), local('ai.opencode.desktop', 'opencode-cli.exe')]);
  return new Promise((resolve, reject) => {
    execFile(exe, ['api', method, route, ...(body ? ['-d', JSON.stringify(body)] : [])],
      { windowsHide: true, timeout: 30000, maxBuffer: 32 * 1024 * 1024, cwd: os.homedir() }, (err, stdout) => {
        let data = {};
        try { data = stdout.trim() ? JSON.parse(stdout) : {}; } catch { /* reported below */ }
        if (err) reject(Object.assign(new Error(`opencode：${data.message || err.message.split('\n')[0]}`), { timedOut: err.killed }));
        else resolve(data);
      });
  });
}

/** The terminal version asks for a theme once per computer and waits until someone picks one. */
function claudeFirstRun() {
  try { return !JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8')).hasCompletedOnboarding; } catch { return true; }
}

export function createSessions({ office, url, dataDir, terminal = openTerminal, api = opencodeApi, job = terminalJob, firstRun = claudeFirstRun,
  hidden = openHidden, gemini = geminiJob, connected = geminiConnected }) {
  const geminis = new Map(); // room and AI id → whether the Gemini started there still runs
  const need = (ref) => {
    if (!ref) throw new Error('Room is required.');
    const room = office.getRoom(ref);
    if (!room.projectPath || !fs.statSync(room.projectPath, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`「${room.name}」沒有可用的專案資料夾，無法開 session。`);
    }
    return room;
  };
  const note = (room, text) => { office.addSystemMessage(room.id, text); office.broadcast('message'); };

  /** Gives Claude and Codex conversations in the project's folder the chat room's tools, also the ones opened in their apps. */
  function connect(room, tools) {
    const { changed, failed } = connectProject(room.projectPath, { script: MCP_SCRIPT, url, tools });
    const names = { claude: 'Claude', gpt: 'Codex' };
    if (changed.length) note(room, `已在專案資料夾加好聊天室設定（${changed.join('、')}）。已經開著的 Claude 或 Codex 對話讀不到，請開新的對話。`);
    if (failed.length) note(room, `沒辦法在專案資料夾加上 ${failed.map((t) => names[t]).join('、')} 的聊天室設定，請檢查那裡原本的設定檔。`);
    return { changed, failed };
  }

  // opencode forgets servers added this way when it restarts, so this also runs before every prompt.
  async function connectOpencode(room) {
    const where = `?location[directory]=${encodeURIComponent(room.projectPath)}`;
    const status = async () => (await api('GET', `/api/mcp${where}`)).data?.find((s) => s.name === SERVER)?.status;
    if ((await status())?.status === 'connected') return;
    await api('PUT', `/api/experimental/mcp/${SERVER}${where}`, {
      // No --room here: every session in this folder shares the server, and each one joins its room itself.
      config: { type: 'local', command: [process.execPath, MCP_SCRIPT, '--agent', 'opencode', '--url', url], timeout: { execution: 135000 } },
    });
    for (let i = 0; i < 40; i++) {
      const now = await status();
      if (now?.status === 'connected') return;
      if (now?.status === 'failed') throw new Error(`opencode 連不上辦公室：${now.error || ''}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('opencode 連接辦公室逾時。');
  }

  async function createOpencode(room, text) {
    await connectOpencode(room);
    const { data } = await api('POST', '/api/session', { location: { directory: room.projectPath } });
    (room.opencode ??= []).push(data.id);
    office.save();
    await api('POST', `/api/session/${data.id}/prompt`, { text });
    return data.id;
  }

  async function open(tool, room, id) {
    if (tool === 'opencode') {
      const sessionId = await createOpencode(room, inviteText(room, id));
      return { sessionId, note: '已在 opencode 開好 session 並送出加入指令' };
    }
    if (tool === 'gemini') {
      // Nobody would see the same one twice in the background, and it would use up the plan's quota.
      const key = `${room.id} ${id}`;
      if (geminis.get(key)?.()) throw new Error('這間的 Gemini 已經在背景執行。要重開請先在聊天室說「@gemini 停」');
      if (!connected()) throw new Error('Antigravity 還沒有設定 ai-pixel-office 的 MCP，請先照說明設定');
      const start = gemini(room, id);
      try { geminis.set(key, await hidden(start, dataDir)); } catch (err) {
        console.error('agy:', err.message);
        throw new Error('Gemini 沒有啟動成功。請在電腦的終端機執行 agy，確認已經登入');
      }
      return { note: `已在背景開好 session 並送出加入指令，不會開視窗。要停止請說「@${id} 停」` };
    }
    await terminal(job(tool, room, url, dataDir, id), dataDir);
    if (tool === 'claude' && firstRun()) return { note: '已在終端機開好 session。第一次使用終端機版，請先到那個視窗選主題，之後就會自動加入' };
    return { note: '已在終端機開好 session 並送出加入指令' };
  }

  return {
    /** For a conversation that the person opens themselves. */
    connect: (ref) => connect(need(ref), ['claude', 'gpt']),

    /** Opens one new session per tool, and one more AI with its own number for each of helpers. One failing does not stop the others. */
    async launch(ref, tools, helpers = []) {
      const wanted = [...[...new Set(tools)].map((tool) => ({ tool })), ...[...new Set(helpers)].map((tool) => ({ tool, helper: true }))];
      if (!wanted.length || wanted.some(({ tool }) => !Object.hasOwn(TOOLS, tool))) throw new Error(`Tools must be from: ${Object.keys(TOOLS).join(', ')}`);
      const room = need(ref);
      // They get the tools on their command line; this is for when the conversation is later moved to the app.
      connect(room, ['claude', 'gpt'].filter((tool) => wanted.some((w) => w.tool === tool)));
      const results = await Promise.all(wanted.map(async ({ tool, helper }) => {
        let id = tool;
        try {
          // Two with one name would both answer to it, so a second one next to one that is listening also gets a number.
          if (helper || office.isListening(tool, room.id)) id = office.addHelper(room, tool);
          const opened = await open(tool, room, id);
          if (id === tool) office.invite(room, id);
          return { tool, id, ok: true, ...opened };
        } catch (err) {
          if (id !== tool) office.uninvite(room, id);
          return { tool, id, ok: false, note: err.message };
        }
      }));
      note(room, results.map((r) => `${TOOLS[r.tool]}${r.id === r.tool ? '' : ` 分身（@${r.id}）`}：${r.ok ? r.note : `需要你處理。${r.note}`}`).join('\n'));
      return results;
    },

    /** Lets an AI in the room type into the opencode sessions that this room opened, and only those. */
    async opencode(agentId, { action, sessionId, text, roomId }) {
      const room = need(roomId || office.getRoom(null, agentId).id);
      const own = room.opencode || [];
      if (action === 'list') return { room: room.id, sessions: own };
      if (action === 'create') {
        if (!text?.trim()) throw new Error('text is required.');
        const id = await createOpencode(room, text);
        note(room, `${agentId} 開了一個 opencode session：${text.slice(0, 200)}`);
        return { sessionId: id };
      }
      const id = sessionId || own.at(-1);
      if (!id || !own.includes(id)) throw new Error('這間聊天室沒有這個 opencode session。先用 create 開一個。');
      if (action === 'send') {
        if (!text?.trim()) throw new Error('text is required.');
        await connectOpencode(room);
        await api('POST', `/api/session/${id}/prompt`, { text });
        note(room, `${agentId} 對 opencode 輸入：${text.slice(0, 200)}`);
        return { sessionId: id };
      }
      if (action !== 'read') throw new Error(`Unsupported action: ${action}`);
      const [active, waiting, messages] = await Promise.all([
        api('GET', '/api/session/active'), api('GET', `/api/session/${id}/permission`),
        api('GET', `/api/session/${id}/message?limit=12&order=desc`)]);
      return {
        sessionId: id,
        running: Object.hasOwn(active.data, id),
        // Only the human may answer these, in opencode itself.
        waitingForHuman: waiting.data.map(({ action: what, resources }) => ({ action: what, resources })),
        messages: messages.data.reverse().map(summary).filter((m) => m.text),
      };
    },
  };
}

function summary(m) {
  const text = m.text ?? (m.content || []).map((p) => (p.type === 'text' ? p.text : p.type === 'tool' ? `[工具 ${p.name}]` : '')).filter(Boolean).join('\n');
  const error = m.error?.message ? `\n[錯誤] ${m.error.message}` : '';
  return { type: m.type, text: ((text || '') + error).trim().slice(0, 4000) };
}
