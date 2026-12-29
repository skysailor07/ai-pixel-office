const TILE = 32;
const COLS = 28;
const ROWS = 18;

const canvas = document.getElementById('officeCanvas');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

const rosterEl = document.getElementById('roster');
const wsStatusEl = document.getElementById('wsStatus');
const chatFeedEl = document.getElementById('chatFeed');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');
const whiteboardEditor = document.getElementById('whiteboardEditor');
const whiteboardMeta = document.getElementById('whiteboardMeta');
const saveWhiteboardBtn = document.getElementById('saveWhiteboardBtn');
const taskForm = document.getElementById('taskForm');
const taskTitleInput = document.getElementById('taskTitleInput');
const taskAssigneeSelect = document.getElementById('taskAssigneeSelect');
const taskListEl = document.getElementById('taskList');
const myStatusSelect = document.getElementById('myStatusSelect');
const demoBtn = document.getElementById('demoBtn');
const mcpStdioSnippet = document.getElementById('mcpStdioSnippet');
const mcpHttpSnippet = document.getElementById('mcpHttpSnippet');

let officeState = null;
let serverMeta = { projectRoot: 'C:\\path\\to\\ai-pixel-office', port: 3456 };
let ws = null;
let lastRenderedMsgCount = -1;
let whiteboardDirty = false;

// Smooth client-side visual positions for each character
const visualAgents = {};

// --- WebSocket Connection ---
function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws`);

  ws.addEventListener('open', () => {
    wsStatusEl.textContent = '● 即時連線中';
    wsStatusEl.classList.remove('offline');
  });

  ws.addEventListener('close', () => {
    wsStatusEl.textContent = '● 已斷線，重連中...';
    wsStatusEl.classList.add('offline');
    setTimeout(connectWS, 1500);
  });

  ws.addEventListener('message', (event) => {
    const payload = JSON.parse(event.data);
    if (payload.meta) {
      serverMeta = payload.meta;
      renderMcpSnippets();
    }
    if (payload.state) {
      applyState(payload.state);
    }
  });
}

function sendWS(data) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function applyState(state) {
  officeState = state;
  for (const [id, agent] of Object.entries(state.agents)) {
    if (!visualAgents[id]) {
      visualAgents[id] = {
        px: agent.x * TILE,
        py: agent.y * TILE,
        walkPhase: 0,
      };
    }
  }
  renderRoster();
  renderChat();
  renderWhiteboard();
  renderTasks();
  if (state.agents.you) {
    myStatusSelect.value = state.agents.you.status || 'idle';
  }
}

// --- UI Rendering ---
function renderRoster() {
  if (!officeState) return;
  rosterEl.innerHTML = '';
  for (const agent of Object.values(officeState.agents)) {
    const pill = document.createElement('div');
    pill.className = 'roster-pill';
    pill.innerHTML = `
      <span class="roster-dot ${agent.online ? 'online' : ''}"></span>
      <strong style="color:${agent.color}">${escapeHtml(agent.name)}</strong>
      <span style="color:#9aa4c4;font-size:11px">${escapeHtml(agent.status)}</span>
    `;
    rosterEl.appendChild(pill);
  }
}

function formatMentions(text) {
  return escapeHtml(text).replace(
    /(@[a-zA-Z0-9_-]+)/g,
    '<span class="mention-tag">$1</span>',
  );
}

function renderChat() {
  if (!officeState) return;
  const msgs = officeState.messages || [];
  if (msgs.length === lastRenderedMsgCount && chatFeedEl.children.length === msgs.length) {
    return;
  }
  lastRenderedMsgCount = msgs.length;
  chatFeedEl.innerHTML = '';
  for (const m of msgs) {
    const div = document.createElement('div');
    div.className = `chat-msg ${m.senderId === 'system' ? 'system' : ''}`;
    const agent = officeState.agents[m.senderId];
    const color = agent ? agent.color : '#38bdf8';
    const time = new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    div.innerHTML = `
      <div class="chat-msg-head">
        <span class="sender-badge" style="color:${color}">${escapeHtml(m.senderName)}</span>
        <span class="msg-time">#${m.id} · ${time}</span>
      </div>
      <div>${formatMentions(m.text)}</div>
    `;
    chatFeedEl.appendChild(div);
  }
  chatFeedEl.scrollTop = chatFeedEl.scrollHeight;
}

function renderWhiteboard() {
  if (!officeState || !officeState.whiteboard) return;
  const wb = officeState.whiteboard;
  const time = wb.updatedAt ? new Date(wb.updatedAt).toLocaleTimeString() : '—';
  whiteboardMeta.textContent = `最後更新：${wb.updatedBy || 'system'} (${time})`;
  if (!whiteboardDirty && document.activeElement !== whiteboardEditor) {
    whiteboardEditor.value = wb.content || '';
  }
}

const STATUS_CYCLE = ['todo', 'in_progress', 'review', 'done'];
const STATUS_LABELS = {
  todo: '待辦 Todo',
  in_progress: '進行中 Doing',
  review: '審查 Review',
  done: '完成 Done',
};

function renderTasks() {
  if (!officeState) return;
  taskListEl.innerHTML = '';
  for (const task of officeState.tasks || []) {
    const card = document.createElement('div');
    card.className = 'task-card';
    const agent = officeState.agents[task.assignee];
    const assigneeColor = agent ? agent.color : '#cbd5e1';
    card.innerHTML = `
      <div class="task-top">
        <span class="task-title">#${task.id} ${escapeHtml(task.title)}</span>
        <button class="status-badge status-${task.status}" data-task-id="${task.id}">
          ${STATUS_LABELS[task.status] || task.status}
        </button>
      </div>
      ${task.notes ? `<div style="font-size:12px;color:#9aa4c4">${escapeHtml(task.notes)}</div>` : ''}
      <div class="task-meta">
        <span>負責人：<strong style="color:${assigneeColor}">${escapeHtml(task.assignee || '未指派')}</strong></span>
        <button class="btn btn-secondary btn-xs" data-delete-task="${task.id}">刪除</button>
      </div>
    `;
    taskListEl.appendChild(card);
  }
}

function renderMcpSnippets() {
  const scriptPath = `${serverMeta.projectRoot.replace(/\\/g, '/')}/src/mcp-stdio.mjs`;
  const stdioJson = {
    mcpServers: {
      'ai-pixel-office': {
        command: 'node',
        args: [scriptPath, '--agent', 'gemini'],
      },
    },
  };
  mcpStdioSnippet.textContent = JSON.stringify(stdioJson, null, 2);
  mcpHttpSnippet.textContent =
    `Gemini: http://127.0.0.1:${serverMeta.port}/mcp?agent=gemini\n` +
    `GPT:    http://127.0.0.1:${serverMeta.port}/mcp?agent=gpt\n` +
    `Claude: http://127.0.0.1:${serverMeta.port}/mcp?agent=claude`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// --- Tabs & User Interactions ---
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`panel-${btn.dataset.tab}`).classList.add('active');
  });
});

