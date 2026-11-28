import { api, h, mount, table, ago, fmtTime, perms, guard, toast, rt, dialog } from './core.js';
import { mediaPanel } from './media.js';

const TESTS = [
  ['ping', 'Conexão (ping)', 'Ida e volta pelo canal em tempo real'],
  ['self_test', 'Autodiagnóstico', 'Permissões, sensores, câmera/microfone disponíveis, rede, bateria, versão'],
  ['locate', 'Localização agora', 'Requer permissão de localização e regra "compartilhar localização" ativa'],
  ['ring', 'Tocar alarme', 'Toca 15 s no volume de alarme + notificação visível'],
  ['message', 'Mensagem', 'Notificação no dispositivo', { text: 'Mensagem de teste do laboratório' }],
  ['upload_logs', 'Enviar logs técnicos', 'O dispositivo envia o buffer de logs agora'],
  ['sync_policy', 'Sincronizar regras', 'Baixa e aplica a versão mais recente das regras'],
  ['lock_now', 'Pausar dispositivo', 'Tela de pausa (exceto apps essenciais)'],
  ['unlock', 'Liberar dispositivo', 'Remove a pausa local'],
];

export async function deviceView(fid, did) {
  const { devices } = await api('GET', `/v1/families/${fid}/devices`);
  const d = devices.find((x) => x.id === did);
  if (!d) throw Object.assign(new Error('device_not_found'), { code: 'device_not_found' });
  const results = new Map();
  const early = new Map(); // results that arrive before the POST returns (fast devices)
  const resultsBox = h('div');
  const renderResults = () => resultsBox.replaceChildren(table([['Teste', (r) => r.label], ['Enviado', (r) => new Date(r.sentAt).toLocaleTimeString()], ['Entrega', (r) => r.online ? 'tempo real' : 'fila (offline)'],
    ['Status', (r) => h('span', { class: `pill ${r.status === 'done' ? 'ok' : r.status === 'failed' ? 'bad' : 'warn'}` }, r.status)], ['Latência', (r) => r.ms != null ? `${r.ms} ms` : '-'],
    ['Resultado', (r) => r.result ? h('pre', {}, JSON.stringify(r.result, null, 1)) : '']], [...results.values()].reverse()));

  async function run(type, label, payload = {}) {
    const sentAt = performance.now();
    const c = await guard(() => api('POST', `/v1/families/${fid}/devices/${did}/commands`, { type, payload }));
    if (!c) return;
    results.set(c.id, { label, sentAt: Date.now(), t0: sentAt, online: c.deviceOnline, status: c.deviceOnline ? 'enviado' : 'na fila' });
    if (early.has(c.id)) applyResult(early.get(c.id), performance.now());
    renderResults();
  }

  const statusBox = h('div');
  const renderStatus = (x) => statusBox.replaceChildren(h('div', { class: 'kv' },
    h('b', {}, 'Conexão'), h('span', { class: x.online ? 'ok' : 'bad' }, x.online ? '● online' : `○ offline (visto ${ago(x.lastSeenAt)})`),
    h('b', {}, 'Bateria'), x.batteryLevel != null ? `${x.batteryLevel}%${x.charging ? ' ⚡ carregando' : ''}` : '-', h('b', {}, 'Rede'), x.network ?? '-',
    h('b', {}, 'Modelo'), x.model ?? '-', h('b', {}, 'SO'), x.osVersion ?? '-', h('b', {}, 'Versão do app'), x.appVersion ?? '-',
    h('b', {}, 'Regras aplicadas'), `v${x.policyVersion ?? '?'}`, h('b', {}, 'Vinculado em'), fmtTime(x.pairedAt), h('b', {}, 'Último status'), ago(x.statusAt)),
    h('h3', {}, 'Permissões no dispositivo'), h('div', {}, perms(x.permissions)));
  renderStatus(d);

  // location
  const mapEl = h('div', { class: 'map' }), locInfo = h('div', { class: 'muted' });
  let map, marker, line;
  async function loadLocations() {
    const since = new Date(Date.now() - 24 * 3600e3).toISOString();
    const { locations } = await api('GET', `/v1/families/${fid}/devices/${did}/locations?since=${since}`);
    if (!locations.length) { locInfo.textContent = 'Sem localização nas últimas 24 h. Ative "compartilhar localização" nas regras e teste "Localização agora".'; return; }
    const last = locations[0];
    locInfo.textContent = `Última: ${fmtTime(last.recordedAt)} (${ago(last.recordedAt)}) · precisão ${Math.round(last.accuracy ?? 0)} m · ${locations.length} pontos em 24 h`;
    const pts = locations.map((l) => [l.lat, l.lng]);
    if (!map) { map = window.L.map(mapEl).setView(pts[0], 15); window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxZoom: 19 }).addTo(map); }
    marker?.remove(); line?.remove();
    marker = window.L.marker(pts[0]).addTo(map); line = window.L.polyline(pts, { weight: 3 }).addTo(map);
    map.setView(pts[0]);
  }

  const usageBox = h('div');
  const day = h('input', { type: 'date', value: new Date().toISOString().slice(0, 10) });
  async function loadUsage() {
    const u = await api('GET', `/v1/families/${fid}/devices/${did}/usage?day=${day.value}`);
    usageBox.replaceChildren(h('p', {}, `Total: ${Math.round(u.totalSeconds / 60)} min`), table([['App', (a) => a.appLabel ?? a.appId], ['ID', (a) => h('code', {}, a.appId)], ['Tempo', (a) => `${Math.round(a.seconds / 60)} min`]], u.apps));
  }
  day.onchange = () => guard(loadUsage);

  const logsBox = h('div'), logLevel = h('select', {}, h('option', { value: '' }, 'todos'), ['error', 'warn', 'info', 'debug'].map((l) => h('option', { value: l }, l)));
  async function loadLogs() {
    const { logs } = await api('GET', `/v1/families/${fid}/devices/${did}/logs?limit=300${logLevel.value ? '&level=' + logLevel.value : ''}`);
    logsBox.replaceChildren(table([['Recebido', (l) => fmtTime(l.createdAt)], ['No dispositivo', (l) => l.deviceTime ? new Date(l.deviceTime).toLocaleTimeString() : '-'], ['Nível', (l) => h('span', { class: `log-${l.level}` }, l.level)], ['Tag', (l) => l.tag], ['Mensagem', (l) => h('code', {}, l.message)]], logs));
  }
  logLevel.onchange = () => guard(loadLogs);

  function applyResult(e, now) {
    const r = results.get(e.commandId);
    Object.assign(r, { status: e.status, result: e.result, ms: Math.round((e.at ?? now) - r.t0) });
    early.delete(e.commandId);
    renderResults();
    if (e.commandType === 'locate') guard(loadLocations);
    if (e.commandType === 'upload_logs') guard(loadLogs);
  }

  const off = rt.on((m) => {
    if (m.type !== 'event' || m.event.deviceId !== did) return;
    const e = m.event;
    if (e.kind === 'command_result') { if (results.has(e.commandId)) applyResult(e, performance.now()); else early.set(e.commandId, { ...e, at: performance.now() }); }
    if (e.kind === 'device_status') { Object.assign(d, e, { statusAt: new Date().toISOString() }); renderStatus(d); }
    if (e.kind === 'device_online') { d.online = true; renderStatus(d); }
    if (e.kind === 'device_offline') { d.online = false; d.lastSeenAt = new Date().toISOString(); renderStatus(d); }
    if (e.kind === 'location') guard(loadLocations);
    if (e.kind === 'usage_updated') guard(loadUsage);
  });
  window.addEventListener('hashchange', off, { once: true });

  mount(
    h('div', { class: 'row' }, h('a', { href: `#/f/${fid}` }, '← família'), h('h1', { style: { margin: 0 } }, `Laboratório: ${d.name}`), h('span', { class: 'pill' }, d.platform),
      h('button', { class: 'danger', onclick: () => dialog('Desvincular dispositivo?', h('p', {}, 'O token é revogado imediatamente e o app volta à tela de vinculação.'), (close) => [h('button', { class: 'danger', onclick: () => guard(async () => { await api('DELETE', `/v1/families/${fid}/devices/${did}`); close(); location.hash = `#/f/${fid}`; }) }, 'Desvincular')]) }, 'Desvincular')),
    h('div', { class: 'grid' }, h('div', { class: 'card' }, h('h3', {}, 'Status'), statusBox), h('div', { class: 'card' }, h('h3', {}, 'Localização autorizada'), mapEl, locInfo)),
    h('div', { class: 'card' }, h('h3', {}, '🧪 Testes individuais'), h('div', { class: 'row' }, TESTS.map(([t, l, desc, p]) => h('button', { title: desc, onclick: () => run(t, l, p) }, l)),
      h('button', { class: 'sec', onclick: () => { const i = h('input', { placeholder: 'Mensagem para a criança', style: { width: '100%' } }); dialog('Pedir um arquivo', h('div', {}, h('p', { class: 'muted' }, 'A pessoa recebe uma notificação e escolhe (ou não) um arquivo no seletor do sistema.'), i), (close) => [h('button', { onclick: () => guard(async () => { await api('POST', `/v1/families/${fid}/devices/${did}/file-requests`, { message: i.value }); close(); toast('Pedido enviado'); }) }, 'Enviar pedido')]); } }, 'Pedir arquivo…')),
      resultsBox),
    mediaPanel(fid, did, () => {}),
    h('div', { class: 'card' }, h('div', { class: 'row' }, h('h3', { style: { margin: 0 } }, 'Uso de aplicativos'), day), usageBox),
    h('div', { class: 'card' }, h('div', { class: 'row' }, h('h3', { style: { margin: 0 } }, 'Logs técnicos e erros'), logLevel, h('button', { class: 'sec', onclick: () => guard(loadLogs) }, 'Atualizar'), h('button', { class: 'sec', onclick: () => run('upload_logs', 'Enviar logs técnicos') }, 'Pedir upload ao dispositivo')), logsBox),
  );
  renderResults();
  guard(loadLocations); guard(loadUsage); guard(loadLogs);
}
