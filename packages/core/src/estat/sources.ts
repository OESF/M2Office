/**
 * @file 討論の材料に使う国の統計の一覧（仕様書 第43.20.9節。Q-726）。AI はこの中から選ぶ。
 *
 * 表の番号は、統計の改定や基準の年が変わるたびに変わるので、統計の番号と題の形から、いちばん新しい表をプログラムが探す（{@link EstatSource.title}）。
 * 要る統計が分かったら、ここに 1 つ足す。足したら、問題集（`docs/evals/decision-stats/cases.json`）にも足す。
 *
 * 統計ごとの `lines` が、引いた値を材料の文にする。計算はここだけで行い、AI にはさせない。
 */

import type { EstatClass } from './api.js';

/** 引いた値を、名前と組にして引く口。 */
export interface StatView {
  /** 選ばれた品目・業種・職種 */
  items: EstatClass[];
  /** 選ばれた地域（狭い順。地域の無い統計では空） */
  areas: EstatClass[];
  /** 引いた時期（新しい順） */
  times: EstatClass[];
  /** 値。`tab` は項目の名前。同じ名前の項目が 2 組ある表では、値のあるほう */
  get(tab: string, item: EstatClass, time: EstatClass, area?: EstatClass): { value: number; unit: string } | null;
}

/** 材料の文。 */
export interface StatText {
  lines: string[];
  /** 使った時期（「2026年11月」）。古さの見分けと、出典に使う */
  asOf: string;
}

/** 使う統計の 1 つ。 */
export interface EstatSource {
  id: 'prices' | 'household' | 'services' | 'sole' | 'wages' | 'offices';
  /** AI と画面に見せる名前 */
  label: string;
  /** 統計の番号（8 桁） */
  code: string;
  /** 使う表の題の形と、統計の中の分け方の形 */
  title: RegExp;
  name?: RegExp;
  /** 表の一覧を読めなかったときに使う表（2026-12-31 に確かめたもの） */
  known: string;
  /** AI に見せる、分かることと分からないこと */
  use: string;
  /** 選ばせるものの軸と、呼び方 */
  axis: string;
  word: '品目' | '業種' | '職種';
  itemsMax: number;
  /** 選ばせてよいもの */
  item?: (c: EstatClass) => boolean;
  /** 引く項目の名前（`tab`） */
  tabs: string[];
  /** ほかの軸で、決まって引くもの（会社の規模・性別など） */
  fixed?: Record<string, string>;
  /** 市や県の値を使わず、全国だけにするか（調べた数が少なく、市ごとの値が大きく揺れる統計） */
  nation?: boolean;
  /** 引く時期（新しい順に並んだ一覧から選ぶ） */
  times: (all: EstatClass[]) => EstatClass[];
  /** 数字の読み方の断り。材料に必ず添える */
  note: string;
  lines: (v: StatView) => StatText | null;
}

/** 分類の名前から、頭の番号と、表の中だけの断りを外す（「1001 うるち米Ａ」「Ｇ情報通信業」「75宿泊業（※…を除く）」）。 */
export const plainName = (c: Pick<EstatClass, 'name'>): string =>
  c.name.replace(/（※[^（）]*）/g, '').replace(/^(?:[Ａ-Ｚ]|\d+(?:\.\d+)*[a-z]?|\d\*)\s*(?=[^\d\s歳年月人,～〜])/, '').replace(/^うち/, '').trim() || c.name;

const n = (v: number, digits = 1): string => v.toLocaleString('ja-JP', { maximumFractionDigits: digits });
const signed = (v: number): string => `${v > 0 ? '+' : ''}${n(v)}%`;
const share = (a: number, b: number): string => `${n((a / b) * 100)}%`;
/** 千円・百万円・十人を、読み違えにくい単位にする（値は変えない）。 */
function amount(x: { value: number; unit: string }): string {
  if (x.unit === '千円') return `${n(x.value / 10, 2)}万円`;
  if (x.unit === '百万円') return `${n(x.value / 100, 0)}億円`;
  if (x.unit === '十人') return `${n(x.value * 10)}人`;
  return `${n(x.value, 2)}${x.unit === '一万分比' ? '' : x.unit}`;
}

