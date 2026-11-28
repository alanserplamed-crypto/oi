import { api, h, rt, toast } from './core.js';

/**
 * WebRTC viewer for an authorised live session. The browser is the offerer with recv-only transceivers;
 * the Android device answers and attaches its camera / microphone / MediaProjection tracks.
 * Diagnostics come from RTCPeerConnection.getStats() (viewer side) + device-side stats relayed by the server.
 */
export class MediaViewer {
  constructor(fid, did, kind, options, ui) {
    Object.assign(this, { fid, did, kind, options, ui });
    this.pendingIce = []; this.stateChanges = []; this.samples = []; this.prev = null; this.t0 = performance.now();
  }

  log(s) { this.ui.log(`${((performance.now() - this.t0) / 1000).toFixed(2)}s ${s}`); }

  async start() {
    const s = await api('POST', `/v1/families/${this.fid}/devices/${this.did}/media-sessions`, { kind: this.kind, options: this.options });
    this.id = s.id; this.iceServers = s.iceServers;
    this.log(`sessão ${s.id.slice(0, 8)} solicitada; aguardando ACEITE no dispositivo (até 60 s)`);
    this.ui.status('aguardando aceite no dispositivo');
    this.off = rt.on((m) => this.onMessage(m));
  }

  async onMessage(m) {
    if (m.sessionId !== this.id) return;
    if (m.type === 'media') {
      this.log(`status: ${m.status}${m.reason ? ' (' + m.reason + ')' : ''}`);
      this.ui.status(m.status);
      if (m.status === 'accepted') { this.tAccepted = performance.now(); await this.negotiate(); }
      if (['ended', 'declined', 'expired', 'failed'].includes(m.status)) this.cleanup(false);
    } else if (m.type === 'signal') {
      const d = m.data;
      if (d.sdp) { await this.pc.setRemoteDescription(d.sdp); this.log('answer recebida'); for (const c of this.pendingIce.splice(0)) await this.pc.addIceCandidate(c).catch((e) => this.log('ICE erro ' + e)); }
      else if (d.controlResult) {
        const r = d.controlResult;
        this.log(`controle ${r.action}: ${r.ok ? 'ok' : 'falhou (' + r.error + ')'} · câmera atual: ${r.facing ?? '-'} · disponíveis: ${(r.available ?? []).join(', ') || '-'}`);
        this.ui.camera(r);
      }
      else if (d.candidate) { if (this.pc.remoteDescription) await this.pc.addIceCandidate(d.candidate).catch((e) => this.log('ICE erro ' + e)); else this.pendingIce.push(d.candidate); }
    } else if (m.type === 'media_stats') { this.deviceStats = m.stats; this.ui.deviceStats(m.stats); }
    else if (m.type === 'error') this.log('erro do servidor: ' + m.error);
  }

