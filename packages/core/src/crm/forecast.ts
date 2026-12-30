/**
 * @file 売上の見込み・会社の実績から出す確度・営業の振り返りの数字（仕様書 第60.18.3節・第60.18.4節、Q-701）。
 *
 * **数はすべてここで計算し、AI には計算させない。** 額・時期・前の段階の動きが分からない商談は、推測で埋めずに件数だけを返す。
 * 見せる人を決めたお客様の商談を除くのは呼ぶ側（{@link ./service.ts}）で、ここには除いた後の商談だけを渡す。
 */

import {
  CRM_ACTUAL_MIN_CLOSED, CRM_LOST_REASON_LABELS, CRM_REVIEW_MIN_CLOSED, bkFiscalYear, bkShiftMonth, outreachFigures, outreachReach, surveyLines,
  type CrmDealStep, type CrmForecast, type CrmForecastMonth, type CrmForecastSum, type CrmOutreachNumbers, type CrmReview, type CrmReviewFigures, type CrmStageSet,
} from '@m2office/shared';
import type { StoredDeal } from './store.js';

const DAY = 86_400_000;
/** 今月から数えて、いつも出す月の数。 */
const NEAR_MONTHS = 3;
/** 1 つの段階で実績を使うのに要る、その段階まで進んで閉じた商談の数（1〜2 件の割合を、会社の実績として見せないため）。 */
const STAGE_MIN = 5;

/** 日時の、日本時間の月（`YYYY-MM`）。 */
export const crmMonth = (iso: string): string => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 7);

const yen = (n: number) => `${Math.round(n).toLocaleString('ja-JP')} 円`;
const monthText = (m: string) => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
const pct = (n: number, of: number) => (of > 0 ? Math.round((n / of) * 100) : 0);
const emptySum = (): CrmForecastSum => ({ wonCount: 0, won: 0, count: 0, forecast: 0, estimated: 0, all: 0 });
const total = (list: readonly CrmForecastSum[]): CrmForecastSum => list.reduce((a, b) => ({
  wonCount: a.wonCount + b.wonCount, won: a.won + b.won, count: a.count + b.count, forecast: a.forecast + b.forecast, estimated: a.estimated + b.estimated, all: a.all + b.all,
}), emptySum());

/** 確度をかけた額（円に丸める）。 */
export const weighted = (d: Pick<StoredDeal, 'amount' | 'probability'>): number => Math.round((d.amount ?? 0) * d.probability / 100);

/**
 * 動いている商談が、見込みのどこに入るか。
 *
 * @returns 見込みに入れるなら月（`YYYY-MM`）。入れないなら理由（額が無い・時期が無い・時期を過ぎた）
 */
export function forecastPlace(d: Pick<StoredDeal, 'amount' | 'expectedOn'>, today: string): { month: string } | { left: 'noAmount' | 'noDate' | 'past' } {
  if (!d.expectedOn) return { left: 'noDate' };
  if (d.expectedOn < today) return { left: 'past' };
  if (d.amount === null) return { left: 'noAmount' };
  return { month: d.expectedOn.slice(0, 7) };
}

/**
 * 売上の見込みを計算する（第60.18.3節）。
 *
 * @param today 今日（日本時間の `YYYY-MM-DD`）
 * @param fiscalStartMonth 年度の始まりの月（1〜12）。分からなければ `null` で、今月から 3 か月だけを出す
 */
