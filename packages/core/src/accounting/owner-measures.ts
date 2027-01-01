/**
 * @file 個人事業主が、税と保険料を減らす手の比べ（仕様書 第61.22.6節、Q-772）。**その手を入れた場合と入れない場合を、2 回計算して差を出す。** 推論に計算させない。
 *
 * 守ること: 税と手元のお金を必ず並べる・お金が先に出て後で税がかかるものは、そう書く・金融商品としては勧めない・条件が分からないものは「使えるかもしれない」にして聞く。
 */

import { BK_OWNER_MEASURES, type BkOwnerFacts, type BkOwnerMeasure, type BkOwnerMeasureId, type BkOwnerOutlookSaved } from '@m2office/shared';
import { ageAtLeast } from '../hr/personal-deductions.js';
import { specialLimit } from './assets.js';
import { isExcluded } from './calc.js';
import type { ClosingBuilt } from './closing-service.js';
import { SAFETY_FUND, SIMPLE_LIMIT } from './law/measures.js';
import { IDECO, MUTUAL, PENSION } from './law/owner-taxes.js';
import { ownerOutcome, plainOwner, type OwnerInput, type OwnerScene } from './owner-outlook.js';
import { giftLimit, pensionMonthly, pensionMonths } from './owner-taxes.js';

