/**
 * @file その会社に要る決まりを選ぶ（仕様書 第63.4節）。推論は使わず、人数・残業・使っている業務・登録した決まりの題名で決める。
 */

import { COMPANY_RULE_KINDS, COMPANY_RULE_LABELS, type CompanyRuleKind, type CompanyRuleRecommendation } from '@m2office/shared';

/** 選ぶのに使うもの。 */
export interface RecommendFacts {
  /** 社長のほかに働いている人の数（パートとアルバイトも数える）。分からなければ `null`。 */
  headcount: number | null;
  /** 経費の精算を使っているか。 */
  expenses: boolean;
  /** 人事・給与を使っているか（労働条件通知書を作れるか）。 */
  hr: boolean;
  /** 登録している社内規程の題名。 */
  titles: string[];
  /** この画面で決めた決まり。 */
  decided: CompanyRuleKind[];
}

/** 勧める数の上限（第63.4節）。 */
export const RECOMMEND_MAX = 3;

/** 国の無料の作成の道具（段 2 で就業規則を作れるようにするまでの案内。第63.14節）。 */
export const WORK_RULES_TOOL = { label: '国の無料の作成の道具を開く', url: 'https://www.startup-roudou.mhlw.go.jp/support_regulation.html' };

const TITLE: Record<CompanyRuleKind, RegExp> = { harassment: /ハラスメント/, expense: /旅費|経費|出張/, approval: /決裁|職務権限|稟議/ };
/** 就業規則を登録しているか（題名で見る）。 */
export const hasWorkRules = (titles: string[]): boolean => titles.some((t) => /就業規則|就業規程/.test(t));

/** その決まりを、もう持っているか（この画面で決めたか、題名の合う社内規程を登録している）。 */
export const hasRule = (kind: CompanyRuleKind, f: Pick<RecommendFacts, 'titles' | 'decided'>): boolean =>
  f.decided.includes(kind) || f.titles.some((t) => TITLE[kind].test(t));

/**
 * 要る決まりを、要る順に 3 つまで選ぶ。人数が分からないあいだは選ばない（先に 1 度だけ聞く）。
 */
export function recommendRules(f: RecommendFacts): CompanyRuleRecommendation[] {
  if (f.headcount === null) return [];
  const out: CompanyRuleRecommendation[] = [];
  const own = (kind: CompanyRuleKind, reason: string, required: boolean) => {
    if (!hasRule(kind, f)) out.push({ kind, id: kind, label: COMPANY_RULE_LABELS[kind], reason, required, link: null });
  };
  if (f.headcount >= 1) own('harassment', '人を 1 人でも雇う会社は、方針と相談の窓口を決めて知らせることが、法律で決められています', true);
  if (f.headcount >= 10 && !hasWorkRules(f.titles)) {
    out.push({
      kind: null, id: 'work-rules', label: '就業規則', required: true, link: WORK_RULES_TOOL,
      reason: '10 人以上が働く職場では、作って届け出ることが法律で決められています。できたファイルをここに登録してください',
    });
  }
  if (f.headcount >= 1 || f.expenses) own('expense', f.expenses ? '経費を入れたときに、決まりと照らし合わせられます' : '立て替えたお金の扱いを、同じ答えにそろえられます', false);
  if (f.headcount >= 1) own('approval', 'いくらから社長が決めるかが分かり、聞く手間と待つ時間が減ります', false);
  return out.slice(0, RECOMMEND_MAX);
}

/** 作れる決まりのうち、まだ無くて、勧めにも出ていないもの。 */
export function otherRules(f: RecommendFacts, shown: CompanyRuleRecommendation[]): { kind: CompanyRuleKind; label: string }[] {
  return COMPANY_RULE_KINDS.filter((k) => !hasRule(k, f) && !shown.some((r) => r.kind === k)).map((kind) => ({ kind, label: COMPANY_RULE_LABELS[kind] }));
}

/** 10 人に近づいたときの前もっての知らせ（8 人と 9 人。第63.4節）。 */
export function nearTenNotice(f: Pick<RecommendFacts, 'headcount' | 'titles'>): string | null {
  if (f.headcount === null || f.headcount < 8 || f.headcount >= 10 || hasWorkRules(f.titles)) return null;
  return `いま ${f.headcount} 人です。同じ職場で働く人が 10 人になると、就業規則を作って届け出ることが法律で決められています`;
}
