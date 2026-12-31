/**
 * @file ブリーフに載せるメールを、カテゴリーごとにまとめる（仕様書 第9.5.1.1.4節、ADR-0235）。
 *
 * どれを、どの順で、どのカテゴリーに入れて伝えるかは、ここで決める。推論に分けさせると、日によって分け方が変わる。
 */

import type { MailThreadRow } from './store.js';

/** 全部で載せる数と、1 つのカテゴリーに載せる数。 */
const TOTAL = 8;
const PER_CATEGORY = 3;
/** 分けずに伝えるときに、ラベルごとに載せる数。 */
const FLAT = 5;
/** この数までなら、分けずに伝える。 */
const FLAT_UP_TO = 3;
/** カテゴリーの無いものの名前。 */
export const BRIEF_OTHER = 'そのほか';

/** メールの画面で 1 件を開く場所。 */
export const mailPath = (threadId: string): string => `/mail/${encodeURIComponent(threadId)}`;
/** メールの画面を、カテゴリーで絞って開く場所。 */
export const mailCategoryPath = (categoryId: string): string => `/mail/category/${encodeURIComponent(categoryId)}`;

/** ブリーフの 1 行。`label` は行の先頭に付ける言葉。 */
export interface MailBriefItem {
  label: '返事' | '対応' | '返事待ち';
  /** 相手（返事待ちは、送った相手）。 */
  from: string;
  subject: string;
  summary: string;
  due: string;
  /** 送った時刻（返事待ちだけ）。 */
  sentAt?: string;
  path: string;
}

/** カテゴリー 1 つ。 */
export interface MailBriefGroup {
  category: string;
  /** 載せなかったものを含む数。 */
  count: number;
  /** 結んだ案件の次にやること（無ければ `null`）。 */
  next: { text: string; dueOn: string | null } | null;
  items: MailBriefItem[];
  /** 載せなかった数と、残りを見る場所。 */
  more: number;
  path: string;
}

const RANK = { reply: 0, action: 1, waiting: 2 } as const;
const LABELS = { reply: '返事', action: '対応', waiting: '返事待ち' } as const;
type Kind = keyof typeof RANK;

/** 1 行の形にする。 */
export const briefItemOf = (t: MailThreadRow): MailBriefItem => ({
  label: LABELS[t.group as Kind], from: t.from, subject: t.subject, summary: t.summary, due: t.dueText,
  ...(t.group === 'waiting' && t.sentAt ? { sentAt: t.sentAt } : {}), path: mailPath(t.threadId),
});

/** 期限の近い順。期限が同じなら、返事・対応・返事待ちの順、新しい順。 */
const byUrgency = (a: MailThreadRow, b: MailThreadRow): number =>
  (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || RANK[a.group as Kind] - RANK[b.group as Kind] || b.lastAt.localeCompare(a.lastAt);

/**
 * カテゴリーごとにまとめる。
 *
 * @param threads 返事が要る・対応が要る・返事待ちが長いもの
 * @param categories 画面に並んでいるカテゴリー（ここに無いものは「そのほか」に入れる）
 * @param cases 進んでいる案件（カテゴリーに結んだものの、次にやることを添える）
 * @returns 分けないとき（全部で 3 通以下か、まとまりが 1 つだけ）は `null`。`rest` は、どのカテゴリーの所にも書けなかった数
 */
export function groupMailBrief(
  threads: readonly MailThreadRow[], categories: readonly { id: string; name: string }[],
  cases: readonly { mailCategoryId?: string | null; nextStep: string; dueOn: string | null }[] = [],
): { groups: MailBriefGroup[]; rest: number } | null {
  if (threads.length <= FLAT_UP_TO) return null;
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const byId = new Map<string, MailThreadRow[]>();
  for (const t of [...threads].sort(byUrgency)) {
    const id = t.categoryId && names.has(t.categoryId) ? t.categoryId : '';
    byId.set(id, [...(byId.get(id) ?? []), t]);
  }
  if (byId.size < 2) return null;
  const order = [...byId].sort(([a, x], [b, y]) => Number(a === '') - Number(b === '') || byUrgency(x[0]!, y[0]!));
  const groups: MailBriefGroup[] = [];
  let left = TOTAL;
  let rest = 0;
  for (const [id, list] of order) {
    const shown = list.slice(0, Math.min(PER_CATEGORY, left));
    left -= shown.length;
    if (!shown.length) { rest += list.length; continue; }
    const kase = id ? cases.find((c) => c.mailCategoryId === id && c.nextStep) : undefined;
    groups.push({
      category: id ? names.get(id)! : BRIEF_OTHER, count: list.length, next: kase ? { text: kase.nextStep, dueOn: kase.dueOn } : null,
      items: shown.map(briefItemOf), more: list.length - shown.length, path: id ? mailCategoryPath(id) : '/mail',
    });
  }
  return { groups, rest };
}

/** 分けずに伝えるときの、載せるもの（ラベルごとに 5 通まで）。 */
export function flatMailBrief(threads: readonly MailThreadRow[], kind: Kind): MailBriefItem[] {
  return threads.filter((t) => t.group === kind).sort(byUrgency).slice(0, FLAT).map(briefItemOf);
}
