/**
 * @file 届出と申告の期限の計算（仕様書 第58.23節、ADR-0189）。会社の事実から、要る期限と、知らせる段を決める。
 *
 * 推論に日を決めさせない。副作用を持たない。**延びると確かめられない期限は、延ばさない。**
 */

import {
  BK_DEADLINE_KINDS, BK_DEADLINE_LIMITS, BK_WATCH_KINDS, bkFiscalYear, bkMonthEnd, bkShiftMonth,
  type AccountingSettings, type BkDeadline, type BkDeadlineKind, type BkDeadlineSaved, type BkPriorTax,
} from '@m2office/shared';
import { CONSUMPTION_INTERIM, CORPORATE_INTERIM, DEADLINE_RULES, FOOD_CUT, PROPERTY_FREE } from './law/deadlines.js';
import { nextOpenDay } from './returns/books.js';
import { isDay } from './returns/common.js';
import type { FoodInterim } from './returns/food.js';

const DAY = 86_400_000;
const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;
const monthText = (m: string): string => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
/** 日を足す。 */
export const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysTo = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const hundreds = (n: number): number => Math.floor(n / 100) * 100;

/** その日が休みの日なら、前の最後の平日。 */
export function prevOpenDay(day: string): string {
  let d = day;
  while (nextOpenDay(d) !== d) d = addDays(d, -1);
  return d;
}

/** 次の年度が始まる前の日（簡易課税を選ぶ・やめる届出と、青色申告の申請）。`to` は、いまの年度の終わりの月。 */
export const eveOfNextYear = (to: string): string => bkMonthEnd(to);

/**
 * 役員の賞与の届出の期限: 決めた日から 1 か月と、年度の始まりから 4 か月の、早いほう（No.5211）。
 *
 * @param meeting 株主総会などで決めた（決める）日。まだなら `null` で、年度の始まりから 4 か月
 */
export function bonusDue(to: string, meeting: string | null): { on: string; month: string | null; four: string } {
  const four = bkMonthEnd(bkShiftMonth(to, -8));
  if (!meeting) return { on: four, month: null, four };
  const next = bkShiftMonth(meeting.slice(0, 7), 1);
  const same = `${next}-${meeting.slice(8)}`;
  const month = same <= bkMonthEnd(next) ? same : bkMonthEnd(next);
  return { on: month < four ? month : four, month, four };
}

/** 中間申告の 1 回分。`from` は中間の期間の初めの月、`national` は国の分だけの額。 */
export interface Interim { on: string; amount: number; label: string; from: string; national: number }

/** `to` に終わる年度が、食料品の税率が 1% になる月を含むか（届出の特例を使える、ただ 1 つの年度）。 */
export const isFoodYear = (to: string): boolean => to >= FOOD_CUT.from && bkShiftMonth(to, -11) <= FOOD_CUT.from;

/** 法人税の中間申告。要らなければ `null`。額は法人税だけの目安。 */
export function corporateInterim(prior: number, priorMonths: number, from: string): Interim | null {
  const amount = (prior / priorMonths) * CORPORATE_INTERIM.months;
  return amount > CORPORATE_INTERIM.line ? { on: bkMonthEnd(bkShiftMonth(from, 7)), amount: hundreds(amount), label: '', from, national: hundreds(amount) } : null;
}

/** 消費税の中間に納める 1 回分。`national` は国の分、`amount` は地方を合わせた額。 */
function interimShare(year: number, months: number, span: number): { national: number; amount: number } {
  const national = hundreds((year / months) * span);
  return { national, amount: national + hundreds((national * 22) / 78) };
}

/**
 * 消費税の中間申告（No.6609）。額は国と地方を合わせた目安。要らなければ空。
 *
 * @param sole 個人事業か（年 11 回のとき、1〜3 月分の期限が 5 月末になる）
 */
