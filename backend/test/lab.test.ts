import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { api, startServer, TestSocket } from './helpers.js';

let s: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => { s = await startServer(); });
afterAll(async () => { await s.stop(); });

class TicketSocket extends TestSocket {
  constructor(url: string) { super(url, ''); }
}
async function browserSocket(token: string) {
  const t = await api(s.base, 'POST', '/v1/ws-ticket', { token });
  const sock = new TestSocket(`${s.wsUrl}?ticket=${t.body.ticket}`, '');
  return { sock, ticket: t.body.ticket as string };
}
void TicketSocket;

async function family(email: string, name: string) {
  const r = await api(s.base, 'POST', '/v1/auth/register', { body: { email, password: 'senha-forte-123', displayName: name } });
  const c = await api(s.base, 'POST', `/v1/families/${r.body.familyId}/children`, { token: r.body.accessToken, body: { name: 'Filho ' + name } });
  const p = await api(s.base, 'POST', `/v1/families/${r.body.familyId}/children/${c.body.id}/pairing-codes`, { token: r.body.accessToken });
  const claim = await api(s.base, 'POST', '/v1/pair/claim', { body: { code: p.body.code, platform: 'android', name: 'Cel ' + name, appVersion: '0.2.0' } });
  return { token: r.body.accessToken as string, fid: r.body.familyId as string, cid: c.body.id as string, dtoken: claim.body.deviceToken as string, did: claim.body.deviceId as string };
}