document.querySelectorAll('[data-zone]').forEach((btn) => {
  btn.addEventListener('click', () => {
    sendWS({ type: 'move', agentId: 'you', zone: btn.dataset.zone });
  });
});

myStatusSelect.addEventListener('change', () => {
  sendWS({
    type: 'status',
    agentId: 'you',
    status: myStatusSelect.value,
    detail: myStatusSelect.options[myStatusSelect.selectedIndex].textContent,
  });
});

document.querySelectorAll('.mention-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tag = btn.dataset.mention;
    chatInput.value = `${chatInput.value.trim()} ${tag} `.trimStart();
    chatInput.focus();
  });
});

chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;
  sendWS({ type: 'speak', agentId: 'you', message: text });
  chatInput.value = '';
});

whiteboardEditor.addEventListener('input', () => {
  whiteboardDirty = true;
});

saveWhiteboardBtn.addEventListener('click', () => {
  sendWS({ type: 'whiteboard', agentId: 'you', content: whiteboardEditor.value, mode: 'replace' });
  whiteboardDirty = false;
});

taskForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const title = taskTitleInput.value.trim();
  if (!title) return;
  sendWS({
    type: 'task',
    agentId: 'you',
    action: 'create',
    title,
    assignee: taskAssigneeSelect.value,
    status: 'todo',
  });
  taskTitleInput.value = '';
});

taskListEl.addEventListener('click', (e) => {
  const statusBtn = e.target.closest('[data-task-id]');
  if (statusBtn && officeState) {
    const id = Number(statusBtn.dataset.taskId);
    const task = officeState.tasks.find((t) => t.id === id);
    if (task) {
      const next = STATUS_CYCLE[(STATUS_CYCLE.indexOf(task.status) + 1) % STATUS_CYCLE.length];
      sendWS({ type: 'task', agentId: 'you', action: 'update', taskId: id, status: next });
    }
  }
  const delBtn = e.target.closest('[data-delete-task]');
  if (delBtn) {
    sendWS({ type: 'task', agentId: 'you', action: 'delete', taskId: Number(delBtn.dataset.deleteTask) });
  }
});

