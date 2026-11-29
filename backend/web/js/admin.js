import { api, h, mount, table, ago, fmtTime, perms, guard, dialog, toast, fmtBytes, state } from './core.js';
import { CATEGORY_LABEL, STATUS_LABEL, pillClass } from './media.js';

const tabs = [['', 'Visão geral'], ['families', 'Famílias'], ['devices', 'Dispositivos'], ['logs', 'Logs técnicos'], ['sessions', 'Sessões de mídia'], ['files', 'Arquivos'], ['grants', 'Acessos'], ['audit', 'Auditoria'], ['admins', 'Administradores']];

function nav(cur) { return h('div', { class: 'row', style: { marginBottom: '12px' } }, tabs.map(([k, l]) => h('a', { class: `btn ${k === cur ? '' : 'sec'}`, href: `#/admin/${k}` }, l))); }

export async function adminView(p, { reloadMe }) {
  const tab = p[0] ?? '';
  const body = h('div', {}, 'Carregando…');
  mount(h('h1', {}, 'Console administrativo'), nav(tab), body);
  const views = { '': overview, families, devices, logs, sessions, files, grants, audit, admins };
  body.replaceChildren(await (views[tab] ?? overview)({ reloadMe }));
}

async function overview() {
  const o = await api('GET', '/v1/admin/overview');
  return h('div', {}, h('div', { class: 'grid' },
    [['Famílias', o.families], ['Responsáveis', o.guardians], ['Dispositivos', o.devices], ['Online agora', o.onlineDevices], ['Sessões de mídia ativas', o.liveMediaSessions], ['Erros (24 h)', o.errors24h], ['Arquivos compartilhados', o.files]]
      .map(([k, v]) => h('div', { class: 'card' }, h('div', { class: 'muted' }, k), h('div', { style: { fontSize: '28px', fontWeight: 700 } }, v)))),
    h('div', { class: 'card' }, h('h3', {}, 'Suas permissões'), perms(Object.fromEntries(o.permissions.map((x) => [x, true]))),
      h('p', { class: 'muted' }, `Política de acesso às famílias (configurável por env): escopos ${o.grantPolicy.allowedScopes.join(', ')}; máx. ${o.grantPolicy.maxMinutes} min por acesso.`)));
}

export function openFamilyDialog(f, reloadMe) {
  const reason = h('input', { placeholder: 'Motivo (ex.: teste de câmera com a família X)', style: { width: '100%' } });
  const minutes = h('input', { type: 'number', value: 60, min: 5, max: 1440 });
  const boxes = ['read', 'control', 'media', 'files'].map((s) => h('label', {}, h('input', { type: 'checkbox', value: s, checked: true }), ` ${s}`));
  dialog(`Abrir painel: ${f.name}`, h('div', {}, h('p', { class: 'muted' }, 'O acesso é temporário, identificado, registrado na auditoria da família e pode ser revogado pela família a qualquer momento.'),
    h('label', {}, 'Motivo'), reason, h('label', {}, 'Duração (min)'), minutes, h('label', {}, 'Escopos'), boxes), (close) => [
    h('button', { onclick: () => guard(async () => {
      const scopes = boxes.map((b) => b.querySelector('input')).filter((i) => i.checked).map((i) => i.value);
      await api('POST', `/v1/admin/families/${f.id}/access`, { reason: reason.value, minutes: Number(minutes.value), scopes });
      await reloadMe(); close(); location.hash = `#/f/${f.id}`;
    }) }, 'Abrir com acesso temporário')]);
}

async function families({ reloadMe }) {
  const { families } = await api('GET', '/v1/admin/families');
  const fn = h('input', { placeholder: 'Nome da família' }), ge = h('input', { placeholder: 'e-mail do responsável', type: 'email' }),
    gn = h('input', { placeholder: 'nome do responsável' }), gp = h('input', { placeholder: 'senha inicial (mín. 10)', type: 'text' });
  const create = h('div', { class: 'card' }, h('h3', {}, 'Criar família de teste + conta do responsável'), h('div', { class: 'row' }, fn, ge, gn, gp,
    h('button', { onclick: () => guard(async () => { await api('POST', '/v1/admin/families', { familyName: fn.value, guardianEmail: ge.value, guardianName: gn.value, guardianPassword: gp.value }); toast('Família criada. Envie e-mail e senha ao responsável.'); location.reload(); }) }, 'Criar')));
  return h('div', {}, create, table([
    ['Família', (f) => h('b', {}, f.name)],
    ['Responsáveis', (f) => (f.guardians ?? []).map((g) => h('div', {}, `${g.email} (${g.role})`, g.disabled ? h('span', { class: 'pill bad' }, 'desativado') : null,
      h('button', { class: 'sec', onclick: () => guard(async () => { await api('POST', `/v1/admin/users/${g.id}/disabled`, { disabled: !g.disabled }); location.reload(); }) }, g.disabled ? 'reativar' : 'desativar')))],
    ['Filhos', (f) => f.children], ['Dispositivos', (f) => f.devices], ['Criada', (f) => fmtTime(f.createdAt)],
    ['Acesso', (f) => f.myGrant ? h('div', {}, h('span', { class: 'pill warn' }, `ativo até ${new Date(f.myGrant.expiresAt).toLocaleTimeString()}`), h('a', { class: 'btn', href: `#/f/${f.id}` }, 'Abrir')) :
      h('button', { onclick: () => openFamilyDialog(f, reloadMe) }, 'Abrir painel…')],
    ['', (f) => h('button', { class: 'sec', onclick: () => {
      const e = h('input', { placeholder: 'e-mail' }), n = h('input', { placeholder: 'nome' }), pw = h('input', { placeholder: 'senha inicial' });
      dialog(`Novo responsável em ${f.name}`, h('div', {}, e, n, pw), (close) => [h('button', { onclick: () => guard(async () => { await api('POST', `/v1/admin/families/${f.id}/guardians`, { email: e.value, name: n.value, password: pw.value }); close(); location.reload(); }) }, 'Criar')]);
    } }, '+ responsável')],
  ], families));
}