const isYear = (c: EstatClass): boolean => /^\d{4}年$/.test(c.name);
const isMonth = (c: EstatClass): boolean => /^\d{4}年\d{1,2}月$/.test(c.name);
const years = (count: number) => (all: EstatClass[]): EstatClass[] => all.filter(isYear).slice(0, count);
/** `t` の `back` か月前の名前。 */
function monthBefore(t: EstatClass, back: number): string {
  const [, y, m] = /^(\d{4})年(\d{1,2})月$/.exec(t.name)!;
  const at = Number(y) * 12 + Number(m) - 1 - back;
  return `${Math.floor(at / 12)}年${(at % 12) + 1}月`;
}
const place = (a: EstatClass | undefined): string => (a ? plainName(a) : '全国');

/** 使う統計。 */
export const ESTAT_SOURCES: EstatSource[] = [
  {
    id: 'prices', label: '消費者物価指数', code: '00200573', title: /^消費者物価指数（\d{4}年基準）$/, known: '0004052037',
    use: '家庭が買う約 700 の品物とサービスの値段の動き（月ごと）。野菜・果物・肉・魚・パン・菓子・酒とその材料、外食、理美容、電気・ガス・ガソリン、家賃、習い事、衣類、日用品、宿泊など。会社どうしの仕入れ値や、金額そのものは分からない',
    axis: 'cat01', word: '品目', itemsMax: 6, tabs: ['指数', '前年同月比'],
    // いちばん新しい月は、全国の値がまだ無いことがあるので、3 か月分と、それぞれの 1〜3 年前を引く
    times: (all) => {
      const months = all.filter(isMonth);
      const want = new Set(months.slice(0, 3).flatMap((t) => [0, 12, 24, 36].map((b) => monthBefore(t, b))));
      return months.filter((t) => want.has(t.name));
    },
    note: '家庭が店で買う値段の動きで、仕入れ値そのものではない',
    lines: (v) => {
      const latest = v.times.find((t) => v.items.some((i) => v.areas.some((a) => v.get('指数', i, t, a))));
      if (!latest) return null;
      const past = [12, 24, 36].map((b) => v.times.find((t) => t.name === monthBefore(latest, b))).filter((t): t is EstatClass => !!t);
      const lines = v.items.flatMap((i) => v.areas.flatMap((a) => {
        const now = v.get('指数', i, latest, a);
        if (!now) return [];
        const yoy = v.get('前年同月比', i, latest, a);
        const old = past.flatMap((t) => { const x = v.get('指数', i, t, a); return x ? [`${t.name} ${n(x.value)}`] : []; });
        return [`- ${plainName(i)}（${place(a)}）: 指数 ${n(now.value)}${yoy ? `、前の年の同じ月より ${signed(yoy.value)}` : ''}${old.length ? `。同じ月の指数は ${old.join('、')}` : ''}`];
      }));
      return { lines: [`${latest.name}の値（基準の年を 100 とする指数）`, ...lines], asOf: latest.name };
    },
  },
  {
    id: 'household', label: '家計調査', code: '00200561', title: /^品目分類 品目分類（\d{4}年改定）（総数：金額）$/, name: /二人以上の世帯/, known: '0004023601',
    use: '1 世帯が何にいくら使ったか（月ごと）。野菜・果物・肉・魚・パン・菓子・酒、外食、理美容、歯科などの診療代、塾、医薬品、旅行など。1 人暮らしの世帯と、会社の支出は入らない',
    axis: 'cat01', word: '品目', itemsMax: 5, tabs: ['金額'], fixed: { cat02: '^二人以上の世帯（2000年' }, nation: true,
    item: (c) => c.unit === '円' && /^(?:0011|0[1-9]|10)/.test(c.code),
    times: (all) => all.filter(isMonth).slice(0, 26),
    note: '2 人以上の世帯の平均。買わなかった世帯も入れた平均で、1 人暮らしは入らない。細かい品目は年によって揺れるので、1〜2 割の増減だけで流れを決めない',
    lines: (v) => {
      // 季節で大きく動くので、12 か月の合計で比べる。1 つでも値が無ければ、合計を作らない
      const latest = v.times.find((t) => v.items.some((i) => v.areas.some((a) => v.get('金額', i, t, a))));
      if (!latest) return null;
      const sum = (i: EstatClass, a: EstatClass, from: number): number | null => {
        let total = 0;
        for (let b = from; b < from + 12; b += 1) {
          const t = v.times.find((x) => x.name === monthBefore(latest, b));
          const x = t ? v.get('金額', i, t, a) : null;
          if (!x) return null;
          total += x.value;
        }
        return total;
      };
      const lines = v.items.flatMap((i) => v.areas.flatMap((a) => {
        const now = sum(i, a, 0);
        const before = sum(i, a, 12);
        const one = v.get('金額', i, latest, a);
        if (now === null) return one ? [`- ${plainName(i)}（${place(a)}）: ${latest.name}の 1 か月で ${n(one.value, 0)}円（12 か月分の値がそろわない）`] : [];
        return [`- ${plainName(i)}（${place(a)}）: 12 か月で ${n(now, 0)}円${before ? `。その前の 12 か月は ${n(before, 0)}円（${signed(((now - before) / before) * 100)}）` : ''}`];
      }));
      return { lines: [`${monthBefore(latest, 11)}〜${latest.name}の、1 世帯あたりの支出（12 か月の合計と増減は M2Office が計算）`, ...lines], asOf: latest.name };
    },
  },
  {
    id: 'services', label: 'サービス産業動態統計調査', code: '00200546', title: /時系列.*事業活動の産業（中分類）別売上（収入）金額（年次）/, known: '0004024069',
    use: 'サービス業の業種ごとの、国全体の売上の動き（年ごとの、1 か月あたりの平均）。飲食店・宿泊・理美容・学習塾・医療・介護・情報サービス・運送・不動産・自動車整備など。1 店あたりの数字と、小売業・製造業・建設業は無い',
    axis: 'cat01', word: '業種', itemsMax: 3, tabs: ['売上（収入）金額'], times: years(4),
    note: '国全体の、1 か月あたりの平均（1 年の合計ではない）。店の数が増えて伸びることもあり、1 店あたりの伸びではない',
    lines: (v) => {
      const latest = v.times.find((t) => v.items.some((i) => v.get('売上（収入）金額', i, t)));
      if (!latest) return null;
      const lines = v.items.flatMap((i) => {
        const row = v.times.flatMap((t) => { const x = v.get('売上（収入）金額', i, t); return x ? [{ t, x }] : []; });
        const [now, prev] = row;
        if (!now || now.t !== latest) return [];
        return [`- ${plainName(i)}: ${row.map((r) => `${r.t.name} ${amount(r.x)}`).join('、')}${prev ? `（前の年より ${signed(((now.x.value - prev.x.value) / prev.x.value) * 100)}）` : ''}`];
      });
      return { lines: ['国全体の売上の、1 か月あたりの平均（増減は M2Office が計算）', ...lines], asOf: latest.name };
    },
  },
  {
    id: 'sole', label: '個人企業経済調査', code: '00200541', title: /^産業中分類別営業状況\s*－全国$/, name: /2019年/, known: '0003421693',
    use: '個人で営む店や事業所の、1 つあたりの売上・仕入れ・給料・営業利益・働く人の数（年ごと）。飲食料品の小売・衣料品などの小売・卸売・飲食サービス・宿泊・生活関連サービス（理美容など）・製造・建設・教育（学習塾など）・自動車整備など、大きめのくくりだけ。会社（法人）と、病院・歯科は入らない',
    axis: 'cat01', word: '業種', itemsMax: 3, times: years(2),
    tabs: ['売上高（１企業当たり）', '売上原価（１企業当たり）', '給料賃金（１企業当たり）', '営業利益（１企業当たり）', '従業者数（１企業当たり）', '従業者１人当たりの売上高（１企業当たり）'],
    note: '個人で営む事業の平均で、会社（法人）は入らない。営業利益は、事業主の取り分を引く前',
    lines: (v) => {
      const SALES = '売上高（１企業当たり）';
      const latest = v.times.find((t) => v.items.some((i) => v.get(SALES, i, t)));
      if (!latest) return null;
      const lines = v.items.flatMap((i) => {
        const at = (tab: string) => v.get(tab, i, latest);
        const sales = at(SALES);
        if (!sales) return [];
        const part = (tab: string, label: string) => { const x = at(tab); return x ? [`${label} ${amount(x)}（売上の ${share(x.value, sales.value)}）`] : []; };
        const people = at('従業者数（１企業当たり）');
        const each = at('従業者１人当たりの売上高（１企業当たり）');
        return [`- ${plainName(i)}: 売上 ${amount(sales)}、${[...part('売上原価（１企業当たり）', '売上原価'), ...part('給料賃金（１企業当たり）', '給料'), ...part('営業利益（１企業当たり）', '営業利益'),
          ...(people ? [`働く人 ${n(people.value)}人`] : []), ...(each ? [`1 人あたりの売上 ${amount(each)}`] : [])].join('、')}`];
      });
      return { lines: [`${latest.name}の、1 事業あたりの平均（売上に占める割合は M2Office が計算）`, ...lines], asOf: latest.name };
    },
  },
  {
    id: 'wages', label: '賃金構造基本統計調査', code: '00450091', title: /^一般_職種（小分類）DB$/, known: '0003426315',
    use: '職種ごとの、フルタイムで働く人の月の給料・年間の賞与・働く時間・年齢（全国）。事務員・販売店員・調理・美容師・歯科衛生士・看護師・介護職員・講師・ソフトウェアの技術者・大工・運転手など。パートの時給と、都道府県ごとの額は無い',
    axis: 'cat03', word: '職種', itemsMax: 3, fixed: { cat01: '^10～99人$', cat02: '^男女計$' }, times: years(2),
    tabs: ['所定内給与額', '年間賞与その他特別給与額', '所定内実労働時間数', '超過実労働時間数', '年齢', '勤続年数'],
    note: '働く人が 10〜99 人の事業所の平均。フルタイムの人だけで、手取りではない。会社が負担する社会保険料は入らない',
    lines: (v) => {
      const PAY = '所定内給与額';
      const latest = v.times.find((t) => v.items.some((i) => v.get(PAY, i, t)));
      if (!latest) return null;
      const lines = v.items.flatMap((i) => {
        const at = (tab: string) => v.get(tab, i, latest);
        const pay = at(PAY);
        if (!pay) return [];
        const bonus = at('年間賞与その他特別給与額');
        const hours = at('所定内実労働時間数');
        const over = at('超過実労働時間数');
        const age = at('年齢');
        return [`- ${plainName(i)}: 月の給料（残業代を除く）${amount(pay)}${bonus ? `、年間の賞与 ${amount(bonus)}` : ''}${hours ? `、月の労働 ${n(hours.value)}時間${over ? `（ほかに残業 ${n(over.value)}時間）` : ''}` : ''}${age ? `、平均 ${n(age.value)}歳` : ''}`];
      });
      return { lines: [`${latest.name}の全国の平均`, ...lines], asOf: latest.name };
    },
  },
  {
    id: 'offices', label: '経済センサス‐活動調査', code: '00200553', title: /^産業\(小分類\)別全事業所数－全国、都道府県、市区町村$/, known: '0004005687',
    use: '市区町村ごと・業種ごとの、店や事業所の数（5 年に 1 度）。同じ町に同業が何軒あるかが分かる。理美容・診療所・整体や鍼灸などの施術（療術業など）・学習塾・飲食店・小売・工場・建設など、約 700 の細かい業種がある。売上と、店の名前は分からない',
    axis: 'cat01', word: '業種', itemsMax: 3, tabs: ['事業所数'], times: years(1),
    item: (c) => !c.name.startsWith('管理，補助的'),
    note: 'その年の 6 月の数。その後の開店と閉店は入らない',
    lines: (v) => {
      const latest = v.times[0];
      if (!latest) return null;
      const lines = v.items.flatMap((i) => {
        const row = v.areas.flatMap((a) => { const x = v.get('事業所数', i, latest, a); return x ? [`${place(a)} ${n(x.value)}`] : []; });
        return row.length ? [`- ${plainName(i)}: ${row.join('、')}`] : [];
      });
      return lines.length ? { lines: [`${latest.name}の事業所の数`, ...lines], asOf: latest.name } : null;
    },
  },
];
