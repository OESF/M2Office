/**
 * @file 給与の表の公式のファイルの見本（仕様書 第59.12.5節のテストの材料）。
 *
 * 公式のファイルそのものはリポジトリに入れない。本体の表の値から、公式のページ・Excel・PDF の文字と同じ並びを作る。
 */

import ExcelJS from 'exceljs';
import { PREFECTURE_NAMES, type BonusValue, type Cell, type EmploymentValue, type Grid, type MonthlyValue } from '../src/index.js';

const yen = (n: number) => n.toLocaleString('en-US');
const era = (year: number) => `令和${year - 2018}`;

/** 月額表の決まりの文（上の段の式・乙欄の式・7 人を超えるとき）。 */
const monthlyRules = (v: MonthlyValue) => [
  ...v.above.map((a) => `${yen(a.min)}円の場合の税額に、その月の社会保険料等控除後の給与等の金額のうち${yen(a.min)}円を超える金額の${a.koRate}%に相当する金額を加算した金額`),
  ...v.otsuAbove.map((o) => `${yen(o.base)}円に、その月の社会保険料等控除後の給与等の金額のうち${yen(o.min)}円を超える金額の${o.rate}%に相当する金額を加算した金額`),
  `扶養親族等の数が7人を超える場合には、その7人を超える1人ごとに${yen(v.extraDependentDeduction)}円を控除した金額`,
];

/** 月額表の Excel の並び。 */
export const monthlyGrid = (v: MonthlyValue): Grid => ({
  name: '月額表', rows: [
    [`給与所得の源泉徴収税額表（${era(v.year)}年分）`], ['月額表'],
    [null, v.below.max, '円未満', 0, 0, 0, 0, 0, 0, 0, 0, `その月の社会保険料等控除後の給与等の金額の${v.below.otsuRate}%に相当する金額`],
    ...v.rows.map((r, i): Cell[] => [i + 1, r.min, r.max, ...r.ko, r.otsu]),
    ...v.above.map((r): Cell[] => [null, `${yen(r.min)}円`, null, ...r.ko]),
    ...monthlyRules(v).map((t): Cell[] => [t]),
  ],
});

/** 月額表の PDF の文字（数の前に、目に見えない字下げの印が入る）。 */
export const monthlyText = (v: MonthlyValue): string => [
  `給与所得の源泉徴収税額表（${era(v.year)}年分）`, `${yen(v.below.max)}円未満 0 0 0 0 0 0 0 0 その月の社会保険料等控除後の給与等の金額の${v.below.otsuRate}%に相当する金額`,
  ...v.rows.map((r) => `\u0007${[r.min, r.max, ...r.ko, r.otsu].map(yen).join(' ')}`), ...v.above.map((r) => `${yen(r.min)}円 ${r.ko.map(yen).join(' ')}`), '（備考）', ...monthlyRules(v),
].join('\n');

type Range = readonly [number, number | null];
const range = ([a, b]: Range): (number | string)[] => (a === 0 && b !== null ? [b / 1000, '千円未満'] : b === null ? [a / 1000, '千円以上'] : [a / 1000, b / 1000]);

/** 賞与の表の Excel の並び。 */
export const bonusGrid = (v: BonusValue): Grid => ({
  name: '賞与', rows: [[`賞与に対する源泉徴収税額の算出率の表（${era(v.year)}年分）`], ...v.rows.map((r): Cell[] => [r.rate, ...r.ko.flatMap(range), ...(r.otsu ? range(r.otsu) : [])])],
});

/** 賞与の表の PDF の文字（左のページと右のページに分かれる）。 */
export const bonusText = (v: BonusValue): string => {
  const line = (list: Range[]) => list.flatMap(range).map((c) => (typeof c === 'number' ? yen(c) : c)).join(' ');
  return [`賞与に対する源泉徴収税額の算出率の表（${era(v.year)}年分）`, ...v.rows.map((r) => `${r.rate.toFixed(3)} ${line(r.ko.slice(0, 4))}`), ...v.rows.map((r) => line([...r.ko.slice(4), ...(r.otsu ? [r.otsu] : [])]))].join('\n');
};

