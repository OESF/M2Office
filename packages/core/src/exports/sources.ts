/**
 * @file 書き出す報告を引く（仕様書 第52.9節・第52.11節）。報告の種類と ID から、本人が画面で見られる中身だけを引き、
 * `content.ts` で文書か表にする。
 *
 * 書き出せるのは、その報告を画面で見られる人だけ（業務・拡張機能の利用範囲。管理者だけの報告は管理者だけ）。
 * 使うサービスは、API とワーカーが持っているものを渡す。渡されていない種類は「この画面からだけ書き出せます」と返す。
 */

import type { ExportSourceKind } from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import { canViewRun } from '../engine/run-access.js';
import { effectReportMarkdown } from '../effect/report.js';
import { EXPORT_SOURCE_LABELS, type EffectReport, type EffectReportBrief } from '@m2office/shared';
import type { CompetitorService } from '../competitors/service.js';
import type { SubsidyService } from '../subsidies/service.js';
import type { DecisionService } from '../decisions/service.js';
import type { WebReviewService } from '../web-review/service.js';
import type { ContractService } from '../contracts/service.js';
import type { InquiryService } from '../inquiries/service.js';
import type { ReservationService } from '../reservations/service.js';
import type { ProjectService } from '../projects/service.js';
import type { CrmService } from '../crm/service.js';
import type { ServiceReport } from '../ops/incidents.js';
import {
  answerContent, artifactContent, briefContent, competitorListContent, competitorReportContent, contractsContent, decisionReportContent,
  effectContent, inquiriesContent, plainTableContent, reservationsContent, serviceReportContent, serviceReportsContent, subsidyContent, subsidyListContent,
  crmReviewContent, webReviewContent, type ExportContent, type ExportTableContent,
} from './content.js';
import type { ExportSourceResolver, ExportViewer } from './service.js';

/** 利用範囲を確かめる関数（会社が使っていて、本人が利用範囲の中なら設定を返す）。 */
type Access = (tenantId: string, userId: string) => Promise<unknown>;

/** 書き出す報告を引くのに使うサービス（持っていないものは渡さない）。 */
export interface ExportSourceDeps {
  repo: Repository;
  effect?: { get(tenantId: string, id: string): Promise<EffectReport | null>; list?(tenantId: string): Promise<EffectReportBrief[]> };
  competitors?: { service: CompetitorService; access: Access };
  subsidies?: { service: SubsidyService; access: Access };
  decisions?: { service: DecisionService; access: Access };
  webReview?: { service: WebReviewService; access: Access };
  contracts?: { service: ContractService; access: Access };
  inquiries?: { service: InquiryService; access: Access };
  reservations?: { service: ReservationService; access: Access };
  /** 秘書の答え（本人のものだけ）。 */
  secretaryAnswer?: (tenantId: string, userId: string, id: string) => Promise<{ message: string; reply: string; createdAt: string } | null>;
  /** 稼働の報告（管理者だけ。月 `YYYY-MM`）。 */
  serviceReport?: (tenantId: string, month: string) => Promise<ServiceReport>;
  /** 今月までの稼働の報告（管理者だけ。画面と同じ 12 か月まで）。 */
  serviceReports?: (tenantId: string) => Promise<ServiceReport[]>;
  /** 拡張機能のアプリの表（`拡張機能の ID/表の鍵`。見られなければ `null`）。 */
  extensionTable?: (who: ExportViewer, id: string) => Promise<ExportTableContent | null>;
  /** 名刺の一覧（管理者だけ。会社で共有のものだけ）。 */
  cards?: (who: ExportViewer) => Promise<ExportTableContent | null>;
  /** プロジェクトの工程表（見られるプロジェクトだけ。第62.18.7節）。 */
  projects?: { service: ProjectService; access: Access };
  /** 営業の振り返り（顧客管理を使える人だけ。第60.18.4節）。 */
  crm?: CrmService;
}

const NOT_FOUND = { error: '報告が見つかりません', status: 404 as const };
const FORBIDDEN = (what: string) => ({ error: `${what}は使えません（会社で切っているか、利用範囲の外です）`, status: 403 as const });
const ONLY_SCREEN = { error: 'この報告は画面からだけ書き出せます', status: 404 as const };
const isAdmin = (who: ExportViewer) => who.roles.includes('admin');

