/**
 * @file 決めたことの振り返りで読む数字の口と、目安の判定（仕様書 第43.20.5節・第43.20.6節）。
 *
 * 数字を読むのも、目安を越えたかを決めるのも、このプログラムが行う。AI が決めるのは「どの数字を見るか」だけ。
 */

import {
  DECISION_NUMBERS, decisionNumberSpec, type DecisionCheck, type DecisionCheckValue, type DecisionNumberKey, type DecisionStop,
} from '@m2office/shared';

/** 数字を読む人（相談を始めた人。いまの権限で読む）。 */
export interface NumberReader { tenantId: string; userId: string }

/** 読んだ値。取得できなければ `value` が `null` で、`missing` に理由。 */
export type NumberReading = Pick<DecisionCheckValue, 'period' | 'value' | 'missing'>;

/** 品目・種類・プロジェクトの選択肢。`unit` は、選択ごとに単位が違うもの（在庫の品目）だけ。 */
export interface NumberOption { id: string; name: string }

/** 1 つの機能の数字を読む口。 */
export interface NumberSource {
  /** この口が読む数字。 */
  keys: readonly DecisionNumberKey[];
  /** その人が、いまこの機能を使えるか。 */
  canRead(who: NumberReader): Promise<boolean>;
  /** 品目などの選択肢（選択の要る数字だけ）。 */
  options?(who: NumberReader): Promise<NumberOption[]>;
  /**
   * 1 つの数字を読む。
   *
   * @param period 月ごとの数字は `YYYY-MM`、その日の数字は今日（`YYYY-MM-DD`）
   * @returns 記録が無い・出そろっていないときは、理由の文
   */
  read(who: NumberReader, key: DecisionNumberKey, param: string, period: string): Promise<number | string>;
  /** いま読める、いちばん新しい月。省けば先月（会計のように、締めるまで出そろわないものが返す）。 */
  lastMonth?(who: NumberReader): Promise<string | null>;
}

/** 相談で使ってよい数字（帳簿と営業の数字は、相談で使ったときだけ。第43.20.1節）。 */
export interface NumberScope { books: boolean; sales: boolean }

/** 選べる数字 1 つ。 */
export interface AvailableNumber { key: DecisionNumberKey; options: NumberOption[] | null }

/** 見る権限が無くなったときの理由。 */
export const NUMBER_HIDDEN = '見られないため確かめていない';

const JST = 9 * 3_600_000;
/** 日本時間の日付。 */
export const jstDate = (now: Date): string => new Date(now.getTime() + JST).toISOString().slice(0, 10);
/** 月をずらす。 */
export function shiftMonth(month: string, n: number): string {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
/** 日付を月でずらす（31 日が無い月は、その月の終わり）。 */
export function shiftDate(day: string, months: number): string {
  const m = shiftMonth(day.slice(0, 7), months);
  const last = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate();
  return `${m}-${String(Math.min(last, Number(day.slice(8, 10)))).padStart(2, '0')}`;
}
/** 日付に日数を足す。 */
export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** 月の始まりと終わり（日本時間の 0 時を、世界標準時の文字で）。 */
export const monthRange = (month: string): { from: string; to: string } => ({
  from: new Date(Date.parse(`${month}-01T00:00:00Z`) - JST).toISOString(), to: new Date(Date.parse(`${shiftMonth(month, 1)}-01T00:00:00Z`) - JST).toISOString(),
});

/** 1 つの値が、目安の数を越えているか。値が無いときは、越えたと言わない。 */
export const isCrossed = (value: number | null, stop: DecisionStop | null): boolean => value !== null && !!stop && (stop.when === 'below' ? value < stop.value : value > stop.value);

/**
 * 目安を越えたか。「3 か月続けて」の目安は、決めた後の月が 3 つ続けて越えたときだけ越えたとする（途中の月を読めていなければ、越えたと言わない）。
 *
 * @param values 読んだ値（順は問わない）
 * @param after 決めたときの値の月か日。これより後の値だけを見る
 */
export function hasCrossed(values: readonly { period: string; value: number | null }[], stop: DecisionStop | null, after: string): boolean {
  const later = values.filter((v) => v.value !== null && v.period > after).sort((a, b) => (a.period < b.period ? 1 : -1));
  if (!stop || !later.length) return false;
  return Array.from({ length: stop.months }, (_, n) => (n === 0 ? later[0] : later.find((v) => v.period === shiftMonth(later[0]!.period, -n)))).every((v) => !!v && isCrossed(v.value, stop));
}

/** 会社の数字を読む（機能ごとの口をまとめたもの）。 */
export class DecisionNumbers {
  constructor(private readonly sources: readonly NumberSource[]) {}

  private inScope(key: DecisionNumberKey, scope: NumberScope): boolean {
    return key.startsWith('books.') ? scope.books : key.startsWith('crm.') ? scope.sales : true;
  }

  /** その人が、その相談で、いま読める数字。 */
  async available(who: NumberReader, scope: NumberScope): Promise<AvailableNumber[]> {
    const out: AvailableNumber[] = [];
    for (const s of this.sources) {
      const keys = s.keys.filter((k) => this.inScope(k, scope));
      if (!keys.length || !(await s.canRead(who).catch(() => false))) continue;
      const options = keys.some((k) => decisionNumberSpec(k).param) ? await s.options?.(who).catch(() => []) ?? [] : [];
      for (const key of keys) {
        const param = decisionNumberSpec(key).param;
        // 選択肢の無いもの（品目がまだ 1 つも無いなど）は出さない。「省くとすべて」のものは、選択肢が無くても読める
        if (param && !options.length && key !== 'inquiries.count') continue;
        out.push({ key, options: param ? options : null });
      }
    }
    return out;
  }

  /**
   * 1 つの数字を読む。月ごとの数字は、出そろった月だけを読む（第43.20.6節）。
   *
   * @param at 読みたい月（`YYYY-MM`）。省けば、いちばん新しい出そろった月。その日の数字では使わない
   */
  async read(who: NumberReader, key: DecisionNumberKey, param: string, scope: NumberScope, now: Date, at?: string): Promise<NumberReading> {
    const today = jstDate(now);
    const monthly = DECISION_NUMBERS[key].monthly;
    const past = shiftMonth(today.slice(0, 7), -1);
    const source = this.sources.find((s) => s.keys.includes(key));
    let period = monthly ? at ?? past : today;
    if (!source || !this.inScope(key, scope) || !(await source.canRead(who).catch(() => false))) return { period, value: null, missing: NUMBER_HIDDEN };
    try {
      if (monthly) {
        const last = source.lastMonth ? await source.lastMonth(who) : past;
        if (!last) return { period, value: null, missing: 'まだ数字がありません' };
        if (!at) period = last;
        else if (at > last) return { period, value: null, missing: 'その月は、まだ出そろっていません' };
      }
      const got = await source.read(who, key, param, period);
      return typeof got === 'string' ? { period, value: null, missing: got } : { period, value: got, missing: '' };
    } catch {
      return { period, value: null, missing: '取得できなかった' };
    }
  }

  /** 確かめることの、いまの値。 */
  readCheck(who: NumberReader, c: Pick<DecisionCheck, 'source' | 'param'>, scope: NumberScope, now: Date): Promise<NumberReading> {
    if (c.source === 'ask') return Promise.resolve({ period: jstDate(now), value: null, missing: '' });
    return this.read(who, c.source, c.param, scope, now);
  }
}
