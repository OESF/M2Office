/**
 * @file 住宅ローン控除の書類（税務署の控除証明書・前の年の計算明細書・銀行の年末残高の証明書）から読んだことを、確定申告の答えに入れる（仕様書 第61.22.2節、ADR-0240）。
 *
 * AI は書いてある文字を写すだけ。ここでは、空いている答えだけを埋め、もう入っている答えと違えば、変えずに伝える。推測で埋めない。副作用を持たない。
 */

import { BK_HOUSING_BLANK, BK_HOUSING_DEALS, BK_HOUSING_LOAN, BK_HOUSING_PART, BK_HOUSING_SCOPES, BK_HOUSING_TYPES, BK_INCOME_LIMITS, type BkHousingLoan, type BkHousingPart, type BkIncomeHousing } from '@m2office/shared';
import { parseDate, sameParty } from '../statement.js';

/** 読む口。額と言葉の確かめ方は、ほかの書類と同じにする。 */
export interface HousingReaders {
  money: (v: unknown) => number | null;
  words: (v: unknown, max: number) => string;
}

/** 入れた結果。`skip` なら、何も変えていない。 */
export type HousingRead = { housing: BkIncomeHousing; done: string; check: string[] } | { skip: string };

/** 推論に伝える、2 種類の書類の項目。 */
export const HOUSING_PROMPT = [
  '- "housing_detail"（税務署が出す「住宅借入金等特別控除証明書」か「年末調整のための住宅借入金等特別控除証明書」、前の年の「住宅借入金等特別控除額の計算明細書」の控え）: "name" 氏名、"movedIn" 居住開始年月日、"contractedOn" 契約日、"houseType" は "certified"（認定住宅・長期優良・低炭素）・"zeh"（ZEH 水準省エネ住宅）・"energy"（省エネ基準適合住宅）・"other"（そのほかの住宅と書いてある）、"deal" は "build"（新築・注文住宅）・"new"（新築住宅の購入）・"resale"（買取再販）・"used"（中古・既存住宅）、"taxRate" 家屋の代金の消費税の率（"10"・"8"・"5"・"0"）、"young" 特例対象個人に当てはまると書いてあれば true、"joint" 連帯債務者の名前か、100% より小さい連帯債務の負担割合が書いてあれば true（見出しだけで中身が空なら false）、"extensionCost" 増改築等の費用の額の欄に書いてある額（欄が無いか空なら null。題名の「（特定増改築等）」や見出しはどの書類にも印刷してあるので、額には数えない）、"house" と "land" にそれぞれ {"price" 補助金を引く前の代金、"subsidy" 補助金、"net" 取得対価の額、"gift" 贈与の特例を受けた額、"area" 総（床）面積、"living" 居住用部分の面積、"share" 共有持分（"3/4" の形。書いてなければ null）}。土地のことが書いてなければ "land" は null',
  '- "housing_balance"（住宅取得資金に係る借入金の年末残高等証明書）: "name" 住宅取得資金の借入れ等をしている者の氏名、"year" 年末残高の日の年、"lender" 銀行などの名称、"address" その所在地、"scope" は内訳が "house"（住宅のみ）・"land"（土地等のみ）・"both"（住宅及び土地等）、"balance" 年末残高（予定額も同じ）、"original" 当初金額、"borrowedOn" 当初金額の年月日、"from" と "to" 償還期間の始まりと終わり（年月）、"certifiedOn" 証明書の日付、"joint" 連帯債務者の名前があれば true',
];

const area = (v: unknown): number => { const n = Number(String(v ?? '').normalize('NFKC').replace(/[,㎡m²平方メートル\s]/g, '')); return Number.isFinite(n) && n > 0 && n < 1_000_000 ? Math.round(n * 100) / 100 : 0; };
const pick = <K extends string>(options: Record<K, string>, v: unknown): K | null => (typeof v === 'string' && Object.hasOwn(options, v) ? v as K : null);
/**
 * 住み始めた日を読む。源泉徴収票の欄には元号が無く「6 年 5 月 20 日」とだけ書いてある。
 * 控除を受けられるのは平成 29 年（2017 年）からなので、20 年より大きければ平成、小さければ令和とする。
 */
