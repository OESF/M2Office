/**
 * @file 本体の法令の表に、運営がマスター管理画面から入れた表を足して使う（仕様書 第59.12.5節、ADR-0198・ADR-0200）。
 *
 * 同じ効き始めの表が両方にあれば、本体の表を使う（次のリリースで本体に入ったら、そのまま本体に移れるように）。値が違うものは運営に示す。
 * ローカル・自社運用では、運営の表がいつも空なので、本体の表だけになる。
 */

import type { LawEntryTableId } from '@m2office/shared';
import { LAW_BOOK } from './index.js';
import { lawStamp, lawStart, lawValueHash } from './stamp.js';
import type { LawBook, LawMeta } from './types.js';

/** 運営が画面から入れ、計算に使う表 1 つ。 */
export interface EnteredLawTable {
  table: LawEntryTableId;
  /** 効き始め（YYYY-MM-DD）。 */
  effectiveOn: string;
  version: string;
  /** 出どころを除いた表の中身（表ごとの形）。 */
  value: unknown;
  source: string;
  /** 確かめた日（YYYY-MM-DD）。 */
  checkedOn: string;
  /** 何と照らし合わせたか。 */
  how: string;
}

/** 画面から入れられる表の、{@link LawBook} の中の場所。 */
const KEYS = { withholding: 'withholding', bonus: 'bonus', health: 'health', care: 'care', child: 'childSupport', employment: 'employment' } as const satisfies Record<LawEntryTableId, keyof LawBook>;

/** 本体の表と、画面から入れた表の重なり。 */
export interface LawOverlap {
  table: LawEntryTableId;
  effectiveOn: string;
  /** 値も同じか。違えば、運営が見て、どちらが正しいかを確かめる。 */
  same: boolean;
}

/** 本体の表に、画面から入れた表を足す。並びは効き始めの古い順。 */
export function mergeLawBook(base: LawBook, entered: EnteredLawTable[]): { book: LawBook; overlaps: LawOverlap[] } {
  const book = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, [...v]])) as unknown as LawBook;
  const overlaps: LawOverlap[] = [];
  for (const e of entered) {
    const list = book[KEYS[e.table]] as object[];
    const own = (base[KEYS[e.table]] as object[]).find((t) => lawStart(t) === e.effectiveOn);
    if (own) { overlaps.push({ table: e.table, effectiveOn: e.effectiveOn, same: lawStamp(own as LawMeta) === lawValueHash(e.value) }); continue; }
    if (!e.value || typeof e.value !== 'object' || lawStart(e.value) !== e.effectiveOn) continue;
    list.push({ version: e.version, source: e.source, checkedOn: e.checkedOn, review: { status: 'verified', on: e.checkedOn, how: e.how }, ...e.value });
    list.sort((a, b) => lawStart(a).localeCompare(lawStart(b)));
  }
  return { book, overlaps };
}

/**
 * 動いている間に入れ替わる法令の表。給与などの計算に {@link LiveLawBook.book} を渡しておけば、運営が入れた表がおよそ 1 分で効く。
 *
 * @remarks 読めなかったときは、前に読めた表のまま使う（急に古い表へ戻って、前の版で計算しないため）
 */
export class LiveLawBook {
  /** いま使う表。中の並びだけを入れ替えるので、渡した先も新しい表を見る。 */
  readonly book: LawBook;
  /** 本体の表と重なっている、画面から入れた表。 */
  overlaps: LawOverlap[] = [];
  private print = '';

  constructor(private readonly read: () => Promise<EnteredLawTable[]>, private readonly base: LawBook = LAW_BOOK) {
    this.book = mergeLawBook(base, []).book;
  }

  /** 運営の表を読み直す。 @returns 表が変わったか @throws 読めないとき（表は前のまま） */
  async refresh(): Promise<boolean> {
    const entered = await this.read();
    const print = JSON.stringify(entered);
    if (print === this.print) return false;
    const next = mergeLawBook(this.base, entered);
    for (const k of Object.keys(next.book) as (keyof LawBook)[]) {
      const list = this.book[k] as unknown[];
      list.splice(0, list.length, ...(next.book[k] as unknown[]));
    }
    this.overlaps = next.overlaps;
    this.print = print;
    return true;
  }

  /**
   * 読み直しを続ける。
   *
   * @param warn 読めなかったときの記録（続けて読めない間は 1 度だけ）
   */
  start(warn: (err: unknown) => void, everyMs = 60_000): void {
    let failing = false;
    const tick = () => void this.refresh().then(() => { failing = false; }).catch((err) => { if (!failing) warn(err); failing = true; });
    tick();
    setInterval(tick, everyMs).unref();
  }
}
