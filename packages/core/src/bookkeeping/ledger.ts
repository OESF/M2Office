/**
 * @file 総勘定元帳の行を作る（仕様書 第58.9節）。画面と書き出しで同じものを使う。
 */

import { bkIsDebit, type BkAccount, type BkEntry } from '@m2office/shared';
import { bookLines, trialBalance, type Books } from './calc.js';

/** 1 つの科目の元帳の行（残高は、その科目の立つ側を正とする）。 */
export function ledgerRows(account: BkAccount, entries: BkEntry[], books: Books, from: string, to: string): { opening: number; rows: { id: string; no: number; date: string; party: string; memo: string; other: string; debit: number; credit: number; balance: number }[] } {
  const opening = trialBalance(books, from, to, true).rows.find((r) => r.accountId === account.id)?.opening ?? 0;
  const names = new Map(books.accounts.map((a) => [a.id, a.name]));
  const sign = bkIsDebit(account.section) ? 1 : -1;
  let balance = opening;
  return {
    opening,
    rows: entries.filter((e) => !e.voidedAt).flatMap((e) => {
      const lines = bookLines(e.lines, books.settings, books.accounts);
      return lines.filter((l) => l.accountId === account.id).map((l) => {
        const others = [...new Set(lines.filter((x) => x.side !== l.side).map((x) => names.get(x.accountId) ?? ''))];
        balance += sign * (l.side === 'debit' ? l.amount : -l.amount);
        return { id: e.id, no: e.no, date: e.date, party: e.party, memo: e.memo, other: others.length > 1 ? '諸口' : others[0] ?? '', debit: l.side === 'debit' ? l.amount : 0, credit: l.side === 'credit' ? l.amount : 0, balance };
      });
    }),
  };
}
