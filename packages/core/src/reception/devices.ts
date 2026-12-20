/**
 * @file AI の受付の端末（仕様書 第56.4節）。登録（端末に出した 6 桁の番号を、受付の担当が入れる）・端末の鍵・生きている知らせ・
 * つながらない端末の知らせ・違う QR と受付の番号を試しすぎた端末を止めること・1 日に声で受ける回数・端末の役割（来客・出退勤・両方。第56.27節）。
 *
 * - 端末の登録はサイネージと同じ形（第31.5.1節）。端末の鍵はハッシュだけを持つ
 * - 端末の鍵でできるのは、その端末の受付に要ることだけ。予定の一覧・社内の人の一覧・記録は読めない
 * - つながらない知らせは、ふだん動いている時間帯（サイネージと同じ決め方）に 5 分つながらなければ、受付の担当に出す
 *
 * @remarks テナント境界: 置き場は会社ごとに絞る（不変則 I-2）
 */

import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import pg from 'pg';
import { RECEPTION_LIMITS, type ReceptionDevice, type ReceptionDeviceRole, type ReceptionDrawingIssue } from '@m2office/shared';
import { createPool } from '../repository/pool.js';
import type { Repository } from '../repository/types.js';
import { jstSlot, usualSlot } from '../signage/service.js';
import type { ReceptionActor, ReceptionService } from './service.js';

/** 端末がつながっているとみなす、最後の知らせからの時間（ミリ秒）。 */
export const RECEPTION_DEVICE_ONLINE_MS = 2 * 60_000;
/** 登録の番号が効く時間（ミリ秒）。 */
const PAIRING_MS = 10 * 60_000;
const MINUTE = 60_000;
const DAY = 86_400_000;

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
/** 登録の合言葉と端末の鍵の形。 */
export const RECEPTION_SECRET_FORMAT = /^[A-Za-z0-9_-]{32,64}$/;

/** 置き場に持つ端末。 */
export interface StoredDevice {
  id: string;
  name: string;
  role: ReceptionDeviceRole;
  lastSeenAt: string | null;
  /** 3D を描けず、写真の人物に切り替えているわけ（第56.26節） */
  drawingIssue: ReceptionDrawingIssue | null;
  offlineNotifiedAt: string | null;
  passWindowAt: string | null;
  passFailures: number;
  lockedUntil: string | null;
  registeredAt: string;
}

/** 端末の置き場。 */
export interface DeviceStore {
  createPairing(tenantId: string, p: { id: string; code: string; secretHash: string; expiresAt: string }): Promise<void>;
  /** 切れた番号と、新しい `keep` 件より古い番号を消す。 */
  trimPairings(tenantId: string, keep: number, now: Date): Promise<void>;
  findPairingByCode(tenantId: string, code: string, now: Date): Promise<{ id: string } | null>;
  findPairingBySecret(tenantId: string, secretHash: string): Promise<{ id: string; expiresAt: string; deviceId: string | null } | null>;
  setPairingDevice(tenantId: string, id: string, deviceId: string): Promise<void>;
  deletePairing(tenantId: string, id: string): Promise<void>;
  createDevice(tenantId: string, d: { id: string; name: string }, by: string): Promise<void>;
  setDeviceKey(tenantId: string, id: string, keyHash: string): Promise<void>;
  listDevices(tenantId: string): Promise<StoredDevice[]>;
  getDevice(tenantId: string, id: string): Promise<StoredDevice | null>;
  deviceByKey(tenantId: string, keyHash: string): Promise<StoredDevice | null>;
  renameDevice(tenantId: string, id: string, name: string): Promise<boolean>;
  setDeviceRole(tenantId: string, id: string, role: ReceptionDeviceRole): Promise<boolean>;
  removeDevice(tenantId: string, id: string): Promise<boolean>;
  /** 生きている知らせ（最後の時刻を入れ、つながらない知らせを消す）。 */
  touchDevice(tenantId: string, id: string, now: Date, drawingIssue?: ReceptionDrawingIssue | null): Promise<void>;
  setOfflineNotified(tenantId: string, id: string, now: Date): Promise<void>;
  /** 違う QR・番号の数と、止める時刻を入れる。 */
  setPassGuard(tenantId: string, id: string, g: { passWindowAt: string | null; passFailures: number; lockedUntil: string | null }): Promise<void>;
  markPresence(tenantId: string, deviceId: string, day: string, slot: number): Promise<void>;
  /** `sinceDay` 以後の日ごとの時間帯の印。 */
  listPresence(tenantId: string, deviceId: string, sinceDay: string): Promise<{ day: string; slots: bigint }[]>;
  /** 今日の声の受付の回数を 1 足す。上限を超えるなら足さずに `false`。 */
  takeVoice(tenantId: string, day: string, limit: number): Promise<boolean>;
  /** 古い時間帯の印・切れた番号・古い回数・外して 30 日を過ぎた端末を消す。 */
  purge(tenantId: string, now: Date): Promise<void>;
  close?(): Promise<void>;
}

