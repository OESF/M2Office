/**
 * @file 運営者への知らせ（仕様書 第59.12.6節）。急ぐものだけをすぐに、ほかは月に 1 回のまとめで送る。
 *
 * 急ぐのは 3 つだけ: 施行日か境の日まで 45 日以内のもの・施行日を過ぎたもの・続けて読めない先。
 * 何も無い月のまとめも送る（見張りが止まっていることに気づけるようにするため）。
 */

import { datesIn, lawBulletinUrgent, lawEntryReady, type LawBulletin, type LawNextTable, type LawRun, type LawSourceState, type LawTableEntry, type LawTableState, type LawWatchChange } from '@m2office/shared';

/** 施行日の何日前から急ぐものとするか。 */
export const LAW_REMIND_DAYS = 45;
/** 「これから変わるもの」に並べる日数（およそ 3 か月）。 */
export const LAW_AHEAD_DAYS = 92;

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const jst = (now: Date) => new Date(now.getTime() + 9 * 3_600_000);

/** 変更の呼び方（法令と読めなかったページは、AI の説明ではなく元の題名）。 */
export const lawHeadline = (c: Pick<LawWatchChange, 'kind' | 'title' | 'what'>): string => (c.kind === 'law' || c.kind === 'unread' ? c.title : c.what || c.title);

/**
 * 急ぐ変更か。施行日が 45 日以内か過ぎている、または境の日が 45 日以内に来る。
 *
 * @remarks AI が関わらないと見立て、プログラムも片付けてよいとしたものは急がない（月のまとめには載る）
 */
export function isUrgent(c: Pick<LawWatchChange, 'from' | 'boundary' | 'triage'>, today: string): boolean {
  if (c.triage?.clear) return false;
  const limit = addDays(today, LAW_REMIND_DAYS);
  return (!!c.from && c.from <= limit) || datesIn(c.boundary).some((d) => d >= today && d <= limit);
}

/** 知らせに使う、いまの様子。 */
export interface LawNoticeInput {
  /** 「確かめる」と「対応待ち」の変更。 */
  waiting: LawWatchChange[];
  sources: LawSourceState[];
  tables: LawTableState[];
  next: LawNextTable[];
  /** 画面から入れる給与の表（第59.12.5節）。 */
  entries?: LawTableEntry[];
  /** 本体の表と値が違う、画面から入れた表の呼び方。 */
  conflicts?: string[];
  /** 会社に知らせる文の案（第59.12.7節）。 */
  drafts?: LawBulletin[];
  today: string;
}

/** これから変わるもの 1 つ。 */
export interface LawAhead { on: string; label: string }

/** これから 3 か月で変わるものを、日の順に並べる（変更・毎年変わる表・予定の税率）。 */
export function lawAhead(input: Pick<LawNoticeInput, 'waiting' | 'tables' | 'next' | 'today'>): LawAhead[] {
  const limit = addDays(input.today, LAW_AHEAD_DAYS);
  const near = (d: string | null): d is string => !!d && d >= input.today && d <= limit;
  const rows = [
    ...input.waiting.filter((c) => !c.triage?.clear && near(c.from)).map((c) => ({ on: c.from!, label: lawHeadline(c).slice(0, 100) })),
    ...input.next.filter((t) => t.state !== 'found' && near(t.dueOn)).map((t) => ({ on: t.dueOn, label: `${t.label}の次の版` })),
    ...input.tables.filter((t) => t.id.startsWith('tax:') && near(t.from)).map((t) => ({ on: t.from, label: t.label })),
  ];
  return rows.sort((a, b) => a.on.localeCompare(b.on));
}

const line = (c: LawWatchChange) => `・${lawHeadline(c).slice(0, 100)}${c.from ? `（${c.from} から）` : ''}`;
const part = (head: string, rows: string[]) => (rows.length ? [`${head}（${rows.length} 件）`, ...rows.slice(0, 10), ...(rows.length > 10 ? [`・ほか ${rows.length - 10} 件`] : [])] : []);
const NEXT = { found: '公開済み', missing: '見つかりません', unreadable: '読めません', unchecked: 'まだ見ていません' } as const;

/** 更新待ちの表に、次の版の様子を添える。 */
const tableLines = (input: LawNoticeInput) => input.tables.filter((t) => t.state !== 'ok').map((t) => {
  const n = input.next.find((x) => x.id === t.id);
  return `・${t.label}（${t.dueOn} から）${n ? `: ${NEXT[n.state]}` : ''}`;
});
/** 人の手を待っている、画面から入れる表。 */
const entryLines = (input: LawNoticeInput) => [
  ...part('もう 1 人の確かめを待っている表', (input.entries ?? []).filter((e) => e.state === 'waiting').map((e) => `・${e.version}（${e.enteredBy}が入れました）`)),
  ...part('本体の表と値が違う、画面から入れた表', (input.conflicts ?? []).map((v) => `・${v}`)),
];
const draftLines = (rows: LawBulletin[]) => part('会社に知らせる文の案（確かめて「知らせる」を押すと、会社に届きます）', rows.map((b) => `・${b.title.slice(0, 100)}${b.from ? `（${b.from} から）` : ''}`));
const brokenLines = (input: LawNoticeInput) => input.sources.filter((s) => s.fails >= 2).map((s) => `・${s.label}: ${s.error}`);

