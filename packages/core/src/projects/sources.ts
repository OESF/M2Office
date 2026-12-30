/**
 * @file プロジェクトの外から引くもの（作る元の商談・受注、意思決定支援、人事の台帳と名刺。仕様書 第62.18.8節・第62.18.9節・第62.19.1節）。
 *
 * 依頼者がその画面で見られるものだけを引く（利用範囲の外なら `null`）。お客様・品目・額・納期を、計画の案に渡す文にする。
 * 商談や受注の中身は書き換えない。意思決定支援への受け渡し（第62.18.9節）の口と、協力者を人事の台帳と名刺に結ぶ口（第62.19.1節）もここで作る。
 */

import type { ProjectSourceKind, SalesOrder } from '@m2office/shared';
import type { CrmService } from '../crm/service.js';
import type { SalesDocService } from '../sales-docs/service.js';
import type { DecisionService } from '../decisions/service.js';
import type { ProjectService, ProjectServiceDeps, ProjectViewer } from './service.js';

type Access = (tenantId: string, userId: string) => Promise<unknown>;

/** 元を引くのに使うサービス（持っていないものは渡さない）。 */
export interface ProjectSourceDeps {
  crm?: CrmService;
  sales?: { service: SalesDocService; access: Access };
}

const yen = (n: number | null) => (n === null ? '不明' : `${n.toLocaleString('ja-JP')} 円`);

/** 元の材料。`limited` は、見せる人を決めたお客様の商談か（顧客管理の「見せる人」。第60.18.2節）。 */
export interface ProjectSource {
  title: string;
  text: string;
  limited?: boolean;
}

/** 受注を、計画の案に渡す行にする。 */
function orderLines(o: SalesOrder): string[] {
  return [
    `受注番号: ${o.number}${o.customerRef ? `（相手の注文番号 ${o.customerRef}）` : ''}`,
    `お客様: ${o.party.name || '不明'}`,
    `受けた日: ${o.orderedOn ?? '不明'}　納期: ${o.dueOn ?? '不明'}${o.deliverTo ? `　納め先: ${o.deliverTo}` : ''}`,
    `品目: ${o.items.slice(0, 30).map((i) => `${i.name}${i.quantity ? ` ${i.quantity}${i.unit}` : ''}`).join('・') || '不明'}`,
    `合計: ${yen(o.total)}`,
    ...(o.terms ? [`条件: ${o.terms.slice(0, 300)}`] : []),
    ...(o.notes ? [`備考: ${o.notes.slice(0, 300)}`] : []),
  ];
}

/**
 * 元の材料を引く関数を作る（{@link ProjectServiceDeps.sourceOf} に渡す）。
 *
 * @remarks 会社（テナント）で絞る（不変則 I-2）。顧客管理・販売の書類を使えない人には `null` を返す
 */
export function projectSourceOf(deps: ProjectSourceDeps) {
  const salesOk = async (who: ProjectViewer) => !!deps.sales && !!(await deps.sales.access(who.tenantId, who.userId).catch(() => null));
  return async (who: ProjectViewer, kind: ProjectSourceKind, id: string): Promise<ProjectSource | null> => {
    if (kind === 'sales-order') {
      if (!(await salesOk(who))) return null;
      const d = await deps.sales!.service.getOrder(who, id).catch(() => null);
      if (!d) return null;
      return { title: `受注 ${d.order.number}（${d.order.party.name || 'お客様不明'}）`, text: orderLines(d.order).join('\n') };
    }
    if (!deps.crm || !(await deps.crm.access(who.tenantId, who.userId).catch(() => null))) return null;
    const found = await deps.crm.deal(who, id).catch(() => null);
    if (!found) return null;
    const { deal, limited } = found;
    const lines = [
      `商談: ${deal.title}`,
      `お客様: ${deal.accountName || '不明'}`,
      `見込みの額: ${yen(deal.amount)}${deal.amountEstimated ? '（推定）' : ''}　まとまる見込みの時期: ${deal.expectedOn ?? '不明'}`,
      ...(deal.nextStep ? [`次の一手: ${deal.nextStep}`] : []),
    ];
    // 商談に結んだ受注があれば、品目と納期も添える（販売の書類を使える人だけ）
    const orderId = deal.orderIds[0];
    if (orderId && (await salesOk(who))) {
      const d = await deps.sales!.service.getOrder(who, orderId).catch(() => null);
      if (d) lines.push('', '結んだ受注:', ...orderLines(d.order));
    }
    return { title: `商談「${deal.title}」（${deal.accountName || 'お客様不明'}）`, text: lines.join('\n'), limited };
  };
}

/**
 * 意思決定支援への受け渡し（{@link ProjectServiceDeps.decisions} に渡す。第62.18.9節）。
 * 意思決定支援を使えない人には、理由の文で投げる。
 */
