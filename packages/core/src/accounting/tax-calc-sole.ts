/**
 * @file 個人事業の税の質問のうち、計算の付くもの（仕様書 第61.22.7節、ADR-0240）。
 *
 * 形は法人の計算（`tax-calc.ts`）と同じで、決まりだけが所得税のもの。足りない値は聞き、推測で埋めない。
 * **所得税の額は出さない。** 答えは帳簿に残り、帳簿の担当も読むため（第61.22.6節の Q-770）。
 */

import { BK_DEP_LABELS, bkMonthEnd, type BkDepMethod, type BkTaxAsk, type BkTaxCase, type BkTaxOption, type BkTaxTopic } from '@m2office/shared';
import { assetOptions } from './assets.js';
import { REPAIR, type RuleQuote } from './law/small-taxes.js';
import { sharePct } from './shares.js';
import { blueDue } from './sole-deadlines.js';
import { SOLE_DEADLINES } from './law/deadlines.js';
import { ask, blank, booked, creditNote, day, fakeAsset, filingCalc, isDay, num, stampCalc, withholdingCalc, yen, type TaxCalc, type TaxCompany, type TaxValues } from './tax-calc.js';

/** 処理の 1 つ。税の増減は出さない。 */
const option = (label: string, expense: number | null, later: string, open = true): BkTaxOption => ({ label, expense, tax: null, cash: null, later, open });

const LATER: Partial<Record<BkDepMethod, string>> = {
  expense: '来年からの経費はありません', special: '来年からの経費はありません。青色申告の人だけが使えます。償却資産税の対象になります', lump3: '残りは、来年と再来年に同じ額ずつ経費になります。償却資産税はかかりません',
};
/** 暮らしにも使う物は、事業に使う分だけが経費になる。 */
const SHARED = '暮らしにも使うなら、経費になるのは事業に使う割合の分だけです';

/** 買った物（No.2100）。 */
function asset(v: TaxValues, c: TaxCompany): TaxCalc {
  const each = num(v['amount']);
  if (!each || !c.asset) return blank({ asks: ask(...(each ? [] : ['amount']), ...(c.asset ? [] : ['thing'])) });
  const blue = !!c.sole?.blue;
  const count = Math.min(1000, Math.max(1, Math.floor(num(v['count']) ?? 1)));
  const { cost, note } = booked(v, each, c);
  const on = isDay(v['date']) ? v['date'] : c.today;
  const inYear = on >= `${c.from}-01` && on <= bkMonthEnd(c.to);
  const usual = assetOptions(fakeAsset(c.asset.kind, c.asset.years, cost, on), inYear ? c.to : `${on.slice(0, 4)}-12`, 1, c.specialLeft, true)
    .filter((o) => o.method !== 'declining' && (o.method !== 'special' || (blue && cost * count <= c.specialLeft)));
  const paid = (v['taxIncluded'] === false ? Math.floor((each * 110) / 100) : each) * count;
  const full = usual.find((o) => o.thisYear === cost);
  const name = count > 1 ? `1 つ ${yen(cost)}を ${count} つ` : yen(cost);
  const near = cost >= 100_000 && cost < 400_000;
  return blank({
    options: usual.map((o) => option(BK_DEP_LABELS[o.method].replace('年度', '年').replace('費用', '経費'), o.thisYear * count, LATER[o.method] ?? (o.method === 'none' ? '土地は経費になりません' : `残りの ${yen(cost * count - o.thisYear * count)}は、来年から経費になります（耐用年数 ${c.asset!.years} 年）`))),
    conclusion: cost < 100_000 ? `1 つ ${yen(cost)}は 10 万円未満なので、全額を今年の経費にできます。` : full ? `資産として買った物ですが、少額の特例を使えば、全額を今年の経費にできます（${name}）。` : `${name}は資産です。一度に経費にはできず、何年かに分けて経費にします。`,
    cases: [
      { text: '1 つの額が 10 万円未満（全額を経費にできる）', holds: cost < 100_000 ? 'yes' : 'no' }, { text: '1 つの額が 20 万円未満（3 年で同じ額ずつ経費にできる）', holds: cost < 200_000 ? 'yes' : 'no' },
      ...(near ? [{ text: '青色申告をしている（少額の特例の条件）', holds: blue ? 'yes' as const : 'no' as const }, { text: `少額の特例の、今年の残りの枠（${yen(c.specialLeft)}）に入る`, holds: cost * count <= c.specialLeft ? 'yes' as const : 'no' as const }] : []),
    ],
    figures: [{ label: '種類', value: `${c.asset.label}${c.asset.years ? `（耐用年数 ${c.asset.years} 年）` : ''}` }],
    todo: ['買った日と使い始めた日の分かる書類（請求書・納品書）を残す', ...(cost >= 100_000 ? ['「決算」の固定資産で、処理を選ぶ'] : [])],
    notes: [note, SHARED, creditNote(c, paid), '1 つの額は、ふつう 1 組で使う物（机といすの応接の組など）をまとめて数えます'].filter(Boolean),
    rules: ['sole10', ...(cost < 200_000 ? ['soleLump3' as const] : []), ...(near ? ['sole40' as const] : [])],
  });
}

