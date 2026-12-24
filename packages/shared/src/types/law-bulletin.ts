/**
 * @file 制度の変更を会社に知らせる文の型と、元の文との突き合わせ（仕様書 第59.6節・第59.12.7節、ADR-0201）。
 *
 * AI が下書きし、運営者が確かめて「知らせる」を押したものだけが会社に届く。文はどの会社にも同じで、
 * どの会社に出すか・何を数えて添えるかは、会社の側のプログラムが決める。
 */

import { datesIn, plainText, type LawArea } from './law-watch.js';

/** 会社の中で数えて、知らせに添えられるもの。人事・給与の数（`hr`）は、人事区画の人にだけ見せる。 */
export const LAW_FACTS = {
  'food-items': { label: '飲食料品（軽減税率）の販売品の数', area: 'inventory', hr: false },
  'standard-items': { label: '標準の税率の販売品の数', area: 'inventory', hr: false },
  'consumption-tax': { label: '消費税を納める会社か', area: 'accounting', hr: false },
  employees: { label: '働いている人の数', area: 'payroll', hr: true },
  'payroll-people': { label: '給与の対象の人数', area: 'payroll', hr: true },
  'social-people': { label: '社会保険に入っている人数', area: 'social', hr: true },
} as const satisfies Record<string, { label: string; area: LawArea; hr: boolean }>;

/** 数えられるもの。 */
export type LawFact = keyof typeof LAW_FACTS;

/** 運営者が直せるところ。 */
export interface LawBulletinText {
  /** 題名（何がどうなるか。1 行）。 */
  title: string;
  /** 何が変わるか。 */
  what: string;
  /** 会社に確かめてほしいこと（無ければ空）。 */
  todo: string;
  from: string | null;
  to: string | null;
  /** 境の日（この日より前の契約かで扱いが分かれる、など）。急ぐかの判断に使う。 */
  boundaryOn: string | null;
  areas: LawArea[];
  facts: LawFact[];
}

/** 会社に届く知らせ 1 つ（どの会社にも同じ）。 */
export interface LawBulletinPost extends LawBulletinText {
  id: string;
  /** 「M2Office では」。プログラムが付ける（無ければ空）。 */
  ours: string;
  source: { title: string; url: string; quote: string; checkedOn: string };
  sentAt: string;
  /** 取り下げたわけ。取り下げていなければ `null`。 */
  withdrawn: string | null;
  /** 会社のサーバーの見回りで AI が作り、人が確かめていないもの（第59.13節）。 */
  byAi?: boolean;
}

/** 状態。`draft` 案・`sent` 知らせた・`dismissed` 知らせないことにした・`withdrawn` 知らせたあとに取り下げた。 */
export type LawBulletinState = 'draft' | 'sent' | 'dismissed' | 'withdrawn';

/** 運営の側の 1 件。会社の数や名前は持たない。 */
export interface LawBulletin extends LawBulletinText {
  id: string;
  /** もとになった変更。 */
  changeId: string;
  state: LawBulletinState;
  ours: string;
  source: LawBulletinPost['source'];
  /** 元の文で確かめられなかったところ。 */
  unverified: string[];
  draftedAt: string;
  /** 直した日時。見ている間に変わっていないかを見るため。 */
  updatedAt: string;
  sentBy: string;
  sentAt: string | null;
  closedBy: string;
  closedAt: string | null;
  note: string;
}

/** 施行日を過ぎても M2Office が対応していない変更 1 つ（第59.7.1節）。どの会社にも同じ。 */
export interface LawGap {
  /** 変更の番号（`LW-…`）か、表の印。 */
  id: string;
  title: string;
  /** 何が変わったか（確かめられていなければ空）。 */
  what: string;
  from: string;
  to: string | null;
  areas: LawArea[];
  /** 公式のページ（無ければ空）。 */
  url: string;
}

/** ローカルの形の「制度の見回り」の様子（第59.13節）。 */
export interface OnsiteLawWatchView {
  on: boolean;
  lastRun: { startedAt: string; finishedAt: string | null; read: number; failed: number } | null;
  /** 読めなかった先と、読み分けが残っている先。 */
  trouble: { label: string; url: string; why: string }[];
  /** 見つけたが、届けなかったもの（新しい順）。 */
  left: { title: string; url: string; from: string | null; why: string }[];
}

