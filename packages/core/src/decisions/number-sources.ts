/**
 * @file 決めたことの振り返りで読む数字を、それぞれの機能から取り出す（仕様書 第43.20.5節「M2Office が読める数字」）。
 *
 * どの口も、相談を始めた人のいまの権限で読む。返すのは会社全体の数だけで、お客様・取引先・会員の名前は返さない。
 */

import { CRM_REVIEW_MIN_CLOSED, type BkMonthResult, type DecisionNumberKey, type Project, type SalesParty } from '@m2office/shared';
import type { AccountingService } from '../accounting/service.js';
import type { CrmService } from '../crm/service.js';
import { inquiriesAccess } from '../inquiries/service.js';
import type { InquiryStore } from '../inquiries/store.js';
import { inventoryAccess } from '../inventory/service.js';
import type { InventoryStore } from '../inventory/store.js';
import { membersAccess } from '../members/service.js';
import type { MemberStore } from '../members/store.js';
import type { ProjectService } from '../projects/service.js';
import type { Repository } from '../repository/types.js';
import { salesDocsAccess } from '../sales-docs/service.js';
import { SALES_LIST_MAX, type SalesDocStore } from '../sales-docs/store.js';
import { webReviewAccess } from '../web-review/service.js';
import type { WebReviewStore } from '../web-review/store.js';
import type { DecisionBooksPort } from './books.js';
import { DecisionNumbers, monthRange, shiftMonth, type NumberSource } from './numbers.js';

/** 会計の月ごとの数字（締めた月だけ）。 */
export type BooksMonth = Pick<BkMonthResult, 'month' | 'sales' | 'gross' | 'operating' | 'cash'> & { fixed: number };

type Access = (tenantId: string, userId: string) => Promise<unknown>;

/** 数字を取り出すのに要るもの。まだ作っていない部品もあるので、使うときに引く。 */
export interface NumberSourceDeps {
  books: () => Pick<DecisionBooksPort, 'canView' | 'months'>;
  orders: () => { access: Access; list(tenantId: string): Promise<{ orderedOn: string | null; createdAt: string; total: number; cancelled: boolean; party?: SalesParty }[]> };
  crm: () => {
    access: Access;
    /** まとまった・まとまらなかった商談（見せる人を決めたお客様の分を除く） */
    closed(tenantId: string): Promise<{ month: string; won: boolean; amount: number | null }[]>;
    /** その月までの 3 か月の満足度の平均。答えが少なければ `null` */
    satisfaction(tenantId: string, month: string): Promise<number | null>;
  };
  inquiries: () => { access: Access; facets(tenantId: string): Promise<{ categories: string[] }>; monthRows(tenantId: string, from: string, to: string): Promise<{ category: string }[]> };
  inventory: () => {
    access: Access;
    listItems(tenantId: string): Promise<{ id: string; name: string; unit: string }[]>;
    usageByItem(tenantId: string, since: string, until: string): Promise<Map<string, number>>;
    listStock(tenantId: string, itemIds?: string[]): Promise<{ itemId: string; qty: number }[]>;
    listMoves(tenantId: string, q: { itemId?: string; since?: string; limit?: number }): Promise<{ kind: string; delta: number; createdAt: string }[]>;
  };
  members: () => { access: Access; memberCount(tenantId: string): Promise<number>; visitCount(tenantId: string, from: string, to: string): Promise<number> };
  web: () => { access: Access; get(tenantId: string, month: string): Promise<{ figures: { analytics: { users: { value: number | null }; inquiries: { value: number | null } } | null } } | null>; latest(tenantId: string): Promise<{ month: string } | null> };
  projects: () => {
    access: Access;
    list(who: { tenantId: string; userId: string }): Promise<{ project: Pick<Project, 'id' | 'name'> }[]>;
    detail(who: { tenantId: string; userId: string }, id: string): Promise<{ shortBy: number; alerts: { taskId: string }[] } | null>;
  };
}

/** 選択肢として AI に渡す品目の数。 */
const ITEMS_MAX = 200;
/** 在庫の動きを読む数（置き場が 1 度に返す上限）。 */
const MOVES_MAX = 2000;

const day = (iso: string): string => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);

