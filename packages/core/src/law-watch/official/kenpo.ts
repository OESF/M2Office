/**
 * @file 協会けんぽの健康保険料率・介護保険料率・子ども・子育て支援金率を、料率のページと保険料額表の Excel から読む（仕様書 第59.12.5節、ADR-0200）。
 *
 * ページは、今年度と前年度の 2 つの列を持ち、左右の順が年によって入れ替わる。必ず見出しの年で選ぶ。
 * Excel は、都道府県ごとのシートの全額・折半額が、標準報酬月額 × 率と 1 つ残らず合うことまで確かめる。
 * 令和 7 年度と令和 8 年度の本物のページとファイルで読めることを確かめた（2026-12-24）。
 */

import { plainText } from '@m2office/shared';
import { columnTexts, reiwa, tidyRate, type Cell, type Grid } from './grid.js';

/** 都道府県の正式な名前。 */
export const PREFECTURE_NAMES = [
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県', '新潟県', '富山県',
  '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県', '鳥取県', '島根県',
  '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県',
] as const;
const short = (n: string) => (n === '北海道' ? n : n.slice(0, -1));

/** 健康保険料率の中身。 */
export interface HealthValue { effectiveFrom: string; prefectures: Record<string, number> }
/** 全国一律の率 1 つの中身。 */
export interface RateValue { effectiveFrom: string; rate: number }
/** 協会けんぽから読んだ 3 つの表。読めなかった表は `null`。 */
export interface KenpoValue { health: HealthValue; care: RateValue | null; child: RateValue | null }

const month = (year: string, m: string) => `${reiwa(year)}-${m.padStart(2, '0')}`;

/** 料率のページを読む。`previous` は、同じページにある前の年度の列（本体の表との突き合わせに使う）。 */
export function kenpoFromPage(text: string): KenpoValue & { previous: { year: number; prefectures: Record<string, number> } } {
  const t = plainText(text);
  const head = /令和(\d{1,2})年度の協会けんぽの(?:健康)?保険料率は(\d{1,2})月分/.exec(t);
  const at = t.indexOf('都道府県単位保険料率');
  if (!head || at < 0) throw new Error('協会けんぽのページの見出しを読めませんでした');
  const table = t.slice(at);
  const first = table.indexOf('北海道');
  const years = [...table.slice(0, Math.max(0, first)).matchAll(/令和(\d{1,2})年度/g)].map((m) => reiwa(m[1]!));
  const year = reiwa(head[1]!);
  if (years.length !== 2 || !years.includes(year) || !years.includes(year - 1)) throw new Error('料率の表の、今年度と前年度の列を見分けられませんでした');
  const columns: Record<string, number>[] = [{}, {}];
  for (const p of PREFECTURE_NAMES) {
    const m = new RegExp(`${p}(\\d{1,2}\\.\\d{1,3})%[^%\\d]{0,20}(\\d{1,2}\\.\\d{1,3})%`).exec(table);
    if (!m) throw new Error(`${p}の料率を読めませんでした`);
    columns[0]![p] = Number(m[1]);
    columns[1]![p] = Number(m[2]);
  }
  const now = years.indexOf(year);
  const from = month(head[1]!, head[2]!);
  const care = /介護保険料率\((\d{1,2}\.\d{1,3})%\)/.exec(t);
  const child = /令和(\d{1,2})年(\d{1,2})月分\(\d{1,2}月納付分\)からは?、[^。]{0,40}子ども・子育て支援金(?:率)?\((\d{1,2}\.\d{1,3})%\)/.exec(t);
  return {
    health: { effectiveFrom: from, prefectures: columns[now]! },
    care: care && /介護保険料率は、本年\d{1,2}月分/.test(t) ? { effectiveFrom: from, rate: Number(care[1]) } : null,
    child: child ? { effectiveFrom: month(child[1]!, child[2]!), rate: Number(child[3]) } : null,
    previous: { year: year - 1, prefectures: columns[1 - now]! },
  };
}

