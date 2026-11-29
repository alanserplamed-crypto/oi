// Stability test of live sessions: real panel UI (viewer) + real server + real WebRTC between two Chromium contexts.
// The "device" is a protocol peer in Chromium (synthetic camera) that follows the Android MediaService protocol
// (gen-based peer rebuild, media_state, media_resume). It does NOT run MediaService.kt.
// Faults are real: UDP/TCP between the peers is blackholed with iptables (root required), sockets are killed, the page is reloaded.
//
//   sudo BASE=http://localhost:8098 OUT=/tmp node stability-test.mjs    (server started with MEDIA_RECONNECT_GRACE_SECONDS=45)
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import WebSocket from 'ws';
const { chromium } = createRequire(import.meta.url)('playwright');

const BASE = process.env.BASE ?? 'http://localhost:8098';
const PORT = new URL(BASE).port || '80';
const GRACE_S = Number(process.env.GRACE_S ?? 45); // must match the server's MEDIA_RECONNECT_GRACE_SECONDS
const OUT = process.env.OUT ?? '/tmp';
const results = [];
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const record = (name, ok, data = {}) => { results.push({ name, ok, ...data }); log(ok ? 'PASS' : 'FAIL', name, JSON.stringify(data)); };

// ---- network fault injection (media path only; keeps the server port and the agent proxy reachable) ----
const proxyPort = (process.env.HTTPS_PROXY ?? process.env.https_proxy ?? '').match(/:(\d+)\/?$/)?.[1];
// 5432: the server's own Postgres connection must not be part of the simulated outage.
const keep = [PORT, proxyPort, process.env.PGPORT ?? '5432'].filter(Boolean).join(',');
const RULES = [
  ['-p', 'udp', '-j', 'DROP'],
  ['-p', 'tcp', '-m', 'multiport', '!', '--ports', keep, '-j', 'DROP'],
];
let blocked = false;
function blackhole(on) {
  if (on === blocked) return;
  for (const chain of ['INPUT', 'OUTPUT']) for (const r of RULES) execFileSync('iptables', [on ? '-I' : '-D', chain, ...r]);
  blocked = on;
}
process.on('exit', () => { try { blackhole(false); } catch {} });

const j = (r) => r.json();
const post = (p, b, t) => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(b ?? {}) }).then((r) => r.status === 204 ? null : j(r));
const get = (p, t) => fetch(BASE + p, { headers: { authorization: `Bearer ${t}` } }).then(j);

const email = `stab${Date.now()}@lab.test`;
const reg = await post('/v1/auth/register', { email, password: 'senha-forte-123', displayName: 'Estabilidade' });
const child = await post(`/v1/families/${reg.familyId}/children`, { name: 'Peer' }, reg.accessToken);
const code = await post(`/v1/families/${reg.familyId}/children/${child.id}/pairing-codes`, {}, reg.accessToken);
const claim = await post('/v1/pair/claim', { code: code.code, platform: 'android', name: 'Peer (protocolo Android)' });
const TOKEN = reg.accessToken;

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });

