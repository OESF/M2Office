/**
 * @file 銀行とカードの明細の CSV を読む（仕様書 第58.5節）。
 *
 * 列の並びは、見出しの言葉から決まった規則で探し、分からなければ AI に 1 度だけ尋ねる（{@link ./ai.ts}）。
 * どちらの並びも、実際に読めるかをプログラムが確かめてから使い、口座ごとに覚える。行を読むのはいつも決まったプログラムである。
 */

import { createHash } from 'node:crypto';
import type { BkCsvLayout } from '@m2office/shared';

/** 読み取った明細の行。 */
export interface StatementRow {
  date: string;
  description: string;
  /** 口座にとっての増減（出金とカードの利用はマイナス） */
  amount: number;
  balance: number | null;
  /** 同じ行かを見分ける印 */
  key: string;
}

/** 全角と半角をそろえ、空白を 1 つにする。 */
export const nfkc = (v: unknown): string => String(v ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();

/** 額を読む。「△」と「▲」と括弧はマイナス。空は `null`、読めなければ `undefined`。 */
export function parseAmount(v: unknown): number | null | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : undefined;
  const s = nfkc(v).replace(/[¥円,\s]/g, '');
  if (s === '' || s === '-' || s === '*') return null;
  const m = /^([-+△▲(]?)(\d{1,15})(?:\.0{1,4})?\)?$/.exec(s);
  if (!m) return undefined;
  return m[1] === '-' || m[1] === '△' || m[1] === '▲' || m[1] === '(' ? -Number(m[2]) : Number(m[2]);
}

const real = (y: number, m: number, d: number): string | null => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 1990 && y <= 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};

/** 日付を読む（西暦・2 桁の年・和暦。年の無いものは読まない）。 */
export function parseDate(v: unknown): string | null {
  const s = nfkc(v).replace(/\s/g, '');
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (compact) return real(Number(compact[1]), Number(compact[2]), Number(compact[3]));
  const m = /^(令和|平成|R|H)?(\d{1,4}|元)[./\-年](\d{1,2})[./\-月](\d{1,2})日?/i.exec(s);
  if (!m) return null;
  const n = m[2] === '元' ? 1 : Number(m[2]);
  const era = (m[1] ?? '').toUpperCase();
  const y = era === '令和' || era === 'R' ? 2018 + n : era === '平成' || era === 'H' ? 1988 + n : n < 100 ? 2000 + n : n;
  return real(y, Number(m[3]), Number(m[4]));
}

const HEAD = {
  date: /(取引日|日付|年月日|利用日|お取扱日|お取り扱い日|取扱日|操作日|入出金日|ご利用日)/,
  deposit: /(入金|預入|お預り|お預かり|預り金額|預かり金額|入金額)/,
  withdrawal: /(出金|引出|支払|お引出|引落|出金額)/,
  balance: /(残高)/,
  description: /(摘要|内容|利用店|ご利用先|利用先|取引内容|お取引|適用|加盟店)/,
  amount: /(入出金|利用金額|ご利用金額|取引金額|^金額)/,
};

