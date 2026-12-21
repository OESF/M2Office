/**
 * @file 決算の仕訳の案を作る（仕様書 第58.18節）。9 つの項目ごとに、帳簿と会社の答えから、借方と貸方の行を計算する。
 *
 * ここは計算だけで、読み書きと権限は `closing-service.ts` が受け持つ。**額はここだけが作り、推論に計算させない。**
 * 消費税の付いた行を動かすとき（資産への振り替え・翌年度への送り）は、消費税も同じ割合で動かす。
 */

import {
  BK_NO_LEVIES, BK_NO_TAX, bkMonthEnd, bkShiftMonth, taxRateOn,
  type AccountingSettings, type BkAccount, type BkAsset, type BkAssetYear, type BkClosingAnswers, type BkCorpInterim, type BkEntry, type BkInterim, type BkLevies, type BkLine, type BkTax, type TaxRateEntry,
} from '@m2office/shared';
import { accountOf, deductibleTax, isExcluded, taxIncluded } from './calc.js';
import { line, type Draft, type OpenItem } from './posting.js';

/** 決算で使う科目（標準の一覧の ID）。会社の一覧に無ければ、入れる前に足す。 */
export const CLOSING_ACCOUNTS = ['land', 'building', 'building-fixture', 'structure', 'machinery', 'vehicle', 'equipment', 'software', 'inventory', 'opening-stock', 'closing-stock', 'prepaid', 'other-receivable', 'depreciation', 'bad-debt',
  'donation', 'asset-sale-gain', 'asset-sale-loss', 'asset-retire-loss', 'taxes', 'misc-income', 'misc-loss', 'corporate-tax', 'corporate-tax-payable', 'consumption-tax-payable'] as const;

type Settings = Pick<AccountingSettings, 'taxpayer' | 'taxMethod'>;

/** 仕訳の行の、資産の取得価額になる額（控除できる消費税は、税抜の会社では資産に入れない）。 */
export const costOf = (l: BkLine, s: Settings): number => l.amount - (isExcluded(s) && l.tax.kind === 'purchase' ? deductibleTax(l.taxAmount, l.tax.deduct) : 0);

/** 行の一部だけを動かす（消費税も同じ割合で）。 */
export function portion(l: BkLine, side: BkLine['side'], accountId: string, num: number, den: number): BkLine[] {
  const amount = Math.floor((l.amount * num) / den);
  return line(side, accountId, amount, { tax: l.tax, taxAmount: num === den ? l.taxAmount : Math.floor((l.taxAmount * num) / den) });
}

/** 借方と貸方を入れ替える（翌年度の戻しの仕訳）。 */
export const flip = (lines: BkLine[]): BkLine[] => lines.map((l) => ({ ...l, side: l.side === 'debit' ? 'credit' as const : 'debit' as const }));

const closingDraft = (to: string, key: string, memo: string, lines: BkLine[], over: Partial<Draft> = {}): Draft[] =>
  (lines.length === 0 ? [] : [{ date: bkMonthEnd(to), party: '', memo: memo.slice(0, 200), source: 'closing', sourceId: `${to}:${key}`, decided: 'record', reason: '', adjusting: true, lines, ...over }]);

/** 事業に使う割合（%）のうち、事業の分の額（1 円未満は切り捨て）。割合が無ければ全額。 */
export const businessPart = (amount: number, pct: number | null): number => (pct === null || pct >= 100 ? amount : Math.floor((amount * Math.max(0, pct)) / 100));

/**
 * 固定資産: 費用に入れた買い物の振り替え・減価償却費・除却と売却。
 *
 * @param owner 個人事業の事業主貸と事業主借の科目（第61.10節）。資産に事業に使う割合があれば、償却費のうち事業でない分を事業主貸に付ける。
 *   売った損益は事業所得ではなく譲渡所得なので、売却益・売却損の科目ではなく事業主借・事業主貸に付ける
 */
