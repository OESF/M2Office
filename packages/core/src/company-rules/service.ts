/**
 * @file 会社の決まりづくりの処理（仕様書 第63章、ADR-0196）。勧める・聞く・組み立てる・直す・決める・知らせる・読む・届け出たことを残す・見直すことを見つける。
 *
 * - 下書きは管理者だけが扱い、秘書の答えの根拠・経費の照らし合わせ・人事の設定の案のどれにも使わない。決めたときにだけ社内規程に入れる（第11.11.2節）
 * - 会社の決まりにするのは、管理者が画面で押したときだけ。AI と秘書からは決められない
 * - 監査ログには、始めた・決めた・知らせた・直したことだけを残し、本文と答えは入れない（第63.13節）
 */

import { randomUUID } from 'node:crypto';
import {
  COMPANY_RULE_LABELS, HR_COMPARTMENT, isBuiltinRuleKind, type AnyCompanyRuleKind, type CompanyRuleAnswer, type CompanyRuleDecidedView, type CompanyRuleDoc, type CompanyRuleDocKind, type CompanyRuleDraft, type CompanyRuleDraftView, type CompanyRuleKind, type CompanyRuleQuestion,
  type CompanyRuleNoticeView, type CompanyRuleReading, type CompanyRuleReviewRecord, type CompanyRulesOverview, type HrDeadline, type RuleTermsCheck, type TenantOnboarding, type WorkRulesForm,
} from '@m2office/shared';
import { expenseDrifts, type ExpenseDrift } from '../expenses/rules.js';
import type { ExpenseStore } from '../expenses/store.js';
import type { ExtensionHub } from '../extensions/hub.js';
import type { LlmProvider } from '../llm/provider.js';
import type { Logger } from '../log/logger.js';
import type { AttendanceStore } from '../hr/attendance-store.js';
import { parseProposal } from '../hr/rules-proposal.js';
import type { HrStore } from '../hr/store.js';
import type { KnowledgeItem, Repository } from '../repository/types.js';
import { picked, type RuleAnswers, type RuleFacts, type RuleHrFacts } from './answers.js';
import { answerText, cleanRuleAnswer, nextQuestion, questionsFor } from './questions.js';
import { bannedReason, cautionOf, composeRule, longDate, ruleEffects, type Composed } from './compose.js';
import { informationNotes } from './information/notes.js';
import { RULE_CHANGES } from './changes.js';
import type { ExtensionRule } from './extension.js';
import { partsOf, titlesOf } from './parts.js';
import { readAnswers, readRevision } from './read.js';
import { hasRule, hasWorkRules, nearTenNotice, otherRules, recommendRules, type RecommendFacts } from './recommend.js';
import { addDays, changedSince, comparedHrDiffs, findReviews, hrDiffMark, reviewMark, REVIEW_MAX, reviewsToTell, type FoundReview, type ReviewRule, type RuleHrDiff } from './reviews.js';
import type { CompanyRuleStore } from './store.js';
import { worsened } from './worsened.js';
import { hrPresets, hrProposalRaw } from './work-rules/hr.js';
import { legalProblems } from './work-rules/legal.js';
import { FORM_LINKS, needsFiling, workRulesNotes } from './work-rules/papers.js';
import { childcareWays } from './work-rules/questions.js';
import { comparesTerms, termsBelow, TERMS_NOT_COMPARED, type RuleTermsPerson } from './work-rules/terms.js';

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
  repo: Pick<Repository, 'getTenantSettings' | 'saveTenantSettings' | 'listKnowledge' | 'saveRuleVersion' | 'getKnowledgeVersion' | 'listUsers' | 'findUserById' | 'listUserCompartments' | 'createNotification' | 'appendAudit' | 'listTenantIds'>;
  llmFor(tenantId: string): Promise<LlmProvider>;
  /** 人事の台帳の従業員。人事・給与を使っていなければ `null`。 */
  people?(tenantId: string): Promise<RulePerson[] | null>;
  /** 経費の精算を使っているか。 */
  expensesOn?(tenantId: string): Promise<boolean>;
  /** 人事・給与の設定と、台帳の人の雇い方。使っていなければ `null`（就業規則だけで使う。第63.18.2節）。 */
  hr?(tenantId: string): Promise<RuleHrFacts | null>;
  /**
   * 決めた後に行うこと（人事・給与の設定と食い違う項目を探す。第30.8.2節）。待たない。
   * `raw` があれば（就業規則）、答えから作った案をそのまま使い、文書を AI に読ませ直さない（第63.18.9節）。
   */
  onDecided?(tenantId: string, knowledgeId: string, version: number, body: string, raw?: string): void;
  /** 就業規則の答えから作った案（`raw`）と、いまの人事・給与の設定の違い（第63.19.2節）。無ければ比べない。 */
  hrDiffs?(tenantId: string, raw: string): Promise<RuleHrDiff[]>;
  /** 締めた勤怠のうち、法定の時間を超える記録がある期間の最後の日（`since` より後の、いちばん新しいもの。第63.19.2節）。 */
  overtimeUntil?(tenantId: string, since: string): Promise<string | null>;
  /** 1 人ずつの、いまの労働条件（第63.19.3節）。人事・給与を使っていなければ `null`。結果は人事・給与の区画の人にだけ見せる。 */
  terms?(tenantId: string): Promise<RuleTermsPerson[] | null>;
  /** 同じ決まりに合わない経費が続いている決まり（第63.19.3節）。だれの経費かは受け取らない。 */
  expenseDrifts?(tenantId: string): Promise<ExpenseDrift[]>;
  /** 入れているクルーが足した決まり（第63.19.6節）。 */
  extensionRules?(tenantId: string): Promise<ExtensionRule[]>;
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

/** 決まりの題名。決めたときの文書の題名を使う（クルーを外した後も、同じ名前で出すため）。 */
const titleOf = (d: Pick<CompanyRuleDraft, 'kind' | 'docs'>): string => d.docs[0]?.title ?? (isBuiltinRuleKind(d.kind) ? COMPANY_RULE_LABELS[d.kind] : '会社の決まり');

