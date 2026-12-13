'use strict';
// Home app: live view of the hub over Server-Sent Events, and the family's control of the house.
const S = { entities: new Map(), logs: [], hosts: [], connected: false };
// Who is looking: the hub PC is a parent; a paired phone is one family member. AS = a parent previewing someone's view.
const ME = { paired: true, admin: true, local: true, lan: false, person: null, media: true, shopping: true };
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
const CRITICAL = new Set(['router', 'mesh1', 'mesh2', 'vitrea', 'internet']);
const POWER = { on: 'פועל', standby: 'כבוי (המתנה)' };

// ---------- navigation ----------
let tab = location.hash.slice(1) || 'home';
addEventListener('hashchange', () => { const t = location.hash.slice(1); if (t && t !== tab && document.getElementById('tab-' + t)) showTab(t); });
if (tab === 'lights') tab = 'spaces';
const PI = {
  home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  spaces: '<rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.5-4.5"/>',
  media: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8"/>',
  auto: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  light: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.6.6 1 1.5 1 2.5h6c0-1 .4-1.9 1-2.5A6 6 0 0 0 12 3z"/>',
  blind: '<path d="M3 4h18M6 4v16h12V4M6 9h12M6 14h12"/>',
  ac: '<path d="M12 3v18M4.5 7.5l15 9M19.5 7.5l-15 9"/>', button: '<path d="M12 3v18M4.5 7.5l15 9M19.5 7.5l-15 9"/>',
  boiler: '<path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z"/>',
  switch: '<path d="M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z"/>',
  fan: '<circle cx="12" cy="12" r="2"/><path d="M12 10c-1-4 1-7 3-7s2 4-1 7M14 12c4-1 7 1 7 3s-4 2-7-1M12 14c1 4-1 7-3 7s-2-4 1-7M10 12c-4 1-7-1-7-3s4-2 7 1"/>',
  bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0"/>', power: '<path d="M12 4v8M7 6.5a7 7 0 1 0 10 0"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  moon: '<path d="M20 14A8 8 0 0 1 10 4a8 8 0 1 0 10 10z"/>', door: '<path d="M13 4h6v16h-6M3 12h10M9 8l4 4-4 4"/>',
  film: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 4v16M16 4v16M4 9h4M4 15h4M16 9h4M16 15h4"/>',
  glass: '<path d="M7 3h10l-1 7a4 4 0 0 1-8 0zM12 14v6M8 21h8"/>',
  sofa: '<path d="M5 11V8a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3M3 12a2 2 0 0 1 4 0v3h10v-3a2 2 0 0 1 4 0v5H3zM6 17v2M18 17v2"/>',
  bed: '<path d="M3 18v-7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7M3 15h18M7 9V7h4v2M3 18v2M21 18v2"/>',
  cloud: '<path d="M7 18h10a4 4 0 0 0 .5-8 5.5 5.5 0 0 0-10.7 1.2A3.5 3.5 0 0 0 7 18z"/>',
  wifi: '<path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0"/><circle cx="12" cy="19" r="1"/>',
  star: '<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.5 9.7l5.9-.8z"/>',
  up: '<path d="M6 15l6-6 6 6"/>', down: '<path d="M6 9l6 6 6-6"/>', stop: '<rect x="7" y="7" width="10" height="10" rx="1.5"/>',
  net: '<path d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 19.5h.01"/>',
  log: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  setup: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20c0-3.5 3-6 7-6s7 2.5 7 6M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2.5.6 4 2.5 4 6"/>',
  pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
  admin: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5l1.5 2.6 3-.4-1 2.9 2.4 1.9-2.8 1.1.3 3-2.7-1.4-2.7 1.4.3-3-2.8-1.1 2.4-1.9-1-2.9 3 .4z"/>',
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M2.5 20c0-3.3 3-5.7 6.5-5.7s6.5 2.4 6.5 5.7M16.5 5a3.2 3.2 0 0 1 0 6.4M18.5 14.3c2.3.6 3.9 2.3 3.9 5.7"/>',
  system: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v2M15 2v2M9 20v2M15 20v2M2 9h2M2 15h2M20 9h2M20 15h2"/>',
  shield: '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>',
  save: '<path d="M5 3h11l3 3v15H5zM8 3v5h7V3M8 14h8v7H8z"/>',
  photos: '<rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="12" cy="12.5" r="3.5"/><path d="M8 5l1.5-2h5L16 5"/>',
  shop: '<path d="M3 4h2l2.4 11h11l2-8H6.2"/><circle cx="9.5" cy="19.5" r="1.5"/><circle cx="17" cy="19.5" r="1.5"/>',
};
const ic = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${PI[n] || PI.light}</svg>`;
const TITLES = { spaces: ['מרחבים', 'כל מה שיש בחדר במקום אחד: אור, תריסים, אקלים'], media: ['מדיה', ''], photos: ['תמונות המשפחה', 'כל התמונות שלנו, שמורות אצלנו בבית'], shop: ['קניות', 'רשימה משותפת, מחירים והזמנה הביתה'], admin: ['ניהול', 'בני הבית, המשתמשים והמערכת — במקום אחד'], auto: ['אוטומציות ושבת', 'מה הבית עושה לבד, לפי השעון והשמש'], net: ['מערכת ומכשירים', ''], log: ['יומן הבית', 'מי הפעיל מה ומתי'], setup: ['בני הבית והרשאות', ''], house: ['מבנה הבית', 'קומות, חדרים ומה שייך לכל חדר. מה שרשום כאן הוא מקור האמת'], moments: ['בניית רגעים', 'כפתור אחד שעושה כמה דברים יחד. מה שנשמר כאן מופיע אצל כולם'] };
$('tabs').innerHTML = [['home', 'הבית'], ['spaces', 'מרחבים'], null, ['media', 'מדיה'], ['shop', 'קניות'], ['admin', 'ניהול']]
  .map(n => n ? `<button type="button" data-tab="${n[0]}">${ic(n[0])}<span>${n[1]}</span></button>` : `<button type="button" class="askbtn" id="ask" aria-label="פקודה מהירה">${ic('search')}</button>`).join('');
const ADMIN_SUB = ['admin', 'setup', 'net', 'log', 'auto', 'house', 'moments'];
function showTab(t) {
  tab = t;
  // the "ניהול" rail item stays lit while inside any of its sub-screens
  document.querySelectorAll('#tabs button[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === t || (b.dataset.tab === 'admin' && ADMIN_SUB.includes(t))));
  window.scrollTo(0, 0);
  document.querySelectorAll('.tab').forEach(s => s.classList.toggle('on', s.id === `tab-${t}`));
  const ti = TITLES[t];
  $('crumb').hidden = !ti;
  // management sub-screens get a "back to the console" link so the admin area feels like one place
  const back = (t !== 'admin' && ADMIN_SUB.includes(t)) ? `<button type="button" class="crumb-back" data-go="admin">${ic('up')}<span>חזרה לניהול</span></button>` : '';
  if (ti) $('crumb').innerHTML = `${back}<h1>${ti[0]}</h1>${ti[1] ? `<p>${ti[1]}</p>` : ''}`;
  if (t === 'net') { loadHosts(); loadAssets(); }
  if (t === 'setup') loadFamily();
  if (t === 'auto') loadAuto();
  if (t === 'photos') loadPhotos(true);
  if (t === 'shop') loadShop();
  if (t === 'house') loadHouse();
  if (t === 'moments') { momEdit = null; loadMoments(); }
  if (t === 'admin') { if (!FAM) loadFamily(); renderAdmin(); }
  if (location.hash !== `#${t}`) history.replaceState(null, '', `#${t}`);
  render();
}
$('tabs').addEventListener('click', e => { const b = e.target.closest('button[data-tab]'); if (b) { closeSheet(); showTab(b.dataset.tab); } });


