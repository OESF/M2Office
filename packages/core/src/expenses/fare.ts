/**
 * @file 交通費の運賃を調べる（仕様書 第57.6節）。調べる先は入れ替えられる。
 *
 * 順番は、会社が契約した運賃のサービス（{@link FareProvider}）→ 会社の覚え（前に確定した同じ区間）→ AI の調べ（目安）。
 * どれでも分からなければ `null` を返し、本人が入れる。**額を推測で埋めない。**
 *
 * Google の Routes API は日本の公共交通に対応していない（公式の Q&A。第57.6.2節）ため、調べる先には使わず、
 * 人が確かめるためのリンク（`expenseMapUrl`）だけに使う。運賃のサービスとも API ではつながず、駅すぱあとの画面を開くリンク
 * （`EKISPERT_WEB_URL`）で、人が見て入れる（Q-540）。
 *
 * ## 運賃のサービスを足すとき（保存を認める契約を会社が持ったときだけ）
 *
 * 1. {@link FareProvider} を実装する（本物の鍵で答えを確かめてから足す）。返した額は、その経費 1 件だけに残し、会社の覚えにも推論にも使わない
 * 2. 会社の鍵を置く種類を `CredentialKind` に足し、`providerFor` で会社の鍵から作って返す
 */

import { expenseMapUrl, type ExpenseFareResult } from '@m2office/shared';
import type { ResearchProvider } from '../research/provider.js';

/** 調べる区間。 */
export interface FareQuery {
  from: string;
  to: string;
  via?: string;
  /** 乗る日（YYYY-MM-DD） */
  date?: string;
}

/** 運賃のサービスの答え。サービスが持たない値は `null`。 */
export interface FareAnswer {
  /** IC の運賃（片道・円） */
  ic: number | null;
  /** 切符の運賃（片道・円） */
  ticket: number | null;
  /** 経路の言葉（「新宿 → 横浜（湘南新宿ライン）」） */
  route: string;
  /** 定期の区間を除いた額か */
  commuterDeducted: boolean;
}

/** 運賃のサービスの口。どのサービスも同じ形で答える（第57.6.3節）。 */
export interface FareProvider {
  /** サービスの名前（「駅すぱあと」など。出どころとして記録に残す） */
  readonly name: string;
  /** 名前から駅や停留所の候補を探す。 */
  stations(query: string): Promise<string[]>;
  /** 区間の運賃を調べる。見つからなければ `null`。 */
  fare(q: FareQuery): Promise<FareAnswer | null>;
}

/** 見本の運賃のサービス（決まった答え。テストで、入れ替えの動きを確かめる）。 */
export class MockFareProvider implements FareProvider {
  readonly name = '見本の運賃';
  constructor(private readonly table: Record<string, number> = { '新宿|横浜': 580 }) {}
  async stations(query: string): Promise<string[]> {
    return [...new Set(Object.keys(this.table).flatMap((k) => k.split('|')))].filter((s) => s.includes(query));
  }
  async fare(q: FareQuery): Promise<FareAnswer | null> {
    const key = routeKeyOf(q.from, q.to);
    const hit = Object.entries(this.table).find(([k]) => { const [a, b] = k.split('|'); return routeKeyOf(a!, b!) === key; });
    return hit ? { ic: hit[1], ticket: null, route: `${q.from} → ${q.to}`, commuterDeducted: false } : null;
  }
}

/** 駅や停留所の名前を、比べるための形にそろえる（「新宿駅」と「新宿」は同じ）。 */
export const placeKey = (s: string) => s.normalize('NFKC').replace(/[\s　]+/g, '').replace(/(駅|停留所|バス停)$/, '').toLowerCase();

/** 同じ区間を探す鍵。向きは問わない（「新宿駅 → 横浜」と「横浜 → 新宿」は同じ）。どちらかが空なら `null`。 */
export function routeKeyOf(from: string, to: string, mode: 'transit' | 'car' = 'transit'): string | null {
  const [a, b] = [placeKey(from), placeKey(to)].sort();
  return a && b ? `${mode}:${a}|${b}` : null;
}

/** AI の調べの文から、片道の運賃を読む。決まった形（「運賃: 580 円」）が無ければ `null`。 */
export function parseFareText(answer: string): number | null {
  const hits = [...answer.normalize('NFKC').matchAll(/運賃\s*:\s*([\d,]+)\s*円/g)];
  const n = Number(hits.at(-1)?.[1]?.replace(/,/g, ''));
  return Number.isInteger(n) && n > 0 && n <= 200_000 ? n : null;
}

/** 運賃を調べるのに要る部品。 */
export interface FareDeps {
  /** 会社が契約した運賃のサービス。無ければ `null` */
  provider: FareProvider | null;
  /** 会社の覚え（前に確定した同じ区間の片道の運賃） */
  history: (routeKey: string) => Promise<{ oneWay: number; date: string } | null>;
  /** AI の調べ。使えなければ `null` */
  research: ResearchProvider | null;
}

/**
 * 区間の運賃（片道）を、決まった順番で調べる。
 *
 * @param opts.fresh 会社の覚えを使わずに調べ直す
 */
export async function lookupFare(deps: FareDeps, q: FareQuery, opts: { fresh?: boolean } = {}): Promise<ExpenseFareResult> {
  const mapUrl = expenseMapUrl({ from: q.from, to: q.to, mode: 'transit' });
  let message = '';
  if (deps.provider) {
    try {
      const a = await deps.provider.fare(q);
      const oneWay = a?.ic ?? a?.ticket ?? null;
      if (a && oneWay !== null) {
        return { oneWay, distanceKm: null, source: 'provider', mapUrl, message: '', note: [deps.provider.name, a.route, a.ic !== null ? 'IC' : '切符', a.commuterDeducted ? '定期の区間を除く' : ''].filter(Boolean).join('・').slice(0, 400) };
      }
    } catch {
      message = `${deps.provider.name}につながりませんでした。`;
    }
  }
  const key = routeKeyOf(q.from, q.to);
  const past = key && !opts.fresh ? await deps.history(key) : null;
  if (past) return { oneWay: past.oneWay, distanceKm: null, source: 'history', note: `${past.date} の経費と同じ`, mapUrl, message };
  if (deps.research) {
    try {
      const r = await deps.research.research(`日本の電車・バスで「${q.from}」から「${q.to}」${q.via ? `（「${q.via}」経由）` : ''}まで、大人 1 人・片道の運賃（IC カードの運賃。無ければ切符の運賃）はいくらか`, {
        focus: 'いちばん一般的な経路の運賃。最後の行に「運賃: 580 円」の形で数字だけを書く。確かな出典が見つからなければ「運賃: 不明」と書く',
      });
      const oneWay = r.source === 'mock' ? null : parseFareText(r.text);
      if (oneWay !== null) {
        const src = r.sources[0];
        return { oneWay, distanceKm: null, source: 'ai', note: src ? `${src.title} ${src.url}`.slice(0, 400) : '出典なし', mapUrl, message };
      }
    } catch {
      message += 'AI で調べられませんでした。';
    }
  }
  return { oneWay: null, distanceKm: null, source: 'manual', note: '', mapUrl, message: `${message}運賃が分かりませんでした。Google マップか駅すぱあとで確かめて入れてください` };
}
