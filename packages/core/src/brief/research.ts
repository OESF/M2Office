/**
 * @file ブリーフに載せる、関心の分野・ニュース・イベントを Web で調べる（仕様書 第9.5.5.1.8節、ADR-0243）。
 *
 * 調べる言葉は本人の設定で決まっているので、推論に 1 つずつ頼ませず、ここで組み立てて同時に調べる。
 */

import { omittedSections, type BriefSettings } from '@m2office/shared';
import { citedText, type ResearchProvider } from '../research/provider.js';

/** 調べるもの 1 つ。 */
export interface BriefQuery {
  kind: 'topic' | 'news' | 'events';
  /** 分野の名前か、項目の名前。ブリーフの小見出しになる */
  label: string;
  /** 検索の言葉。社内の情報（予定・メール・お知らせ）を入れない */
  topic: string;
  focus: string;
}

/** 調べた結果 1 つ。 */
export type BriefFinding = { kind: BriefQuery['kind']; label: string } & (
  | { available: true; text: string; sources: { title: string; url: string }[] }
  | { available: false; reason: string }
);

/** 出典の決まり（第9.5.5.1.4節）。 */
const SOURCES = '発表した所（取引所・中央銀行・官公庁・企業の公式の発表）か、それを報じた報道機関の記事をもとにする。まとめサイトは使わない。1 件ずつ分けて書く。';

const DAY = 86_400_000;
const jst = (now: Date) => new Date(now.getTime() + 9 * 3_600_000);
const md = (d: Date) => `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;

/** 今日から次の日曜日まで（日本の日付）。 */
function thisWeek(now: Date): string {
  const from = jst(now);
  return `${md(from)}〜${md(new Date(from.getTime() + ((7 - from.getUTCDay()) % 7) * DAY))}`;
}

/**
 * 本人の設定から、調べるものを決める。
 *
 * @param input.company 会社の名前。週次のイベントだけに使う（会社に関わる展示会を探すため）
 * @returns 本人が外した項目は入らない
 * @remarks 「数字で追う分野か」のような見分けは、言葉で分けずに、調べる側の推論に両方の書き方を渡して任せる
 */
export function briefQueries(input: { kind: 'morning' | 'weekly'; brief: Pick<BriefSettings, 'topics' | 'omit' | 'weeklyOmit'>; company: string; now: Date }): BriefQuery[] {
  const { kind, brief, now } = input;
  const omit: readonly string[] = omittedSections(brief, kind);
  const today = md(jst(now));
  const topics = brief.topics.filter((t) => t.query.trim());
  const out: BriefQuery[] = [];
  if (!omit.includes('topics')) {
    for (const t of topics) {
      out.push(kind === 'morning'
        ? { kind: 'topic', label: t.label, topic: t.query, focus: `今日は${today}。最新の動きを 2〜3 件。数字には日付を添える。${SOURCES}` }
        : {
          kind: 'topic', label: t.label, topic: `${t.query} 先週`,
          focus: `今日は${today}。先週の動き。株価・為替・金利・物価のように数字で追うものは、先週末の値と前週比（前の週末からの変化）を、日付を添えて 1 つずつ。数字で追わないものは、先週の主な出来事を 2〜3 件。${SOURCES}`,
        });
    }
  }
  if (kind === 'morning' && !omit.includes('news')) {
    out.push({ kind: 'news', label: '一般のニュース', topic: '今日の日本の主なニュース', focus: `今日は${today}。主なものを 3〜5 件。${SOURCES}` });
  }
  if (kind === 'weekly' && !omit.includes('events')) {
    const about = [...topics.map((t) => t.label), input.company].filter(Boolean).join('、');
    out.push({
      kind: 'events', label: '今週のイベント', topic: `${about ? `${about}に関わる` : '国内の'}展示会・セミナー・カンファレンス ${thisWeek(now)}`,
      focus: `${thisWeek(now)}に開かれるものだけを、日付・名前・場所・関係する分野が分かるように。経済・金融に関わる分野があれば、同じ期間の経済指標と決算の発表の予定も。${SOURCES}`,
    });
  }
  return out;
}

/**
 * 調べるものを決めて、同時に調べる。
 *
 * @returns 1 つが取れなくても、ほかは返す。取れなかったものは理由を付けて残す（空として扱わせない）
 */
export async function researchBrief(provider: ResearchProvider | undefined, input: Parameters<typeof briefQueries>[0]): Promise<{ source: 'mock' | 'external'; items: BriefFinding[] }> {
  let mock = false;
  const items = await Promise.all(briefQueries(input).map(async (q): Promise<BriefFinding> => {
    const head = { kind: q.kind, label: q.label };
    if (!provider) return { ...head, available: false, reason: '取得できませんでした: 調査の提供者が用意されていません' };
    try {
      let r = await provider.research(q.topic, { focus: q.focus });
      // 空の答えは、もう一度だけ頼む
      if (!r.text.trim()) r = await provider.research(q.topic, { focus: q.focus });
      if (!r.text.trim()) return { ...head, available: false, reason: '取得できませんでした: 答えが空でした' };
      mock ||= r.source === 'mock';
      return { ...head, available: true, text: citedText(r), sources: r.sources };
    } catch (err) {
      return { ...head, available: false, reason: `取得できませんでした: ${err instanceof Error ? err.message : String(err)}` };
    }
  }));
  return { source: mock ? 'mock' : 'external', items };
}
