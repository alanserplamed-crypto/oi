import type { WebSocket } from 'ws';

/**
 * In-process registry of live WebSocket connections.
 * Single-instance by design for now (see ARCHITECTURE.md: scale-out via Postgres LISTEN/NOTIFY).
 */
export class Hub {
  private devices = new Map<string, Set<WebSocket>>();
  private families = new Map<string, Set<WebSocket>>();
  private users = new Map<string, Set<WebSocket>>();

  addDevice(deviceId: string, ws: WebSocket) { add(this.devices, deviceId, ws); }
  removeDevice(deviceId: string, ws: WebSocket): boolean { return remove(this.devices, deviceId, ws); }
  addGuardian(familyId: string, ws: WebSocket) { add(this.families, familyId, ws); }
  removeGuardian(familyId: string, ws: WebSocket) { remove(this.families, familyId, ws); }

  onlineDeviceCount(): number { return this.devices.size; }
  addUser(userId: string, ws: WebSocket) { add(this.users, userId, ws); }
  /** Returns true when that was the user's last socket. */
  removeUser(userId: string, ws: WebSocket): boolean { return remove(this.users, userId, ws); }
  sendToUser(userId: string, msg: unknown): boolean { return send(this.users.get(userId), msg); }
  isDeviceOnline(deviceId: string): boolean { return (this.devices.get(deviceId)?.size ?? 0) > 0; }

  /** Returns true if at least one socket received the message. */
  sendToDevice(deviceId: string, msg: unknown): boolean { return send(this.devices.get(deviceId), msg); }
  sendToFamily(familyId: string, msg: unknown): boolean { return send(this.families.get(familyId), msg); }

  /** Close every socket of a device (used on revocation). */
  kickDevice(deviceId: string) {
    for (const ws of this.devices.get(deviceId) ?? []) ws.close(4001, 'revoked');
    this.devices.delete(deviceId);
  }
  kickUser(userId: string) {
    for (const ws of this.users.get(userId) ?? []) ws.close(4003, 'access_changed');
  }
  closeAll() {
    for (const set of [...this.devices.values(), ...this.families.values()]) for (const ws of set) ws.close(1001, 'shutdown');
  }
}

function add(m: Map<string, Set<WebSocket>>, k: string, ws: WebSocket) {
  let s = m.get(k);
  if (!s) m.set(k, (s = new Set()));
  s.add(ws);
}
function remove(m: Map<string, Set<WebSocket>>, k: string, ws: WebSocket): boolean {
  const s = m.get(k);
  if (!s) return true;
  s.delete(ws);
  if (s.size === 0) { m.delete(k); return true; }
  return false;
}
function send(set: Set<WebSocket> | undefined, msg: unknown): boolean {
  if (!set) return false;
  const data = JSON.stringify(msg);
  let ok = false;
  for (const ws of set) if (ws.readyState === 1) { ws.send(data); ok = true; }
  return ok;
}
