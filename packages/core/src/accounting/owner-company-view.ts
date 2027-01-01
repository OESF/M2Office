/**
 * @file 法人にしたときの比べ（仕様書 第61.22.8節）を、画面に出す形にする。分かれ目の利益・図の点・額にしないで並べること・意思決定支援に渡す文を作る。
 *
 * **「するべき」とは言わない。** 数字と分かれ目までを出し、決めるのは事業主。
 */

import { BK_COMPANY_FORMS, type BkCompanyScene, type BkCompanyView, type BkOwnerOutlookSaved } from '@m2office/shared';
import type { Law } from '../hr/law/lookup.js';
import { ageAtLeast } from '../hr/personal-deductions.js';
import { CHILD_LEVY, setupCost } from './law/company-setup.js';
import { CORPORATE_TAX_RATES } from './law/corporate-tax.js';
import { CompanyCompare, COMPANY_YEARS, canDepend, outsiders } from './owner-company.js';
import type { OwnerInput } from './owner-outlook.js';

const sum = (l: readonly number[]) => l.reduce((n, x) => n + x, 0);
const yen = (n: number): string => `${Math.round(n).toLocaleString('ja-JP')} 円`;
const man = (n: number): string => `${Math.round(n / 10_000).toLocaleString('ja-JP')} 万円`;
/** 図の点のきざみの候補（1 年の利益）。 */
const GRID = [250_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000];
const POINTS = 24;

/** 比べのもと。 */
export interface CompanyViewInput {
  year: number;
  owner: OwnerInput;
  saved: BkOwnerOutlookSaved;
  law: Law;
  month: string;
  /** 住所（都道府県の候補） */
  region: string;
  living: number;
  /** 帳簿からの見込みの、利益の幅（片側） */
  spread: number;
  /** 帳簿に、従業員の給与があるか */
  workers: boolean;
}

/** 健康保険の率の表にある都道府県。 */
export const healthPrefectures = (law: Law): string[] => Object.keys(law.book.health.at(-1)?.prefectures ?? {});

/** その月の終わりの年齢。 */
const ageOn = (birthDate: string, month: string): number => Number(month.slice(0, 4)) - Number(birthDate.slice(0, 4)) - (birthDate.slice(5, 7) > month.slice(5, 7) ? 1 : 0);

/** 額にしないで並べる、変わること。 */
function changesOf(i: CompanyViewInput): string[] {
  const old = ageAtLeast(i.owner.answers.birthDate, i.year, 60);
  return [
    '年金: 国民年金に加えて厚生年金に入り、将来の年金が増えます',
    ...(old ? ['年金を受け取っている人は、給与が多いと年金の一部が止まることがあります'] : []),
    '病気やけが: 仕事を休んで給与が出ない間、健康保険から傷病手当金を受け取れます（国民健康保険には、ふつうありません）',
    '赤字: 繰り越せる年が、個人の 3 年から 10 年になります。赤字の年でも、地方税の均等割（年 7 万円ほど）がかかります',
    'お金: 会社に残ったお金は会社のものです。自分で使うには、給与か配当で受け取り、そのときに税がかかります。社長の給与は、年度の途中で自由に変えられません',
    '信用: 法人とだけ取引する会社と、取引できるようになることがあります',
    '手間: 会社の帳簿と法人税の申告、社会保険の届出が増えます。役員の任期ごとの登記が要る会社もあります',
    '消費税: インボイスの登録を続けるなら、作った年から納めます（ここでは、いまと同じ額とみなして入れていません）',
  ];
}

