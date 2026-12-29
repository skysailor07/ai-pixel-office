import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));

async function start(script,url,check) {
  let child;
  for(let i=0;i<30;i++) {
    try {
      const response = await fetch(url,{signal:AbortSignal.timeout(3500),redirect:'error'});
      if (!await check(response)) throw Error('另一個程式正在使用 ' + url);
      return;
    } catch (error) {
      if (error.cause?.code !== 'ECONNREFUSED') throw error;
    }
    if (!child) {
      child = spawn(process.execPath, [script], {
        cwd:root, detached:true, stdio:'ignore', windowsHide:true,
        env:{...process.env,HOST:'127.0.0.1',PORT:'3456'}
      });
      child.unref();
    }
    if (child.exitCode !== null) break;
    await delay(350);
  }
  throw Error('啟動失敗，請確認 Tailscale 已連線。' + script);
}
await start('src/server.mjs','http://127.0.0.1:3456/api/health',
  async r=>r.ok && path.resolve((await r.json()).projectRoot)===root);
await start('src/mobile.mjs','http://127.0.0.1:3457/',
  async r=>r.status===403 && (await r.text()).includes('Tailscale'));
console.log('辦公室與手機入口已啟動。');
