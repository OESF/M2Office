/**
 * @file 会社がクルーをコミュニティに公開する（仕様書 第54.7.3節・第50.19.10節 M4-1「会社が出す」、Q-416・Q-498）。クラウド版だけ。
 *
 * AI が作った「出す形」（会社の情報を除いたもの）を、管理者が見て承認するまで会社の中に下書きとして置く。
 * 承認したら、決めた関数（`m2o_submit_crew`）でマスター管理画面の受け付け「クルーの公開」に置く。
 * コミュニティに載せるか公式のひな形にするかは、運営が受け付けで決める。載せたものの取り下げも、同じ受け付けに頼む。
 * 会社の API は受け付けに置けるだけで、受け付けを読めない。運営は届いたもののほかは見られない（第23.6節）。
 * 下書きは 7 日で消す（承認しなかったもの）。
 */

import pg from 'pg';
import { createPool } from '../repository/pool.js';
import { isoOf } from './store.js';

/** 出す形の下書き（管理者の承認を待つもの）。 */
export interface TemplateShareDraft {
  id: string;
  tenantId: string;
  /** 元の拡張機能。 */
  extensionId: string;
  /** ひな形の名前（`template.{name}` の名前の部分）。 */
  name: string;
  /** ひな形の名前（日本語）。 */
  title: string;
  summary: string;
  /** 出す形のファイル（パス → Base64）。 */
  files: Record<string, string>;
  /** 除いたもの（会社の実際の値は書かない）。 */
  removed: string[];
  /** 一般の例に直したもの。 */
  changed: string[];
  /** AI の点検で気になったこと（AI への悪い指示のおそれ。運営に見せる。第54.7.3節）。無ければ空。 */
  review: string[];
  /** ファイルから取り込んだ自社のクルーで、管理者が「自分たちが書いたもの」と確かめたか。 */
  ownWork: boolean;
  createdBy: string;
  createdAt: string;
}

/** 下書きを残す日数（承認しなかったもの）。 */
export const SHARE_DRAFT_KEEP_DAYS = 7;

/** 出す形の下書きと、受け付けへ置く口。 */
export interface TemplateShareStore {
  saveDraft(d: TemplateShareDraft): Promise<void>;
  getDraft(tenantId: string, id: string): Promise<TemplateShareDraft | null>;
  deleteDraft(tenantId: string, id: string): Promise<void>;
  /**
   * 下書きをマスター管理画面の受け付けに置く（管理者が承認したあとに呼ぶ）。
   *
   * @returns 受け付けの番号
   * @remarks 危険度: external-send（会社のものを運営へ出す）。呼ぶのは管理者の承認のあとだけ
   */
  submit(tenantId: string, d: TemplateShareDraft, by: string, author: string | null): Promise<string>;
  /**
   * コミュニティに載せたクルーの取り下げを、運営の受け付けに頼む（第54.7.3節）。
   *
   * @returns 受け付けの番号。載せたものが無ければ `not_published`、頼み済みなら `already_requested` を投げる
   * @remarks 危険度: external-send（運営へ頼みを出す）。呼ぶのは管理者の承認のあとだけ
   */
  requestWithdrawal(tenantId: string, extensionId: string, reason: string, by: string): Promise<string>;
}

/** 取り下げを頼めないときの理由。 */
export class CrewWithdrawalError extends Error {
  constructor(readonly code: 'not_published' | 'already_requested') {
    super(code);
  }
}

