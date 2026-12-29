// Lists the conversations of every AI tool on this computer and opens one in its own app.
// Everything is read from the tools' own files, and nothing in them is ever changed. Sending is in session-send.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { agyResumeJob, claudeDesktopJob, claudeResumeJob, opencodeApi, openTerminal } from './sessions.mjs';
import { MAX_IMAGE_BYTES, asImage, readImage } from './images.mjs';
import { SendError, createSender, sendRule } from './session-send.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const HOUR = 3600_000;
// How far back to read a log. Pictures are megabytes of text in it, so look further when little was said in the first part.
const TAILS = [4, 16, 48].map((mb) => mb * 1024 * 1024);
const ENOUGH = 60;
const PICTURE = /^[A-Za-z0-9_-]{1,100}\.\d{1,3}$/;
const TOOL_PICTURES = 8;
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

/** The parsed lines at the end of a log, each with its place in the file. A line cut in half by the limit is not valid JSON and drops out. */
function lastLines(file, tail) {
  const size = fs.statSync(file).size, start = Math.max(0, size - tail), part = readPart(file, start, Math.min(size, tail)), out = [];
  for (let from = 0; from < part.length;) {
    const end = part.indexOf(10, from), to = end < 0 ? part.length : end;
    const value = parse(part.toString('utf8', from, to));
    if (value && typeof value === 'object') out.push({ value, start: start + from, length: to - from });
    from = to + 1;
  }
  return out;
}

/**
 * Reads conversations that are kept as a log. `read` turns one line into messages; a picture in them is only a key such as "line.0".
 * `find` gets the picture itself out of a line again, so a key can never lead to anything outside this conversation's own log.
 */
function logReader({ fileOf, read, find }) {
  let last = {}; // the conversation on screen is asked for every few seconds
  function load(id) {
    const file = fileOf(id);
    if (!file || !fs.existsSync(file)) return { messages: [], places: new Map() };
    const { mtimeMs, size } = fs.statSync(file);
    if (last.file === file && last.mtimeMs === mtimeMs && last.size === size) return last;
    for (const tail of TAILS) {
      const messages = [], places = new Map();
      for (const { value, ...place } of lastLines(file, tail)) {
        for (const m of read(value, messages, id)) messages.push(m);
        for (const key of find(value, id).keys()) places.set(key, place);
      }
      last = { file, mtimeMs, size, messages, places };
      if (tail >= size || messages.filter((m) => m.role !== 'tool').length >= ENOUGH) break;
    }
    return last;
  }
  return {
    messages: (id) => load(id).messages.map((m) => ({ ...m, ...(m.tools && { tools: [...m.tools] }) })),
    picture(id, key) {
      const place = load(id).places.get(key), line = place && parse(readPart(fileOf(id), place.start, place.length).toString('utf8'));
      return line && find(line, id).get(key);
    },
  };
}

/** The pictures of one line as key → source, where a source is { data: base64 } or { path }. */
const numbered = (name, sources) => new Map(sources.map((source, i) => [`${name}.${i}`, source]));
const dataUrl = (url) => ({ data: /^data:image\/[\w.+-]+;base64,(.+)$/s.exec(url || '')?.[1] });

