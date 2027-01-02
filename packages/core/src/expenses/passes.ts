/**
 * @file 定期の区間との重なりの点検（仕様書 第57.6.4節）。
 *
 * 間の駅は推論が並べ、本人が直せる。重なりは決まったプログラムが、駅の名前だけで確かめる。額は引かない。
 */

import { EXPENSE_LIMITS, type ExpenseCheckNote, type ExpensePass, type ExpenseRoute } from '@m2office/shared';
import type { LlmProvider } from '../llm/provider.js';
import { placeKey } from './fare.js';
import { completeJson } from './json.js';

const split = (s: string) => s.split(/[、,・\/→\s]+/).filter(Boolean);

/**
 * 定期の起点から終点までの間の駅を推論に並べてもらう。分からなければ空（起点・経由・終点だけで比べる）。
 *
 * 推論は、その駅から行けるほかの路線の駅まで並べることがある。路線ごとに並べさせ、起点から終点まで 1 本につながっている答えだけを使う。
 * 駅が抜けると重なりを知らせられず、定期の登録は 1 人 3 つまでで費用も小さいので、考える量は下げない（第20.2.8.3節）。
 */
export async function passStations(llm: LlmProvider, p: Pick<ExpensePass, 'from' | 'to' | 'via'>): Promise<string[]> {
  const clean = (s: string) => s.replace(/[「」]/g, '');
  const o = await completeJson(llm, [
    `日本の鉄道・バスの通勤定期で、「${clean(p.from)}」から${p.via ? `「${clean(p.via)}」を通って` : ''}「${clean(p.to)}」まで行くときに乗る路線を決め、路線ごとに、乗る駅から降りる駅までに通る駅だけを順に並べてください。`,
    '通らない駅（乗る駅より手前・降りる駅より先・ほかの路線の駅）は入れないでください。乗り換えの駅は、前の路線の最後と次の路線の最初の両方に入れてください。',
    '次の形の JSON だけを返してください: {"legs": [{"line": "路線の名前", "stations": ["乗る駅", "間の駅", …, "降りる駅"]}]}。確かでなければ {"legs": []} としてください。駅の名前に「駅」は付けないでください。',
  ].join('\n'), 'advanced') as { legs?: unknown };
  const legs = (Array.isArray(o.legs) ? o.legs : []).map((l: unknown) => ((l as { stations?: unknown } | null)?.stations)).map((l) => (Array.isArray(l) ? l.filter((s): s is string => typeof s === 'string').map((s) => s.trim().slice(0, EXPENSE_LIMITS.placeChars)).filter(Boolean) : []));
  const same = (a: string | undefined, b: string | undefined) => !!a && !!b && placeKey(a) === placeKey(b);
  const list = legs.flatMap((l, n) => (n > 0 ? l.slice(1) : l));
  const joined = legs.every((l, n) => l.length >= 2 && (n === 0 || same(l[0], legs[n - 1]!.at(-1))));
  const keys = list.map(placeKey);
  const ok = joined && same(list[0], p.from) && same(list.at(-1), p.to) && split(p.via).every((v) => keys.includes(placeKey(v))) && new Set(keys).size === keys.length;
  return ok && list.length <= EXPENSE_LIMITS.passStations ? list : [];
}

/** 経費の区間が定期と重なる所を言葉にする。起点・経由・終点のうち 2 つ以上が定期の駅に当たれば重なりとする。 */
export function checkPasses(route: ExpenseRoute | null, date: string | null, passes: ExpensePass[]): ExpenseCheckNote[] {
  if (!route || route.mode !== 'transit') return [];
  const points = [route.from, ...split(route.via), route.to].filter(Boolean);
  return passes.filter((p) => !p.until || !date || date <= p.until).flatMap((p) => {
    const inside = new Set([p.from, ...split(p.via), p.to, ...p.stations].map(placeKey));
    const hits = points.filter((s, n) => inside.has(placeKey(s)) && points.findIndex((x) => placeKey(x) === placeKey(s)) === n);
    return hits.length < 2 ? [] : [{ kind: 'pass' as const, text: `定期の区間（${p.from}〜${p.to}）と重なっています: ${hits[0]}〜${hits.at(-1)}`, quote: '', source: '' }];
  });
}