// ---------- alerts ----------
function alerts() {
  const out = [];
  for (const e of S.entities.values()) {
    if (!e.online && (CRITICAL.has(e.id))) out.push({ lvl: 'bad', title: `${e.name} לא מגיב`, text: `מאז ${time(e.changed)}` });
    const st = e.state || {};
    if (e.id === 'vitrea' && st.status === 'no-credentials') out.push({ lvl: 'warn', title: 'תאורה ותריסים עוד לא מחוברים', text: 'הבקר עונה, אבל ערוץ הניהול לא מחובר. בודקים שקובץ הסיסמה של הבקר קיים במחשב הבית (config).' });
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
  return `<div class="card ${e.online ? '' : 'off'}" data-ent="${esc(e.id)}"><div class="h"><span class="dot ${dot}"></span>${esc(e.name)}${pill ? `<span class="pill ${pill.on ? 'on' : ''}">${esc(pill.text)}</span>` : ''}</div>${noteHtml(e)}${body}</div>`;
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
  if (st.asking) rows.push('<div class="meta">מחכה לאישור על מסך הטלוויזיה. בוחרים שם "אפשר" בשלט.</div>');
  else if (c.has('repair') && on && st.remoteError) rows.push(`<div class="meta">השלט לא מגיב: ${esc(st.remoteError)}</div><div class="mrow">${b('repair', 'חיבור מחדש לטלוויזיה', 'data-wide')}</div>`);
  if (c.has('volume') && !on && 'volume' in st) rows.push(`<div class="meta small" style="margin-top:10px">כבוי · יידלק על ${esc(st.input || '–')} בעוצמה ${level(st.volume)}</div>`);
  if (c.has('volume') && on) rows.push(`<div class="mrow"><span class="ml">עוצמה</span>${b('voldown', '−', 'aria-label="להנמיך"')}${'volume' in st ? `<span class="mv">${level(st.volume)}</span>` : ''}${b('volup', '+', 'aria-label="להגביר"')}${c.has('mute') ? b('mute', st.mute ? 'מושתק' : 'השתקה', st.mute ? 'data-on' : '') : ''}</div>`);
  if (c.has('input') && on && (st.inputs || []).length) rows.push(`<div class="mrow"><span class="ml">מקור</span><select data-m="input" aria-label="מקור">${st.inputs.includes(st.input) ? '' : `<option selected disabled>${esc(st.input || '–')}</option>`}${st.inputs.map((n, i) => `<option value="${i}"${n === st.input ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></div>`);
  if (c.has('remote') && on) rows.push(`<div class="remote">${b('home', 'בית')}${b('up', '▲', 'aria-label="למעלה"')}${b('back', 'חזרה')}${b('right', '▶', 'aria-label="ימינה"')}${b('ok', 'אישור')}${b('left', '◀', 'aria-label="שמאלה"')}${b('source', 'מקור')}${b('down', '▼', 'aria-label="למטה"')}${b('chup', 'ערוץ +')}</div>`);
  if (c.has('zone2') && st.zone2) {
    const z = st.zone2, zon = z.power === 'on';
    rows.push(`<div class="mrow zone"><span class="ml">אזור 2</span>${zon ? b('z2voldown', '−', 'aria-label="להנמיך באזור 2"') + `<span class="mv">${level(z.volume)}</span>` + b('z2volup', '+', 'aria-label="להגביר באזור 2"') : '<span class="mv off">כבוי</span>'}${sw(zon, 'data-m="z2power"')}</div>`);
  }
  const head = `<div class="h"><span class="dot ${on ? '' : 'idle'}"></span>${esc(e.name)}${c.has('power') ? sw(on, 'data-m="power" aria-label="הדלקה וכיבוי"') : ''}</div>${noteHtml(e)}`;
  return `<div class="card mcard${busy}" data-media="${esc(e.id)}" data-ent="${esc(e.id)}">${head}${rows.join('')}</div>`;
}

function deviceCard(e) {
  const st = e.state || {};
  if (e.id === 'printer') return printerCard(e);
  if (e.kind === 'network') return card(e, `<div class="big">${st.count ?? '–'}</div><div class="meta">סריקה אחרונה ${st.lastScan ? ago(st.lastScan) : '–'}</div>`);
  if (e.id === 'vitrea') {
    const txt = { connected: `מחובר · ${st.rooms} חדרים · ${st.keys} מפסקים`, 'no-credentials': 'הבקר עונה · ממתין למשתמש ייעודי', 'login-failed': st.error, reconnecting: 'מתחבר מחדש…', error: st.error }[st.status] || st.status;
    return card(e, `<div class="meta">${esc(txt)}</div>`);
  }
  if (e.id === 'rti') return card(e, `<div class="meta">${e.online ? 'עונה' : 'מנותק בכוונה'} · <a href="${esc(st.diagnostics)}" target="_blank" style="color:var(--accent)">דף אבחון</a></div>`);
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

// ---------- the house by spaces: home, spaces, moments, quick command ----------
// appearance: dark (the original), light, or as the device is set; per device (app/theme.js)
const LOOKS = [['dark', 'כהה', 'moon'], ['light', 'בהיר', 'sun'], ['auto', 'לפי המכשיר', 'system']];
function lookPick() {
  const cur = window.kleinTheme ? kleinTheme.get() : 'auto';
  return `<div class="seg" role="radiogroup" aria-label="מראה">${LOOKS.map(([k, n, i]) => `<button type="button" role="radio" aria-checked="${k === cur}" class="${k === cur ? 'on' : ''}" data-look="${k}">${ic(i)}${n}</button>`).join('')}</div>`;
}
function greeting() { const h = new Date().getHours(); return h < 5 ? 'לילה טוב' : h < 12 ? 'בוקר טוב' : h < 17 ? 'צהריים טובים' : h < 21 ? 'ערב טוב' : 'לילה טוב'; }
// The layout (which switch belongs to which space, and the moments) comes from the hub, already cut to what this person may see.
let LAY = { spaces: [], moments: [] };
// The top of the home screen (dates, what is coming up, the weather, what was left running) is worked out on the hub.
let TODAY = null;
async function loadToday() { try { TODAY = await (await fetch('/api/today' + q())).json(); render(); } catch { /* offline: keep last */ } }
setInterval(() => { if (ME.paired) loadToday(); }, 10 * 60000);
const GDATE = new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'long', year: 'numeric' });
function todayBlock() {
  const t = TODAY; if (!t) return '';
  const w = t.weather;
  const top = ['יום ' + t.weekday, GDATE.format(new Date()), t.hebrew].map(x => '<span>' + esc(x) + '</span>').join('<i>·</i>');
  const sky = w ? `<div class="sky">${ic(w.icon === 'sun' ? 'sun' : 'cloud')}<b>${w.temp}°</b><span>${esc(w.text)} · ${w.today.min}°–${w.today.max}°${w.today.rain >= 30 ? ' · סיכוי לגשם ' + w.today.rain + '%' : ''}</span><small>מחר: ${esc(w.tomorrow.text)} ${w.tomorrow.min}°–${w.tomorrow.max}°${w.tomorrow.rain >= 30 ? ' · גשם ' + w.tomorrow.rain + '%' : ''}</small></div>` : '';
  const ICON = { shabbat: 'moon', holiday: 'star', minor: 'star', birthday: 'star' };
  // Shabbat / a festival: candle lighting and when it goes out (or, while it is on, only when it goes out)
  const holyTimes = u => u.now ? `יוצא ${hm(u.end)}` : u.days <= 6 ? `הדלקת נרות ${hm(u.at)} · יציאה ${hm(u.end)}` : '';
  const up = (t.upcoming || []).slice(0, 4).map(u => {
    const holy = u.kind === 'shabbat' || u.kind === 'holiday';
    const sub = [u.detail && u.kind !== 'birthday' ? u.detail : '', holy ? holyTimes(u) : ''].filter(Boolean).join(' · ');
    return `<li class="${u.kind}">${ic(ICON[u.kind] || 'star')}<span><b>${esc(u.kind === 'birthday' ? `יום הולדת ${u.detail} ל${u.title}` : u.title)}</b>${sub ? '<em>' + esc(sub) + '</em>' : ''}</span><small>${esc(u.now ? 'עכשיו' : u.days === 0 ? (holy ? 'הערב' : 'היום') : u.days === 1 ? 'מחר' : 'בעוד ' + u.days + ' ימים')}</small></li>`;
  }).join('');
  const alerts = [];
  if (t.net?.down) alerts.push(`<li>${ic('wifi')}<span><b>אין אינטרנט בבית</b> מאז ${hm(t.net.since)} · הבית עצמו ממשיך לעבוד</span></li>`);
  else if (t.net?.slow) alerts.push(`<li>${ic('wifi')}<span><b>האינטרנט איטי</b> כרגע</span></li>`);
  if (t.rain?.open?.length) alerts.push(`<li>${ic('blind')}<span><b>${t.rain.now ? 'יורד גשם' : 'צפוי גשם בשעות הקרובות'}</b> · ${t.rain.open.length === 1 ? esc(t.rain.open[0].name) + ' פתוח' : t.rain.open.length + ' תריסים פתוחים: ' + esc(t.rain.open.map(o => o.name).join(', '))}</span></li>`);
  for (const r of t.remind || []) alerts.push(`<li>${ic(r.kind === 'boiler' ? 'boiler' : 'power')}<span><b>${esc(r.name)}</b> פועל כבר ${r.hours} שעות</span></li>`);
  // Friday from noon: what the Shabbat clock will do, by the hour
  const plan = t.plan?.length ? `<details class="plan" ${S.planOpen ? 'open' : ''} ontoggle="S.planOpen=this.open"><summary>${ic('moon')}מה יקרה בשבת · ${t.plan.length} פעולות</summary><ul>${t.plan.map(p => `<li><small>${hm(p.t)}</small><span>${esc(p.text)}</span></li>`).join('')}</ul></details>` : '';
  return `<div class="today"><div class="dates">${top}</div>${sky}${alerts.length ? '<ul class="remind">' + alerts.join('') + '</ul>' : ''}${up ? '<h3>מה קרוב</h3><ul class="soon">' + up + '</ul>' : ''}${plan}</div>`;
}
async function loadSpaces() { try { LAY = await (await fetch('/api/spaces' + q())).json(); render(); } catch { /* offline: keep last */ } }
const live = it => S.entities.get(it.id);
const isOn = it => { const e = live(it); return !!e && e.online !== false && !!e.state?.on; };
const isOpen = it => it.kind === 'blind' && (live(it)?.state?.position ?? 0) > 0;
const GROUPS = {
  lights: { f: it => it.kind === 'light' && isOn(it), icon: 'light', label: 'אורות', title: 'אורות דולקים' },
  heat: { f: it => (it.kind === 'switch' || it.kind === 'fan') && isOn(it), icon: 'switch', label: 'חימום', title: 'חימום ומאווררים פועלים' },
  boil: { f: it => it.kind === 'boiler' && isOn(it), icon: 'boiler', label: 'דודים', title: 'דודים פועלים' },
  blinds: { f: isOpen, icon: 'blind', label: 'תריסים פתוחים', title: 'תריסים פתוחים' },
};
const inGroup = k => LAY.spaces.flatMap(s => s.items.filter(GROUPS[k].f).map(it => ({ it, s })));
const hasKind = f => LAY.spaces.some(s => s.items.some(f));
const vitreaOk = () => S.entities.get('vitrea')?.state?.status === 'connected';
// favourite spaces are personal: kept on this device; until chosen, the house's suggestion
function favNames() { try { const f = JSON.parse(localStorage.getItem('klein_fav') || 'null'); if (Array.isArray(f)) return f; } catch { /* ignore */ } const mine = ME.admin ? '' : LAY.spaces.find(s => s.name === ME.person?.name)?.floor;   // a child's own floor (where their room is) comes first
  const own = mine ? LAY.spaces.filter(s => s.floor === mine) : [];
  return [...own, ...LAY.spaces.filter(s => s.fav && !own.includes(s))].map(s => s.name); }
function toggleFav(name) { const f = favNames(); localStorage.setItem('klein_fav', JSON.stringify(f.includes(name) ? f.filter(n => n !== name) : [...f, name])); render(); }

function spaceTile(s) {
  const li = s.items.filter(it => it.kind === 'light'), on = li.filter(isOn).length;
  const other = s.items.filter(it => it.kind !== 'light' && it.kind !== 'blind' && isOn(it));
  const parts = [on ? `${on} אורות` : '', ...other.map(it => it.name.split(' ')[0])].filter(Boolean);
  const lit = on || other.length;
  const glow = li.length ? Math.min(1, on / li.length + (on ? .25 : 0)) : other.length ? .4 : 0;
  return `<div class="space ${lit ? 'lit' : ''}" style="--g:${glow}" data-space="${esc(s.name)}" role="button" tabindex="0"><span class="nm">${esc(s.name)}</span><span class="st">${esc(parts.join(' · ') || (vitreaOk() ? 'שקט' : 'לא מחובר'))}</span>${lit ? `<button type="button" class="pw" data-pw="${esc(s.name)}" aria-label="כיבוי הכול ב${esc(s.name)}">${ic('power')}</button>` : ''}</div>`;
}
function renderHome() {
  const p = ME.person, c = Object.fromEntries(Object.keys(GROUPS).map(k => [k, inGroup(k).length]));
  const media = [...S.entities.values()].filter(e => e.group === 'media' && e.online && e.state?.power === 'on').length;
  const line = !S.connected ? 'מתחבר לבית…' : !LAY.spaces.length ? '' : !vitreaOk() ? 'התאורה והתריסים לא מחוברים כרגע · המפסקים בקיר עובדים כרגיל'
    : [c.lights ? `${c.lights} אורות דולקים` : 'כל האורות כבויים', c.boil ? 'דוד פועל' : '', c.heat ? `${c.heat} חימום פועל` : ''].filter(Boolean).join(' · ');
  $('hello').innerHTML = `<h1>${greeting()}${p ? ', ' + esc(p.name) : ''}</h1><p>${esc(line)}</p>${todayBlock()}`;
  const chip = (k, icon, n, t) => `<button type="button" class="chip ${n ? 'lit' : ''}" data-chip="${k}">${ic(icon)}<b>${n}</b>${t}</button>`;
  $('chips').innerHTML = Object.entries(GROUPS).filter(([k]) => k === 'heat' ? c.heat > 0 : k !== 'boil' || hasKind(it => it.kind === 'boiler'))
    .filter(() => LAY.spaces.length).map(([k, g]) => chip(k, g.icon, c[k], g.label)).join('') + (ME.media ? chip('media', 'media', media, 'מדיה') : '') + (ME.shopping && SH.list ? chip('shop', 'shop', SH.list.filter(x => x.status === 'open').length, 'לקנות') : '');
  const ok = vitreaOk();
  const bl = boilers();
  $('boilers-h').hidden = !bl.length;
  $('boilers').innerHTML = bl.map(boilerCard).join('');
  $('moments-h').hidden = $('moments').hidden = !LAY.moments.length;
  $('moments').innerHTML = LAY.moments.map((m, i) => `<button type="button" class="moment ${ok ? '' : 'na'} ${S.pending.has('moment' + i) ? 'ran' : ''}" data-moment="${i}">${ic(m.icon)}<span>${esc(m.name)}</span></button>`).join('');
  const fav = favNames(), mine = LAY.spaces.filter(s => fav.includes(s.name));
  $('favs-h').hidden = !LAY.spaces.length;
  $('favs').innerHTML = (mine.length ? mine : LAY.spaces.slice(0, 4)).map(spaceTile).join('');
}
function renderSpaces() {
  $('allspaces').innerHTML = LAY.spaces.length
    ? [...new Set(LAY.spaces.map(s => s.floor))].map(f => `<div class="floor">${esc(f)}</div><div class="spaces">${LAY.spaces.filter(s => s.floor === f).map(spaceTile).join('')}</div>`).join('')
    : `<div class="empty">המרחבים יופיעו כאן ברגע שהשרת יכיר את מפת הבית מבקר ה-Vitrea.</div>`;
}
function renderChrome() {
  const n = bellList().length, p = ME.person;
  $('bell').innerHTML = ic('bell') + (n ? `<span class="n">${n}</span>` : '');
  $('meb').textContent = p ? p.initial : 'K';
  $('meb').style.background = p ? p.color : '';
  if (SHEET) renderSheet();
}
// ---------- notifications to this phone (anyone with a paired phone; which kinds each person gets is set in the family screen) ----------
// The hub decides what is worth a notification; the phone only turns it on or off. iPhone: only from the home-screen icon.
const PTOPIC = { internet: 'נפילת אינטרנט', down: 'מכשיר שלא עונה', rain: 'גשם', sched: 'תזמון שלא בוצע' };
let PUSH = '';   // '' unknown · on · off · denied · home (open from the icon first) · na (this browser cannot)
async function pushCheck() {
  if (!ME.person) { PUSH = ''; return; }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    PUSH = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone ? 'home' : 'na'; return;
  }
  if (Notification.permission === 'denied') { PUSH = 'denied'; return; }
  try { const reg = await navigator.serviceWorker.ready; PUSH = (await reg.pushManager.getSubscription()) ? 'on' : 'off'; } catch { PUSH = 'na'; }
}
function pushRow() {
  if (!ME.person || !PUSH) return '';
  const mine = (ME.push || []).map(t => PTOPIC[t]).filter(Boolean).join(', ') || 'עוד לא נבחרו התראות. הורה בוחר במסך המשפחה';
  const row = (b, s, btn) => `<div class="srow"><div class="rn"><b>${b}</b><span>${s}</span></div>${btn}</div>`;
  if (PUSH === 'on') return row('התראות לטלפון: פועל', esc(mine), `<button type="button" class="pbtn" data-push="test">בדיקה</button><button type="button" class="pbtn" data-push="off">כיבוי</button>`);
  if (PUSH === 'off') return row('התראות לטלפון: כבוי', 'הבית ישלח הודעה רק כשבאמת צריך', `<button type="button" class="pbtn solid" data-push="on">הפעלה</button>`);
  if (PUSH === 'denied') return row('התראות לטלפון: חסום', 'בהגדרות האייפון, תחת KLEIN, מאשרים התראות');
  if (PUSH === 'home') return row('התראות לטלפון', 'כדי להפעיל, פותחים את KLEIN מהאייקון במסך הבית');
  return '';
}
const b64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
const pushPost = async (op, body) => (await fetch('/api/push/' + op, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })).json();
async function pushAct(op) {
  try {
    if (op === 'on') {
      if (await Notification.requestPermission() !== 'granted') { PUSH = 'denied'; renderSheet(); return toast('ההתראות לא אושרו'); }
      const { key } = await (await fetch('/api/push/key')).json();
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(key) });
      const r = await pushPost('subscribe', sub.toJSON());
      if (!r.ok) { await sub.unsubscribe(); return toast(r.error || 'ההפעלה נכשלה'); }
      PUSH = 'on'; toast('ההתראות הופעלו', true);
    } else if (op === 'off') {
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (sub) { await pushPost('unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
      PUSH = 'off'; toast('ההתראות כובו', true);
    } else if (op === 'test') {
      const r = await pushPost('test');
      toast(r.ok ? 'נשלחה הודעת בדיקה' : (r.error || 'ההודעה לא יצאה'), r.ok);
    }
  } catch { toast('אין חיבור לשרת הבית'); }
  renderSheet();
}

function bellList() {
  if (ME.admin) return alerts();
  const v = S.entities.get('vitrea');
  return v && !v.online ? [{ lvl: 'bad', title: 'הבית לא עונה כרגע', text: 'המפסקים בקיר עובדים כרגיל.' }] : [];
}

// ---------- tiles ----------
// Hot water: one card per boiler on the home screen; a tap opens a dial that is turned with a finger to pick the time.
// Switching on always carries a time, so the boiler switches itself off.
const DIAL_MAX = 120, DIAL_STEP = 5, DIAL_START = 45;
const boilers = () => [...new Map(LAY.spaces.flatMap(s => s.items.filter(it => it.kind === 'boiler')).map(it => [it.id, it])).values()];
const mins = m => m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} שעות` : `${m} דק׳`;
const boilState = it => { const e = live(it), st = e?.state || {}, dead = !e || e.online === false || !vitreaOk(); return { e, dead, on: !dead && !!st.on, left: st.minutesLeft || 0 }; };
function boilerCard(it) {
  const { e, dead, on, left } = boilState(it);
  const txt = !e || !vitreaOk() ? 'לא מחובר כרגע' : dead ? 'אין קשר למתג' : on ? (left ? `פועל · נכבה בעוד ${mins(left)}` : 'פועל') : 'כבוי';
  const btn = dead ? '' : on ? `<button type="button" class="pbtn solid" data-boil="${esc(it.id)}|0">כיבוי</button>` : `<button type="button" class="pbtn" data-boilopen="${esc(it.id)}">הפעלה</button>`;
  return `<div class="boil ${on ? 'on' : ''} ${dead ? 'na' : ''} ${S.pending.has(it.id) ? 'pend' : ''}"><button type="button" class="bh" ${dead ? 'disabled' : `data-boilopen="${esc(it.id)}"`} aria-label="${esc(it.name)}: בחירת זמן">${ic('boiler')}<div><b>${esc(it.name)}</b>${noteHtml(it)}<span>${txt}</span></div></button><div class="bb">${btn}</div></div>`;
}
async function boil(id, min) {
  const e = S.entities.get(id);
  if (!e) return toast('התאורה והתריסים לא מחוברים כרגע');
  if (await (min ? command(id, 'on', min) : command(id, 'off'))) { toast(min ? `${e.name}: פועל ל-${mins(min)}` : `${e.name}: כובה`, true); if (SHEET?.type === 'timer') closeSheet(); }
}
// the dial: a full turn is DIAL_MAX minutes, clockwise from the top
let dial = null;
const dialGeo = min => { const f = Math.min(.9999, min / DIAL_MAX), a = f * 2 * Math.PI, r = 104, c = 130, x = (c + r * Math.sin(a)).toFixed(1), y = (c - r * Math.cos(a)).toFixed(1); return { x, y, d: `M${c} ${c - r}A${r} ${r} 0 ${f > .5 ? 1 : 0} 1 ${x} ${y}` }; };
const endAt = min => new Date(Date.now() + min * 60000).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
function dialHtml(min, on) {
  const g = dialGeo(min), ticks = Array.from({ length: 12 }, (_, i) => { const a = i / 12 * 2 * Math.PI, s = Math.sin(a), c = Math.cos(a); return `<line x1="${(130 + 84 * s).toFixed(1)}" y1="${(130 - 84 * c).toFixed(1)}" x2="${(130 + 90 * s).toFixed(1)}" y2="${(130 - 90 * c).toFixed(1)}"/>`; }).join('');
  return `<div class="dialw ${on ? 'on' : ''}"><svg viewBox="0 0 260 260" id="dial" role="slider" tabindex="0" aria-label="משך ההפעלה בדקות" aria-valuemin="${DIAL_STEP}" aria-valuemax="${DIAL_MAX}" aria-valuenow="${min}"><circle class="dt" cx="130" cy="130" r="104"/><g class="dm">${ticks}</g><path class="da" id="dial-a" d="${g.d}"/><circle class="dk" id="dial-k" cx="${g.x}" cy="${g.y}" r="15"/></svg><div class="dc"><b id="dial-n">${min}</b><span>דקות</span><em id="dial-e">נכבה ב-${endAt(min)}</em></div></div>`;
}
function setDial(min) {
  min = Math.max(DIAL_STEP, Math.min(DIAL_MAX, Math.round(min / DIAL_STEP) * DIAL_STEP));
  if (!SHEET || SHEET.type !== 'timer') return;
  SHEET.min = min; SHEET.touched = true;
  const g = dialGeo(min), k = $('dial-k');
  if (!k) return;
  $('dial-a').setAttribute('d', g.d); k.setAttribute('cx', g.x); k.setAttribute('cy', g.y);
  $('dial').setAttribute('aria-valuenow', min); $('dial-n').textContent = min; $('dial-e').textContent = 'נכבה ב-' + endAt(min);
  const go = $('dial-go'); if (go) go.hidden = false;
}
function dialMove(e) {
  const r = $('dial').getBoundingClientRect(), a = Math.atan2(e.clientX - (r.left + r.width / 2), r.top + r.height / 2 - e.clientY);
  let f = (a < 0 ? a + 2 * Math.PI : a) / (2 * Math.PI);
  const prev = SHEET.min / DIAL_MAX;                       // do not jump across the top: stop at the ends instead
  if (dial.moved && prev > .75 && f < .25) f = 1; else if (dial.moved && prev < .25 && f > .75) f = 0;
  dial.moved = true; setDial(f * DIAL_MAX);
}
document.addEventListener('pointerdown', e => { if (e.target.closest?.('#dial')) { dial = { moved: false }; dialMove(e); e.preventDefault(); } });
document.addEventListener('pointermove', e => { if (dial) dialMove(e); });
const endDial = () => { if (dial) { dial = null; dragged = true; setTimeout(() => { dragged = false; }, 60); } };
document.addEventListener('pointerup', endDial); document.addEventListener('pointercancel', endDial);
document.addEventListener('keydown', e => { if (e.target.id !== 'dial') return; const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); setDial(SHEET.min + d * DIAL_STEP); } });
function itemTile(it) {
  const e = live(it), st = e?.state || {}, pend = S.pending.has(it.id) ? ' pend' : '';
  const icon = it.kind === 'light' ? 'light' : it.kind === 'button' && (it.orig || it.name).includes('מזגן') ? 'ac' : it.kind;
  if (!e || e.online === false) return `<div class="tile na" ${e ? '' : `data-it="${esc(it.id)}"`}><span class="r1"><span class="tn">${esc(it.name)}</span>${ic(icon)}</span>${noteHtml(it)}<span class="ts">${!e ? 'לא מחובר' : 'אין קשר למתג'}</span></div>`;
  const dim = !!st.dimmable, lvl = st.on && st.level > 0 && st.level <= 100 ? st.level : 0;
  const gas = it.kind === 'button' && (it.orig || it.name).includes('קמין');   // this key only opens the gas valve; lighting is done with the fireplace's own remote
  const txt = gas ? (st.on ? 'ברז הגז פתוח' : 'ברז הגז סגור') : st.on ? (dim && lvl ? `${lvl}%` : it.kind === 'light' ? 'דולק' : st.minutesLeft ? `פועל · ${st.minutesLeft} דק׳` : 'פועל') : 'כבוי';
  return `<button type="button" class="tile ${st.on ? 'on' : ''} ${dim ? 'dim' : ''}${pend}" data-it="${esc(it.id)}">${dim ? `<span class="fill" style="width:${st.on ? lvl || 100 : 0}%"></span>` : ''}<span class="r1"><span class="tn">${esc(it.name)}</span>${ic(icon)}</span>${noteHtml(it)}<span class="ts">${txt}${dim ? ' · גרירה לעמעום' : ''}</span></button>`;
}
// The controller reports no position while a blind moves, so the bar runs at the blind's own speed (learned by the hub
// from full runs) from where it started, and settles on the real position when the movement ends.
function blindBar(st, pos) {
  if (st.moving && st.since && st.direction) {
    const mv = { since: st.since, from: typeof st.from === 'number' ? st.from : (pos ?? 50), to: st.direction === 'close' ? 0 : 100, sec: st.travelSec || 40 };
    return `<div class="pbar"><i class="mv" data-mv='${JSON.stringify(mv)}' style="width:${blindPct(mv)}%"></i></div>`;
  }
  return pos === null ? '' : `<div class="pbar"><i style="width:${pos}%"></i></div>`;
}
function blindPct(mv) {
  const gone = Math.max(0, (Date.now() - mv.since) / 1000) * 100 / mv.sec;
  return mv.to ? Math.min(100, mv.from + gone) : Math.max(0, mv.from - gone);
}
setInterval(() => { for (const i of document.querySelectorAll('.pbar i.mv')) i.style.width = blindPct(JSON.parse(i.dataset.mv)) + '%'; }, 1000);
function blindRow(it) {
  const e = live(it), st = e?.state || {}, pos = typeof st.position === 'number' ? st.position : null;
  const txt = !e ? 'לא מחובר' : e.online === false ? 'אין קשר למתג' : st.moving ? (st.direction === 'close' ? 'נסגר…' : st.direction === 'open' ? 'נפתח…' : 'בתנועה…') : pos === null ? '' : pos >= 100 ? 'פתוח' : pos <= 0 ? 'סגור' : `פתוח ${pos}%`;
  const b = (act, i, label) => `<button type="button" data-bl="${esc(it.id)}|${act}" aria-label="${label}" ${e ? '' : 'disabled'}>${ic(i)}</button>`;
  return `<div class="srow ${S.pending.has(it.id) ? 'pend' : ''}" data-ent="${esc(it.id)}"><div class="rn"><b>${esc(it.name)}</b>${noteHtml(it)}<span>${txt}</span>${blindBar(st, pos)}</div><div class="tri">${b('open', 'up', 'פתיחה')}${b('stop', 'stop', 'עצירה')}${b('close', 'down', 'סגירה')}</div></div>`;
}

// ---------- sheets ----------
let SHEET = null, drag = null;
function openSheet(type, id) { SHEET = { type, id }; const el = $('sheet'); el.innerHTML = ''; el.className = 'sheet on sh-' + type; renderSheet(); el.scrollTop = 0; $('veil').classList.add('on'); }
function closeSheet() { SHEET = null; $('sheet').classList.remove('on'); $('veil').classList.remove('on'); }
function renderSheet() {
  if (!SHEET || drag || dial) return;
  const el = $('sheet'), top = el.scrollTop, head = (h, p, btn = '') => `<div class="grab"></div><div class="shead"><div><h3>${h}</h3>${p ? `<p>${p}</p>` : ''}</div>${btn}</div>`;
  if (SHEET.type === 'space') {
    const s = LAY.spaces.find(x => x.name === SHEET.id);
    if (!s) return closeSheet();
    const li = s.items.filter(it => it.kind === 'light'), bl = s.items.filter(it => it.kind === 'blind'), cl = s.items.filter(it => it.kind !== 'light' && it.kind !== 'blind');
    const anyOn = s.items.some(isOn), fav = favNames().includes(s.name);
    el.innerHTML = head(esc(s.name), li.length ? `${li.filter(isOn).length} מתוך ${li.length} אורות דולקים` : '',
      `<div class="hbtns"><button type="button" class="star ${fav ? 'on' : ''}" data-fav="${esc(s.name)}" aria-label="${fav ? 'להסיר מהמרחבים שלי' : 'להוסיף למרחבים שלי'}">${ic('star')}</button>${anyOn ? `<button type="button" class="pbtn solid" data-alloff="${esc(s.name)}">כיבוי הכול</button>` : ''}</div>`)
      + (li.length ? `<div class="sec">תאורה</div><div class="tiles">${li.map(itemTile).join('')}</div>` : '')
      + (bl.length ? `<div class="sec">תריסים ווילונות</div>${bl.map(blindRow).join('')}` : '')
      + (cl.length ? `<div class="sec">אקלים ומים חמים</div><div class="tiles">${cl.map(itemTile).join('')}</div>` : '');
  } else if (SHEET.type === 'timer') {
    const it = boilers().find(x => x.id === SHEET.id);
    if (!it) return closeSheet();
    const { dead, on, left } = boilState(it);
    if (SHEET.min == null) SHEET.min = DIAL_START;
    const min = SHEET.touched || !on ? SHEET.min : Math.max(1, Math.min(DIAL_MAX, left));
    el.innerHTML = head(esc(it.name), dead ? 'לא מחובר כרגע' : on ? `פועל · נכבה בעוד ${mins(left)}` : 'כבוי')
      + dialHtml(min, on) + `<p class="dhint">מסובבים את העיגול עם האצבע כדי לבחור כמה זמן</p>`
      + `<div class="dbtns">${on ? `<button type="button" class="pbtn" data-boil="${esc(it.id)}|0">כיבוי</button>` : ''}<button type="button" class="pbtn solid" id="dial-go" data-boil="${esc(it.id)}|go" ${dead ? 'disabled' : ''} ${on && !SHEET.touched ? 'hidden' : ''}>${on ? 'עדכון הזמן' : 'הפעלה'}</button></div>`;
  } else if (SHEET.type === 'chip') {
    const g = GROUPS[SHEET.id], list = inGroup(SHEET.id);
    el.innerHTML = head(g.title, list.length ? `${list.length} בכל הבית` : 'אין כרגע', list.length ? `<button type="button" class="pbtn solid" data-chipoff="${SHEET.id}">${SHEET.id === 'blinds' ? 'סגירת הכול' : 'כיבוי הכול'}</button>` : '')
      + [...new Set(list.map(r => r.s.name))].map(n => `<div class="sec">${esc(n)}</div>${SHEET.id === 'blinds' ? list.filter(r => r.s.name === n).map(r => blindRow(r.it)).join('') : `<div class="tiles">${list.filter(r => r.s.name === n).map(r => itemTile(r.it)).join('')}</div>`}`).join('');
  } else if (SHEET.type === 'ask') {
    if (!$('q')) { el.innerHTML = `<div class="grab"></div><input class="ask-in" id="q" placeholder="מה לעשות? למשל: דוד, סלון, תריס" autocomplete="off" enterkeyhint="search"><div id="results"></div>`; $('q').addEventListener('input', renderSheet); setTimeout(() => $('q')?.focus(), 250); }
    const qv = $('q').value.trim();
    const hits = [
      ...LAY.moments.map((m, i) => ({ t: m.name, d: 'רגע', i: m.icon, a: `data-moment="${i}"`, e: 'הפעלה', top: 1 })),
      ...LAY.spaces.map(s => ({ t: s.name, d: s.floor, i: 'spaces', a: `data-space="${esc(s.name)}"`, e: 'פתיחה' })),
      ...LAY.spaces.flatMap(s => s.items.map(it => it.kind === 'blind'
        ? { t: it.name, d: s.name, i: 'blind', on: isOpen(it), a: `data-bl="${esc(it.id)}|${isOpen(it) ? 'close' : 'open'}"`, e: isOpen(it) ? 'סגירה' : 'פתיחה' }
        : { t: it.name, d: s.name, i: it.kind, on: isOn(it), a: `data-it="${esc(it.id)}"`, e: isOn(it) ? 'כיבוי' : 'הדלקה' })),
      ...(ME.media ? [...S.entities.values()].filter(e => e.group === 'media').map(e => ({ t: e.name, d: 'מדיה', i: 'media', on: e.state?.power === 'on', a: 'data-go="media"', e: 'פתיחה' })) : []),
      ...(ME.admin ? [['משפחה והרשאות', 'setup'], ['מבנה הבית', 'house'], ['בניית רגעים', 'moments'], ['רשת וציוד', 'net'], ['יומן הבית', 'log'], ['שעון שבת ותזמונים', 'auto']].map(r => ({ t: r[0], d: 'ניהול', i: r[1], a: `data-go="${r[1]}"`, e: 'פתיחה' })) : []),
    ].filter(h => !qv ? h.top : (h.t + ' ' + h.d).includes(qv)).slice(0, 14);
    $('results').innerHTML = hits.map(h => `<button type="button" class="res ${h.on ? 'on' : ''}" ${h.a}>${ic(h.i)}<div><b>${esc(h.t)}</b><span>${esc(h.d)}</span></div><em>${h.e}</em></button>`).join('') || `<p class="none">${qv ? 'לא נמצא' : 'מקלידים שם של חדר, אור, תריס או מכשיר'}</p>`;
    return;
  } else if (SHEET.type === 'alerts') {
    const al = bellList();
    el.innerHTML = head('דורש תשומת לב', al.length ? '' : 'הכול תקין, כל המערכות עונות') + al.map(a => `<div class="srow ${a.lvl}"><div class="rn"><b>${esc(a.title)}</b><span>${esc(a.text || '')}</span></div></div>`).join('') + pushRow();
  } else if (SHEET.type === 'me') {
    const p = ME.person;
    el.innerHTML = head(p ? esc(p.name) : 'מחשב הבית', ME.admin ? 'ניהול הבית' : '')
      + `<button type="button" class="srow go" data-go="photos">${ic('photos')}<div class="rn"><b>תמונות המשפחה</b><span>כל התמונות שלנו, שמורות אצלנו בבית</span></div></button>`
      + (ME.admin
        ? `<button type="button" class="srow go" data-go="admin">${ic('admin')}<div class="rn"><b>מרכז הניהול</b><span>בני הבית, המשתמשים, המערכת, אוטומציות ויומן</span></div></button>`
        : '<div class="sec">מראה</div>' + lookPick() + '<p class="none">כוכב בראש כל מרחב מוסיף אותו ל"מרחבים שלי" במסך הבית.</p>'
          + (ME.told ? `<p class="none told">מה ההורים רואים: מתי האפליקציה פתוחה ומה הופעל ממנה${ME.told.presence ? ', והאם הנייד מחובר לרשת של הבית' : ''}${ME.told.reports ? ', וגם סוללה ומיקום שהנייד הזה שולח' : ''}. שום דבר אחר בנייד לא נראה.</p>` : ''));
  }
  el.scrollTop = top;
}

// ---------- actions ----------
async function toggleItem(id) {
  const e = S.entities.get(id);
  if (!e) return toast('התאורה והתריסים לא מחוברים כרגע');
  const was = !!e.state?.on;
  const gas = e.kind === 'button' && (e.orig || e.name).includes('קמין');
  if (await command(id, was ? 'off' : 'on')) toast(`${e.name}: ${gas ? (was ? 'ברז הגז נסגר' : 'ברז הגז נפתח') : was ? 'כובה' : 'הודלק'}`, true, () => command(id, was ? 'on' : 'off'));
}
async function turnOff(list, done) {
  let n = 0;
  for (const it of list) if (await command(it.id, it.kind === 'blind' ? 'close' : 'off')) n++;
  if (n) toast(done, true);
}
async function runMoment(i) {
  const m = LAY.moments[i];
  if (!m) return;
  if (!vitreaOk()) return toast('התאורה והתריסים לא מחוברים כרגע');
  S.pending.add('moment' + i); render();
  let ok = true;
  // only what actually needs it: a light that is on, a blind that is open
  const need = st => { const e = S.entities.get(st.id), s = e?.state || {}; return st.action === 'run' || (e && e.online !== false && (st.action === 'off' ? !!s.on : st.action === 'close' ? (s.position ?? 100) > 0 : true)); };
  for (const st of m.steps.filter(need)) ok = await command(st.id, st.action) && ok;
  S.pending.delete('moment' + i); render();
  if (ok) toast(`"${m.name}" הופעל`, true);
}
let dragged = false;
document.addEventListener('click', e => {
  if (dragged) { dragged = false; return; }
  const t = s => e.target.closest(s);
  let b;
  if (t('#toast button')) { const u = toast.undo; toast.undo = null; $('toast').className = ''; if (u) u(); return; }
  if (t('#veil')) return closeSheet();
  if (t('#ask')) return openSheet('ask');
  if (t('#bell')) { pushCheck().then(() => { if (SHEET?.type === 'alerts') renderSheet(); }); return openSheet('alerts'); }
  if (b = t('[data-push]')) return pushAct(b.dataset.push);
  if (t('#meb')) return ME.admin ? showTab('admin') : openSheet('me');   // a parent goes straight to the console; a child sees what is shared
  if (b = t('[data-look]')) { kleinTheme.set(b.dataset.look); renderSheet(); return render(); }
  if (b = t('[data-go]')) { closeSheet(); return showTab(b.dataset.go); }
  if (b = t('[data-fav]')) { toggleFav(b.dataset.fav); return renderSheet(); }
  if (b = t('[data-pw]')) { const s = LAY.spaces.find(x => x.name === b.dataset.pw); return turnOff(s.items.filter(isOn), `${s.name}: הכול כובה`); }
  if (b = t('[data-alloff]')) { const s = LAY.spaces.find(x => x.name === b.dataset.alloff); return turnOff(s.items.filter(isOn), `${s.name}: הכול כובה`); }
  if (b = t('[data-chipoff]')) return turnOff(inGroup(b.dataset.chipoff).map(r => r.it), 'בוצע בכל הבית');
  if (b = t('[data-moment]')) { if (SHEET?.type === 'ask') closeSheet(); return runMoment(+b.dataset.moment); }
  if (b = t('[data-bl]')) { const [id, act] = b.dataset.bl.split('|'); return S.entities.get(id) ? command(id, act) : toast('התאורה והתריסים לא מחוברים כרגע'); }
  if (b = t('[data-boil]')) { const [id, min] = b.dataset.boil.split('|'); return boil(id, min === 'go' ? SHEET.min : +min); }
  if (b = t('[data-boilopen]')) return openSheet('timer', b.dataset.boilopen);
  if (b = t('[data-it]')) return toggleItem(b.dataset.it);
  if (b = t('[data-chip]')) return ['media', 'shop'].includes(b.dataset.chip) ? showTab(b.dataset.chip) : openSheet('chip', b.dataset.chip);
  if (b = t('[data-space]')) return openSheet('space', b.dataset.space);
});
// dimming: drag sideways on a dimmable light
document.addEventListener('pointerdown', e => { const el = e.target.closest('.tile.dim'); if (el) drag = { el, x0: e.clientX, moved: false, id: el.dataset.it }; });
document.addEventListener('pointermove', e => {
  if (!drag) return;
  if (!drag.moved && Math.abs(e.clientX - drag.x0) < 10) return;
  drag.moved = true; drag.el.classList.add('drag', 'on');
  const r = drag.el.getBoundingClientRect(), rtl = getComputedStyle(drag.el).direction === 'rtl';
  drag.lvl = Math.max(1, Math.min(100, Math.round((rtl ? r.right - e.clientX : e.clientX - r.left) / r.width * 100)));
  drag.el.querySelector('.fill').style.width = drag.lvl + '%'; drag.el.querySelector('.ts').textContent = drag.lvl + '%';
});
const endDrag = () => { const d = drag; drag = null; if (d?.moved) { dragged = true; setTimeout(() => { dragged = false; }, 60); command(d.id, 'level', d.lvl); } };   // a plain tap falls through to the click handler (re-rendering here would detach the tile and swallow the tap)
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', () => { drag = null; render(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeSheet();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && ME.paired) { e.preventDefault(); openSheet('ask'); }
  if (e.key === 'Enter' && e.target.matches?.('.space')) e.target.click();
  if (e.key === 'Enter' && e.target.id === 'q') $('results').querySelector('button')?.click();
});

