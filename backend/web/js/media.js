import { api, guard, h, rt, toast } from './core.js';

export const STATUS_LABEL = { requested: 'aguardando aceite no celular', accepted: 'aceita — conectando', active: '● ao vivo', interrupted: 'interrompida — reconectando',
  ended: 'encerrada', declined: 'recusada', expired: 'expirada', failed: 'falhou' };
export const CATEGORY_LABEL = { voluntary: 'voluntária', network: 'falha de conexão', system: 'sistema operacional', policy: 'regra da plataforma', error: 'erro', other: 'outro' };
const DEVICE_STATE_LABEL = { connecting: 'conectando', live: 'transmitindo', reconnecting: 'reconectando', capture_paused: 'captura pausada', device_resumed: 'reconectou ao servidor' };
export const pillClass = (st) => st === 'active' ? 'ok' : ['failed', 'declined', 'expired'].includes(st) ? 'bad' : st === 'ended' ? '' : 'warn';
const fmtDur = (ms) => ms == null ? '-' : ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;

/**
 * WebRTC viewer for an authorised live session. The browser is the offerer with recv-only transceivers;
 * the Android device answers and attaches its camera / microphone / MediaProjection tracks.
 * Diagnostics come from RTCPeerConnection.getStats() (viewer side) + device-side stats relayed by the server.
 */
const FINAL = ['ended', 'declined', 'expired', 'failed'];
const CONNECTED = ['accepted', 'active', 'interrupted'];

/**
 * Reconnection strategy (the viewer is always the offerer):
 *  - pc "disconnected" for 4 s  -> ICE restart on the same peer connection (same generation);
 *  - pc "failed" / realtime channel back / device resumed with a dead pc -> brand-new peer connection (new generation);
 *    the device keeps capturing (no new consent needed) and rebuilds only its peer connection.
 * Every SDP/ICE message carries `gen`, so late messages from an old peer connection are ignored on both sides.
 * Retries continue while the server says the session is live; the server ends it after its grace period.
 */
export class MediaViewer {
  constructor(fid, did, kind, options, ui) {
    Object.assign(this, { fid, did, kind, options, ui });
    this.pendingIce = []; this.stateChanges = []; this.samples = []; this.prev = null; this.t0 = performance.now();
    this.gen = 0; this.attempts = 0; this.rebuilds = 0; this.status = null; this.closed = false;
  }

  log(s) { this.ui.log(`${((performance.now() - this.t0) / 1000).toFixed(2)}s ${s}`); }

  async start() {
    // Listen BEFORE the POST: a fast device can accept before the POST response arrives (messages are buffered until the id is known).
    const early = [];
    this.off = rt.on((m) => { if (this.id) this.onMessage(m).catch((e) => this.log('erro: ' + e.message)); else early.push(m); });
    let s;
    try { s = await api('POST', `/v1/families/${this.fid}/devices/${this.did}/media-sessions`, { kind: this.kind, options: this.options }); }
    catch (e) { this.off(); throw e; }
    this.iceServers = s.iceServers;
    this.setStatus('requested');
    this.id = s.id;
    this.log(`sessão ${s.id.slice(0, 8)} solicitada; aguardando ACEITE no dispositivo (até 60 s)`);
    for (const m of early) await this.onMessage(m).catch((e) => this.log('erro: ' + e.message));
  }

  /** Reattach to a session that is still live on the server (panel reloaded, tab reopened). */
  attach(session, iceServers) {
    this.id = session.id; this.iceServers = iceServers;
    this.log(`retomando sessão ${session.id.slice(0, 8)} (${session.status})`);
    this.setStatus(session.status, session);
    this.listen();
    if (CONNECTED.includes(session.status)) this.newPeer('painel recarregado');
    void this.sync();
  }

  /** Re-reads the server state once our listener is active (changes between the first read and subscribing would be lost). */
  async sync() {
    const r = await api('GET', `/v1/families/${this.fid}/devices/${this.did}/media-sessions/live`).catch(() => null);
    if (this.closed || !r) return;
    if (r.session?.id === this.id) { if (r.session.status !== this.status) this.setStatus(r.session.status, r.session); }
    else if (!r.session) { this.log('a sessão já terminou no servidor'); this.cleanup({ status: 'ended' }); }
  }

  listen() { this.off = rt.on((m) => this.onMessage(m).catch((e) => this.log('erro: ' + e.message))); }

  setStatus(status, info = {}) { this.status = status; this.ui.status(status, info); }

