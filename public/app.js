'use strict';

const GAUGE_ARC_LEN = 144.5;
const DEFAULT_TITLE = 'Smart Home & Garden Automation System';
const DEFAULT_FAVICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%231e2d3b'/%3E%3Cpath d='M12 31 32 14l20 17v19a3 3 0 0 1-3 3H15a3 3 0 0 1-3-3z' fill='none' stroke='%237dd3fc' stroke-width='4' stroke-linejoin='round'/%3E%3Cpath d='M25 53V38h14v15' fill='%235b8c4a' stroke='%237dd3fc' stroke-width='3'/%3E%3C/svg%3E";
const FIRE_FAVICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23d32f2f'/%3E%3Cpath d='M33 10s2 10-6 17c-5 5-8 10-8 16a13 13 0 0 0 26 0c0-7-4-13-8-17-1 4-3 6-5 7 1-6 1-14 1-23z' fill='%23fef08a'/%3E%3C/svg%3E";

const state = {
  devices: [],
  routines: [],
  thresholds: {
    tempHigh: 28,
    tempLow: 26,
    bathHumHigh: 75,
    bathHumLow: 60,
    soilLow: 25,
    soilHigh: 60,
    maxPumpRunSec: 30,
  },
  chartRange: '24h',
  chart: null,
  sirenTimer: null,
  audioCtx: null,
  fireActive: false,
  titleFlashTimer: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function showToast(msg, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  $('#toastContainer').appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

function fmtTime(iso) {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function routineIconSvg(slug) {
  if (slug === 'sleep') {
    return `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>`;
  }
  if (slug === 'away') {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
  }
  if (slug === 'guest') {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="m11 12 9-9"/><path d="m16 7 3 3"/></svg>`;
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M12 3l2.2 6.8H21l-5.5 4 2.1 6.7L12 16.5l-5.6 4 2.1-6.7L3 9.8h6.8z"/></svg>`;
}

// ----------------------------------------------------------------------------
// Web Audio Siren for Fire Alarm
// ----------------------------------------------------------------------------
function startSiren() {
  if (state.sirenTimer) return;
  try {
    state.audioCtx = state.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
  } catch {
    return;
  }
  const beep = () => {
    if (!state.audioCtx) return;
    const osc = state.audioCtx.createOscillator();
    const gain = state.audioCtx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(880, state.audioCtx.currentTime);
    osc.frequency.linearRampToValueAtTime(520, state.audioCtx.currentTime + 0.35);
    gain.gain.setValueAtTime(0.06, state.audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, state.audioCtx.currentTime + 0.45);
    osc.connect(gain);
    gain.connect(state.audioCtx.destination);
    osc.start();
    osc.stop(state.audioCtx.currentTime + 0.45);
  };
  beep();
  state.sirenTimer = setInterval(beep, 950);
}

function stopSiren() {
  if (state.sirenTimer) {
    clearInterval(state.sirenTimer);
    state.sirenTimer = null;
  }
}

function playDoorbellChime() {
  try {
    state.audioCtx = state.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {});
    }
    const ctx = state.audioCtx;
    const now = ctx.currentTime;
    const notes = [
      { freq: 659.25, start: 0.0, dur: 0.45 },  // E5 "ding"
      { freq: 523.25, start: 0.28, dur: 0.7 },  // C5 "dong"
    ];
    notes.forEach(({ freq, start, dur }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + start);
      gain.gain.setValueAtTime(0.001, now + start);
      gain.gain.exponentialRampToValueAtTime(0.18, now + start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.02);
    });
  } catch {
    // Ignore audio errors if blocked by browser autoplay policy
  }
}

function sendDoorbellNotification(message) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification('Doorbell — Entryway (N1)', {
      body: message || 'Visitor at Front Door!',
      icon: DEFAULT_FAVICON,
      tag: 'entry-doorbell',
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // Ignore notification errors in restricted contexts
  }
}

function triggerDoorbellAlert(message) {
  const text = message || 'Visitor at Front Door';
  playDoorbellChime();
  showToast(`🔔 ${text}`);
  sendDoorbellNotification(text);

  const entryCard = document.querySelector('[data-room="entry"]');
  if (entryCard) {
    entryCard.classList.remove('doorbell-ring');
    void entryCard.offsetWidth; // restart animation on repeated presses
    entryCard.classList.add('doorbell-ring');
    setTimeout(() => entryCard.classList.remove('doorbell-ring'), 2400);
  }
}

function setSegActive(group, activeIndex) {
  if (!group) return;
  const buttons = Array.from(group.querySelectorAll('button'));
  group.style.setProperty('--seg-count', String(buttons.length));
  if (activeIndex < 0) {
    group.classList.add('has-none');
  } else {
    group.classList.remove('has-none');
    group.style.setProperty('--seg-index', String(activeIndex));
  }
  buttons.forEach((btn, idx) => {
    btn.classList.toggle('active', idx === activeIndex);
  });
}

function setFavicon(href) {
  const link = $('#favicon');
  if (link) link.href = href;
}

function startFireTitleFlash() {
  if (state.titleFlashTimer) return;
  let on = false;
  state.titleFlashTimer = setInterval(() => {
    on = !on;
    document.title = on ? 'FIRE ALERT - Kitchen (N3)!' : DEFAULT_TITLE;
    setFavicon(on ? FIRE_FAVICON : DEFAULT_FAVICON);
  }, 850);
}

function stopFireTitleFlash() {
  if (state.titleFlashTimer) {
    clearInterval(state.titleFlashTimer);
    state.titleFlashTimer = null;
  }
  document.title = DEFAULT_TITLE;
  setFavicon(DEFAULT_FAVICON);
}

function requestNotificationPermissionOnce() {
  if (!('Notification' in window)) return;
  if (Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
}

function sendFireBrowserNotification() {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification('FIRE DETECTED — Kitchen Bridge (N3)', {
      body: 'Flame sensor triggered! Local siren is active. Click to focus the dashboard.',
      icon: FIRE_FAVICON,
      tag: 'kitchen-fire-alarm',
      requireInteraction: true,
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch {
    // Ignore notification errors in restricted contexts
  }
}

function setFireActive(active) {
  const wasActive = state.fireActive;
  state.fireActive = Boolean(active);
  const kitchenCard = $('#kitchenCard');
  const normalBody = $('#kitchenNormalBody');
  const fireBody = $('#kitchenFireBody');
  const flameBadge = $('#flameStatusBadge');

  if (state.fireActive) {
    kitchenCard.classList.add('fire-active');
    normalBody.classList.add('hidden');
    fireBody.classList.remove('hidden');
    flameBadge.textContent = 'FIRE!';
    flameBadge.className = 'status-pill fire';
    startSiren();
    startFireTitleFlash();
    if (!wasActive) {
      showToast('EMERGENCY: Flame detected in Kitchen (N3)!', 'error');
      sendFireBrowserNotification();
    }
  } else {
    kitchenCard.classList.remove('fire-active');
    normalBody.classList.remove('hidden');
    fireBody.classList.add('hidden');
    flameBadge.textContent = 'SAFE';
    flameBadge.className = 'status-pill safe';
    stopSiren();
    stopFireTitleFlash();
  }
}

// ----------------------------------------------------------------------------
// Rendering Helpers
// ----------------------------------------------------------------------------
function renderTelemetry(room, sensorType, value) {
  if (sensorType === 'light') {
    const el = document.querySelector(`[data-val="${room}:light"]`);
    if (el) el.textContent = Number(value) === 0 ? 'DARK' : 'BRIGHT';
    return;
  }
  if (sensorType === 'temp') {
    const el = document.querySelector(`[data-val="${room}:temp"]`);
    if (el) el.textContent = `${Number(value).toFixed(1)}°C`;
    return;
  }
  if (sensorType === 'humidity') {
    const el = document.querySelector(`[data-val="${room}:humidity"]`);
    if (el) el.textContent = `${Number(value).toFixed(0)}%`;
    if (room === 'bathroom') {
      $('#bathHighBadge').classList.toggle('hidden', Number(value) <= state.thresholds.bathHumHigh);
    }
    return;
  }
  if (sensorType === 'moisture') {
    const pct = Math.max(0, Math.min(100, Math.round(Number(value))));
    const arc = $('#soilGaugeArc');
    const txt = $('#soilGaugeText');
    if (arc) {
      arc.setAttribute('stroke-dashoffset', String(GAUGE_ARC_LEN * (1 - pct / 100)));
      arc.setAttribute('stroke', pct < state.thresholds.soilLow ? '#d97706' : '#5b8c4a');
    }
    if (txt) txt.textContent = `${pct}%`;
    $('#soilDryBadge').classList.toggle('hidden', pct >= state.thresholds.soilLow);
    return;
  }
  if (room === 'kitchen' && sensorType === 'fire') {
    setFireActive(Number(value) === 1);
  }
}

function renderPresence(nodeId, online) {
  const id = nodeId.toUpperCase();
  const el = document.querySelector(`[data-presence="${id}"]`);
  if (!el) return;
  el.textContent = `${id} · ${online ? 'ON' : 'OFF'}`;
  el.className = `presence ${online ? 'online' : 'offline'}`;
}

function renderDevice(device) {
  const idx = state.devices.findIndex((d) => d.id === device.id);
  if (idx >= 0) state.devices[idx] = device;
  else state.devices.push(device);

  renderPresence(device.node_id, Boolean(device.online));

  if (device.room === 'entry' && device.device_type === 'door') {
    const badge = $('#doorStatusBadge');
    const tileTxt = $('#doorTileText');
    const unlocked = device.current_state === 'UNLOCKED';
    badge.textContent = device.current_state;
    badge.className = `status-pill ${unlocked ? 'unlocked' : 'locked'}`;
    if (tileTxt) tileTxt.textContent = device.current_state;
    return;
  }

  const row = document.querySelector(`[data-device-ctrl="${device.room}:${device.device_type}"]`);
  if (!row) return;

  const chip = row.querySelector('.state-chip');
  if (chip) {
    chip.textContent = device.mode === 'AUTO' ? `AUTO · ${device.current_state}` : device.current_state;
    chip.className = `tile-state state-chip ${device.current_state === 'ON' ? 'on' : ''}`;
  }

  const activeTarget = device.mode === 'AUTO' ? 'AUTO' : device.current_state;
  const segGroup = row.querySelector('.seg-group');
  if (segGroup) {
    const buttons = Array.from(segGroup.querySelectorAll('button'));
    const idx = buttons.findIndex((b) => b.dataset.cmd === activeTarget);
    setSegActive(segGroup, idx);
  }
}

function prependEvent(ev, updateCount = true) {
  const list = $('#eventsList');
  const empty = list.querySelector('.empty-state');
  if (empty) empty.remove();

  const li = document.createElement('li');
  li.className = `event-item ${ev.severity || 'INFO'}`;
  li.innerHTML = `
    <div class="event-meta">
      <strong>${ev.event_type}${ev.room ? ` · ${ev.room}` : ''}</strong>
      <span>${fmtTime(ev.created_at || new Date().toISOString())}</span>
    </div>
    <div>${ev.details || ''}</div>
  `;
  list.prepend(li);

  while (list.children.length > 40) list.removeChild(list.lastChild);
  if (updateCount) $('#eventCount').textContent = String(list.children.length);
}

function renderRoutines() {
  const wrap = $('#routineButtons');
  wrap.innerHTML = '';
  if (!state.routines.length) {
    wrap.innerHTML = '<span class="muted">No routines configured.</span>';
    return;
  }
  state.routines.forEach((r) => {
    const slug = r.slug || 'default';
    const btn = document.createElement('button');
    btn.className = `routine-btn slug-${['sleep', 'away', 'guest'].includes(slug) ? slug : 'default'}`;
    btn.innerHTML = `${routineIconSvg(slug)}<span>${r.name}</span>`;
    btn.title = r.description || '';
    btn.addEventListener('click', () => triggerRoutine(r.id, r.name));
    wrap.appendChild(btn);
  });
}

// ----------------------------------------------------------------------------
// API Calls
// ----------------------------------------------------------------------------
async function fetchInitialData() {
  try {
    const [devRes, evtRes, rRes, thRes] = await Promise.all([
      fetch('/api/devices').then((r) => r.json()),
      fetch('/api/events?limit=25').then((r) => r.json()),
      fetch('/api/routines').then((r) => r.json()),
      fetch('/api/config/thresholds').then((r) => r.json()),
    ]);

    if (thRes.thresholds) state.thresholds = thRes.thresholds;
    if (Array.isArray(devRes.devices)) devRes.devices.forEach(renderDevice);
    if (Array.isArray(devRes.latestReadings)) {
      devRes.latestReadings.forEach((r) => renderTelemetry(r.room, r.sensor_type, r.value));
    }
    if (devRes.fireActive) setFireActive(true);

    if (Array.isArray(evtRes.events)) {
      $('#eventsList').innerHTML = '';
      if (!evtRes.events.length) {
        $('#eventsList').innerHTML = '<li class="muted empty-state">Waiting for events…</li>';
        $('#eventCount').textContent = '0';
      } else {
        evtRes.events.slice().reverse().forEach((e) => prependEvent(e, false));
        $('#eventCount').textContent = String(evtRes.events.length);
      }
    }

    if (Array.isArray(rRes.routines)) {
      state.routines = rRes.routines;
      renderRoutines();
    }
  } catch (err) {
    showToast(`Failed to load initial state: ${err.message}`, 'error');
  }
}

async function sendDeviceCommand(room, device, cmd) {
  try {
    const res = await fetch(`/api/devices/${room}/${device}/set`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: cmd }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Command failed');
    if (data.device) renderDevice(data.device);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function triggerRoutine(id, name) {
  try {
    const res = await fetch(`/api/routines/${id}/run`, { method: 'POST' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Routine failed');
    showToast(`${name} executed (${data.executed.length} sent, ${data.skipped.length} skipped).`);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadChart() {
  const room = $('#chartRoomSelect').value;
  try {
    const res = await fetch(`/api/history/${room}?range=${state.chartRange}`);
    const payload = await res.json();
    const rows = payload.data || [];

    const byType = {};
    rows.forEach((r) => {
      if (r.sensor_type === 'doorbell') return;
      if (!byType[r.sensor_type]) byType[r.sensor_type] = [];
      byType[r.sensor_type].push({ x: fmtTime(r.recorded_at), y: Number(r.value) });
    });

    const palette = {
      temp: '#ea580c',
      humidity: '#0284c7',
      moisture: '#4d7c0f',
      light: '#ca8a04',
      fire: '#dc2626',
    };

    const labels = [...new Set(rows.map((r) => fmtTime(r.recorded_at)))].slice(-60);
    const datasets = Object.entries(byType).map(([type, pts]) => {
      const lookup = new Map(pts.map((p) => [p.x, p.y]));
      return {
        label: type.toUpperCase(),
        data: labels.map((l) => (lookup.has(l) ? lookup.get(l) : null)),
        borderColor: palette[type] || '#6d28d9',
        backgroundColor: 'transparent',
        borderWidth: 2.5,
        spanGaps: true,
        tension: 0.3,
        pointRadius: 2.5,
      };
    });

    if (state.chart) state.chart.destroy();
    const ctx = $('#trendChart').getContext('2d');
    state.chart = new Chart(ctx, {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: '#334155', font: { weight: '600' } } },
        },
        scales: {
          x: { ticks: { color: '#64748b', maxTicksLimit: 8 }, grid: { color: 'rgba(100,116,139,0.12)' } },
          y: { ticks: { color: '#64748b' }, grid: { color: 'rgba(100,116,139,0.12)' } },
        },
      },
    });
  } catch (err) {
    console.error('Chart load error:', err);
  }
}

// ----------------------------------------------------------------------------
// UI Events & Modals
// ----------------------------------------------------------------------------
function bindEvents() {
  $$('[data-device-ctrl]').forEach((row) => {
    const [room, device] = row.dataset.deviceCtrl.split(':');
    const segGroup = row.querySelector('.seg-group');
    const buttons = Array.from(segGroup.querySelectorAll('button'));
    buttons.forEach((btn, idx) => {
      btn.addEventListener('click', () => {
        // Trigger smooth slide immediately for snappy UX
        setSegActive(segGroup, idx);
        requestNotificationPermissionOnce();
        sendDeviceCommand(room, device, btn.dataset.cmd);
      });
    });
  });

  $('#unlockDoorBtn').addEventListener('click', () => {
    $('#pinInput').value = '';
    $('#pinError').classList.add('hidden');
    $('#pinModal').classList.remove('hidden');
    $('#pinInput').focus();
  });

  $('#submitPinBtn').addEventListener('click', async () => {
    const pin = $('#pinInput').value.trim();
    const res = await fetch('/api/door/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    const data = await res.json();
    if (!res.ok) {
      $('#pinError').textContent = data.error || 'Invalid PIN';
      $('#pinError').classList.remove('hidden');
      return;
    }
    $('#pinModal').classList.add('hidden');
    showToast('Front door unlocked! Auto-relock in 10 s.');
  });

  $('#lockDoorBtn').addEventListener('click', async () => {
    await fetch('/api/door/lock', { method: 'POST' });
    showToast('Front door locked.');
  });

  $('#ackFireBtn').addEventListener('click', async () => {
    stopSiren();
    await fetch('/api/alarms/fire/ack', { method: 'POST' });
    showToast('Fire alarm acknowledged. Audio silenced.', 'warn');
  });

  $$('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => $(`#${btn.dataset.close}`).classList.add('hidden'));
  });

  $('#openThresholdsBtn').addEventListener('click', () => {
    Object.entries(state.thresholds).forEach(([k, v]) => {
      const input = $(`#th_${k}`);
      if (input) input.value = v;
    });
    $('#thresholdsModal').classList.remove('hidden');
  });

  $('#saveThresholdsBtn').addEventListener('click', async () => {
    const body = {};
    Object.keys(state.thresholds).forEach((k) => {
      const input = $(`#th_${k}`);
      if (input) body[k] = Number(input.value);
    });
    const res = await fetch('/api/config/thresholds', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (res.ok && data.thresholds) {
      state.thresholds = data.thresholds;
      $('#thresholdsModal').classList.add('hidden');
      showToast('Thresholds saved & published to MQTT.');
    }
  });

  $('#openRoutineManagerBtn').addEventListener('click', () => {
    const select = $('#routineEditSelect');
    select.innerHTML = '';
    state.routines.forEach((r) => {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = r.name;
      select.appendChild(opt);
    });
    renderRoutineEditor();
    $('#routineModal').classList.remove('hidden');
  });

  $('#routineEditSelect').addEventListener('change', renderRoutineEditor);

  $('#saveRoutineBtn').addEventListener('click', async () => {
    const id = Number($('#routineEditSelect').value);
    const actions = [];
    let order = 1;
    $$('#routineDevicesList select').forEach((sel) => {
      if (sel.value === 'SKIP') return;
      actions.push({ device_id: Number(sel.dataset.deviceId), target_state: sel.value, execution_order: order++ });
    });
    const res = await fetch(`/api/routines/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actions }),
    });
    const data = await res.json();
    if (res.ok && data.routine) {
      const idx = state.routines.findIndex((r) => r.id === id);
      if (idx >= 0) state.routines[idx] = data.routine;
      $('#routineModal').classList.add('hidden');
      showToast(`Saved ${data.routine.name}.`);
    }
  });

  $('#chartRoomSelect').addEventListener('change', loadChart);
  const rangeGroup = $('#chartRangeGroup');
  const rangeBtns = Array.from(rangeGroup.querySelectorAll('button'));
  rangeBtns.forEach((btn, idx) => {
    btn.addEventListener('click', () => {
      setSegActive(rangeGroup, idx);
      state.chartRange = btn.dataset.range;
      loadChart();
    });
  });
}

function renderRoutineEditor() {
  const id = Number($('#routineEditSelect').value);
  const routine = state.routines.find((r) => r.id === id);
  const container = $('#routineDevicesList');
  container.innerHTML = '';
  if (!routine) return;

  const existing = new Map(routine.actions.map((a) => [a.device_id, a.target_state]));
  state.devices.forEach((d) => {
    const row = document.createElement('div');
    row.className = 'routine-device-row';
    const current = existing.get(d.id) || 'SKIP';
    const options = d.device_type === 'door' ? ['SKIP', 'LOCKED'] : ['SKIP', 'ON', 'OFF', 'AUTO'];
    row.innerHTML = `
      <span><strong>${d.name}</strong> <span class="muted">(${d.node_id})</span></span>
      <select data-device-id="${d.id}">
        ${options.map((o) => `<option value="${o}" ${o === current ? 'selected' : ''}>${o}</option>`).join('')}
      </select>
    `;
    container.appendChild(row);
  });
}

// ----------------------------------------------------------------------------
// Socket.io Real-time Updates
// ----------------------------------------------------------------------------
function connectSocket() {
  const socket = io();
  const badge = $('#connBadge');
  const text = $('#connText');

  socket.on('connect', () => {
    badge.className = 'conn-badge live';
    text.textContent = 'LIVE';
  });
  socket.on('disconnect', () => {
    badge.className = 'conn-badge disconnected';
    text.textContent = 'OFFLINE';
  });
  socket.on('telemetry_update', (p) => renderTelemetry(p.room, p.sensor_type, p.value));
  socket.on('device_status', (d) => renderDevice(d));
  socket.on('node_presence', (p) => renderPresence(p.node_id, p.online));
  socket.on('fire_alarm', (p) => setFireActive(p.active));
  socket.on('doorbell_ring', (p) => triggerDoorbellAlert(p && p.message));
  socket.on('security_alert', (a) => showToast(`${a.details}`, 'warn'));
  socket.on('event_log', (ev) => prependEvent(ev));
  socket.on('thresholds_update', (th) => { state.thresholds = th; });
}

// ----------------------------------------------------------------------------
// Init
// ----------------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
  bindEvents();
  connectSocket();
  // Request desktop notification permission on first user gesture
  document.body.addEventListener('click', requestNotificationPermissionOnce, { once: true });

  await fetchInitialData();
  await loadChart();
  setInterval(loadChart, 30000);
});