// ---------- today in the house (top of the timetable screen) ----------
function renderDay() {
  if (!AUTO?.sun) return;
  const hm = t => new Date(t).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }), now = Date.now(), day = 86400000;
  const when = t => { const d = Math.floor((new Date(t).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / day); return d === 0 ? '' : d === 1 ? 'מחר' : new Date(t).toLocaleDateString('he-IL', { weekday: 'long' }); };
  const ev = [{ at: AUTO.sun.sunrise, n: 'זריחה' }, { at: AUTO.sun.sunset, n: 'שקיעה' }, ...AUTO.rules.filter(r => r.enabled && r.next).map(r => ({ at: r.next, n: r.name })), ...AUTO.rules.filter(r => r.enabled && r.nextEnd).map(r => ({ at: r.nextEnd, n: r.name, d: endWord(r) })), { at: now, n: 'עכשיו', now: true }];
  const w = SHAB?.window;
  if (w) ev.push({ at: w.start, n: `כניסת ${w.title}`, d: SHAB.settings.enabled ? '' : 'שעון השבת כבוי כרגע' }, { at: w.end, n: `צאת ${w.title}` });
  $('day').innerHTML = ev.sort((a, b) => a.at - b.at).map(x => `<div class="ev ${x.now ? 'now' : ''} ${x.at < now ? 'past' : ''}"><time>${hm(x.at)}</time><b>${esc(x.n)}</b><span>${esc([when(x.at), x.d].filter(Boolean).join(' · '))}</span></div>`).join('');
}

S.pending = new Set();
async function command(entity, action, value) {
  S.pending.add(entity); render();
  let ok = false;
  try {
    const r = await (await fetch('/api/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entity, action, value, as: AS || undefined }) })).json();
    ok = !!r.ok;
    if (!ok) toast(r.error || 'הפקודה נכשלה');
  } catch { toast('אין חיבור לשרת הבית'); }
  S.pending.delete(entity); render();
  return ok;
}

function toast(msg, good, undo) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  t.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">ביטול</button>' : ''}`;
  t.className = good ? 'show good' : 'show'; toast.undo = undo || null;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; toast.undo = null; }, undo ? 5000 : 3500);
}



$('media').addEventListener('click', e => {
  const b = e.target.closest('button[data-m]'), card = e.target.closest('[data-media]');
  if (!b || !card) return;
  const id = card.dataset.media, st = S.entities.get(id)?.state || {}, act = b.dataset.m;
  if (card.dataset.zone === 'zone2' && ['power', 'volup', 'voldown'].includes(act)) return act === 'power' ? command(id, 'z2power', st.zone2?.power === 'on' ? 0 : 1) : command(id, 'z2' + act);
  if (act === 'power') command(id, 'power', st.power === 'on' ? 0 : 1);
  else if (act === 'z2power') command(id, 'z2power', st.zone2?.power === 'on' ? 0 : 1);
  else if (act === 'mute') command(id, 'mute', st.mute ? 0 : 1);
  else { if (act === 'pair' || act === 'repair') toast('מחכה לאישור על מסך הטלוויזיה…', true); command(id, act); }
});
$('media').addEventListener('change', e => {
  const s = e.target.closest('select[data-m="input"]'), card = e.target.closest('[data-media]');
  if (s && card) { s.blur(); command(card.dataset.media, 'input', Number(s.value)); }
});

