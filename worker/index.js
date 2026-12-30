// 룰렛 서버: 정적 파일은 그대로 내보내고, /ws 에서 목록과 돌리기 결과를 모든 접속자에게 동시에 전달한다.
// 목록·결과 저장은 Neon Postgres(env.HYPERDRIVE), 실시간 전달은 Durable Object 하나(Room)가 맡는다.
// 보기는 누구나, 추가·삭제·돌리기는 직원 비밀번호(런타임 비밀값 env.STAFF_PIN, 6자 이상)를 넣은 사람만 할 수 있다.
import { DurableObject } from 'cloudflare:workers';
import { Client } from 'pg';
import SCHEMA from '../db/schema.sql';

const MAX = 20, LEN = 20, SPIN_MS = 5200, MAX_CONN = 200, TRIES = 5, LOCK_MS = 10 * 60e3, REST = 3;
const enc = new TextEncoder();
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
// 브라우저에는 비밀번호 대신 이 값만 남긴다. 비밀번호를 바꾸면 모두 무효가 된다
async function tokenOf(pin) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pin), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode('roulette-staff')))].map(b => b.toString(16).padStart(2, '0')).join('');
}
// 모든 칸의 확률이 정확히 같도록 치우침을 없앤 난수
function pick(n) { const lim = Math.floor(2 ** 32 / n) * n, a = new Uint32Array(1); do crypto.getRandomValues(a); while (a[0] >= lim); return a[0] % n; }

