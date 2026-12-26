/**
 * @file マスター管理画面の、アプリのロールの側の口（仕様書 第23.8.15節・第23.8.14節）。
 *
 * ワーカーが動いていることの知らせ（`worker_beats`）と毎晩の数の記録（`m2o_ops_record_daily`）、
 * 顧客の API が運営主体の設定を読むこと（`m2o_operator_profile`）。どれもアプリのロールで、決めた口だけを使う。
 */

import type pg from 'pg';
import { effectiveTaxTable, type LawBulletinPost, type TaxRateEntry } from '@m2office/shared';
import type { EnteredLawTable } from '../hr/law/live.js';
import { toLawGapRow, type LawGapRow } from '../law-bulletins/gaps.js';
import { toBulletinPost } from '../law-watch/bulletin-store.js';
import { toEnteredLawTable } from '../law-watch/official/store.js';
import type { OperatorProfile } from './store.js';

/** 顧客の側が読む運営主体（郵便番号は運営の画面だけが使うので、顧客の側の関数は返さない。移行 178）。 */
export type AppOperatorProfile = Omit<OperatorProfile, 'postalCode'>;
import { monthRange, serviceReports, serviceReportSince, type ServiceIncident, type ServiceReport } from './incidents.js';

/** 運営主体の設定を覚えておく長さ（5 分）。 */
const PROFILE_TTL_MS = 5 * 60_000;

/**
 * アプリのロールの側の口。
 *
 * @remarks 運営の表を直接は触らない。所有者の権限で動く決めた関数と、会社を持たない `worker_beats` だけ
 */
export class OpsAppSide {
  private profile: { at: number; value: AppOperatorProfile | null } | null = null;
  private taxes: { at: number; value: TaxRateEntry[] } | null = null;

  constructor(private readonly pool: pg.Pool) {}

  /** ワーカーが動いていることを書く。1 日より古い知らせは消す。 */
  async beat(id: string, version: string | null): Promise<void> {
    await this.pool.query(
      'insert into worker_beats (id, at, version) values ($1, now(), $2) on conflict (id) do update set at = now(), version = excluded.version',
      [id, version],
    );
    await this.pool.query(`delete from worker_beats where at < now() - interval '1 day'`);
  }

  /**
   * その日（日本時間）の会社ごとの数を運営の表に書く。同じ日は書き替える。
   *
   * @returns 書いた会社の数
   */
  /**
   * その会社に関わる障害・計画停止で、期間に重なるもの（第16.11.3節 G-9）。対象の会社の一覧は受け取らない。
   */
  async serviceIncidents(tenantId: string, from: Date, to: Date): Promise<ServiceIncident[]> {
    const { rows } = await this.pool.query('select * from m2o_service_incidents($1, $2, $3)', [tenantId, from.toISOString(), to.toISOString()]);
    const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
    return rows.map((r) => ({ id: r.id, title: r.title, impact: r.impact, body: r.body, updates: r.updates ?? [], startedAt: iso(r.started_at)!, endedAt: iso(r.ended_at) }));
  }

  /** その会社の、今月までの稼働の報告（新しい月から。12 か月か、会社を作った月まで。第16.11.3節 G-9）。 */
  async serviceReports(tenantId: string, now: Date = new Date()): Promise<ServiceReport[]> {
    const { rows } = await this.pool.query('select created_at from tenants where id = $1', [tenantId]);
    const since = serviceReportSince(now, rows[0] ? new Date(rows[0].created_at as string) : null);
    return serviceReports(since, await this.serviceIncidents(tenantId, monthRange(since).from, now), now);
  }

