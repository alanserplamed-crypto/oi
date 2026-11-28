// Core: API client (access/refresh tokens in sessionStorage), realtime socket, tiny DOM helpers.
const S = sessionStorage;
export const state = { me: null, access: S.getItem('access'), refresh: S.getItem('refresh') };

export class ApiError extends Error { constructor(status, code, body) { super(`${status} ${code}`); this.status = status; this.code = code; this.body = body; } }

let refreshing = null;
async function doRefresh() {
  refreshing ??= (async () => {
    try {
      const r = await fetch('/v1/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: state.refresh }) });
      if (!r.ok) { logout(false); throw new ApiError(401, 'session_expired'); }
      setSession(await r.json());
    } finally { refreshing = null; }
  })();
  return refreshing;
}
export function setSession(r) { state.access = r.accessToken; state.refresh = r.refreshToken; S.setItem('access', r.accessToken); S.setItem('refresh', r.refreshToken); }
export function logout(navigate = true) { S.clear(); state.access = state.refresh = state.me = null; rt.stop(); if (navigate) location.hash = '#/login'; }

export async function api(method, path, body, { raw = false, retry = true } = {}) {
  const headers = {};
  if (body !== undefined && !(body instanceof Blob)) headers['content-type'] = 'application/json';
  if (state.access) headers.authorization = `Bearer ${state.access}`;
  const r = await fetch(path, { method, headers, body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body) });
  if (r.status === 401 && retry && state.refresh) { await doRefresh(); return api(method, path, body, { raw, retry: false }); }
  if (raw) { if (!r.ok) throw new ApiError(r.status, 'http_error'); return r; }
  const text = await r.text();
  const data = text ? JSON.parse(text) : {};
  if (!r.ok) throw new ApiError(r.status, data.error ?? 'error', data);
  return data;
}

// ---- realtime ----
class Realtime {
  listeners = new Set(); ws = null; stopped = true; backoff = 1000; connected = false; log = [];
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(m) { for (const fn of this.listeners) { try { fn(m); } catch (e) { console.error(e); } } }
  start() { if (!this.stopped) return; this.stopped = false; this.connect(); }
  stop() { this.stopped = true; this.ws?.close(); }
  send(m) { if (this.ws?.readyState === 1) { this.ws.send(JSON.stringify(m)); return true; } return false; }
  async connect() {
    if (this.stopped) return;
    try {
      const { ticket } = await api('POST', '/v1/ws-ticket');
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/v1/ws?ticket=${encodeURIComponent(ticket)}`);
      this.ws = ws;
      ws.onopen = () => { this.connected = true; this.backoff = 1000; this.note('conectado'); this.emit({ type: '_rt', connected: true }); this.ping = setInterval(() => this.send({ type: 'ping' }), 25000); };
      ws.onmessage = (e) => this.emit(JSON.parse(e.data));
      ws.onclose = (e) => { clearInterval(this.ping); this.connected = false; this.note(`desconectado (${e.code})`); this.emit({ type: '_rt', connected: false }); this.retry(); };
    } catch (e) { this.note('falha: ' + e.message); this.retry(); }
  }
  retry() { if (this.stopped) return; setTimeout(() => this.connect(), this.backoff); this.backoff = Math.min(this.backoff * 2, 30000); }
  note(s) { this.log.unshift(`${new Date().toLocaleTimeString()} ${s}`); this.log.length = Math.min(this.log.length, 50); }
}
export const rt = new Realtime();

// ---- DOM ----
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
export const $ = (sel) => document.querySelector(sel);
export function mount(...nodes) { const m = $('#app'); m.replaceChildren(...nodes.flat(Infinity).filter((n) => n != null && n !== false)); return m; }
export function ago(iso) {
  if (!iso) return 'nunca';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return `${Math.max(0, Math.round(s))}s atrás`; if (s < 3600) return `${Math.round(s / 60)} min atrás`;
  if (s < 86400) return `${Math.round(s / 3600)} h atrás`; return new Date(iso).toLocaleString();
}
export const fmtBytes = (n) => n == null ? '-' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`;
export const fmtTime = (iso) => iso ? new Date(iso).toLocaleString() : '-';
export function toast(msg, kind = '') {
  const t = h('div', { class: `card ${kind}`, style: { position: 'fixed', right: '16px', bottom: '16px', zIndex: 9999, maxWidth: '420px', boxShadow: '0 4px 16px #0003' } }, msg);
  document.body.append(t); setTimeout(() => t.remove(), 5000);
}
export async function guard(fn) { try { return await fn(); } catch (e) { toast(`Erro: ${e.code ?? e.message}${e.body?.message ? ' — ' + e.body.message : ''}`, 'bad'); console.error(e); return null; } }
export function table(cols, rows) {
  return h('div', { class: 'tbl' }, h('table', {}, h('thead', {}, h('tr', {}, cols.map((c) => h('th', {}, c[0])))),
    h('tbody', {}, rows.length ? rows.map((r) => h('tr', {}, cols.map((c) => h('td', {}, c[1](r))))) : h('tr', {}, h('td', { colspan: cols.length, class: 'muted' }, 'Nenhum registro')))));
}
export function perms(p) { return Object.entries(p ?? {}).map(([k, v]) => h('span', { class: `pill ${v === true ? 'ok' : v === false ? 'bad' : ''}` }, `${v === true ? '✓' : v === false ? '✗' : '•'} ${k}${typeof v === 'string' ? ': ' + v : ''}`)); }
export function dialog(title, body, actions) {
  const d = h('dialog', {}, h('h3', {}, title), body, h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '10px' } }, ...actions(() => d.close()), h('button', { class: 'sec', onclick: () => d.close() }, 'Cancelar')));
  document.body.append(d); d.addEventListener('close', () => d.remove()); d.showModal(); return d;
}
