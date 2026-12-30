/**
 * @file 決めたことの記録と振り返りの処理（仕様書 第43.20.4節〜第43.20.6節）。
 *
 * - 記録するのは、本人が選んだか、秘書に話したことだけ。推し量って記録しない。
 * - 確かめることの作成と振り返りの文は AI、数字を読むこと・目安の判定・知らせる時は、このプログラムが行う。
 * - 推論の要る処理はワーカーで行い、画面と秘書を待たせない。続けて失敗したら、できた分だけで終える（何度も推論を呼ばない）。
 */

import {
  DECISION_CHOICE_LABELS, DECISION_FOLLOW_LIMITS, DECISION_NUMBERS, decisionDateText, decisionNumberText, decisionPeriodText, decisionNumberSpec,
  type DecisionCheck, type DecisionChoice, type DecisionFollow, type DecisionLookbackRow, type DecisionOutcome,
} from '@m2office/shared';
import type { LlmProvider } from '../llm/provider.js';
import type { Logger } from '../log/logger.js';
import { lookDate, makeChecks, validDay, type CheckDraft } from './checks.js';
import type { StoredFollow } from './follow-store.js';
import { writeLookback } from './lookback.js';
import { addDays, hasCrossed, isCrossed, jstDate, NUMBER_HIDDEN, shiftDate, shiftMonth, type DecisionNumbers, type NumberReader, type NumberReading, type NumberScope } from './numbers.js';
import type { DecisionStore, StoredDecision } from './store.js';

/** 本人が決めたことの入力。 */
export interface DecideInput { choice: DecisionChoice; note?: string; until?: string | null }

/** 処理に要るもの。 */
export interface DecisionFollowDeps {
  store: DecisionStore;
  llmFor(tenantId: string): Promise<LlmProvider>;
  /** 会社の数字。無ければ、確かめることはすべて人に聞く */
  numbers?: DecisionNumbers;
  notify(tenantId: string, s: StoredDecision, title: string, body: string): Promise<void>;
  /** 始めた人が、いまも会社にいて、意思決定支援を使えるか */
  active(tenantId: string, userId: string): Promise<boolean>;
  log: Logger;
}

/** 記録できないときの文。 */
export class FollowError extends Error {}

/** 続けて失敗したら諦める回数と、試し直すまでの時間（ミリ秒）。 */
const CHECK_TRIES = 3;
const CHECK_RETRY_MS = 5 * 60_000;
const LOOK_TRIES = 5;
const LOOK_RETRY_MS = 20 * 3_600_000;
/** 知らせを送らない時刻（日本時間の 8 時より前）。 */
const MORNING = 8;
/** 同じ時期のほかのこととして、並べる数。 */
const OTHERS_MAX = 12;
/** ほかの数字を「動いた」と数える、変わり方（%）。 */
const MOVED_PCT = 10;

const day = (iso: string): string => jstDate(new Date(iso));
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
/** 相談で使ってよい数字。 */
export const scopeOf = (s: Pick<StoredDecision, 'books' | 'sales'>): NumberScope => ({ books: s.books === 'used', sales: s.sales === 'used' });
const readerOf = (tenantId: string, s: Pick<StoredDecision, 'createdBy'>): NumberReader => ({ tenantId, userId: s.createdBy });

/** 画面に渡す形にする。 */
export function followView(f: StoredFollow | null, o: { viewers: string[]; canProject: boolean }): DecisionFollow {
  return {
    state: f?.state ?? 'none', outcomes: f?.outcomes ?? [], checks: f?.checks ?? [], lookbacks: f?.lookbacks ?? [], lookOn: f?.lookOn ?? null,
    delayed: f?.delayed ?? '', problem: f?.problem ?? '', projectId: f?.projectId ?? null, ...o,
  };
}

/** 決めたことの記録と振り返り。 */
export class DecisionFollowUp {
  constructor(private readonly deps: DecisionFollowDeps) {}

  private get store() { return this.deps.store.follow; }