  async recordDaily(day: string): Promise<number> {
    const { rows } = await this.pool.query('select m2o_ops_record_daily($1::date) as n', [day]);
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * 期限の来た通常の停止を行う（ワーカーが 1 分ごとに呼ぶ。第23.8.6節）。
   *
   * @returns 止めた会社の数
   */
  async applyDueSuspensions(): Promise<number> {
    const { rows } = await this.pool.query('select m2o_ops_apply_due() as n');
    return Number(rows[0]?.n ?? 0);
  }

  /**
   * 期限が来たか切られた代理アクセスの、終わったあとの知らせを会社の管理者へ届ける（ワーカーが 1 分ごとに呼ぶ。第23.6.1節）。
   *
   * @returns 知らせた申請の数
   */
  async sweepProxy(): Promise<number> {
    const { rows } = await this.pool.query('select m2o_proxy_sweep() as n');
    return Number(rows[0]?.n ?? 0);
  }

  /** 会社の停止の予告（止める予定の日時。無ければ `null`）。会社の画面の上の帯に出す。 */
  async suspendAt(tenantId: string): Promise<string | null> {
    const { rows } = await this.pool.query('select m2o_tenant_suspend_at($1) as at', [tenantId]);
    const at = rows[0]?.at;
    return at instanceof Date ? at.toISOString() : at ? String(at) : null;
  }

  /**
   * 消費税の税率の表（運営が直したもの。無ければ同梱の表。第15.1.1.1節）。1 分覚えておく。読めなければ同梱の表
   */
  async taxRates(now = Date.now()): Promise<TaxRateEntry[]> {
    if (this.taxes && now - this.taxes.at < 60_000) return this.taxes.value;
    try {
      const { rows } = await this.pool.query('select * from m2o_tax_rates()');
      const day = (v: unknown) => (v instanceof Date ? new Date(v.getTime() - v.getTimezoneOffset() * 60_000).toISOString().slice(0, 10) : String(v).slice(0, 10));
      const value = effectiveTaxTable(rows.map((r) => ({
        category: r.category, rate: Number(r.rate), from: day(r.from_on), ...(r.to_on ? { to: day(r.to_on) } : {}), planned: r.planned, ...(r.note ? { note: r.note } : {}),
      })));
      this.taxes = { at: now, value };
      return value;
    } catch {
      return effectiveTaxTable(null);
    }
  }

  /**
   * 運営が画面から入れた給与の表（計算に使っているものだけ。仕様書 第59.12.5節）。{@link LiveLawBook} が 1 分ごとに読む。
   *
   * @throws 読めないとき（読む側は、前の表のまま使う）
   */
  async lawTables(): Promise<EnteredLawTable[]> {
    return (await this.pool.query('select * from m2o_law_tables()')).rows.map(toEnteredLawTable);
  }

  /**
   * 運営者が会社に知らせた、制度の変更の文（取り下げたものを含む。仕様書 第59.12.7節）。どの会社にも同じ。
   *
   * @throws 読めないとき（読む側は、次の回にもう一度読む）
   */
  async lawBulletins(): Promise<LawBulletinPost[]> {
    return (await this.pool.query('select * from m2o_law_bulletins()')).rows.map(toBulletinPost);
  }

  /**
   * 運営者が開発に回した、まだ対応していない制度の変更（仕様書 第59.7.1節）。どの会社にも同じ。
   *
   * @throws 読めないとき（読む側は、前に読めたものを使う）
   */
  async lawGaps(): Promise<LawGapRow[]> {
    return (await this.pool.query('select * from m2o_law_gaps()')).rows.map(toLawGapRow);
  }

  /** 運営主体の設定（法人名が入っていなければ `null`）。5 分覚えておく。 */
  async operatorProfile(now = Date.now()): Promise<AppOperatorProfile | null> {
    if (this.profile && now - this.profile.at < PROFILE_TTL_MS) return this.profile.value;
    const { rows } = await this.pool.query('select * from m2o_operator_profile()');
    const r = rows[0];
    const value = r && r.name_ja ? { nameJa: r.name_ja, nameEn: r.name_en, address: r.address, web: r.web, contact: r.contact } : null;
    this.profile = { at: now, value };
    return value;
  }
}