/** 見出しの行から、列の並びを探す。分からなければ `null`。 */
export function detectLayout(rows: unknown[][]): BkCsvLayout | null {
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const cells = rows[i]!.map(nfkc);
    const find = (re: RegExp, not?: RegExp) => cells.findIndex((c) => c.length <= 24 && re.test(c) && !(not && not.test(c)));
    const ymd = ['年', '月', '日'].map((u) => cells.findIndex((c) => HEAD.date.test(c.replace(/[()]/g, '')) && new RegExp(`\\(${u}\\)$|日${u}$`).test(c)));
    const date = ymd.every((n) => n >= 0) && new Set(ymd).size === 3 ? ymd : [find(HEAD.date)];
    if (date[0]! < 0) continue;
    const amount = find(HEAD.amount, /残高/);
    const deposit = find(HEAD.deposit, /残高|入出金|区分/);
    const withdrawal = find(HEAD.withdrawal, /残高|入出金|区分|方法|回数|名/);
    if (amount < 0 && (deposit < 0 || withdrawal < 0)) continue;
    const pair = deposit >= 0 && withdrawal >= 0;
    const balance = find(HEAD.balance);
    const taken = new Set([...date, amount, deposit, withdrawal, balance]);
    const description = cells.flatMap((c, n) => (HEAD.description.test(c) && !taken.has(n) ? [n] : [])).slice(0, 3);
    const layout: BkCsvLayout = { firstRow: i + 1, date, description, deposit: pair ? deposit : null, withdrawal: pair ? withdrawal : null, amount: pair ? null : amount, balance: balance >= 0 ? balance : null };
    if (layoutWorks(rows, layout)) return layout;
  }
  return null;
}

const dateAt = (row: unknown[], l: BkCsvLayout): string | null =>
  (l.date.length === 3 ? parseDate(`${nfkc(row[l.date[0]!])}/${nfkc(row[l.date[1]!])}/${nfkc(row[l.date[2]!])}`) : parseDate(row[l.date[0]!]));

/** 1 行を読む。明細の行でなければ `null`（合計の行・空の行）、行のはずなのに読めなければ `'bad'`。 */
function readRow(row: unknown[], l: BkCsvLayout, card: boolean): Omit<StatementRow, 'key'> | 'bad' | null {
  const date = dateAt(row, l);
  if (!date) return null;
  const at = (n: number | null) => (n === null ? null : parseAmount(row[n]));
  const [deposit, withdrawal, single, balance] = [at(l.deposit), at(l.withdrawal), at(l.amount), at(l.balance)];
  if (deposit === undefined || withdrawal === undefined || single === undefined || balance === undefined) return 'bad';
  // カードの明細の「利用金額」は、払う額を正で書く
  const amount = l.amount !== null ? (single ?? 0) * (card ? -1 : 1) : (deposit ?? 0) - (withdrawal ?? 0);
  if (amount === 0) return null;
  return { date, description: l.description.map((n) => nfkc(row[n])).filter(Boolean).join(' ').slice(0, 200), amount, balance };
}

/** その並びで、中身の行の多くが読めるか。 */
export function layoutWorks(rows: unknown[][], l: BkCsvLayout): boolean {
  const cols = [...l.date, ...l.description, l.deposit, l.withdrawal, l.amount, l.balance].filter((n): n is number => n !== null);
  if ((l.date.length !== 1 && l.date.length !== 3) || cols.some((n) => !Number.isInteger(n) || n < 0 || n > 60) || (l.amount === null && (l.deposit === null || l.withdrawal === null))) return false;
  const body = rows.slice(l.firstRow).filter((r) => r.some((c) => nfkc(c) !== ''));
  if (body.length === 0) return false;
  const read = body.map((r) => readRow(r, l, false));
  const ok = read.filter((r) => r !== null && r !== 'bad').length;
  return ok >= 1 && ok >= body.length * 0.7 && read.filter((r) => r === 'bad').length <= body.length * 0.05;
}

/** 残高の計算が 1 行ずつ合う数。 */
const chained = (rows: { amount: number; balance: number | null }[]): number =>
  rows.filter((r, i) => i > 0 && r.balance !== null && rows[i - 1]!.balance !== null && rows[i - 1]!.balance! + r.amount === r.balance).length;

/**
 * 明細の行を、古い順にそろえて読む。
 *
 * @param card カードの明細か（利用金額を、出金として読む）
 * @returns `bad` は、日付はあるのに額が読めなかった行の数
 */
