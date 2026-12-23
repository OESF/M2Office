/**
 * @file 制度の見張りの型と言葉、元の文との突き合わせに使う日付の読み取り（仕様書 第59章、ADR-0178）。
 *
 * 見つけるのは AI、決めるのは人、計算するのはプログラム。ここには、画面とサーバーの両方が使う形と、
 * 「AI が取り出した数と日付が、元の文にそのままあるか」を確かめる決まったプログラムを置く。
 */

import type { TaxCategory, TaxRateEntry } from './tax.js';

/**
 * 直し方の種類（第59.4節）。`numbers` 法令の表の数で足りる・`build` プログラムを直す・`notice` 知らせるだけ・
 * `law` 法律や政令の改正（中身は公式の文で確かめる）・`unread` 中を読めなかったページ。
 */
export type LawChangeKind = 'numbers' | 'build' | 'notice' | 'law' | 'unread';

/** 種類の呼び方。 */
export const LAW_KIND_LABELS: Record<LawChangeKind, string> = {
  numbers: '表の数を直す', build: 'プログラムを直す', notice: '知らせるだけ', law: '法令の改正', unread: '中を読めなかった',
};

/** 決まるまでの段階。案の段階のものを、決まったこととして扱わない（第59.2節 4）。 */
export type LawStage = 'plan' | 'passed' | 'promulgated' | 'effective';

/** 段階の呼び方。 */
export const LAW_STAGE_LABELS: Record<LawStage, string> = { plan: '案', passed: '成立', promulgated: '公布', effective: '施行' };

/** M2Office のどこに関わるか。 */
export const LAW_AREA_LABELS = {
  sales: '見積書・販売の書類', inventory: '在庫', expenses: '経費の精算', accounting: '会計',
  payroll: '給与', social: '社会保険', yearend: '年末調整', labor: '勤怠・労務', other: 'そのほか',
} as const;

/** 関わるところ。 */
export type LawArea = keyof typeof LAW_AREA_LABELS;

/**
 * 見つけた変更の状態（第59.12.1節）。`open` 確かめる・`dev` 対応待ち（開発に回した）・`done` 対応した・
 * `auto` AI が片付けた・`ignored` 運営者が関係なしとした。
 */
export type LawChangeStatus = 'open' | 'dev' | 'done' | 'auto' | 'ignored';

/** 状態の呼び方。 */
export const LAW_STATUS_LABELS: Record<LawChangeStatus, string> = { open: '確かめる', dev: '対応待ち', done: '対応した', auto: 'AI が片付けた', ignored: '関係なし' };

/** 改正で変わった条 1 つ。 */
export interface LawArticleChange {
  /** 法令の名前。 */
  law: string;
  /** 条の呼び方（「第32条の2」「別表第一」「附則（令和八年…）」）。 */
  article: string;
  change: 'new' | 'changed' | 'deleted';
}

/** AI の見立て（第59.12.2節）。計算には使わない。 */
export interface LawTriage {
  verdict: 'relevant' | 'unrelated' | 'unsure';
  /** わけ（2 行まで）。 */
  why: string;
  /** 根拠の抜き書き（元の文にあることを確かめたもの。確かめられなければ空）。 */
  quote: string;
  /** 関わるところ（AI の見立て。開発に渡す指示文に使う）。 */
  areas: LawArea[];
  /** 変わった条（法令の改正だけ）。 */
  articles: LawArticleChange[];
  /** 読むものを終わりまで読めたか。 */
  readAll: boolean;
  /** 片付けてよいと、プログラムが確かめたか（AI の答えだけでは決めない）。 */
  clear: boolean;
  /** 片付けられないわけ（`clear` なら空）。 */
  hold: string;
}

/** 消費税の税率の表に入れる行の案。 */
export type LawTaxRow = Pick<TaxRateEntry, 'category' | 'rate' | 'from' | 'to'>;

/** 見つけた変更 1 件（第59.4節）。 */
export interface LawWatchChange {
  id: string;
  /** 変更の番号（見つけた所と中身から決まる。直した版との照らし合わせに使う。第59.12.3節）。 */
  code: string;
  sourceId: string;
  kind: LawChangeKind;
  /** 元のページの題名か、改正する法律の名前。 */
  title: string;
  /** 何が変わるか（2 行まで）。 */
  what: string;
  /** 元の文の抜き書き。 */
  quote: string;
  url: string;
  publishedOn: string | null;
  stage: LawStage | null;
  from: string | null;
  to: string | null;
  /** 境の日や、施行日が分かれるときの説明。 */
  boundary: string;
  /** だれに関わるか。 */
  audience: string;
  areas: LawArea[];
  taxRows: LawTaxRow[];
  /** 元の文で確かめられなかった項目（空なら、抜き書き・日付・数が元の文にある）。 */
  unverified: string[];
  /** 同じ変更を伝えるほかのページ。 */
  also: { title: string; url: string }[];
  /** AI の見立て。まだ読んでいなければ `null`。 */
  triage: LawTriage | null;
  status: LawChangeStatus;
  statusNote: string;
  handledBy: string;
  handledAt: string | null;
  createdAt: string;
}

/** 見る先 1 つの様子。 */
export interface LawSourceState {
  id: string;
  label: string;
  field: string;
  url: string;
  lastOkAt: string | null;
  /** 続けて読めなかった回数。 */
  fails: number;
  error: string;
  /** 読み分けられなかった新しい見出し（AI が使えなかったとき）。 */
  pending: { text: string; url: string | null }[];
  note: string;
}