// One card per room: a receiver's audio zone is shown in the room it plays in (config/home.json "zones").
// Devices with no room yet (TV, Chromecast, a receiver whose room is unknown) stay below as device cards.
function zoneCard(room, e, k) {
  const st = e.state || {}, z2 = k === 'zone2', zs = z2 ? (st.zone2 || {}) : st;
  const sub = `<small class="msub">${esc(e.name)}${z2 ? ' · אזור 2' : ''}</small>`;
  if (!e.online) return `<div class="card mcard off" data-ent="${esc(e.id)}"><div class="h"><span class="dot bad"></span>${esc(room)}</div>${sub}<div class="meta">לא מגיב · ${esc(st.error || '')}</div></div>`;
  const on = zs.power === 'on', busy = S.pending.has(e.id) ? ' busy' : '';
  const b = (act, label, extra = '') => `<button type="button" class="mb" data-m="${act}" ${extra}>${label}</button>`;
  const level = v => v === undefined || v === null ? '–' : `<bdi dir="ltr">${typeof v === 'number' && v <= 0 ? v + 80 : esc(v)}</bdi>`;
  const rows = [];
  if (on) rows.push(`<div class="mrow"><span class="ml">עוצמה</span>${b('voldown', '−', 'aria-label="להנמיך"')}<span class="mv">${level(zs.volume)}</span>${b('volup', '+', 'aria-label="להגביר"')}${!z2 ? b('mute', st.mute ? 'מושתק' : 'השתקה', st.mute ? 'data-on' : '') : ''}</div>`);
  if (on && !z2 && (st.inputs || []).length) rows.push(`<div class="mrow"><span class="ml">מקור</span><select data-m="input" aria-label="מקור">${st.inputs.includes(st.input) ? '' : `<option selected disabled>${esc(st.input || '–')}</option>`}${st.inputs.map((n, i) => `<option value="${i}"${n === st.input ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></div>`);
  else if (on && zs.input) rows.push(`<div class="meta small">מקור: ${esc(zs.input)}</div>`);
  if (!on) rows.push('<div class="meta small">כבוי</div>');
  return `<div class="card mcard${busy}" data-media="${esc(e.id)}" data-zone="${k}" data-ent="${esc(e.id)}"><div class="h"><span class="dot ${on ? '' : 'idle'}"></span>${esc(room)}${sw(on, `data-m="power" aria-label="הדלקה וכיבוי ב${esc(room)}"`)}</div>${sub}${rows.join('')}</div>`;
}

function renderMedia() {
  if (document.activeElement?.matches?.('#media select')) return;      // do not rebuild the card under an open list
  const all = [...S.entities.values()].filter(e => e.group === 'media'), rooms = new Map(), rest = [];
  for (const e of all) {
    const z = Object.entries(e.zones || {}).filter(([, r]) => r);
    if (!z.length) { rest.push(e); continue; }
    for (const [k, r] of z) { if (!rooms.has(r)) rooms.set(r, []); rooms.get(r).push({ e, k }); }
  }
  const at = r => { const i = LAY.spaces.findIndex(s => s.name === r); return i < 0 ? 999 : i; };
  const cards = [...rooms].sort(([a], [b]) => at(a) - at(b) || a.localeCompare(b, 'he')).flatMap(([r, zs]) => zs.map(({ e, k }) => zoneCard(r, e, k)));
  $('media').innerHTML = (cards.length ? `<h3 class="msec">לפי חדרים</h3>${cards.join('')}` : '') +
    (rest.length ? `<h3 class="msec">עוד מכשירים</h3>${rest.sort((a, b) => a.name.localeCompare(b.name, 'he')).map(mediaCard).join('')}` : '');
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

// ---------- house structure (parents): floors -> spaces -> what is in each; names and places are set here ----------
const KIND = { light: 'אור', blind: 'תריס / וילון', boiler: 'דוד', fan: 'מאוורר', button: 'מתג', switch: 'מפסק' };
let HOUSE = null, houseOpen = '', houseAdd = '';
async function loadHouse() { try { HOUSE = await (await fetch('/api/house')).json(); } catch { return; } render(); }
async function housePost(op, body) {
  try {
    const r = await (await fetch('/api/house/' + op, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    if (!r.ok) { toast(r.error || 'השמירה נכשלה'); return false; }
  } catch { toast('אין חיבור לשרת הבית'); return false; }
  await loadHouse(); loadSpaces();
  return true;
}
function houseEditor(s, floors, names) {
  const loose = s.floor === 'עוד';   // a controller room nobody placed yet: its items can be moved out, nothing else
  const opt = (v, cur) => `<option${v === cur ? ' selected' : ''}>${esc(v)}</option>`;
  return `<div class="card setup profile hedit">
    <div class="h">${esc(s.name)}</div>
    ${loose ? '<div class="meta small">חדר מהבקר שעוד לא שויך. אפשר להעביר את הפריטים שלו למרחב אחר.</div>' : `<form data-hrename="${esc(s.name)}" autocomplete="off"><div class="two">
      <label>שם המרחב<input name="name" value="${esc(s.name)}" required maxlength="30" dir="auto"></label>
      <label>קומה<select data-hfloor="${esc(s.name)}">${floors.map(f => opt(f, s.floor)).join('')}</select></label></div>
      <button type="submit">שמירת השם</button></form>`}
    <div class="hitems">${s.items.map(it => `<div class="prow"><span>${esc(it.name)}<small>${KIND[it.kind] || ''}</small></span>
      <select data-hmove="${esc(it.orig || it.name)}" aria-label="העברת ${esc(it.name)} למרחב אחר"><option value="">נמצא כאן</option>${names.filter(n => n !== s.name).map(n => `<option value="${esc(n)}">העברה אל ${esc(n)}</option>`).join('')}</select></div>`).join('')
      || '<div class="meta small">אין כאן פריטים. כדי להוסיף, פותחים את המרחב שבו הפריט נמצא ומעבירים אותו לכאן.</div>'}</div>
    ${!loose && !s.items.length ? `<div class="rowbtns"><button type="button" class="ghost danger" data-hdel="${esc(s.name)}">מחיקת המרחב</button></div>` : ''}
  </div>`;
}
function renderHouse() {
  const el = $('house');
  if (!el || !HOUSE) return;
  if (el.contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName)) return;   // not while someone is typing or choosing
  const floors = [...new Set(HOUSE.spaces.map(s => s.floor))];
  const real = floors.filter(f => f !== 'עוד'), names = HOUSE.spaces.filter(s => s.floor !== 'עוד').map(s => s.name);
  el.innerHTML = floors.map(f => {
    const list = HOUSE.spaces.filter(s => s.floor === f), open = list.find(s => s.name === houseOpen);
    return `<section class="hfloor"><h2>${f === 'עוד' ? 'עוד לא שויך' : esc(f)}<span>${list.length} מרחבים</span></h2>
      <div class="hrooms">${list.map(s => `<button type="button" class="hroom${s.name === houseOpen ? ' on' : ''}${s.items.length ? '' : ' empty'}" data-hroom="${esc(s.name)}" aria-expanded="${s.name === houseOpen}"><b>${esc(s.name)}</b><span>${s.items.length ? s.items.length + ' פריטים' : 'ריק'}</span></button>`).join('')}
      ${f === 'עוד' ? '' : `<button type="button" class="hroom add" data-hadd="${esc(f)}">+ מרחב חדש</button>`}</div>
      ${houseAdd === f ? `<form class="card setup profile hedit" data-hnew="${esc(f)}" autocomplete="off"><label>שם המרחב החדש ב${esc(f)}<input name="name" required maxlength="30" dir="auto"></label><button type="submit">הוספה</button></form>` : ''}
      ${open ? houseEditor(open, real, names) : ''}</section>`;
  }).join('');
}
$('house').addEventListener('click', e => {
  const r = e.target.closest('[data-hroom]'), a = e.target.closest('[data-hadd]'), d = e.target.closest('[data-hdel]');
  if (r) { houseOpen = houseOpen === r.dataset.hroom ? '' : r.dataset.hroom; houseAdd = ''; render(); }
  else if (a) { houseAdd = houseAdd === a.dataset.hadd ? '' : a.dataset.hadd; houseOpen = ''; render(); }
  else if (d && confirm(`למחוק את "${d.dataset.hdel}"?`)) { houseOpen = ''; housePost('remove', { space: d.dataset.hdel }); }
});
$('house').addEventListener('change', async e => {
  const m = e.target.closest('[data-hmove]'), f = e.target.closest('[data-hfloor]');
  if (m && m.value) { const item = m.dataset.hmove, to = m.value; m.blur(); if (await housePost('move', { item, space: to })) toast(`${item} עבר אל ${to}`, true); }
  else if (f) { const space = f.dataset.hfloor, floor = f.value; f.blur(); await housePost('floor', { space, floor }); }
});
$('house').addEventListener('submit', async e => {
  e.preventDefault();
  const fm = e.target, name = fm.elements.name.value.trim();
  document.activeElement?.blur();
  if (fm.dataset.hnew) { houseAdd = ''; if (await housePost('add', { name, floor: fm.dataset.hnew })) { houseOpen = name; render(); } }
  else if (fm.dataset.hrename && name !== fm.dataset.hrename && await housePost('rename', { space: fm.dataset.hrename, name })) { houseOpen = name; render(); }
});

// ---------- family photos: our own library on the home drive (no third-party app) ----------
// ---- shopping: shared list for everyone; prices, order prep, receipts and budget for parents ----
let SH = { list: null, admin: false, cmp: null, cat: [], budget: null, chains: [], split: false, lastFetch: 0, fetching: false, order: null, view: 'list', err: '', busy: false, found: [] };
const shUrl = p => `/api/shopping${p}${q()}`;
const shMoney = n => n == null ? '—' : `₪${Number(n).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
async function shPost(path, body) {
  try {
    const r = await (await fetch(shUrl('/' + path), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })).json();
    if (!r.ok) toast(r.error || 'לא נשמר');
    return r;
  } catch { toast('אין חיבור לשרת הבית'); return { ok: false }; }
}
async function loadShop(quiet) {
  if (SH.busy) return;
  SH.busy = true;
  try {
    const r = await (await fetch(shUrl(''))).json();
    if (r.ok === false) SH.err = r.error || 'אין הרשאה';
    else {
      SH.err = ''; SH.list = r.list || []; SH.admin = !!r.admin;
      if (SH.admin) {
        Object.assign(SH, { budget: r.budget, chains: r.chains || [], recommend: r.recommend || '', split: !!r.split, lastFetch: r.lastFetch || 0, fetching: !!r.fetching });
        if (!quiet) {
          const [c, k] = await Promise.all([fetch(shUrl('/compare')).then(x => x.json()).catch(() => null), fetch(shUrl('/catalog')).then(x => x.json()).catch(() => null)]);
          SH.cmp = c && c.ok !== false ? c : null; SH.cat = k?.catalog || [];
        }
      }
    }
  } catch { SH.err = 'אין חיבור לשרת הבית'; }
  SH.busy = false;
  if (tab === 'shop') renderShop(); else if (tab === 'home') render();
}
function shItem(x) {
  const req = x.status === 'request', meta = [x.qty > 1 ? `${x.qty} יח׳` : '', x.note, x.whoName ? `ביקש/ה: ${x.whoName}` : ''].filter(Boolean).map(esc).join(' · ');
  let btns = '';
  if (SH.admin) btns = req
    ? `<button type="button" class="pbtn solid" data-shi="approve" data-id="${x.id}">לאשר</button><button type="button" class="pbtn" data-shi="reject" data-id="${x.id}">לא</button>`
    : `<button type="button" class="pbtn" data-shi="bought" data-id="${x.id}">נקנה</button><button type="button" class="pbtn ghost danger" data-shi="remove" data-id="${x.id}" aria-label="להסיר">✕</button>`;
  return `<div class="srow${req ? ' pend' : ''}"><div class="rn"><b dir="auto">${esc(x.name)}</b><span>${meta}${req ? `${meta ? ' · ' : ''}ממתין לאישור הורה` : ''}</span></div>${btns}</div>`;
}
function shCompare() {
  const c = SH.cmp;
  if (!c || !c.totals?.length) return `<div class="card"><div class="h">${ic('shop')}השוואת מחירים</div><div class="meta">${SH.lastFetch ? 'אין עדיין מוצרים ברשימה להשוואה.' : 'המחירים עוד לא הורדו. לוחצים על "רענון מחירים".'}</div></div>`;
  const rows = c.totals.map(t => `<div class="srow"><div class="rn"><b>${esc(t.name)}</b><span>${shMoney(t.sum)} מוצרים${t.fee != null ? ` · משלוח ${shMoney(t.fee)}` : ''}${t.missing ? ` · חסרים ${t.missing}` : ''}${t.belowMin ? ' · מתחת למינימום' : ''}</span></div><b>${shMoney(t.total)}</b><button type="button" class="pbtn" data-shprep="${esc(t.chain)}">הכנת הזמנה</button></div>`).join('');
  return `<div class="card"><div class="h">${ic('shop')}השוואת מחירים</div>${c.advice ? `<div class="meta">${esc(c.advice)}</div>` : ''}${rows}
    <div class="meta small">${c.lastFetch ? `מחירים מ־${new Date(c.lastFetch).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })}` : ''}</div></div>`;
}
function shOrder() {
  const o = SH.order;
  if (!o) return '';
  const lines = o.lines.map(l => `<div class="srow"><div class="rn"><b dir="auto">${esc(l.name)}${l.qty > 1 ? ` ×${l.qty}` : ''}</b><span dir="auto">${l.product ? esc(l.product) : 'לא נמצא מוצר תואם'}${l.price != null ? ` · ${shMoney(l.price)}` : ''}${l.sub ? ' · מוצר חלופי' : ''}</span></div>${l.link ? `<a class="pbtn" href="${esc(l.link)}" target="_blank" rel="noopener">לחפש באתר</a>` : ''}
    <label class="meta small"><input type="checkbox" data-shmiss="${l.id}"> לא הגיע</label></div>`).join('');
  return `<div class="card"><div class="h">${ic('shop')}הזמנה מוכנה: ${esc(o.name)}</div>
    <div class="meta">משוער: ${shMoney(o.estimate)}. מכניסים את המוצרים לסל באתר של הרשת, ומשלמים שם בעצמכם. כשהמשלוח מגיע, רושמים כאן את הסכום.</div>${lines}
    <form class="setup" data-shrecv><label>כמה שילמנו בפועל (₪)<input name="total" inputmode="decimal" dir="ltr" required></label><label>הערה<input name="note" dir="auto"></label>
    <div class="rowbtns"><button class="pbtn solid">ההזמנה הגיעה</button><button type="button" class="pbtn" data-shclose>סגירה</button></div></form></div>`;
}
function shBudget() {
  const b = SH.budget;
  if (!b) return '';
  const orders = (b.orders || []).slice(0, 6).map(o => `<div class="srow"><div class="rn"><b>${esc(o.chain)}</b><span>${new Date(o.ts).toLocaleDateString('he-IL')} · ${o.status === 'received' ? 'הגיע' : 'ממתין'}${o.note ? ' · ' + esc(o.note) : ''}</span></div><b>${shMoney(o.total ?? o.estimate)}</b></div>`).join('');
  return `<div class="card"><div class="h">${ic('shop')}תקציב</div><div class="meta">החודש: ${shMoney(b.month)}${b.target ? ` מתוך ${shMoney(b.target)}` : ''} · חודש שעבר: ${shMoney(b.last)}</div>${orders}</div>`;
}
// Opening a delivery account: the hub recommends, a parent opens it on the chain's own site
// (password, SMS code and card are typed only by the parent there), then marks it here.
function shAccounts() {
  const rec = SH.chains.find(c => c.id === SH.recommend);
  const rows = SH.chains.map(c => c.account
    ? `<div class="srow"><div class="rn"><b>${esc(c.name)}</b><span>יש לנו חשבון משלוחים</span></div><button type="button" class="pbtn ghost" data-shacct="${esc(c.id)}" data-on="0">אין לנו</button></div>`
    : `<div class="srow"><div class="rn"><b>${esc(c.name)}${c.id === SH.recommend ? ' · מומלץ' : ''}</b><span>אין חשבון</span></div>${c.site ? `<a class="pbtn" href="${esc(c.site)}" target="_blank" rel="noopener">לפתוח באתר</a>` : ''}<button type="button" class="pbtn solid" data-shacct="${esc(c.id)}" data-on="1">פתחתי חשבון</button></div>`).join('');
  return `<div class="card"><div class="h">${ic('shop')}חשבון משלוחים</div>
    ${rec ? `<div class="meta">מומלץ להתחיל ב${esc(rec.name)}. 1. לוחצים "לפתוח באתר". 2. נרשמים באתר של הרשת: סיסמה, קוד SMS וכרטיס אשראי מקלידים רק אתם, שם. 3. חוזרים לכאן ולוחצים "פתחתי חשבון".</div>` : ''}${rows}</div>`;
}
function shSettings() {
  const ch = SH.chains.map(c => `<div class="srow"><div class="rn"><b>${esc(c.name)}</b></div>
    <label class="meta small">משלוח<input name="delivery_${c.id}" value="${c.delivery ?? ''}" inputmode="decimal" dir="ltr" size="4"></label>
    <label class="meta small">מינימום<input name="min_${c.id}" value="${c.min ?? ''}" inputmode="decimal" dir="ltr" size="4"></label>
    <label class="meta small">חינם מעל<input name="free_${c.id}" value="${c.free ?? ''}" inputmode="decimal" dir="ltr" size="4"></label>
    <label class="meta small"><input type="checkbox" name="on_${c.id}"${c.enabled !== false ? ' checked' : ''}> פעיל</label></div>`).join('');
  return `<form class="card setup" data-shset><div class="h">${ic('shop')}רשתות ותקציב</div>
    <label>תקציב חודשי לקניות (₪)<input name="budget" value="${SH.budget?.target || ''}" inputmode="decimal" dir="ltr"></label>${ch}
    <div class="rowbtns"><button class="pbtn solid">שמירה</button><button type="button" class="pbtn" data-shfetch>${SH.fetching ? 'מוריד מחירים…' : 'רענון מחירים'}</button></div></form>`;
}
function shCatalog() {
  if (!SH.cat.length) return '<p class="none">הקטלוג מתמלא לבד מכל מה שנוסף לרשימה.</p>';
  return SH.cat.map(c => `<div class="srow"><div class="rn"><b dir="auto">${esc(c.name)}</b><span>${c.buys ? `נקנה ${c.buys} פעמים` : 'עוד לא נקנה'}${c.every ? ` · בערך כל ${c.every} ימים` : ''}${c.code ? '' : ' · אין התאמה למוצר'}</span></div>
    <span class="meta small">שבת</span>${sw(!!c.shabbat, `data-shcat="shabbat" data-id="${c.id}"`)}<span class="meta small">אוטומטי</span>${sw(!!c.auto, `data-shcat="auto" data-id="${c.id}"`)}</div>`).join('');
}
function renderShop() {
  const el = $('shop');
  if (!el) return;
  if (SH.err) { el.innerHTML = `<p class="none">${esc(SH.err)}</p>`; return; }
  if (!SH.list) { el.innerHTML = '<p class="none">טוען…</p>'; return; }
  const open = SH.list.filter(x => x.status === 'open'), reqs = SH.list.filter(x => x.status === 'request');
  const add = `<form class="card setup" data-shadd><div class="h">${ic('shop')}להוסיף לרשימה</div>
    <label>מה צריך?<input name="name" dir="auto" autocomplete="off" required placeholder="חלב, לחם, ביצים…"></label>
    <div class="rowbtns"><button class="pbtn solid">להוסיף</button><button type="button" class="pbtn" data-shout>נגמר בבית</button></div>
    ${SH.admin ? '' : '<div class="meta small">ההורים יאשרו את מה שהוספת.</div>'}</form>`;
  const list = `<div class="card"><div class="h">${ic('shop')}לקנות (${open.length})</div>${open.map(shItem).join('') || '<p class="none">הרשימה ריקה.</p>'}</div>`;
  const pend = reqs.length ? `<div class="card"><div class="h">${ic('shop')}בקשות (${reqs.length})</div>${reqs.map(shItem).join('')}</div>` : '';
  if (!SH.admin) { el.innerHTML = add + pend + list; return; }
  const tabs = [['list', 'רשימה'], ['order', 'השוואה והזמנה'], ['budget', 'תקציב'], ['cat', 'קטלוג'], ['set', 'הגדרות']]
    .map(([k, t]) => `<button type="button" class="chip${SH.view === k ? ' lit' : ''}" data-shview="${k}">${t}</button>`).join('');
  const body = { list: () => add + pend + list, order: () => (SH.recommend ? shAccounts() : '') + shOrder() + shCompare(), budget: shBudget, cat: shCatalog, set: () => shAccounts() + shSettings() }[SH.view] || (() => '');
  el.innerHTML = `<div class="chips">${tabs}</div>${body()}`;
}
(() => {
  const el = $('shop');
  if (!el) return;
  el.addEventListener('click', async e => {
    const t = s => e.target.closest(s);
    let b;
    if (b = t('[data-shview]')) { SH.view = b.dataset.shview; return renderShop(); }
    if (b = t('[data-shi]')) { const r = await shPost('item', { id: +b.dataset.id, action: b.dataset.shi }); if (r.ok) { if (b.dataset.shi === 'bought') toast('סומן כנקנה', true); loadShop(); } return; }
    if (b = t('[data-shout]')) {
      const name = el.querySelector('[data-shadd] input[name=name]')?.value.trim();
      if (!name) return toast('כותבים קודם מה נגמר');
      const r = await shPost('out', { name }); if (r.ok) { toast('נרשם שנגמר', true); loadShop(); } return;
    }
    if (b = t('[data-shprep]')) { const r = await shPost('prepare', { chain: b.dataset.shprep }); if (r.ok) { SH.order = r.order; renderShop(); el.scrollIntoView({ behavior: 'smooth' }); } return; }
    if (b = t('[data-shacct]')) { const on = b.dataset.on === '1', r = await shPost('settings', { chains: [{ id: b.dataset.shacct, account: on }] }); if (r.ok) { toast(on ? 'נרשם שיש חשבון. אפשר לכתוב למטה את דמי המשלוח והמינימום.' : 'עודכן', true); loadShop(); } return; }
    if (t('[data-shclose]')) { SH.order = null; return renderShop(); }
    if (t('[data-shfetch]')) { const r = await shPost('fetch'); if (r.ok) { SH.fetching = true; toast('מוריד מחירים מהרשתות. זה לוקח כמה דקות.', true); renderShop(); } return; }
    if (b = t('[data-shcat]')) {
      const c = SH.cat.find(x => x.id === +b.dataset.id); if (!c) return;
      const k = b.dataset.shcat, r = await shPost('catalog', { id: c.id, [k]: !c[k] });
      if (r.ok) { c[k] = !c[k]; renderShop(); } return;
    }
  });
  el.addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target, v = n => f.elements[n]?.value.trim() ?? '';
    if (f.matches('[data-shadd]')) {
      const r = await shPost('add', { name: v('name') });
      if (r.ok) { toast(r.already ? 'כבר ברשימה' : SH.admin ? 'נוסף' : 'נשלח להורים לאישור', true); f.reset(); loadShop(); }
    } else if (f.matches('[data-shrecv]')) {
      const missing = [...el.querySelectorAll('[data-shmiss]:checked')].map(x => +x.dataset.shmiss);
      const r = await shPost('receive', { order: SH.order?.id, total: parseFloat(v('total')), note: v('note'), missing });
      if (r.ok) { toast(r.diff ? `נרשם. הפרש מהמשוער: ${shMoney(r.diff)}` : 'נרשם', true); SH.order = null; SH.view = 'budget'; loadShop(); }
    } else if (f.matches('[data-shset]')) {
      const num = n => { const x = parseFloat(v(n)); return isNaN(x) ? null : x; };
      const chains = SH.chains.map(c => ({ id: c.id, delivery: num('delivery_' + c.id), min: num('min_' + c.id), free: num('free_' + c.id), enabled: !!f.elements['on_' + c.id]?.checked }));
      const r = await shPost('settings', { budget: num('budget'), split: SH.split, chains });
      if (r.ok) { toast('נשמר', true); loadShop(); }
    }
  });
})();

