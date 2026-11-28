import { api, h, mount, guard, toast } from './core.js';

/** Lab rules editor: quick toggles + full JSON (validated by the backend's zod schema). */
export async function rulesView(fid, cid) {
  let p = await api('GET', `/v1/families/${fid}/children/${cid}/policy`);
  const ta = h('textarea', { rows: 26 });
  const err = h('pre', { class: 'bad' });
  const ver = h('b', {});
  const show = () => { ta.value = JSON.stringify(p.rules, null, 2); ver.textContent = `Versão atual: v${p.version}`; };
  const edit = (fn) => { try { const r = JSON.parse(ta.value); fn(r); ta.value = JSON.stringify(r, null, 2); } catch (e) { toast('JSON inválido: ' + e.message, 'bad'); } };
  const app = h('input', { placeholder: 'pacote (com.exemplo.jogo) ou jogo.exe' });
  const mins = h('input', { type: 'number', value: 60, style: { width: '80px' } });
  const save = () => guard(async () => {
    err.textContent = '';
    try { p = await api('PUT', `/v1/families/${fid}/children/${cid}/policy`, { rules: JSON.parse(ta.value), baseVersion: p.version }); show(); toast(`Regras v${p.version} salvas e enviadas`, 'ok'); }
    catch (e) { err.textContent = JSON.stringify(e.body ?? e.message, null, 1); throw e; }
  });
  mount(h('div', { class: 'row' }, h('a', { href: `#/f/${fid}` }, '← família'), h('h1', { style: { margin: 0 } }, 'Regras (tempo de tela, apps, horários, web, localização)')),
    h('div', { class: 'card' }, h('h3', {}, 'Atalhos'), h('div', { class: 'row' },
      h('button', { class: 'sec', onclick: () => edit((r) => { r.dailyLimitMinutes = Number(mins.value); }) }, 'Limite diário (min) →'), mins,
      h('button', { class: 'sec', onclick: () => edit((r) => { r.dailyLimitMinutes = null; }) }, 'Sem limite diário'),
      h('button', { class: 'sec', onclick: () => edit((r) => { r.location.enabled = !r.location.enabled; }) }, 'Alternar localização'),
      h('button', { class: 'sec', onclick: () => edit((r) => { r.locked = !r.locked; }) }, 'Alternar pausa geral')),
    h('div', { class: 'row' }, app,
      h('button', { class: 'sec', onclick: () => edit((r) => { r.blockedApps = [...new Set([...r.blockedApps, app.value.trim()])].filter(Boolean); }) }, 'Bloquear app'),
      h('button', { class: 'sec', onclick: () => edit((r) => { r.appLimits = [...r.appLimits.filter((l) => l.appId !== app.value.trim()), { appId: app.value.trim(), minutesPerDay: Number(mins.value) }]; }) }, 'Limitar app (min/dia)'),
      h('button', { class: 'sec', onclick: () => edit((r) => { r.schedules.push({ id: 's' + Date.now(), name: 'Sono', kind: 'sleep', days: [0, 1, 2, 3, 4, 5, 6], start: '21:30', end: '07:00', allowedApps: [], enabled: true }); }) }, '+ Horário de sono'),
      h('button', { class: 'sec', onclick: () => edit((r) => { r.schedules.push({ id: 's' + Date.now(), name: 'Estudo', kind: 'study', days: [1, 2, 3, 4, 5], start: '14:00', end: '17:00', allowedApps: [], enabled: true }); }) }, '+ Horário de estudo'))),
    h('div', { class: 'card' }, h('div', { class: 'row' }, ver, h('button', { onclick: save }, 'Salvar e enviar aos dispositivos')), ta, err,
      h('p', { class: 'muted' }, 'Contrato completo: backend/src/policy.ts · Android aplica bloqueios, horários e limites localmente (funciona offline).')));
  show();
}
