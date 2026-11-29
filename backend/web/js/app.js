import { api, h, mount, rt, setSession, state, logout, guard, toast, $ } from './core.js';
import { adminView } from './admin.js';
import { familyView } from './family.js';
import { deviceView } from './device.js';
import { rulesView } from './rules.js';
import { filesView } from './files.js';
import { CATEGORY_LABEL, STATUS_LABEL } from './media.js';

async function loadMe() {
  if (!state.access && !state.refresh) return null;
  try { state.me = await api('GET', '/v1/me'); return state.me; } catch { logout(false); return null; }
}

function header() {
  const me = state.me;
  const isAdmin = me && me.user.role !== 'user';
  $('#top').replaceChildren(...[
    h('b', {}, 'parental-platform · laboratório'),
    me && h('a', { href: '#/' }, 'Início'),
    isAdmin && h('a', { href: '#/admin' }, 'Console admin'),
    h('span', { class: 'sp' }),
    me && h('span', { id: 'rtstate', class: 'pill' }, rt.connected ? '● tempo real' : '○ offline'),
    me && h('span', {}, `${me.user.email} (${me.user.role === 'user' ? 'responsável' : me.user.role})`),
    me && h('button', { class: 'sec', onclick: () => guard(async () => { await api('POST', '/v1/auth/logout'); logout(); }) }, 'Sair')].filter(Boolean));
}
// Immediate notice on any page when a live session is interrupted or stops for a reason the guardian didn't cause.
rt.on((m) => {
  const e = m.type === 'event' && m.event.kind === 'media_session' ? m.event : null;
  if (!e || e.endedBy === 'viewer') return;
  if (e.status === 'interrupted') toast(`⚠ Transmissão (${e.mediaKind ?? ''}) interrompida: ${e.causeLabel ?? e.cause} — tentando reconectar por até ${e.graceSeconds ?? '?'} s`, 'warn');
  else if (e.resumed) toast(`✅ Transmissão (${e.mediaKind ?? ''}) restabelecida`, 'ok');
  else if (['ended', 'failed', 'declined', 'expired'].includes(e.status)) toast(`🎥 Transmissão ${STATUS_LABEL[e.status]}: ${e.label ?? e.reason}${e.category ? ' · ' + (CATEGORY_LABEL[e.category] ?? e.category) : ''}${e.postMortem ? ' (causa informada pelo celular depois)' : ''}`, e.status === 'failed' ? 'bad' : '');
});
rt.on((m) => { if (m.type === '_rt') { const el = $('#rtstate'); if (el) el.textContent = m.connected ? '● tempo real' : '○ offline'; } });

/** Shows the admin-access banner when the current admin is inside a family through a grant. */
export function grantBanner(fid) {
  const g = state.me?.grants?.[fid];
  const b = $('#banner');
  if (!g) return b.replaceChildren();
  b.replaceChildren(h('b', {}, '⚠ Sessão administrativa identificada'), ` — escopos: ${g.scopes.join(', ')} · expira ${new Date(g.expiresAt).toLocaleTimeString()} · tudo é registrado na auditoria da família. `,
    h('button', { class: 'danger', onclick: () => guard(async () => { await api('DELETE', `/v1/admin/grants/${g.grantId}`); await loadMe(); location.hash = '#/admin'; }) }, 'Encerrar acesso'));
}

function loginView() {
  const email = h('input', { type: 'email', placeholder: 'e-mail', autocomplete: 'username' });
  const pass = h('input', { type: 'password', placeholder: 'senha', autocomplete: 'current-password' });
  const name = h('input', { placeholder: 'seu nome (cadastro)' });
  const msg = h('div', { class: 'bad' });
  const go = (register) => async (e) => {
    e?.preventDefault();
    msg.textContent = '';
    try {
      const r = register
        ? await api('POST', '/v1/auth/register', { email: email.value, password: pass.value, displayName: name.value || email.value })
        : await api('POST', '/v1/auth/login', { email: email.value, password: pass.value });
      setSession(r);
      await route(true);
    } catch (err) { msg.textContent = { invalid_credentials: 'E-mail ou senha incorretos', email_in_use: 'E-mail já cadastrado', validation_error: 'Dados inválidos (senha: mín. 10 caracteres)' }[err.code] ?? err.message; }
  };
  mount(h('div', { class: 'card', style: { maxWidth: '380px', margin: '40px auto' } },
    h('h1', {}, 'Entrar'), h('form', { onsubmit: go(false) }, email, h('br'), pass, h('br'), h('button', { type: 'submit' }, 'Entrar')),
    h('details', {}, h('summary', {}, 'Criar conta de família'), name, h('br'), h('button', { class: 'sec', onclick: go(true) }, 'Cadastrar')), msg,
    h('p', { class: 'muted' }, 'Ambiente de testes. Use apenas dispositivos próprios ou autorizados.')));
}

export async function route(reload = false) {
  if (reload || !state.me) await loadMe();
  header();
  const hash = location.hash.replace(/^#/, '') || '/';
  if (!state.me) { $('#banner').replaceChildren(); return loginView(); }
  rt.start();
  const p = hash.split('/').filter(Boolean);
  try {
    if (p[0] === 'admin') { $('#banner').replaceChildren(); return await adminView(p.slice(1), { reloadMe: loadMe }); }
    if (p[0] === 'f' && p[1]) {
      grantBanner(p[1]);
      if (p[2] === 'd' && p[3]) return await deviceView(p[1], p[3]);
      if (p[2] === 'c' && p[3] && p[4] === 'rules') return await rulesView(p[1], p[3]);
      if (p[2] === 'files') return await filesView(p[1]);
      return await familyView(p[1]);
    }
    // home: admins -> console; guardians -> own family
    if (state.me.user.role !== 'user') location.hash = '#/admin';
    else if (state.me.families[0]) location.hash = `#/f/${state.me.families[0].id}`;
    else mount(h('p', {}, 'Conta sem família.'));
  } catch (e) {
    mount(h('div', { class: 'card bad' }, h('h3', {}, 'Erro ao carregar'), `${e.code ?? e.message}`, e.status === 403 ? h('p', {}, 'Sem permissão para esta família (ou acesso administrativo expirado).') : null));
  }
}

window.addEventListener('hashchange', () => route());
route(true);
