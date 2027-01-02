/**
 * @file 法人税の確定申告のデータ（`.xtx`）を作る（仕様書 第58.19.3節）。e-Tax のソフトに読み込み、会社の代表者が署名して送る。**署名は付けない。**
 *
 * 手続は「内国法人の確定申告（青色）」（RHO0012）。様式の形は `corporate-forms.ts`、値は `corporate.ts` の計算の結果。単体テストの設例を、国税庁のスキーマで確かめてある（2026-12-20）。
 * 勘定科目内訳明細書と法人事業概況説明書も、同じデータに入れる（`corporate-attach.ts`。第58.19.3.1節）。貸借対照表などの決算書は、別のファイル（`statements-csv.ts`）で作り、e-Tax のソフトで足す。
 */

import type { BkCorpAnswers, BkDetailSheet, BkDonation, BkFiler } from '@m2office/shared';
import { detailForms, overviewForm } from './corporate-attach.js';
import type { OverviewResult } from './corporate-overview.js';
import { CORPORATE_FORMS } from './corporate-forms.js';
import type { EquipmentInput } from '../equipment.js';
import { EQUIPMENT } from '../law/measures.js';
import { ASSET_TYPES, type AssetLine } from './corporate-assets.js';
import { INCENTIVE_LAW, lawItem, planItem, planName, specialNote, type SpecialLine } from './corporate-equipment.js';
import { FUND, NEW_WAGE, type CorpInput, type CorpResult, type Extra, type ReserveRow } from './corporate.js';
import { usableWages } from '../wage-credit.js';
import { aboutFiler, day, esc, formText, own, wrapReturn, writeForms, yearMonth, type FormItem } from './etax.js';

/** 手続（2026 年 4 月から後に終わる年度の版）。 */
export const CORP_PROCEDURE = { procedure: 'RHO0012', version: '26.0.2', name: '内国法人の確定申告(青色)' } as const;

/** 0 でも書く欄（合計と、次の計算のもと）。ほかの 0 は空ける。 */
// @wordlist 形を読む（第49.4節）
const ZERO_TOO = /^(1:(1|2|9|13|15|28|30|31|34|38|40)|1-1:(45|47|48|49|50|53|57|59|67|68)|1-2:(74|76|77|79|80|82)|4:(1|11|22|23|26|34|39|43|45|52)\.[ab]|5-1:(25|26|31|32|33|36)\.\w|5-2:(5|10|15|19)\.[126]|5-2b:\d+|7-1:(1|2|sum|all)\.\w|14-2:\d+|15:\d+|2:\d+|6-6:[126]|6-24:(4|5|6|8|9|10|20|22|34|40|41|42|43|45|46|47|48|50|51)|6-24f:(1|4|5|7|11|12|25n|26n|27n|27a))$/;

/** 申告のデータの材料。 */
export interface CorpXtxInput { filer: BkFiler; officeName: string; today: string; answers: BkCorpAnswers; input: CorpInput; result: CorpResult; details: BkDetailSheet[]; overview: OverviewResult; people: { salaries: number; wages: number }; tax: { taxable: boolean; excluded: boolean } }

const num = (n: number | null | undefined): string | undefined => (n ? String(n) : undefined);
const text = (s: string, max: number): string | undefined => { const t = [...formText(s)].slice(0, max).join(''); return t ? esc(t) : undefined; };
const chunk = <T>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

/** 同じ相手への寄附を、1 行にまとめる（様式には 2 行しか無い）。 */
export function donationLines(list: BkDonation[], kinds: BkDonation['kind'][]): BkDonation[] {
  const map = new Map<string, BkDonation>();
  for (const d of list.filter((x) => kinds.includes(x.kind))) { const k = `${d.to}|${d.purpose}`; const cur = map.get(k); map.set(k, cur ? { ...cur, amount: cur.amount + d.amount, on: d.on > cur.on ? d.on : cur.on } : d); }
  return [...map.values()];
}