/** 「源泉徴収税額の求め方」の PDF の文字（令和 9 年分の設例と同じ数）。 */
export const guideText = (answer = 6_860): string => `
イ 給与等の支給額（月額） 420,000円 ロ 給与等から控除する社会保険料等 63,400円 ハ 扶養親族等の数 2人 記載されている金額 ${yen(answer)}円を求めます。
イ 給与等の支給額（月額） 80,750円 したがって、2,473円（80,750円×3.063%）
イ 賞与の支給額 550,000円 ロ 賞与から控除する社会保険料等 81,593円 ハ 前月中の普通給与（社会保険料等控除後）の金額 196,616円 ニ 扶養親族等の数 2人
記載されている率 2.042% を求めます。を乗じた金額 9,564円`;

/** 国税庁の税額表のページ。 */
export const ntaPage = (year: number): string => `<html><head><title>${era(year)}年分 源泉徴収税額表</title></head><body><table>
<tr><td>・　給与所得の源泉徴収税額表（月額表）（1から7ページ）</td><td><a href="data/01-07.pdf">（PDF/655KB）</a></td><td><a href="data/01-07.xlsx">（Excel/80KB）</a></td></tr>
<tr><td>・　賞与に対する源泉徴収税額の算出率の表（15から16ページ）</td><td><a href="data/15-16.pdf">（PDF/568KB）</a></td><td><a href="data/15-16.xls">（Excel/46KB）</a></td></tr>
<tr><td>・　給与所得の源泉徴収税額の求め方（19から22ページ）</td><td><a href="data/19-22.pdf">（PDF/730KB）</a></td></tr></table></body></html>`;

/** 協会けんぽの見本の中身。 */
export interface KenpoSample { year: number; prefectures: Record<string, number>; previous: Record<string, number>; care: number; child: number; pension: number; grades: number[] }

/** 協会けんぽの料率のページ。 @param flip 前の年度の列を左に置く（年によって入れ替わるため） */
export const kenpoPage = (k: KenpoSample, flip = false): string => {
  const pair = <T>(a: T, b: T) => (flip ? [b, a] : [a, b]);
  return `<html><head><title>${era(k.year)}年度保険料率</title></head><body><p>${era(k.year)}年度の協会けんぽの健康保険料率は3月分（4月納付分）から変わります。</p>
<p>介護保険料率は、本年3月分（4月納付分）から変わります。</p><p>40歳から64歳までの方は、これに全国一律の介護保険料率（${k.care}%）が加わります。</p>
<p>${era(k.year)}年4月分（5月納付分）から、全国一律の子ども・子育て支援金率（${k.child}%）が加わります。</p>
<h2>都道府県単位保険料率</h2><table><tr><th>都道府県</th>${pair(k.year, k.year - 1).map((y) => `<th>${era(y)}年度</th>`).join('')}</tr>
${PREFECTURE_NAMES.map((p) => `<tr><td>${p}</td>${pair(k.prefectures[p]!, k.previous[p]!).map((r) => `<td>${r.toFixed(2)}%</td>`).join('')}</tr>`).join('\n')}</table></body></html>`;
};

/** 協会けんぽの保険料額表のページ（任意継続の人の Excel も並ぶ）。 */
export const premiumPage = `<html><body><ul><li><a href="/assets/ippan.xlsx">都道府県別</a></li><li><a href="/assets/ninkei.xlsx">都道府県別</a></li></ul></body></html>`;

