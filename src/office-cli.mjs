#!/usr/bin/env node
// Waits for a mention without spending model tokens: it prints the messages and exits when someone calls the agent.
//   node office-cli.mjs listen --agent claude --room "my project" --since 12
//   node office-cli.mjs say --agent claude --room "my project" [--reply 12] "message"
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    agent: { type: 'string' },
    room: { type: 'string' },
    since: { type: 'string' },
    reply: { type: 'string' },
    url: { type: 'string', default: process.env.OFFICE_URL || 'http://127.0.0.1:3456' },
  },
});
const [command, text] = positionals;
if (!values.agent || !['listen', 'say'].includes(command)) {
  console.error('Usage: office-cli.mjs listen|say --agent <id> [--room <name>] [--since <id>] [--reply <id>] [message]');
  process.exit(2);
}

async function request(path, body) {
  const res = await fetch(values.url + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { rejected: true });
  return data;
}

const base = { agentId: values.agent, roomId: values.room };

if (command === 'say') {
  const { message } = await request('/api/speak', { ...base, message: text, replyTo: values.reply ? Number(values.reply) : null });
  console.log(`sent message ${message.id}`);
} else {
  let failures = 0;
  let since = values.since === undefined ? null : Number(values.since);
  for (;;) {
    try {
      since ??= (await request('/api/state')).latestMessageId;
      const result = await request('/api/wait', { ...base, sinceMessageId: since, timeoutSeconds: 110, mentionOnly: true });
      failures = 0;
      if (result.messages.length > 0) {
        console.log(JSON.stringify(result.messages.map(({ id, senderId, text, replyTo }) => ({ id, senderId, text, replyTo })), null, 1));
        break;
      }
    } catch (err) {
      // A deleted room will not come back; a restarting server usually does.
      if (err.rejected || ++failures >= 40) {
        console.error(err.message);
        process.exit(1);
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}
