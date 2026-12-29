// Lists the conversations of every AI tool on this computer and opens one in its own app.
// Everything is read from the tools' own files, and nothing in them is ever changed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { claudeResumeJob, openTerminal, sendToAntigravity } from './sessions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const HOUR = 3600_000;
const TAIL = 4 * 1024 * 1024;
export const APPS = { antigravity: 'Antigravity', claude: 'Claude', codex: 'Codex', opencode: 'opencode' };

// --- Small helpers ---
const list = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
const mtime = (file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
const oneLine = (text) => (text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
const plainPath = (p) => (p || '').replace(/^\\\\\?\\/, '').replace(/\//g, '\\').replace(/^[a-z]:/, (drive) => drive.toUpperCase());

function query(file, sql, ...args) {
  if (!fs.existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}

function readPart(file, start, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    return buffer.subarray(0, fs.readSync(fd, buffer, 0, length, start));
  } finally { fs.closeSync(fd); }
}

/** The parsed lines at the end of a log. A line cut in half by the limit is not valid JSON and drops out. */
function lastLines(file) {
  const size = fs.statSync(file).size;
  return readPart(file, Math.max(0, size - TAIL), Math.min(size, TAIL)).toString('utf8').split('\n').map(parse).filter(Boolean);
}

/** Remembers what was worked out from a file until the file changes. */
function cached(work) {
  const known = new Map();
  return (file) => {
    const { mtimeMs, size } = fs.statSync(file);
    const hit = known.get(file);
    if (hit?.mtimeMs === mtimeMs && hit.size === size) return hit.value;
    const value = work(file, size);
    known.set(file, { mtimeMs, size, value });
    return value;
  };
}

function runningPrograms() {
  return new Promise((resolve, reject) => {
    execFile('tasklist.exe', ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 60000 }, (err, stdout) => {
      if (err) return reject(new Error('無法讀取執行中的程式'));
      const programs = new Map();
      for (const [, name, pid] of stdout.matchAll(/^"([^"]+)","(\d+)"/gm)) programs.set(Number(pid), name.toLowerCase());
      resolve(programs);
    });
  });
}

function processExists(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } // signal 0 only asks
}

/** Joins neighbouring tool calls into one line such as "shell ×3、read". */
function tidy(messages, limit) {
  const out = [];
  for (const m of messages) {
    const last = out.at(-1);
    if (m.role === 'tool' && last?.role === 'tool') last.tools.push(...m.tools);
    else if (m.role === 'tool' || m.text?.trim()) out.push({ ...m });
  }
  return out.slice(-limit).map(({ tools, ...m }) => {
    if (!tools) return { ...m, text: m.text.trim().slice(0, 20000) };
    const counts = new Map();
    for (const name of tools) counts.set(name, (counts.get(name) || 0) + 1);
    return { ...m, text: [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join('、') };
  });
}

// Text the apps add around what the person typed.
const typed = (text) => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
const isInjected = (text) => /^<([a-z][\w-]*)[^>]*>[\s\S]*<\/\1>$/i.test(text) || text.startsWith('# AGENTS.md');

// --- One reader per tool. `since` is the oldest activity to include; running conversations are always included. ---
function claudeReader(home) {
  const dir = path.join(home, '.claude');
  const readJson = cached((file) => parse(fs.readFileSync(file, 'utf8')));
  const logInfo = cached((file, size) => {
    const lines = readPart(file, 0, Math.min(size, 256 * 1024)).toString('utf8').split('\n').map(parse).filter(Boolean);
    const first = lines.find((l) => l.type === 'user' && !l.isMeta && textOf(l));
    return { entry: lines.find((l) => l.entrypoint)?.entrypoint, cwd: lines.find((l) => l.cwd)?.cwd, title: oneLine(first && typed(textOf(first))) };
  });
  const textOf = (line) => {
    const content = line.message?.content;
    return typeof content === 'string' ? content : (content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  };
  const logs = () => list(path.join(dir, 'projects')).flatMap((project) =>
    list(path.join(dir, 'projects', project)).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, 'projects', project, f)));

  // The desktop app keeps its own list, which still knows a conversation after its process has been put to sleep.
  function desktop() {
    const roots = [path.join(home, 'AppData', 'Roaming', 'Claude'), ...list(path.join(home, 'AppData', 'Local', 'Claude-Data')).map((d) => path.join(home, 'AppData', 'Local', 'Claude-Data', d))];
    const found = [];
    for (const root of roots) {
      const top = path.join(root, 'claude-code-sessions');
      for (const a of list(top)) for (const b of list(path.join(top, a))) for (const f of list(path.join(top, a, b))) {
        if (!/^local_[\w-]+\.json$/.test(f)) continue;
        try { const s = readJson(path.join(top, a, b, f)); if (s?.sessionId) found.push(s); } catch { /* being rewritten */ }
      }
    }
    return found;
  }

  return {
    list({ since, programs }) {
      const out = [], seen = new Set(), known = desktop(), files = new Map(logs().map((f) => [path.basename(f, '.jsonl'), f]));
      for (const f of list(path.join(dir, 'sessions'))) {
        if (!/^\d+\.json$/.test(f)) continue;
        const s = parse(fs.readFileSync(path.join(dir, 'sessions', f), 'utf8'));
        if (!s?.sessionId || !programs.has(s.pid, 'claude')) continue;
        seen.add(s.sessionId).add(s.hostSessionId);
        // opencode and scripts drive Claude in the background; opencode's own entry already covers those.
        if (s.entrypoint !== 'claude-desktop' && s.entrypoint !== 'cli') continue;
        const app = known.find((k) => k.sessionId === s.hostSessionId);
        out.push({
          id: s.sessionId, title: app?.title || s.name, cwd: s.cwd, updated: Math.max(s.updatedAt || s.startedAt || 0, files.has(s.sessionId) ? mtime(files.get(s.sessionId)) : 0),
          status: s.status === 'idle' || !s.status ? 'idle' : /wait|input|permission/.test(s.status) ? 'waiting' : 'running',
          where: s.entrypoint === 'cli' ? 'terminal' : 'app', host: s.hostSessionId, pid: s.entrypoint === 'cli' ? s.pid : undefined,
        });
      }
      for (const s of known) {
        const old = seen.has(s.sessionId) || seen.has(s.cliSessionId);
        seen.add(s.cliSessionId);
        if (old || s.isArchived || !s.cliSessionId || s.lastActivityAt < since) continue;
        out.push({ id: s.cliSessionId, title: s.title, cwd: s.cwd, updated: s.lastActivityAt, status: 'idle', where: 'app', host: s.sessionId });
      }
      for (const [id, file] of files) {
        if (seen.has(id) || mtime(file) < since) continue;
        const info = logInfo(file);
        if (info.entry === 'cli') out.push({ id, title: info.title, cwd: info.cwd, updated: mtime(file), status: 'idle', where: 'terminal' });
      }
      return out;
    },
    messages(id) {
      const file = logs().filter((f) => path.basename(f) === `${id}.jsonl`).sort((a, b) => mtime(b) - mtime(a))[0];
      return file ? lastLines(file).filter((l) => (l.type === 'user' || l.type === 'assistant') && !l.isSidechain && !l.isMeta).flatMap((l) => {
        const text = typed(textOf(l)), time = Date.parse(l.timestamp) || 0;
        const tools = Array.isArray(l.message?.content) ? l.message.content.filter((c) => c.type === 'tool_use').map((c) => c.name) : [];
        return [...(text && !isInjected(text) ? [{ role: l.type, text, time }] : []), ...(tools.length ? [{ role: 'tool', tools, time }] : [])];
      }) : [];
    },
  };
}

function codexReader(home) {
  const dir = path.join(home, '.codex');
  // The number in the name goes up when Codex changes the format.
  const db = () => path.join(dir, list(dir).filter((f) => /^state_\d+\.sqlite$/.test(f)).sort((a, b) => parseInt(b.slice(6)) - parseInt(a.slice(6)))[0] || 'none');
  /** A turn is open when its start is the last marker in the log. Long turns are megabytes, so search back in steps. */
  const turnOpen = cached((file, size) => {
    const step = 1024 * 1024, overlap = 64;
    for (let end = size; end > 0; end -= step) {
      const start = Math.max(0, end - step);
      const text = readPart(file, start, Math.min(size, end + overlap) - start).toString('latin1');
      const started = text.lastIndexOf('"type":"task_started"');
      const ended = Math.max(text.lastIndexOf('"type":"task_complete"'), text.lastIndexOf('"type":"turn_aborted"'));
      if (started >= 0 || ended >= 0) return started > ended;
    }
    return false;
  });
  return {
    list({ since, programs, now }) {
      const open = programs.open('codex.exe');
      return query(db(), `select id, name, title, cwd, source, rollout_path, updated_at_ms from threads
        where archived = 0 and source in ('vscode', 'cli') and updated_at_ms >= ? order by updated_at_ms desc`, since).map((r) => {
        const file = plainPath(r.rollout_path), written = mtime(file);
        // A turn cut off by a crash never gets its end marker, so silence for this long counts as stopped.
        const running = open && written > now - HOUR / 4 && turnOpen(file);
        return { id: r.id, title: r.name || r.title, cwd: plainPath(r.cwd), updated: Math.max(r.updated_at_ms, written), status: running ? 'running' : 'idle', where: r.source === 'cli' ? 'terminal' : 'app' };
      });
    },
    messages(id) {
      const file = plainPath(query(db(), 'select rollout_path from threads where id = ?', id)[0]?.rollout_path);
      return file && fs.existsSync(file) ? lastLines(file).filter((l) => l.type === 'response_item').flatMap(({ payload: p = {}, timestamp }) => {
        const time = Date.parse(timestamp) || 0;
        if (p.type === 'function_call' || p.type === 'custom_tool_call') return [{ role: 'tool', tools: [p.name], time }];
        if (p.type !== 'message' || (p.role !== 'user' && p.role !== 'assistant')) return [];
        const text = (p.content || []).map((c) => c.text || '').filter((t) => t && !isInjected(t.trim())).join('\n');
        return [{ role: p.role, text, time }];
      }) : [];
    },
  };
}

function opencodeReader(home) {
  const db = path.join(home, '.local', 'share', 'opencode', 'opencode.db');
  return {
    list({ since, programs }) {
      const open = programs.open('opencode');
      const busy = '(time_compacting is not null or coalesce(time_busy, 0) > coalesce(time_idle, 0))';
      // A conversation is still working while a subagent it started is, even after its own turn ended.
      return query(db, `select id, title, slug, directory, time_updated, ${busy} or id in (select parent_id from session_v2 where parent_id is not null and ${busy}) as busy
        from session_v2 where parent_id is null and time_archived is null and time_updated >= ? order by time_updated desc`, since).map((r) => ({
        id: r.id, title: r.title || r.slug, cwd: plainPath(r.directory), updated: r.time_updated, where: 'app',
        status: open && r.busy ? 'running' : 'idle',
      }));
    },
    messages(id) {
      const users = query(db, "select time_created as time, data from session_message where session_id = ? and type = 'user'", id)
        .map((r) => ({ role: 'user', text: parse(r.data)?.text || '', time: r.time }));
      const parts = query(db, `select p.time_created as time, p.type, p.data from session_part p join session_message m on m.id = p.message_id
        where p.session_id = ? and m.type = 'assistant' and p.type in ('text', 'tool') order by m.seq, p.ordinal`, id).map((r) => {
        const data = parse(r.data) || {};
        return r.type === 'tool' ? { role: 'tool', tools: [data.name || data.tool || '工具'], time: r.time } : { role: 'assistant', text: data.text || '', time: r.time };
      });
      return [...users, ...parts].sort((a, b) => a.time - b.time);
    },
  };
}

function antigravityReader(home) {
  const dir = path.join(home, '.gemini', 'antigravity');
  const db = path.join(dir, 'conversation_summaries.db');
  const folder = (uris) => {
    try { return fileURLToPath(new URL(decodeURIComponent(parse(uris)[0]).replace(/[%#?]/g, encodeURIComponent)), { windows: true }); } catch { return ''; }
  };
  return {
    list({ since, programs }) {
      const open = programs.open('antigravity.exe');
      return query(db, `select conversation_id, title, preview, status, not_fully_idle, last_modified_time, workspace_uris
        from conversation_summaries where killed = 0 and parent_conversation_id = ''`).map((r) => ({
        id: r.conversation_id, title: r.title || r.preview, cwd: plainPath(folder(r.workspace_uris)), where: 'app',
        updated: Date.parse(r.last_modified_time.replace(' ', 'T')) || 0,
        status: !open ? 'idle' : /WAIT/.test(r.status) ? 'waiting' : (r.status && !/IDLE|UNSPECIFIED/.test(r.status)) || r.not_fully_idle ? 'running' : 'idle',
      })).filter((s) => s.updated >= since || s.status !== 'idle');
    },
    messages(id) {
      const file = path.join(dir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
      return fs.existsSync(file) ? lastLines(file).flatMap((l) => {
        const time = Date.parse(l.created_at) || 0, text = l.content || l.response || '';
        if (l.type === 'USER_INPUT') return [{ role: 'user', text: /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(text)?.[1] ?? text, time }];
        if (l.type !== 'PLANNER_RESPONSE') return [];
        return [{ role: 'assistant', text, time }, ...(l.tool_calls?.length ? [{ role: 'tool', tools: l.tool_calls.map((t) => t.name), time }] : [])];
      }) : [];
    },
  };
}

// --- Opening ---
function openLink(url) {
  return new Promise((resolve, reject) => {
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true, timeout: 15000 }, (err) => (err ? reject(new Error('無法開啟連結')) : resolve()));
  });
}

/** Brings forward the terminal window, and its tab when the title matches. */
function focusTerminal({ pid = 0, title }) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'focus-terminal.ps1'), '-Id', String(pid), '-Title', title],
      { windowsHide: true, timeout: 20000 }, (err, stdout) => resolve(!err && stdout.includes('focused')));
  });
}