  live() { return !this.closed && CONNECTED.includes(this.status); }
  peerOk() { return this.pc && !this.offerPending && ['connected', 'connecting', 'new'].includes(this.pc.connectionState); }

  async onMessage(m) {
    if (m.type === '_rt') {
      if (m.connected && this.live() && this.offerPending) this.newPeer('canal de tempo real conectado');
      else if (m.connected && this.live() && !this.peerOk()) this.scheduleRebuild('canal de tempo real reconectado');
      if (!m.connected && this.id) this.log('canal de tempo real caiu; a mídia pode continuar fluindo (P2P)');
      return;
    }
    if (m.sessionId !== this.id) return;
    if (m.type === 'media') {
      this.log(`status: ${m.status}${m.cause ? ' — ' + (m.causeLabel ?? m.cause) : ''}${m.label ? ' — ' + m.label : m.reason ? ' (' + m.reason + ')' : ''}`);
      this.setStatus(m.status, m);
      if (m.status === 'accepted' && !this.pc) { this.tAccepted = performance.now(); this.newPeer('aceite'); }
      if (m.status === 'active' && m.resumed && !this.peerOk()) this.scheduleRebuild('sessão retomada');
      if (FINAL.includes(m.status)) this.cleanup(m);
    } else if (m.type === 'media_state') {
      this.ui.deviceState(m);
      if (m.state === 'device_resumed' && !this.peerOk()) this.scheduleRebuild('dispositivo reconectou');
      if (m.state === 'reconnecting' && m.cause === 'network_changed') this.restartIce('dispositivo trocou de rede');
    } else if (m.type === 'signal') {
      const d = m.data;
      if (d.sdp) {
        if (d.sdp.gen != null && d.sdp.gen !== this.gen) return this.log(`answer de geração antiga ignorada (${d.sdp.gen})`);
        await this.pc.setRemoteDescription({ type: d.sdp.type, sdp: d.sdp.sdp }); this.log(`answer recebida (geração ${this.gen})`);
        for (const c of this.pendingIce.splice(0)) await this.pc.addIceCandidate(c).catch((e) => this.log('ICE erro ' + e));
      } else if (d.controlResult) {
        const r = d.controlResult;
        this.log(`controle ${r.action}: ${r.ok ? 'ok' : 'falhou (' + r.error + ')'} · câmera atual: ${r.facing ?? '-'} · disponíveis: ${(r.available ?? []).join(', ') || '-'}`);
        this.ui.camera(r);
      } else if (d.requestIceRestart) this.restartIce('pedido do dispositivo');
      else if (d.candidate) {
        if (d.gen != null && d.gen !== this.gen) return;
        if (this.pc?.remoteDescription) await this.pc.addIceCandidate(d.candidate).catch((e) => this.log('ICE erro ' + e)); else this.pendingIce.push(d.candidate);
      }
    } else if (m.type === 'media_stats') { this.deviceStats = m.stats; this.ui.deviceStats(m.stats); }
    else if (m.type === 'error') this.log('erro do servidor: ' + m.error);
  }

