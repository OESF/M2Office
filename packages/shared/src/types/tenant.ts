/**
 * @file テナント・利用者・要求ごとの文脈の型。
 *
 * @see 仕様書 第19.1節 主要エンティティ
 */

export interface Tenant {
  id: string;
  /** サブドメイン。`a.m2office.net` の `a` にあたる。 */
  subdomain: string;
  name: string;
  /** Google Workspace のドメイン。ログイン時に照合する。 */
  workspaceDomain: string | null;
  /**
   * 状態（仕様書 第23.8.6節）。`suspended` は通常の停止（閲覧のみ）、`locked` は緊急停止（ログインを含めてすべて拒否）。
   */
  status: 'trial' | 'active' | 'suspended' | 'locked' | 'cancelled';
}

export type Role = 'admin' | 'approver' | 'member' | 'external' | 'developer';

/** 権限の、画面に出す名前。 */
export const ROLE_LABELS: Record<Role, string> = {
  admin: '管理者', approver: '承認者', member: '一般', external: '外部協力者', developer: '開発者',
};

/** 権限の ID を、画面に出す名前にする。知らない ID はそのまま返す。 */
export function roleLabel(role: string): string {
  return (ROLE_LABELS as Record<string, string>)[role] ?? role;
}

export interface User {
  id: string;
  tenantId: string;
  email: string;
  displayName: string;
  roles: Role[];
  status: 'active' | 'disabled';
}

/**
 * リクエストごとに確定するテナント境界の情報。
 *
 * @remarks
 * すべてのデータアクセスはこの `tenantId` による絞り込みを伴う（不変則 I-2）。
 */
export interface RequestContext {
  tenant: Tenant;
  user: User;
}