/** 保険料額表の Excel から読んだもの。`grades` は標準報酬月額の並び、`cells` は率 × 標準報酬月額と合うことを確かめた額の数。 */
export interface KenpoBook extends KenpoValue {
  grades: number[];
  pension: number;
  cells: number;
  /** 率が据え置きの都道府県（シートの適用の月が、題名の月より前のもの）。前の年度の率と同じはず。 */
  unchanged: string[];
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.011;

/** 1 枚のシート（1 つの都道府県）を読む。 */
function sheet(g: Grid): { from: string; since: string; careFrom: string | null; childFrom: string | null; health: number; care: number; child: number | null; pension: number; grades: number[]; cells: number } {
  const t = columnTexts(g);
  const fail = (why: string): never => { throw new Error(`${g.name}のシート: ${why}`); };
  if (!t.includes(`(${short(PREFECTURE_NAMES.find((p) => short(p) === g.name) ?? '')}支部)`)) fail('支部の名前がシートの名前と合いません');
  const title = /令和(\d{1,2})年(\d{1,2})月分\(\d{1,2}月納付分\)からの健康保険・厚生年金保険の保険料額表/.exec(t) ?? fail('題名を読めませんでした');
  const day = (re: RegExp) => { const m = re.exec(t); return m ? month(m[1]!, m[2]!) : null; };
  // 率が据え置きの都道府県は、適用の月が前の年度のままになっている
  const from = month(title[1]!, title[2]!);
  const since = day(/健康保険料率:令和(\d{1,2})年(\d{1,2})月分~適用/) ?? fail('適用の月を読めませんでした');
  if (since > from) fail('適用の月が題名の月より後です');
  const at = g.rows.findIndex((r) => r.filter((c) => typeof c === 'number' && c > 0 && c < 1).length >= 3);
  const cols = (g.rows[at] ?? []).flatMap((c, i) => (typeof c === 'number' && c > 0 && c < 1 ? [{ i, rate: c }] : []));
  if (cols.length !== 3 && cols.length !== 4) fail('率の行を読めませんでした');
  // 列の意味は、率の上にある見出しの文字で確かめる（年によって列が増えるため）
  const above = (i: number) => plainText(g.rows.slice(0, at).map((r) => [r[i], r[i - 1]].filter((c) => typeof c === 'string').join('')).join(''));
  const headOf = (i: number) => plainText(g.rows.slice(Math.max(0, at - 4), at).map((r) => { for (let k = i; k >= 0; k -= 1) if (typeof r[k] === 'string' && r[k] !== '') return r[k]; return ''; }).join('|'));
  const [plain, withCare] = [cols[0]!, cols[1]!];
  const childCol = cols.length === 4 ? cols[2]! : null;
  const pension = cols.at(-1)!;
  if (!above(plain.i).includes('該当しない場合') || !above(withCare.i).includes('に該当する場合') || !headOf(pension.i).includes('厚生年金保険料') || (childCol && !headOf(childCol.i).includes('子育て支援金'))) fail('列の見出しが変わっています');
  const grades: number[] = [];
  let cells = 0;
  for (const r of g.rows.slice(at + 1)) {
    const amount = r[1];
    if (typeof amount !== 'number' || typeof r[plain.i] !== 'number') continue;
    grades.push(amount);
    for (const c of cols) {
      const [full, half]: (Cell | undefined)[] = [r[c.i], r[c.i + 1]];
      if (typeof full !== 'number' && typeof half !== 'number' && c === pension) continue; // 厚生年金の等級の外
      if (typeof full !== 'number' || typeof half !== 'number' || !near(full, amount * c.rate) || !near(half, (amount * c.rate) / 2)) fail(`標準報酬月額 ${amount.toLocaleString('ja-JP')} 円の額が、率と合いません`);
      cells += 2;
    }
  }
  if (grades.length < 30) fail('保険料額の行を読めませんでした');
  const pct = (n: number) => tidyRate(n * 100);
  return {
    from, since, careFrom: day(/介護保険料率:令和(\d{1,2})年(\d{1,2})月分~適用/), childFrom: day(/子ども・子育て支援金率:令和(\d{1,2})年(\d{1,2})月分\(\d{1,2}月納付分\)~適用/),
    health: pct(plain.rate), care: pct(withCare.rate - plain.rate), child: childCol ? pct(childCol.rate) : null, pension: pct(pension.rate), grades, cells,
  };
}

/** 保険料額表の Excel を読む。47 枚のシートの、全国一律の率と標準報酬月額が同じことまで確かめる。 */
export function kenpoFromGrids(grids: Grid[]): KenpoBook {
  const read = PREFECTURE_NAMES.map((p) => {
    const g = grids.find((x) => plainText(x.name) === short(p));
    if (!g) throw new Error(`${p}のシートがありません`);
    return { p, ...sheet({ ...g, name: short(p) }) };
  });
  const a = read[0]!;
  for (const r of read) {
    if (r.from !== a.from || r.care !== a.care || r.child !== a.child || r.pension !== a.pension || r.careFrom !== a.careFrom || r.childFrom !== a.childFrom || r.grades.join() !== a.grades.join()) throw new Error(`${r.p}のシートだけ、全国一律の率か標準報酬月額が違います`);
  }
  return {
    health: { effectiveFrom: a.from, prefectures: Object.fromEntries(read.map((r) => [r.p, r.health])) },
    care: a.careFrom ? { effectiveFrom: a.careFrom, rate: a.care } : null,
    child: a.childFrom && a.child !== null ? { effectiveFrom: a.childFrom, rate: a.child } : null,
    grades: a.grades, pension: a.pension, cells: read.reduce((n, r) => n + r.cells, 0), unchanged: read.filter((r) => r.since < r.from).map((r) => r.p),
  };
}