let PH = { items: [], more: false, album: '', st: null, otd: [], view: -1, key: '', busy: false };
// the old family archive (the TOSHIBA backup drive): parents only, read-only, by year
let AR = { st: null, years: [], year: 0, items: [], more: false, err: '' };
const arcAllowed = () => ME.admin || (ME.local && !ME.person);
async function loadArchive(reset) {
  PH.busy = true;
  try {
    if (reset || !AR.st) {
      const [st, y] = await Promise.all([fetch('/api/photos/archive/status').then(r => r.json()), fetch('/api/photos/archive/years').then(r => r.json())]);
      AR.st = st; AR.years = y.years || [];
      AR.err = st.ok === false ? (st.error || 'הארכיון לא זמין') : '';
      if (!AR.years.some(x => x.year === AR.year)) AR.year = AR.years[0]?.year || 0;
    }
    if (AR.year) {
      const before = !reset && AR.items.length ? AR.items[AR.items.length - 1].taken : '';
      const list = await (await fetch(`/api/photos/archive?year=${AR.year}&limit=90${before ? '&before=' + before : ''}`)).json();
      const got = list.items || [];
      AR.items = reset ? got : AR.items.concat(got); AR.more = got.length === 90;
    } else { AR.items = []; AR.more = false; }
  } catch { AR.err = 'אין חיבור לשרת הבית'; }
  PH.busy = false;
  renderPhotos();
}
async function loadPhotos(reset) {
  if (PH.album === 'archive') { if (!PH.busy) loadArchive(reset); return; }
  if (PH.busy) return;
  PH.busy = true;
  try {
    const before = !reset && PH.items.length ? PH.items[PH.items.length - 1].taken : '';
    const [st, list, otd] = await Promise.all([
      reset ? fetch('/api/photos/status').then(r => r.json()) : Promise.resolve(PH.st),
      fetch(`/api/photos?limit=60&album=${PH.album}${before ? '&before=' + encodeURIComponent(before) : ''}`).then(r => r.json()),
      reset ? fetch('/api/photos/onthisday').then(r => r.json()).catch(() => ({ items: [] })) : Promise.resolve({ items: PH.otd }),
    ]);
    PH.st = st;
    if (list.ok === false) { PH.err = list.error || 'לא ניתן לטעון תמונות'; }
    else { PH.err = ''; const got = list.items || []; PH.items = reset ? got : PH.items.concat(got); PH.more = got.length === 60; }
    PH.otd = otd.items || [];
  } catch { PH.err = 'אין חיבור לשרת הבית'; }
  PH.busy = false;
  renderPhotos();
}
const phBase = list => list === 'arc' ? '/api/photos/archive' : '/api/photos';
const phArr = list => list === 'otd' ? PH.otd : list === 'arc' ? AR.items : PH.items;
const phThumb = (p, list) => `${phBase(list)}/thumb/${p.id}`;
const phDay = ts => { const d = new Date(ts); return isNaN(d) ? '' : d.toLocaleDateString('he-IL', { day: 'numeric', month: 'long', year: 'numeric' }); };
function phTile(p, i, list) {
  const img = `<img loading="lazy" alt="" src="${phThumb(p, list)}" onerror="this.onerror=null;${p.kind === 'video' || list === 'arc' ? "this.remove()" : `this.src='/api/photos/file/${p.id}'`}">`;
  return `<button type="button" class="ph" data-ph="${i}" data-list="${list}">${p.kind === 'video' ? `<i class="phv">▶</i>` : ''}${img}</button>`;
}
function renderArchive() {
  const s = AR.st || {}, n = x => (x ?? 0).toLocaleString('he-IL');
  const p = s.progress, working = s.ready && !s.finished;
  let html = `<div class="card"><div class="h">${ic('photos')}הארכיון מהטושיבה</div><div class="meta">התמונות והסרטונים מהגיבוי הישן של המשפחה, לפי שנים. רק לצפייה: שום דבר בכונן לא נמחק ולא משתנה. פתוח להורים בלבד.</div>
    ${!s.ready ? `<div class="meta">הסידור עוד לא התחיל. הוא יתחיל לבד אחרי שבדיקת הכפילויות בכונן תסתיים, והתמונות יופיעו כאן בהדרגה.</div>`
      : `<div class="meta">${n(s.count)} תמונות וסרטונים מוכנים${working && p ? ` · מסדר עכשיו: ${n(p.done)} מתוך ${n(p.total)}` : ''}</div>`}</div>`;
  if (AR.err) html += `<p class="none">${esc(AR.err)}</p>`;
  if (AR.years.length) html += `<div class="chips">${AR.years.map(y => `<button type="button" class="chip${AR.year === y.year ? ' lit' : ''}" data-aryear="${y.year}">${y.year} · ${n(y.n)}</button>`).join('')}</div>`;
  let grid = '', lastM = '';
  AR.items.forEach((it, i) => {
    const d = new Date(it.taken), m = isNaN(d) ? '' : d.toLocaleDateString('he-IL', { month: 'long', year: 'numeric' });
    if (m !== lastM) { grid += (lastM ? '</div>' : '') + `<div class="phday">${m}</div><div class="phgrid">`; lastM = m; }
    grid += phTile(it, i, 'arc');
  });
  if (lastM) grid += '</div>';
  return html + grid + (AR.more ? `<div class="rowbtns"><button type="button" class="pbtn" data-phmore>עוד מהשנה הזאת</button></div>` : '');
}
function renderPhotos() {
  const el = $('photos');
  if (!el) return;
  const chipsList = [['', 'הכול'], ['mine', 'שלי'], ['family', 'משותף למשפחה']].concat(arcAllowed() ? [['archive', 'הארכיון מהטושיבה']] : []);
  const albums = `<div class="chips">${chipsList.map(a => `<button type="button" class="chip${PH.album === a[0] ? ' lit' : ''}" data-phalb="${a[0]}">${a[1]}</button>`).join('')}</div>`;
  if (PH.album === 'archive') { el.innerHTML = albums + renderArchive(); return; }
  const st = PH.st || {};
  const gb = b => (b / 1e9).toFixed(b > 1e10 ? 0 : 1);
  const head = !st.ready
    ? `<div class="card"><div class="h">${ic('photos')}הכונן של התמונות עוד לא מחובר</div><div class="meta">ברגע שהכונן יחובר לשרת הבית, התמונות יישמרו עליו.</div></div>`
    : `<div class="phhead"><div><b>${(st.count ?? 0).toLocaleString('he-IL')}</b> תמונות וסרטונים<span> · נשארו ${gb(st.free || 0)} ג"ב פנויים</span></div>
       <button type="button" class="pbtn solid" data-phup>העלאה מהמכשיר</button></div>`;
  const otd = PH.otd.length ? `<h2>היום, בשנים קודמות</h2><div class="phgrid">${PH.otd.slice(0, 12).map((p, i) => phTile(p, i, 'otd')).join('')}</div>` : '';
  let grid = '', lastDay = '';
  PH.items.forEach((p, i) => {
    const d = phDay(p.taken);
    if (d !== lastDay) { grid += (lastDay ? '</div>' : '') + `<div class="phday">${d}</div><div class="phgrid">`; lastDay = d; }
    grid += phTile(p, i, 'all');
  });
  if (lastDay) grid += '</div>';
  const empty = !PH.items.length && !PH.err ? `<p class="none">${PH.album === 'mine' ? 'עוד לא העלית תמונות.' : 'עוד אין כאן תמונות.'} אפשר להעלות מהכפתור למעלה, או לחבר את הקיצור באייפון שיגבה לבד.</p>` : '';
  const key = ME.person ? `<h2>גיבוי אוטומטי מהאייפון</h2><div class="card setup"><div class="meta">קיצור (Shortcut) באייפון שולח לבד כל תמונה חדשה לשרת הבית. לשם כך צריך מפתח אישי, פעם אחת.</div>
    ${PH.key ? `<div class="meta">המפתח שלך (מופיע רק עכשיו, להעתיק לקיצור):</div><div class="phkey" dir="ltr">${esc(PH.key)}</div>` : ''}
    <div class="rowbtns"><button type="button" class="pbtn" data-phkey>${st.hasKey ? 'מפתח חדש (הישן יפסיק לעבוד)' : 'יצירת מפתח לקיצור'}</button></div>
    ${st.mine?.last ? `<div class="meta small">גיבוי אחרון מהטלפון שלך: ${ago(st.mine.last)}</div>` : ''}</div>` : '';
  el.innerHTML = head + albums + (PH.err ? `<p class="none">${esc(PH.err)}</p>` : '') + otd + grid + empty
    + (PH.more ? `<div class="rowbtns"><button type="button" class="pbtn" data-phmore>עוד תמונות</button></div>` : '') + key;
}
function phOpen(list, i) {
  const arr = phArr(list), p = arr[i];
  if (!p) return;
  PH.view = { list, i };
  let v = $('phview');
  if (!v) { v = document.createElement('div'); v.id = 'phview'; document.body.appendChild(v); }
  const mine = list !== 'arc' && (ME.admin || (ME.person && p.person === ME.person.id));
  const src = `${phBase(list)}/file/${p.id}`;
  const web = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif'].includes(p.ext);
  const media = p.kind === 'video' ? `<video src="${src}" poster="${phThumb(p, list)}" controls playsinline autoplay></video>`
    : list === 'arc' && !web ? `<img src="${phThumb(p, list)}" alt="">` : `<img src="${src}" alt="">`;
  v.innerHTML = `<div class="phbar"><button type="button" class="pbtn" data-phclose>סגירה</button><span>${phDay(p.taken)}</span>
    ${mine ? `<button type="button" class="pbtn" data-phshare="${p.shared ? 0 : 1}">${p.shared ? 'להסתיר מהמשפחה' : 'לשתף עם המשפחה'}</button><button type="button" class="pbtn" data-phtrash>להעביר לסל</button>` : ''}</div>
    <div class="phmedia">${media}</div>
    <button type="button" class="phnav prev" data-phstep="-1" aria-label="הקודמת"${i > 0 ? '' : ' hidden'}>›</button>
    <button type="button" class="phnav next" data-phstep="1" aria-label="הבאה"${i < arr.length - 1 ? '' : ' hidden'}>‹</button>`;
  v.hidden = false;
}
function phClose() { const v = $('phview'); if (v) { v.hidden = true; v.innerHTML = ''; } PH.view = -1; }
async function phPost(path, body) {
  try {
    const r = await (await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    if (!r.ok) { toast(r.error || 'הפעולה לא הצליחה'); return null; }
    return r;
  } catch { toast('אין חיבור לשרת הבית'); return null; }
}
document.addEventListener('click', async e => {
  const t = e.target;
  if (!t.closest('#phview')) return;
  if (t.closest('[data-phclose]')) return phClose();
  const st = t.closest('[data-phstep]');
  if (st) return phOpen(PH.view.list, PH.view.i + +st.dataset.phstep);
  const arr = phArr(PH.view.list), p = arr[PH.view.i];
  const sh = t.closest('[data-phshare]');
  if (sh && p && await phPost('/api/photos/share', { id: p.id, shared: sh.dataset.phshare === '1' })) {
    p.shared = sh.dataset.phshare === '1'; toast(p.shared ? 'משותף עם המשפחה' : 'רק אצלך', true); phOpen(PH.view.list, PH.view.i);
  }
  if (t.closest('[data-phtrash]') && p && confirm('להעביר את התמונה לסל? היא לא תימחק מהכונן.') && await phPost('/api/photos/trash', { id: p.id })) {
    arr.splice(PH.view.i, 1); phClose(); renderPhotos(); toast('הועבר לסל', true);
  }
});
document.addEventListener('keydown', e => {
  if (PH.view === -1) return;
  if (e.key === 'Escape') phClose();
  else if (e.key === 'ArrowLeft') phOpen(PH.view.list, PH.view.i + 1);
  else if (e.key === 'ArrowRight') phOpen(PH.view.list, PH.view.i - 1);
});
$('photos').addEventListener('click', async e => {
  const t = e.target, tile = t.closest('[data-ph]'), alb = t.closest('[data-phalb]');
  if (tile) phOpen(tile.dataset.list, +tile.dataset.ph);
  else if (alb) { PH.album = alb.dataset.phalb; loadPhotos(true); }
  else if (t.closest('[data-aryear]')) { AR.year = +t.closest('[data-aryear]').dataset.aryear; AR.items = []; AR.more = false; renderPhotos(); loadArchive(false); }
  else if (t.closest('[data-phmore]')) loadPhotos(false);
  else if (t.closest('[data-phup]')) $('ph-in').click();
  else if (t.closest('[data-phkey]')) {
    if (PH.st?.hasKey && !confirm('ליצור מפתח חדש? הקיצור הישן יפסיק לגבות עד שיוכנס המפתח החדש.')) return;
    const r = await phPost('/api/photos/mykey', {});
    if (r) { PH.key = r.key; PH.st.hasKey = true; renderPhotos(); }
  }
});
// a small JPEG preview made here on the device, so the server needs no image tools
function phMakeThumb(file) {
  return new Promise(res => {
    const url = URL.createObjectURL(file), done = b => { URL.revokeObjectURL(url); res(b); };
    const draw = (src, w, h) => {
      const s = Math.min(1, 400 / Math.max(w, h)), c = document.createElement('canvas');
      c.width = Math.round(w * s); c.height = Math.round(h * s);
      try { c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); c.toBlob(done, 'image/jpeg', 0.8); } catch { done(null); }
    };
    if (file.type.startsWith('video/')) {
      const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
      v.onloadeddata = () => { v.currentTime = Math.min(1, (v.duration || 2) / 2); };
      v.onseeked = () => draw(v, v.videoWidth, v.videoHeight);
      v.onerror = () => done(null); setTimeout(() => done(null), 15000);
    } else {
      const i = new Image(); i.onload = () => draw(i, i.naturalWidth, i.naturalHeight); i.onerror = () => done(null); i.src = url;
    }
  });
}
$('ph-in').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  let ok = 0, dup = 0;
  for (const [n, f] of files.entries()) {
    toast(`מעלה ${n + 1} מתוך ${files.length}…`, true);
    try {
      const r = await (await fetch('/api/photos/upload' + (PH.album === 'family' ? '?shared=1' : ''), { method: 'POST', body: f, headers: {
        'content-type': f.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(f.name), 'x-taken': new Date(f.lastModified || Date.now()).toISOString() } })).json();
      if (!r.ok) { toast(r.error || 'ההעלאה נכשלה'); break; }
      if (r.dup) { dup++; continue; }
      ok++;
      const th = await phMakeThumb(f);
      if (th) await fetch(`/api/photos/thumb/${r.id}`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: th }).catch(() => {});
    } catch { toast('אין חיבור לשרת הבית'); break; }
  }
  if (ok || dup) toast(`${ok ? `נשמרו ${ok}` : ''}${ok && dup ? ', ' : ''}${dup ? `${dup} כבר היו שמורות` : ''}`, true);
  loadPhotos(true);
});