  async negotiate() {
    const pc = this.pc = new RTCPeerConnection({ iceServers: this.iceServers });
    if (this.kind !== 'microphone') pc.addTransceiver('video', { direction: 'recvonly' });
    if (this.kind === 'microphone' || this.options.withAudio) pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.onicecandidate = (e) => { if (e.candidate) rt.send({ type: 'signal', sessionId: this.id, data: { candidate: e.candidate.toJSON() } }); };
    pc.onconnectionstatechange = () => { this.stateChanges.push([Date.now(), pc.connectionState]); this.log(`conexão: ${pc.connectionState}`); this.ui.conn(pc.connectionState, pc.iceConnectionState); };
    pc.oniceconnectionstatechange = () => this.ui.conn(pc.connectionState, pc.iceConnectionState);
    // One stream per session: ontrack fires per track (video, audio) and the device's senders have no stream ids.
    this.stream = new MediaStream();
    pc.ontrack = (e) => {
      this.log(`faixa recebida: ${e.track.kind}`);
      this.stream.addTrack(e.track);
      if (!this.el) {
        this.el = this.ui.mediaEl(this.kind);
        this.el.srcObject = this.stream;
        this.el.onloadeddata = () => { if (!this.tFirstFrame) { this.tFirstFrame = performance.now(); this.log(`primeiro quadro/áudio: ${Math.round(this.tFirstFrame - this.tAccepted)} ms após o aceite`); } };
      }
      this.el.play().catch((err) => { if (err.name !== 'AbortError') this.log('reprodução bloqueada pelo navegador: ' + err.name); });
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    rt.send({ type: 'signal', sessionId: this.id, data: { sdp: { type: offer.type, sdp: offer.sdp } } });
    this.log('offer enviada');
    this.statsTimer = setInterval(() => this.collect(), 1000);
  }

  async collect() {
    if (!this.pc) return;
    const rep = await this.pc.getStats();
    const now = performance.now();
    const o = { t: now };
    rep.forEach((s) => {
      if (s.type === 'inbound-rtp' && s.kind === 'video') Object.assign(o, { fps: s.framesPerSecond, width: s.frameWidth, height: s.frameHeight, vBytes: s.bytesReceived, vLost: s.packetsLost, vJitter: s.jitter, framesDropped: s.framesDropped, freezes: s.freezeCount, jbDelay: s.jitterBufferDelay, jbCount: s.jitterBufferEmittedCount, codecId: s.codecId });
      if (s.type === 'inbound-rtp' && s.kind === 'audio') Object.assign(o, { aBytes: s.bytesReceived, aLost: s.packetsLost, aJitter: s.jitter, audioLevel: s.audioLevel, ajbDelay: s.jitterBufferDelay, ajbCount: s.jitterBufferEmittedCount });
      if (s.type === 'candidate-pair' && (s.nominated || s.selected) && s.state === 'succeeded') { o.rtt = s.currentRoundTripTime; o.pairLocal = s.localCandidateId; o.pairRemote = s.remoteCandidateId; o.availIn = s.availableIncomingBitrate; }
    });
    if (o.pairLocal) { const l = rep.get(o.pairLocal), r = rep.get(o.pairRemote); o.route = `${l?.candidateType}/${l?.protocol} ↔ ${r?.candidateType}`; }
    if (o.codecId) o.codec = rep.get(o.codecId)?.mimeType;
    const bytes = (o.vBytes ?? 0) + (o.aBytes ?? 0);
    if (this.prev) o.kbps = Math.round(((bytes - this.prev.bytes) * 8) / ((now - this.prev.t) / 1000) / 1000);
    o.totalBytes = bytes;
    const jb = o.jbCount ? o.jbDelay / o.jbCount : o.ajbCount ? o.ajbDelay / o.ajbCount : null;
    o.playoutDelayMs = jb != null ? Math.round(jb * 1000) : null;
    // Estimated glass-to-glass latency ≈ one-way network (RTT/2) + jitter buffer (+ encode/decode, not measurable here).
    o.latencyMs = o.rtt != null ? Math.round(o.rtt * 500 + (o.playoutDelayMs ?? 0)) : null;
    this.prev = { t: now, bytes };
    this.samples.push(o); if (this.samples.length > 600) this.samples.shift();
    const reconnects = this.stateChanges.filter(([, st]) => st === 'disconnected' || st === 'failed').length;
    const summary = {
      fps: o.fps ?? null, width: o.width ?? null, height: o.height ?? null, bitrateKbps: o.kbps ?? null, totalBytes: bytes,
      rttMs: o.rtt != null ? Math.round(o.rtt * 1000) : null, latencyMs: o.latencyMs, playoutDelayMs: o.playoutDelayMs, packetsLost: (o.vLost ?? 0) + (o.aLost ?? 0),
      framesDropped: o.framesDropped ?? null, freezes: o.freezes ?? null, route: o.route ?? null, codec: o.codec ?? null, disconnects: reconnects,
      setupMs: this.tFirstFrame && this.tAccepted ? Math.round(this.tFirstFrame - this.tAccepted) : null, state: this.pc.connectionState,
    };
    this.summary = summary;
    this.ui.stats(summary);
    if (!this.lastPost || now - this.lastPost > 5000) { this.lastPost = now; api('POST', `/v1/families/${this.fid}/media-sessions/${this.id}/stats`, summary).catch(() => {}); }
  }

  /** Camera sessions: switch front/back on the device without renegotiating (facing omitted = toggle). */
  switchCamera(facing) {
    if (this.kind !== 'camera' || !this.pc) return false;
    this.log(`pedindo troca de câmera${facing ? ' para ' + facing : ''}…`);
    return rt.send({ type: 'signal', sessionId: this.id, data: { control: { action: 'switch_camera', ...(facing ? { facing } : {}) } } });
  }

  async stop() {
    if (this.id) await api('POST', `/v1/families/${this.fid}/media-sessions/${this.id}/end`, { reason: 'ended_by_viewer' }).catch((e) => toast('Erro ao encerrar: ' + e.code));
    this.cleanup(true);
  }

  cleanup(byViewer) {
    clearInterval(this.statsTimer);
    if (this.summary && this.id) api('POST', `/v1/families/${this.fid}/media-sessions/${this.id}/stats`, this.summary).catch(() => {});
    this.pc?.close(); this.pc = null; this.off?.();
    this.ui.ended(byViewer);
  }
}

/** Builds the viewer UI block and returns {el, start}. */
export function mediaPanel(fid, did, onDone) {
  const kind = h('select', {}, h('option', { value: 'camera' }, 'Câmera'), h('option', { value: 'microphone' }, 'Microfone'), h('option', { value: 'screen' }, 'Compartilhamento de tela'));
  const facing = h('select', {}, h('option', { value: 'back' }, 'traseira'), h('option', { value: 'front' }, 'frontal'));
  const withAudio = h('input', { type: 'checkbox' });
  const maxWidth = h('select', {}, [640, 960, 1280].map((w) => h('option', { value: w }, `${w}px`)));
  const fps = h('select', {}, [15, 24, 30].map((f) => h('option', { value: f }, `${f} fps`)));
  const videoBox = h('div'), statsBox = h('div', { class: 'kv' }), devBox = h('div', { class: 'kv' }), logBox = h('pre', {}, ''), statusEl = h('span', { class: 'pill' }, 'inativo'), connEl = h('span', { class: 'pill' }, '-');
  let viewer = null;
  const startBtn = h('button', {}, 'Solicitar sessão'), stopBtn = h('button', { class: 'danger', disabled: true }, 'Encerrar sessão');
  const camLabel = h('span', { class: 'pill' }, 'câmera: -');
  const camBtns = {
    toggle: h('button', { class: 'sec', disabled: true, onclick: () => viewer?.switchCamera() }, '🔄 Alternar frente/verso'),
    front: h('button', { class: 'sec', disabled: true, onclick: () => viewer?.switchCamera('front') }, 'Frontal'),
    back: h('button', { class: 'sec', disabled: true, onclick: () => viewer?.switchCamera('back') }, 'Traseira'),
  };
  const setCamButtons = (r) => {
    const avail = new Set(r?.available ?? []);
    camBtns.toggle.disabled = !r || avail.size < 2;
    camBtns.front.disabled = !r || !avail.has('front') || r.facing === 'front';
    camBtns.back.disabled = !r || !avail.has('back') || r.facing === 'back';
    camLabel.textContent = `câmera: ${r?.facing === 'front' ? 'frontal' : r?.facing === 'back' ? 'traseira' : '-'}`;
    camLabel.className = `pill ${r?.facing ? 'ok' : ''}`;
  };
  const camRow = h('div', { class: 'row', style: { display: 'none' } }, '📷', camLabel, camBtns.toggle, camBtns.front, camBtns.back);
  const kv = (box, o) => box.replaceChildren(...Object.entries(o).flatMap(([k, v]) => [h('b', {}, k), h('span', {}, v == null ? '-' : String(v))]));
  const ui = {
    log: (s) => { logBox.textContent = s + '\n' + logBox.textContent; },
    status: (s) => { statusEl.textContent = s; statusEl.className = `pill ${s === 'accepted' || s === 'active' ? 'ok' : ['declined', 'failed', 'expired'].includes(s) ? 'bad' : 'warn'}`; },
    conn: (c, i) => { connEl.textContent = `${c} / ice ${i}`; },
    // Browsers block autoplay with sound once the click gesture has expired: start muted + explicit "enable sound".
    mediaEl: (k) => {
      const el = k === 'microphone' ? h('audio', { controls: true, autoplay: true }) : h('video', { autoplay: true, playsinline: true, controls: true });
      el.muted = true;
      const unmute = h('button', { onclick: () => { el.muted = false; el.play().catch(() => {}); unmute.remove(); } }, '🔊 Ativar som');
      videoBox.replaceChildren(el, (k === 'microphone' || withAudio.checked) ? unmute : '');
      return el;
    },
    stats: (s) => kv(statsBox, { 'Latência estimada (ms)': s.latencyMs, 'RTT (ms)': s.rttMs, 'Atraso de reprodução (ms)': s.playoutDelayMs, 'FPS': s.fps, 'Resolução': s.width ? `${s.width}×${s.height}` : null,
      'Bitrate (kbps)': s.bitrateKbps, 'Dados recebidos': `${(s.totalBytes / 1048576).toFixed(2)} MB`, 'Pacotes perdidos': s.packetsLost, 'Quadros descartados': s.framesDropped, 'Congelamentos': s.freezes,
      'Rota ICE': s.route, 'Codec': s.codec, 'Desconexões': s.disconnects, 'Tempo até 1º quadro (ms)': s.setupMs, 'Estado': s.state }),
    deviceStats: (s) => kv(devBox, s),
    camera: (r) => { camRow.style.display = ''; if (!r.ok) toast(`Troca de câmera falhou: ${r.error}`); setCamButtons(r); },
    ended: () => { startBtn.disabled = false; stopBtn.disabled = true; setCamButtons(null); camRow.style.display = 'none'; onDone?.(); },
  };
  startBtn.onclick = async () => {
    logBox.textContent = ''; videoBox.replaceChildren(); statsBox.replaceChildren(); devBox.replaceChildren();
    viewer = new MediaViewer(fid, did, kind.value, { facing: facing.value, withAudio: withAudio.checked, maxWidth: Number(maxWidth.value), fps: Number(fps.value) }, ui);
    startBtn.disabled = true; stopBtn.disabled = false;
    try { await viewer.start(); } catch (e) { ui.log('falha: ' + (e.code ?? e.message) + (e.code === 'device_offline' ? ' — dispositivo precisa estar online' : '')); ui.status('erro'); ui.ended(); }
  };
  stopBtn.onclick = () => viewer?.stop();
  const el = h('div', { class: 'card' }, h('h3', {}, '🎥 Sessão ao vivo autorizada (WebRTC)'),
    h('p', { class: 'muted' }, 'O dispositivo exibe um pedido que precisa ser ACEITO pela pessoa que está com ele; durante a sessão há notificação permanente com botão "Encerrar" e o indicador de privacidade do Android. Tela: o Android também exige confirmação do sistema.'),
    h('div', { class: 'row' }, 'Tipo', kind, 'Câmera', facing, h('label', { style: { display: 'inline' } }, withAudio, ' com áudio'), 'Largura máx.', maxWidth, fps, startBtn, stopBtn, statusEl, connEl),
    camRow,
    h('div', { class: 'grid' }, h('div', {}, videoBox), h('div', {}, h('h3', {}, 'Diagnóstico (navegador)'), statsBox, h('h3', {}, 'Diagnóstico (dispositivo)'), devBox)),
    h('details', { open: true }, h('summary', {}, 'Log da sessão'), logBox));
  return el;
}