/** A picture file on one of this computer's drives, or null. Never a network path: opening one would contact another computer. */
function localPicture(link) {
  let file = link.trim().replace(/^<|>$/g, '').replace(/^file:\/\/\//i, '');
  try { file = decodeURIComponent(file); } catch { /* a plain path with a percent sign */ }
  file = file.replace(/^\/(?=[A-Za-z]:)/, '').replace(/\//g, '\\');
  return /^[A-Za-z]:\\[^:*?"<>|\r\n]+\.(?:png|jpe?g|gif|webp)$/i.test(file) ? file : null;
}
const SHOWN = /!\[([^\]\n]*)\]\((<[^>\n]+>|[^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)/g;
/** Pictures an AI shows in its answer as ![name](C:\...), and the answer without those marks. */
const shownPictures = (text) => [...text.matchAll(SHOWN)].map((m) => localPicture(m[2])).filter(Boolean).map((file) => ({ path: file }));
const withoutPictures = (text) => text.replace(SHOWN, (mark, name, link) => (localPicture(link) ? name : mark));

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

// Claude runs each command in a shell that carries one of these marks. Its MCP servers and own helpers do not have them.
const CLAUDE_SHELL = '[.]claude[\\\\/]shell-snapshots|__CLAUDE_|__claudeCode';
// The command lines are only compared inside this query; what comes back is number, parent, whether it matched, and name.
const PROGRAM_QUERY = `$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine |
  ForEach-Object { '{0},{1},{2},{3}' -f $_.ProcessId, $_.ParentProcessId, [int]($_.CommandLine -match '${CLAUDE_SHELL}'), $_.Name }`;

/** `names`: every program by its number. `shells`: the numbers of the programs that have a Claude command running directly under them. */
export function readPrograms(text) {
  const names = new Map(), shells = new Set();
  for (const [, pid, parent, marked, name] of text.matchAll(/^(\d+),(\d+),([01]),(.+?)\r?$/gm)) {
    names.set(Number(pid), name.toLowerCase());
    if (marked === '1' && /^(bash|sh|cmd|powershell|pwsh)\.exe$/i.test(name)) shells.add(Number(parent));
  }
  return { names, shells };
}

function runningPrograms() {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PROGRAM_QUERY], { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 60000 }, (err, stdout) => {
      const found = err ? null : readPrograms(stdout);
      if (!found?.names.size) return reject(new Error('無法讀取執行中的程式'));
      resolve(found);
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
    if (m.role === 'tool' && last?.role === 'tool') {
      last.tools.push(...m.tools);
      if (m.images?.length) last.images = [...(last.images || []), ...m.images];
    } else if (m.role === 'tool' || m.text?.trim() || m.images?.length) out.push({ ...m });
  }
  return out.slice(-limit).map(({ tools, images, ...m }) => {
    if (images?.length) m.images = tools ? images.slice(-TOOL_PICTURES) : images;
    if (!tools) return { ...m, text: (m.text || '').trim().slice(0, 20000) };
    const counts = new Map();
    for (const name of tools) counts.set(name, (counts.get(name) || 0) + 1);
    const more = (images?.length || 0) - TOOL_PICTURES;
    return { ...m, text: [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join('、') + (more > 0 ? `（另有 ${more} 張較早的圖片沒有列出）` : '') };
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

  const blocks = (line) => (Array.isArray(line.message?.content) ? line.message.content : []);
  const pictures = (list) => (Array.isArray(list) ? list : []).filter((c) => c?.type === 'image' && c.source?.type === 'base64').map((c) => ({ data: c.source.data }));
  const attached = (line) => (line.type === 'attachment' && line.attachment?.type === 'file' && line.attachment.content?.type === 'image' ? line.attachment : null);
  const spoken = (line) => (line.type === 'user' || line.type === 'assistant') && !line.isSidechain && !line.isMeta;
  // Files that Claude hands over with its own tool for that.
  const handed = (line) => blocks(line).filter((c) => c.type === 'tool_use' && c.name === 'SendUserFile' && Array.isArray(c.input?.files))
    .flatMap((c) => c.input.files).map((f) => localPicture(String(f))).filter(Boolean).map((file) => ({ path: file }));
  const said = (line) => (line.type === 'user' ? pictures(blocks(line)) : [...shownPictures(textOf(line)), ...handed(line)]);
  const results = (line) => blocks(line).filter((c) => c.type === 'tool_result').flatMap((c) => pictures(c.content));

  const log = logReader({
    fileOf: (id) => logs().filter((f) => path.basename(f) === `${id}.jsonl`).sort((a, b) => mtime(b) - mtime(a))[0],
    find(l) {
      if (!l.uuid || l.isSidechain) return new Map();
      if (attached(l)) return numbered(l.uuid, [{ data: attached(l).content.file?.base64 }]);
      return spoken(l) ? numbered(l.uuid, [...said(l), ...results(l)]) : new Map();
    },
    read(l, before) {
      const file = !l.isSidechain && attached(l);
      if (file) {
        // A picture named as @"C:\..." in the message follows on its own line.
        const m = before.findLast((b) => b.role === 'user');
        if (!m) return [];
        const plain = (p) => p.replace(/\//g, '\\').toLowerCase();
        m.text = m.text.replace(/@"([^"\n]+)"/g, (mark, name) => (plain(name) === plain(file.filename || '') ? '' : mark)).trim();
        m.images = [...(m.images || []), `${l.uuid}.0`];
        return [];
      }
      if (!spoken(l)) return [];
      const text = typed(textOf(l)), time = Date.parse(l.timestamp) || 0, mine = said(l).map((_, i) => `${l.uuid}.${i}`);
      const tools = blocks(l).filter((c) => c.type === 'tool_use').map((c) => c.name), seen = results(l).map((_, i) => `${l.uuid}.${mine.length + i}`);
      const words = !text || isInjected(text) ? '' : l.type === 'user' ? text : withoutPictures(text);
      return [...(words || mine.length ? [{ role: l.type, text: words, time, ...(mine.length && { images: mine }) }] : []),
        ...(tools.length || seen.length ? [{ role: 'tool', tools, time, ...(seen.length && { images: seen }) }] : [])];
    },
  });

  return {
    ...log,
    /** Whether the desktop app has this conversation in its own list. */
    inApp: (id) => desktop().some((s) => s.cliSessionId === id && !s.isArchived),
    list({ since, programs }) {
      const out = [], seen = new Set(), known = desktop(), files = new Map(logs().map((f) => [path.basename(f, '.jsonl'), f]));
      for (const f of list(path.join(dir, 'sessions'))) {
        if (!/^\d+\.json$/.test(f)) continue;
        const s = parse(fs.readFileSync(path.join(dir, 'sessions', f), 'utf8'));
        if (!s?.sessionId || !programs.has(s.pid, 'claude')) continue;
        seen.add(s.sessionId).add(s.hostSessionId);
        // opencode and scripts drive Claude in the background; opencode's own entry already covers those.
        const background = s.entrypoint === 'sdk-cli' && files.has(s.sessionId) && logInfo(files.get(s.sessionId)).entry === 'cli';
        if (s.entrypoint !== 'claude-desktop' && s.entrypoint !== 'cli' && !background) continue;
        // A terminal conversation that got a message from here keeps its place while it is answered.
        if (background) {
          const file = files.get(s.sessionId);
          out.push({ id: s.sessionId, title: logInfo(file).title, cwd: s.cwd, updated: mtime(file), status: 'running', where: 'terminal', background: true });
          continue;
        }
        const app = known.find((k) => k.sessionId === s.hostSessionId);
        // Its turn is over, but a command it left running (such as listening to the chat room) will wake it up again.
        const resting = programs.leftRunning(s.pid, s.statusUpdatedAt) ? 'standby' : 'idle';
        out.push({
          id: s.sessionId, title: app?.title || s.name, cwd: s.cwd, updated: Math.max(s.updatedAt || s.startedAt || 0, files.has(s.sessionId) ? mtime(files.get(s.sessionId)) : 0),
          status: s.status === 'idle' || !s.status ? resting : /wait|input|permission/.test(s.status) ? 'waiting' : 'running',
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
  /** When the last thing in the log is a call that only waits and has no answer yet: since when, and until when that can last. */
  const waiting = cached((file) => {
    const last = lastLines(file, 256 * 1024).findLast(({ value }) => value.type === 'response_item')?.value, call = last?.payload, asked = call?.arguments ?? call?.input ?? '';
    if (!/^(function|custom_tool)_call$/.test(call?.type || '') || (call.name !== 'wait' && !/wait_for_messages/.test(call.name + asked))) return null;
    const since = Date.parse(last.timestamp) || 0;
    return { since, until: since + Math.max(HOUR / 4, (Number(/"yield_time_ms"\s*:\s*(\d+)/.exec(asked)?.[1]) || 0) + HOUR / 12) };
  });
  const pictures = (list) => (Array.isArray(list) ? list : []).filter((c) => c?.type === 'input_image').map((c) => dataUrl(c.image_url));
  const textIn = (p) => (p.content || []).map((c) => c.text || '').filter((t) => t && !isInjected(t.trim()) && !/^(<image\b[^>]*>|<\/image>)$/.test(t.trim())).join('\n');
  /** What one entry shows: pictures in a message, made by Codex, or looked at with a tool. */
  function sources(p) {
    if (p.type === 'message' && p.role === 'user') return pictures(p.content);
    if (p.type === 'message' && p.role === 'assistant') return shownPictures(textIn(p));
    if (p.type === 'image_generation_call') return p.result ? [{ data: p.result }] : [];
    return /_call_output$/.test(p.type || '') ? pictures(p.output) : [];
  }
  const name = ({ payload: p, timestamp, ordinal }) => String(p.id || (ordinal ?? `t${Date.parse(timestamp)}`)).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 100);
  const log = logReader({
    fileOf: (id) => plainPath(query(db(), 'select rollout_path from threads where id = ?', id)[0]?.rollout_path),
    find: (l) => (l.type === 'response_item' && l.payload ? numbered(name(l), sources(l.payload)) : new Map()),
    read(l) {
      if (l.type !== 'response_item' || !l.payload) return [];
      const p = l.payload, time = Date.parse(l.timestamp) || 0, keys = sources(p).map((_, i) => `${name(l)}.${i}`), images = keys.length && { images: keys };
      if (p.type === 'function_call' || p.type === 'custom_tool_call') return [{ role: 'tool', tools: [p.name], time }];
      if (p.type === 'image_generation_call') return keys.length ? [{ role: 'assistant', text: '', time, ...images }] : [];
      if (p.type !== 'message') return keys.length ? [{ role: 'tool', tools: [], time, ...images }] : [];
      if (p.role !== 'user' && p.role !== 'assistant') return [];
      const text = textIn(p);
      return [{ role: p.role, text: p.role === 'assistant' ? withoutPictures(text) : text, time, ...images }];
    },
  });
  return {
    ...log,
    list({ since, programs, now }) {
      const open = programs.open('codex.exe');
      return query(db(), `select id, name, title, cwd, source, rollout_path, updated_at_ms from threads
        where archived = 0 and source in ('vscode', 'cli') and updated_at_ms >= ? order by updated_at_ms desc`, since).map((r) => {
        const file = plainPath(r.rollout_path), written = mtime(file);
        const wait = open && written && turnOpen(file) ? waiting(file) : null;
        // A turn cut off by a crash never gets its end marker, so silence for this long counts as stopped, unless it said it would wait longer.
        const running = open && written && (written > now - HOUR / 4 || (wait && now < wait.until)) && turnOpen(file);
        // Short waits are part of ordinary work.
        const status = !running ? 'idle' : wait && now - wait.since > HOUR / 60 ? 'standby' : 'running';
        return { id: r.id, title: r.name || r.title, cwd: plainPath(r.cwd), updated: Math.max(r.updated_at_ms, written), status, where: r.source === 'cli' ? 'terminal' : 'app' };
      });
    },
  };
}

function opencodeReader(home) {
  const db = path.join(home, '.local', 'share', 'opencode', 'opencode.db');
  const isPicture = (f) => /^image\//.test(f?.mime || '');
  const sent = (data) => (data?.files || []).filter(isPicture).map((f) => ({ data: f.data }));
  const seen = (data) => (Array.isArray(data?.state?.content) ? data.state.content : []).filter((c) => c?.type === 'file' && isPicture(c)).map((c) => dataUrl(c.uri));
  const keys = (name, sources) => sources.length && { images: sources.map((_, i) => `${name}.${i}`) };
  /** Whether all it does is wait for the chat room. A script may do other things first, so only after a minute. */
  const listening = (id, now) => {
    try {
      const [last] = query(db, `select p.type, p.time_created as time, p.data from session_part p join session_message m on m.id = p.message_id
        where p.session_id = ? order by m.seq desc, p.ordinal desc limit 1`, id);
      const call = last?.type === 'tool' && parse(last.data);
      return Boolean(call) && call.state?.status === 'running' && now - last.time > HOUR / 60
        && /wait_for_messages/.test((call.name || call.tool || '') + JSON.stringify(call.state.input || ''));
    } catch { return false; }
  };
  return {
    list({ since, programs, now }) {
      const open = programs.open('opencode');
      const busy = '(time_compacting is not null or coalesce(time_busy, 0) > coalesce(time_idle, 0))';
      // A conversation is still working while a subagent it started is, even after its own turn ended.
      return query(db, `select id, title, slug, directory, time_updated, ${busy} as busy, id in (select parent_id from session_v2 where parent_id is not null and ${busy}) as helped
        from session_v2 where parent_id is null and time_archived is null and time_updated >= ? order by time_updated desc`, since).map((r) => ({
        id: r.id, title: r.title || r.slug, cwd: plainPath(r.directory), updated: r.time_updated, where: 'app',
        status: !open || !r.busy && !r.helped ? 'idle' : !r.helped && listening(r.id, now) ? 'standby' : 'running',
      }));
    },
    messages(id) {
      const users = query(db, "select id, time_created as time, data from session_message where session_id = ? and type = 'user'", id).map((r) => {
        const data = parse(r.data);
        return { role: 'user', text: data?.text || '', time: r.time, ...keys(r.id, sent(data)) };
      });
      const parts = query(db, `select p.message_id as id, p.ordinal, p.time_created as time, p.type, p.data from session_part p join session_message m on m.id = p.message_id
        where p.session_id = ? and m.type = 'assistant' and p.type in ('text', 'tool') order by m.seq, p.ordinal`, id).map((r) => {
        const data = parse(r.data) || {}, name = `${r.id}-${r.ordinal}`;
        if (r.type === 'tool') return { role: 'tool', tools: [data.name || data.tool || '工具'], time: r.time, ...keys(name, seen(data)) };
        return { role: 'assistant', text: withoutPictures(data.text || ''), time: r.time, ...keys(name, shownPictures(data.text || '')) };
      });
      return [...users, ...parts].sort((a, b) => a.time - b.time);
    },
    picture(id, key) {
      const [, message, ordinal, index] = /^(.+?)(?:-(\d+))?\.(\d+)$/.exec(key);
      if (ordinal === undefined) return sent(parse(query(db, "select data from session_message where session_id = ? and id = ? and type = 'user'", id, message)[0]?.data))[index];
      const [r] = query(db, 'select type, data from session_part where session_id = ? and message_id = ? and ordinal = ?', id, message, Number(ordinal)), data = parse(r?.data);
      return (r?.type === 'tool' ? seen(data) : r?.type === 'text' ? shownPictures(data?.text || '') : [])[index];
    },
  };
}

/** The Antigravity app and its command agy keep their conversations the same way, in two separate folders. */
function antigravityReader(home) {
  const app = antigravityStore(home, 'antigravity', 'app', 'antigravity.exe'), terminal = antigravityStore(home, 'antigravity-cli', 'terminal', 'agy.exe');
  const of = (id) => (terminal.has(id) ? terminal : app);
  return { list: (context) => [...app.list(context), ...terminal.list(context)], messages: (id) => of(id).messages(id), picture: (id, key) => of(id).picture(id, key) };
}

function antigravityStore(home, name, where, program) {
  const dir = path.join(home, '.gemini', name);
  const db = path.join(dir, 'conversation_summaries.db');
  const folder = (uris) => {
    try { return fileURLToPath(new URL(decodeURIComponent(parse(uris)[0]).replace(/[%#?]/g, encodeURIComponent)), { windows: true }); } catch { return ''; }
  };
  const words = (l) => l.content || l.response || '';
  const logFile = (id) => path.join(dir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
  const asked = (l) => /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(words(l))?.[1] ?? words(l);
  const NAMED = /@"([^"\n]+)"/g;
  const named = (text) => [...text.matchAll(NAMED)].map((m) => localPicture(m[1])).filter(Boolean);
  const plain = (text) => (where === 'terminal' ? text.replace(NAMED, (mark, file) => (localPicture(file) ? '' : mark)).trim() : text);
  /** Pictures given to or seen by the AI are files in the conversation's own folder; anything else in that list is ignored. */
  function sources(l, id) {
    if (l.type === 'PLANNER_RESPONSE') return shownPictures(words(l));
    // agy is given pictures as @"C:\..." and its log keeps those words.
    if (l.type === 'USER_INPUT' && where === 'terminal') return named(asked(l)).map((file) => ({ path: file }));
    const own = path.join(dir, 'brain', id) + path.sep;
    return (Array.isArray(l.media) ? l.media : []).map((m) => localPicture(String(m?.uri || ''))).filter((f) => f && path.resolve(f).toLowerCase().startsWith(own.toLowerCase())).map((file) => ({ path: file }));
  }
  const log = logReader({
    fileOf: logFile,
    find: (l, id) => (Number.isInteger(l.step_index) ? numbered(l.step_index, sources(l, id)) : new Map()),
    read(l, _before, id) {
      const time = Date.parse(l.created_at) || 0, text = words(l), keys = Number.isInteger(l.step_index) ? sources(l, id).map((_, i) => `${l.step_index}.${i}`) : [];
      const images = keys.length && { images: keys };
      if (l.type === 'USER_INPUT') return [{ role: 'user', text: plain(asked(l)), time, ...images }];
      if (l.type !== 'PLANNER_RESPONSE') return keys.length ? [{ role: 'tool', tools: [], time, ...images }] : [];
      return [{ role: 'assistant', text: withoutPictures(text), time, ...images }, ...(l.tool_calls?.length ? [{ role: 'tool', tools: l.tool_calls.map((t) => t.name), time }] : [])];
    },
  });
  /** Its turn goes on, but all it does is listen to the chat room. */
  const listening = cached((file) => {
    const last = lastLines(file, 256 * 1024).at(-1)?.value;
    return last?.type === 'PLANNER_RESPONSE' && /wait_for_messages/.test(JSON.stringify(last.tool_calls || ''));
  });
  function state(r) {
    if (/WAIT/.test(r.status)) return 'waiting';
    // The turn is over, but something it started in the background will wake it up again.
    if (!r.status || /IDLE|UNSPECIFIED/.test(r.status)) return r.not_fully_idle ? 'standby' : 'idle';
    try { return listening(logFile(r.conversation_id)) ? 'standby' : 'running'; } catch { return 'running'; }
  }
  return {
    ...log,
    has: (id) => fs.existsSync(path.join(dir, 'brain', id)),
    list({ since, programs }) {
      const open = programs.open(program);
      return query(db, `select conversation_id, title, preview, status, not_fully_idle, last_modified_time, workspace_uris
        from conversation_summaries where killed = 0 and parent_conversation_id = ''`).map((r) => ({
        id: r.conversation_id, title: r.title || r.preview, cwd: plainPath(folder(r.workspace_uris)), where,
        updated: Date.parse(r.last_modified_time.replace(' ', 'T')) || 0,
        status: open ? state(r) : 'idle',
      })).filter((s) => s.updated >= since || s.status !== 'idle');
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

/** Only a terminal conversation of Claude that nothing has open any more can go to the Claude desktop app. */
const canMove = (s) => s.tool === 'claude' && s.where === 'terminal' && s.status === 'idle' && !s.pid && !s.background;

/** Only starts Antigravity itself, or shows it when it is running. It has no documented way to go to one conversation. */
function openAntigravity() {
  const exe = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'antigravity', 'Antigravity.exe');
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [], { detached: true, stdio: 'ignore' });
    child.once('error', () => reject(new Error('這台電腦找不到 Antigravity，請自己打開它。')));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

export function createSessionList({ dataDir, home = os.homedir(), programs = runningPrograms, exists = processExists, patience = 1000, link = openLink, focus = focusTerminal,
  antigravity = openAntigravity, terminal = openTerminal, api = opencodeApi, now = Date.now, desktopJob = claudeDesktopJob, moveWait = 500, ...sending }) {
  const moving = new Set();
  const readers = { antigravity: antigravityReader(home), claude: claudeReader(home), codex: codexReader(home), opencode: opencodeReader(home) };
  let seen = null, seenAt = 0, asking = null;
  /** Windows can take many seconds to name its programs when the computer is busy, so never hold the list up for that. */
  async function currentPrograms() {
    if (!asking && (!seen || now() - seenAt > 10000)) {
      const at = now();
      asking = programs().then((value) => { seen = value; seenAt = at; }).catch(() => {}).finally(() => { asking = null; });
    }
    if (asking && !seen) {
      let timer;
      await Promise.race([asking, new Promise((resolve) => { timer = setTimeout(resolve, patience); })]);
      clearTimeout(timer);
    }
    const known = seen?.names, shells = seen?.shells, at = seenAt; // until the names are in, trust what the tools wrote themselves
    return {
      has: (pid, name) => exists(pid) && (known?.get(pid) ?? name).startsWith(name),
      open: (name) => !known || [...known.values()].some((p) => p.startsWith(name)),
      // A command seen before the turn ended may have been part of that turn, so that says nothing yet.
      leftRunning: (pid, since = 0) => Boolean(shells?.has(pid)) && at >= since,
    };
  }
  const reader = (tool, id) => {
    if (!Object.hasOwn(readers, tool) || !ID.test(id || '')) throw new Error('沒有這個對話。');
    return readers[tool];
  };

  const complete = (tool, s) => ({ ...s, tool, title: oneLine(s.title) || '未命名', cwd: s.cwd || '', background: s.background || sender.working(tool, s.id) });

  /** The live entry of one conversation, or an error when it is archived or gone. */
  async function find(tool, id) {
    const s = reader(tool, id).list({ since: 0, now: now(), programs: await currentPrograms() }).find((item) => item.id === id);
    if (!s) throw new SendError('找不到這個對話，可能已經封存或刪除。');
    return complete(tool, s);
  }

  const sender = createSender({ dataDir, home, find, api, now, ...sending,
    messages: (tool, id) => reader(tool, id).messages(id),
    // Asked straight from Claude's own files, whichever program started it.
    live: (id) => list(path.join(home, '.claude', 'sessions')).filter((f) => /^\d+\.json$/.test(f))
      .map((f) => parse(fs.readFileSync(path.join(home, '.claude', 'sessions', f), 'utf8'))).some((s) => s?.sessionId === id && exists(s.pid)) });

  async function all(hours = 24) {
    const context = { since: now() - hours * HOUR, now: now(), programs: await currentPrograms() };
    const sessions = [], errors = [];
    for (const [tool, source] of Object.entries(readers)) {
      // One tool changing its format must not hide the others.
      try {
        for (const s of source.list(context)) { const whole = complete(tool, s); sessions.push({ ...whole, send: sendRule(whole), ...(canMove(whole) && { move: true }) }); }
      } catch (err) { errors.push(`${APPS[tool]}：${err.message}`); }
    }
    const rank = (s) => (s.status === 'idle' ? 2 : s.status === 'standby' ? 1 : 0);
    return { sessions: sessions.sort((a, b) => rank(a) - rank(b) || b.updated - a.updated), errors };
  }

  return {
    list: all,
    async send(tool, id, message) { reader(tool, id); return sender.send(tool, id, message); },
    messages: (tool, id, limit = 150) => tidy(reader(tool, id).messages(id), limit),
    /** A picture that this conversation's own record contains or shows, checked by content. */
    async picture(tool, id, key) {
      const source = reader(tool, id);
      const found = PICTURE.test(key || '') && source.picture(id, key);
      if (found?.path) return readImage(found.path);
      if (!found?.data || found.data.length > MAX_IMAGE_BYTES * 1.4) throw new Error('這個對話沒有這張圖片。');
      return asImage(Buffer.from(found.data, 'base64'));
    },
    /** Moves a conversation from the terminal to the Claude desktop app, and waits until it is there. */
    async move(tool, id) {
      const s = await find(tool, id);
      if (!canMove(s)) throw new Error('只有已經關閉的 Claude 終端機對話可以搬。如果它還開著，請先關掉那個終端機視窗。');
      if (moving.has(id)) throw new Error('正在搬移，請等它完成。');
      moving.add(id);
      try {
        await terminal(desktopJob(id, oneLine(s.title), s.cwd), dataDir);
        for (let i = 0; i < 60; i++) {
          if (readers.claude.inApp(id)) return { moved: true, note: '已搬到 Claude 桌面 App，之後請在那裡輸入。' };
          await new Promise((resolve) => setTimeout(resolve, moveWait));
        }
      } finally { moving.delete(id); }
      throw new Error('還沒有在 Claude 桌面 App 看到這個對話，請看一下電腦上剛開的終端機分頁。');
    },
    async open(tool, id) {
      const s = await find(tool, id);
      if (tool === 'antigravity' && s.where === 'app') {
        await antigravity();
        return { opened: true, note: `已打開 Antigravity，請在裡面點「${s.title}」這個對話。` };
      }
      if (s.background) throw new Error('上一則正在背景執行，等它做完再開啟，才不會有兩個程式同時寫這個對話。');
      if (tool === 'antigravity') {
        if (s.status !== 'idle') throw new Error('這個對話正在背景執行，做完才能開啟。如果它在聊天室待命，請到聊天室跟它說。');
        await terminal(agyResumeJob(id, oneLine(s.title), s.cwd), dataDir);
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