  /**
   * 決めたことを記録する（第43.20.4節）。考えが変わったら、もう一度呼ぶ（前の記録も残る）。
   *
   * @throws {FollowError} 選び方が正しくない・いつまでかが無い
   */
  async decide(tenantId: string, s: StoredDecision, input: DecideInput, by: string, now: Date): Promise<DecisionOutcome> {
    if (!Object.hasOwn(DECISION_CHOICE_LABELS, input.choice)) throw new FollowError('進める・条件をつけて進める・見送る・先に延ばす のどれかを選んでください');
    const note = (input.note ?? '').trim();
    if (note.length > DECISION_FOLLOW_LIMITS.noteMax) throw new FollowError(`一言は ${DECISION_FOLLOW_LIMITS.noteMax.toLocaleString('ja-JP')} 字までにしてください`);
    const today = jstDate(now);
    const until = input.choice === 'later' ? this.ahead(input.until, today, 'いつまで先に延ばすかを、明日より後の日付で決めてください') : null;
    const o = await this.store.addOutcome(tenantId, s.id, { choice: input.choice, note, until, by, at: now.toISOString() });
    // 新しい判断なので、前の判断の確かめることは終える（値は決めたときから取り直す）
    await this.store.replaceChecks(tenantId, s.id, []);
    await this.store.set(tenantId, s.id, {
      state: input.choice === 'drop' ? 'dropped' : input.choice === 'later' ? 'later' : 'making',
      lookOn: input.choice === 'drop' ? shiftDate(today, DECISION_FOLLOW_LIMITS.dropMonths) : until,
      fix: '', problem: '', delayed: '', askedAt: null, watchedAt: null, triedAt: null, tries: 0,
    });
    return o;
  }

  private ahead(v: unknown, today: string, reason: string): string {
    const d = validDay(v);
    if (!d || d <= today || d > shiftDate(today, DECISION_FOLLOW_LIMITS.daysAheadMonths)) throw new FollowError(reason);
    return d;
  }

  /** 確かめることを、本人の言葉で直す（「客単価も見て」）。作り直しはワーカーが行う。 */
  async fix(tenantId: string, sessionId: string, text: string): Promise<void> {
    const t = text.trim().slice(0, DECISION_FOLLOW_LIMITS.noteMax);
    if (!t) throw new FollowError('直すことを書いてください');
    const f = await this.store.get(tenantId, sessionId);
    if (!f || (f.state !== 'watching' && f.state !== 'making')) throw new FollowError('確かめることがありません。「進める」か「条件をつけて進める」と記録すると作ります');
    await this.store.set(tenantId, sessionId, { state: 'making', fix: [f.fix, t].filter(Boolean).join('\n').slice(0, DECISION_FOLLOW_LIMITS.noteMax), problem: '', triedAt: null, tries: 0 });
  }

  /** 人に聞くことへの答えを残す。 */
  async answer(tenantId: string, sessionId: string, checkId: string, text: string): Promise<string> {
    const t = text.trim().slice(0, DECISION_FOLLOW_LIMITS.noteMax);
    const f = await this.store.get(tenantId, sessionId);
    const open = f?.checks.filter((c) => c.source === 'ask') ?? [];
    const c = checkId ? open.find((x) => x.id === checkId) : open.filter((x) => x.answer === null).length === 1 ? open.find((x) => x.answer === null) : undefined;
    if (!t) throw new FollowError('答えを書いてください');
    if (!f || !c) throw new FollowError(open.length ? `どれへの答えかを決めてください（${open.map((x) => x.what).join('・')}）` : '答えを待っている、確かめることがありません');
    if (f.state !== 'watching' && f.state !== 'making') throw new FollowError('この判断の振り返りは終わっています');
    await this.store.setCheck(tenantId, c.id, { answer: t });
    return c.what;
  }

  /** 振り返る日を変える（「半年後に振り返りたい」）。止めた振り返りは、ここからやり直せる。 */
  async setLookOn(tenantId: string, sessionId: string, on: unknown, now: Date): Promise<string> {
    const d = this.ahead(on, jstDate(now), '振り返る日は、明日より後の日付で決めてください');
    const f = await this.store.get(tenantId, sessionId);
    const choice = f?.outcomes[0]?.choice;
    if (!f || !choice) throw new FollowError('先に、どうするかを記録してください');
    if (choice === 'later') throw new FollowError('先に延ばしたものは、いつまでかを決めて、もう一度記録してください');
    if (f.state === 'making') throw new FollowError('確かめることを作っているところです。少し待ってから、もう一度お願いします');
    for (const c of f.checks) await this.store.setCheck(tenantId, c.id, { due: d });
    await this.store.set(tenantId, sessionId, { state: choice === 'drop' ? 'dropped' : 'watching', lookOn: d, triedAt: null, tries: 0 });
    return d;
  }

