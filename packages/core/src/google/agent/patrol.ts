/**
 * @file MCP に切り替えた会社の、見回りの加減（仕様書 第14.3.6.7節・第14.3.6.8節、ADR-0199）。
 *
 * Google の 1 日の量は、会社（プロジェクト）ごと・製品ごとに数え、社員全員で分け合う。だから見回りの間隔は、
 * **つないでいる人数から自動で決める**。実際の量が多い日は、さらに空ける。人に設定させない（ADR-0028）。
 * REST の会社の見回りには何もしない。
 */

import { randomUUID } from 'node:crypto';
import { ConnectorUnavailableError, type ConnectorPrincipal } from '../../connectors/types.js';
import type { Logger } from '../../log/logger.js';
import type { Repository } from '../../repository/types.js';
import type { GoogleMcpUsageMeter } from './meter.js';
import { pacificDayOf, type GoogleMcpProduct } from './products.js';
import type { GoogleAgentRoutes } from './routing.js';
import type { GoogleAgentStore, GoogleMcpLimits } from './store.js';

/** 見回りの間隔。`daytime` は、日本時間の 8 時〜20 時だけ見る。 */
export interface PatrolPace { minutes: number; daytime: boolean }

/**
 * 見回りの種類。
 *
 * - `mail`: メールの整理。人数で決める
 * - `calendar`: 会議の準備と来客の予定。人数で決める
 * - `reply`: 送ったメールへの返事
 * - `light`: 注文書・配信停止の返信など、急がないもの
 * - `calendar-sync`: 作業の期日をカレンダーに入れる
 * - `minutes`: 終わった会議を見て、議事録を作り始める。人数で決める
 * - `inbox`: 問い合わせの窓口のアカウント（会社に 1 つ）
 * - `views`: 資料をいつ開いたか（ドライブ）
 * - `crm`: お客様の記録に入れる予定
 */
export type PatrolKind = 'mail' | 'calendar' | 'reply' | 'light' | 'calendar-sync' | 'minutes' | 'inbox' | 'views' | 'crm';

const PRODUCT: Record<PatrolKind, GoogleMcpProduct> = {
  mail: 'gmail', reply: 'gmail', light: 'gmail', inbox: 'gmail',
  calendar: 'calendar', 'calendar-sync': 'calendar', minutes: 'calendar', crm: 'calendar',
  views: 'drive',
};

/** 見る時間帯（日本時間の時）。 */
const DAY_FROM = 8;
const DAY_TO = 20;
const DAY_MINUTES = (DAY_TO - DAY_FROM) * 60;
/** メールの整理の、1 回の量（検索 1 回）と、1 人 1 日の読み取りの量の見込み。 */
const CHECK_UNITS = 10;
const READ_UNITS = 40;
/** カレンダーの見回りの量のうち、終わった会議を見る分。残りを、会議の準備と来客の予定で分け合う。 */
const MINUTES_SHARE = 0.15;
/** 窓口のアカウントの見回りが 1 日に使う量の見込み（検索 60 回と、読み取り）。メールの整理の間隔を決めるときに、先に取り分ける。 */
export const INBOX_UNITS = 700;
/** 管理者に知らせ、間隔を空け始める割合と、見回りを止める割合。 */
const SLOW_RATE = 0.8;
const STOP_RATE = 0.94;
/** Google の設定で読めなかった人を、もう一度試すまでの間。 */
const HOLD_MS = 3 * 3_600_000;
/** 間隔の誤差（ワーカーは 1 分ごとに確かめる）。 */
const SLACK_MS = 30_000;
/** 人数を数え直すまでの間。 */
const PEOPLE_TTL_MS = 5 * 60_000;

const jstHour = (ms: number) => new Date(ms + 9 * 3_600_000).getUTCHours();
const inDaytime = (ms: number) => jstHour(ms) >= DAY_FROM && jstHour(ms) < DAY_TO;

/**
 * メールの整理の間隔を、人数から決める。
 *
 * @returns 既定の上限（5,000 回。人の頼みごとに 1,000 回）では、4 人までは 15 分ごと・1 日中、7 人までは 8 時〜20 時に 15 分ごと、
 *   14 人までは 30 分ごと、25 人までは 60 分ごと。それより多ければ、収まるようにさらに空ける
 */
