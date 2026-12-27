/**
 * @file 会社の解約・取りやめ・持ち出し・90 日の後の削除。
 *
 * 状態の切り替えと削除は、データベースの関数（移行 292）が条件を確かめて行う。ここは、だれが何を持ち出せるかと、消す順番を決める。
 *
 * @see 仕様書 第23.3.3節
 * @see docs/adr/0225-tenant-closing.md
 */

import type pg from 'pg';
import { HR_COMPARTMENT, type Tenant, type User } from '@m2office/shared';
import type { FileStore } from '../files/store.js';
import type { Logger } from '../log/logger.js';
import type { Repository } from '../repository/types.js';
import { revokeGoogleToken } from '../google/oauth.js';
import { EXPORT_PART_LABELS, type ExportPart } from './manifest.js';
import { TenantExport, type ReadyMade } from './export.js';
import { zipStream } from './zip.js';

/** 解約の後に持ち出せる日数（データベースの `m2o_closing_days()` と同じ）。 */
export const CLOSING_DAYS = 90;

/** 解約済みの会社の様子。 */
export interface TenantClosing {
  cancelledAt: string;
  /** これを過ぎるとデータを消す。 */
  purgeAt: string;
  /** 解約した管理者。長く使われずに解約済みになったときは `null`。 */
  cancelledBy: string | null;
  reason: string;
}

/** 解約・取りやめを断るわけ。 */
export class ClosingError extends Error {}

/** 置き場。 */
export interface ClosingStore {
  get(tenantId: string): Promise<TenantClosing | null>;
  /** 解約する。 @returns データを消す日時 @throws {ClosingError} */
  cancel(tenantId: string, userId: string, reason: string): Promise<string>;
  /** 解約を取りやめる。 @returns 戻した状態 @throws {ClosingError} */
  uncancel(tenantId: string, userId: string): Promise<string>;
  /** 90 日を過ぎた会社。 */
  due(): Promise<string[]>;
  /** 封をした鍵のうち、Google の許可かもしれないもの。 */
  sealedGrants(tenantId: string): Promise<string[]>;
  /** データベースから会社を消す。条件に合わなければ `false`。取り消せない */
  purge(tenantId: string): Promise<boolean>;
}

/** 日時の列。読み込む部品によって `Date` でも文字列でも来るので、どちらも ISO 8601 にする。 */
const iso = (v: unknown): string => new Date(v as string | Date).toISOString();

/** PostgreSQL の置き場（アプリのロール）。 */
export class PostgresClosingStore implements ClosingStore {
  constructor(private readonly pool: pg.Pool) {}

  async get(tenantId: string): Promise<TenantClosing | null> {
    const [r] = await this.q(tenantId, 'select cancelled_at, cancelled_at + m2o_closing_days() as purge_at, cancelled_by, reason from tenant_closings where tenant_id = $1', [tenantId]);
    return r ? { cancelledAt: iso(r['cancelled_at']), purgeAt: iso(r['purge_at']), cancelledBy: (r['cancelled_by'] as string | null) ?? null, reason: r['reason'] as string } : null;
  }

  async cancel(tenantId: string, userId: string, reason: string): Promise<string> {
    const [r] = await this.guard(this.q(tenantId, 'select m2o_tenant_cancel($1, $2) as at', [userId, reason]));
    return iso(r!['at']);
  }

  async uncancel(tenantId: string, userId: string): Promise<string> {
    const [r] = await this.guard(this.q(tenantId, 'select m2o_tenant_uncancel($1) as status', [userId]));
    return r!['status'] as string;
  }

  async due(): Promise<string[]> {
    return (await this.pool.query<{ tenant_id: string }>('select tenant_id from m2o_closing_due()')).rows.map((r) => r.tenant_id);
  }