const yen = (n: number): string => `${Math.round(n).toLocaleString('ja-JP')} 円`;
const dayText = (d: string): string => `${d.slice(0, 4)} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;
const sum = (l: readonly number[]) => l.reduce((n, x) => n + x, 0);

type Ask = BkOwnerMeasure['asks'][number];
const ASK: Record<Exclude<keyof BkOwnerFacts, 'insuredShare'>, Ask> = {
  mutualMonthly: { key: 'mutualMonthly', type: 'yen', label: 'いま払っている掛金（1 か月。無ければ 0）' },
  idecoMonthly: { key: 'idecoMonthly', type: 'yen', label: 'いま払っている掛金（1 か月。無ければ 0）' },
  pensionMore: { key: 'pensionMore', type: 'yen', label: '国民年金基金と付加保険料に払っている額（1 か月。無ければ 0）' },
  fundJoined: { key: 'fundJoined', type: 'yesno', label: '経営セーフティ共済に、もう入っていますか' },
  fundBalance: { key: 'fundBalance', type: 'yen', label: 'いまの積立の合計' },
  fundLeftOn: { key: 'fundLeftOn', type: 'day', label: '前に解約した日（あれば）' },
  familyHelper: { key: 'familyHelper', type: 'yesno', label: 'ほかに仕事が無く、1 年の半分より長く事業を手伝える、15 歳以上の家族がいますか' },
  familyCounted: { key: 'familyCounted', type: 'yesno', label: 'その家族は、いまの配偶者控除の相手ですか' },
  simpleRate: { key: 'simpleRate', type: 'rate', label: 'みなし仕入率（卸売 90・小売 80・製造と建設 70・飲食など 60・サービス 50・不動産 40）' },
  bigPurchase: { key: 'bigPurchase', type: 'yesno', label: '来年に、1,000 万円以上の設備や建物を買いますか' },
};

/** 比べに使うもの。 */
export interface OwnerCompare {
  built: ClosingBuilt;
  input: OwnerInput;
  saved: BkOwnerOutlookSaved;
  today: string;
  /** 確定申告の期限 */
  due: string;
  /** 前の年の課税売上高（消費税の簡易課税の条件）。分からなければ `null` */
  previousSales: number | null;
}

/** 手の比べを作る。 */
export function compareOwner(x: OwnerCompare): { measures: BkOwnerMeasure[]; scene: OwnerScene | null } {
  const { built: b, input: i, saved, today, due } = x;
  const { facts } = saved;
  const { p, year } = i;
  const settings = b.books.settings;
  const blue = i.statement.filing === 'blue';
  const end = `${year}-12-31`;
  const live = today <= end;
  const base = plainOwner(p);
  const plain = ownerOutcome(i, base);
  const picked = (id: BkOwnerMeasureId) => saved.chosen.find((c) => c.id === id) ?? null;
  const out: BkOwnerMeasure[] = [];
  const steps = new Map<BkOwnerMeasureId, (s: OwnerScene) => OwnerScene>();
  const taxOf = (o: typeof plain) => (o.business === null || (i.taxable && o.consumption === null) ? null : o.income + o.resident + o.business + (o.consumption ?? 0) + o.kin);
  type Put = Omit<BkOwnerMeasure, 'id' | 'title' | 'tax' | 'insurance' | 'cash' | 'chosen' | 'done' | 'asks' | 'untilText' | 'unit'> & Partial<Pick<BkOwnerMeasure, 'tax' | 'cash' | 'done' | 'unit'>> & { asks?: (keyof typeof ASK)[] };
  const add = (id: BkOwnerMeasureId, m: Put, step?: (s: OwnerScene) => OwnerScene) => {
    let [tax, insurance, cash] = [m.tax ?? null, null as number | null, m.cash ?? null];
    if (step && m.state !== 'no') {
      const next = ownerOutcome(i, step(base));
      const [t0, t1] = [taxOf(plain), taxOf(next)];
      if (t0 !== null && t1 !== null) tax = t1 - t0;
      if (plain.insurance !== null && next.insurance !== null) insurance = next.insurance - plain.insurance;
      if (plain.cash !== null && next.cash !== null) cash = next.cash - plain.cash;
      steps.set(id, step);
    }
    out.push({
      ...m, id, title: BK_OWNER_MEASURES[id], unit: m.unit ?? 'total', tax, insurance, cash, asks: (m.asks ?? []).map((k) => ASK[k]), untilText: m.until ? `${dayText(m.until)}まで` : '',
      chosen: !!picked(id) && !picked(id)!.done && m.state !== 'no', done: m.done ?? !!picked(id)?.done,
    });
  };
  const amountOf = (id: BkOwnerMeasureId, first: number | null, max = Infinity) => { const a = picked(id)?.amount ?? first; return a === null || a <= 0 ? null : Math.min(a, max); };
  // 今年、これから払える月の数
  const months = !live ? 0 : today.slice(0, 4) === String(year) ? 13 - Number(today.slice(5, 7)) : 12;
  const taxable = plain.tax.boxes['31'] ?? 0;
  // 初めの案は、課税される所得と、手元のお金の見込みの半分を超えない額にする
  const first = (max: number, step: number) => Math.floor(Math.min(max, taxable / Math.max(1, months), Math.max(0, plain.cash ?? 0) / 2 / Math.max(1, months)) / step) * step;
  const birth = i.answers.birthDate;
  const { excluded } = { excluded: isExcluded(settings) };
  const buy = (s: OwnerScene, price: number): OwnerScene => ({ ...s, scene: { ...s.scene, pretax: s.scene.pretax - price, cash: s.scene.cash - price - (excluded ? Math.floor(price / 10) : 0), paid: s.scene.paid + (!i.taxable ? 0 : excluded ? Math.floor(price / 10) : Math.floor((price * 10) / 110)) } });

  // ---- 青色申告特別控除の上乗せ（申告の期限まで選べる） ----
  if (blue && today <= due) {
    const a = i.statement.answers;
    const [max, top] = [i.statement.deduction.max, year >= 2027 ? 750_000 : 650_000];
    const want = { etax: true, goodBooks: a.goodBooks || (year >= 2027 && a.etax) };
    if (max < top && max > 0 && (i.statement.business || i.statement.property?.scale.business)) {
      const books = want.goodBooks && !a.goodBooks;
      add('blue', {
        kind: 'cut', state: books ? 'maybe' : 'ok', amount: null, input: false, until: books ? end : due, later: '変わりません',
        how: [
          i.statement.deduction.why,
          books ? '75 万円にするには、優良な電子帳簿か、送り合う請求書などのデジタルシームレス保存の届出を税務署に出し、その決まりどおりに残します。M2Office の帳簿は、優良な電子帳簿とはうたっていません'
            : `e-Tax で期限までに送ると、控除が ${max / 10_000} 万円から 65 万円になります`,
        ],
        filing: books ? '届出を出したら、「決算書」で印を付けます' : '「決算書」の「確定申告を e-Tax で送る」に印を付けます',
      }, (s) => ({ ...s, blue: want }));
    }
  }
  if (live) {
    // ---- 小規模企業共済 ----
    const mutualNow = facts.mutualMonthly ?? 0;
    const mutualMax = Math.max(0, MUTUAL.monthMax - mutualNow);
    const mutual = amountOf('mutual', first(mutualMax, MUTUAL.step) || null, mutualMax);
    const later = `やめたときに受け取るお金に、税がかかります（一度に受け取れば退職金、分けて受け取れば年金と同じ扱い）。自分の都合でやめると、${MUTUAL.full} か月（20 年）より短ければ払った額より少なく、${MUTUAL.none} か月より短ければ戻りません`;
    add('mutual', {
      kind: 'defer', state: mutualMax === 0 ? 'no' : facts.mutualMonthly === undefined ? 'maybe' : 'ok', amount: mutual, input: mutualMax > 0, unit: 'month', until: end, later,
      how: [
        `掛金は月 ${yen(MUTUAL.monthMin)}から ${yen(MUTUAL.monthMax)}（${MUTUAL.step} 円きざみ）。払った額の全部を、所得から引けます。あと月 ${yen(mutualMax)}まで増やせます`, `計算は、今年の残り ${months} か月に払う分です。1 年以内の前払いもできます`,
        `従業員が ${MUTUAL.employees} 人以下（商業と、宿泊・娯楽を除くサービス業は ${MUTUAL.employeesTrade} 人以下）の事業主が入れます`, '国民健康保険料と個人事業税は減りません',
      ],
      filing: '中小機構か、取り扱う金融機関で申し込みます。払った額は「確定申告」の「保険料と掛金」に入れます', asks: ['mutualMonthly'],
    }, mutual === null ? undefined : (s) => ({ ...s, small: s.small + mutual * months, cash: s.cash - mutual * months }));

    // ---- iDeCo ----
    const old = ageAtLeast(birth, year, IDECO.ageOut);
    const idecoMax = old ? 0 : Math.max(0, Math.floor((IDECO.monthMax - (facts.pensionMore ?? 0) - (facts.idecoMonthly ?? 0)) / IDECO.step) * IDECO.step);
    const wish = first(idecoMax, IDECO.step);
    const ideco = amountOf('ideco', wish >= IDECO.monthMin || (facts.idecoMonthly ?? 0) > 0 ? wish || null : null, idecoMax);
    add('ideco', {
      kind: 'defer', state: idecoMax === 0 ? 'no' : facts.idecoMonthly === undefined || facts.pensionMore === undefined ? 'maybe' : 'ok', amount: ideco, input: idecoMax > 0, unit: 'month', until: end,
      later: `${IDECO.ageOut} 歳まで引き出せません。受け取るときに、税がかかります。預けたお金は運用のしかたで増減し、払った額より少なくなることもあります`,
      how: [
        ...(old ? [`${IDECO.ageOut} 歳からは、国民年金に任意で入っている人などだけが払えます`] : [`掛金は月 ${yen(IDECO.monthMin)}から。国民年金基金・付加保険料と合わせて月 ${yen(IDECO.monthMax)}まで。払った額の全部を、所得から引けます。あと月 ${yen(idecoMax)}まで`]),
        `計算は、今年の残り ${months} か月に払う分です。申し込みから始まるまでに 1〜2 か月かかります`, '国民健康保険料と個人事業税は減りません',
      ],
      filing: '金融機関で申し込みます。払った額は「確定申告」の「保険料と掛金」に入れます', asks: old ? [] : ['idecoMonthly', 'pensionMore'],
    }, ideco === null ? undefined : (s) => ({ ...s, small: s.small + ideco * months, cash: s.cash - ideco * months }));

    // ---- 国民年金の先払いと付加保険料 ----
    const ahead = pensionMonths(year + 1, birth).filter((m) => m <= `${year + 1}-03`);
    const rest = pensionMonths(year, birth).filter((m) => m >= today.slice(0, 7));
    const prepay = sum(ahead.map(pensionMonthly));
    const extra = PENSION.extra * rest.length;
    add('pension', {
      kind: 'defer', state: ahead.length + rest.length === 0 ? 'no' : 'ok', amount: null, input: false, until: end, later: `先払いの分は、来年に払わずに済みます。付加保険料は、払った月の数 × ${PENSION.extraBack} 円が、毎年の年金に足されます`,
      how: ahead.length + rest.length === 0 ? [`国民年金を納めるのは ${PENSION.ageTo} 歳になるまでです`] : [
        `来年 1〜3 月の分（${yen(prepay)}）を年内に払うと、今年の所得から引けます。計算には、割引を入れていません`, `付加保険料は月 ${PENSION.extra} 円です。計算は、今年の残り ${rest.length} か月の ${yen(extra)}です。付加保険料を払うと、iDeCo の上限がその分減ります`, '勤め先の厚生年金に入っている人と、国民年金基金に入っている人は、付加保険料を払えません',
      ],
      filing: '先払いは年金事務所の納付書か口座振替で、付加保険料は市区町村の窓口で申し込みます',
    }, (s) => ({ ...s, social: s.social + prepay + extra, cash: s.cash - prepay - extra }));

    // ---- 経営セーフティ共済（事業の必要経費。不動産だけの人は使えない） ----
    const room = Math.max(0, SAFETY_FUND.total - (facts.fundJoined === false ? 0 : facts.fundBalance ?? 0));
    const back = facts.fundLeftOn ? `${Number(facts.fundLeftOn.slice(0, 4)) + 2}${facts.fundLeftOn.slice(4)}` : '';
    const blocked = !!back && end < back;
    const shop = i.statement.business;
    const fundMax = Math.min(room, SAFETY_FUND.monthMax * (SAFETY_FUND.prepay + Math.max(1, p.left.length) - 1));
    const wishFund = Math.floor(Math.min(SAFETY_FUND.monthMax * SAFETY_FUND.prepay, room, taxable, Math.max(0, plain.cash ?? 0) / 2) / 5_000) * 5_000;
    const fund = blocked || !shop ? null : amountOf('fund', wishFund || null, fundMax);
    add('fund', {
      kind: 'defer', state: blocked || !shop || room <= 0 ? 'no' : facts.fundJoined === false || (facts.fundJoined === true && facts.fundBalance !== undefined) ? 'ok' : 'maybe', amount: fund, input: !blocked && shop && room > 0, until: end,
      later: `解約して戻ったお金は、その年の事業の収入になり、税がかかります。納めた月が ${SAFETY_FUND.full} か月に満たないと戻る額が減り、${SAFETY_FUND.none} か月に満たないと戻りません`,
      how: [
        ...(shop ? [] : ['事業の必要経費にできる掛金です。不動産の所得だけの人は、経費にできません']), `掛金は月 5,000 円から 20 万円、合計 800 万円まで（残り ${yen(room)}）。1 年以内の前払いは、払った年の経費にできます`, '取引先が倒産したときに、掛金の 10 倍までを借りられる、国の共済です。1 年以上続けている事業主だけが入れます',
        ...(blocked ? [`前に解約した日から 2 年（${dayText(back)}まで）は、入り直しても経費にできません`] : []),
      ],
      filing: '確定申告のときに、特定の基金に対する負担金等の必要経費算入に関する明細書を付けます（M2Office では作れません）', asks: [...(facts.fundJoined === undefined ? ['fundJoined' as const] : []), ...(facts.fundJoined ? ['fundBalance' as const] : []), 'fundLeftOn'],
    }, fund === null ? undefined : (s) => ({ ...s, scene: { ...s.scene, pretax: s.scene.pretax - fund, cash: s.scene.cash - fund } }));

    // ---- 少額の資産 ----
    const each = specialLimit(today);
    if (each > 0) {
      const left = b.view.specialLeft;
      const price = amountOf('small', null, left);
      add('small', {
        kind: 'defer', state: !blue || left <= 0 ? 'no' : 'ok', amount: price, input: blue && left > 0, until: end, later: '来年から経費にする分が無くなります。償却資産税の対象になります',
        how: [...(blue ? [] : ['青色申告の人だけが使えます']), `1 つ ${each / 10_000} 万円未満のものを、買った年に全額経費にできます。1 年の合計で 300 万円まで（残り ${yen(left)}）`, '年内に使い始めたものだけです。要らないものを買うと、手元のお金が減るだけです'], filing: '「固定資産の台帳」で「少額の特例」を選ぶと、決算書に入ります',
      }, price === null ? undefined : (s) => buy(s, price));
    }

    // ---- 家族への給与 ----
    const paid = i.family.length > 0;
    const months2 = Math.max(0, p.left.length);
    const wage = !blue || facts.familyHelper !== true || months2 === 0 ? null : amountOf('family', 80_000);
    add('family', {
      kind: 'cut', state: !blue || facts.familyHelper === false || months2 === 0 ? 'no' : facts.familyHelper === undefined ? 'maybe' : 'ok', amount: wage, input: blue && facts.familyHelper === true && months2 > 0, unit: 'month', until: end, later: '毎月、決まった額を払い続けます。払うのをやめるときも届け出ます',
      how: [
        ...(blue ? [] : ['白色申告では、給与は経費になりません。代わりに専従者控除（配偶者 86 万円・ほかの家族 50 万円まで）があります']), ...(paid ? ['いまの家族の従業員のほかに、もう 1 人に払うときの計算です'] : []),
        '手伝いの中身に見合う額だけです。受け取る家族は、配偶者控除・扶養控除の対象から外れます', `計算は、残り ${months2} か月に払う分です。受け取る家族の所得税と住民税は入れました。手元のお金は、家族が受け取る分も含めた額です`,
      ],
      filing: '払い始めてから 2 か月以内に、税務署へ「青色事業専従者給与に関する届出書」を出します', asks: blue ? ['familyHelper', ...(facts.familyHelper && i.answers.spouse ? ['familyCounted' as const] : [])] : [],
    }, wage === null ? undefined : (s) => ({ ...s, family: { pay: wage * months2, counted: facts.familyCounted === true }, scene: { ...s.scene, pretax: s.scene.pretax - wage * months2, cash: s.scene.cash - wage * months2 } }));

    // ---- ふるさと納税 ----
    const given = sum(i.answers.gifts.filter((g) => g.kind === 'furusato').map((g) => g.amount));
    const cap = giftLimit(year, plain.residentTax);
    const more = Math.max(0, cap - given);
    const gift = amountOf('furusato', more || null);
    add('furusato', {
      kind: 'cut', state: cap === 0 ? 'no' : 'ok', amount: gift, input: cap > 0, until: end, later: '変わりません。住民税は、来年の 6 月からの分が減ります',
      how: cap === 0 ? ['住民税の所得割がかからない見込みなので、税はほとんど減りません'] : [
        `自己負担が 2,000 円で済む寄附は、合わせて ${yen(cap)}ほどまでの見込みです${given > 0 ? `（もう ${yen(given)}が入っています）` : ''}。利益が減ると、この額も減ります。余裕を見てください`, '寄附のお礼の品の分は、この額に入っていません。確定申告をする人は、申告しなくてよい特例（ワンストップ特例）は使えません',
      ],
      filing: '寄附の証明書を、「確定申告」で読み込みます',
    }, gift === null ? undefined : (s) => ({ ...s, gift: s.gift + gift, cash: s.cash - gift }));

    // ---- 消費税の計算方法（来年） ----
    const rule = settings.taxRule;
    if (i.taxable && rule && x.previousSales !== null && x.previousSales <= SIMPLE_LIMIT) {
      const simple = rule === 'simple';
      const rate = facts.simpleRate ?? b.view.answers.simpleRate;
      const round = (n: number) => (n > 0 ? Math.floor(n / 100) * 100 : n);
      const { received, paid: bought } = p.scene;
      const next = p.nextTax;
      const normal = round(received + next.received - bought - next.paid);
      const eased = rate === null ? null : round(Math.floor(((received + next.received - next.food) * (100 - rate)) / 100));
      const diff = eased === null ? null : simple ? normal - eased : eased - normal;
      const big = facts.bigPurchase === true;
      add('simple', {
        kind: 'next', state: diff === null ? 'maybe' : diff >= 0 || (big && !simple) ? 'no' : facts.bigPurchase === undefined ? 'maybe' : 'ok', amount: null, input: false, until: end, tax: diff, cash: diff === null ? null : -diff, later: '来年の消費税が変わります。今年の税は変わりません',
        how: [
          `いまは${simple ? '簡易課税' : '原則の計算'}です。${eased === null ? 'みなし仕入率を答えると比べられます' : `今年と同じ売上と仕入なら、来年の消費税は、原則で ${yen(normal)}、簡易課税で ${yen(eased)}`}`, `簡易課税を選べるのは、2 つ前の年の課税売上高が 5,000 万円以下の人です`,
          ...(diff !== null && diff >= 0 ? ['いまの計算方法のほうが、少なくて済む見込みです'] : []), simple ? '簡易課税は、選んでから 2 年たたないと、やめられません' : '選ぶと 2 年は続けます',
        ],
        filing: `年の終わりの日までに、税務署へ「消費税簡易課税制度選択${simple ? '不適用' : ''}届出書」を出します`, asks: ['simpleRate', 'bigPurchase'],
      });
    }
  }
  const rank = (m: BkOwnerMeasure) => (m.state === 'no' ? 1 : 0);
  out.sort((m, n) => rank(m) - rank(n) || (m.tax ?? 0) - (n.tax ?? 0));
  const used = out.filter((m) => m.chosen && !m.done).flatMap((m) => { const f = steps.get(m.id); return f ? [f] : []; });
  return { measures: out, scene: used.length > 0 ? used.reduce((s, f) => f(s), base) : null };
}