/** 見回り 1 回の結果。 */
export interface LawRun {
  id: string;
  trigger: 'schedule' | 'manual';
  startedAt: string;
  finishedAt: string | null;
  read: number;
  failed: number;
  found: number;
  skipped: { text: string; url: string | null }[];
  costJpy: number;
}

/** 法令の表 1 つの様子（第59.7節「時期の 45 日前」）。`soon` 時期が近い・`late` 時期を過ぎた。 */
export interface LawTableState {
  /** 表の印（`withholding` など。税率は `tax:` で始まる）。 */
  id: string;
  label: string;
  version: string;
  /** いまの版の効き始め。 */
  from: string;
  source: string;
  checkedOn: string;
  state: 'ok' | 'soon' | 'late';
  /** 次の版が要る日（`ok` なら `null`）。 */
  dueOn: string | null;
}

/**
 * 毎年変わる表の、次の版の様子（第59.12.4節）。`found` 公開済み・`missing` 見つからない（公開の前か、置き場が変わった）・
 * `unreadable` 読めない・`unchecked` まだ見ていない。
 */
export interface LawNextTable {
  id: string;
  label: string;
  dueOn: string;
  state: 'found' | 'missing' | 'unreadable' | 'unchecked';
  url: string;
  checkedAt: string | null;
  error: string;
}

const ERAS: Record<string, number> = { 令和: 2018, 平成: 1988, 昭和: 1925 };
const iso = (y: number, m: number, d: number): string | null => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};

/** 全角の数字や記号をそろえ、空白を除く（元の文との突き合わせに使う）。 */
export function plainText(s: string): string {
  return s.normalize('NFKC').replace(/\s+/g, '');
}

/**
 * 文の中の日付をすべて取り出す（西暦・和暦・全角。「令和元年」も読む）。
 *
 * @returns `YYYY-MM-DD` の並び（出てきた順。重なりは除く）
 *
 * @example
 * datesIn('令和９年４月１日から'); // ['2027-04-01']
 */
export function datesIn(text: string): string[] {
  const s = plainText(text);
  const out: string[] = [];
  for (const m of s.matchAll(/(?:(令和|平成|昭和)(元|\d{1,2})|(\d{4}))(?:年|[-/.])(\d{1,2})(?:月|[-/.])(\d{1,2})/g)) {
    const y = m[1] ? ERAS[m[1]]! + (m[2] === '元' ? 1 : Number(m[2])) : Number(m[3]);
    const d = iso(y, Number(m[4]), Number(m[5]));
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}

/**
 * AI が取り出した変更を、元の文と突き合わせる（第59.2節 3）。
 *
 * @param source 元のページの文
 * @returns 元の文で確かめられなかった項目の名前（すべて確かめられれば空）
 *
 * @remarks 確かめられなくても捨てない。人が公式のページで確かめるところを示すため
 */
export function unverifiedParts(source: string, c: Pick<LawWatchChange, 'what' | 'quote' | 'from' | 'to' | 'taxRows'>): string[] {
  const text = plainText(source);
  const dates = new Set(datesIn(source));
  const out: string[] = [];
  const quote = plainText(c.quote);
  if (!quote || !text.includes(quote)) out.push('元の文の抜き書き');
  const days = [c.from, c.to, ...c.taxRows.flatMap((r) => [r.from, r.to ?? null])].filter((d): d is string => !!d);
  if (days.some((d) => !dates.has(d))) out.push('日付');
  // 「1％」のほか、法令の「百分の一」「100分の1」の書き方も見る
  const hasRate = (n: string) => new RegExp(`(?<![\\d.])${n.replace('.', '\\.')}(?:%|パーセント)`).test(text) || new RegExp(`100分の${n.replace('.', '\\.')}(?![\\d.])`).test(text);
  const rates = [...plainText(c.what).matchAll(/(?<![\d.])(\d{1,6}(?:\.\d{1,6})?)(?:%|パーセント)/g)].map((m) => m[1]!).concat(c.taxRows.map((r) => String(r.rate)));
  if (rates.some((n) => !hasRate(n))) out.push('率');
  const yen = [...plainText(c.what).matchAll(/(?<![\d,])([\d,]{1,24}万?)円/g)].map((m) => m[1]!.replace(/,/g, ''));
  const bare = text.replace(/,/g, '');
  if (yen.some((n) => !new RegExp(`(?<!\\d)${n}円`).test(bare))) out.push('金額');
  return out;
}

/** 税率の表の行と、足そうとする行の案を比べた結果。 */
export interface LawTaxRowCheck {
  row: LawTaxRow;
  /** その区分の、案の始まりの日の前の日に効いている税率。 */
  before: number | null;
  /** `new` まだ表に無い・`planned` 予定として入っている・`done` 確定して入っている。 */
  state: 'new' | 'planned' | 'done';
}

/** 案の行が、いまの表にもう入っているかを見る。 */
export function checkLawTaxRows(rows: LawTaxRow[], table: TaxRateEntry[]): LawTaxRowCheck[] {
  return rows.map((row) => {
    const same = table.find((t) => t.category === row.category && t.rate === row.rate && t.from === row.from && (t.to ?? null) === (row.to ?? null));
    const active = table.filter((t) => !t.planned && t.category === row.category && t.from < row.from && (!t.to || t.to >= row.from)).sort((a, b) => b.from.localeCompare(a.from))[0];
    return { row, before: active?.rate ?? null, state: same ? (same.planned ? 'planned' : 'done') : 'new' };
  });
}

/** 税率の表に持てる区分か。 */
export const isTaxTableCategory = (v: unknown): v is Exclude<TaxCategory, 'food-kept'> => v === 'standard' || v === 'food' || v === 'news' || v === 'exempt';