/**
 * その月に、在庫が無くなった回数。いまの数から動きをさかのぼって、残りが 0 になった回数を数える。
 *
 * @param now いまの在庫の数
 * @param moves その月の始まりより後の動き（新しい順）
 */
export function countStockouts(now: number, moves: readonly { kind: string; delta: number; createdAt: string }[], from: string, to: string): number {
  let after = now;
  let n = 0;
  for (const m of moves) {
    // 場所の間の移動は、会社全体の数を変えない
    if (m.kind === 'transfer') continue;
    const before = after - m.delta;
    if (m.createdAt >= from && m.createdAt < to && before > 0 && after <= 0) n++;
    after = before;
  }
  return n;
}

/** すべての機能の口をまとめる。 */
export function decisionNumbers(deps: NumberSourceDeps): DecisionNumbers {
  const can = (get: () => { access: Access }) => async (who: { tenantId: string; userId: string }) => !!(await get().access(who.tenantId, who.userId));
  const books: NumberSource = {
    keys: ['books.sales', 'books.gross_rate', 'books.fixed', 'books.profit', 'books.cash'],
    canRead: (who) => deps.books().canView(who),
    lastMonth: async (who) => (await deps.books().months(who)).at(-1)?.month ?? null,
    async read(who, key, _param, month) {
      const r = (await deps.books().months(who)).find((x) => x.month === month);
      if (!r) return 'その月の帳簿がありません';
      if (key === 'books.gross_rate') return r.sales > 0 ? (r.gross / r.sales) * 100 : '売上の無い月です';
      return key === 'books.sales' ? r.sales : key === 'books.fixed' ? r.fixed : key === 'books.profit' ? r.operating : r.cash;
    },
  };
  const orders: NumberSource = {
    keys: ['orders.count', 'orders.amount'], canRead: can(deps.orders),
    async read(who, key, _param, month) {
      const list = (await deps.orders().list(who.tenantId)).filter((o) => !o.cancelled && (o.orderedOn ?? day(o.createdAt)).startsWith(month));
      return key === 'orders.count' ? list.length : list.reduce((n, o) => n + o.total, 0);
    },
  };
  const crm: NumberSource = {
    keys: ['crm.won_count', 'crm.won_amount', 'crm.win_rate', 'crm.satisfaction'], canRead: can(deps.crm),
    async read(who, key, _param, month) {
      if (key === 'crm.satisfaction') return await deps.crm().satisfaction(who.tenantId, month) ?? '満足度の答えが少なく、平均を出せません';
      const closed = await deps.crm().closed(who.tenantId);
      if (key === 'crm.win_rate') {
        const half = closed.filter((d) => d.month > shiftMonth(month, -6) && d.month <= month);
        return half.length >= CRM_REVIEW_MIN_CLOSED ? (half.filter((d) => d.won).length / half.length) * 100 : '終わった商談が少なく、割合を出せません';
      }
      const won = closed.filter((d) => d.won && d.month === month);
      if (key === 'crm.won_count') return won.length;
      const unknown = won.filter((d) => d.amount === null).length;
      return unknown ? `額の分からない商談が ${unknown} 件あり、合計を出せません` : won.reduce((n, d) => n + d.amount!, 0);
    },
  };
  const inquiries: NumberSource = {
    keys: ['inquiries.count', 'inquiries.complaints'], canRead: can(deps.inquiries),
    options: async (who) => (await deps.inquiries().facets(who.tenantId)).categories.map((c) => ({ id: c, name: c })),
    async read(who, key, param, month) {
      const { from, to } = monthRange(month);
      const rows = await deps.inquiries().monthRows(who.tenantId, from, to);
      return key === 'inquiries.complaints' ? rows.filter((r) => /苦情|クレーム/.test(r.category)).length : param ? rows.filter((r) => r.category === param).length : rows.length;
    },
  };
  const inventory: NumberSource = {
    keys: ['inventory.usage', 'inventory.stockouts'], canRead: can(deps.inventory),
    options: async (who) => (await deps.inventory().listItems(who.tenantId)).slice(0, ITEMS_MAX).map((i) => ({ id: i.id, name: i.unit ? `${i.name}（${i.unit}）` : i.name })),
    async read(who, key, param, month) {
      const { from, to } = monthRange(month);
      if (key === 'inventory.usage') return (await deps.inventory().usageByItem(who.tenantId, from, to)).get(param) ?? 0;
      const [stock, moves] = await Promise.all([deps.inventory().listStock(who.tenantId, [param]), deps.inventory().listMoves(who.tenantId, { itemId: param, since: from, limit: MOVES_MAX })]);
      if (moves.length >= MOVES_MAX) return '動きが多く、数えられませんでした';
      return countStockouts(stock.reduce((n, s) => n + s.qty, 0), moves, from, to);
    },
  };
  const members: NumberSource = {
    keys: ['members.count', 'members.visits'], canRead: can(deps.members),
    async read(who, key, _param, period) {
      if (key === 'members.count') return deps.members().memberCount(who.tenantId);
      const { from, to } = monthRange(period);
      return deps.members().visitCount(who.tenantId, from, to);
    },
  };
  const web: NumberSource = {
    keys: ['web.users', 'web.inquiries'], canRead: can(deps.web),
    lastMonth: async (who) => (await deps.web().latest(who.tenantId))?.month ?? null,
    async read(who, key, _param, month) {
      const a = (await deps.web().get(who.tenantId, month))?.figures.analytics;
      return (key === 'web.users' ? a?.users.value : a?.inquiries.value) ?? 'その月のアクセスの数字がありません';
    },
  };
  const projects: NumberSource = {
    keys: ['projects.short_days', 'projects.late_tasks'], canRead: can(deps.projects),
    options: async (who) => (await deps.projects().list(who)).map((p) => ({ id: p.project.id, name: p.project.name })),
    async read(who, key: DecisionNumberKey, param) {
      const d = await deps.projects().detail(who, param);
      if (!d) return 'プロジェクトが見つからないか、見られません';
      return key === 'projects.short_days' ? d.shortBy : new Set(d.alerts.map((a) => a.taskId)).size;
    },
  };
  return new DecisionNumbers([books, orders, crm, inquiries, inventory, members, web, projects]);
}

