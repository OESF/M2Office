/**
 * @file お客様を見分ける決まり（仕様書 第60.4節）。名前の鍵・メールのドメイン・確かな一致と、AI に読ませる迷う組の見つけ方。
 *
 * プログラムで確かなもの（同じドメイン・同じ名前の鍵）を先に結び、迷うもの（名前の一方が他方を含むなど）だけを AI に読ませる。
 * 迷ったときは結ばずに別のお客様にしておく（人に選ばせない。ADR-0028）。
 */

import { PERSONAL_MAIL_DOMAINS } from '../counterparts/counterparts.js';

/** 法人の種類・敬称・空白・記号（名前の鍵から除く）。 */
const NOISE = /株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|社会福祉法人|医療法人社団|医療法人|特定非営利活動法人|npo法人|学校法人|弁護士法人|税理士法人|司法書士法人|行政書士法人|\(株\)|\(有\)|\(同\)|㈱|㈲|御中|様|殿|co\.,?\s*ltd\.?|inc\.?|corp\.?|corporation|company|limited|llc|[\s　・,.，．、。()（）「」『』"'＂’\-ー－―_/／&＆]/gi;

/**
 * 会社や人の名前を比べる鍵（法人の種類・敬称・空白・記号を除き、小文字にする）。
 *
 * @returns 鍵。名前が記号だけなら空
 */
export function nameKeyOf(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(NOISE, '');
}

/** 個人のお客様の名前の鍵（会社の鍵とぶつからないよう、前に `p:` を付ける）。 */
export function personKeyOf(name: string): string {
  const k = nameKeyOf(name);
  return k ? `p:${k}` : '';
}

/** 語の区切り（空白と、アドレスを囲む記号）。 */
const SEPARATOR = /[\s<>,;"'()]+/;
/** 1 語がメールアドレスか（頭から終わりまで照らす。長い文を何度も読み直さないため）。 */
const EMAIL = /^[^@]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
/** アドレスの長さの上限（RFC 5321）。 */
const EMAIL_MAX = 320;

/** 文の中のメールアドレスを、小文字にして取り出す（「山田 <yamada@example.jp>」の形も読む）。 */
export function emailsIn(text: string): string[] {
  const found = (text ?? '').split(SEPARATOR).filter((w) => w.length <= EMAIL_MAX && w.includes('@') && EMAIL.test(w));
  return [...new Set(found.map((w) => w.toLowerCase()))];
}

/** メールアドレスのドメイン（小文字）。 */
export function domainOf(email: string): string {
  const at = email.lastIndexOf('@');
  return at < 0 ? '' : email.slice(at + 1).trim().toLowerCase();
}

/**
 * お客様の会社のドメインとして持ってよいか。フリーメール・携帯電話・自分の会社のドメインは持たない。
 *
 * @param internal 自分の会社のドメイン（会社の利用者のメールのドメイン）
 */
export function isCompanyDomain(domain: string, internal: ReadonlySet<string>): boolean {
  if (!domain || !domain.includes('.')) return false;
  if (internal.has(domain)) return false;
  return !PERSONAL_MAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/**
 * AI に読ませる、同じお客様かもしれない組。名前の鍵の一方が他方を含むもの（「見本商事」と「見本商事販売」）と、
 * 片方がもう片方の英語の表記らしいものは読ませない（プログラムでは見分けられないため、会話で直してもらう）。
 *
 * @param judged すでに AI か人が答えた組（`a|b` の形。小さいほうを先）
 * @returns 組（名前の鍵の小さいほうを先）。多ければ `max` まで
 */
export function ambiguousPairs(accounts: readonly { id: string; nameKey: string; kind: string }[], judged: ReadonlySet<string>, max: number): [string, string][] {
  const companies = accounts.filter((a) => a.kind === 'company' && a.nameKey.length >= 2);
  const out: [string, string][] = [];
  for (let i = 0; i < companies.length && out.length < max; i++) {
    for (let j = i + 1; j < companies.length && out.length < max; j++) {
      const a = companies[i]!;
      const b = companies[j]!;
      if (a.nameKey === b.nameKey) continue;
      const [short, long] = a.nameKey.length <= b.nameKey.length ? [a, b] : [b, a];
      // 短すぎる名前（2 文字）は、ほかの名前に含まれやすいので、前から一致するときだけ
      const hit = short.nameKey.length >= 3 ? long.nameKey.includes(short.nameKey) : long.nameKey.startsWith(short.nameKey);
      if (!hit) continue;
      const pair = pairKey(a.id, b.id);
      if (judged.has(pair.join('|'))) continue;
      out.push(pair);
    }
  }
  return out;
}

/** 組の鍵（ID の小さいほうを先）。 */
export function pairKey(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}