export function consumptionInterims(prior: number, priorMonths: number, from: string, sole = false): Interim[] {
  const times = CONSUMPTION_INTERIM.steps.find(([over]) => (prior / priorMonths) * 12 > over)?.[1];
  if (!times) return [];
  const span = times === 11 ? 1 : 12 / (times + 1);
  const { national, amount } = interimShare(prior, priorMonths, span);
  return Array.from({ length: times }, (_, i) => {
    const end = bkShiftMonth(from, span * (i + 1) - 1);
    // 年 11 回のときの初めの 1 か月分だけは、始まりの日から 2 か月を過ぎた日から 2 か月以内
    const on = sole && times === 11 && i < 3 ? bkShiftMonth(from, 4) : bkShiftMonth(end, times === 11 && i === 0 && !sole ? 3 : 2);
    return { on: bkMonthEnd(on), amount, national, from: bkShiftMonth(from, span * i), label: times === 1 ? '' : `${i + 1} 回目` };
  });
}

/** 前の年度の税額と、その出どころ。分からなければ `value` が `null`。 */
export interface PriorTax { value: number | null; source: 'filed' | 'entered' | 'books' | '' }

/** 期限を決めるのに要る、会社の事実。 */
export interface DeadlineFacts {
  today: string;
  startMonth: number;
  /** 個人事業の帳簿か（法人だけの期限を出さず、「年度」を「年」と呼ぶ） */
  sole?: boolean;
  /** 今日のある年度が、設立した年度か */
  firstYear: boolean;
  settings: Pick<AccountingSettings, 'taxpayer' | 'taxRule'>;
  /** 申告書ごとの期限と、出した日 */
  returns: { kind: 'corporate-return' | 'consumption-return'; to: string; due: string; filed: string | null }[];
  prior: { to: string; months: number } & Record<keyof BkPriorTax, PriorTax>;
  /** 消費税の申告の期限を延ばしている会社か */
  consumptionExtended: boolean;
  /** 1 月 1 日に持っている（いまの台帳のままなら持つことになる）償却資産。鍵は申告する年 */
  property: Record<number, { count: number; cost: number; names: string[] }>;
  /** 台帳に無い固定資産が、帳簿に残っているか */
  propertyGap: boolean;
  officerPay: boolean;
  blue: boolean | null;
  /** 来年度に得になる、消費税の計算のしかたの届出。`tax` は増減（マイナスは減る） */
  better: { kind: 'simple' | 'simple-off'; tax: number } | null;
  /** 食料品の税率が 1% になる月を含む年度の、今日までの帳簿を原則と簡易で計算した年の税額（{@link isFoodYear}）。食料品を売っていないか、計算できなければ `null` */
  food: { general: number; simple: number } | null;
  /** 中間申告の特例のもとになる、前の年度の額。計算できなければ `null`。`entered` は、会社が入れた 8% のままの仕入れ */
  foodInterim: (FoodInterim & { entered: number | null }) | null;
  measures: { id: string; title: string; until: string; untilText: string; filing: string }[];
  saved: Map<string, BkDeadlineSaved>;
}

/** 一覧の 1 つと、知らせ方。`few` は 2 週間前だけ。 */
export interface DeadlineRow { item: BkDeadline; few: boolean }

/** 初めの値。 */
export const NO_DEADLINE: BkDeadlineSaved = { status: null, on: null, watch: null, meeting: null, prior: null };

/** 前の年度の税額を、どこから取ったか。 */
export const PRIOR_SOURCES: Record<PriorTax['source'], string> = { filed: '出した申告書', entered: '入れた額', books: '帳簿からの計算', '': '' };