export function forecastOf(deals: readonly StoredDeal[], today: string, fiscalStartMonth: number | null): CrmForecast {
  const now = today.slice(0, 7);
  const near = Array.from({ length: NEAR_MONTHS }, (_, i) => bkShiftMonth(now, i));
  const fiscal = fiscalStartMonth ? bkFiscalYear(now, fiscalStartMonth) : null;
  const from = fiscal && fiscal.from < now ? fiscal.from : now;
  const to = fiscal && fiscal.to > near.at(-1)! ? fiscal.to : near.at(-1)!;
  const rows = new Map<string, CrmForecastMonth>();
  for (let m = from; m <= to; m = bkShiftMonth(m, 1)) rows.set(m, { month: m, ...emptySum() });
  const left = { noAmount: 0, noDate: 0, past: 0, later: 0 };
  let wonNoAmount = 0;
  for (const d of deals) {
    if (d.outcome === 'won') {
      const r = d.closedAt ? rows.get(crmMonth(d.closedAt)) : undefined;
      if (!r) continue;
      r.wonCount += 1;
      if (d.amount === null) wonNoAmount += 1; else r.won += d.amount;
    } else if (d.outcome === null) {
      const p = forecastPlace(d, today);
      if ('left' in p) { left[p.left] += 1; continue; }
      const r = rows.get(p.month);
      if (!r) { left.later += 1; continue; }
      const w = weighted(d);
      r.count += 1;
      r.forecast += w;
      if (d.amountEstimated) r.estimated += w;
      r.all += d.amount!;
    }
  }
  const months = [...rows.values()];
  return {
    asOf: today, months, quarter: total(months.filter((m) => near.includes(m.month))),
    year: fiscal ? { ...fiscal, ...total(months.filter((m) => m.month >= fiscal.from && m.month <= fiscal.to)) } : null,
    left, wonNoAmount,
  };
}

/** 見込みに入れていない商談の言葉（「額の分からない商談 2 件」）。無ければ空。 */
export function leftText(f: Pick<CrmForecast, 'left' | 'wonNoAmount'>): string[] {
  return ([
    [f.left.noDate, '時期の分からない商談'], [f.left.noAmount, '額の分からない商談'], [f.left.past, 'まとまる時期を過ぎた商談'],
    [f.left.later, 'もっと先の商談'], [f.wonNoAmount, 'まとまったが額の分からない商談'],
  ] as const).filter(([n]) => n > 0).map(([n, label]) => `${label} ${n} 件`);
}

/** 段階ごとの確度と、その根拠の一言。 */
export type CrmOdds = ReadonlyMap<string, { probability: number; basis: string }>;

/** 段階の目安から付けた確度の根拠。 */
export const guideBasis = (stageName: string): string => `段階「${stageName}」の目安`;

/** 確度の根拠が、プログラムの付けたもの（目安か実績）か。人と会話から付けた確度は変えないために見分ける。 */
export const byProgram = (basis: string): boolean => /^段階「[^」]{1,60}」の目安$/.test(basis) || /^段階「[^」]{1,60}」まで進んだ、これまで \d{1,9} 件のうち \d{1,9} 件がまとまった$/.test(basis);

/**
 * 段階ごとの確度。閉じた商談が {@link CRM_ACTUAL_MIN_CLOSED} 件を超えたら、その段階まで進んだ商談のうちまとまった割合にする（Q-701）。
 *
 * - 数えるのは、段階の動きの記録がある、閉じた商談だけ。どの段階を通ったか分からないもの（いきなり受注を入れたものなど）は数えない
 * - 途中の段階を飛ばしたものは、より先の段階まで進んだものとして、手前の段階にも数える
 * - その段階まで進んだ商談が少ないときは、段階の目安のまま
 * - ほかの CRM から取り込んだ商談は数えない（どの段階を通ったか分からないため。第60.19.2節）
 */
export function oddsOf(set: Pick<CrmStageSet, 'stages'>, deals: readonly (Pick<StoredDeal, 'id' | 'outcome'> & { importId?: string | null })[], steps: readonly CrmDealStep[]): CrmOdds {
  const body = set.stages.filter((s) => s.role !== 'won' && s.role !== 'lost');
  const place = new Map(body.map((s, i) => [s.key, i]));
  const furthest = new Map<string, number>();
  for (const s of steps) {
    for (const key of [s.from, s.to]) {
      const i = key === null ? undefined : place.get(key);
      if (i !== undefined && i > (furthest.get(s.dealId) ?? -1)) furthest.set(s.dealId, i);
    }
  }
  const closed = deals.flatMap((d) => { const at = furthest.get(d.id); return d.outcome && !d.importId && at !== undefined ? [{ at, won: d.outcome === 'won' }] : []; });
  const enough = closed.length > CRM_ACTUAL_MIN_CLOSED;
  return new Map(body.map((s, i) => {
    const reached = enough ? closed.filter((d) => d.at >= i) : [];
    if (reached.length < STAGE_MIN) return [s.key, { probability: s.probability, basis: guideBasis(s.name) }];
    const won = reached.filter((d) => d.won).length;
    return [s.key, { probability: pct(won, reached.length), basis: `段階「${s.name}」まで進んだ、これまで ${reached.length} 件のうち ${won} 件がまとまった` }];
  }));
}