  /** もう振り返らない。 */
  async stop(tenantId: string, sessionId: string): Promise<void> {
    const f = await this.store.get(tenantId, sessionId);
    if (!f || f.state === 'none' || f.state === 'done') throw new FollowError('振り返りの予定はありません');
    await this.store.set(tenantId, sessionId, { state: 'stopped', lookOn: null, fix: '', problem: '' });
  }

  // ───────────────────────── ワーカーの処理 ─────────────────────────

  /**
   * 記録したばかりの判断の、確かめることを作る。
   *
   * @returns 作った相談の数
   */
  async make(tenantId: string, now: Date): Promise<number> {
    let n = 0;
    for (const st of await this.store.active(tenantId, ['making'])) {
      if (st.triedAt && now.getTime() - Date.parse(st.triedAt) < CHECK_RETRY_MS) continue;
      const s = await this.deps.store.get(tenantId, st.sessionId);
      const f = await this.store.get(tenantId, st.sessionId);
      const outcome = f?.outcomes[0];
      if (!s || !f || !outcome || !(await this.deps.active(tenantId, s.createdBy))) continue;
      // 途中で止まっても、すぐに同じ推論を繰り返さないように、先に印を付ける
      await this.store.set(tenantId, s.id, { triedAt: now.toISOString(), tries: st.tries + 1 });
      const today = jstDate(now);
      try {
        const scope = scopeOf(s);
        const who = readerOf(tenantId, s);
        const numbers = await this.deps.numbers?.available(who, scope) ?? [];
        const made = await makeChecks(await this.deps.llmFor(tenantId), { question: s.question || s.topic, report: s.report, outcome, fix: st.fix, current: st.fix ? f.checks : [], numbers, today });
        // 直しの言葉で時期に触れていなければ、前に決めた振り返る日のままにする
        const lookOn = st.fix && f.lookOn && !made.lookSaid ? f.lookOn : made.lookOn;
        const checks: DecisionCheck[] = [];
        for (const c of made.checks) checks.push(await this.withBaseline(who, scope, c, f.checks.find((x) => x.id === c.id), lookOn, now));
        // 作っている間に、本人が決め直した・もう一度直した・止めたときは、古いものを書かない
        const latest = await this.store.get(tenantId, s.id);
        if (latest?.state !== 'making' || latest.outcomes[0]?.id !== outcome.id || latest.fix !== st.fix) continue;
        await this.store.replaceChecks(tenantId, s.id, checks);
        await this.store.set(tenantId, s.id, { state: 'watching', lookOn, fix: '', problem: '', watchedAt: f.watchedAt ?? now.toISOString(), triedAt: null, tries: 0 });
        n++;
      } catch (err) {
        this.deps.log.warn('決めたことから、確かめることを作れませんでした', { tenantId, sessionId: s.id, tries: st.tries + 1, err: message(err) });
        if (st.tries + 1 >= CHECK_TRIES) {
          await this.store.set(tenantId, s.id, { state: 'watching', lookOn: f.lookOn ?? lookDate(null, false, today), fix: '', problem: `確かめることを作れませんでした（${message(err).slice(0, 200)}）`, triedAt: null, tries: 0 });
        }
      }
    }
    return n;
  }

  /** 決めたときの値を読み、目安を比べる数にする。前からあったものは、決めたときの値を変えない。 */
  private async withBaseline(who: NumberReader, scope: NumberScope, c: CheckDraft, old: DecisionCheck | undefined, due: string, now: Date): Promise<DecisionCheck> {
    const { stop: raw, ...rest } = c;
    const got: NumberReading = old?.baseline ?? (c.source === 'ask' || !this.deps.numbers ? { period: '', value: null, missing: '' } : await this.deps.numbers.readCheck(who, c, scope, now));
    // 「1 割減ったら」は、決めたときの値が分からなければ比べられない。もとの文だけを残す
    const change = raw?.basis === 'change' ? (got.value === null ? null : got.value * (1 + (raw.when === 'below' ? -raw.value : raw.value) / 100)) : raw?.value ?? null;
    const stop = raw && change !== null ? { when: raw.when, value: Math.round(change * 100) / 100, months: raw.months } : null;
    const values = old?.values ?? [];
    return { ...rest, stop, baseline: got, due, crossed: hasCrossed(values, stop, got.period), answer: old?.answer ?? null, values };
  }

