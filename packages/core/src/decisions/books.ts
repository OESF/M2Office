/**
 * @file 意思決定支援から会計へ頼む口（仕様書 第58.25.6節）と、会社の数字を使った主張の確かめ（第58.25.3節）。
 *
 * 意思決定支援は帳簿の表を読まず、ここにある頼みだけを使う。数字は会計のプログラムが計算した文のまま受け取り、材料集めの AI には渡さない。
 */

import type { BkMonthResult, DecisionMaterial } from '@m2office/shared';
import { grounded, numbersIn } from '../llm/grounding.js';

/** 帳簿から受け取る材料。 */
export interface DecisionBooksMaterial {
  materials: { title: string; summary: string }[];
  /** 計算に要るのに無かったもの（「増える人の給与」など） */
  missing: string[];
}

/** 会計に頼めること。 */
export interface DecisionBooksPort {
  /** その人が、いま帳簿を見られるか。 */
  canView(who: { tenantId: string; userId: string }): Promise<boolean>;
  /** いま帳簿を見られる人の ID。 */
  viewers(tenantId: string): Promise<string[]>;
  /**
   * 会社の数字・月ごとの推移・年度の見込み・このお題の計算。
   *
   * @param said 討論の前に経営者が足した発言
   */
  materials(who: { tenantId: string; userId: string }, topic: string, said: string[]): Promise<DecisionBooksMaterial>;
  /** このお題の計算だけを、後の発言を入れてやり直す。 */
  topic(who: { tenantId: string; userId: string }, topic: string, said: string[]): Promise<DecisionBooksMaterial>;
  /** 締めた月ごとの数字（古い順。振り返りで読む。第43.20.5節）。帳簿を見られない人・締めた月が無い会社では空。 */
  months(who: { tenantId: string; userId: string }): Promise<(Pick<BkMonthResult, 'month' | 'sales' | 'gross' | 'operating' | 'cash'> & { fixed: number })[]>;
}

/** 顧客管理に頼めること（営業の数字。第60.18.9節）。文は顧客管理のプログラムが作ったまま受け取る。 */
export interface DecisionSalesPort {
  /** その人が、いま顧客管理を使えるか。 */
  canView(who: { tenantId: string; userId: string }): Promise<boolean>;
  /** いま顧客管理を使える人の ID。 */
  viewers(tenantId: string): Promise<string[]>;
  /** 見込み・まとまる割合・まとまらない理由・止まっている商談。商談が無ければ空。 */
  materials(who: { tenantId: string; userId: string }): Promise<{ title: string; summary: string }[]>;
}

/** 材料集めの AI が「無い」と書いた材料のうち、営業の数字にあるもの。 */
export const inSales = (missing: string): boolean => /商談|受注の見込み|売上の見込み|成約|失注/.test(missing) && !/ごと|別|商品|品目|製品|店舗|メニュー/.test(missing);

/** 材料集めの AI が「無い」と書いた材料のうち、会社の数字にあるもの。商品ごと・店ごとのものは、帳簿に無いので残す。 */
export const inBooks = (missing: string): boolean => /粗利|原価|利益|固定費|動かない費用|変動費|人件費|手元|現金|資金|損益|売上の推移/.test(missing) && !/ごと|別|商品|品目|製品|店舗|メニュー/.test(missing);

/** 文に分ける。 */
const sentences = (text: string): string[] => text.split(/(?<=[。！？\n])/).map((x) => x.trim()).filter(Boolean);

/**
 * 材料に無い数字のある文。「推測」と断っている文は、確かめた数字と受け取られないので数えない。
 *
 * @param allowed 使ってよい数字のもと（材料・お題・経営者の発言）
 * @param yenOnly 額（円）だけを見るか。報告の「やめる目安」の率や月数は、判定の役の案であって会社の数字ではない
 */
export function ungroundedSentences(text: string, allowed: string[], yenOnly = false): string[] {
  const nums = allowed.flatMap(numbersIn);
  return sentences(text).filter((t) => {
    if (t.includes('推測')) return false;
    if (yenOnly && !numbersIn(t).some((n) => n.unit === '円')) return false;
    return !grounded(t, nums, yenOnly ? (n) => n.unit === '円' : undefined);
  });
}

/** 根拠に会社の数字（帳簿か営業）を挙げているか。 */
export const citesBooks = (grounds: string[], materials: DecisionMaterial[]): boolean => {
  const books = new Set(materials.filter((m) => m.kind === 'books' || m.kind === 'sales').map((m) => m.no));
  return grounds.some((g) => { const n = /材料\s*(\d+)/.exec(g); return !!n && books.has(Number(n[1])); });
};
