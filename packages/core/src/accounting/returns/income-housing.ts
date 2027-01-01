/**
 * @file 住宅ローン控除（2 年目から）の計算（仕様書 第61.22.2節、ADR-0240）。「住宅借入金等特別控除額の計算明細書」の順に、欄の値を作る。副作用を持たない。
 *
 * 1 年目・増改築・連帯債務・2 つの控除の重なり・災害で住めなくなった家は扱わない（答えの「当てはまるもの」で先に止める）。
 */

import { bkHousingAsksContract, bkHousingAsksTax, type BkHousingPart, type BkHousingScope, type BkIncomeHousing } from '@m2office/shared';
import { HOUSING_SMALL, housingRow, type HousingRow } from '../law/housing-loan.js';

/** 家か土地の、代金の欄（計算明細書の 2 と 4）。 */
export interface HousingPrice {
  /** 補助金を引いた代金 */
  net: number;
  /** 本人の持分の額・贈与の特例の額・控除に使う額（②・③・④） */
  mine: number;
  gift: number;
  own: number;
  /** 住まいに使う割合（%。小数第 1 位まで。90% 以上は 100） */
  living: number;
}

/** ローンの残高の列（計算明細書の 7。家だけ・土地だけ・両方）。 */
export interface HousingColumn {
  /** ⑤ 残高・⑧ 代金と比べて少ない方・⑩ 住まいの分 */
  balance: number;
  lower: number;
  amount: number;
  /** ⑨ 割合。家と土地で割合が違う「両方」の列では書かない（`null`） */
  living: number | null;
}

/** 計算の結果。 */
export interface HousingResult {
  row: HousingRow;
  house: HousingPrice;
  land: HousingPrice | null;
  /** 家と土地の、控除に使う額の合計（④ の Ⓒ） */
  own: number;
  columns: Partial<Record<BkHousingScope, HousingColumn>>;
  /** ⑪ 残高の合計と、⑫ 控除額（100 円未満は切り捨て） */
  balance: number;
  amount: number;
}

/** 住まいに使う割合。小数第 2 位を切り上げ、90% 以上は全部とみる（措置法通達 41-29）。 */
export function livingPercent(p: Pick<BkHousingPart, 'area' | 'living'>): number {
  if (p.area <= 0) return 0;
  // 面積は小数第 2 位まで。整数にしてから割り、小数の誤差で切り上がらないようにする
  const per = Math.ceil((Math.round(p.living * 100) * 1000) / Math.round(p.area * 100)) / 10;
  return per >= 90 ? 100 : per;
}

const percentOf = (n: number, per: number): number => Math.floor((n * Math.round(per * 10)) / 1000);

function priceOf(p: BkHousingPart): HousingPrice {
  const net = Math.max(0, p.price - p.subsidy);
  const mine = Math.floor((net * p.share[0]) / p.share[1]);
  return { net, mine, gift: p.gift, own: Math.max(0, mine - p.gift), living: livingPercent(p) };
}

/** 借り換えて、新しいローンが前の残高より多いときは、前の残高の分だけを対象にする。 */
export function housingBalance(l: BkIncomeHousing['loans'][number]): number {
  const n = l.balance ?? 0;
  return l.refinanced !== null && l.original > l.refinanced && l.original > 0 ? Math.floor((n * l.refinanced) / l.original) : n;
}

/** 控除を受ける年が、住み始めてから何年目か。 */
export const housingYear = (h: Pick<BkIncomeHousing, 'movedIn'>, year: number): number => (h.movedIn ? year - Number(h.movedIn.slice(0, 4)) + 1 : 0);

/**
 * 控除額を計算する。
 *
 * @returns 答えが足りないか、控除の年数を過ぎていれば `null`
 */
export function calcHousing(h: BkIncomeHousing, year: number): HousingResult | null {
  const row = housingRow(h);
  const nth = housingYear(h, year);
  if (!row || nth < 2 || nth > row.years) return null;
  const house = priceOf(h.house);
  const land = h.land ? priceOf(h.land) : null;
  const own = house.own + (land?.own ?? 0);
  const columns: HousingResult['columns'] = {};
  for (const scope of ['house', 'land', 'both'] as const) {
    const balance = h.loans.filter((l) => l.scope === scope).reduce((n, l) => n + housingBalance(l), 0);
    if (balance === 0) continue;
    const lower = Math.min(scope === 'house' ? house.own : scope === 'land' ? land?.own ?? 0 : own, balance);
    const living = scope === 'house' ? house.living : scope === 'land' ? land?.living ?? 0 : !land || land.living === house.living ? house.living : null;
    // 家と土地で割合が違えば、残高を代金で分けてから、それぞれの割合を掛ける
    const split = (p: HousingPrice | null) => (p && own > 0 ? Math.floor((lower * p.own) / own) : 0);
    columns[scope] = { balance, lower, living, amount: living !== null ? percentOf(lower, living) : percentOf(split(house), house.living) + percentOf(split(land), land!.living) };
  }
  const balance = Object.values(columns).reduce((n, c) => n + c.amount, 0);
  return { row, house, land, own, columns, balance, amount: Math.floor((Math.min(balance, row.limit) * row.perMille) / 1000 / 100) * 100 };
}