// 최근 REST번 나온 곳(최신순 {name, at})을 뺀다. 남는 곳이 없으면 가장 오래전에 나온 곳부터 다시 넣는다
export function resting(places, recent) {
  const key = p => p.name.toLowerCase(), last = recent.slice(0, REST);
  const hit = p => last.find(r => r.name.toLowerCase() === key(p));
  while (last.length && places.every(hit)) last.pop();
  return places.filter(hit).map(p => ({ id: p.id, at: hit(p).at }));
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== '/ws') return env.ASSETS.fetch(req);
    if (req.headers.get('upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
    let host = ''; try { host = new URL(req.headers.get('origin')).host; } catch {}
    if (host !== url.host) return new Response('forbidden', { status: 403 });
    return env.ROOM.get(env.ROOM.idFromName('main')).fetch(req);
  }
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.places = null; this.spin = null; this.queue = Promise.resolve();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  async db(f) {
    if (!this.env.HYPERDRIVE) throw new Error('HYPERDRIVE 바인딩이 없습니다');
    const c = new Client({ connectionString: this.env.HYPERDRIVE.connectionString, connectionTimeoutMillis: 8000 });
    await c.connect();
    try { return await f(c); } finally { this.ctx.waitUntil(c.end().catch(() => {})); }
  }
  // 요청을 한 줄로 세워 20곳 제한과 회전 중 잠금이 동시에 어긋나지 않게 한다
  serial(f) { const r = this.queue.then(f); this.queue = r.catch(() => {}); return r; }
  // clock_timestamp()를 넣어 Hyperdrive가 오래된 결과를 캐시에서 꺼내지 않게 한다
  async load() {
    if (this.places) return;
    await this.db(async c => {
      await c.query(SCHEMA);
      const p = (await c.query('select id, name, clock_timestamp() from roulette_places where deleted_at is null order by at, id')).rows;
      const s = (await c.query('select id, at, names, win, frac, clock_timestamp() from roulette_spins order by id desc limit 1')).rows[0];
      this.recent = (await c.query("select names->win->>'name' as name, at, clock_timestamp() from roulette_spins order by id desc limit $1", [REST])).rows.map(x => ({ name: x.name, at: new Date(x.at).getTime() }));
      this.spin = s ? this.toSpin(s) : null;
      this.places = p.map(({ id, name }) => ({ id, name }));
    });
  }
  toSpin(s) { return { id: Number(s.id), at: new Date(s.at).getTime(), list: s.names, win: s.win, frac: s.frac }; }
  spinning() { return !!this.spin && Date.now() - this.spin.at < SPIN_MS; }
  online(skip) { return this.ctx.getWebSockets().filter(w => w !== skip && w.readyState === 1).length; }
  state() { return { t: 'state', places: this.places, skip: resting(this.places, this.recent), spin: this.spin && { ...this.spin, ms: SPIN_MS, elapsed: Math.max(0, Date.now() - this.spin.at) }, online: this.online() }; }
  send(ws, m) { try { ws.send(JSON.stringify(m)); } catch {} }
  all(m, skip) { const s = JSON.stringify(m); for (const w of this.ctx.getWebSockets()) if (w !== skip) try { w.send(s); } catch {} }

  async fetch(req) {
    if (this.online() >= MAX_CONN) return new Response('full', { status: 503 });
    const [client, ws] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(ws);
    ws.serializeAttachment({ ip: req.headers.get('cf-connecting-ip') || '-', ok: false });
    this.ctx.waitUntil(this.serial(async () => {
      try { await this.load(); this.send(ws, this.state()); this.all({ t: 'online', n: this.online() }, ws); }
      catch (e) { console.error(e); this.send(ws, { t: 'down' }); }
    }));
    return new Response(null, { status: 101, webSocket: client });
  }
  webSocketClose(ws) { this.all({ t: 'online', n: this.online(ws) }, ws); }
  webSocketError(ws) { this.webSocketClose(ws); }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 4096) return ws.close(1009, 'too big');
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;
    await this.serial(async () => {
      const no = text => this.send(ws, { t: 'reply', bad: true, text });
      if (m.t === 'auth') return this.auth(ws, m);
      if (!['add', 'del', 'undo', 'turn'].includes(m.t)) return;
      if (!ws.deserializeAttachment()?.ok) return this.send(ws, { t: 'auth', ok: false, text: '직원 비밀번호를 먼저 입력하세요.' });
      try {
        await this.load();
        if (this.spinning()) return m.t === 'turn' ? this.send(ws, this.state()) : no('돌림판이 멈춘 뒤에 다시 시도하세요.');
        await this[m.t](ws, m, no);
      } catch (e) { console.error(e); this.places = null; no('저장하지 못했습니다. 잠시 뒤 다시 시도하세요.'); }
    });
  }
  async auth(ws, m) {
    const pin = String(this.env.STAFF_PIN || '').trim(), a = ws.deserializeAttachment(), key = 'f:' + a.ip;
    const out = (ok, text, token) => this.send(ws, { t: 'auth', ok, text, token, saved: !!m.token });
    if (!pin) return out(false, '서버에 직원 비밀번호(STAFF_PIN)가 등록되지 않았습니다.');
    if (pin.length < 6) return out(false, '등록된 직원 비밀번호가 6자보다 짧습니다. 6자 이상으로 바꿔 주세요.');
    const f = (await this.ctx.storage.get(key)) || { n: 0, at: 0 }, now = Date.now();
    if (now - f.at > LOCK_MS) f.n = 0;
    if (f.n >= TRIES) return out(false, '여러 번 틀렸습니다. 10분 뒤에 다시 시도하세요.');
    const token = await tokenOf(pin);
    const given = typeof m.token === 'string' ? m.token : await tokenOf(String(m.pin || '').trim() || ' ');
    if (!same(given, token)) {
      // 예전 비밀번호로 저장된 값은 자동으로 보내지는 것이라 틀린 횟수에 넣지 않는다(256비트라 추측할 수 없다)
      if (!m.token) await this.ctx.storage.put(key, { n: f.n + 1, at: now });
      return out(false, m.token ? '비밀번호가 바뀌었습니다. 다시 입력하세요.' : '비밀번호가 맞지 않습니다.');
    }
    await this.ctx.storage.delete(key);
    ws.serializeAttachment({ ...a, ok: true });
    out(true, '', token);
  }
  async add(ws, m, no) {
    if (!Array.isArray(m.names)) return;
    const seen = new Set(this.places.map(p => p.name.toLowerCase())), ok = [], left = [], why = new Set();
    for (const v of m.names.slice(0, 100)) {
      const name = String(v).trim().replace(/\s+/g, ' '), k = name.toLowerCase();
      if (!name) continue;
      if (seen.has(k)) { why.add('이미 있는 상호는 제외했습니다.'); continue; }
      if ([...name].length > LEN) { left.push(name); why.add('상호는 20자까지 입력할 수 있습니다.'); continue; }
      if (this.places.length + ok.length >= MAX) { left.push(name); why.add('최대 20곳까지만 등록할 수 있습니다.'); continue; }
      seen.add(k); ok.push(name);
    }
    if (ok.length) {
      const rows = await this.db(async c => (await c.query(
        `insert into roulette_places(name, at) select n, clock_timestamp() + i * interval '1 millisecond' from unnest($1::text[]) with ordinality t(n, i) returning id, name, at`, [ok])).rows);
      rows.sort((a, b) => a.at - b.at);
      this.places = [...this.places, ...rows.map(({ id, name }) => ({ id, name }))];
      this.all(this.state());
    }
    this.send(ws, { t: 'reply', bad: why.size > 0, left, text: [ok.length ? ok.length + '곳을 저장했습니다.' : '', ...why].filter(Boolean).join(' ') || '상호를 입력하세요.' });
  }
  async del(ws, m, no) {
    const p = this.places.find(x => x.id === m.id); if (!p) return no('이미 삭제된 식당입니다.');
    await this.db(c => c.query('update roulette_places set deleted_at = clock_timestamp() where id = $1', [p.id]));
    this.places = this.places.filter(x => x !== p); this.all(this.state());
    this.send(ws, { t: 'reply', undo: p.id, text: `'${p.name}'을(를) 삭제했습니다.` });
  }
  async undo(ws, m, no) {
    if (!/^[0-9a-f-]{36}$/.test(String(m.id))) return;
    if (this.places.length >= MAX) return no('20곳이 모두 차서 되돌릴 수 없습니다.');
    const name = await this.db(async c => {
      const r = (await c.query('select name, clock_timestamp() from roulette_places where id = $1 and deleted_at is not null', [m.id])).rows[0];
      if (!r || this.places.some(p => p.name.toLowerCase() === r.name.toLowerCase())) return null;
      await c.query('update roulette_places set deleted_at = null where id = $1', [m.id]);
      return r.name;
    });
    if (!name) return no('같은 상호가 이미 있습니다.');
    this.places = null; await this.load(); this.all(this.state());
    this.send(ws, { t: 'reply', text: `'${name}'을(를) 되돌렸습니다.` });
  }
  // 결과는 서버가 정해 같은 순간에 모두에게 보낸다. 늦게 들어온 사람은 elapsed 만큼 지난 지점부터 본다
  async turn(ws, m, no) {
    const n = this.places.length; if (n < 2) return no('두 곳 이상 등록해야 돌릴 수 있습니다.');
    const skip = resting(this.places, this.recent), can = this.places.map((p, i) => i).filter(i => !skip.some(x => x.id === this.places[i].id));
    const row = await this.db(async c => (await c.query('insert into roulette_spins(names, win, frac) values($1, $2, $3) returning id, names, win, frac',
      [JSON.stringify(this.places), can[pick(can.length)], .1 + Math.random() * .8])).rows[0]);
    this.spin = this.toSpin({ ...row, at: Date.now() });
    this.recent = [{ name: this.spin.list[this.spin.win].name, at: this.spin.at }, ...this.recent].slice(0, REST);
    this.all(this.state());
  }
}