// ---------- moment builder (parents): a name, an icon, and what happens when it is pressed ----------
const MACT = { on: 'הדלקה', off: 'כיבוי', open: 'פתיחה', close: 'סגירה' };
const MICON = { moon: 'ירח', bed: 'מיטה', door: 'דלת', blind: 'תריס', ac: 'מזגן', light: 'נורה', sun: 'שמש', sofa: 'ספה', film: 'סרט', glass: 'כוס', star: 'כוכב', boiler: 'דוד', fan: 'מאוורר', bell: 'פעמון', power: 'הפעלה' };
let MOMS = null, momEdit = null;   // momEdit: the moment being built, kept here until it is saved
async function loadMoments() { try { MOMS = await (await fetch('/api/moments')).json(); } catch { return; } render(); }
// a step points at a group (g:), one item (i:) or an older rule kept as it was (r:)
const stepKey = s => s.group ? 'g:' + s.group : s.item ? 'i:' + s.item : 'r:';
const stepActs = (key, raw) => key.startsWith('g:') ? (MOMS.groups.find(g => g.name === key.slice(2))?.acts || ['off', 'on'])
  : key.startsWith('i:') ? (MOMS.items.find(i => i.name === key.slice(2))?.acts || ['off', 'on']) : (raw?.acts || ['off', 'on']);
function momRow(s, i) {
  const opt = (v, label, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
  const spaces = [...new Set(MOMS.items.map(it => it.space))];
  const target = `<select data-mtarget="${i}" aria-label="על מה הפעולה">
    ${s.key === '' ? '<option value="" selected>בוחרים…</option>' : ''}
    ${s.key.startsWith('r:') ? opt('r:', s.raw.label, s.key) : ''}
    <optgroup label="קבוצות">${MOMS.groups.map(g => opt('g:' + g.name, `${g.name} (${g.count})`, s.key)).join('')}</optgroup>
    ${spaces.map(sp => `<optgroup label="${esc(sp)}">${MOMS.items.filter(it => it.space === sp).map(it => opt('i:' + it.name, it.shown, s.key)).join('')}</optgroup>`).join('')}
  </select>`;
  const acts = s.key ? stepActs(s.key, s.raw) : [];
  const act = `<select data-mact="${i}" aria-label="מה לעשות"${s.key ? '' : ' disabled'}>${acts.map(a => opt(a, MACT[a], s.action)).join('')}</select>`;
  return `<div class="mstep"><span class="mnum">${i + 1}</span>${target}${act}<button type="button" class="ghost" data-mdrop="${i}" aria-label="הסרת הפעולה">✕</button></div>`;
}
function momEditor() {
  const m = momEdit;
  return `<form class="card setup profile hedit" data-mform autocomplete="off">
    <div class="h">${m.orig ? 'עריכת רגע' : 'רגע חדש'}</div>
    <div class="two"><label>שם הרגע<input name="name" value="${esc(m.name)}" required maxlength="30" dir="auto" placeholder="למשל: ערב סרט"></label>
      <label>סמל<span class="micon">${ic(m.icon)}<select data-micon>${Object.entries(MICON).map(([k, v]) => `<option value="${k}"${k === m.icon ? ' selected' : ''}>${v}</option>`).join('')}</select></span></label></div>
    <div class="meta small">מה קורה כשלוחצים, לפי הסדר:</div>
    <div class="msteps">${m.steps.map(momRow).join('') || '<div class="meta small">עוד אין פעולות. מוסיפים למטה.</div>'}</div>
    <button type="button" class="ghost" data-madd>+ הוספת פעולה</button>
    <div class="rowbtns"><button type="submit">שמירה</button><button type="button" class="ghost" data-mcancel>ביטול</button>
      ${m.orig ? `<button type="button" class="ghost danger" data-mdel>מחיקת הרגע</button>` : ''}</div>
    ${m.used?.length ? `<div class="meta small">הרגע הזה מופעל גם בתזמון: ${m.used.map(esc).join(', ')}</div>` : ''}
  </form>`;
}
function renderMoments() {
  const el = $('moments-ed');
  if (!el || !MOMS) return;
  if (el.contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName)) return;   // not while someone is typing or choosing
  el.innerHTML = `<section class="hfloor"><h2>הרגעים של הבית<span>${MOMS.moments.length} רגעים</span></h2>
    <div class="hrooms">${MOMS.moments.map(m => `<button type="button" class="hroom${momEdit?.orig === m.name ? ' on' : ''}" data-mopen="${esc(m.name)}"${m.fixed ? ' aria-disabled="true"' : ''}><b>${ic(m.icon || 'star')} ${esc(m.shown)}</b><span>${m.fixed ? 'מהבקר · לא לעריכה' : m.steps.length + ' פעולות'}</span></button>`).join('')}
      <button type="button" class="hroom add" data-mnew>+ רגע חדש</button></div>
    ${momEdit ? momEditor() : '<div class="meta small">בוחרים רגע כדי לשנות אותו, או יוצרים רגע חדש. שמירה כאן לא מפעילה שום דבר בבית.</div>'}</section>`;
}
const momRedraw = () => { document.activeElement?.blur(); renderMoments(); };
$('moments-ed').addEventListener('click', async e => {
  const o = e.target.closest('[data-mopen]');
  if (o) { const m = MOMS.moments.find(x => x.name === o.dataset.mopen); if (!m) return; if (m.fixed) return toast('הרגע הזה מגיע מבקר התאורה · את השם אפשר לשנות בעיפרון');
    momEdit = { orig: m.name, name: m.shown, icon: m.icon || 'star', used: m.used, steps: m.steps.map(s => ({ key: stepKey(s), action: s.action, raw: s.group || s.item ? null : s })) }; return momRedraw(); }
  if (e.target.closest('[data-mnew]')) { momEdit = { orig: '', name: '', icon: 'star', used: [], steps: [{ key: '', action: '' }] }; return momRedraw(); }
  if (!momEdit) return;
  const d = e.target.closest('[data-mdrop]');
  if (d) { momEdit.steps.splice(+d.dataset.mdrop, 1); return momRedraw(); }
  if (e.target.closest('[data-madd]')) { if (momEdit.steps.length >= 20) return toast('עד 20 פעולות ברגע'); momEdit.steps.push({ key: '', action: '' }); return momRedraw(); }
  if (e.target.closest('[data-mcancel]')) { momEdit = null; return momRedraw(); }
  if (e.target.closest('[data-mdel]') && confirm(`למחוק את הרגע "${momEdit.name}"?`)) {
    if (await momPost('remove', { orig: momEdit.orig })) { toast('הרגע נמחק', true); momEdit = null; loadMoments(); }
  }
});
$('moments-ed').addEventListener('input', e => { if (momEdit && e.target.name === 'name') momEdit.name = e.target.value; });
$('moments-ed').addEventListener('change', e => {
  if (!momEdit) return;
  const t = e.target.closest('[data-mtarget]'), a = e.target.closest('[data-mact]'), ic2 = e.target.closest('[data-micon]');
  if (t) { const s = momEdit.steps[+t.dataset.mtarget]; s.key = t.value; if (!s.key.startsWith('r:')) s.raw = null; const acts = stepActs(s.key, s.raw); if (!acts.includes(s.action)) s.action = acts[0]; momRedraw(); }
  else if (a) momEdit.steps[+a.dataset.mact].action = a.value;
  else if (ic2) { momEdit.icon = ic2.value; momRedraw(); }
});
async function momPost(op, body) {
  try {
    const r = await (await fetch('/api/moments/' + op, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    if (!r.ok) { toast(r.error || 'השמירה נכשלה'); return false; }
  } catch { toast('אין חיבור לשרת הבית'); return false; }
  loadSpaces();
  return true;
}
$('moments-ed').addEventListener('submit', async e => {
  e.preventDefault();
  if (!momEdit) return;
  document.activeElement?.blur();
  const steps = momEdit.steps.filter(s => s.key);
  if (!steps.length) return toast('צריך לבחור לפחות פעולה אחת');
  const out = steps.map(s => s.key.startsWith('g:') ? { group: s.key.slice(2), action: s.action } : s.key.startsWith('i:') ? { item: s.key.slice(2), action: s.action }
    : { kinds: s.raw.kinds, name: s.raw.name, floor: s.raw.floor, action: s.action });
  if (await momPost('save', { orig: momEdit.orig, name: momEdit.name.trim(), icon: momEdit.icon, steps: out })) { toast('הרגע נשמר · מופיע אצל כולם', true); momEdit = null; loadMoments(); }
});

// ---------- admin console: one place for household, users and the system (parents only) ----------
function renderAdmin() {
  const hub = $('admin-hub');
  if (!hub || !ME.admin) return;
  const v = S.entities.get('vitrea'), vst = v?.state || {};
  const net = S.entities.get('network'), nst = net?.state || {};
  const al = alerts();
  const people = FAM?.people?.length ?? null;
  const kids = FAM?.people?.filter(p => p.role !== 'admin').length ?? null;
  const vtxt = { connected: `מחובר · ${vst.rooms} חדרים · ${vst.keys} מפסקים`, 'no-credentials': 'ממתין למשתמש ייעודי', 'login-failed': 'כניסה נכשלה', reconnecting: 'מתחבר…', error: 'תקלה' }[vst.status] || (v ? 'לא מחובר' : '—');
  const stat = (icon, label, value, cls = '') => `<div class="astat ${cls}">${ic(icon)}<div><b>${esc(value)}</b><span>${esc(label)}</span></div></div>`;
  const strip = `<div class="astrip">
    ${stat('light', 'תאורה ותריסים', vtxt, v && v.online === false ? 'bad' : '')}
    ${stat('net', 'מכשירים ברשת', (nst.count ?? '—') + '', '')}
    ${stat('bell', 'דורש תשומת לב', al.length ? al.length + ' התראות' : 'הכול תקין', al.length ? 'warn' : 'ok')}
  </div>`;
  const nav = (go, icon, title, sub) => `<button type="button" class="srow go" data-go="${go}">${ic(icon)}<div class="rn"><b>${esc(title)}</b><span>${esc(sub)}</span></div></button>`;
  const cards = [
    nav('setup', 'users', 'בני הבית, משתמשים והרשאות', people != null ? `${people} בני בית · ${kids} ילדים · כרטיסים, ניידים, מה כל אחד רואה` : 'כרטיסים, ניידים, הרשאות פר-אדם'),
    nav('house', 'home', 'מבנה הבית', 'קומות, חדרים, שמות ומה שייך לאן'),
    nav('moments', 'star', 'בניית רגעים', 'כפתור אחד לכמה דברים: לילה טוב, יוצאים, ועוד'),
    nav('net', 'system', 'המערכת והמכשירים', 'בקר התאורה, מקלטים, ראוטרים ורישום הציוד'),
    nav('auto', 'auto', 'אוטומציות ושבת', 'שעון שבת, תזמונים, כיבוי אוטומטי'),
    nav('log', 'log', 'יומן הבית', 'מי הפעיל מה ומתי'),
    `<button type="button" class="srow go" data-editmode>${ic('pen')}<div class="rn"><b>מצב עריכת טקסט</b><span>שינוי שמות של מתגים, רגעים, הערות וטקסטים — אצל כולם</span></div></button>`,
  ].join('');
  const sot = `<div class="card setup"><div class="h">${ic('shield')}מקור-האמת והגיבויים</div>
    <div class="meta">KLEIN הוא המקור הרשמי היחיד של הבית — כל המכשירים, ההרשאות וההגדרות יושבים כאן, ללא תלות ביצרן או במתקין.</div>
    <div class="meta small">גיבוי מלא של הגדרות התאורה נשמר מקומית במחשב הבית; עותק "ידוע-טוב" נשמר בריפו.</div>
  </div>`;
  hub.innerHTML = strip + `<h2>ניהול הבית</h2>` + cards + `<h2>מראה <small>בכל מכשיר בנפרד</small></h2>` + lookPick() + `<h2>המערכת שלנו</h2>` + sot;
}

function renderSetup() {
  const v = S.entities.get('vitrea');
  const st = v?.state || {};
  const txt = { connected: `<span class="ok-text">מחובר</span> · ${st.rooms} חדרים · ${st.keys} מפסקים`, 'no-credentials': 'עוד לא הוגדר משתמש', 'login-failed': `<span class="bad-text">${esc(st.error)}</span>`, reconnecting: 'מתחבר מחדש…', error: esc(st.error) }[st.status] || esc(st.status || '–');
  $('vstatus').innerHTML = `מצב: ${txt}`;
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);
  // the controller is reached over the admin channel; the old app-user login is only a fallback when that channel is down
  // (and every failed login there lengthens the controller's lock), so it stays hidden while the house is connected
  const linked = st.status === 'connected';
  $('vform').hidden = !local || linked;
  $('vres').textContent = linked ? '' : local ? '' : 'את פרטי ההתחברות מזינים רק מהמחשב שעליו רץ השרת.';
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
    ({ home: renderHome, spaces: renderSpaces, media: renderMedia, net: renderNet, log: renderLog, setup: renderSetup, admin: renderAdmin, house: renderHouse, moments: renderMoments, photos: () => {}, shop: renderShop, auto: () => {} }[tab] || renderHome)();
    renderChrome();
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
  es.addEventListener('entity', ev => { const e = JSON.parse(ev.data); const was = S.entities.get(e.id)?.state?.status; S.entities.set(e.id, e); if (e.id === 'vitrea' && e.state?.status !== was) loadSpaces(); render(); });
  es.addEventListener('labels', () => { loadLabels(); loadSpaces(); if (tab === 'house') loadHouse(); if (tab === 'moments' && !momEdit) loadMoments(); });
  es.addEventListener('log', ev => { S.logs.unshift(JSON.parse(ev.data)); S.logs.length = Math.min(S.logs.length, 300); render(); });
  es.onopen = () => { S.connected = true; render(); };
  es.onerror = () => { S.connected = false; render(); };   // EventSource reconnects by itself
}

setInterval(render, 30000);   // refresh relative times
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- text edit mode (parents): names, notes, moments and any app text — saved on the hub, shown to everyone ----------
let TEXTS = {}, EDIT = false;
const ORIG = new WeakMap();   // text node -> { text: original, shown: what we put there }
const noteHtml = x => x?.note ? `<span class="tnote">${esc(x.note)}</span>` : '';
function relabelText(n) {
  const p = n.parentElement;
  if (!p || p.closest('script, style, textarea, #tedit')) return;
  let m = ORIG.get(n);
  if (!m || n.nodeValue !== m.shown) { m = { text: n.nodeValue, shown: n.nodeValue }; ORIG.set(n, m); }
  const k = m.text.trim(), to = k && TEXTS[k];
  m.shown = to ? m.text.replace(k, to) : m.text;
  if (n.nodeValue !== m.shown) n.nodeValue = m.shown;
}
function relabel(root) {
  if (!root) return;
  if (root.nodeType === 3) return relabelText(root);
  if (root.nodeType !== 1) return;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) relabelText(n);
}
new MutationObserver(recs => {
  for (const r of recs) {
    if (r.type === 'characterData') relabelText(r.target);
    else r.addedNodes.forEach(relabel);
  }
}).observe(document.body, { childList: true, subtree: true, characterData: true });
async function loadLabels() {
  try { TEXTS = (await (await fetch('/api/labels')).json()).texts || {}; } catch { return; }
  relabel(document.body);
}
async function labelPost(op, body) {
  try {
    const r = await (await fetch('/api/labels/' + op, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    if (!r.ok) { toast(r.error || 'השמירה נכשלה'); return false; }
  } catch { toast('אין חיבור לשרת הבית'); return false; }
  return true;
}
function editBtn() {
  let b = $('penb');
  if (!b) {
    b = document.createElement('button');
    b.type = 'button'; b.className = 'round'; b.id = 'penb';
    b.setAttribute('aria-label', 'מצב עריכת טקסט'); b.innerHTML = ic('pen');
    const bell = $('bell'); bell.parentNode.insertBefore(b, bell);
  }
  b.hidden = !ME.admin;
  if (!ME.admin && EDIT) setEdit(false);
}
function setEdit(on) {
  EDIT = on;
  document.body.classList.toggle('editing', on);
  $('penb')?.classList.toggle('on', on);
  let bar = $('ebar');
  if (on && !bar) {
    bar = document.createElement('div'); bar.id = 'ebar';
    bar.innerHTML = '<span>מצב עריכה · נוגעים בשם או בטקסט כדי לשנות אותו</span><button type="button">סיום</button>';
    bar.querySelector('button').onclick = () => setEdit(false);
    document.body.appendChild(bar);
  }
  if (bar) bar.hidden = !on;
  if (!on) closeEdit();
}
function closeEdit() { $('tedit')?.remove(); }
function openEdit(d) {
  closeEdit();
  const big = d.kind === 'text';
  const w = document.createElement('div'); w.id = 'tedit';
  w.innerHTML = `<form class="tebox">
    <b>${d.kind === 'item' ? 'שם ומלל של מתג / מכשיר' : d.kind === 'moment' ? 'שם של רגע' : 'טקסט באפליקציה'}</b>
    <label>${big ? 'הטקסט החדש' : 'השם'}<input name="name" dir="auto" maxlength="${big ? 200 : 40}" autocomplete="off"></label>
    ${d.kind === 'item' ? '<label>הערה קטנה מתחת לשם<input name="note" dir="auto" maxlength="80" autocomplete="off" placeholder="לא חובה"></label>' : ''}
    <small>במקור: <bdi>${esc(d.orig)}</bdi> · שדה ריק מחזיר למקור · נשמר בשרת ומופיע אצל כולם</small>
    <div class="rowbtns"><button type="submit">שמירה</button><button type="button" class="ghost" data-x>ביטול</button></div>
  </form>`;
  document.body.appendChild(w);
  const f = w.querySelector('form'), fN = f.querySelector('[name=name]'), fT = f.querySelector('[name=note]');
  fN.value = d.name || '';
  if (fT) fT.value = d.note || '';
  w.addEventListener('click', e => { if (e.target === w || e.target.closest('[data-x]')) closeEdit(); });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const name = fN.value.trim();
    let ok = true;
    if (d.kind === 'item') {
      if (name !== (d.name || '')) ok = await labelPost('name', { id: d.id, name, orig: d.orig });
      const note = fT.value.trim();
      if (ok && note !== (d.note || '')) ok = await labelPost('note', { id: d.id, note });
    } else if (name !== (d.name || '')) ok = await labelPost(d.kind === 'moment' ? 'moment' : 'text', { from: d.orig, to: name });
    if (!ok) return;
    closeEdit();
    toast('נשמר · מופיע אצל כולם', true);
    loadLabels(); loadSpaces();
  });
  setTimeout(() => fN.focus(), 50);
}
function textAt(e) {
  let n = null;
  if (document.caretPositionFromPoint) n = document.caretPositionFromPoint(e.clientX, e.clientY)?.offsetNode;
  else if (document.caretRangeFromPoint) n = document.caretRangeFromPoint(e.clientX, e.clientY)?.startContainer;
  if (n?.nodeType === 3 && n.nodeValue.trim() && e.target.contains(n)) return n;
  const inner = document.createTreeWalker(e.target, NodeFilter.SHOW_TEXT, { acceptNode: c => c.nodeValue.trim() ? 1 : 3 }).nextNode();
  if (inner) return inner;
  for (let el = e.target; el && el !== document.body; el = el.parentElement)
    for (const c of el.childNodes) if (c.nodeType === 3 && c.nodeValue.trim()) return c;
  return null;
}
function editPick(e) {
  const t = e.target;
  const mo = t.closest('[data-moment]');
  if (mo) {
    const m = LAY.moments[+mo.dataset.moment];
    if (m) return openEdit({ kind: 'moment', orig: m.orig || m.name, name: m.name });
  }
  const mb = t.closest('[data-mopen]');
  if (mb && MOMS) {
    const m = MOMS.moments.find(x => x.name === mb.dataset.mopen);
    if (m) { if (momEdit?.orig === m.name) { momEdit = null; renderMoments(); } return openEdit({ kind: 'moment', orig: m.name, name: m.shown }); }
  }
  const el = t.closest('[data-it], [data-ent], [data-bl], [data-boil], [data-boilopen]');
  if (el) {
    const id = (el.dataset.it || el.dataset.ent || el.dataset.bl || el.dataset.boil || el.dataset.boilopen || '').split('|')[0];
    const x = LAY.spaces.flatMap(s => s.items || []).find(i => i.id === id) || S.entities.get(id);
    if (x) return openEdit({ kind: 'item', id, orig: x.orig || x.name, name: x.name, note: x.note || '' });
  }
  const n = textAt(e);
  if (!n) return;
  const from = (ORIG.get(n)?.text ?? n.nodeValue).trim();
  if (/\d/.test(from)) return toast('טקסט עם מספרים מתעדכן לבד');
  if (LAY.spaces.some(s => s.name === from)) return toast('שם של מרחב משנים במבנה הבית');
  openEdit({ kind: 'text', orig: from, name: TEXTS[from] || from });
}
const PASS = '#tabs, #tedit, #ebar, #penb, [data-space], [data-chip], [data-go], [data-tab], [data-hroom], #veil, #meb, #bell, #toast';
window.addEventListener('click', e => {
  const t = e.target;
  if (!(t instanceof Element)) return;
  if (t.closest('#penb')) { e.preventDefault(); e.stopPropagation(); return setEdit(!EDIT); }
  if (t.closest('[data-editmode]')) { e.preventDefault(); e.stopPropagation(); if (ME.admin) { setEdit(true); toast('מצב עריכה פעיל · נוגעים בטקסט כדי לשנות', true); } return; }
  if (!EDIT || t.closest(PASS)) return;
  e.preventDefault(); e.stopPropagation();
  editPick(e);
}, true);
for (const ev of ['pointerdown', 'change', 'input'])
  window.addEventListener(ev, e => { if (EDIT && e.target instanceof Element && !e.target.closest(PASS)) e.stopPropagation(); }, true);