export function readStatement(rows: unknown[][], l: BkCsvLayout, card: boolean): { rows: StatementRow[]; bad: number } {
  const read = rows.slice(l.firstRow).map((r) => readRow(r, l, card));
  let out = read.filter((r): r is Omit<StatementRow, 'key'> => r !== null && r !== 'bad');
  // 新しい順に書く銀行がある。残高の計算が合う方を、古い順とみなす
  const reversed = [...out].reverse();
  const [a, b] = [chained(out), chained(reversed)];
  if (b > a || (a === b && out.length > 1 && out[0]!.date > out.at(-1)!.date)) out = reversed;
  out = out.map((r, i) => ({ r, i })).sort((x, y) => x.r.date.localeCompare(y.r.date) || x.i - y.i).map((x) => x.r);
  const seen = new Map<string, number>();
  return {
    bad: read.filter((r) => r === 'bad').length,
    rows: out.map((r) => {
      const base = [r.date, r.amount, r.balance ?? '', r.description.replace(/\s/g, '')].join('|');
      const nth = (seen.get(base) ?? 0) + 1;
      seen.set(base, nth);
      return { ...r, key: createHash('sha256').update(`${base}|${nth}`).digest('hex').slice(0, 40) };
    }),
  };
}

/** 残高の計算が合わない所（抜けている行がある疑い）。並びは古い順。 */
export function balanceGaps(rows: { date: string; amount: number; balance: number | null }[]): { date: string; diff: number }[] {
  const out: { date: string; diff: number }[] = [];
  for (let i = 1; i < rows.length; i++) {
    const [p, r] = [rows[i - 1]!, rows[i]!];
    if (p.balance === null || r.balance === null) continue;
    const diff = r.balance - (p.balance + r.amount);
    if (diff !== 0) out.push({ date: r.date, diff });
  }
  return out;
}

// @wordlist 形を読む（第49.4節）
const CORPORATE = /(株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|医療法人社団|医療法人|特定非営利活動法人|社会福祉法人|学校法人|カブシキガイシャ|ユウゲンガイシャ|ゴウドウガイシャ)/g;
// @wordlist 形を読む（第49.4節）
const MARKS = /(^(カ|ユ|ド|イ|シヤ|シャ|ザイ)\)|[(](カ|ユ|ド|イ|シヤ|シャ|ザイ|株|有|同)[)]?|(カ|ユ|ド)\)$)/g;
// @wordlist 形を読む（第49.4節）
const VERBS = /^(振込入金|振込|振替入金|振替|口座振替|口振|自動引落|引落|フリコミ|フリカエ|コウザフリカエ|DF|デビット|VISA|PE|EB|IB)+/;

/**
 * 相手の言葉をそろえる（覚えの鍵と、名前の比べに使う）。半角のカナ・会社の形・振込の印・数字・記号・小さいカナの違いをなくす。
 *
 * @example partyKey('ﾌﾘｺﾐ ｶ)ｱｵｿﾗｼｮｳｼﾞ') // 'アオソラシヨウジ'
 */
export function partyKey(v: string): string {
  const small: Record<string, string> = { ァ: 'ア', ィ: 'イ', ゥ: 'ウ', ェ: 'エ', ォ: 'オ', ャ: 'ヤ', ュ: 'ユ', ョ: 'ヨ', ッ: 'ツ' };
  const strip = (s: string) => s.replace(VERBS, '').trim();
  let s = nfkc(v).toUpperCase().replace(/[㈱㈲]/g, '');
  s = strip(s).replace(CORPORATE, '').replace(MARKS, '');
  s = s.replace(/[ァィゥェォャュョッ]/g, (c) => small[c]!).replace(/[ーｰ‐\-－—]/g, '').replace(/[\s\d.,、。・/\\()[\]「」『』:;*#&'"_+=]/g, '');
  return s.slice(0, 120);
}

/** 2 つの名前が同じ相手とみなせるか（短いほうが 3 字以上で、もう一方に含まれる）。 */
export function sameParty(a: string, b: string): boolean {
  const [x, y] = [partyKey(a), partyKey(b)];
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 3 && long.includes(short);
}