/**
 * 急ぐものの知らせ。
 *
 * @param only まだ知らせていない変更と、できたばかりの会社に知らせる文の番号。渡すと、その中の急ぐものだけにする（毎日見回る月に、同じ催促を毎日送らないため）
 * @returns 急ぐものが無ければ `null`
 */
export function lawUrgentNotice(input: LawNoticeInput, only: Set<string> | null): { title: string; body: string } | null {
  const urgent = input.waiting.filter((c) => isUrgent(c, input.today) && (!only || only.has(c.id)));
  const body = [
    ...part('確かめるもの', urgent.filter((c) => c.status === 'open').map(line)),
    ...part('対応待ちのもの', urgent.filter((c) => c.status === 'dev').map(line)),
    ...draftLines((input.drafts ?? []).filter((b) => lawBulletinUrgent(b, input.today) && (!only || only.has(b.id)))),
    ...(only ? [] : [...entryLines(input), ...part('更新待ちの法令の表', tableLines(input)), ...part('続けて読めない見る先（人が見てください）', brokenLines(input))]),
  ];
  return body.length ? { title: '制度の見張り: 急ぐものがあります', body: [...body, 'マスター管理画面の「法令の表」で確かめてください。'].join('\n') } : null;
}

/** 月のまとめを送る時か。その月の最初の月曜（日本時間）を過ぎていれば送る。 @returns 送る月（YYYY-MM）。まだなら `null` */
export function digestMonth(now: Date): string | null {
  const d = jst(now);
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).getUTCDay();
  return d.getUTCDate() >= 1 + ((8 - first) % 7) ? d.toISOString().slice(0, 7) : null;
}

/**
 * 月のまとめ。急ぐものを先頭に並べる。何も無い月も、見た数を書いて送る。
 *
 * @param cleared この 1 か月に AI が片付けたもの
 */
export function lawMonthlyNotice(input: LawNoticeInput & { month: string; cleared: LawWatchChange[]; lastRun: Pick<LawRun, 'read' | 'failed'> | null }): { title: string; body: string } {
  const urgent = input.waiting.filter((c) => isUrgent(c, input.today));
  const rest = input.waiting.filter((c) => !urgent.includes(c));
  const open = rest.filter((c) => c.status === 'open');
  const mark = open.filter((c) => c.triage?.clear);
  const see = open.filter((c) => !c.triage?.clear);
  const why = (c: LawWatchChange) => `・${lawHeadline(c).slice(0, 60)}: ${(c.triage?.why || c.statusNote).slice(0, 80)}`;
  const drafts = new Set((input.entries ?? []).filter((e) => e.state === 'draft' && lawEntryReady(e)).map((e) => `next:${e.table}:${e.effectiveOn}`));
  const ready = see.filter((c) => c.taxRows.length > 0 || drafts.has(c.sourceId));
  const body = [
    ...part('急ぐもの', urgent.map((c) => `${line(c)}${c.status === 'dev' ? '（対応待ち）' : ''}`)),
    ...part('見比べれば入れられるもの', ready.map(line)),
    ...entryLines(input),
    ...draftLines(input.drafts ?? []),
    ...part('確かめるもの', see.filter((c) => !ready.includes(c)).map(line)),
    ...part('対応待ちのもの', rest.filter((c) => c.status === 'dev').map(line)),
    ...part('これから 3 か月で変わるもの', lawAhead(input).map((a) => `・${a.on}: ${a.label}`)),
    ...part('更新待ちの法令の表', tableLines(input)),
    ...part('AI が関わらないと見たもの（まとめて片付けられます）', mark.map(why)),
    ...part('AI が片付けたもの', input.cleared.map(why)),
    ...part('続けて読めない見る先（人が見てください）', brokenLines(input)),
    ...part('読み分けられなかった見る先', input.sources.filter((s) => s.pending.length > 0).map((s) => `・${s.label}: ${s.note}`)),
  ];
  const read = input.lastRun ? `見る先 ${input.lastRun.read + input.lastRun.failed} か所のうち ${input.lastRun.read} か所を見ました。` : 'まだ見回っていません。';
  const month = `${Number(input.month.slice(0, 4))} 年 ${Number(input.month.slice(5))} 月`;
  return {
    title: `制度の見張り: ${month}のまとめ`,
    body: [body.length ? null : '変わったことはありませんでした。', read, ...body, ...(body.length ? ['マスター管理画面の「法令の表」で確かめてください。'] : [])].filter((x): x is string => x !== null).join('\n'),
  };
}
