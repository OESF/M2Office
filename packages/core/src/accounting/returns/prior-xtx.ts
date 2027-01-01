/**
 * @file 前の年の申告の e-Tax のデータ（`.xtx`）を読む（仕様書 第61.22.4節、ADR-0240）。欄の記号で読むので、推論を使わない。
 *
 * どのソフトで作ったデータでも、所得税の申告（手続 RKO0010）の令和 6 年分から後なら読める。マイナンバーの欄は読まない（`etax-read.ts`）。
 */

import { BK_HOUSING_BLANK, BK_HOUSING_DEALS, BK_HOUSING_PART, BK_HOUSING_TAXES, BK_HOUSING_TYPES, BK_INCOME_LIFE, BK_INCOME_QUAKE, BK_INCOME_WIDOW, type BkHousingDeal, type BkHousingPart, type BkHousingTax, type BkHousingType, type BkIncomeHousing, type BkIncomeRelative, type BkIncomeWidow } from '@m2office/shared';
import { housingRow } from '../law/housing-loan.js';
import { BS_ASSETS, BS_LIABILITIES } from '../sole-statement.js';
import { codeOf, dayOfNode, joined, kid, monthOfNode, numberOf, parseXml, readForms, textOf, yearOfNode, type ReadForms, type ReadItem, type XmlNode } from './etax-read.js';
import { INCOME_PROCEDURE, PRIOR_FORMS, PRIOR_OLDEST, PRIOR_STATEMENT } from './income-forms.js';
import { words } from './income-proofs.js';
import { assetsOf, balanceOf, boxesOf, emptyPrior, monthsOf, paidNames, policyNames, remind, type PriorAsset, type PriorReturn } from './prior-return.js';

const NAMES: Record<string, string> = { KOA020: '申告書', KOA210: '青色申告決算書', KOA110: '収支内訳書', KOB130: '住宅ローン控除の明細書', KOB200: '寄附の明細書', KOB920: '寄附の明細書', KOB930: '寄附の明細書', KOE040: '保険料の明細', KOE070: '寄附の明細', KOE080: '住宅ローンの残高の明細' };
/** 事業・給与・年金のほかの収入の欄。 */
const OTHER_INCOMES: [string, string][] = [['イ', '農業の収入'], ['ウ', '不動産の収入'], ['エ', '配当の収入'], ['キ', '副業（業務の雑所得）の収入'], ['ク', 'そのほかの雑所得の収入'], ['ケ', '資産を売った収入'], ['コ', '資産を売った収入'], ['サ', '一時の収入']];

const say = (n: XmlNode | undefined, max: number): string => words(textOf(n), max);
const on = (n: XmlNode | undefined): boolean => !!n && codeOf(n) !== '';
/** くり返しの行を、ページをまたいで 1 つに並べる。 */
const rows = (pages: readonly ReadItem[] | undefined, name: string): ReadItem[] => (pages ?? []).flatMap((p) => p.many[name] ?? []);
const yen = (n: XmlNode | undefined): number => numberOf(n) ?? 0;

/**
 * e-Tax のデータを読む。
 *
 * @param statementOnly 決算書だけを読むか（帳簿の担当が渡したとき）。申告書の欄は、表に入れないので触れもしない
 */
export function readPriorXtx(bytes: Uint8Array, statementOnly = false): { error: string } | (PriorReturn & { year: number }) {
  const root = parseXml(bytes);
  const body = root?.kids.find((k) => k.tag === INCOME_PROCEDURE.procedure);
  const contents = kid(body, 'CONTENTS');
  if (!contents) return { error: root?.tag === 'DATA' ? 'これは、所得税の確定申告のデータではありません。確定申告のデータ（.xtx）を選んでください' : 'e-Tax のデータとして読めませんでした。e-Tax か申告のソフトで保存したファイル（.xtx）を選んでください' };
  const it = new Map((kid(contents, 'IT')?.kids ?? []).map((n) => [n.attrs['ID'] ?? n.tag, n]));
  const year = yearOfNode(it.get('NENBUN'));
  if (!year) return { error: '何年分の申告のデータかを読めませんでした' };
  const f = readForms(statementOnly ? PRIOR_STATEMENT : PRIOR_FORMS, contents, PRIOR_OLDEST);
  const out = emptyPrior();
  out.name = say(it.get('NOZEISHA_NM'), 30);
  for (const form of new Set(f.refused)) out.skipped.push(`${NAMES[form] ?? form}: 様式の版が違うため、読めません`);
  if (f.found.length === 0) out.skipped.push(statementOnly ? '決算書が入っていません' : '申告書も決算書も入っていません');
  statement(out, f, year);
  if (!statementOnly && f.found.includes('KOA020')) application(out, f, year, it, contents);
  return { ...out, year };
}