  async sealedGrants(tenantId: string): Promise<string[]> {
    const rows = await this.q(tenantId, `select refresh_token_enc as s from user_google_connections where tenant_id = $1
      union select refresh_token_enc from google_agent_grants where tenant_id = $1 union select secret_enc from tenant_credentials where tenant_id = $1`, [tenantId]);
    return rows.flatMap((r) => (r['s'] ? [r['s'] as string] : []));
  }

  async purge(tenantId: string): Promise<boolean> {
    return !!(await this.pool.query<{ ok: boolean }>('select m2o_tenant_purge($1) as ok', [tenantId])).rows[0]?.ok;
  }

  private async guard<T>(work: Promise<T>): Promise<T> {
    return work.catch((err: unknown) => {
      const m = err instanceof Error ? err.message : '';
      if (m.includes('closing_status')) throw new ClosingError('会社の状態が変わったため、行えませんでした。画面を再読み込みしてください');
      if (m.includes('closing_admin')) throw new ClosingError('この操作は会社の管理者だけができます');
      throw err;
    });
  }

  private async q(tenantId: string, sql: string, params: unknown[]): Promise<Record<string, unknown>[]> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
      const { rows } = await client.query<Record<string, unknown>>(sql, params);
      await client.query('commit');
      return rows;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}

/** 持ち出しの部分と、それを書き出せる人。 */
export interface ExportPartView {
  id: ExportPart;
  label: string;
  /** 見ている本人が書き出せるか。 */
  mine: boolean;
  /** 書き出せる人の名前（`mine` の部分では空）。 */
  people: string[];
}

/** {@link ClosingService} に渡すもの。 */
export interface ClosingDeps {
  store: ClosingStore;
  pool: pg.Pool;
  repo: Pick<Repository, 'listUsers' | 'listUserCompartments' | 'appendAudit'>;
  files: FileStore;
  log: Logger;
  /** 経理の担当・経費の担当（決めていなければ会社の管理者）。 */
  bookOfficers(tenantId: string): Promise<User[]>;
  expenseOfficers(tenantId: string): Promise<User[]>;
  /** 会社の全員で使うクルーの表（`拡張機能の ID:表`）。 */
  sharedTables(tenantId: string): Promise<string[]>;
  /** 読みやすい書き出し（人事の帳簿・電子帳簿）。 */
  readyMade(tenantId: string, userId: string): ReadyMade[];
}

const jst = (iso: string) => new Date(iso).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric' });

/** 会社の解約と持ち出し。 */
export class ClosingService {
  constructor(private readonly deps: ClosingDeps) {}

  get store(): ClosingStore { return this.deps.store; }