/** 直した費用（No.1379）。 */
function repair(v: TaxValues, c: TaxCompany): TaxCalc {
  const total = num(v['amount']);
  if (!total) return blank({ asks: ask('amount', ...(v['work'] ? [] : ['work'])) });
  const { cost, note } = booked(v, total, c);
  const paid = v['taxIncluded'] === false ? Math.floor((total * 110) / 100) : total;
  const notes = [note, SHARED].filter(Boolean);
  const small: BkTaxCase = { text: '1 回の修理が 20 万円未満', holds: cost < REPAIR.small ? 'yes' : 'no' };
  const full = (why: string, rules: RuleQuote[], cases: BkTaxCase[]): TaxCalc => blank({
    conclusion: `全額を修繕費として、今年の経費にできます。${why}`, rules, cases, options: [option('全額を修繕費に', cost, '来年からの経費はありません')], notes,
    todo: ['請求書と見積書（直した中身が分かるもの）・直す前と後の写真を残す'], slip: `${typeof v['label'] === 'string' ? v['label'] : '修理'}、${yen(paid)}を修繕費で`,
  });
  if (cost < REPAIR.small) return full('1 回の修理が 20 万円に満たないため、中身を問いません。', ['soleRepair20'], [small]);
  if (v['cycle3'] === 'yes') return full('だいたい 3 年以内ごとにする修理だからです。', ['soleRepair20'], [small, { text: 'だいたい 3 年以内ごとにする修理', holds: 'yes' }]);
  const work = v['work'];
  const cases: BkTaxCase[] = [small, { text: '元と同じ働きに戻す修理', holds: work === 'restore' ? 'yes' : work ? 'no' : 'unknown' }];
  if (work === 'restore') return full('元に戻すための修理だからです。', ['soleRepairKeep'], cases);
  const slow = '資産にした分は、直した物の耐用年数で、何年かに分けて経費になります';
  const improve = option('資産に', null, slow);
  if (work === 'improve') return blank({ conclusion: '一度に経費にはできません。長持ちさせたり価値を高めたりする分は、資産として、何年かに分けて経費にします。', rules: ['soleRepairUp'], cases, options: [improve], notes, todo: ['元に戻した分と、良くした分を、見積書で分けてもらう（元に戻した分は修繕費にできます）', '「決算」の固定資産に足す'] });
  const last = num(v['lastCost']);
  const under = cost < REPAIR.unclear;
  const part = last !== null && cost <= Math.floor((last * REPAIR.part) / 100);
  if (work === 'unclear') {
    cases.push({ text: '60 万円未満', holds: under ? 'yes' : 'no' });
    if (under) return full('元に戻す分と良くした分を分けられず、60 万円に満たないためです。', ['soleRepair60'], cases);
    if (v['lastCost'] === undefined) return blank({ asks: ask('lastCost'), rules: ['soleRepair60'], cases, notes });
    cases.push({ text: '直した物を買った額の、おおむね 10% 以下', holds: last === null ? 'unknown' : part ? 'yes' : 'no' });
    if (part) return full('直した物を買った額の、おおむね 10% 以下だからです。', ['soleRepair60'], cases);
    return blank({ conclusion: '全額を一度に経費にはできません。元に戻した分と良くした分に分けて、良くした分を資産にします。', rules: ['soleRepair60', 'soleRepairUp'], cases, options: [improve], notes: [...notes, 'どうしても分けられないときの、決まった割合で分ける特例（所得税基本通達 37-14）もあります。使うときは、税務署の電話相談で確かめてください'], todo: ['見積書で、元に戻した分と良くした分を分けてもらう'] });
  }
  return blank({
    asks: ask('work'), cases, rules: ['soleRepairKeep', 'soleRepairUp', 'soleRepair60'], notes, conclusion: '中身によって、修繕費か資産かが分かれます。確かめたいことが 1 つあります。',
    options: [option('元に戻す修理なら: 全額を修繕費に', cost, '来年からの経費はありません'), ...(under ? [option('はっきり分けられないなら: 全額を修繕費に', cost, '60 万円未満だからです')] : []), option('良くした・付け足した分は: 資産に', null, slow)],
  });
}

