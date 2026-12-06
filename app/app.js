'use strict';
// Home app: live view of the hub over Server-Sent Events. Read-only in stage 1.
const S = { entities: new Map(), logs: [], hosts: [], connected: false };
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ago = ts => {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'עכשיו';
  if (s < 3600) return `לפני ${Math.round(s / 60)} דק׳`;
  if (s < 86400) return `לפני ${Math.round(s / 3600)} שע׳`;
  return new Date(ts).toLocaleDateString('he-IL');
};
const time = ts => new Date(ts).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const CRITICAL = new Set(['router', 'mesh1', 'mesh2', 'rti', 'vitrea', 'internet']);
const POWER = { on: 'פועל', standby: 'כבוי (המתנה)' };

// ---------- tabs ----------
let tab = location.hash.slice(1) || 'home';
function showTab(t) {
  tab = t;
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  document.querySelectorAll('.tab').forEach(s => s.classList.toggle('on', s.id === `tab-${t}`));
  if (t === 'net') loadHosts();
  if (location.hash !== `#${t}`) history.replaceState(null, '', `#${t}`);
  render();
}
$('tabs').addEventListener('click', e => { if (e.target.dataset.tab) showTab(e.target.dataset.tab); });

// ---------- alerts ----------
function alerts() {
  const out = [];
  for (const e of S.entities.values()) {
    if (!e.online && (CRITICAL.has(e.id))) out.push({ lvl: 'bad', title: `${e.name} לא מגיב`, text: `מאז ${time(e.changed)}` });
    const st = e.state || {};
    if (e.id === 'vitrea' && st.status === 'no-credentials') out.push({ lvl: 'warn', title: 'תאורה ותריסים עוד לא מחוברים', text: 'הבקר עונה, אבל חסר משתמש ייעודי לאפליקציה בקובץ secrets.local.json.' });
    if (e.id === 'vitrea' && st.status === 'login-failed') out.push({ lvl: 'bad', title: 'כניסה ל-Vitrea נכשלה', text: st.error });
    for (const m of st.ink || []) if (typeof m.level === 'number' && m.level >= 0 && m.level <= 10) out.push({ lvl: 'warn', title: `${e.name}: ${m.name}`, text: `נשאר ${m.level}% · כדאי להזמין חדש` });
    if (e.id === 'network' && st.newThisScan > 0) out.push({ lvl: 'warn', title: `${st.newThisScan} מכשירים חדשים התחברו לרשת`, text: 'פרטים בלשונית רשת' });
  }
  return out;
}

// ---------- renderers ----------
function card(e, body, pill) {
  const st = e.state || {};
  const dot = !e.online ? 'bad' : st.power === 'standby' ? 'idle' : '';
  return `<div class="card ${e.online ? '' : 'off'}"><div class="h"><span class="dot ${dot}"></span>${esc(e.name)}${pill ? `<span class="pill ${pill.on ? 'on' : ''}">${esc(pill.text)}</span>` : ''}</div>${body}</div>`;
}

function mediaCard(e) {
  const st = e.state || {};
  if (!e.online) return card(e, `<div class="meta">לא מגיב · ${esc(st.error || '')}</div>`);
  const lines = [];
  if (st.input) lines.push(`מקור: ${esc(st.input)}`);
  const vol = v => `<bdi dir="ltr">${esc(v)}${typeof v === 'number' && v <= 0 ? ' dB' : ''}</bdi>`;
  if (st.volume !== undefined && st.volume !== null) lines.push(`עוצמה: ${vol(st.volume)}${st.mute ? ' · מושתק' : ''}`);
  if (st.zone2) lines.push(`אזור 2: ${POWER[st.zone2.power] || esc(st.zone2.power)}${st.zone2.power === 'on' ? ` · ${esc(st.zone2.input)} · ${vol(st.zone2.volume)}` : ''}`);
  if (st.model) lines.push(`דגם: ${esc(st.model)}`);
  if (st.castName) lines.push(`שם: ${esc(st.castName)}`);
  if (st.uptimeSec) lines.push(`פועל ${Math.round(st.uptimeSec / 3600)} שעות ברציפות`);
  const pill = st.power ? { on: st.power === 'on', text: POWER[st.power] || st.power } : null;
  return card(e, `<div class="meta">${lines.join('<br>')}</div>`, pill);
}