/** 動いている商談が止まっているか（最後の動きから、その段階のいつもの日数を過ぎた）。 */
export function isStalled(d: Pick<StoredDeal, 'outcome' | 'stage' | 'lastActivityAt'>, set: Pick<CrmStageSet, 'stages'>, now: Date, lastEventAt?: string): boolean {
  const stage = d.outcome === null ? set.stages.find((s) => s.key === d.stage) : undefined;
  if (!stage || stage.typicalDays <= 0) return false;
  const last = lastEventAt && lastEventAt > d.lastActivityAt ? lastEventAt : d.lastActivityAt;
  return Math.floor((now.getTime() - Date.parse(last)) / DAY) > stage.typicalDays;
}

/**
 * ある期間の、営業の振り返りの数字（第60.18.4節）。
 *
 * @param from 初めの月と `to` 終わりの月（`YYYY-MM`。両方を含む）
 * @param sourceOf 商談の出どころ（問い合わせ・名刺・紹介など）
 */
export function reviewFigures(o: {
  from: string; to: string; deals: readonly StoredDeal[]; steps: readonly CrmDealStep[]; set: Pick<CrmStageSet, 'stages'>; sourceOf: (d: StoredDeal) => string;
}): CrmReviewFigures {
  const inside = (iso: string | null | undefined): boolean => { if (!iso) return false; const m = crmMonth(iso); return m >= o.from && m <= o.to; };
  const stepsOf = new Map<string, CrmDealStep[]>();
  for (const s of o.steps) stepsOf.set(s.dealId, [...(stepsOf.get(s.dealId) ?? []), s]);
  const closed = o.deals.filter((d) => d.outcome && inside(d.closedAt));
  const won = closed.filter((d) => d.outcome === 'won');
  const lost = closed.filter((d) => d.outcome === 'lost');
  const reasons = new Map<CrmReviewFigures['lost']['reasons'][number]['reason'], number>();
  for (const d of lost) reasons.set(d.lostReason ?? 'unknown', (reasons.get(d.lostReason ?? 'unknown') ?? 0) + 1);
  const sources = new Map<string, { won: number; closed: number }>();
  for (const d of closed) {
    const key = o.sourceOf(d);
    const r = sources.get(key) ?? { won: 0, closed: 0 };
    sources.set(key, { won: r.won + (d.outcome === 'won' ? 1 : 0), closed: r.closed + 1 });
  }
  // 段階にいた日数: 入った日も出た日も記録にあるものだけ（期間の中で出たもの）
  const spent = new Map<string, number[]>();
  for (const d of o.deals) {
    const list = stepsOf.get(d.id) ?? [];
    // 取り込んだ商談は、初めの段階にいつ入ったか分からない
    for (let i = d.importId ? 2 : 1; i < list.length; i++) {
      const [enter, leave] = [list[i - 1]!, list[i]!];
      if (enter.to !== leave.from || !inside(leave.at)) continue;
      spent.set(enter.to, [...(spent.get(enter.to) ?? []), Math.max(0, (Date.parse(leave.at) - Date.parse(enter.at)) / DAY)]);
    }
  }
  return {
    won: { count: won.length, amount: won.reduce((n, d) => n + (d.amount ?? 0), 0), noAmount: won.filter((d) => d.amount === null).length },
    lost: { count: lost.length, reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count) },
    // いつできた商談かは、初めの段階の記録で見る（前からある見積書を後で取り込んでも、その月の新しい商談にしない）
    created: o.deals.filter((d) => !d.importId && inside(stepsOf.get(d.id)?.find((s) => s.from === null)?.at ?? d.createdAt)).length,
    sources: [...sources].map(([source, r]) => ({ source, ...r })).sort((a, b) => b.closed - a.closed),
    stages: o.set.stages.filter((s) => s.role !== 'won' && s.role !== 'lost' && spent.has(s.key)).map((s) => {
      const days = spent.get(s.key)!;
      return { stage: s.name, days: Math.round(days.reduce((n, x) => n + x, 0) / days.length), count: days.length };
    }),
  };
}

/** 閉じた商談の数。 */
export const closedCount = (f: CrmReviewFigures): number => f.won.count + f.lost.count;

