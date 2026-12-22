/**
 * @file 会社の決まりづくりの処理（仕様書 第63章、ADR-0196）。勧める・聞く・組み立てる・直す・決める・知らせる・読む。
 *
 * - 下書きは管理者だけが扱い、秘書の答えの根拠・経費の照らし合わせ・人事の設定の案のどれにも使わない。決めたときにだけ社内規程に入れる（第11.11.2節）
 * - 会社の決まりにするのは、管理者が画面で押したときだけ。AI と秘書からは決められない
 * - 監査ログには、始めた・決めた・知らせた・直したことだけを残し、本文と答えは入れない（第63.13節）
 */

import { randomUUID } from 'node:crypto';
import {
  COMPANY_RULE_LABELS, type CompanyRuleDecidedView, type CompanyRuleDoc, type CompanyRuleDocKind, type CompanyRuleDraft, type CompanyRuleDraftView, type CompanyRuleKind,
  type CompanyRuleNoticeView, type CompanyRuleReading, type CompanyRulesOverview, type TenantOnboarding,
} from '@m2office/shared';
import type { LlmProvider } from '../llm/provider.js';
import type { Logger } from '../log/logger.js';
import type { KnowledgeItem, Repository } from '../repository/types.js';
import { answerText, cleanRuleAnswer, nextQuestion, questionsFor, type RuleFacts } from './questions.js';
import { bannedReason, cautionOf, composeRule, longDate, ruleEffects, type Composed } from './compose.js';
import { RULE_TITLES } from './parts.js';
import { readAnswers, readRevision } from './read.js';
import { hasWorkRules, nearTenNotice, otherRules, recommendRules, type RecommendFacts } from './recommend.js';
import type { CompanyRuleStore } from './store.js';

/** 操作する人。 */
export interface RuleActor {
  tenantId: string;
  userId: string;
}

/** 人事の台帳の従業員（知らせるのに要るところだけ）。 */
export interface RulePerson {
  id: string;
  name: string;
  email: string;
  userId: string | null;
  leftOn: string | null;
}

/** 足す文と知らせの文の上限。 */
export const COMPANY_RULE_LIMITS = { additions: 20, message: 2000, request: 4000, mail: 100 } as const;

/** 使えないときの理由。 */
export interface RuleError {
  error: string;
  status: 400 | 403 | 404 | 409 | 422;
}
const fail = (error: string, status: RuleError['status'] = 400): RuleError => ({ error, status });
const NOT_FOUND = fail('下書きが見つかりません', 404);
/** 処理が断ったか。 */
export const isRuleError = (v: object): v is RuleError => 'error' in v && 'status' in v;

/** 処理に要るもの。 */
export interface CompanyRuleDeps {
  store: CompanyRuleStore;
  repo: Pick<Repository, 'getTenantSettings' | 'saveTenantSettings' | 'listKnowledge' | 'saveRuleVersion' | 'getKnowledgeVersion' | 'listUsers' | 'findUserById' | 'listUserCompartments' | 'createNotification' | 'appendAudit'>;
  llmFor(tenantId: string): Promise<LlmProvider>;
  /** 人事の台帳の従業員。人事・給与を使っていなければ `null`。 */
  people?(tenantId: string): Promise<RulePerson[] | null>;
  /** 経費の精算を使っているか。 */
  expensesOn?(tenantId: string): Promise<boolean>;
  /** 決めた後に行うこと（人事・給与の設定と食い違う項目を探す。第30.8.2節）。待たない。 */
  onDecided?(tenantId: string, knowledgeId: string, version: number, body: string): void;
  /** アカウントの無い人へのメールの業務を始める（送るのは承認の後。第9.4.0節）。無ければメールでは知らせられない。 */
  mailer?(tenantId: string, userId: string, input: { noticeId: string; message: string }): Promise<string>;
  logger?: Logger;
  now?(): Date;
}

const jst = (d: Date): string => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
const isDay = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