async function devices() {
  const { devices } = await api('GET', '/v1/admin/devices');
  return table([
    ['Status', (d) => h('span', { class: d.online ? 'ok' : 'muted' }, d.online ? '● online' : `○ ${ago(d.lastSeenAt)}`)],
    ['Família / perfil', (d) => `${d.familyName} / ${d.childName}`], ['Dispositivo', (d) => `${d.name} (${d.platform})`], ['Modelo / SO', (d) => `${d.model ?? '-'} · ${d.osVersion ?? '-'}`],
    ['App', (d) => d.appVersion ?? '-'], ['Bateria', (d) => d.batteryLevel != null ? `${d.batteryLevel}%${d.charging ? ' ⚡' : ''}` : '-'], ['Rede', (d) => d.network ?? '-'],
    ['Regras', (d) => `v${d.policyVersion ?? '?'}`], ['Permissões', (d) => perms(d.permissions)],
    ['Erros 24h', (d) => h('span', { class: d.errors24h ? 'bad' : '' }, d.errors24h)], ['', (d) => h('a', { class: 'btn sec', href: `#/admin/logs/${d.id}` }, 'logs')],
  ], devices);
}

async function logs() {
  const deviceId = location.hash.split('/')[3];
  const level = h('select', {}, h('option', { value: '' }, 'todos'), ['error', 'warn', 'info', 'debug'].map((l) => h('option', { value: l }, l)));
  const out = h('div');
  const load = () => guard(async () => {
    const q = new URLSearchParams({ limit: '500', ...(level.value ? { level: level.value } : {}), ...(deviceId ? { deviceId } : {}) });
    const { logs } = await api('GET', `/v1/admin/logs?${q}`);
    out.replaceChildren(table([['Quando', (l) => fmtTime(l.createdAt)], ['Família', (l) => l.familyName], ['Dispositivo', (l) => l.deviceName], ['Nível', (l) => h('span', { class: `log-${l.level}` }, l.level)], ['Tag', (l) => l.tag], ['Mensagem', (l) => h('code', {}, l.message)]], logs));
  });
  level.onchange = load; await load();
  return h('div', {}, h('div', { class: 'row' }, 'Nível:', level, deviceId ? h('span', { class: 'pill' }, `dispositivo ${deviceId.slice(0, 8)}`) : null, h('button', { class: 'sec', onclick: load }, 'Atualizar')), out);
}

export function sessionRows(sessions, admin = false, fid = null) {
  const dur = (ms) => ms == null ? '-' : ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
  const timeline = (s) => {
    const d = h('details', {}, h('summary', {}, 'linha do tempo'));
    d.addEventListener('toggle', () => guard(async () => {
      if (d.children.length > 1) return;
      const { events } = await api('GET', admin ? `/v1/admin/media-sessions/${s.id}/events` : `/v1/families/${fid}/media-sessions/${s.id}/events`);
      d.append(h('pre', {}, events.map((e) => `${new Date(e.at).toLocaleTimeString()} ${e.type.padEnd(18)} ${e.source.padEnd(6)} ${Object.keys(e.detail).length ? JSON.stringify(e.detail) : ''}`).join('\n')));
    }), { once: true });
    return d;
  };
  return table([
    ['Início', (s) => fmtTime(s.createdAt)], admin && ['Família', (s) => s.familyName], ['Dispositivo', (s) => s.deviceName ?? s.deviceId?.slice(0, 8)],
    ['Tipo', (s) => s.kind], ['Status', (s) => h('span', { class: `pill ${pillClass(s.status)}` }, STATUS_LABEL[s.status] ?? s.status)],
    ['Duração', (s) => s.acceptedAt ? dur((s.endedAt ? new Date(s.endedAt) : new Date()) - new Date(s.acceptedAt)) : '-'],
    ['Interrupções', (s) => s.interruptions ? `${s.interruptions} · ${dur(s.interruptedMs + (s.interruptedAt ? Date.now() - new Date(s.interruptedAt) : 0))}${s.status === 'interrupted' ? ' · agora: ' + (s.interruptionLabel ?? s.interruptionCause) : ''}` : '0'],
    ['Encerramento', (s) => s.endReason ? h('span', {}, h('span', { class: `pill ${s.endCategory === 'voluntary' || s.endCategory === 'policy' ? '' : 'bad'}` }, CATEGORY_LABEL[s.endCategory] ?? s.endCategory ?? '-'), ` ${s.endLabel ?? s.endReason} · por ${s.endedBy ?? '-'}`) : '-'],
    ['Bateria', (s) => s.batteryStart != null ? `${s.batteryStart}% → ${s.batteryEnd ?? '?'}%` : '-'],
    ['Detalhes', (s) => h('div', {}, timeline(s), h('details', {}, h('summary', {}, 'stats'), h('pre', {}, JSON.stringify(s.stats, null, 1))))],
    ['Solicitante', (s) => `${s.requestedBy ?? '-'}${s.byAdmin || s.viaGrant ? ' (admin)' : ''}`], ['Erro', (s) => s.error ?? ''],
  ].filter(Boolean), sessions);
}