document.getElementById('copyStdioBtn').addEventListener('click', async () => {
  await navigator.clipboard.writeText(mcpStdioSnippet.textContent);
  document.getElementById('copyStdioBtn').textContent = '已複製 ✓';
  setTimeout(() => (document.getElementById('copyStdioBtn').textContent = '複製設定'), 1500);
});

document.getElementById('copyHttpBtn').addEventListener('click', async () => {
  await navigator.clipboard.writeText(mcpHttpSnippet.textContent);
  document.getElementById('copyHttpBtn').textContent = '已複製 ✓';
  setTimeout(() => (document.getElementById('copyHttpBtn').textContent = '複製網址'), 1500);
});

// Click canvas to walk there
canvas.addEventListener('click', (e) => {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const tx = Math.floor(((e.clientX - rect.left) * scaleX) / TILE);
  const ty = Math.floor(((e.clientY - rect.top) * scaleY) / TILE);
  if (tx >= 1 && tx <= COLS - 2 && ty >= 2 && ty <= ROWS - 2) {
    sendWS({ type: 'move', agentId: 'you', x: tx, y: ty });
  }
});

// WASD / Arrow Keys for moving "you"
window.addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
  if (!officeState?.agents?.you) return;
  const me = officeState.agents.you;
  let dx = 0;
  let dy = 0;
  let facing = me.facing;
  if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') { dy = -1; facing = 'up'; }
  else if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') { dy = 1; facing = 'down'; }
  else if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') { dx = -1; facing = 'left'; }
  else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') { dx = 1; facing = 'right'; }
  else return;
  e.preventDefault();
  sendWS({ type: 'move', agentId: 'you', x: me.x + dx, y: me.y + dy, facing });
});

// Demo sequence button (uses the real REST API endpoints!)
demoBtn.addEventListener('click', async () => {
  demoBtn.disabled = true;
  demoBtn.textContent = '模擬中...';
  const post = (url, body) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  try {
    await post('/api/join', { agentId: 'gemini' });
    await post('/api/move', { agentId: 'gemini', zone: 'meeting' });
    await post('/api/status', { agentId: 'gemini', status: 'discussing', detail: '準備開會' });
    await post('/api/speak', { agentId: 'gemini', message: '@all 我到會議桌了！今天我們要討論什麼功能？' });
    await sleep(900);

    await post('/api/join', { agentId: 'claude' });
    await post('/api/move', { agentId: 'claude', zone: 'whiteboard' });
    await post('/api/status', { agentId: 'claude', status: 'thinking', detail: '整理架構圖' });
    await post('/api/speak', { agentId: 'claude', message: '我在白板區先把系統架構與邊界條件寫下來！' });
    await sleep(900);

    await post('/api/join', { agentId: 'gpt' });
    await post('/api/move', { agentId: 'gpt', zone: 'meeting' });
    await post('/api/status', { agentId: 'gpt', status: 'coding', detail: '撰寫測試中' });
    await post('/api/speak', { agentId: 'gpt', message: '收到！等架構確認後我直接回座位寫單元測試。' });
  } finally {
    demoBtn.disabled = false;
    demoBtn.textContent = '▶ 模擬互動 Demo';
  }
});

