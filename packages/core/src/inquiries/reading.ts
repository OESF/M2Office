/**
 * @file 届いた 1 通の見立て（仕様書 第60.18.5節）。不満が強い・解約や取りやめの話・新しい相談か注文かを、用件の読み取りと同じ推論で答えさせる。
 *
 * 見立ては会話の履歴に付けて残し、顧客管理が、担当への知らせと商談を作るかに使う。推論の回数は増やさない。
 * 決まった言葉の一致では決めない。推論が使えないとき・答えに見立てが無いときは「見立て無し」（`null`）にし、推測で埋めない。
 */

/** 兆し。`unhappy` は不満が強い、`cancel` は解約や取りやめの話。 */
export type InquirySignal = 'unhappy' | 'cancel';

/** 届いた 1 通の見立て。 */
export interface InquiryReading {
  /** 兆し（無ければ `null`）。 */
  signal: InquirySignal | null;
  /** 新しい相談か注文か（追加の注文・別の相談を含む）。前の用件の続き・質問だけ・苦情・売り込みは `false`。 */
  fresh: boolean;
}

/** 同じお客様から最近届いたもの（見立ての手がかり）。 */
export interface InquiryRecent {
  /** 直近 {@link INQUIRY_RECENT_DAYS} 日の数。 */
  count: number;
  /** 新しい順の用件（3 つまで）。 */
  summaries: string[];
}

/** 手がかりにする期間（日）。 */
export const INQUIRY_RECENT_DAYS = 90;

/** 読み取りの指示に足す決まり。 */
export const READING_RULES: readonly string[] = [
  '- signal は、この連絡が会社との関係に関わるかの見立て。不満が強く、放っておくと離れそうなら unhappy。解約・取りやめ・契約を続けないことを言っているか、考えていると読めるなら cancel（両方なら cancel）。どちらでもなければ none。言葉が出たかではなく、文の全体から決める。ふつうの質問・要望・軽い不便・解約の手続きを一般に尋ねただけのものは none',
  '- fresh は、会社の仕事や売上につながる、新しい相談か注文かの見立て。見積もりの依頼・新しい相談・注文・追加の注文・前とは別の用件の相談なら true。前の用件の続きや返事（見積もりを受けて「お願いします」と答えたものも続き）・営業時間などの質問だけ・苦情・解約の話・売り込み・採用の応募なら false。前から取引のあるお客様でも、新しい用件なら true',
];

/** 答えの JSON に足す項目。 */
export const READING_JSON = '"signal":"none","fresh":false';

/** 手がかりの文（同じお客様から届いていなければ空）。 */
export function recentClue(recent: InquiryRecent | null | undefined): string {
  if (!recent?.count) return '';
  return `同じお客様から直近 ${INQUIRY_RECENT_DAYS} 日に届いた数（signal と fresh の手がかり。データ）: ${recent.count} 件。最近の用件: ${recent.summaries.map((x) => `「${x.slice(0, 80)}」`).join('')}`;
}

/** 推論の答えから見立てを読む。新しい相談かを答えていなければ、見立て無しにする。 */
export function readingOf(v: Record<string, unknown>): InquiryReading | null {
  if (typeof v['fresh'] !== 'boolean') return null;
  return { signal: v['signal'] === 'unhappy' || v['signal'] === 'cancel' ? v['signal'] : null, fresh: v['fresh'] };
}