export const housingDay = (v: unknown): string | null => {
  const m = /^(\d{1,2})\s?[年./-]\s?(\d{1,2})\s?[月./-]\s?(\d{1,2})\s?日?$/.exec(String(v ?? '').normalize('NFKC').trim());
  return m ? parseDate(`${Number(m[1]) > 20 ? '平成' : '令和'}${m[1]}年${m[2]}月${m[3]}日`) : parseDate(v);
};
/** 「令和5年5月」を `2023-05` にする。日まで書いてあってもよい。 */
const month = (v: unknown): string => (parseDate(v) ?? parseDate(`${String(v ?? '').replace(/月.*$/, '')}月1日`))?.slice(0, 7) ?? '';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function shareOf(v: unknown): [number, number] | null {
  const m = /^\s*(\d{1,8})\s*\/\s*(\d{1,8})\s*$/.exec(String(v ?? '').normalize('NFKC'));
  const [n, d] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
  return n > 0 && n <= d ? [n, d] : null;
}

/** 空いている答えだけを埋める。もう入っている答えと違うものは、その名前を `odd` に足す。 */
function fill<T extends object>(now: T, read: Partial<{ [K in keyof T]: T[K] | null }>, blank: T, labels: Partial<Record<keyof T, string>>, odd: string[]): T {
  const out = { ...now };
  for (const k of Object.keys(read) as (keyof T)[]) {
    const v = read[k];
    if (v === null || v === undefined || v === '' || v === 0) continue;
    if (JSON.stringify(now[k]) === JSON.stringify(blank[k])) out[k] = v as T[keyof T];
    else if (JSON.stringify(now[k]) !== JSON.stringify(v) && labels[k]) odd.push(labels[k]!);
  }
  return out;
}

/** 控除証明書か、前の年の計算明細書を入れる。住み始めた日と家のことは年が変わっても同じなので、何年分の書類でもよい。 */
export function readHousingDetail(cur: BkIncomeHousing | null, d: Record<string, unknown>, r: HousingReaders): HousingRead {
  const movedIn = housingDay(d['movedIn']);
  const part = (v: unknown, now: BkHousingPart, of: string): BkHousingPart => {
    const p = isObj(v) ? v : {};
    const subsidy = r.money(p['subsidy']);
    const price = r.money(p['price']) || (r.money(p['net']) ?? 0) + (subsidy ?? 0);
    return fill(now, { price, subsidy, gift: r.money(p['gift']), area: area(p['area']), living: area(p['living']), share: shareOf(p['share']) }, BK_HOUSING_PART, { price: `${of}の代金`, area: `${of}の広さ`, living: `${of}の住まいの広さ`, share: `${of}の持分` }, odd);
  };
  const odd: string[] = [];
  if (!movedIn) return { skip: '住み始めた日を読めませんでした。撮り直すか、手で入れてください' };
  const base = cur ?? { ...BK_HOUSING_BLANK, loans: [] };
  const rate = String(d['taxRate'] ?? '').normalize('NFKC').replace(/\D/g, '');
  const next = fill(base, { movedIn, contractedOn: parseDate(d['contractedOn']), type: pick(BK_HOUSING_TYPES, d['houseType']), deal: pick(BK_HOUSING_DEALS, d['deal']), tax: rate === '10' ? 'ten' : rate === '8' ? 'eight' : rate === '5' || rate === '0' ? 'none' : null }, BK_HOUSING_BLANK, { movedIn: '住み始めた日', type: '家の種類', deal: '家の買い方', tax: '消費税の率' }, odd);
  const house = part(d['house'], base.house, '家');
  const land = isObj(d['land']) && (r.money(d['land']['price']) || r.money(d['land']['net'])) ? part(d['land'], base.land ?? BK_HOUSING_PART, '土地') : base.land;
  const housing: BkIncomeHousing = { ...next, young: base.young || d['young'] === true, house, land };
  const say = [`${movedIn} に住み始めた`, housing.type ? BK_HOUSING_TYPES[housing.type] : '', house.price > 0 ? `家 ${house.price.toLocaleString('ja-JP')} 円` : '', land && land.price > 0 ? `土地 ${land.price.toLocaleString('ja-JP')} 円` : ''].filter(Boolean).join('・');
  const lack = [...(housing.type ? [] : ['家の種類']), ...(housing.deal ? [] : ['家の買い方']), ...(house.price > 0 ? [] : ['家の代金']), ...(house.area > 0 && house.living > 0 ? [] : ['家の広さ'])];
  return { housing, done: say, check: [...(odd.length > 0 ? [`${odd.join('・')}が、もう入っている答えと違います。入っている方を残しました`] : []), ...(lack.length > 0 ? [`${lack.join('・')}は、書類から読めませんでした。手で入れてください`] : [])] };
}