/** 数字の出どころの部品。 */
export interface NumberServices {
  accounting: AccountingService; orders: SalesDocStore; crm: CrmService; inquiries: InquiryStore; inventory: InventoryStore; members: MemberStore; web: WebReviewStore; projects: ProjectService;
}

/**
 * それぞれの機能の部品から、数字の口を作る（API とワーカーで同じものを使う）。
 *
 * @param get 使うときに引く（意思決定支援より後に作る部品があるため）
 */
export function decisionNumbersFrom(repo: Repository, get: () => NumberServices): DecisionNumbers {
  return decisionNumbers({
    books: () => get().accounting.decisionBooks,
    orders: () => ({ access: salesDocsAccess(repo), list: (t) => get().orders.listOrders(t, { limit: SALES_LIST_MAX }) }),
    crm: () => {
      const { crm } = get();
      return { access: (t, u) => crm.access(t, u), closed: (t) => crm.closedDeals(t), satisfaction: async (t, month) => await crm.surveys?.averageUntil(t, month) ?? null };
    },
    inquiries: () => { const s = get().inquiries; return { access: inquiriesAccess(repo), facets: (t) => s.facets(t), monthRows: (t, a, b) => s.monthRows(t, a, b) }; },
    inventory: () => {
      const s = get().inventory;
      return { access: inventoryAccess(repo), listItems: (t) => s.listItems(t), usageByItem: (t, a, b) => s.usageByItem(t, a, b), listStock: (t, ids) => s.listStock(t, ids), listMoves: (t, q) => s.listMoves(t, q) };
    },
    members: () => { const s = get().members; return { access: membersAccess(repo), memberCount: (t) => s.count(t), visitCount: (t, a, b) => s.visitCount(t, a, b) }; },
    web: () => { const s = get().web; return { access: webReviewAccess(repo), get: (t, m) => s.get(t, m), latest: (t) => s.latest(t) }; },
    projects: () => { const p = get().projects; return { access: (t, u) => p.access(t, u), list: (w) => p.list(w), detail: (w, id) => p.detail(w, id) }; },
  });
}
