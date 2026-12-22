/**
 * @file 部品を直したわけの記録（仕様書 第63.19.1節）。決めた決まりの部品の版と比べて、見直しの知らせの元にする。
 *
 * 部品（parts.ts など）の `version` を上げるときの手順:
 *
 * 1. ここに、直したわけを 1 つ書く（同じ改正で直した部品は、同じ ID を使う）
 * 2. 部品の `version` を 1 つ上げ、`changes` に `{ version, change }` を足す。後から新しく足した部品は、版 1 の記録を付ける
 * 3. `npm run docs:rule-parts` を流す
 *
 * 使わなくなった部品は消さない。`when` を `() => false` にして版を上げる（消すと、前に決めた会社に知らせられないため）。
 */

/** 直したわけ。`law` 法律が変わった・`fix` 部品の文が間違っていた・`wording` 言い方だけ（知らせない）。 */
export interface RuleChange {
  kind: 'law' | 'fix' | 'wording';
  /** 法律の施行日（`YYYY-MM-DD`）。誤りと言い方では `null`。 */
  effectiveFrom: string | null;
  /** 何が変わるか（2 行まで。運営が書く）。 */
  what: string;
  /** 元の法令の題名・条・改正した法律の番号。法律のときは必ず書く。 */
  law: string;
  /** 公式の場所（e-Gov など）。法律のときは必ず書く。 */
  url: string;
}

/** 直したわけの一覧。まだ、直した部品は無い。 */
export const RULE_CHANGES: Record<string, RuleChange> = {};
