/**
 * @file 税の質問のうち、計算の付くもの（仕様書 第58.22.3節、ADR-0186）。
 *
 * AI が質問から読み取った値（{@link TaxValues}）を受け取り、結論・条件・額・することを、決まったプログラムが作る。
 * 足りない値は聞く。**推測で埋めない。** 率と境目は法令の表（`law/small-taxes.ts`）だけにあり、使った決まりの文を {@link TaxCalc.rules} で返す。
 */

import {
  BK_DEP_LABELS, BK_MEASURES, bkFiscalYear, bkMonthEnd, bkShiftMonth,
  type BkAsset, type BkAssetKind, type BkDepMethod, type BkMeasure, type BkMeasureId, type BkTaxAsk, type BkTaxCase, type BkTaxHelp, type BkTaxOption, type BkTaxTopic, type BkWatchKind,
} from '@m2office/shared';
import { assetOptions, assetYear, statutoryMethod } from './assets.js';
import { FOOD_OFF_NEXT, bonusDue, eveOfNextYear, isFoodYear } from './deadlines.js';
import { FOOD_CUT } from './law/deadlines.js';
import { PLANNED_CHANGES } from './law/measures.js';
import { DINING_PER_PERSON, REPAIR, RULE_QUOTES, STAMP, STAMP_CUT, WITHHOLDING, stampOf, type RuleQuote } from './law/small-taxes.js';
import { nextOpenDay } from './returns/books.js';
import { officerExcess } from './tax-estimate.js';

/** 質問から読み取った値。無いものは聞く。 */
export type TaxValues = Record<string, string | number | boolean>;

/** 帳簿から分かる、会社の事実と計算。 */
export interface TaxCompany {
  today: string;
  /** 会社の正式な名前（法人の種類で、領収書の印紙が変わる） */
  name: string;
  /** 年度（月）と、年度の始まりの月 */
  from: string;
  to: string;
  startMonth: number;
  /** 税抜で記帳しているか・消費税を納める会社か・払った消費税を引けるか（本則） */
  excluded: boolean;
  taxable: boolean;
  general: boolean;
  employees: number | null;
  /** 少額の特例の、この年度の残りの枠 */
  specialLeft: number;
  /** 今年の交際費の合計と上限 */
  entertainment: { total: number; limit: number };
  /** 利益が `pretax` だけ動いたときの、今年の税の増減。出せなければ `null`。`booked` はもう費用に入っている額 */
  effect: (pretax: number, booked?: number) => number | null;
  /** 税額を出せないわけ */
  taxStop: string;
  /** 見込みの比べ（第58.21節）。`measure` の質問だけ */
  measures: BkMeasure[];
  /** 買った物の種類と耐用年数。決められなければ `null` */
  asset: { kind: BkAssetKind; years: number | null; label: string } | null;
  /** もう費用の科目に入っている額（仕訳から聞いたとき） */
  booked: number;
  /** 個人事業の事実（第61.22.7節）。法人なら無い */
  sole?: SoleTaxFacts;
}

/** 個人事業の税の質問に使う、帳簿と設定の事実。 */
export interface SoleTaxFacts {
  /** 青色申告か */
  blue: boolean;
  /** 帳簿に、従業員か家族への給与の支払いがあるか（報酬から源泉徴収をするかが変わる） */
  paysWages: boolean;
  /** 家族の給与で届け出た額が、設定にあるか */
  familyDeclared: boolean;
}

/** 計算した答え。 */
export interface TaxCalc {
  /** 足りない事実。あれば、ほかは途中の答え */
  asks: BkTaxAsk[];
  conclusion: string;
  cases: BkTaxCase[];
  figures: { label: string; value: string }[];
  options: BkTaxOption[];
  todo: string[];
  notes: string[];
  planned: string[];
  rules: RuleQuote[];
  slip: string;
  /** 知らせに入れる届出（第58.23.3節）。日は期限の計算（`deadlines.ts`）と同じ */
  deadline?: { kind: BkWatchKind; meeting: string | null };
}

