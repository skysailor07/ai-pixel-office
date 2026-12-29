import fs from 'node:fs';
import path from 'node:path';

const SERVER = 'ai-pixel-office';
const read = (file) => { try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (err) { if (err.code === 'ENOENT') return null; throw err; } };

/** Keeps the new files out of the project's commits, because they hold paths of this computer. Only for this copy of the repository. */
function keepPrivate(folder, files) {
  let root = folder;
  while (!fs.existsSync(path.join(root, '.git'))) {
    if (path.dirname(root) === root) return;
    root = path.dirname(root);
  }
  if (!fs.statSync(path.join(root, '.git')).isDirectory()) return; // a worktree keeps its list elsewhere
  const list = path.join(root, '.git', 'info', 'exclude'), old = read(list) ?? '', lines = old.split(/\r?\n/);
  const more = files.map((file) => `/${path.relative(root, file).replaceAll('\\', '/')}`).filter((line) => !lines.includes(line));
  if (!more.length) return;
  fs.mkdirSync(path.dirname(list), { recursive: true });
  fs.appendFileSync(list, `${old && !old.endsWith('\n') ? '\n' : ''}${more.join('\n')}\n`);
}

/**
 * Lists the chat room's tools in the project's own settings for Claude and Codex, so that a conversation opened there in
 * their apps has them too. Leaves everything else in those files alone. Returns the files it changed.
 */
export function connectProject(folder, { script, url, tools = ['claude', 'gpt'] }) {
  const args = (agent) => [script, '--agent', agent, '--url', url]; // no room: one folder can have several
  const changed = [], created = [], failed = [];
  const write = (file, old, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); changed.push(file); if (old === null) created.push(file); };
  const steps = {
    claude() {
      const file = path.join(folder, '.mcp.json'), old = read(file);
      const config = old?.trim() ? JSON.parse(old) : {};
      if (config.mcpServers?.[SERVER]) return;
      config.mcpServers = { ...config.mcpServers, [SERVER]: { command: process.execPath, args: args('claude') } };
      write(file, old, `${JSON.stringify(config, null, 2)}\n`);
    },
    gpt() {
      const file = path.join(folder, '.codex', 'config.toml'), old = read(file);
      if (old && new RegExp(`mcp_servers\\s*\\.\\s*["']?${SERVER}\\b`).test(old)) return;
      if (old && /^\s*mcp_servers\s*=/m.test(old)) throw new Error('mcp_servers is written inline');
      // JSON strings and lists of strings are also valid TOML, and a table can always be added at the end.
      write(file, old, `${old ? `${old.trimEnd()}\n\n` : ''}[mcp_servers.${SERVER}]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify(args('gpt'))}\ntool_timeout_sec = 135\n`);
    },
  };
  for (const tool of tools) {
    try { steps[tool]?.(); } catch (err) { console.error(`${tool} settings of the project:`, err.message); failed.push(tool); }
  }
  // Not worth failing for: the settings themselves are in place.
  if (created.length) try { keepPrivate(folder, created); } catch (err) { console.error('git exclude:', err.message); }
  return { changed: changed.map((file) => path.relative(folder, file).replaceAll('\\', '/')), failed };
}