/** 意思決定支援に渡す文。家族のことと名前は入れない。 */
function topicOf(v: Omit<BkCompanyView, 'topic'>, mid: BkCompanyScene): string {
  return [
    '個人事業を、法人にするかどうかを決めたい。',
    `計算のもと: 1 年の利益 ${yen(mid.profit)}、${BK_COMPANY_FORMS[v.plan.form]}、資本金 ${yen(v.plan.capital)}、生活費は月 ${yen(v.living)}。`,
    `個人のまま: 所得税 ${yen(mid.sole.income)}、住民税 ${yen(mid.sole.resident)}、個人事業税 ${yen(mid.sole.business)}、国民健康保険 ${yen(mid.sole.insurance)}、国民年金 ${yen(mid.sole.pension)}。手元に残るのは ${yen(mid.sole.left)}。`,
    `法人にしたとき（社長の給与は月 ${yen(mid.company.pay)}）: 会社の税 ${yen(mid.company.companyTax)}、社会保険料は会社と本人の合計で ${yen(mid.company.companySocial + mid.company.ownSocial)}、本人の所得税と住民税 ${yen(mid.company.income + mid.company.resident)}。手元に残るのは、会社 ${yen(mid.company.company)}と本人 ${yen(mid.company.person)}。`,
    `手元のお金の差（法人 − 個人）: 作った年 ${yen(mid.first)}、${COMPANY_YEARS} 年の合計 ${yen(mid.three)}。作るときに ${yen(v.setup)}かかる。`,
    v.crossing === null ? '計算した範囲では、法人のほうが手元に残る利益の分かれ目は無い。' : `利益が年 ${man(v.crossing)}ほどを超えると、法人のほうが手元に残る見込み。`,
    ...(v.lacks.length > 0 ? [`計算に入っていないもの: ${v.lacks.join('／')}`] : []),
  ].join('\n').slice(0, 2_000);
}

