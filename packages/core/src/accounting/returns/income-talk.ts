/**
 * @file 確定申告の答えを、秘書との会話で 1 つずつ入れる・直す・外す（仕様書 第61.14節、ADR-0207）。
 *
 * - **要るものが欠けていれば、何も変えずに、聞くことを返す。** 推測で埋めない。決まった値で入れたものは `assumed` で返し、秘書が必ず伝える
 * - 同じ名前のものがもう入っていて額が違えば、直すのか足すのかを聞く（1 つの保険会社に 2 つの契約があることも、言い直しもある）
 * - マイナンバーは受け取らない（ADR-0204）
 *
 * 副作用を持たない。見てよい人かは、`IncomeReturns` が先に確かめる。
 */

import {
  BK_INCOME_BILLS, BK_INCOME_CREDITS, BK_INCOME_DISABILITY, BK_INCOME_GIFTS, BK_INCOME_GIFT_WAYS, BK_INCOME_LIFE, BK_INCOME_LIMITS, BK_INCOME_QUAKE, BK_INCOME_SMALL, BK_INCOME_SPECIALS, BK_INCOME_WIDOW, BK_LIMITS,
  type BkIncomeAnswers, type BkIncomeBooks, type BkIncomeRelative,
} from '@m2office/shared';
import { isDay, str } from './common.js';
import { workersOf } from './income-sheets.js';

/** 秘書が扱える答えの種類。 */
export const INCOME_TALK_ITEMS = {
  social: '社会保険料（国民年金・国民健康保険など）', small: '小規模企業共済・iDeCo などの掛金', life: '生命保険料', earthquake: '地震保険料', gift: '寄附（ふるさと納税を含む）',
  medical_notice: '「医療費のお知らせ」の合計', medical_bill: '医療費の領収書の分（人と支払先ごと）', slip: '給与か公的年金の源泉徴収票', spouse: '配偶者', relative: '扶養している家族',
  worker: '家族の従業員（専従者）の生年月日・働いた月数・額', payer: '報酬から税金を引いた相手の所在地と、支払調書の額', prepaid: '予定納税で納めた額', me: '本人のこと（生年月日・職業・屋号・障害・寡婦とひとり親・開業した日など）',
  housing_balance: '住宅ローンの年末の残高（控除が 2 年目から）', loss: '前の年から繰り越した、青色申告の赤字', gift_way: '政党・認定 NPO 法人・公益法人などへの寄附の引き方（所得からか、税額からか）',
  special: '当てはまるもの（不動産・株・売却など）', checked: '当てはまるものは無いと確かめた',
} as const;
/** 秘書が扱える答えの種類の名前。 */
export type IncomeTalkItem = keyof typeof INCOME_TALK_ITEMS;

/** 1 つ入れた結果。`ask` なら何も変えていない。 */
export type IncomeTalk =
  | { ask: string }
  | { same: string }
  | { answers: BkIncomeAnswers; done: string; /** 直す前か、外す前の中身 */ before: string; /** 言われていないので、決まった値で入れたこと */ assumed: string[] };

type Args = Record<string, unknown>;
const yen = (n: number | null): string => (n === null ? '額はまだ' : `${n.toLocaleString('ja-JP')} 円`);
const given = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
/** 名前を比べる形。空白と、会社の形の書き方の違いをなくす。 */
const flat = (s: string): string => s.normalize('NFKC').replace(/株式会社|有限会社|合同会社|\(株\)|\(有\)|\s|様$|さん$/g, '').toLowerCase();
/** 人の名前。「太郎」だけでも、「架空 太郎」に当てる。 */
const samePerson = (a: string, b: string): boolean => { const [x, y] = [flat(a), flat(b)]; return !!x && !!y && (x === y || (x.length >= 2 && y.endsWith(x)) || (y.length >= 2 && x.endsWith(y))); };
const labelOf = <T extends object>(options: T, v: unknown): (keyof T & string) | null => (typeof v === 'string' && Object.hasOwn(options, v) ? v as keyof T & string : null);
const choices = (options: Record<string, string>): string => Object.values(options).join('・');

/** 額。渡されていなければ `undefined`、読めなければ `null`。 */
function yenOf(v: unknown): number | null | undefined {
  if (!given(v)) return undefined;
  const n = typeof v === 'number' ? v : typeof v === 'string' && /\d/.test(v) ? Number(v.normalize('NFKC').replace(/[,円\s]/g, '')) : NaN;
  return Number.isSafeInteger(n) && n >= 0 && n <= BK_LIMITS.amountMax ? n : null;
}

