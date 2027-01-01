/**
 * @file 税を減らす特例の比べ（仕様書 第58.21.3節、ADR-0185）。**特例を入れた場合と入れない場合の税額を、2 回計算して差を出す。** 率を掛けた概算にしない。推論に計算させない。
 *
 * 守ること（第58.21.1節）: 税と手元のお金を必ず並べる・条件が分からないものは「使えるかもしれない」にして聞く・申告書をまだ作れないものは、額の隣に書く・特定の会社の商品を勧めない。
 */

import { FOOD_OFF_NEXT, isFoodYear } from './deadlines.js';
import { FOOD_CUT } from './law/deadlines.js';
import { BK_MEASURES, bkMonthEnd, bkShiftMonth, type BkLeftover, type BkMeasure, type BkMeasureAsk, type BkMeasureId, type BkOutlookSaved } from '@m2office/shared';
import { isExcluded } from './calc.js';
import type { ClosingBuilt } from './closing-service.js';
import { specialLimit } from './assets.js';
import { incentiveAssets } from './equipment.js';
import { EQUIPMENT, PLANNED_CHANGES, SAFETY_FUND, SIMPLE_LIMIT, WAGE_CREDIT } from './law/measures.js';
import type { Outcome, Projection, Scene } from './outlook.js';
import { consumptionFromBooks, returnDue, taxableSales } from './returns/books.js';
import { corporateRates, nationalTaxes } from './tax-estimate.js';
import { wageCredit, wageGap, wageStop } from './wage-credit.js';

