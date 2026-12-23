/**
 * @file 決めた後に、見直すとよいことを見つける（仕様書 第63.19.1節・第63.19.2節）。推論は使わず、渡された事実だけで決まる。
 *
 * - 名前と数で言い切れるものだけを挙げる。同じ名前の人が 2 人いるときのように、はっきりしないものは挙げない
 * - 目印（`key`）に、元になった値を短い印にして入れる。「このままにする」を選ぶと、値が変わるまで二度と出さない
 */

import { createHash } from 'node:crypto';
import { isBuiltinRuleKind, type AiPolicyMode, type AnyCompanyRuleKind, type CompanyRuleKind, type CompanyRulePartRef, type CompanyRuleReview, type CompanyRuleReviewRecord } from '@m2office/shared';
import { picked, type RuleAnswers, type RuleFacts } from './answers.js';
import { RULE_CHANGES, type RuleChange } from './changes.js';
import type { ExpenseDrift } from '../expenses/rules.js';
import { partsOf, type RulePart } from './parts.js';

/** いま使っている決まり 1 つ（見直しを見つけるのに要るところ）。 */
export interface ReviewRule {
  kind: AnyCompanyRuleKind;
  title: string;
  knowledgeId: string;
  version: number;
  answers: RuleAnswers;
  facts: RuleFacts;
  /** 決めたときに使った部品と版。 */
  parts: CompanyRulePartRef[];
  /** 決めた日（`YYYY-MM-DD`）。 */
  decidedOn: string;
  /** 会社の約束になること（法律で決まっていることを除く）。 */
  promises: string[];
  /** 会社が足した文があるか。 */
  added: boolean;
  /** 就業規則の短い形か。 */
  short: boolean;
  /** 決めたときの会社の名前。文書に書いていないか、記録が無ければ `null`。 */
  company: string | null;
  aiMode: AiPolicyMode | null;
  /** 決めたときに、もう分かっていた人事・給与の設定との違い。 */
  hrKnown: string[];
}

/** 人事・給与の設定と、就業規則の違い 1 つ。 */
export interface RuleHrDiff {
  key: string;
  label: string;
  current: string;
  proposed: string;
}

/** 見つけるのに使う事実。 */
export interface ReviewInput {
  /** 今日（日本時間の `YYYY-MM-DD`）。 */
  today: string;
  rules: ReviewRule[];
  /** 人事の台帳で働いている人の数。台帳が無ければ `null`。 */
  roster: number | null;
  /** 就業規則を登録しているか（外で作ったものを含む）。 */
  workRules: boolean;
  /** 人事の台帳の人（辞めた人を含む）。 */
  people: { name: string; leftOn: string | null }[];
  /** M2Office の利用者。 */
  users: { name: string; active: boolean }[];
  /** 法定の時間を超える記録がある、締めた期間の最後の日（直近 3 か月のうち、いちばん新しいもの）。無ければ `null`。 */
  overtimeUntil: string | null;
  /** 就業規則と、人事・給与の設定の違い。 */
  hrDiffs: RuleHrDiff[];
  /** 決まりに合わないものが続いている、経費の決まり（第63.19.3節）。だれの経費かは持たない。 */
  expenseDrifts?: ExpenseDrift[];
  /** いまの会社の名前と、AI の方針。 */
  company: string;
  aiMode: AiPolicyMode;
  /** 前に 1 年の見直しを終えた日。 */
  yearlyOn: string | null;
  /** 部品と、直したわけ（テストで差し替える）。 */
  parts?: Record<CompanyRuleKind, RulePart[]>;
  changes?: Record<string, RuleChange>;
}

/** 見つけたこと。`notifyOnly` は、画面では別のところ（あるとよい決まり）に出ているので、知らせだけに使う。 */
export interface FoundReview extends CompanyRuleReview {
  notifyOnly?: boolean;
}

/** 画面に出す数の上限（第63.19.4節）。 */
export const REVIEW_MAX = 3;
/** 施行日の何日前に、もう一度知らせるか。 */
export const REVIEW_REMIND_DAYS = 30;
/** 就業規則と比べる、人事・給与の設定（第63.19.2節）。 */
const HR_KEYS = ['pay.closingDay', 'pay.payDay', 'pay.payMonth', 'work.weekdays', 'work.legalHoliday', 'work.nationalHolidays', 'leave.halfDay'];
/** 名前を書く欄（決まりごと）。 */
const PERSON_FIELDS: Partial<Record<CompanyRuleKind, [question: string, field: string][]>> = {
  harassment: [['contact', 'person1'], ['contact', 'person2'], ['relief', 'person']], approval: [['delegate', 'person'], ['absence', 'person']], information: [['officer', 'person']],
};

/** 値の短い印。 */
export const reviewMark = (...v: string[]): string => createHash('sha256').update(v.join('\n')).digest('hex').slice(0, 12);
const plain = (s: string): string => s.normalize('NFKC').replace(/\s/g, '').replace(/(さん|様|氏)$/, '');
/** 日にちを足す。 */
export const addDays = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** 書かれた数と月の形の日付。 */
const said = (day: string) => `${Number(day.slice(0, 4))} 年 ${Number(day.slice(5, 7))} 月 ${Number(day.slice(8, 10))} 日`;

