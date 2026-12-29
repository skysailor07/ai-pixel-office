// Sends text and pictures to an existing conversation in one of the AI tools.
// Only the tools' own documented commands are used, in the background: no window is opened, clicked or typed into.
// The tool that owns the conversation always does the writing, so its records never get a second writer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { agyResumeJob, claudeResumeJob, codexProgram } from './sessions.mjs';
import { attachLine, imagesIn, readImage, saveImage } from './images.mjs';

export const MAX_TEXT = 4000;
export const MAX_IMAGES = 6;
const REQUEST = /^[A-Za-z0-9_-]{8,64}$/;
const FORGET = 30 * 60_000;

/** A problem worded for the person. `unsure` means the text may have arrived, so sending again could repeat it. */
export class SendError extends Error {
  constructor(message, { unsure = false } = {}) { super(message); this.unsure = unsure; }
}

// Codex's queue command is documented as text only.
const CODEX_TEXT_ONLY = 'Codex 排隊時只收文字，圖片要等它做完再傳。';

/** Whether this conversation can take text right now, whether pictures may go with it, and what will happen on the computer. */
export function sendRule(s) {
  const busy = s.status !== 'idle';
  if (s.tool === 'antigravity' && s.where === 'app') return { blocked: 'Antigravity 桌面版沒有開放從外面傳訊息到現有對話。請按「開啟」，在 Antigravity 回覆。' };
  if (s.background) return { blocked: '上一則正在背景執行，等它做完才能再傳。' };
  const alone = '不會開視窗。過程中需要你核准的動作會被擋下，要核准的工作請按「開啟」再做。';
  if (s.tool === 'antigravity') {
    if (busy) return { blocked: '這個對話正在執行，做完才能再傳。如果它在聊天室待命，請到聊天室跟它說。' };
    return { hint: '會在背景接續這個對話，不會開視窗。它會照你在 Antigravity 的設定改檔案和執行指令，設定裡沒有允許的動作會被擋下。', images: true };
  }
  if (s.tool === 'claude') {
    if (s.where === 'app') return { blocked: 'Claude 桌面版沒有開放從外面傳文字或圖片到現有對話。從旁邊硬接會有兩個程式同時寫同一份紀錄，所以請按「開啟」，到 Claude 裡輸入。' };
    if (s.pid || busy) return { blocked: '這個對話正開在電腦的終端機視窗裡，再接一次會弄亂紀錄。請到那個視窗輸入，或先關掉它。' };
    return { hint: `會在背景接續這個對話，${alone}`, images: true };
  }
  const queued = s.status === 'standby' ? '正在等聊天室的訊息，這則會排隊，可能要等一陣子。要它馬上看到，請到聊天室點名它。' : '正在執行，這則會排隊，等目前的工作做完才送出。';
  if (s.tool === 'codex') return busy ? { hint: queued + CODEX_TEXT_ONLY } : { hint: `對話沒有開著時會在背景執行，${alone}`, images: true };
  return { hint: busy ? queued : '', images: true };
}

/** Tidies what was typed: same line breaks everywhere and no invisible control characters. */
export function cleanText(text, optional = false) {
  const clean = typeof text === 'string' ? text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim() : '';
  if (!clean && !optional) throw new SendError('請先輸入文字或選圖片。');
  if (clean.length > MAX_TEXT) throw new SendError(`文字太長，最多 ${MAX_TEXT} 個字。`);
  return clean;
}

/** Codex's own command. The app that has the conversation open picks the message up when it is free. */
function codexQueue(id, text) {
  const { command, args } = codexProgram();
  return new Promise((resolve, reject) => {
    execFile(command, [...args, 'queue', `--thread=${id}`, `--message=${text}`], { windowsHide: true, timeout: 30000, cwd: os.homedir() },
      (err, stdout) => (err ? reject(err) : resolve(/Queued message ([0-9a-f-]{36})/.exec(stdout)?.[1])));
  });
}