/** Device peer following MediaService.kt's protocol. */
class FakeDevice {
  constructor() { this.states = []; this.offers = 0; this.ended = []; this.sid = null; this.gen = null; this.autoReconnect = true; }
  async init() {
    this.page = await (await browser.newContext()).newPage();
    await this.page.goto(BASE + '/health');
    await this.page.exposeFunction('devSend', (m) => this.send(m));
    await this.page.evaluate(() => {
      window.mk = async (ice, gen) => {
        window.pc?.close();
        window.gen = gen;
        const pc = window.pc = new RTCPeerConnection({ iceServers: ice });
        let discTimer = null; // per-pc; never fires for a replaced pc
        pc.onicecandidate = (e) => e.candidate && window.devSend({ type: 'signal', data: { candidate: e.candidate.toJSON(), gen } });
        pc.onconnectionstatechange = () => {
          if (window.pc !== pc) return;
          const st = pc.connectionState;
          clearTimeout(discTimer);
          if (st === 'connected') window.devSend({ type: 'media_state', state: 'live', detail: { gen: String(gen) } });
          else if (st === 'disconnected') discTimer = setTimeout(() => { if (window.pc === pc && pc.connectionState === 'disconnected') window.devSend({ type: 'media_state', state: 'reconnecting', cause: 'peer_disconnected' }); }, 3000);
          else if (st === 'failed') window.devSend({ type: 'media_state', state: 'reconnecting', cause: 'peer_failed' });
        };
      };
      window.answer = async (d) => {
        await window.pc.setRemoteDescription({ type: d.sdp.type, sdp: d.sdp.sdp });
        for (const t of window.pc.getTransceivers()) {
          const track = window.stream.getTracks().find((x) => x.kind === t.receiver.track.kind);
          if (track) { t.direction = 'sendonly'; await t.sender.replaceTrack(track); }
        }
        const a = await window.pc.createAnswer(); await window.pc.setLocalDescription(a);
        window.devSend({ type: 'signal', data: { sdp: { type: a.type, sdp: a.sdp, gen: window.gen } } });
      };
    });
    await this.connect();
  }
  send(m) { if (m.type === 'media_state') { this.states.push(`${((Date.now() - t0) / 1000).toFixed(1)}:${m.state}${m.cause ? '/' + m.cause : ''}`); if (process.env.DEBUG) log('device ->', m.state, m.cause ?? '', 'ws', this.ws?.readyState, new Date().toISOString()); } if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ sessionId: this.sid, ...m })); }
  connect() {
    return new Promise((resolve) => {
      const ws = this.ws = new WebSocket(BASE.replace('http', 'ws') + '/v1/ws', { headers: { authorization: `Bearer ${claim.deviceToken}` } });
      ws.on('open', () => { if (this.sid && !this.ended.includes(this.sid)) ws.send(JSON.stringify({ type: 'media_resume', sessionId: this.sid })); resolve(); });
      ws.on('message', (raw) => this.onMessage(JSON.parse(raw)).catch((e) => log('device error', e.message)));
      ws.on('close', () => { if (this.ws === ws && this.autoReconnect) setTimeout(() => this.connect(), 500); });
    });
  }
  async onMessage(m) {
    if (m.type === 'media_request') {
      this.sid = m.session.id; this.ice = m.session.iceServers;
      await this.page.evaluate(async () => { window.stream ??= await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: true }); });
      this.send({ type: 'media_accept', battery: 90 });
      this.send({ type: 'media_state', state: 'connecting' });
    } else if (m.type === 'media_resumed') {
      if (m.iceServers) this.ice = m.iceServers;
      // like SessionSupervisor.onSignaling(true): re-send the current state, the server may have missed reports
      const st = await this.page.evaluate(() => window.pc?.connectionState ?? 'new');
      this.send(st === 'connected' ? { type: 'media_state', state: 'live' } : { type: 'media_state', state: 'reconnecting', cause: st === 'disconnected' ? 'peer_disconnected' : 'peer_failed' });
    }
    else if (m.type === 'media_end') { this.ended.push(m.sessionId); this.lastEndReason = m.reason; await this.page.evaluate(() => { window.pc?.close(); window.pc = null; }); }
    else if (m.type === 'signal' && m.sessionId === this.sid && !this.ended.includes(this.sid)) {
      const d = m.data;
      if (d.control) return;
      if (d.sdp) {
        this.offers++;
        if (d.sdp.gen !== this.gen || !(await this.page.evaluate(() => !!window.pc))) { this.gen = d.sdp.gen; await this.page.evaluate(({ ice, gen }) => window.mk(ice, gen), { ice: this.ice, gen: d.sdp.gen }); }
        await this.page.evaluate((d) => window.answer(d), d);
      } else if (d.candidate && (d.gen == null || d.gen === this.gen)) await this.page.evaluate((c) => window.pc?.addIceCandidate(c).catch(() => {}), d.candidate);
    }
  }
  /** Kill the realtime socket and come back after `ms` (or never). */
  async dropSignaling(ms) {
    this.autoReconnect = false;
    this.ws.terminate();
    if (ms == null) return;
    await sleep(ms);
    this.autoReconnect = true;
    await this.connect();
  }
  endHere(reason) { this.send({ type: 'media_end', reason, battery: 88 }); this.ended.push(this.sid); return this.page.evaluate(() => { window.pc?.close(); window.pc = null; }); }
}

const dev = new FakeDevice();
await dev.init();
log('device connected');

const ctx = await browser.newContext();
const viewer = await ctx.newPage();
const errs = []; viewer.on('pageerror', (e) => errs.push(e.message)); viewer.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
await viewer.goto(BASE);
await viewer.fill('input[type=email]', email); await viewer.fill('input[type=password]', 'senha-forte-123'); await viewer.click('button[type=submit]');
await viewer.waitForSelector('text=Abrir laboratório'); await viewer.click('text=Abrir laboratório');
await viewer.waitForSelector('text=Sessão ao vivo autorizada');