/** 人事・給与の設定との違いの印（決めたときに分かっていたものと、後から変わったものを見分ける）。 */
export const hrDiffMark = (d: RuleHrDiff): string => reviewMark(d.key, d.current);
/** 知らせる対象の違いだけを残す。 */
export const comparedHrDiffs = <T extends { key: string }>(diffs: T[]): T[] => diffs.filter((d) => HR_KEYS.includes(d.key));

/**
 * 使った部品より後に変わったこと（直したわけの ID）。
 *
 * @remarks 後から足した部品は、その会社の答えに当てはまるか、まだ聞いていない問いの部品なら挙げる
 */
export function changedSince(r: Pick<ReviewRule, 'kind' | 'answers' | 'facts' | 'parts' | 'company'>, parts: RulePart[]): string[] {
  const used = new Map(r.parts.map((p) => [p.id, p.version]));
  const out = new Set<string>();
  for (const p of parts) {
    const version = used.get(p.id);
    if (version !== undefined) {
      for (const c of p.changes ?? []) if (c.version > version) out.add(c.change);
      continue;
    }
    const born = p.changes?.find((c) => c.version === 1);
    if (!born) continue;
    const asked = !p.question || !!r.answers[p.question];
    if (!asked || (p.when?.({ a: r.answers, facts: r.facts, company: r.company ?? '' }) ?? true)) out.add(born.change);
  }
  return [...out];
}

/** 名前のある人のうち、いまの働く人の一覧にいないと言い切れる人。 */
function gone(names: string[], i: ReviewInput): string[] {
  return names.filter((name) => {
    const people = i.people.filter((p) => plain(p.name) === plain(name));
    if (people.length > 1) return false;
    if (people.length === 1) return !!people[0]!.leftOn && people[0]!.leftOn < i.today;
    const users = i.users.filter((u) => plain(u.name) === plain(name));
    return users.length === 1 && !users[0]!.active;
  });
}

