/**
 * @file メールの「届いた宛先」（仕様書 第9.5.1.1.3節、ADR-0215）。別名（`inquiry@` など）や会社の Google グループに届いたメールを、宛先を手がかりに分ける。
 *
 * - 届いた宛先: To と Cc に本人の本来のアドレスが無く、会社のドメインのアドレスが 1 つだけ残るとき、そのアドレス。決まらなければ決めない
 * - 別名かグループか: 会社のドメインの `List-Id` があればグループ、無ければ別名。見出しを読めないつなぎ（MCP）では分からない
 *
 * 宛先の欄は送る人が書けるので、分ける手がかりにだけ使う。相手を信じる根拠や、承認を省く理由にはしない（不変則 I-6、境界 2）。
 */

import { PERSONAL_DOMAINS, bracketed, domainOfAddress } from './learning.js';
import type { MailLessonRow } from './learning.js';

/** 届いた宛先の種類。`unknown` は、つなぎが見出しを返さないため分からない。 */
export type ArrivalKind = 'alias' | 'group' | 'unknown';

/** 届いた宛先。 */
export interface Arrival {
  /** メールアドレス（小文字）。 */
  address: string;
  kind: ArrivalKind;
}

const plain = (v: string) => (bracketed(v) ?? v).trim().toLowerCase();

/** 会社のドメイン。個人向けのメールのドメイン（gmail.com など）なら空（ほかの人のアドレスを、会社のものと取り違えないため）。 */
export function companyDomainOf(me: string): string {
  const d = domainOfAddress(me.toLowerCase());
  return PERSONAL_DOMAINS.has(d) ? '' : d;
}

/**
 * `List-Id` が、会社のドメインの Google グループのものか（`<info.example.com>` のように、名前とドメインを点でつないだ形）。
 *
 * @param listId 見出しの値（`Info <info.example.com>` のように、説明が付くこともある）
 * @param domain 会社のドメイン（空なら `false`）
 */
export function isCompanyGroup(listId: string | undefined, domain: string): boolean {
  if (!listId || !domain) return false;
  return plain(listId).endsWith(`.${domain.toLowerCase()}`);
}

/** `+` の付いた本人のアドレスか（`tanaka+inquiry@` は `tanaka@` に届く）。 */
export function isPlusOf(address: string, me: string): boolean {
  const [local = '', domain = ''] = address.split('@');
  const [mine = '', myDomain = ''] = me.toLowerCase().split('@');
  return !!mine && domain === myDomain && local.startsWith(`${mine}+`);
}

/**
 * 届いた宛先を決める。
 *
 * @param h To・Cc と `List-Id`（`undefined` は、つなぎが見出しを返さない。空は、見出しが無い）
 * @param me 本人の本来のアドレス（小文字）
 * @param colleagues M2Office のほかの利用者のアドレス（小文字）。同僚宛てのメールの写しを、別名と取り違えないため
 * @returns 決まらなければ `null`（推測で埋めない）
 */
export function arrivalOf(h: { to: readonly string[]; cc: readonly string[]; listId?: string }, me: string, colleagues: ReadonlySet<string>): Arrival | null {
  if (!me) return null;
  const all = [...new Set([...h.to, ...h.cc].map(plain))];
  if (all.includes(me)) return null;
  const plus = all.filter((a) => isPlusOf(a, me));
  if (plus.length) return plus.length === 1 ? { address: plus[0]!, kind: 'alias' } : null;
  const domain = companyDomainOf(me);
  if (!domain) return null;
  const own = all.filter((a) => domainOfAddress(a) === domain && !colleagues.has(a));
  if (own.length !== 1) return null;
  return { address: own[0]!, kind: h.listId === undefined ? 'unknown' : isCompanyGroup(h.listId, domain) ? 'group' : 'alias' };
}

/** 画面と秘書の答えに出す短い形（`inquiry@example.com` → `inquiry@`）。 */
export const arrivalLabel = (address: string) => `${address.split('@')[0]}@`;

/** 振り分けの推論に足す、届いた宛先の決まり。宛先の分かるメールが無ければ空。 */
export function arrivalRule(items: readonly { to?: string; labels?: string[] }[]): string {
  if (!items.some((x) => x.to)) return '';
  return [
    'to があるメールは、本人のふだんのアドレスではなく、会社の用途ごとのアドレス（別名かグループ）に届いたものです。人からの質問や依頼は、本人宛てと同じに扱う。営業の売り込みと一斉の配信は promo にする。',
    'to の @ の前の名前が用途を表していれば（inquiry・contact・info・support なら「問い合わせ」、recruit なら「採用」、billing なら「請求」など）、その用途を短い日本語で category に書く。一度きりの話題でも付ける。',
    // 離れた所に書くと、宛先の用途のほうに引かれる（第9.5.1.1.4節「重さ」）
    ...(items.some((x) => x.to && x.labels?.length) ? ['ただし、labels があり、その中に仕事のまとまり（取り組み・相手・用件）を表すものがあれば、to の用途は書かず、そのラベルのほうを category に書く（例: to が info@ で labels が「採用説明会」なら「採用説明会」）。labels が「あとで読む」のような、まとまりを表さないものだけなら、to の用途を書く。'] : []),
    'ただし、いまのカテゴリーに、続いている案件や相手としてはっきり合うものがあれば、そちらを先にする。to の名前から用途が分からなければ、to を手がかりにしない。',
  ].join('\n');
}

/**
 * 本人が宛先ごとに直したカテゴリー（「`recruit@` 宛ては採用」）。
 *
 * @param from 差出人（表示名付きでもよい）。差出人への直しがあれば、そちらを先にする
 * @returns 直しの行。無ければ `null`（`target` が空の行は「カテゴリーを付けない」）
 */
export function arrivalCategoryLesson(lessons: readonly MailLessonRow[], to: string, from: string): MailLessonRow | null {
  if (!to) return null;
  const told = lessons.filter((l) => l.kind === 'category' && l.source === 'told');
  const sender = plain(from);
  if (told.some((l) => l.keyType === 'from' && l.keyValue === sender)) return null;
  return told.filter((l) => l.keyType === 'to' && l.keyValue === to).sort((a, b) => b.lastAt.localeCompare(a.lastAt))[0] ?? null;
}

/**
 * 本人が言った宛先（`inquiry@`・`inquiry@example.com`）を、会社のアドレスに直す。
 *
 * @param said 推論が読み取った宛先
 * @param request 本人の頼み。書かれていない宛先は使わない（推論の作り話を覚えないため）
 * @returns 会社のドメインでない・頼みに無い・本人の本来のアドレスなら `null`
 */
export function resolveArrival(said: string, request: string, me: string): string | null {
  const domain = companyDomainOf(me);
  const [local = '', d = ''] = said.trim().toLowerCase().split('@');
  if (!domain || !/^[a-z0-9._+-]{1,64}$/.test(local) || (d && d !== domain)) return null;
  const address = `${local}@${domain}`;
  return address !== me.toLowerCase() && request.normalize('NFKC').toLowerCase().includes(`${local}@`) ? address : null;
}