/** True while a message is still waiting in Codex's queue. */
function codexWaiting(home, itemId) {
  const dir = path.join(home, '.codex');
  const file = fs.readdirSync(dir).filter((f) => /^queue_\d+\.sqlite$/.test(f)).sort((a, b) => parseInt(b.slice(6)) - parseInt(a.slice(6)))[0];
  const db = new DatabaseSync(path.join(dir, file), { readOnly: true, timeout: 1000 });
  try { return Boolean(db.prepare('select 1 from queued_items where id = ?').get(itemId)); } finally { db.close(); }
}

/** Continues a closed Codex conversation. It keeps its own sandbox, and anything that needs approval is refused. */
export const codexJob = (s, text, images = []) => {
  const { command, args } = codexProgram();
  return { command, args: [...args, 'exec', 'resume', '--json', ...images.map((file) => `--image=${file}`), s.id, '--', text], cwd: s.cwd };
};

/** Continues a closed terminal conversation of Claude. With nobody there to ask, anything that needs approval is refused. */
export const claudeJob = (s, text, images = []) => {
  const { command, args, cwd } = claudeResumeJob(s.id, s.title, s.cwd);
  const prompt = [text, ...images.map((file) => `@"${file}"`)].filter(Boolean).join('\n');
  return { command, args: ['-p', ...args, '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none', '--', prompt], cwd };
};

/** Continues an agy conversation. Words that start with a slash stay words, and nothing is allowed beyond the person's own settings. */
export const agyJob = (s, text, images = []) => {
  const { command, args, cwd } = agyResumeJob(s.id, s.title, s.cwd);
  const prompt = [text, ...images.map((file) => `@"${file}"`)].filter(Boolean).join('\n');
  return { command, args: [...args, '--output-format', 'stream-json', '--disable-slash-commands', `--print=${prompt}`], cwd };
};

/** An API key would be billed separately, and marks of the program that started this server would confuse a new Claude. */
export function cleanEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !/^(ANTHROPIC_API_KEY|CLAUDECODE|CLAUDE_CODE_(ENTRYPOINT|SESSION|SSE|CHILD)\w*)$/i.test(k)));
}

/** Runs a command without a window and hands over each JSON line it prints. Resolves with its error output when it ends. */
export function runHidden({ command, args, cwd }, onEvent) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: cleanEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => { errors = (errors + chunk).slice(-4000); });
    createInterface({ input: child.stdout }).on('line', (line) => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      onEvent(event);
    });
    child.once('error', (err) => resolve(err.message));
    child.once('close', () => resolve(errors));
  });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `find` returns the live entry of a conversation, `messages` what it says, `live` whether a Claude process has it open. */