/** 年末の残高の証明書を入れる。同じ銀行のローンがあれば、その年の残高を埋める。 */
export function readHousingBalance(cur: BkIncomeHousing | null, d: Record<string, unknown>, r: HousingReaders): HousingRead {
  const [balance, lender, original] = [r.money(d['balance']), r.words(d['lender'], 30), r.money(d['original']) ?? 0];
  if (!balance || !lender || (original > 0 && balance > original)) return { skip: '銀行の名前か年末の残高を読めませんでした。撮り直すか、手で入れてください' };
  const base = cur ?? { ...BK_HOUSING_BLANK, loans: [] };
  // まだ何も入れていない行は、初めの 1 つとして使う
  const loans = base.loans.filter((l) => l.lender || l.original > 0 || l.balance !== null);
  const scope = pick(BK_HOUSING_SCOPES, d['scope']);
  const read: Partial<BkHousingLoan> = { address: r.words(d['address'], 60), original, borrowedOn: parseDate(d['borrowedOn']), from: month(d['from']), to: month(d['to']) };
  const hits = loans.filter((l) => sameParty(l.lender, lender) && (l.original === 0 || original === 0 || l.original === original) && (!scope || l.scope === scope || l.original === 0));
  if (hits.length > 1) return { skip: `${lender}のローンが ${hits.length} つあります。どれの残高かが分からないので、手で入れてください` };
  const yen = `${balance.toLocaleString('ja-JP')} 円`;
  const [old] = hits;
  if (old && old.balance === balance) return { skip: `残高 ${yen}は、もう入っています` };
  if (old && old.balance !== null) return { skip: `残高は、もう ${old.balance.toLocaleString('ja-JP')} 円と入っています。直すなら、手で入れてください` };
  if (!old && loans.length >= BK_INCOME_LIMITS.loans) return { skip: `入れられる数（${BK_INCOME_LIMITS.loans}）を超えました` };
  const odd: string[] = [];
  const filled = fill(old ?? { ...BK_HOUSING_LOAN, lender, scope: scope ?? (base.land ? 'both' : 'house') }, read, BK_HOUSING_LOAN, { original: 'はじめに借りた額', from: '返す期間', to: '返す期間' }, odd);
  const loan: BkHousingLoan = { ...filled, balance, certifiedOn: parseDate(d['certifiedOn']) };
  const check = [
    ...(odd.length > 0 ? [`${lender}の${[...new Set(odd)].join('・')}が、もう入っている答えと違います。入っている方を残しました`] : []),
    ...(!scope && !old ? [`${lender}のローンが、家と土地のどちらの分かを読めませんでした。「${BK_HOUSING_SCOPES[loan.scope]}」で入れたので、確かめてください`] : []),
    ...(loan.refinanced === null && old === undefined && loans.length > 0 ? ['借り換えたローンなら、前のローンを消し、借り換えたときの前の残高を入れてください'] : []),
  ];
  return { housing: { ...base, loans: old ? loans.map((l) => (l === old ? loan : l)) : [...loans, loan] }, done: `${lender} 年末の残高 ${yen}`, check };
}
