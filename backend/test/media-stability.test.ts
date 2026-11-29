import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classify, statusFor } from '../src/mediaReasons.js';
import { api, startServer, TestSocket } from './helpers.js';

// Grace period is 1 s in tests (MEDIA_RECONNECT_GRACE_SECONDS in helpers.ts).
let s: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => { s = await startServer(); });
afterAll(async () => { await s.stop(); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function family(email: string) {
  const r = await api(s.base, 'POST', '/v1/auth/register', { body: { email, password: 'senha-forte-123', displayName: 'Resp ' + email } });
  const c = await api(s.base, 'POST', `/v1/families/${r.body.familyId}/children`, { token: r.body.accessToken, body: { name: 'Filho' } });
  const p = await api(s.base, 'POST', `/v1/families/${r.body.familyId}/children/${c.body.id}/pairing-codes`, { token: r.body.accessToken });
  const claim = await api(s.base, 'POST', '/v1/pair/claim', { body: { code: p.body.code, platform: 'android', name: 'Cel', appVersion: '0.3.0' } });
  return { token: r.body.accessToken as string, fid: r.body.familyId as string, dtoken: claim.body.deviceToken as string, did: claim.body.deviceId as string };
}
async function viewer(token: string) {
  const t = await api(s.base, 'POST', '/v1/ws-ticket', { token });
  const v = new TestSocket(`${s.wsUrl}?ticket=${t.body.ticket}`, '');
  await v.next((m: any) => m.type === 'hello');
  return v;
}
async function device(dtoken: string) {
  const d = new TestSocket(s.wsUrl, dtoken);
  await d.next((m: any) => m.type === 'hello');
  return d;
}
const row = async (id: string) => (await s.db.query('SELECT * FROM media_sessions WHERE id = $1', [id])).rows[0];

/** Request -> accept -> device reports the peer connected ("live"). */
async function liveSession(f: Awaited<ReturnType<typeof family>>, v: TestSocket, d: TestSocket, kind = 'camera') {
  const r = await api(s.base, 'POST', `/v1/families/${f.fid}/devices/${f.did}/media-sessions`, { token: f.token, body: { kind } });
  expect(r.status).toBe(201);
  const req = await d.next((m: any) => m.type === 'media_request');
  expect(req.session.reconnectGraceSeconds).toBe(1);
  d.send({ type: 'media_accept', sessionId: r.body.id, battery: 70 });
  await v.next((m: any) => m.type === 'media' && m.sessionId === r.body.id && m.status === 'accepted');
  // a viewer signal alone no longer means "active": only real media flow does
  v.send({ type: 'signal', sessionId: r.body.id, data: { sdp: { type: 'offer', sdp: 'v=0', gen: 1 } } });
  await d.next((m: any) => m.type === 'signal');
  expect((await row(r.body.id)).status).toBe('accepted');
  d.send({ type: 'media_state', sessionId: r.body.id, state: 'live', detail: { gen: 1 } });
  await v.next((m: any) => m.type === 'media' && m.sessionId === r.body.id && m.status === 'active');
  expect((await row(r.body.id)).live_at).not.toBeNull();
  return r.body.id as string;
}

describe('reason classification', () => {
  it('maps codes (with optional detail) to categories and final status', () => {
    expect(classify('ended_by_viewer').category).toBe('voluntary');
    expect(classify('ended_on_device_notification').category).toBe('voluntary');
    expect(classify('reconnect_timeout:peer_failed').category).toBe('network');
    expect(classify('process_killed:low_memory').category).toBe('system');
    expect(classify('screen_projection_stopped_by_system').category).toBe('system');
    expect(classify('max_duration').category).toBe('policy');
    expect(classify('sdp_error').category).toBe('error');
    expect(classify('something_new').category).toBe('other');
    expect(statusFor('voluntary')).toBe('ended');
    expect(statusFor('network')).toBe('failed');
    expect(statusFor('system')).toBe('failed');
  });
});

describe('live session stability', () => {
  const st: Record<string, any> = {};

  it('device signaling drop -> interrupted -> device resumes within grace -> active again; timeline recorded', async () => {
    st.f = await family('stab1@lab.test');
    st.v = await viewer(st.f.token);
    let d = await device(st.f.dtoken);
    const id = await liveSession(st.f, st.v, d);
    d.close(); await d.closed;
    const intr = await st.v.next((m: any) => m.type === 'media' && m.status === 'interrupted');
    expect(intr).toMatchObject({ sessionId: id, cause: 'device_disconnected', graceSeconds: 1 });
    expect(intr.causeLabel).toBeTruthy();
    d = await device(st.f.dtoken);
    d.send({ type: 'media_resume', sessionId: id });
    const resumed = await d.next((m: any) => m.type === 'media_resumed');
    expect(resumed.iceServers.length).toBeGreaterThan(0); // fresh TURN credentials for the new peer connection
    await st.v.next((m: any) => m.type === 'media' && m.status === 'active' && m.resumed);
    await st.v.next((m: any) => m.type === 'media_state' && m.state === 'device_resumed');
    const r = await row(id);
    expect(r).toMatchObject({ status: 'active', interruptions: 1, interruption_cause: null, interrupted_at: null });
    expect(Number(r.interrupted_ms)).toBeGreaterThan(0);
    await sleep(1300); // grace would have fired by now if not cleared
    expect((await row(id)).status).toBe('active');
    const ev = await api(s.base, 'GET', `/v1/families/${st.f.fid}/media-sessions/${id}/events`, { token: st.f.token });
    expect(ev.body.events.map((e: any) => e.type)).toEqual(['requested', 'accepted', 'live', 'interrupted', 'device_resumed', 'resumed']);
    st.d = d; st.id = id;
  });

  it('WebRTC reconnecting reported by the device interrupts; live again resolves; guardian ends remotely (voluntary, no alert)', async () => {
    const { v, d, id, f } = st;
    d.send({ type: 'media_state', sessionId: id, state: 'reconnecting', cause: 'peer_failed' });
    expect((await v.next((m: any) => m.type === 'media_state' && m.state === 'reconnecting')).cause).toBe('peer_failed');
    await v.next((m: any) => m.type === 'media' && m.status === 'interrupted' && m.cause === 'peer_failed');
    // the viewer renegotiates with a new generation; signaling still flows while interrupted
    v.send({ type: 'signal', sessionId: id, data: { sdp: { type: 'offer', sdp: 'v=0', gen: 2 } } });
    expect((await d.next((m: any) => m.type === 'signal')).data.sdp.gen).toBe(2);
    d.send({ type: 'signal', sessionId: id, data: { sdp: { type: 'answer', sdp: 'v=0', gen: 2 } } });
    await v.next((m: any) => m.type === 'signal' && m.data.sdp?.gen === 2);
    d.send({ type: 'media_state', sessionId: id, state: 'live', detail: { gen: 2 } });
    await v.next((m: any) => m.type === 'media' && m.status === 'active' && m.resumed);
    expect((await row(id)).interruptions).toBe(2);
    const live = await api(s.base, 'GET', `/v1/families/${f.fid}/devices/${f.did}/media-sessions/live`, { token: f.token });
    expect(live.body.session).toMatchObject({ id, status: 'active', requestedByMe: true, interruptions: 2 });
    expect(live.body.session.liveState.state).toBe('live');
    expect(live.body.iceServers.length).toBeGreaterThan(0);
    expect((await api(s.base, 'POST', `/v1/families/${f.fid}/media-sessions/${id}/end`, { token: f.token, body: { reason: 'ended_by_viewer' } })).status).toBe(204);
    expect((await d.next((m: any) => m.type === 'media_end')).reason).toBe('ended_by_viewer');
    const end = await v.next((m: any) => m.type === 'media' && m.status === 'ended');
    expect(end).toMatchObject({ endedBy: 'viewer', category: 'voluntary' });
    expect((await row(id)).end_category).toBe('voluntary');
    const alerts = await api(s.base, 'GET', `/v1/families/${f.fid}/alerts`, { token: f.token });
    expect(alerts.body.alerts.filter((a: any) => a.type === 'media_stopped')).toHaveLength(0);
    // the device can't revive an ended session: resume returns the final reason
    d.send({ type: 'media_resume', sessionId: id });
    expect((await d.next((m: any) => m.type === 'media_end')).reason).toBe('ended_by_viewer');
  });

  it('device gone longer than the grace -> failed (network) + persistent alert; post-mortem refines the cause', async () => {
    const { v, f } = st;
    let d = st.d as TestSocket;
    const id = await liveSession(f, v, d, 'screen');
    d.close(); await d.closed;
    await v.next((m: any) => m.type === 'media' && m.status === 'interrupted');
    const end = await v.next((m: any) => m.type === 'media' && m.status === 'failed', 4000);
    expect(end).toMatchObject({ reason: 'device_disconnected', category: 'network', endedBy: 'server' });
    const alerts = await api(s.base, 'GET', `/v1/families/${f.fid}/alerts`, { token: f.token });
    const a = alerts.body.alerts.find((x: any) => x.type === 'media_stopped' && x.payload.sessionId === id);
    expect(a.payload).toMatchObject({ reason: 'device_disconnected', category: 'network', kind: 'screen' });
    // app process was killed by Android; after restart the agent reports what happened
    d = await device(f.dtoken);
    d.send({ type: 'media_end', sessionId: id, reason: 'process_killed:low_memory', postMortem: true, error: 'ApplicationExitInfo REASON_LOW_MEMORY' });
    const pm = await v.next((m: any) => m.type === 'media' && m.postMortem);
    expect(pm).toMatchObject({ reason: 'process_killed:low_memory', category: 'system' });
    const r = await row(id);
    expect(r).toMatchObject({ status: 'failed', end_reason: 'process_killed:low_memory', end_category: 'system' });
    const ev = await api(s.base, 'GET', `/v1/families/${f.fid}/media-sessions/${id}/events`, { token: f.token });
    expect(ev.body.events.map((e: any) => e.type).slice(-3)).toEqual(['interrupted', 'ended', 'post_mortem']);
    st.d = d;
  });

  it('system stop (MediaProjection) is reported as system; voluntary stop on the device as voluntary', async () => {
    const { v, f } = st;
    const d = st.d as TestSocket;
    const a = await liveSession(f, v, d, 'screen');
    d.send({ type: 'media_end', sessionId: a, reason: 'screen_projection_stopped_by_system', battery: 60 });
    expect(await v.next((m: any) => m.type === 'media' && m.sessionId === a && m.status === 'failed')).toMatchObject({ category: 'system' });
    const b = await liveSession(f, v, d, 'camera');
    d.send({ type: 'media_end', sessionId: b, reason: 'ended_on_device_notification' });
    expect(await v.next((m: any) => m.type === 'media' && m.sessionId === b && m.status === 'ended')).toMatchObject({ category: 'voluntary', endedBy: 'device' });
    const list = await api(s.base, 'GET', `/v1/families/${f.fid}/media-sessions`, { token: f.token });
    const lb = list.body.sessions.find((x: any) => x.id === b);
    expect(lb).toMatchObject({ endCategory: 'voluntary', endedBy: 'device' });
    expect(lb.endLabel).toContain('ENCERRAR');
    expect(lb.liveAt).toBeTruthy();
  });

  it('viewer tab gone -> interrupted (viewer_disconnected); viewer back -> resumed', async () => {
    const { f } = st;
    const d = st.d as TestSocket;
    st.v.close();
    let v = await viewer(f.token);
    const id = await liveSession(f, v, d);
    v.close();
    await sleep(200);
    const r1 = await row(id);
    expect(r1).toMatchObject({ status: 'interrupted', interruption_cause: 'viewer_disconnected' });
    v = await viewer(f.token);
    await v.next((m: any) => m.type === 'media' && m.sessionId === id && m.status === 'active' && m.resumed);
    // device + viewer causes overlap: session stays interrupted until both are resolved
    d.send({ type: 'media_state', sessionId: id, state: 'capture_paused', cause: 'camera_disconnected' });
    await v.next((m: any) => m.type === 'media' && m.status === 'interrupted' && m.cause === 'camera_disconnected');
    const end = await v.next((m: any) => m.type === 'media' && m.sessionId === id && m.status === 'failed', 4000);
    expect(end).toMatchObject({ reason: 'camera_unavailable:camera_disconnected', category: 'system' });
    st.v = v;
  });

  it('unlinking the device during a live session ends it immediately (policy)', async () => {
    const { v, f } = st;
    const d = st.d as TestSocket;
    const id = await liveSession(f, v, d);
    expect((await api(s.base, 'DELETE', `/v1/families/${f.fid}/devices/${f.did}`, { token: f.token })).status).toBe(204);
    const end = await v.next((m: any) => m.type === 'media' && m.sessionId === id && ['ended', 'failed'].includes(m.status));
    expect(end).toMatchObject({ reason: 'device_unlinked', category: 'policy' });
  });

  it('server restart: sessions left live are closed as server_restarted', async () => {
    const f = await family('stab2@lab.test');
    await s.db.query(`INSERT INTO media_sessions (family_id, device_id, kind, status, accepted_at) VALUES ($1,$2,'camera','active', now())`, [f.fid, f.did]);
    expect(await s.media.recoverAfterRestart()).toBe(1);
    const r = (await s.db.query('SELECT status, end_reason, end_category FROM media_sessions WHERE device_id = $1', [f.did])).rows[0];
    expect(r).toEqual({ status: 'failed', end_reason: 'server_restarted', end_category: 'error' });
  });
});
