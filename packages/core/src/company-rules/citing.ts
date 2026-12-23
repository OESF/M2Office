/**
 * @file 改正された法令を挙げている部品を引く（仕様書 第63.19.1節の 1）。制度の見張り（第59章）の変更に添え、運営が直す部品を見落とさないようにする。
 */

import { COMPANY_RULE_KINDS, COMPANY_RULE_LABELS, type LawArticleChange } from '@m2office/shared';
import { LAW_SOURCES } from '../law-watch/sources.js';
import { RULE_PARTS } from './parts.js';

/** 法令を挙げている部品 1 つ。 */
export interface CitingPart {
  id: string;
  /** 決まりの呼び方と、条の見出し。 */
  label: string;
}

/** 文に、その名前の法令が出ているか。「○○法」は「○○法施行規則」とは別のものとして見る。 */
function names(text: string, law: string): boolean {
  for (let at = text.indexOf(law); at >= 0; at = text.indexOf(law, at + 1)) if (!text.startsWith('施行', at + law.length)) return true;
  return false;
}

/**
 * 見つけた変更に出ている法令を挙げている、会社の決まりの部品。
 *
 * @param change 制度の見張りが見つけた変更（法令の改正のほかは、いつも空）
 */
export function partsCiting(change: { kind: string; what: string; also: { title: string }[] }): CitingPart[] {
  if (change.kind !== 'law') return [];
  const text = [change.what, ...change.also.map((a) => a.title)].join('\n');
  const laws = LAW_SOURCES.filter((s) => s.mode === 'egov' && names(text, s.label)).map((s) => s.label);
  return COMPANY_RULE_KINDS.flatMap((kind) => RULE_PARTS[kind].filter((p) => laws.some((l) => names(p.law, l))).map((p) => ({ id: p.id, label: `${COMPANY_RULE_LABELS[kind]}${p.heading ? `: ${p.heading}` : ''}` })));
}

/** 「第32条の2」を比べられる数の並びにする。 */
const order = (article: string): number[] => (/^第(\d+)条((?:の\d+)*)/.exec(article)?.slice(1) ?? []).flatMap((x) => x.split('の').filter(Boolean).map(Number));
const compare = (a: number[], b: number[]): number => {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d; }
  return 0;
};

/** 部品の「労働基準法 第32条・第34条」のような書き方が、その条を挙げているか。条を書いていなければ、その法令のどの条でも挙げているとみなす。 */
function citesArticle(cited: string, change: LawArticleChange): boolean {
  return cited.split('、').some((one) => {
    if (!names(one, change.law)) return false;
    const list = [...one.matchAll(/第\d+条(?:の\d+)*/g)];
    // 附則・別表と、まとめて削られた条は、条の番号で見分けられないので当たるとみなす
    const at = order(change.article);
    if (list.length === 0 || at.length === 0 || change.article.includes('から')) return true;
    return list.some((m, i) => {
      const from = order(m[0]);
      const range = one[m.index + m[0].length] === '〜' && list[i + 1];
      return compare(at, from) === 0 || (!!range && compare(at, from) >= 0 && compare(at, order(range[0])) <= 0);
    });
  });
}

/** 変わった条を挙げている、会社の決まりの部品（第59.12.2節。条まで分かっているときに使う）。 */
export function partsCitingArticles(articles: LawArticleChange[]): CitingPart[] {
  return COMPANY_RULE_KINDS.flatMap((kind) => RULE_PARTS[kind].filter((p) => articles.some((a) => citesArticle(p.law, a))).map((p) => ({ id: p.id, label: `${COMPANY_RULE_LABELS[kind]}${p.heading ? `: ${p.heading}` : ''}` })));
}