const ANTIGRAVITY_NOTES = {
  'no-window': 'Antigravity 沒有開起來',
  'not-listed': '已切到 Antigravity，但側欄裡找不到這個對話。側欄如果是收起來的，請先打開；也可能已經封存',
  'not-opened': '已在 Antigravity 按下這個對話，但畫面沒有切過去，請再試一次',
};

export function createSessionList({ dataDir, home = os.homedir(), programs = runningPrograms, exists = processExists, patience = 1000, link = openLink, focus = focusTerminal,
  gemini = sendToAntigravity, terminal = openTerminal, now = Date.now }) {
  const readers = { antigravity: antigravityReader(home), claude: claudeReader(home), codex: codexReader(home), opencode: opencodeReader(home) };
  let names = null, namesAt = 0, asking = null;
  /** Windows can take many seconds to name its programs when the computer is busy, so never hold the list up for that. */
  async function currentPrograms() {
    if (!asking && (!names || now() - namesAt > 10000)) {
      asking = programs().then((value) => { names = value; namesAt = now(); }).catch(() => {}).finally(() => { asking = null; });
    }
    if (asking && !names) {
      let timer;
      await Promise.race([asking, new Promise((resolve) => { timer = setTimeout(resolve, patience); })]);
      clearTimeout(timer);
    }
    const known = names; // until the names are in, trust what the tools wrote themselves
    return {
      has: (pid, name) => exists(pid) && (known?.get(pid) ?? name).startsWith(name),
      open: (name) => !known || [...known.values()].some((p) => p.startsWith(name)),
    };
  }
  const reader = (tool, id) => {
    if (!Object.hasOwn(readers, tool) || !ID.test(id || '')) throw new Error('沒有這個對話。');
    return readers[tool];
  };

  async function all(hours = 24) {
    const context = { since: now() - hours * HOUR, now: now(), programs: await currentPrograms() };
    const sessions = [], errors = [];
    for (const [tool, source] of Object.entries(readers)) {
      // One tool changing its format must not hide the others.
      try {
        for (const s of source.list(context)) sessions.push({ ...s, tool, title: oneLine(s.title) || '未命名', cwd: s.cwd || '' });
      } catch (err) { errors.push(`${APPS[tool]}：${err.message}`); }
    }
    const rank = (s) => (s.status === 'idle' ? 1 : 0);
    return { sessions: sessions.sort((a, b) => rank(a) - rank(b) || b.updated - a.updated), errors };
  }

  return {
    list: all,
    messages: (tool, id, limit = 150) => tidy(reader(tool, id).messages(id), limit),
    async open(tool, id) {
      const source = reader(tool, id);
      const s = source.list({ since: 0, now: now(), programs: await currentPrograms() }).find((item) => item.id === id);
      if (!s) throw new Error('找不到這個對話，可能已經封存或刪除。');
      if (tool === 'antigravity') {
        const { sent, reason } = await gemini({ open: id, folder: path.win32.basename(s.cwd) }, dataDir);
        if (!sent) throw new Error(ANTIGRAVITY_NOTES[reason] || '無法操作 Antigravity 的視窗');
      } else if (tool === 'opencode') await link(`opencode://session?id=${id}`);
      else if (tool === 'claude' && s.where === 'app') await link(`claude://code/continue?session=${s.host}`);
      else if (s.where === 'terminal' && (s.pid || s.status !== 'idle')) {
        // Opening it a second time would put two writers on one conversation.
        if (!await focus({ pid: s.pid, title: oneLine(s.title) })) throw new Error('這個對話正在終端機裡執行，但找不到那個視窗，請自己切過去。');
      } else if (tool === 'claude') await terminal(claudeResumeJob(id, oneLine(s.title), s.cwd), dataDir);
      else await link(`codex://threads/${id}`);
      return { opened: true };
    },
  };
}