const frames = () => viewer.evaluate(() => { const v = document.querySelector('video'); return v ? v.getVideoPlaybackQuality().totalVideoFrames : -1; });
const status = () => viewer.evaluate(() => document.querySelector('#media-status')?.dataset.status ?? null);
const panelLog = () => viewer.evaluate(() => document.querySelector('details pre')?.textContent ?? '');
const mediaState = () => viewer.evaluate(() => document.querySelector('#media-status')?.dataset.media ?? null);
async function waitMedia(pred, timeoutMs) { const s = Date.now(); while (Date.now() - s < timeoutMs) { if (pred(await mediaState())) return Date.now() - s; await sleep(200); } return null; }
/** Waits until decoded frames advance (media really flowing). Returns ms waited. */
async function waitFlowing(timeoutMs = 30000) {
  const start = Date.now();
  let base = await frames();
  while (Date.now() - start < timeoutMs) {
    await sleep(250);
    const f = await frames();
    if (f > base + 5 && f > 0) return Date.now() - start;
    if (f < base) base = f; // new <video> after reload
  }
  return null;
}
async function waitStatus(want, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) { if ((await status()) === want) return Date.now() - start; await sleep(200); }
  return null;
}
const session = async (id) => (await get(`/v1/families/${reg.familyId}/media-sessions`, TOKEN)).sessions.find((s) => s.id === id);
const events = async (id) => (await get(`/v1/families/${reg.familyId}/media-sessions/${id}/events`, TOKEN)).events.map((e) => e.type);

async function startSession() {
  await viewer.click('button:has-text("Solicitar sessão")');
  const t = Date.now();
  try {
    await viewer.waitForFunction(() => { const v = document.querySelector('video'); return v && v.videoWidth > 0 && !v.paused; }, null, { timeout: 20000 });
  } catch (e) { log('panel log on failure:\n' + (await panelLog()).slice(0, 2000)); throw e; }
  return Date.now() - t;
}

// ---------------- S1 baseline ----------------
const setupMs = await startSession();
const sid = dev.sid;
const flowing = await waitFlowing();
record('S1 sessão inicia e a mídia flui', flowing != null && (await status()) === 'active', { setupMs, sessionId: sid.slice(0, 8) });

// ---------------- S2 short media-network outages (below the debounce/ICE timeouts) ----------------
for (let i = 1; i <= 3; i++) {
  blackhole(true); await sleep(2000); blackhole(false);
  const rec = await waitFlowing(20000);
  record(`S2.${i} queda de rede de mídia de 2 s`, rec != null, { recoveryMs: rec, status: await status() });
}

// ---------------- S3 longer media-network outages (ICE fails -> ICE restart / new peer connection) ----------------
// 35 s exceeds Chrome's ICE consent timeout (~30 s): the peer connection reaches 'failed' and a new one (new gen) is built.
for (const [i, secs] of [[1, 8], [2, 8], [3, 15], [4, 35]]) {
  const before = (await session(sid)).interruptions;
  const offers0 = dev.offers;
  blackhole(true);
  const tBlock = Date.now();
  const panelMediaProblemMs = await waitMedia((m) => m === 'disconnected' || m === 'failed', secs * 1000);
  const serverIntr = await waitStatus('interrupted', Math.max(0, secs * 1000 - (Date.now() - tBlock)));
  await sleep(Math.max(0, secs * 1000 - (Date.now() - tBlock)));
  blackhole(false);
  const rec = await waitFlowing(30000);
  const backActive = await waitStatus('active', 10000);
  const s = await session(sid);
  // Long outages must reach the server as an interruption; any outage must be visible in the panel and recover.
  const ok = rec != null && backActive != null && s.status === 'active' && panelMediaProblemMs != null && (secs < 15 || s.interruptions > before) && (secs < 35 || dev.offers - offers0 >= 2);
  record(`S3.${i} queda de rede de mídia de ${secs} s (sessão continua; painel mostra o problema)`, ok,
    { panelShowsNoMediaAfterMs: panelMediaProblemMs, serverInterruptedWithinMs: serverIntr, recoveryAfterUnblockMs: rec,
      interruptions: s.interruptions, interruptedMs: Math.round(s.interruptedMs), offersDuringOutage: dev.offers - offers0, deviceStates: dev.states.splice(0).join(' '),
      panel: (await panelLog()).split('\n').slice(0, 8).reverse().join(' | ') });
}

if (process.env.STOP_AFTER === 'S3') { blackhole(false); console.log(JSON.stringify(results.map((r) => [r.name, r.ok]))); process.exit(0); }
// ---------------- S4 device signaling drop (WebSocket) while media flows ----------------
{
  const f0 = await frames();
  await dev.dropSignaling(5000);
  const f1 = await frames();
  const st = await waitStatus('active', 10000);
  const s = await session(sid);
  const ev = await events(sid);
  record('S4 celular perde o canal de sinalização por 5 s (mídia P2P continua; sessão retomada)', f1 > f0 + 50 && st != null && ev.includes('device_resumed'),
    { framesDuringDrop: f1 - f0, status: s.status, lastEvents: ev.slice(-3) });
}