/** 決めた決まりの本文の後ろに添える「漏れたときの手順」の見出し。秘書が、無くしたときの動き方を答えられるようにするため（第63.19.5節）。 */
const APPENDIX = '## 別紙: ';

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

  /** いま使っている、この画面で決めた決まり（社内規程ごとに、いちばん新しいもの）。 */
  private async current(tenantId: string, rules: KnowledgeItem[]): Promise<CompanyRuleDraft[]> {
    const live = new Set(rules.map((k) => k.id));
    const seen = new Set<string>();
    return (await this.deps.store.drafts(tenantId, ['decided'])).sort(newestFirst).filter((d) => d.knowledgeId && live.has(d.knowledgeId) && !seen.has(d.knowledgeId) && seen.add(d.knowledgeId));
  }

  /** 入れているクルーが足した決まり。読めなければ、無いものとして続ける（本体の決まりづくりを止めないため）。 */
  private async extensionRules(tenantId: string): Promise<ExtensionRule[]> {
    return await this.deps.extensionRules?.(tenantId).catch(() => null) ?? [];
  }

  /** いま作れる決まりか。クルーが足した決まりは、そのクルーを入れているあいだだけ作れて、直せる。 */
  private async makeable(tenantId: string, kind: AnyCompanyRuleKind): Promise<boolean> {
    return isBuiltinRuleKind(kind) || (await this.extensionRules(tenantId)).some((x) => x.kind === kind);
  }

  /** 聞かなくても分かっていること。`form` は、いま作っている就業規則の形。 */
  private async facts(tenantId: string, d?: Pick<CompanyRuleDraft, 'kind' | 'extra'>): Promise<RuleFacts> {
    const rules = await this.activeRules(tenantId);
    const titles = rules.map((k) => k.title);
    const made = (await this.current(tenantId, rules)).find((x) => x.kind === 'work-rules');
    const base: RuleFacts = { workRules: hasWorkRules(titles), discipline: made ? made.extra.form !== 'short' && picked(made.answers, 'discipline', 'yes') : null };
    if (d && !isBuiltinRuleKind(d.kind)) {
      const custom = (await this.extensionRules(tenantId)).find((x) => x.kind === d.kind);
      return { ...base, ...(custom ? { custom } : {}) };
    }
    if (d?.kind === 'information') {
      const { company, aiPolicy } = await this.deps.repo.getTenantSettings(tenantId);
      return { ...base, aiMode: aiPolicy.mode, profile: { address: company.address.trim(), phone: company.phone.trim(), corporation: company.businessForm !== 'sole' } };
    }
    if (d?.kind !== 'work-rules') return base;
    const headcount = await this.headcount(tenantId, (await this.deps.repo.getTenantSettings(tenantId)).onboarding);
    return {
      ...base, headcount, form: (headcount ?? 0) >= 10 ? 'normal' : d.extra.form ?? 'short', harassmentPolicy: hasRule('harassment', { titles, decided: [] }),
      hr: await this.deps.hr?.(tenantId).catch(() => null) ?? null,
    };
  }

  private async compose(d: CompanyRuleDraft, decided?: { effectiveFrom: string; on: string }): Promise<Composed & { facts: RuleFacts }> {
    const facts = await this.facts(d.tenantId, d);
    const company = await this.company(d.tenantId);
    return { ...composeRule({ kind: d.kind, answers: d.answers, additions: d.additions, terms: d.terms, facts, company, revising: !!d.knowledgeId, ...(decided ? { decided } : {}) }), facts };
  }

  // ───────────────────────── 一覧と勧め ─────────────────────────

  /** 社長のほかに働いている人の数。人事の台帳を先に見て、無ければ聞いた数。 */
  private async headcount(tenantId: string, onboarding: TenantOnboarding): Promise<number | null> {
    const today = jst(this.now());
    const people = await this.deps.people?.(tenantId).catch(() => null) ?? null;
    const n = people?.filter((p) => !p.leftOn || p.leftOn >= today).length ?? 0;
    return n > 0 ? n : onboarding.headcount ?? null;
  }

  private async recommendFacts(tenantId: string, current: CompanyRuleDraft[], titles: string[]): Promise<RecommendFacts> {
    const work = current.find((d) => d.kind === 'work-rules');
    const policy = current.find((d) => d.kind === 'harassment');
    const settings = await this.deps.repo.getTenantSettings(tenantId);
    return {
      headcount: await this.headcount(tenantId, settings.onboarding), hr: settings.hr.enabled, titles, decided: current.map((d) => d.kind),
      overtime: settings.onboarding.overtime ?? (work ? picked(work.answers, 'overtime', 'yes') || null : null), agreement36Done: !!settings.onboarding.agreement36At,
      shortForm: work?.extra.form === 'short',
      harassmentUnlinked: !!work && work.extra.form !== 'short' && picked(work.answers, 'discipline', 'yes') && !!policy?.parts.some((p) => p.id === 'har-discipline'),
      expenses: await this.deps.expensesOn?.(tenantId).catch(() => false) ?? false, extensions: await this.extensionRules(tenantId),
    };
  }

  /** 会社の決まりの画面に出すもの（第63.12節）。 */
  async overview(who: RuleActor): Promise<CompanyRulesOverview> {
    const { store, repo } = this.deps;
    const [all, notices, reads, rules, settings, users, people, records] = await Promise.all([
      store.drafts(who.tenantId, ['asking', 'draft']), store.notices(who.tenantId), store.reads(who.tenantId),
      this.activeRules(who.tenantId), repo.getTenantSettings(who.tenantId), repo.listUsers(who.tenantId), this.deps.people?.(who.tenantId).catch(() => null) ?? null,
      store.reviews(who.tenantId),
    ]);
    const current = await this.current(who.tenantId, rules);
    const facts = await this.recommendFacts(who.tenantId, current, rules.map((k) => k.title));
    const has = (kind: AnyCompanyRuleKind) => isBuiltinRuleKind(kind) || !!facts.extensions?.some((x) => x.kind === kind);
    // クルーを外しているあいだは、その下書きを出さない（入れ直せば、続きから答えられる）
    const open = all.filter((d) => has(d.kind));
    const starting = new Set(open.map((d) => d.kind));
    const recommendations = recommendRules(facts).filter((r) => !r.kind || !starting.has(r.kind));
    const nameOf = new Map(users.map((u) => [u.id, u.displayName || u.email]));
    const staff = new Map((people ?? []).map((p) => [p.id, p.name]));
    const decided = current.map((d): CompanyRuleDecidedView => ({
      message: this.noticeText({ title: titleOf(d), effectiveFrom: d.effectiveFrom ?? '', change: d.extra.worse?.length ? d.extra.change : undefined }),
      draftId: d.id, kind: d.kind, revisable: has(d.kind), label: isBuiltinRuleKind(d.kind) ? COMPANY_RULE_LABELS[d.kind] : titleOf(d), title: titleOf(d), knowledgeId: d.knowledgeId!, version: d.knowledgeVersion ?? 1,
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
      effects: ruleEffects(d.kind, { expenses: facts.expenses, hr: facts.hr }), mailable: this.deps.mailer ? this.mailTo(people ?? [], users).length : 0,
      filing: d.extra.filingNeeded ? { filedOn: d.extra.filedOn ?? null } : null,
      links: d.kind !== 'work-rules' ? [] : [...(d.extra.filingNeeded ? [FORM_LINKS.filingForms, FORM_LINKS.eGov] : []), ...(facts.hr ? [] : [FORM_LINKS.termsNotice])],
      related: d.extra.childcareId ? rules.filter((k) => k.id === d.extra.childcareId).map((k) => ({ title: k.title, knowledgeId: k.id })) : [],
    }));
    return {
      reviews: (await this.foundReviews(who.tenantId)).filter((r) => !r.notifyOnly).slice(0, REVIEW_MAX).map(({ notifyOnly: _n, ...r }) => r),
      headcount: facts.headcount, overtime: settings.onboarding.overtime ?? null, recommendations, others: otherRules(facts, recommendations).filter((o) => !starting.has(o.kind)),
      nearTen: settings.onboarding.rulesTenSeenAt ? null : nearTenNotice(facts),
      drafts: await Promise.all(open.map((d) => this.view(d))), decided, notNeeded: !!settings.onboarding.rulesNotNeededAt, termsTold: records.some((r) => r.kind === 'terms' && r.status === 'open' && !!r.notifiedAt), registered: rules.length > 0,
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

  /** 残業や、休みの日の仕事があるかを覚える（人数と一緒に 1 度だけ聞く。第63.18.9節）。 */
  async setOvertime(who: RuleActor, on: boolean): Promise<void> {
    await this.setOnboarding(who, { overtime: on });
  }

  /** 36 協定の案内を閉じる（届け出ている）。 */
  async closeAgreement36(who: RuleActor): Promise<void> {
    await this.setOnboarding(who, { agreement36At: this.now().toISOString() });
  }

  /** 「今は要らない」（チェックリストの項目 4 を済みにする。第63.12節）。`false` で戻す。 */
  async setNotNeeded(who: RuleActor, on: boolean): Promise<void> {
    await this.setOnboarding(who, { rulesNotNeededAt: on ? this.now().toISOString() : null });
  }

  /** 10 人に近づいた知らせを閉じる（1 度だけ出す）。 */
  async closeNearTen(who: RuleActor): Promise<void> {
    await this.setOnboarding(who, { rulesTenSeenAt: this.now().toISOString() });
  }

  // ───────────────────────── 見直す ─────────────────────────

  /** 見直すとよいことを、いまの決まりと設定から見つける（第63.19.1節〜第63.19.3節）。記録とは突き合わせない。労働条件の食い違いは含めない（人事・給与の区画の人だけに見せるため）。 */
  private async findAll(tenantId: string, records: CompanyRuleReviewRecord[]): Promise<FoundReview[]> {
    const { repo } = this.deps;
    const [rules, settings, users, people] = await Promise.all([
      this.activeRules(tenantId), repo.getTenantSettings(tenantId), repo.listUsers(tenantId), this.deps.people?.(tenantId).catch(() => null) ?? null,
    ]);
    const today = jst(this.now());
    const extensions = await this.extensionRules(tenantId);
    // クルーを外した決まりは、直せないので見直しも出さない（社内規程としては残る）
    const drafts = (await this.current(tenantId, rules)).filter((d) => isBuiltinRuleKind(d.kind) || extensions.some((x) => x.kind === d.kind));
    const made = await Promise.all(drafts.map(async (d): Promise<ReviewRule> => {
      const c = await this.compose(d);
      return {
        kind: d.kind, title: titleOf(d), knowledgeId: d.knowledgeId!, version: d.knowledgeVersion ?? 1, answers: d.answers, facts: c.facts, parts: d.parts,
        decidedOn: d.decidedAt ? jst(new Date(d.decidedAt)) : today, promises: c.promises.filter((p) => !p.law).map((p) => p.text), added: d.additions.length > 0, short: d.extra.form === 'short',
        company: d.extra.company ?? null, aiMode: d.extra.aiMode ?? null, hrKnown: d.extra.hrKnown ?? [],
      };
    }));
    const work = made.find((r) => r.kind === 'work-rules');
    const company = settings.company.legalName.trim();
    const roster = (people ?? []).filter((p) => !p.leftOn || p.leftOn >= today).length;
    const yearly = records.filter((r) => r.kind === 'yearly' && r.status === 'kept' && r.closedAt).map((r) => jst(new Date(r.closedAt!))).sort().pop() ?? null;
    return findReviews({
      today, rules: made, roster: roster || null, workRules: hasWorkRules(rules.map((k) => k.title)), people: people ?? [], users: users.map((u) => ({ name: u.displayName, active: u.status === 'active' })),
      overtimeUntil: work && picked(work.answers, 'overtime', 'no') ? await this.deps.overtimeUntil?.(tenantId, addDays(today, -92)).catch(() => null) ?? null : null,
      hrDiffs: work && settings.hr.enabled ? await this.deps.hrDiffs?.(tenantId, hrProposalRaw({ a: work.answers, facts: work.facts, company })).catch(() => []) ?? [] : [],
      expenseDrifts: settings.expenses.enabled ? await this.deps.expenseDrifts?.(tenantId).catch(() => []) ?? [] : [],
      company, aiMode: settings.aiPolicy.mode, yearlyOn: yearly,
    });
  }

  /** 見直すとよいことのうち、「このままにする」を選んでいないもの（大事な順）。 */
  async foundReviews(tenantId: string): Promise<FoundReview[]> {
    const records = await this.deps.store.reviews(tenantId);
    const kept = new Set(records.filter((r) => r.status === 'kept').map((r) => r.key));
    return (await this.findAll(tenantId, records)).filter((f) => !kept.has(f.key));
  }

  /**
   * 「このままにする」と、1 年の見直しの「変わっていない」。元になった値が変わるまで、二度と出さない。
   *
   * @remarks 法律が変わったものと、文の間違いは、このままにできない（第63.19.4節）
   */
  async keepReview(who: RuleActor, key: string): Promise<{ ok: true } | RuleError> {
    const records = await this.deps.store.reviews(who.tenantId);
    const f = (await this.findAll(who.tenantId, records)).find((x) => x.key === key);
    if (!f) return fail('もう当てはまらなくなっています。画面を開き直してください', 404);
    if (!f.keepable) return fail('法律に合わせる見直しは、このままにできません', 409);
    const at = this.now().toISOString();
    const old = records.find((r) => r.key === key);
    await this.deps.store.saveReview({ tenantId: who.tenantId, key, kind: f.kind, foundAt: at, notifiedAt: null, remindedAt: null, ...old, status: 'kept', closedBy: who.userId, closedAt: at });
    await this.audit(who, 'company_rule.review', key, { kind: f.kind, keep: true });
    return { ok: true };
  }

  /**
   * 就業規則と、1 人ずつの労働条件を比べる（第63.19.3節）。
   *
   * @returns 比べる就業規則（この画面で決めて、もう始まっているもの）か、人事の台帳が無ければ `null`
   * @remarks **呼ぶ側が、人事・給与の区画の人かを確かめる。** 名前と条件の中身が入るので、区画に入っていない管理者には見せない（不変則 I-12）
   */
  async termsCheck(tenantId: string): Promise<RuleTermsCheck | null> {
    const today = jst(this.now());
    const rules = await this.activeRules(tenantId);
    const newest = (await this.current(tenantId, rules)).find((d) => d.kind === 'work-rules');
    // 直した版がまだ始まっていなければ、いま効いている版と比べる
    const work = !newest || (newest.effectiveFrom ?? '') <= today ? newest
      : (await this.deps.store.drafts(tenantId, ['decided'])).filter((d) => d.knowledgeId === newest.knowledgeId && (d.effectiveFrom ?? '') <= today).sort(newestFirst)[0];
    const people = work ? await this.deps.terms?.(tenantId) ?? null : null;
    if (!work || !people) return null;
    const facts = await this.facts(tenantId, work);
    const kept = new Set((await this.deps.store.reviews(tenantId)).filter((r) => r.status === 'kept').map((r) => r.key));
    const checked = people.map((p) => ({ p, ...termsBelow(work.answers, facts, p, today) }));
    return {
      title: titleOf(work), knowledgeId: work.knowledgeId!, notCompared: TERMS_NOT_COMPARED,
      items: checked.flatMap(({ p, below }) => below.map(({ field, ...b }) => ({ key: `terms:${work.knowledgeId}:${reviewMark(p.id, field, b.have, b.rule)}`, employeeId: p.id, name: p.name, ...b }))).filter((i) => !kept.has(i.key)),
      unknown: checked.filter((c) => !c.known).map(({ p }) => ({ employeeId: p.id, name: p.name })),
    };
  }

  /** 労働条件の食い違いを「このままにする」。値か就業規則が変わるまで出さない。呼ぶ側が、人事・給与の区画の人かを確かめる。 */
  async keepTerms(who: RuleActor, key: string): Promise<{ ok: true } | RuleError> {
    if (!(await this.termsCheck(who.tenantId))?.items.some((i) => i.key === key)) return fail('もう当てはまらなくなっています。画面を開き直してください', 404);
    const at = this.now().toISOString();
    const old = (await this.deps.store.reviews(who.tenantId)).find((r) => r.key === key);
    await this.deps.store.saveReview({ tenantId: who.tenantId, key, kind: 'terms', foundAt: at, notifiedAt: null, remindedAt: null, ...old, status: 'kept', closedBy: who.userId, closedAt: at });
    await this.audit(who, 'company_rule.review', key, { kind: 'terms', keep: true });
    return { ok: true };
  }

  /** 労働条件の食い違いを記録し、新しいものがあれば、人事・給与の区画の人に知らせる。知らせに、名前と条件は書かない。 */
  private async lookTerms(tenantId: string, at: string): Promise<boolean> {
    const { store, repo } = this.deps;
    const items = (await this.termsCheck(tenantId))?.items ?? [];
    const records = (await store.reviews(tenantId)).filter((r) => r.kind === 'terms' && r.status !== 'kept');
    for (const r of records.filter((x) => x.status === 'open' && !items.some((i) => i.key === x.key))) await store.saveReview({ ...r, status: 'gone', closedAt: at });
    const fresh = items.filter((i) => !records.some((r) => r.key === i.key && r.status === 'open'));
    if (fresh.length === 0) return false;
    const staff: string[] = [];
    for (const u of await repo.listUsers(tenantId)) if (u.status === 'active' && (await repo.listUserCompartments(tenantId, u.id)).includes(HR_COMPARTMENT)) staff.push(u.id);
    // 知らせる人がいなければ記録しない。区画に人が入った日に、初めて知らせるため
    if (staff.length === 0) return false;
    for (const i of fresh) await store.saveReview({ tenantId, key: i.key, kind: 'terms', status: 'open', foundAt: at, notifiedAt: at, remindedAt: null, closedBy: null, closedAt: null });
    for (const userId of staff) {
      await repo.createNotification({
        id: randomUUID(), tenantId, userId, kind: 'attendance', title: `就業規則を下回る労働条件が ${items.length} 件あります`, body: '人事・給与の「台帳」で確かめて、労働条件か就業規則を直してください。\n\n[台帳を開く](/hr)', runId: null, readAt: null, createdAt: at,
      });
    }
    return true;
  }

  /**
   * 1 日に 1 回の見回り（ワーカー）。見直すとよいことを記録し、管理者に 1 日 1 通だけ知らせる（第63.19.4節）。
   *
   * @returns 知らせた会社の数
   * @remarks 日本時間の 9 時より前には知らせない。会社ごとの失敗は、ほかの会社を止めない
   */
  async tick(now: Date = this.now()): Promise<{ notified: number }> {
    if (new Date(now.getTime() + 9 * 3_600_000).getUTCHours() < 9) return { notified: 0 };
    const today = jst(now);
    let notified = 0;
    for (const tenantId of await this.deps.repo.listTenantIds()) {
      if (this.looked.get(tenantId) === today) continue;
      try {
        const told = [await this.look(tenantId, today, now.toISOString()), await this.lookTerms(tenantId, now.toISOString())];
        if (told.some(Boolean)) notified += 1;
        this.looked.set(tenantId, today);
      } catch (err) {
        this.deps.logger?.warn('company-rules: 見直しの見回りに失敗しました', { tenantId, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { notified };
  }

  /** 会社ごとに、見回りを終えた日。起動し直すとその日にもう一度見るが、知らせた記録があるので 2 度は知らせない。 */
  private readonly looked = new Map<string, string>();

  private async look(tenantId: string, today: string, at: string): Promise<boolean> {
    const { store, repo } = this.deps;
    const records = (await store.reviews(tenantId)).filter((r) => r.kind !== 'terms');
    const found = await this.findAll(tenantId, records);
    const keys = new Set(found.map((f) => f.key));
    for (const r of records.filter((x) => x.status === 'open' && !keys.has(x.key))) await store.saveReview({ ...r, status: 'gone', closedAt: at });
    // きょう知らせた会社には、次の日に知らせる（1 日 1 通）
    const told = records.some((r) => [r.notifiedAt, r.remindedAt].some((x) => x && jst(new Date(x)) === today));
    const admins = (await repo.listUsers(tenantId)).filter((u) => u.status === 'active' && u.roles.includes('admin'));
    const { first, again } = told || admins.length === 0 ? { first: [], again: [] } : reviewsToTell(found, records, today);
    const by = new Map(records.map((r) => [r.key, r]));
    const save = new Set([...first, ...again].map((f) => f.key));
    for (const f of found) {
      const old = by.get(f.key);
      if (old?.status === 'kept' || (old?.status === 'open' && !save.has(f.key))) continue;
      await store.saveReview({
        tenantId, key: f.key, kind: f.kind, status: 'open', foundAt: old?.foundAt ?? at, notifiedAt: first.includes(f) ? at : old?.notifiedAt ?? null, remindedAt: again.includes(f) ? at : old?.remindedAt ?? null,
        closedBy: null, closedAt: null,
      });
    }
    const list = [...first, ...again];
    if (list.length === 0) return false;
    const body = `${list.slice(0, 5).map((f) => `・${f.title}${f.due ? `（${longDate(f.due)}から）` : ''}`).join('\n')}${list.length > 5 ? `\nほか ${list.length - 5} 件` : ''}\n\n[会社の決まりを開く](/admin/knowledge/rules)`;
    for (const u of admins) {
      await repo.createNotification({ id: randomUUID(), tenantId, userId: u.id, kind: 'company-rule', title: '会社の決まりに、見直すとよいことがあります', body, runId: null, readAt: null, createdAt: at });
    }
    return true;
  }

  // ───────────────────────── 聞く・組み立てる ─────────────────────────

  /** 直しているときの、いま使っている決まり（決めたときの答え）。新しく作るときは `null`。 */
  private async madeBefore(d: CompanyRuleDraft): Promise<CompanyRuleDraft | null> {
    if (!d.knowledgeId || d.status === 'decided') return null;
    return (await this.deps.store.drafts(d.tenantId, ['decided'])).filter((x) => x.knowledgeId === d.knowledgeId).sort(newestFirst)[0] ?? null;
  }

  /**
   * 従業員の代表の意見を聴くことが要るか。10 人以上なら作るときも変えるときも（労働基準法 第90条）、
   * 10 人未満なら、子育て中の人の働き方を決めるときと変えるときだけ（育児・介護休業法 第23条の3第4項）。
   */
  private hearingNeeded(d: CompanyRuleDraft, made: CompanyRuleDraft | null, facts: RuleFacts): boolean {
    return needsFiling(facts) || !made || childcareWays(made.answers).join() !== childcareWays(d.answers).join();
  }

  /** 人事・給与の設定で分かっている答えのうち、次に聞くまとまりの分。確かめ終えたまとまりでは出さない。 */
  private presetOf(d: CompanyRuleDraft, facts: RuleFacts): { block: string; items: { question: CompanyRuleQuestion; answer: CompanyRuleAnswer }[] } | null {
    if (d.kind !== 'work-rules' || d.status === 'decided') return null;
    const next = nextQuestion(d.kind, d.answers, facts);
    if (!next || d.extra.confirmed?.includes(next.block)) return null;
    const items = hrPresets(questionsFor(d.kind, d.answers, facts).filter((q) => q.block === next.block), d.answers, facts);
    return items.length ? { block: next.block, items } : null;
  }

  /** 画面に渡す形にする。 */
  private async view(d: CompanyRuleDraft): Promise<CompanyRuleDraftView> {
    const c = await this.compose(d);
    const qs = questionsFor(d.kind, d.answers, c.facts);
    const question = nextQuestion(d.kind, d.answers, c.facts);
    const before = d.knowledgeId && d.status !== 'decided' ? (await this.activeRules(d.tenantId)).find((k) => k.id === d.knowledgeId) ?? null : null;
    const made = await this.madeBefore(d);
    const work = d.kind === 'work-rules';
    const preset = this.presetOf(d, c.facts);
    return {
      id: d.id, kind: d.kind, from: c.facts.custom?.origin ?? null, label: isBuiltinRuleKind(d.kind) ? COMPANY_RULE_LABELS[d.kind] : titlesOf(d.kind, c.facts).main!, title: titlesOf(d.kind, c.facts).main!, status: d.status, question,
      step: question ? Math.min(qs.length, qs.filter((q) => d.answers[q.id]).length + 1) : qs.length, total: qs.length,
      answered: qs.filter((q) => d.answers[q.id]).map((q) => ({ question: q, answer: d.answers[q.id]!, text: answerText(q, d.answers[q.id]!) })),
      preset: preset ? { block: preset.block, items: preset.items.map((i) => ({ ...i, text: answerText(i.question, i.answer) })) } : null,
      notes: question ? [] : work ? workRulesNotes(d.answers, c.facts) : d.kind === 'information' ? informationNotes(d.answers, c.facts, made?.answers ?? null) : [], worse: made && !question ? worsened(d.kind, made, d, c.facts) : [], change: d.extra.change ?? { who: '', why: '' },
      form: work ? { value: c.facts.form ?? 'short', fixed: needsFiling(c.facts) } : null,
      hearing: work && !question && this.hearingNeeded(d, made, c.facts) ? { on: d.extra.hearing?.on ?? '', name: d.extra.hearing?.name ?? '', nameNeeded: needsFiling(c.facts) } : null,
      promises: question ? [] : c.promises, later: c.later, additions: d.additions, docs: question ? [] : c.docs, problems: question ? [] : c.problems,
      currentBody: before ? before.body.split(APPENDIX)[0]!.trimEnd() : null, knowledgeId: d.knowledgeId, knowledgeVersion: d.knowledgeVersion, effectiveFrom: d.effectiveFrom, updatedAt: d.updatedAt,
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

  /** 作りかけの下書きを引く。決めた・やめたものと、クルーを外している決まりは直せない。 */
  private async editable(who: RuleActor, id: string): Promise<CompanyRuleDraft | null> {
    const d = await this.deps.store.draft(who.tenantId, id);
    return d && (d.status === 'asking' || d.status === 'draft') && await this.makeable(who.tenantId, d.kind) ? d : null;
  }

  /**
   * 決まりづくりを始める。作りかけがあれば続きから、決めたものがあれば、その答えを元に直しを始める。
   */
  async start(who: RuleActor, kind: CompanyRuleKind): Promise<CompanyRuleDraftView>;
  async start(who: RuleActor, kind: AnyCompanyRuleKind): Promise<CompanyRuleDraftView | RuleError>;
  async start(who: RuleActor, kind: AnyCompanyRuleKind): Promise<CompanyRuleDraftView | RuleError> {
    const { store } = this.deps;
    if (!(await this.makeable(who.tenantId, kind))) return fail('この決まりを足したクルーが入っていないか、止まっています', 404);
    const open = await store.open(who.tenantId, kind);
    if (open) return this.view(open);
    const live = new Set((await this.activeRules(who.tenantId)).map((k) => k.id));
    const before = (await store.drafts(who.tenantId, ['decided'])).filter((d) => d.kind === kind && d.knowledgeId && live.has(d.knowledgeId))
      .sort(newestFirst)[0];
    const at = this.now().toISOString();
    const d: CompanyRuleDraft = {
      id: `cr-${randomUUID()}`, tenantId: who.tenantId, kind, status: 'asking', answers: before?.answers ?? {}, additions: before?.additions ?? [], terms: before?.terms ?? {},
      extra: kind === 'work-rules' && before ? { ...(before.extra.form ? { form: before.extra.form } : {}), ...(before.extra.childcareId ? { childcareId: before.extra.childcareId } : {}) } : {},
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
    const facts = await this.facts(who.tenantId, d);
    const q = questionsFor(d.kind, d.answers, facts).find((x) => x.id === questionId);
    if (!q) return fail('この問いは聞いていません', 404);
    const r = cleanRuleAnswer(q, raw);
    if ('error' in r) return fail(r.error);
    const answers = { ...d.answers, [q.id]: r.answer };
    const low = this.belowLaw(d.kind, answers, facts, [q.id]);
    return low ? fail(low, 422) : this.store({ ...d, answers });
  }

  /** 入れようとしている答えが、法律の下限を割っていれば、そのわけ（第63.18.3節）。 */
  private belowLaw(kind: AnyCompanyRuleKind, answers: RuleAnswers, facts: RuleFacts, ids: string[]): string | null {
    if (kind !== 'work-rules') return null;
    return legalProblems(answers, facts).find((p) => p.questions.some((q) => ids.includes(q)))?.message ?? null;
  }

  /**
   * 人事・給与の設定で分かっている答えを、確かめて入れる（第63.18.2節）。
   *
   * @param accept このままでよい問いの ID。`'all'` ならすべて。選ばなかった問いは、続けてふつうに聞く
   * @remarks 設定の答えが法律の下限を割るときは、入れずに聞く
   */
  async acceptPreset(who: RuleActor, id: string, accept: string[] | 'all'): Promise<CompanyRuleDraftView | RuleError> {
    const d = await this.editable(who, id);
    if (!d) return NOT_FOUND;
    const facts = await this.facts(who.tenantId, d);
    const preset = this.presetOf(d, facts);
    if (!preset) return this.view(d);
    return this.store(this.withPreset(d, facts, preset, accept));
  }

  private withPreset(d: CompanyRuleDraft, facts: RuleFacts, preset: { block: string; items: { question: CompanyRuleQuestion; answer: CompanyRuleAnswer }[] }, accept: string[] | 'all'): CompanyRuleDraft {
    let answers = d.answers;
    for (const i of preset.items) {
      if (answers[i.question.id] || (accept !== 'all' && !accept.includes(i.question.id))) continue;
      const next = { ...answers, [i.question.id]: i.answer };
      if (!this.belowLaw(d.kind, next, facts, [i.question.id])) answers = next;
    }
    return { ...d, answers, extra: { ...d.extra, confirmed: [...(d.extra.confirmed ?? []), preset.block] } };
  }

  /** 就業規則の形を選ぶ（10 人以上なら、ふつうの形だけ。第63.18.1節）。 */
  async setForm(who: RuleActor, id: string, form: WorkRulesForm): Promise<CompanyRuleDraftView | RuleError> {
    const d = await this.editable(who, id);
    if (!d || d.kind !== 'work-rules') return NOT_FOUND;
    if (form === 'short' && needsFiling(await this.facts(who.tenantId, d))) return fail('10 人以上が働く会社は、短い形を選べません', 409);
    return this.store({ ...d, extra: { ...d.extra, form } });
  }

  /** 従業員の代表の意見を聴いた日と、代表の名前を入れる（第63.18.6節）。監査ログに名前は入れない。 */
  async setHearing(who: RuleActor, id: string, raw: { on?: unknown; name?: unknown }): Promise<CompanyRuleDraftView | RuleError> {
    const d = await this.editable(who, id);
    if (!d || d.kind !== 'work-rules') return NOT_FOUND;
    const on = String(raw.on ?? '');
    if (!isDay(on)) return fail('意見を聴いた日を入れてください');
    if (on > jst(this.now())) return fail('意見を聴いた日が、今日より先になっています。聴いた後に入れてください');
    return this.store({ ...d, extra: { ...d.extra, hearing: { on, name: String(raw.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) } } });
  }

  /** 従業員に不利になる直しの、だれに・なぜを入れる（第63.18.7節）。 */
  async setChange(who: RuleActor, id: string, raw: { who?: unknown; why?: unknown }): Promise<CompanyRuleDraftView | RuleError> {
    const d = await this.editable(who, id);
    if (!d) return NOT_FOUND;
    const line = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
    return this.store({ ...d, extra: { ...d.extra, change: { who: line(raw.who, 100), why: line(raw.why, 500) } } });
  }

  /** 労働基準監督署に届け出たことを残す（労務カレンダーから消える）。 */
  async setFiled(who: RuleActor, id: string, on: boolean): Promise<{ ok: true } | RuleError> {
    const d = await this.deps.store.draft(who.tenantId, id);
    if (!d || d.status !== 'decided' || !d.extra.filingNeeded) return fail('届け出る就業規則が見つかりません', 404);
    const { filedOn: _old, ...extra } = d.extra;
    await this.deps.store.save({ ...d, extra: on ? { ...extra, filedOn: jst(this.now()) } : extra });
    await this.audit(who, 'company_rule.filed', d.id, { kind: d.kind, on });
    return { ok: true };
  }

  /**
   * この額の買い物を、決裁の基準では社長が決めるか（第63.18.9節）。任せる額を決めていない会社では、いつも `false`。
   *
   * @param amount 消費税を含めた額（円）
   */
  async presidentDecides(tenantId: string, amount: number): Promise<boolean> {
    const today = jst(this.now());
    const d = (await this.current(tenantId, await this.activeRules(tenantId))).find((x) => x.kind === 'approval' && (x.effectiveFrom ?? '') <= today);
    const limit = d && picked(d.answers, 'delegate', 'yes') ? d.answers['limit']?.numbers['amount'] : undefined;
    return !!limit && amount > limit;
  }

  /** 労務カレンダーに出す、済んでいない届出（第63.18.6節の 5）。日付は使い始める日。 */
  async filings(tenantId: string, today: string): Promise<HrDeadline[]> {
    return (await this.current(tenantId, await this.activeRules(tenantId))).filter((d) => d.extra.filingNeeded && !d.extra.filedOn && d.effectiveFrom).map((d) => ({
      date: d.effectiveFrom!, kind: 'work-rules-filing' as const, title: '就業規則の届出', overdue: d.effectiveFrom! < today,
      detail: '就業規則と「育児と介護の決まり」に、従業員の代表の意見書を付けて、労働基準監督署に届け出る。出すものの一覧は、管理者ページの「会社の決まり」にある',
    }));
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
    const facts = await this.facts(who.tenantId, d);
    // これから聞く条件が変わることがあるので、いま聞ける問いのうち、答えの無いものだけを渡す
    const open = questionsFor(d.kind, d.answers, facts).filter((q) => !d.answers[q.id]);
    const said = text.trim().slice(0, COMPANY_RULE_LIMITS.request);
    if (!said) return fail('答えを入れてください');
    const preset = this.presetOf(d, facts);
    // 「はい、このままで」は、AI に読ませずに受ける
    if (preset && /^(はい|ええ|うん|ok|okay|この(まま|とおり|通り)|その(まま|とおり|通り)|それで|大丈夫|問題(ない|ありません)|合って(る|います))[^0-9０-９]{0,20}$/i.test(said)) return this.store(this.withPreset(d, facts, preset, 'all'));
    const got = await readAnswers(await this.deps.llmFor(who.tenantId), open, said).catch((err: unknown) => {
      this.deps.logger?.warn('company-rules: 答えを読み取れませんでした', { tenantId: who.tenantId, error: err instanceof Error ? err.message : String(err) });
      return {};
    });
    if (Object.keys(got).length === 0) return fail('答えを読み取れませんでした。選ぶか、名前や額を入れて書き直してください', 422);
    const answers = { ...d.answers, ...got };
    const low = this.belowLaw(d.kind, answers, facts, Object.keys(got));
    if (low) return fail(low, 422);
    // 「日曜だけ休み。ほかはそのまま」は、読み取った分のほかを、設定のままにする。書いていなければ、続けて聞く
    const rest = /(ほか|他|あと|残り)(は|の[^。、]{0,8}は)?.{0,6}(そのまま|このまま|同じ|変わら)/.test(said);
    return this.store(preset ? this.withPreset({ ...d, answers }, facts, preset, rest ? 'all' : []) : { ...d, answers });
  }

  /** 会話で直す（「宿泊は 1 万円までにして」）。 */
  async revise(who: RuleActor, id: string, text: string): Promise<{ draft: CompanyRuleDraftView; changed: string[] } | RuleError> {
    const d = await this.editable(who, id);
    if (!d) return NOT_FOUND;
    const facts = await this.facts(who.tenantId, d);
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
    const low = this.belowLaw(d.kind, { ...d.answers, ...r.answers }, facts, Object.keys(r.answers));
    if (low) return fail(low, 422);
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
    const made = await this.madeBefore(d);
    if (d.kind === 'work-rules' && this.hearingNeeded(d, made, c.facts)) {
      const h = d.extra.hearing;
      if (!h?.on) return fail(needsFiling(c.facts) ? '従業員の代表の意見を聴いた日と、代表の名前を入れてください' : '子育て中の人の働き方について、従業員の代表の意見を聴いた日を入れてください', 409);
      if (needsFiling(c.facts) && !h.name) return fail('従業員の代表の名前を入れてください', 409);
    }
    const main = c.docs[0]!;
    const rules = await this.activeRules(who.tenantId);
    const live = d.knowledgeId && rules.some((k) => k.id === d.knowledgeId) ? d.knowledgeId : null;
    const knowledgeId = live ?? `k-${randomUUID()}`;
    const leak = c.docs.find((x) => x.kind === 'leak');
    const body = leak ? `${main.body}\n\n${APPENDIX}${leak.title}\n${leak.body}` : main.body;
    const company = await this.company(who.tenantId);
    const raw = d.kind === 'work-rules' ? hrProposalRaw({ a: d.answers, facts: c.facts, company }) : undefined;
    const saved = await this.deps.repo.saveRuleVersion({
      id: knowledgeId, tenantId: who.tenantId, kind: 'rule', title: main.title, body, source: main.title, compartment: null, updatedAt: at.toISOString(), effectiveFrom,
    }, who.userId, today);
    if (!saved) return fail('会社の決まりにできませんでした', 409);
    const extra = { ...d.extra };
    delete extra.confirmed;
    const worse = made ? worsened(d.kind, made, d, c.facts) : [];
    if (worse.length) extra.worse = worse;
    // 後で変わったことに気づけるよう、決めたときの名前と設定を残す（第63.19.2節）
    if (company && c.docs.some((x) => x.body.includes(company))) extra.company = company;
    if (c.facts.aiMode) extra.aiMode = c.facts.aiMode;
    if (raw) extra.hrKnown = comparedHrDiffs(await this.deps.hrDiffs?.(who.tenantId, raw).catch(() => []) ?? []).map(hrDiffMark);
    if (d.kind === 'work-rules') {
      // 育児と介護の決まりは、別の社内規程として同じ操作で登録する（第63.18.5節）
      const childcare = c.docs.find((x) => x.kind === 'childcare')!;
      const childcareId = rules.some((k) => k.id === d.extra.childcareId) ? d.extra.childcareId! : `k-${randomUUID()}`;
      const second = await this.deps.repo.saveRuleVersion({
        id: childcareId, tenantId: who.tenantId, kind: 'rule', title: childcare.title, body: childcare.body, source: childcare.title, compartment: null, updatedAt: at.toISOString(), effectiveFrom,
      }, who.userId, today);
      if (!second) return fail('育児と介護の決まりを登録できませんでした。もう一度押してください', 409);
      Object.assign(extra, { form: c.facts.form, childcareId, childcareVersion: second.version, filingNeeded: needsFiling(c.facts) });
    }
    await this.deps.store.save({
      ...d, extra, status: 'decided', docs: c.docs, parts: c.parts, knowledgeId, knowledgeVersion: saved.version, effectiveFrom, updatedAt: at.toISOString(), decidedBy: who.userId, decidedAt: at.toISOString(),
    });
    await this.audit(who, 'company_rule.decide', d.id, { kind: d.kind, knowledgeId, version: saved.version, effectiveFrom, parts: c.parts.length, additions: d.additions.length, worse: worse.length, filing: extra.filingNeeded ?? false });
    this.deps.onDecided?.(who.tenantId, knowledgeId, saved.version, main.body, raw);
    const expenses = await this.deps.expensesOn?.(who.tenantId).catch(() => false) ?? false;
    return { knowledgeId, version: saved.version, applied: saved.applied, effects: ruleEffects(d.kind, { expenses, hr: (await this.deps.repo.getTenantSettings(who.tenantId)).hr.enabled }) };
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
  noticeText(d: Pick<CompanyRuleDecidedView, 'title' | 'effectiveFrom'> & { change?: { who: string; why: string } | undefined }): string {
    const change = d.change && (d.change.who || d.change.why)
      ? `\n\n変わることの中に、条件が今までより良くなくなるところがあります。${d.change.who ? `\n対象の人: ${d.change.who}` : ''}${d.change.why ? `\nわけ: ${d.change.why}` : ''}\n` : '';
    return `「${d.title}」を決めました。${longDate(d.effectiveFrom)}から使います。${change}${change ? '\n' : ''}分からないことは、秘書に聞くか、社長に聞いてください。`;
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
    const childcare = d.extra.childcareId ? d.docs.find((x) => x.kind === 'childcare') : undefined;
    for (const u of to) {
      await repo.createNotification({
        id: randomUUID(), tenantId: who.tenantId, userId: u.id, kind: 'notice', title: `会社の決まり「${d.docs[0]!.title}」のお知らせ`.slice(0, 200),
        body: `${text}\n\n[会社の決まりを開く](/rules/${d.knowledgeId})${childcare ? `\n\n[「${childcare.title}」を開く](/rules/${d.extra.childcareId})` : ''}`, runId: null, readAt: null, createdAt: at,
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
      body: `${message.trim()}\n\n――――――――――\n${main.title}\n\n${[main, ...d.docs.filter((x) => x.kind === 'childcare').map((x) => ({ ...x, body: `${x.title}\n\n${x.body}` }))].map((x) => x.body.replace(/^## /gm, '')).join('\n\n――――――――――\n')}`,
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
    // 「育児と介護の決まり」は、就業規則の下書きが 2 つ目の社内規程として持つ
    const drafts = (await store.drafts(who.tenantId, ['decided'])).flatMap((d) => (d.knowledgeId === knowledgeId ? [d]
      : d.extra.childcareId === knowledgeId ? [{ ...d, knowledgeVersion: d.extra.childcareVersion ?? null, docs: [] }] : []));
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
   * もう始まっている法律の変更のうち、会社の決まりがまだ追いついていないもの（第63.19.1節）。
   *
   * @returns 社内規程の ID ごとの、答えに添える 1 行。法律のほうが会社の決まりより強いので、直していなくても、いまの法律を伝えるため
   */
  async lawNotes(tenantId: string, knowledgeIds: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (knowledgeIds.length === 0 || !Object.values(RULE_CHANGES).some((c) => c.kind === 'law')) return out;
    const today = jst(this.now());
    for (const d of await this.current(tenantId, await this.activeRules(tenantId))) {
      // クルーの部品は M2Office が法律と突き合わせていないので、法律のこととして答えに添えない
      if (!isBuiltinRuleKind(d.kind)) continue;
      const ids = [d.knowledgeId, d.extra.childcareId].filter((x): x is string => !!x && knowledgeIds.includes(x));
      if (ids.length === 0) continue;
      const facts = await this.facts(tenantId, d);
      const now = changedSince({ kind: d.kind, answers: d.answers, facts, parts: d.parts, company: null }, partsOf(d.kind, facts)).map((id) => RULE_CHANGES[id])
        .filter((c) => c?.kind === 'law' && !!c.effectiveFrom && c.effectiveFrom <= today);
      if (now.length) for (const id of ids) out.set(id, `法律が変わり、いまはこうです: ${now.map((c) => `${c!.what}（${c!.law}）`).join(' ')}`);
    }
    return out;
  }

  /**
   * 秘書に見せる様子。下書きの中身は返さない（まだ決まっていないものを、決まりとして話させないため。第63.5節）。
   */
  async status(who: RuleActor): Promise<{ admin: boolean; decided: { title: string; knowledgeId: string }[]; making: string[]; reviews: { title: string; why: string }[]; fromCrews: { kind: string; title: string }[] }> {
    const admin = await this.isAdmin(who);
    const rules = await this.activeRules(who.tenantId);
    const mine = new Set(await this.deps.repo.listUserCompartments(who.tenantId, who.userId));
    const extensions = admin ? await this.extensionRules(who.tenantId) : [];
    return {
      admin, decided: rules.filter((k) => !k.compartment || mine.has(k.compartment)).map((k) => ({ title: k.title, knowledgeId: k.id })),
      making: admin ? (await this.deps.store.drafts(who.tenantId, ['asking', 'draft'])).flatMap((d) => {
        const label = isBuiltinRuleKind(d.kind) ? COMPANY_RULE_LABELS[d.kind] : extensions.find((x) => x.kind === d.kind)?.title;
        return label ? [label] : [];
      }) : [],
      fromCrews: extensions.map((x) => ({ kind: x.kind, title: x.title })),
      reviews: admin ? (await this.foundReviews(who.tenantId)).map((r) => ({ title: r.title, why: r.why })) : [],
    };
  }
}

/** 就業規則の問いに使う、人事・給与の設定と台帳の雇い方（第63.18.2節）。人事を使っていない会社では `null`。 */
export function ruleHrFactsFrom(store: Pick<HrStore, 'listEmployees'>, repo: Pick<Repository, 'getTenantSettings'>): (tenantId: string) => Promise<RuleHrFacts | null> {
  return async (tenantId) => {
    const settings = (await repo.getTenantSettings(tenantId)).hr;
    if (!settings.enabled) return null;
    const today = jst(new Date());
    const people = (await store.listEmployees(tenantId)).filter((e) => e.category !== 'owner' && (!e.leftOn || e.leftOn >= today));
    return { settings, employments: [...new Set(people.map((e) => e.employment))] };
  };
}

/** 就業規則と比べる、1 人ずつの労働条件を引く口（第63.19.3節）。人事を使っていない会社では `null`。 */
export function ruleTermsFrom(store: Pick<HrStore, 'listEmployees' | 'currentTerms'>, repo: Pick<Repository, 'getTenantSettings'>): (tenantId: string) => Promise<RuleTermsPerson[] | null> {
  return async (tenantId) => {
    if (!(await repo.getTenantSettings(tenantId)).hr.enabled) return null;
    const [people, terms] = await Promise.all([store.listEmployees(tenantId), store.currentTerms(tenantId, jst(new Date()))]);
    return people.filter(comparesTerms).flatMap((e) => {
      const t = terms.get(e.id);
      return t ? [{ id: e.id, name: e.name, hiredOn: e.hiredOn, terms: t }] : [];
    });
  };
}

/** 直近 3 か月に確定した経費から、同じ決まりに合わないものが続いている決まりを引く口（第63.19.3節）。だれの経費かは返さない。 */
export function ruleExpenseDriftsFrom(store: Pick<ExpenseStore, 'listItems' | 'getRules'>, repo: Pick<Repository, 'getTenantSettings'>): (tenantId: string) => Promise<ExpenseDrift[]> {
  return async (tenantId) => {
    const settings = (await repo.getTenantSettings(tenantId)).expenses;
    if (!settings.enabled) return [];
    const rules = (await store.getRules(tenantId)).rules;
    if (rules.length === 0) return [];
    const today = jst(new Date());
    const since = addDays(today, -92);
    // 出すのが遅れた経費も入るよう、使った日は 1 年前までを読み、確定した日で絞る
    const items = await store.listItems(tenantId, { statuses: ['confirmed', 'paid'], from: addDays(today, -366), limit: 5000 });
    return expenseDrifts(items.filter((i) => i.confirmedAt && jst(new Date(i.confirmedAt)) >= since), rules, settings.categories);
  };
}

/** 入れているクルーが足した決まりを引く口（第63.19.6節）。止めているクルーの分は返さない。 */
export function extensionRulesFrom(hub: Pick<ExtensionHub, 'forTenant'>): (tenantId: string) => Promise<ExtensionRule[]> {
  return async (tenantId) => (await hub.forTenant(tenantId)).entries.filter((e) => e.active).flatMap((e) => e.pkg.companyRules ?? []);
}

/** 就業規則の答えから作った案と、いまの人事・給与の設定の違いを引く口（第63.19.2節）。 */
export function ruleHrDiffsFrom(repo: Pick<Repository, 'getTenantSettings'>): (tenantId: string, raw: string) => Promise<RuleHrDiff[]> {
  return async (tenantId, raw) => parseProposal(raw, (await repo.getTenantSettings(tenantId)).hr).filter((f) => !f.problem && f.current !== f.proposed)
    .map((f) => ({ key: f.key, label: f.label, current: f.current, proposed: f.proposed }));
}

/** 残業があるとみなす、1 人の 1 つの期間の、法律の時間を超えた分（分）。打刻の数分のずれを、残業と言い切らないため。 */
export const OVERTIME_SEEN_MINUTES = 60;

/**
 * 締めた勤怠に、法定の時間を超える記録がある期間を引く口（第63.19.2節）。だれの記録かと時間の数は、人事区画の外に出さない。
 */
export function overtimeUntilFrom(store: Pick<AttendanceStore, 'listCloses'>): (tenantId: string, since: string) => Promise<string | null> {
  return async (tenantId, since) => (await store.listCloses(tenantId))
    .filter((c) => c.status === 'closed' && c.periodEnd >= since && Object.values(c.totals).some((t) => t.overtimeMinutes + t.holidayMinutes >= OVERTIME_SEEN_MINUTES))
    .map((c) => c.periodEnd).sort().pop() ?? null;
}
