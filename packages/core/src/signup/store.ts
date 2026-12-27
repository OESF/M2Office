/**
 * @file クラウド版の申し込みのデータベースの口（仕様書 第23.3.1節・第23.3節、ADR-0157）。ロールごとに決めた関数だけを呼ぶ。
 *
 * - {@link SignupStore}: 申し込みの口（`m2office_signup`）。業務の表も運営の表も直接は読まない
 * - {@link SignupIdleStore}: ワーカー（アプリのロール）。長く使われない会社の片付け
 *
 * 第 0.630.0 版で料金と請求を取り除いた（すべて無償）。申し込みの設定の読み書きは、マスター管理画面の口 `OpsStore` に置く。
 */

import type pg from 'pg';

/** データベースの関数が断った理由（`raise exception` の文）を取り出す。英小文字と `_` だけの文なら理由の符号とみなす。 */
export function signupRefusal(err: unknown): string | null {
  const msg = err instanceof Error ? err.message : '';
  return /^[a-z_]+$/.test(msg) ? msg : null;
}

/** 申し込みの口が見る受付の様子（公開してよいものだけ）。 */
export interface SignupStatus {
  /** いま申し込めるか（受付が開いていて、規約がそろい、上限に達していない）。 */
  open: boolean;
  /** 受け付ける会社の数の上限に達して止めているか。 */
  full: boolean;
  /** いまの利用規約の版。 */
  termsVersion: string;
}

/** 申し込みの口の側の口（`m2office_signup`）。 */
export class SignupStore {
  constructor(private readonly pool: pg.Pool) {}

  /** 受付の様子。 */
  async status(): Promise<SignupStatus> {
    const { rows } = await this.pool.query<{ open: boolean; is_full: boolean; terms_version: string }>('select * from ops.signup_status()');
    const r = rows[0];
    return { open: r?.open === true, full: r?.is_full === true, termsVersion: r?.terms_version ?? '' };
  }

  /** 申し込みのページが見せる利用規約（版と本文。第23.3.1節）。 */
  async terms(): Promise<{ version: string; text: string }> {
    const { rows } = await this.pool.query<{ version: string; body: string }>('select * from ops.signup_terms()');
    const r = rows[0];
    return { version: r?.version ?? '', text: r?.body ?? '' };
  }

  /** サブドメインの空き。 */
  async subdomainFree(subdomain: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ f: boolean }>('select ops.signup_subdomain_free($1) as f', [subdomain]);
    return rows[0]?.f === true;
  }

  /** そのドメインの会社のサブドメイン（無ければ null）。 */
  async domainTenant(domain: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ s: string | null }>('select ops.signup_domain_tenant($1) as s', [domain]);
    return rows[0]?.s ?? null;
  }

  /**
   * 会社を稼働中で作る。
   *
   * @returns 作った会社の ID
   * @throws 受付が閉じている（`signup_closed`）・規約が変わった（`terms_changed`）・上限に達した（`signup_full`）とき。理由は {@link signupRefusal} で取り出す
   */
  async provision(v: { subdomain: string; name: string; domain: string; admin: string; termsVersion: string }): Promise<string> {
    const { rows } = await this.pool.query<{ t: string }>('select ops.signup_provision($1, $2, $3, $4, $5) as t', [v.subdomain, v.name, v.domain, v.admin, v.termsVersion]);
    return rows[0]!.t;
  }
}

/** 長く使われない会社の片付けで起きたこと。 */
export interface IdleAction {
  tenantId: string;
  /** `notice` は 180 日で管理者に知らせた、`cancelled` はさらに 30 日たって解約済みにした。 */
  action: 'notice' | 'cancelled';
}

/** ワーカーの側の口（アプリのロール）。 */
export class SignupIdleStore {
  constructor(private readonly pool: pg.Pool) {}

  /** 長く使われない会社の知らせと解約を 1 回分進める。 */
  async idle(): Promise<IdleAction[]> {
    const { rows } = await this.pool.query<{ tenant_id: string; action: 'notice' | 'cancelled' }>('select * from m2o_signup_idle()');
    return rows.map((r) => ({ tenantId: r.tenant_id, action: r.action }));
  }
}

/** 見回りに渡すもの。 */
export interface IdleWatchDeps {
  store: Pick<SignupIdleStore, 'idle'>;
  /** 会社の管理者に知らせる。 */
  notifyAdmins(tenantId: string, title: string, body: string): Promise<void>;
  /** 記録。 */
  log: { warn(msg: string, fields?: Record<string, unknown>): void };
}

/** 180 日使われなかった会社の管理者への知らせの文。 */
export const IDLE_NOTICE = {
  title: 'しばらくご利用がありません',
  body: 'このまま 30 日ご利用がなければ、解約の扱いにし、その 90 日後にデータを削除します。続けて使う場合は、ログインしていただくだけで構いません。',
} as const;

/**
 * 長く使われない会社の片付けの 1 回分（仕様書 第23.3節）。
 *
 * @param deps 口と知らせ
 * @returns 知らせた会社と、解約済みにした会社
 *
 * @remarks 知らせに失敗しても、知らせた印はすでに記録したので、ほかの会社を続ける（同じ知らせを何度も送らない）
 */
export async function idleWatchTick(deps: IdleWatchDeps): Promise<IdleAction[]> {
  const done = await deps.store.idle();
  for (const x of done) {
    if (x.action !== 'notice') continue;
    await deps.notifyAdmins(x.tenantId, IDLE_NOTICE.title, IDLE_NOTICE.body).catch((err: unknown) => {
      deps.log.warn('長く使われない会社の知らせを届けられませんでした', { tenantId: x.tenantId, err: err instanceof Error ? err.message : String(err) });
    });
  }
  return done;
}