/** 一覧の 1 行を入れる・直す・外すのに要ること。 */
interface Row<T> {
  /** 何のことか（「国民年金」「架空生命の生命保険料」） */
  name: string;
  same: (r: T) => boolean;
  amount: (r: T) => number | null;
  say: (r: T) => string;
  /** 渡されたことを、いまの行（無ければ空の行）に重ねる */
  put: (r: T | null) => T;
  max: number;
  /** 額で比べない行（家族など）は、同じ名前があれば直す */
  byName?: boolean;
}

function changeRow<T>(list: T[], r: Row<T>, args: Args): { ask: string } | { same: string } | { list: T[]; done: string; before: string; added: boolean } {
  const now = yenOf(args['now_amount']);
  const named = list.filter(r.same);
  const hits = typeof now === 'number' ? named.filter((x) => r.amount(x) === now) : named;
  const inside = named.map((x) => r.say(x)).join('、');
  const { action } = args;
  if (action === 'remove' || action === 'replace') {
    if (hits.length === 0) return { ask: named.length > 0 ? `いま入っているのは、${inside}です。どれのことですか` : `${r.name}は、まだ入っていません` };
    if (hits.length > 1) return { ask: `${r.name}は ${hits.length} つ入っています（${inside}）。どれのことですか（いまの額で教えてください）` };
    const old = hits[0]!;
    if (action === 'remove') return { list: list.filter((x) => x !== old), done: `${r.say(old)}を外しました`, before: r.say(old), added: false };
    return swap(list, old, r);
  }
  if (action !== 'add') {
    const next = r.put(null);
    const empty = hits.find((x) => r.amount(x) === null);
    if (r.byName && hits.length === 1) return swap(list, hits[0]!, r);
    if (r.byName && hits.length > 1) return { ask: `${r.name}に当たる人が ${hits.length} 人います（${inside}）。名前を全部教えてください` };
    if (empty) return swap(list, empty, r);
    if (named.some((x) => r.amount(x) === r.amount(next))) return { same: `${inside}は、もう入っています` };
    if (named.length > 0) return { ask: `${inside}が、もう入っています。${yen(r.amount(next))}に直しますか、別のものとして足しますか` };
  }
  if (list.length >= r.max) return { ask: `入れられるのは ${r.max} 件までです。画面の「確定申告」で、まとめられるものをまとめてください` };
  const next = r.put(null);
  return { list: [...list, next], done: `${r.say(next)}を入れました`, before: '', added: true };
}

function swap<T>(list: T[], old: T, r: Row<T>): { same: string } | { list: T[]; done: string; before: string; added: boolean } {
  const next = r.put(old);
  if (JSON.stringify(next) === JSON.stringify(old)) return { same: `${r.say(old)}は、もう入っています` };
  return { list: list.map((x) => (x === old ? next : x)), done: `${r.say(next)}に直しました`, before: r.say(old), added: false };
}

/** 個人番号と同じ、12 桁の数字があるか（法人番号は 13 桁）。 */
const hasMyNumber = (args: Args): boolean => Object.values(args).some((v) => (typeof v === 'string' || typeof v === 'number') && /(?<!\d)\d{4}[- ]?\d{4}[- ]?\d{4}(?!\d)/.test(String(v).normalize('NFKC')));

/**
 * 答えを 1 つ入れる・直す・外す。渡した答えは変えない。
 *
 * @param args 秘書の道具の引数（`accounting.income_answer`）
 * @returns 新しい答えと、したこと。要るものが欠けていれば、聞くこと（何も変えない）
 */