/**
 * 報告を引く関数を作る。
 *
 * @remarks 会社（テナント）と本人で絞る（不変則 I-2）。ほかの人の秘書の答え・ブリーフは引かない
 */
export function exportSources(deps: ExportSourceDeps): ExportSourceResolver {
  const company = async (tenantId: string) => {
    const s = await Promise.resolve().then(() => deps.repo.getTenantSettings(tenantId)).catch(() => null);
    return s?.company?.shortName?.trim() || s?.company?.legalName?.trim() || '';
  };
  const gate = async (svc: { access: Access } | undefined, who: ExportViewer) => !!svc && !!(await svc.access(who.tenantId, who.userId).catch(() => null));
  const nowIso = () => new Date().toISOString();

  return async (who, source): Promise<ExportContent | { error: string; status: 403 | 404 }> => {
    const kind: ExportSourceKind = source.kind;
    const id = source.id;
    const v = { tenantId: who.tenantId, userId: who.userId };
    switch (kind) {
      case 'artifact': {
        // ID は「実行の ID:成果物の ID」。実行を見られる人だけ（頼んだ人と、承認を決められる人）
        const [runId = '', artifactId = ''] = id.split(':');
        const run = runId ? await deps.repo.getRun(who.tenantId, runId) : null;
        const job = run ? await deps.repo.getJob(who.tenantId, run.jobId) : null;
        if (!run || !job) return NOT_FOUND;
        if (!(await canViewRun(deps.repo, who.tenantId, job, runId, { id: who.userId, roles: who.roles }))) return NOT_FOUND;
        const a = (await deps.repo.listArtifacts(who.tenantId, runId)).find((x) => x.id === artifactId);
        if (!a || !a.body.trim()) return NOT_FOUND;
        return artifactContent(a, job.agentName?.trim() || '業務');
      }
      case 'secretary-answer': {
        const c = deps.secretaryAnswer ? await deps.secretaryAnswer(who.tenantId, who.userId, id) : null;
        return c ? answerContent(c) : NOT_FOUND;
      }
      case 'effect-report': {
        if (!isAdmin(who)) return { error: '効果のレポートを書き出せるのは管理者です', status: 403 };
        const r = deps.effect ? await deps.effect.get(who.tenantId, id) : null;
        return r ? effectContent(r.figures.label, effectReportMarkdown(r, await company(who.tenantId))) : NOT_FOUND;
      }
      case 'competitor-report':
      case 'competitor-list': {
        if (!(await gate(deps.competitors, who))) return FORBIDDEN('競合の分析');
        const svc = deps.competitors!.service;
        if (kind === 'competitor-list') return competitorListContent((await svc.overview(v)).competitors, nowIso());
        const r = (await svc.reports(v, 50, 0)).find((x) => x.id === id);
        return r ? competitorReportContent(r) : NOT_FOUND;
      }
      case 'subsidy-list':
      case 'subsidy': {
        if (!(await gate(deps.subsidies, who))) return FORBIDDEN('補助金・助成金の案内');
        const list = await deps.subsidies!.service.list(v);
        if (kind === 'subsidy-list') return subsidyListContent(list, nowIso());
        const s = list.find((x) => x.id === id);
        return s ? subsidyContent(s) : NOT_FOUND;
      }
      case 'decision-report': {
        if (!(await gate(deps.decisions, who))) return FORBIDDEN('意思決定支援');
        const d = await deps.decisions!.service.detail(v, id);
        if (!d) return NOT_FOUND;
        return decisionReportContent(d, source.part === 'debate') ?? { error: '報告がまだできていません', status: 404 };
      }
      case 'web-review': {
        if (!(await gate(deps.webReview, who))) return FORBIDDEN('Webの分析');
        // ID は月（`2026-11`）
        const r = await deps.webReview!.service.report(who.tenantId, id);
        return r ? webReviewContent(r) : NOT_FOUND;
      }
      case 'crm-review': {
        if (!deps.crm || !(await deps.crm.access(who.tenantId, who.userId))) return FORBIDDEN('顧客管理');
        // ID は月（`2026-11`）か、いちばん新しい `latest`
        const r = await deps.crm.review(who.tenantId, id === 'latest' ? undefined : id);
        return r ? crmReviewContent(r) : NOT_FOUND;
      }
      case 'brief': {
        const b = await deps.repo.getBrief(who.tenantId, who.userId, id);
        return b?.body ? briefContent(b) : NOT_FOUND;
      }
      case 'service-report': {
        if (!isAdmin(who)) return { error: '稼働の報告を書き出せるのは管理者です', status: 403 };
        if (!deps.serviceReport || !deps.serviceReports) return ONLY_SCREEN;
        if (id === 'recent') return serviceReportsContent(await deps.serviceReports(who.tenantId));
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(id)) return NOT_FOUND;
        return serviceReportContent(await deps.serviceReport(who.tenantId, id));
      }
      case 'contracts': {
        if (!(await gate(deps.contracts, who))) return FORBIDDEN('契約の管理');
        return contractsContent(await deps.contracts!.service.list(v), nowIso());
      }
      case 'inquiries': {
        if (!(await gate(deps.inquiries, who))) return FORBIDDEN('問い合わせの記録');
        return inquiriesContent(await deps.inquiries!.service.list(v), nowIso());
      }
      case 'reservations': {
        if (!(await gate(deps.reservations, who))) return FORBIDDEN('予約');
        // ID は「始まりの日~終わりの日」（YYYY-MM-DD。日本時間。92 日まで）
        const m = /^(\d{4}-\d{2}-\d{2})~(\d{4}-\d{2}-\d{2})$/.exec(id);
        if (!m) return NOT_FOUND;
        const from = new Date(`${m[1]}T00:00:00+09:00`);
        const to = new Date(`${m[2]}T00:00:00+09:00`);
        to.setTime(to.getTime() + 86_400_000);
        if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from || to.getTime() - from.getTime() > 92 * 86_400_000) return NOT_FOUND;
        const svc = deps.reservations!.service;
        const [list, items] = await Promise.all([svc.list(v, { from: from.toISOString(), to: to.toISOString() }), svc.items(v)]);
        return reservationsContent(list, new Map(items.map((x) => [x.id, x.name])), { from: from.toISOString(), to: new Date(to.getTime() - 1).toISOString() });
      }
      case 'extension-table': {
        if (!deps.extensionTable) return ONLY_SCREEN;
        return (await deps.extensionTable(who, id)) ?? NOT_FOUND;
      }
      case 'cards': {
        if (!isAdmin(who)) return { error: '名刺をまとめて書き出せるのは管理者です', status: 403 };
        if (!deps.cards) return ONLY_SCREEN;
        return (await deps.cards(who)) ?? FORBIDDEN('名刺');
      }
      case 'project': {
        // ID はプロジェクトの ID。工程表（作業の表と週の棒）にする
        if (!(await gate(deps.projects, who))) return FORBIDDEN('プロジェクト管理');
        const s = await deps.projects!.service.sheet(v, id);
        if (!s) return NOT_FOUND;
        return { ...plainTableContent(s.title, 'プロジェクト管理', `/projects/${encodeURIComponent(id)}`, s.columns, s.rows), notes: s.notes };
      }
      default:
        return NOT_FOUND;
    }
  };
}

