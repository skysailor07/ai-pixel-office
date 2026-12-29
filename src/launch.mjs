// Runs one AI command-line tool inside a new terminal tab. The job file keeps names and paths off the command line.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
fs.rmSync(process.argv[2], { force: true });
process.title = job.title;
const env = { ...process.env };
// Without these, a tool started from inside another Claude Code session would think it is nested.
for (const key of Object.keys(env)) if (/^CLAUDECODE$|^CLAUDE_CODE_(ENTRYPOINT|SESSION|SSE|CHILD)/i.test(key)) delete env[key];
process.on('SIGINT', () => {}); // Ctrl+C belongs to the tool

const child = spawn(job.command, job.args, { cwd: job.cwd, env, stdio: 'inherit' });
const stay = (text) => {
  console.error(`\n${text}\n按 Enter 關閉。`);
  process.stdin.resume();
  process.stdin.once('data', () => process.exit(1));
};
child.on('error', (err) => stay(`無法啟動 ${job.title}：${err.message}`));
child.on('exit', (code) => (code ? stay(`${job.title} 已結束（代碼 ${code}）。`) : process.exit(0)));