export function mailPace(people: number, limits: GoogleMcpLimits): PatrolPace {
  const each = (limits.daily - limits.reserve) / Math.max(people, 1);
  const cost = (p: PatrolPace) => ((p.daytime ? DAY_MINUTES : 1440) / p.minutes) * CHECK_UNITS + READ_UNITS;
  for (const p of [{ minutes: 15, daytime: false }, { minutes: 15, daytime: true }, { minutes: 30, daytime: true }, { minutes: 60, daytime: true }]) {
    if (cost(p) <= each) return p;
  }
  const checks = Math.max(1, Math.floor((each - READ_UNITS) / CHECK_UNITS));
  return { minutes: Math.ceil(DAY_MINUTES / checks), daytime: true };
}

/** カレンダーの見回りの間隔。2 つの見回り（会議の準備・来客の予定）で分け合う。会議の直前の準備に間に合うよう、30 分より空けない。 */
export function calendarPace(people: number, limits: GoogleMcpLimits): PatrolPace {
  return { minutes: Math.min(30, Math.max(10, Math.ceil((1440 * 2 * people) / ((limits.daily - limits.reserve) * (1 - MINUTES_SHARE))))), daytime: false };
}

/** 終わった会議を見る間隔。文字起こしは会議の少し後にできるので、30 分より短くはしない。 */
export function minutesPace(people: number, limits: GoogleMcpLimits): PatrolPace {
  const checks = Math.floor(((limits.daily - limits.reserve) * MINUTES_SHARE) / Math.max(people, 1));
  return { minutes: Math.ceil(DAY_MINUTES / Math.min(24, Math.max(1, checks))), daytime: true };
}

/** 窓口のアカウントの間隔。お客様への返事が遅れないよう、昼は 15 分ごとを保ち、夜は 60 分ごとに空ける。 */
export function inboxPace(slow: boolean, now: number): PatrolPace {
  return { minutes: slow ? 60 : inDaytime(now) ? 15 : 60, daytime: slow };
}

/** Google の設定（確かめ・管理者の禁止）で読めなかったか。 */
export function isGoogleBlocked(err: unknown): err is ConnectorUnavailableError {
  return err instanceof ConnectorUnavailableError && (err.kind === 'needs-answer' || err.kind === 'policy-blocked');
}

/** {@link GooglePatrol} の依存。 */
export interface GooglePatrolDeps {
  routes: Pick<GoogleAgentRoutes, 'of'>;
  store: GoogleAgentStore;
  meter: GoogleMcpUsageMeter;
  repo: Repository;
  logger?: Logger;
  now?: () => number;
}

/** 見回りの加減の役。ワーカーの見回りは、Google を読む前にここに聞く。 */
export class GooglePatrol {
  private readonly people = new Map<string, { n: number; at: number }>();
  private readonly turns = new Map<string, number>();
  private readonly holds = new Map<string, number>();

  constructor(private readonly deps: GooglePatrolDeps) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  /** AI の読み書きが MCP で動く会社か。 */
  async isMcp(tenantId: string): Promise<boolean> {
    return await this.deps.routes.of(tenantId) === 'mcp';
  }

  /** 見回りが使う許可のある人。MCP の会社では、AI のための許可をした人。 */
  async connections(tenantId: string): Promise<{ userId: string; scopes: string[] }[]> {
    return await this.isMcp(tenantId) ? this.deps.store.grants(tenantId) : this.deps.repo.listGoogleConnections(tenantId);
  }

  /** 本人の、見回りが使う許可。無ければ `null`。 */
  async connection(p: ConnectorPrincipal): Promise<{ scopes: string[] } | null> {
    return await this.isMcp(p.tenantId) ? this.deps.store.grant(p.tenantId, p.userId) : this.deps.repo.getGoogleConnection(p.tenantId, p.userId);
  }

  /** つないでいて、止められていない人の数。 */
  private async peopleOf(tenantId: string): Promise<number> {
    const hit = this.people.get(tenantId);
    if (hit && this.now() - hit.at < PEOPLE_TTL_MS) return hit.n;
    const [grants, users] = await Promise.all([this.deps.store.grants(tenantId), this.deps.repo.listUsers(tenantId)]);
    const active = new Set(users.filter((u) => u.status === 'active').map((u) => u.id));
    const n = grants.filter((g) => active.has(g.userId)).length;
    this.people.set(tenantId, { n, at: this.now() });
    return n;
  }