/** 表（拡張機能のアプリの表・名刺）を書き出す中身にする（API が使う）。 */
export { plainTableContent };

/** 書き出せる報告の候補（秘書が名前と日付で探す。第52.8節）。 */
export interface ExportCandidate {
  kind: ExportSourceKind;
  id: string;
  /** 報告の種類の名前（「競合の分析」など）。 */
  label: string;
  title: string;
  /** 報告の日付（YYYY-MM-DD か YYYY-MM。一覧のように日付の無いものは空）。 */
  date: string;
}

/**
 * 本人が見られる、書き出せる報告の候補を集める（新しいものから。種類ごとに数件）。
 *
 * @param kind 種類で絞る（無ければすべて）
 * @remarks 見られない種類は入れない（利用範囲・管理者だけの報告）。業務の成果物と秘書の答えは、画面から書き出す
 */
export function exportCatalog(deps: ExportSourceDeps) {
  return async (who: ExportViewer, kind?: ExportSourceKind): Promise<ExportCandidate[]> => {
    const v = { tenantId: who.tenantId, userId: who.userId };
    const want = (k: ExportSourceKind) => !kind || kind === k;
    const out: ExportCandidate[] = [];
    const push = (k: ExportSourceKind, id: string, title: string, date: string) => out.push({ kind: k, id, label: EXPORT_SOURCE_LABELS[k], title, date });
    const gate = async (svc: { access: Access } | undefined) => !!svc && !!(await svc.access(who.tenantId, who.userId).catch(() => null));
    const day = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);
    const tasks: Promise<void>[] = [];
    if ((want('competitor-report') || want('competitor-list')) && deps.competitors) {
      tasks.push((async () => {
        if (!(await gate(deps.competitors))) return;
        if (want('competitor-report')) for (const r of await deps.competitors!.service.reports(v, 6, 0)) push('competitor-report', r.id, `競合の分析のレポート（${r.period}）`, r.period);
        if (want('competitor-list')) push('competitor-list', 'current', '競合の一覧', '');
      })());
    }
    if ((want('subsidy-list') || want('subsidy')) && deps.subsidies) {
      tasks.push((async () => {
        if (!(await gate(deps.subsidies))) return;
        if (want('subsidy-list')) push('subsidy-list', 'current', '補助金・助成金の候補の一覧', '');
        if (want('subsidy')) for (const x of (await deps.subsidies!.service.list(v)).filter((y) => y.status !== 'skipped').slice(0, 20)) push('subsidy', x.id, x.name, x.deadline ?? '');
      })());
    }
    if (want('decision-report') && deps.decisions) {
      tasks.push((async () => {
        if (!(await gate(deps.decisions))) return;
        for (const d of (await deps.decisions!.service.list(v, { limit: 20 })).filter((x) => x.verdict)) push('decision-report', d.id, d.title, day(d.updatedAt));
      })());
    }
    if (want('web-review') && deps.webReview) {
      tasks.push((async () => {
        if (!(await gate(deps.webReview))) return;
        for (const r of await deps.webReview!.service.reports(who.tenantId, 6)) push('web-review', r.month, `Web の月の便り（${r.month}）`, r.month);
      })());
    }
    if (want('crm-review') && deps.crm) {
      tasks.push((async () => {
        if (!(await deps.crm!.access(who.tenantId, who.userId))) return;
        for (const m of (await deps.crm!.reviewMonths(who.tenantId)).slice(0, 6)) push('crm-review', m, `営業の振り返り（${m}）`, m);
      })());
    }
    if (want('brief')) {
      tasks.push((async () => {
        for (const agentId of ['morning-brief', 'weekly-brief']) {
          for (const b of await deps.repo.listBriefs(who.tenantId, who.userId, agentId, { limit: 5 }).catch(() => [])) push('brief', b.runId, b.title, day(b.createdAt));
        }
      })());
    }
    if (want('effect-report') && deps.effect?.list && who.roles.includes('admin')) {
      tasks.push((async () => {
        for (const r of (await deps.effect!.list!(who.tenantId)).slice(0, 6)) push('effect-report', r.id, `効果のレポート（${r.month}）`, r.month);
      })());
    }
    if (want('contracts') && deps.contracts) tasks.push((async () => { if (await gate(deps.contracts)) push('contracts', 'current', '契約の台帳', ''); })());
    if (want('inquiries') && deps.inquiries) tasks.push((async () => { if (await gate(deps.inquiries)) push('inquiries', 'current', '問い合わせの一覧', ''); })());
    if (want('reservations') && deps.reservations) {
      tasks.push((async () => {
        if (!(await gate(deps.reservations))) return;
        const today = day(new Date().toISOString());
        const end = day(new Date(Date.now() + 6 * 86_400_000).toISOString());
        push('reservations', `${today}~${end}`, `予約（${today}〜${end}）`, today);
      })());
    }
    if (want('project') && deps.projects) {
      tasks.push((async () => {
        if (!(await gate(deps.projects))) return;
        for (const i of (await deps.projects!.service.list(v)).slice(0, 20)) push('project', i.project.id, `工程表（${i.project.name}）`, day(i.project.updatedAt));
      })());
    }
    await Promise.all(tasks.map((t) => t.catch(() => undefined)));
    return out;
  };
}