async function sessions() { return sessionRows((await api('GET', '/v1/admin/media-sessions')).sessions, true); }

async function files() {
  const f = await api('GET', '/v1/admin/files/health');
  return h('div', {}, h('div', { class: 'card' }, h('div', { class: 'kv' }, h('b', {}, 'Arquivos ativos'), f.active, h('b', {}, 'Revogados'), f.revoked, h('b', {}, 'Armazenamento'), fmtBytes(f.activeBytes),
    h('b', {}, 'Criptografia'), 'AES-256-GCM por arquivo, chave envolvida pela FILES_MASTER_KEY; TLS em trânsito')),
    h('h3', {}, 'Permissões do módulo por dispositivo'), table([['Dispositivo', (d) => d.name], ['Arquivos', (d) => d.files == null ? h('span', { class: 'muted' }, 'não reportado') : perms(d.files)]], f.devicePermissions),
    h('h3', {}, 'Erros recentes (tag "files")'), table([['Quando', (e) => fmtTime(e.createdAt)], ['Dispositivo', (e) => e.deviceName], ['Mensagem', (e) => e.message]], f.recentErrors));
}

async function grants() {
  const { grants } = await api('GET', '/v1/admin/grants');
  return table([['Criado', (g) => fmtTime(g.createdAt)], ['Admin', (g) => g.adminEmail], ['Família', (g) => g.familyName], ['Motivo', (g) => g.reason], ['Escopos', (g) => g.scopes.join(', ')],
    ['Situação', (g) => g.active ? h('span', { class: 'pill warn' }, `ativo até ${new Date(g.expiresAt).toLocaleTimeString()}`) : h('span', { class: 'pill' }, g.revokedAt ? 'revogado' : 'expirado')],
    ['', (g) => g.active ? h('button', { class: 'danger', onclick: () => guard(async () => { await api('DELETE', `/v1/admin/grants/${g.id}`); location.reload(); }) }, 'Revogar') : '']], grants);
}

async function audit() {
  const { entries } = await api('GET', '/v1/admin/audit');
  return table([['Quando', (e) => fmtTime(e.createdAt)], ['Ator', (e) => `${e.actorType} ${e.actorEmail ?? ''}`], ['Ação', (e) => e.action], ['Alvo', (e) => e.target?.slice(0, 8) ?? ''], ['Via acesso admin', (e) => e.viaGrant ? '✓' : ''], ['IP', (e) => e.ip ?? '']], entries);
}

async function admins() {
  if (!state.me.adminPermissions.includes('admins.manage')) return h('p', { class: 'muted' }, 'Requer a permissão admins.manage (superadmin).');
  const { admins, availablePermissions } = await api('GET', '/v1/admin/admins');
  const e = h('input', { placeholder: 'e-mail' }), n = h('input', { placeholder: 'nome' }), pw = h('input', { placeholder: 'senha (mín. 12)' });
  return h('div', {}, h('div', { class: 'card' }, h('h3', {}, 'Novo administrador'), h('div', { class: 'row' }, e, n, pw,
    h('button', { onclick: () => guard(async () => { await api('POST', '/v1/admin/admins', { email: e.value, name: n.value, password: pw.value }); location.reload(); }) }, 'Criar'))),
    table([['E-mail', (a) => a.email], ['Função', (a) => a.role], ['Permissões', (a) => a.role === 'superadmin' ? 'todas' : h('div', {}, availablePermissions.map((p) => h('label', { style: { display: 'inline' } },
      h('input', { type: 'checkbox', checked: a.permissions.includes(p), onchange: (ev) => guard(async () => {
        const next = ev.target.checked ? [...new Set([...a.permissions, p])] : a.permissions.filter((x) => x !== p);
        await api('PUT', `/v1/admin/admins/${a.id}/permissions`, { permissions: next }); a.permissions = next; toast('Permissões atualizadas');
      }) }), ` ${p} `)))]], admins));
}
