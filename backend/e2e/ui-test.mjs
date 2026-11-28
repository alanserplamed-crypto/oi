import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import WebSocket from 'ws';
const BASE = process.env.BASE ?? 'http://localhost:8098';
const errors = [];
const browser = await chromium.launch();
const shot = async (p, n) => p.screenshot({ path: `${process.env.OUT ?? "/tmp"}/${n}.png`, fullPage: true });
function watch(p, name) {
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`[${name}] console: ${m.text()}`); });
  p.on('pageerror', (e) => errors.push(`[${name}] pageerror: ${e.message}`));
}
const step = (s) => console.log('✔', s);

try {
// --- admin creates a test family ---
const adminCtx = await browser.newContext(); const admin = await adminCtx.newPage(); watch(admin, 'admin');
await admin.goto(BASE);
await admin.fill('input[type=email]', 'root@lab.test'); await admin.fill('input[type=password]', 'root-password-123');
await admin.click('button[type=submit]');
await admin.waitForSelector('text=Console administrativo'); await admin.waitForSelector('text=Famílias');
step('admin login + overview');
await admin.click('a[href="#/admin/families"]');
await admin.fill('input[placeholder="Nome da família"]', 'Família Lab UI');
await admin.fill('input[placeholder="e-mail do responsável"]', 'g1@lab.test');
await admin.fill('input[placeholder="nome do responsável"]', 'Resp UI');
await admin.fill('input[placeholder="senha inicial (mín. 10)"]', 'senha-ui-12345');
await admin.click('button:has-text("Criar")');
await admin.waitForSelector('text=Família Lab UI');
step('admin created family + guardian');

// --- guardian logs in, creates child, pairs ---
const gCtx = await browser.newContext(); const g = await gCtx.newPage(); watch(g, 'guardian');
await g.goto(BASE);
await g.fill('input[type=email]', 'g1@lab.test'); await g.fill('input[type=password]', 'senha-ui-12345'); await g.click('button[type=submit]');
await g.waitForSelector('text=Painel familiar');
await g.waitForSelector('text=● tempo real');
await g.fill('input[placeholder^="Nome do perfil"]', 'Ana');
await g.click('button:has-text("Adicionar perfil")');
await g.click('button:has-text("+ Vincular dispositivo")');
const codeText = await g.locator('div[style*="monospace"]').innerText();
step(`guardian got pairing code ${codeText} (QR rendered: ${await g.locator('img[alt="QR de vinculação"]').count()})`);
await shot(g, '01-pairing');

// protocol client standing in for the Android app (UI exercise only)
const claim = await (await fetch(`${BASE}/v1/pair/claim`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: codeText, platform: 'android', name: 'Cliente de protocolo', appVersion: 'harness' }) })).json();
const dws = new WebSocket(BASE.replace('http', 'ws') + '/v1/ws', { headers: { authorization: `Bearer ${claim.deviceToken}` } });
const dpost = (p, b) => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${claim.deviceToken}` }, body: JSON.stringify(b) });
dws.on('message', async (raw) => {
  const m = JSON.parse(raw);
  if (m.type === 'command') { dws.send(JSON.stringify({ type: 'ack', commandId: m.command.id })); await dpost(`/v1/device/commands/${m.command.id}/result`, { status: 'done', result: { pong: true, harness: true } }); }
});
console.log('claim:', JSON.stringify(claim).slice(0,120));
await new Promise((r, j) => { dws.once('open', r); dws.once('unexpected-response', (_q, res) => j(new Error('ws http ' + res.statusCode))); dws.once('error', j); });
await dpost('/v1/device/status', { batteryLevel: 64, charging: true, network: 'wifi', permissions: { usageStats: true, accessibility: false } });
await g.waitForSelector('#pairednotice');
step('guardian panel received device_paired in realtime');
await g.waitForSelector('text=Abrir laboratório do dispositivo');
await g.click('text=Abrir laboratório do dispositivo');
await g.waitForSelector('text=🧪 Testes individuais');
await g.click('button:has-text("Conexão (ping)")');
await g.waitForSelector('td >> text=/\\d+ ms/');
step('ping test round-trip shown: ' + await g.locator('td >> text=/\\d+ ms/').first().innerText());
await g.waitForSelector('text=64%');
await shot(g, '02-device-lab');

// --- admin opens family through a temporary grant ---
await admin.reload();
await admin.click('a[href="#/admin/families"]');
await admin.click('tr:has-text("Família Lab UI") button:has-text("Abrir painel")');
await admin.fill('dialog input[placeholder^="Motivo"]', 'Teste do painel pelo laboratório');
await admin.click('dialog button:has-text("Abrir com acesso temporário")');
await admin.waitForSelector('text=Sessão administrativa identificada');
await admin.waitForSelector('text=Cliente de protocolo');
step('admin inside family panel with banner');
await shot(admin, '03-admin-in-family');
// guardian sees the grant
await g.click('a:has-text("← família")');
await g.waitForSelector('td:has-text("Teste do painel pelo laboratório")');
step('family sees admin access entry');
await admin.click('a[href="#/admin/devices"]').catch(() => {});
await admin.goto(BASE + '/#/admin/devices'); await admin.waitForSelector('text=Cliente de protocolo');
await admin.goto(BASE + '/#/admin/logs'); await admin.waitForSelector('text=Nível:');
await admin.goto(BASE + '/#/admin/files'); await admin.waitForSelector('text=Arquivos ativos');
await admin.goto(BASE + '/#/admin/grants'); await admin.waitForSelector('td:has-text("Teste do painel")');
await admin.goto(BASE + '/#/admin/admins'); await admin.waitForSelector('text=Novo administrador');
await admin.goto(BASE + '/#/admin/audit'); await admin.waitForSelector('text=admin.access_granted');
step('all admin tabs render');
await g.goto(BASE + '/#/f/' + claim.familyId + '/files'); await g.waitForSelector('text=Arquivos compartilhados');
await g.goto(BASE + '/#/f/' + claim.familyId + '/c/' + claim.childId + '/rules'); await g.waitForSelector('text=Versão atual');
await g.click('button:has-text("Alternar localização")'); await g.click('button:has-text("Salvar e enviar")'); await g.waitForSelector('text=Versão atual: v1');
step('files + rules pages; rules saved v1');
await shot(admin, '04-admin-audit');
dws.close();
} catch (e) { console.log('FAIL', e.message.split('\n')[0]); for (const p of browser.contexts().flatMap(c=>c.pages())) { console.log('--- page', p.url()); console.log((await p.locator('main').innerText()).slice(0,800)); } }
await browser.close();
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no console errors');
