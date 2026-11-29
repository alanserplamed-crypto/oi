import { api, h, mount, table, ago, fmtTime, perms, guard, toast, rt, state } from './core.js';
import { sessionRows } from './admin.js';

const alertLabel = { sos: '🆘 SOS', time_request: '⏱ Pedido de tempo', geofence_enter: '📍 Chegou', geofence_exit: '📍 Saiu', device_offline: '📴 Desconectado', permission_lost: '⚠ Permissão desativada', tamper: '⚠ Violação', blocked_attempt: '⛔ Bloqueio', low_battery: '🔋 Bateria baixa', media_stopped: '🎥 Transmissão interrompida' };

function qr(text) {
  const q = window.qrcode(0, 'M'); q.addData(text); q.make();
  return h('img', { src: q.createDataURL(6, 8), alt: 'QR de vinculação', width: 220 });
}

let notice = null; // { text, until } survives re-renders triggered by realtime events

export async function familyView(fid) {
  const [{ children }, { devices }, { alerts }] = await Promise.all([api('GET', `/v1/families/${fid}/children`), api('GET', `/v1/families/${fid}/devices`), api('GET', `/v1/families/${fid}/alerts?limit=50`)]);
  const fam = state.me.families.find((f) => f.id === fid);
  const isMember = !!fam;
  const name = h('input', { placeholder: 'Nome do perfil (filho/filha)' });
  const pairBox = h('div');

  const devCard = (d) => h('div', { class: 'card' },
    h('div', { class: 'row' }, h('b', {}, `${d.platform === 'windows' ? '💻' : '📱'} ${d.name}`), h('span', { class: d.online ? 'pill ok' : 'pill' }, d.online ? 'online' : `offline · ${ago(d.lastSeenAt)}`)),
    h('div', { class: 'kv' }, h('b', {}, 'Bateria'), d.batteryLevel != null ? `${d.batteryLevel}%${d.charging ? ' (carregando)' : ''}` : '-', h('b', {}, 'Rede'), d.network ?? '-',
      h('b', {}, 'App / SO'), `${d.appVersion ?? '?'} · ${d.osVersion ?? '?'}`, h('b', {}, 'Regras'), `v${d.policyVersion ?? '?'}`),
    h('div', {}, perms(d.permissions)), h('a', { class: 'btn', href: `#/f/${fid}/d/${d.id}` }, 'Abrir laboratório do dispositivo →'));

  async function pair(c) {
    const r = await guard(() => api('POST', `/v1/families/${fid}/children/${c.id}/pairing-codes`));
    if (!r) return;
    const exp = new Date(r.expiresAt);
    const timer = h('span');
    const tick = setInterval(() => { const s = Math.round((exp - Date.now()) / 1000); timer.textContent = s > 0 ? `expira em ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : 'expirado'; if (s <= 0) clearInterval(tick); }, 500);
    pairBox.replaceChildren(h('div', { class: 'card' }, h('h3', {}, `Vincular dispositivo de ${c.name}`),
      h('div', { class: 'row' }, qr(r.qr), h('div', {}, h('div', { style: { fontSize: '34px', fontFamily: 'monospace', letterSpacing: '4px' } }, `${r.code.slice(0, 4)}-${r.code.slice(4)}`), timer,
        h('p', {}, `Servidor: ${location.origin}`), h('p', { class: 'muted' }, 'No celular: abra o app supervisionado, informe o servidor e o código (ou escaneie o QR com a câmera) e aceite o termo exibido.'),
        h('p', { id: 'pairwait' }, '⏳ aguardando o dispositivo…')))));
  }

  const off = rt.on((m) => {
    if (m.type !== 'event') return;
    const k = m.event.kind;
    if (k === 'device_paired') { notice = { text: `✅ Dispositivo "${m.event.name}" vinculado com sucesso`, until: Date.now() + 60000 }; if (location.hash === `#/f/${fid}`) { off(); familyView(fid); } }
    if (['device_online', 'device_offline', 'alert'].includes(k)) { if (location.hash === `#/f/${fid}`) { off(); familyView(fid); } }
  });
  window.addEventListener('hashchange', off, { once: true });

  const grantsBox = h('div');
  guard(async () => {
    const { grants } = await api('GET', `/v1/families/${fid}/admin-access`);
    grantsBox.replaceChildren(table([['Quando', (g) => fmtTime(g.createdAt)], ['Administrador', (g) => `${g.adminName} <${g.adminEmail}>`], ['Motivo', (g) => g.reason], ['Escopos', (g) => g.scopes.join(', ')],
      ['Situação', (g) => g.active ? h('span', { class: 'pill warn' }, `ativo até ${new Date(g.expiresAt).toLocaleTimeString()}`) : h('span', { class: 'pill' }, g.revokedAt ? 'revogado' : 'expirado')],
      ['', (g) => g.active && isMember ? h('button', { class: 'danger', onclick: () => guard(async () => { await api('DELETE', `/v1/families/${fid}/admin-access/${g.id}`); familyView(fid); }) }, 'Revogar') : '']], grants));
  });
  const sessionsBox = h('div');
  guard(async () => sessionsBox.replaceChildren(sessionRows((await api('GET', `/v1/families/${fid}/media-sessions`)).sessions, false, fid)));
  const auditBox = h('details', {}, h('summary', {}, 'Auditoria da família (inclui ações de administradores)'));
  auditBox.addEventListener('toggle', () => guard(async () => {
    if (auditBox.children.length > 1) return;
    const { entries } = await api('GET', `/v1/families/${fid}/audit`);
    auditBox.append(table([['Quando', (e) => fmtTime(e.createdAt)], ['Ator', (e) => `${e.actorType} ${e.actorEmail ?? ''}`], ['Ação', (e) => e.action], ['Via admin', (e) => e.viaGrant ? '✓' : '']], entries));
  }), { once: true });

  mount(
    h('h1', {}, `Painel familiar — ${fam?.name ?? 'família (acesso administrativo)'}`),
    notice && notice.until > Date.now() ? h('div', { class: 'card ok', id: 'pairednotice' }, notice.text) : null,
    h('div', { class: 'row' }, h('a', { class: 'btn sec', href: `#/f/${fid}/files` }, '📁 Arquivos compartilhados')),
    h('h2', {}, 'Perfis e dispositivos'),
    children.map((c) => h('div', { class: 'card' },
      h('div', { class: 'row' }, h('h3', { style: { margin: 0 } }, c.name), h('button', { onclick: () => pair(c) }, '+ Vincular dispositivo (código/QR)'),
        h('a', { class: 'btn sec', href: `#/f/${fid}/c/${c.id}/rules` }, 'Regras: tempo de tela, apps, horários')),
      h('div', { class: 'grid' }, devices.filter((d) => d.childId === c.id).map(devCard)))),
    h('div', { class: 'row' }, name, h('button', { onclick: () => guard(async () => { await api('POST', `/v1/families/${fid}/children`, { name: name.value }); familyView(fid); }) }, 'Adicionar perfil')),
    pairBox,
    h('h2', {}, 'Alertas'),
    table([['Quando', (a) => fmtTime(a.createdAt)], ['Tipo', (a) => alertLabel[a.type] ?? a.type], ['Detalhes', (a) => h('code', {}, JSON.stringify(a.payload))],
      ['', (a) => a.type === 'time_request' && !a.payload.decision ? h('span', {},
        h('button', { onclick: () => guard(async () => { await api('POST', `/v1/families/${fid}/alerts/${a.id}/decision`, { approve: true }); familyView(fid); }) }, 'Aprovar'),
        h('button', { class: 'danger', onclick: () => guard(async () => { await api('POST', `/v1/families/${fid}/alerts/${a.id}/decision`, { approve: false }); familyView(fid); }) }, 'Recusar')) : a.payload.decision ? (a.payload.decision.approved ? 'aprovado' : 'recusado') : '']], alerts),
    h('h2', {}, 'Sessões de câmera / microfone / tela'), sessionsBox,
    h('h2', {}, 'Acessos administrativos a esta família'), h('p', { class: 'muted' }, 'Todo acesso da equipe é temporário, registrado e pode ser revogado por você.'), grantsBox,
    auditBox);
}