  /** 問い合わせの窓口のアカウントに、AI のための許可があるか。 */
  private async hasInbox(tenantId: string): Promise<boolean> {
    return !!(await this.deps.repo.getTenantCredential(tenantId, 'inquiry_mailbox_agent').catch(() => null));
  }

  /** いまの間隔。見回りを止めるときは `null`。 */
  async pace(tenantId: string, kind: PatrolKind): Promise<PatrolPace | null> {
    const limits = await this.deps.meter.limits();
    const used = await this.deps.meter.unitsToday(tenantId, PRODUCT[kind]) / limits.daily;
    if (used >= STOP_RATE) return null;
    const slow = used >= SLOW_RATE;
    if (kind === 'light') return slow ? null : { minutes: 180, daytime: true };
    if (kind === 'reply') return { minutes: slow ? 120 : 60, daytime: true };
    if (kind === 'calendar-sync') return slow ? null : { minutes: 60, daytime: false };
    if (kind === 'inbox') return inboxPace(slow, this.now());
    if (kind === 'views') return slow ? null : { minutes: 60, daytime: true };
    if (kind === 'crm') return slow ? null : { minutes: 180, daytime: true };
    const people = await this.peopleOf(tenantId);
    if (kind === 'calendar') return slow ? { minutes: 30, daytime: false } : calendarPace(people, limits);
    if (kind === 'minutes') {
      const m = minutesPace(people, limits);
      return slow ? { ...m, minutes: Math.max(120, m.minutes * 2) } : m;
    }
    // 窓口のアカウントも、同じ会社の量から使う
    const share = await this.hasInbox(tenantId) ? { ...limits, daily: Math.max(limits.reserve, limits.daily - INBOX_UNITS) } : limits;
    const p = mailPace(people, share);
    return slow ? { minutes: Math.max(60, p.minutes * 2), daytime: true } : p;
  }

  /**
   * 見る番か（前に見た時刻を、呼ぶ側が持っているとき）。
   *
   * @param last 前に見た時刻。まだなら `null`
   * @returns MCP の会社でなければ `null`（呼ぶ側の、今までの間隔で決める）
   */
  async due(p: ConnectorPrincipal, kind: PatrolKind, last: number | null, now: Date): Promise<boolean | null> {
    if (!await this.isMcp(p.tenantId)) return null;
    if (PRODUCT[kind] === 'gmail' && (this.holds.get(`${p.tenantId}:${p.userId}`) ?? 0) > now.getTime()) return false;
    const pace = await this.pace(p.tenantId, kind);
    if (!pace || (pace.daytime && !inDaytime(now.getTime()))) return false;
    return last === null || now.getTime() - last >= pace.minutes * 60_000 - SLACK_MS;
  }

  /**
   * 見る番か（時刻をここで覚える）。`true` を返したら、見たものとして数える。MCP の会社でなければ、いつも `true`。
   *
   * @param key 同じ種類の中で、別に数えるもの（人・依頼など）
   * @remarks 覚えるのはメモリーの中だけ。ワーカーを起こし直すと、1 度だけ早く見る
   */
  async turn(p: ConnectorPrincipal, kind: PatrolKind, key: string, now: Date): Promise<boolean> {
    const id = `${p.tenantId}:${kind}:${key}`;
    const due = await this.due(p, kind, this.turns.get(id) ?? null, now);
    if (due) this.turns.set(id, now.getTime());
    return due ?? true;
  }

  /**
   * メールの見回りが止まっているとみなすか。MCP の会社でなければ `null`。
   *
   * @remarks 夜のあいだと、上限のために止めているあいだは、止まっているとは出さない
   */
  async mailStale(tenantId: string, checkedAt: string | null, now: Date): Promise<boolean | null> {
    if (!await this.isMcp(tenantId)) return null;
    const pace = await this.pace(tenantId, 'mail');
    if (!checkedAt || !pace) return false;
    const t = now.getTime();
    if (!pace.daytime) return t - Date.parse(checkedAt) > 2 * pace.minutes * 60_000;
    if (!inDaytime(t)) return false;
    const opened = Math.floor((t + 9 * 3_600_000) / 86_400_000) * 86_400_000 + (DAY_FROM - 9) * 3_600_000;
    return t - Math.max(Date.parse(checkedAt), opened) > 2 * pace.minutes * 60_000;
  }