export function projectDecisionsFrom(service: DecisionService, access: Access) {
  return {
    start: async (who: ProjectViewer, topic: string): Promise<string> => {
      if (!(await access(who.tenantId, who.userId).catch(() => null))) throw new Error('意思決定支援は使えません（会社で切っているか、利用範囲の外です）');
      return (await service.start(who, { topic })).id;
    },
    outcome: async (who: ProjectViewer, id: string): Promise<{ status: string; verdict: string | null } | null> => {
      const d = await service.detail(who, id);
      return d ? { status: d.session.status, verdict: d.session.report?.verdict ?? null } : null;
    },
    /** 決めたことのうち、進める・見送るの別だけ（一言は渡さない。第43.20.4節） */
    choice: (who: ProjectViewer, id: string) => service.choiceFor(who, id),
  };
}

/**
 * 意思決定支援の「プロジェクトにする」に渡す口を作る（第43.20.4節）。頼んだ人の権限で計画の案を作る。
 *
 * @param service 使うときに引く（意思決定支援とプロジェクト管理は、互いに頼み合うため）
 */
export function decisionProjectsFrom(service: () => ProjectService, access: Access) {
  return {
    can: async (who: ProjectViewer): Promise<boolean> => !!(await access(who.tenantId, who.userId).catch(() => null)),
    async plan(who: ProjectViewer, request: string): Promise<{ projectId: string } | { error: string }> {
      const r = await service().planFromGoal(who, { request, answers: '（聞きたいことがあれば、確かめる作業として計画に入れてください）' });
      return r.status === 'created' ? { projectId: r.projectId } : { error: r.status === 'error' ? r.reason : '計画の案を作るのに足りないことがあります。プロジェクトの画面から作ってください' };
    },
  };
}

/** 人事の台帳の 1 人（協力者に結ぶのに要るところだけ。第62.19.1節）。 */
export interface ProjectStaff {
  id: string;
  name: string;
  /** 呼び名（空なら無い）。 */
  callName: string;
  email: string;
  /** M2Office の利用者（アカウントがあればメンバーにする）。 */
  userId: string | null;
  /** 辞めた日（辞めていなければ `null`）。 */
  leftOn: string | null;
}

/**
 * 人事の台帳から {@link ProjectStaff} を引く口を作る（第62.19.1節）。
 *
 * @remarks
 * 第30.4節 H-3 の例外として、名前・呼び名・メールアドレス・アカウントとの結び付け・退職日だけを渡す（経費の精算の口と同じ考え。第57.10節）。
 * 雇用形態・所属・給与・住所・電話は渡さない。人事・給与を使わない会社では空。事業主は除く。
 */
export function projectStaffFrom(
  hrStore: { listEmployees(tenantId: string): Promise<{ id: string; name: string; callName?: string; email: string; userId: string | null; leftOn: string | null; status: string; category: string }[]> },
  repo: { getTenantSettings(tenantId: string): Promise<{ hr: { enabled: boolean } }> },
): { list(tenantId: string): Promise<ProjectStaff[]> } {
  return {
    async list(tenantId) {
      if (!(await repo.getTenantSettings(tenantId)).hr.enabled) return [];
      return (await hrStore.listEmployees(tenantId)).filter((e) => e.category !== 'owner')
        .map((e) => ({ id: e.id, name: e.name, callName: e.callName ?? '', email: e.email, userId: e.userId, leftOn: e.leftOn }));
    },
  };
}

/** 会社で共有の名刺の 1 枚（協力者に結ぶのに要るところだけ）。 */
export interface ProjectCard {
  cardId: string;
  name: string;
  company: string;
  email: string;
}

/**
 * 会社で共有の名刺から、協力者に当たる 1 枚を引く口を作る（第62.19.1節）。名刺を使えない人には `null`。
 * メールアドレスで当て、無ければ名前と会社の名前がどちらも同じ 1 枚に当てる（名前だけでは同じ人を見分けられない）。
 */
export function projectCardsFrom(
  store: Pick<import('../cards/store.js').ContactStore, 'findByEmails' | 'findByNameCompany'>,
  access: Access,
): { find(who: ProjectViewer, q: { name: string; company: string; email: string }): Promise<ProjectCard | null> } {
  const of = (c: { id: string; name: string; company: string; emails: string[] }): ProjectCard => ({ cardId: c.id, name: c.name, company: c.company, email: c.emails[0] ?? '' });
  return {
    async find(who, q) {
      if (!(await access(who.tenantId, who.userId))) return null;
      if (q.email) {
        const hit = await store.findByEmails(who, 'company', [q.email.toLowerCase()]);
        if (hit[0]) return of(hit[0]);
      }
      if (q.name && q.company) {
        const hit = await store.findByNameCompany(who, 'company', q.name, q.company);
        if (hit.length === 1) return of(hit[0]!);
      }
      return null;
    },
  };
}