export function createSender({ dataDir, home, find, messages, live, api, queue = codexQueue, waiting = codexWaiting,
  jobs = { codex: codexJob, claude: claudeJob, antigravity: agyJob }, run = runHidden, now = Date.now, pause = 1000 }) {
  const sending = new Set(), answers = new Map(), working = new Set();

  // Claude is given pictures as @"C:\..." and its log keeps those words.
  const bare = (text) => text.replace(/@"[A-Za-z]:[^"\n]+"/g, '').replace(/\s+/g, '');
  const count = (tool, id, text, images) => messages(tool, id).filter((m) => m.role === 'user' && bare(m.text || '') === bare(text) &&
    (!images.length || m.images?.length || /@"/.test(m.text))).length;
  async function until(check, tries) {
    for (let i = 0; i < tries; i++) {
      try { if (await check()) return true; } catch { /* a file is being rewritten */ }
      await wait(pause);
    }
    return false;
  }

  /** Starts a reply that goes on by itself. Resolves as soon as `began` says the text was taken, or with `{ failed }`. */
  function start(s, text, images, began) {
    if (!fs.statSync(s.cwd, { throwIfNoEntry: false })?.isDirectory()) throw new SendError('這個對話的資料夾已經不在了，無法繼續。');
    let job;
    try { job = jobs[s.tool](s, text, images); } catch (err) { throw new SendError(err.message); }
    const key = `${s.tool}:${s.id}`;
    working.add(key);
    return new Promise((resolve) => {
      run(job, (event) => { if (began(event)) resolve({}); }).catch((err) => err.message).then((failed) => {
        working.delete(key);
        resolve({ failed: failed || 'ended early' });
      });
    });
  }

  const ways = {
    async opencode(s, text, images) {
      const files = images.map((file) => ({ uri: pathToFileURL(file).href, name: path.basename(file) }));
      try { await api('POST', `/api/session/${s.id}/prompt`, { text, delivery: 'queue', ...(files.length && { files }) }); } catch (err) {
        console.error('opencode send:', err.message);
        if (err.timedOut) throw new SendError('opencode 沒有回應，不確定有沒有送出。', { unsure: true });
        throw new SendError('opencode 沒有收下這則訊息，沒有送出。請確認 opencode 有開著。');
      }
      return s.status === 'idle' ? { state: 'sent', note: '已送出' } : { state: 'queued', note: '已排隊，等目前的工作做完就會送出' };
    },

    async codex(s, text, images) {
      if (s.status === 'idle') {
        const result = await Promise.race([start(s, text, images, (e) => e.type === 'turn.started'), wait(60 * pause).then(() => null)]);
        if (!result) throw new SendError('Codex 沒有回應，不確定有沒有送出。', { unsure: true });
        if (!result.failed) return { state: 'sent', note: '已送出，正在背景執行' };
        // Codex lets only one program write a conversation. When another one has it, that one takes the message from the queue.
        if (!/active writer/.test(result.failed)) {
          console.error('codex exec resume:', result.failed);
          // Codex's own guard: outside Git, its changes could not be undone. It can be switched off, but that is for the person to decide.
          if (/trusted directory|git-repo-check/.test(result.failed)) throw new SendError('Codex 只在 Git 專案的資料夾裡背景執行，這個資料夾不是，所以沒有送出。請按「開啟」，在 Codex 裡回覆。');
          throw new SendError('Codex 沒辦法在背景接續這個對話，沒有送出。請按「開啟」，在 Codex 裡回覆。');
        }
        if (images.length) throw new SendError('這個對話正開在 Codex 裡，這時從外面只能傳文字，所以沒有送出。請按「開啟」，在 Codex 裡傳圖片。');
      }
      let item;
      try { item = await queue(s.id, text); } catch (err) {
        console.error('codex queue:', err.message);
        if (err.killed) throw new SendError('Codex 沒有回應，不確定有沒有送出。', { unsure: true });
        throw new SendError('Codex 沒有收下這則文字，沒有送出。請確認電腦上的 Codex 指令是新版。');
      }
      if (!item) throw new SendError('Codex 沒有回報結果，不確定有沒有送出。', { unsure: true });
      if (s.status !== 'idle') return { state: 'queued', note: '已排隊，等目前的工作做完就會送出' };
      if (await until(() => !waiting(home, item), 10)) return { state: 'sent', note: '已送出' };
      return { state: 'queued', note: '已放進 Codex 的佇列。如果一直沒有送出，請按「開啟」，不用再傳一次' };
    },

    async antigravity(s, text, images) {
      const taken = (e) => e.event === 'step_update' && e.step_update?.step_type === 'user_input' && e.step_update.state === 'DONE';
      const result = await Promise.race([start(s, text, images, taken), wait(60 * pause).then(() => null)]);
      if (!result) throw new SendError('Antigravity 沒有回應，不確定有沒有送出。', { unsure: true });
      if (!result.failed) return { state: 'sent', note: '已送出，正在背景執行' };
      console.error('agy:', result.failed);
      throw new SendError('Antigravity 沒辦法在背景接續這個對話，沒有送出。請按「開啟」，在終端機裡回覆。');
    },

    async claude(s, text, images) {
      if (/^[/!#]/.test(text)) throw new SendError('開頭是 /、! 或 # 的文字，在 Claude 裡會變成指令，沒有送出。');
      if (live(s.id)) throw new SendError(sendRule({ ...s, status: 'running' }).blocked);
      const before = count('claude', s.id, text, images), arrived = () => count('claude', s.id, text, images) > before;
      const result = await Promise.race([start(s, text, images, (e) => e.type === 'assistant'), until(arrived, 60).then((ok) => (ok ? {} : null))]);
      if (!result) throw new SendError('Claude 沒有回應，不確定有沒有送出。', { unsure: true });
      if (!result.failed) return { state: 'sent', note: '已送出，正在背景執行' };
      console.error('claude -p:', result.failed);
      if (arrived()) throw new SendError('Claude 收到訊息後就停了，請按「開啟」看一下對話。', { unsure: true });
      throw new SendError('Claude 沒辦法在背景接續這個對話，沒有送出。請按「開啟」，在 Claude 裡回覆。');
    },
  };

  /** Checks every picture by content and gives the tools a copy with a plain, unique name, so the original may move meanwhile. */
  async function prepare(images) {
    const folder = path.join(path.resolve(dataDir), 'images').toLowerCase();
    return Promise.all(images.map(async (file) => {
      let bytes;
      try { ({ bytes } = await readImage(file)); } catch (err) {
        throw new SendError(`圖片「${path.win32.basename(file)}」${err.code ? '讀不到，可能已經移動或刪除' : '不能傳：只能用 20 MB 以內的 PNG、JPEG、GIF 或 WebP'}，沒有送出。`);
      }
      return path.dirname(path.resolve(file)).toLowerCase() === folder ? path.resolve(file) : saveImage(dataDir, bytes);
    }));
  }

  async function deliver(tool, id, text, images) {
    const s = await find(tool, id);
    const rule = sendRule(s);
    if (rule.blocked) throw new SendError(rule.blocked);
    if (images.length && !rule.images) throw new SendError(`${CODEX_TEXT_ONLY}這則沒有送出。`);
    return ways[tool](s, text, await prepare(images));
  }

  /** The same `requestId` always gets the same answer, so a phone that lost its connection can safely ask again. */
  function send(tool, id, { text, requestId, images = [] } = {}) {
    if (!REQUEST.test(requestId || '')) throw new SendError('缺少傳送編號。');
    if (!Array.isArray(images) || images.some((file) => typeof file !== 'string' || !imagesIn(attachLine(file)).length)) throw new SendError('圖片的位置不正確，沒有送出。');
    if (images.length > MAX_IMAGES) throw new SendError(`一次最多 ${MAX_IMAGES} 張圖片。`);
    const clean = cleanText(text, images.length > 0), content = JSON.stringify([clean, images]), key = `${tool}:${id}`, ticket = `${key}:${requestId}`;
    for (const [old, { at }] of answers) if (at < now() - FORGET) answers.delete(old);
    const known = answers.get(ticket);
    if (known) {
      if (known.content !== content) throw new SendError('這個傳送編號已經用在另一段文字或圖片。', { unsure: true });
      return known.work;
    }
    if (sending.has(key)) throw new SendError('上一則還在傳送中，請等它完成。');
    sending.add(key);
    const work = deliver(tool, id, clean, images).catch((err) => {
      if (err instanceof SendError) throw err;
      console.error(`${tool} send:`, err);
      throw new SendError('傳送時發生問題，不確定有沒有送出。', { unsure: true });
    }).finally(() => sending.delete(key));
    answers.set(ticket, { content, work, at: now() });
    // A clear "not sent" may be tried again under the same number.
    work.catch((err) => { if (!err.unsure) answers.delete(ticket); });
    return work;
  }
  /** `working` tells whether a reply started from here is still going on. */
  return { send, working: (tool, id) => working.has(`${tool}:${id}`) };
}