/** 見直すとよいことを、大事な順に並べる（法律・誤り → 人数 → 残業 → 人 → 設定 → 名前 → AI → 1 年）。 */
export function findReviews(i: ReviewInput): FoundReview[] {
  const out: FoundReview[] = [];
  const parts = (r: ReviewRule) => (i.parts && isBuiltinRuleKind(r.kind) ? i.parts[r.kind] : partsOf(r.kind, r.facts));
  const changes = i.changes ?? RULE_CHANGES;
  /** 直したわけ。クルーが書いたわけは、法律のこととして扱わない（M2Office は確かめていないため）。 */
  const changeOf = (r: ReviewRule, id: string): RuleChange | undefined => {
    const what = r.facts.custom?.changes[id];
    return isBuiltinRuleKind(r.kind) ? changes[id] : what ? { kind: 'fix', effectiveFrom: null, what, law: '', url: '' } : undefined;
  };
  const add = (kind: CompanyRuleReview['kind'], r: ReviewRule | null, key: string, title: string, why: string, o: { due?: string | null; keepable?: boolean; notifyOnly?: boolean } = {}) => {
    out.push({ key: `${kind}:${key}`, kind, ruleKind: r?.kind ?? null, title, why, due: o.due ?? null, keepable: o.keepable ?? true, checks: [], ...(o.notifyOnly ? { notifyOnly: true } : {}) });
  };

  for (const kind of ['law', 'fix'] as const) {
    const found = i.rules.flatMap((r) => changedSince(r, parts(r)).flatMap((id) => { const c = changeOf(r, id); return c?.kind === kind ? [{ r, id, c }] : []; }))
      .sort((a, b) => (a.c.effectiveFrom ?? '').localeCompare(b.c.effectiveFrom ?? ''));
    for (const { r, id, c } of found) {
      const from = c.effectiveFrom ? `${said(c.effectiveFrom)}から${c.effectiveFrom <= i.today ? '変わっています' : '変わります'}（${c.law}）。` : '';
      if (r.facts.custom) {
        add(kind, r, `${r.knowledgeId}:${id}`, `「${r.title}」を、クルー「${r.facts.custom.origin.crew}」の新しい文に合わせる`, `${c.what}（クルーの作った人が書いた説明です）`);
        continue;
      }
      add(kind, r, `${r.knowledgeId}:${id}`, kind === 'law' ? `「${r.title}」を、新しい法律に合わせる` : `「${r.title}」の、M2Office の文の間違いを直す`,
        `${c.what}${from}${r.added ? '会社が足した文は、確かめていません。' : ''}`, { due: c.effectiveFrom, keepable: false });
    }
  }

  const work = i.rules.find((r) => r.kind === 'work-rules');
  if ((i.roster ?? 0) >= 10 && (!i.workRules || work?.short)) {
    add('ten', work ?? null, work?.short ? 'short' : 'none', work?.short ? '就業規則をふつうの形にする' : '就業規則を作る',
      `働く人が ${i.roster} 人になりました。10 人以上が働く職場では、就業規則を作って届け出ることが法律で決められています。`, { notifyOnly: true });
  }
  if (work && picked(work.answers, 'overtime', 'no') && i.overtimeUntil) {
    add('overtime', work, `${work.knowledgeId}:${work.version}:${i.overtimeUntil}`, '残業の決まりを確かめる',
      `就業規則では残業は無いことになっていますが、${said(i.overtimeUntil)}までの勤怠に、法律の時間を超えた記録があります。残業をしてもらうなら、就業規則を直し、従業員の代表との協定（36 協定）を先に届け出ることが要ります。`);
  }

  for (const r of i.rules) {
    const names = [...new Set(((isBuiltinRuleKind(r.kind) ? PERSON_FIELDS[r.kind] : undefined) ?? []).flatMap(([q, f]) => (r.answers[q]?.state === 'answered' ? (r.answers[q].texts[f] ?? '').split(/[、,\n]/) : [])).map((s) => s.trim()).filter(Boolean))];
    const left = gone(names, i);
    if (left.length) {
      add('person', r, `${r.knowledgeId}:${reviewMark(...left.map(plain).sort())}`, `「${r.title}」に名前のある人を確かめる`, `${left.join('、')}さんが、いま働いている人の中に見つかりません。代わりの人の名前に直してください。`);
    }
  }

  const diffs = work ? comparedHrDiffs(i.hrDiffs).filter((d) => !work.hrKnown.includes(hrDiffMark(d))) : [];
  if (work && diffs.length) {
    add('hr', work, `${work.knowledgeId}:${reviewMark(...diffs.map((d) => `${d.key}=${d.current}/${d.proposed}`).sort())}`, '人事・給与の設定と、就業規則をそろえる',
      `${diffs.map((d) => `${d.label}が、設定では「${d.current}」、就業規則では「${d.proposed}」です`).join('。')}。正しいほうに、もう一方を合わせてください。`);
  }
  for (const d of i.expenseDrifts ?? []) {
    const r = i.rules.find((x) => x.kind === 'expense' && d.source.includes(x.title)) ?? null;
    add('expense', r, reviewMark(d.text, d.quote), '経費の決まりのほうを直しますか',
      `${d.source}の決まり「${d.text}」に合わない経費が、直近 3 か月に ${d.count} 件ありました（当たる経費は ${d.total} 件）。${r ? '' : '直すときは、下の一覧の決まりを改定してください。'}`);
  }
  const renamed = i.company ? i.rules.filter((r) => r.company && r.company !== i.company) : [];
  if (renamed.length) {
    add('company', renamed[0]!, reviewMark(i.company, ...renamed.map((r) => r.knowledgeId).sort()), '会社の名前を新しくする',
      `会社の名前が変わりました。${renamed.map((r) => `「${r.title}」`).join('')}には、前の名前があります。開いて決め直すと、新しい名前になります。`);
  }
  const info = i.rules.find((r) => r.kind === 'information');
  if (info?.aiMode && (info.aiMode === 'local-only') !== (i.aiMode === 'local-only')) {
    add('ai', info, `${info.knowledgeId}:${i.aiMode === 'local-only' ? 'local' : 'cloud'}`, `「${info.title}」の AI のところを新しくする`,
      `M2Office の AI の設定が、${i.aiMode === 'local-only' ? '会社の中だけで動く形' : '社外の AI の会社を使う形'}に変わりました。開いて決め直すと、いまの設定の文になります。`);
  }

  // 1 年の見直し（会社で年に 1 回、まとめて 1 つ。Q-659）。いちばん古い決まりを決めた日か、前に見直した日から数える
  const base = [i.yearlyOn, i.rules.map((r) => r.decidedOn).filter(Boolean).sort()[0]].filter((x): x is string => !!x).sort().pop();
  if (base && i.rules.length && addDays(base, 365) <= i.today) {
    add('yearly', null, base, '1 年に 1 度、決まりを見直す', '決めたことが、いまも合っているかを見てください。違うところがあれば、その決まりの「直す」を押してください。');
    out[out.length - 1]!.checks = i.rules.map((r) => ({ kind: r.kind, title: r.title, promises: r.promises }));
  }
  return out;
}

/** 知らせるもの（まだ知らせていないもの）と、施行日が近いのでもう一度知らせるものに分ける。 */
export function reviewsToTell(found: FoundReview[], records: CompanyRuleReviewRecord[], today: string): { first: FoundReview[]; again: FoundReview[] } {
  const by = new Map(records.map((r) => [r.key, r]));
  const open = found.filter((f) => by.get(f.key)?.status !== 'kept');
  const near = (f: FoundReview) => !!f.due && today >= addDays(f.due, -REVIEW_REMIND_DAYS);
  return {
    first: open.filter((f) => !by.get(f.key)?.notifiedAt),
    // 届いた時にもう 30 日を切っていたものは、1 度だけ知らせる
    again: open.filter((f) => {
      const r = by.get(f.key);
      return !!r?.notifiedAt && !r.remindedAt && near(f) && r.notifiedAt.slice(0, 10) < addDays(f.due!, -REVIEW_REMIND_DAYS);
    }),
  };
}
