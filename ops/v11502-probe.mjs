// Careful 11502 (control-system, unauthenticated ASCII) QUERY probe.
// Goal: does the box expose ANY query that lists/rediscovers switches from the RF mesh,
// now that the DB is wiped? QUERY/STATUS commands only — no control toggles, nothing that
// looks like reset/pair/clear/factory. 0x0a (radio identity) is read on 11501 before & after
// to prove we never touched it. One connection, short, logged. Stops on anomaly.
import { Socket } from 'node:net';

const HOST = '10.0.0.136';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- 0x0a guard via 11501 (VTU read-only) ----
function vtuFrame(op, data = []) {
  const len = data.length + 1, body = [op, (len >> 8) & 0xff, len & 0xff, 0x01, ...data];
  const pre = [0x56, 0x54, 0x55, 0x3e, ...body];
  return Buffer.from([...pre, pre.reduce((a, b) => (a + b) & 0xff, 0)]);
}
function read0x0a() {
  return new Promise((resolve) => {
    const s = new Socket(); let buf = Buffer.alloc(0); let done = false;
    const fin = v => { if (!done) { done = true; try { s.destroy(); } catch {} resolve(v); } };
    s.setTimeout(5000, () => fin('(timeout)'));
    s.on('error', () => fin('(error)'));
    s.connect(11501, HOST, () => s.write(vtuFrame(0x0a)));
    s.on('data', c => { buf = Buffer.concat([buf, c]);
      // reply frame 56 54 55 3c ... ; return the data payload hex of the 0x0a reply
      const i = buf.indexOf(Buffer.from([0x56,0x54,0x55,0x3c]));
      if (i >= 0 && buf.length >= i + 7) {
        const len = (buf[i+5] << 8) | buf[i+6];
        if (buf.length >= i + 7 + len) fin(buf.subarray(i+7, i+7+len-0).toString('hex'));
      }
    });
  });
}

// ---- 11502 ASCII probe ----
const QUERIES = [
  'P:VITREA',        // handshake ("I am a control system")
  'H:NALL:G',        // get-all status (documented)
  'G:NALL',          // guess: global get
  'S:',              // guess: status
  'V:',              // guess: version/VTH
  'N:',              // guess: node list
  'L:',              // guess: list
];

async function probe11502() {
  return new Promise((resolve) => {
    const s = new Socket(); let log = []; let idx = 0; let acc = '';
    const fin = () => { try { s.write('P:BYE\r\n'); } catch {} setTimeout(() => { try { s.destroy(); } catch {} resolve(log); }, 150); };
    s.setTimeout(12000, () => { log.push({ note: 'socket timeout' }); fin(); });
    s.on('error', e => { log.push({ error: e.message }); resolve(log); });
    s.on('data', c => { acc += c.toString('latin1'); });
    s.connect(11502, HOST, async () => {
      for (const q of QUERIES) {
        acc = '';
        s.write(q + '\r\n');
        await sleep(1200);
        log.push({ sent: q, got: acc.replace(/\r?\n/g, ' | ').trim() || '(no reply)' });
      }
      fin();
    });
  });
}

(async () => {
  const before = await read0x0a();
  const log = await probe11502();
  const after = await read0x0a();
  console.log(JSON.stringify({
    port: 11502,
    radioIdentity_0x0a: { before, after, intact: before === after && before !== '(timeout)' && before !== '(error)' },
    exchanges: log,
  }, null, 1));
})();