/** 比べを作る。 */
export function companyView(i: CompanyViewInput): BkCompanyView {
  const { owner, saved, law } = i;
  const names = healthPrefectures(law);
  const address = i.region.replace(/^〒?\s*\d{3}-?\d{4}\s*/, '');
  const plan = { ...saved.company, prefecture: saved.company.prefecture ?? names.find((p) => address.startsWith(p)) ?? '' };
  const setup = setupCost(plan.form, plan.capital);
  const view: BkCompanyView = { year: i.year, stop: '', plan, setup, living: i.living, floor: 0, scenes: [], line: [], crossing: null, changes: [], lacks: [], notes: [], topic: '' };
  const halt = (stop: string): BkCompanyView => ({ ...view, stop });
  if (!owner.statement.business) return halt('事業の所得が無いので、比べられません');
  if (!owner.answers.birthDate) return halt('「確定申告」に生年月日を入れると、比べられます');
  if (owner.notice === null && owner.insuranceYearly === null) return halt('国民健康保険の納付通知書を読み込むと、比べられます。法人にすると大きく変わるのが、保険料だからです');
  if (owner.trade === null) return halt('「仕事の種類（個人事業税）」を選ぶと、比べられます');
  if (!plan.prefecture) return halt('都道府県を選ぶと、比べられます（健康保険の率が違うため）');
  if (owner.months < 12 && plan.profit === null) return halt('1 年の途中で始めたかやめた事業なので、1 年分の利益が分かりません。「比べる 1 年の利益」を入れると、比べられます');

  const compare = new CompanyCompare({ owner: { ...owner, months: 12 }, plan, law, month: i.month, living: i.living });
  const mid = plan.profit ?? compare.profit;
  if (mid <= 0) return halt('利益が出ていないので、比べられません。「比べる 1 年の利益」を入れると、計算します');
  const floor = compare.floor();
  if (floor === null) return halt('社会保険料の率の表が、まだ M2Office にありません');
  const fixed = plan.pay === null ? null : Math.max(floor, plan.pay);
  const pay = fixed ?? compare.best(mid, floor);

  // ---- 利益の幅。帳簿の見積もりの幅と、1 割の大きいほう ----
  const width = Math.ceil(Math.max(plan.profit === null ? i.spread : 0, mid / 10) / 10_000) * 10_000;
  const scenes: BkCompanyScene[] = [];
  for (const profit of [Math.max(0, mid - width), mid, mid + width]) {
    const sole = compare.sole(profit);
    const c = compare.company(profit, pay);
    if (!sole) return halt('個人のままの額を、計算できません');
    if (!c.years) return halt(c.taxStop);
    scenes.push({ profit, sole, company: c.years[1]!, first: c.years[0]!.kept - sole.left, three: sum(c.years.map((y) => y.kept)) - sole.left * COMPANY_YEARS, short: !compare.lasts(c.years) });
  }

  // ---- 利益ごとの線と、分かれ目 ----
  const step = GRID.find((g) => g * POINTS >= Math.max(mid * 1.6, 8_000_000)) ?? GRID.at(-1)!;
  const at = (profit: number): BkCompanyView['line'][number] => {
    const sole = compare.sole(profit)!.left;
    const c = compare.company(profit, fixed ?? compare.best(profit, floor, 50_000));
    return { profit, sole, company: c.years && compare.lasts(c.years) ? Math.round(sum(c.years.map((y) => y.kept)) / COMPANY_YEARS) : null };
  };
  // 個人のままでも赤字になる、ごく少ない利益は図に入れない
  const line = Array.from({ length: POINTS }, (_, n) => at((n + 1) * step)).filter((x) => x.sole >= 0);
  const wins = (x: BkCompanyView['line'][number]) => x.company !== null && x.company >= x.sole;
  // 「超えると逆転する」と言えるのは、そこから図の端まで法人のほうが多いときだけ
  const lose = line.findLastIndex((x) => !wins(x));
  let crossing: number | null = null;
  if (lose < line.length - 1) {
    let [low, high] = [lose < 0 ? 0 : line[lose]!.profit, line[lose + 1]!.profit];
    while (high - low > 100_000) { const m = Math.round((low + high) / 2 / 10_000) * 10_000; if (wins(at(m))) high = m; else low = m; }
    crossing = Math.ceil(high / 100_000) * 100_000;
  }

  const apart = outsiders(owner);
  const lacks = [
    ...(plan.yearlyCost === null ? ['会社の毎年の手続きにかかる費用（申告を頼むときの費用など）'] : []),
    ...(i.workers ? ['従業員の社会保険料の、会社の分。会社は、人数が少なくても社会保険に入ります'] : []),
    ...(apart > 0 ? [`年収 130 万円以上の家族（${apart} 人）の、別に払う健康保険料`] : []),
    ...(saved.facts.fundJoined ? ['経営セーフティ共済を、会社に引き継ぐときの手続き'] : []),
  ];
  const last = CORPORATE_TAX_RATES.at(-1)!;
  const head = {
    ...view, floor, scenes, line, crossing, lacks, changes: changesOf(i),
    notes: [
      `前提: ${plan.prefecture}、${BK_COMPANY_FORMS[plan.form]}、資本金 ${yen(plan.capital)}、本人は ${ageOn(owner.answers.birthDate, i.month)} 歳、扶養に入る配偶者は${owner.answers.spouse && canDepend(owner.answers.spouse) ? 'いる' : 'いない'}`,
      `社長の給与は、手取りが生活費（月 ${yen(i.living)}）をまかなえる額の中で、${fixed === null ? '会社と本人の手元を合わせたお金がいちばん多いもの' : '入れてもらった額'}にしました。下限は月 ${yen(floor)}です${plan.pay !== null && plan.pay < floor ? '（入れてもらった額では生活費に足りないので、下限で計算しました）' : ''}`,
      `会社の税と本人の税は、毎年同じ利益が続くとして ${COMPANY_YEARS} 年分を計算しました。表は 2 年目の形で、作るお金（${yen(setup)}）は作った年だけに入れています`,
      `作るお金は、登録免許税${plan.form === 'kk' ? 'と、定款の認証の手数料' : ''}です。電子定款で作るものとしました。印鑑や証明書の代金は入っていません`,
      `社会保険料は、協会けんぽ（${plan.prefecture}）のいまの率で計算しました。会社の分には、会社だけが納める拠出金（${CHILD_LEVY.percent}%）も入っています`,
      ...(!saved.living ? ['生活費は帳簿の引き出しの平均で、いま払っている国民年金も入っています。そのぶん、給与の下限は少し高めです'] : []),
      ...(line.some((x) => x.company === null) ? ['図で法人の線が無いところは、生活費をまかなう給与を払うと、会社のお金が足りなくなる利益です'] : []),
      '国民健康保険と国民年金は、それぞれの利益のときに払う額で計算し直しました。そのため、上の見込みと少し違うことがあります。前の年から繰り越した赤字は、入れていません',
      ...(compare.pensionOfSpouse > 0 ? ['配偶者は、いま国民年金を自分で納めていて、会社にすると扶養に入って納めなくてよくなるものとしました'] : []),
      ...(owner.statement.property ? ['不動産は、会社に移さず、個人で貸し続けるものとしました'] : []),
      ...(owner.family.length > 0 ? ['家族への給与は、会社にしても同じ額を払うものとしました'] : []),
      ...(`${i.month}-01` > last.until ? [`${last.until.slice(0, 4)} 年 ${Number(last.until.slice(5, 7)) + 1} 月からの法人税の率がまだ入っていないので、その前の年度の率で計算しました`] : []),
      '地方税は標準の率です。会社の所在地で変わります',
    ],
  };
  return { ...head, topic: topicOf(head, scenes[1]!) };
}