const yen = (n: number): string => `${Math.round(n).toLocaleString('ja-JP')} 円`;
const man = (n: number): string => (Math.abs(n) >= 10_000 && n % 10_000 === 0 ? `${(n / 10_000).toLocaleString('ja-JP')} 万円` : yen(n));
const dayText = (d: string): string => `${d.slice(0, 4)} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;

/** 前の年度から使うもの。 */
export interface PreviousYear {
  /** 所得と、所得税の控除の前の法人税額・地方法人税額・防衛特別法人税額。税額を出せなければ `null` */
  tax: { income: number; corporate: number; defense: number } | null;
  /** 課税売上高（消費税の簡易課税の条件）。帳簿が 1 年分そろっていなければ `null` */
  taxableSales: number | null;
}

/** 前の年度の決算から、比べに使う額を取り出す。 */
export function previousYear(b: ClosingBuilt | null): PreviousYear {
  if (!b) return { tax: null, taxableSales: null };
  const r = corporateRates(b.estimate.startDay);
  const t = b.view.tax;
  const n = t.stop || !r ? null : nationalTaxes(t.income, b.months, r, b.estimate.more?.credit);
  // 申告と同じ数え方（非課税と対象外の売上を含めない）。1 年に満たない年度は、1 年の額に直す
  const net = taxableSales(consumptionFromBooks({ from: b.view.from, to: b.view.to, months: b.months, entries: b.entries, accounts: b.books.accounts, settings: b.books.settings, answers: b.view.answers, baseSales: null }));
  return { tax: n ? { income: t.income, corporate: n.corporate, defense: n.defense } : null, taxableSales: b.view.partial ? null : Math.floor((net * 12) / b.months) };
}

/** 比べた結果。 */
export interface Compared { measures: BkMeasure[]; /** 選んだものをすべて入れた条件。選んでいなければ `null` */ scene: Scene | null; leftovers: BkLeftover[]; planned: string[] }

const ASK: Record<BkMeasureAsk['key'], BkMeasureAsk> = {
  independent: { key: 'independent', type: 'yesno', label: '大きな会社（資本金 1 億円超など）の子会社か', words: ['株を半分以上は持たれていない', '株を半分以上持たれている'] },
  investSpecial: { key: 'investSpecial', type: 'yesno', label: 'どちらで比べるか', words: ['30% の特別償却', '7% の税額控除'] },
  strengthenSpecial: { key: 'strengthenSpecial', type: 'yesno', label: 'どちらで比べるか', words: ['全額の即時償却', '税額控除'] },
  certifiedPlan: { key: 'certifiedPlan', type: 'yesno', label: '経営力向上計画の認定がありますか' },
  fundJoined: { key: 'fundJoined', type: 'yesno', label: '経営セーフティ共済に、もう入っていますか' },
  fundBalance: { key: 'fundBalance', type: 'yen', label: 'いまの積立の合計' },
  fundLeftOn: { key: 'fundLeftOn', type: 'day', label: '前に解約した日（あれば）' },
  simpleRate: { key: 'simpleRate', type: 'rate', label: 'みなし仕入率（卸売 90・小売 80・製造と建設 70・飲食など 60・サービス 50・不動産 40）' },
  bigPurchase: { key: 'bigPurchase', type: 'yesno', label: '来年度に、1,000 万円以上の設備や建物を買いますか' },
};

/** 特例の比べを作る。税額を計算できる見込みだけを渡す。 */
export function compareMeasures(b: ClosingBuilt, p: Projection, saved: BkOutlookSaved, prev: PreviousYear, today: string): Compared {
  const { view, books: c, estimate } = b;
  const { facts } = saved;
  const corp = b.answered.answers;
  const base = p.scene;
  const start = estimate.startDay;
  const end = bkMonthEnd(view.to);
  const due = returnDue(view.to, false);
  const live = today <= end;
  const excluded = isExcluded(c.settings);
  const taxable = c.settings.taxpayer === 'taxable';
  const capital = view.answers.capital ?? 0;
  const plain = p.evaluate({ ...base, wageCredit: false });
  const before = plain.pretax + plain.estimate.adjustments.reduce((n, x) => n + x.amount, 0);
  const deficit = before < 0;
  const picked = (id: BkMeasureId) => saved.chosen.find((x) => x.id === id) ?? null;
  const out: BkMeasure[] = [];
  const steps = new Map<BkMeasureId, (s: Scene) => Scene>();
  const add = (id: BkMeasureId, m: Omit<BkMeasure, 'id' | 'title' | 'tax' | 'cash' | 'chosen' | 'done' | 'asks' | 'untilText' | 'gap' | 'filing' | 'later'> & Partial<Pick<BkMeasure, 'tax' | 'cash' | 'gap' | 'filing' | 'later' | 'done'>> & { asks?: (keyof typeof ASK)[] }, step?: (s: Scene) => Scene, from: Scene = { ...base, wageCredit: false }) => {
    let [tax, cash] = [m.tax ?? null, m.cash ?? null];
    if (step) {
      const [x, y] = [p.evaluate(from), p.evaluate(step(from))];
      // 消費税の増減も、税に入れる
      if (x.tax !== null && y.tax !== null) tax = y.tax - x.tax + (y.consumption ?? 0) - (x.consumption ?? 0);
      if (x.cash !== null && y.cash !== null) cash = y.cash - x.cash;
      steps.set(id, step);
    }
    out.push({
      gap: '', filing: '', later: '', ...m, id, title: BK_MEASURES[id], tax, cash, asks: (m.asks ?? []).map((k) => ASK[k]), untilText: m.until ? `${dayText(m.until)}まで` : '',
      chosen: !!picked(id) && !picked(id)!.done && m.state !== 'no', done: m.done ?? !!picked(id)?.done,
    });
  };
  const amountOf = (id: BkMeasureId, first: number | null, max = Infinity) => { const a = picked(id)?.amount ?? first; return a === null || a <= 0 ? null : Math.min(a, max); };
  const blueHow = corp.blue ? [] : ['青色申告の会社だけが使えます。「申告」の「法人税」で答えてください'];
  const small = facts.independent === true || corp.wages.checked;
  const stateOf = (...sure: boolean[]): BkMeasure['state'] => (facts.independent === false ? 'no' : small && corp.blue && sure.every(Boolean) ? 'ok' : 'maybe');
  const bigHow = facts.independent === false ? ['大きな会社に株の半分以上を持たれている会社は、使えません'] : [];
  const askBig = small || facts.independent === false ? [] : ['independent' as const];
  /** 買ったものの、条件への影響（`cost` は今年の費用にする額）。 */
  const buy = (s: Scene, price: number, cost: number): Scene => ({ ...s, pretax: s.pretax - cost, cash: s.cash - price - (excluded ? Math.floor(price / 10) : 0), paid: s.paid + (!taxable ? 0 : excluded ? Math.floor(price / 10) : Math.floor((price * 10) / 110)) });

  // ---- 賃上げの税額控除 ----
  const input = { ...plain.wage, use: true };
  const inLaw = start >= WAGE_CREDIT.from && start <= WAGE_CREDIT.until;
  const credited = (o: Outcome, s: Scene) => wageCredit({ ...o.wage, use: s.wageCredit }, o.gross);
  let wagesUsable = false;
  if (inLaw && !deficit && base.wages > 0) {
    const unknown = b.wages.beforeMonths === 0 && corp.wages.before.total === null;
    const no = unknown ? '' : wageStop(input);
    const until = live ? end : due;
    const filing = '申告書（別表六(二十四)など）は、「申告」の「法人税」で M2Office が作ります';
    if (no) { if (start.slice(0, 7) !== c.start || input.founded) add('wages', { kind: 'cut', state: 'no', amount: null, input: false, until, how: [no] }); }
    else if (unknown) add('wages', { kind: 'cut', state: 'maybe', amount: null, input: false, until, how: ['前の年度の、従業員の給与の合計が要ります。「申告」の「法人税」の「賃上げの控除」に入れてください'], filing });
    else {
      const w = wageCredit(input, plain.gross);
      const gap = live ? wageGap(input) : null;
      const near = gap && gap.more <= w.base * 0.05 ? gap : null;
      const after = near ? p.evaluate({ ...base, wageCredit: true, wages: base.wages + near.more, pretax: base.pretax - Math.round(near.more * (1 + p.welfareRate)) }) : null;
      const then = after ? wageCredit({ ...after.wage, use: true }, after.gross).used : 0;
      const gapText = near && then > w.used ? `従業員の給与があと ${yen(near.more)}増えると ${near.at}% に届き、控除は ${yen(w.used)}から ${yen(then)}になります` : '';
      const how = [
        `従業員の給与の合計は ${yen(w.pay)}の見込みで、前の年度（${yen(w.base)}）より ${Math.floor(w.ratio * 1000) / 10}% の増です`,
        ...(w.rate > 0 ? [`増えた額の ${w.rate}%。法人税額の 20%（${yen(w.cap)}）まで${w.limit > w.used ? `。引き切れない ${yen(w.limit - w.used)}は、5 年繰り越せます` : ''}`] : ['1.5% 以上の増で 15%、2.5% 以上で 30% を、法人税から引けます']),
        '役員の家族への給与と、雇用の助成金（雇用調整助成金などを除く）は、「申告」の「法人税」で除いてください', ...(corp.wages.certified ? [] : ['くるみん・えるぼしなどの認定があれば、5% が足されます']), ...blueHow, ...bigHow,
      ];
      wagesUsable = facts.independent !== false;
      if (w.total > 0) add('wages', { kind: 'cut', state: stateOf(), amount: null, input: false, until, how, gap: gapText, filing, asks: askBig, done: corp.wages.use, later: '変わりません' }, (s) => ({ ...s, wageCredit: true }));
      else if (gapText) add('wages', { kind: 'cut', state: facts.independent === false ? 'no' : 'near', amount: null, input: false, until, how, gap: gapText, filing, asks: askBig });
    }
  }

  // ---- 設備 ----
  const filing = '決算の「固定資産と減価償却」で、買ったものにこの特例を選びます。申告書と付表は、「申告」で M2Office が作ります';
  const favored = incentiveAssets(view.assets, start, end);
  if (!deficit && live) {
    for (const id of ['invest', 'strengthen'] as const) {
      const law = EQUIPMENT[id];
      const until = law.until < end ? law.until : end;
      if (start > law.until || today > until) continue;
      const price = amountOf(id, null);
      const canCredit = id === 'strengthen' || capital <= law.creditCapital;
      const special = (id === 'invest' ? facts.investSpecial : facts.strengthenSpecial) === true || !canCredit;
      const rate = id === 'strengthen' && capital > law.creditCapital ? EQUIPMENT.strengthen.creditLarge : law.credit;
      const state = id === 'strengthen' && facts.certifiedPlan === false ? 'no' : 'maybe';
      add(id, {
        kind: special ? 'defer' : 'cut', state: facts.independent === false ? 'no' : state, amount: price, input: true, until, filing, ...(favored.some((a) => a.incentive.law === id) ? { done: true } : {}),
        how: [
          id === 'invest' ? '新品の機械 160 万円以上・工具 120 万円以上・ソフトウェア 70 万円以上・3.5 トン以上の貨物車など。使えない業種があります' : '国の認定を受けた経営力向上計画に載せた設備だけです。認定は、買う前に受けます。建物は率が低く、この計算には合いません',
          special ? `買った額の ${law.special}% を、ふつうの減価償却のほかに、今年の費用にします` : `買った額の ${rate}% を、法人税から引きます（2 つの設備の特例を合わせて、法人税額の 20% まで）`,
          'ふつうの減価償却の分は、この額に入っていません', ...(canCredit ? [] : ['資本金が 3,000 万円を超えるため、税額控除は選べません']), ...blueHow, ...bigHow, ...(state === 'no' ? ['計画の認定が無いと使えません'] : []),
        ],
        later: special ? '後の年度の減価償却が、その分減ります' : '変わりません。引き切れない額は 1 年だけ繰り越せます', asks: [...askBig, ...(id === 'strengthen' && facts.certifiedPlan === undefined ? ['certifiedPlan' as const] : []), ...(canCredit ? [id === 'invest' ? 'investSpecial' as const : 'strengthenSpecial' as const] : [])],
      }, price === null ? undefined : (s) => { const x = buy(s, price, special ? Math.floor((price * law.special) / 100) : 0); return special ? x : { ...x, equipment: x.equipment + Math.floor((price * rate) / 100) }; });
    }

    // ---- 少額の資産 ----
    const each = specialLimit(today);
    if (each > 0) {
      const price = amountOf('small', null, view.specialLeft);
      add('small', {
        kind: 'defer', state: view.specialLeft <= 0 || (view.answers.employees ?? 0) > 400 ? 'no' : stateOf(), amount: price, input: view.specialLeft > 0, until: end,
        how: [`1 つ ${man(each)}未満のものを、買った年度に全額費用にできます。年度の合計で 300 万円まで（残り ${yen(view.specialLeft)}）`, '年度のうちに使い始めたものだけです。要らないものを買うと、手元のお金が減るだけです', ...blueHow, ...bigHow],
        later: '後の年度に費用にする分が無くなります。償却資産税の対象になります', filing: '「固定資産の台帳」で「少額の特例」を選ぶと、申告書に入ります', asks: askBig,
      }, price === null ? undefined : (s) => buy(s, price, price));
    }

    // ---- 経営セーフティ共済 ----
    const balance = facts.fundJoined === false ? 0 : facts.fundBalance ?? 0;
    const room = Math.max(0, SAFETY_FUND.total - balance);
    const most = Math.min(room, SAFETY_FUND.monthMax * (SAFETY_FUND.prepay + Math.max(1, p.left.length) - 1));
    const afterLeave = facts.fundLeftOn ? `${Number(facts.fundLeftOn.slice(0, 4)) + 2}${facts.fundLeftOn.slice(4)}` : '';
    const blocked = !!afterLeave && end < afterLeave;
    // 手元のお金の見込みの半分を超える額は、初めの案にしない
    const cashRoom = Math.floor(Math.max(0, plain.cash ?? 0) / 2 / 10_000) * 10_000;
    const first = Math.floor(Math.min(SAFETY_FUND.monthMax * SAFETY_FUND.prepay, room, Math.max(0, plain.estimate.income), cashRoom) / 5000) * 5000;
    const pay = blocked ? null : amountOf('fund', first || null, most);
    const known = facts.fundJoined === false || (facts.fundJoined === true && facts.fundBalance !== undefined);
    add('fund', {
      kind: 'defer', state: blocked || room <= 0 ? 'no' : known ? 'ok' : 'maybe', amount: pay, input: !blocked && room > 0, until: end,
      how: [
        `掛金は月 5,000 円から 20 万円、合計 800 万円まで（残り ${yen(room)}）。1 年以内の前払いは、払った年度の費用にできます`, '取引先が倒産したときに、掛金の 10 倍（8,000 万円）と、回収できない額の、少ないほうまで借りられる、国の共済です', '1 年以上続けている中小企業だけが入れます。手続きの時間がかかるので、早めに申し込みます',
        ...(blocked ? [`前に解約した日から 2 年（${dayText(afterLeave)}まで）は、入り直しても費用にできません`] : []),
      ],
      later: `解約して戻るときに、税がかかります。納めた月が ${SAFETY_FUND.full} か月に満たないと戻る額が減り、${SAFETY_FUND.none} か月に満たないと戻りません`, filing: '申告書（別表十(八)）は、「申告」の「法人税」で M2Office が作ります',
      asks: [...(facts.fundJoined === undefined ? ['fundJoined' as const] : []), ...(facts.fundJoined ? ['fundBalance' as const] : []), 'fundLeftOn'],
    }, pay === null ? undefined : (s) => ({ ...s, pretax: s.pretax - pay, cash: s.cash - pay }));

    // ---- 決算の賞与 ----
    const gap = wagesUsable ? wageGap(input) : null;
    const bonus = amountOf('bonus', gap && gap.more <= input.before.total * 0.05 ? Math.ceil(gap.more / 1000) * 1000 : null);
    const cost = bonus === null ? 0 : Math.round(bonus * (1 + p.welfareRate));
    const withCredit = { ...base, wageCredit: wagesUsable };
    const give = (s: Scene): Scene => ({ ...s, pretax: s.pretax - cost, cash: s.cash - cost, wages: s.wages + (bonus ?? 0) });
    const [w0, w1] = bonus !== null && wagesUsable ? [credited(p.evaluate(withCredit), withCredit).used, credited(p.evaluate(give(withCredit)), withCredit).used] : [0, 0];
    if (base.wages > 0) add('bonus', {
      kind: 'pay', state: 'maybe', amount: bonus, input: true, until: end,
      how: [
        '年度のうちに、一人ずつに額を伝え、伝えた全員に、年度の終わりの翌日から 1 か月以内に払います。伝えた記録を残します', ...(p.welfareRate > 0 ? [`会社が払う社会保険料（${yen(cost - (bonus ?? 0))}）を足しています。社会保険料は、払った月の分として、来年度の費用になることがあります`] : []),
        ...(w1 > w0 ? [`賃上げの控除が ${yen(w0)}から ${yen(w1)}に増える分を、入れています`] : []),
      ],
      later: '従業員に渡るお金です。来年度の賃上げの控除では、比べる額が上がります', filing: '決算の「未払」で入れます',
    }, bonus === null ? undefined : give, withCredit);

    // ---- 1 年分の前払い ----
    const ahead = amountOf('prepay', null);
    add('prepay', {
      kind: 'defer', state: 'maybe', amount: ahead, input: true, until: end,
      how: ['家賃・保険・利用料などの、払った日から 1 年以内の分だけです。契約を年払いに変え、毎年同じ払い方を続けます', '消費税の増減は、この額に入っていません'],
      later: '来年度からは、毎年 1 年分が費用になるだけです。得をするのは、初めの年度だけです', filing: '決算の「前払」で、年度をまたぐ費用に分けなければ、そのまま費用になります',
    }, ahead === null ? undefined : (s) => ({ ...s, pretax: s.pretax - ahead, cash: s.cash - ahead }));
  }

  // ---- 簡易課税を、この年度からやめる（食料品の特例。第58.30.6節） ----
  if (taxable && live && c.settings.taxRule === 'simple' && isFoodYear(view.to) && base.food > 0) {
    const rate = view.answers.simpleRate;
    const [now, next] = [plain.consumption, p.evaluate({ ...base, wageCredit: false, general: true }).consumption];
    const say = (n: number) => (n < 0 ? `${yen(-n)}戻る` : yen(n));
    add('foodRule', {
      kind: 'cut', state: now === null || next === null ? 'maybe' : next < now ? 'ok' : 'no', amount: null, input: false, until: end,
      how: [
        now === null || next === null ? '「決算」の「消費税」で、みなし仕入率を選ぶと比べられます' : `今年度の消費税の見込みは、いまの簡易課税で ${say(now)}、原則の計算で ${say(next)}`, ...(now !== null && next !== null && next >= now ? ['いまの計算方法のほうが、少なくて済む見込みです'] : []),
        '食料品を売る会社だけの特例です。選んでから 2 年たっていなくても使えます', '原則の計算では、請求書か領収書を残していない仕入れの消費税を引けません',
      ],
      later: '簡易課税に戻すときは、戻す年度が始まる前の日までに、選ぶ届出が要ります', filing: `年度の終わりの日までに、税務署へ「消費税簡易課税制度選択不適用届出書」を出します。「参考事項」に「${FOOD_CUT.word}」と書きます`,
    }, rate === null ? undefined : (s) => ({ ...s, general: true }));
  }

  // ---- 消費税の計算方法（来年度） ----
  if (taxable && live && c.settings.taxRule && prev.taxableSales !== null && prev.taxableSales <= SIMPLE_LIMIT) {
    const simple = c.settings.taxRule === 'simple';
    const rate = facts.simpleRate ?? view.answers.simpleRate;
    const round = (n: number) => (n > 0 ? Math.floor(n / 100) * 100 : n);
    // 来年度は、食料品の税率が今年と違うことがある。簡易課税では、1% の分は全額が控除される（第58.30.4節）
    const next = p.nextTax;
    const normal = round(base.received + next.received - base.paid - next.paid);
    const eased = rate === null ? null : round(Math.floor(((base.received + next.received - next.food) * (100 - rate)) / 100));
    const diff = eased === null ? null : simple ? normal - eased : eased - normal;
    const big = facts.bigPurchase === true;
    add('consumption', {
      kind: 'next', state: diff === null ? 'maybe' : diff >= 0 || (big && !simple) ? 'no' : facts.bigPurchase === undefined ? 'maybe' : 'ok', amount: null, input: false, until: end, tax: diff, cash: diff === null ? null : -diff,
      how: [
        `いまは${simple ? '簡易課税' : '原則の計算'}です。${eased === null ? 'みなし仕入率を答えると比べられます' : `今年と同じ売上と仕入なら、来年度の消費税は、原則で ${yen(normal)}、簡易課税で ${yen(eased)}`}`,
        `簡易課税を選べるのは、2 つ前の年度の課税売上高が 5,000 万円以下の会社です（来年度の判定に使う前の年度は ${yen(prev.taxableSales)}）`,
        ...(diff !== null && diff >= 0 ? ['いまの計算方法のほうが、少なくて済む見込みです'] : []), ...(big && !simple ? ['来年度に大きな買い物をするなら、払った消費税を引ける、いまの原則の計算のほうがよい見込みです'] : []),
        simple ? (p.nextTax.food > 0 && isFoodYear(bkShiftMonth(view.to, 12)) ? FOOD_OFF_NEXT : '簡易課税は、選んでから 2 年たたないと、やめられません') : '選ぶと 2 年は続けます。1,000 万円以上の資産を買った後は、選べない期間があります',
      ],
      later: '来年度の消費税が変わります。今年の税は変わりません', filing: `年度の終わりの日までに、税務署へ「消費税簡易課税制度選択${simple ? '不適用' : ''}届出書」を出します`, asks: ['simpleRate', 'bigPurchase'],
    });
  }

  // ---- 赤字を前の年度に戻す ----
  if (deficit && prev.tax && prev.tax.income > 0 && prev.tax.corporate > 0) {
    const loss = Math.min(-before, prev.tax.income);
    const rates = corporateRates(start);
    const back = Math.floor((prev.tax.corporate * loss) / prev.tax.income);
    const refund = back + Math.floor((back * (rates?.local ?? 0)) / 100);
    add('carryback', {
      kind: 'defer', state: corp.blue ? 'ok' : 'maybe', amount: null, input: false, until: due, tax: -refund, cash: refund,
      how: [
        `前の年度の法人税 ${yen(prev.tax.corporate)} × 赤字 ${yen(loss)} ÷ 前の年度の所得 ${yen(prev.tax.income)}。一緒に戻る地方法人税を足しています`, '住民税と事業税は戻りません。赤字は、そちらの計算では繰り越せます',
        ...(prev.tax.defense > 0 ? ['防衛特別法人税の戻る分は、入っていません'] : []), '前の年度も青色申告で、今年の申告を期限までに出すことが条件です。税務署の確かめが入ります', '住民税では、戻った法人税の分を、次の年度からの計算で引きます', ...blueHow,
      ],
      later: `戻さずに繰り越せば、次の年度から 10 年、利益から引けます。戻した ${yen(loss)}の分は、法人税では繰り越せません`, filing: '申告と同じ日に、還付請求書を出します。申告書と還付請求書のファイルは、「申告」で作れます',
    });
  }

  const rank = (m: BkMeasure) => (m.state === 'no' ? 1 : 0);
  out.sort((x, y) => rank(x) - rank(y) || x.until.localeCompare(y.until) || (y.cash ?? -Infinity) - (x.cash ?? -Infinity) || 0);

  // 選んだものをすべて入れて、計算し直す（足し算にしない）。来年度の消費税と、赤字の還付は、今年の税額に入れない
  const used = out.filter((m) => m.chosen && !m.done).flatMap((m) => { const f = steps.get(m.id); return f ? [f] : []; });
  const scene = used.length > 0 ? used.reduce((s, f) => f(s), base) : null;

  // ---- 落とし忘れ ----
  const leftovers: BkLeftover[] = [];
  const old = view.receivables.filter((r) => r.months >= 12 && !view.answers.badDebts.some((x) => x.ref === r.ref));
  if (old.length > 0) leftovers.push({ title: '回収できない売掛金', body: `1 年より前の売掛金が ${old.length} 件、${yen(old.reduce((n, r) => n + r.amount, 0))}あります。回収できないものは、条件に合えば費用にできます`, path: '/accounting/closing' });
  const idle = view.assets.filter((a) => a.kind !== 'land' && !a.disposal && a.year.closing > 1);
  if (idle.length > 0) leftovers.push({ title: 'もう使っていない固定資産', body: `台帳に、価値の残る資産が ${idle.length} 件あります（残り ${yen(idle.reduce((n, a) => n + a.year.closing, 0))}）。捨てたものや使うのをやめたものがあれば、残りを費用にできます`, path: '/accounting/closing' });
  if (view.entertainment.over > 0 && view.answers.smallDining === 0) leftovers.push({ title: '1 人 1 万円以下の飲食', body: `交際費が上限を ${yen(view.entertainment.over)}超えています。1 人 1 万円以下の飲食は、相手と人数の記録があれば、上限に数えません`, path: '/accounting/closing' });

  const shown = new Set<string>(out.filter((m) => m.state !== 'no').map((m) => m.id));
  if (p.entertainment > 0) shown.add('dining');
  shown.add('rate');
  return { measures: out, scene, leftovers, planned: PLANNED_CHANGES.filter((x) => shown.has(x.id)).map((x) => x.text) };
}

/** 前の年度の終わりの月。 */
export const previousTo = (to: string): string => bkShiftMonth(to, -12);