const dayText = (d: string): string => `${d.slice(0, 4)} 年 ${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;
/** 1 年後の、月の終わりの日（会社が選ぶ届出の期限は、役員の賞与のほかは、どれも月の終わり）。 */
const nextYear = (d: string): string => bkMonthEnd(bkShiftMonth(d.slice(0, 7), 12));
const unsure = (o: Partial<BkDeadline>): boolean => !!o.unsure;

/** 一覧の 1 つに足せること。`keepLate` は過ぎても残すか、`again` は過ぎたときの次の期限（省けば 1 年後の月の終わり）。 */
type RowOptions = Partial<BkDeadline> & { few?: boolean; keepLate?: boolean; again?: string };

/** 期限を 1 つずつ足して一覧にする部品。休みの日・状態・過ぎたものを残すかを、期限の決まりから決める。 */
export function deadlineList(f: Pick<DeadlineFacts, 'today' | 'saved'>): { rows: DeadlineRow[]; push: (kind: BkDeadlineKind, key: string, day: string, why: string, o?: RowOptions) => void } {
  const last = addDays(f.today, BK_DEADLINE_LIMITS.ahead);
  const rows: DeadlineRow[] = [];
  const push = (kind: BkDeadlineKind, key: string, day: string, why: string, o: RowOptions = {}) => {
    const rule = DEADLINE_RULES[kind];
    const s = f.saved.get(key) ?? NO_DEADLINE;
    const date = rule.rolls ? nextOpenDay(day) : day;
    const by = rule.rolls ? date : prevOpenDay(date);
    const { few = false, keepLate = rule.duty, again, ...over } = o;
    const status = over.state ?? (s.status === 'done' ? 'done' : s.status === 'skip' ? 'skip' : date < f.today ? 'late' : 'open');
    if (date > last || rows.some((r) => r.item.key === key)) return;
    // 過ぎたものは、しばらく残す。済んだものも、取り消せるように残す
    if (date < f.today && ((status === 'late' && !keepLate) || date < addDays(f.today, -BK_DEADLINE_LIMITS.late))) return;
    // 過ぎたもの: 次にすること。会社が選ぶ届出は、次の年度の期限
    const next = status !== 'late' ? '' : unsure(over) ? '要る会社なら、早めに納めるか出してください' : rule.late || `次に出せるのは、次の年度の分です（期限は ${dayText(again ?? (kind === 'bonus' ? bonusDue(bkShiftMonth(key.slice(-7), 12), null).on : nextYear(date)))}）`;
    rows.push({ few, item: {
      key, kind, title: BK_DEADLINE_KINDS[kind], date, by, left: daysTo(f.today, by >= f.today ? by : date), on: s.on, duty: rule.duty, unsure: '', next, why, miss: rule.miss, where: rule.where, notes: [], url: rule.url, managers: rule.managers,
      marks: true, watched: !!s.watch, owner: false, meeting: null, prior: null, kept: null, ...over, state: status,
    } });
  };
  return { rows, push };
}

/** 過ぎて済んでいないものを先頭に、ほかは日の順に並べる。 */
export const sortDeadlines = (rows: DeadlineRow[]): DeadlineRow[] => rows.sort((a, b) => Number(b.item.state === 'late') - Number(a.item.state === 'late') || a.item.by.localeCompare(b.item.by) || a.item.key.localeCompare(b.item.key));

/** 知らせの 1 つ。1 つだけのときは `title`、まとめるときは `line` を使う。 */
export interface DeadlineNotice { title: string; line: string; managers: boolean }

const shortDay = (d: string): string => `${Number(d.slice(5, 7))} 月 ${Number(d.slice(8))} 日`;

/** 期限の 1 つを、知らせの文にする。 */
export function noticeOf(i: BkDeadline): DeadlineNotice {
  const late = i.by !== i.date ? `（期限の ${shortDay(i.date)}は休みの日で、延びないため）` : '';
  return {
    title: i.unsure ? `${i.title}が要るか、確かめてください（期限は ${shortDay(i.date)}）` : `${i.title}の期限は ${shortDay(i.by)}です`,
    line: `**${i.title}**: ${shortDay(i.by)}まで${late}。${i.unsure ? `${i.why}。${i.unsure}。要るのに過ぎると、${i.miss}` : `${i.why}。過ぎると、${i.miss}${i.where ? `。出す所: ${i.where}` : ''}`}`, managers: i.managers,
  };
}

/** 出した・出さない・取り消しを確かめ、残す形にする。だめなら、わけ。 */
export function markOf(item: Pick<BkDeadline, 'kind' | 'date' | 'marks'>, action: unknown, day: unknown, today: string): { error: string } | Pick<BkDeadlineSaved, 'status' | 'on'> {
  if (action !== 'done' && action !== 'skip' && action !== 'undo') return { error: 'することを選んでください' };
  if (!item.marks) return { error: item.kind === 'measure' ? '特例を使ったかどうかは、「年度の見込み」で入れてください' : `申告を出した日は、「${item.kind === 'income-return' ? '確定申告' : '申告'}」の画面で入れてください` };
  const on = day === undefined || day === null || day === '' ? today : day;
  if (action === 'done') {
    if (!isDay(on) || on > today || on < addDays(today, -BK_DEADLINE_LIMITS.ahead)) return { error: '出した日を、今日までの日で入れてください' };
    if ((BK_WATCH_KINDS as readonly string[]).includes(item.kind) && on > item.date) return { error: `期限（${shortDay(item.date)}）を過ぎた日です。この届出は、この期限には間に合っていません。「今年は出さない」にしてください` };
  }
  return { status: action === 'undo' ? null : action, on: action === 'done' ? String(on) : null };
}

/** 個人事業の言い方にする（帳簿の区切りは、いつも 1 月から 12 月の「年」）。 */
export const soleWords = (t: string): string => t.replaceAll('年度', '年').replaceAll('設立した', '開業した').replaceAll('会社だけ', '方だけ').replaceAll('要る会社なら', '要るなら');

/** 来年度に食料品の税率が 1% になる会社への、簡易課税をやめる届出の添え書き。 */
export const FOOD_OFF_NEXT = `食料品を売る会社は、来年度だけ、2 年たっていなくてもやめられます。届出も、来年度の終わりの日まで出せます（「参考事項」に「${FOOD_CUT.word}」と書きます）`;

/**
 * 中間申告の特例（令和 8 年法律第 102 号 第 5 条）。前の年度の食料品が 1% だったとして計算した額を、もとの額と並べる。
 *
 * @returns 使えない期間か、食料品を扱っていなければ空
 */
function interimSpecial(f: DeadlineFacts, i: Interim, times: number): { why: string; notes: string[]; kept: BkDeadline['kept'] } {
  const { to, months, consumption } = f.prior;
  const began = bkShiftMonth(to, 1 - months);
  const none = (...notes: string[]) => ({ why: '', notes, kept: null });
  if (i.from >= FOOD_CUT.back && began < FOOD_CUT.back) return none('食料品を扱う会社には、税率が 8% に戻るときの、額の計算の特例があります。この目安には入っていません');
  if (i.from < FOOD_CUT.from || began >= FOOD_CUT.from) return none();
  const x = f.foodInterim;
  if (!x) return none('食料品を扱う会社には、税率が 1% になるときの、額を減らせる特例があります。前の年度の帳簿がそろっていないため、額は計算できません');
  if (x.books === x.special) return none();
  // 出した申告書や入れた額が帳簿と違うときは、減る額だけを使う
  const year = Math.max(0, consumption.value! - (x.books - x.special));
  const s = interimShare(year, months, times === 11 ? 1 : 12 / (times + 1));
  const kept = x.kept === null ? null : { value: x.entered, found: x.kept };
  const news = x.kept === null ? 0 : x.entered ?? x.kept;
  if (s.amount >= i.amount) return { ...none('食料品の税率が 1% になるときの特例で計算し直しても、この額より少なくなりません'), kept };
  return { why: `。食料品の特例で申告すると、納める額が ${yen(i.amount)}から ${yen(s.amount)}に減ります`, kept, notes: [
    `食料品の特例: 前の年度の食料品が 1% だったとして計算すると、${yen(s.amount)}（国 ${yen(s.national)}、地方 ${yen(s.amount - s.national)}）です`,
    `特例で納めるには、期限までに「仮決算による中間申告書」（${f.settings.taxRule === 'simple' ? '簡易課税用' : '一般用'}）の第一表だけを出します。⑪に ${yen(s.national)}、㉒に ${yen(s.amount - s.national)}、㉖に ${yen(s.amount)}を書きます。期限を過ぎると使えません`,
    ...(news > 0 ? [`8% のままの仕入れ（新聞の定期購読など）${yen(news)}は、除いて計算しています`] : []),
  ] };
}

/** 期限の一覧を作る（過ぎて済んでいないものが先頭。ほかは日の順）。 */
export function buildDeadlines(f: DeadlineFacts): DeadlineRow[] {
  const year = bkFiscalYear(f.today.slice(0, 7), f.startMonth);
  const { rows, push } = deadlineList(f);

  for (const r of f.returns) push(r.kind, `${r.kind}:${r.to}`, r.due, f.sole ? `${r.to.slice(0, 4)} 年の分です。納める期限も同じ日です` : `${monthText(r.to)}に終わる年度の分です`, { marks: false, on: r.filed, ...(r.filed ? { state: 'done' as const } : {}) });

  // ---- 中間申告（今日のある年度の分だけ。次の年度の分は、いまの年度の税額が決まらないと分からない） ----
  const from = (p: PriorTax) => `（${PRIOR_SOURCES[p.source]}）`;
  if (!f.firstYear) {
    const { corporate: c, consumption: s, months } = f.prior;
    const key = `corporate-interim:${year.to}`;
    const defense = year.from >= CORPORATE_INTERIM.defenseFrom ? ['この年度から、防衛特別法人税の中間申告も要ります'] : [];
    const common = ['半年分で仮の決算をして申告すると、額を減らせることがあります。その申告書は、まだ作れません'];
    if (f.sole) { /* 所得税の予定納税は、事業主の期限（`sole-deadlines.ts`） */ } else if (c.value === null) push('corporate-interim', key, bkMonthEnd(bkShiftMonth(year.from, 7)), '前の年度の法人税額が、帳簿にも申告の控えにもありません', { unsure: '前の年度の法人税額を入れると、要るかどうかが決まります。設立した年度なら、0 を入れてください', prior: 'corporate', notes: defense });
    else {
      const i = corporateInterim(c.value, months, year.from);
      if (i) push('corporate-interim', key, i.on, `前の年度の法人税が ${yen(c.value)}だったためです${from(c)}`, { notes: [`法人税の目安は ${yen(i.amount)}です。地方法人税・住民税・事業税も、同じ日に納めます`, ...defense, ...common] });
    }
    if (f.settings.taxpayer === 'taxable') {
      if (s.value === null) push('consumption-interim', `consumption-interim:${year.to}:1`, bkMonthEnd(bkShiftMonth(year.from, 7)), '前の年度の消費税額が、帳簿にも申告の控えにもありません', { unsure: '前の年度の消費税額（国の分）を入れると、要るかどうかと回数が決まります。設立した年度なら、0 を入れてください。400 万円を超えていれば、もっと早い期限があります', prior: 'consumption' });
      else {
        const list = consumptionInterims(s.value, months, year.from, f.sole);
        list.forEach((i, n) => {
          const food = interimSpecial(f, i, list.length);
          push('consumption-interim', `consumption-interim:${year.to}:${n + 1}`, i.on, `前の年度の国の消費税が ${yen(s.value!)}だったためです${from(s)}。1 年に ${list.length} 回あります${food.why}`, {
          few: list.length > 1, title: `${BK_DEADLINE_KINDS['consumption-interim']}${i.label ? `（${i.label}）` : ''}`,
          notes: [`納める額の目安は、地方消費税を入れて ${yen(i.amount)}です`, ...food.notes, ...(f.consumptionExtended && list.length === 11 && n < 2 ? ['申告の期限を延ばしている会社は、初めの分の期限が、これより遅くなることがあります'] : []), ...common], kept: food.kept,
          });
        });
      }
    }
  }

  // ---- 償却資産 ----
  for (const y of [Number(f.today.slice(0, 4)), Number(f.today.slice(0, 4)) + 1]) {
    const p = f.property[y];
    const free = y >= PROPERTY_FREE.from ? PROPERTY_FREE.after : PROPERTY_FREE.before;
    const notes = [`税がかからないのは、資産の評価の合計が ${yen(free)}に満たないときです。満たなくても、申告は要ります`, '土地・建物・自動車税のかかる車・ソフトウェア・10 万円未満で費用にしたもの・3 年で均等に償却するものは、入りません。少額の特例で費用にしたものは入ります', '電気や空調などの建物附属設備は、借りている建物に付けたものが対象です。自分の建物に付けたものは、建物の側で課税されることがあります'];
    if (p && p.count > 0) push('property', `property:${y}`, `${y}-01-31`, `${y} 年 1 月 1 日に持つ対象の資産が、台帳に ${p.count} 件（買った額の合計 ${yen(p.cost)}）あります`, { notes: [`対象: ${p.names.join('、')}`, ...notes] });
    else if (f.propertyGap) push('property', `property:${y}`, `${y}-01-31`, '固定資産の科目に残りがありますが、台帳に載っていません', { unsure: '「決算」の「固定資産」で台帳に入れると、要るかどうかが決まります', notes });
  }

  // ---- 会社が選ぶ届出 ----
  const watched = (kind: BkDeadlineKind, to: string) => { const s = f.saved.get(`${kind}:${to}`); return s?.watch ? (s.watch.tax ? '税の質問で聞いた届出です' : '知らせるように頼まれています') : ''; };
  for (const to of [bkShiftMonth(year.to, -12), year.to, bkShiftMonth(year.to, 12)]) {
    const now = to === year.to;
    for (const kind of ['simple', 'simple-off'] as const) {
      const w = watched(kind, to);
      const better = now && f.better?.kind === kind ? `今年と同じ売上と仕入なら、来年度の消費税が ${yen(-f.better.tax)}減る見込みです` : '';
      if (w || better || f.saved.get(`${kind}:${to}`)?.status) push(kind, `${kind}:${to}`, eveOfNextYear(to), better || w, { keepLate: !!w, notes: [kind === 'simple' ? '2 つ前の年度の課税売上高が 5,000 万円以下の会社だけです。選ぶと 2 年は続けます' : '選んでから 2 年たたないと、やめられません', ...(kind === 'simple-off' && isFoodYear(bkShiftMonth(to, 12)) ? [FOOD_OFF_NEXT] : []), '期限の日が休みの日でも、延びません'] });
    }
    // 食料品が 1% になる月を含む年度だけの特例（令和 8 年法律第 102 号 第 3 条）
    if (isFoodYear(to)) {
      const say = (n: number) => (n < 0 ? `${yen(-n)}戻る計算` : `${yen(n)}納める計算`);
      const key = `food-general:${to}`;
      const gain = f.settings.taxpayer === 'taxable' && f.food !== null && f.food.general < f.food.simple;
      if (gain || f.saved.get(key)?.status) push('food-general', key, bkMonthEnd(to), gain ? `今日までの帳簿では、原則なら ${say(f.food!.general)}、簡易課税なら ${say(f.food!.simple)}です` : '入れた記録があります', { notes: [
        `「消費税簡易課税制度選択不適用届出書」を出すと、${dayText(`${bkShiftMonth(to, -11)}-01`)}から原則の計算になります。「参考事項」に「${FOOD_CUT.word}」と書きます。選んでから 2 年たっていなくても出せます`,
        '原則の計算では、請求書か領収書を残していない仕入れの消費税を引けません。登録番号を確かめていない仕入れも、引けるものとして比べています', '簡易課税に戻すときは、特例がありません。戻す年度が始まる前の日までに、選ぶ届出を出します', '期限の日が休みの日でも、延びません',
      ] });
      if (now && f.settings.taxpayer === 'exempt') push('food-taxable', `food-taxable:${to}`, bkMonthEnd(to), '免税の会社です。食料品を売っているかは、帳簿からは分かりません', { unsure: '食料品を売る会社は、この年度だけ、年度の途中でも課税を選べます。1% の売上より 10% の経費の消費税が多ければ戻りますが、値段の付け方・インボイスの登録・申告の手間も変わります', notes: [
        `使うときは、「消費税課税事業者選択届出書」の「参考事項」に「${FOOD_CUT.word}」と書きます。${dayText(`${bkShiftMonth(to, -11)}-01`)}から課税になり、ふつう 2 年は続きます`, '出したら、「設定」の消費税を「課税」に変えてください',
      ] });
    }
    // ここから下は法人だけ。個人の青色申告の申請は、事業主の期限（`sole-deadlines.ts`）
    if (f.sole) continue;
    const blue = watched('blue', to);
    if (blue || (now && f.blue === false) || f.saved.get(`blue:${to}`)?.status) push('blue', `blue:${to}`, eveOfNextYear(to), blue || '白色申告と答えているためです。青色申告にすると、赤字を 10 年繰り越せます', { keepLate: !!blue });
    const extend = watched('extend', to);
    if (extend || f.saved.get(`extend:${to}`)?.status) push('extend', `extend:${to}`, bkMonthEnd(to), extend || '入れた記録があります', { keepLate: !!extend, notes: ['納める期限は延びません'] });
    const bonus = watched('bonus', to);
    const again = f.saved.get(`bonus:${bkShiftMonth(to, -12)}`)?.status === 'done';
    if (bonus || again || f.saved.get(`bonus:${to}`)?.status) {
      const meeting = f.saved.get(`bonus:${to}`)?.meeting ?? null;
      push('bonus', `bonus:${to}`, bonusDue(to, meeting).on, bonus || '前の年度に届け出ているためです', { keepLate: true, meeting: { value: meeting }, notes: [...(meeting ? [] : ['総会の日が決まると、期限が早くなることがあります']), '届け出た額と日のとおりに払わないと、費用になりません'] });
    }
  }

  // ---- 役員の報酬（年度の始まりから 3 か月） ----
  if (f.officerPay) {
    const to = bkMonthEnd(bkShiftMonth(year.from, 2)) >= f.today ? year.to : bkShiftMonth(year.to, 12);
    push('officer', `officer:${to}`, bkMonthEnd(bkShiftMonth(to, -9)), '役員の報酬がある会社です。額を変えて費用にできるのは、年度の始まりから 3 か月までに決めたときです');
  }
  for (const m of f.measures) if (m.until) push('measure', `measure-${m.id}:${year.to}`, m.until, `「年度の見込み」で「使う」にしています。${m.untilText}`, { title: m.title, where: m.filing, marks: false });

  if (f.sole) for (const { item: i } of rows) Object.assign(i, { title: soleWords(i.title), why: soleWords(i.why), miss: soleWords(i.miss), next: soleWords(i.next), unsure: soleWords(i.unsure), notes: i.notes.map(soleWords) });
  return sortDeadlines(rows);
}

/**
 * いま知らせる段。無ければ `null`。段は 1（1 か月前）・2（2 週間前）・3（延びないものの 3 日前の平日）。
 *
 * @remarks 申告は、申告の処理が同じ段で知らせる。要るか分からないものは 1 度だけ
 */
export function stageOf(r: DeadlineRow, today: string): 1 | 2 | 3 | null {
  const { item: i } = r;
  // 免税の会社が課税を選ぶ特例は、得になるかを帳簿から決められないので、一覧に出すだけで知らせない（第58.30.6節）
  if (i.state !== 'open' || i.kind === 'corporate-return' || i.kind === 'consumption-return' || i.kind === 'food-taxable') return null;
  // 役員の報酬は、決算が終わって次の報酬を決める時期（年度の始まりから 1 か月たった日）に 1 度だけ
  if (i.kind === 'officer') return today >= `${bkShiftMonth(i.date.slice(0, 7), -1)}-01` ? 1 : null;
  if (i.unsure) return i.left <= BK_DEADLINE_LIMITS.first ? 1 : null;
  if (!DEADLINE_RULES[i.kind].rolls && today >= prevOpenDay(addDays(i.by, -BK_DEADLINE_LIMITS.last))) return 3;
  if (i.left <= BK_DEADLINE_LIMITS.second) return 2;
  // 新しく働き始めた家族の届出は 2 か月以内だが、始めた日は帳簿から分からないので、見つけた日に 1 度知らせる
  return i.kind === 'family' || (i.left <= BK_DEADLINE_LIMITS.first && !r.few) ? 1 : null;
}