function deviceCard(e) {
  const st = e.state || {};
  if (e.id === 'printer') return printerCard(e);
  if (e.kind === 'network') return card(e, `<div class="big">${st.count ?? '–'}</div><div class="meta">סריקה אחרונה ${st.lastScan ? ago(st.lastScan) : '–'}</div>`);
  if (e.id === 'vitrea') {
    const txt = { connected: `מחובר · ${st.rooms} חדרים · ${st.keys} מפסקים`, 'no-credentials': 'הבקר עונה · ממתין למשתמש ייעודי', 'login-failed': st.error, reconnecting: 'מתחבר מחדש…', error: st.error }[st.status] || st.status;
    return card(e, `<div class="meta">${esc(txt)}</div>`);
  }
  if (e.id === 'rti') return card(e, `<div class="meta">${e.online ? 'עונה' : 'לא מגיב'} · <a href="${esc(st.diagnostics)}" target="_blank" style="color:var(--accent)">דף אבחון</a></div>`);
  const meta = e.online ? (st.latencyMs !== undefined ? `זמן תגובה ${st.latencyMs} ms` : 'תקין') : `לא מגיב מאז ${time(e.changed)}`;
  return card(e, `<div class="meta">${meta}</div>`);
}

function printerCard(e) {
  const st = e.state || {};
  if (!e.online) return card(e, `<div class="meta">לא מגיב (כנראה כבויה)</div>`);
  const ps = { idle: 'מוכנה', printing: 'מדפיסה', stopped: 'עצורה' }[st.printerState] || st.printerState || '';
  const ink = (st.ink || []).map(m => `<div style="margin-top:8px">${esc(m.name)} · ${m.level >= 0 ? m.level + '%' : 'לא ידוע'}<div class="bar ${m.level <= 10 ? 'low' : ''}"><i style="width:${Math.max(0, m.level)}%"></i></div></div>`).join('');
  return card(e, `<div class="meta">${esc(st.model || '')}${ink}</div>`, { on: st.printerState === 'idle', text: ps });
}

function renderHome() {
  const al = alerts();
  $('alerts').innerHTML = al.length
    ? al.map(a => `<div class="alert ${a.lvl}"><div><b>${esc(a.title)}</b>${esc(a.text || '')}</div></div>`).join('')
    : `<div class="alert ok"><div><b>הכל תקין</b>כל המערכות עונות.</div></div>`;
  const list = [...S.entities.values()].filter(e => !isKey(e));
  const on = list.filter(e => e.online).length;
  const lights = [...S.entities.values()].filter(e => e.kind === 'light');
  const media = list.filter(e => e.group === 'media');
  const playing = media.filter(e => e.online && e.state?.power === 'on').map(e => e.name);
  const inet = S.entities.get('internet');
  const net = S.entities.get('network');
  $('summary').innerHTML = [
    `<div class="card"><div class="h">מערכות</div><div class="big">${on}/${list.length}</div><div class="meta">עונות כרגע</div></div>`,
    `<div class="card"><div class="h"><span class="dot ${inet?.online ? '' : 'bad'}"></span>אינטרנט</div><div class="big">${inet ? (inet.online ? 'מחובר' : 'מנותק') : '–'}</div><div class="meta">${inet?.online ? `תגובה ${inet.state?.latencyMs ?? '–'} ms` : inet ? `מאז ${time(inet.changed)}` : ''}</div></div>`,
    `<div class="card"><div class="h">תאורה</div><div class="big">${lights.length ? lights.filter(l => l.state?.on).length + ' דולקים' : '–'}</div><div class="meta">${lights.length ? `מתוך ${lights.length}` : 'ממתין לחיבור Vitrea'}</div></div>`,
    `<div class="card"><div class="h">מדיה פעילה</div><div class="big">${playing.length}</div><div class="meta">${esc(playing.join(' · ') || 'הכל כבוי')}</div></div>`,
    `<div class="card"><div class="h">מכשירים ברשת</div><div class="big">${net?.state?.count ?? '–'}</div><div class="meta">${net?.state?.lastScan ? 'סריקה ' + ago(net.state.lastScan) : ''}</div></div>`,
  ].join('');
}

// ---------- lights, blinds, scenarios (Vitrea) ----------
function isKey(e) { return e.id.startsWith('vitrea.'); }
let interacting = false;   // do not redraw under the user's finger while a slider is dragged
const KIND_ORDER = { light: 1, fan: 2, boiler: 3, blind: 4, button: 5, switch: 6, scene: 7 };