/** 保険料額表の Excel の並び（47 枚）。率が前の年度と同じ都道府県は、適用の月が前の年度のまま。 */
export const kenpoGrids = (k: KenpoSample): Grid[] => PREFECTURE_NAMES.map((p) => {
  const [health, care, child, pension] = [k.prefectures[p]! / 100, k.care / 100, k.child / 100, k.pension / 100];
  const since = k.prefectures[p] === k.previous[p] ? k.year - 1 : k.year;
  const name = p === '北海道' ? p : p.slice(0, -1);
  const both = (amount: number, rate: number) => [amount * rate, (amount * rate) / 2];
  return { name, rows: [
    [`${era(k.year)}年3月分（4月納付分）からの健康保険・厚生年金保険の保険料額表`], [`・健康保険料率：${era(since)}年3月分～適用`], [`・介護保険料率：${era(k.year)}年3月分～適用`],
    [`・子ども・子育て支援金率：${era(k.year)}年4月分（5月納付分）～適用`], [`（${name}支部）`],
    [null, null, null, null, '介護保険第２号被保険者に該当しない場合', null, '介護保険第２号被保険者に該当する場合', null, '子ども・子育て支援金', null, '厚生年金保険料', null],
    [null, null, null, null, health, null, health + care, null, child, null, pension, null],
    ...k.grades.map((g, i): Cell[] => [i + 1, g, null, null, ...both(g, health), ...both(g, health + care), ...both(g, child), ...(i < 3 ? [null, null] : both(g, pension))]),
  ] };
});

/** 雇用保険料率の PDF の文字。率は 1,000 分の（労働者・給付・二事業）。 */
export const employmentText = (year: number, now: Record<string, [number, number, number]>, before: Record<string, [number, number, number]>): string => {
  const line = ([worker, benefit, services]: [number, number, number]) => [worker, benefit + services, benefit, services, worker + benefit + services].map((n) => `${n}/1,000`).join(' ');
  return [`${era(year)}(${year})年４月１日から${era(year + 1)}(${year + 1})年３月31日までの雇用保険料率は以下のとおりです。`,
    ...Object.keys(now).flatMap((name) => [`${name} ${line(now[name]!)}`, `(${era(year - 1)}年度) ${line(before[name]!)}`])].join('\n');
};
/** 雇用保険料率のページ。 */
export const employmentPage = (year: number): string => `<html><body><p><a href="/content/9.pdf">${era(year)}年度の雇用保険料率について［352KB］</a></p><p><a href="/content/8.pdf">${era(year - 1)}年度の雇用保険料率について［342KB］</a></p></body></html>`;
/** 率のほうから、見本の行を作る。 */
export const employmentRows = (v: EmploymentValue): Record<string, [number, number, number]> => {
  const row = (worker: number, total: number): [number, number, number] => { const w = Math.round(worker * 1e6) / 1000; return [w, w, Math.round((total - w * 2) * 10) / 10]; };
  return { 一般の事業: row(v.general, v.totalPerMille.general), 清酒製造の事業: row(v.agriculture, v.totalPerMille.agriculture), 建設の事業: row(v.construction, v.totalPerMille.construction) };
};

/** 新しい形式の Excel にする。 */
export async function xlsx(grids: Grid[]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  for (const g of grids) wb.addWorksheet(g.name).addRows(g.rows);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

const rec = (type: number, data: Buffer) => { const h = Buffer.alloc(4); h.writeUInt16LE(type, 0); h.writeUInt16LE(data.length, 2); return Buffer.concat([h, data]); };
const at = (row: number, col: number, rest: Buffer) => { const h = Buffer.alloc(6); h.writeUInt16LE(row, 0); h.writeUInt16LE(col, 2); return Buffer.concat([h, rest]); };
const u32 = (...n: number[]) => { const b = Buffer.alloc(n.length * 4); n.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4)); return b; };
const f64 = (n: number) => { const b = Buffer.alloc(8); b.writeDoubleLE(n, 0); return b; };

/**
 * 古い形式の Excel（BIFF8）にする。整数は詰めた形、小数はそのまま、1 枚目の先頭の数は式の結果として書く。
 *
 * @param o.small 中身を小さいままにする（別の置き場に入る） @param o.password パスワード付きの印を付ける
 */