interface DeviceRow {
  id: string; name: string; role: ReceptionDeviceRole; last_seen_at: Date | string | null; drawing_issue: ReceptionDrawingIssue | null; offline_notified_at: Date | string | null;
  pass_window_at: Date | string | null; pass_failures: number; locked_until: Date | string | null; registered_at: Date | string;
}

const isoOrNull = (d: Date | string | null): string | null => (d === null || d === undefined ? null : new Date(d).toISOString());

function toDevice(r: DeviceRow): StoredDevice {
  return {
    id: r.id, name: r.name, role: r.role, lastSeenAt: isoOrNull(r.last_seen_at), drawingIssue: r.drawing_issue, offlineNotifiedAt: isoOrNull(r.offline_notified_at),
    passWindowAt: isoOrNull(r.pass_window_at), passFailures: r.pass_failures, lockedUntil: isoOrNull(r.locked_until),
    registeredAt: new Date(r.registered_at).toISOString(),
  };
}

const DEVICE_COLS = 'id, name, role, last_seen_at, drawing_issue, offline_notified_at, pass_window_at, pass_failures, locked_until, registered_at';

/**
 * PostgreSQL の端末の置き場。
 *
 * @remarks テナント境界: 問い合わせのたびに会社を `app.tenant_id` に入れ、行単位の制限で絞る（移行 240。不変則 I-2）
 */
