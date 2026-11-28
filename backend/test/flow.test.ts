import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, startServer, TestSocket } from './helpers.js';

let s: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => { s = await startServer(); });
afterAll(async () => { await s.stop(); });

describe('end-to-end: guardian <-> supervised device', () => {
  const st: Record<string, any> = {};

  it('registers a guardian and creates a family', async () => {
    const r = await api(s.base, 'POST', '/v1/auth/register', { body: { email: 'mae@example.com', password: 'senha-forte-123', displayName: 'Mãe' } });
    expect(r.status).toBe(201);
    expect(r.body.accessToken).toBeTruthy();
    Object.assign(st, { token: r.body.accessToken, refresh: r.body.refreshToken, fid: r.body.familyId });
    const me = await api(s.base, 'GET', '/v1/me', { token: st.token });
    expect(me.body.families[0].id).toBe(st.fid);
  });

  it('rejects duplicate email and weak password', async () => {
    expect((await api(s.base, 'POST', '/v1/auth/register', { body: { email: 'MAE@example.com', password: 'senha-forte-123', displayName: 'X' } })).status).toBe(409);
    expect((await api(s.base, 'POST', '/v1/auth/register', { body: { email: 'z@example.com', password: 'curta', displayName: 'X' } })).status).toBe(400);
  });

  it('creates a child and a one-time pairing code', async () => {
    const c = await api(s.base, 'POST', `/v1/families/${st.fid}/children`, { token: st.token, body: { name: 'João', birthYear: 2015 } });
    expect(c.status).toBe(201);
    st.cid = c.body.id;
    const p = await api(s.base, 'POST', `/v1/families/${st.fid}/children/${st.cid}/pairing-codes`, { token: st.token });
    expect(p.status).toBe(201);
    expect(p.body.code).toMatch(/^[0-9A-Z]{8}$/);
    expect(p.body.qr).toContain(p.body.code);
    st.code = p.body.code;
  });

  it('guardian websocket receives device_paired when the child device claims the code', async () => {
    st.gws = new TestSocket(s.wsUrl, st.token);
    await st.gws.opened;
    await st.gws.next((m: any) => m.type === 'hello');
    const formatted = st.code.slice(0, 4).toLowerCase() + '-' + st.code.slice(4); // users may type with dash / lowercase
    const claim = await api(s.base, 'POST', '/v1/pair/claim', { body: { code: formatted, platform: 'android', name: 'Celular do João', model: 'Pixel 7', osVersion: '15' } });
    expect(claim.status).toBe(201);
    expect(claim.body.deviceToken).toHaveLength(43);
    expect(claim.body.childName).toBe('João');
    st.dtoken = claim.body.deviceToken;
    st.did = claim.body.deviceId;
    const ev = await st.gws.next((m: any) => m.event?.kind === 'device_paired');
    expect(ev.event.deviceId).toBe(st.did);
  });

  it('pairing codes are single-use', async () => {
    const again = await api(s.base, 'POST', '/v1/pair/claim', { body: { code: st.code, platform: 'android', name: 'Intruso' } });
    expect(again.status).toBe(401);
  });

  it('device connects over websocket; guardian sees it online with status', async () => {
    st.dws = new TestSocket(s.wsUrl, st.dtoken);
    await st.dws.opened;
    const hello = await st.dws.next((m: any) => m.type === 'hello');
    expect(hello.role).toBe('device');
    await st.gws.next((m: any) => m.event?.kind === 'device_online');
    const r = await api(s.base, 'POST', '/v1/device/status', { token: st.dtoken, body: { batteryLevel: 77, charging: false, network: 'wifi', permissions: { usageStats: true, location: true } } });
    expect(r.status).toBe(204);
    const ev = await st.gws.next((m: any) => m.event?.kind === 'device_status');
    expect(ev.event.batteryLevel).toBe(77);
    const list = await api(s.base, 'GET', `/v1/families/${st.fid}/devices`, { token: st.token });
    expect(list.body.devices[0]).toMatchObject({ id: st.did, online: true, batteryLevel: 77 });
  });

  it('guardian command reaches the device in realtime and the result comes back', async () => {
    const c = await api(s.base, 'POST', `/v1/families/${st.fid}/devices/${st.did}/commands`, { token: st.token, body: { type: 'ping', payload: {} } });
    expect(c.status).toBe(201);
    expect(c.body.deviceOnline).toBe(true);
    const msg = await st.dws.next((m: any) => m.type === 'command');
    expect(msg.command).toMatchObject({ id: c.body.id, type: 'ping' });
    const res = await api(s.base, 'POST', `/v1/device/commands/${c.body.id}/result`, { token: st.dtoken, body: { status: 'done', result: { pong: true } } });
    expect(res.status).toBe(204);
    const ev = await st.gws.next((m: any) => m.event?.kind === 'command_result');
    expect(ev.event.result).toEqual({ pong: true });
  });

  it('policy updates are pushed to the device', async () => {
    const rules = { dailyLimitMinutes: 120, blockedApps: ['com.example.game'], location: { enabled: true, intervalMinutes: 10 } };
    const r = await api(s.base, 'PUT', `/v1/families/${st.fid}/children/${st.cid}/policy`, { token: st.token, body: { rules } });
    expect(r.status).toBe(200);
    expect(r.body.version).toBe(1);
    const m = await st.dws.next((x: any) => x.type === 'policy');
    expect(m.policy.rules.blockedApps).toEqual(['com.example.game']);
    expect(m.policy.rules.web.safeSearch).toBe(true); // defaults filled
    const bad = await api(s.base, 'PUT', `/v1/families/${st.fid}/children/${st.cid}/policy`, { token: st.token, body: { rules: { dailyLimitMinutes: -5 } } });
    expect(bad.status).toBe(400);
    const stale = await api(s.base, 'PUT', `/v1/families/${st.fid}/children/${st.cid}/policy`, { token: st.token, body: { rules, baseVersion: 0 } });
    expect(stale.status).toBe(400);
  });

  it('offline device receives queued commands on reconnect (store-and-forward)', async () => {
    st.dws.close();
    await st.dws.closed;
    await st.gws.next((m: any) => m.event?.kind === 'device_offline');
    const c = await api(s.base, 'POST', `/v1/families/${st.fid}/devices/${st.did}/commands`, { token: st.token, body: { type: 'locate' } });
    expect(c.body.deviceOnline).toBe(false);
    expect(c.body.status).toBe('pending');
    st.dws = new TestSocket(s.wsUrl, st.dtoken);
    const m = await st.dws.next((x: any) => x.type === 'command');
    expect(m.command.id).toBe(c.body.id);
  });

  it('usage report is aggregated per day', async () => {
    const day = '2026-11-28';
    await api(s.base, 'POST', '/v1/device/usage', { token: st.dtoken, body: { day, apps: [{ appId: 'com.youtube', label: 'YouTube', seconds: 600 }, { appId: 'com.game', seconds: 120 }] } });
    await api(s.base, 'POST', '/v1/device/usage', { token: st.dtoken, body: { day, apps: [{ appId: 'com.youtube', seconds: 900 }] } });
    const r = await api(s.base, 'GET', `/v1/families/${st.fid}/devices/${st.did}/usage?day=${day}`, { token: st.token });
    expect(r.body.totalSeconds).toBe(1020);
    expect(r.body.apps[0]).toMatchObject({ appId: 'com.youtube', appLabel: 'YouTube', seconds: 900 });
  });

  it('locations + geofence enter/exit alerts', async () => {
    const g = await api(s.base, 'POST', `/v1/families/${st.fid}/children/${st.cid}/geofences`, { token: st.token, body: { name: 'Escola', lat: -23.5505, lng: -46.6333, radiusM: 200 } });
    expect(g.status).toBe(201);
    const t = (m: number) => new Date(Date.now() - m * 60000).toISOString();
    await api(s.base, 'POST', '/v1/device/locations', { token: st.dtoken, body: { fixes: [{ lat: -23.56, lng: -46.65, accuracy: 10, recordedAt: t(20) }] } }); // outside, baseline
    const r = await api(s.base, 'POST', '/v1/device/locations', { token: st.dtoken, body: { fixes: [{ lat: -23.5506, lng: -46.6334, accuracy: 15, recordedAt: t(1) }] } });
    expect(r.status).toBe(204);
    const ev = await st.gws.next((m: any) => m.event?.kind === 'alert' && m.event.alert.type === 'geofence_enter');
    expect(ev.event.alert.payload.name).toBe('Escola');
    const locs = await api(s.base, 'GET', `/v1/families/${st.fid}/devices/${st.did}/locations`, { token: st.token });
    expect(locs.body.locations).toHaveLength(2);
  });

  it('SOS + time request -> approval adds a grant to the policy', async () => {
    const sos = await api(s.base, 'POST', '/v1/device/alerts', { token: st.dtoken, body: { type: 'sos', payload: { lat: -23.5, lng: -46.6 } } });
    expect(sos.status).toBe(201);
    await st.gws.next((m: any) => m.event?.alert?.type === 'sos');
    const req = await api(s.base, 'POST', '/v1/device/alerts', { token: st.dtoken, body: { type: 'time_request', payload: { minutes: 30, reason: 'terminar lição' } } });
    const dec = await api(s.base, 'POST', `/v1/families/${st.fid}/alerts/${req.body.id}/decision`, { token: st.token, body: { approve: true } });
    expect(dec.status).toBe(200);
    expect(dec.body.decision.minutes).toBe(30);
    const pm = await st.dws.next((x: any) => x.type === 'policy' && x.policy.version === dec.body.policyVersion);
    expect(pm.policy.rules.grants.at(-1).minutes).toBe(30);
    await st.dws.next((x: any) => x.type === 'time_request_decision');
    expect((await api(s.base, 'POST', `/v1/families/${st.fid}/alerts/${req.body.id}/decision`, { token: st.token, body: { approve: true } })).status).toBe(400);
  });

  it('permission loss raises a tamper alert', async () => {
    await api(s.base, 'POST', '/v1/device/status', { token: st.dtoken, body: { permissions: { usageStats: false, location: true } } });
    const ev = await st.gws.next((m: any) => m.event?.alert?.type === 'permission_lost');
    expect(ev.event.alert.payload.permissions).toEqual(['usageStats']);
  });

  it('isolates families: another guardian cannot see or control this family', async () => {
    const other = await api(s.base, 'POST', '/v1/auth/register', { body: { email: 'outro@example.com', password: 'outra-senha-123', displayName: 'Outro' } });
    const t = other.body.accessToken;
    expect((await api(s.base, 'GET', `/v1/families/${st.fid}/devices`, { token: t })).status).toBe(403);
    expect((await api(s.base, 'POST', `/v1/families/${st.fid}/devices/${st.did}/commands`, { token: t, body: { type: 'ping' } })).status).toBe(403);
    // A device can't call guardian endpoints, a guardian can't call device endpoints
    expect((await api(s.base, 'GET', `/v1/families/${st.fid}/devices`, { token: st.dtoken })).status).toBe(401);
    expect((await api(s.base, 'GET', '/v1/device/policy', { token: st.token })).status).toBe(401);
    // Cross-family IDs inside own family path are rejected too
    expect((await api(s.base, 'POST', `/v1/families/${other.body.familyId}/devices/${st.did}/commands`, { token: t, body: { type: 'ping' } })).status).toBe(404);
  });

  it('refresh token rotation and reuse detection', async () => {
    const r1 = await api(s.base, 'POST', '/v1/auth/refresh', { body: { refreshToken: st.refresh } });
    expect(r1.status).toBe(200);
    const reuse = await api(s.base, 'POST', '/v1/auth/refresh', { body: { refreshToken: st.refresh } });
    expect(reuse.status).toBe(401);
    // whole chain revoked -> new tokens also dead
    expect((await api(s.base, 'POST', '/v1/auth/refresh', { body: { refreshToken: r1.body.refreshToken } })).status).toBe(401);
    expect((await api(s.base, 'GET', '/v1/me', { token: r1.body.accessToken })).status).toBe(401);
    const login = await api(s.base, 'POST', '/v1/auth/login', { body: { email: 'mae@example.com', password: 'senha-forte-123' } });
    expect(login.status).toBe(200);
    st.token = login.body.accessToken;
    expect((await api(s.base, 'POST', '/v1/auth/login', { body: { email: 'mae@example.com', password: 'errada' } })).status).toBe(401);
  });

  it('revoking a device kills its socket and token', async () => {
    const r = await api(s.base, 'DELETE', `/v1/families/${st.fid}/devices/${st.did}`, { token: st.token });
    expect(r.status).toBe(204);
    await st.dws.next((m: any) => m.type === 'revoked');
    expect((await st.dws.closed).code).toBe(4001);
    expect((await api(s.base, 'GET', '/v1/device/policy', { token: st.dtoken })).status).toBe(401);
    const ws = new TestSocket(s.wsUrl, st.dtoken);
    await expect(ws.opened).rejects.toThrow(/401/);
  });

  it('audit log records sensitive actions', async () => {
    const r = await api(s.base, 'GET', `/v1/families/${st.fid}/audit`, { token: st.token });
    const actions = r.body.entries.map((e: any) => e.action);
    for (const a of ['user.register', 'pairing.code_created', 'pairing.claimed', 'policy.update', 'device.revoke', 'command.ping']) expect(actions).toContain(a);
    st.gws.close();
  });
});