export function assetDrafts(to: string, rows: { a: BkAsset; y: BkAssetYear }[], entries: ReadonlyMap<string, BkEntry>, s: Settings, table: TaxRateEntry[], owner: { draw: string; loan: string } | null = null): { drafts: Draft[]; stop: string } {
  const ownerDrawId = owner?.draw ?? null;
  const [gain, loss] = owner ? [owner.loan, owner.draw] : ['asset-sale-gain', 'asset-sale-loss'];
  const move: BkLine[] = [];
  const dep: BkLine[] = [];
  const off: BkLine[] = [];
  for (const { a, y } of rows) {
    const whole = a.method === 'special' || a.method === 'expense';
    const inExpense = y.added > 0 && a.bookedAccountId !== null && a.bookedAccountId !== a.accountId;
    if (inExpense && !whole) {
      const l = a.entryId ? entries.get(a.entryId)?.lines.find((x) => x.side === 'debit' && x.accountId === a.bookedAccountId && costOf(x, s) >= a.cost) : undefined;
      if (!l) return { drafts: [], stop: `「${a.name}」の、買ったときの仕訳が見つかりません。台帳で買い物を選び直してください` };
      // 1 つの行に何台か入っていれば、台帳の額の割合だけを動かす
      const total = costOf(l, s);
      const moved = portion(l, 'debit', a.accountId, a.cost, total);
      const gap = a.cost - moved.reduce((n, x) => n + costOf(x, s), 0);
      move.push(...moved, ...portion(l, 'credit', a.bookedAccountId!, a.cost, total), ...line('debit', a.accountId, gap), ...line('credit', a.bookedAccountId!, gap));
    }
    const pct = ownerDrawId ? a.businessPct : null;
    if (y.amount > 0 && !(inExpense && whole)) {
      const mine = businessPart(y.amount, pct);
      dep.push(...line('debit', 'depreciation', mine), ...line('debit', ownerDrawId ?? 'depreciation', y.amount - mine), ...line('credit', a.accountId, y.amount));
    } else if (y.amount > 0 && inExpense && pct !== null && pct < 100) {
      // 全額を費用にした買い物は、費用の科目に残したまま、事業でない分（消費税も同じ割合）を事業主貸に移す
      const l = a.entryId ? entries.get(a.entryId)?.lines.find((x) => x.side === 'debit' && x.accountId === a.bookedAccountId && costOf(x, s) >= a.cost) : undefined;
      if (!l) return { drafts: [], stop: `「${a.name}」の、買ったときの仕訳が見つかりません。台帳で買い物を選び直してください` };
      const off = a.cost - businessPart(a.cost, pct);
      dep.push(...portion(l, 'debit', ownerDrawId!, off, costOf(l, s)), ...portion(l, 'credit', a.bookedAccountId!, off, costOf(l, s)));
    }
    const d = a.disposal;
    if (!d || d.on.slice(0, 7) > to || d.on.slice(0, 7) < bkShiftMonth(to, -11)) continue;
    if (d.kind === 'scrap' || d.amount === 0) { off.push(...line('debit', 'asset-retire-loss', y.removed), ...line('credit', a.accountId, y.removed)); continue; }
    if (!d.accountId) return { drafts: [], stop: `「${a.name}」を売ったお金が、いま入っている科目を選んでください` };
    const rate = s.taxpayer === 'exempt' ? 0 : a.kind === 'land' ? 0 : taxRateOn('standard', d.on, table);
    const tax: BkTax = s.taxpayer === 'exempt' ? BK_NO_TAX : a.kind === 'land' ? { kind: 'sales-exempt', rate: 0, deduct: 0, verified: true } : { kind: 'sales', rate, deduct: 0, verified: true };
    const included = rate === 0 ? 0 : taxIncluded(d.amount, rate);
    const net = d.amount - (isExcluded(s) ? included : 0);
    // 消費税は売った額の全体にかかるので、売った額をいったん全部立ててから、帳簿の価額を引く
    off.push(...line('debit', d.accountId, d.amount), ...line('credit', gain, d.amount, { tax, taxAmount: included }),
      ...line('debit', gain, Math.min(y.removed, net)), ...line('debit', loss, Math.max(0, y.removed - net)), ...line('credit', a.accountId, y.removed));
  }
  return { drafts: [...closingDraft(to, 'assets', '固定資産への振り替えと減価償却', merge([...move, ...dep])), ...closingDraft(to, 'assets:off', '固定資産の除却と売却', merge(off))], stop: '' };
}