export class PostgresTemplateShareStore implements TemplateShareStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'template-share' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  /** 会社を決めた取引の中で `fn` を行う（行単位の制限を効かせる）。 */
  private async tx<T>(tenantId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const out = await fn(client);
      await client.query('commit');
      return out;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async saveDraft(d: TemplateShareDraft): Promise<void> {
    await this.tx(d.tenantId, async (c) => {
      await c.query(`delete from extension_share_drafts where tenant_id = $1 and created_at < now() - make_interval(days => $2)`, [d.tenantId, SHARE_DRAFT_KEEP_DAYS]);
      await c.query(
        `insert into extension_share_drafts (id, tenant_id, extension_id, name, title, summary, files, removed, changed, review, own_work, created_by, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [d.id, d.tenantId, d.extensionId, d.name, d.title, d.summary, JSON.stringify(d.files), JSON.stringify(d.removed), JSON.stringify(d.changed),
          JSON.stringify(d.review), d.ownWork, d.createdBy, d.createdAt],
      );
    });
  }

  async getDraft(tenantId: string, id: string): Promise<TemplateShareDraft | null> {
    return this.tx(tenantId, async (c) => {
      const { rows } = await c.query(
        `select * from extension_share_drafts where tenant_id = $1 and id = $2 and created_at >= now() - make_interval(days => $3)`, [tenantId, id, SHARE_DRAFT_KEEP_DAYS],
      );
      const r = rows[0];
      return r ? {
        id: r.id, tenantId: r.tenant_id, extensionId: r.extension_id, name: r.name, title: r.title, summary: r.summary,
        files: r.files, removed: r.removed, changed: r.changed, review: r.review ?? [], ownWork: r.own_work === true, createdBy: r.created_by, createdAt: isoOf(r.created_at),
      } : null;
    });
  }

  async deleteDraft(tenantId: string, id: string): Promise<void> {
    await this.tx(tenantId, (c) => c.query(`delete from extension_share_drafts where tenant_id = $1 and id = $2`, [tenantId, id]));
  }

  async submit(tenantId: string, d: TemplateShareDraft, by: string, author: string | null): Promise<string> {
    return this.tx(tenantId, async (c) => {
      const { rows } = await c.query(
        'select m2o_submit_crew($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) as id',
        [tenantId, d.extensionId, d.name, d.title, d.summary, JSON.stringify(d.files), JSON.stringify(d.removed), JSON.stringify(d.changed),
          JSON.stringify(d.review), author, by],
      );
      await c.query(`delete from extension_share_drafts where tenant_id = $1 and id = $2`, [tenantId, d.id]);
      return String(rows[0]?.id ?? '');
    });
  }

  async requestWithdrawal(tenantId: string, extensionId: string, reason: string, by: string): Promise<string> {
    return this.tx(tenantId, async (c) => {
      const { rows } = await c.query('select m2o_request_crew_withdrawal($1, $2, $3, $4) as id', [tenantId, extensionId, reason, by]).catch((err: unknown) => {
        const msg = (err as Error).message;
        if (msg === 'not_published' || msg === 'already_requested') throw new CrewWithdrawalError(msg);
        throw err;
      });
      return String(rows[0]?.id ?? '');
    });
  }
}

/** 試すための、記憶の中の置き場。受け付けに置いたものは `submitted` に残る。 */
export class MemoryTemplateShareStore implements TemplateShareStore {
  readonly drafts: TemplateShareDraft[] = [];
  readonly submitted: (TemplateShareDraft & { by: string; author: string | null })[] = [];
  /** コミュニティに載ったことにする拡張機能の ID（試すときに入れる）。 */
  readonly published = new Set<string>();
  readonly withdrawals: { extensionId: string; reason: string; by: string }[] = [];

  async saveDraft(d: TemplateShareDraft): Promise<void> {
    this.drafts.push(d);
  }

  async getDraft(tenantId: string, id: string): Promise<TemplateShareDraft | null> {
    return this.drafts.find((d) => d.tenantId === tenantId && d.id === id) ?? null;
  }

  async deleteDraft(tenantId: string, id: string): Promise<void> {
    const i = this.drafts.findIndex((d) => d.tenantId === tenantId && d.id === id);
    if (i >= 0) this.drafts.splice(i, 1);
  }

  async submit(tenantId: string, d: TemplateShareDraft, by: string, author: string | null): Promise<string> {
    this.submitted.push({ ...d, by, author });
    await this.deleteDraft(tenantId, d.id);
    return `sub-${this.submitted.length}`;
  }

  async requestWithdrawal(_tenantId: string, extensionId: string, reason: string, by: string): Promise<string> {
    if (!this.published.has(extensionId)) throw new CrewWithdrawalError('not_published');
    if (this.withdrawals.some((w) => w.extensionId === extensionId)) throw new CrewWithdrawalError('already_requested');
    this.withdrawals.push({ extensionId, reason, by });
    return `wd-${this.withdrawals.length}`;
  }
}
