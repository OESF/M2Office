/**
 * @file 前の年の決算書を、帳簿に入れる形にする（仕様書 第61.22.4節、ADR-0240）: 始めの残高の行と、固定資産の台帳の行。副作用を持たない。
 */

import { BK_ASSET_KIND_LABELS, bkIsDebit, type BkAccount, type BkAssetKind, type BkDepMethod, type BkSection } from '@m2office/shared';
import { accountKey, bkByName } from '../account-import.js';
import { DEPRECIATION_RATES } from '../law/depreciation-rates.js';
import { BS_ASSETS, BS_LIABILITIES } from '../sole-statement.js';
import type { PriorAsset, PriorBalance } from './prior-return.js';

/** 始めの残高の 1 行。`accountId` が空なら、その名前の科目を足す。 */
export interface PriorOpeningRow { accountId: string; name: string; section: BkSection; amount: number }

/** 台帳に足した資産の覚え。元に戻すときの目印にも使う。 */
export const PRIOR_NOTE = '前の年の決算書から';

/**
 * 貸借対照表の期末の額を、次の年の始めの残高にする。事業主貸と事業主借は、決まりどおり元入金に入れる。
 *
 * @param banks 登録した預金の口座の科目
 */
export function openingRows(b: PriorBalance, accounts: readonly BkAccount[], banks: readonly string[]): { rows: PriorOpeningRow[]; check: string[] } {
  const check: string[] = [];
  const active = accounts.filter((a) => a.active);
  const find = (name: string, asset: boolean): BkAccount | null => {
    const side = (a: BkAccount | undefined): BkAccount | null => (a && bkIsDebit(a.section) === asset && /asset|liability/.test(a.section) ? a : null);
    const exact = side(active.find((a) => accountKey(a.name) === accountKey(name)));
    if (exact) return exact;
    if (name === 'その他の預金' && banks.length === 1) return active.find((a) => a.id === banks[0]) ?? null;
    const slot = (asset ? BS_ASSETS : BS_LIABILITIES).find((s) => accountKey(s.label) === accountKey(name));
    // 決算書の「借入金」は、返すまでの長さを分けていない
    const ids = slot?.label === '借入金' ? ['long-loan'] : slot?.ids ?? [];
    const std = bkByName(name);
    return side(active.find((a) => ids.includes(a.id))) ?? side(active.find((a) => a.id === std?.id));
  };
  const row = (asset: boolean) => ({ name, amount }: { name: string; amount: number }): PriorOpeningRow => {
    const a = find(name, asset);
    if (!a && /預金/.test(name)) check.push(`「${name}」${amount.toLocaleString('ja-JP')} 円を、その名前の科目に入れました。口座ごとの科目に分けるなら、「設定」の「始めの残高」で直してください`);
    else if (!a) check.push(`「${name}」は、いまの科目に無いので足しました`);
    if (a?.id === 'long-loan') check.push('「借入金」は、長期借入金に入れました。1 年以内に返すものは、短期借入金に分けられます');
    return a ? { accountId: a.id, name: a.name, section: a.section, amount } : { accountId: '', name, section: asset ? 'current-asset' : 'current-liability', amount };
  };
  const capital = accounts.find((a) => a.role === 'retained')!;
  if ([...b.assets].some((x) => /売掛/.test(x.name)) || b.debts.some((x) => /買掛/.test(x.name))) check.push('売掛金と買掛金の、相手ごとの内訳は、「設定」の「始めの残高の内訳」に入れてください');
  return { rows: [...b.assets.map(row(true)), ...b.debts.map(row(false)), { accountId: capital.id, name: capital.name, section: capital.section, amount: b.capital }], check };
}

/** 貸借対照表から、固定資産の種類が 1 つに決まるか。決まれば、AI に聞かない。 */
export function onlyKind(b: PriorBalance | null): BkAssetKind | null {
  const kinds = new Set((b?.assets ?? []).flatMap(({ name }) => (Object.keys(BK_ASSET_KIND_LABELS) as BkAssetKind[]).filter((k) => k !== 'land' && accountKey(BK_ASSET_KIND_LABELS[k].split('（')[0]!) === accountKey(name))));
  // 名前の付いていない行に、形の無い資産などが入っていることがあるので、決まった科目だけのときに限る
  const others = (b?.assets ?? []).some(({ name }) => !BS_ASSETS.some((s) => s.label === name));
  return kinds.size === 1 && !others ? [...kinds][0]! : null;
}

/** 償却の方法。決算書の書き方から決まるものだけ。 */
function methodOf(a: PriorAsset): BkDepMethod | null {
  const s = `${a.method} ${a.note}`.normalize('NFKC');
  if (/一括償却|3\s*年均等|1\s*\/\s*3/.test(s)) return 'lump3';
  return /旧定/.test(s) ? null : /定額/.test(s) ? 'straight' : /定率/.test(s) ? 'declining' : null;
}

/**
 * 台帳に入れる形にする。償却が終わったものと、計算を引き継げないものは、わけを添えて除く。
 *
 * @param from 引き継ぐ年度の始まりの月
 */
export function assetInputs(assets: readonly PriorAsset[], from: string): { rows: { asset: PriorAsset; input: Record<string, unknown> }[]; skipped: string[] } {
  const rows: { asset: PriorAsset; input: Record<string, unknown> }[] = [];
  const skipped: string[] = [];
  let over = 0;
  for (const a of assets) {
    if (a.left === 0) { over += 1; continue; }
    const no = (why: string) => { skipped.push(`${a.name}: ${why}。「決算書」の固定資産で、手で入れてください`); };
    const method = methodOf(a);
    if (!a.acquired || a.acquired >= from) { no('取得した年月を読めませんでした'); continue; }
    if (a.acquired < '2007-04' || /旧定/.test(a.method)) { no('2007 年 3 月までに買ったもので、前の決まりの計算です'); continue; }
    if (!method) { no('償却の方法を読めませんでした'); continue; }
    if (method !== 'lump3' && !(a.life && DEPRECIATION_RATES.has(a.life))) { no('耐用年数を読めませんでした'); continue; }
    if (a.left > a.cost) { no('残りの額が、買った額より大きくなっています'); continue; }
    rows.push({ asset: a, input: { name: a.name, acquiredOn: `${a.acquired}-01`, serviceOn: `${a.acquired}-01`, cost: a.cost, method, legalYears: a.life, usedMonths: null, openingMonth: from, openingBook: a.left, businessPct: a.pct !== null && a.pct > 0 && a.pct < 100 ? a.pct : null, note: PRIOR_NOTE } });
  }
  if (over > 0) skipped.push(`固定資産 ${over} 件: もう全部を費用にしているので、台帳に入れていません`);
  return { rows, skipped };
}