// ---------- who am I, roles, preview ----------
async function loadMe() {
  try { Object.assign(ME, await (await fetch('/api/me' + q())).json()); } catch { /* offline: keep last */ }
  applyRole();
  if (ME.paired) { loadSpaces(); loadLabels(); loadToday(); if (ME.shopping) loadShop(true); }
  editBtn();
}
function applyRole() {
  $('pairing').hidden = ME.paired;
  document.querySelector('main').hidden = !ME.paired;
  $('tabs').hidden = !ME.paired;
  const sb = ME.shabbat;
  $('shabbar').hidden = !(sb && sb.active);
  if (sb && sb.active) $('shabbar').innerHTML = `${CANDLES}<span>${sb.title === 'שבת' ? 'שבת שלום' : 'חג שמח · ' + esc(sb.title)}${sb.parasha ? ' · פרשת ' + esc(sb.parasha) : ''} · ${sb.locked ? 'השליטה מהאפליקציה סגורה' : 'הבית במצב שבת'} עד <bdi dir="ltr">${new Date(sb.end).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}</bdi></span>`;
  // the nav rail carries only everyday tabs + the admin gate; the management screens
  // (setup/net/log/auto) live inside the admin console and are reached from it.
  const hide = { media: !ME.media, shop: !ME.shopping, admin: !ME.admin };
  const adminOnly = ADMIN_SUB;
  document.querySelectorAll('#tabs button[data-tab]').forEach(b => { b.hidden = !!hide[b.dataset.tab]; });
  if (hide[tab] || (!ME.admin && adminOnly.includes(tab))) showTab('home');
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

async function loadFamily() {
  if (!ME.admin || AS) return;
  try { FAM = await (await fetch('/api/family')).json(); } catch { return; }
  if (sel !== 'new' && !FAM.people.some(p => p.id === sel)) sel = FAM.people[0]?.id || 'new';
  renderFamily();
}
function renderFamily() {
  if (!FAM) return;
  $('fam-people').innerHTML = FAM.people.map(p => `<button class="person${p.id === sel ? ' on' : ''}" data-p="${esc(p.id)}"><i style="background:${esc(p.color)}">${esc(p.initial)}</i>${FAM.watch?.[p.id]?.online ? '<u class="live" title="מחובר עכשיו"></u>' : ''}${esc(p.name)}<small>${[p.role === 'admin' ? 'הורה' : age(p.birth) ?? '', FAM.watch?.[p.id]?.home === true ? 'בבית' : FAM.watch?.[p.id]?.home === false ? 'בחוץ' : ''].filter(x => x !== '').join(' · ')}</small></button>`).join('')
    + `<button class="person add${sel === 'new' ? ' on' : ''}" data-p="new"><i>+</i>הוספה</button>`;
  const p = FAM.people.find(x => x.id === sel);
  if (formFor !== sel) { formFor = sel; pairInfo = null; renderProfile(p); }
  renderPhones(p);
  renderPerms(p);
  loadActivity(p);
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
    <div id="fam-activity"></div>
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
// ---------- family: what each phone does with the app (parents only) ----------
// Rows come from the hub's own records: app opened, commands, refused commands, and - when the phone is
// set up to send them - battery and place reports. See docs/family-activity.md.
let ACT = null, reportKey = null, actOpen = false;
const ACT_KIND = { open: 'פתיחת האפליקציה', command: '', blocked: 'נחסם · ' };
async function loadActivity(p) {
  const el = $('fam-activity');
  if (!el) return;
  if (!p) { el.innerHTML = ''; ACT = null; return; }
  if (el.contains(document.activeElement) && ACT?.person === p.id) return;      // never redraw under the parent's fingers
  try {
    const [d, hosts] = await Promise.all([fetch('/api/family/activity?person=' + encodeURIComponent(p.id)).then(r => r.json()), fetch('/api/hosts').then(r => r.json()).catch(() => [])]);
    if (!d.ok || sel !== p.id) return;
    ACT = { person: p.id, d, hosts: Array.isArray(hosts) ? hosts : [] };
  } catch { return; }
  renderActivity(p);
}
function renderActivity(p) {
  const el = $('fam-activity');
  if (!el || !ACT || ACT.person !== p.id) return;
  const d = ACT.d, r = d.last;
  const chips = [
    d.online ? '<span class="achip ok">מחובר עכשיו</span>' : `<span class="achip">${p.devices.length ? 'לא מחובר כרגע' : 'אין נייד מצורף'}</span>`,
    d.presence.set ? `<span class="achip ${d.presence.home ? 'ok' : ''}">${d.presence.home ? 'בבית' : 'לא בבית'}${d.presence.seen ? ' · נראה ' + ago(d.presence.seen) : ''}</span>` : '',
    r?.battery != null ? `<span class="achip ${r.battery <= 20 ? 'warn' : ''}">סוללה <bdi dir="ltr">${r.battery}%</bdi>${r.charging ? ' · בטעינה' : ''}</span>` : '',
  ].join('');
  const place = r?.lat != null ? `<div class="prow watch"><span>מיקום אחרון${r.note ? ' · ' + esc(r.note) : ''}<small>${time(r.ts)} · <bdi dir="ltr">${r.lat.toFixed(5)}, ${r.lon.toFixed(5)}</bdi>${r.acc ? ' · דיוק ' + Math.round(r.acc) + ' מ׳' : ''}</small></span><a class="ghost" target="_blank" rel="noopener noreferrer" href="https://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lon}#map=16/${r.lat}/${r.lon}">מפה</a></div>` : '';
  const max = Math.max(1, ...d.hours);
  const hours = d.hours.some(Boolean) ? `<div class="hours" role="img" aria-label="שימוש לפי שעה בשבוע האחרון">${d.hours.map((n, h) => `<i style="height:${Math.round(n / max * 100)}%" title="${h}:00 · ${n}"></i>`).join('')}</div><div class="hax"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>` : '';
  const top = d.top.length ? `<div class="meta small tight">הכי בשימוש השבוע: ${d.top.map(t => `${esc(t.name)} (${t.n})`).join(' · ')}</div>` : '';
  const rows = (actOpen ? d.recent : d.recent.slice(0, 6)).map(x => `<div class="arow ${x.kind}"><time>${time(x.ts)}</time><span>${ACT_KIND[x.kind] ?? ''}${esc(x.detail || '')}</span></div>`).join('');
  const recent = d.recent.length ? `<div class="alist">${rows}</div>${d.recent.length > 6 ? `<button type="button" class="ghost" id="amore">${actOpen ? 'פחות' : 'עוד פעילות'}</button>` : ''}` : '<div class="meta">עוד לא נרשמה פעילות מהנייד.</div>';
  const quiet = p.role === 'admin' ? '' : `<div class="lab">שעות שקט<div class="two"><label>מ-<input id="aqf" type="time" value="${esc(d.quiet?.from || '')}"></label><label>עד<input id="aqt" type="time" value="${esc(d.quiet?.to || '')}"></label></div>
      <div class="rowbtns flat"><button type="button" class="ghost" id="aqsave">שמירה</button>${d.quiet ? '<button type="button" class="ghost" id="aqclear">ביטול שעות השקט</button>' : ''}</div>
      <div class="meta small tight">שימוש של ${esc(p.name)} באפליקציה בשעות האלה יופיע אצלכם כהתראה בפעמון. הוא לא חוסם שום דבר.</div></div>`;
  const opt = h => `<option value="${esc(h.mac)}"${h.mac === d.mac ? ' selected' : ''}>${esc(h.label || h.ip)} · ${esc(h.mac.slice(-8))} · נראה ${ago(h.last_seen)}</option>`;
  const known = ACT.hosts.some(h => h.mac === d.mac);
  const presence = `<div class="lab">בבית או לא בבית<select id="amac"><option value="">לא מוגדר</option>${d.mac && !known ? `<option value="${esc(d.mac)}" selected>${esc(d.mac)}</option>` : ''}${ACT.hosts.map(opt).join('')}</select>
      <div class="meta small tight">בוחרים מהרשימה את הנייד של ${esc(p.name)} כפי שהוא נראה ברשת הבית. הדרך הקלה לזהות: לכבות ולהדליק Wi-Fi בנייד ולראות איזו שורה מתעדכנת ל"נראה עכשיו" אחרי כמה דקות.</div></div>`;
  const keyBox = reportKey && reportKey.person === p.id ? `<div class="phoneqr"><div class="code"><bdi dir="ltr" class="rkey">${esc(reportKey.key)}</bdi><small>מפתח הדיווח של ${esc(p.name)}. מוצג פעם אחת בלבד.</small></div>
      <ol>
        <li>באייפון של ${esc(p.name)} פותחים את "קיצורי דרך", עוברים ל"אוטומציה" ויוצרים אוטומציה חדשה.</li>
        <li>בוחרים מתי היא תרוץ: שעה ביום, הגעה למקום, עזיבה של מקום, רמת סוללה או חיבור למטען. מסמנים שתרוץ מיד, בלי לשאול.</li>
        <li>מוסיפים את הפעולות "קבלת רמת הסוללה" ו"קבלת המיקום הנוכחי".</li>
        <li>מוסיפים את הפעולה "קבלת התוכן של כתובת URL": הכתובת <bdi dir="ltr">${esc((reportKey.hub || 'http://10.77.0.1:8787') + '/api/report')}</bdi>, שיטה <bdi dir="ltr">POST</bdi>, גוף הבקשה <bdi dir="ltr">JSON</bdi>.</li>
        <li>בגוף הבקשה מוסיפים שדות: <bdi dir="ltr">key</bdi> (טקסט: המפתח שלמעלה), <bdi dir="ltr">battery</bdi> (רמת הסוללה), <bdi dir="ltr">lat</bdi> ו-<bdi dir="ltr">lon</bdi> (קו הרוחב וקו האורך של המיקום), ואם רוצים <bdi dir="ltr">note</bdi> (טקסט חופשי, למשל "הגיעה לבית הספר").</li>
      </ol>
      <div class="meta small">האוטומציה גלויה בנייד, ובעל הנייד יכול לכבות אותה. אפשר ליצור כמה אוטומציות עם אותו מפתח.</div>
      <button type="button" class="ghost" id="akeyclose">סגירה</button></div>` : '';
  const reports = `<div class="lab">סוללה ומיקום מהנייד${d.hasKey
      ? `<div class="meta tight">${r?.ts ? 'דיווח אחרון ' + ago(r.ts) : 'מוגדר, עוד לא התקבל דיווח'}.</div><div class="rowbtns flat">${ME.local ? '<button type="button" class="ghost" id="akey">מפתח חדש</button>' : ''}<button type="button" class="ghost danger" id="akeydrop">הפסקת הדיווח ומחיקת המיקום</button></div>`
      : ME.local ? '<div class="rowbtns flat"><button type="button" class="ghost" id="akey">הגדרת דיווח מהנייד</button></div>' : '<div class="meta small tight">מגדירים ממחשב הבית.</div>'}${keyBox}</div>`;
  el.innerHTML = `<div class="lab">פעילות באפליקציה</div><div class="achips">${chips}</div>${place}
    <div class="meta tight">בשבוע האחרון: ${d.week.commands} פעולות · ${d.week.opens} פתיחות${d.week.blocked ? ` · <b class="bad-text">${d.week.blocked} ניסיונות שנחסמו</b>` : ''}</div>
    ${hours}${top}${recent}${quiet}${presence}${reports}`;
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
function pushPerms(p) {
  const on = new Set(p.push || []);
  return `<h2>התראות לטלפון של ${esc(p.name)}</h2>
    <div class="meta small" style="margin:0 4px 10px">מה שנבחר כאן יגיע לטלפון של ${esc(p.name)}, אחרי שיפעיל/תפעיל התראות מהפעמון בטלפון. בשבת ובחג לא נשלחות התראות.</div>
    <div class="proom">${Object.entries(FAM.topics || PTOPIC).map(([t, n]) => `<div class="prow"><span>${esc(n)}</span>${sw(on.has(t), `data-ptopic="${esc(t)}"`)}</div>`).join('')}</div>`;
}
function renderPerms(p) {
  if (!p) { $('fam-perms').innerHTML = ''; return; }
  if (p.role === 'admin') { $('fam-perms').innerHTML = `<div class="card"><div class="h">הרשאות</div><div class="meta">${esc(p.name)} רואה ושולט בכל הבית, כולל המסך הזה.</div></div>${pushPerms(p)}`; return; }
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
    <div class="proom"><div class="prow head"><span><b>קניות</b><small>רשימת קניות משותפת. ילד מוסיף כבקשה, הורה מאשר</small></span>${sw(!!p.sections.shopping, 'data-section="shopping"')}</div></div>
    ${rooms || '<div class="empty">מפת הבית עוד לא נטענה.</div>'}
    ${pushPerms(p)}`;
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
  if (e.target.id === 'amore' && p) { actOpen = !actOpen; renderActivity(p); return; }
  if (e.target.id === 'aqsave' && p) { const r = await post('watch', { person: p.id, quietFrom: $('aqf').value, quietTo: $('aqt').value }); if (r.ok) { toast('נשמר', true); document.activeElement?.blur(); loadActivity(p); } return; }
  if (e.target.id === 'aqclear' && p) { const r = await post('watch', { person: p.id, quietFrom: '', quietTo: '' }); if (r.ok) { document.activeElement?.blur(); loadActivity(p); } return; }
  if (e.target.id === 'akey' && p) { if (ACT?.d.hasKey && !confirm('מפתח חדש מבטל את הקודם. האוטומציות בנייד יפסיקו לדווח עד שיעודכנו. להמשיך?')) return; const r = await post('reportkey', { person: p.id }); if (r.ok) { reportKey = { person: p.id, key: r.key, hub: r.hub }; document.activeElement?.blur(); loadActivity(p); } return; }
  if (e.target.id === 'akeyclose' && p) { reportKey = null; renderActivity(p); return; }
  if (e.target.id === 'akeydrop' && p && confirm(`להפסיק את הדיווח מהנייד של ${p.name} ולמחוק את המיקום האחרון?`)) { const r = await post('reportkey-drop', { person: p.id }); if (r.ok) { reportKey = null; document.activeElement?.blur(); loadActivity(p); } return; }
  const u = e.target.closest('[data-unpair]');
  if (u && p && confirm('לנתק את הנייד הזה?')) await post('unpair', { person: p.id, device: u.dataset.unpair });
});
$('fam-profile').addEventListener('change', async e => {
  if (e.target.id !== 'amac') return;
  const r = await post('watch', { person: sel, mac: e.target.value });
  if (r.ok) { toast('נשמר', true); e.target.blur(); loadFamily(); }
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
    post('perm', { person: sel, allow, ...(d.room ? { room: d.room } : d.item ? { item: d.item } : d.ptopic ? { push: d.ptopic } : { section: d.section }) });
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
  renderDay();
}
// ---------- the Shabbat clock ----------
let SHAB = null, shabOpen = '', shabSettings = false;
const dayHm = t => `${new Date(t).toLocaleDateString('he-IL', { weekday: 'long' })} <bdi dir="ltr">${hm(t)}</bdi>`;
const hpost = async (path, body) => {
  try { const r = await (await fetch('/api/shabbat/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json(); if (!r.ok) toast(r.error || 'לא נשמר'); return r; }
  catch { toast('אין חיבור לשרת הבית'); return { ok: false }; }
};
// Two Shabbat candles in the brand brass, with softly flickering flames (still when the user asks for less motion).
const CANDLES = `<svg class="candles" viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><g class="fl" stroke="none"><path d="M11 2.8c1.7 2.1 2.4 3.6 2.4 4.9a2.4 2.4 0 0 1-4.8 0c0-1.3.7-2.8 2.4-4.9z"/><path d="M21 2.8c1.7 2.1 2.4 3.6 2.4 4.9a2.4 2.4 0 0 1-4.8 0c0-1.3.7-2.8 2.4-4.9z"/></g><path d="M11 10.1v1.4M21 10.1v1.4"/><rect x="9" y="11.5" width="4" height="10" rx=".7"/><rect x="19" y="11.5" width="4" height="10" rx=".7"/><path d="M7.3 21.5h7.4l-1.4 2H8.7zM11 23.5v3.4M8.4 28.5h5.2M17.3 21.5h7.4l-1.4 2h-4.6zM21 23.5v3.4M18.4 28.5h5.2"/></svg>`;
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
  const plan = SHAB.plan.length ? `<div class="lab" style="margin-top:14px">${s.enabled ? 'מה יקרה' : 'מה היה קורה (השעון כבוי)'} ב${esc(w.title)} הקרובה</div>${SHAB.plan.map(p => `<div class="prow plan"><span>${esc(p.text)}</span><small>${dayHm(p.t)}</small></div>`).join('')}` : '';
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
    <div class="h">${CANDLES}שעון שבת${sw(s.enabled, 'data-hon aria-label="שעון שבת פעיל"')}</div>
    ${w?.parasha ? `<div class="parasha">פרשת ${esc(w.parasha)}</div>` : ''}
    ${w ? `<div class="meta">${esc(w.title)}: כניסה ${dayHm(w.start)} · יציאה ${dayHm(w.end)}</div>` : ''}
    ${st ? `<div class="meta"><b>${st.locked ? 'עכשיו: האפליקציה סגורה' : 'עכשיו: מצב שבת, האפליקציה פתוחה'}</b></div><div class="rowbtns flat"><button type="button" class="ghost" data-hact="override" data-on="${st.locked ? 1 : 0}">${st.locked ? 'פתיחת האפליקציה (לחירום)' : 'החזרת הנעילה'}</button></div>` : ''}
    ${w && !st && w.start - Date.now() < 2 * 86400000 && (!s.enabled || !s.steps.length) ? `<div class="meta bad-text"><b>${!s.enabled ? `שעון השבת כבוי: ב${esc(w.title)} הקרובה הוא לא יעשה כלום.` : 'שעון השבת פעיל, אבל אין בתוכנית אף פעולה.'}</b></div>` : ''}
    <div class="meta small">בשבת ובחג שעון השבת קובע לבד עבור כל פריט שבתוכנית שלו. שאר התזמונים הרגילים ממשיכים כרגיל${s.lock ? ', והאפליקציה סגורה' : ''}. המפסקים בקיר ממשיכים לעבוד. אם שרת הבית נכבה באמצע, בחזרתו הוא משלים את מה שהוחמץ.</div>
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
const OPP = { on: 'off', open: 'close' };
const endWord = r => AUTO?.actions[AUTO.targets.find(t => t.id === r.entity)?.kind]?.[OPP[r.action]] || 'סיום';
function ruleWhen(r) {
  const days = r.days.length ? 'בימים ' + r.days.map(d => DAYS[d]).join(' ') : 'כל יום';
  if (r.trigger === 'after-on') return `נכבה לבד ${r.minutes} דקות אחרי שנדלק`;
  const run = r.action === 'on' && AUTO?.targets.find(t => t.id === r.entity)?.kind === 'boiler' ? ` · פועל ${r.minutes} דק׳ ונכבה לבד` : '';
  const end = r.end ? ` · ${endWord(r)} <bdi dir="ltr">${esc(r.end)}</bdi>` : '';
  if (r.trigger === 'time') return `${days} בשעה <bdi dir="ltr">${esc(r.time)}</bdi>${end}${run}`;
  const base = r.trigger === 'sunrise' ? 'הזריחה' : 'השקיעה';
  return `${days}, ${r.offset ? Math.abs(r.offset) + ' דקות ' + (r.offset < 0 ? 'לפני ' : 'אחרי ') : 'עם '}${base}${end}`;
}
// the "what" of a rule: chosen things as chips (tap ✕ to take one out), a search box and the house by rooms
const ALONE = new Set(['scene', 'moment']);
const pickedOf = r => (r.items?.length ? r.items : r.entity ? [r.entity] : []).filter(id => AUTO.targets.some(t => t.id === id));
function pickActs(picked) {
  const kinds = [...new Set(picked.map(id => AUTO.targets.find(t => t.id === id).kind))];
  const first = AUTO.actions[kinds[0]] || {};
  return Object.fromEntries(Object.entries(first).filter(([k]) => kinds.every(kd => AUTO.actions[kd]?.[k])));
}
function picker(r, picked, trig) {
  const byId = id => AUTO.targets.find(t => t.id === id);
  const acts = picked.length ? pickActs(picked) : null;
  const lone = picked.length && (trig === 'after-on' || ALONE.has(byId(picked[0]).kind));
  // what may join what is already chosen: same kind of action, no moment or scene in a mix
  const fits = t => !picked.length || lone || (!ALONE.has(t.kind) && Object.keys(acts).some(k => AUTO.actions[t.kind]?.[k]));
  const groups = {};
  for (const t of AUTO.targets) if (fits(t)) (groups[t.room] ??= []).push(t);
  const rank = k => k === 'קבוצות' ? -1 : k === 'רגעים' ? 1 : 0;
  const rooms = Object.keys(groups).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'he'));
  const q = (r._q || '').trim(), open = new Set(r._open || []);
  const chips = picked.map(id => { const t = byId(id); return `<span class="pchip">${esc(t.name)}${t.members?.length ? `<button type="button" class="pmore" data-expand="${esc(id)}">פירוט</button>` : ''}<button type="button" class="px" data-unpick="${esc(id)}" aria-label="להוציא את ${esc(t.name)}">✕</button></span>`; }).join('');
  return `<div class="lab"><span>מה${picked.length > 1 ? ` · ${picked.length} פריטים` : ''}</span>
    <div class="pick">
      <div class="psel">${chips || '<span class="meta small">עוד לא נבחר כלום. בוחרים מהרשימה למטה.</span>'}</div>
      ${picked.length > 1 ? '<div class="meta small">לוחצים ✕ כדי להוציא פריט. "פירוט" פותח קבוצה לפריטים, וכך אפשר להוציא רק חלק ממנה.</div>' : picked.length && byId(picked[0]).members ? '<div class="meta small">"פירוט" פותח את הקבוצה לפריטים, וכך אפשר להוציא רק חלק ממנה.</div>' : ''}
      <input class="pq" type="search" placeholder="חיפוש לפי שם או חדר" value="${esc(q)}" dir="auto" enterkeyhint="search">
      <div class="plist">${rooms.map(room => {
        const n = groups[room].filter(t => picked.includes(t.id)).length;
        return `<details data-room="${esc(room)}"${open.has(room) || q ? ' open' : ''}><summary>${esc(room)}${n ? ` <b>· ${n} נבחרו</b>` : ''}<small>${groups[room].length}</small></summary>${groups[room].map(t =>
          `<button type="button" class="pit${picked.includes(t.id) ? ' on' : ''}" data-pick="${esc(t.id)}" data-find="${esc((t.name + ' ' + room).toLowerCase())}">${esc(t.name)}</button>`).join('')}</details>`;
      }).join('')}<div class="meta small pnone" hidden>לא נמצא. מנסים מילה אחרת.</div></div>
    </div></div>`;
}
function pickFilter(form) {
  const q = form.querySelector('.pq')?.value.trim().toLowerCase() || '';
  let any = false;
  form.querySelectorAll('.plist details').forEach(d => {
    let hit = 0;
    d.querySelectorAll('[data-pick]').forEach(b => { const ok = !q || b.dataset.find.includes(q); b.hidden = !ok; if (ok) hit++; });
    d.hidden = !hit; if (q) d.open = !!hit; any ||= !!hit;
  });
  const none = form.querySelector('.pnone'); if (none) none.hidden = any;
}
function autoForm(r) {
  const trig = r.trigger || 'time';
  const picked = pickedOf(r);
  const target = AUTO.targets.find(t => t.id === picked[0]);
  const acts = picked.length ? pickActs(picked) : {};
  const act = acts[r.action] ? r.action : Object.keys(acts)[0];
  const canEnd = trig !== 'after-on' && OPP[act] && acts[OPP[act]] && !(target?.kind === 'boiler' && act === 'on');
  const pair = r.pair !== undefined ? r.pair : r.end ? '1' : '';
  const opt = (v, label, cur) => `<option value="${v}"${v === cur ? ' selected' : ''}>${label}</option>`;
  return `<form class="card setup profile sform" data-rule="${esc(r.id || '')}" data-items="${esc(JSON.stringify(picked))}" autocomplete="off">
    <div class="h">${r.id ? esc(r.name) : 'תזמון חדש'}</div>
    ${picker(r, picked, trig)}
    <label>מתי<select data-s="trigger">${opt('time', 'בשעה קבועה', trig)}${opt('sunset', 'לפי השקיעה', trig)}${opt('sunrise', 'לפי הזריחה', trig)}${opt('after-on', 'כיבוי אוטומטי אחרי זמן', trig)}</select></label>
    ${trig === 'after-on' ? `<label>כמה דקות אחרי ההדלקה<input data-s="minutes" type="number" inputmode="numeric" min="1" max="720" value="${r.minutes || 60}"></label>
      <div class="meta small">חל על כל הדלקה, גם מהמפסק בקיר.</div>` : `
    <label>פעולה<select data-s="action">${Object.entries(acts).map(([k, v]) => opt(k, v, r.action)).join('')}</select></label>
    ${target?.kind === 'boiler' && (acts[r.action] ? r.action : Object.keys(acts)[0]) === 'on' ? `<label>כמה זמן הדוד יפעל<select data-s="minutes">${[15, 20, 30, 45, 60, 90, 120, 180, 240].map(m => opt(m, m < 60 ? m + ' דקות' : m === 60 ? 'שעה' : m === 90 ? 'שעה וחצי' : m / 60 + ' שעות', Number(r.minutes) || 60)).join('')}</select></label>
      <div class="meta small">הדוד נכבה לבד בסוף הזמן, גם אם מישהו הדליק אותו קודם.</div>` : ''}
    ${trig === 'time' ? `<label>שעה<input data-s="time" type="time" value="${esc(r.time || '07:00')}" required></label>`
      : `<label>הפרש בדקות (מינוס = לפני, 0 = בדיוק)<input data-s="offset" type="number" inputmode="numeric" min="-180" max="180" value="${r.offset || 0}" dir="ltr"></label>
         <div class="meta small">היום: זריחה <bdi dir="ltr">${hm(AUTO.sun.sunrise)}</bdi> · שקיעה <bdi dir="ltr">${hm(AUTO.sun.sunset)}</bdi>. מתעדכן לבד כל יום.</div>`}
    ${canEnd ? `<label>וגם ${acts[OPP[act]]}<select data-s="pair">${opt('', 'לא, רק ' + acts[act], pair)}${opt('1', 'כן, באותו תזמון', pair)}</select></label>
      ${pair ? `<label>שעת ${acts[OPP[act]]}<input data-s="end" type="time" value="${esc(r.end || '23:00')}" required></label>
      <div class="meta small">שעה מוקדמת משעת ה${acts[act]} נחשבת ליום שאחרי (למשל הדלקה 22:00, כיבוי 02:00).</div>` : ''}` : ''}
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
  $('auto').innerHTML = `<div class="meta small" style="margin:0 4px 12px">דברים שהבית עושה לבד: בשעה קבועה (אפשר הדלקה וכיבוי באותו תזמון), לפי הזריחה והשקיעה, או כיבוי אוטומטי של מה שנשאר דולק. כל הפעלה נרשמת ביומן.</div>${rows || '<div class="empty">עוד אין תזמונים.</div>'}${autoOpen === 'new' ? autoForm({ days: [] }) : '<button type="button" class="ghost" id="auto-add" style="margin-top:8px">תזמון חדש</button>'}`;
}
function readRule(form) {
  const b = { id: form.dataset.rule || undefined, days: [...form.querySelectorAll('[data-day].on')].map(x => Number(x.dataset.day)) };
  form.querySelectorAll('[data-s]').forEach(i => { b[i.dataset.s] = i.value; });
  b.items = JSON.parse(form.dataset.items || '[]'); b.entity = b.items[0] || '';
  return b;
}
// rebuild the open form with a change, keeping what was typed, the search and the open rooms
function redrawRule(form, change) {
  const b = readRule(form);
  const i = AUTO.rules.findIndex(r => r.id === b.id);
  const draft = { ...(i >= 0 ? AUTO.rules[i] : {}), ...b, minutes: Number(b.minutes) || 60, offset: Number(b.offset) || 0,
    _q: form.querySelector('.pq')?.value || '', _open: [...form.querySelectorAll('.plist details[open]')].map(d => d.dataset.room), ...change };
  const tmp = document.createElement('div'); tmp.innerHTML = autoForm(draft);
  const next = tmp.firstElementChild; form.replaceWith(next); pickFilter(next);
  return next;
}
$('auto').addEventListener('click', async e => {
  const s = e.target.closest('[data-rule-sw]');
  if (s) { await spost('toggle', { id: s.dataset.ruleSw, enabled: s.getAttribute('aria-checked') !== 'true' }); return loadAuto(); }
  const o = e.target.closest('[data-rule-open]');
  if (o) { autoOpen = o.dataset.ruleOpen; return renderAuto(); }
  if (e.target.id === 'auto-add') { autoOpen = 'new'; return renderAuto(); }
  const d = e.target.closest('[data-day]');
  if (d) { d.classList.toggle('on'); return; }
  const pk = e.target.closest('[data-pick], [data-unpick], [data-expand]');
  if (pk) {
    const form = pk.closest('form.sform'), items = JSON.parse(form.dataset.items || '[]');
    const kind = id => AUTO.targets.find(t => t.id === id)?.kind;
    let next = items;
    if (pk.dataset.unpick) next = items.filter(x => x !== pk.dataset.unpick);
    else if (pk.dataset.expand) {
      const g = AUTO.targets.find(t => t.id === pk.dataset.expand);
      const members = (g?.members || []).filter(id => AUTO.targets.some(t => t.id === id));
      next = items.flatMap(x => x === g.id ? members : [x]).filter((x, i, a) => a.indexOf(x) === i);
    } else {
      const id = pk.dataset.pick, trig = form.querySelector('[data-s="trigger"]')?.value;
      if (items.includes(id)) next = items.filter(x => x !== id);
      // a moment or a scene, or an automatic turn-off, is one thing alone: choosing replaces
      else next = trig === 'after-on' || ALONE.has(kind(id)) || items.some(x => ALONE.has(kind(x))) ? [id] : [...items, id];
    }
    redrawRule(form, { items: next, entity: next[0] || '' });
    return;
  }
  const form = e.target.closest('form.sform'), act = e.target.dataset.sact;
  if (!form || !act) return;
  if (act === 'close') { autoOpen = ''; document.activeElement?.blur(); renderAuto(); }
  if (act === 'del' && confirm('למחוק את התזמון?')) { const r = await spost('remove', { id: form.dataset.rule }); if (r.ok) { autoOpen = ''; document.activeElement?.blur(); loadAuto(); } }
});
$('auto').addEventListener('change', e => {
  // choosing another item or another "when" changes which fields the form needs
  if (!e.target.matches('[data-s="trigger"], [data-s="action"], [data-s="pair"]')) return;
  const form = e.target.closest('form.sform');
  document.activeElement?.blur();
  // an automatic turn-off is for one thing: keep only the first
  const items = JSON.parse(form.dataset.items || '[]');
  redrawRule(form, e.target.dataset.s === 'trigger' && e.target.value === 'after-on' && items.length > 1 ? { items: items.slice(0, 1) } : {});
});
$('auto').addEventListener('input', e => { if (e.target.matches('.pq')) pickFilter(e.target.closest('form')); });
$('auto').addEventListener('keydown', e => { if (e.target.matches('.pq') && e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });
$('auto').addEventListener('submit', async e => {
  e.preventDefault();
  const r = await spost('save', readRule(e.target));
  if (r.ok) { autoOpen = ''; document.activeElement?.blur(); toast('נשמר', true); loadAuto(); }
});

async function start() {
  await loadMe();
  setInterval(loadMe, 60000);      // keeps the Shabbat notice and the person's rights up to date
  showTab(['home', 'spaces', 'media', 'photos', 'shop', ...ADMIN_SUB].includes(tab) ? tab : 'home');
  if (ME.paired) connect();
}
start();