  /** Google の設定で読めないため、しばらく試さない人か。 */
  held(p: ConnectorPrincipal, now: Date): boolean {
    return (this.holds.get(`${p.tenantId}:${p.userId}`) ?? 0) > now.getTime();
  }

  /** 3 時間は試さない（知らせは呼ぶ側が出す）。 */
  hold(p: ConnectorPrincipal, now: Date): void {
    this.holds.set(`${p.tenantId}:${p.userId}`, now.getTime() + HOLD_MS);
  }

  /**
   * 見回りが、Google の設定でメールを読めなかった。3 時間は試さず、本人と管理者に 1 度だけ知らせる（仕様書 第14.3.6.7節）。
   *
   * @remarks 問いは人に溜めない（見回りの問いに答えさせない）
   */
  async blocked(p: ConnectorPrincipal, now: Date): Promise<void> {
    this.hold(p, now);
    try {
      const at = now.toISOString();
      const first = await this.deps.store.markReadBlocked(p.tenantId, p.userId, at);
      const users = await this.deps.repo.listUsers(p.tenantId);
      const admins = first.company ? users.filter((u) => u.status === 'active' && u.roles.includes('admin')).map((u) => u.id) : [];
      for (const id of admins) {
        await this.notify(p.tenantId, id, 'AI が社外の人からのメールを読めていません',
          '会社の Google の設定が、AI が社外のデータを読む前に確かめることになっているため、メールの見回りが止まっています。Google の管理コンソールの「AI とエージェント」で、社外のデータの読み取りの設定を見直してください。', at);
      }
      if (first.user && !admins.includes(p.userId)) {
        await this.notify(p.tenantId, p.userId, '社外の人からのメールを読めていません',
          '会社の Google の設定のため、メールの見回りが止まっています。管理者の設定が要ります。直るまでは、Gmail で確かめてください。', at);
      }
    } catch (err) {
      this.deps.logger?.warn('メールを読めないことを知らせられませんでした', { tenantId: p.tenantId, userId: p.userId, err });
    }
  }

  /** また読めるようになった。次に読めなくなったら、もう一度知らせる。 */
  async readable(p: ConnectorPrincipal): Promise<void> {
    this.holds.delete(`${p.tenantId}:${p.userId}`);
    await this.deps.store.clearReadBlocked(p.tenantId, p.userId).catch(() => undefined);
  }

  /**
   * 上限の 80% を超えた日が 3 日続いたら、管理者に知らせる（仕様書 第14.3.6.8節）。続いているあいだは 7 日に 1 度。
   *
   * @returns 知らせたら `true`
   */
  async noticeUsage(tenantId: string): Promise<boolean> {
    const { store, repo } = this.deps;
    if (!await this.isMcp(tenantId)) return false;
    const { daily } = await this.deps.meter.limits();
    const days = [1, 2, 3].map((n) => pacificDayOf(this.now() - n * 86_400_000));
    const rows = await store.usage(tenantId, days[2]!);
    const busy = days.every((d) => rows.some((r) => r.day === d && r.units >= daily * SLOW_RATE));
    if (!busy || !await store.markUsageNoticed(tenantId, pacificDayOf(this.now()))) return false;
    const at = new Date(this.now()).toISOString();
    for (const u of await repo.listUsers(tenantId)) {
      if (u.status !== 'active' || !u.roles.includes('admin')) continue;
      await this.notify(tenantId, u.id, 'AI が使える Google の量が、上限に近い日が続いています',
        '見回りの間隔は自動で空けています。人の頼みごとが止まることがあるときは、メールの整理が要らない人に、秘書へ「メールは見なくていい」と伝えてもらってください。量は、管理者ページの「接続」で見られます。', at);
    }
    return true;
  }

  private async notify(tenantId: string, userId: string, title: string, body: string, at: string): Promise<void> {
    await this.deps.repo.createNotification({ id: randomUUID(), tenantId, userId, kind: 'failure', title, body, runId: null, readAt: null, createdAt: at });
  }
}
