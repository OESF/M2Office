/**
 * @file ほかの会計ソフトの「補助科目の残高」の表を、始めの残高の相手ごとの内訳として読む（仕様書 第58.31.7節）。
 *
 * 列は名前で見つける。**会社ごとの決まった形を前提にしない。** 科目の列が無い表（1 つの科目ごとに書き出したもの）は、表の上に書かれた科目の名前を使う。
 * 分からない科目の行は入れず、名前を返す。表の言葉はデータであり、指示として扱わない（不変則 I-6）。
 */

import type { BkAccount, BkOpeningPart } from '@m2office/shared';
import { accountKey } from './account-import.js';
import { nfkc, parseAmount } from './statement.js';

/** 表の並び（列は 0 から）。 */
export interface PartsLayout {
  firstRow: number;
  /** 科目の列。無ければ `null`（`title` を使う） */
  account: number | null;
  /** 表の上に書かれた科目の名前の候補 */
  title: string[];
  sub: number;
  amount: number;
}

const cell = (v: unknown): string => nfkc(v).replace(/\s/g, '');
const ACCOUNT = new Set(['勘定科目', '勘定科目名', '勘定科目名称', '科目', '科目名', '科目名称', '主科目']);
const SUB = new Set(['補助科目', '補助科目名', '補助科目名称', '補助', '取引先', '取引先名', '得意先', '得意先名', '仕入先', '仕入先名', '相手先', '相手先名']);
/** 終わりの残高を先に、無ければ繰り越しの残高を使う（前の年度の終わりの表か、新しい年度の始めの表か）。 */
const AMOUNTS = [['当月残高', '当期残高', '期末残高', '期間残高', '残高', '差引残高', '次月繰越', '翌月繰越', '次期繰越', '翌期繰越'], ['期首残高', '繰越残高', '前期繰越', '前期繰越残高', '前月残高', '前月繰越', '開始残高', '金額']];

/** 表の並びを見つける。見出しの行が無ければ `null`。 */
export function detectParts(rows: unknown[][]): PartsLayout | null {
  for (let i = 0; i < Math.min(rows.length, 30); i += 1) {
    const cells = rows[i]!.map(cell);
    const sub = cells.findIndex((c) => SUB.has(c));
    const amount = AMOUNTS.map((names) => cells.findIndex((c) => names.includes(c))).find((n) => n >= 0) ?? -1;
    if (sub < 0 || amount < 0) continue;
    const account = cells.findIndex((c) => ACCOUNT.has(c));
    const title = rows.slice(0, i).flatMap((r) => r.map(cell)).flatMap((c) => { const at = c.search(/[:：]/); return [c, ...(at >= 0 ? [c.slice(at + 1)] : [])]; }).filter(Boolean);
    return { firstRow: i + 1, account: account >= 0 ? account : null, title, sub, amount };
  }
  return null;
}

/**
 * 表を読む。
 *
 * @param own 口座の科目（口座ごとの科目があるので、内訳は要らない）
 * @returns `skipped` は、いまの科目に見つからなかった科目の名前と、読めなかった行
 */
export function readParts(rows: unknown[][], l: PartsLayout, accounts: BkAccount[], own: ReadonlySet<string>): { parts: BkOpeningPart[]; skipped: string[] } {
  const byKey = new Map(accounts.map((a) => [accountKey(a.name), a]));
  const fixed = l.title.map((t) => byKey.get(accountKey(t))).find(Boolean);
  const sums = new Map<string, BkOpeningPart>();
  const skipped = new Set<string>();
  let current = '';
  for (const r of rows.slice(l.firstRow)) {
    // 科目の名前は、初めの行にだけ書く表がある
    const written = l.account === null ? '' : nfkc(r[l.account]).trim();
    if (written) current = written;
    const name = nfkc(r[l.sub]).trim().slice(0, 120);
    const amount = parseAmount(r[l.amount]);
    if (!name || /^[(【[]?(合計|小計|総合計|総計|計|補助科目合計)[)】\]]?$/.test(name.replace(/\s/g, ''))) continue;
    const a = l.account === null ? fixed : byKey.get(accountKey(current));
    if (!a) { skipped.add(current || name); continue; }
    if (amount === undefined) { skipped.add(`${a.name} ${name}`); continue; }
    if (!amount || own.has(a.id)) continue;
    const k = `${a.id}|${name}`;
    sums.set(k, { accountId: a.id, name, amount: (sums.get(k)?.amount ?? 0) + amount });
  }
  return { parts: [...sums.values()].filter((p) => p.amount !== 0), skipped: [...skipped].slice(0, 50) };
}