const extra = (e: Extra): FormItem => ({ label: text(e.label, 20), amount: num(e.amount), ...(e.keep ? { keep: num(e.amount) } : { outName: 'その他', out: num(e.amount) }) });
const reserve = (r: ReserveRow): FormItem => ({ label: text(r.label, 15), a: num(r.a), b: num(r.b), c: num(r.c), d: num(r.d) });
const asset = (x: AssetLine, short: boolean): FormItem => ({
  type: text(x.type, 15), name: text(x.name, 15), acquired: day(x.acquiredOn), service: yearMonth(x.serviceOn), life: String(x.life), cost: num(x.cost), book: num(x.book), amount: num(x.amount), sum: num(x.book + x.amount), rate: x.rate, calc: num(x.calc),
  ...(short ? { fullRate: x.fullRate, calcFull: num(x.calcFull) } : {}), guarantee: x.guarantee || undefined, guaranteed: num(x.guaranteed),
  ...(x.revised === null ? {} : { revised: num(x.revised), revisedRate: x.revisedRate, revisedCalc: num(x.revisedCalc) }), final: num(x.revisedCalc ?? x.calc), limit: num(x.limit), whole: num(x.limit + (x.special?.limit ?? 0)), short: num(x.short),
  // 形のある資産は 1 円を残すので、全額の償却では 1 円の特別償却不足額が残る
  ...(x.special ? { article: INCENTIVE_LAW[x.special.asset.incentive.law].article, branch: INCENTIVE_LAW[x.special.asset.incentive.law].branch, clause: '1', ...(x.special.asset.incentive.law === 'invest' ? { part: '0.30' } : {}), special: num(x.special.limit), ...(Math.min(x.short, x.special.limit) > 0 ? { keep: num(Math.min(x.short, x.special.limit)) } : {}) } : {}),
});

/** 設備の特例の、税額控除の別表の 1 列（別表六(十五)・六(二十三)）。 */
const favored = (x: EquipmentInput['assets'][number], business: string): FormItem => ({
  business: text(business, 20), type: text(ASSET_TYPES[x.kind], 32), use: text(x.incentive.use, 32), name: text(x.name, 32), acquired: day(x.acquiredOn), service: day(x.serviceOn), cost: num(x.cost), kind: own('kubun_CD', 1), clause: '2', item: planItem(x),
});

/** 特別償却の付表の 1 列。 */
function special(x: SpecialLine, business: string): FormItem {
  const { incentive: n } = x.asset;
  const law = INCENTIVE_LAW[n.law];
  const days = [{ on: n.certifiedOn, what: '認定' }, { on: n.confirmedOn, what: '確認' }].flatMap((d) => (d.on ? [{ on: day(d.on), what: d.what }] : []));
  return {
    title: `${law.name}の特別償却`, act: own('kubun_CD', 1), article: law.article, branch: law.branch, clause: '1', item: lawItem(x.asset), business: text(business, 20), type: text(ASSET_TYPES[x.asset.kind], 40), use: text(n.use, 40), name: text(x.asset.name, 40),
    acquired: day(x.asset.acquiredOn), service: day(x.asset.serviceOn), cost: num(x.asset.cost), ordinary: num(x.ordinary), ...(n.law === 'invest' ? { rate: String(EQUIPMENT.invest.special) } : {}), limit: num(x.limit), way: own('kubun_CD', 1),
    ...(x.sum === null ? {} : { sum: num(x.sum) }), plan: n.law === 'strengthen' ? text(planName(x.asset), 40) : undefined, days, note: text(specialNote(x.asset), 100),
  };
}

/** 適用額明細書の、条項の書き方。 */
const LAWS: Record<string, FormItem> = {
  '00380': { article: '42', branch: '3の2', clause: '1', item: '1' }, '00277': { article: '67', branch: '5', clause: '1' }, '00394': { article: '66', branch: '11の3', clause: '2' },
  '00701': { article: '42', branch: '12の5', clause: '2' }, '00702': { article: '42', branch: '12の5', clause: '3' }, '00374': { article: '66', branch: '11', clause: '1' },
  ...Object.fromEntries(['00031', '00690', '00034', '00037'].map((code, n) => [code, { article: '42', branch: '6', clause: '1', item: String(n + 1) }])), '00043': { article: '42', branch: '6', clause: '2' }, '00044': { article: '42', branch: '6', clause: '3' },
  ...Object.fromEntries(['00712', '00714', '00716'].map((code) => [code, { article: '42', branch: '12の4', clause: '1' }])), ...Object.fromEntries(['00720', '00721', '00722'].map((code) => [code, { article: '42', branch: '12の4', clause: '2' }])), '00604': { article: '42', branch: '12の4', clause: '3' },
};
/** 2026 年 3 月までに始まる年度の、賃上げの控除（改正の前の条文。項の番号が 1 つ大きい）。 */
const OLD_LAWS: Record<string, FormItem> = { '00701': { law: '令和８年旧措置法', article: '42', branch: '12の5', clause: '3' }, '00702': { law: '令和８年旧措置法', article: '42', branch: '12の5', clause: '4' } };

