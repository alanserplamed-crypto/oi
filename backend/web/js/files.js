import { api, h, mount, table, fmtBytes, fmtTime, guard, toast, dialog } from './core.js';

/** Files the supervised user explicitly shared through the Android system picker. */
export async function filesView(fid) {
  const q = h('input', { placeholder: 'pesquisar nome/nota' });
  const cat = h('select', {}, h('option', { value: '' }, 'todas as categorias'), ['photo', 'video', 'document', 'audio', 'other'].map((c) => h('option', { value: c }, c)));
  const view = h('select', {}, h('option', { value: 'grid' }, 'miniaturas'), h('option', { value: 'list' }, 'lista'));
  const out = h('div'), viewer = h('div');
  const urls = [];
  async function blobUrl(f) {
    const r = await api('GET', `/v1/families/${fid}/files/${f.id}/content`, undefined, { raw: true });
    const u = URL.createObjectURL(await r.blob()); urls.push(u); return u;
  }
  async function open(f) {
    const u = await guard(() => blobUrl(f));
    if (!u) return;
    const media = f.mime.startsWith('image/') ? h('img', { src: u, style: { maxWidth: '100%' } }) : f.mime.startsWith('video/') ? h('video', { src: u, controls: true, autoplay: true })
      : f.mime.startsWith('audio/') ? h('audio', { src: u, controls: true }) : f.mime === 'application/pdf' || f.mime === 'text/plain' ? h('iframe', { src: u, sandbox: '', style: { width: '100%', height: '600px', border: '1px solid #ccc' } })
      : h('a', { href: u, download: f.name, class: 'btn' }, 'Baixar arquivo');
    const log = h('div');
    guard(async () => { const { entries } = await api('GET', `/v1/families/${fid}/files/${f.id}/access-log`); log.replaceChildren(table([['Quando', (e) => fmtTime(e.createdAt)], ['Quem', (e) => `${e.actorType} ${e.actor ?? ''}`], ['Ação', (e) => e.action]], entries)); });
    viewer.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'row' }, h('h3', { style: { margin: 0 } }, f.name), h('a', { href: u, download: f.name, class: 'btn sec' }, 'Baixar'),
      h('button', { class: 'danger', onclick: () => dialog('Excluir arquivo?', h('p', {}, 'O conteúdo criptografado é apagado do servidor.'), (close) => [h('button', { class: 'danger', onclick: () => guard(async () => { await api('DELETE', `/v1/families/${fid}/files/${f.id}`); close(); viewer.replaceChildren(); load(); }) }, 'Excluir')]) }, 'Excluir'),
      h('button', { class: 'sec', onclick: () => viewer.replaceChildren() }, 'Fechar')),
      h('p', { class: 'muted' }, `${f.mime} · ${fmtBytes(f.size)} · ${fmtTime(f.createdAt)} · de ${f.deviceName ?? '?'} (${f.childName}) · SHA-256 ${f.sha256.slice(0, 16)}…`), f.note ? h('p', {}, `Nota: ${f.note}`) : null,
      media, h('h3', {}, 'Registro de acessos'), log));
    viewer.scrollIntoView({ behavior: 'smooth' });
  }
  async function load() {
    const params = new URLSearchParams({ ...(q.value ? { q: q.value } : {}), ...(cat.value ? { category: cat.value } : {}) });
    const { files } = await api('GET', `/v1/families/${fid}/files?${params}`);
    if (view.value === 'list') out.replaceChildren(table([['Nome', (f) => h('a', { href: 'javascript:void 0', onclick: () => open(f) }, f.name)], ['Categoria', (f) => f.category], ['Formato', (f) => f.mime], ['Tamanho', (f) => fmtBytes(f.size)], ['Data', (f) => fmtTime(f.createdAt)], ['Dispositivo', (f) => f.deviceName ?? '-'], ['Visualizações', (f) => f.views]], files));
    else {
      const grid = h('div', { class: 'thumbs' });
      for (const f of files) {
        const img = h('img', { alt: '' });
        if (f.mime.startsWith('image/') && f.size < 8 * 1048576) blobUrl(f).then((u) => { img.src = u; }).catch(() => {});
        grid.append(h('div', { class: 'thumb', onclick: () => open(f), style: { cursor: 'pointer' } }, f.mime.startsWith('image/') ? img : h('div', { style: { height: '110px', display: 'grid', placeItems: 'center', fontSize: '40px' } }, { video: '🎬', document: '📄', audio: '🎵' }[f.category] ?? '📦'),
          h('b', {}, f.name), h('div', { class: 'muted' }, `${f.category} · ${fmtBytes(f.size)} · ${new Date(f.createdAt).toLocaleDateString()}`)));
      }
      out.replaceChildren(files.length ? grid : h('p', { class: 'muted' }, 'Nenhum arquivo compartilhado. No dispositivo, use "Compartilhar arquivo" (seletor do sistema).'));
    }
  }
  q.oninput = () => { clearTimeout(q._t); q._t = setTimeout(() => guard(load), 300); };
  cat.onchange = view.onchange = () => guard(load);
  window.addEventListener('hashchange', () => urls.forEach(URL.revokeObjectURL), { once: true });
  mount(h('div', { class: 'row' }, h('a', { href: `#/f/${fid}` }, '← família'), h('h1', { style: { margin: 0 } }, 'Arquivos compartilhados')),
    h('p', { class: 'muted' }, 'Somente arquivos escolhidos pela própria pessoa no seletor oficial do Android. Criptografados no servidor (AES-256-GCM). Cada visualização é registrada.'),
    h('div', { class: 'row' }, q, cat, view), out, viewer);
  await load();
  void toast;
}
