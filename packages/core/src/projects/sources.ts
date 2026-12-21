/**
 * @file プロジェクトを作る元（顧客管理の商談・販売の受注）の材料を引く（仕様書 第62.18.8節。Q-630）。
 *
 * 依頼者がその画面で見られるものだけを引く（利用範囲の外なら `null`）。お客様・品目・額・納期を、計画の案に渡す文にする。
 * 商談や受注の中身は書き換えない。意思決定支援への受け渡し（第62.18.9節）の口もここで作る。
 */

import type { ProjectSourceKind, SalesOrder } from '@m2office/shared';
import type { CrmService } from '../crm/service.js';
import type { SalesDocService } from '../sales-docs/service.js';
import type { DecisionService } from '../decisions/service.js';
import type { ProjectServiceDeps, ProjectViewer } from './service.js';

type Access = (tenantId: string, userId: string) => Promise<unknown>;

/** 元を引くのに使うサービス（持っていないものは渡さない）。 */
export interface ProjectSourceDeps {
  crm?: CrmService;
  sales?: { service: SalesDocService; access: Access };
}

const yen = (n: number | null) => (n === null ? '不明' : `${n.toLocaleString('ja-JP')} 円`);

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
  return async (who: ProjectViewer, kind: ProjectSourceKind, id: string): Promise<{ title: string; text: string } | null> => {
    if (kind === 'sales-order') {
      if (!(await salesOk(who))) return null;
      const d = await deps.sales!.service.getOrder(who, id).catch(() => null);
      if (!d) return null;
      return { title: `受注 ${d.order.number}（${d.order.party.name || 'お客様不明'}）`, text: orderLines(d.order).join('\n') };
    }
    if (!deps.crm || !(await deps.crm.access(who.tenantId, who.userId).catch(() => null))) return null;
    const deal = (await deps.crm.deals(who).catch(() => null))?.deals.find((d) => d.id === id);
    if (!deal) return null;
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
    return { title: `商談「${deal.title}」（${deal.accountName || 'お客様不明'}）`, text: lines.join('\n') };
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
  };
}