export const yen = (n: number): string => `${Math.round(n).toLocaleString('ja-JP')} 円`;
export const day = (d: string): string => `${d.slice(0, 4)} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;
const before = (d: string): string => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
export const num = (v: TaxValues[string] | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const planned = (id: (typeof PLANNED_CHANGES)[number]['id']): string[] => PLANNED_CHANGES.filter((p) => p.id === id).map((p) => p.text);
export const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** 聞くことの決まった形。AI が読み取れなかった値の名前で引く。 */
export const TAX_ASKS: Record<string, Omit<BkTaxAsk, 'key'>> = {
  amount: { label: '額はいくらですか（税込の円）', type: 'yen', choices: [] },
  work: { label: '元と同じ働きに戻す修理でしたか。それとも、性能の高いものに替えたり、新しく付け足したりしましたか', type: 'choice', choices: [{ value: 'restore', label: '元に戻す修理' }, { value: 'improve', label: '良くした・付け足した' }, { value: 'unclear', label: 'はっきり分けられない' }] },
  cycle3: { label: 'その修理は、だいたい 3 年以内ごとにしていますか', type: 'choice', choices: [{ value: 'yes', label: 'はい' }, { value: 'no', label: 'いいえ' }] },
  lastCost: { label: '直した物を買ったときの額はいくらですか（分からなければ 0）', type: 'yen', choices: [] },
  thing: { label: '何を買いましたか', type: 'text', choices: [] },
  occasion: { label: 'どんな支払いですか', type: 'choice', choices: [{ value: 'meal', label: '取引先との食事' }, { value: 'meeting', label: '会議の飲み物・弁当' }, { value: 'gift', label: '取引先への贈り物' }, { value: 'staff', label: '社内の行事・慰安' }, { value: 'inside', label: '社内の人だけの食事' }] },
  people: { label: '何人で食べましたか（自分の会社の人も入れて）', type: 'number', choices: [] },
  payeeIs: { label: '相手は個人ですか、会社（法人）ですか', type: 'choice', choices: [{ value: 'person', label: '個人' }, { value: 'company', label: '会社（法人）' }] },
  taxSplit: { label: '請求書か契約書に、消費税の額が分けて書いてありますか', type: 'choice', choices: [{ value: 'yes', label: '分けて書いてある' }, { value: 'no', label: '書いていない' }] },
  doc: { label: 'どんな書類ですか', type: 'choice', choices: [{ value: 'receipt', label: '売上の領収書' }, { value: 'contract', label: '仕事を頼む契約書・注文請書（請負。制作・開発・保守・修理など）' }, { value: 'sale', label: '物を売り買いする契約書・注文請書' }, { value: 'construction', label: '建設工事の請負の契約書' }, { value: 'basic', label: '取引の基本契約書' }, { value: 'realestate', label: '不動産の売買の契約書' }, { value: 'land-lease', label: '土地を貸し借りする契約書' }, { value: 'building', label: '建物を貸し借りする契約書' }, { value: 'loan', label: 'お金の貸し借りの契約書' }, { value: 'other', label: 'そのほか' }] },
  direction: { label: '報酬を上げますか、下げますか', type: 'choice', choices: [{ value: 'up', label: '上げる' }, { value: 'down', label: '下げる' }] },
  month: { label: 'いつの支給から変えますか（例: 2027-04）', type: 'text', choices: [] },
  diff: { label: '1 か月にいくら変えますか（円）', type: 'yen', choices: [] },
  filing: { label: 'どの届出ですか', type: 'choice', choices: [{ value: 'simple', label: '簡易課税を選ぶ' }, { value: 'simple-off', label: '簡易課税をやめる' }, { value: 'blue', label: '青色申告の承認' }, { value: 'bonus', label: '役員の賞与（事前確定届出給与）' }, { value: 'half', label: '源泉所得税の納期の特例' }, { value: 'extend', label: '申告期限の延長' }] },
};
export const ask = (...keys: string[]): BkTaxAsk[] => keys.map((key) => ({ key, ...TAX_ASKS[key]! }));
export const blank = (o: Partial<TaxCalc>): TaxCalc => ({ asks: [], conclusion: '', cases: [], figures: [], options: [], todo: [], notes: [], planned: [], rules: [], slip: '', ...o });

/** 会社の記帳の仕方に合わせた額（税抜の会社は、税込の額から 10% の消費税を除く）。 */
export function booked(v: TaxValues, total: number, c: TaxCompany): { cost: number; note: string } {
  if (!c.excluded) return { cost: v['taxIncluded'] === false ? Math.floor((total * 110) / 100) : total, note: v['taxIncluded'] === false ? '税込で記帳しているため、10% の消費税を足した額で判定しました' : '' };
  if (v['taxIncluded'] === false) return { cost: total, note: '' };
  return { cost: total - Math.floor((total * 10) / 110), note: `税抜で記帳しているため、10% の消費税を除いた額で判定しました${v['taxIncluded'] === undefined ? '。言われた額は税込とみています' : ''}` };
}

/** 払った額のうち、納める消費税から引ける分（本則で納める会社だけ。10% とみる）。 */
const credit = (c: TaxCompany, paid: number): number => (c.taxable && c.general ? Math.floor((paid * 10) / 110) : 0);
export const creditNote = (c: TaxCompany, paid: number): string => (credit(c, paid) > 0 ? `手元のお金は、納める消費税から ${yen(credit(c, paid))}を引けるとみています（インボイスを受け取っているとき）` : '');

/** 税額の増減と、手元のお金。払う額はどの処理でも同じ。 */
function option(c: TaxCompany, label: string, expense: number, paid: number, later: string, open = true): BkTaxOption {
  const tax = c.effect(-expense, c.booked);
  return { label, expense, tax, cash: tax === null ? null : -paid - tax + credit(c, paid), later, open };
}

export const fakeAsset = (kind: BkAssetKind, years: number | null, cost: number, on: string): BkAsset => ({
  id: 'x', name: '', kind, accountId: kind, entryId: null, bookedAccountId: null, acquiredOn: on, serviceOn: on, cost, method: 'none', legalYears: years, lifeYears: years, lifeCode: '', businessPct: null, usedMonths: null, openingMonth: null, openingBook: null, manual: {}, disposal: null, note: '', createdAt: '', updatedAt: '',
});

const LATER: Partial<Record<BkDepMethod, string>> = {
  expense: '来年度からの費用はありません', special: '来年度からの費用はありません。青色申告で、従業員 400 人以下の会社だけが使えます。償却資産税の対象になります', lump3: '残りは、来年度と再来年度に同じ額ずつ費用になります。償却資産税はかかりません',
};

/** 買った物の処理。 */
function assetCalc(v: TaxValues, c: TaxCompany): TaxCalc {
  const each = num(v['amount']);
  if (!each || !c.asset) return blank({ asks: ask(...(each ? [] : ['amount']), ...(c.asset ? [] : ['thing'])) });
  const count = Math.min(1000, Math.max(1, Math.floor(num(v['count']) ?? 1)));
  const { cost, note } = booked(v, each, c);
  const on = isDay(v['date']) ? v['date'] : c.today;
  const inYear = on >= `${c.from}-01` && on <= bkMonthEnd(c.to);
  const year = inYear ? c.to : bkFiscalYear(on.slice(0, 7), c.startMonth).to;
  const base = fakeAsset(c.asset.kind, c.asset.years, cost, on);
  const usual = statutoryMethod(c.asset.kind);
  const list = assetOptions(base, year, c.startMonth, c.specialLeft).filter((o) => o.method !== 'straight' || usual === 'straight').filter((o) => o.method !== 'special' || (cost * count <= c.specialLeft && (c.employees ?? 0) <= 400));
  const paid = (v['taxIncluded'] === false ? Math.floor((each * 110) / 100) : each) * count;
  const options = list.map((o) => option(c, BK_DEP_LABELS[o.method], o.thisYear * count, paid,
    LATER[o.method] ?? (o.method === 'none' ? '土地は費用になりません' : `残りの ${yen(cost * count - o.thisYear * count)}は、来年度から費用になります（耐用年数 ${c.asset!.years} 年）`)));
  const full = list.find((o) => o.thisYear === cost);
  const name = count > 1 ? `1 つ ${yen(cost)}を ${count} つ` : yen(cost);
  return blank({
    options,
    conclusion: cost < 100_000 ? `1 つ ${yen(cost)}は 10 万円未満なので、全額を今年の費用にできます。` : full ? `資産として買った物ですが、少額の特例を使えば、全額を今年の費用にできます（${name}）。` : `${name}は資産です。一度に費用にはできず、何年かに分けて費用にします。`,
    cases: [{ text: '1 つの額が 10 万円未満（全額を費用にできる）', holds: cost < 100_000 ? 'yes' : 'no' }, { text: '1 つの額が 20 万円未満（3 年で同じ額ずつ費用にできる）', holds: cost < 200_000 ? 'yes' : 'no' }, ...(cost >= 100_000 ? [{ text: `少額の特例の上限に届かず、今年の残りの枠（${yen(c.specialLeft)}）に入る`, holds: full ? 'yes' as const : 'no' as const }] : [])],
    figures: [{ label: '種類', value: `${c.asset.label}${c.asset.years ? `（耐用年数 ${c.asset.years} 年）` : ''}` }],
    todo: ['買った日と使い始めた日の分かる書類（請求書・納品書）を残す', ...(cost >= 100_000 ? ['「決算」の固定資産で、処理を選ぶ'] : []), ...(full?.method === 'special' ? ['申告書に、少額の特例の明細（別表十六（七））を付ける（「申告」が作ります）'] : [])],
    notes: [note, creditNote(c, paid), '1 つの額は、ふつう 1 組で使う物（机といすの応接の組など）をまとめて数えます', inYear ? '' : '買う日がいまの年度の外なので、税額の増減は、いまの年度の率で計算した目安です'].filter(Boolean), planned: cost >= 100_000 && cost < 400_000 ? planned('small') : [],
    rules: ['small10', ...(cost < 200_000 ? ['lump3' as const] : []), ...(full?.method === 'special' || (cost >= 100_000 && cost < 400_000) ? ['small40' as const] : [])],
  });
}

/** 直した費用が、修繕費か資産か（No.5402 の判定の順）。 */
function repairCalc(v: TaxValues, c: TaxCompany): TaxCalc {
  const total = num(v['amount']);
  if (!total) return blank({ asks: ask('amount', ...(v['work'] ? [] : ['work'])) });
  const { cost, note: basis } = booked(v, total, c);
  const paid = v['taxIncluded'] === false ? Math.floor((total * 110) / 100) : total;
  const notes = [basis, creditNote(c, paid)].filter(Boolean);
  const full = (why: string, rules: RuleQuote[], cases: BkTaxCase[]): TaxCalc => blank({
    conclusion: `全額を修繕費として、今年の費用にできます。${why}`, rules, cases, options: [option(c, '全額を修繕費に', cost, paid, '来年度からの費用はありません')], notes,
    todo: ['請求書と見積書（直した中身が分かるもの）・直す前と後の写真を残す'], slip: `${typeof v['label'] === 'string' ? v['label'] : '修理'}、${yen(paid)}を修繕費で`,
  });
  const small: BkTaxCase = { text: '1 回の修理が 20 万円未満', holds: cost < REPAIR.small ? 'yes' : 'no' };
  if (cost < REPAIR.small) return full(`1 回の修理が 20 万円に満たないため、中身を問いません。`, ['repairSmall'], [small]);
  if (v['cycle3'] === 'yes') return full('だいたい 3 年以内ごとにする修理だからです。', ['repairSmall'], [small, { text: 'だいたい 3 年以内ごとにする修理', holds: 'yes' }]);
  const work = v['work'];
  const cases: BkTaxCase[] = [small, { text: '元と同じ働きに戻す修理', holds: work === 'restore' ? 'yes' : work ? 'no' : 'unknown' }];
  if (work === 'restore') return full('元に戻すための修理だからです。', ['repairRestore'], cases);
  const last = num(v['lastCost']);
  const under = cost < REPAIR.unclear;
  const part = last !== null && cost <= Math.floor((last * REPAIR.part) / 100);
  const kind = c.asset ?? null;
  const on = isDay(v['date']) ? v['date'] : c.today;
  const asAsset = (amount: number): number | null => (kind?.years ? assetYear({ ...fakeAsset(kind.kind, kind.years, amount, on), method: statutoryMethod(kind.kind) }, bkFiscalYear(on.slice(0, 7), c.startMonth).to, c.startMonth).amount : null);
  const slow = (label: string, repair: number, open: boolean): BkTaxOption[] => {
    const first = asAsset(cost - repair);
    const later = first === null ? '資産にした分は、直した物の耐用年数で、何年かに分けて費用になります' : `残りの ${yen(cost - repair - first)}は、来年度から費用になります（耐用年数 ${kind!.years} 年）`;
    return [first === null ? { label, expense: null, tax: null, cash: null, later, open } : option(c, label, repair + first, paid, later, open)];
  };
  if (work === 'improve') {
    return blank({
      conclusion: '良くした分・付け足した分は、修繕費ではなく資産（資本的支出）です。何年かに分けて費用にします。元に戻す分が分かれば、その分だけは修繕費にできます。', cases, rules: ['repairImprove', 'repairSmall'],
      options: slow('全額を資産に', 0, true), notes: [...notes, '部品を高い性能のものに替えたときは、ふつうの部品に替えたときの額を超える分だけが資産です'], todo: ['見積書で、元に戻す分と良くした分を分けてもらう', '「決算」の固定資産で、資産にした分を台帳に入れる'],
    });
  }
  cases.push({ text: '資産か修繕費か分けられない額が 60 万円未満', holds: under ? 'yes' : 'no' }, ...(under ? [] : [{ text: '直した物を買った額（前の年度末の取得価額）の 10% 以下', holds: last === null ? 'unknown' as const : part ? 'yes' as const : 'no' as const }]));
  if (work === 'unclear') {
    if (under) return full('はっきり分けられない修理で、60 万円に満たないからです。', ['repairUnclear'], cases);
    if (v['lastCost'] === undefined) return blank({ asks: ask('lastCost'), cases, rules: ['repairUnclear'] });
    if (part) return full('はっきり分けられない修理で、直した物を買った額の 10% 以下だからです。', ['repairUnclear'], cases);
    const share = Math.min(Math.floor((cost * REPAIR.share) / 100), last === null ? Number.MAX_SAFE_INTEGER : Math.floor((last * REPAIR.part) / 100));
    if (last === null) return blank({ asks: [{ ...ask('lastCost')[0]!, label: '直した物を買ったときの額が要ります。固定資産の台帳か、買ったときの請求書で確かめて入れてください' }], cases, rules: ['repairUnclear', 'repairShare'] });
    return blank({
      conclusion: `はっきり分けられないときは、${yen(share)}を修繕費に、残りの ${yen(cost - share)}を資産にする方法が認められています（毎年続けて同じ方法にするとき）。`, cases, rules: ['repairUnclear', 'repairShare'],
      options: slow(`${yen(share)}を修繕費、残りを資産に`, share, true), todo: ['見積書で、元に戻す分が分かれば、その分を修繕費にできるかを確かめる', 'この方法を使ったら、次の修理でも同じ方法にする'], notes,
    });
  }
  return blank({
    asks: ask('work'), cases, rules: ['repairRestore', 'repairSmall', 'repairUnclear', 'repairImprove'], notes,
    conclusion: `${under ? '修繕費として、全額を今年の費用にできそうです' : '中身によって、修繕費か資産かが分かれます'}。確かめたいことが 1 つあります。`,
    options: [option(c, '元に戻す修理なら: 全額を修繕費に', cost, paid, '来年度からの費用はありません'), ...(under ? [option(c, 'はっきり分けられないなら: 全額を修繕費に', cost, paid, '60 万円未満だからです')] : []), ...slow('良くした・付け足した分は: 資産に', 0, true)],
  });
}

/** 食事代・贈り物が交際費か。 */
function entertainmentCalc(v: TaxValues, c: TaxCompany): TaxCalc {
  const kind = v['occasion'];
  const total = num(v['amount']);
  if (!kind) return blank({ asks: ask('occasion', ...(total ? [] : ['amount'])) });
  const room = c.entertainment.limit - c.entertainment.total;
  const figures = [{ label: '今年の交際費', value: yen(c.entertainment.total) }, { label: '上限までの残り', value: yen(Math.max(0, room)) }];
  const over = total && total > room ? total - Math.max(0, room) : 0;
  const same = over > 0 ? `上限を ${yen(over)}超えるため、交際費に入れると、その分は費用になりません。` : '今年の交際費は上限に届いていないので、交際費にしても、全額が費用になります。税は変わりません。';
  const base = { figures, planned: planned('dining'), rules: ['cap'] as RuleQuote[] };
  const word = typeof v['label'] === 'string' ? v['label'] : '';
  if (kind === 'gift') return blank({ ...base, conclusion: `取引先への贈り物は、交際費です。${total ? same : ''}`, rules: ['gift', 'cap'], cases: [{ text: 'カレンダー・手帳・手ぬぐいなど、名入れの安い品ではない', holds: 'unknown' }], todo: ['だれに・何のために贈ったかを書いて残す'], slip: total ? `${word || '取引先への贈り物'}、${yen(total)}を交際費で` : '' });
  if (kind === 'meeting') return blank({ ...base, conclusion: '会議に出す飲み物や弁当は、ふつうの額なら交際費ではなく、会議の費用です。', rules: ['meeting'], cases: [{ text: '会議が実際にあり、ふつうの額の飲食', holds: 'unknown' }], todo: ['会議の日・出た人・話したことの分かるメモを残す'], slip: total ? `${word || '会議の飲食'}、${yen(total)}を会議費で` : '' });
  if (kind === 'staff') return blank({ ...base, conclusion: '従業員みんなのための行事で、ふつうの額なら、交際費ではなく福利厚生の費用です。', rules: ['staff', 'cap'], cases: [{ text: '従業員のおおむね全員が対象（特定の人だけではない）', holds: 'unknown' }, { text: '社会の常識からみて、ふつうの額', holds: 'unknown' }], todo: ['案内と、参加した人の名前の分かるものを残す'], notes: ['役員だけ・一部の人だけの飲食は、交際費か、その人の給与になることがあります'], slip: total ? `${word || '社内の行事'}、${yen(total)}を福利厚生費で` : '' });
  if (kind === 'inside') return blank({ ...base, conclusion: `社内の人だけの食事は、1 人 1 万円以下でも、交際費から外せません。${total ? same : ''}`, rules: ['dining', 'cap'], cases: [{ text: '取引先など、会社の外の人が参加している', holds: 'no' }], notes: ['会議の弁当か、みんなの行事の食事なら、交際費ではありません'] });
  const people = num(v['people']);
  if (!total || !people) return blank({ ...base, asks: ask(...(total ? [] : ['amount']), ...(people ? [] : ['people'])), rules: ['dining'] });
  const on = isDay(v['date']) ? v['date'] : c.today;
  const line = DINING_PER_PERSON.filter((x) => x.from <= on).at(-1);
  if (!line) return blank({ conclusion: '' });
  const { cost, note } = booked(v, total, c);
  const each = Math.ceil(cost / people);
  const fits = cost <= line.yen * people;
  return blank({
    ...base, rules: ['dining', 'cap'], figures: [{ label: '1 人あたり', value: yen(each) }, ...figures], notes: note ? [note] : [],
    conclusion: fits ? `1 人 ${yen(each)}で ${yen(line.yen)}以下なので、交際費の上限に入れなくてよい飲食です。全額を費用にできます。` : `1 人 ${yen(each)}で ${yen(line.yen)}を超えるので、全額が交際費です。${same}`,
    cases: [{ text: '会社の外の人が参加している', holds: 'yes' }, { text: `1 人あたり ${yen(line.yen)}以下`, holds: fits ? 'yes' : 'no' }],
    todo: ['食べた日・相手の名前と関係・人数・額・店の名前と場所を書いて残す（これが無いと、上限から外せません）', ...(fits ? ['「決算」の交際費で、1 人 1 万円以下の飲食の額に足す'] : [])], slip: `${word || '取引先との食事'}、${yen(total)}を交際費で`,
  });
}

/** 源泉徴収する額。 */
export function withheld(kind: 'writer' | 'professional' | 'judicial' | 'sales', base: number): number {
  const pct = (n: number, r: number) => Math.floor((n * Math.round(r * 100)) / 10_000);
  if (kind === 'judicial') return pct(Math.max(0, base - WITHHOLDING.judicial), WITHHOLDING.rate);
  if (kind === 'sales') return pct(Math.max(0, base - WITHHOLDING.sales), WITHHOLDING.rate);
  return base <= WITHHOLDING.line ? pct(base, WITHHOLDING.rate) : pct(base - WITHHOLDING.line, WITHHOLDING.high) + pct(WITHHOLDING.line, WITHHOLDING.rate);
}

/** 個人に払う報酬から、源泉所得税を引くか。 */
export function withholdingCalc(v: TaxValues, c: TaxCompany): TaxCalc {
  const kind = v['payee'];
  if (v['payeeIs'] === 'company') return blank({ conclusion: '会社（法人）への報酬からは、源泉所得税を引きません。請求された額をそのまま払います。', rules: ['company'], cases: [{ text: '相手が国内の会社（法人）', holds: 'yes' }], todo: ['請求書の名前が、法人の名前（株式会社・税理士法人など）かを確かめる'] });
  if (kind !== 'writer' && kind !== 'professional' && kind !== 'judicial' && kind !== 'sales') return blank({});
  const on = isDay(v['date']) ? v['date'] : c.today;
  if (on < WITHHOLDING.from || on > WITHHOLDING.until) return blank({});
  const given = num(v['amount']);
  const asks = ask(...(v['payeeIs'] ? [] : ['payeeIs']), ...(given ? [] : ['amount']));
  if (asks.length > 0 || !given) return blank({ asks, rules: [kind] });
  const total = v['taxIncluded'] === false ? given + Math.floor(given / 10) : given;
  const bare = v['taxIncluded'] === false ? given : given - Math.floor((given * 10) / 110);
  const [split, whole] = [withheld(kind, bare), withheld(kind, total)];
  const opt = (label: string, tax: number, open: boolean): BkTaxOption => ({ label, expense: null, tax: null, cash: -(total - tax), later: `${yen(tax)}を引いて、相手に ${yen(total - tax)}を払います。引いた額は税務署に納めます`, open });
  const sure = v['taxSplit'] === 'yes' ? split : v['taxSplit'] === 'no' ? whole : null;
  const paidMonth = on.slice(0, 7);
  const due = nextOpenDay(`${bkShiftMonth(paidMonth, 1)}-10`);
  const halfDue = nextOpenDay(Number(paidMonth.slice(5)) <= 6 ? `${paidMonth.slice(0, 4)}-07-10` : `${Number(paidMonth.slice(0, 4)) + 1}-01-20`);
  return blank({
    conclusion: sure === null ? `源泉所得税を引きます。引く額は、請求書に消費税が分けて書いてあれば ${yen(split)}、書いていなければ ${yen(whole)}です。` : sure === 0 ? '源泉所得税を引く相手ですが、この額では引く額がありません。' : `源泉所得税 ${yen(sure)}を引いて、${yen(total - sure)}を払います。`,
    cases: [{ text: '相手が国内に住む個人', holds: 'yes' }, { text: { writer: '原稿・講演・デザイン・翻訳などの報酬', professional: '弁護士・税理士・社会保険労務士などの報酬', judicial: '司法書士・土地家屋調査士・海事代理士の報酬', sales: '外交員・集金人・検針人の報酬' }[kind], holds: 'yes' }],
    options: [...(sure === null || v['taxSplit'] === 'yes' ? [opt('請求書に消費税が分けて書いてある', split, true)] : []), ...(sure === null || v['taxSplit'] === 'no' ? [opt('消費税を分けて書いていない', whole, true)] : [])],
    rules: [kind, 'split'],
    todo: [`${on > c.today ? 'この月に払うなら、' : ''}引いた額を ${day(due)}までに納める${kind === 'professional' || kind === 'judicial' ? `（納期の特例を受けている会社は ${day(halfDue)}まで）` : '（この報酬は、納期の特例の対象になりません）'}`, '払った額と引いた額を書いた支払調書を、翌年 1 月に作る'],
    notes: kind === 'sales' ? ['外交員などは、1 か月の報酬の合計から 12 万円を引いて計算します。同じ月に給与も払っていれば、引ける額はその分だけ減ります'] : kind === 'judicial' ? ['登記の登録免許税など、国に納める分が分けて書いてあれば、その分には源泉所得税がかかりません'] : ['交通費や宿泊費を相手に渡すと報酬に入ります。会社がホテルや鉄道に直接払えば、入れなくてかまいません'],
    slip: sure ? `${typeof v['label'] === 'string' ? v['label'] : '報酬'}、${yen(total)}を支払手数料で、源泉所得税 ${yen(sure)}を預り金に、残りの ${yen(total - sure)}を普通預金から` : '',
  });
}

/** 収入印紙。 */
export function stampCalc(v: TaxValues, c: TaxCompany): TaxCalc {
  const doc = v['doc'];
  const plain = { receipt: [STAMP.receipt, 'stamp17'], 'receipt-other': [STAMP.other, 'stamp17'], contract: [STAMP.second, 'stamp2'], construction: [STAMP.second, 'stamp2'], realestate: [STAMP.first, 'stamp1'], loan: [STAMP.first, 'stamp1'], 'land-lease': [STAMP.first, 'stamp1'], transport: [STAMP.first, 'stamp1'], basic: [STAMP.basic, 'stamp7'], guarantee: [STAMP.guarantee, 'stampList2'], assignment: [STAMP.assignment, 'stampList2'] } as const;
  if (doc === undefined) return blank({ asks: ask('doc') });
  if (doc === 'sale') return blank({ conclusion: '物を売り買いする契約書や注文請書に、印紙は要りません。', rules: ['stampSale'], cases: [{ text: '中身が物の売り買いだけで、作る・取り付ける・直すといった仕事を頼まれていない', holds: 'yes' }], notes: ['同じ相手と続けて取引する基本の契約は、物の売り買いでも、第 7 号文書（4,000 円）になることがあります'] });
  if (doc === 'building') return blank({ conclusion: '建物を貸し借りする契約書に、印紙は要りません。', rules: ['stampBuilding'], cases: [{ text: '敷地を別に借りる約束や、期間に関係なく据え置いて返す保証金・建設協力金の約束が無い', holds: 'unknown' }], notes: ['その約束が書いてあると、土地の賃貸借やお金の貸し借りの契約書として、印紙が要ります'] });
  if (typeof doc !== 'string' || !Object.hasOwn(plain, doc)) return blank({});
  const [table, rule] = plain[doc as keyof typeof plain];
  if (doc === 'receipt' || doc === 'receipt-other') {
    // 利益を分けない法人の領収書は非課税。公式の結論を確かめたのは医療法人と NPO 法人だけで、ほかはページで確かめる
    const kind = /医療法人/.test(c.name) ? ['医療法人', 'stampMedical'] as const : /特定非営利活動法人|NPO\s?法人/.test(c.name.normalize('NFKC')) ? ['NPO 法人', 'stampNpo'] as const : null;
    if (kind) return blank({ conclusion: `${kind[0]}が出す領収書には、印紙は要りません。`, rules: [kind[1]], cases: [{ text: `領収書を出すのが${kind[0]}`, holds: 'yes' }], notes: ['契約書には、ふつうの会社と同じに印紙が要ります'] });
    if (/(一般|公益)(社団|財団)法人|学校法人|宗教法人|社会福祉法人|協同組合/.test(c.name)) return blank({});
    if (v['pay'] === 'credit') return blank({ conclusion: '領収書にクレジットカードで払ったことを書けば、印紙は要りません。書かなければ、現金の領収書と同じに印紙が要ります。', rules: ['stampCard'], cases: [{ text: 'クレジットカードで払われた（その場でお金を受け取っていない）', holds: 'yes' }], todo: ['領収書に「クレジットカード利用」と書く'] });
    if (v['pay'] === 'code') return blank({});
  }
  if (v['electronic'] === true) return blank({ conclusion: '紙を渡さず、PDF やメールなどの電子のデータで渡すなら、印紙は要りません。', rules: ['stampMail'], cases: [{ text: '電子のデータだけで渡し、紙を後から渡さない', holds: 'yes' }], todo: ['後から紙の現物を渡さない（渡すと印紙が要ります）', '電子で渡した書類は、電子のまま残す'] });
  const on = isDay(v['date']) ? v['date'] : c.today;
  const flat = table.steps.length === 1 && table.free === 0;
  const given = flat ? null : num(v['amount']);
  if (!flat && !given && v['noAmount'] !== true) return blank({ asks: ask('amount'), rules: [rule] });
  const cut = doc === 'construction' || doc === 'realestate' ? STAMP_CUT[doc] : null;
  const lighter = cut && on >= STAMP_CUT.from && on <= STAMP_CUT.until ? cut : null;
  const dutyOf = (n: number | null) => (n === null ? table.blank : n < table.free ? 0 : lighter && n > lighter.over ? stampOf(lighter.steps, n) : stampOf(table.steps, n));
  // 消費税の額が分けて書いてあれば、税抜の額で見る（第 1 号・第 2 号・第 17 号だけ。消費税を納めない会社は、分けて書いても税込）
  const maySplit = given !== null && c.taxable && ['receipt', 'contract', 'construction', 'realestate', 'transport', 'land-lease'].includes(doc);
  const total = given === null ? null : v['taxIncluded'] === false && maySplit ? given + Math.floor(given / 10) : given;
  const bare = total === null ? null : total - Math.floor((total * 10) / 110);
  const [whole, split] = [dutyOf(total), maySplit ? dutyOf(bare) : dutyOf(total)];
  const key = v['taxSplit'];
  if (whole !== split && key !== 'yes' && key !== 'no') {
    return blank({ asks: ask('taxSplit'), conclusion: `消費税の額が分けて書いてあれば ${split === 0 ? '印紙は要りません' : `${yen(split)}の印紙`}、「税込」とだけ書いてあれば ${yen(whole)}の印紙です。`, rules: [rule, 'stampTax'] });
  }
  const duty = key === 'yes' ? split : whole;
  return blank({
    conclusion: duty === 0 ? '印紙は要りません。' : `${yen(duty)}の収入印紙を貼ります（1 通につき）。`, rules: [rule, ...(whole !== split ? ['stampTax' as const] : []), ...(lighter && total !== null && total > lighter.over ? ['stampCut' as const] : [])],
    cases: [{ text: `印紙税の${table.no}にあたる書類`, holds: 'yes' }, ...(doc === 'contract' ? [{ text: '頼まれたのは仕事の完成（請負）で、物の売り買いだけではない', holds: 'yes' as const }] : []), ...(table.free > 0 && total !== null ? [{ text: `書いてある額が ${yen(table.free)}以上`, holds: duty === 0 ? 'no' as const : 'yes' as const }] : [])],
    figures: total === null ? [] : [{ label: '判定に使った額', value: yen(key === 'yes' && maySplit ? bare! : total) }],
    todo: duty === 0 ? [] : ['印紙に、書類にかかるように印か署名をして消す', '電子のデータで渡せば、印紙は要りません'],
    notes: [...(doc === 'contract' ? ['同じ相手と続けて取引する基本の契約は、第 7 号文書（4,000 円）になることがあります'] : []), ...(lighter ? ['この税額は、2027 年 3 月 31 日までに作る書類の軽減した額です'] : []), '2 通作れば、2 通とも要ります'],
    slip: duty > 0 ? `収入印紙 ${yen(duty)}を、租税公課で、現金で買った` : '',
  });
}

/** 役員の報酬を変える時期と、費用にならない額。 */
function officerCalc(v: TaxValues, c: TaxCompany): TaxCalc {
  if (v['roleChange'] === true) {
    return blank({ conclusion: '役目が変わったために報酬を変えるなら、年度の途中でも、変える前と変えた後の報酬を、どちらも全額費用にできます。', rules: ['officerRole'], cases: [{ text: '社長になったなど、役員としての地位か仕事の中身が大きく変わった', holds: 'yes' }, { text: '変える前と変えた後の、それぞれの期間で、毎月同じ額を払う', holds: 'unknown' }], todo: ['役目を変えたことと、新しい額を決めた議事録を残す', '社会保険の報酬月額の変更届が要るかを確かめる'] });
  }
  const month = typeof v['month'] === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v['month']) ? v['month'] : null;
  const y = bkFiscalYear(month ?? c.today.slice(0, 7), c.startMonth);
  const last = bkMonthEnd(bkShiftMonth(y.from, 2));
  const next = bkMonthEnd(bkShiftMonth(y.from, 14));
  const rules: RuleQuote[] = ['officer', 'officerBad'];
  const when = { label: '変えられるのは', value: `${day(last)}までに決めた額（次は ${day(next)}まで）` };
  if (!month) return blank({ asks: ask('month'), figures: [when], rules: ['officer'], conclusion: `役員の報酬は、年度が始まって 3 か月のうち（${day(last)}まで）に決めれば、変えても全額を費用にできます。` });
  const index = (Number(month.slice(0, 4)) - Number(y.from.slice(0, 4))) * 12 + Number(month.slice(5)) - Number(y.from.slice(5));
  if (index <= 3) return blank({ conclusion: `${Number(month.slice(5))} 月の支給からなら、${day(last)}までに決めれば、変えた後の報酬も全額を費用にできます。`, rules: ['officer'], figures: [when], cases: [{ text: `年度の始まりから 3 か月（${day(last)}）までに決める`, holds: 'yes' }, { text: '変えた後は、年度の終わりまで毎月同じ額を払う', holds: 'unknown' }], todo: ['株主総会か取締役会の議事録に、変えた額と日を残す', '社会保険の報酬月額の変更届が要るかを確かめる'] });
  const [up, diff] = [v['direction'], num(v['diff'])];
  if (!up || !diff) return blank({ asks: ask(...(up ? [] : ['direction']), ...(diff ? [] : ['diff'])), figures: [when], rules });
  const base = 1_000_000_000;
  // 下げるときは、年度の初めの決議（同じ額でもよい）で期間が区切られる（質疑応答事例「定期給与の額を改定した場合の損金不算入額」）。決議が無ければ、年度の初めから数える
  const least = officerExcess(Array.from({ length: 12 }, (_, n) => ({ month: String(n), amount: n < index ? base : base + (up === 'up' ? diff : -diff) })));
  const over = up === 'up' ? least : diff * index;
  const tax = y.to === c.to ? c.effect(over) : null;
  return blank({
    conclusion: `${Number(month.slice(5))} 月から${up === 'up' ? '上げる' : '下げる'}と、${yen(over)}が費用になりません。${up === 'up' ? `上げた分（${yen(diff)}の ${12 - index} か月分）です` : `下げる前の月の、下げた後の額を超える分（${yen(diff)}の ${index} か月分）です。今年度の初めの株主総会で（前と同じ額でも）決めていれば、その額で払い始めた月より前の分を除けて、少なければ ${yen(least)}です`}。`, rules: up === 'up' ? rules : [...rules, 'officerSame'],
    figures: [when, { label: '費用にならない額', value: yen(over) }, ...(tax === null ? [] : [{ label: 'そのために増える税', value: yen(tax) }])],
    cases: [{ text: `年度の始まりから 3 か月（${day(last)}）までに決める`, holds: 'no' }, { text: '役目が変わった（社長になった・仕事の中身が大きく変わった）', holds: 'unknown' }, ...(up === 'down' ? [{ text: '会社の経営がひどく悪くなり、やむを得ず下げる', holds: 'unknown' as const }] : [])],
    todo: [`できれば、次の年度の ${day(next)}までに決めて変える`, ...(up === 'down' ? ['経営の悪化で下げるなら、わけの分かる書類（決算書・銀行や株主との話の記録）を残す。一時の資金繰りや、目標に届かないことは、わけになりません'] : [])],
    notes: ['役目が変わったとき、または経営がひどく悪くなって下げるときは、年度の途中でも費用にできます'],
  });
}

/** 届出の期限。 */
export function filingCalc(v: TaxValues, c: TaxCompany): TaxCalc {
  const kind = v['filing'];
  if (kind === undefined) return blank({ asks: ask('filing') });
  // 締めが遅れている会社でも、今日のある年度で答える
  const { to } = bkFiscalYear(c.today.slice(0, 7), c.startMonth);
  const start = `${bkShiftMonth(to, 1)}-01`;
  const eve = eveOfNextYear(to);
  const of = (conclusion: string, rule: RuleQuote, label: string, on: string, miss: string, more: string[] = [], meeting: string | null = null): TaxCalc => blank({ ...(on ? { deadline: { kind: kind as BkWatchKind, meeting } } : {}), conclusion, rules: [rule], figures: on ? [{ label, value: day(on) }] : [], notes: [miss, ...more], todo: on ? [`${day(on)}までに出す（e-Tax か、税務署の窓口・郵送）`] : [] });
  const weekend = '期限の日が土日や祝日でも、翌日には延びない届出です。早めに出してください';
  switch (kind) {
    case 'simple': return of(`来年度（${day(start)}から）簡易課税にするなら、${day(eve)}までに届け出ます。`, 'simple', '届出の期限', eve, '過ぎると、来年度は本則課税のままです', ['2 つ前の年度の課税売上高が 5,000 万円以下の会社だけです。選ぶと、ふつう 2 年は続けます', weekend]);
    case 'simple-off': return of(`来年度（${day(start)}から）簡易課税をやめるなら、${day(eve)}までに届け出ます。`, 'simpleOff', '届出の期限', eve, '過ぎると、来年度も簡易課税のままです。大きな買い物をしても、払った消費税を引けません', ['選んでから 2 年は、やめられません', ...(isFoodYear(bkShiftMonth(to, 12)) ? [FOOD_OFF_NEXT] : isFoodYear(to) ? [`食料品を売る会社は、今年度（${day(`${bkShiftMonth(to, -11)}-01`)}から）の分も、${day(eve)}までに届け出ればやめられます。2 年たっていなくても出せます（「参考事項」に「${FOOD_CUT.word}」と書きます）`] : []), weekend]);
    case 'blue': return of(`来年度（${day(start)}から）青色申告にするなら、${day(eve)}までに申請します。`, 'blue', '申請の期限', eve, '過ぎると、来年度は白色申告です。赤字の繰り越しや少額の特例などを使えません', ['設立した年度は、設立の日から 3 か月を過ぎた日と、年度の終わりの日の、早いほうの前の日までです']);
    case 'extend': return of(`申告の期限を 1 か月延ばすなら、その年度の終わりの ${day(eve)}までに申請します。`, 'extend', '申請の期限', eve, '過ぎると、今年度の申告の期限は延びません', ['定款で、株主総会を年度の終わりから 3 か月以内に開くとしている会社などが対象です。納付の期限は延びません']);
    case 'half': return of('源泉所得税を半年ごとに納める申請に、期限はありません。出した次の月に引いた分から、まとめて納められます。', 'half', '', '', '給与を払う人がいつも 10 人未満の会社だけです', ['出した月に引いた分は、ふだんどおり翌月 10 日までに納めます']);
    case 'bonus': {
      if (!isDay(v['decidedOn'])) return blank({ asks: [{ key: 'decidedOn', label: '役員の賞与を決めた（決める）株主総会の日はいつですか（例: 2027-05-25）', type: 'text', choices: [] }], rules: ['bonusNotice'], deadline: { kind: 'bonus', meeting: null }, conclusion: '役員の賞与は、前もって額と日を届け出て、そのとおりに払うと費用にできます。期限は、株主総会で決めた日から 1 か月と、年度の始まりから 4 か月の、早いほうです。' });
      const d = v['decidedOn'];
      const { on, month, four: limit } = bonusDue(bkFiscalYear(d.slice(0, 7), c.startMonth).to, d);
      return of(`役員の賞与の届出は、${day(on)}までです。`, 'bonusNotice', '届出の期限', on, '届け出た額と日のとおりに払わないと、その賞与は費用になりません', [`決めた日から 1 か月は ${day(month!)}、年度の始まりから 4 か月は ${day(limit)}です（申告の期限の延長を受けている会社は、4 か月が長くなります）`, ...(on < c.today ? ['この期限は、もう過ぎています'] : [])], d);
    }
    default: return blank({});
  }
}

const MEASURE_RULES: Partial<Record<BkMeasureId, RuleQuote[]>> = { wages: ['wages'], invest: ['invest'], strengthen: ['strengthen'], small: ['small40'], bonus: ['bonus'], prepay: ['prepay'], consumption: ['simple'], carryback: ['carryback'] };

/** 特例の比べ（第58.21節の計算を、質問の答えの形に直す）。 */
function measureCalc(v: TaxValues, c: TaxCompany): TaxCalc {
  const id = v['measure'];
  if (typeof id !== 'string' || !Object.hasOwn(BK_MEASURES, id)) return blank({});
  const m = c.measures.find((x) => x.id === (id as BkMeasureId));
  if (!m) return blank({ conclusion: c.taxStop ? '' : `${BK_MEASURES[id as BkMeasureId]}は、いまの会社の条件では比べに出ません。`, notes: c.taxStop ? [c.taxStop] : [], todo: ['「年度の見込み」で、条件を確かめる'] });
  const effect = m.tax === null ? '' : m.tax < 0 ? `${id === 'consumption' ? '来年度の消費税' : '今年の税'}が ${yen(-m.tax)}減る見込みです。` : `税は ${yen(m.tax)}増える見込みです。`;
  const cash = m.cash === null ? '' : `手元のお金は ${yen(Math.abs(m.cash))}${m.cash < 0 ? '減ります' : '増えます'}。`;
  return blank({
    conclusion: `${m.state === 'ok' ? `${m.title}を使えます。` : m.state === 'near' ? `${m.title}に、あと少しで届きます。${m.gap}` : m.state === 'maybe' ? `${m.title}を使えるかもしれません。条件を確かめてください。` : `${m.title}は、いまの条件では使えません。`}${m.state === 'no' ? '' : effect + cash}`,
    options: m.state === 'no' || m.tax === null ? [] : [{ label: m.title, expense: m.amount, tax: m.tax, cash: m.cash, later: m.later, open: m.state === 'ok' }],
    todo: [m.untilText, ...m.asks.map((a) => `「年度の見込み」で答える: ${a.label}`), m.filing].filter(Boolean), notes: [...m.how, '額は、帳簿からの年度の見込みです'], rules: MEASURE_RULES[m.id] ?? [],
  });
}

const CALCS: Partial<Record<BkTaxTopic, (v: TaxValues, c: TaxCompany) => TaxCalc>> = { asset: assetCalc, repair: repairCalc, entertainment: entertainmentCalc, withholding: withholdingCalc, stamp: stampCalc, officer: officerCalc, filing: filingCalc, measure: measureCalc };

/**
 * 計算の付く質問に答える（法人）。
 *
 * @param calcs 質問の種類ごとの計算。個人事業は `tax-calc-sole.ts` のものを渡す
 * @returns 計算の無い質問か、読み取った値では計算できないときは `null`（ページの決まりだけで答える）
 */
export function taxCalc(topic: BkTaxTopic, v: TaxValues, c: TaxCompany, calcs: typeof CALCS = CALCS): TaxCalc | null {
  const r = calcs[topic]?.(v, c);
  return !r || (!r.conclusion && r.asks.length === 0) ? null : r;
}

/** 電話相談で選ぶ番号（第58.22.5節）。 */
export const phoneMenu = (topic: BkTaxTopic, text: string, sole = false): string => (topic === 'withholding' || /源泉/.test(text) ? '2 番（源泉徴収）' : topic === 'stamp' || /印紙|消費税|インボイス/.test(text) ? '5 番（消費税・印紙税）' : sole ? '1 番（所得税）' : '4 番（法人税）');
/** 聞き先の形。 */
export type { BkTaxHelp };