  /**
   * 目安の見張りと、振り返りの時が来たものの処理（1 時間に 1 回呼ぶ。第43.20.6節）。
   *
   * @returns 目安を越えたと知らせた数・書いた振り返りの数・本人に聞いた数・先に延ばしたものを知らせた数
   */
  async patrol(tenantId: string, now: Date): Promise<{ crossed: number; lookbacks: number; asked: number; later: number }> {
    const out = { crossed: 0, lookbacks: 0, asked: 0, later: 0 };
    if (new Date(now.getTime() + 9 * 3_600_000).getUTCHours() < MORNING) return out;
    const today = jstDate(now);
    for (const st of await this.store.active(tenantId, ['watching', 'dropped', 'later'])) {
      try {
        if (!(await this.deps.active(tenantId, st.createdBy))) continue;
        const s = await this.deps.store.get(tenantId, st.sessionId);
        if (!s) continue;
        if (st.state === 'watching' && (!st.watchedAt || now.getTime() - Date.parse(st.watchedAt) >= DECISION_FOLLOW_LIMITS.watchDays * 86_400_000)) out.crossed += await this.watch(tenantId, s, now);
        if (!st.lookOn || st.lookOn > today) continue;
        if (st.state === 'later') {
          await this.store.set(tenantId, s.id, { state: 'done' });
          await this.deps.notify(tenantId, s, '先に延ばした判断の日が来ました', `${s.question || s.topic.slice(0, 80)}\nどうするかを、相談の画面で記録できます。`);
          out.later++;
          continue;
        }
        const f = (await this.store.get(tenantId, s.id))!;
        if (f.state === 'watching' && await this.waiting(tenantId, s, f, now, out)) continue;
        if (f.triedAt && now.getTime() - Date.parse(f.triedAt) < LOOK_RETRY_MS) continue;
        if (await this.look(tenantId, s, f, now)) out.lookbacks++;
      } catch (err) {
        this.deps.log.warn('決めたことの振り返りを進められませんでした', { tenantId, sessionId: st.sessionId, err: message(err) });
      }
    }
    return out;
  }

  /** 目安を見張る。越えたら、その日のうちに 1 度だけ知らせる。 */
  private async watch(tenantId: string, s: StoredDecision, now: Date): Promise<number> {
    const f = (await this.store.get(tenantId, s.id))!;
    const over: string[] = [];
    for (const c of f.checks) {
      if (c.source === 'ask') continue;
      const v = await this.keep(tenantId, s, c, now);
      if (v.value === null || v.period <= c.baseline.period) continue;
      const crossed = hasCrossed([v, ...c.values.filter((x) => x.period !== v.period)], c.stop, c.baseline.period);
      if (crossed === c.crossed) continue;
      await this.store.setCheck(tenantId, c.id, crossed ? { crossed, crossedAt: now.toISOString() } : { crossed });
      if (crossed) over.push(`${c.what}（${decisionPeriodText(v.period)}）`);
    }
    await this.store.set(tenantId, s.id, { watchedAt: now.toISOString() });
    // 知らせはメールや Chat にも届くため、会社の数字は書かない
    if (over.length) await this.deps.notify(tenantId, s, 'やめる目安を越えました', `${s.question || s.topic.slice(0, 80)}\n越えたもの: ${over.join('、')}\n数字は、相談の画面で見られます。`);
    return over.length ? 1 : 0;
  }

  /** いまの値を読んで残す。読めなかったときは、前に読めた同じ月の値を消さない。 */
  private async keep(tenantId: string, s: StoredDecision, c: DecisionCheck, now: Date): Promise<NumberReading> {
    const v = await this.deps.numbers?.readCheck(readerOf(tenantId, s), c, scopeOf(s), now) ?? { period: jstDate(now), value: null, missing: '取得できなかった' };
    if (v.value !== null || !c.values.some((x) => x.period === v.period && x.value !== null)) await this.store.addValue(tenantId, c.id, { ...v, crossed: isCrossed(v.value, c.stop), readAt: now.toISOString() });
    return v;
  }