/** 事業と暮らしの両方に使うものの按分（No.2210）。割合の計算は、按分の帳簿付けと同じ。 */
function share(v: TaxValues): TaxCalc {
  const [amount, part, whole] = [num(v['amount']), num(v['part']), num(v['whole'])];
  const pct = part && whole ? sharePct(part, whole) : num(v['percent']);
  const what = typeof v['label'] === 'string' && v['label'] ? v['label'] : typeof v['thing'] === 'string' ? v['thing'] : '';
  const money = pct && amount ? Math.floor((amount * pct) / 100) : null;
  return blank({
    conclusion: pct ? `事業に使っている分だけを、経費にできます。割合は ${pct}% です${money === null ? '' : `（${yen(amount!)}のうち ${yen(money)}）`}。` : '事業に使っている分だけを、経費にできます。割合は、広さ・使った時間・走った距離など、数えられるもので決めます。',
    cases: [{ text: '事業に使った分を、記録をもとにはっきり分けられる', holds: pct ? 'assumed' : 'todo' }],
    figures: pct ? [...(part && whole ? [{ label: '割合のもと', value: `${part.toLocaleString('ja-JP')} ÷ ${whole.toLocaleString('ja-JP')}` }] : []), { label: '事業に使う割合', value: `${pct}%` }, ...(money === null ? [] : [{ label: '経費になる額', value: yen(money) }])] : [],
    todo: ['割合のもと（間取りの図・走った距離の記録・使った時間の控え）を残す', `秘書に「${what || '自宅の家賃'}は ${pct ? `${pct}%` : '2 割'}を仕事に使っている」${pct ? '' : 'のように'}と伝える（月の締めで、暮らしの分を自動で分けます）`],
    notes: ['一緒に暮らす家族に払う家賃などは、経費になりません'], rules: ['soleShare'],
  });
}

/** 家族への給与（No.2075）。届け出た額と、だれが何人いるかは、ここには書かない（帳簿を見る人がみな読むため）。 */
function family(v: TaxValues, c: TaxCompany): TaxCalc {
  const amount = num(v['amount']);
  const common: BkTaxCase[] = [{ text: '12 月 31 日に 15 歳以上で、1 年のうち 6 か月を超えて、その事業だけで働いている', holds: 'assumed' }];
  if (!c.sole?.blue) return blank({
    conclusion: '白色申告では、一緒に暮らす家族への給与は経費になりません。代わりに、配偶者は最高 86 万円、ほかの家族は 1 人最高 50 万円を、利益から引けます。', rules: ['soleFamilyWhite'], cases: [{ text: '青色申告をしている（給与を経費にする条件）', holds: 'no' }, ...common],
    notes: ['引けるのは、この額と、利益を「家族の人数＋1」で割った額の、少ないほうです', 'この控除を受ける家族は、配偶者控除や扶養控除の対象にできません'], todo: ['給与を経費にしたければ、青色申告の申請と、家族の給与の届出を出す'],
  });
  const due = `${Number(c.today.slice(0, 4)) + (c.today > `${c.today.slice(0, 4)}-${SOLE_DEADLINES.noticeOn}` ? 1 : 0)}-${SOLE_DEADLINES.noticeOn}`;
  const declared = c.sole.familyDeclared;
  return blank({
    conclusion: `税務署に届け出た額までで、仕事に見合う額なら、経費にできます。${declared ? '' : '「設定」には、届け出た額がまだ入っていません。届け出ていなければ、経費になりません。'}${amount ? `月 ${yen(amount)}なら、1 年で ${yen(amount * 12)}です。` : ''}`,
    rules: ['soleFamily', 'soleFamilyBy'], cases: [{ text: '青色申告をしている', holds: 'yes' }, { text: '「青色事業専従者給与に関する届出書」を出している', holds: declared ? 'yes' : 'todo' }, ...common, { text: '仕事の中身に見合う額である', holds: 'assumed' }],
    figures: declared ? [] : [{ label: '届出の期限', value: `${day(due)}（新しく働き始めた家族は、働き始めてから 2 か月以内）` }],
    todo: [...(declared ? ['額を上げるときは、払う前に変更の届出を出す'] : [`${day(due)}までに、家族の給与の届出を出す`]), '届け出たとおりの額を、届け出た月に払い、払った記録を残す'],
    notes: ['給与を払う家族は、配偶者控除や扶養控除の対象にできません', '月の給与の額によっては、源泉所得税を引いて納めます'],
  });
}