describe('lab: admin, isolation, media signaling, files, logs', () => {
  const st: Record<string, any> = {};

  it('superadmin is bootstrapped and sees the overview', async () => {
    const r = await api(s.base, 'POST', '/v1/auth/login', { body: { email: 'root@lab.test', password: 'root-password-123' } });
    expect(r.status).toBe(200);
    st.admin = r.body.accessToken;
    const me = await api(s.base, 'GET', '/v1/me', { token: st.admin });
    expect(me.body.user.role).toBe('superadmin');
    expect(me.body.adminPermissions).toContain('admins.manage');
    const o = await api(s.base, 'GET', '/v1/admin/overview', { token: st.admin });
    expect(o.status).toBe(200);
    expect(o.body.grantPolicy.allowedScopes).toEqual(['read', 'control', 'media', 'files']);
  });

  it('admin creates a test family + guardian who can log in to their own panel', async () => {
    const r = await api(s.base, 'POST', '/v1/admin/families', { token: st.admin, body: { familyName: 'Família Teste 1', guardianEmail: 'resp1@lab.test', guardianName: 'Resp 1', guardianPassword: 'senha-resp-123' } });
    expect(r.status).toBe(201);
    const login = await api(s.base, 'POST', '/v1/auth/login', { body: { email: 'resp1@lab.test', password: 'senha-resp-123' } });
    expect(login.status).toBe(200);
    const me = await api(s.base, 'GET', '/v1/me', { token: login.body.accessToken });
    expect(me.body.families[0].id).toBe(r.body.familyId);
    const list = await api(s.base, 'GET', '/v1/admin/families', { token: st.admin });
    expect(list.body.families.some((f: any) => f.id === r.body.familyId)).toBe(true);
  });

  it('families are isolated and guardians cannot use admin endpoints', async () => {
    st.A = await family('a@lab.test', 'A');
    st.B = await family('b@lab.test', 'B');
    expect((await api(s.base, 'GET', `/v1/families/${st.A.fid}/devices`, { token: st.B.token })).status).toBe(403);
    expect((await api(s.base, 'GET', `/v1/families/${st.A.fid}/files`, { token: st.B.token })).status).toBe(403);
    expect((await api(s.base, 'GET', `/v1/families/${st.A.fid}/media-sessions`, { token: st.B.token })).status).toBe(403);
    expect((await api(s.base, 'GET', `/v1/families/${st.A.fid}/devices/${st.A.did}/logs`, { token: st.B.token })).status).toBe(403);
    expect((await api(s.base, 'GET', '/v1/admin/families', { token: st.A.token })).status).toBe(403);
    expect((await api(s.base, 'POST', `/v1/admin/families/${st.A.fid}/access`, { token: st.B.token, body: { reason: 'tentativa' } })).status).toBe(403);
  });

  it('admin needs a grant; grant scopes are enforced; family sees and can revoke it', async () => {
    expect((await api(s.base, 'GET', `/v1/families/${st.A.fid}/devices`, { token: st.admin })).status).toBe(403);
    const g = await api(s.base, 'POST', `/v1/admin/families/${st.A.fid}/access`, { token: st.admin, body: { reason: 'Teste de diagnóstico', minutes: 30, scopes: ['read'] } });
    expect(g.status).toBe(201);
    expect((await api(s.base, 'GET', `/v1/families/${st.A.fid}/devices`, { token: st.admin })).status).toBe(200);
    const cmd = await api(s.base, 'POST', `/v1/families/${st.A.fid}/devices/${st.A.did}/commands`, { token: st.admin, body: { type: 'ping' } });
    expect(cmd.status).toBe(403);
    expect(cmd.body.error).toBe('grant_scope_missing');
    // full lab grant replaces the previous one
    const g2 = await api(s.base, 'POST', `/v1/admin/families/${st.A.fid}/access`, { token: st.admin, body: { reason: 'Teste completo de funcionalidades', minutes: 60, scopes: ['read', 'control', 'media', 'files'] } });
    st.grant = g2.body.id;
    expect((await api(s.base, 'POST', `/v1/families/${st.A.fid}/devices/${st.A.did}/commands`, { token: st.admin, body: { type: 'ping' } })).status).toBe(201);
    const seen = await api(s.base, 'GET', `/v1/families/${st.A.fid}/admin-access`, { token: st.A.token });
    expect(seen.body.grants.filter((x: any) => x.active)).toHaveLength(1);
    expect(seen.body.grants[0].reason).toBe('Teste completo de funcionalidades');
    const audit = await api(s.base, 'GET', `/v1/families/${st.A.fid}/audit`, { token: st.A.token });
    const viaAdmin = audit.body.entries.find((e: any) => e.action === 'command.ping');
    expect(viaAdmin.viaGrant).toBe(st.grant);
    expect(viaAdmin.actorType).toBe('admin');
    expect((await api(s.base, 'POST', `/v1/admin/families/${st.A.fid}/access`, { token: st.admin, body: { reason: 'excesso', minutes: 100000 } })).status).toBe(400);
  });

  it('browser websocket auth via single-use ticket', async () => {
    const { sock, ticket } = await browserSocket(st.A.token);
    await sock.opened;
    expect((await sock.next((m: any) => m.type === 'hello')).role).toBe('guardian');
    st.viewerA = sock;
    const reuse = new TestSocket(`${s.wsUrl}?ticket=${ticket}`, '');
    await expect(reuse.opened).rejects.toThrow(/401/);
  });

  it('media session: request -> on-device accept -> SDP/ICE relay -> stats -> end on device', async () => {
    const off = await api(s.base, 'POST', `/v1/families/${st.A.fid}/devices/${st.A.did}/media-sessions`, { token: st.A.token, body: { kind: 'camera' } });
    expect(off.status).toBe(409); // device offline: no queued live media
    st.devA = new TestSocket(s.wsUrl, st.A.dtoken);
    await st.devA.next((m: any) => m.type === 'hello');
    const r = await api(s.base, 'POST', `/v1/families/${st.A.fid}/devices/${st.A.did}/media-sessions`, { token: st.A.token, body: { kind: 'camera', options: { facing: 'front' } } });
    expect(r.status).toBe(201);
    expect(r.body.iceServers.some((x: any) => x.username && x.credential)).toBe(true); // TURN ephemeral creds
    const sid = r.body.id;
    const req = await st.devA.next((m: any) => m.type === 'media_request');
    expect(req.session).toMatchObject({ id: sid, kind: 'camera', requestedByAdmin: false });
    expect((await api(s.base, 'POST', `/v1/families/${st.A.fid}/devices/${st.A.did}/media-sessions`, { token: st.A.token, body: { kind: 'screen' } })).status).toBe(409); // busy
    st.devA.send({ type: 'media_accept', sessionId: sid, battery: 80 });
    await st.viewerA.next((m: any) => m.type === 'media' && m.status === 'accepted');
    st.viewerA.send({ type: 'signal', sessionId: sid, data: { sdp: { type: 'offer', sdp: 'v=0 fake-offer' } } });
    expect((await st.devA.next((m: any) => m.type === 'signal')).data.sdp.type).toBe('offer');
    st.devA.send({ type: 'signal', sessionId: sid, data: { sdp: { type: 'answer', sdp: 'v=0 fake-answer' } } });
    expect((await st.viewerA.next((m: any) => m.type === 'signal')).data.sdp.type).toBe('answer');
    st.devA.send({ type: 'signal', sessionId: sid, data: { candidate: { candidate: 'candidate:1 1 udp 1 10.0.0.2 5000 typ host', sdpMid: '0' } } });
    await st.viewerA.next((m: any) => m.type === 'signal' && m.data.candidate);
    // another family cannot inject signaling
    const { sock: viewerB } = await browserSocket(st.B.token);
    await viewerB.next((m: any) => m.type === 'hello');
    viewerB.send({ type: 'signal', sessionId: sid, data: { sdp: { type: 'offer', sdp: 'evil' } } });
    expect((await viewerB.next((m: any) => m.type === 'error')).error).toBe('signal_rejected');
    viewerB.close();
    expect((await api(s.base, 'POST', `/v1/families/${st.A.fid}/media-sessions/${sid}/stats`, { token: st.A.token, body: { fps: 24, width: 640, height: 480, bitrateKbps: 900, rttMs: 42 } })).status).toBe(204);
    expect((await api(s.base, 'POST', `/v1/device/media-sessions/${sid}/stats`, { token: st.A.dtoken, body: { fps: 25, encoder: 'hw' } })).status).toBe(204);
    await st.viewerA.next((m: any) => m.type === 'media_stats');
    // camera switch control: viewer -> device, result device -> viewer (only through the authorised session)
    st.viewerA.send({ type: 'signal', sessionId: sid, data: { control: { action: 'switch_camera', facing: 'back' } } });
    expect((await st.devA.next((m: any) => m.type === 'signal' && m.data.control)).data.control).toEqual({ action: 'switch_camera', facing: 'back' });
    st.devA.send({ type: 'signal', sessionId: sid, data: { controlResult: { action: 'switch_camera', ok: true, facing: 'back', available: ['front', 'back'] } } });
    expect((await st.viewerA.next((m: any) => m.type === 'signal' && m.data.controlResult)).data.controlResult.facing).toBe('back');
    st.devA.send({ type: 'media_end', sessionId: sid, reason: 'child_pressed_stop', battery: 78 });
    const end = await st.viewerA.next((m: any) => m.type === 'media' && m.status === 'ended');
    expect(end.endedBy).toBe('device');
    const list = await api(s.base, 'GET', `/v1/families/${st.A.fid}/media-sessions`, { token: st.A.token });
    expect(list.body.sessions[0]).toMatchObject({ status: 'ended', batteryStart: 80, batteryEnd: 78, endReason: 'child_pressed_stop' });
    expect(list.body.sessions[0].stats.viewer.fps).toBe(24);
    expect(list.body.sessions[0].stats.device.encoder).toBe('hw');
  });

  it('declined on device and device disconnect end the session', async () => {
    const r = await api(s.base, 'POST', `/v1/families/${st.A.fid}/devices/${st.A.did}/media-sessions`, { token: st.A.token, body: { kind: 'microphone' } });
    await st.devA.next((m: any) => m.type === 'media_request');
    st.devA.send({ type: 'media_decline', sessionId: r.body.id });
    expect((await st.viewerA.next((m: any) => m.type === 'media' && m.status === 'declined')).sessionId).toBe(r.body.id);
    // admin (via grant with media scope) requests; device sees it came from admin
    const a = await api(s.base, 'POST', `/v1/families/${st.A.fid}/devices/${st.A.did}/media-sessions`, { token: st.admin, body: { kind: 'screen' } });
    expect(a.status).toBe(201);
    expect((await st.devA.next((m: any) => m.type === 'media_request')).session.requestedByAdmin).toBe(true);
    st.devA.close();
    await st.devA.closed;
    await st.viewerA.next((m: any) => m.event?.kind === 'media_session' && m.event.status === 'failed' && m.event.reason === 'device_disconnected');
  });

  it('files: device upload is encrypted at rest, guardian views, access log, device revokes', async () => {
    const content = Buffer.from('ARQUIVO FICTICIO DE TESTE '.repeat(500));
    const up = await fetch(`${s.base}/v1/device/files?name=${encodeURIComponent('teste ficticio.txt')}&mime=text/plain&category=document&note=dever`, {
      method: 'POST', headers: { authorization: `Bearer ${st.A.dtoken}`, 'content-type': 'application/octet-stream' }, body: content });
    expect(up.status).toBe(201);
    const { id } = await up.json() as any;
    // ciphertext on disk must not contain the plaintext
    const dirs = await readdir('/tmp/pp-test-files');
    let found = false;
    for (const d of dirs) for (const f of await readdir(path.join('/tmp/pp-test-files', d))) {
      const blob = await readFile(path.join('/tmp/pp-test-files', d, f));
      if (blob.includes(Buffer.from('ARQUIVO FICTICIO'))) found = true;
    }
    expect(found).toBe(false);
    const list = await api(s.base, 'GET', `/v1/families/${st.A.fid}/files?q=ficticio&category=document`, { token: st.A.token });
    expect(list.body.files).toHaveLength(1);
    expect(list.body.files[0]).toMatchObject({ name: 'teste ficticio.txt', size: content.length, mime: 'text/plain' });
    const dl = await fetch(`${s.base}/v1/families/${st.A.fid}/files/${id}/content`, { headers: { authorization: `Bearer ${st.A.token}` } });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-security-policy')).toContain('sandbox');
    expect(Buffer.from(await dl.arrayBuffer()).equals(content)).toBe(true);
    expect((await fetch(`${s.base}/v1/families/${st.A.fid}/files/${id}/content`, { headers: { authorization: `Bearer ${st.B.token}` } })).status).toBe(403);
    // admin with files scope can view; it is logged as admin
    expect((await fetch(`${s.base}/v1/families/${st.A.fid}/files/${id}/content`, { headers: { authorization: `Bearer ${st.admin}` } })).status).toBe(200);
    const log = await api(s.base, 'GET', `/v1/families/${st.A.fid}/files/${id}/access-log`, { token: st.A.token });
    expect(log.body.entries.map((e: any) => `${e.actorType}:${e.action}`)).toEqual(['admin:view', 'user:view', 'device:upload']);
    const rev = await api(s.base, 'DELETE', `/v1/device/files/${id}`, { token: st.A.dtoken });
    expect(rev.status).toBe(204);
    expect((await fetch(`${s.base}/v1/families/${st.A.fid}/files/${id}/content`, { headers: { authorization: `Bearer ${st.A.token}` } })).status).toBe(404);
    const html = await fetch(`${s.base}/v1/device/files?name=x.html&mime=text/html&category=other`, { method: 'POST', headers: { authorization: `Bearer ${st.A.dtoken}`, 'content-type': 'application/octet-stream' }, body: '<script>alert(1)</script>' });
    const hid = ((await html.json()) as any).id;
    const h = await fetch(`${s.base}/v1/families/${st.A.fid}/files/${hid}/content`, { headers: { authorization: `Bearer ${st.A.token}` } });
    expect(h.headers.get('content-type')).toBe('application/octet-stream'); // never rendered inline
    const fr = await api(s.base, 'POST', `/v1/families/${st.A.fid}/devices/${st.A.did}/file-requests`, { token: st.A.token, body: { message: 'Manda a foto do dever', category: 'photo' } });
    expect(fr.status).toBe(201);
    expect(fr.body.type).toBe('file_request');
  });

  it('device technical logs reach the family panel and the admin console', async () => {
    const r = await api(s.base, 'POST', '/v1/device/logs', { token: st.A.dtoken, body: { entries: [{ level: 'error', tag: 'webrtc', message: 'ICE failed', time: new Date().toISOString() }, { level: 'info', tag: 'agent', message: 'started' }] } });
    expect(r.status).toBe(204);
    const fam = await api(s.base, 'GET', `/v1/families/${st.A.fid}/devices/${st.A.did}/logs?level=error`, { token: st.A.token });
    expect(fam.body.logs[0].message).toBe('ICE failed');
    const adm = await api(s.base, 'GET', '/v1/admin/logs?level=error', { token: st.admin });
    expect(adm.body.logs.some((l: any) => l.message === 'ICE failed')).toBe(true);
    const devs = await api(s.base, 'GET', '/v1/admin/devices', { token: st.admin });
    expect(devs.body.devices.find((d: any) => d.id === st.A.did)).toMatchObject({ appVersion: '0.2.0', errors24h: 1 });
  });

  it('family revokes admin access; admin loses it immediately', async () => {
    expect((await api(s.base, 'DELETE', `/v1/families/${st.A.fid}/admin-access/${st.grant}`, { token: st.A.token })).status).toBe(204);
    expect((await api(s.base, 'GET', `/v1/families/${st.A.fid}/devices`, { token: st.admin })).status).toBe(403);
    st.viewerA.close();
  });

  it('disabled accounts cannot log in and lose sessions', async () => {
    const me = await api(s.base, 'GET', '/v1/me', { token: st.B.token });
    expect((await api(s.base, 'POST', `/v1/admin/users/${me.body.user.id}/disabled`, { token: st.admin, body: { disabled: true } })).status).toBe(204);
    expect((await api(s.base, 'GET', '/v1/me', { token: st.B.token })).status).toBe(401);
    expect((await api(s.base, 'POST', '/v1/auth/login', { body: { email: 'b@lab.test', password: 'senha-forte-123' } })).status).toBe(401);
  });
});
void WebSocket;