export class PostgresDeviceStore implements DeviceStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'reception/devices' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<T[]> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const rows = (await client.query<T>(text, params as never[])).rows;
      await client.query('commit');
      return rows;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async createPairing(tenantId: string, p: { id: string; code: string; secretHash: string; expiresAt: string }): Promise<void> {
    await this.q(tenantId, `insert into reception_pairings (id, tenant_id, code, secret_hash, expires_at) values ($1, $2, $3, $4, $5)`,
      [p.id, tenantId, p.code, p.secretHash, p.expiresAt]);
  }

  async trimPairings(tenantId: string, keep: number, now: Date): Promise<void> {
    await this.q(tenantId, `delete from reception_pairings where tenant_id = $1 and (expires_at < $3::timestamptz - interval '1 hour' or id not in (
      select id from reception_pairings where tenant_id = $1 order by created_at desc limit $2))`, [tenantId, keep, now.toISOString()]);
  }

  async findPairingByCode(tenantId: string, code: string, now: Date): Promise<{ id: string } | null> {
    const rows = await this.q<{ id: string }>(tenantId,
      `select id from reception_pairings where tenant_id = $1 and code = $2 and expires_at > $3 and device_id is null limit 1`, [tenantId, code, now.toISOString()]);
    return rows[0] ?? null;
  }

  async findPairingBySecret(tenantId: string, secretHash: string): Promise<{ id: string; expiresAt: string; deviceId: string | null } | null> {
    const rows = await this.q<{ id: string; expires_at: Date | string; device_id: string | null }>(tenantId,
      `select id, expires_at, device_id from reception_pairings where tenant_id = $1 and secret_hash = $2`, [tenantId, secretHash]);
    const r = rows[0];
    return r ? { id: r.id, expiresAt: new Date(r.expires_at).toISOString(), deviceId: r.device_id } : null;
  }

  async setPairingDevice(tenantId: string, id: string, deviceId: string): Promise<void> {
    await this.q(tenantId, `update reception_pairings set device_id = $3 where tenant_id = $1 and id = $2`, [tenantId, id, deviceId]);
  }

  async deletePairing(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `delete from reception_pairings where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async createDevice(tenantId: string, d: { id: string; name: string }, by: string): Promise<void> {
    await this.q(tenantId, `insert into reception_devices (id, tenant_id, name, registered_by) values ($1, $2, $3, $4)`, [d.id, tenantId, d.name, by]);
  }

  async setDeviceKey(tenantId: string, id: string, keyHash: string): Promise<void> {
    await this.q(tenantId, `update reception_devices set key_hash = $3 where tenant_id = $1 and id = $2 and status = 'active'`, [tenantId, id, keyHash]);
  }

  async listDevices(tenantId: string): Promise<StoredDevice[]> {
    return (await this.q<DeviceRow>(tenantId, `select ${DEVICE_COLS} from reception_devices where tenant_id = $1 and status = 'active' order by registered_at`, [tenantId])).map(toDevice);
  }

  async getDevice(tenantId: string, id: string): Promise<StoredDevice | null> {
    const rows = await this.q<DeviceRow>(tenantId, `select ${DEVICE_COLS} from reception_devices where tenant_id = $1 and id = $2 and status = 'active'`, [tenantId, id]);
    return rows[0] ? toDevice(rows[0]) : null;
  }

  async deviceByKey(tenantId: string, keyHash: string): Promise<StoredDevice | null> {
    const rows = await this.q<DeviceRow>(tenantId, `select ${DEVICE_COLS} from reception_devices where tenant_id = $1 and key_hash = $2 and status = 'active'`, [tenantId, keyHash]);
    return rows[0] ? toDevice(rows[0]) : null;
  }

  async renameDevice(tenantId: string, id: string, name: string): Promise<boolean> {
    return (await this.q<{ id: string }>(tenantId, `update reception_devices set name = $3 where tenant_id = $1 and id = $2 and status = 'active' returning id`, [tenantId, id, name])).length > 0;
  }

  async setDeviceRole(tenantId: string, id: string, role: ReceptionDeviceRole): Promise<boolean> {
    return (await this.q<{ id: string }>(tenantId, `update reception_devices set role = $3 where tenant_id = $1 and id = $2 and status = 'active' returning id`, [tenantId, id, role])).length > 0;
  }

  async removeDevice(tenantId: string, id: string): Promise<boolean> {
    return (await this.q<{ id: string }>(tenantId,
      `update reception_devices set status = 'removed', key_hash = null, removed_at = now() where tenant_id = $1 and id = $2 and status = 'active' returning id`, [tenantId, id])).length > 0;
  }

  async touchDevice(tenantId: string, id: string, now: Date, drawingIssue: ReceptionDrawingIssue | null = null): Promise<void> {
    await this.q(tenantId, `update reception_devices set last_seen_at = $3, drawing_issue = $4, offline_notified_at = null where tenant_id = $1 and id = $2`, [tenantId, id, now.toISOString(), drawingIssue]);
  }

  async setOfflineNotified(tenantId: string, id: string, now: Date): Promise<void> {
    await this.q(tenantId, `update reception_devices set offline_notified_at = $3 where tenant_id = $1 and id = $2`, [tenantId, id, now.toISOString()]);
  }

  async setPassGuard(tenantId: string, id: string, g: { passWindowAt: string | null; passFailures: number; lockedUntil: string | null }): Promise<void> {
    await this.q(tenantId, `update reception_devices set pass_window_at = $3, pass_failures = $4, locked_until = $5 where tenant_id = $1 and id = $2`,
      [tenantId, id, g.passWindowAt, g.passFailures, g.lockedUntil]);
  }

  async markPresence(tenantId: string, deviceId: string, day: string, slot: number): Promise<void> {
    await this.q(tenantId, `insert into reception_device_presence (tenant_id, device_id, day, slots) values ($1, $2, $3, $4)
      on conflict (device_id, day) do update set slots = reception_device_presence.slots | excluded.slots`,
    [tenantId, deviceId, day, (1n << BigInt(slot)).toString()]);
  }

  async listPresence(tenantId: string, deviceId: string, sinceDay: string): Promise<{ day: string; slots: bigint }[]> {
    const rows = await this.q<{ day: string; slots: string }>(tenantId,
      `select day::text, slots::text from reception_device_presence where tenant_id = $1 and device_id = $2 and day >= $3 order by day`, [tenantId, deviceId, sinceDay]);
    return rows.map((r) => ({ day: r.day, slots: BigInt(r.slots) }));
  }

  async takeVoice(tenantId: string, day: string, limit: number): Promise<boolean> {
    const rows = await this.q<{ count: number }>(tenantId, `insert into reception_voice_days (tenant_id, day, count) values ($1, $2, 1)
      on conflict (tenant_id, day) do update set count = reception_voice_days.count + 1 where reception_voice_days.count < $3
      returning count`, [tenantId, day, limit]);
    return rows.length > 0 && rows[0]!.count <= limit;
  }

  async purge(tenantId: string, now: Date): Promise<void> {
    const t = now.toISOString();
    await this.q(tenantId, `delete from reception_pairings where tenant_id = $1 and expires_at < $2::timestamptz - interval '1 hour'`, [tenantId, t]);
    await this.q(tenantId, `delete from reception_device_presence where tenant_id = $1 and day < ($2::timestamptz at time zone 'Asia/Tokyo')::date - 14`, [tenantId, t]);
    await this.q(tenantId, `delete from reception_voice_days where tenant_id = $1 and day < ($2::timestamptz at time zone 'Asia/Tokyo')::date - 7`, [tenantId, t]);
    await this.q(tenantId, `delete from reception_devices where tenant_id = $1 and status = 'removed' and removed_at < $2::timestamptz - interval '30 days'`, [tenantId, t]);
  }
}

/** テスト用のメモリの置き場。 */
export class MemoryDeviceStore implements DeviceStore {
  readonly pairings = new Map<string, { tenantId: string; code: string; secretHash: string; expiresAt: string; deviceId: string | null; createdAt: number }>();
  readonly devices = new Map<string, StoredDevice & { tenantId: string; keyHash: string | null; status: 'active' | 'removed' }>();
  readonly presence = new Map<string, bigint>();
  readonly voiceDays = new Map<string, number>();

  async createPairing(tenantId: string, p: { id: string; code: string; secretHash: string; expiresAt: string }): Promise<void> {
    this.pairings.set(p.id, { tenantId, code: p.code, secretHash: p.secretHash, expiresAt: p.expiresAt, deviceId: null, createdAt: Date.now() });
  }
  async trimPairings(): Promise<void> { /* メモリでは減らさない */ }
  async findPairingByCode(tenantId: string, code: string, now: Date): Promise<{ id: string } | null> {
    for (const [id, p] of this.pairings) if (p.tenantId === tenantId && p.code === code && !p.deviceId && Date.parse(p.expiresAt) > now.getTime()) return { id };
    return null;
  }
  async findPairingBySecret(tenantId: string, secretHash: string): Promise<{ id: string; expiresAt: string; deviceId: string | null } | null> {
    for (const [id, p] of this.pairings) if (p.tenantId === tenantId && p.secretHash === secretHash) return { id, expiresAt: p.expiresAt, deviceId: p.deviceId };
    return null;
  }
  async setPairingDevice(_tenantId: string, id: string, deviceId: string): Promise<void> {
    const p = this.pairings.get(id);
    if (p) p.deviceId = deviceId;
  }
  async deletePairing(_tenantId: string, id: string): Promise<void> {
    this.pairings.delete(id);
  }
  async createDevice(tenantId: string, d: { id: string; name: string }): Promise<void> {
    this.devices.set(d.id, {
      tenantId, id: d.id, name: d.name, role: 'visitor', keyHash: null, status: 'active', lastSeenAt: null, drawingIssue: null, offlineNotifiedAt: null,
      passWindowAt: null, passFailures: 0, lockedUntil: null, registeredAt: new Date().toISOString(),
    });
  }
  private active(tenantId: string, id: string) {
    const d = this.devices.get(id);
    return d && d.tenantId === tenantId && d.status === 'active' ? d : null;
  }
  private static strip(d: StoredDevice & { tenantId: string; keyHash: string | null; status: string }): StoredDevice {
    const { tenantId: _t, keyHash: _k, status: _s, ...rest } = d;
    return { ...rest };
  }
  async setDeviceKey(tenantId: string, id: string, keyHash: string): Promise<void> {
    const d = this.active(tenantId, id);
    if (d) d.keyHash = keyHash;
  }
  async listDevices(tenantId: string): Promise<StoredDevice[]> {
    return [...this.devices.values()].filter((d) => d.tenantId === tenantId && d.status === 'active').map(MemoryDeviceStore.strip);
  }
  async getDevice(tenantId: string, id: string): Promise<StoredDevice | null> {
    const d = this.active(tenantId, id);
    return d ? MemoryDeviceStore.strip(d) : null;
  }
  async deviceByKey(tenantId: string, keyHash: string): Promise<StoredDevice | null> {
    const d = [...this.devices.values()].find((x) => x.tenantId === tenantId && x.status === 'active' && x.keyHash === keyHash);
    return d ? MemoryDeviceStore.strip(d) : null;
  }
  async renameDevice(tenantId: string, id: string, name: string): Promise<boolean> {
    const d = this.active(tenantId, id);
    if (d) d.name = name;
    return !!d;
  }
  async setDeviceRole(tenantId: string, id: string, role: ReceptionDeviceRole): Promise<boolean> {
    const d = this.active(tenantId, id);
    if (d) d.role = role;
    return !!d;
  }
  async removeDevice(tenantId: string, id: string): Promise<boolean> {
    const d = this.active(tenantId, id);
    if (d) { d.status = 'removed'; d.keyHash = null; }
    return !!d;
  }
  async touchDevice(tenantId: string, id: string, now: Date, drawingIssue: ReceptionDrawingIssue | null = null): Promise<void> {
    const d = this.active(tenantId, id);
    if (d) { d.lastSeenAt = now.toISOString(); d.drawingIssue = drawingIssue; d.offlineNotifiedAt = null; }
  }
  async setOfflineNotified(tenantId: string, id: string, now: Date): Promise<void> {
    const d = this.active(tenantId, id);
    if (d) d.offlineNotifiedAt = now.toISOString();
  }
  async setPassGuard(tenantId: string, id: string, g: { passWindowAt: string | null; passFailures: number; lockedUntil: string | null }): Promise<void> {
    const d = this.active(tenantId, id);
    if (d) Object.assign(d, g);
  }
  async markPresence(_tenantId: string, deviceId: string, day: string, slot: number): Promise<void> {
    const k = `${deviceId}|${day}`;
    this.presence.set(k, (this.presence.get(k) ?? 0n) | (1n << BigInt(slot)));
  }
  async listPresence(_tenantId: string, deviceId: string, sinceDay: string): Promise<{ day: string; slots: bigint }[]> {
    return [...this.presence.entries()].map(([k, slots]) => ({ id: k.split('|')[0], day: k.split('|')[1]!, slots }))
      .filter((x) => x.id === deviceId && x.day >= sinceDay).map(({ day, slots }) => ({ day, slots })).sort((a, b) => a.day.localeCompare(b.day));
  }
  async takeVoice(tenantId: string, day: string, limit: number): Promise<boolean> {
    const k = `${tenantId}|${day}`;
    const n = this.voiceDays.get(k) ?? 0;
    if (n >= limit) return false;
    this.voiceDays.set(k, n + 1);
    return true;
  }
  async purge(): Promise<void> { /* メモリでは消さない */ }
}

/** 端末の処理に要るもの。 */
export interface ReceptionDevicesDeps {
  store: DeviceStore;
  repo: Repository;
  /** 受付の担当かを見る・受付の担当を引く */
  reception: Pick<ReceptionService, 'access' | 'isDesk' | 'deskUsers'>;
  now?(): Date;
}

/** 端末の鍵で確かめた端末。 */
export type KioskDevice = StoredDevice;

/**
 * 受付の端末。
 *
 * @remarks 危険度: 低（会社の受付の端末を増やす・外す。社外への送信もお金の確定も無い。ADR-0028）
 */
export class ReceptionDevices {
  constructor(private readonly deps: ReceptionDevicesDeps) {}

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  /** 会社が受付を入れているか。 */
  async enabled(tenantId: string): Promise<boolean> {
    return (await this.deps.repo.getTenantSettings(tenantId)).reception.enabled;
  }

  /** 画面に出す形。 */
  view(d: StoredDevice): ReceptionDevice {
    const online = !!d.lastSeenAt && this.now().getTime() - Date.parse(d.lastSeenAt) < RECEPTION_DEVICE_ONLINE_MS;
    return { id: d.id, name: d.name, role: d.role, lastSeenAt: d.lastSeenAt, online, drawingIssue: d.drawingIssue, registeredAt: d.registeredAt };
  }

  // ---- 登録（第56.4節） -----------------------------------------------------------------------

  /** 登録の番号を作る（端末から。ログインなし）。 */
  async createPairing(tenantId: string, secret: unknown): Promise<{ code: string; expiresAt: string } | { error: string }> {
    if (typeof secret !== 'string' || !RECEPTION_SECRET_FORMAT.test(secret)) return { error: '登録の合言葉が違います' };
    const now = this.now();
    await this.deps.store.trimPairings(tenantId, 4, now);
    let code = '';
    for (let i = 0; i < 20 && !code; i++) {
      const c = String(randomInt(0, 1_000_000)).padStart(6, '0');
      if (!(await this.deps.store.findPairingByCode(tenantId, c, now))) code = c;
    }
    if (!code) return { error: '番号を作れませんでした。もう一度お試しください' };
    const expiresAt = new Date(now.getTime() + PAIRING_MS).toISOString();
    await this.deps.store.createPairing(tenantId, { id: randomUUID(), code, secretHash: hash(secret), expiresAt });
    return { code, expiresAt };
  }

  /** 登録されたか（端末から）。登録されていれば、このときに端末の鍵を作って 1 度だけ返す。 */
  async pollPairing(tenantId: string, secret: unknown): Promise<{ status: 'waiting' | 'expired' } | { status: 'registered'; key: string; deviceId: string }> {
    if (typeof secret !== 'string' || !RECEPTION_SECRET_FORMAT.test(secret)) return { status: 'expired' };
    const p = await this.deps.store.findPairingBySecret(tenantId, hash(secret));
    if (!p) return { status: 'expired' };
    if (p.deviceId) {
      const key = randomBytes(32).toString('base64url');
      await this.deps.store.setDeviceKey(tenantId, p.deviceId, hash(key));
      await this.deps.store.deletePairing(tenantId, p.id);
      return { status: 'registered', key, deviceId: p.deviceId };
    }
    return Date.parse(p.expiresAt) < this.now().getTime() ? { status: 'expired' } : { status: 'waiting' };
  }

  /** 受付の担当か（端末を足す・外す・名前を変えるのは、管理者と代わりの人だけ）。 */
  private async desk(who: ReceptionActor): Promise<boolean> {
    return !!(await this.deps.reception.access(who.tenantId, who.userId)) && this.deps.reception.isDesk(who.tenantId, who.userId);
  }

  /**
   * 番号で端末を登録する（受付の担当）。
   *
   * @remarks 危険度: 低（会社の受付の端末を増やす。ADR-0028）
   */
  async claim(who: ReceptionActor, code: unknown, name: unknown): Promise<{ device: ReceptionDevice } | { error: string; status: number }> {
    if (!(await this.desk(who))) return { error: '端末を登録できるのは、管理者と受付の担当だけです', status: 403 };
    const c = String(code ?? '').normalize('NFKC').replace(/\s/g, '');
    const p = /^\d{6}$/.test(c) ? await this.deps.store.findPairingByCode(who.tenantId, c, this.now()) : null;
    if (!p) return { error: '番号が見つからないか、切れています。端末に出ている番号を確かめてください', status: 404 };
    const list = await this.deps.store.listDevices(who.tenantId);
    if (list.length >= RECEPTION_LIMITS.deviceMax) return { error: `受付の端末は ${RECEPTION_LIMITS.deviceMax} 台までです。使っていない端末を削除してください`, status: 409 };
    let n = String(name ?? '').trim().slice(0, RECEPTION_LIMITS.deviceNameChars) || `受付 ${list.length + 1}`;
    if (list.some((d) => d.name === n)) n = `${n.slice(0, RECEPTION_LIMITS.deviceNameChars - 3)} ${list.length + 1}`;
    const id = randomUUID();
    await this.deps.store.createDevice(who.tenantId, { id, name: n }, who.userId);
    await this.deps.store.setPairingDevice(who.tenantId, p.id, id);
    await this.audit(who, 'reception.device_add', id, { name: n });
    return { device: this.view((await this.deps.store.getDevice(who.tenantId, id))!) };
  }

  /** 端末の一覧（受付の担当）。 */
  async list(who: ReceptionActor): Promise<ReceptionDevice[] | null> {
    if (!(await this.desk(who))) return null;
    return (await this.deps.store.listDevices(who.tenantId)).map((d) => this.view(d));
  }

  /** 端末の名前を変える（受付の担当）。 */
  async rename(who: ReceptionActor, id: string, name: unknown): Promise<{ device: ReceptionDevice } | { error: string; status: number }> {
    if (!(await this.desk(who))) return { error: '端末の名前を変えられるのは、管理者と受付の担当だけです', status: 403 };
    const n = String(name ?? '').trim().slice(0, RECEPTION_LIMITS.deviceNameChars);
    if (!n) return { error: '名前を入れてください', status: 400 };
    if ((await this.deps.store.listDevices(who.tenantId)).some((d) => d.id !== id && d.name === n)) return { error: '同じ名前の端末があります', status: 409 };
    if (!(await this.deps.store.renameDevice(who.tenantId, id, n))) return { error: '端末が見つかりません', status: 404 };
    return { device: this.view((await this.deps.store.getDevice(who.tenantId, id))!) };
  }

  /** 人事・給与が社員証の打刻を許しているか（許していなければ、端末はいつも来客として動く。第56.27節）。 */
  async badgeAllowed(tenantId: string): Promise<boolean> {
    const hr = (await this.deps.repo.getTenantSettings(tenantId)).hr;
    return hr.enabled && hr.terminal.badgeAllowed;
  }

  /** いま効いている役割（社員証の打刻を許していなければ来客）。 */
  async effectiveRole(tenantId: string, d: KioskDevice): Promise<ReceptionDeviceRole> {
    return d.role !== 'visitor' && (await this.badgeAllowed(tenantId)) ? d.role : 'visitor';
  }

  /**
   * 端末の役割を変える（受付の担当）。出退勤を受けるには、人事区画の人が社員証の打刻を許していること。
   *
   * @remarks 危険度: 低（端末が受けるものを変える。社外への送信もお金の確定も無い。ADR-0028）
   */
  async setRole(who: ReceptionActor, id: string, role: unknown): Promise<{ device: ReceptionDevice } | { error: string; status: number }> {
    if (!(await this.desk(who))) return { error: '端末の役割を変えられるのは、管理者と受付の担当だけです', status: 403 };
    if (role !== 'visitor' && role !== 'attendance' && role !== 'both') return { error: '役割が違います', status: 400 };
    if (role !== 'visitor' && !(await this.badgeAllowed(who.tenantId))) return { error: '出退勤に使うには、人事・給与の担当者が「受付の端末で、社員証の QR で打てる」を入れてください', status: 409 };
    if (!(await this.deps.store.setDeviceRole(who.tenantId, id, role))) return { error: '端末が見つかりません', status: 404 };
    await this.audit(who, 'reception.device_role', id, { role });
    return { device: this.view((await this.deps.store.getDevice(who.tenantId, id))!) };
  }

  /** 端末を削除する（鍵はその場で効かなくなる。受付の担当）。 */
  async remove(who: ReceptionActor, id: string): Promise<boolean> {
    if (!(await this.desk(who))) return false;
    const ok = await this.deps.store.removeDevice(who.tenantId, id);
    if (ok) await this.audit(who, 'reception.device_remove', id, {});
    return ok;
  }

  /** 端末の鍵から端末を引く（端末から）。 */
  async byKey(tenantId: string, key: string | null | undefined): Promise<KioskDevice | null> {
    if (!key || !RECEPTION_SECRET_FORMAT.test(key)) return null;
    return this.deps.store.deviceByKey(tenantId, hash(key));
  }

  /**
   * 生きている知らせ（端末から。1 分ごと）。ふだん動いている時間帯の印も付ける。
   *
   * @param drawing 3D を描けず、写真の人物に切り替えているわけ（第56.26節）。決まった値のほかは無いものとして扱う
   */
  async heartbeat(tenantId: string, d: KioskDevice, drawing?: unknown): Promise<void> {
    const now = this.now();
    await this.deps.store.touchDevice(tenantId, d.id, now, drawing === 'webgl' || drawing === 'model' || drawing === 'slow' ? drawing : null);
    const { day, slot } = jstSlot(now);
    await this.deps.store.markPresence(tenantId, d.id, day, slot);
  }

  // ---- 違う QR・番号を試しすぎた端末を止める（第56.6節） ----------------------------------

  /** 止めているなら、止める時刻。 */
  locked(d: KioskDevice): string | null {
    return d.lockedUntil && Date.parse(d.lockedUntil) > this.now().getTime() ? d.lockedUntil : null;
  }

  /**
   * 違う QR・番号を数える。1 分に 10 回を超えたら 10 分止め、受付の担当に知らせる。
   *
   * @returns 止めたら true
   */
  async failedPass(tenantId: string, d: KioskDevice): Promise<boolean> {
    const now = this.now();
    const fresh = d.passWindowAt && now.getTime() - Date.parse(d.passWindowAt) < MINUTE;
    const failures = fresh ? d.passFailures + 1 : 1;
    const windowAt = fresh ? d.passWindowAt : now.toISOString();
    if (failures > RECEPTION_LIMITS.passFailuresPerMinute) {
      const until = new Date(now.getTime() + RECEPTION_LIMITS.passLockMinutes * MINUTE).toISOString();
      await this.deps.store.setPassGuard(tenantId, d.id, { passWindowAt: null, passFailures: 0, lockedUntil: until });
      await this.alert(tenantId, `受付の端末「${d.name}」を ${RECEPTION_LIMITS.passLockMinutes} 分止めました`,
        `違う QR か受付の番号が、1 分に ${RECEPTION_LIMITS.passFailuresPerMinute} 回を超えて試されました。${RECEPTION_LIMITS.passLockMinutes} 分たつと戻ります。そのあいだ、声とタッチの呼び出しは使えます。`);
      return true;
    }
    await this.deps.store.setPassGuard(tenantId, d.id, { passWindowAt: windowAt, passFailures: failures, lockedUntil: d.lockedUntil });
    return false;
  }

  /** QR・番号が合ったら、数を戻す。 */
  async passOk(tenantId: string, d: KioskDevice): Promise<void> {
    if (d.passFailures > 0) await this.deps.store.setPassGuard(tenantId, d.id, { passWindowAt: null, passFailures: 0, lockedUntil: d.lockedUntil });
  }

  // ---- 1 日に声で受ける回数（第56.18節） ----------------------------------------------------

  /** 声の受付を 1 回使う。今日の上限を超えるなら false（QR とタッチの呼び出しだけにする）。 */
  async takeVoice(tenantId: string): Promise<boolean> {
    const limit = (await this.deps.repo.getTenantSettings(tenantId)).reception.dailyVoiceLimit;
    if (limit <= 0) return false;
    return this.deps.store.takeVoice(tenantId, jstSlot(this.now()).day, limit);
  }

  // ---- 見回り（ワーカーから） ----------------------------------------------------------------

  /**
   * つながらない端末を、受付の担当に知らせる（第56.4節）。ふだん動いている時間帯に 5 分つながらなければ 1 度だけ。
   * あわせて、切れた番号・古い印・外した端末を片付ける。
   *
   * @returns 知らせた端末の数
   */
  async sweep(tenantId: string): Promise<number> {
    const now = this.now();
    await this.deps.store.purge(tenantId, now);
    if (!(await this.enabled(tenantId))) return 0;
    const { day, slot } = jstSlot(now);
    const since = jstSlot(new Date(now.getTime() - 14 * DAY)).day;
    let notified = 0;
    for (const d of await this.deps.store.listDevices(tenantId)) {
      if (!d.lastSeenAt || d.offlineNotifiedAt) continue;
      if (now.getTime() - Date.parse(d.lastSeenAt) < RECEPTION_LIMITS.offlineMinutes * MINUTE) continue;
      const days = (await this.deps.store.listPresence(tenantId, d.id, since)).filter((x) => x.day !== day);
      if (!usualSlot(days, slot)) continue;
      await this.alert(tenantId, `受付の端末「${d.name}」が未接続です`, '端末の電源とネットワーク、受付のページが開いたままかを確かめてください。');
      await this.deps.store.setOfflineNotified(tenantId, d.id, now);
      notified++;
    }
    return notified;
  }

  /** 受付の担当に知らせる（「受付」の知らせを切った人には出さない）。 */
  private async alert(tenantId: string, title: string, body: string): Promise<void> {
    const now = this.now().toISOString();
    for (const u of await this.deps.reception.deskUsers(tenantId)) {
      const prefs = await this.deps.repo.getUserSettings(tenantId, u.id).catch(() => null);
      if (prefs?.notifications.kinds.reception === false) continue;
      await this.deps.repo.createNotification({
        id: randomUUID(), tenantId, userId: u.id, kind: 'reception', title, body, runId: null, readAt: null, createdAt: now,
      });
    }
  }

  private async audit(who: ReceptionActor, action: string, targetId: string, detail: Record<string, unknown>): Promise<void> {
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId: who.tenantId, actorType: 'user', actorId: who.userId, action,
      targetType: 'reception_device', targetId, detail, occurredAt: this.now().toISOString(),
    });
  }
}