  /** 人に聞くことの答えを待つか。1 度だけ聞き、答えが無くても催促しない。 */
  private async waiting(tenantId: string, s: StoredDecision, f: StoredFollow, now: Date, out: { asked: number }): Promise<boolean> {
    const open = f.checks.filter((c) => c.source === 'ask' && c.answer === null);
    if (!open.length) return false;
    if (f.askedAt) return now.getTime() - Date.parse(f.askedAt) < DECISION_FOLLOW_LIMITS.answerDays * 86_400_000;
    await this.store.set(tenantId, s.id, { askedAt: now.toISOString() });
    await this.deps.notify(tenantId, s, '前に決めたことの、その後を教えてください', `${s.question || s.topic.slice(0, 80)}\n${open.map((c) => c.question).join('\n')}\n相談の画面か、秘書に答えられます。`);
    out.asked++;
    return true;
  }

  /** 振り返りを書くか、1 度だけ延ばす。 */
  private async look(tenantId: string, s: StoredDecision, f: StoredFollow, now: Date): Promise<boolean> {
    const today = jstDate(now);
    const outcome = f.outcomes[0];
    if (!outcome) return false;
    const premise = f.state === 'dropped';
    const tries = f.tries + 1;
    await this.store.set(tenantId, s.id, { triedAt: now.toISOString(), tries });
    const delay = async (reason: string, months: number): Promise<false> => {
      const lookOn = shiftDate(today, months);
      for (const c of f.checks) await this.store.setCheck(tenantId, c.id, { due: lookOn });
      await this.store.set(tenantId, s.id, { delayed: reason, lookOn, triedAt: null, tries: 0 });
      return false;
    };
    let table: DecisionLookbackRow[] = [];
    let text: Awaited<ReturnType<typeof writeLookback>> | null = null;
    let problem = '';
    try {
      const llm = await this.deps.llmFor(tenantId);
      if (premise) table = await this.premiseTable(tenantId, s, outcome, llm, now);
      else {
        for (const c of f.checks) table.push(await this.row(tenantId, s, c, now));
        const read = f.checks.filter((c) => c.source !== 'ask');
        const fresh = table.some((r) => r.now !== null && r.nowOn > r.beforeOn);
        if (read.length === f.checks.length && read.length > 0 && !fresh && !f.delayed && !table.every((r) => r.text === NUMBER_HIDDEN)) return await delay('決めた後の数字が、まだ出そろっていません', 1);
      }
      text = await writeLookback(llm, { kind: premise ? 'premise' : 'result', question: s.question || s.topic, report: s.report, outcome, table, others: await this.others(tenantId, s, outcome, f.checks, now), today, last: !!f.delayed });
      if (!text.enough) return await delay(text.reason, text.delayMonths);
    } catch (err) {
      this.deps.log.warn('決めたことの振り返りを書けませんでした', { tenantId, sessionId: s.id, tries, err: message(err) });
      if (tries < LOOK_TRIES) return false;
      problem = `振り返りの文を書けませんでした（${message(err).slice(0, 200)}）`;
    }
    // 書いている間に、本人が決め直した・止めたときは、古い判断の振り返りを残さない
    const latest = await this.store.get(tenantId, s.id);
    if (latest?.state !== f.state || latest.outcomes[0]?.id !== outcome.id || (await this.deps.store.get(tenantId, s.id))?.trashedAt) return false;
    const changed = text?.changed ?? !premise;
    await this.store.addLookback(tenantId, s.id, { on: today, kind: premise ? 'premise' : 'result', gist: text?.gist ?? '', table, sections: text?.sections ?? [], changed }, now);
    await this.store.set(tenantId, s.id, { state: 'done', problem, triedAt: null, tries: 0 });
    if (changed) await this.deps.notify(tenantId, s, premise ? '見送った理由の前提が変わりました' : '決めたことの振り返りが届きました', `${s.question || s.topic.slice(0, 80)}\n相談の画面で読めます。`);
    return true;
  }

  /** 表の 1 行。 */
  private async row(tenantId: string, s: StoredDecision, c: DecisionCheck, now: Date): Promise<DecisionLookbackRow> {
    const base = { what: c.paramName ? `${c.what}（${c.paramName}）` : c.what, unit: c.unit, before: c.baseline.value, beforeOn: c.baseline.period, stop: c.stop, stopText: c.stopText };
    if (c.source === 'ask') return { ...base, now: null, nowOn: '', crossed: false, text: c.answer ?? '分からなかった' };
    const v = await this.keep(tenantId, s, c, now);
    return { ...base, now: v.value, nowOn: v.period, crossed: v.value !== null && hasCrossed([v, ...c.values.filter((x) => x.period !== v.period)], c.stop, c.baseline.period), text: v.value === null ? v.missing : c.baseline.value === null ? `決めたときの値: ${c.baseline.missing || '取得できなかった'}` : '' };
  }