export function xls(g: Grid, o: { small?: boolean; password?: boolean } = {}): Uint8Array {
  const strings: string[] = [];
  let formula = true;
  const cells = g.rows.flatMap((r, y) => r.flatMap((c, x) => {
    if (c === null) return [];
    if (typeof c === 'string') { strings.push(c); return [rec(0xfd, at(y, x, u32(strings.length - 1)))]; }
    if (formula) { formula = false; return [rec(0x06, at(y, x, Buffer.concat([f64(c), Buffer.alloc(8)])))]; }
    return [Number.isInteger(c) ? rec(0x27e, at(y, x, u32((c << 2) | 2))) : rec(0x203, at(y, x, f64(c)))];
  }));
  const bof = (kind: number) => rec(0x809, Buffer.from([0, 6, kind, 0, 0, 0, 0, 0]));
  // 最初の文字は、途中で次の記録に分ける（長い表で起きる形）
  const text = (s: string, cut: number) => { const h = Buffer.alloc(3); h.writeUInt16LE(s.length, 0); h[2] = 1; const b = Buffer.from(s, 'utf16le'); return [Buffer.concat([h, b.subarray(0, cut * 2)]), Buffer.concat([Buffer.from([1]), b.subarray(cut * 2)])] as const; };
  const [head, tail] = text(strings[0]!, 3);
  const rest = strings.slice(1).map((s) => { const [a, b] = text(s, s.length); return Buffer.concat([a, b.subarray(1)]); });
  const sst = [rec(0xfc, Buffer.concat([u32(strings.length, strings.length), head])), rec(0x3c, tail), ...rest.map((b) => rec(0x3c, b))];
  const name = Buffer.from(g.name, 'utf16le');
  const globals = (pos: number) => Buffer.concat([bof(5), ...(o.password ? [rec(0x2f, Buffer.alloc(6))] : []), rec(0x85, Buffer.concat([u32(pos), Buffer.from([0, 0, g.name.length, 1]), name])), ...sst, rec(0x0a, Buffer.alloc(0))]);
  const pos = globals(0).length;
  // シートの途中に、図の入れ子が入る
  let book = Buffer.concat([globals(pos), bof(0x10), bof(0x20), rec(0x203, at(0, 0, f64(999))), rec(0x0a, Buffer.alloc(0)), ...cells, rec(0x0a, Buffer.alloc(0))]);
  if (!o.small && book.length < 4096) book = Buffer.concat([book, Buffer.alloc(4096 - book.length)]);
  const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
  const body = pad(book);
  const n = body.length / 512;
  const fatCount = Math.ceil((n + 2 + 2) / 128) + 1;
  // 並び: FAT・目次・小さい中身の FAT・中身
  const [dirAt, miniAt, bodyAt] = [fatCount, fatCount + 1, fatCount + 2];
  const fat = new Array<number>(fatCount * 128).fill(0xffffffff);
  for (let i = 0; i < fatCount; i += 1) fat[i] = 0xfffffffd;
  fat[dirAt] = 0xfffffffe; fat[miniAt] = 0xfffffffe;
  for (let i = 0; i < n; i += 1) fat[bodyAt + i] = i === n - 1 ? 0xfffffffe : bodyAt + i + 1;
  const minis = Math.ceil(book.length / 64);
  const miniFat = Array.from({ length: 128 }, (_, i) => (o.small && i < minis ? (i === minis - 1 ? 0xfffffffe : i + 1) : 0xffffffff));
  const entry = (label: string, type: number, start: number, size: number) => { const b = Buffer.alloc(128); b.write(label, 0, 'utf16le'); b.writeUInt16LE((label.length + 1) * 2, 64); b[66] = type; b.writeUInt32LE(start, 116); b.writeUInt32LE(size, 120); return b; };
  const dir = pad(Buffer.concat([entry('Root Entry', 5, o.small ? bodyAt : 0xfffffffe, o.small ? body.length : 0), entry('Workbook', 2, o.small ? 0 : bodyAt, book.length)]));
  const header = Buffer.alloc(512, 0xff);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(header, 0);
  header.fill(0, 8, 76);
  header.writeUInt16LE(9, 30); header.writeUInt16LE(6, 32); header.writeUInt32LE(dirAt, 48); header.writeUInt32LE(4096, 56); header.writeUInt32LE(miniAt, 60); header.writeUInt32LE(0xfffffffe, 68);
  for (let i = 0; i < fatCount; i += 1) header.writeUInt32LE(i, 76 + i * 4);
  return new Uint8Array(Buffer.concat([header, u32(...fat), dir, u32(...miniFat), body]));
}