function application(out: PriorReturn, f: ReadForms, year: number, it: ReadonlyMap<string, XmlNode>, contents: XmlNode): void {
  const a = out.answers;
  const box = (no: string) => numberOf(f.one[`b:${no}`]);
  const second = f.many['second'] ?? [];
  const first = second[0]?.one ?? {};
  out.filer = { name: out.name, nameKana: say(it.get('NOZEISHA_NM_KN'), 60), postalCode: joined(it.get('NOZEISHA_ZIP')), address: say(it.get('NOZEISHA_ADR'), 100), phone: joined(it.get('NOZEISHA_TEL')), taxOffice: textOf(kid(it.get('ZEIMUSHO'), 'zeimusho_CD')) };
  a.birthDate = dayOfNode(it.get('BIRTHDAY'));
  a.job = say(it.get('SHOKUGYO'), 20);
  a.shop = say(it.get('NOZEISHA_YAGO'), 30);
  a.disability = on(first['special']) ? 'special' : on(first['disabled']) ? 'general' : 'none';
  a.widow = on(first['singleParent']) ? 'single-parent' : on(first['widow']) ? 'widow' : 'none';
  a.widowBy = a.widow === 'widow' ? (Object.keys(BK_INCOME_WIDOW) as BkIncomeWidow[])[Number(codeOf(first['widowBy'])) - 1] ?? null : null;
  a.resident = codeOf(first['resident']) === '1' ? 'salary' : 'self';
  a.otherOffice = rows(second, 'moves').some((m) => on(m.one['office']));

  // ---- 家族 ----
  const homes = new Map(rows(second, 'aparts').map((x) => [say(x.one['name'], 30), say(x.one['address'], 60)]));
  const one = (x: ReadItem['one'], k: { name: string; birth: string; disabled: string; special: string; apart: string }, relation: string): BkIncomeRelative => {
    const [name, apart] = [say(x[k.name], 30), on(x[k.apart])];
    return { name, relation, birthDate: dayOfNode(x[k.birth]), pay: null, pension: 0, other: 0, disability: on(x[k.special]) ? 'special' : on(x[k.disabled]) ? 'general' : 'none', cohabiting: !apart, address: apart ? homes.get(name) ?? '' : '' };
  };
  a.spouse = textOf(first['spouse']) ? one(first, { name: 'spouse', birth: 'spouseBirth', disabled: 'spouseDisabled', special: 'spouseSpecial', apart: 'spouseApart' }, '配偶者') : null;
  a.relatives = rows(second, 'relatives').filter((r) => textOf(r.one['name'])).map((r) => one(r.one, { name: 'name', birth: 'birth', disabled: 'disabled', special: 'special', apart: 'apart' }, say(r.one['relation'], 10)));
  a.workers = rows(second, 'workers').filter((w) => textOf(w.one['name'])).map((w) => ({ name: say(w.one['name'], 40), birthDate: dayOfNode(w.one['birth']), months: 0, amount: null }));

  // ---- 保険料と、支払った相手 ----
  const insured = f.many['insurance'] ?? [];
  const names = [...rows(insured, 'social'), ...rows(second, 'social')].map((s) => say(s.one['name'], 20));
  const sums = insured.flatMap((p) => Object.keys(p.one));
  paidNames(out, [...names, ...(sums.includes('mutual') ? ['小規模企業共済'] : []), ...(sums.includes('ideco') ? ['確定拠出年金'] : []), ...(sums.includes('disabled') ? ['心身障害者扶養共済'] : [])]);
  const kinds = [...Object.keys(BK_INCOME_LIFE), ...Object.keys(BK_INCOME_QUAKE)];
  policyNames(out, kinds.flatMap((kind) => rows(insured, kind).map((r) => ({ kind, company: say(r.one['company'], 30) }))));
  const incomes = rows(second, 'incomes').map((r) => ({ kind: textOf(r.one['kind']), name: say(r.one['name'], 80), address: say(r.one['address'], 60) }));
  a.payers = incomes.filter((r) => r.kind.startsWith('事業') && r.name && r.address).map((r) => ({ party: r.name, address: r.address, withheld: null }));

  // ---- 赤字と住宅ローン控除 ----
  const fourth = (f.many['fourth'] ?? [])[1]?.one ?? (f.many['fourth'] ?? [])[0]?.one ?? {};
  a.losses = ([[year - 2, fourth['next2']], [year - 1, fourth['next1']], [year, fourth['blueLoss']]] as const).map(([y, n]) => ({ year: y, amount: Math.abs(yen(n)) })).filter((l) => l.amount > 0);
  const home = (f.many['housing'] ?? [])[0];
  const loan = (box('35') ?? 0) > 0;
  if (home && loan) housing(out, home, f.many['loans'] ?? []);

  boxesOf(out, year, { taxable: box('31') ?? 0, base: box('44') ?? 0, surtax: box('45') ?? 0, total: box('46') ?? 0, due: box('50') ?? 0, blue: box('59') });
  const gifts = [...rows(f.many['gifts'], 'gifts'), ...rows(f.many['party'], 'gifts'), ...rows(f.many['npo'], 'gifts'), ...rows(f.many['public'], 'gifts')].map((g) => say(g.one['name'], 40));
  const form = contents.kids.find((k) => k.tag === 'KOA020');
  remind(out, {
    salaries: incomes.filter((r) => r.kind.includes('給与')).map((r) => r.name), pensions: incomes.filter((r) => r.kind.includes('年金')).map((r) => r.name),
    gifts: gifts.length > 0 ? gifts : (box('29') ?? 0) > 0 ? [say(first['giftName'], 40)] : [], medical: (box('28') ?? 0) > 0,
    insured: ((box('15') ?? 0) > 0 && (a.life ?? []).length === 0) || ((box('16') ?? 0) > 0 && (a.earthquake ?? []).length === 0), housing: loan && !home,
    incomes: [...new Set([...OTHER_INCOMES.filter(([k]) => (box(k) ?? 0) !== 0).map(([, label]) => label), ...(form?.kids.some((k) => k.tag === 'KOA020-3') ? ['土地や株などの、分けて計算する収入'] : [])])],
  });
}