/** AI に渡し、根拠の突き合わせに使う数字（傾向を言えるほど閉じた商談が無ければ `null`）。 */
export function trendFigures(r: Pick<CrmReview, 'figures' | 'half'>): { figures: CrmReviewFigures; span: '先月' | '直近 6 か月' } | null {
  if (closedCount(r.figures) >= CRM_REVIEW_MIN_CLOSED) return { figures: r.figures, span: '先月' };
  return r.half && closedCount(r.half) >= CRM_REVIEW_MIN_CLOSED ? { figures: r.half, span: '直近 6 か月' } : null;
}

const reasonName = (r: CrmReviewFigures['lost']['reasons'][number]['reason']) => (r === 'unknown' ? '理由不明' : CRM_LOST_REASON_LABELS[r]);

/** 数字を、1 行ずつの文にする（画面・書き出し・秘書・AI への材料で同じものを使う）。 */
export function figureLines(f: CrmReviewFigures): string[] {
  const n = closedCount(f);
  return [
    `まとまった商談 ${f.won.count} 件・${yen(f.won.amount)}（税込）${f.won.noAmount ? `。ほかに額の分からないもの ${f.won.noAmount} 件` : ''}`,
    `まとまらなかった商談 ${f.lost.count} 件${f.lost.reasons.length ? `（${f.lost.reasons.map((r) => `${reasonName(r.reason)} ${r.count} 件`).join('・')}）` : ''}`,
    ...(n >= CRM_REVIEW_MIN_CLOSED ? [`まとまった割合 ${pct(f.won.count, n)}%（${n} 件のうち ${f.won.count} 件）`] : []),
    `新しい商談 ${f.created} 件`,
    ...(f.sources.length ? [`出どころごと: ${f.sources.map((s) => `${s.source} ${s.closed} 件のうち ${s.won} 件がまとまった`).join('・')}`] : []),
    ...(f.stages.length ? [`段階ごとにかかった日数の平均: ${f.stages.map((s) => `${s.stage} ${s.days} 日（${s.count} 件）`).join('・')}`] : []),
  ];
}

/** 月の初めの見込みと、実際。控えが無ければ、無いと書く。 */
export function openingLine(r: Pick<CrmReview, 'opening' | 'figures'>): string {
  return r.opening
    ? `月の初めの見込み ${yen(r.opening.forecast)}（${Number(r.opening.on.slice(8))} 日に控えたもの）に対して、まとまった額は ${yen(r.figures.won.amount)}`
    : '月の初めの見込みは、控えがありません';
}

/** 数えた日（日本時間の「12 月 1 日」）。 */
const madeDay = (iso: string): string => { const d = new Date(Date.parse(iso) + 9 * 3_600_000); return `${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日`; };

/** 配った案内 1 つを、1 行にする（第60.19.4節）。 */
export const outreachLine = (o: CrmOutreachNumbers): string => `${madeDay(o.sentAt)}の「${o.title}」（${outreachReach(o)}）: ${outreachFigures(o).join('・')}`;

/** 振り返りを Markdown にする（画面・書き出し・秘書で同じ文を出す）。 */
export function reviewMarkdown(r: CrmReview): string {
  return [
    '## 数字', '', ...[...figureLines(r.figures), openingLine(r), `止まっている商談 ${r.stalled} 件（${madeDay(r.madeAt)}の時点）`].map((x) => `- ${x}`), '',
    ...(r.half ? ['## 直近 6 か月', '', ...figureLines(r.half).map((x) => `- ${x}`), ''] : []),
    ...(r.outreach?.length ? [`## 配った案内（${madeDay(r.madeAt)}までに分かったこと）`, '', ...r.outreach.map((o) => `- ${outreachLine(o)}`), ''] : []),
    ...(r.survey ? ['## お客様の満足度', '', ...surveyLines(r.survey).map((x) => `- ${x}`), ...(r.survey.voices.length ? [`- 多かった声: ${r.survey.voices.map((v) => `「${v}」`).join('')}`] : []), ''] : []),
    ...(r.text ? [r.text, ''] : []),
    ...(r.partial ? ['見せる人を決めたお客様の商談は、入れていません。'] : []),
  ].join('\n').trim();
}

/** 振り返りの題名。 */
export const reviewTitle = (month: string): string => `${monthText(month)}の営業の振り返り`;