/** 決めた順の新しいほうから。同じ時刻なら、社内規程の版が新しいほうを先にする。 */
const newestFirst = (a: CompanyRuleDraft, b: CompanyRuleDraft): number =>
  (b.decidedAt ?? '').localeCompare(a.decidedAt ?? '') || (b.knowledgeVersion ?? 0) - (a.knowledgeVersion ?? 0);

/** 会社の決まりづくりの処理。 */
export class CompanyRuleService {
  constructor(readonly deps: CompanyRuleDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** 管理者か（下書きを扱えるのは管理者だけ。第63.13節）。 */
  async isAdmin(who: RuleActor): Promise<boolean> {
    const u = await this.deps.repo.findUserById(who.tenantId, who.userId);
    return !!u && u.status === 'active' && u.roles.includes('admin');
  }

  private async audit(who: RuleActor, action: string, targetId: string, detail: Record<string, unknown>): Promise<void> {
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId: who.tenantId, actorType: 'user', actorId: who.userId, action, targetType: 'company_rule', targetId, detail, occurredAt: this.now().toISOString(),
    });
  }

  private async activeRules(tenantId: string): Promise<KnowledgeItem[]> {
    return (await this.deps.repo.listKnowledge(tenantId)).filter((k) => k.category === 'rule');
  }

  private async company(tenantId: string): Promise<string> {
    return (await this.deps.repo.getTenantSettings(tenantId)).company.legalName.trim();
  }

  private async facts(tenantId: string): Promise<RuleFacts> {
    return { workRules: hasWorkRules((await this.activeRules(tenantId)).map((k) => k.title)) };
  }

  private async compose(d: CompanyRuleDraft, decided?: { effectiveFrom: string; on: string }): Promise<Composed & { facts: RuleFacts }> {
    const facts = await this.facts(d.tenantId);
    return { ...composeRule({ kind: d.kind, answers: d.answers, additions: d.additions, terms: d.terms, facts, company: await this.company(d.tenantId), ...(decided ? { decided } : {}) }), facts };
  }

  // ───────────────────────── 一覧と勧め ─────────────────────────

  /** 社長のほかに働いている人の数。人事の台帳を先に見て、無ければ聞いた数。 */
  private async headcount(tenantId: string, onboarding: TenantOnboarding): Promise<number | null> {
    const today = jst(this.now());
    const people = await this.deps.people?.(tenantId).catch(() => null) ?? null;
    const n = people?.filter((p) => !p.leftOn || p.leftOn >= today).length ?? 0;
    return n > 0 ? n : onboarding.headcount ?? null;
  }

  private async recommendFacts(tenantId: string, decided: CompanyRuleKind[], titles: string[]): Promise<RecommendFacts> {
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    return {
      headcount: await this.headcount(tenantId, settings.onboarding), hr: settings.hr.enabled, titles, decided,
      expenses: await this.deps.expensesOn?.(tenantId).catch(() => false) ?? false,
    };
  }

  /** 会社の決まりの画面に出すもの（第63.12節）。 */
  async overview(who: RuleActor): Promise<CompanyRulesOverview> {
    const { store, repo } = this.deps;
    const [open, done, notices, reads, rules, settings, users, people] = await Promise.all([
      store.drafts(who.tenantId, ['asking', 'draft']), store.drafts(who.tenantId, ['decided']), store.notices(who.tenantId), store.reads(who.tenantId),
      this.activeRules(who.tenantId), repo.getTenantSettings(who.tenantId), repo.listUsers(who.tenantId), this.deps.people?.(who.tenantId).catch(() => null) ?? null,
    ]);
    const live = new Set(rules.map((k) => k.id));
    const seen = new Set<string>();
    const current = done.sort(newestFirst).filter((d) => d.knowledgeId && live.has(d.knowledgeId) && !seen.has(d.knowledgeId) && seen.add(d.knowledgeId));
    const facts = await this.recommendFacts(who.tenantId, current.map((d) => d.kind), rules.map((k) => k.title));
    const starting = new Set(open.map((d) => d.kind));
    const recommendations = recommendRules(facts).filter((r) => !r.kind || !starting.has(r.kind));
    const nameOf = new Map(users.map((u) => [u.id, u.displayName || u.email]));
    const staff = new Map((people ?? []).map((p) => [p.id, p.name]));
    const decided = current.map((d): CompanyRuleDecidedView => ({
      message: this.noticeText({ title: d.docs[0]?.title ?? COMPANY_RULE_LABELS[d.kind], effectiveFrom: d.effectiveFrom ?? '' }),
      draftId: d.id, kind: d.kind, label: COMPANY_RULE_LABELS[d.kind], title: d.docs[0]?.title ?? COMPANY_RULE_LABELS[d.kind], knowledgeId: d.knowledgeId!, version: d.knowledgeVersion ?? 1,
      effectiveFrom: d.effectiveFrom ?? '', decidedAt: d.decidedAt ?? '', docs: d.docs.map((x) => x.kind),
      notices: notices.filter((n) => n.knowledgeId === d.knowledgeId).map((n): CompanyRuleNoticeView => ({
        notifiedAt: n.notifiedAt, version: n.version,
        people: [
          ...n.userIds.map((id) => ({
            name: nameOf.get(id) ?? '（退会した人）', how: 'app' as const, openedAt: reads.find((r) => r.knowledgeId === n.knowledgeId && r.version === n.version && r.userId === id)?.openedAt ?? null,
          })),
          ...n.employeeIds.map((id) => ({ name: staff.get(id) ?? '（台帳に無い人）', how: 'mail' as const, openedAt: null })),
        ],
      })),
      effects: ruleEffects(d.kind, { expenses: facts.expenses }), mailable: this.deps.mailer ? this.mailTo(people ?? [], users).length : 0,
    }));
    return {
      headcount: facts.headcount, recommendations, others: otherRules(facts, recommendations).filter((o) => !starting.has(o.kind)),
      nearTen: settings.onboarding.rulesTenSeenAt ? null : nearTenNotice(facts),
      drafts: await Promise.all(open.map((d) => this.view(d))), decided, notNeeded: !!settings.onboarding.rulesNotNeededAt, registered: rules.length > 0,
    };
  }

  private async setOnboarding(who: RuleActor, patch: Partial<TenantOnboarding>): Promise<void> {
    const { onboarding } = await this.deps.repo.getTenantSettings(who.tenantId);
    await this.deps.repo.saveTenantSettings(who.tenantId, 'onboarding', { ...onboarding, ...patch }, who.userId);
  }

  /** 働いている人の数を覚える（人事の台帳が無い会社に 1 度だけ聞く。第63.4節）。 */
  async setHeadcount(who: RuleActor, n: unknown): Promise<{ ok: true } | RuleError> {
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 100_000) return fail('人数を数字で入れてください');
    await this.setOnboarding(who, { headcount: n });
    return { ok: true };
  }

  /** 「今は要らない」（チェックリストの項目 4 を済みにする。第63.12節）。`false` で戻す。 */
  async setNotNeeded(who: RuleActor, on: boolean): Promise<void> {
    await this.setOnboarding(who, { rulesNotNeededAt: on ? this.now().toISOString() : null });
  }

  /** 10 人に近づいた知らせを閉じる（1 度だけ出す）。 */
  async closeNearTen(who: RuleActor): Promise<void> {
    await this.setOnboarding(who, { rulesTenSeenAt: this.now().toISOString() });
  }

  // ───────────────────────── 聞く・組み立てる ─────────────────────────

  /** 画面に渡す形にする。 */
  private async view(d: CompanyRuleDraft): Promise<CompanyRuleDraftView> {
    const c = await this.compose(d);
    const qs = questionsFor(d.kind, d.answers, c.facts);
    const question = nextQuestion(d.kind, d.answers, c.facts);
    const before = d.knowledgeId && d.status !== 'decided' ? (await this.activeRules(d.tenantId)).find((k) => k.id === d.knowledgeId) ?? null : null;
    return {
      id: d.id, kind: d.kind, label: COMPANY_RULE_LABELS[d.kind], title: RULE_TITLES[d.kind].main!, status: d.status, question,
      step: question ? qs.findIndex((q) => q.id === question.id) + 1 : qs.length, total: qs.length,
      answered: qs.filter((q) => d.answers[q.id]).map((q) => ({ question: q, answer: d.answers[q.id]!, text: answerText(q, d.answers[q.id]!) })),
      promises: question ? [] : c.promises, later: c.later, additions: d.additions, docs: question ? [] : c.docs, problems: question ? [] : c.problems,
      currentBody: before?.body ?? null, knowledgeId: d.knowledgeId, knowledgeVersion: d.knowledgeVersion, effectiveFrom: d.effectiveFrom, updatedAt: d.updatedAt,
    };
  }

  /** 組み立て直して保存し、画面に渡す形で返す。 */
  private async store(d: CompanyRuleDraft): Promise<CompanyRuleDraftView> {
    const c = await this.compose(d);
    const asking = !!nextQuestion(d.kind, d.answers, c.facts);
    const next: CompanyRuleDraft = { ...d, status: asking ? 'asking' : 'draft', docs: asking ? [] : c.docs, parts: asking ? [] : c.parts, updatedAt: this.now().toISOString() };
    await this.deps.store.save(next);
    return this.view(next);
  }

  /** 作りかけの下書きを引く。決めた・やめたものは直せない。 */
  private async editable(who: RuleActor, id: string): Promise<CompanyRuleDraft | null> {
    const d = await this.deps.store.draft(who.tenantId, id);
    return d && (d.status === 'asking' || d.status === 'draft') ? d : null;
  }

  /**
   * 決まりづくりを始める。作りかけがあれば続きから、決めたものがあれば、その答えを元に直しを始める。
   */
  async start(who: RuleActor, kind: CompanyRuleKind): Promise<CompanyRuleDraftView> {
    const { store } = this.deps;
    const open = await store.open(who.tenantId, kind);
    if (open) return this.view(open);
    const live = new Set((await this.activeRules(who.tenantId)).map((k) => k.id));
    const before = (await store.drafts(who.tenantId, ['decided'])).filter((d) => d.kind === kind && d.knowledgeId && live.has(d.knowledgeId))
      .sort(newestFirst)[0];
    const at = this.now().toISOString();
    const d: CompanyRuleDraft = {
      id: `cr-${randomUUID()}`, tenantId: who.tenantId, kind, status: 'asking', answers: before?.answers ?? {}, additions: before?.additions ?? [], terms: before?.terms ?? {},
      docs: [], parts: [], knowledgeId: before?.knowledgeId ?? null, knowledgeVersion: null, effectiveFrom: null, createdBy: who.userId, createdAt: at, updatedAt: at, decidedBy: null, decidedAt: null,
    };
    if (!(await store.create(d))) return this.view((await store.open(who.tenantId, kind))!);
    await this.audit(who, before ? 'company_rule.revise' : 'company_rule.start', d.id, { kind });
    return this.store(d);
  }

  /** 作りかけの下書き 1 件。 */
  async get(who: RuleActor, id: string): Promise<CompanyRuleDraftView | null> {
    const d = await this.editable(who, id);
    return d ? this.view(d) : null;
  }

  /** 選んだ答えを入れる（AI を使わない）。 */
  async answer(who: RuleActor, id: string, questionId: string, raw: unknown): Promise<CompanyRuleDraftView | RuleError> {
    const d = await this.editable(who, id);
    if (!d) return NOT_FOUND;
    const q = questionsFor(d.kind, d.answers, await this.facts(who.tenantId)).find((x) => x.id === questionId);
    if (!q) return fail('この問いは聞いていません', 404);
    const r = cleanRuleAnswer(q, raw);
    if ('error' in r) return fail(r.error);
    return this.store({ ...d, answers: { ...d.answers, [q.id]: r.answer } });
  }

  /** もう一度聞く（前の答えを消す）。 */
  async askAgain(who: RuleActor, id: string, questionId: string): Promise<CompanyRuleDraftView | RuleError> {
    const d = await this.editable(who, id);
    if (!d) return NOT_FOUND;
    const { [questionId]: _gone, ...answers } = d.answers;
    return this.store({ ...d, answers });
  }

  /**
   * 自由に書いた答えを読み取る。いくつ分をまとめて書いてもよい。
   *
   * @returns 読み取れなかったときは 422（前の答えは変えない）
   */
  async answerText(who: RuleActor, id: string, text: string): Promise<CompanyRuleDraftView | RuleError> {
    const d = await this.editable(who, id);
    if (!d) return NOT_FOUND;
    const facts = await this.facts(who.tenantId);
    // これから聞く条件が変わることがあるので、いま聞ける問いのうち、答えの無いものだけを渡す
    const open = questionsFor(d.kind, d.answers, facts).filter((q) => !d.answers[q.id]);
    const said = text.trim().slice(0, COMPANY_RULE_LIMITS.request);
    if (!said) return fail('答えを入れてください');
    const got = await readAnswers(await this.deps.llmFor(who.tenantId), open, said).catch((err: unknown) => {
      this.deps.logger?.warn('company-rules: 答えを読み取れませんでした', { tenantId: who.tenantId, error: err instanceof Error ? err.message : String(err) });
      return {};
    });
    if (Object.keys(got).length === 0) return fail('答えを読み取れませんでした。選ぶか、名前や額を入れて書き直してください', 422);
    return this.store({ ...d, answers: { ...d.answers, ...got } });
  }

  /** 会話で直す（「宿泊は 1 万円までにして」）。 */
  async revise(who: RuleActor, id: string, text: string): Promise<{ draft: CompanyRuleDraftView; changed: string[] } | RuleError> {
    const d = await this.editable(who, id);
    if (!d) return NOT_FOUND;
    const facts = await this.facts(who.tenantId);
    if (nextQuestion(d.kind, d.answers, facts)) return fail('先に、残りの問いに答えてください', 409);
    const said = text.trim().slice(0, COMPANY_RULE_LIMITS.request);
    if (!said) return fail('直したいことを書いてください');
    const questions = questionsFor(d.kind, d.answers, facts);
    let r;
    try {
      r = await readRevision(await this.deps.llmFor(who.tenantId), { questions, answers: d.answers, additions: d.additions, body: d.docs[0]?.body ?? '' }, said);
    } catch (err) {
      this.deps.logger?.warn('company-rules: 直しを読み取れませんでした', { tenantId: who.tenantId, error: err instanceof Error ? err.message : String(err) });
      return fail('直しを読み取れませんでした。もう一度書いてください', 422);
    }
    for (const a of r.add) {
      const why = bannedReason(`${a.heading}。${a.text}`);
      if (why) return fail(`この文は入れられません。${why}`, 422);
    }
    if (d.additions.length - r.remove.length + r.add.length > COMPANY_RULE_LIMITS.additions) return fail(`足せる文は ${COMPANY_RULE_LIMITS.additions} 個までです`, 409);
    const changed = [
      ...questions.filter((q) => r.answers[q.id]).map((q) => `${q.topic}: ${answerText(q, r.answers[q.id]!)}`), ...r.add.map((a) => `足した: ${a.heading}`),
      ...d.additions.filter((a) => r.remove.includes(a.id)).map((a) => `消した: ${a.heading}`), ...Object.entries(r.terms).map(([from, to]) => `言い方: 「${from}」→「${to}」`),
    ];
    if (changed.length === 0) return fail(r.cannot || '直すところを読み取れませんでした。どこをどう直すかを書いてください', 422);
    const draft = await this.store({
      ...d, answers: { ...d.answers, ...r.answers }, terms: { ...d.terms, ...r.terms },
      additions: [...d.additions.filter((a) => !r.remove.includes(a.id)), ...r.add.map((a) => ({ id: `a-${randomUUID().slice(0, 8)}`, ...a, caution: cautionOf(`${a.heading} ${a.text}`) }))],
    });
    return { draft, changed };
  }

  /** 会社が足した文を消す。 */
  async removeAddition(who: RuleActor, id: string, additionId: string): Promise<CompanyRuleDraftView | RuleError> {
    const d = await this.editable(who, id);
    if (!d) return NOT_FOUND;
    return this.store({ ...d, additions: d.additions.filter((a) => a.id !== additionId) });
  }

  /** やめる（下書きを一覧から外す。答えは消さずに残す）。 */
  async drop(who: RuleActor, id: string): Promise<{ ok: true } | RuleError> {
    const d = await this.editable(who, id);
    if (!d) return NOT_FOUND;
    await this.deps.store.save({ ...d, status: 'dropped', updatedAt: this.now().toISOString() });
    await this.audit(who, 'company_rule.drop', d.id, { kind: d.kind });
    return { ok: true };
  }

  /**
   * 会社の決まりにする（第63.5節の 7）。社内規程として登録し、版を残す。
   *
   * @remarks 管理者が画面で押したときだけ呼ぶ。道具（秘書）からは呼ばない。空欄や、約束の一覧に出ていない義務があれば断る
   */
  async decide(who: RuleActor, id: string, effectiveFrom: string): Promise<{ knowledgeId: string; version: number; applied: boolean; effects: string[] } | RuleError> {
    const d = await this.editable(who, id);
    if (!d) return NOT_FOUND;
    if (!isDay(effectiveFrom)) return fail('使い始める日を入れてください');
    const at = this.now();
    const today = jst(at);
    const c = await this.compose(d, { effectiveFrom, on: today });
    if (c.problems.length) return fail(c.problems.join('。'), 409);
    const main = c.docs[0]!;
    const live = d.knowledgeId && (await this.activeRules(who.tenantId)).some((k) => k.id === d.knowledgeId) ? d.knowledgeId : null;
    const knowledgeId = live ?? `k-${randomUUID()}`;
    const saved = await this.deps.repo.saveRuleVersion({
      id: knowledgeId, tenantId: who.tenantId, kind: 'rule', title: main.title, body: main.body, source: main.title, compartment: null, updatedAt: at.toISOString(), effectiveFrom,
    }, who.userId, today);
    if (!saved) return fail('会社の決まりにできませんでした', 409);
    await this.deps.store.save({
      ...d, status: 'decided', docs: c.docs, parts: c.parts, knowledgeId, knowledgeVersion: saved.version, effectiveFrom, updatedAt: at.toISOString(), decidedBy: who.userId, decidedAt: at.toISOString(),
    });
    await this.audit(who, 'company_rule.decide', d.id, { kind: d.kind, knowledgeId, version: saved.version, effectiveFrom, parts: c.parts.length, additions: d.additions.length });
    this.deps.onDecided?.(who.tenantId, knowledgeId, saved.version, main.body);
    const expenses = await this.deps.expensesOn?.(who.tenantId).catch(() => false) ?? false;
    return { knowledgeId, version: saved.version, applied: saved.applied, effects: ruleEffects(d.kind, { expenses }) };
  }

  // ───────────────────────── 文書と知らせ ─────────────────────────

  /** 書き出す文書（管理者）。下書きのあいだは `draft` が真。 */
  async document(who: RuleActor, id: string, kind: CompanyRuleDocKind): Promise<{ doc: CompanyRuleDoc; draft: boolean; company: string } | null> {
    const d = await this.deps.store.draft(who.tenantId, id);
    const doc = d && d.status !== 'dropped' ? d.docs.find((x) => x.kind === kind) : undefined;
    return doc ? { doc, draft: d!.status !== 'decided', company: await this.company(who.tenantId) } : null;
  }

  /** メールで知らせる人（アカウントが無く、メールアドレスがあり、辞めていない従業員）。 */
  private mailTo(people: RulePerson[], users: { id: string; email: string; status: string }[]): RulePerson[] {
    const today = jst(this.now());
    const active = users.filter((u) => u.status === 'active');
    const emails = new Set(active.map((u) => u.email.toLowerCase()));
    const ids = new Set(active.map((u) => u.id));
    return people.filter((p) => p.email.trim() && (!p.leftOn || p.leftOn >= today) && !(p.userId && ids.has(p.userId)) && !emails.has(p.email.toLowerCase())).slice(0, COMPANY_RULE_LIMITS.mail);
  }

  /** 知らせの文の下書き（決まったプログラムで作る。管理者が直して送る）。 */
  noticeText(d: Pick<CompanyRuleDecidedView, 'title' | 'effectiveFrom'>): string {
    return `「${d.title}」を決めました。${longDate(d.effectiveFrom)}から使います。分からないことは、秘書に聞くか、社長に聞いてください。`;
  }

  /**
   * 従業員に知らせる（第63.8節）。社内の利用者には M2Office の知らせで届け、アカウントの無い人には、承認の後にメールで送る業務を始める。
   *
   * @returns 知らせた人の数と、メールの業務を始めたときの実行の ID
   */
  async notify(who: RuleActor, id: string, message: string, opts: { mail: boolean }): Promise<{ users: number; mailRunId: string | null } | RuleError> {
    const { store, repo } = this.deps;
    const d = await store.draft(who.tenantId, id);
    if (!d || d.status !== 'decided' || !d.knowledgeId) return fail('決めた決まりが見つかりません', 404);
    if (!(await this.activeRules(who.tenantId)).some((k) => k.id === d.knowledgeId)) return fail('廃止した決まりです', 409);
    const text = message.trim();
    if (!text) return fail('知らせる文を入れてください');
    if (text.length > COMPANY_RULE_LIMITS.message) return fail(`知らせる文は ${COMPANY_RULE_LIMITS.message.toLocaleString('ja-JP')} 字までにしてください`);
    const users = await repo.listUsers(who.tenantId);
    const to = users.filter((u) => u.status === 'active' && u.id !== who.userId);
    const mail = opts.mail && this.deps.mailer ? this.mailTo((await this.deps.people?.(who.tenantId)) ?? [], users) : [];
    if (to.length === 0 && mail.length === 0) return fail('知らせる相手がいません。貼り出すか、印刷して渡してください', 409);
    const at = this.now().toISOString();
    const notice = { id: `crn-${randomUUID()}`, tenantId: who.tenantId, knowledgeId: d.knowledgeId, version: d.knowledgeVersion ?? 1, notifiedBy: who.userId, notifiedAt: at, userIds: to.map((u) => u.id), employeeIds: [] };
    await store.addNotice(notice);
    for (const u of to) {
      await repo.createNotification({
        id: randomUUID(), tenantId: who.tenantId, userId: u.id, kind: 'notice', title: `会社の決まり「${d.docs[0]!.title}」のお知らせ`.slice(0, 200),
        body: `${text}\n\n[会社の決まりを開く](/rules/${d.knowledgeId})`, runId: null, readAt: null, createdAt: at,
      });
    }
    const mailRunId = mail.length ? await this.deps.mailer!(who.tenantId, who.userId, { noticeId: notice.id, message: text }) : null;
    await this.audit(who, 'company_rule.notify', d.id, { kind: d.kind, version: notice.version, users: to.length, mail: mail.length });
    return { users: to.length, mailRunId };
  }

  /**
   * アカウントの無い従業員へのメールの中身（業務「会社の決まりをメールで知らせる」）。宛先と本文は、ここで決めて AI に選ばせない。
   *
   * @returns 送れないときは理由
   */
  async mailPlan(who: RuleActor, noticeId: string, message: string): Promise<{ to: { id: string; name: string; email: string }[]; subject: string; body: string } | RuleError> {
    if (!(await this.isAdmin(who))) return fail('管理者だけが知らせられます', 403);
    const n = await this.deps.store.notice(who.tenantId, noticeId);
    const d = n && (await this.deps.store.drafts(who.tenantId, ['decided'])).find((x) => x.knowledgeId === n.knowledgeId && x.knowledgeVersion === n.version);
    if (!n || !d) return fail('知らせる決まりが見つかりません', 404);
    const already = new Set(n.employeeIds);
    const to = this.mailTo((await this.deps.people?.(who.tenantId)) ?? [], await this.deps.repo.listUsers(who.tenantId)).filter((p) => !already.has(p.id));
    if (to.length === 0) return fail('メールで知らせる相手がいません（アカウントの無い従業員の、メールアドレスがありません）', 409);
    const main = d.docs[0]!;
    const company = await this.company(who.tenantId);
    return {
      to: to.map((p) => ({ id: p.id, name: p.name, email: p.email })), subject: `会社の決まり「${main.title}」のお知らせ${company ? `（${company}）` : ''}`,
      body: `${message.trim()}\n\n――――――――――\n${main.title}\n\n${main.body.replace(/^## /gm, '')}`,
    };
  }

  /** メールで知らせた人を記録する。 */
  async mailed(who: RuleActor, noticeId: string, employeeIds: string[]): Promise<void> {
    await this.deps.store.addMailed(who.tenantId, noticeId, employeeIds);
  }

  // ───────────────────────── 従業員が読む ─────────────────────────

  /**
   * 決めた決まりを読む（会社の全員。区画の決まりがあれば、区画に入っている人だけ）。開いた日を残す。
   *
   * @remarks いま使っている版を返す。まだ使い始める日が来ていない決まりは、初めの版の中身を返す（前もって知らせるため）
   */
  async read(who: RuleActor, knowledgeId: string, opts: { record?: boolean } = {}): Promise<CompanyRuleReading | null> {
    const { repo, store } = this.deps;
    const item = (await this.activeRules(who.tenantId)).find((k) => k.id === knowledgeId);
    if (!item) return null;
    if (item.compartment && !(await repo.listUserCompartments(who.tenantId, who.userId)).includes(item.compartment)) return null;
    const drafts = (await store.drafts(who.tenantId, ['decided'])).filter((d) => d.knowledgeId === knowledgeId);
    // 知らせた版（使い始める日が先のものを含む）を見せる。画面で手で改定した版があれば、そちらが新しい
    const newest = drafts.sort((a, b) => (b.knowledgeVersion ?? 0) - (a.knowledgeVersion ?? 0))[0];
    const version = Math.max(item.version ?? 1, newest?.knowledgeVersion ?? 0);
    const v = await repo.getKnowledgeVersion(who.tenantId, knowledgeId, version);
    if (opts.record !== false) await store.markRead(who.tenantId, { knowledgeId, version, userId: who.userId, openedAt: this.now().toISOString() });
    const same = newest?.knowledgeVersion === version ? newest : undefined;
    return {
      knowledgeId, title: v?.title ?? item.title, version, effectiveFrom: v?.effectiveFrom ?? item.effectiveFrom ?? null, body: v?.body ?? item.body,
      poster: same?.docs.find((x) => x.kind === 'poster') ?? null,
    };
  }

  /**
   * 秘書に見せる様子。下書きの中身は返さない（まだ決まっていないものを、決まりとして話させないため。第63.5節）。
   */
  async status(who: RuleActor): Promise<{ admin: boolean; decided: { title: string; knowledgeId: string }[]; making: string[] }> {
    const admin = await this.isAdmin(who);
    const rules = await this.activeRules(who.tenantId);
    const mine = new Set(await this.deps.repo.listUserCompartments(who.tenantId, who.userId));
    return {
      admin, decided: rules.filter((k) => !k.compartment || mine.has(k.compartment)).map((k) => ({ title: k.title, knowledgeId: k.id })),
      making: admin ? (await this.deps.store.drafts(who.tenantId, ['asking', 'draft'])).map((d) => COMPANY_RULE_LABELS[d.kind]) : [],
    };
  }
}
