/**
 * @file 決算の書類（仕様書 第58.18.5節）。決算書・個別注記表・固定資産の台帳・科目の内訳・月ごとの額・税額の見込みを 1 つの PDF に、株主総会の議事録を Word の下書きにする。
 *
 * **分からないこと（株式の数・株主・日時・名前）は、推測で埋めずに空けておく。**
 */

import { BK_DEP_LABELS, bkIsBalance, bkMonthEnd, bkNamed, type BkClosingView, type BkEntry, type BkStatements } from '@m2office/shared';
import type { DocBlock } from '../files/docx.js';
import { bookLines, isExcluded, trialBalance, type Books } from './calc.js';

/** 表 1 つ分（PDF に描く側が、幅と字の大きさを決める）。 */
export interface DocTable { title: string; sub: string; head: string[]; rows: { cells: string[]; strong?: boolean; band?: boolean }[]; widths: number[]; left: number; notes?: string[] }

const num = (n: number): string => (n < 0 ? `△${Math.abs(n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));
const day = (d: string): string => `${Number(d.slice(0, 4))} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8, 10))} 日`;
const BLANK = '（　　　　）';

/** 個別注記表の文。会社の帳簿と `known`（法人税の申告の答えから分かること）から分かることだけを書き、分からないところは空けておく。 */
export function notesText(v: BkClosingView, b: Books, known: { shares: number | null; dividend: number } | null = null): string[] {
  const used = [...new Set(v.assets.filter((a) => a.year.amount > 0).map((a) => a.method))];
  const stock = v.steps.find((s) => s.kind === 'inventory')?.state !== 'none';
  const name = (id: string) => b.accounts.find((a) => a.id === id)?.name ?? id;
  const total = new Map<string, number>();
  for (const a of v.assets) if (a.kind !== 'software' && a.kind !== 'land' && !a.disposal) total.set(a.accountId, (total.get(a.accountId) ?? 0) + a.cost - a.year.closing);
  return [
    'この計算書類は、中小企業の一般に公正妥当と認められる会計の慣行に沿って作成しています。', '',
    '1. 重要な会計方針',
    ...(stock ? [`　(1) 棚卸資産の評価の方法　${v.inventory.stock ? '最終仕入原価法' : BLANK}`] : []),
    `　(${stock ? 2 : 1}) 固定資産の減価償却の方法　${used.length > 0 ? used.map((m) => BK_DEP_LABELS[m]).join('・') : '償却した資産はありません'}`,
    `　(${stock ? 3 : 2}) 消費税等の会計処理　${b.settings.taxpayer === 'exempt' ? '免税事業者のため、税込の額で計上しています' : isExcluded(b.settings) ? '税抜の方式によっています' : '税込の方式によっています'}`, '',
    '2. 貸借対照表に関する注記',
    ...(total.size > 0 ? [...total].map(([id, n]) => `　有形固定資産の減価償却累計額（${name(id)}）　${num(n)} 円`) : ['　有形固定資産の減価償却累計額　なし']), '',
    '3. 株主資本等変動計算書に関する注記', `　(1) 年度の終わりの発行済株式の数　${known?.shares ? known.shares.toLocaleString('ja-JP') : BLANK} 株`, `　(2) 年度の中に行った剰余金の配当　${known ? known.dividend > 0 ? `${num(known.dividend)} 円` : 'なし' : BLANK}`, '',
    '4. そのほかの注記', `　${BLANK}`,
  ];
}

/** 科目の内訳（相手ごとの、年度の終わりの残り）。現金・固定資産・純資産は、ほかの表にあるので入れない。 */
export function partyRows(entries: BkEntry[], b: Books, to: string, skip: ReadonlySet<string>): DocTable['rows'] {
  const byId = new Map(b.accounts.map((a) => [a.id, a]));
  const sums = new Map<string, Map<string, number>>();
  // 相手の名前は、請求書ごとの印でそろえる（入金の摘要の名前は、請求先の名前と違うことがある）
  const owner = new Map<string, string>();
  for (const e of entries) for (const l of e.lines) if (l.ref && e.party && !owner.has(l.ref)) owner.set(l.ref, e.party);
  for (const e of entries) {
    if (e.voidedAt || e.date > bkMonthEnd(to)) continue;
    for (const { line, ...l } of bookLines(e.lines, b.settings, b.accounts)) {
      const a = byId.get(l.accountId);
      if (!a || !['current-asset', 'current-liability', 'fixed-liability'].includes(a.section) || skip.has(a.id)) continue;
      const m = sums.get(a.id) ?? new Map<string, number>();
      // 仮払・仮受の消費税は、相手ごとに分けても意味が無い。まとめて差し引きの残りだけを出す
      const k = bkNamed(a, /^仮[払受]消費税/) ? '（消費税）' : (line.ref && owner.get(line.ref)) || e.party || '（相手の記録なし）';
      m.set(k, (m.get(k) ?? 0) + (l.side === 'debit' ? l.amount : -l.amount) * (a.section === 'current-asset' ? 1 : -1));
      sums.set(a.id, m);
    }
  }
  return b.accounts.filter((a) => sums.has(a.id)).flatMap((a) => {
    const list = [...sums.get(a.id)!].filter(([, n]) => n !== 0).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
    return list.length === 0 ? [] : [...list.map(([party, n]) => ({ cells: [a.name, party, num(n)] })), { cells: [`${a.name} 合計`, '', num(list.reduce((n, [, x]) => n + x, 0))], strong: true, band: true }];
  });
}

/** 決算書に続けて入れる表。 */
export function closingTables(v: BkClosingView, b: Books, entries: BkEntry[], cashIds: ReadonlySet<string>, company: string): DocTable[] {
  const name = (id: string) => b.accounts.find((a) => a.id === id)?.name ?? id;
  const at = `${company ? `${company}　` : ''}${day(bkMonthEnd(v.to))}　単位: 円`;
  const sum = (f: (a: BkClosingView['assets'][number]) => number) => v.assets.reduce((n, a) => n + f(a), 0);
  const roles = new Map(b.accounts.map((a) => [a.id, a]));
  const months = [...new Set(b.totals.filter((t) => t.month >= v.from && t.month <= v.to).map((t) => t.month))].sort();
  const byMonth = months.map((m) => {
    const of = (f: (a: NonNullable<ReturnType<typeof roles.get>>) => boolean, credit = false) => b.totals.filter((t) => t.month === m && !!roles.get(t.accountId) && f(roles.get(t.accountId)!)).reduce((n, t) => n + (((t.side === 'credit') === credit) ? 1 : -1) * (t.amount - (isExcluded(b.settings) ? t.taxPaid + t.taxReceived : 0)), 0);
    return { m, n: [of((a) => a.section === 'sales', true), of((a) => a.section === 'cogs'), of((a) => bkNamed(a, /外注/)), of((a) => a.section === 'sga' && bkNamed(a, /給|賞与|報酬|法定福利|雑給/)), of((a) => a.section === 'sga')] };
  });
  const t = v.tax;
  return [
    { title: '個別注記表', sub: at, head: [], rows: [], widths: [], left: 0, notes: notesText(v, b) },
    {
      title: '固定資産の台帳', sub: at, left: 4, widths: [112, 58, 50, 84, 55, 55, 52, 57], head: ['名前', '使い始めた日', '耐用年数', '方法', '取得価額', '始めの価額', '償却費', '終わりの価額'],
      rows: [...v.assets.map((a) => ({ cells: [a.name, a.serviceOn, a.lifeYears ? `${a.lifeYears} 年` : '', BK_DEP_LABELS[a.method].split('（')[0]!, num(a.cost), num(a.year.opening + a.year.added), num(a.year.amount), num(a.year.closing)] })),
        { cells: ['合計', '', '', '', num(sum((a) => a.cost)), num(sum((a) => a.year.opening + a.year.added)), num(sum((a) => a.year.amount)), num(sum((a) => a.year.closing))], strong: true, band: true }],
    },
    { title: '科目の内訳', sub: at, head: ['科目', '相手', '額'], rows: partyRows(entries, b, v.to, cashIds), widths: [150, 263, 110], left: 2 },
    {
      title: '月ごとの額', sub: `${company ? `${company}　` : ''}単位: 円。人件費は、販売費と管理費の内数です`, head: ['月', '売上', '売上原価', '外注費', '人件費', '販売費と管理費'], widths: [73, 90, 90, 90, 90, 90], left: 1,
      rows: [...byMonth.map((x) => ({ cells: [`${x.m.slice(0, 4)} 年 ${Number(x.m.slice(5))} 月`, ...x.n.map(num)] })), { cells: ['合計', ...[0, 1, 2, 3, 4].map((k) => num(byMonth.reduce((n, x) => n + x.n[k]!, 0)))], strong: true, band: true }],
    },
    {
      title: '税額の見込み', sub: `${at}　申告の額ではありません`, head: ['', 'もとの額', '率', '額'], widths: [263, 90, 60, 110], left: 1, notes: t.stop ? [t.stop] : t.notes.map((n) => `・${n}`),
      rows: t.stop ? [] : [
        { cells: ['税引前の利益', '', '', num(t.pretax)] }, ...t.adjustments.map((x) => ({ cells: [`　${x.label}`, '', '', num(x.amount)] })), { cells: ['所得', '', '', num(t.income)], strong: true, band: true },
        ...t.lines.map((l) => ({ cells: [l.label, l.base ? num(l.base) : '', l.rate, num(l.amount)] })), { cells: ['合計', '', '', num(t.total)], strong: true, band: true },
      ],
    },
  ];
}

/** 定時株主総会の議事録の下書き。 */
export function minutesBlocks(s: BkStatements, b: Books, v: BkClosingView): { title: string; blocks: DocBlock[] } {
  const t = trialBalance(b, s.from, s.to, true);
  const sales = t.rows.filter((r) => r.section === 'sales').reduce((n, r) => n + r.closing - r.opening, 0);
  const assets = t.rows.filter((r) => bkIsBalance(r.section) && (r.section === 'current-asset' || r.section === 'fixed-asset')).reduce((n, r) => n + r.closing, 0);
  const period = `${day(`${v.from < s.from ? s.from : v.from}-01`)}から ${day(bkMonthEnd(s.to))}まで`;
  return {
    title: '定時株主総会 議事録（下書き）',
    blocks: [
      { text: `${s.company || BLANK}は、次のとおり定時株主総会を開いた。` },
      { text: `日時　${BLANK} 年 ${BLANK} 月 ${BLANK} 日　${BLANK} 時\n場所　${BLANK}` },
      { text: `株主の総数　${BLANK} 名\n発行済株式の総数　${BLANK} 株\n議決権を使える株主の数　${BLANK} 名（議決権の数　${BLANK} 個）\n出席した株主の数　${BLANK} 名（議決権の数　${BLANK} 個）` },
      { text: `出席した役員　${BLANK}\n議長　${BLANK}\n議事録を作った取締役　${BLANK}` },
      { text: '議長は、決議に要る株主が出席していることを確かめ、開会を宣言して、議事に入った。' },
      { heading: '第 1 号議案　計算書類の承認の件', level: 2 },
      { text: `議長は、第 ${BLANK} 期（${period}）の貸借対照表・損益計算書・株主資本等変動計算書・個別注記表を示し、内容を説明して、承認を求めた。` },
      { text: `売上高　${num(sales)} 円\n当期純${s.net < 0 ? '損失' : '利益'}　${num(Math.abs(s.net))} 円\n資産の合計　${num(assets)} 円` },
      { text: `採決の結果、${BLANK} により承認した。` },
      { heading: '閉会', level: 2 },
      { text: `議長は、すべての議事が終わったことを告げ、${BLANK} 時に閉会を宣言した。` },
      { text: `上の決議を明らかにするため、この議事録を作る。\n\n${BLANK} 年 ${BLANK} 月 ${BLANK} 日\n${s.company || BLANK}\n議事録を作った取締役　${BLANK}` },
    ],
  };
}