/** 計算明細書の、家か土地の欄。 */
const partOf = (x: ReadItem['one'], k: [price: string, subsidy: string, gift: string, area: string, living: string, top: string, bottom: string]): BkHousingPart => {
  const [price, subsidy, gift, area, living, top, bottom] = k.map((n) => yen(x[n])) as [number, number, number, number, number, number, number];
  return { price, subsidy, gift, area, living, share: top > 0 && top <= bottom ? [top, bottom] : [...BK_HOUSING_PART.share] };
};

/** 控除額を書いた欄から、家の種類・買い方・特例を逆に引く。1 つに決まらないものは空けておき、画面で聞く。 */
function housing(out: PriorReturn, item: ReadItem, loans: readonly ReadItem[]): void {
  const x = item.one;
  const hard = (why: string) => { (out.answers.specials ??= []).push('housing'); out.check.push(`前の年の住宅ローン控除に、${why}があります。この住宅ローン控除のある申告書は、まだ作れません`); };
  const movedIn = dayOfNode(x['movedIn']);
  const contractedOn = dayOfNode(x['contractedOn']);
  const box = Object.keys(x).find((k) => /^HA[QS]\d{5}$/.test(k) && yen(x[k]) > 0);
  if (['house', 'land', 'both'].some((k) => { const n = numberOf(x[`${k}Duty`]); return n !== null && n > 0 && n < 100; })) return hard('連帯債務');
  if (!box || !movedIn) return hard('増改築など、読み取れない種類');
  const tax: BkHousingTax | null = on(x['taxTen']) ? 'ten' : on(x['taxEight']) ? 'eight' : on(x['taxNone']) ? 'none' : null;
  // 買い方の番号は、住み始めた年で意味が違う（書くときの `housingForm` と対にする）
  const code = Number(codeOf(x['deal']));
  const [before, old] = [movedIn < '2023-01-01', movedIn < '2022-01-01'];
  const codes: Record<BkHousingDeal, number> = { build: 1, new: before ? 2 : 1, resale: old ? 2 : 3, used: old ? 2 : 4 };
  const fits = (Object.keys(BK_HOUSING_TYPES) as BkHousingType[]).flatMap((type) => (Object.keys(BK_HOUSING_DEALS) as BkHousingDeal[]).filter((d) => !code || codes[d] === code)
    .flatMap((deal) => (tax ? [tax] : Object.keys(BK_HOUSING_TAXES) as BkHousingTax[]).flatMap((t) => [false, true].map((young) => ({ type, deal, tax: t, young })))))
    .filter((c) => housingRow({ ...BK_HOUSING_BLANK, ...c, movedIn, contractedOn })?.box === box);
  const only = <T>(list: T[]): T | null => (new Set(list).size === 1 ? list[0]! : null);
  const h: BkIncomeHousing = {
    ...BK_HOUSING_BLANK, movedIn, contractedOn, tax, type: only(fits.map((c) => c.type)), deal: only(fits.map((c) => c.deal)), young: fits.length > 0 && fits.every((c) => c.young),
    house: partOf(x, ['price', 'subsidy', 'gift', 'area', 'living', 'top', 'bottom']), land: yen(x['landArea']) > 0 ? partOf(x, ['landPrice', 'landSubsidy', 'landGift', 'landArea', 'landLiving', 'landTop', 'landBottom']) : null,
    owners: [1, 2].map((n) => ({ name: say(x[`owner${n}`], 30), kana: say(x[`kana${n}`], 30) })).filter((o) => o.name && o.name.replace(/\s/g, '') !== out.name.replace(/\s/g, '')),
    loans: loans.map(({ one: l }) => ({
      scope: on(l['house']) ? 'house' as const : on(l['land']) ? 'land' as const : 'both' as const, lender: say(l['lender'], 30), address: say(l['address'], 60), original: yen(l['original']), borrowedOn: dayOfNode(l['borrowedOn']), from: monthOfNode(l['from']) ?? '', to: monthOfNode(l['to']) ?? '',
      balance: null, certifiedOn: null, refinanced: null, direct: false,
    })).filter((l) => l.lender),
  };
  out.answers.housing = h;
  if (on(x['direct'])) out.check.push('住宅ローンに、銀行が残高を税務署に直接知らせるものがあります。「住宅ローン」で、そのローンを足してください');
  else if (h.loans.length === 0) out.check.push('住宅ローンの銀行は、データに入っていませんでした。銀行の残高の証明書を読み込むと入ります');
  else if (loans.reduce((n, l) => n + yen(l.one['balance']), 0) !== ['house', 'land', 'both'].reduce((n, k) => n + yen(x[`${k}Balance`]), 0)) out.check.push('住宅ローンの残高の一部だけが、控除の対象になっています。借り換えたローンなら、「借り換えたときの、前の残高」を入れてください');
}

