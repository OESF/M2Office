/**
 * @file ブリーフの項目と、それを集める道具の対応（仕様書 第9.5.5.1.1節、ADR-0214）。
 *
 * 本人が外した項目の道具は、推論に渡さない。「呼ばないこと」と頼むだけでは、集めてしまい、最初の文に混ざることがある。
 */

import { briefKindOf, omittedSections, type BriefSection, type BriefSettings, type WeeklySection } from '@m2office/shared';

/** 項目ごとの道具。`outside`・`events` のように段が決まっているものは、その段でだけ見る。 */
const TOOLS: readonly { section: BriefSection | WeeklySection; tools: readonly string[]; step?: string }[] = [
  { section: 'memo', tools: ['memo.list'] },
  { section: 'schedule', tools: ['calendar.list'] },
  { section: 'tasks', tools: ['tasks.list'] },
  { section: 'mail', tools: ['mail.brief', 'gmail.unread'] },
  { section: 'approvals', tools: ['approvals.pending'] },
  { section: 'inventory', tools: ['inventory.forecast'] },
  { section: 'labor', tools: ['hr.deadlines'] },
  { section: 'tax', tools: ['accounting.deadlines'] },
  { section: 'inquiries', tools: ['inquiries.brief'] },
  { section: 'subsidies', tools: ['subsidies.brief'] },
  { section: 'sales', tools: ['sales.brief'] },
  { section: 'customers', tools: ['crm.followups'] },
  { section: 'projects', tools: ['project.mine', 'project.brief'] },
  { section: 'contacts', tools: ['contacts.changes'] },
  { section: 'web', tools: ['web_review.report'] },
  { section: 'learning', tools: ['learning.progress'] },
  { section: 'topics', tools: ['web.research'], step: 'outside' },
  { section: 'news', tools: ['web.research'], step: 'outside' },
  { section: 'events', tools: ['web.research'], step: 'events' },
];

/** 週次に無い項目（朝だけ）。週次の道具を決めるときに数えない。 */
const MORNING_ONLY: readonly string[] = ['memo', 'news'];

/**
 * その段で推論に渡す道具から、本人が外した項目のものを除く。
 *
 * @param agentId ブリーフの業務の ID。朝・週次のほかは、そのまま返す
 * @remarks 1 つの道具を 2 つの項目で使うとき（関心の分野と一般のニュース）は、両方を外したときだけ除く。
 * 天気は、道具が自分で外しているかを確かめて答えるので、ここでは除かない（第9.5.5.1.3節）。
 * 予定を外しても天気を外していなければ、出張先の天気は伝えない（予定を読まないため）
 */
export function briefStepTools(agentId: string, stepId: string, tools: readonly string[], brief: Partial<Pick<BriefSettings, 'omit' | 'weeklyOmit'>> | undefined): string[] {
  const kind = briefKindOf(agentId);
  if (!kind) return [...tools];
  const omit = omittedSections(brief, kind);
  if (omit.length === 0) return [...tools];
  return tools.filter((name) => {
    const uses = TOOLS.filter((t) => t.tools.includes(name) && (!t.step || t.step === stepId) && !(kind === 'weekly' && MORNING_ONLY.includes(t.section)));
    return uses.length === 0 || uses.some((t) => !omit.includes(t.section));
  });
}