function keyTile(k) {
  const st = k.state || {};
  const pend = S.pending.has(k.id) ? ' pend' : '';
  if (k.kind === 'blind') {
    const pos = st.moving ? 'בתנועה…' : typeof st.position === 'number' ? (st.position >= 100 ? 'פתוח' : st.position <= 0 ? 'סגור' : `פתוח ${st.position}%`) : '–';
    return `<div class="key blind${pend}" data-id="${esc(k.id)}">${esc(k.name)}<small>${pos}</small>
      <div class="btns"><button data-act="open">פתיחה</button><button data-act="stop">עצירה</button><button data-act="close">סגירה</button></div></div>`;
  }
  if (k.kind === 'scene') return `<div class="key scene${pend}" data-id="${esc(k.id)}" data-act="run">${esc(k.name)}<small>הפעלה</small></div>`;
  if (k.kind === 'button') return `<div class="key${pend}">${esc(k.name)}<small>כפתור</small></div>`;
  const label = { boiler: st.on ? 'הדוד דולק' : 'הדוד כבוי', fan: st.on ? 'פועל' : 'כבוי' }[k.kind] || (st.on ? 'דולק' : 'כבוי');
  const lvl = st.dimmable && st.on && st.level > 0 && st.level <= 100 ? ` · ${st.level}%` : '';
  const slider = st.dimmable ? `<input type="range" min="1" max="100" value="${st.on && st.level > 0 && st.level <= 100 ? st.level : 50}" data-act="level">` : '';
  return `<div class="key ${st.on ? 'on' : ''} tap${pend}" data-id="${esc(k.id)}" data-act="toggle">${esc(k.name)}<small>${label}${lvl}</small>${slider}</div>`;
}

function renderLights() {
  if (interacting) return;
  const keys = [...S.entities.values()].filter(e => isKey(e));
  if (!keys.length) {
    const v = S.entities.get('vitrea');
    $('lights').innerHTML = `<div class="empty">התאורה, התריסים והתרחישים יופיעו כאן ברגע שהשרת יתחבר לבקר ה-Vitrea.<br>${v?.state?.status === 'no-credentials' ? 'הבקר עונה, וחסר רק משתמש ייעודי לאפליקציה. מזינים אותו בלשונית "הגדרות".' : esc(v?.state?.error || '')}</div>`;
    return;
  }
  const rooms = new Map();
  for (const l of keys) { const r = l.room || 'ללא חדר'; if (!rooms.has(r)) rooms.set(r, []); rooms.get(r).push(l); }
  const order = ([a], [b]) => (a === 'תרחישים') - (b === 'תרחישים') || a.localeCompare(b, 'he');
  $('lights').innerHTML = [...rooms.entries()].sort(order).map(([room, ks]) => {
    const lit = ks.filter(k => k.kind === 'light' && k.state?.on).length;
    return `<div class="room"><h2>${esc(room)}${lit ? ` · ${lit} דולקים` : ''}</h2><div class="keys">${
      ks.sort((a, b) => (KIND_ORDER[a.kind] || 9) - (KIND_ORDER[b.kind] || 9) || a.name.localeCompare(b.name, 'he')).map(keyTile).join('')
    }</div></div>`;
  }).join('');
}

S.pending = new Set();
async function command(entity, action, value) {
  S.pending.add(entity); render();
  try {
    const r = await (await fetch('/api/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entity, action, value }) })).json();
    if (!r.ok) toast(r.error || 'הפקודה נכשלה');
  } catch { toast('אין חיבור לשרת הבית'); }
  S.pending.delete(entity); render();
}

function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.className = 'show';
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, 3500);
}

$('lights').addEventListener('click', e => {
  if (e.target.matches('input[type=range]')) return;
  const btn = e.target.closest('[data-act]');
  const tile = e.target.closest('[data-id]');
  if (!btn || !tile) return;
  const id = tile.dataset.id, act = btn.dataset.act;
  if (act === 'toggle') command(id, S.entities.get(id)?.state?.on ? 'off' : 'on');
  else command(id, act);
});
$('lights').addEventListener('pointerdown', e => { if (e.target.matches('input[type=range]')) interacting = true; });
document.addEventListener('pointerup', () => { if (interacting) { interacting = false; setTimeout(render, 300); } });
$('lights').addEventListener('change', e => {
  if (!e.target.matches('input[type=range]')) return;
  const id = e.target.closest('[data-id]').dataset.id;
  interacting = false;
  command(id, 'level', Number(e.target.value));
});