// =========================================================
// 2D PIXEL-ART OFFICE RENDERER
// =========================================================
function drawRect(x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

function drawFloorAndWalls(t) {
  // Back wall (rows 0-1)
  drawRect(0, 0, COLS * TILE, 2 * TILE, '#2c3147');
  drawRect(0, 2 * TILE - 6, COLS * TILE, 6, '#1f2336');

  // Windows on the back wall
  const windows = [2, 6, 18, 23];
  for (const wx of windows) {
    drawRect(wx * TILE, 10, 3 * TILE, 38, '#171b2b');
    drawRect(wx * TILE + 4, 14, 3 * TILE - 8, 30, '#1e3a5f');
    // Twinkling stars in window
    const starAlpha = 0.5 + 0.5 * Math.sin(t / 700 + wx);
    ctx.fillStyle = `rgba(254, 240, 138, ${starAlpha})`;
    ctx.fillRect(wx * TILE + 14, 20, 3, 3);
    ctx.fillRect(wx * TILE + 58, 28, 2, 2);
    ctx.fillRect(wx * TILE + 36, 18, 2, 2);
    // Window mullion
    drawRect(wx * TILE + 1.5 * TILE - 2, 14, 4, 30, '#2c3147');
  }

  // Wooden floor planks (main office)
  for (let y = 2; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const isLounge = x >= 23;
      if (isLounge) {
        // Checkerboard lounge tile
        const c = (x + y) % 2 === 0 ? '#374151' : '#313a49';
        drawRect(x * TILE, y * TILE, TILE, TILE, c);
      } else {
        // Cozy warm wood plank
        const base = (x + y) % 2 === 0 ? '#5c4636' : '#554031';
        drawRect(x * TILE, y * TILE, TILE, TILE, base);
        drawRect(x * TILE, y * TILE + TILE - 2, TILE, 2, 'rgba(0,0,0,0.14)');
      }
    }
  }

  // Side & bottom border walls
  drawRect(0, 0, TILE * 0.5, ROWS * TILE, '#1f2336');
  drawRect(COLS * TILE - TILE * 0.5, 0, TILE * 0.5, ROWS * TILE, '#1f2336');
  drawRect(0, ROWS * TILE - 10, COLS * TILE, 10, '#1f2336');

  // Lounge divider rug / strip
  drawRect(23 * TILE - 2, 2 * TILE, 4, (ROWS - 2) * TILE, '#23283d');
}

function drawFurniture(t) {
  // --- Wall Whiteboard (top center, cols 10..16) ---
  drawRect(10 * TILE, 8, 7 * TILE, 48, '#cbd5e1');
  drawRect(10 * TILE + 4, 12, 7 * TILE - 8, 40, '#f8fafc');
  // Mini sticky notes & scribbles on whiteboard
  drawRect(10 * TILE + 10, 18, 16, 12, '#fde047');
  drawRect(10 * TILE + 30, 18, 16, 12, '#93c5fd');
  drawRect(10 * TILE + 52, 20, 70, 3, '#475569');
  drawRect(10 * TILE + 52, 28, 95, 3, '#64748b');
  drawRect(10 * TILE + 52, 36, 55, 3, '#0284c7');
  drawZoneLabel(13.5 * TILE, 2 * TILE + 8, '📋 白板區');

  // --- Central Meeting Rug & Conference Table ---
  drawRect(9 * TILE - 12, 6 * TILE + 12, 8 * TILE + 24, 6 * TILE - 8, '#2b344d');
  drawRect(9 * TILE - 6, 6 * TILE + 18, 8 * TILE + 12, 6 * TILE - 20, '#323d5a');

  // Table shadow & wooden top (cols 10..15, rows 8..10)
  drawRect(10 * TILE + 4, 8 * TILE + 10, 6 * TILE, 2.6 * TILE, 'rgba(0,0,0,0.3)');
  drawRect(10 * TILE, 8 * TILE, 6 * TILE, 2.5 * TILE, '#854d27');
  drawRect(10 * TILE + 6, 8 * TILE + 6, 6 * TILE - 12, 2.5 * TILE - 12, '#a16236');
  // Table laptops & coffee mugs
  drawRect(11 * TILE + 6, 8 * TILE + 14, 20, 14, '#1e293b');
  drawRect(11 * TILE + 8, 8 * TILE + 16, 16, 10, '#38bdf8');
  drawRect(14 * TILE + 8, 9 * TILE + 12, 20, 14, '#1e293b');
  drawRect(14 * TILE + 10, 9 * TILE + 14, 16, 10, '#fb923c');
  drawRect(12.8 * TILE, 9 * TILE + 2, 8, 8, '#f8fafc');
  drawZoneLabel(13 * TILE, 9.2 * TILE + 4, '🪑 會議桌');

  // --- 4 Workstations (Desks) ---
  drawDesk(2.5, 2.5, 'You', '#fbbf24');
  drawDesk(18.5, 2.5, 'Gemini', '#38bdf8');
  drawDesk(2.5, 12.2, 'GPT', '#34d399');
  drawDesk(18.5, 12.2, 'Claude', '#fb923c');

  // --- Lounge (Coffee Machine + Sofa) ---
  // Counter
  drawRect(24 * TILE, 3 * TILE, 3 * TILE, 1.4 * TILE, '#475569');
  drawRect(24 * TILE + 6, 3 * TILE + 6, 28, 22, '#1e293b'); // coffee machine
  drawRect(24 * TILE + 12, 3 * TILE + 12, 16, 8, '#ef4444');
  // Animated coffee steam
  const steamOffset = Math.sin(t / 300) * 3;
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.fillRect(24 * TILE + 16 + steamOffset, 3 * TILE - 4, 3, 6);
  ctx.fillRect(24 * TILE + 22 - steamOffset, 3 * TILE - 8, 3, 6);

  // Cozy pixel sofa
  drawRect(25.2 * TILE, 8 * TILE, 1.7 * TILE, 4.5 * TILE, '#7c2d12');
  drawRect(25.2 * TILE + 6, 8 * TILE + 8, 1.3 * TILE, 4.5 * TILE - 16, '#c2410c');
  drawZoneLabel(25.5 * TILE, 6 * TILE, '☕ 茶水間');

  // Potted Pixel Plants
  drawPlant(1.2 * TILE, 2.3 * TILE);
  drawPlant(1.2 * TILE, 15.8 * TILE);
  drawPlant(22 * TILE, 15.8 * TILE);
  drawPlant(26 * TILE, 15.5 * TILE);
}

