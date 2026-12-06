'use strict';
// Home app: live view of the hub over Server-Sent Events. Read-only in stage 1.
const S = { entities: new Map(), logs: [], hosts: [], connected: false };
// Who is looking: the hub PC is a parent; a paired phone is one family member. AS = a parent previewing someone's view.
const ME = { paired: true, admin: true, local: true, lan: false, person: null, media: true };
let AS = sessionStorage.getItem('klein_as') || '';
const q = (sep = '?') => AS ? `${sep}as=${encodeURIComponent(AS)}` : '';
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
  $('morebtn')?.classList.toggle('on', ['net', 'log', 'setup'].includes(t));
  window.scrollTo(0, 0);
  document.querySelectorAll('.tab').forEach(s => s.classList.toggle('on', s.id === `tab-${t}`));
  if (t === 'net') { loadHosts(); loadAssets(); }
  if (t === 'setup') loadFamily();
  if (t === 'auto') loadAuto();
  if (location.hash !== `#${t}`) history.replaceState(null, '', `#${t}`);
  render();
}
// On a phone the tabs are a bar at the bottom of the screen: four main ones, the rest under "עוד".
const ICON = {
  home: '<path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  lights: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.7.7 1 1.5 1 2.5h6c0-1 .3-1.8 1-2.5A6 6 0 0 0 12 3z"/>',
  media: '<path d="M3 5h18v12H3zM8 21h8"/>',
  auto: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  net: '<path d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 19.5h.01"/>',
  log: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  setup: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20c0-3.5 3-6 7-6s7 2.5 7 6M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2.5.6 4 2.5 4 6"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01"/>',
};
const svg = k => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
(() => {
  const tabs = $('tabs'), sheet = document.createElement('div');
  sheet.className = 'moresheet';
  tabs.querySelectorAll('button').forEach(b => { b.innerHTML = svg(b.dataset.tab) + `<span>${b.textContent}</span>`; if (['net', 'log', 'setup'].includes(b.dataset.tab)) sheet.appendChild(b); });
  const more = document.createElement('button');
  more.type = 'button'; more.id = 'morebtn'; more.className = 'morebtn'; more.innerHTML = svg('more') + '<span>עוד</span>';
  tabs.append(more, sheet);
})();
$('tabs').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'morebtn') return $('tabs').classList.toggle('more');
  $('tabs').classList.remove('more');
  if (b.dataset.tab) showTab(b.dataset.tab);
});
document.addEventListener('click', e => { if (!e.target.closest('#tabs')) $('tabs').classList.remove('more'); });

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
  const c = new Set(st.controls || []);
  if (!c.size) return card(e, `<div class="meta">${lines.join('<br>')}</div>`, pill);
  // ---- with control ----
  const on = st.power === 'on', busy = S.pending.has(e.id) ? ' busy' : '';
  const b = (act, label, extra = '') => `<button type="button" class="mb" data-m="${act}" ${extra}>${label}</button>`;
  const level = v => v === undefined || v === null ? '–' : `<bdi dir="ltr">${typeof v === 'number' && v <= 0 ? v + 80 : esc(v)}</bdi>`;
  const rows = [];
  if (c.has('pair')) rows.push(`<div class="meta">כדי לשלוט בטלוויזיה מכאן צריך לאשר פעם אחת על המסך שלה. מדליקים את הטלוויזיה, לוחצים כאן, ובוחרים "אפשר" בהודעה שתופיע עליה.</div><div class="mrow">${b('pair', 'חיבור הטלוויזיה ל-KLEIN', 'data-wide')}</div>`);
  if (c.has('volume') && !on && 'volume' in st) rows.push(`<div class="meta small" style="margin-top:10px">כבוי · יידלק על ${esc(st.input || '–')} בעוצמה ${level(st.volume)}</div>`);
  if (c.has('volume') && on) rows.push(`<div class="mrow"><span class="ml">עוצמה</span>${b('voldown', '−', 'aria-label="להנמיך"')}${'volume' in st ? `<span class="mv">${level(st.volume)}</span>` : ''}${b('volup', '+', 'aria-label="להגביר"')}${c.has('mute') ? b('mute', st.mute ? 'מושתק' : 'השתקה', st.mute ? 'data-on' : '') : ''}</div>`);
  if (c.has('input') && on && (st.inputs || []).length) rows.push(`<div class="mrow"><span class="ml">מקור</span><select data-m="input" aria-label="מקור">${st.inputs.includes(st.input) ? '' : `<option selected disabled>${esc(st.input || '–')}</option>`}${st.inputs.map((n, i) => `<option value="${i}"${n === st.input ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></div>`);
  if (c.has('remote') && on) rows.push(`<div class="remote">${b('home', 'בית')}${b('up', '▲', 'aria-label="למעלה"')}${b('back', 'חזרה')}${b('right', '▶', 'aria-label="ימינה"')}${b('ok', 'אישור')}${b('left', '◀', 'aria-label="שמאלה"')}${b('source', 'מקור')}${b('down', '▼', 'aria-label="למטה"')}${b('chup', 'ערוץ +')}</div>`);
  if (c.has('zone2') && st.zone2) {
    const z = st.zone2, zon = z.power === 'on';
    rows.push(`<div class="mrow zone"><span class="ml">אזור 2</span>${zon ? b('z2voldown', '−', 'aria-label="להנמיך באזור 2"') + `<span class="mv">${level(z.volume)}</span>` + b('z2volup', '+', 'aria-label="להגביר באזור 2"') : '<span class="mv off">כבוי</span>'}${sw(zon, 'data-m="z2power"')}</div>`);
  }
  const head = `<div class="h"><span class="dot ${on ? '' : 'idle'}"></span>${esc(e.name)}${c.has('power') ? sw(on, 'data-m="power" aria-label="הדלקה וכיבוי"') : ''}</div>`;
  return `<div class="card mcard${busy}" data-media="${esc(e.id)}">${head}${rows.join('')}</div>`;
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

function greeting() { const h = new Date().getHours(); return h < 5 ? 'לילה טוב' : h < 12 ? 'בוקר טוב' : h < 17 ? 'צהריים טובים' : h < 21 ? 'ערב טוב' : 'לילה טוב'; }
function renderHello() {
  const lit = [...S.entities.values()].filter(e => e.kind === 'light' && e.state?.on).length;
  const p = ME.person;
  const mood = !S.connected ? 'מתחבר לבית…' : lit ? `${lit} אורות דולקים` : 'הבית שקט';
  $('hello').innerHTML = `<div class="hello"><div><b>${greeting()}${p ? ', ' + esc(p.name) : ''}</b><small>${mood}</small></div>${p ? `<i class="me" style="background:${esc(p.color)}">${esc(p.initial)}</i>` : ''}</div>`;
}
function renderHome() {
  renderHello();
  if (!ME.admin) {   // a family member's home: their moments, nothing about the plumbing
    const v = S.entities.get('vitrea');
    const mine = [...S.entities.values()].filter(e => e.kind === 'scene').sort((x, y) => x.name.localeCompare(y.name, 'he'));
    $('alerts').innerHTML = v && !v.online ? '<div class="alert"><div><b>הבית לא עונה כרגע</b>המפסקים בקיר עובדים כרגיל.</div></div>' : '';
    $('summary').className = 'keys';
    $('summary').innerHTML = mine.length ? mine.map(keyTile).join('') : '';
    return;
  }
  $('summary').className = 'grid';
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
    return `<div class="room"><h2>${esc(room === 'תרחישים' ? 'רגעים' : room)}${lit ? ` · ${lit} דולקים` : ''}</h2><div class="keys">${
      ks.sort((a, b) => (KIND_ORDER[a.kind] || 9) - (KIND_ORDER[b.kind] || 9) || a.name.localeCompare(b.name, 'he')).map(keyTile).join('')
    }</div></div>`;
  }).join('');
}

S.pending = new Set();
async function command(entity, action, value) {
  S.pending.add(entity); render();
  try {
    const r = await (await fetch('/api/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entity, action, value, as: AS || undefined }) })).json();
    if (!r.ok) toast(r.error || 'הפקודה נכשלה');
  } catch { toast('אין חיבור לשרת הבית'); }
  S.pending.delete(entity); render();
}

function toast(msg, good) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.textContent = msg; t.className = good ? 'show good' : 'show';
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, 3500);
}

document.querySelector('main').addEventListener('click', e => {
  if (e.target.matches('input[type=range]')) return;
  const btn = e.target.closest('[data-act]');
  const tile = e.target.closest('[data-id]');
  if (!btn || !tile || !tile.classList.contains('key')) return;
  const id = tile.dataset.id, act = btn.dataset.act;
  if (act === 'toggle') command(id, S.entities.get(id)?.state?.on ? 'off' : 'on');
  else command(id, act);
});
$('media').addEventListener('click', e => {
  const b = e.target.closest('button[data-m]'), card = e.target.closest('[data-media]');
  if (!b || !card) return;
  const id = card.dataset.media, st = S.entities.get(id)?.state || {}, act = b.dataset.m;
  if (act === 'power') command(id, 'power', st.power === 'on' ? 0 : 1);
  else if (act === 'z2power') command(id, 'z2power', st.zone2?.power === 'on' ? 0 : 1);
  else if (act === 'mute') command(id, 'mute', st.mute ? 0 : 1);
  else { if (act === 'pair') toast('מחכה לאישור על מסך הטלוויזיה…', true); command(id, act); }
});
$('media').addEventListener('change', e => {
  const s = e.target.closest('select[data-m="input"]'), card = e.target.closest('[data-media]');
  if (s && card) { s.blur(); command(card.dataset.media, 'input', Number(s.value)); }
});
document.querySelector('main').addEventListener('pointerdown', e => { if (e.target.matches('input[type=range]')) interacting = true; });
document.addEventListener('pointerup', () => { if (interacting) { interacting = false; setTimeout(render, 300); } });
document.querySelector('main').addEventListener('change', e => {
  if (!e.target.matches('input[type=range]')) return;
  const id = e.target.closest('.key[data-id]')?.dataset.id;
  if (!id) return;
  interacting = false;
  command(id, 'level', Number(e.target.value));
});

function renderMedia() {
  if (document.activeElement?.matches?.('#media select')) return;      // do not rebuild the card under an open list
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
    if (!ME.paired) return;
    $('sub').textContent = S.connected ? `מעודכן · ${new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}` : 'אין חיבור לשרת הבית · מנסה שוב…';
    $('live').classList.toggle('off', !S.connected);
    ({ home: renderHome, lights: renderLights, media: renderMedia, net: renderNet, log: renderLog, setup: renderSetup, auto: () => {} }[tab] || renderHome)();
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
  if (connect.es) connect.es.close();
  const es = connect.es = new EventSource('/api/events' + q());
  es.addEventListener('family', () => { loadMe(); if (tab === 'setup') loadFamily(); });
  es.addEventListener('snapshot', ev => { S.entities = new Map(JSON.parse(ev.data).map(e => [e.id, e])); S.connected = true; if (ME.admin) loadLogs(); render(); });
  es.addEventListener('entity', ev => { const e = JSON.parse(ev.data); S.entities.set(e.id, e); render(); });
  es.addEventListener('log', ev => { S.logs.unshift(JSON.parse(ev.data)); S.logs.length = Math.min(S.logs.length, 300); render(); });
  es.onopen = () => { S.connected = true; render(); };
  es.onerror = () => { S.connected = false; render(); };   // EventSource reconnects by itself
}

setInterval(render, 30000);   // refresh relative times
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- who am I, roles, preview ----------
async function loadMe() {
  try { Object.assign(ME, await (await fetch('/api/me' + q())).json()); } catch { /* offline: keep last */ }
  applyRole();
}
function applyRole() {
  $('pairing').hidden = ME.paired;
  document.querySelector('main').hidden = !ME.paired;
  $('tabs').hidden = !ME.paired;
  const sb = ME.shabbat;
  $('shabbar').hidden = !(sb && sb.active);
  if (sb && sb.active) $('shabbar').innerHTML = `${sb.title === 'שבת' ? 'שבת שלום' : 'חג שמח · ' + esc(sb.title)} · ${sb.locked ? 'השליטה מהאפליקציה סגורה' : 'הבית במצב שבת'} עד <bdi dir="ltr">${new Date(sb.end).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}</bdi>`;
  const hide = { media: !ME.media, auto: !ME.admin, net: !ME.admin, log: !ME.admin, setup: !ME.admin };
  document.querySelectorAll('#tabs button[data-tab]').forEach(b => { b.hidden = !!hide[b.dataset.tab]; });
  $('morebtn').hidden = hide.net && hide.log && hide.setup;
  if (hide[tab]) showTab('home');
  $('asbar').hidden = !AS;
  if (AS) $('asbar').innerHTML = `תצוגת הבית של ${esc(ME.person?.name || '')} <button id="asback">חזרה לתצוגת הורה</button>`;
  render();
}
async function viewAs(id) {
  AS = id || '';
  if (AS) sessionStorage.setItem('klein_as', AS); else sessionStorage.removeItem('klein_as');
  S.entities = new Map();
  await loadMe();
  connect();
  showTab(AS ? 'home' : 'setup');
}
$('asbar').addEventListener('click', e => { if (e.target.id === 'asback') viewAs(''); });

$('pform').addEventListener('submit', async ev => {
  ev.preventDefault();
  $('pbtn').disabled = true;
  try {
    const r = await (await fetch('/api/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: $('pcode').value, label: /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : 'מכשיר' }) })).json();
    if (r.ok) { await loadMe(); connect(); } else $('pres').innerHTML = `<span class="bad-text">${esc(r.error || 'נכשל')}</span>`;
  } catch { $('pres').innerHTML = '<span class="bad-text">אין חיבור לשרת הבית</span>'; }
  $('pbtn').disabled = false;
});

// ---------- family: profiles, phones, permissions (parents only) ----------
let FAM = null, sel = '', formFor = null, pairInfo = null;
const openRooms = new Set();
const post = async (path, body) => {
  try {
    const r = await (await fetch('/api/family/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    if (!r.ok) toast(r.error || 'השמירה נכשלה');
    return r;
  } catch { toast('אין חיבור לשרת הבית'); return { ok: false }; }
};
const age = birth => { if (!birth) return null; const b = new Date(birth), n = new Date(); let a = n.getFullYear() - b.getFullYear(); if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) a--; return a; };
const sw = (on, attrs) => `<button type="button" class="sw${on ? ' on' : ''}" role="switch" aria-checked="${on}" ${attrs}><i></i></button>`;
const KIND = { light: 'אור', blind: 'תריס', scene: 'רגע', boiler: 'דוד', fan: 'מאוורר', button: 'כפתור', switch: 'מתג' };

async function loadFamily() {
  if (!ME.admin || AS) return;
  try { FAM = await (await fetch('/api/family')).json(); } catch { return; }
  if (sel !== 'new' && !FAM.people.some(p => p.id === sel)) sel = FAM.people[0]?.id || 'new';
  renderFamily();
}
function renderFamily() {
  if (!FAM) return;
  $('fam-people').innerHTML = FAM.people.map(p => `<button class="person${p.id === sel ? ' on' : ''}" data-p="${esc(p.id)}"><i style="background:${esc(p.color)}">${esc(p.initial)}</i>${esc(p.name)}<small>${p.role === 'admin' ? 'הורה' : age(p.birth) ?? ''}</small></button>`).join('')
    + `<button class="person add${sel === 'new' ? ' on' : ''}" data-p="new"><i>+</i>הוספה</button>`;
  const p = FAM.people.find(x => x.id === sel);
  if (formFor !== sel) { formFor = sel; pairInfo = null; renderProfile(p); }
  renderPhones(p);
  renderPerms(p);
}
function renderProfile(p) {
  const v = p || { name: '', birth: '', role: 'child', initial: '', color: FAM.colors[FAM.people.length % FAM.colors.length] };
  $('fam-profile').innerHTML = `<div class="card setup profile">
    <div class="h">${p ? 'הכרטיס של ' + esc(p.name) : 'בן משפחה חדש'}</div>
    <form id="fform" autocomplete="off">
      <label>שם<input id="fname" value="${esc(v.name)}" maxlength="30" required dir="auto"></label>
      <div class="two">
        <label>תאריך לידה<input id="fbirth" type="date" value="${esc(v.birth)}"></label>
        <label>אות בסמל האישי<input id="finitial" value="${esc(v.initial)}" maxlength="1" dir="auto"></label>
      </div>
      <label>תפקיד<select id="frole"><option value="admin"${v.role === 'admin' ? ' selected' : ''}>הורה · ניהול מלא</option><option value="child"${v.role !== 'admin' ? ' selected' : ''}>ילד/ה · לפי הרשאות</option></select></label>
      <div class="lab">צבע אישי<div class="swatches" id="fcolor" data-c="${esc(v.color)}">${FAM.colors.map(c => `<button type="button" data-c="${c}" class="${c === v.color ? 'on' : ''}" style="background:${c}" aria-label="צבע"></button>`).join('')}</div></div>
      <button type="submit">שמירה</button>
    </form>
    <div id="fam-phones"></div>
    ${p ? `<div class="rowbtns">${p.role !== 'admin' ? '<button type="button" class="ghost" id="fview">תצוגת הבית של ' + esc(p.name) + '</button>' : ''}<button type="button" class="ghost danger" id="fdel">הסרה מהמשפחה</button></div>` : ''}
  </div>`;
}
function renderPhones(p) {
  const el = $('fam-phones');
  if (!el) return;
  if (!p) { el.innerHTML = ''; return; }
  const list = p.devices.length
    ? p.devices.map(d => `<div class="prow"><span>${esc(d.label)}<small>צורף ${time(d.created)} · נראה ${ago(d.lastSeen)}</small></span><button type="button" class="ghost" data-unpair="${esc(d.id)}">ניתוק</button></div>`).join('')
    : '<div class="meta">עוד לא צורף נייד.</div>';
  const pair = pairInfo && pairInfo.person === p.id && pairInfo.expires > Date.now()
    ? `<div class="code"><bdi dir="ltr">${pairInfo.code.slice(0, 3)} ${pairInfo.code.slice(3)}</bdi><small>קוד חד-פעמי, בתוקף 10 דקות. פותחים את KLEIN בנייד של ${esc(p.name)} ומקלידים אותו.</small></div>`
    : ME.lan ? '<button type="button" class="ghost" id="fpair">צירוף נייד</button>'
    : '<div class="meta small">צירוף ניידים ייפתח כשנפתח את האפליקציה לרשת הבית (השלב הבא).</div>';
  el.innerHTML = `<div class="lab">ניידים</div>${list}${pair}${ME.local ? phoneGuide(p) : ''}`;
}
// Joining an iPhone to the house tunnel (for use away from home). Shown only on the hub PC.
let phoneQr = null;
function phoneGuide(p) {
  if (!phoneQr || phoneQr.person !== p.id) return '<button type="button" class="ghost" id="fphone">חיבור אייפון חדש לבית</button>';
  const n = phoneQr.rows.length, q = 4;
  let d = '';
  phoneQr.rows.forEach((r, y) => { for (let x = 0; x < n; x++) if (r[x] === '1') d += `M${x + q} ${y + q}h1v1h-1z`; });
  return `<div class="phoneqr">
    <svg viewBox="0 0 ${n + q * 2} ${n + q * 2}" role="img" aria-label="קוד החיבור של ${esc(p.name)}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>
    <ol>
      <li>באייפון של ${esc(p.name)} מתקינים מה-App Store את האפליקציה <bdi dir="ltr">WireGuard</bdi> (חינמית).</li>
      <li>פותחים אותה, בוחרים <bdi dir="ltr">Add a tunnel</bdi> ואז <bdi dir="ltr">Create from QR code</bdi>, וסורקים את הקוד שכאן. בשם כותבים <bdi dir="ltr">KLEIN</bdi> ומאשרים את הוספת ה-VPN.</li>
      <li>לוחצים על המנהרה, <bdi dir="ltr">Edit</bdi>, ומדליקים <bdi dir="ltr">On-Demand</bdi> גם ל-<bdi dir="ltr">Cellular</bdi> וגם ל-<bdi dir="ltr">Wi-Fi</bdi>. מעכשיו החיבור לבית עולה לבד.</li>
      <li>פותחים בספארי את <bdi dir="ltr">${esc(phoneQr.hub)}</bdi>, לוחצים על כפתור השיתוף ובוחרים "הוסף למסך הבית".</li>
      <li>פותחים את KLEIN ממסך הבית של האייפון, לוחצים כאן על "צירוף נייד" ומקלידים באייפון את הקוד.</li>
    </ol>
    <div class="meta small">הקוד הזה אישי לנייד של ${esc(p.name)} ומוצג רק במחשב הבית. לא מצלמים אותו ולא שולחים אותו.</div>
    <button type="button" class="ghost" id="fphoneclose">סגירה</button>
  </div>`;
}
function renderPerms(p) {
  if (!p) { $('fam-perms').innerHTML = ''; return; }
  if (p.role === 'admin') { $('fam-perms').innerHTML = `<div class="card"><div class="h">הרשאות</div><div class="meta">${esc(p.name)} רואה ושולט בכל הבית, כולל המסך הזה.</div></div>`; return; }
  const allowed = new Set(p.allowed);
  const last = r => r.name === 'תרחישים';
  const rooms = [...FAM.rooms].sort((x, y) => last(x) - last(y) || x.name.localeCompare(y.name, 'he')).map(r => {
    const moments = last(r);
    const n = r.items.filter(i => allowed.has(i.id)).length;
    const open = openRooms.has(r.name);
    const items = open ? `<div class="pitems">${r.items.map(i => `<div class="prow"><span>${esc(i.name)}<small>${KIND[i.kind] || ''}</small></span>${sw(allowed.has(i.id), `data-item="${esc(i.id)}"`)}</div>`).join('')}</div>` : '';
    return `<div class="proom${n ? ' lit' : ''}"><div class="prow head" data-open="${esc(r.name)}"><span><b>${esc(moments ? 'רגעים' : r.name)}</b><small>${n} מתוך ${r.items.length}${open ? '' : ' · לפירוט'}</small></span>${moments ? '' : sw(p.rooms.includes(r.name), `data-room="${esc(r.name)}"`)}</div>${items}</div>`;
  }).join('');
  $('fam-perms').innerHTML = `<h2>ההרשאות של ${esc(p.name)}</h2>
    <div class="meta small" style="margin:0 4px 10px">מתג של חדר פותח את כל מה שבו. לחיצה על שם החדר פותחת פירוט, ושם אפשר להוסיף או להוריד פריט בודד. מה שסגור פשוט לא מופיע אצל ${esc(p.name)}. המפסקים בקיר עובדים תמיד.</div>
    <div class="proom"><div class="prow head"><span><b>מדיה</b><small>טלוויזיות ורסיברים</small></span>${sw(!!p.sections.media, 'data-section="media"')}</div></div>
    ${rooms || '<div class="empty">מפת הבית עוד לא נטענה.</div>'}`;
}

$('fam-people').addEventListener('click', e => { const b = e.target.closest('[data-p]'); if (b) { sel = b.dataset.p; renderFamily(); } });
$('fam-profile').addEventListener('click', async e => {
  const p = FAM?.people.find(x => x.id === sel);
  const c = e.target.closest('#fcolor button');
  if (c) { $('fcolor').dataset.c = c.dataset.c; $('fcolor').querySelectorAll('button').forEach(b => b.classList.toggle('on', b === c)); return; }
  if (e.target.id === 'fview' && p) return viewAs(p.id);
  if (e.target.id === 'fdel' && p && confirm(`להסיר את ${p.name} מהמשפחה? הניידים שלו/ה ינותקו.`)) { await post('remove', { person: p.id }); return; }
  if (e.target.id === 'fpair' && p) { const r = await post('pair', { person: p.id }); if (r.ok) { pairInfo = { person: p.id, code: r.code, expires: r.expires }; renderPhones(p); } return; }
  if (e.target.id === 'fphone' && p) {
    const r = await fetch('/api/remote/phone?person=' + encodeURIComponent(p.id)).then(x => x.json()).catch(() => ({ ok: false, error: 'אין תשובה מהשרת' }));
    if (r.ok) { phoneQr = { person: p.id, rows: r.rows, hub: r.hub }; renderPhones(p); } else toast(r.error);
    return;
  }
  if (e.target.id === 'fphoneclose' && p) { phoneQr = null; renderPhones(p); return; }
  const u = e.target.closest('[data-unpair]');
  if (u && p && confirm('לנתק את הנייד הזה?')) await post('unpair', { person: p.id, device: u.dataset.unpair });
});
$('fam-profile').addEventListener('submit', async e => {
  e.preventDefault();
  const r = await post('person', { id: sel === 'new' ? undefined : sel, name: $('fname').value, birth: $('fbirth').value, role: $('frole').value, initial: $('finitial').value, color: $('fcolor').dataset.c });
  if (r.ok) { sel = r.id; formFor = null; toast('נשמר', true); loadFamily(); }
});
$('fam-perms').addEventListener('click', e => {
  const s = e.target.closest('.sw');
  if (s) {
    const allow = s.getAttribute('aria-checked') !== 'true';
    const d = s.dataset;
    post('perm', { person: sel, allow, ...(d.room ? { room: d.room } : d.item ? { item: d.item } : { section: d.section }) });
    return;
  }
  const h = e.target.closest('[data-open]');
  if (h) { const r = h.dataset.open; openRooms.has(r) ? openRooms.delete(r) : openRooms.add(r); renderPerms(FAM.people.find(x => x.id === sel)); }
});

// ---------- equipment register (parents only) ----------
let ASSETS = [], assetOpen = '';
const CATS = ['רשת', 'בית חכם', 'מדיה', 'מחשוב', 'אחר'];
const apost = async (path, body) => {
  try {
    const r = await (await fetch('/api/inventory/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    if (!r.ok) toast(r.error || 'השמירה נכשלה');
    return r;
  } catch { toast('אין חיבור לשרת הבית'); return { ok: false }; }
};
async function loadAssets() {
  if (!ME.admin || AS) return;
  try { ASSETS = await (await fetch('/api/inventory')).json(); } catch { return; }
  renderAssets();
}
function assetForm(a) {
  const f = (id, label, val, extra = '') => `<label>${label}<input data-f="${id}" value="${esc(val)}" ${extra}></label>`;
  const live = S.entities.get(a.device || a.id) || null;
  return `<form class="card setup profile aform" data-asset="${esc(a.id)}" autocomplete="off">
    <div class="h">${a.id ? esc(a.name) : 'פריט חדש'}${live ? `<span class="pill ${live.online ? 'on' : ''}">${live.online ? 'עונה' : 'לא מגיב'}</span>` : ''}</div>
    ${f('name', 'שם', a.name, 'required dir="auto"')}
    <div class="two"><label>סוג<select data-f="category">${CATS.map(c => `<option${c === a.category ? ' selected' : ''}>${c}</option>`).join('')}</select></label>${f('location', 'מיקום בבית', a.location, 'dir="auto"')}</div>
    <div class="two">${f('vendor', 'יצרן / ספק', a.vendor, 'dir="auto"')}${f('model', 'דגם', a.model)}</div>
    <div class="two">${f('serial', 'מספר סידורי', a.serial)}${f('mac', 'כתובת MAC', a.mac)}</div>
    <div class="two">${f('ip', 'כתובת IP', a.ip)}${f('adminUrl', 'כתובת ממשק הניהול', a.adminUrl)}</div>
    ${a.device ? '<div class="meta small">המערכת עוקבת אחרי המכשיר הזה כל הזמן, לפי השם והכתובת שכתובים כאן.</div>' : `<div class="prow watch"><span>מעקב חי<small>המערכת בודקת כל הזמן שהמכשיר עונה, ומתריעה כשלא</small></span>${sw(!!a.watch, 'data-watch')}</div>`}
    <label>הערות<textarea data-f="notes" rows="3" dir="auto">${esc(a.notes)}</textarea></label>
    ${a.id ? (ME.local
      ? `<label>פרטי גישה (שם משתמש, סיסמה, מפתח Wi-Fi)<textarea data-access rows="3" dir="auto" placeholder="${a.hasAccess ? 'שמורים. לחיצה על הצגה תטען אותם' : 'נשמרים רק במחשב הזה, לא בריפו'}"></textarea></label>
         <div class="rowbtns flat">${a.hasAccess ? '<button type="button" class="ghost" data-act="show">הצגה</button>' : ''}<button type="button" class="ghost" data-act="saveaccess">שמירת פרטי גישה</button></div>`
      : `<div class="meta small">${a.hasAccess ? 'פרטי גישה שמורים · מוצגים רק במחשב הבית' : 'פרטי גישה מזינים רק במחשב הבית'}</div>`) : ''}
    <button type="submit">שמירה</button>
    <div class="rowbtns"><button type="button" class="ghost" data-act="close">סגירה</button>${a.id && !a.device ? '<button type="button" class="ghost danger" data-act="del">מחיקה</button>' : ''}</div>
  </form>`;
}
function renderAssets() {
  const blank = { id: '', name: '', category: 'אחר', location: '', vendor: '', model: '', serial: '', ip: '', mac: '', adminUrl: '', notes: '' };
  const groups = CATS.map(c => [c, ASSETS.filter(a => a.category === c).sort((x, y) => x.name.localeCompare(y.name, 'he'))]).filter(([, l]) => l.length);
  $('assets').innerHTML = groups.map(([c, l]) => `<div class="lab" style="margin:14px 4px 8px">${c}</div>` + l.map(a => {
    if (a.id === assetOpen) return assetForm(a);
    const live = S.entities.get(a.device || a.id) || null;
    const filled = ['location', 'vendor', 'model', 'serial', 'mac', 'adminUrl', 'notes'].filter(k => a[k]).length;
    return `<div class="proom"><div class="prow head" data-asset-open="${esc(a.id)}"><span><b>${esc(a.name)}</b><small>${[a.model, a.location, a.ip && `<bdi dir="ltr">${esc(a.ip)}</bdi>`].filter(Boolean).map(x => x.startsWith('<bdi') ? x : esc(x)).join(' · ') || 'עוד לא מולאו פרטים'}</small></span>${live ? `<span class="dot ${live.online ? '' : 'bad'}"></span>` : filled < 2 ? '<span class="pill">חסר מידע</span>' : ''}</div></div>`;
  }).join('')).join('') + (assetOpen === 'new' ? assetForm(blank) : '<button type="button" class="ghost" id="asset-add" style="margin-top:6px">הוספת פריט</button>');
}
$('assets').addEventListener('click', async e => {
  const o = e.target.closest('[data-asset-open]');
  if (o) { assetOpen = o.dataset.assetOpen; return renderAssets(); }
  if (e.target.id === 'asset-add') { assetOpen = 'new'; return renderAssets(); }
  const w = e.target.closest('[data-watch]');
  if (w) { const on = w.getAttribute('aria-checked') !== 'true'; w.setAttribute('aria-checked', on); w.classList.toggle('on', on); return; }
  const form = e.target.closest('form.aform');
  const act = e.target.dataset.act;
  if (!form || !act) return;
  const id = form.dataset.asset;
  if (act === 'close') { assetOpen = ''; renderAssets(); }
  if (act === 'del' && confirm('למחוק את הפריט מהרישום?')) { const r = await apost('remove', { id }); if (r.ok) { assetOpen = ''; loadAssets(); } }
  if (act === 'show') { try { const r = await (await fetch('/api/inventory/access?id=' + encodeURIComponent(id))).json(); if (r.ok) form.querySelector('[data-access]').value = r.text; else toast(r.error); } catch { toast('אין חיבור לשרת הבית'); } }
  if (act === 'saveaccess') { const r = await apost('access', { id, text: form.querySelector('[data-access]').value }); if (r.ok) { toast('פרטי הגישה נשמרו במחשב הזה', true); form.querySelector('[data-access]').value = ''; loadAssets(); } }
});
$('assets').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, body = { id: form.dataset.asset || undefined };
  form.querySelectorAll('[data-f]').forEach(i => { body[i.dataset.f] = i.value; });
  const w = form.querySelector('[data-watch]');
  if (w) body.watch = w.getAttribute('aria-checked') === 'true';
  const r = await apost('item', body);
  if (r.ok) { assetOpen = ''; toast(r.restart ? 'נשמר. המערכת מתעדכנת, כחצי דקה' : 'נשמר', true); loadAssets(); }
});

// ---------- the house timetable (parents only) ----------
let AUTO = null, autoOpen = '';
const DAYS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'];
const hm = t => new Date(t).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
const spost = async (path, body) => {
  try { const r = await (await fetch('/api/schedules/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(); if (!r.ok) toast(r.error || 'לא נשמר'); return r; }
  catch { toast('אין חיבור לשרת הבית'); return { ok: false }; }
};
async function loadAuto() {
  try { AUTO = await (await fetch('/api/schedules')).json(); renderAuto(); } catch { /* offline */ }
  try { SHAB = await (await fetch('/api/shabbat')).json(); renderShab(); } catch { /* offline */ }
}
// ---------- the Shabbat clock ----------
let SHAB = null, shabOpen = '', shabSettings = false;
const dayHm = t => `${new Date(t).toLocaleDateString('he-IL', { weekday: 'long' })} <bdi dir="ltr">${hm(t)}</bdi>`;
const hpost = async (path, body) => {
  try { const r = await (await fetch('/api/shabbat/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(); if (!r.ok) toast(r.error || 'לא נשמר'); return r; }
  catch { toast('אין חיבור לשרת הבית'); return { ok: false }; }
};
function stepWhen(st) {
  if (st.anchor === 'time') return `בשעה <bdi dir="ltr">${esc(st.time)}</bdi> בתוך השבת`;
  const what = st.anchor === 'start' ? 'הכניסה' : 'היציאה';
  return st.offset ? `${Math.abs(st.offset)} דקות ${st.offset < 0 ? 'לפני' : 'אחרי'} ${what}` : `עם ${what}`;
}
function stepForm(st) {
  const groups = {};
  for (const t of SHAB.targets) (groups[t.room] ??= []).push(t);
  const rooms = Object.keys(groups).sort((a, b) => (a === 'רגעים') - (b === 'רגעים') || a.localeCompare(b, 'he'));
  const target = SHAB.targets.find(t => t.id === st.entity) || SHAB.targets[0];
  const acts = SHAB.actions[target?.kind] || {}, anchor = st.anchor || 'start';
  const opt = (v, label, cur) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
  return `<form class="setup profile hform" data-step="${esc(st.id || '')}" autocomplete="off">
    <label>מה<select data-h="entity">${rooms.map(room => `<optgroup label="${esc(room)}">${groups[room].map(t => opt(esc(t.id), esc(t.name), target?.id)).join('')}</optgroup>`).join('')}</select></label>
    <label>פעולה<select data-h="action">${Object.entries(acts).map(([k, v]) => opt(k, v, st.action)).join('')}</select></label>
    <label>מתי<select data-h="anchor">${opt('start', 'ביחס לכניסת השבת', anchor)}${opt('end', 'ביחס לצאת השבת', anchor)}${opt('time', 'בשעה קבועה בתוך השבת', anchor)}</select></label>
    ${anchor === 'time' ? `<label>שעה<input data-h="time" type="time" value="${esc(st.time || '23:00')}" required></label>`
      : `<label>הפרש בדקות (מינוס = לפני, 0 = בדיוק)<input data-h="offset" type="number" inputmode="numeric" min="-180" max="180" value="${st.offset || 0}" dir="ltr"></label>`}
    <button type="submit">שמירה</button>
    <div class="rowbtns"><button type="button" class="ghost" data-hact="close">סגירה</button>${st.id ? '<button type="button" class="ghost danger" data-hact="del">מחיקה</button>' : ''}</div>
  </form>`;
}
function renderShab() {
  if (!SHAB || !SHAB.settings) { $('shab').innerHTML = ''; return; }
  if (document.activeElement?.closest?.('#shab form')) return;
  const s = SHAB.settings, w = SHAB.window, st = SHAB.status;
  const name = id => SHAB.targets.find(t => t.id === id)?.name || id;
  const act = x => SHAB.actions[SHAB.targets.find(t => t.id === x.entity)?.kind]?.[x.action] || x.action;
  const steps = s.steps.map(x => x.id === shabOpen ? stepForm(x)
    : `<div class="prow" data-step-open="${esc(x.id)}" style="cursor:pointer"><span>${esc(name(x.entity))} · ${esc(act(x))}<small>${stepWhen(x)}</small></span></div>`).join('');
  const plan = SHAB.plan.length ? `<div class="lab" style="margin-top:14px">מה יקרה ב${esc(w.title)} הקרובה</div>${SHAB.plan.map(p => `<div class="prow plan"><span>${esc(p.text)}</span><small>${dayHm(p.t)}</small></div>`).join('')}` : '';
  const settings = shabSettings ? `<form class="setup profile" id="hset" autocomplete="off">
      <label>כניסה: כמה דקות לפני השקיעה<input data-h="candleMin" type="number" inputmode="numeric" min="0" max="90" value="${s.candleMin}"></label>
      <label>יציאה לפי<select data-h="exitMode"><option value="degrees"${s.exitMode === 'degrees' ? ' selected' : ''}>צאת הכוכבים (השמש מתחת לאופק)</option><option value="minutes"${s.exitMode === 'minutes' ? ' selected' : ''}>מספר דקות קבוע אחרי השקיעה</option></select></label>
      ${s.exitMode === 'degrees' ? `<label>כמה מעלות מתחת לאופק<input data-h="exitDegrees" type="number" inputmode="decimal" step="0.1" min="3" max="20" value="${s.exitDegrees}" dir="ltr"></label>`
        : `<label>כמה דקות אחרי השקיעה<input data-h="exitMin" type="number" inputmode="numeric" min="10" max="120" value="${s.exitMin}"></label>`}
      <div class="prow watch"><span>נעילת האפליקציה בשבת ובחג<small>KLEIN לא שולחת פקודות עד צאת השבת</small></span>${sw(s.lock, 'data-hlock')}</div>
      <div class="meta small">הזמנים מחושבים במחשב הבית לפי השמש, לפי המנהג שתקבעו כאן. כדאי להשוות פעם אחת ללוח שאתם רגילים אליו.</div>
      <button type="submit">שמירת הזמנים</button>
    </form>` : '';
  $('shab').innerHTML = `<div class="card setup shab${s.enabled ? ' lit' : ''}">
    <div class="h">שעון שבת${sw(s.enabled, 'data-hon aria-label="שעון שבת פעיל"')}</div>
    ${w ? `<div class="meta">${esc(w.title)}: כניסה ${dayHm(w.start)} · יציאה ${dayHm(w.end)}</div>` : ''}
    ${st ? `<div class="meta"><b>${st.locked ? 'עכשיו: האפליקציה סגורה' : 'עכשיו: מצב שבת, האפליקציה פתוחה'}</b></div><div class="rowbtns flat"><button type="button" class="ghost" data-hact="override" data-on="${st.locked ? 1 : 0}">${st.locked ? 'פתיחת האפליקציה (לחירום)' : 'החזרת הנעילה'}</button></div>` : ''}
    <div class="meta small">בשבת ובחג רצה רק התוכנית שכאן. התזמונים הרגילים והכיבוי האוטומטי נחים${s.lock ? ', והאפליקציה סגורה' : ''}. המפסקים בקיר ממשיכים לעבוד כרגיל.</div>
    <div class="lab" style="margin-top:14px">תוכנית השבת</div>
    ${steps || '<div class="meta">עוד אין פעולות בתוכנית.</div>'}
    ${shabOpen === 'new' ? stepForm({}) : '<div class="rowbtns flat"><button type="button" class="ghost" data-hact="add">הוספת פעולה</button><button type="button" class="ghost" data-hact="settings">' + (shabSettings ? 'סגירת הזמנים' : 'זמני כניסה ויציאה') + '</button></div>'}
    ${settings}${plan}
  </div>`;
}
const readH = form => { const b = {}; form.querySelectorAll('[data-h]').forEach(i => { b[i.dataset.h] = i.value; }); return b; };
$('shab').addEventListener('click', async e => {
  const on = e.target.closest('[data-hon]');
  if (on) { await hpost('settings', { enabled: on.getAttribute('aria-checked') !== 'true' }); return loadAuto(); }
  const lock = e.target.closest('[data-hlock]');
  if (lock) { await hpost('settings', { lock: lock.getAttribute('aria-checked') !== 'true' }); document.activeElement?.blur(); return loadAuto(); }
  const o = e.target.closest('[data-step-open]');
  if (o) { shabOpen = o.dataset.stepOpen; return renderShab(); }
  const act = e.target.dataset.hact;
  if (!act) return;
  document.activeElement?.blur();
  if (act === 'add') { shabOpen = 'new'; renderShab(); }
  if (act === 'settings') { shabSettings = !shabSettings; renderShab(); }
  if (act === 'close') { shabOpen = ''; renderShab(); }
  if (act === 'del' && confirm('למחוק את הפעולה מתוכנית השבת?')) { const r = await hpost('step-remove', { id: e.target.closest('form').dataset.step }); if (r.ok) { shabOpen = ''; loadAuto(); } }
  if (act === 'override' && (e.target.dataset.on !== '1' || confirm('לפתוח את האפליקציה עד צאת השבת? מיועד למקרה חירום.'))) { await hpost('override', { on: e.target.dataset.on === '1' }); await loadMe(); loadAuto(); }
});
$('shab').addEventListener('change', e => {
  const form = e.target.closest('form');
  if (!form) return;
  if (e.target.matches('.hform [data-h="entity"], .hform [data-h="anchor"]')) {
    const b = readH(form); document.activeElement?.blur();
    const tmp = document.createElement('div'); tmp.innerHTML = stepForm({ id: form.dataset.step, ...b, offset: Number(b.offset) || 0 }); form.replaceWith(tmp.firstElementChild);
  }
  if (e.target.matches('#hset [data-h="exitMode"]')) { SHAB.settings.exitMode = e.target.value; document.activeElement?.blur(); renderShab(); }
});
$('shab').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, b = readH(form);
  const r = form.id === 'hset' ? await hpost('settings', b) : await hpost('step', { id: form.dataset.step || undefined, ...b });
  if (r.ok) { if (form.id === 'hset') shabSettings = false; else shabOpen = ''; document.activeElement?.blur(); toast('נשמר', true); loadAuto(); }
});
function ruleWhen(r) {
  const days = r.days.length ? 'בימים ' + r.days.map(d => DAYS[d]).join(' ') : 'כל יום';
  if (r.trigger === 'after-on') return `נכבה לבד ${r.minutes} דקות אחרי שנדלק`;
  if (r.trigger === 'time') return `${days} בשעה <bdi dir="ltr">${esc(r.time)}</bdi>`;
  const base = r.trigger === 'sunrise' ? 'הזריחה' : 'השקיעה';
  return `${days}, ${r.offset ? Math.abs(r.offset) + ' דקות ' + (r.offset < 0 ? 'לפני ' : 'אחרי ') : 'עם '}${base}`;
}
function autoForm(r) {
  const groups = {};
  for (const t of AUTO.targets) (groups[t.room] ??= []).push(t);
  const rooms = Object.keys(groups).sort((a, b) => (a === 'רגעים') - (b === 'רגעים') || a.localeCompare(b, 'he'));
  const target = AUTO.targets.find(t => t.id === r.entity) || AUTO.targets[0];
  const acts = AUTO.actions[target?.kind] || {};
  const trig = r.trigger || 'time';
  const opt = (v, label, cur) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
  return `<form class="card setup profile sform" data-rule="${esc(r.id || '')}" autocomplete="off">
    <div class="h">${r.id ? esc(r.name) : 'תזמון חדש'}</div>
    <label>מה<select data-s="entity">${rooms.map(room => `<optgroup label="${esc(room)}">${groups[room].map(t => opt(esc(t.id), esc(t.name), target?.id)).join('')}</optgroup>`).join('')}</select></label>
    <label>מתי<select data-s="trigger">${opt('time', 'בשעה קבועה', trig)}${opt('sunset', 'לפי השקיעה', trig)}${opt('sunrise', 'לפי הזריחה', trig)}${opt('after-on', 'כיבוי אוטומטי אחרי זמן', trig)}</select></label>
    ${trig === 'after-on' ? `<label>כמה דקות אחרי ההדלקה<input data-s="minutes" type="number" inputmode="numeric" min="1" max="720" value="${r.minutes || 60}"></label>
      <div class="meta small">חל על כל הדלקה, גם מהמפסק בקיר.</div>` : `
    <label>פעולה<select data-s="action">${Object.entries(acts).map(([k, v]) => opt(k, v, r.action)).join('')}</select></label>
    ${trig === 'time' ? `<label>שעה<input data-s="time" type="time" value="${esc(r.time || '07:00')}" required></label>`
      : `<label>הפרש בדקות (מינוס = לפני, 0 = בדיוק)<input data-s="offset" type="number" inputmode="numeric" min="-180" max="180" value="${r.offset || 0}" dir="ltr"></label>
         <div class="meta small">היום: זריחה <bdi dir="ltr">${hm(AUTO.sun.sunrise)}</bdi> · שקיעה <bdi dir="ltr">${hm(AUTO.sun.sunset)}</bdi>. מתעדכן לבד כל יום.</div>`}
    <div class="lab">ימים<div class="days">${DAYS.map((d, i) => `<button type="button" data-day="${i}" class="${!r.days?.length || r.days.includes(i) ? 'on' : ''}">${d}</button>`).join('')}</div></div>`}
    <label>שם (לא חובה)<input data-s="name" value="${esc(r.id ? r.name : '')}" maxlength="60" dir="auto"></label>
    <button type="submit">שמירה</button>
    <div class="rowbtns"><button type="button" class="ghost" data-sact="close">סגירה</button>${r.id ? '<button type="button" class="ghost danger" data-sact="del">מחיקה</button>' : ''}</div>
  </form>`;
}
function renderAuto() {
  if (!AUTO) { $('auto').innerHTML = ''; return; }
  if (document.activeElement?.closest?.('.sform')) return;
  const rows = AUTO.rules.map(r => {
    if (r.id === autoOpen) return autoForm(r);
    const next = r.enabled && r.next ? ` · הבא: ${new Date(r.next).toLocaleDateString('he-IL', { weekday: 'short' })} <bdi dir="ltr">${hm(r.next)}</bdi>` : '';
    return `<div class="proom${r.enabled ? ' lit' : ''}"><div class="prow head" data-rule-open="${esc(r.id)}"><span><b>${esc(r.name)}</b><small>${ruleWhen(r)}${next}</small></span>${sw(r.enabled, `data-rule-sw="${esc(r.id)}" aria-label="פעיל"`)}</div></div>`;
  }).join('');
  $('auto').innerHTML = `<div class="meta small" style="margin:0 4px 12px">דברים שהבית עושה לבד: בשעה קבועה, לפי הזריחה והשקיעה, או כיבוי אוטומטי של מה שנשאר דולק. כל הפעלה נרשמת ביומן.</div>${rows || '<div class="empty">עוד אין תזמונים.</div>'}${autoOpen === 'new' ? autoForm({ days: [] }) : '<button type="button" class="ghost" id="auto-add" style="margin-top:8px">תזמון חדש</button>'}`;
}
function readRule(form) {
  const b = { id: form.dataset.rule || undefined, days: [...form.querySelectorAll('[data-day].on')].map(x => Number(x.dataset.day)) };
  form.querySelectorAll('[data-s]').forEach(i => { b[i.dataset.s] = i.value; });
  return b;
}
$('auto').addEventListener('click', async e => {
  const s = e.target.closest('[data-rule-sw]');
  if (s) { await spost('toggle', { id: s.dataset.ruleSw, enabled: s.getAttribute('aria-checked') !== 'true' }); return loadAuto(); }
  const o = e.target.closest('[data-rule-open]');
  if (o) { autoOpen = o.dataset.ruleOpen; return renderAuto(); }
  if (e.target.id === 'auto-add') { autoOpen = 'new'; return renderAuto(); }
  const d = e.target.closest('[data-day]');
  if (d) { d.classList.toggle('on'); return; }
  const form = e.target.closest('form.sform'), act = e.target.dataset.sact;
  if (!form || !act) return;
  if (act === 'close') { autoOpen = ''; document.activeElement?.blur(); renderAuto(); }
  if (act === 'del' && confirm('למחוק את התזמון?')) { const r = await spost('remove', { id: form.dataset.rule }); if (r.ok) { autoOpen = ''; document.activeElement?.blur(); loadAuto(); } }
});
$('auto').addEventListener('change', e => {
  // choosing another item or another "when" changes which fields the form needs
  if (!e.target.matches('[data-s="entity"], [data-s="trigger"]')) return;
  const form = e.target.closest('form.sform'), b = readRule(form);
  const i = AUTO.rules.findIndex(r => r.id === b.id);
  const draft = { ...(i >= 0 ? AUTO.rules[i] : {}), ...b, minutes: Number(b.minutes) || 60, offset: Number(b.offset) || 0 };
  document.activeElement?.blur();
  const tmp = document.createElement('div'); tmp.innerHTML = autoForm(draft); form.replaceWith(tmp.firstElementChild);
});
$('auto').addEventListener('submit', async e => {
  e.preventDefault();
  const r = await spost('save', readRule(e.target));
  if (r.ok) { autoOpen = ''; document.activeElement?.blur(); toast('נשמר', true); loadAuto(); }
});

async function start() {
  await loadMe();
  setInterval(loadMe, 60000);      // keeps the Shabbat notice and the person's rights up to date
  showTab(['home', 'lights', 'media', 'auto', 'net', 'log', 'setup'].includes(tab) ? tab : 'home');
  if (ME.paired) connect();
}
start();
