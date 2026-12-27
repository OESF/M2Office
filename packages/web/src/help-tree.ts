/**
 * @file ヘルプの目次の木の組み立て（仕様書 第6.10.7節）。記事の一覧から、区分と業務の枝を作る。
 *
 * 画面（help.tsx）から分けてあるのは、どの記事がどの枝に入るかをテストで確かめるため。
 */

import { AGENT_GROUP_LABELS } from '@m2office/shared';
import type { HelpArticleMeta, HelpManualMeta, HelpScope } from './api.js';

/** 木の 1 つの枝（区分・業務）。`items` は葉（記事）、`nodes` は下の枝。 */
export interface TreeNode { key: string; label: string; items: HelpArticleMeta[]; nodes?: TreeNode[]; closed?: boolean; itemsFirst?: boolean }

/** 更新情報の版（`updates-v0-11-0` → [0, 11, 0]）。新しい順に並べるため。 */
const versionOf = (id: string) => (/v(\d+)-(\d+)-(\d+)/.exec(id) ?? []).slice(1).map(Number);
const newestFirst = (a: HelpArticleMeta, b: HelpArticleMeta) => {
  const x = versionOf(a.id); const y = versionOf(b.id);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return a.id.localeCompare(b.id);
};
/** 記事の `order` の順（無いものは後ろ）。 */
const byOrder = (a: HelpArticleMeta, b: HelpArticleMeta) => (a.order ?? 99) - (b.order ?? 99);
/** 管理者ページの木では「（管理者）」を省く（管理者向けの記事だけを出すため）。 */
export const shortTitle = (t: string) => t.replace(/（管理者）$/, '');
/** 管理者向けの記事の小分けの順。無い小分けは後ろへ。 */
const ADMIN_GROUPS = ['はじめに', '設定', '記録', '開発者'];

/**
 * ヘルプの木を組み立てる（仕様書 第6.10.7節）。
 *
 * ワークスペース: はじめに・業務・よくある質問・更新情報。「業務」の下は、ダッシュボードの業務のまとまりと同じ形にする:
 * 公式の業務は分野（メール・予定など）の区分（`group` にその分野を書いた使い方の記事が先）、内蔵の拡張はその区分（要点の記事・付属の業務・マニュアルの章）、
 * ほかの拡張機能は拡張機能の名前の区分。まとまりを持たない業務だけ「業務」の直下に置く。
 * 管理者ページ: 管理者向けの記事を小分け（はじめに・設定・記録・開発者）ごとに・管理者向けの更新情報。
 * 用語と問い合わせは木に入れず、木の下の小さな入口にする。
 */
export function buildTree(items: HelpArticleMeta[], manuals: HelpManualMeta[], scope: HelpScope): TreeNode[] {
  const updates: TreeNode = { key: 'updates', label: '更新情報', items: items.filter((i) => i.category === 'updates').sort(newestFirst), closed: true };
  if (scope === 'admin') {
    const admin = items.filter((i) => i.category === 'admin');
    const groups = [...new Set(admin.map((i) => i.group ?? 'そのほか'))]
      .sort((a, b) => (ADMIN_GROUPS.indexOf(a) + 1 || 99) - (ADMIN_GROUPS.indexOf(b) + 1 || 99));
    return [...groups.map((g) => ({ key: `admin:${g}`, label: g, items: admin.filter((i) => (i.group ?? 'そのほか') === g).sort(byOrder) })), updates];
  }
  const agents = items.filter((i) => i.category === 'agents');
  // 1 つの業務の使い方の記事（メール・ブリーフなど）。「はじめに」ではなく、その業務の分野の区分に入れる
  const guides = items.filter((i) => i.category === 'start' && !i.business && i.group).sort(byOrder);
  // 公式の業務の分野の区分（メール・予定など）。分野の決まった順（ダッシュボードと同じ）、そのほかの拡張機能は後ろ
  const fieldOrder = Object.values(AGENT_GROUP_LABELS);
  const rank = (g: string) => (fieldOrder.indexOf(g) + 1) || 99;
  const groupNames = [...new Set([...guides, ...agents.filter((i) => !i.business && i.group)].map((i) => i.group!))].sort((x, y) => rank(x) - rank(y));
  const groups: TreeNode[] = groupNames.map((g) => ({
    key: `group:${g}`, label: g, closed: true,
    items: [...guides.filter((i) => i.group === g), ...agents.filter((i) => !i.business && i.group === g)],
  }));
  // 内蔵の拡張の区分: 要点の記事、付属の業務、マニュアルの章の順
  const businessIds = [...new Set(items.filter((i) => i.business).map((i) => i.business!))];
  const businesses: TreeNode[] = businessIds.map((id) => {
    const own = items.filter((i) => i.business === id);
    const guide = own.filter((i) => i.category !== 'manual' && i.category !== 'agents').sort(byOrder);
    const chapters = own.filter((i) => i.category === 'manual').sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const manual = manuals.find((m) => m.id === id);
    // 業務の 1 冊目は「マニュアル」、2 冊目からはその本の題の枝にする（人事・給与の「計算の根拠」）
    const books = [...new Set(chapters.map((i) => i.manual ?? id))].sort((a, b) => Number(b === id) - Number(a === id));
    return {
      key: `business:${id}`, label: manual?.title ?? guide[0]?.title ?? id,
      items: [...guide, ...own.filter((i) => i.category === 'agents')], closed: true, itemsFirst: true,
      nodes: books.map((b) => ({
        key: `manual:${b}`, label: b === id ? 'マニュアル' : manuals.find((m) => m.id === b)?.title ?? b,
        items: chapters.filter((i) => (i.manual ?? id) === b), closed: true,
      })),
    };
  });
  return [
    { key: 'start', label: 'はじめに', items: items.filter((i) => i.category === 'start' && !i.business && !i.group).sort(byOrder) },
    { key: 'business', label: '業務', items: agents.filter((i) => !i.business && !i.group), nodes: [...groups, ...businesses] },
    { key: 'faq', label: 'よくある質問', items: items.filter((i) => i.category === 'faq') },
    updates,
  ].filter((n) => n.items.length > 0 || (n.nodes?.length ?? 0) > 0);
}
