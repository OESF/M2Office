/**
 * @file ブリーフの項目と、それを集める道具の対応（仕様書 第9.5.5.1.1節、ADR-0214）。
 *
 * 本人が外した項目の道具は、推論に渡さない。「呼ばないこと」と頼むだけでは、集めてしまい、最初の文に混ざることがある。
 * 伝えることの無い項目は、道具の答えから決める（{@link emptySections}）。
 */

import { briefKindOf, omittedSections, type BriefSection, type BriefSettings, type WeeklySection } from '@m2office/shared';

/** 項目ごとの道具。 */
const TOOLS: readonly { section: BriefSection | WeeklySection; tools: readonly string[] }[] = [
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
  { section: 'decisions', tools: ['decisions.brief'] },
  { section: 'contacts', tools: ['contacts.changes'] },
  { section: 'web', tools: ['web_review.report'] },
  { section: 'learning', tools: ['learning.progress'] },
  { section: 'weather', tools: ['weather.forecast'] },
  { section: 'topics', tools: ['brief.research'] },
  { section: 'news', tools: ['brief.research'] },
  { section: 'events', tools: ['brief.research'] },
];

/** あるときだけ書く項目のうち、道具が一覧を返すもの。一覧がすべて空なら、伝えることが無い。 */
const LISTED: ReadonlySet<string> = new Set(['memo', 'inventory', 'labor', 'tax', 'inquiries', 'subsidies', 'sales', 'customers', 'projects', 'decisions', 'contacts']);
/** 使う会社・担当の人だけに関わる項目。道具の `available: false` は「使っていない」で、失敗ではない。 */
const OPTIONAL: ReadonlySet<string> = new Set([...LISTED, 'web', 'learning'].filter((s) => s !== 'memo'));

/** 結果の中の一覧（`waitingReply.items` のような中の段も）がすべて空か。一覧が 1 つも無ければ、空とはみなさない。 */
function nothingListed(v: unknown): boolean {
  let lists = 0;
  let filled = false;
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) { lists += 1; filled ||= x.length > 0; return; }
    if (!x || typeof x !== 'object') return;
    for (const [k, y] of Object.entries(x)) {
      if (k === 'count' && typeof y === 'number' && y > 0) filled = true;
      walk(y);
    }
  };
  walk(v);
  return lists > 0 && !filled;
}

/**
 * 道具は答えたが、伝えることの無い項目（使っていない・担当ではない・1 件も無い）。
 *
 * @param results 前の段までに呼んだ道具の記録（`{ name, result }` か `{ name, error }`）
 * @returns 本文に見出しがあっても届けない項目
 * @remarks 推論は、空の答えを「取得できませんでした」と書いたり、使っていない理由（「先に設定で…」）を書き写したりする。
 * 道具が答えたかどうかは記録に確かにあるので、推論に決めさせない（第49.7節と同じ考え方）。
 * **失敗した道具・呼んでいない道具・一部しか読めなかった道具（`notRead`）の項目は、ここに入れない**（「取得できませんでした」が正しい）
 */
export function emptySections(results: readonly unknown[]): string[] {
  const calls = results as { name?: string; error?: unknown; result?: { available?: unknown; source?: unknown; error?: unknown; notRead?: unknown } | null }[];
  const none = (section: string, c: (typeof calls)[number]): boolean => {
    const r = c?.result;
    if (!r || typeof r !== 'object' || c.error !== undefined || r.error !== undefined || r.notRead !== undefined) return false;
    // 接続口に断られたときは `source` が付く。使っていないのではなく、読めなかった
    if (r.available === false) return OPTIONAL.has(section) && r.source === undefined;
    return LISTED.has(section) && nothingListed(r);
  };
  return TOOLS.filter((t) => LISTED.has(t.section) || OPTIONAL.has(t.section)).filter((t) => {
    const own = calls.filter((c) => typeof c?.name === 'string' && t.tools.includes(c.name));
    return own.length > 0 && own.every((c) => none(t.section, c));
  }).map((t) => t.section);
}

/** 片方のブリーフにしか無い項目。もう片方の道具を決めるときに数えない。 */
const ONLY: Record<'morning' | 'weekly', readonly string[]> = { morning: ['memo', 'decisions', 'news'], weekly: ['contacts', 'web', 'learning', 'events'] };

/**
 * ブリーフの道具から、本人が外した項目のものを除く。推論に渡す道具にも、プログラムが呼ぶ道具（第9.2.9節）にも使う。
 *
 * @param agentId ブリーフの業務の ID。朝・週次のほかは、そのまま返す
 * @remarks 1 つの道具を 2 つの項目で使うとき（関心の分野と一般のニュース）は、両方を外したときだけ除く。
 * 予定を外しても天気を外していなければ、出張先の天気は伝えない（予定を読まないため）
 */
export function briefStepTools(agentId: string, tools: readonly string[], brief: Partial<Pick<BriefSettings, 'omit' | 'weeklyOmit'>> | undefined): string[] {
  const kind = briefKindOf(agentId);
  if (!kind) return [...tools];
  const omit = omittedSections(brief, kind);
  if (omit.length === 0) return [...tools];
  return tools.filter((name) => {
    const uses = TOOLS.filter((t) => t.tools.includes(name) && !ONLY[kind === 'weekly' ? 'morning' : 'weekly'].includes(t.section));
    return uses.length === 0 || uses.some((t) => !omit.includes(t.section));
  });
}