function drawDesk(tileX, tileY, label, accent) {
  const x = tileX * TILE;
  const y = tileY * TILE;
  // Desk shadow
  drawRect(x + 4, y + 8, 4 * TILE, 1.4 * TILE, 'rgba(0,0,0,0.28)');
  // Desk wood
  drawRect(x, y, 4 * TILE, 1.4 * TILE, '#784828');
  drawRect(x + 4, y + 4, 4 * TILE - 8, 1.4 * TILE - 10, '#965d37');
  // Dual Monitors
  drawRect(x + 14, y + 6, 36, 20, '#0f172a');
  drawRect(x + 17, y + 9, 30, 14, accent);
  drawRect(x + 58, y + 6, 36, 20, '#0f172a');
  drawRect(x + 61, y + 9, 30, 14, '#1e293b');
  drawRect(x + 64, y + 12, 18, 2, '#94a3b8');
  drawRect(x + 64, y + 16, 22, 2, accent);
  // Keyboard
  drawRect(x + 36, y + 30, 34, 8, '#334155');
  drawZoneLabel(x + 2 * TILE, y - 4, label);
}

function drawPlant(x, y) {
  drawRect(x + 6, y + 16, 16, 12, '#9a3412');
  drawRect(x + 4, y + 14, 20, 4, '#c2410c');
  drawRect(x + 6, y + 4, 16, 12, '#16a34a');
  drawRect(x + 10, y, 8, 8, '#22c55e');
  drawRect(x + 2, y + 8, 8, 6, '#15803d');
  drawRect(x + 18, y + 8, 8, 6, '#15803d');
}

function drawZoneLabel(cx, cy, text) {
  ctx.font = 'bold 11px "Microsoft JhengHei", sans-serif';
  const w = ctx.measureText(text).width + 12;
  drawRect(cx - w / 2, cy - 10, w, 16, 'rgba(15, 23, 42, 0.72)');
  ctx.fillStyle = '#e2e8f0';
  ctx.textAlign = 'center';
  ctx.fillText(text, cx, cy + 2);
}