export function changeIncome(cur: BkIncomeAnswers, args: Args, x: { year: number; books: BkIncomeBooks; /** 前の年に出した申告から引き継いだ赤字があるか（手では直せない） */ lossFiled?: boolean }): IncomeTalk {
  if (hasMyNumber(args)) return { ask: 'マイナンバーは、秘書では受け取りません。e-Tax に読み込むファイルを作るときに、画面で打ってください（どこにも送らず、残しません）' };
  const item = labelOf(INCOME_TALK_ITEMS, args['item']);
  if (!item) return { ask: '何のことか（国民年金・医療費・ふるさと納税・家族など）を教えてください' };
  const money = Object.fromEntries((['amount', 'now_amount', 'listed', 'paid', 'covered', 'pay', 'pension', 'other', 'tax', 'social', 'life', 'earthquake', 'withheld', 'housing'] as const).map((k) => [k, yenOf(args[k])]));
  if (Object.values(money).includes(null)) return { ask: '額を、円の数字で教えてください' };
  const num = (k: keyof typeof money): number | undefined => money[k] ?? undefined;
  for (const [k, word] of [['on', item === 'housing_balance' ? '証明書の日付' : '寄附した日'], ['housing_on', '住み始めた日'], ['birth_date', '生年月日'], ['opened_on', '事業を始めた日'], ['closed_on', '事業をやめた日']] as const) if (given(args[k]) && !isDay(args[k])) return { ask: `${word}を、年月日で教えてください` };

  const { action } = args;
  const removing = action === 'remove';
  const name = str(args['name'], 40);
  const amount = num('amount');
  const assumed: string[] = [];
  /** 足りないものがあれば、聞く文にする。外すときは名前だけでよい。 */
  const lack = (of: string, needs: [boolean, string][]): { ask: string } | null => { const l = needs.filter(([ok]) => !ok).map(([, w]) => w); return l.length > 0 ? { ask: `${of}の、${l.join('・')}を教えてください` } : null; };
  const save = <K extends 'social' | 'small' | 'life' | 'earthquake' | 'gifts' | 'slips' | 'relatives'>(key: K, r: Row<BkIncomeAnswers[K][number]>, onAdd: () => string[] = () => []): IncomeTalk => {
    const c = changeRow(cur[key] as BkIncomeAnswers[K][number][], r, args);
    return 'list' in c ? { answers: { ...cur, [key]: c.list }, done: c.done, before: c.before, assumed: c.added ? onAdd() : [] } : c;
  };

  switch (item) {
    case 'social': {
      const need = lack('保険料', [[!!name, '名前（国民年金・国民健康保険など）'], [removing || amount !== undefined, `${x.year} 年の 1 月から 12 月に払った額`]]);
      if (need) return need;
      return save('social', { name, same: (r) => flat(r.label) === flat(name), amount: (r) => r.amount, say: (r) => `${r.label} ${yen(r.amount)}`, put: (r) => ({ label: r?.label ?? name.slice(0, 20), amount: amount ?? null }), max: BK_INCOME_LIMITS.lines });
    }
    case 'small': {
      const kind = labelOf(BK_INCOME_SMALL, args['kind']);
      const need = lack('掛金', [[!!kind, `種類（${choices(BK_INCOME_SMALL)}）`], [removing || amount !== undefined, 'この年に払った額']]);
      if (need) return need;
      return save('small', { name: BK_INCOME_SMALL[kind!], same: (r) => r.kind === kind, amount: (r) => r.amount, say: (r) => `${BK_INCOME_SMALL[r.kind]} ${yen(r.amount)}`, put: () => ({ kind: kind!, amount: amount ?? null }), max: BK_INCOME_LIMITS.lines });
    }
    case 'life': case 'earthquake': {
      const kinds: Record<string, string> = item === 'life' ? BK_INCOME_LIFE : BK_INCOME_QUAKE;
      const kind = labelOf(kinds, args['kind']);
      const need = lack(item === 'life' ? '生命保険' : '地震保険', [[!!name, '保険会社の名前'], [!!kind, `控除証明書に書いてある種類（${choices(kinds)}）`], [removing || amount !== undefined, '控除証明書の「申告額」']]);
      if (need) return need;
      return save(item, {
        name: `${name}の${kinds[kind!]}`, same: (r) => r.kind === kind && flat(r.company) === flat(name), amount: (r) => r.amount, say: (r) => `${r.company}の${kinds[r.kind]} ${yen(r.amount)}`,
        put: (r) => ({ kind: kind! as never, company: r?.company ?? name.slice(0, 30), amount: amount ?? null }), max: BK_INCOME_LIMITS.policies,
      });
    }
    case 'gift': {
      const kind = labelOf(BK_INCOME_GIFTS, args['kind']);
      const { on } = args;
      const credit = labelOf(BK_INCOME_CREDITS, args['credit']);
      const fresh = !removing && action !== 'replace';
      const need = lack('寄附', [[!!name, '寄附した先'], [!fresh || !!kind, '寄附先の種類（ふるさと納税・日本赤十字社など）'], [!fresh || amount !== undefined, '額'], [!fresh || given(on), '寄附した日']]);
      if (need) return need;
      if (given(on) && !String(on).startsWith(`${x.year}-`)) return { ask: `寄附した日が ${x.year} 年ではありません。${x.year} 年の申告に入れられるのは、${x.year} 年の 1 月から 12 月に寄附したものだけです` };
      return save('gifts', {
        // 同じ寄附先に、日を変えて何度も寄附することがある
        name: `${name}への寄附`, same: (r) => flat(r.to) === flat(name) && (!fresh || r.on === on), amount: (r) => r.amount, say: (r) => `${r.to}への寄附 ${yen(r.amount)}${r.on ? `（${r.on}）` : ''}`,
        put: (r) => ({ to: r?.to ?? name, kind: kind ?? r?.kind ?? 'other', amount: amount ?? r?.amount ?? 0, on: given(on) ? String(on) : r?.on ?? null, address: str(args['address'], 60) || r?.address || '', credit: credit ?? r?.credit ?? null }), max: BK_INCOME_LIMITS.gifts,
      });
    }
    case 'medical_notice': case 'medical_bill': {
      const m = cur.medical;
      if (m.kind === 'self') return { ask: 'セルフメディケーション税制の答えが、もう入っています。医療費控除とは、どちらか 1 つしか使えません。医療費控除にするなら、画面の「確定申告」で切り替えてください' };
      if (item === 'medical_notice') {
        const had = m.notice.listed > 0 || m.notice.paid > 0;
        const say = (n: { listed: number; paid: number; covered: number }) => `医療費のお知らせ（書いてある額 ${yen(n.listed)}・払った額 ${yen(n.paid)}・戻った額 ${yen(n.covered)}）`;
        if (removing) return had ? { answers: { ...cur, medical: { ...m, kind: m.bills.length > 0 ? 'medical' : 'none', notice: { listed: 0, paid: 0, covered: 0 } } }, done: `${say(m.notice)}を外しました`, before: say(m.notice), assumed } : { ask: '医療費のお知らせの額は、まだ入っていません' };
        // 直すときは、言われた数字だけを替える
        const next = { listed: num('listed') ?? (had ? m.notice.listed : undefined), paid: num('paid') ?? (had ? m.notice.paid : undefined), covered: num('covered') ?? (had ? m.notice.covered : undefined) };
        const need = lack('「医療費のお知らせ」', [[next.listed !== undefined, '書いてある医療費の合計（かかった額の全部）'], [next.paid !== undefined, '窓口で実際に払った額の合計'], [next.covered !== undefined, '保険金や高額療養費で戻った額（無ければ 0）']]);
        if (need) return need;
        const notice = next as { listed: number; paid: number; covered: number };
        if (notice.paid === 0) return { ask: '窓口で実際に払った額の合計を教えてください' };
        if (notice.paid > notice.listed) return { ask: `実際に払った額（${yen(notice.paid)}）が、書いてある医療費の合計（${yen(notice.listed)}）より多くなっています。もう一度確かめてください` };
        if (had && JSON.stringify(notice) === JSON.stringify(m.notice)) return { same: `${say(notice)}は、もう入っています` };
        if (had && action !== 'replace') return { ask: `${say(m.notice)}が、もう入っています。${say(notice)}に直しますか` };
        return { answers: { ...cur, medical: { ...m, kind: 'medical', notice } }, done: had ? `${say(notice)}に直しました` : `${say(notice)}を入れました`, before: had ? say(m.notice) : '', assumed };
      }
      const payee = str(args['payee'], 40);
      const kind = labelOf(BK_INCOME_BILLS, args['kind']);
      const [paid, covered] = [num('paid'), num('covered')];
      const fresh = !removing && action !== 'replace';
      const need = lack('医療費', [[!!name, '治療を受けた人の名前'], [!!payee, '病院や薬局の名前'], [!fresh || !!kind, `種類（${choices(BK_INCOME_BILLS)}）`], [!fresh || !!paid, '払った額'], [!fresh || covered !== undefined, '保険金などで戻った額（無ければ 0）']]);
      if (need) return need;
      const c = changeRow(m.bills, {
        name: `${name}さんの${payee}`, same: (b) => flat(b.payee) === flat(payee) && samePerson(name, b.person) && (!kind || b.kind === kind), amount: (b) => b.paid, say: (b) => `${b.person}さんの${b.payee} ${yen(b.paid)}${b.covered > 0 ? `（戻った額 ${yen(b.covered)}）` : ''}`,
        put: (b) => ({ person: b?.person ?? name.slice(0, 30), payee: b?.payee ?? payee, kind: kind ?? b?.kind ?? 'care', item: '', paid: paid ?? b?.paid ?? 0, covered: covered ?? b?.covered ?? 0 }), max: BK_INCOME_LIMITS.bills,
      }, args);
      if (!('list' in c)) return c;
      return { answers: { ...cur, medical: { ...m, kind: c.list.length > 0 || m.notice.paid > 0 ? 'medical' : 'none', bills: c.list } }, done: c.done, before: c.before, assumed };
    }
    case 'slip': {
      const kind = args['kind'] === 'salary' || args['kind'] === 'pension' ? args['kind'] : null;
      const word = { salary: '給与', pension: '公的年金' } as const;
      const [pay, tax, social] = [num('pay'), num('tax'), num('social')];
      const fresh = !removing && action !== 'replace';
      const need = lack('源泉徴収票', [[!!kind, '種類（給与か公的年金）'], [!!name, '支払者の名前'], [!fresh || !!pay, '支払金額'], [!fresh || tax !== undefined, '源泉徴収税額'], [!fresh || social !== undefined, '社会保険料等の金額（無ければ 0）']]);
      if (need) return need;
      return save('slips', {
        name: `${name}の${word[kind!]}`, same: (s) => s.kind === kind && flat(s.payer) === flat(name), amount: (s) => s.pay, say: (s) => `${s.payer}の${word[s.kind]} ${yen(s.pay)}（源泉徴収税額 ${yen(s.tax)}・社会保険料 ${yen(s.social)}${s.housing > 0 ? `・住宅ローン控除 ${yen(s.housing)}` : ''}）`,
        put: (s) => ({
          kind: kind!, payer: s?.payer ?? name.slice(0, 30), address: str(args['address'], 60) || s?.address || '', pay: pay ?? s?.pay ?? 0, tax: tax ?? s?.tax ?? 0, social: social ?? s?.social ?? 0,
          life: num('life') ?? s?.life ?? 0, earthquake: num('earthquake') ?? s?.earthquake ?? 0, housing: kind === 'salary' ? num('housing') ?? s?.housing ?? 0 : 0, housingOn: given(args['housing_on']) ? String(args['housing_on']) : s?.housingOn ?? null,
        }), max: BK_INCOME_LIMITS.slips,
      }, () => (kind === 'salary' && num('life') === undefined && num('earthquake') === undefined ? ['源泉徴収票に、生命保険料と地震保険料の控除額は無い'] : []));
    }
    case 'spouse': case 'relative': {
      const spouse = item === 'spouse';
      const relation = spouse ? '配偶者' : str(args['relation'], 10);
      const disability = labelOf(BK_INCOME_DISABILITY, args['disability']);
      const say = (r: BkIncomeRelative): string => `${r.name || r.relation}${r.name ? 'さん' : ''}（${[r.relation, r.birthDate ? `${r.birthDate} 生まれ` : '', r.pay === null ? '給与の年収はまだ' : `給与の年収 ${yen(r.pay)}`, r.pension > 0 ? `年金 ${yen(r.pension)}` : '', r.other > 0 ? `ほかの収入 ${yen(r.other)}` : '', r.disability === 'none' ? '' : BK_INCOME_DISABILITY[r.disability], r.cohabiting ? '' : '別居'].filter(Boolean).join('・')}）`;
      const put = (r: BkIncomeRelative | null): BkIncomeRelative => {
        const cohabiting = typeof args['cohabiting'] === 'boolean' ? args['cohabiting'] : r?.cohabiting ?? true;
        return {
          name: name.length > (r?.name.length ?? 0) ? name.slice(0, 30) : r?.name ?? '', relation: relation || r?.relation || '', birthDate: given(args['birth_date']) ? String(args['birth_date']) : r?.birthDate ?? null, pay: num('pay') ?? r?.pay ?? null, pension: num('pension') ?? r?.pension ?? 0,
          other: num('other') ?? r?.other ?? 0, disability: disability ?? r?.disability ?? 'none', cohabiting, address: cohabiting ? '' : str(args['address'], 60) || r?.address || '',
        };
      };
      const guess = (): string[] => [...(num('pension') === undefined ? ['年金は無い'] : []), ...(num('other') === undefined ? ['給与と年金のほかの収入は無い'] : []), ...(typeof args['cohabiting'] === 'boolean' ? [] : ['一緒に住んでいる']), ...(disability ? [] : ['障害者手帳は無い'])];
      if (spouse) {
        const old = cur.spouse;
        if (removing) return old ? { answers: { ...cur, spouse: null }, done: `${say(old)}を外しました`, before: say(old), assumed } : { ask: '配偶者は、まだ入っていません' };
        const next = put(old);
        if (old && JSON.stringify(old) === JSON.stringify(next)) return { same: `${say(old)}は、もう入っています` };
        return { answers: { ...cur, spouse: next }, done: `${say(next)}${old ? 'に直しました' : 'を入れました'}`, before: old ? say(old) : '', assumed: old ? [] : guess() };
      }
      if (!name) return { ask: '家族の名前を教えてください' };
      return save('relatives', { name: `${name}さん`, byName: true, same: (r) => samePerson(name, r.name), amount: () => null, say, put, max: BK_INCOME_LIMITS.family }, guess);
    }
    case 'worker': {
      const list = workersOf(cur, x.books);
      const hits = name ? list.filter((w) => samePerson(name, w.name)) : list;
      if (hits.length !== 1) return { ask: list.length === 0 ? '決算書に、家族の従業員の給与がありません。家族への給与は、帳簿と「設定」で入れます' : `どなたのことですか（${list.map((w) => w.name).join('・')}）` };
      const w = hits[0]!;
      const months = given(args['months']) ? Number(args['months']) : undefined;
      if (months !== undefined && !(Number.isInteger(months) && months >= 1 && months <= 12)) return { ask: '働いた月数を、1 から 12 で教えてください' };
      if (!given(args['birth_date']) && months === undefined && amount === undefined) return { ask: `${w.name}さんの、生年月日・働いた月数を教えてください` };
      const old = cur.workers.find((k) => k.name === w.name) ?? null;
      const next = { name: w.name, birthDate: given(args['birth_date']) ? String(args['birth_date']) : old?.birthDate ?? null, months: months ?? old?.months ?? 0, amount: amount ?? old?.amount ?? null };
      const say = (k: typeof next) => `${k.name}さん（${[k.birthDate ? `${k.birthDate} 生まれ` : '', k.months > 0 ? `${k.months} か月` : '', k.amount !== null ? yen(k.amount) : ''].filter(Boolean).join('・')}）`;
      return { answers: { ...cur, workers: [...cur.workers.filter((k) => k !== old), next] }, done: `家族の従業員の${say(next)}を入れました`, before: old ? say(old) : '', assumed };
    }
    case 'payer': {
      const hits = name ? cur.payers.filter((p) => flat(p.party) === flat(name)) : [];
      if (hits.length !== 1) return { ask: cur.payers.length === 0 ? '帳簿に、報酬から税金を引いた相手がありません' : `どの相手のことですか（${cur.payers.map((p) => p.party || '名前なし').slice(0, 10).join('・')}）` };
      const p = hits[0]!;
      const [address, withheld] = [str(args['address'], 60), num('withheld')];
      if (!address && withheld === undefined) return { ask: `${p.party}の所在地か、支払調書の源泉徴収税額を教えてください` };
      const say = (k: typeof p) => `${k.party}（${[k.address || '所在地はまだ', k.withheld !== null ? `源泉徴収税額 ${yen(k.withheld)}` : ''].filter(Boolean).join('・')}）`;
      const next = { ...p, address: address || p.address, withheld: withheld ?? p.withheld };
      return { answers: { ...cur, payers: cur.payers.map((k) => (k === p ? next : k)) }, done: `${say(next)}に直しました`, before: say(p), assumed };
    }
    case 'prepaid': {
      if (!removing && amount === undefined) return { ask: 'この年に納めた、予定納税の額（第 1 期と第 2 期の合計）を教えてください' };
      const next = removing ? 0 : amount!;
      if (next === cur.prepaid) return { same: `予定納税は、もう ${yen(next)}です` };
      return { answers: { ...cur, prepaid: next }, done: `予定納税を ${yen(next)}にしました`, before: `予定納税 ${yen(cur.prepaid)}`, assumed };
    }
    case 'housing_balance': {
      const h = cur.housing;
      if (!h || h.loans.length === 0) return { ask: '住宅ローン控除の家とローンのことが、まだ入っていません。税務署から届いた控除証明書か、前の年の計算明細書の控えと、銀行の残高の証明書を、写真か PDF で渡してください。画面の「確定申告」の「住宅ローン」で入れることもできます' };
      const hits = name ? h.loans.filter((l) => flat(l.lender) === flat(name) || (flat(name).length >= 2 && flat(l.lender).startsWith(flat(name)))) : h.loans;
      if (hits.length !== 1) return { ask: `どのローンのことですか（${h.loans.map((l) => l.lender || '銀行の名前はまだ').join('・')}）` };
      const loan = hits[0]!;
      if (!removing && amount === undefined) return { ask: `${loan.lender || '住宅ローン'}の、${x.year} 年 12 月 31 日の残高を教えてください` };
      const next = { ...loan, balance: removing ? null : amount!, certifiedOn: removing ? null : given(args['on']) ? String(args['on']) : loan.certifiedOn };
      const say = (l: typeof loan) => `${l.lender || '住宅ローン'}の年末の残高 ${yen(l.balance)}`;
      if (JSON.stringify(next) === JSON.stringify(loan)) return { same: `${say(loan)}は、もう入っています` };
      return { answers: { ...cur, housing: { ...h, loans: h.loans.map((l) => (l === loan ? next : l)) } }, done: removing ? `${say(loan)}を外しました` : `${say(next)}にしました`, before: loan.balance === null ? '' : say(loan), assumed };
    }
    case 'loss': {
      if (x.lossFiled) return { ask: '前の年の赤字は、M2Office で出した前の年の申告から引き継いでいるので、変えられません。違うときは、前の年の申告を確かめてください' };
      const from = Number(args['loss_year']);
      if (!(from >= x.year - 3 && from < x.year)) return { ask: `何年の赤字ですか。引けるのは、${x.year - 3} 年から ${x.year - 1} 年までの赤字です` };
      if (!removing && !amount) return { ask: `${from} 年の赤字のうち、まだ引いていない額を教えてください（前の年の申告書の第四表の「翌年以後に繰り越す」額）` };
      const old = cur.losses.find((l) => l.year === from) ?? null;
      const say = (n: number) => `${from} 年から繰り越した赤字 ${yen(n)}`;
      if (removing) return old ? { answers: { ...cur, losses: cur.losses.filter((l) => l !== old) }, done: `${say(old.amount)}を外しました`, before: say(old.amount), assumed } : { ask: `${from} 年の赤字は、まだ入っていません` };
      if (old?.amount === amount) return { same: `${say(amount!)}は、もう入っています` };
      return { answers: { ...cur, losses: [...cur.losses.filter((l) => l !== old), { year: from, amount: amount! }].sort((a, b) => a.year - b.year) }, done: `${say(amount!)}を入れました`, before: old ? say(old.amount) : '', assumed };
    }
    case 'gift_way': {
      const [credit, way] = [labelOf(BK_INCOME_CREDITS, args['credit']), labelOf(BK_INCOME_GIFT_WAYS, args['way'])];
      if (!credit) return { ask: `どこへの寄附のことですか（${choices(BK_INCOME_CREDITS)}）` };
      if (!way) return { ask: `引き方を、次から教えてください: ${choices(BK_INCOME_GIFT_WAYS)}` };
      const say = (w: typeof way) => `${BK_INCOME_CREDITS[credit]}への寄附の引き方「${BK_INCOME_GIFT_WAYS[w]}」`;
      if (cur.giftWays[credit] === way) return { same: `${say(way)}は、もう入っています` };
      return { answers: { ...cur, giftWays: { ...cur.giftWays, [credit]: way } }, done: `${say(way)}にしました`, before: say(cur.giftWays[credit]), assumed };
    }
    case 'me': return changeMe(cur, args);
    case 'special': {
      const kind = labelOf(BK_INCOME_SPECIALS, args['kind']);
      if (!kind) return { ask: `次のどれに当てはまりますか: ${Object.values(BK_INCOME_SPECIALS).join('／')}` };
      const has = cur.specials.includes(kind);
      if (removing) return has ? { answers: { ...cur, specials: cur.specials.filter((s) => s !== kind) }, done: `「${BK_INCOME_SPECIALS[kind]}」を外しました`, before: `「${BK_INCOME_SPECIALS[kind]}」に当てはまる`, assumed } : { same: `「${BK_INCOME_SPECIALS[kind]}」は、入っていません` };
      return has ? { same: `「${BK_INCOME_SPECIALS[kind]}」は、もう入っています` } : { answers: { ...cur, specials: [...cur.specials, kind], checked: false }, done: `「${BK_INCOME_SPECIALS[kind]}」を入れました`, before: '', assumed };
    }
    case 'checked': {
      if (removing) return { answers: { ...cur, checked: false }, done: '「当てはまるものは無い」の確かめを取り消しました', before: '', assumed };
      if (cur.specials.length > 0) return { ask: `「${BK_INCOME_SPECIALS[cur.specials[0]!]}」が入っています。これも当てはまりませんか` };
      // 一覧を見ずに「無い」とは言えないので、見せたうえで確かめたときだけ受け取る
      if (args['confirmed'] !== true) return { ask: `次のどれかに当てはまりますか: ${Object.values(BK_INCOME_SPECIALS).join('／')}` };
      return cur.checked ? { same: '「当てはまるものは無い」は、もう確かめてあります' } : { answers: { ...cur, checked: true }, done: '当てはまるものは無いと確かめました', before: '', assumed };
    }
  }
}