  /** 持ち出しの部分ごとに、だれが書き出せるか。中身の無い部分も並べる。 */
  async parts(tenantId: string, user: User): Promise<ExportPartView[]> {
    const users = (await this.deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active');
    const hr: User[] = [];
    for (const u of users) if ((await this.deps.repo.listUserCompartments(tenantId, u.id)).includes(HR_COMPARTMENT)) hr.push(u);
    const view = (id: ExportPart, people: readonly User[]): ExportPartView => ({ id, label: EXPORT_PART_LABELS[id], mine: people.some((u) => u.id === user.id), people: people.map((u) => u.displayName) });
    return [
      { id: 'mine', label: EXPORT_PART_LABELS.mine, mine: true, people: [] },
      view('company', users.filter((u) => u.roles.includes('admin'))),
      view('hr', hr),
      view('books', await this.deps.bookOfficers(tenantId)),
      view('expenses', await this.deps.expenseOfficers(tenantId)),
    ];
  }

  /**
   * 本人が見られる範囲を、1 つの ZIP にして流す。
   *
   * @returns ファイルの名前と、流れる中身
   *
   * @remarks 監査ログに `tenant.export` を残す（だれが・どの部分を）。鍵・トークン・照合のための値は入れない
   */
  async export(tenant: Tenant, user: User): Promise<{ name: string; body: AsyncGenerator<Uint8Array> }> {
    const { repo } = this.deps;
    const parts = await this.parts(tenant.id, user);
    const mine = parts.filter((p) => p.mine).map((p) => p.id);
    const now = new Date();
    await repo.appendAudit({
      id: crypto.randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'tenant.export', targetType: 'tenant', targetId: tenant.id,
      detail: { parts: mine }, occurredAt: now.toISOString(),
    });
    const scope = { tenantId: tenant.id, userId: user.id, parts: mine, compartments: await repo.listUserCompartments(tenant.id, user.id), sharedTables: await this.deps.sharedTables(tenant.id) };
    const files = new TenantExport({ pool: this.deps.pool, files: this.deps.files, log: this.deps.log });
    const others = parts.filter((p) => !p.mine);
    const readme = [
      `${tenant.name} のデータの書き出し`, `書き出した日: ${jst(now.toISOString())}`, `書き出した人: ${user.displayName}`, '',
      '■ 入っているもの', ...mine.map((p) => `・${EXPORT_PART_LABELS[p]}`),
      '表は CSV（Excel で開けます）、文書は Markdown、そのほかは元のファイルのままです。表の見出しのかっこの中は、データベースでの列の名前です。', '',
      ...(others.length ? ['■ 入っていないもの（書き出せるのは次の人です）', ...others.map((p) => `・${p.label}: ${p.people.join('、') || '書き出せる人がいません'}`), ''] : []),
      'ほかの人の会話・依頼・業務の結果・自分だけの名刺は、それぞれの本人が書き出します。取り外したクルーの記録は、作った人の書き出しに入ります。',
      '接続の鍵・端末の登録・パスワードにあたる値は入れていません。Google ドライブに置いたファイルは、会社の Google ドライブに残ります。', '',
    ].join('\r\n');
    const name = `M2Office_${tenant.subdomain}_${now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })}.zip`;
    return { name, body: zipStream(files.entries(scope, this.deps.readyMade(tenant.id, user.id), readme), now) };
  }
}

/** 期限の来た会社の削除に渡すもの。 */
export interface PurgeDeps {
  store: ClosingStore;
  files: Pick<FileStore, 'removeTenant'>;
  /** 封をした鍵を開く。 */
  decrypt(sealed: string): string;
  /** Google の許可を取り消す。省略時は Google へ送る。 */
  revoke?: (token: string) => Promise<boolean>;
  log: Logger;
}

/**
 * 解約から 90 日を過ぎた会社を消す（1 日に 1 回呼ぶ）。
 *
 * @returns 消した会社の数
 *
 * @remarks
 * Google の許可の取り消し → ファイル → データベースの順に消す。途中で失敗したら、その会社は次の日にもう一度行う（何度行っても同じ）。
 * 許可の取り消しは、届かなくても先へ進む（本人が Google の画面から取り消せる）。危険度: 取り消せない削除（条件はデータベースの関数がもう一度確かめる）
 */
export async function purgeClosedTenants(deps: PurgeDeps): Promise<number> {
  const revoke = deps.revoke ?? revokeGoogleToken;
  let n = 0;
  for (const tenantId of await deps.store.due()) {
    try {
      for (const sealed of await deps.store.sealedGrants(tenantId)) {
        let token = '';
        try { token = deps.decrypt(sealed); } catch { continue; }
        // 会社の鍵には、Gemini の鍵なども並ぶ。Google の更新用の許可の形のものだけを送る
        if (token.startsWith('1//')) await revoke(token).catch(() => false);
      }
      await deps.files.removeTenant(tenantId);
      if (await deps.store.purge(tenantId)) {
        n++;
        deps.log.info('解約から 90 日を過ぎた会社のデータを消しました', { tenantId });
      }
    } catch (err) {
      deps.log.error('解約した会社のデータを消せませんでした（次の見回りでもう一度行います）', { tenantId, err });
    }
  }
  return n;
}