  /** New RTCPeerConnection + offer. The device answers on a fresh peer connection while its capture keeps running. */
  async newPeer(why) {
    if (this.closed) return;
    clearTimeout(this.rebuildTimer); clearTimeout(this.discTimer);
    if (this.pc) { this.pc.onconnectionstatechange = null; this.pc.close(); this.rebuilds++; }
    const gen = this.gen = Date.now(); // monotonic across reloads, unique per peer connection
    this.pendingIce = [];
    this.log(`nova conexão de mídia (geração ${gen}): ${why}`);
    const pc = this.pc = new RTCPeerConnection({ iceServers: this.iceServers });
    if (this.kind !== 'microphone') pc.addTransceiver('video', { direction: 'recvonly' });
    if (this.kind === 'microphone' || this.options?.withAudio) pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.onicecandidate = (e) => { if (e.candidate && this.gen === gen) rt.send({ type: 'signal', sessionId: this.id, data: { candidate: e.candidate.toJSON(), gen } }); };
    pc.onconnectionstatechange = () => this.onPcState(pc);
    pc.oniceconnectionstatechange = () => this.ui.conn(pc.connectionState, pc.iceConnectionState);
    // One stream per peer connection: ontrack fires per track (video, audio) and the device's senders have no stream ids.
    const stream = new MediaStream();
    pc.ontrack = (e) => {
      this.log(`faixa recebida: ${e.track.kind}`);
      stream.addTrack(e.track);
      if (!this.el) {
        this.el = this.ui.mediaEl(this.kind);
        this.el.onloadeddata = () => { if (!this.tFirstFrame) { this.tFirstFrame = performance.now(); this.log(`primeiro quadro/áudio: ${Math.round(this.tFirstFrame - (this.tAccepted ?? this.t0))} ms após o aceite`); } };
      }
      if (this.el.srcObject !== stream) this.el.srcObject = stream;
      this.el.play().catch((err) => { if (err.name !== 'AbortError') this.log('reprodução bloqueada pelo navegador: ' + err.name); });
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    // If the realtime socket isn't open (e.g. right after a page reload) the offer is lost: rebuild once it connects.
    this.offerPending = !rt.send({ type: 'signal', sessionId: this.id, data: { sdp: { type: offer.type, sdp: offer.sdp, gen } } });
    this.log(this.offerPending ? 'canal de tempo real indisponível; a offer será refeita quando ele conectar' : 'offer enviada');
    this.statsTimer ??= setInterval(() => this.collect(), 1000);
  }

  onPcState(pc) {
    if (pc !== this.pc) return;
    const st = pc.connectionState;
    this.stateChanges.push([Date.now(), st]);
    this.log(`conexão: ${st}`);
    this.ui.conn(st, pc.iceConnectionState);
    clearTimeout(this.discTimer);
    if (st === 'connected') { this.attempts = 0; clearTimeout(this.rebuildTimer); }
    else if (st === 'disconnected') this.discTimer = setTimeout(() => { if (this.pc === pc && pc.connectionState === 'disconnected') this.restartIce('desconectado por 4 s'); }, 4000);
    else if (st === 'failed') this.scheduleRebuild('conexão de mídia falhou');
  }

  async restartIce(why) {
    if (!this.live() || !this.pc || this.pc.signalingState !== 'stable') return this.scheduleRebuild(why);
    this.log(`reinício de ICE: ${why}`);
    const offer = await this.pc.createOffer({ iceRestart: true });
    await this.pc.setLocalDescription(offer);
    if (!rt.send({ type: 'signal', sessionId: this.id, data: { sdp: { type: offer.type, sdp: offer.sdp, gen: this.gen } } })) this.offerPending = true;
    // if ICE restart doesn't bring it back, fall back to a new peer connection
    const pc = this.pc;
    clearTimeout(this.rebuildTimer);
    this.rebuildTimer = setTimeout(() => { if (this.pc === pc && pc.connectionState !== 'connected') this.scheduleRebuild('reinício de ICE sem sucesso'); }, 8000);
  }

  scheduleRebuild(why) {
    if (!this.live()) return;
    clearTimeout(this.rebuildTimer);
    const delay = Math.min(1000 * 2 ** this.attempts, 8000);
    this.attempts++;
    this.log(`reconectando em ${delay} ms (tentativa ${this.attempts}): ${why}`);
    this.rebuildTimer = setTimeout(() => { if (rt.connected) this.newPeer(why); else this.scheduleRebuild('aguardando canal de tempo real'); }, delay);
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
    if (this.prev && bytes >= this.prev.bytes) o.kbps = Math.round(((bytes - this.prev.bytes) * 8) / ((now - this.prev.t) / 1000) / 1000);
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
      framesDropped: o.framesDropped ?? null, freezes: o.freezes ?? null, route: o.route ?? null, codec: o.codec ?? null, disconnects: reconnects, peerRebuilds: this.rebuilds,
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
    this.cleanup({ status: 'ended', endedBy: 'viewer' });
  }

  /** Leaves the page without ending the session (the server keeps it for the grace period; reopening resumes it). */
  detach() { this.closed = true; clearInterval(this.statsTimer); clearTimeout(this.rebuildTimer); clearTimeout(this.discTimer); this.pc?.close(); this.pc = null; this.off?.(); }

  cleanup(info) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.statsTimer); clearTimeout(this.rebuildTimer); clearTimeout(this.discTimer);
    if (this.summary && this.id) api('POST', `/v1/families/${this.fid}/media-sessions/${this.id}/stats`, this.summary).catch(() => {});
    this.pc?.close(); this.pc = null; this.off?.();
    if (info?.status && this.status !== info.status) this.setStatus(info.status, info);
    this.ui.ended(info);
  }
}