/** 題名などの長さの上限（暴走を止めるため。ふつうの文は届かない）。 */
export const LAW_BULLETIN_MAX = { title: 200, what: 2_000, todo: 2_000 } as const;

/** 施行日・境の日の何日前から急ぐものとするか。施行日を同じ日数だけ過ぎたら、もう届けない。 */
export const LAW_URGENT_DAYS = 45;
/** 施行日の無い知らせを、押してから何日届けるか。 */
export const LAW_UNDATED_DAYS = 92;

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const jstDay = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);

/** いま届ける意味があるか（後から使い始めた会社に、終わった話を届けないため）。 */
export function lawBulletinLive(p: Pick<LawBulletinPost, 'from' | 'sentAt'>, today: string): boolean {
  return p.from ? today <= addDays(p.from, LAW_URGENT_DAYS) : today <= addDays(jstDay(p.sentAt), LAW_UNDATED_DAYS);
}

/** 急ぐか。施行日か、これから来る境の日まで 45 日以内。 */
export function lawBulletinUrgent(p: Pick<LawBulletinText, 'from' | 'boundaryOn'>, today: string): boolean {
  const limit = addDays(today, LAW_URGENT_DAYS);
  return (!!p.from && p.from <= limit) || (!!p.boundaryOn && p.boundaryOn >= today && p.boundaryOn <= limit);
}

const NUMBER = /(?<![\d.])(\d{1,12}(?:\.\d{1,6})?)(%|パーセント|ポイント|割|(?:千|万|億)?(?:円|人|名|社|件|倍)|日|週間|か月|ヶ月|カ月|年間|時間|歳)/g;
const numbers = (text: string) => [...plainText(text).replace(/(\d),(?=\d{3})/g, '$1').replace(/100分の(\d{1,3}(?:\.\d{1,6})?)(?![\d.])/g, '$1%').matchAll(NUMBER)]
  .map((m) => `${Number(m[1])}${m[2] === 'パーセント' ? '%' : /^[ヶカ]月$/.test(m[2]!) ? 'か月' : m[2]}`);
const monthDays = (text: string) => [...plainText(text).matchAll(/(\d{1,2})月(\d{1,2})日/g)].map((m) => `${Number(m[1])}/${Number(m[2])}`);
/** 日を書かない年と月（「2027 年 3 月分」）。 */
const months = (text: string) => [...plainText(text).matchAll(/(?:(\d{4})|令和(\d{1,2}))年(\d{1,2})月(?!\d{1,2}日)/g)].map((m) => `${m[1] ?? 2018 + Number(m[2])}-${m[3]!.padStart(2, '0')}`);

/**
 * 知らせの文にある日付と数が、元の文にあるかを確かめる。
 *
 * @param material 公式のページの文（と、給与の表の前の版との違い）
 * @returns 元の文に無かったもの（「日付（2027-04-01）」「数（1%）」。すべてあれば空）
 *
 * @remarks 無くても捨てない。運営者が公式のページで確かめるところを示すため
 */
export function bulletinUnverified(material: string, t: LawBulletinText): string[] {
  const text = [t.title, t.what, t.todo].join('\n');
  const known = datesIn(material);
  const out: string[] = [];
  const days = [...new Set([...datesIn(text), ...[t.from, t.to, t.boundaryOn].filter((d): d is string => !!d)])].filter((d) => !known.includes(d));
  const hasDay = new Set([...known.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`), ...monthDays(material)]);
  const told = new Set(days.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`));
  const loose = [...new Set(monthDays(text))].filter((d) => !hasDay.has(d) && !told.has(d)).map((d) => `${d.replace('/', ' 月 ')} 日`);
  const hasMonth = new Set([...known.map((d) => d.slice(0, 7)), ...months(material)]);
  const lost = [...new Set(months(text))].filter((m) => !hasMonth.has(m));
  if (days.length + loose.length + lost.length) out.push(`日付（${[...days, ...loose, ...lost].join('・')}）`);
  const has = new Set(numbers(material));
  // 「12 月 31 日」の 31 日は、日付として見たので数えない
  const rest = [...new Set(numbers(text.normalize('NFKC').replace(/\d{1,2}\s*月\s*\d{1,2}\s*日/g, ' ')))].filter((n) => !has.has(n));
  if (rest.length) out.push(`数（${rest.join('・')}）`);
  return out;
}