/** 共通の計算の言葉を、個人の呼び方にそろえる。 */
const personal = (r: TaxCalc): TaxCalc => ({ ...r, todo: r.todo.map((t) => t.replace('受けている会社は', '受けている人は')), notes: r.notes.map((t) => t.replace('会社がホテル', '自分がホテル')) });

/** 報酬の源泉徴収。給与を払っていない個人は、しなくてよい（No.2502）。 */
function withholding(v: TaxValues, c: TaxCompany): TaxCalc {
  if (v['payeeIs'] === 'company' || c.sole?.paysWages) {
    const r = personal(withholdingCalc(v, c));
    return r.conclusion && v['payeeIs'] !== 'company' ? { ...r, cases: [{ text: '従業員か家族に給与を払っている（源泉徴収をする人の条件）', holds: 'yes' }, ...r.cases] } : r;
  }
  return blank({
    conclusion: '従業員にも家族にも給与を払っていない個人事業主は、報酬から源泉所得税を引かなくてかまいません。請求された額をそのまま払います。', rules: ['soleNoWithhold'],
    cases: [{ text: '従業員か家族に給与を払っている（源泉徴収をする人の条件）', holds: 'no' }], notes: ['帳簿に、給与の支払いがないことで判断しました。給与を払い始めたら、次の支払いから引きます'],
  });
}

/** 収入印紙。医師や弁護士などの領収書には要らない（No.7125）。職業は帳簿から分からないので、条件として添える。 */
function stamp(v: TaxValues, c: TaxCompany): TaxCalc {
  const r = stampCalc(v, { ...c, name: '' });
  if (v['doc'] !== 'receipt' || !r.slip) return r;
  return { ...r, rules: [...r.rules, 'soleStamp'], cases: [...r.cases, { text: '医師・歯科医師・弁護士・公認会計士などの仕事ではない（これらの仕事の領収書には、印紙が要りません）', holds: 'assumed' }] };
}

const FILING: BkTaxAsk = { key: 'filing', label: 'どの届出ですか', type: 'choice', choices: [{ value: 'blue', label: '青色申告の申請' }, { value: 'family', label: '家族の給与の届出' }, { value: 'simple', label: '簡易課税を選ぶ' }, { value: 'simple-off', label: '簡易課税をやめる' }, { value: 'half', label: '源泉所得税の納期の特例' }] };

/** 届出の期限。 */
function filing(v: TaxValues, c: TaxCompany): TaxCalc {
  const kind = v['filing'];
  if (kind === undefined) return blank({ asks: [FILING] });
  if (kind === 'family') return family(v, { ...c, sole: { ...c.sole!, blue: true, familyDeclared: false } });
  if (kind === 'blue') {
    const now = Number(c.today.slice(0, 4));
    const year = c.today <= blueDue(now, null) ? now : now + 1;
    return blank({
      conclusion: `${year} 年の分から青色申告にするなら、${day(blueDue(year, null))}までに申請します。`, rules: ['soleBlue'], figures: [{ label: '申請の期限', value: day(blueDue(year, null)) }], todo: [`${day(blueDue(year, null))}までに出す（e-Tax か、税務署の窓口・郵送）`],
      notes: [`過ぎると、${year} 年の分は白色申告です`, '1 月 16 日より後に事業を始めた年は、始めた日から 2 か月以内です'],
    });
  }
  if (kind === 'simple' || kind === 'simple-off' || kind === 'half') {
    // 個人の年度は 1 月から 12 月なので、言葉だけを「年」にそろえる
    const year = (s: string) => s.replaceAll('来年度', '来年').replaceAll('今年度', '今年').replaceAll('2 つ前の年度', '2 年前').replaceAll('会社', '人');
    const r = filingCalc(v, c);
    return { ...r, conclusion: year(r.conclusion), notes: r.notes.map(year) };
  }
  return blank({});
}

/** 個人事業の、計算の付く質問の計算。 */
export const SOLE_CALCS: Partial<Record<BkTaxTopic, (v: TaxValues, c: TaxCompany) => TaxCalc>> = { asset, repair, share: (v) => share(v), family, withholding, stamp, filing };