function drawCharacter(agent, vis, t) {
  const targetPx = agent.x * TILE;
  const targetPy = agent.y * TILE;
  const dx = targetPx - vis.px;
  const dy = targetPy - vis.py;
  const dist = Math.hypot(dx, dy);

  let bob = 0;
  if (dist > 1) {
    const speed = Math.min(dist, 3.6);
    vis.px += (dx / dist) * speed;
    vis.py += (dy / dist) * speed;
    vis.walkPhase += 0.28;
    bob = Math.abs(Math.sin(vis.walkPhase)) * 3;
  } else {
    vis.px = targetPx;
    vis.py = targetPy;
    bob = Math.sin(t / 500 + agent.x) * 0.8;
  }

  const x = Math.round(vis.px);
  const y = Math.round(vis.py - bob);

  ctx.save();
  if (!agent.online) {
    ctx.globalAlpha = 0.55;
  }

  // Ground shadow
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath();
  ctx.ellipse(x + 16, vis.py + 28, 11, 5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Legs / shoes
  const legShift = dist > 1 ? Math.sin(vis.walkPhase) * 2 : 0;
  drawRect(x + 10, y + 22 + legShift, 5, 7, '#1e293b');
  drawRect(x + 17, y + 22 - legShift, 5, 7, '#1e293b');

  // Body / Hoodie
  drawRect(x + 8, y + 12, 16, 12, agent.shirtColor || agent.color);
  // Arms
  drawRect(x + 5, y + 13, 3, 9, agent.shirtColor || agent.color);
  drawRect(x + 24, y + 13, 3, 9, agent.shirtColor || agent.color);
  // Chest emblem
  drawRect(x + 14, y + 15, 4, 4, '#ffffff');

  // Head
  drawRect(x + 8, y, 16, 13, agent.skinColor || '#fed7aa');
  // Hair
  drawRect(x + 7, y - 2, 18, 5, agent.hairColor || '#1e293b');
  drawRect(x + 7, y + 1, 3, 5, agent.hairColor || '#1e293b');
  drawRect(x + 22, y + 1, 3, 5, agent.hairColor || '#1e293b');

  // Eyes (depend on facing)
  if (agent.facing !== 'up') {
    const eyeOffset = agent.facing === 'left' ? -2 : agent.facing === 'right' ? 2 : 0;
    drawRect(x + 11 + eyeOffset, y + 6, 2, 3, '#0f172a');
    drawRect(x + 19 + eyeOffset, y + 6, 2, 3, '#0f172a');
  }

  // Nameplate below character
  ctx.globalAlpha = 1;
  ctx.font = 'bold 11px "Segoe UI", sans-serif';
  const nameText = agent.name;
  const nw = ctx.measureText(nameText).width + 18;
  drawRect(x + 16 - nw / 2, vis.py + 31, nw, 15, 'rgba(15, 23, 42, 0.85)');
  // Online dot
  drawRect(x + 16 - nw / 2 + 4, vis.py + 36, 5, 5, agent.online ? '#22c55e' : '#64748b');
  ctx.fillStyle = agent.color || '#f8fafc';
  ctx.textAlign = 'left';
  ctx.fillText(nameText, x + 16 - nw / 2 + 12, vis.py + 42);

  // Status icon badge
  const statusIcons = {
    thinking: '💭',
    coding: '💻',
    discussing: '💬',
    reviewing: '🔍',
    coffee: '☕',
  };
  if (agent.online && statusIcons[agent.status]) {
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(statusIcons[agent.status], x + 28, y + 2);
  }

  ctx.restore();
}

function drawSpeechBubble(agent, vis) {
  if (!agent.lastMessage || Date.now() - agent.lastMessageAt > 12000) return;
  const text = agent.lastMessage.length > 44 ? `${agent.lastMessage.slice(0, 44)}…` : agent.lastMessage;
  ctx.font = '11px "Microsoft JhengHei", sans-serif';
  const paddingX = 8;
  const maxW = 190;
  const words = text.split('');
  const lines = [];
  let line = '';
  for (const ch of words) {
    if (ctx.measureText(line + ch).width > maxW && line.length > 0) {
      lines.push(line);
      line = ch;
    } else {
      line += ch;
    }
  }
  if (line) lines.push(line);

  const boxW = Math.min(maxW + paddingX * 2, Math.max(...lines.map((l) => ctx.measureText(l).width)) + paddingX * 2);
  const boxH = lines.length * 14 + 10;
  const bx = Math.max(8, Math.min(canvas.width - boxW - 8, vis.px + 16 - boxW / 2));
  const by = Math.max(6, vis.py - boxH - 12);

  // Pixel speech bubble
  drawRect(bx - 2, by - 2, boxW + 4, boxH + 4, '#0f172a');
  drawRect(bx, by, boxW, boxH, '#ffffff');
  // Tail
  drawRect(vis.px + 13, by + boxH, 6, 5, '#0f172a');
  drawRect(vis.px + 14, by + boxH - 1, 4, 4, '#ffffff');

  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'left';
  lines.forEach((l, i) => {
    ctx.fillText(l, bx + paddingX, by + 15 + i * 14);
  });
}

function renderLoop(t) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawFloorAndWalls(t);
  drawFurniture(t);

  if (officeState?.agents) {
    const sorted = Object.values(officeState.agents).sort((a, b) => a.y - b.y);
    for (const agent of sorted) {
      const vis = visualAgents[agent.id];
      if (vis) drawCharacter(agent, vis, t);
    }
    // Draw speech bubbles on top of all characters
    for (const agent of sorted) {
      const vis = visualAgents[agent.id];
      if (vis) drawSpeechBubble(agent, vis);
    }
  }

  requestAnimationFrame(renderLoop);
}

renderMcpSnippets();
connectWS();
requestAnimationFrame(renderLoop);
