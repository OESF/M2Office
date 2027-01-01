/**
 * @file 月を締める前の点検（仕様書 第58.7節）。決まったプログラムが毎回同じように調べる。**AI には判定させない。**
 *
 * 締めを止めるのは、明細の残高と帳簿の残高が合わないときだけである（`stop`）。ほかは、見てもらうために示す（`warn`）。
 */

import { BK_LIMITS, BK_SOURCE_LABELS, bkEntryNumber, bkMonthEnd, bkShiftMonth, type BkAccount, type BkBankAccount, type BkBankRow, type BkCheck, type BkEntry, type AccountingSettings } from '@m2office/shared';
import { accountOf, dailyBalance } from './calc.js';
import { balanceGaps, partyKey } from './statement.js';

/** 点検の材料。 */
export interface CheckInput {
  month: string;
  settings: AccountingSettings;
  accounts: BkAccount[];
  /** この月と、前の 3 か月の仕訳（取り消したものを除く） */
  entries: BkEntry[];
  hasOpening: boolean;
  banks: { bank: BkBankAccount; /** 始めの月から、この月の終わりまでの明細と、その口座の科目を使う仕訳（始めの残高を含む） */ rows: BkBankRow[]; entries: BkEntry[] }[];
  /** まだ仕訳になっていない、この月までの明細の行の数 */
  unposted: number;
  /** 仮払金・仮受金の月末の残り */
  suspense: { paid: number; received: number };
  /** この月に納品して、まだ請求していない納品書 */
  unbilled: { count: number; amount: number };
  /** 給与をつないでいないのに、この月の確定した給与がある */
  payrollUnlinked: boolean;
  syncError: string;
}

