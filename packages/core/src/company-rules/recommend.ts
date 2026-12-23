/**
 * @file その会社に要る決まりを選ぶ（仕様書 第63.4節）。推論は使わず、人数・残業・使っている業務・登録した決まりの題名で決める。
 */

import { COMPANY_RULE_KINDS, COMPANY_RULE_LABELS, type AnyCompanyRuleKind, type CompanyRuleKind, type CompanyRuleRecommendation, type CompanyRulesOverview } from '@m2office/shared';
import type { ExtensionRule } from './extension.js';
import { FORM_LINKS } from './work-rules/papers.js';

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
  decided: AnyCompanyRuleKind[];
  /** 入れているクルーが足した決まり（第63.19.6節）。 */
  extensions?: ExtensionRule[];
  /** 残業や、休みの日の仕事があるか。分からなければ `null`。 */
  overtime?: boolean | null;
  /** 36 協定を届け出ているか（案内を閉じたか）。 */
  agreement36Done?: boolean;
  /** 決めた就業規則が短い形か。 */
  shortForm?: boolean;
  /** 就業規則に処分を書いたのに、ハラスメントの方針がそれとつながっていないか。 */
  harassmentUnlinked?: boolean;
}

/** 勧める数の上限（第63.4節）。 */
export const RECOMMEND_MAX = 3;

const TITLE: Record<CompanyRuleKind, RegExp> = { harassment: /ハラスメント/, expense: /旅費|経費|出張/, approval: /決裁|職務権限|稟議/, 'work-rules': /就業規則|就業規程/, information: /個人情報|プライバシー|情報(の扱い|の取扱い|セキュリティ|管理)/ };
/** 題名が、本体のどの決まりに当たるか（クルーが足す決まりの題名を確かめる。第63.19.6節）。 */
export const builtinRuleOfTitle = (title: string): string | null => {
  const k = COMPANY_RULE_KINDS.find((x) => TITLE[x].test(title.normalize('NFKC')));
  return k ? COMPANY_RULE_LABELS[k] : null;
};
/** 就業規則を登録しているか（題名で見る）。 */
export const hasWorkRules = (titles: string[]): boolean => titles.some((t) => TITLE['work-rules'].test(t));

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
  if (f.headcount >= 10) {
    own('work-rules', '10 人以上が働く職場では、作って届け出ることが法律で決められています', true);
    if (f.shortForm) {
      out.push({
        kind: 'work-rules', id: 'work-rules-upgrade', label: '就業規則をふつうの形にする', required: true, link: null,
        reason: '10 人以上になりました。足りない問いに答え、従業員の代表の意見を聴いて、届け出ることが法律で決められています',
      });
    }
  }
  if (f.headcount >= 1 && f.overtime && !f.agreement36Done) {
    out.push({
      kind: null, id: 'agreement36', label: '残業の協定（36 協定）と届出', required: true, link: FORM_LINKS.agreement36,
      reason: '残業や、休みの日の仕事をしてもらうには、従業員の代表との協定を、先に届け出ることが要ります。代表は、管理職でない人の中から、従業員が投票や挙手で選びます',
    });
  }
  if (f.harassmentUnlinked) {
    out.push({
      kind: 'harassment', id: 'harassment-link', label: 'ハラスメントの方針を、就業規則とつなぐ', required: false, link: null,
      reason: '就業規則に処分を書いたので、方針の「厳しく対処する」を、その処分につなげられます。開いて、そのまま決めるだけです',
    });
  }
  // 書面にすることまでは求められていないので、そう言い切る（Q-658）
  own('information', 'お客様や従業員の情報の扱い方を決めておくことは、会社の大きさに関わらず、法律で求められています。書面にすることまでは求められていませんが、教えるときと、漏れたときに役立ちます', false);
  if (f.headcount >= 1 || f.expenses) own('expense', f.expenses ? '経費を入れたときに、決まりと照らし合わせられます' : '立て替えたお金の扱いを、同じ答えにそろえられます', false);
  if (f.headcount >= 1) own('approval', 'いくらから社長が決めるかが分かり、聞く手間と待つ時間が減ります', false);
  return out.slice(0, RECOMMEND_MAX);
}

/** 作れる決まりのうち、まだ無くて、勧めにも出ていないもの。クルーが足した決まりは勧めず、ここにだけ、クルーの名前を添えて並べる。 */
export function otherRules(f: RecommendFacts, shown: CompanyRuleRecommendation[]): CompanyRulesOverview['others'] {
  return [
    ...COMPANY_RULE_KINDS.filter((k) => !hasRule(k, f) && !shown.some((r) => r.kind === k)).map((kind) => ({ kind, label: COMPANY_RULE_LABELS[kind], from: null })),
    ...(f.extensions ?? []).filter((x) => !f.decided.includes(x.kind) && !f.titles.includes(x.title)).map((x) => ({ kind: x.kind, label: x.title, from: x.origin })),
  ];
}

/** 10 人に近づいたときの前もっての知らせ（8 人と 9 人。第63.4節）。 */
export function nearTenNotice(f: Pick<RecommendFacts, 'headcount' | 'titles'>): string | null {
  if (f.headcount === null || f.headcount < 8 || f.headcount >= 10 || hasWorkRules(f.titles)) return null;
  return `いま ${f.headcount} 人です。同じ職場で働く人が 10 人になると、就業規則を作って届け出ることが法律で決められています`;
}