/** 本人のことを変える。渡されたものだけを替える。 */
function changeMe(cur: BkIncomeAnswers, args: Args): IncomeTalk {
  const next = { ...cur };
  const [done, before]: [string[], string[]] = [[], []];
  const set = <K extends keyof BkIncomeAnswers>(key: K, value: BkIncomeAnswers[K], word: string, say: (v: BkIncomeAnswers[K]) => string): void => {
    if (cur[key] !== value) { before.push(`${word} ${say(cur[key]) || 'なし'}`); next[key] = value; }
    done.push(`${word} ${say(value) || 'なし'}`);
  };
  const plain = (v: string | null) => v ?? '';
  const yes = (v: boolean) => (v ? 'はい' : 'いいえ');
  if (given(args['birth_date'])) set('birthDate', String(args['birth_date']), '生年月日', plain);
  if (given(args['job'])) set('job', str(args['job'], 20), '職業', plain);
  if (given(args['shop'])) set('shop', str(args['shop'], 30), '屋号', plain);
  const disability = labelOf(BK_INCOME_DISABILITY, args['disability']);
  if (disability) set('disability', disability, '障害', (v) => BK_INCOME_DISABILITY[v]);
  if (typeof args['student'] === 'boolean') set('student', args['student'], '勤労学生', yes);
  const widow = { none: 'なし', widow: '寡婦', 'single-parent': 'ひとり親' } as const;
  const w = labelOf(widow, args['widow']);
  if (w) set('widow', w, '寡婦・ひとり親', (v) => widow[v]);
  const by = labelOf(BK_INCOME_WIDOW, args['widow_by']);
  if (by) set('widowBy', by, '寡婦になったわけ', (v) => (v ? BK_INCOME_WIDOW[v] : ''));
  const resident = { self: '自分で納める', salary: '給与から引く' } as const;
  const r = labelOf(resident, args['resident']);
  if (r) set('resident', r, '住民税の納め方', (v) => resident[v]);
  if (given(args['opened_on'])) set('openedOn', String(args['opened_on']), '事業を始めた日', plain);
  if (given(args['closed_on'])) set('closedOn', String(args['closed_on']), '事業をやめた日', plain);
  if (typeof args['other_office'] === 'boolean') set('otherOffice', args['other_office'], '別の都道府県の事務所か店', yes);
  if (done.length === 0) return { ask: '生年月日・職業・屋号など、変えることを教えてください' };
  if (before.length === 0) return { same: `${done.join('・')}は、もう入っています` };
  return { answers: next, done: `${done.join('・')}にしました`, before: before.join('・'), assumed: [] };
}