/** 同じ科目・同じ消費税の行をまとめる。 */
export function merge(lines: BkLine[]): BkLine[] {
  const map = new Map<string, BkLine[]>();
  for (const l of lines) { const k = [l.accountId, l.ref, l.tax.kind, l.tax.rate, l.tax.deduct].join('|'); map.set(k, [...(map.get(k) ?? []), l]); }
  return [...map.values()].flatMap((list) => {
    const n = (f: (l: BkLine) => number) => list.reduce((sum, l) => sum + (l.side === 'debit' ? f(l) : -f(l)), 0);
    return line('debit', list[0]!.accountId, n((l) => l.amount), { tax: list[0]!.tax, taxAmount: n((l) => l.taxAmount), ref: list[0]!.ref });
  }).sort((a, b) => (a.side === b.side ? 0 : a.side === 'debit' ? -1 : 1));
}

/** 棚卸: いまの帳簿の在庫を期首として落とし、数えた額を期末として立てる。 */
export const inventoryDrafts = (to: string, before: number, now: number): Draft[] =>
  closingDraft(to, 'inventory', '棚卸', [...line('debit', 'opening-stock', before), ...line('credit', 'inventory', before), ...line('debit', 'inventory', now), ...line('credit', 'closing-stock', now)]);

/** 戻しの仕訳（決算の仕訳ではなく、翌年度のふつうの月に入れる）。 */
const back = (to: string, key: string, memo: string, party: string, lines: BkLine[], openMonth: string): Draft[] => {
  const next = bkShiftMonth(to, 1);
  return closingDraft(to, `${key}:back`, memo, flip(lines), { date: `${next < openMonth ? openMonth : next}-01`, adjusting: false, party });
};

/** まだ払っていない費用: 未払金に立て、翌年度の始めに戻す（払ったときの仕訳と重ならないように）。 */
export function accrualDrafts(to: string, list: BkClosingAnswers['accruals'], entries: ReadonlyMap<string, BkEntry>, accounts: BkAccount[], openMonth: string): Draft[] {
  const lines = merge(list.flatMap((x) => {
    const l = entries.get(x.entryId)?.lines.find((y) => y.side === 'debit' && y.accountId === x.accountId);
    if (!l) return [];
    const p = portion(l, 'debit', x.accountId, Math.min(x.amount, l.amount), l.amount);
    return [...p, ...line('credit', accountOf(accounts, 'accrued'), p.reduce((n, y) => n + y.amount, 0))];
  }));
  return lines.length === 0 ? [] : [...closingDraft(to, 'accruals', 'まだ払っていない費用', lines), ...back(to, 'accruals', '前の年度の未払いの戻し', '', lines, openMonth)];
}

/** 期間のうち、年度の後にかかる月の数と、全体の月の数。 */
export function monthsAfter(from: string, until: string, to: string): { after: number; total: number } {
  const n = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5)) - Number(a.slice(5)) + 1;
  const next = bkShiftMonth(to, 1);
  return { total: n(from, until), after: until < next ? 0 : n(from > next ? from : next, until) };
}

/** 先に払った費用: 年度の後の分を前払費用に移し、翌年度の始めに戻す。期間が翌年度も越えるものは、翌年度の決算でもう一度移せる。 */
export function prepaidDrafts(to: string, list: BkClosingAnswers['prepaids'], entries: ReadonlyMap<string, BkEntry>, openMonth: string): Draft[] {
  const main: BkLine[] = [];
  const backs: Draft[] = [];
  list.forEach((x, i) => {
    const e = entries.get(x.entryId);
    const l = e?.lines.find((y) => y.side === 'debit' && y.accountId === x.accountId);
    const { after, total } = monthsAfter(x.from, x.to, to);
    if (!e || !l || after <= 0 || total <= 0) return;
    const p = portion(l, 'credit', x.accountId, after, total);
    const lines = [...line('debit', 'prepaid', p.reduce((n, y) => n + y.amount, 0)), ...p];
    main.push(...lines);
    backs.push(...back(to, `prepaids:${i}`, `${e.memo || e.party}（${x.from} から ${x.to} の分の戻し）`, e.party, lines, openMonth));
  });
  return [...closingDraft(to, 'prepaids', '先に払った費用', merge(main)), ...backs];
}

/**
 * 回収できない売掛金: 貸倒損失に落とす。もとの請求書に消費税があれば、その分も減らす（No.6367）。
 *
 * @param sourceOf もとの請求書の仕訳の、売上の行
 */