  /** 見送ったものの前提に関わる数字を、見送ったときといまで比べる。 */
  private async premiseTable(tenantId: string, s: StoredDecision, outcome: DecisionOutcome, llm: LlmProvider, now: Date): Promise<DecisionLookbackRow[]> {
    const numbers = this.deps.numbers;
    const scope = scopeOf(s);
    const who = readerOf(tenantId, s);
    const available = await numbers?.available(who, scope) ?? [];
    if (!numbers || !available.length) return [];
    const { checks } = await makeChecks(llm, { question: s.question || s.topic, report: s.report, outcome, fix: '', current: [], numbers: available, today: jstDate(now) });
    const rows: DecisionLookbackRow[] = [];
    const then = shiftMonth(day(outcome.at).slice(0, 7), -1);
    for (const c of checks) {
      if (c.source === 'ask') continue;
      const monthly = DECISION_NUMBERS[c.source].monthly;
      const before = monthly ? await numbers.read(who, c.source, c.param, scope, now, then) : { period: '', value: null, missing: 'そのときの値は控えていません' };
      const v = await numbers.readCheck(who, c, scope, now);
      rows.push({ what: c.paramName ? `${c.what}（${c.paramName}）` : c.what, unit: c.unit, before: before.value, beforeOn: before.period, stop: null, stopText: '', now: v.value, nowOn: v.period, crossed: false, text: v.value === null ? v.missing : before.missing });
    }
    return rows;
  }

  /** 同じ時期に起きたほかのこと。本人のほかの判断と、大きく動いたほかの数字だけを集める。この相談を見る人のだれかが見られない判断は、入れない。 */
  private async others(tenantId: string, s: StoredDecision, outcome: DecisionOutcome, checks: DecisionCheck[], now: Date): Promise<string[]> {
    const out: string[] = [];
    const scope = scopeOf(s);
    for (const x of (await this.deps.store.list(tenantId, s.createdBy, { limit: 100 })).filter((d) => d.mine && d.id !== s.id && d.choice)) {
      const [f, p] = await Promise.all([this.store.get(tenantId, x.id), this.deps.store.get(tenantId, x.id)]);
      const o = f?.outcomes[0];
      // 帳簿・営業の数字を使ったほかの相談は、題にも数字が入りうるので、同じ数字を使う相談にだけ出す
      if (!o || !p || o.at < outcome.at || (p.books !== 'off' && !scope.books) || (p.sales !== 'off' && !scope.sales) || s.sharedWith.some((x) => !p.sharedWith.includes(x))) continue;
      out.push(`${decisionDateText(day(o.at))}に「${x.title}」を「${DECISION_CHOICE_LABELS[o.choice]}」と決めた`);
      if (out.length >= OTHERS_MAX / 2) break;
    }
    const numbers = this.deps.numbers;
    const who = readerOf(tenantId, s);
    const then = shiftMonth(day(outcome.at).slice(0, 7), -1);
    for (const { key, options } of await numbers?.available(who, scope) ?? []) {
      const spec = decisionNumberSpec(key);
      if (!spec.monthly || (options && key !== 'inquiries.count') || checks.some((c) => c.source === key) || out.length >= OTHERS_MAX) continue;
      const [a, b] = [await numbers!.read(who, key, '', scope, now, then), await numbers!.read(who, key, '', scope, now)];
      if (a.value === null || b.value === null || b.period <= a.period) continue;
      if (Math.abs(b.value - a.value) < (Math.abs(a.value) * MOVED_PCT) / 100 || a.value === b.value) continue;
      out.push(`${spec.label}: ${decisionNumberText(a.value, spec.unit)}（${decisionPeriodText(a.period)}）→ ${decisionNumberText(b.value, spec.unit)}（${decisionPeriodText(b.period)}）`);
    }
    return out;
  }

  /** 決めていない相談を、ブリーフに載せる境目。 */
  static undecidedBefore(now: Date): Date { return new Date(Date.parse(`${addDays(jstDate(now), -DECISION_FOLLOW_LIMITS.undecidedDays)}T00:00:00Z`) + 15 * 3_600_000); }
}