/** 答えに入っているものを、会話で伝える形に並べる。まだ何も無い種類は出さない。 */
export function incomeEntries(a: BkIncomeAnswers): { item: IncomeTalkItem; what: string; amount: number | null }[] {
  const out: { item: IncomeTalkItem; what: string; amount: number | null }[] = [];
  const add = (item: IncomeTalkItem, what: string, amount: number | null) => out.push({ item, what, amount });
  if (a.birthDate) add('me', `生年月日 ${a.birthDate}`, null);
  for (const p of a.spouse ? [a.spouse, ...a.relatives] : a.relatives) add(p === a.spouse ? 'spouse' : 'relative', `${p.name || '名前なし'}（${p.relation}）の給与の年収`, p.pay);
  for (const s of a.slips) add('slip', `${s.payer}の${s.kind === 'salary' ? '給与' : '公的年金'}`, s.pay);
  for (const l of a.social) add('social', l.label, l.amount);
  for (const l of a.small) add('small', BK_INCOME_SMALL[l.kind], l.amount);
  for (const p of a.life) add('life', `${p.company}（${BK_INCOME_LIFE[p.kind]}）`, p.amount);
  for (const p of a.earthquake) add('earthquake', `${p.company}（${BK_INCOME_QUAKE[p.kind]}）`, p.amount);
  if (a.medical.kind === 'medical' && a.medical.notice.paid > 0) add('medical_notice', `医療費のお知らせで、実際に払った額${a.medical.notice.covered > 0 ? `（ほかに、戻った額 ${yen(a.medical.notice.covered)}）` : ''}`, a.medical.notice.paid);
  for (const b of a.medical.bills) add('medical_bill', [b.person, b.payee, b.item].filter(Boolean).join(' '), b.paid);
  for (const g of a.gifts) add('gift', `${g.to}${g.on ? `（${g.on}）` : ''}`, g.amount);
  for (const l of a.housing?.loans ?? []) add('housing_balance', `${l.lender || '住宅ローン'}の年末の残高`, l.balance);
  for (const l of a.losses) add('loss', `${l.year} 年から繰り越した赤字`, l.amount);
  if (a.prepaid > 0) add('prepaid', '予定納税', a.prepaid);
  for (const s of a.specials) add('special', BK_INCOME_SPECIALS[s], null);
  return out;
}