/** 合計所得が上限を超えて、その年は受けられないか。超えていれば、上限の額。 */
export function housingOver(h: BkIncomeHousing, row: HousingRow, income: number): number | null {
  const cap = h.house.area < HOUSING_SMALL.area ? HOUSING_SMALL.income : row.income;
  return income > cap ? cap : null;
}

/** 計算明細書を作るのに足りない答えと、作れないわけ。 */
export function housingTodo(h: BkIncomeHousing, year: number): string[] {
  const nth = housingYear(h, year);
  if (!h.movedIn) return ['住宅ローン控除の、住み始めた日を入れてください'];
  if (nth < 2) return ['住宅ローン控除の 1 年目の申告は、まだ作れません。国税庁の確定申告書等作成コーナーで作ってください'];
  const lack = [
    ...(h.type ? [] : ['家の種類（認定住宅など）']), ...(h.deal ? [] : ['家の買い方（新築・中古など）']), ...(!h.tax && bkHousingAsksTax(h) ? ['代金の消費税の率'] : []), ...(!h.contractedOn && bkHousingAsksContract(h) && h.tax === 'ten' ? ['契約の日'] : []),
    ...(h.house.price > 0 ? [] : ['家の代金']), ...(h.house.area > 0 && h.house.living > 0 ? [] : ['家の広さと、住まいに使う広さ']), ...(h.land && h.land.price === 0 ? ['土地の代金'] : []), ...(h.land && (h.land.area <= 0 || h.land.living <= 0) ? ['土地の広さと、住まいに使う広さ'] : []),
  ];
  const out = lack.length > 0 ? [`住宅ローン控除の、${lack.join('・')}を入れてください`] : [];
  const parts = [h.house, ...(h.land ? [h.land] : [])];
  if (parts.some((p) => p.living > p.area)) out.push('住宅ローン控除の、住まいに使う広さが、全体の広さより大きくなっています');
  else if (h.house.area > 0 && h.house.living * 2 < h.house.area) out.push('住まいに使う広さが家の半分に足りないと、住宅ローン控除は受けられません。広さを確かめてください');
  if (h.house.area > 0 && h.house.area < HOUSING_SMALL.min) out.push('家の広さが 40 平方メートルに足りないと、住宅ローン控除は受けられません。登記の広さを確かめてください');
  if (parts.some((p) => p.share[0] !== p.share[1]) && h.owners.every((o) => !o.name)) out.push('家を一緒に持っている人の名前を入れてください');
  if (h.loans.length === 0) out.push('住宅ローンの、借りた銀行と年末の残高を入れてください');
  for (const l of h.loans) {
    const no = [...(l.lender ? [] : ['銀行の名前']), ...(l.direct || l.address ? [] : ['銀行の所在地']), ...(l.original > 0 ? [] : ['はじめに借りた額']), ...(l.borrowedOn ? [] : ['借りた日']), ...(l.direct || (l.from && l.to) ? [] : ['返す期間']), ...(l.balance === null ? [`${year} 年 12 月 31 日の残高`] : []), ...(l.direct || l.certifiedOn ? [] : ['残高の証明書の日付'])];
    if (no.length > 0) out.push(`住宅ローン${l.lender ? `（${l.lender}）` : ''}の、${no.join('・')}を入れてください`);
    if (l.scope === 'land' && !h.land) out.push('土地のローンがあります。土地の代金と広さも入れてください');
  }
  if (lack.length === 0 && !housingRow(h)) out.push('この年に住み始めた家の住宅ローン控除は、計算できません。住み始めた日と、家の買い方を確かめてください');
  else if (lack.length === 0 && nth > housingRow(h)!.years) out.push(`住宅ローン控除を受けられる ${housingRow(h)!.years} 年が過ぎています。「住宅ローン」から外してください`);
  return [...new Set(out)];
}
