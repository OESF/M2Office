/**
 * @file お客様を見せる人の確かめ（仕様書 第60.18.2節、ADR-0229）。
 *
 * お客様ごとに、見せる人とグループを決められる（決めなければ会社で共有）。主な担当は、いつも見せる人に入る。
 * **お客様の名前・出来事・商談・フォローを外へ出すものは、画面・秘書・知らせ・ブリーフ・プロジェクトのどれも、ここの 1 つの確かめを通す**
 * （第60.18.1節の 2）。会社の管理者にも中身は見せない。名前と見せる人だけが見え、見せる人を変えられる。
 */

import type { CrmAudience } from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import type { CrmStore, StoredAccount } from './store.js';

/** すでにいるお客様（見せる人が決まっていて、依頼者には見えない）を足そうとしたときの答え。中身は出さない。 */
export const CRM_HIDDEN_MESSAGE = 'すでにいます。見せる人が決まっているので、管理者に聞いてください';

/** 見せる人が決まっていて、管理者にも中身が見えないときの言葉。 */
export const CRM_ADMIN_HIDDEN_MESSAGE = '見せる人が決まっているお客様です。中身を見るには、見せる人に自分を足してください';

/**
 * その人が、お客様を見てよいか。
 *
 * @param groupIds その人が入っているグループ
 */
export function canSeeAccount(a: Pick<StoredAccount, 'audience' | 'ownerId'>, userId: string, groupIds: readonly string[]): boolean {
  if (!a.audience) return true;
  if (!userId) return false;
  return a.ownerId === userId || a.audience.users.includes(userId) || a.audience.groups.some((g) => groupIds.includes(g));
}

/** 2 つのお客様の見せる人が同じか（違えば、まとめると見える人が変わる）。 */
export function sameAudience(a: Pick<StoredAccount, 'audience' | 'ownerId'>, b: Pick<StoredAccount, 'audience' | 'ownerId'>): boolean {
  const key = (x: typeof a) => (x.audience ? JSON.stringify([[...new Set(x.audience.groups)].sort(), [...new Set([...x.audience.users, x.ownerId])].filter(Boolean).sort()]) : '');
  return key(a) === key(b);
}

/** 1 人の依頼者について、見せてよいお客様を確かめるもの。 */
export interface CrmGate {
  /** 会社の管理者か（見えないお客様の、名前と見せる人だけを見られる）。 */
  admin: boolean;
  /** この人に見せないお客様（ID → お客様）。まとめたお客様も入る。 */
  hidden: ReadonlyMap<string, StoredAccount>;
  /** 見せてよいか。 */
  sees(accountId: string): boolean;
}

/** 依頼者について確かめるものを作る。見せる人を決めたお客様が無い会社では、すべて見える。 */
export async function crmGate(store: CrmStore, repo: Repository, who: { tenantId: string; userId: string }): Promise<CrmGate> {
  const limited = await store.limitedAccounts(who.tenantId);
  if (!limited.length) return { admin: false, hidden: new Map(), sees: () => true };
  const [groups, user] = await Promise.all([repo.listUserGroupIds(who.tenantId, who.userId), repo.findUserById(who.tenantId, who.userId)]);
  const hidden = new Map(limited.filter((a) => !canSeeAccount(a, who.userId, groups)).map((a) => [a.id, a]));
  return { admin: user?.status === 'active' && user.roles.includes('admin'), hidden, sees: (id) => !hidden.has(id) };
}

/** 会社の側から、だれに見せてよいかを引くもの（知らせ・担当の決め直し）。 */
export interface CrmViewers {
  /** その人に見せてよいか。 */
  sees(accountId: string, userId: string): boolean;
  /** 見せる人を決めたお客様を見られる、いま使えている利用者。決めていないお客様は `null`（全員）。 */
  of(accountId: string): ReadonlySet<string> | null;
  /** 見せる人を決めたお客様（まとめたものは除く）。 */
  limited: readonly StoredAccount[];
}

/** 会社のお客様について、見られる人を集める。 */
export async function crmViewers(store: CrmStore, repo: Repository, tenantId: string): Promise<CrmViewers> {
  const limited = await store.limitedAccounts(tenantId);
  const byId = new Map<string, Set<string>>();
  if (limited.length) {
    const [users, groups] = await Promise.all([repo.listUsers(tenantId), repo.listGroups(tenantId)]);
    const groupsOf = new Map<string, string[]>();
    for (const g of groups) for (const m of g.memberIds) groupsOf.set(m, [...(groupsOf.get(m) ?? []), g.id]);
    const active = users.filter((u) => u.status === 'active');
    for (const a of limited) byId.set(a.id, new Set(active.filter((u) => canSeeAccount(a, u.id, groupsOf.get(u.id) ?? [])).map((u) => u.id)));
  }
  return {
    limited: limited.filter((a) => !a.mergedInto),
    of: (id) => byId.get(id) ?? null,
    sees: (id, userId) => byId.get(id)?.has(userId) ?? true,
  };
}

/** 見せる人の名前（グループ、主な担当、個別の人の順）。 */
export function audienceNames(a: { audience: CrmAudience | null; ownerId: string }, users: ReadonlyMap<string, string>, groups: ReadonlyMap<string, string>): string[] {
  if (!a.audience) return [];
  const people = [...new Set([a.ownerId, ...a.audience.users])].filter(Boolean);
  return [...a.audience.groups.map((g) => groups.get(g) ?? '（削除されたグループ）'), ...people.map((u) => users.get(u) ?? '（利用者）')];
}