export function badDebtDrafts(to: string, list: BkClosingAnswers['badDebts'], items: OpenItem[], sourceOf: (ref: string) => BkLine[], accounts: BkAccount[]): Draft[] {
  const lines = list.flatMap((x) => {
    const o = items.find((y) => y.ref === x.ref);
    const amount = o ? o.amount - (x.way === 'stopped' ? 1 : 0) : 0;
    if (!o || amount <= 0) return [];
    const sales = sourceOf(x.ref);
    const total = sales.reduce((n, l) => n + l.amount, 0);
    let left = amount;
    const loss = sales.flatMap((l, i) => {
      const part = i === sales.length - 1 ? left : Math.floor((amount * l.amount) / total);
      left -= part;
      return line('debit', 'bad-debt', part, l.tax.kind === 'sales' ? { tax: l.tax, taxAmount: taxIncluded(part, l.tax.rate) } : {});
    });
    return [...(loss.length > 0 ? loss : line('debit', 'bad-debt', amount)), ...line('credit', accountOf(accounts, 'receivable'), amount, { ref: o.ref })];
  });
  return closingDraft(to, 'bad-debts', '回収できない売掛金', merge(lines));
}

const interimLines = (i: BkInterim | null): BkLine[] => (i && i.amount > 0 ? line('credit', i.accountId, i.amount) : []);

/** 納める額から中間の納付を引き、残りを未払に、納めすぎなら未収に立てる行。 */
const settle = (due: number, interim: BkInterim | null, payable: string): BkLine[] => {
  const rest = due - (interim?.amount ?? 0);
  return [...interimLines(interim), ...(rest >= 0 ? line('credit', payable, rest) : line('debit', 'other-receivable', -rest))];
};

/**
 * 消費税の計上。
 *
 * @param received 税抜の会社は仮受消費税等の残り、税込の会社は売上の行の消費税の合計
 * @param due 納める額（マイナスなら戻る額）
 */
export function consumptionDrafts(to: string, i: { received: number; paid: number; due: number; interim: BkInterim | null }, s: Settings, accounts: BkAccount[]): Draft[] {
  const rest = settle(i.due, i.interim, 'consumption-tax-payable');
  if (!isExcluded(s)) return closingDraft(to, 'consumption', '消費税の計上', merge([...(i.due >= 0 ? line('debit', 'taxes', i.due) : line('credit', 'misc-income', -i.due)), ...rest]));
  // 仮受と仮払を落とし、納める額との差（端数と、簡易課税の差）は雑収入か雑損失に入れる
  const gap = i.received - i.paid - i.due;
  return closingDraft(to, 'consumption', '消費税の計上', merge([
    ...line('debit', accountOf(accounts, 'tax-received'), i.received), ...line('credit', accountOf(accounts, 'tax-paid'), i.paid), ...rest, ...(gap >= 0 ? line('credit', 'misc-income', gap) : line('debit', 'misc-loss', -gap)),
  ]));
}

/**
 * 法人税などの計上。中間に納めた額の内訳が分かれば、税の種類ごとに、足りない分を未払に、納めすぎた分を未収に立てる（種類の違う税どうしは、差し引いて納められない）。
 */
export function corporateDrafts(to: string, levies: BkLevies, interim: BkInterim | null, split: BkCorpInterim | null): Draft[] {
  const total = levies.corporate + levies.prefecture + levies.city + levies.business;
  const paid = split && { corporate: split.national + split.local + split.defense, prefecture: split.prefecture, city: split.city, business: split.business };
  const keys = Object.keys(BK_NO_LEVIES) as (keyof BkLevies)[];
  const rest = !paid || keys.reduce((n, k) => n + paid[k], 0) !== (interim?.amount ?? 0) ? settle(total, interim, 'corporate-tax-payable')
    : [...interimLines(interim), ...line('credit', 'corporate-tax-payable', keys.reduce((n, k) => n + Math.max(0, levies[k] - paid[k]), 0)), ...line('debit', 'other-receivable', keys.reduce((n, k) => n + Math.max(0, paid[k] - levies[k]), 0))];
  return closingDraft(to, 'corporate', '法人税などの計上', merge([...line('debit', 'corporate-tax', total), ...rest]));
}