// ---------------- S5 panel reload mid-session (5x: the realtime socket may or may not be open when the panel reattaches) ----------------
for (let i = 1; i <= 5; i++) {
  await viewer.reload();
  await viewer.waitForSelector('text=Sessão ao vivo autorizada');
  const t = Date.now();
  const rec = await waitFlowing(30000);
  const st = await waitStatus('active', 5000) != null ? 'active' : await status();
  record(`S5.${i} painel recarregado: reanexa à sessão em andamento`, rec != null && st === 'active', { reattachMs: Date.now() - t, status: st, ...(rec == null ? { panel: (await panelLog()).split('\n').slice(0, 10).reverse().join(' | ') } : {}) });
}

// ---------------- S6 remote end by guardian; no automatic restart ----------------
{
  const offersBefore = dev.offers;
  await viewer.click('button:has-text("Encerrar sessão")');
  await waitStatus('ended', 10000);
  await sleep(4000);
  const s = await session(sid);
  record('S6 responsável encerra pelo painel; celular recebe e nada recomeça', dev.lastEndReason === 'ended_by_viewer' && s.status === 'ended' && s.endCategory === 'voluntary' && dev.offers === offersBefore,
    { deviceGot: dev.lastEndReason, status: s.status, category: s.endCategory, durationS: Math.round((new Date(s.endedAt) - new Date(s.acceptedAt)) / 1000), interruptions: s.interruptions, interruptedMs: Math.round(s.interruptedMs) });
  const ev = await events(sid);
  writeFileSync(`${OUT}/stability-timeline-${sid.slice(0, 8)}.json`, JSON.stringify(ev, null, 1));
}

// ---------------- S7 voluntary end on the device; panel informs; no restart ----------------
{
  await startSession(); await waitFlowing();
  const id = dev.sid, offersBefore = dev.offers;
  await dev.endHere('ended_on_device_notification');
  await waitStatus('ended', 10000);
  const toastText = await viewer.locator('div.card:has-text("Transmissão encerrada")').first().textContent({ timeout: 5000 }).catch(() => null);
  await sleep(4000);
  const s = await session(id);
  record('S7 encerramento voluntário no celular: painel avisa com motivo; sem reinício', s.status === 'ended' && s.endCategory === 'voluntary' && dev.offers === offersBefore && !!toastText,
    { status: s.status, category: s.endCategory, toast: toastText?.trim() });
}

// ---------------- S8 device gone for longer than the grace period ----------------
{
  await startSession(); await waitFlowing();
  const id = dev.sid;
  await dev.dropSignaling(null);
  const intr = await waitStatus('interrupted', 5000);
  const fail = await waitStatus('failed', (GRACE_S + 8) * 1000);
  const s = await session(id);
  const alerts = (await get(`/v1/families/${reg.familyId}/alerts`, TOKEN)).alerts.filter((a) => a.type === 'media_stopped' && a.payload.sessionId === id);
  record(`S8 celular some por mais que a tolerância (${GRACE_S} s): falha de conexão + alerta`, intr != null && fail != null && s.endReason === 'device_disconnected' && s.endCategory === 'network' && alerts.length === 1,
    { interruptedAfterMs: intr, failedAfterMs: fail, reason: s.endReason, label: s.endLabel, category: s.endCategory, alert: alerts.length });
  dev.autoReconnect = true; await dev.connect();
}

// ---------------- S9 media network down for longer than the grace period ----------------
{
  await startSession(); await waitFlowing();
  const id = dev.sid;
  blackhole(true);
  const fail = await waitStatus('failed', (GRACE_S + 45) * 1000);
  blackhole(false);
  const s = await session(id);
  record('S9 rede de mídia fora por mais que a tolerância: encerra como falha de conexão', fail != null && s.endCategory === 'network' && /^reconnect_timeout/.test(s.endReason),
    { failedAfterBlockMs: fail, reason: s.endReason, category: s.endCategory });
}

await viewer.screenshot({ path: `${OUT}/stability-panel.png`, fullPage: true });
blackhole(false);
const summary = { passed: results.filter((r) => r.ok).length, total: results.length, consoleErrors: errs };
console.log(JSON.stringify({ summary, results }, null, 1));
writeFileSync(`${OUT}/stability-results.json`, JSON.stringify({ at: new Date().toISOString(), graceSeconds: GRACE_S, summary, results }, null, 1));
await browser.close();
process.exit(summary.passed === summary.total ? 0 : 1);
