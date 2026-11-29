// Viewer (real panel UI) <-> server relay <-> WebRTC peer in a 2nd Chromium with Chromium's synthetic camera.
// Validates: panel viewer code, signaling relay, ICE, media flow, getStats diagnostics, end/cleanup. NOT the Android capture.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import WebSocket from 'ws';
const BASE = process.env.BASE ?? 'http://localhost:8098';
const j = (r) => r.json();
const post = (p, b, t) => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(b ?? {}) }).then(j);
const email = `rtc${Date.now()}@lab.test`;
const reg = await post('/v1/auth/register', { email, password: 'senha-forte-123', displayName: 'RTC' });
const child = await post(`/v1/families/${reg.familyId}/children`, { name: 'Peer' }, reg.accessToken);
const code = await post(`/v1/families/${reg.familyId}/children/${child.id}/pairing-codes`, {}, reg.accessToken);
const claim = await post('/v1/pair/claim', { code: code.code, platform: 'android', name: 'Peer WebRTC (Chromium)' });

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const peer = await (await browser.newContext()).newPage();
await peer.goto(BASE + '/health'); console.log('peer page ok');
const ws = new WebSocket(BASE.replace('http', 'ws') + '/v1/ws', { headers: { authorization: `Bearer ${claim.deviceToken}` } });
const wsOpen = new Promise((r) => ws.once('open', r));
await peer.exposeFunction('sendSignal', (data) => ws.send(JSON.stringify({ type: 'signal', sessionId: globalThis.sid, data })));
ws.on('message', async (raw) => {
  const m = JSON.parse(raw);
  if (m.type === 'media_request') {
    globalThis.sid = m.session.id;
    await peer.evaluate(async (ice) => {
      window.pc = new RTCPeerConnection({ iceServers: ice });
      window.stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: true });
      window.pc.onicecandidate = (e) => e.candidate && window.sendSignal({ candidate: e.candidate.toJSON() });
    }, m.session.iceServers);
    ws.send(JSON.stringify({ type: 'media_accept', sessionId: m.session.id, battery: 90 }));
  }
  if (m.type === 'signal' && m.data.control) {
    globalThis.facing = m.data.control.facing ?? (globalThis.facing === 'front' ? 'back' : 'front');
    ws.send(JSON.stringify({ type: 'signal', sessionId: m.sessionId, data: { controlResult: { action: 'switch_camera', ok: true, facing: globalThis.facing, available: ['front', 'back'] } } }));
    return;
  }
  if (m.type === 'signal') {
    await peer.evaluate(async (d) => {
      if (d.sdp) {
        await window.pc.setRemoteDescription(d.sdp);
        for (const t of window.pc.getTransceivers()) {
          const track = window.stream.getTracks().find((x) => x.kind === t.receiver.track.kind);
          if (track) { t.direction = 'sendonly'; await t.sender.replaceTrack(track); }
        }
        const a = await window.pc.createAnswer(); await window.pc.setLocalDescription(a);
        window.sendSignal({ sdp: { type: a.type, sdp: a.sdp } });
        window.sendSignal({ controlResult: { action: 'camera_state', ok: true, facing: 'back', available: ['front', 'back'] } });
      } else if (d.candidate) await window.pc.addIceCandidate(d.candidate);
    }, m.data);
  }
  if (m.type === 'media_end') console.log('peer got media_end:', m.reason);
});
await wsOpen;
console.log('device ws open');

const viewer = await (await browser.newContext()).newPage();
const errs = []; viewer.on('pageerror', (e) => errs.push(e.message)); viewer.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
await viewer.goto(BASE);
await viewer.fill('input[type=email]', email); await viewer.fill('input[type=password]', 'senha-forte-123'); await viewer.click('button[type=submit]');
await viewer.waitForSelector('text=Abrir laboratório'); await viewer.click('text=Abrir laboratório');
await viewer.waitForSelector('text=Sessão ao vivo autorizada');
await viewer.locator('label:has-text("com áudio") input').check();
await viewer.click('button:has-text("Solicitar sessão")');
console.log('requested');
await viewer.waitForFunction(() => { const v = document.querySelector('video'); return v && v.videoWidth > 0 && !v.paused; }, null, { timeout: 20000 });
await viewer.waitForTimeout(6000);
const kv = await viewer.evaluate(() => Object.fromEntries([...document.querySelectorAll('.kv')].flatMap((k) => { const c = [...k.children]; const o = []; for (let i = 0; i < c.length; i += 2) o.push([c[i].textContent, c[i + 1]?.textContent]); return o; })));
const video = await viewer.evaluate(() => { const v = document.querySelector('video'); return { w: v.videoWidth, h: v.videoHeight }; });
console.log('video element:', video);
for (const k of ['Latência estimada (ms)', 'RTT (ms)', 'FPS', 'Resolução', 'Bitrate (kbps)', 'Dados recebidos', 'Pacotes perdidos', 'Rota ICE', 'Codec', 'Tempo até 1º quadro (ms)', 'Estado']) console.log(`  ${k}: ${kv[k]}`);
await viewer.screenshot({ path: `${process.env.OUT ?? "/tmp"}/05-webrtc.png`, fullPage: true });
// camera switching UI
await viewer.waitForSelector('.pill:has-text("câmera: traseira")');
await viewer.click('button:has-text("Alternar frente/verso")');
await viewer.waitForSelector('.pill:has-text("câmera: frontal")');
await viewer.click('button:has-text("Traseira")');
await viewer.waitForSelector('.pill:has-text("câmera: traseira")');
console.log('camera switch UI: traseira -> frontal -> traseira OK; frontal button enabled:', await viewer.locator('button:has-text("Frontal")').isEnabled());
await viewer.click('button:has-text("Encerrar sessão")');
await viewer.waitForSelector('#media-status[data-status=ended]', { timeout: 10000 });
const sessions = await fetch(`${BASE}/v1/families/${reg.familyId}/media-sessions`, { headers: { authorization: `Bearer ${reg.accessToken}` } }).then(j);
const s0 = sessions.sessions[0];
console.log('stored session:', s0.status, s0.endedBy, 'viewer stats fps=', s0.stats?.viewer?.fps, 'kbps=', s0.stats?.viewer?.bitrateKbps, 'route=', s0.stats?.viewer?.route);
console.log(errs.length ? 'ERRORS ' + errs.join(' | ') : 'no console errors');
ws.close(); await browser.close();