/** Builds the viewer UI block and returns {el, start}. */
export function mediaPanel(fid, did, onDone) {
  const kind = h('select', {}, h('option', { value: 'camera' }, 'Câmera'), h('option', { value: 'microphone' }, 'Microfone'), h('option', { value: 'screen' }, 'Compartilhamento de tela'));
  const facing = h('select', {}, h('option', { value: 'back' }, 'traseira'), h('option', { value: 'front' }, 'frontal'));
  const withAudio = h('input', { type: 'checkbox' });
  const maxWidth = h('select', {}, [640, 960, 1280].map((w) => h('option', { value: w }, `${w}px`)));
  const fps = h('select', {}, [15, 24, 30].map((f) => h('option', { value: f }, `${f} fps`)));
  const videoBox = h('div'), statsBox = h('div', { class: 'kv' }), devBox = h('div', { class: 'kv' }), logBox = h('pre', {}, ''), statusEl = h('span', { class: 'pill', id: 'media-status' }, 'inativo'), connEl = h('span', { class: 'pill' }, '-');
  const stateBox = h('div', { class: 'kv', id: 'media-state' });
  const sessionInfo = { id: null, acceptedAt: null, interruptedAt: null, interruptedMs: 0, interruptions: 0, cause: null, device: null, status: null, final: null };
  const renderState = () => {
    const si = sessionInfo, now = Date.now();
    const intr = si.interruptedMs + (si.interruptedAt ? now - si.interruptedAt : 0);
    stateBox.replaceChildren(...Object.entries({
      'Sessão': si.id ? si.id.slice(0, 8) : '-', 'Estado no servidor': si.status ? STATUS_LABEL[si.status] ?? si.status : '-',
      'Motivo da interrupção': si.status === 'interrupted' ? `${si.causeLabel ?? si.cause ?? '-'}${si.graceUntil ? ` · encerra em ${Math.max(0, Math.round((si.graceUntil - now) / 1000))} s se não voltar` : ''}` : null,
      'Mídia neste navegador': si.media ? ({ connected: '● recebendo', connecting: 'conectando', new: 'conectando', disconnected: '⚠ sem imagem — reconectando', failed: '⚠ conexão caiu — reconectando', closed: 'fechada' }[si.media] ?? si.media) : '-',
      'Celular informa': si.device ? `${DEVICE_STATE_LABEL[si.device.state] ?? si.device.state}${si.device.cause ? ' — ' + (si.device.causeLabel ?? si.device.cause) : ''}` : '-',
      'Duração': si.acceptedAt ? fmtDur((si.endedAt ?? now) - si.acceptedAt) : '-', 'Interrupções': `${si.interruptions} (${fmtDur(intr)})`,
      'Encerramento': si.final ? `${si.final.label ?? si.final.reason ?? si.final.status} · ${CATEGORY_LABEL[si.final.category] ?? si.final.category ?? '-'} · por ${si.final.endedBy ?? '-'}` : null,
    }).filter(([, v]) => v != null).flatMap(([k, v]) => [h('b', {}, k), h('span', { 'data-k': k }, String(v))]));
  };
  const tick = setInterval(() => { if (!document.body.contains(stateBox)) return clearInterval(tick); if (sessionInfo.status) renderState(); }, 1000);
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
    status: (s, info = {}) => {
      statusEl.textContent = STATUS_LABEL[s] ?? s; statusEl.dataset.status = s; statusEl.className = `pill ${pillClass(s)}`;
      const si = sessionInfo;
      if (si.status !== s && s === 'interrupted') { si.interruptedAt = Date.now(); si.interruptions++; si.graceUntil = info.graceSeconds ? Date.now() + info.graceSeconds * 1000 : null; }
      if (si.status === 'interrupted' && s !== 'interrupted' && si.interruptedAt) { si.interruptedMs += Date.now() - si.interruptedAt; si.interruptedAt = null; si.graceUntil = null; }
      if (s === 'accepted' && !si.acceptedAt) si.acceptedAt = Date.now();
      if (info.acceptedAt) si.acceptedAt = new Date(info.acceptedAt).getTime();
      if (info.interruptions != null) { si.interruptions = info.interruptions; si.interruptedMs = info.interruptedMs ?? 0; si.interruptedAt = info.interruptedAt ? new Date(info.interruptedAt).getTime() : null; }
      if (info.interruptionLabel) si.causeLabel = info.interruptionLabel;
      if (info.cause) { si.cause = info.cause; si.causeLabel = info.causeLabel ?? info.cause; }
      if (info.liveState?.state) si.device = info.liveState;
      if (FINAL.includes(s)) { si.final = info; si.endedAt = Date.now(); if (si.interruptedAt) { si.interruptedMs += Date.now() - si.interruptedAt; si.interruptedAt = null; } }
      si.status = s; renderState();
    },
    deviceState: (m) => { sessionInfo.device = m; renderState(); },
    conn: (c, i) => { connEl.textContent = `${c} / ice ${i}`; statusEl.dataset.media = c; sessionInfo.media = c; renderState(); },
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
    ended: (info) => {
      startBtn.disabled = false; stopBtn.disabled = true; setCamButtons(null); camRow.style.display = 'none';
      // the global notice in app.js already tells the guardian why it stopped
      onDone?.();
    },
  };
  const resetInfo = (id) => Object.assign(sessionInfo, { id, media: null, acceptedAt: null, interruptedAt: null, interruptedMs: 0, interruptions: 0, cause: null, causeLabel: null, device: null, status: null, final: null, endedAt: null, graceUntil: null });
  startBtn.onclick = async () => {
    logBox.textContent = ''; videoBox.replaceChildren(); statsBox.replaceChildren(); devBox.replaceChildren();
    viewer = new MediaViewer(fid, did, kind.value, { facing: facing.value, withAudio: withAudio.checked, maxWidth: Number(maxWidth.value), fps: Number(fps.value) }, ui);
    resetInfo(null);
    startBtn.disabled = true; stopBtn.disabled = false;
    try { await viewer.start(); sessionInfo.id = viewer.id; renderState(); } catch (e) { ui.log('falha: ' + (e.code ?? e.message) + (e.code === 'device_offline' ? ' — dispositivo precisa estar online' : '')); ui.status('erro'); ui.ended(); }
  };
  // Any guardian with media scope can end the live session remotely, even one requested by someone else.
  let foreign = null;
  stopBtn.onclick = () => viewer ? viewer.stop() : foreign && guard(async () => { await api('POST', `/v1/families/${fid}/media-sessions/${foreign}/end`, { reason: 'ended_by_viewer' }); });
  // Real state after a reload: reattach to our own live session, or show someone else's.
  guard(async () => {
    const { session, iceServers } = await api('GET', `/v1/families/${fid}/devices/${did}/media-sessions/live`);
    if (!session) return;
    resetInfo(session.id);
    if (session.requestedByMe) {
      viewer = new MediaViewer(fid, did, session.kind, session.options ?? {}, ui);
      startBtn.disabled = true; stopBtn.disabled = false;
      viewer.attach(session, iceServers);
    } else {
      foreign = session.id; startBtn.disabled = true; stopBtn.disabled = false;
      ui.status(session.status, session);
      ui.log(`sessão de ${session.requestedBy ?? 'outro responsável'} em andamento (${session.kind}); você pode encerrá-la`);
      const offF = rt.on((m) => {
        if (m.type !== 'event' || m.event.kind !== 'media_session' || m.event.sessionId !== foreign) return;
        ui.status(m.event.status, m.event);
        if (FINAL.includes(m.event.status)) { offF(); foreign = null; ui.ended(m.event); }
      });
      const again = (await api('GET', `/v1/families/${fid}/devices/${did}/media-sessions/live`)).session;
      if (again?.id === foreign && again.status !== session.status) ui.status(again.status, again);
      else if (!again) { offF(); foreign = null; ui.ended({ status: 'ended' }); }
    }
  });
  window.addEventListener('hashchange', () => viewer?.detach(), { once: true });
  const el = h('div', { class: 'card' }, h('h3', {}, '🎥 Sessão ao vivo autorizada (WebRTC)'),
    h('p', { class: 'muted' }, 'O dispositivo exibe um pedido que precisa ser ACEITO pela pessoa que está com ele; durante a sessão há notificação permanente com botão "Encerrar" e o indicador de privacidade do Android. Tela: o Android também exige confirmação do sistema.'),
    h('div', { class: 'row' }, 'Tipo', kind, 'Câmera', facing, h('label', { style: { display: 'inline' } }, withAudio, ' com áudio'), 'Largura máx.', maxWidth, fps, startBtn, stopBtn, statusEl, connEl),
    camRow,
    h('h3', {}, 'Estado real da transmissão'), stateBox,
    h('div', { class: 'grid' }, h('div', {}, videoBox), h('div', {}, h('h3', {}, 'Diagnóstico (navegador)'), statsBox, h('h3', {}, 'Diagnóstico (dispositivo)'), devBox)),
    h('details', { open: true }, h('summary', {}, 'Log da sessão'), logBox));
  return el;
}