function renderMedia() {
  $('media').innerHTML = [...S.entities.values()].filter(e => e.group === 'media').sort((a, b) => a.name.localeCompare(b.name, 'he')).map(mediaCard).join('');
}

function renderNet() {
  const order = ['internet', 'network', 'router', 'mesh1', 'mesh2'];
  const list = [...S.entities.values()].filter(e => e.group === 'net' || e.group === 'smart' || e.group === 'other')
    .sort((a, b) => ((order.indexOf(a.id) + 1) || 99) - ((order.indexOf(b.id) + 1) || 99));
  $('netdev').innerHTML = list.map(e => e.kind === 'internet'
    ? card(e, `<div class="meta">${e.online ? `מחובר · ${e.state?.latencyMs} ms` : `מנותק מאז ${time(e.changed)}`}</div>`)
    : deviceCard(e)).join('');
  $('hosts').innerHTML = S.hosts.length
    ? S.hosts.map(h => `<div class="row"><span class="t">${ago(h.last_seen)}</span><span>${esc(h.label || (h.known ? 'מוכר' : 'חדש'))}</span><code>${esc(h.ip)} · ${esc(h.mac)}</code></div>`).join('')
    : '<div class="empty">טוען…</div>';
}

function renderLog() {
  $('log').innerHTML = S.logs.length
    ? S.logs.map(l => `<div class="row ${esc(l.level)}"><span class="t">${time(l.ts)}</span><span>${esc(l.msg)}</span></div>`).join('')
    : '<div class="empty">אין אירועים עדיין.</div>';
}

function renderSetup() {
  const v = S.entities.get('vitrea');
  const st = v?.state || {};
  const txt = { connected: `<span class="ok-text">מחובר</span> · ${st.rooms} חדרים · ${st.keys} מפסקים`, 'no-credentials': 'עוד לא הוגדר משתמש', 'login-failed': `<span class="bad-text">${esc(st.error)}</span>`, reconnecting: 'מתחבר מחדש…', error: esc(st.error) }[st.status] || esc(st.status || '–');
  $('vstatus').innerHTML = `מצב: ${txt}`;
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  $('vform').hidden = !local;
  if (!local) $('vres').textContent = 'את פרטי ההתחברות מזינים רק מהמחשב שעליו רץ השרת.';
}

$('vform').addEventListener('submit', async ev => {
  ev.preventDefault();
  const btn = $('vbtn');
  btn.disabled = true; $('vres').textContent = 'בודק מול הבקר…';
  try {
    const r = await (await fetch('/api/setup/vitrea', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: $('vuser').value, password: $('vpass').value }) })).json();
    $('vres').innerHTML = r.ok ? '<span class="ok-text">ההתחברות הצליחה. השרת ממפה עכשיו את החדרים והמפסקים, זה לוקח כדקה.</span>' : `<span class="bad-text">${esc(r.error || 'נכשל')}</span>`;
    if (r.ok) $('vpass').value = '';
  } catch { $('vres').innerHTML = '<span class="bad-text">אין חיבור לשרת הבית</span>'; }
  btn.disabled = false;
});

let pending = false;
function render() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    $('sub').textContent = S.connected ? `מעודכן · ${new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}` : 'אין חיבור לשרת הבית · מנסה שוב…';
    $('live').classList.toggle('off', !S.connected);
    ({ home: renderHome, lights: renderLights, media: renderMedia, net: renderNet, log: renderLog, setup: renderSetup }[tab] || renderHome)();
  });
}

// ---------- data ----------
async function loadHosts() {
  try { S.hosts = await (await fetch('/api/hosts')).json(); render(); } catch { /* offline */ }
}
async function loadLogs() {
  try { S.logs = await (await fetch('/api/log?limit=300')).json(); render(); } catch { /* offline */ }
}

function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('snapshot', ev => { S.entities = new Map(JSON.parse(ev.data).map(e => [e.id, e])); S.connected = true; loadLogs(); render(); });
  es.addEventListener('entity', ev => { const e = JSON.parse(ev.data); S.entities.set(e.id, e); render(); });
  es.addEventListener('log', ev => { S.logs.unshift(JSON.parse(ev.data)); S.logs.length = Math.min(S.logs.length, 300); render(); });
  es.onopen = () => { S.connected = true; render(); };
  es.onerror = () => { S.connected = false; render(); };   // EventSource reconnects by itself
}

setInterval(render, 30000);   // refresh relative times
showTab(['home', 'lights', 'media', 'net', 'log', 'setup'].includes(tab) ? tab : 'home');
connect();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