function statement(out: PriorReturn, f: ReadForms, year: number): void {
  const blue = f.found.includes('KOA210');
  if (!blue && !f.found.includes('KOA110')) return;
  const s = out.statement;
  s.filing = blue ? 'blue' : 'white';
  const pages = f.many[blue ? 'blue3' : 'white2'] ?? [];
  const assets = rows(pages, 'assets').map((r): PriorAsset => ({
    name: say(r.one['name'], 80), acquired: monthOfNode(r.one['acquired']), cost: yen(r.one['cost']), method: textOf(r.one['method']), life: numberOf(r.one['life']), pct: numberOf(r.one['pct']), left: yen(r.one['left']), note: textOf(r.one['note']),
  }));
  // 合計の欄は、続きのページがあっても 1 枚目に全部の合計を書く。空なら、残りは無い
  s.assets = assetsOf(out, assets, yen(pages[0]?.one['left']));
  if (!blue) return;
  const m = (f.many['blue2'] ?? [])[0]?.one;
  if (m) s.history = monthsOf(out, year, { sales: Array.from({ length: 12 }, (_, n) => yen(m[`sales${n + 1}`])), purchase: Array.from({ length: 12 }, (_, n) => yen(m[`purchase${n + 1}`])), misc: yen(m['home']) + yen(m['misc']), salesTotal: yen(m['sales']), purchaseTotal: yen(m['purchase']) });
  const v = (k: string) => yen(f.one[`s:${k}`]);
  const more = (k: string) => (f.many[k] ?? []).map((r) => ({ name: say(r.one['name'], 40), amount: yen(r.one['close']) })).filter((r) => r.name || r.amount !== 0);
  s.balance = balanceOf(out, {
    assets: [...BS_ASSETS.map((x, n) => ({ name: x.label, amount: v(`ac${n}`) })), ...more('moreAssets')], debts: [...BS_LIABILITIES.map((x, n) => ({ name: x.label, amount: v(`dc${n}`) })), ...more('moreDebts1'), ...more('moreDebts2'), { name: '貸倒引当金', amount: v('allow') }],
    draw: v('draw'), loan: v('loan'), capital: v('capital'), before: v('before'), assetTotal: v('acSum'), debtTotal: v('dcSum'),
  });
}
