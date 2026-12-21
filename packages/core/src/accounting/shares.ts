/**
 * @file 家事按分（仕様書 第61.7節、ADR-0194）。個人事業の会計で、事業と暮らしの両方に使う支払いのうち、事業でない分を事業主貸に移す。
 *
 * 割合は、AI が聞いた根拠（面積・走行の距離・使う時間）からここで計算し、根拠と一緒に残す。人に割合の表を作らせない（ADR-0028）。
 * 月の間は支払いの全額をその科目に付け、月の締めで、その月の分の事業でない分をまとめて 1 つの仕訳にする（もとの `share`）。
 * **額はここの足し引きだけで決まる**（推論に計算させない）。
 */

import { BK_SHARE_LIMITS, bkMonthEnd, type BkAccount, type BkEntry, type BkLine, type BkShare, type BkTax } from '@m2office/shared';
import type { Draft } from './posting.js';

/** 按分の仕訳のもとの記録の ID（同じ月・同じ按分の仕訳は 1 つだけ）。 */
export const shareSourceId = (month: string, shareId: string): string => `share:${month}:${shareId}`;

/** 相手の言葉を比べるための形（空白と大文字小文字の違いを問わない）。 */
const norm = (s: string): string => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

/**
 * その年に使う按分。相手の言葉が合うものを先に、無ければ科目全体のもの。どれも、その年より前に決めたうちの最後のもの。
 *
 * @example shareFor(shares, 'utilities', '見本電力', 2027) // 見本電力の按分（無ければ水道光熱費の按分）
 */
export function shareFor(shares: readonly BkShare[], accountId: string, party: string, year: number): BkShare | null {
  const latest = (list: BkShare[]) => list.filter((x) => x.fromYear <= year).sort((a, b) => b.fromYear - a.fromYear)[0] ?? null;
  const p = norm(party);
  const own = shares.filter((x) => x.accountId === accountId);
  return latest(own.filter((x) => x.party && p.includes(norm(x.party)))) ?? latest(own.filter((x) => !x.party));
}

/**
 * 根拠の数から、事業に使う割合（%）を計算する。整数に切り捨て、0〜100 に収める。
 *
 * @param business 事業に使う量（面積・距離・時間など）
 * @param total 全体の量（同じ単位）
 * @returns 量が正しくなければ `null`
 * @example sharePct(12, 60) // 20
 */
export function sharePct(business: number, total: number): number | null {
  if (!Number.isFinite(business) || !Number.isFinite(total) || total <= 0 || business < 0 || business > total) return null;
  return Math.floor((business * 100) / total);
}

/** 按分の入力を確かめる。だめなら、わけ。 */
export function shareProblem(x: Pick<BkShare, 'accountId' | 'label' | 'businessPct' | 'basis' | 'fromYear' | 'party'>, accounts: readonly BkAccount[]): string {
  const a = accounts.find((y) => y.id === x.accountId && y.active);
  if (!a) return '按分する科目が見つかりません';
  if (a.section !== 'sga' && a.section !== 'cogs' && a.section !== 'other-expense') return `「${a.name}」は経費の科目ではないので、按分できません`;
  if (!x.label.trim() || x.label.length > BK_SHARE_LIMITS.labelChars) return `按分の呼び方を ${BK_SHARE_LIMITS.labelChars} 文字までで入れてください`;
  if (!x.basis.trim() || x.basis.length > BK_SHARE_LIMITS.basisChars) return `根拠（面積・距離・時間など）を ${BK_SHARE_LIMITS.basisChars} 文字までで残してください`;
  if (x.party.length > BK_SHARE_LIMITS.partyChars) return `相手の言葉は ${BK_SHARE_LIMITS.partyChars} 文字までです`;
  if (!Number.isInteger(x.businessPct) || x.businessPct < 0 || x.businessPct > 100) return '事業に使う割合は 0 から 100 の整数です';
  if (!Number.isInteger(x.fromYear) || x.fromYear < 2000 || x.fromYear > 2100) return '使い始める年を正しく入れてください';
  return '';
}

/** もとにしない仕訳（按分の仕訳そのもの・始めの残高・決算の仕訳）。 */
const SKIP = new Set(['share', 'opening', 'closing']);

/** 消費税の扱いの鍵（同じ扱いの行をまとめる）。 */
const taxKey = (t: BkTax): string => `${t.kind}|${t.rate}|${t.deduct}|${t.verified}`;

/**
 * その月の按分の仕訳を作る。事業でない分を、借方 事業主貸・貸方 もとの科目にする。消費税の分も同じ割合で戻す（暮らしの分の仕入れは控除しない）。
 *
 * @param entries その月の仕訳（取り消したものは除く）
 * @param ownerDrawId 事業主貸の科目
 * @returns 按分ごとに 1 つ。事業でない分が無ければ作らない
 */
export function shareDrafts(month: string, entries: readonly BkEntry[], shares: readonly BkShare[], ownerDrawId: string): Draft[] {
  const year = Number(month.slice(0, 4));
  type Sum = { share: BkShare; groups: Map<string, { tax: BkTax; amount: number; taxAmount: number }> };
  const sums = new Map<string, Sum>();
  for (const e of entries) {
    if (e.voidedAt || SKIP.has(e.source) || !e.date.startsWith(month)) continue;
    for (const l of e.lines) {
      const share = shareFor(shares, l.accountId, e.party, year);
      if (!share || share.businessPct >= 100) continue;
      const sum = sums.get(share.id) ?? { share, groups: new Map() };
      sums.set(share.id, sum);
      const k = taxKey(l.tax);
      const g = sum.groups.get(k) ?? { tax: l.tax, amount: 0, taxAmount: 0 };
      const sign = l.side === 'debit' ? 1 : -1;
      g.amount += sign * l.amount;
      g.taxAmount += sign * l.taxAmount;
      sum.groups.set(k, g);
    }
  }
  const out: Draft[] = [];
  for (const { share, groups } of sums.values()) {
    const away = 100 - share.businessPct;
    const credits: BkLine[] = [];
    for (const g of groups.values()) {
      if (g.amount <= 0) continue;
      const amount = Math.floor((g.amount * away) / 100);
      if (amount <= 0) continue;
      credits.push({ side: 'credit', accountId: share.accountId, amount, tax: g.tax, taxAmount: Math.min(amount, Math.floor((Math.max(0, g.taxAmount) * away) / 100)), ref: '' });
    }
    const total = credits.reduce((n, l) => n + l.amount, 0);
    if (total <= 0) continue;
    out.push({
      date: bkMonthEnd(month), party: '', memo: `按分（${share.label}。事業 ${share.businessPct}%）`.slice(0, 200), source: 'share', sourceId: shareSourceId(month, share.id),
      decided: 'record', reason: `按分の根拠: ${share.basis}`.slice(0, 200),
      lines: [{ side: 'debit', accountId: ownerDrawId, amount: total, tax: { kind: 'none', rate: 0, deduct: 0, verified: true }, taxAmount: 0, ref: '' }, ...credits],
    });
  }
  return out;
}