const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;
const dayText = (d: string): string => `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;
const total = (e: BkEntry): number => e.lines.filter((l) => l.side === 'debit').reduce((n, l) => n + l.amount, 0);
const numbers = (list: BkEntry[]): string => `${list.slice(0, 5).map((e) => bkEntryNumber(e.no)).join('・')}${list.length > 5 ? ' ほか' : ''}`;

/** 帳簿の預金の残高と、明細の残高の差。合えば `null`。 */
export function bankGap(rows: Pick<BkBankRow, 'date' | 'amount' | 'balance'>[], entries: BkEntry[], accountId: string, until: string): { day: string; statement: number; book: number; firstDay: string } | null {
  const days = [...dailyBalance(entries, accountId).entries()];
  const bookAt = (day: string) => days.filter(([d]) => d <= day).at(-1)?.[1] ?? 0;
  const ends = new Map<string, number>();
  for (const r of rows) if (r.balance !== null && r.date <= until) ends.set(r.date, r.balance);
  const last = [...ends.entries()].at(-1);
  if (!last) return null;
  const book = bookAt(until);
  if (book === last[1]) return null;
  const first = [...ends.entries()].find(([d, n]) => bookAt(d) !== n);
  return { day: last[0], statement: last[1], book, firstDay: first?.[0] ?? last[0] };
}

/** 毎月 1 回ある支払いの並び（相手の言葉ごとの、月ごとの額）。 */
function byParty(entries: BkEntry[]): Map<string, { name: string; months: Map<string, { amount: number; entry: BkEntry }> }> {
  const out = new Map<string, { name: string; months: Map<string, { amount: number; entry: BkEntry }> }>();
  for (const e of entries) {
    if (!['bank', 'voucher', 'manual', 'repeat'].includes(e.source) || e.adjusting) continue;
    const key = partyKey(e.party || e.memo);
    if (key.length < 2) continue;
    const p = out.get(key) ?? { name: e.party || e.memo, months: new Map() };
    const m = e.date.slice(0, 7);
    p.months.set(m, { amount: (p.months.get(m)?.amount ?? 0) + total(e), entry: e });
    out.set(key, p);
  }
  return out;
}

/** 3 か月続けて同じ相手に払っている支払い（この月にあるもの）。経営の相談の材料にも使う。 */
export function recurringOut(entries: BkEntry[], month: string, bankAccountIds: ReadonlySet<string>): { count: number; amount: number } {
  const outs = entries.filter((e) => e.source === 'bank' && e.lines.some((l) => l.side === 'credit' && bankAccountIds.has(l.accountId)) && !e.lines.some((l) => l.side === 'debit' && bankAccountIds.has(l.accountId)));
  const hits = [...byParty(outs).values()].filter((p) => [0, -1, -2].every((n) => p.months.has(bkShiftMonth(month, n))));
  return { count: hits.length, amount: hits.reduce((n, p) => n + p.months.get(month)!.amount, 0) };
}

/** 月を点検する。止めるものを先に並べる。 */
export function checkMonth(i: CheckInput): BkCheck[] {
  const out: BkCheck[] = [];
  const add = (kind: BkCheck['kind'], level: BkCheck['level'], text: string, list: BkEntry[] = []) => { out.push({ kind, level, text, entryIds: list.slice(0, 200).map((e) => e.id) }); };
  const end = bkMonthEnd(i.month);
  const here = i.entries.filter((e) => e.date.startsWith(i.month) && e.source !== 'opening');

  if (i.unposted > 0) add('failed', 'stop', `まだ仕訳になっていない明細が ${i.unposted} 行あります。「口座/カード/現金」の「請求書・経費・給与を取り込む」を押してください`);
  if (i.syncError) add('failed', 'warn', i.syncError);
  if (!i.hasOpening) add('opening', 'warn', '始めの残高が入っていません。帳簿の残高は、付け始めてからの動きだけになっています');

  for (const { bank, rows, entries } of i.banks) {
    if (bank.kind === 'bank') {
      const gap = bankGap(rows, entries, bank.accountId, end);
      if (gap) {
        add('bank-balance', 'stop', `${bank.name}の残高が合いません。明細は ${yen(gap.statement)}（${dayText(gap.day)}）、帳簿は ${yen(gap.book)}で、差は ${yen(Math.abs(gap.statement - gap.book))}です。`
          + `${gap.firstDay < i.month ? `前の月の ${dayText(gap.firstDay)}` : dayText(gap.firstDay)}から合わなくなっています`, entries.filter((e) => e.date === gap.firstDay));
      }
    }
    for (const g of balanceGaps(rows).filter((x) => x.date.startsWith(i.month)).slice(0, 3)) add('statement-gap', 'warn', `${bank.name}の明細は、${dayText(g.date)}の前に抜けている行があるようです（残高の計算が ${yen(Math.abs(g.diff))} 合いません）`);
    const last = rows.at(-1)?.date;
    if (!last || last < `${i.month}-01`) add('statement-missing', 'warn', `${bank.name}の、この月の明細が入っていません`);
    else if (last < `${i.month}-${String(Number(end.slice(8)) - 6).padStart(2, '0')}`) add('statement-missing', 'warn', `${bank.name}の明細は ${dayText(last)}までです。月の終わりまで入っているか確かめてください`);
  }

  const [paidId, receivedId] = [accountOf(i.accounts, 'suspense-paid'), accountOf(i.accounts, 'suspense-received')];
  if (i.suspense.paid !== 0 || i.suspense.received !== 0) {
    const list = here.filter((e) => e.lines.some((l) => l.accountId === paidId || l.accountId === receivedId));
    add('suspense', 'warn', `何のお金か決まっていないものが残っています（出金 ${yen(i.suspense.paid)}・入金 ${yen(i.suspense.received)}）。残したまま締められますが、年度を閉じる前に決めてください`, list);
  }
  const review = here.filter((e) => !e.reviewedAt && (e.decided === 'ai' || e.decided === 'near' || e.decided === 'unknown' || ((e.source === 'bank' || e.source === 'voucher') && e.decided !== 'user' && e.lines.some((l) => l.amount >= BK_LIMITS.large))));
  if (review.length > 0) add('review', 'warn', `まだ見ていないものが ${review.length} 件あります（AI が科目を決めたもの・${yen(BK_LIMITS.large)}以上のもの）`, review);

  const same = new Map<string, BkEntry[]>();
  for (const e of here.filter((x) => ['bank', 'voucher', 'manual', 'expense'].includes(x.source))) {
    const k = `${e.date}|${total(e)}|${partyKey(e.party || e.memo)}`;
    same.set(k, [...(same.get(k) ?? []), e]);
  }
  for (const list of [...same.values()].filter((l) => l.length > 1).slice(0, 10)) add('duplicate', 'warn', `同じ日・同じ額・同じ相手の仕訳が ${list.length} つあります（${numbers(list)}。${yen(total(list[0]!))}・${list.map((e) => BK_SOURCE_LABELS[e.source]).join('と')}）。二重に入っていないか確かめてください`, list);

  for (const p of byParty(i.entries).values()) {
    const past = [-1, -2, -3].map((n) => p.months.get(bkShiftMonth(i.month, n))?.amount).filter((n): n is number => n !== undefined);
    if (past.length < 3) continue;
    const now = p.months.get(i.month);
    // 毎月の仕訳は、終わりの月とやめたことが決まっている。無くても知らせない
    if (!now && p.months.get(bkShiftMonth(i.month, -1))?.entry.source === 'repeat') continue;
    const mid = [...past].sort((a, b) => a - b)[1]!;
    if (!now) add('missing', 'warn', `「${p.name}」は、前の 3 か月は毎月ありましたが、この月はありません（いつもは ${yen(mid)} ほど）`);
    else if (Math.abs(now.amount - mid) >= 10_000 && (now.amount > mid * 2 || now.amount < mid / 2)) add('unusual', 'warn', `「${p.name}」は ${yen(now.amount)}で、いつも（${yen(mid)}ほど）と大きく違います`, [now.entry]);
  }

  if (i.settings.taxpayer === null) add('tax-settings', 'warn', '消費税の扱い（課税か免税か）が決まっていません。インボイスの登録をしている会社と、前の年度に消費税を申告した会社は課税です。「設定」で選んでください。それまで消費税の集計は出しません');
  if (i.settings.taxpayer === 'taxable' && i.settings.taxRule !== 'simple') {
    const list = here.filter((e) => e.lines.some((l) => l.tax.kind === 'purchase' && !l.tax.verified));
    if (list.length > 0) add('tax', 'warn', `相手に登録番号があるか分からない支払いが ${list.length} 件あります。いまは、登録番号があるものとして扱っています`, list);
  }
  if (i.unbilled.count > 0) add('unbilled', 'warn', `この月に納品して、まだ請求していないものが ${i.unbilled.count} 件、${yen(i.unbilled.amount)}（税抜）あります。この月の売上には入っていません`);
  if (i.payrollUnlinked) add('unlinked', 'warn', 'この月の給与が、帳簿につながっていません。人事の担当に、つなぐよう頼んでください');
  return out.sort((a, b) => Number(b.level === 'stop') - Number(a.level === 'stop'));
}