/** e-Tax に読み込むデータを作る。 */
export function buildCorporateXtx(i: CorpXtxInput): string {
  const { answers: a, input, result: r } = i;
  const { boxes, sheets } = r;
  const short = input.months < 12;
  const sheet = (id: string) => sheets.find((s) => s.id === id);
  const holders = r.groups.flatMap((g, n) => g.map((h) => ({ ...h, rank: n + 1 })));
  const first = holders[0];
  const prev = input.opening.unpaid;
  const hasPrev = prev.corporate + prev.prefecture + prev.city + prev.business > 0;
  const expiring = r.lossRows.find((x) => x.first);
  const before = (n: number) => { const d = new Date(`${input.from}T00:00:00Z`); return new Date(Date.UTC(d.getUTCFullYear() - n, d.getUTCMonth(), d.getUTCDate() - (n === 0 ? 1 : 0))).toISOString().slice(0, 10); };
  const fund = input.funds.length > 0 ? r.items[0] : undefined;
  const pool = input.assets.pools.find((p) => p.current);
  const k = (n: number) => own('kubun_CD', n);
  const named: Record<string, string | undefined> = {
    'k:family': k(r.family === 2 ? 1 : 3), 'k:family2': k(r.family), 'x:sales': String(Math.ceil(Math.max(0, input.sales) / 1_000_000)), 'x:special': k(sheet('T') ? 1 : 2), 'x:dividend': num(a.dividend), 'x:months': String(input.months), 'x:lowMonths': String(input.months),
    'x:one': input.rates.defense ? k(1) : undefined, 'x:oneMonths': input.rates.defense ? String(input.months) : undefined, 'x:small': k(1), 'x:hundred': k(5), 'x:one1': '1', 'x:industry': a.industry, 'x:share': (boxes['2:3'] ?? 0).toFixed(1), 'x:prevFrom': hasPrev ? day(before(1)) : undefined, 'x:prevTo': hasPrev ? day(before(0)) : undefined, 'x:withheldName': boxes['5-2:28.2'] ? '源泉所得税' : undefined,
  };
  const old = input.from < NEW_WAGE;
  // 賃上げの控除。いちばん古い年度（この年度で期限が切れる）は、様式の別の行に書く
  const w = sheet('6-24') ? r.wage : null;
  let takeLeft = w?.carriedUsed ?? 0;
  const carriedWages = (w ? usableWages(input.wages!.carried, input.from) : []).map((c) => { const used = Math.min(takeLeft, c.amount); takeLeft -= used; return { ...c, used, next: w!.next.find((n) => n.from === c.from)?.amount ?? 0 }; });
  const ending = carriedWages.find((c) => c.from < before(4));
  const wageLine = (c: typeof carriedWages[number]): FormItem => ({ from: day(c.from), to: day(c.to), amount: num(c.amount), used: num(c.used), next: num(c.next) });
  if (w) {
    const b = input.wages!.before;
    const from = new Date(`${input.from}T00:00:00Z`);
    Object.assign(named, {
      'w:ratio': w.ratio.toFixed(3), 'w:high': w.rate >= 30 && !old ? k(1) : undefined, 'w:highOld': w.rate >= 30 && old ? k(1) : undefined, 'w:sure': w.rate > 0 && input.wages!.certified && !old ? k(1) : undefined, 'w:sureOld': w.rate > 0 && input.wages!.certified && old ? k(1) : undefined,
      'w:prevFrom': day(new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() - b.months, 1)).toISOString().slice(0, 10)), 'w:prevTo': day(before(0)), 'w:months': String(input.months), 'w:prevMonths': String(b.months), 'w:kind': k(old ? 1 : 2),
    });
  }
  // 前の年度に引き切れなかった設備の控除（前の年度が設立の年度なら、その始まりの日から）
  const lastFrom = a.carryback.before?.to === before(0) ? a.carryback.before.from : before(1);
  for (const law of ['invest', 'strengthen'] as const) {
    if (!r.equipment || !input.equipment) break;
    if (r.equipment[law].carried > 0) Object.assign(named, { [`x:${law}From`]: day(lastFrom), [`x:${law}To`]: day(before(0)) });
    named[`x:${law}Use`] = text([...new Set(input.equipment.assets.filter((x) => x.incentive.law === law).map((x) => x.incentive.use))].join('、'), law === 'invest' ? 30 : 60);
  }
  named['f:owner'] = FUND.owner;
  named['f:name'] = FUND.name;
  const items = (p: string, o: FormItem | undefined) => { for (const [key, v] of Object.entries(o ?? {})) if (typeof v === 'string') named[`${p}:${key}`] = v; };
  items('add', r.adds[0] && extra(r.adds[0]));
  items('sub', r.subs[0] && extra(r.subs[0]));
  items('fund', fund && reserve(fund));
  items('h', first && { rank: '1', address: text(first.address, 60), name: text(first.name, 30), ...(first.company ? { company: num(first.shares) } : { shares: num(first.shares) }) });
  const loss = (x: typeof r.lossRows[number]): FormItem => ({ from: day(x.from), to: day(x.to), blue: k(1), no: k(2), left: num(x.left), used: num(x.used), next: num(x.next) });
  items('wend', ending && wageLine(ending));
  items('loss', expiring && loss(expiring));
  items('pool', pool && { total: num(pool.total), months: String(pool.months), limit: num(pool.limit), booked: num(pool.booked), short: num(pool.short) });
  const gift = (d: BkDonation): FormItem => ({ on: day(d.on), to: text(d.to, 30), address: text(d.address, 60), purpose: text(d.purpose, 30), amount: num(d.amount) });
  const spent = input.entertainment.map((x): FormItem => ({ name: text(x.name, 15), amount: num(x.amount), out: num(x.small), left: num(x.amount - x.small) }));
  const smallPages = chunk(input.assets.smalls, 15);
  const lists: Record<string, FormItem[]> = {
    holders: holders.slice(1).map((h) => ({ rank: String(h.rank), address: text(h.address, 60), name: text(h.name, 30), relation: own('kubun_CD', h.relation), ...(h.company ? { company: num(h.shares) } : { shares: num(h.shares) }) })),
    adds: r.adds.slice(1).map(extra), subs: r.subs.slice(1).map(extra), reserves: r.items.slice(fund ? 1 : 0).map(reserve), losses: r.lossRows.filter((x) => !x.first).map(loss),
    designated: donationLines(input.donations, ['designated']).map(gift), publics: donationLines(input.donations, ['public', 'npo']).map(gift), spent,
    lines1: chunk(input.assets.straight, 5).map((rows) => ({ rows: rows.map((x) => asset(x, short)) })), lines2: chunk(input.assets.declining, 5).map((rows) => ({ rows: rows.map((x) => asset(x, short)) })),
    smalls: smallPages.map((rows, n) => ({ rows: rows.map((x): FormItem => ({ type: text(x.type, 15), name: text(x.name, 15), service: yearMonth(x.serviceOn), cost: num(x.cost) })), total: n === smallPages.length - 1 ? num(input.assets.small) : undefined })),
    pools: input.assets.pools.filter((p) => !p.current).map((p) => ({ from: day(p.from.length === 7 ? `${p.from}-01` : p.from), to: day(lastDay(p.to)), total: num(p.total), months: String(p.months), limit: num(p.limit), booked: num(p.booked), short: num(p.short) })),
    specials: (sheet('T')?.rows ?? []).map((x) => ({ ...(old ? OLD_LAWS[x.no] : undefined) ?? LAWS[x.no], code: x.no, amount: num(x.c) })),
  };
  for (const law of ['invest', 'strengthen'] as const) lists[law] = (input.equipment?.assets ?? []).filter((x) => x.incentive.law === law).map((x) => favored(x, a.business));
  lists['specialPages'] = chunk(input.assets.specials, 2).map((rows) => ({ rows: rows.map((x) => special(x, a.business)), capital: num(input.capital.close), shares: num(input.totalShares), employees: String(input.employees) }));
  lists['wages'] = carriedWages.filter((c) => c !== ending).map(wageLine);
  lists['wageUsed'] = carriedWages.filter((c) => c.used > 0).map(wageLine);
  const familyPay = (id: 'familySalary' | 'familyWages') => Number(a.overview.values[id] ?? 0);
  Object.assign(lists, detailForms(i.details, { ...i.people, familySalary: familyPay('familySalary'), familyWages: familyPay('familyWages') }), { 'D:OV': [overviewForm(i.overview, r.family === 2, i.tax)] });
  const value = (ref: string): string | undefined => {
    if (/^k:\d$/.test(ref)) return k(Number(ref.slice(2)));
    if (/^(k|x|w|f|wend|add|sub|fund|h|loss|pool):/.test(ref)) return named[ref];
    const n = ref.startsWith('1-1:') && !input.rates.defense ? undefined : boxes[ref];
    return n === undefined || (n === 0 && !ZERO_TOO.test(ref)) ? undefined : String(n);
  };
  const it = aboutFiler(i.filer, i.officeName, r.total.corporate < 0 || r.total.local < 0 || r.total.defense < 0, CORP_PROCEDURE, [
    ['SHIHON_KIN', String(input.capital.close)], ['JIGYO_NAIYO', text(a.business, 20) ?? ''], ['DAIHYO_ADR', text(a.representativeAddress, 60) ?? ''],
    ['JIGYO_NENDO_FROM', day(input.from)], ['JIGYO_NENDO_TO', day(input.to)], ['SHINKOKU_KBN', own('kubun_CD', 30) + own('kubun_NM', '確定/確定')],
  ]);
  const forms = CORPORATE_FORMS.filter(([id]) => (id.startsWith('D:') ? (lists[id] ?? []).length > 0 : sheet(id))).map(([, t]) => t).join(' ');
  return wrapReturn('hojin', CORP_PROCEDURE, it, writeForms(forms, { it, today: i.today, name: i.filer.name, value, list: (name) => lists[name] ?? [] }));
}

const lastDay = (month: string): string => (month.length === 7 ? new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10) : month);
