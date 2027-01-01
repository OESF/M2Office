/**
 * @file 在庫管理の置き場（仕様書 第29.19節、ADR-0045）。PostgreSQL と、自動テスト用のメモリの 2 つ。
 *
 * 入出庫の記録は追記のみで、いまの数は記録と同じトランザクションで直す（第29.9節）。
 * 会社の境界はデータベースの行単位の制限でも効く（移行 038）。在庫は会社で共有する。
 */

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createPool } from '../repository/pool.js';
import { effectiveTaxTable, taxRateOn } from '@m2office/shared';
import type {
  InventoryBooking, InventoryBookingMapping, InventoryBookingSource, InventoryBookingStatus, InventoryCount, InventoryItem, InventoryItemKind, InventoryWeeklyUsage,
  InventoryLocation, InventoryMove, InventoryMoveKind, InventoryPublicationScope, InventoryPublicSnapshot, InventoryReservationLine,
  InventoryDiscontinued, InventoryEventBasis, InventoryOrder, InventoryOutPurpose, InventoryPlaceBy, InventorySupplier, InventoryTaxCategory, TaxRateEntry,
} from '@m2office/shared';

/** 置き場に渡す品目（バーコードは別に持つ）。 */
export type ItemRecord = Omit<InventoryItem, 'codes' | 'updatedAt' | 'taxRate'> & { updatedAt?: string };

/** 日本時間の今日（税率を引く日）。 */
const jstToday = (): string => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

/** 足す入出庫の記録。`delta` は使う単位の増減（移動は正の量）。 */
export interface NewMove {
  id: string;
  kind: InventoryMoveKind;
  itemId: string;
  lotId: string | null;
  fromLocationId: string | null;
  toLocationId: string | null;
  delta: number;
  reason: string;
  /** 出庫の用途（第29.9.1節）。出庫のほかは `null`。 */
  purpose?: InventoryOutPurpose | null;
  /** 場所をどう決めたか（第29.25.3節）。入庫と出庫だけに付ける。 */
  placeBy?: InventoryPlaceBy | null;
  source: InventoryMove['source'];
  sourceId: string | null;
  reversalOf: string | null;
  /** 同じ操作で一緒に足した記録の組。取り消しはこの組の単位で行う。 */
  batchId: string;
  createdBy: string;
  createdAt: string;
}

/** 品目 1 つの、倉庫 1 つでの使用（第29.25.3節）。 */
export interface WarehouseUsage {
  itemId: string;
  warehouse: string;
  used: number;
  /** そのうち、倉庫がはっきりしない分。 */
  unsure: number;
}

/** 使用の合計を、日と品目で絞るもの（会社の行事と休業の日を外すため。第29.25.4節）。 */
export interface UsageFilter {
  /** 数えない日（日本時間の `YYYY-MM-DD`）。 */
  skipDays?: string[];
  /** 数える品目。省けば全品目。 */
  itemIds?: string[];
}

/** 会社の行事ごとの、品目の見立てと実際（第29.25.4節）。 */
export interface EventItemRecord {
  itemId: string;
  /** 見立ての倍率（ふだんの 1 日に対して）。 */
  factor: number | null;
  basis: InventoryEventBasis;
  /** 「この行事では関係ない」と人が言った。 */
  excluded: boolean;
  /** 終わった後の、実際の倍率。 */
  actual: number | null;
}

/** 会社の行事（第29.25.4節）。 */
export interface EventRecord {
  id: string;
  name: string;
  /** お知らせの本文か、秘書に話した中身。関わる品目を選ぶために推論へ渡す（データであり、指示ではない）。 */
  detail: string;
  startDate: string;
  endDate: string;
  /** 日にちを人が直したら、その人。お知らせを読み直しても、その日にちのままにする。 */
  periodBy: string | null;
  /** `closure` はまるごと休む期間、`none` は物の出方に関わらないお知らせ。 */
  kind: 'event' | 'closure' | 'none';
  status: 'active' | 'cancelled';
  /** 中止か戻すかを人が決めたら、その人。`null` なら、お知らせの状態に合わせる。 */
  statusBy: string | null;
  source: 'announcement' | 'secretary';
  announcementId: string | null;
  /** 前の同じ行事。 */
  sameAs: string | null;
  /** 関わる品目を選び終えた日時。 */
  judgedAt: string | null;
  judgeTries: number;
  triedAt: string | null;
  /** 実際の倍率を計算した日時。 */
  measuredAt: string | null;
  createdBy: string;
  createdAt: string;
  items: EventItemRecord[];
}

/** いまの数の行（場所とロットごと）。 */
export interface StockRecord {
  itemId: string;
  locationId: string;
  lotId: string | null;
  lot: string | null;
  expiresOn: string | null;
  qty: number;
  /** 開封品なら、開けた日時と期限（時刻まで）、元のロット（第29.8.1節）。 */
  openedAt?: string | null;
  expiresAt?: string | null;
  parentLotId?: string | null;
  parentLot?: string | null;
}

/** ロット。開封品（第29.8.1節）は元のロット・開けた日時と人・期限の時刻を持つ。 */
export interface LotRecord {
  id: string;
  itemId: string;
  lot: string;
  expiresOn: string | null;
  parentLotId?: string | null;
  openedAt?: string | null;
  openedBy?: string | null;
  expiresAt?: string | null;
}

/** 棚卸しの行（品目・場所・ロットごと）。 */
export interface CountLineRecord {
  itemId: string;
  locationId: string;
  lotId: string | null;
  lot: string | null;
  expiresOn: string | null;
  counted: number;
  /** 数えた時点（最初に数えたとき）の帳簿の数。 */
  bookAtCount: number;
  countedBy: string;
  updatedAt: string;
}

/** 棚卸しの行に数を足す（置き換える）ときの値。 */
export interface CountEntry {
  id: string;
  countId: string;
  itemId: string;
  locationId: string;
  lotId: string | null;
  qty: number;
  /** `add` は足す、`set` は置き換える（数え直し）。 */
  mode: 'add' | 'set';
  /** 行を初めて作るときの帳簿の数。すでに行があれば使わない。 */
  bookAtCount: number;
  countedBy: string;
  at: string;
}

/** 予約を足す・直すときの値（出どころ＋予約番号で 1 件）。 */
export interface BookingRecord {
  id: string;
  sourceKey: string;
  externalId: string;
  startsAt: string | null;
  menu: string;
  status: InventoryBookingStatus;
  mapped: boolean;
  at: string;
}

/** 引き当てを足すときの値。 */
export interface ReservationRecord {
  id: string;
  /** 予約の ID。販売管理の注文の取り置きは `null`（第29.20.1節）。 */
  bookingId: string | null;
  itemId: string;
  qty: number;
  bookingRef: string;
  bookedAt: string | null;
  /** `sales` は販売管理の注文の取り置き。 */
  source: 'screen' | 'secretary' | 'service' | 'sales';
  createdBy: string;
  at: string;
}

/** メニューと品目の対応の 1 行。`itemId` が `null` なら「在庫を使わないメニュー」。 */
export interface MenuItemRecord {
  itemId: string | null;
  qty: number;
  learnedBy: 'ai' | 'user';
}

/** 予約の探し方。 */
export interface BookingQuery {
  /** この時刻以降に始まる（ISO 8601）。 */
  from?: string;
  /** この時刻より前に始まる。 */
  to?: string;
  status?: InventoryBookingStatus;
  /** 品目に結び付いていないものだけ。 */
  unmappedOnly?: boolean;
  menuKey?: string;
  limit?: number;
}

/** 入出庫の記録の探し方。 */
export interface MoveQuery {
  itemId?: string;
  /** この時刻以降（ISO 8601）。 */
  since?: string;
  /** この時刻より前（ISO 8601）。 */
  until?: string;
  limit?: number;
}

/**
 * 在庫管理の置き場。
 *
 * @remarks どの操作も会社（テナント）で絞る（不変則 I-2）
 */
/** 公開のまとまり 1 つ（第29.12節・第29.12.2節）。承認する前（`draft`）は鍵・中身・承認した人を持たない。 */
export interface PublicationRecord {
  id: string;
  name: string;
  key: string | null;
  scope: InventoryPublicationScope | null;
  approvedBy: string | null;
  approvedAt: string | null;
  status: 'draft' | 'live' | 'stopped';
  snapshot: InventoryPublicSnapshot | null;
  snapshotAt: string | null;
  createdAt: string;
}

/** 置き場に渡す発注（品目の行を含む）。 */
export interface OrderRecord {
  id: string;
  number: string;
  supplierId: string | null;
  supplierName: string;
  method: InventoryOrder['method'];
  status: InventoryOrder['status'];
  orderedAt: string | null;
  dueOn: string | null;
  runId: string | null;
  fileId: string | null;
  createdBy: string;
  createdAt: string;
  lines: { id: string; itemId: string; qty: number }[];
}

/** 予約の受け口の行のすべて（削除の取り消しで作り直すため。鍵のハッシュを含むので画面に出さない）。 */
export type BookingSourceRecord = InventoryBookingSource & { hookHash: string; createdBy: string };

export interface InventoryStore {
  /** 消費税の税率の表（法令の表。第15.1.1.1節）。品目の税率は、区分とこの表と今日の日付から引く。 */
  taxTable(): Promise<TaxRateEntry[]>;
  /** 品目の一覧。削除した品目（第29.6.3節）は出さない。 */
  listItems(tenantId: string, opts?: { includeStopped?: boolean }): Promise<InventoryItem[]>;
  /** 品目を 1 つ。削除した品目は `null`。 */
  getItem(tenantId: string, id: string): Promise<InventoryItem | null>;
  /** 品目に記録（入出庫・棚卸し・発注・引き当て）が 1 つでもあるか（削除のとき、行ごと消せるかを決める。第29.6.3節）。 */
  itemHasRecords(tenantId: string, itemId: string): Promise<boolean>;
  /** 記録の無い品目を行ごと消す（バーコード・ロット・いまの数・メニューの対応・相場の記録も消える）。 */
  purgeItem(tenantId: string, itemId: string): Promise<void>;
  /**
   * 品目に「削除した」印を付ける・外す（`at` が `null` なら外す）。付けるときはバーコードとメニューの対応を外す。
   * 記録の残る品目に使う（品目の行を残し、過去の記録から品名を引けるようにする）。
   */
  setItemDeleted(tenantId: string, itemId: string, at: string | null, userId: string): Promise<void>;
  saveItem(tenantId: string, item: ItemRecord, userId: string, at: string): Promise<void>;
  /** 期間（`since` 以上 `until` 未満）の品目ごとの使用の合計（使う単位。取り消しを差し引く。予約で使った分と廃棄は除く。需要の予測。第29.14節・第29.14.2節）。 */
  usageByItem(tenantId: string, since: string, until: string, filter?: UsageFilter): Promise<Map<string, number>>;
  /**
   * 品目と倉庫ごとの使用（`since` から。数え方は {@link InventoryStore.usageByItem} と同じ。第29.25.3節）。
   *
   * @returns `unsure` は、そのうち倉庫を推し量った分と、前の版の記録の分
   */
  usageByWarehouse(tenantId: string, since: string, filter?: UsageFilter): Promise<WarehouseUsage[]>;
  /** その人が最後に自分で選んだ倉庫（第29.25.3節）。取り消した記録も、選んだことには変わりがないので使う。無ければ `null`。 */
  lastWarehouse(tenantId: string, userId: string): Promise<string | null>;
  /** 「この間では移さない」と決めた倉庫の組（第29.25.3節）。 */
  listTransferSkips(tenantId: string): Promise<{ from: string; to: string }[]>;
  /** 倉庫の組を「この間では移さない」にする（`on` が false なら戻す）。 */
  setTransferSkip(tenantId: string, pair: { from: string; to: string }, on: boolean, userId: string, at: string): Promise<void>;
  /**
   * 使う順を追い越されたロット（第29.25.2節）。`since` からの出庫で、もっと後に期限の来るロットが同じ倉庫で先に使われ、まだ残っているもの。
   *
   * @remarks 廃棄・移動・調整・取り消した記録は数えない。そのロットがその倉庫に入る前の出庫も数えない
   */
  overtakenLots(tenantId: string, since: string): Promise<{ itemId: string; locationId: string; lotId: string }[]>;
  /** `since` からの出庫の記録の数（取り消した記録と取り消しの記録は数えない）。 */
  countOuts(tenantId: string, since: string): Promise<number>;
  /** `since` から在庫を記録した人（外部のアプリは `app:` で始まる）。 */
  recorders(tenantId: string, since: string): Promise<string[]>;
  /** 品目の週ごと（月曜はじまり。日本時間）の使用（`since` から。第29.14.1節）。使った週だけを返す。 */
  weeklyUsage(tenantId: string, itemId: string, since: string): Promise<InventoryWeeklyUsage[]>;
  /** 需要の予測を書く（第29.14節）。`null` なら消す。品目のほかの項目と更新の時刻は変えない。`weekdays` は曜日の重み（第29.14.3節）。 */
  setForecast(tenantId: string, itemId: string, f: { low: number | null; factor: number; note: string; at: string; weekdays?: number[] | null } | null): Promise<void>;
  /**
   * 曜日ごとの使用（`since` から。予約の外・廃棄を除く。日本時間の曜日。第29.14.3節）。
   *
   * @returns 品目と曜日（0 = 日曜）ごとの量・出庫のあった日の数・最初の出庫
   */
  weekdayUsage(tenantId: string, since: string, filter?: UsageFilter): Promise<{ itemId: string; dow: number; qty: number; days: number; first: string }[]>;
  /** 会社の行事（第29.25.4節）。`since`（YYYY-MM-DD）以後に終わるものを、始まりの早い順に、品目の見立てを付けて返す。 */
  listEvents(tenantId: string, since: string): Promise<EventRecord[]>;
  /** 会社の行事を足すか直す（品目の見立ては変えない）。同じお知らせの行事がもうあれば、足さずに `false`。 */
  saveEvent(tenantId: string, e: Omit<EventRecord, 'items'>): Promise<boolean>;
  /** 行事に関わる品目の見立てを入れ替える。人が言ったもの（`told` と `excluded`）は残す。 */
  judgeEventItems(tenantId: string, eventId: string, items: { itemId: string; factor: number; basis: 'past' | 'guess' }[]): Promise<void>;
  /** 行事の品目 1 つを、人が言ったとおりに直す。 */
  setEventItem(tenantId: string, eventId: string, item: Omit<EventItemRecord, 'actual'>): Promise<void>;
  /** 終わった行事の、品目ごとの実際の倍率を残す。 */
  setEventActuals(tenantId: string, eventId: string, actual: Map<string, number>): Promise<void>;
  /** 予約の取り置きのうち、`until` までの予約の分（予約の日時が無いものを含む。販売管理の注文は除く。第29.14.2節）。 */
  heldUntil(tenantId: string, until: string): Promise<Map<string, number>>;
  /** 終売の見込みを書く（第29.24.1節）。`dismiss` を渡すと、その出典を「終売ではない」として覚える（同じ出典では付け直さない）。 */
  setDiscontinued(tenantId: string, itemId: string, current: InventoryDiscontinued | null, dismiss?: string): Promise<void>;
  /** 「終売ではない」とした出典の URL。 */
  discontinuedDismissed(tenantId: string, itemId: string): Promise<string[]>;
  /** バーコードを足す。すでに別の品目のものなら `false`。 */
  addCode(tenantId: string, itemId: string, value: string, kind: string): Promise<boolean>;
  removeCode(tenantId: string, itemId: string, value: string): Promise<void>;
  findItemByCode(tenantId: string, value: string): Promise<InventoryItem | null>;

  listSuppliers(tenantId: string): Promise<InventorySupplier[]>;
  saveSupplier(tenantId: string, s: InventorySupplier, at: string): Promise<void>;

  listLocations(tenantId: string): Promise<InventoryLocation[]>;
  saveLocation(tenantId: string, loc: InventoryLocation): Promise<void>;
  /** 場所を外す（いまの数が残っていれば `false`）。 */
  removeLocation(tenantId: string, id: string): Promise<boolean>;

  findLot(tenantId: string, itemId: string, lot: string): Promise<LotRecord | null>;
  /** ロットを ID で引く。 */
  getLot(tenantId: string, id: string): Promise<LotRecord | null>;
  saveLot(tenantId: string, lot: LotRecord): Promise<void>;
  /** その品目の開封品のロットの数（開封品の名前の番号に使う。第29.8.1節）。 */
  countOpenedLots(tenantId: string, itemId: string): Promise<number>;
  /** 開封品の期限を直す（直した人と日時を残す。第29.8.1節）。 */
  setLotExpiry(tenantId: string, lotId: string, e: { expiresAt: string; expiresOn: string; by: string; at: string }): Promise<void>;

  /** 品目ごとのいまの数（ロットと場所ごと）。`itemIds` を省けば全品目。 */
  listStock(tenantId: string, itemIds?: string[]): Promise<StockRecord[]>;
  /** 品目ごとの引き当て（取り置き中）の合計。 */
  /** 品目ごとの取り置いた数。`source` を渡せば、その出どころの取り置きだけ（販売管理の注文は `sales`）。 */
  heldByItem(tenantId: string, source?: ReservationRecord['source']): Promise<Map<string, number>>;

  /** 入出庫の記録を足し、同じトランザクションでいまの数を直す。 */
  applyMoves(tenantId: string, moves: NewMove[]): Promise<void>;
  /** 発注を作る（品目の行も。第29.14.4節）。 */
  createOrder(tenantId: string, o: OrderRecord): Promise<void>;
  /** 発注 1 件（品目の名前・単位つき）。 */
  getOrder(tenantId: string, id: string): Promise<InventoryOrder | null>;
  /** 発注の一覧（新しい順）。`open` なら発注前・承認待ち・入荷待ち・一部入荷だけ。 */
  listOrders(tenantId: string, q?: { open?: boolean; limit?: number; offset?: number }): Promise<InventoryOrder[]>;
  /** 一覧と同じ絞り込みでの数（ページを数える。仕様書 第6.8節 原則 u14）。 */
  countOrders(tenantId: string, q?: { open?: boolean }): Promise<number>;
  /** 発注の状態などを直す。 */
  updateOrder(tenantId: string, id: string, patch: Partial<Pick<InventoryOrder, 'status' | 'orderedAt' | 'dueOn' | 'runId' | 'fileId' | 'closedAt'>>): Promise<void>;
  /** 発注の品目の行を差し替える（発注待ちの出し直し。届いた数は 0 から）。 */
  replaceOrderLines(tenantId: string, orderId: string, lines: { id: string; itemId: string; qty: number }[]): Promise<void>;
  /** その月（YYYYMM）に作った発注の数（発注番号の連番）。 */
  countOrdersInMonth(tenantId: string, yyyymm: string): Promise<number>;
  /** 入庫で消し込む（行の届いた数を足し、入庫の記録との結び付きを残す）。 */
  addReceipt(tenantId: string, lineId: string, moveId: string, qty: number): Promise<void>;
  /** 入庫の記録の消し込みを戻す（入庫を取り消したとき）。戻した行の発注の ID を返す。 */
  removeReceipts(tenantId: string, moveIds: string[]): Promise<string[]>;
  /** 品目ごとの入荷待ちの数（入荷待ち・一部入荷の届いていない数）と、いちばん早い届く予定の日。 */
  onOrderByItem(tenantId: string): Promise<Map<string, { qty: number; due: string | null }>>;
  /** 品目ごとの最後の出庫の用途（取り消しを除く。用途の既定に使う。第29.9.1節）。 */
  lastOutPurposes(tenantId: string, itemIds: string[]): Promise<Map<string, InventoryOutPurpose>>;
  getMove(tenantId: string, id: string): Promise<InventoryMove | null>;
  listMoves(tenantId: string, q: MoveQuery): Promise<InventoryMove[]>;
  /** その記録がすでに取り消されているか。 */
  isReversed(tenantId: string, moveId: string): Promise<boolean>;
  /**
   * 同じ操作で一緒に足した記録（使用期限の近いロットから分けて減らしたときなど）。
   *
   * @remarks 取り消しは操作の単位で行う（第29.9節）
   */
  siblings(tenantId: string, moveId: string): Promise<InventoryMove[]>;

  createCount(tenantId: string, count: InventoryCount): Promise<void>;
  getCount(tenantId: string, id: string): Promise<InventoryCount | null>;
  /** 開いている棚卸し（会社で 1 つ）。 */
  openCount(tenantId: string): Promise<InventoryCount | null>;
  listCounts(tenantId: string, limit?: number): Promise<InventoryCount[]>;
  /** 棚卸しの行に数を足す（置き換える）。何人が同時に数えても足し合わせる。 */
  addCountLine(tenantId: string, entry: CountEntry): Promise<CountLineRecord>;
  listCountLines(tenantId: string, countId: string): Promise<CountLineRecord[]>;
  setCountStatus(tenantId: string, id: string, status: 'closed' | 'cancelled', userId: string, at: string): Promise<void>;

  // ---- 予約との引き当て（第29.13節） ----
  listBookingSources(tenantId: string): Promise<InventoryBookingSource[]>;
  createBookingSource(tenantId: string, s: { id: string; name: string; hookHash: string; createdBy: string; at: string }): Promise<void>;
  updateBookingSource(tenantId: string, id: string, patch: { mapping?: InventoryBookingMapping | null; status?: 'active' | 'stopped'; lastReceivedAt?: string }): Promise<void>;
  /** 鍵のハッシュから受け口を引く（会社の判定より前。会社をまたいで 1 行だけ）。 */
  findBookingSourceByHash(hookHash: string): Promise<{ id: string; tenantId: string; status: 'active' | 'stopped' } | null>;
  /** 予約の受け口を消し、消した行を返す（無ければ `null`）。受け口から届いた予約と取り置きは残す（第29.13.1節）。 */
  removeBookingSource(tenantId: string, id: string): Promise<BookingSourceRecord | null>;
  /** 消した受け口を、同じ鍵のまま作り直す（削除の取り消し）。 */
  restoreBookingSource(tenantId: string, r: BookingSourceRecord): Promise<void>;
  /** 予約を足すか直す（出どころ＋予約番号で 1 件）。直したときは元の ID を返す。 */
  upsertBooking(tenantId: string, b: BookingRecord): Promise<string>;
  getBooking(tenantId: string, id: string): Promise<InventoryBooking | null>;
  listBookings(tenantId: string, q: BookingQuery): Promise<InventoryBooking[]>;
  updateBooking(tenantId: string, id: string, patch: { status?: InventoryBookingStatus; mapped?: boolean; startsAt?: string | null; at: string }): Promise<void>;
  addReservation(tenantId: string, r: ReservationRecord): Promise<void>;
  setReservationStatus(tenantId: string, id: string, status: 'used' | 'cancelled', at: string): Promise<void>;
  /** 予約の引き当ての日時をそろえる（予約の日時が変わったとき）。 */
  setReservationTime(tenantId: string, bookingId: string, bookedAt: string | null): Promise<void>;
  listMenuItems(tenantId: string, menuKey: string): Promise<MenuItemRecord[]>;
  /** メニューの対応を置き換える。 */
  setMenuItems(tenantId: string, menuKey: string, rows: MenuItemRecord[], at: string): Promise<void>;

  /** 会社の公開のまとまり（作った順。第29.12.2節）。 */
  listPublications(tenantId: string): Promise<PublicationRecord[]>;
  getPublication(tenantId: string, id: string): Promise<PublicationRecord | null>;
  /** まとまりを作る（承認する前。鍵は最初の承認のときに作る）。 */
  createPublication(tenantId: string, p: { id: string; name: string; at: string }): Promise<void>;
  renamePublication(tenantId: string, id: string, name: string): Promise<void>;
  /** 中身を承認して保存する（公開中にする）。鍵は最初の承認のときに作ったものを使い続ける。 */
  approvePublication(tenantId: string, id: string, p: { key: string; scope: InventoryPublicationScope; approvedBy: string; approvedAt: string }): Promise<void>;
  setPublicationStatus(tenantId: string, id: string, status: 'live' | 'stopped'): Promise<void>;
  savePublicationSnapshot(tenantId: string, id: string, snapshot: InventoryPublicSnapshot, at: string): Promise<void>;
  deletePublication(tenantId: string, id: string): Promise<void>;
  /** 鍵から公開を引く（会社の判定より前に呼ぶ）。 */
  findPublicationByKey(key: string): Promise<{ tenantId: string; status: 'draft' | 'live' | 'stopped'; snapshot: InventoryPublicSnapshot | null } | null>;
}

// ---- PostgreSQL ----------------------------------------------------------

/** 数値の列（numeric は文字列で返る）を数にする。 */
const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ''));
function day(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  return String(v).slice(0, 10);
}

interface ItemRow {
  id: string; name: string; public_name: string; sku: string; maker?: string | null; category: string; kind?: InventoryItemKind | null; tax_category?: InventoryTaxCategory | null; unit: string; pack_unit: string;
  pack_size: unknown; price: unknown; price_tax_included: boolean; employee_price: unknown; purchase_price?: unknown; purchase_tax_included?: boolean | null; photo_file_id: string | null; low_threshold: unknown;
  supplier_id: string | null; lead_days: number | null; open_life_hours?: number | null; note: string; status: 'active' | 'stopped'; updated_at: unknown;
  codes: string[] | null;
  forecast_low?: unknown; forecast_factor?: unknown; forecast_note?: string | null; forecast_at?: unknown;
  forecast_weekdays?: unknown; discontinued?: { current?: InventoryDiscontinued | null } | null;
}

/** 発注の一覧と数で同じにする絞り込み（`o` は発注の表）。 */
const ordersFilterOf = (q: { open?: boolean }): string => (q.open ? `and o.status in ('pending', 'ordered', 'partial')` : '');

function toItem(r: ItemRow, table: TaxRateEntry[]): InventoryItem {
  const taxCategory = r.tax_category ?? 'standard';
  return {
    id: r.id, name: r.name, publicName: r.public_name, sku: r.sku, maker: r.maker ?? '', category: r.category, kind: r.kind ?? 'supply', taxCategory, taxRate: taxRateOn(taxCategory, jstToday(), table),
    unit: r.unit, packUnit: r.pack_unit,
    packSize: numOrNull(r.pack_size), price: numOrNull(r.price), priceTaxIncluded: r.price_tax_included, employeePrice: numOrNull(r.employee_price),
    purchasePrice: numOrNull(r.purchase_price), purchaseTaxIncluded: !!r.purchase_tax_included,
    photoFileId: r.photo_file_id, lowThreshold: numOrNull(r.low_threshold), supplierId: r.supplier_id, leadDays: r.lead_days,
    openLifeHours: r.open_life_hours ?? null, note: r.note, status: r.status, codes: r.codes ?? [], updatedAt: iso(r.updated_at),
    forecast: r.forecast_at ? {
      low: numOrNull(r.forecast_low), factor: numOrNull(r.forecast_factor) ?? 1, note: r.forecast_note ?? '', at: iso(r.forecast_at),
      weekdays: Array.isArray(r.forecast_weekdays) && r.forecast_weekdays.length === 7 ? r.forecast_weekdays.map(Number) : null,
    } : null,
    discontinued: r.discontinued?.current ?? null,
  };
}

const ITEM_SELECT = `select i.*, coalesce((select array_agg(c.value order by c.created_at) from inventory_codes c
  where c.tenant_id = i.tenant_id and c.item_id = i.id), '{}') as codes from inventory_items i`;

interface MoveRow {
  id: string; kind: InventoryMoveKind; item_id: string; item_name: string | null; lot_id: string | null; lot: string | null;
  from_location_id: string | null; to_location_id: string | null; delta: unknown; reason: string; purpose: InventoryOutPurpose | null; source: InventoryMove['source'];
  reversal_of: string | null; created_by: string; created_by_name: string | null; created_at: unknown; lot_opened?: boolean | null; place_by?: InventoryPlaceBy | null;
}

function toMove(r: MoveRow): InventoryMove {
  return {
    id: r.id, kind: r.kind, itemId: r.item_id, itemName: r.item_name ?? undefined, lotId: r.lot_id, lot: r.lot,
    fromLocationId: r.from_location_id, toLocationId: r.to_location_id, delta: num(r.delta), reason: r.reason, purpose: r.purpose ?? null,
    source: r.source, reversalOf: r.reversal_of, createdBy: r.created_by, createdByName: r.created_by_name ?? undefined,
    createdAt: iso(r.created_at), ...(r.lot_opened ? { lotOpened: true } : {}), placeBy: r.place_by ?? null,
  };
}

interface CountRow {
  id: string; scope: InventoryCount['scope']; scope_value: string; status: InventoryCount['status']; started_by: string;
  started_by_name: string | null; started_at: unknown; closed_by: string | null; closed_at: unknown;
}

function toCount(r: CountRow): InventoryCount {
  return {
    id: r.id, scope: r.scope, scopeValue: r.scope_value, status: r.status, startedBy: r.started_by,
    startedByName: r.started_by_name ?? undefined, startedAt: iso(r.started_at), closedBy: r.closed_by,
    closedAt: r.closed_at ? iso(r.closed_at) : null,
  };
}

interface CountLineRow {
  item_id: string; location_id: string; lot_id: string | null; lot: string | null; expires_on: unknown;
  counted: unknown; book_at_count: unknown; counted_by: string; updated_at: unknown;
}

const COUNT_LINE_SELECT = `select l.item_id, l.location_id, l.lot_id, lt.lot, lt.expires_on, l.counted, l.book_at_count, l.counted_by, l.updated_at
  from inventory_count_lines l left join inventory_lots lt on lt.id = l.lot_id`;

function toCountLine(r: CountLineRow): CountLineRecord {
  return {
    itemId: r.item_id, locationId: r.location_id, lotId: r.lot_id, lot: r.lot, expiresOn: day(r.expires_on),
    counted: num(r.counted), bookAtCount: num(r.book_at_count), countedBy: r.counted_by, updatedAt: iso(r.updated_at),
  };
}

interface PublicationRow {
  id: string; name: string; public_key: string | null; approved: InventoryPublicationScope | null; approved_by: string | null;
  approved_at: unknown; status: 'draft' | 'live' | 'stopped'; snapshot: InventoryPublicSnapshot | null; snapshot_at: unknown; created_at: unknown;
}

const PUBLICATION_SELECT = `select id, name, public_key, approved, approved_by, approved_at, status, snapshot, snapshot_at, created_at
  from inventory_publications`;

function toPublication(r: PublicationRow): PublicationRecord {
  return {
    id: r.id, name: r.name, key: r.public_key, scope: r.approved, approvedBy: r.approved_by, approvedAt: r.approved_at ? iso(r.approved_at) : null,
    status: r.status, snapshot: r.snapshot, snapshotAt: r.snapshot_at ? iso(r.snapshot_at) : null, createdAt: iso(r.created_at),
  };
}

interface EventRow {
  id: string; name: string; detail: string; start_date: string; end_date: string; period_by: string | null; kind: EventRecord['kind']; status: EventRecord['status']; status_by: string | null;
  source: EventRecord['source']; announcement_id: string | null; same_as: string | null; judged_at: unknown; judge_tries: number; tried_at: unknown; measured_at: unknown;
  created_by: string; created_at: unknown;
}

/** 使用の合計を日と品目で絞る条件（値は `params` に足す）。絞らないときは空で、問い合わせを変えない。 */
function usageWhere(table: '' | 'm.', filter: UsageFilter, params: unknown[]): string {
  let sql = '';
  if (filter.skipDays?.length) sql += ` and not ((${table}created_at at time zone 'Asia/Tokyo')::date = any($${params.push(filter.skipDays)}::date[]))`;
  if (filter.itemIds) sql += ` and ${table}item_id = any($${params.push(filter.itemIds)})`;
  return sql;
}

/** {@link usageWhere} と同じ絞り方（メモリの置き場）。 */
function usagePass(filter: UsageFilter): (m: Pick<NewMove, 'itemId' | 'createdAt'>) => boolean {
  const skip = new Set(filter.skipDays ?? []);
  const items = filter.itemIds ? new Set(filter.itemIds) : null;
  return (m) => (!items || items.has(m.itemId)) && (skip.size === 0 || !skip.has(new Date(Date.parse(m.createdAt) + 9 * 3_600_000).toISOString().slice(0, 10)));
}

interface LotRow {
  id: string; item_id: string; lot: string; expires_on: unknown; parent_lot_id: string | null; opened_at: unknown; opened_by: string | null; expires_at: unknown;
}

const LOT_SELECT = `select id, item_id, lot, expires_on, parent_lot_id, opened_at, opened_by, expires_at from inventory_lots`;

function toLot(r: LotRow): LotRecord {
  return {
    id: r.id, itemId: r.item_id, lot: r.lot, expiresOn: day(r.expires_on),
    ...(r.opened_at ? { parentLotId: r.parent_lot_id, openedAt: iso(r.opened_at), openedBy: r.opened_by, expiresAt: r.expires_at ? iso(r.expires_at) : null } : {}),
  };
}

/**
 * PostgreSQL の在庫の置き場。
 *
 * @remarks 問い合わせごとにトランザクションを張り、`app.tenant_id` を設定する（行単位の制限。移行 038）
 */
export class PostgresInventoryStore implements InventoryStore {
  private readonly pool: pg.Pool;

  /** @param rates 消費税の税率の表（法令の表。第15.1.1.1節）。渡さなければ同梱の表 */
  constructor(connectionString: string, private readonly rates?: () => Promise<TaxRateEntry[]>) {
    this.pool = createPool(connectionString, { max: 4, name: 'inventory' });
  }

  async taxTable(): Promise<TaxRateEntry[]> {
    return this.rates ? this.rates().catch(() => effectiveTaxTable(null)) : effectiveTaxTable(null);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  /** 会社を設定したトランザクションの中で、まとめて問い合わせる。 */
  private async tx<T>(tenantId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const out = await fn(client);
      await client.query('commit');
      return out;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<T[]> {
    return this.tx(tenantId, async (c) => (await c.query<T>(text, params as never[])).rows);
  }

  async listItems(tenantId: string, opts: { includeStopped?: boolean } = {}): Promise<InventoryItem[]> {
    const rows = await this.q<ItemRow>(tenantId,
      `${ITEM_SELECT} where i.tenant_id = $1 and i.deleted_at is null ${opts.includeStopped ? '' : `and i.status = 'active'`} order by i.category, i.name`, [tenantId]);
    const table = await this.taxTable();
    return rows.map((r) => toItem(r, table));
  }

  async getItem(tenantId: string, id: string): Promise<InventoryItem | null> {
    const rows = await this.q<ItemRow>(tenantId, `${ITEM_SELECT} where i.tenant_id = $1 and i.id = $2 and i.deleted_at is null`, [tenantId, id]);
    return rows[0] ? toItem(rows[0], await this.taxTable()) : null;
  }

  async itemHasRecords(tenantId: string, itemId: string): Promise<boolean> {
    const rows = await this.q<{ has: boolean }>(tenantId,
      `select exists (select 1 from inventory_moves where tenant_id = $1 and item_id = $2)
           or exists (select 1 from inventory_count_lines where tenant_id = $1 and item_id = $2)
           or exists (select 1 from inventory_order_lines where tenant_id = $1 and item_id = $2)
           or exists (select 1 from inventory_reservations where tenant_id = $1 and item_id = $2) as has`, [tenantId, itemId]);
    return !!rows[0]?.has;
  }

  async purgeItem(tenantId: string, itemId: string): Promise<void> {
    await this.tx(tenantId, async (c) => {
      await c.query(`delete from inventory_market_checks where tenant_id = $1 and item_id = $2`, [tenantId, itemId]);
      await c.query(`delete from inventory_items where tenant_id = $1 and id = $2`, [tenantId, itemId]);
    });
  }

  async setItemDeleted(tenantId: string, itemId: string, at: string | null, userId: string): Promise<void> {
    await this.tx(tenantId, async (c) => {
      await c.query(`update inventory_items set deleted_at = $3, deleted_by = $4 where tenant_id = $1 and id = $2`, [tenantId, itemId, at, at ? userId : null]);
      if (at) {
        await c.query(`delete from inventory_codes where tenant_id = $1 and item_id = $2`, [tenantId, itemId]);
        await c.query(`delete from inventory_menu_items where tenant_id = $1 and item_id = $2`, [tenantId, itemId]);
      }
    });
  }

  async weeklyUsage(tenantId: string, itemId: string, since: string): Promise<InventoryWeeklyUsage[]> {
    const rows = await this.q<{ week: string; used: unknown }>(tenantId,
      `select to_char(date_trunc('week', created_at at time zone 'Asia/Tokyo'), 'YYYY-MM-DD') as week, -sum(delta) as used
         from inventory_moves where tenant_id = $1 and item_id = $2 and kind = 'out' and (purpose is distinct from 'disposal' or lot_id in (select id from inventory_lots where opened_at is not null)) and created_at >= $3 group by 1 order by 1`,
      [tenantId, itemId, since]);
    return rows.map((r) => ({ week: r.week, qty: Math.max(0, Number(r.used) || 0) }));
  }

  async overtakenLots(tenantId: string, since: string): Promise<{ itemId: string; locationId: string; lotId: string }[]> {
    const rows = await this.q<{ item_id: string; location_id: string; lot_id: string }>(tenantId,
      // 記録の多い店でも 1 度の集計で済むように、ロットごとの「最後に出た時」と「その倉庫に初めて入った時」を先にまとめる
      `with outs as (
         select m.item_id, m.lot_id, f.warehouse, max(m.created_at) as last_at
           from inventory_moves m join inventory_locations f on f.id = m.from_location_id
          where m.tenant_id = $1 and m.created_at >= $2 and m.kind in ('out', 'open') and m.delta < 0 and m.purpose is distinct from 'disposal'
            and m.lot_id is not null and m.reversal_of is null
            and not exists (select 1 from inventory_moves r where r.tenant_id = $1 and r.created_at >= $2 and r.reversal_of = m.id)
          group by m.item_id, m.lot_id, f.warehouse
       ), came as (
         select i.lot_id, t.warehouse, min(i.created_at) as first_at
           from inventory_moves i join inventory_locations t on t.id = i.to_location_id
          where i.tenant_id = $1 and i.item_id in (select item_id from outs) and i.lot_id is not null
          group by i.lot_id, t.warehouse
       )
       select s.item_id, s.location_id, s.lot_id
         from inventory_stock s
         join inventory_lots l on l.id = s.lot_id and l.opened_at is null and l.expires_on is not null
         join inventory_locations p on p.id = s.location_id
         join came c on c.lot_id = l.id and c.warehouse = p.warehouse
        where s.tenant_id = $1 and s.qty > 0 and exists (
          select 1 from outs o join inventory_lots u on u.id = o.lot_id and u.opened_at is null
           where o.item_id = s.item_id and o.warehouse = p.warehouse and u.expires_on > l.expires_on and o.last_at > c.first_at)`, [tenantId, since]);
    return rows.map((r) => ({ itemId: r.item_id, locationId: r.location_id, lotId: r.lot_id }));
  }

  async countOuts(tenantId: string, since: string): Promise<number> {
    const rows = await this.q<{ n: number }>(tenantId,
      `select count(*)::int as n from inventory_moves m where m.tenant_id = $1 and m.kind = 'out' and m.created_at >= $2 and m.reversal_of is null
          and not exists (select 1 from inventory_moves r where r.tenant_id = $1 and r.created_at >= $2 and r.reversal_of = m.id)`, [tenantId, since]);
    return rows[0]?.n ?? 0;
  }

  async recorders(tenantId: string, since: string): Promise<string[]> {
    return (await this.q<{ created_by: string }>(tenantId, 'select distinct created_by from inventory_moves where tenant_id = $1 and created_at >= $2', [tenantId, since])).map((r) => r.created_by);
  }

  async usageByItem(tenantId: string, since: string, until: string, filter: UsageFilter = {}): Promise<Map<string, number>> {
    const params: unknown[] = [tenantId, since, until];
    const narrow = usageWhere('', filter, params);
    const rows = await this.q<{ item_id: string; used: unknown }>(tenantId,
      `select item_id, -sum(delta) as used from inventory_moves
        where tenant_id = $1 and kind = 'out' and (purpose is distinct from 'disposal' or lot_id in (select id from inventory_lots where opened_at is not null)) and source <> 'reservation' and created_at >= $2 and created_at < $3${narrow} group by item_id`, params);
    return new Map(rows.map((r) => [r.item_id, Math.max(0, Number(r.used) || 0)]));
  }

  async usageByWarehouse(tenantId: string, since: string, filter: UsageFilter = {}): Promise<WarehouseUsage[]> {
    const params: unknown[] = [tenantId, since];
    const narrow = usageWhere('m.', filter, params);
    const rows = await this.q<{ item_id: string; warehouse: string; used: unknown; unsure: unknown }>(tenantId,
      `select m.item_id, p.warehouse, -sum(m.delta) as used, -coalesce(sum(m.delta) filter (where m.place_by is null or m.place_by = 'guessed'), 0) as unsure
         from inventory_moves m join inventory_locations p on p.id = coalesce(m.from_location_id, m.to_location_id)
        where m.tenant_id = $1 and m.kind = 'out' and m.source <> 'reservation' and m.created_at >= $2
          and (m.purpose is distinct from 'disposal' or m.lot_id in (select id from inventory_lots where opened_at is not null))${narrow}
        group by 1, 2`, params);
    return rows.map((r) => ({ itemId: r.item_id, warehouse: r.warehouse, used: Math.max(0, Number(r.used) || 0), unsure: Math.max(0, Number(r.unsure) || 0) }));
  }

  async lastWarehouse(tenantId: string, userId: string): Promise<string | null> {
    const rows = await this.q<{ warehouse: string }>(tenantId,
      `select p.warehouse from inventory_moves m join inventory_locations p on p.id = coalesce(m.from_location_id, m.to_location_id)
        where m.tenant_id = $1 and m.created_by = $2 and m.place_by = 'chosen' and m.reversal_of is null and p.status = 'active'
        order by m.created_at desc limit 1`, [tenantId, userId]);
    return rows[0]?.warehouse ?? null;
  }

  async listTransferSkips(tenantId: string): Promise<{ from: string; to: string }[]> {
    const rows = await this.q<{ from_warehouse: string; to_warehouse: string }>(tenantId,
      'select from_warehouse, to_warehouse from inventory_transfer_skips where tenant_id = $1 order by to_warehouse, from_warehouse', [tenantId]);
    return rows.map((r) => ({ from: r.from_warehouse, to: r.to_warehouse }));
  }

  async setTransferSkip(tenantId: string, pair: { from: string; to: string }, on: boolean, userId: string, at: string): Promise<void> {
    if (on) {
      await this.q(tenantId, `insert into inventory_transfer_skips (tenant_id, from_warehouse, to_warehouse, created_by, created_at) values ($1,$2,$3,$4,$5)
        on conflict (tenant_id, from_warehouse, to_warehouse) do nothing`, [tenantId, pair.from, pair.to, userId, at]);
    } else {
      await this.q(tenantId, 'delete from inventory_transfer_skips where tenant_id = $1 and from_warehouse = $2 and to_warehouse = $3', [tenantId, pair.from, pair.to]);
    }
  }

  async setForecast(tenantId: string, itemId: string, f: { low: number | null; factor: number; note: string; at: string; weekdays?: number[] | null } | null): Promise<void> {
    await this.q(tenantId,
      `update inventory_items set forecast_low = $3, forecast_factor = $4, forecast_note = $5, forecast_at = $6, forecast_weekdays = $7 where tenant_id = $1 and id = $2`,
      [tenantId, itemId, f?.low ?? null, f?.factor ?? null, f?.note ?? null, f?.at ?? null, f?.weekdays ? JSON.stringify(f.weekdays) : null]);
  }

  async weekdayUsage(tenantId: string, since: string, filter: UsageFilter = {}): Promise<{ itemId: string; dow: number; qty: number; days: number; first: string }[]> {
    const params: unknown[] = [tenantId, since];
    const narrow = usageWhere('', filter, params);
    const rows = await this.q<{ item_id: string; dow: number; qty: unknown; days: unknown; first: unknown }>(tenantId,
      `select item_id, extract(dow from (created_at at time zone 'Asia/Tokyo'))::int as dow, -sum(delta) as qty,
              count(distinct (created_at at time zone 'Asia/Tokyo')::date) as days, min(created_at) as first
         from inventory_moves
        where tenant_id = $1 and kind = 'out' and (purpose is distinct from 'disposal' or lot_id in (select id from inventory_lots where opened_at is not null)) and source <> 'reservation' and created_at >= $2${narrow}
        group by 1, 2`, params);
    return rows.map((r) => ({ itemId: r.item_id, dow: Number(r.dow), qty: Math.max(0, Number(r.qty) || 0), days: Number(r.days) || 0, first: iso(r.first) }));
  }

  async listEvents(tenantId: string, since: string): Promise<EventRecord[]> {
    return this.tx(tenantId, async (c) => {
      const events = (await c.query<EventRow>(
        `select id, name, detail, start_date::text, end_date::text, period_by, kind, status, status_by, source, announcement_id, same_as, judged_at, judge_tries, tried_at, measured_at, created_by, created_at
           from inventory_events where tenant_id = $1 and end_date >= $2 order by start_date, created_at, id`, [tenantId, since])).rows;
      if (events.length === 0) return [];
      const items = (await c.query<{ event_id: string; item_id: string; factor: unknown; basis: EventItemRecord['basis']; excluded: boolean; actual: unknown }>(
        'select event_id, item_id, factor, basis, excluded, actual from inventory_event_items where tenant_id = $1 and event_id = any($2) order by item_id', [tenantId, events.map((e) => e.id)])).rows;
      const byEvent = new Map<string, EventItemRecord[]>();
      for (const i of items) {
        const list = byEvent.get(i.event_id) ?? [];
        list.push({ itemId: i.item_id, factor: i.factor === null ? null : Number(i.factor), basis: i.basis, excluded: i.excluded, actual: i.actual === null ? null : Number(i.actual) });
        byEvent.set(i.event_id, list);
      }
      const at = (v: unknown) => (v ? iso(v) : null);
      return events.map((e) => ({
        id: e.id, name: e.name, detail: e.detail, startDate: e.start_date, endDate: e.end_date, periodBy: e.period_by, kind: e.kind, status: e.status, statusBy: e.status_by, source: e.source,
        announcementId: e.announcement_id, sameAs: e.same_as, judgedAt: at(e.judged_at), judgeTries: e.judge_tries, triedAt: at(e.tried_at), measuredAt: at(e.measured_at),
        createdBy: e.created_by, createdAt: iso(e.created_at), items: byEvent.get(e.id) ?? [],
      }));
    });
  }

  async saveEvent(tenantId: string, e: Omit<EventRecord, 'items'>): Promise<boolean> {
    const rows = await this.q<{ id: string }>(tenantId,
      `insert into inventory_events (id, tenant_id, name, detail, start_date, end_date, kind, status, status_by, source, announcement_id, same_as, judged_at, judge_tries, tried_at, measured_at, created_by, created_at, period_by)
       select $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19
        where not exists (select 1 from inventory_events where tenant_id = $2 and announcement_id = $11::text and id <> $1)
       on conflict (id) do update set name = excluded.name, detail = excluded.detail, start_date = excluded.start_date, end_date = excluded.end_date, period_by = excluded.period_by, kind = excluded.kind,
         status = excluded.status, status_by = excluded.status_by, same_as = excluded.same_as, judged_at = excluded.judged_at, judge_tries = excluded.judge_tries,
         tried_at = excluded.tried_at, measured_at = excluded.measured_at, updated_at = now()
       where inventory_events.tenant_id = excluded.tenant_id returning id`,
      [e.id, tenantId, e.name, e.detail, e.startDate, e.endDate, e.kind, e.status, e.statusBy, e.source, e.announcementId, e.sameAs, e.judgedAt, e.judgeTries, e.triedAt, e.measuredAt, e.createdBy, e.createdAt, e.periodBy])
      // 2 つのプロセスがほぼ同時に同じお知らせを入れたとき（一意の制約）も、足さなかったと答える
      .catch((err: { code?: string }) => { if (err.code === '23505') return []; throw err; });
    return rows.length > 0;
  }

  async judgeEventItems(tenantId: string, eventId: string, items: { itemId: string; factor: number; basis: 'past' | 'guess' }[]): Promise<void> {
    await this.tx(tenantId, async (c) => {
      await c.query(`delete from inventory_event_items where tenant_id = $1 and event_id = $2 and basis <> 'told' and not excluded and item_id <> all($3)`, [tenantId, eventId, items.map((i) => i.itemId)]);
      if (items.length === 0) return;
      await c.query(
        `insert into inventory_event_items (tenant_id, event_id, item_id, factor, basis)
         select $1, $2, x.item_id, x.factor, x.basis from unnest($3::text[], $4::numeric[], $5::text[]) as x(item_id, factor, basis)
         on conflict (tenant_id, event_id, item_id) do update set factor = excluded.factor, basis = excluded.basis
         where inventory_event_items.basis <> 'told' and not inventory_event_items.excluded`,
        [tenantId, eventId, items.map((i) => i.itemId), items.map((i) => i.factor), items.map((i) => i.basis)]);
    });
  }

  async setEventItem(tenantId: string, eventId: string, i: Omit<EventItemRecord, 'actual'>): Promise<void> {
    await this.q(tenantId,
      `insert into inventory_event_items (tenant_id, event_id, item_id, factor, basis, excluded) values ($1,$2,$3,$4,$5,$6)
       on conflict (tenant_id, event_id, item_id) do update set factor = excluded.factor, basis = excluded.basis, excluded = excluded.excluded`,
      [tenantId, eventId, i.itemId, i.factor, i.basis, i.excluded]);
  }

  async setEventActuals(tenantId: string, eventId: string, actual: Map<string, number>): Promise<void> {
    await this.q(tenantId,
      `update inventory_event_items t set actual = x.actual from unnest($3::text[], $4::numeric[]) as x(item_id, actual)
        where t.tenant_id = $1 and t.event_id = $2 and t.item_id = x.item_id`, [tenantId, eventId, [...actual.keys()], [...actual.values()]]);
  }

  async heldUntil(tenantId: string, until: string): Promise<Map<string, number>> {
    const rows = await this.q<{ item_id: string; qty: unknown }>(tenantId,
      `select item_id, sum(qty) as qty from inventory_reservations
        where tenant_id = $1 and status = 'held' and source <> 'sales' and (booked_at is null or booked_at <= $2) group by item_id`, [tenantId, until]);
    return new Map(rows.map((r) => [r.item_id, num(r.qty)]));
  }

  async setDiscontinued(tenantId: string, itemId: string, current: InventoryDiscontinued | null, dismiss?: string): Promise<void> {
    await this.q(tenantId,
      `update inventory_items set discontinued = jsonb_build_object('current', $3::jsonb,
         'dismissed', coalesce(discontinued->'dismissed', '[]'::jsonb) || case when $4::text is null then '[]'::jsonb else jsonb_build_array($4::text) end)
        where tenant_id = $1 and id = $2`,
      [tenantId, itemId, current ? JSON.stringify(current) : 'null', dismiss ?? null]);
  }

  async discontinuedDismissed(tenantId: string, itemId: string): Promise<string[]> {
    const rows = await this.q<{ d: unknown }>(tenantId, `select discontinued->'dismissed' as d from inventory_items where tenant_id = $1 and id = $2`, [tenantId, itemId]);
    const d = rows[0]?.d;
    return Array.isArray(d) ? d.filter((x): x is string => typeof x === 'string') : [];
  }

  async saveItem(tenantId: string, i: ItemRecord, userId: string, at: string): Promise<void> {
    await this.q(tenantId,
      `insert into inventory_items (id, tenant_id, name, public_name, sku, category, unit, pack_unit, pack_size, price,
         price_tax_included, photo_file_id, low_threshold, supplier_id, lead_days, note, status, created_by, created_at, updated_by, updated_at,
         employee_price, kind, tax_rate, purchase_price, purchase_tax_included, maker, open_life_hours, tax_category)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
       on conflict (id) do update set name = excluded.name, public_name = excluded.public_name, sku = excluded.sku,
         category = excluded.category, unit = excluded.unit, pack_unit = excluded.pack_unit, pack_size = excluded.pack_size,
         price = excluded.price, price_tax_included = excluded.price_tax_included, employee_price = excluded.employee_price, photo_file_id = excluded.photo_file_id,
         low_threshold = excluded.low_threshold, supplier_id = excluded.supplier_id, lead_days = excluded.lead_days,
         note = excluded.note, status = excluded.status, updated_by = excluded.updated_by, updated_at = excluded.updated_at,
         kind = excluded.kind, tax_rate = excluded.tax_rate, purchase_price = excluded.purchase_price, purchase_tax_included = excluded.purchase_tax_included,
         maker = excluded.maker, open_life_hours = excluded.open_life_hours, tax_category = excluded.tax_category
       where inventory_items.tenant_id = excluded.tenant_id`,
      [i.id, tenantId, i.name, i.publicName, i.sku, i.category, i.unit, i.packUnit, i.packSize, i.price, i.priceTaxIncluded,
        i.photoFileId, i.lowThreshold, i.supplierId, i.leadDays, i.note, i.status, userId, at, i.employeePrice, i.kind,
        // 前の版に戻せるよう、前の版が読む税率の列も入れておく（移行 247）
        i.taxCategory === 'standard' ? 10 : 8, i.purchasePrice ?? null, !!i.purchaseTaxIncluded, i.maker ?? '', i.openLifeHours ?? null, i.taxCategory]);
  }

  async addCode(tenantId: string, itemId: string, value: string, kind: string): Promise<boolean> {
    const rows = await this.q<{ item_id: string }>(tenantId,
      `insert into inventory_codes (tenant_id, item_id, value, kind) values ($1, $2, $3, $4)
       on conflict (tenant_id, value) do update set kind = inventory_codes.kind
       returning item_id`, [tenantId, itemId, value, kind]);
    return rows[0]?.item_id === itemId;
  }

  async removeCode(tenantId: string, itemId: string, value: string): Promise<void> {
    await this.q(tenantId, `delete from inventory_codes where tenant_id = $1 and item_id = $2 and value = $3`, [tenantId, itemId, value]);
  }

  async findItemByCode(tenantId: string, value: string): Promise<InventoryItem | null> {
    const rows = await this.q<ItemRow>(tenantId,
      `${ITEM_SELECT} where i.tenant_id = $1 and (i.id in (select item_id from inventory_codes where tenant_id = $1 and value = $2)
         or (i.sku <> '' and i.sku = $2)) and i.deleted_at is null order by i.status limit 1`, [tenantId, value]);
    return rows[0] ? toItem(rows[0], await this.taxTable()) : null;
  }

  async listSuppliers(tenantId: string): Promise<InventorySupplier[]> {
    const rows = await this.q<{ id: string; name: string; method: InventorySupplier['method']; contact: string; lead_days: number | null; note: string; status: InventorySupplier['status'] }>(
      tenantId, `select * from inventory_suppliers where tenant_id = $1 order by name`, [tenantId]);
    return rows.map((r) => ({ id: r.id, name: r.name, method: r.method, contact: r.contact, leadDays: r.lead_days, note: r.note, status: r.status }));
  }

  async saveSupplier(tenantId: string, s: InventorySupplier, at: string): Promise<void> {
    await this.q(tenantId,
      `insert into inventory_suppliers (id, tenant_id, name, method, contact, lead_days, note, status, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
       on conflict (id) do update set name = excluded.name, method = excluded.method, contact = excluded.contact,
         lead_days = excluded.lead_days, note = excluded.note, status = excluded.status, updated_at = excluded.updated_at
       where inventory_suppliers.tenant_id = excluded.tenant_id`,
      [s.id, tenantId, s.name, s.method, s.contact, s.leadDays, s.note, s.status, at]);
  }

  async listLocations(tenantId: string): Promise<InventoryLocation[]> {
    const rows = await this.q<{ id: string; warehouse: string; shelf: string; label_key: string }>(tenantId,
      `select id, warehouse, shelf, label_key from inventory_locations where tenant_id = $1 and status = 'active' order by warehouse, shelf`, [tenantId]);
    return rows.map((r) => ({ id: r.id, warehouse: r.warehouse, shelf: r.shelf, labelKey: r.label_key }));
  }

  async saveLocation(tenantId: string, l: InventoryLocation): Promise<void> {
    await this.q(tenantId,
      `insert into inventory_locations (id, tenant_id, warehouse, shelf, label_key) values ($1,$2,$3,$4,$5)
       on conflict (id) do update set warehouse = excluded.warehouse, shelf = excluded.shelf
       where inventory_locations.tenant_id = excluded.tenant_id`, [l.id, tenantId, l.warehouse, l.shelf, l.labelKey]);
  }

  async removeLocation(tenantId: string, id: string): Promise<boolean> {
    return this.tx(tenantId, async (c) => {
      const left = await c.query(`select 1 from inventory_stock where tenant_id = $1 and location_id = $2 and qty <> 0 limit 1`, [tenantId, id]);
      if (left.rowCount) return false;
      await c.query(`update inventory_locations set status = 'removed' where tenant_id = $1 and id = $2`, [tenantId, id]);
      return true;
    });
  }

  async findLot(tenantId: string, itemId: string, lot: string): Promise<LotRecord | null> {
    const rows = await this.q<LotRow>(tenantId, `${LOT_SELECT} where tenant_id = $1 and item_id = $2 and lot = $3`, [tenantId, itemId, lot]);
    return rows[0] ? toLot(rows[0]) : null;
  }

  async getLot(tenantId: string, id: string): Promise<LotRecord | null> {
    const rows = await this.q<LotRow>(tenantId, `${LOT_SELECT} where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ? toLot(rows[0]) : null;
  }

  async saveLot(tenantId: string, l: LotRecord): Promise<void> {
    await this.q(tenantId,
      `insert into inventory_lots (id, tenant_id, item_id, lot, expires_on, parent_lot_id, opened_at, opened_by, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       on conflict (tenant_id, item_id, lot) do update set expires_on = coalesce(excluded.expires_on, inventory_lots.expires_on)`,
      [l.id, tenantId, l.itemId, l.lot, l.expiresOn, l.parentLotId ?? null, l.openedAt ?? null, l.openedBy ?? null, l.expiresAt ?? null]);
  }

  async countOpenedLots(tenantId: string, itemId: string): Promise<number> {
    const rows = await this.q<{ n: unknown }>(tenantId,
      `select count(*) as n from inventory_lots where tenant_id = $1 and item_id = $2 and opened_at is not null`, [tenantId, itemId]);
    return Number(rows[0]?.n ?? 0);
  }

  async setLotExpiry(tenantId: string, lotId: string, e: { expiresAt: string; expiresOn: string; by: string; at: string }): Promise<void> {
    await this.q(tenantId,
      `update inventory_lots set expires_at = $3, expires_on = $4, expiry_set_by = $5, expiry_set_at = $6 where tenant_id = $1 and id = $2`,
      [tenantId, lotId, e.expiresAt, e.expiresOn, e.by, e.at]);
  }

  async listStock(tenantId: string, itemIds?: string[]): Promise<StockRecord[]> {
    const rows = await this.q<{
      item_id: string; location_id: string; lot_id: string | null; lot: string | null; expires_on: unknown; qty: unknown;
      opened_at: unknown; expires_at: unknown; parent_lot_id: string | null; parent_lot: string | null;
    }>(tenantId,
      `select s.item_id, s.location_id, s.lot_id, l.lot, l.expires_on, s.qty, l.opened_at, l.expires_at, l.parent_lot_id, p.lot as parent_lot
         from inventory_stock s
         left join inventory_lots l on l.id = s.lot_id
         left join inventory_lots p on p.id = l.parent_lot_id
        where s.tenant_id = $1 ${itemIds ? 'and s.item_id = any($2::text[])' : ''} and s.qty <> 0
        order by l.expires_on nulls last`, itemIds ? [tenantId, itemIds] : [tenantId]);
    return rows.map((r) => ({
      itemId: r.item_id, locationId: r.location_id, lotId: r.lot_id, lot: r.lot, expiresOn: day(r.expires_on), qty: num(r.qty),
      ...(r.opened_at ? { openedAt: iso(r.opened_at), expiresAt: r.expires_at ? iso(r.expires_at) : null, parentLotId: r.parent_lot_id, parentLot: r.parent_lot } : {}),
    }));
  }

  async heldByItem(tenantId: string, source?: ReservationRecord['source']): Promise<Map<string, number>> {
    const rows = await this.q<{ item_id: string; qty: unknown }>(tenantId,
      `select item_id, sum(qty) as qty from inventory_reservations where tenant_id = $1 and status = 'held'${source ? ' and source = $2' : ''} group by item_id`,
      source ? [tenantId, source] : [tenantId]);
    return new Map(rows.map((r) => [r.item_id, num(r.qty)]));
  }

  async applyMoves(tenantId: string, moves: NewMove[]): Promise<void> {
    await this.tx(tenantId, async (c) => {
      for (const m of moves) {
        await c.query(
          `insert into inventory_moves (id, tenant_id, kind, item_id, lot_id, from_location_id, to_location_id, delta, reason,
             source, source_id, reversal_of, batch_id, created_by, created_at, purpose, place_by)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [m.id, tenantId, m.kind, m.itemId, m.lotId, m.fromLocationId, m.toLocationId, m.delta, m.reason, m.source,
            m.sourceId, m.reversalOf, m.batchId, m.createdBy, m.createdAt, m.kind === 'out' ? m.purpose ?? null : null, m.placeBy ?? null]);
        // いまの数を直す。移動は元から引いて先に足す。それ以外は delta の符号で先（入）か元（出）を直す
        const bump = async (loc: string, d: number) => {
          await c.query(
            `insert into inventory_stock (tenant_id, item_id, location_id, lot_key, lot_id, qty, updated_at)
             values ($1,$2,$3,$4,$5,$6,$7)
             on conflict (tenant_id, item_id, location_id, lot_key) do update set qty = inventory_stock.qty + excluded.qty, updated_at = excluded.updated_at`,
            [tenantId, m.itemId, loc, m.lotId ?? '', m.lotId, d, m.createdAt]);
        };
        if (m.kind === 'transfer') {
          if (m.fromLocationId) await bump(m.fromLocationId, -Math.abs(m.delta));
          if (m.toLocationId) await bump(m.toLocationId, Math.abs(m.delta));
        } else {
          const loc = m.delta >= 0 ? (m.toLocationId ?? m.fromLocationId) : (m.fromLocationId ?? m.toLocationId);
          if (loc) await bump(loc, m.delta);
        }
      }
    });
  }

  async lastOutPurposes(tenantId: string, itemIds: string[]): Promise<Map<string, InventoryOutPurpose>> {
    if (itemIds.length === 0) return new Map();
    const rows = await this.q<{ item_id: string; purpose: InventoryOutPurpose }>(tenantId,
      `select distinct on (item_id) item_id, purpose from inventory_moves
        where tenant_id = $1 and kind = 'out' and reversal_of is null and purpose is not null and item_id = any($2::text[])
        order by item_id, created_at desc`, [tenantId, itemIds]);
    return new Map(rows.map((r) => [r.item_id, r.purpose]));
  }

  async createOrder(tenantId: string, o: OrderRecord): Promise<void> {
    await this.tx(tenantId, async (c) => {
      await c.query(
        `insert into inventory_orders (id, tenant_id, number, supplier_id, supplier_name, method, status, ordered_at, due_on, run_id, file_id, created_by, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [o.id, tenantId, o.number, o.supplierId, o.supplierName, o.method, o.status, o.orderedAt, o.dueOn, o.runId, o.fileId, o.createdBy, o.createdAt]);
      for (const l of o.lines) {
        await c.query(`insert into inventory_order_lines (id, tenant_id, order_id, item_id, qty) values ($1,$2,$3,$4,$5)`, [l.id, tenantId, o.id, l.itemId, l.qty]);
      }
    });
  }

  private async ordersWhere(tenantId: string, where: string, params: unknown[], limit: number, offset = 0): Promise<InventoryOrder[]> {
    const rows = await this.q<{
      id: string; number: string; supplier_id: string | null; supplier_name: string; method: InventoryOrder['method']; status: InventoryOrder['status'];
      ordered_at: unknown; due_on: unknown; run_id: string | null; file_id: string | null; created_by: string; created_by_name: string | null; created_at: unknown; closed_at: unknown;
      lines: { id: string; item_id: string; item_name: string; unit: string; pack_unit: string; pack_size: unknown; qty: unknown; received: unknown }[] | null;
    }>(tenantId,
      `select o.*, u.display_name as created_by_name,
              (select json_agg(json_build_object('id', l.id, 'item_id', l.item_id, 'item_name', i.name, 'unit', i.unit, 'pack_unit', i.pack_unit,
                 'pack_size', i.pack_size, 'qty', l.qty, 'received', l.received) order by i.name)
                 from inventory_order_lines l join inventory_items i on i.id = l.item_id where l.order_id = o.id) as lines
         from inventory_orders o left join users u on u.id = o.created_by
        where o.tenant_id = $1 ${where} order by o.created_at desc, o.id desc limit ${limit} offset ${Math.max(0, Math.floor(offset))}`, [tenantId, ...params]);
    return rows.map((r) => ({
      id: r.id, number: r.number, supplierId: r.supplier_id, supplierName: r.supplier_name, method: r.method, status: r.status,
      orderedAt: r.ordered_at ? iso(r.ordered_at) : null, dueOn: r.due_on ? day(r.due_on) : null, runId: r.run_id, fileId: r.file_id,
      createdBy: r.created_by, createdByName: r.created_by_name ?? undefined, createdAt: iso(r.created_at), closedAt: r.closed_at ? iso(r.closed_at) : null,
      lines: (r.lines ?? []).map((l) => ({ id: l.id, itemId: l.item_id, itemName: l.item_name, unit: l.unit, packUnit: l.pack_unit, packSize: numOrNull(l.pack_size), qty: num(l.qty), received: num(l.received) })),
    }));
  }

  async getOrder(tenantId: string, id: string): Promise<InventoryOrder | null> {
    return (await this.ordersWhere(tenantId, 'and o.id = $2', [id], 1))[0] ?? null;
  }

  async listOrders(tenantId: string, q: { open?: boolean; limit?: number; offset?: number } = {}): Promise<InventoryOrder[]> {
    return this.ordersWhere(tenantId, ordersFilterOf(q), [], Math.min(500, q.limit ?? 200), q.offset ?? 0);
  }

  async countOrders(tenantId: string, q: { open?: boolean } = {}): Promise<number> {
    const rows = await this.q<{ n: number }>(tenantId, `select count(*)::int as n from inventory_orders o where o.tenant_id = $1 ${ordersFilterOf(q)}`, [tenantId]);
    return rows[0]?.n ?? 0;
  }

  async updateOrder(tenantId: string, id: string, patch: Partial<Pick<InventoryOrder, 'status' | 'orderedAt' | 'dueOn' | 'runId' | 'fileId' | 'closedAt'>>): Promise<void> {
    const cols: Record<string, string> = { status: 'status', orderedAt: 'ordered_at', dueOn: 'due_on', runId: 'run_id', fileId: 'file_id', closedAt: 'closed_at' };
    const sets: string[] = [];
    const params: unknown[] = [tenantId, id];
    for (const [k, v] of Object.entries(patch)) {
      if (!(k in cols)) continue;
      params.push(v);
      sets.push(`${cols[k]} = $${params.length}`);
    }
    if (sets.length) await this.q(tenantId, `update inventory_orders set ${sets.join(', ')} where tenant_id = $1 and id = $2`, params);
  }

  async replaceOrderLines(tenantId: string, orderId: string, lines: { id: string; itemId: string; qty: number }[]): Promise<void> {
    await this.tx(tenantId, async (c) => {
      await c.query(`delete from inventory_order_lines where tenant_id = $1 and order_id = $2`, [tenantId, orderId]);
      for (const l of lines) {
        await c.query(`insert into inventory_order_lines (id, tenant_id, order_id, item_id, qty) values ($1,$2,$3,$4,$5)`, [l.id, tenantId, orderId, l.itemId, l.qty]);
      }
    });
  }

  async countOrdersInMonth(tenantId: string, yyyymm: string): Promise<number> {
    const rows = await this.q<{ n: unknown }>(tenantId, `select count(*) as n from inventory_orders where tenant_id = $1 and number like $2`, [tenantId, `PO-${yyyymm}-%`]);
    return Number(rows[0]?.n ?? 0);
  }

  async addReceipt(tenantId: string, lineId: string, moveId: string, qty: number): Promise<void> {
    await this.tx(tenantId, async (c) => {
      await c.query(`insert into inventory_order_receipts (id, tenant_id, line_id, move_id, qty) values ($1,$2,$3,$4,$5)`, [randomUUID(), tenantId, lineId, moveId, qty]);
      await c.query(`update inventory_order_lines set received = received + $3 where tenant_id = $1 and id = $2`, [tenantId, lineId, qty]);
    });
  }

  async removeReceipts(tenantId: string, moveIds: string[]): Promise<string[]> {
    if (moveIds.length === 0) return [];
    return this.tx(tenantId, async (c) => {
      const rows = (await c.query<{ line_id: string; qty: unknown; order_id: string }>(
        `delete from inventory_order_receipts r using inventory_order_lines l
          where r.tenant_id = $1 and r.move_id = any($2::text[]) and l.id = r.line_id returning r.line_id, r.qty, l.order_id`, [tenantId, moveIds])).rows;
      for (const r of rows) await c.query(`update inventory_order_lines set received = greatest(0, received - $3) where tenant_id = $1 and id = $2`, [tenantId, r.line_id, num(r.qty)]);
      return [...new Set(rows.map((r) => r.order_id))];
    });
  }

  async onOrderByItem(tenantId: string): Promise<Map<string, { qty: number; due: string | null }>> {
    const rows = await this.q<{ item_id: string; qty: unknown; due: unknown }>(tenantId,
      `select l.item_id, sum(greatest(0, l.qty - l.received)) as qty, min(o.due_on) as due
         from inventory_order_lines l join inventory_orders o on o.id = l.order_id
        where l.tenant_id = $1 and o.status in ('ordered', 'partial') group by l.item_id having sum(greatest(0, l.qty - l.received)) > 0`, [tenantId]);
    return new Map(rows.map((r) => [r.item_id, { qty: num(r.qty), due: r.due ? day(r.due) : null }]));
  }

  // 外部のアプリからの記録（記録した人が `app:<アプリ>`）は「外部のアプリ（アプリの名前）」と出す（第13.4.1節・第29.20.1節）
  private readonly MOVE_SELECT = `select m.*, i.name as item_name, l.lot, (l.opened_at is not null) as lot_opened,
      coalesce(u.display_name, '外部のアプリ（' || xa.name || '）', case when m.created_by like 'app:%' then '外部のアプリ' end) as created_by_name
    from inventory_moves m
    join inventory_items i on i.id = m.item_id left join inventory_lots l on l.id = m.lot_id left join users u on u.id = m.created_by
    left join ext_apps xa on xa.tenant_id = m.tenant_id and 'app:' || xa.id = m.created_by`;

  async getMove(tenantId: string, id: string): Promise<InventoryMove | null> {
    const rows = await this.q<MoveRow>(tenantId, `${this.MOVE_SELECT} where m.tenant_id = $1 and m.id = $2`, [tenantId, id]);
    return rows[0] ? toMove(rows[0]) : null;
  }

  async listMoves(tenantId: string, q: MoveQuery): Promise<InventoryMove[]> {
    const params: unknown[] = [tenantId];
    const where = ['m.tenant_id = $1'];
    if (q.itemId) { params.push(q.itemId); where.push(`m.item_id = $${params.length}`); }
    if (q.since) { params.push(q.since); where.push(`m.created_at >= $${params.length}`); }
    if (q.until) { params.push(q.until); where.push(`m.created_at < $${params.length}`); }
    params.push(Math.min(q.limit ?? 200, 2000));
    const rows = await this.q<MoveRow>(tenantId,
      `${this.MOVE_SELECT} where ${where.join(' and ')} order by m.created_at desc limit $${params.length}`, params);
    return rows.map(toMove);
  }

  async isReversed(tenantId: string, moveId: string): Promise<boolean> {
    const rows = await this.q(tenantId, `select 1 from inventory_moves where tenant_id = $1 and reversal_of = $2 limit 1`, [tenantId, moveId]);
    return rows.length > 0;
  }

  async siblings(tenantId: string, moveId: string): Promise<InventoryMove[]> {
    const rows = await this.q<MoveRow>(tenantId,
      `${this.MOVE_SELECT} join inventory_moves o on o.tenant_id = m.tenant_id and o.id = $2
        where m.tenant_id = $1 and (m.id = o.id or (o.batch_id is not null and m.batch_id = o.batch_id)) order by m.id`, [tenantId, moveId]);
    return rows.map(toMove);
  }

  private readonly COUNT_SELECT = `select c.*, u.display_name as started_by_name from inventory_counts c left join users u on u.id = c.started_by`;

  async createCount(tenantId: string, c: InventoryCount): Promise<void> {
    await this.q(tenantId,
      `insert into inventory_counts (id, tenant_id, scope, scope_value, status, started_by, started_at) values ($1,$2,$3,$4,'open',$5,$6)`,
      [c.id, tenantId, c.scope, c.scopeValue, c.startedBy, c.startedAt]);
  }

  async getCount(tenantId: string, id: string): Promise<InventoryCount | null> {
    const rows = await this.q<CountRow>(tenantId, `${this.COUNT_SELECT} where c.tenant_id = $1 and c.id = $2`, [tenantId, id]);
    return rows[0] ? toCount(rows[0]) : null;
  }

  async openCount(tenantId: string): Promise<InventoryCount | null> {
    const rows = await this.q<CountRow>(tenantId,
      `${this.COUNT_SELECT} where c.tenant_id = $1 and c.status = 'open' order by c.started_at desc limit 1`, [tenantId]);
    return rows[0] ? toCount(rows[0]) : null;
  }

  async listCounts(tenantId: string, limit = 20): Promise<InventoryCount[]> {
    const rows = await this.q<CountRow>(tenantId,
      `${this.COUNT_SELECT} where c.tenant_id = $1 order by c.started_at desc limit $2`, [tenantId, limit]);
    return rows.map(toCount);
  }

  async addCountLine(tenantId: string, e: CountEntry): Promise<CountLineRecord> {
    return this.tx(tenantId, async (c) => {
      await c.query(
        `insert into inventory_count_lines (id, tenant_id, count_id, item_id, location_id, lot_key, lot_id, counted, book_at_count, counted_by, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         on conflict (count_id, item_id, location_id, lot_key) do update set
           counted = case when $12 = 'set' then excluded.counted else inventory_count_lines.counted + excluded.counted end,
           counted_by = excluded.counted_by, updated_at = excluded.updated_at`,
        [e.id, tenantId, e.countId, e.itemId, e.locationId, e.lotId ?? '', e.lotId, e.qty, e.bookAtCount, e.countedBy, e.at, e.mode]);
      const { rows } = await c.query<CountLineRow>(
        `${COUNT_LINE_SELECT} where l.tenant_id = $1 and l.count_id = $2 and l.item_id = $3 and l.location_id = $4 and l.lot_key = $5`,
        [tenantId, e.countId, e.itemId, e.locationId, e.lotId ?? '']);
      return toCountLine(rows[0]!);
    });
  }

  async listCountLines(tenantId: string, countId: string): Promise<CountLineRecord[]> {
    const rows = await this.q<CountLineRow>(tenantId, `${COUNT_LINE_SELECT} where l.tenant_id = $1 and l.count_id = $2`, [tenantId, countId]);
    return rows.map(toCountLine);
  }

  async setCountStatus(tenantId: string, id: string, status: 'closed' | 'cancelled', userId: string, at: string): Promise<void> {
    await this.q(tenantId,
      `update inventory_counts set status = $3, closed_by = $4, closed_at = $5 where tenant_id = $1 and id = $2 and status = 'open'`,
      [tenantId, id, status, userId, at]);
  }
  async listBookingSources(tenantId: string): Promise<InventoryBookingSource[]> {
    const rows = await this.q<{ id: string; name: string; mapping: InventoryBookingMapping | null; status: 'active' | 'stopped'; created_at: unknown; last_received_at: unknown }>(
      tenantId, `select id, name, mapping, status, created_at, last_received_at from inventory_booking_sources where tenant_id = $1 order by created_at`, [tenantId]);
    return rows.map((r) => ({ id: r.id, name: r.name, mapping: r.mapping, status: r.status, createdAt: iso(r.created_at), lastReceivedAt: r.last_received_at ? iso(r.last_received_at) : null }));
  }

  async createBookingSource(tenantId: string, s: { id: string; name: string; hookHash: string; createdBy: string; at: string }): Promise<void> {
    await this.q(tenantId,
      `insert into inventory_booking_sources (id, tenant_id, name, hook_hash, created_by, created_at) values ($1,$2,$3,$4,$5,$6)`,
      [s.id, tenantId, s.name, s.hookHash, s.createdBy, s.at]);
  }

  async updateBookingSource(tenantId: string, id: string, patch: { mapping?: InventoryBookingMapping | null; status?: 'active' | 'stopped'; lastReceivedAt?: string }): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [tenantId, id];
    if (patch.mapping !== undefined) { params.push(patch.mapping === null ? null : JSON.stringify(patch.mapping)); sets.push(`mapping = $${params.length}`); }
    if (patch.status) { params.push(patch.status); sets.push(`status = $${params.length}`); }
    if (patch.lastReceivedAt) { params.push(patch.lastReceivedAt); sets.push(`last_received_at = $${params.length}`); }
    if (sets.length === 0) return;
    await this.q(tenantId, `update inventory_booking_sources set ${sets.join(', ')} where tenant_id = $1 and id = $2`, params);
  }

  async removeBookingSource(tenantId: string, id: string): Promise<BookingSourceRecord | null> {
    const rows = await this.q<{ id: string; name: string; hook_hash: string; mapping: InventoryBookingMapping | null; status: 'active' | 'stopped'; created_by: string; created_at: unknown; last_received_at: unknown }>(
      tenantId, `delete from inventory_booking_sources where tenant_id = $1 and id = $2 returning *`, [tenantId, id]);
    const r = rows[0];
    return r ? {
      id: r.id, name: r.name, hookHash: r.hook_hash, mapping: r.mapping, status: r.status, createdBy: r.created_by,
      createdAt: iso(r.created_at), lastReceivedAt: r.last_received_at ? iso(r.last_received_at) : null,
    } : null;
  }

  async restoreBookingSource(tenantId: string, r: BookingSourceRecord): Promise<void> {
    await this.q(tenantId,
      `insert into inventory_booking_sources (id, tenant_id, name, hook_hash, mapping, status, created_by, created_at, last_received_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (id) do nothing`,
      [r.id, tenantId, r.name, r.hookHash, r.mapping === null ? null : JSON.stringify(r.mapping), r.status, r.createdBy, r.createdAt, r.lastReceivedAt]);
  }

  async findBookingSourceByHash(hookHash: string): Promise<{ id: string; tenantId: string; status: 'active' | 'stopped' } | null> {
    // 会社の判定より前に呼ぶ。鍵のハッシュで 1 行だけ返す関数を使う（移行 040）
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query<{ id: string; tenant_id: string; status: 'active' | 'stopped' }>(
        'select id, tenant_id, status from m2o_inventory_booking_source($1)', [hookHash]);
      const r = rows[0];
      return r ? { id: r.id, tenantId: r.tenant_id, status: r.status } : null;
    } finally {
      client.release();
    }
  }

  async upsertBooking(tenantId: string, b: BookingRecord): Promise<string> {
    const rows = await this.q<{ id: string }>(tenantId,
      `insert into inventory_bookings (id, tenant_id, source_key, external_id, starts_at, menu, status, mapped, created_at, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
       on conflict (tenant_id, source_key, external_id) do update set starts_at = excluded.starts_at, menu = excluded.menu,
         status = excluded.status, updated_at = excluded.updated_at
       returning id`, [b.id, tenantId, b.sourceKey, b.externalId, b.startsAt, b.menu, b.status, b.mapped, b.at]);
    return rows[0]!.id;
  }

  private async bookingsWhere(tenantId: string, where: string, params: unknown[], limit: number): Promise<InventoryBooking[]> {
    const rows = await this.q<{ id: string; source_key: string; source_name: string | null; external_id: string; starts_at: unknown; menu: string; status: InventoryBookingStatus; mapped: boolean; updated_at: unknown }>(tenantId,
      `select b.*, s.name as source_name from inventory_bookings b left join inventory_booking_sources s on s.id = b.source_key
        where b.tenant_id = $1 ${where} order by b.starts_at nulls last, b.created_at limit ${Math.min(limit, 1000)}`, [tenantId, ...params]);
    if (rows.length === 0) return [];
    const lines = await this.q<{ id: string; booking_id: string; item_id: string; item_name: string; unit: string; qty: unknown; status: InventoryReservationLine['status'] }>(tenantId,
      `select r.id, r.booking_id, r.item_id, i.name as item_name, i.unit, r.qty, r.status from inventory_reservations r
         join inventory_items i on i.id = r.item_id where r.tenant_id = $1 and r.booking_id = any($2::text[]) order by r.created_at`,
      [tenantId, rows.map((r) => r.id)]);
    return rows.map((r) => ({
      id: r.id, sourceKey: r.source_key, sourceName: r.source_name ?? undefined, externalId: r.external_id,
      startsAt: r.starts_at ? iso(r.starts_at) : null, menu: r.menu, status: r.status, mapped: r.mapped, updatedAt: iso(r.updated_at),
      lines: lines.filter((l) => l.booking_id === r.id).map((l) => ({ id: l.id, itemId: l.item_id, itemName: l.item_name, unit: l.unit, qty: num(l.qty), status: l.status })),
    }));
  }

  async getBooking(tenantId: string, id: string): Promise<InventoryBooking | null> {
    return (await this.bookingsWhere(tenantId, 'and b.id = $2', [id], 1))[0] ?? null;
  }

  async listBookings(tenantId: string, q: BookingQuery): Promise<InventoryBooking[]> {
    const params: unknown[] = [];
    const where: string[] = [];
    const add = (sql: string, v: unknown) => { params.push(v); where.push(sql.replace('?', `$${params.length + 1}`)); };
    if (q.from) add('and b.starts_at >= ?', q.from);
    if (q.to) add('and b.starts_at < ?', q.to);
    if (q.status) add('and b.status = ?', q.status);
    if (q.menuKey !== undefined) add('and lower(b.menu) = ?', q.menuKey);
    if (q.unmappedOnly) where.push('and b.mapped = false');
    return this.bookingsWhere(tenantId, where.join(' '), params, q.limit ?? 200);
  }

  async updateBooking(tenantId: string, id: string, patch: { status?: InventoryBookingStatus; mapped?: boolean; startsAt?: string | null; at: string }): Promise<void> {
    const sets = ['updated_at = $3'];
    const params: unknown[] = [tenantId, id, patch.at];
    if (patch.status) { params.push(patch.status); sets.push(`status = $${params.length}`); }
    if (patch.mapped !== undefined) { params.push(patch.mapped); sets.push(`mapped = $${params.length}`); }
    if (patch.startsAt !== undefined) { params.push(patch.startsAt); sets.push(`starts_at = $${params.length}`); }
    await this.q(tenantId, `update inventory_bookings set ${sets.join(', ')} where tenant_id = $1 and id = $2`, params);
  }

  async addReservation(tenantId: string, r: ReservationRecord): Promise<void> {
    await this.q(tenantId,
      `insert into inventory_reservations (id, tenant_id, item_id, qty, booking_ref, booked_at, status, source, created_by, created_at, booking_id)
       values ($1,$2,$3,$4,$5,$6,'held',$7,$8,$9,$10)`,
      [r.id, tenantId, r.itemId, r.qty, r.bookingRef, r.bookedAt, r.source, r.createdBy, r.at, r.bookingId]);
  }

  async setReservationStatus(tenantId: string, id: string, status: 'used' | 'cancelled', at: string): Promise<void> {
    await this.q(tenantId, `update inventory_reservations set status = $3, closed_at = $4 where tenant_id = $1 and id = $2 and status = 'held'`, [tenantId, id, status, at]);
  }

  async setReservationTime(tenantId: string, bookingId: string, bookedAt: string | null): Promise<void> {
    await this.q(tenantId, `update inventory_reservations set booked_at = $3 where tenant_id = $1 and booking_id = $2 and status = 'held'`, [tenantId, bookingId, bookedAt]);
  }

  async listMenuItems(tenantId: string, menuKey: string): Promise<MenuItemRecord[]> {
    const rows = await this.q<{ item_id: string | null; qty: unknown; learned_by: 'ai' | 'user' }>(tenantId,
      `select item_id, qty, learned_by from inventory_menu_items where tenant_id = $1 and menu_key = $2`, [tenantId, menuKey]);
    return rows.map((r) => ({ itemId: r.item_id, qty: num(r.qty), learnedBy: r.learned_by }));
  }

  async setMenuItems(tenantId: string, menuKey: string, rows: MenuItemRecord[], at: string): Promise<void> {
    await this.tx(tenantId, async (c) => {
      await c.query(`delete from inventory_menu_items where tenant_id = $1 and menu_key = $2`, [tenantId, menuKey]);
      for (const r of rows) {
        await c.query(`insert into inventory_menu_items (id, tenant_id, menu_key, item_id, qty, learned_by, updated_at) values ($1,$2,$3,$4,$5,$6,$7)`,
          [randomUUID(), tenantId, menuKey, r.itemId, r.qty, r.learnedBy, at]);
      }
    });
  }

  async listPublications(tenantId: string): Promise<PublicationRecord[]> {
    const rows = await this.q<PublicationRow>(tenantId, `${PUBLICATION_SELECT} where tenant_id = $1 order by created_at, id`, [tenantId]);
    return rows.map(toPublication);
  }

  async getPublication(tenantId: string, id: string): Promise<PublicationRecord | null> {
    const rows = await this.q<PublicationRow>(tenantId, `${PUBLICATION_SELECT} where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ? toPublication(rows[0]) : null;
  }

  async createPublication(tenantId: string, p: { id: string; name: string; at: string }): Promise<void> {
    // 同じ ID を重ねて作らない（最初のまとまりを、同時に開いた画面が重ねて作らないため）
    await this.q(tenantId, `insert into inventory_publications (tenant_id, id, name, status, created_at) values ($1, $2, $3, 'draft', $4)
      on conflict (tenant_id, id) do nothing`,
      [tenantId, p.id, p.name, p.at]);
  }

  async renamePublication(tenantId: string, id: string, name: string): Promise<void> {
    await this.q(tenantId, 'update inventory_publications set name = $3 where tenant_id = $1 and id = $2', [tenantId, id, name]);
  }

  async approvePublication(tenantId: string, id: string, p: { key: string; scope: InventoryPublicationScope; approvedBy: string; approvedAt: string }): Promise<void> {
    // 鍵は最初の承認のときだけ入れる（承認し直しても変えない）
    await this.q(tenantId, `update inventory_publications set public_key = coalesce(public_key, $3), approved = $4, approved_by = $5,
      approved_at = $6, status = 'live' where tenant_id = $1 and id = $2`, [tenantId, id, p.key, JSON.stringify(p.scope), p.approvedBy, p.approvedAt]);
  }

  async setPublicationStatus(tenantId: string, id: string, status: 'live' | 'stopped'): Promise<void> {
    await this.q(tenantId, 'update inventory_publications set status = $3 where tenant_id = $1 and id = $2', [tenantId, id, status]);
  }

  async savePublicationSnapshot(tenantId: string, id: string, snapshot: InventoryPublicSnapshot, at: string): Promise<void> {
    await this.q(tenantId, 'update inventory_publications set snapshot = $3, snapshot_at = $4 where tenant_id = $1 and id = $2',
      [tenantId, id, JSON.stringify(snapshot), at]);
  }

  async deletePublication(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, 'delete from inventory_publications where tenant_id = $1 and id = $2', [tenantId, id]);
  }

  async findPublicationByKey(key: string): Promise<{ tenantId: string; status: 'draft' | 'live' | 'stopped'; snapshot: InventoryPublicSnapshot | null } | null> {
    // 会社の判定より前に呼ぶ。鍵で 1 行だけ返す関数を使う（移行 038）
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query<{ tenant_id: string; status: 'draft' | 'live' | 'stopped'; snapshot: InventoryPublicSnapshot | null }>(
        'select tenant_id, status, snapshot from m2o_inventory_publication($1)', [key]);
      const r = rows[0];
      return r ? { tenantId: r.tenant_id, status: r.status, snapshot: r.snapshot } : null;
    } finally {
      client.release();
    }
  }
}

// ---- メモリ（自動テスト用） ----------------------------------------------

/**
 * メモリの在庫の置き場。自動テストに使う。
 *
 * @remarks PostgreSQL 版と同じ決まり（いまの数を記録と同時に直す・会社で絞る）で動く
 */
/** 日本時間の週の始まり（月曜）の日付（`YYYY-MM-DD`）。 */
export function weekStartJst(iso: string): string {
  const d = new Date(Date.parse(iso) + 9 * 3_600_000);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86_400_000).toISOString().slice(0, 10);
}

export class MemoryInventoryStore implements InventoryStore {
  readonly items = new Map<string, InventoryItem & { tenantId: string; deletedAt?: string | null }>();
  readonly codes = new Map<string, { tenantId: string; itemId: string }>();
  readonly suppliers = new Map<string, InventorySupplier & { tenantId: string }>();
  readonly locations = new Map<string, InventoryLocation & { tenantId: string; removed: boolean }>();
  readonly lots = new Map<string, LotRecord & { tenantId: string }>();
  readonly moves: (NewMove & { tenantId: string })[] = [];
  readonly stock = new Map<string, { tenantId: string; itemId: string; locationId: string; lotId: string | null; qty: number }>();
  readonly held = new Map<string, number>();
  /** 消費税の税率の表（試すときに差し替える）。 */
  rates: TaxRateEntry[] = effectiveTaxTable(null);

  async taxTable(): Promise<TaxRateEntry[]> {
    return this.rates;
  }

  private withCodes(i: InventoryItem & { tenantId: string }): InventoryItem {
    const { tenantId, ...rest } = i;
    return { ...rest, taxRate: taxRateOn(i.taxCategory, jstToday(), this.rates), codes: [...this.codes].filter(([, v]) => v.tenantId === tenantId && v.itemId === i.id).map(([k]) => k.split('\u0000')[1]!) };
  }

  async listItems(tenantId: string, opts: { includeStopped?: boolean } = {}): Promise<InventoryItem[]> {
    return [...this.items.values()].filter((i) => i.tenantId === tenantId && !i.deletedAt && (opts.includeStopped || i.status === 'active'))
      .map((i) => this.withCodes(i)).sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  }

  async getItem(tenantId: string, id: string): Promise<InventoryItem | null> {
    const i = this.items.get(id);
    return i && i.tenantId === tenantId && !i.deletedAt ? this.withCodes(i) : null;
  }

  async itemHasRecords(tenantId: string, itemId: string): Promise<boolean> {
    const mine = (r: { tenantId: string; itemId: string }) => r.tenantId === tenantId && r.itemId === itemId;
    return this.moves.some(mine) || [...this.countLines.values()].some(mine) || [...this.orderLines.values()].some(mine)
      || [...this.reservations.values()].some(mine);
  }

  async purgeItem(tenantId: string, itemId: string): Promise<void> {
    const i = this.items.get(itemId);
    if (!i || i.tenantId !== tenantId) return;
    this.items.delete(itemId);
    this.dropCodesAndMenus(tenantId, itemId);
    for (const [k, l] of this.lots) if (l.tenantId === tenantId && l.itemId === itemId) this.lots.delete(k);
    for (const [k, s] of this.stock) if (s.tenantId === tenantId && s.itemId === itemId) this.stock.delete(k);
  }

  async setItemDeleted(tenantId: string, itemId: string, at: string | null): Promise<void> {
    const i = this.items.get(itemId);
    if (!i || i.tenantId !== tenantId) return;
    this.items.set(itemId, { ...i, deletedAt: at });
    if (at) this.dropCodesAndMenus(tenantId, itemId);
  }

  /** 品目のバーコードとメニューの対応を外す。 */
  private dropCodesAndMenus(tenantId: string, itemId: string): void {
    for (const [k, v] of this.codes) if (v.tenantId === tenantId && v.itemId === itemId) this.codes.delete(k);
    for (const [k, rows] of this.menuItems) if (k.startsWith(`${tenantId}\u0000`)) this.menuItems.set(k, rows.filter((r) => r.itemId !== itemId));
  }

  async saveItem(tenantId: string, item: ItemRecord, _userId: string, at: string): Promise<void> {
    const prev = this.items.get(item.id);
    if (prev && prev.tenantId !== tenantId) return;
    this.items.set(item.id, { ...item, taxRate: 0, codes: [], updatedAt: at, tenantId, forecast: prev?.forecast ?? null, deletedAt: prev?.deletedAt ?? null });
  }

  async weeklyUsage(tenantId: string, itemId: string, since: string): Promise<InventoryWeeklyUsage[]> {
    const out = new Map<string, number>();
    for (const m of this.moves) {
      const at = (m as { createdAt?: string }).createdAt ?? '';
      if (m.tenantId !== tenantId || m.itemId !== itemId || m.kind !== 'out' || !this.countsAsUse(m) || at < since) continue;
      const week = weekStartJst(at);
      out.set(week, (out.get(week) ?? 0) - m.delta);
    }
    return [...out].sort(([a], [b]) => a.localeCompare(b)).map(([week, qty]) => ({ week, qty: Math.max(0, qty) }));
  }

  async overtakenLots(tenantId: string, since: string): Promise<{ itemId: string; locationId: string; lotId: string }[]> {
    const mine = this.moves.filter((m) => m.tenantId === tenantId);
    const reversed = new Set(mine.map((m) => m.reversalOf).filter(Boolean));
    const warehouse = (id: string | null) => (id ? this.locations.get(id)?.warehouse : undefined);
    return (await this.listStock(tenantId)).filter((s) => {
      if (s.qty <= 0 || !s.lotId || s.openedAt || !s.expiresOn) return false;
      const at = warehouse(s.locationId);
      const came = mine.filter((i) => i.lotId === s.lotId && i.toLocationId && warehouse(i.toLocationId) === at).map((i) => i.createdAt).sort()[0];
      return !!came && mine.some((m) => {
        const u = m.lotId ? this.lots.get(m.lotId) : undefined;
        return m.itemId === s.itemId && (m.kind === 'out' || m.kind === 'open') && m.delta < 0 && m.purpose !== 'disposal' && m.createdAt >= since && !m.reversalOf && !reversed.has(m.id)
          && !!u && !u.openedAt && !!u.expiresOn && u.expiresOn > s.expiresOn! && warehouse(m.fromLocationId) === at && came < m.createdAt;
      });
    }).map((s) => ({ itemId: s.itemId, locationId: s.locationId, lotId: s.lotId! }));
  }

  async countOuts(tenantId: string, since: string): Promise<number> {
    const mine = this.moves.filter((m) => m.tenantId === tenantId);
    const reversed = new Set(mine.map((m) => m.reversalOf).filter(Boolean));
    return mine.filter((m) => m.kind === 'out' && m.createdAt >= since && !m.reversalOf && !reversed.has(m.id)).length;
  }

  async recorders(tenantId: string, since: string): Promise<string[]> {
    return [...new Set(this.moves.filter((m) => m.tenantId === tenantId && m.createdAt >= since).map((m) => m.createdBy))];
  }

  async usageByWarehouse(tenantId: string, since: string, filter: UsageFilter = {}): Promise<WarehouseUsage[]> {
    const out = new Map<string, WarehouseUsage>();
    const pass = usagePass(filter);
    for (const m of this.moves) {
      if (m.tenantId !== tenantId || m.kind !== 'out' || !this.countsAsUse(m) || m.source === 'reservation' || m.createdAt < since || !pass(m)) continue;
      const warehouse = this.warehouseOf(m);
      if (!warehouse) continue;
      const k = `${m.itemId}\u0000${warehouse}`;
      const row = out.get(k) ?? { itemId: m.itemId, warehouse, used: 0, unsure: 0 };
      row.used -= m.delta;
      if (!m.placeBy || m.placeBy === 'guessed') row.unsure -= m.delta;
      out.set(k, row);
    }
    return [...out.values()].map((r) => ({ ...r, used: Math.max(0, r.used), unsure: Math.max(0, r.unsure) }));
  }

  /** 記録の倉庫。 */
  private warehouseOf(m: NewMove): string | null {
    return this.locations.get(m.fromLocationId ?? m.toLocationId ?? '')?.warehouse ?? null;
  }

  async lastWarehouse(tenantId: string, userId: string): Promise<string | null> {
    const active = new Set((await this.listLocations(tenantId)).map((l) => l.warehouse));
    const m = [...this.moves].reverse().find((x) => x.tenantId === tenantId && x.createdBy === userId && x.placeBy === 'chosen' && !x.reversalOf && active.has(this.warehouseOf(x) ?? ''));
    return m ? this.warehouseOf(m) : null;
  }

  readonly transferSkips = new Map<string, { tenantId: string; from: string; to: string }>();

  async listTransferSkips(tenantId: string): Promise<{ from: string; to: string }[]> {
    return [...this.transferSkips.values()].filter((s) => s.tenantId === tenantId).map(({ from, to }) => ({ from, to }));
  }

  async setTransferSkip(tenantId: string, pair: { from: string; to: string }, on: boolean): Promise<void> {
    const k = JSON.stringify([tenantId, pair.from, pair.to]);
    if (on) this.transferSkips.set(k, { tenantId, ...pair });
    else this.transferSkips.delete(k);
  }

  async usageByItem(tenantId: string, since: string, until: string, filter: UsageFilter = {}): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const pass = usagePass(filter);
    for (const m of this.moves) {
      const at = (m as { createdAt?: string }).createdAt ?? '';
      if (m.tenantId !== tenantId || m.kind !== 'out' || !this.countsAsUse(m) || m.source === 'reservation' || at < since || at >= until || !pass(m)) continue;
      out.set(m.itemId, (out.get(m.itemId) ?? 0) - m.delta);
    }
    return out;
  }

  async setForecast(tenantId: string, itemId: string, f: { low: number | null; factor: number; note: string; at: string; weekdays?: number[] | null } | null): Promise<void> {
    const i = this.items.get(itemId);
    if (i && i.tenantId === tenantId) i.forecast = f;
  }

  async weekdayUsage(tenantId: string, since: string, filter: UsageFilter = {}): Promise<{ itemId: string; dow: number; qty: number; days: number; first: string }[]> {
    const pass = usagePass(filter);
    const acc = new Map<string, { itemId: string; dow: number; qty: number; dates: Set<string>; first: string }>();
    for (const m of this.moves) {
      if (m.tenantId !== tenantId || m.kind !== 'out' || !this.countsAsUse(m) || m.source === 'reservation' || m.createdAt < since || !pass(m)) continue;
      const jst = new Date(Date.parse(m.createdAt) + 9 * 3_600_000);
      const dow = jst.getUTCDay();
      const k = `${m.itemId}\u0000${dow}`;
      const cur = acc.get(k) ?? { itemId: m.itemId, dow, qty: 0, dates: new Set<string>(), first: m.createdAt };
      cur.qty -= m.delta;
      cur.dates.add(jst.toISOString().slice(0, 10));
      if (m.createdAt < cur.first) cur.first = m.createdAt;
      acc.set(k, cur);
    }
    return [...acc.values()].map((a) => ({ itemId: a.itemId, dow: a.dow, qty: Math.max(0, a.qty), days: a.dates.size, first: a.first }));
  }

  readonly events = new Map<string, EventRecord & { tenantId: string }>();

  private eventOf(tenantId: string, id: string): (EventRecord & { tenantId: string }) | undefined {
    const e = this.events.get(id);
    return e?.tenantId === tenantId ? e : undefined;
  }

  async listEvents(tenantId: string, since: string): Promise<EventRecord[]> {
    return [...this.events.values()].filter((e) => e.tenantId === tenantId && e.endDate >= since)
      .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(({ tenantId: _t, ...e }) => structuredClone(e));
  }

  async saveEvent(tenantId: string, e: Omit<EventRecord, 'items'>): Promise<boolean> {
    const old = this.events.get(e.id);
    if (old && old.tenantId !== tenantId) return false;
    if (e.announcementId && [...this.events.values()].some((x) => x.tenantId === tenantId && x.announcementId === e.announcementId && x.id !== e.id)) return false;
    this.events.set(e.id, { ...e, tenantId, items: old?.items ?? [] });
    return true;
  }

  async judgeEventItems(tenantId: string, eventId: string, items: { itemId: string; factor: number; basis: 'past' | 'guess' }[]): Promise<void> {
    const e = this.eventOf(tenantId, eventId);
    if (!e) return;
    const said = e.items.filter((i) => i.basis === 'told' || i.excluded);
    e.items = [...said, ...items.filter((i) => !said.some((s) => s.itemId === i.itemId))
      .map((i) => ({ ...i, excluded: false, actual: e.items.find((x) => x.itemId === i.itemId)?.actual ?? null }))];
  }

  async setEventItem(tenantId: string, eventId: string, item: Omit<EventItemRecord, 'actual'>): Promise<void> {
    const e = this.eventOf(tenantId, eventId);
    if (e) e.items = [...e.items.filter((i) => i.itemId !== item.itemId), { ...item, actual: e.items.find((i) => i.itemId === item.itemId)?.actual ?? null }];
  }

  async setEventActuals(tenantId: string, eventId: string, actual: Map<string, number>): Promise<void> {
    for (const i of this.eventOf(tenantId, eventId)?.items ?? []) if (actual.has(i.itemId)) i.actual = actual.get(i.itemId)!;
  }

  async heldUntil(tenantId: string, until: string): Promise<Map<string, number>> {
    const out = new Map([...this.held].filter(([k]) => k.startsWith(`${tenantId}\u0000`)).map(([k, v]) => [k.split('\u0000')[1]!, v]));
    for (const r of this.reservations.values()) {
      if (r.tenantId !== tenantId || r.status !== 'held' || r.source === 'sales' || (r.bookedAt && r.bookedAt > until)) continue;
      out.set(r.itemId, (out.get(r.itemId) ?? 0) + r.qty);
    }
    return out;
  }

  readonly orders = new Map<string, OrderRecord & { tenantId: string; closedAt: string | null }>();
  readonly orderLines = new Map<string, { id: string; tenantId: string; orderId: string; itemId: string; qty: number; received: number }>();
  readonly orderReceipts: { tenantId: string; lineId: string; moveId: string; qty: number }[] = [];

  async createOrder(tenantId: string, o: OrderRecord): Promise<void> {
    this.orders.set(o.id, { ...o, tenantId, closedAt: null });
    for (const l of o.lines) this.orderLines.set(l.id, { ...l, tenantId, orderId: o.id, received: 0 });
  }

  private orderView(o: OrderRecord & { tenantId: string; closedAt: string | null }): InventoryOrder {
    const { tenantId: _t, lines: _l, ...rest } = o;
    return {
      ...rest,
      lines: [...this.orderLines.values()].filter((l) => l.orderId === o.id).map((l) => {
        const i = this.items.get(l.itemId);
        return { id: l.id, itemId: l.itemId, itemName: i?.name, unit: i?.unit, packUnit: i?.packUnit, packSize: i?.packSize ?? null, qty: l.qty, received: l.received };
      }),
    };
  }

  async getOrder(tenantId: string, id: string): Promise<InventoryOrder | null> {
    const o = this.orders.get(id);
    return o && o.tenantId === tenantId ? this.orderView(o) : null;
  }

  async listOrders(tenantId: string, q: { open?: boolean; limit?: number; offset?: number } = {}): Promise<InventoryOrder[]> {
    const from = q.offset ?? 0;
    return [...this.orders.values()].filter((o) => o.tenantId === tenantId && (!q.open || ['pending', 'ordered', 'partial'].includes(o.status)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).slice(from, from + (q.limit ?? 200)).map((o) => this.orderView(o));
  }

  async countOrders(tenantId: string, q: { open?: boolean } = {}): Promise<number> {
    return [...this.orders.values()].filter((o) => o.tenantId === tenantId && (!q.open || ['pending', 'ordered', 'partial'].includes(o.status))).length;
  }

  async updateOrder(tenantId: string, id: string, patch: Partial<Pick<InventoryOrder, 'status' | 'orderedAt' | 'dueOn' | 'runId' | 'fileId' | 'closedAt'>>): Promise<void> {
    const o = this.orders.get(id);
    if (o && o.tenantId === tenantId) Object.assign(o, patch);
  }

  async replaceOrderLines(tenantId: string, orderId: string, lines: { id: string; itemId: string; qty: number }[]): Promise<void> {
    for (const [k, l] of this.orderLines) if (l.tenantId === tenantId && l.orderId === orderId) this.orderLines.delete(k);
    for (const l of lines) this.orderLines.set(l.id, { ...l, tenantId, orderId, received: 0 });
  }

  async countOrdersInMonth(tenantId: string, yyyymm: string): Promise<number> {
    return [...this.orders.values()].filter((o) => o.tenantId === tenantId && o.number.startsWith(`PO-${yyyymm}-`)).length;
  }

  async addReceipt(tenantId: string, lineId: string, moveId: string, qty: number): Promise<void> {
    const l = this.orderLines.get(lineId);
    if (!l || l.tenantId !== tenantId) return;
    l.received += qty;
    this.orderReceipts.push({ tenantId, lineId, moveId, qty });
  }

  async removeReceipts(tenantId: string, moveIds: string[]): Promise<string[]> {
    const out = new Set<string>();
    for (let k = this.orderReceipts.length - 1; k >= 0; k--) {
      const r = this.orderReceipts[k]!;
      if (r.tenantId !== tenantId || !moveIds.includes(r.moveId)) continue;
      const l = this.orderLines.get(r.lineId);
      if (l) { l.received = Math.max(0, l.received - r.qty); out.add(l.orderId); }
      this.orderReceipts.splice(k, 1);
    }
    return [...out];
  }

  async onOrderByItem(tenantId: string): Promise<Map<string, { qty: number; due: string | null }>> {
    const out = new Map<string, { qty: number; due: string | null }>();
    for (const l of this.orderLines.values()) {
      const o = this.orders.get(l.orderId);
      if (l.tenantId !== tenantId || !o || !['ordered', 'partial'].includes(o.status)) continue;
      const left = Math.max(0, l.qty - l.received);
      if (left <= 0) continue;
      const cur = out.get(l.itemId) ?? { qty: 0, due: null };
      out.set(l.itemId, { qty: cur.qty + left, due: [cur.due, o.dueOn].filter((x): x is string => !!x).sort()[0] ?? null });
    }
    return out;
  }

  readonly dismissed = new Map<string, string[]>();

  async setDiscontinued(tenantId: string, itemId: string, current: InventoryDiscontinued | null, dismiss?: string): Promise<void> {
    const i = this.items.get(itemId);
    if (!i || i.tenantId !== tenantId) return;
    i.discontinued = current;
    if (dismiss) this.dismissed.set(itemId, [...(this.dismissed.get(itemId) ?? []), dismiss]);
  }

  async discontinuedDismissed(tenantId: string, itemId: string): Promise<string[]> {
    const i = this.items.get(itemId);
    return i && i.tenantId === tenantId ? this.dismissed.get(itemId) ?? [] : [];
  }

  async addCode(tenantId: string, itemId: string, value: string): Promise<boolean> {
    const k = `${tenantId}\u0000${value}`;
    const cur = this.codes.get(k);
    if (cur) return cur.itemId === itemId;
    this.codes.set(k, { tenantId, itemId });
    return true;
  }

  async removeCode(tenantId: string, itemId: string, value: string): Promise<void> {
    const k = `${tenantId}\u0000${value}`;
    if (this.codes.get(k)?.itemId === itemId) this.codes.delete(k);
  }

  async findItemByCode(tenantId: string, value: string): Promise<InventoryItem | null> {
    const hit = this.codes.get(`${tenantId}\u0000${value}`);
    if (hit) return this.getItem(tenantId, hit.itemId);
    const bySku = [...this.items.values()].find((i) => i.tenantId === tenantId && !i.deletedAt && i.sku && i.sku === value);
    return bySku ? this.withCodes(bySku) : null;
  }

  async listSuppliers(tenantId: string): Promise<InventorySupplier[]> {
    return [...this.suppliers.values()].filter((s) => s.tenantId === tenantId).map(({ tenantId: _t, ...s }) => s);
  }

  async saveSupplier(tenantId: string, s: InventorySupplier): Promise<void> {
    this.suppliers.set(s.id, { ...s, tenantId });
  }

  async listLocations(tenantId: string): Promise<InventoryLocation[]> {
    return [...this.locations.values()].filter((l) => l.tenantId === tenantId && !l.removed)
      .map(({ tenantId: _t, removed: _r, ...l }) => l);
  }

  async saveLocation(tenantId: string, loc: InventoryLocation): Promise<void> {
    this.locations.set(loc.id, { ...loc, tenantId, removed: false });
  }

  async removeLocation(tenantId: string, id: string): Promise<boolean> {
    const left = [...this.stock.values()].some((s) => s.tenantId === tenantId && s.locationId === id && s.qty !== 0);
    if (left) return false;
    const l = this.locations.get(id);
    if (l && l.tenantId === tenantId) l.removed = true;
    return true;
  }

  async findLot(tenantId: string, itemId: string, lot: string): Promise<LotRecord | null> {
    const l = [...this.lots.values()].find((x) => x.tenantId === tenantId && x.itemId === itemId && x.lot === lot);
    if (!l) return null;
    const { tenantId: _t, ...rec } = l;
    return rec;
  }

  async getLot(tenantId: string, id: string): Promise<LotRecord | null> {
    const l = this.lots.get(id);
    if (!l || l.tenantId !== tenantId) return null;
    const { tenantId: _t, ...rec } = l;
    return rec;
  }

  async countOpenedLots(tenantId: string, itemId: string): Promise<number> {
    return [...this.lots.values()].filter((x) => x.tenantId === tenantId && x.itemId === itemId && x.openedAt).length;
  }

  async setLotExpiry(tenantId: string, lotId: string, e: { expiresAt: string; expiresOn: string; by: string; at: string }): Promise<void> {
    const l = this.lots.get(lotId);
    if (l && l.tenantId === tenantId) { l.expiresAt = e.expiresAt; l.expiresOn = e.expiresOn; }
  }

  /** 使う速さに数える出庫か（廃棄は数えない。ただし開封品を捨てた分は数える。第29.8.1節）。 */
  private countsAsUse(m: { purpose?: InventoryOutPurpose | null; lotId: string | null }): boolean {
    return m.purpose !== 'disposal' || (!!m.lotId && !!this.lots.get(m.lotId)?.openedAt);
  }

  async saveLot(tenantId: string, lot: LotRecord): Promise<void> {
    const cur = [...this.lots.values()].find((x) => x.tenantId === tenantId && x.itemId === lot.itemId && x.lot === lot.lot);
    if (cur) { cur.expiresOn = lot.expiresOn ?? cur.expiresOn; return; }
    this.lots.set(lot.id, { ...lot, tenantId });
  }

  async listStock(tenantId: string, itemIds?: string[]): Promise<StockRecord[]> {
    return [...this.stock.values()]
      .filter((s) => s.tenantId === tenantId && s.qty !== 0 && (!itemIds || itemIds.includes(s.itemId)))
      .map((s) => {
        const lot = s.lotId ? this.lots.get(s.lotId) : undefined;
        const parent = lot?.parentLotId ? this.lots.get(lot.parentLotId) : undefined;
        return {
          itemId: s.itemId, locationId: s.locationId, lotId: s.lotId, lot: lot?.lot ?? null, expiresOn: lot?.expiresOn ?? null, qty: s.qty,
          ...(lot?.openedAt ? { openedAt: lot.openedAt, expiresAt: lot.expiresAt ?? null, parentLotId: lot.parentLotId ?? null, parentLot: parent?.lot ?? null } : {}),
        };
      })
      .sort((a, b) => (a.expiresOn ?? '9999').localeCompare(b.expiresOn ?? '9999'));
  }

  async heldByItem(tenantId: string, source?: ReservationRecord['source']): Promise<Map<string, number>> {
    const out = source ? new Map<string, number>() : new Map([...this.held].filter(([k]) => k.startsWith(`${tenantId}\u0000`)).map(([k, v]) => [k.split('\u0000')[1]!, v]));
    for (const r of this.reservations.values()) if (r.tenantId === tenantId && r.status === 'held' && (!source || r.source === source)) out.set(r.itemId, (out.get(r.itemId) ?? 0) + r.qty);
    return out;
  }

  async applyMoves(tenantId: string, moves: NewMove[]): Promise<void> {
    const bump = (m: NewMove, loc: string, d: number) => {
      const k = `${tenantId}\u0000${m.itemId}\u0000${loc}\u0000${m.lotId ?? ''}`;
      const cur = this.stock.get(k) ?? { tenantId, itemId: m.itemId, locationId: loc, lotId: m.lotId, qty: 0 };
      cur.qty += d;
      this.stock.set(k, cur);
    };
    for (const m of moves) {
      this.moves.push({ ...m, tenantId });
      if (m.kind === 'transfer') {
        if (m.fromLocationId) bump(m, m.fromLocationId, -Math.abs(m.delta));
        if (m.toLocationId) bump(m, m.toLocationId, Math.abs(m.delta));
      } else {
        const loc = m.delta >= 0 ? (m.toLocationId ?? m.fromLocationId) : (m.fromLocationId ?? m.toLocationId);
        if (loc) bump(m, loc, m.delta);
      }
    }
  }

  private toView(m: NewMove & { tenantId: string }): InventoryMove {
    return {
      id: m.id, kind: m.kind, itemId: m.itemId, itemName: this.items.get(m.itemId)?.name, lotId: m.lotId,
      lot: m.lotId ? this.lots.get(m.lotId)?.lot ?? null : null, ...(m.lotId && this.lots.get(m.lotId)?.openedAt ? { lotOpened: true } : {}),
      fromLocationId: m.fromLocationId, toLocationId: m.toLocationId,
      delta: m.delta, reason: m.reason, purpose: m.kind === 'out' ? m.purpose ?? null : null, source: m.source, reversalOf: m.reversalOf,
      createdBy: m.createdBy, createdAt: m.createdAt, placeBy: m.placeBy ?? null,
    };
  }

  async lastOutPurposes(tenantId: string, itemIds: string[]): Promise<Map<string, InventoryOutPurpose>> {
    const out = new Map<string, InventoryOutPurpose>();
    const want = new Set(itemIds);
    // 取り消しの記録は除き、新しいものから見る
    for (const m of [...this.moves].reverse()) {
      if (m.tenantId !== tenantId || m.kind !== 'out' || m.reversalOf || !m.purpose || !want.has(m.itemId) || out.has(m.itemId)) continue;
      out.set(m.itemId, m.purpose);
    }
    return out;
  }

  async getMove(tenantId: string, id: string): Promise<InventoryMove | null> {
    const m = this.moves.find((x) => x.tenantId === tenantId && x.id === id);
    return m ? this.toView(m) : null;
  }

  async listMoves(tenantId: string, q: MoveQuery): Promise<InventoryMove[]> {
    // 同じ時刻に入った記録は、後から入れたものを先に出す（並べ替えは、同じ時刻の順を変えない）
    return this.moves
      .filter((m) => m.tenantId === tenantId && (!q.itemId || m.itemId === q.itemId)
        && (!q.since || m.createdAt >= q.since) && (!q.until || m.createdAt < q.until))
      .reverse().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, q.limit ?? 200).map((m) => this.toView(m));
  }

  async isReversed(tenantId: string, moveId: string): Promise<boolean> {
    return this.moves.some((m) => m.tenantId === tenantId && m.reversalOf === moveId);
  }

  async siblings(tenantId: string, moveId: string): Promise<InventoryMove[]> {
    const o = this.moves.find((m) => m.tenantId === tenantId && m.id === moveId);
    if (!o) return [];
    return this.moves.filter((m) => m.tenantId === tenantId && m.batchId === o.batchId).map((m) => this.toView(m));
  }

  readonly counts = new Map<string, InventoryCount & { tenantId: string }>();
  readonly countLines = new Map<string, CountLineRecord & { tenantId: string; countId: string }>();

  async createCount(tenantId: string, c: InventoryCount): Promise<void> {
    this.counts.set(c.id, { ...c, status: 'open', tenantId });
  }

  async getCount(tenantId: string, id: string): Promise<InventoryCount | null> {
    const c = this.counts.get(id);
    if (!c || c.tenantId !== tenantId) return null;
    const { tenantId: _t, ...rest } = c;
    return rest;
  }

  async openCount(tenantId: string): Promise<InventoryCount | null> {
    const c = [...this.counts.values()].filter((x) => x.tenantId === tenantId && x.status === 'open').sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    return c ? this.getCount(tenantId, c.id) : null;
  }

  async listCounts(tenantId: string, limit = 20): Promise<InventoryCount[]> {
    const all = [...this.counts.values()].filter((x) => x.tenantId === tenantId).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit);
    return Promise.all(all.map((c) => this.getCount(tenantId, c.id) as Promise<InventoryCount>));
  }

  async addCountLine(tenantId: string, e: CountEntry): Promise<CountLineRecord> {
    const k = `${e.countId}\u0000${e.itemId}\u0000${e.locationId}\u0000${e.lotId ?? ''}`;
    const cur = this.countLines.get(k);
    const lot = e.lotId ? this.lots.get(e.lotId) : undefined;
    const next = {
      tenantId, countId: e.countId, itemId: e.itemId, locationId: e.locationId, lotId: e.lotId, lot: lot?.lot ?? null,
      expiresOn: lot?.expiresOn ?? null, counted: e.mode === 'set' || !cur ? e.qty : cur.counted + e.qty,
      bookAtCount: cur ? cur.bookAtCount : e.bookAtCount, countedBy: e.countedBy, updatedAt: e.at,
    };
    this.countLines.set(k, next);
    const { tenantId: _t, countId: _c, ...rest } = next;
    return rest;
  }

  async listCountLines(tenantId: string, countId: string): Promise<CountLineRecord[]> {
    return [...this.countLines.values()].filter((l) => l.tenantId === tenantId && l.countId === countId)
      .map(({ tenantId: _t, countId: _c, ...rest }) => rest);
  }

  async setCountStatus(tenantId: string, id: string, status: 'closed' | 'cancelled', userId: string, at: string): Promise<void> {
    const c = this.counts.get(id);
    if (c && c.tenantId === tenantId && c.status === 'open') Object.assign(c, { status, closedBy: userId, closedAt: at });
  }
  readonly bookingSources = new Map<string, InventoryBookingSource & { tenantId: string; hookHash: string; createdBy?: string }>();
  readonly bookings = new Map<string, Omit<BookingRecord, 'at'> & { tenantId: string; updatedAt: string }>();
  readonly reservations = new Map<string, ReservationRecord & { tenantId: string; status: InventoryReservationLine['status'] }>();
  readonly menuItems = new Map<string, MenuItemRecord[]>();

  async listBookingSources(tenantId: string): Promise<InventoryBookingSource[]> {
    return [...this.bookingSources.values()].filter((s) => s.tenantId === tenantId).map(({ tenantId: _t, hookHash: _h, createdBy: _c, ...s }) => s);
  }

  async createBookingSource(tenantId: string, s: { id: string; name: string; hookHash: string; createdBy: string; at: string }): Promise<void> {
    this.bookingSources.set(s.id, { id: s.id, name: s.name, mapping: null, status: 'active', createdAt: s.at, lastReceivedAt: null, tenantId, hookHash: s.hookHash, createdBy: s.createdBy });
  }

  async removeBookingSource(tenantId: string, id: string): Promise<BookingSourceRecord | null> {
    const s = this.bookingSources.get(id);
    if (!s || s.tenantId !== tenantId) return null;
    this.bookingSources.delete(id);
    const { tenantId: _t, ...rest } = s;
    return { ...rest, createdBy: s.createdBy ?? '' };
  }

  async restoreBookingSource(tenantId: string, r: BookingSourceRecord): Promise<void> {
    if (!this.bookingSources.has(r.id)) this.bookingSources.set(r.id, { ...r, tenantId });
  }

  async updateBookingSource(tenantId: string, id: string, patch: { mapping?: InventoryBookingMapping | null; status?: 'active' | 'stopped'; lastReceivedAt?: string }): Promise<void> {
    const s = this.bookingSources.get(id);
    if (!s || s.tenantId !== tenantId) return;
    if (patch.mapping !== undefined) s.mapping = patch.mapping;
    if (patch.status) s.status = patch.status;
    if (patch.lastReceivedAt) s.lastReceivedAt = patch.lastReceivedAt;
  }

  async findBookingSourceByHash(hookHash: string): Promise<{ id: string; tenantId: string; status: 'active' | 'stopped' } | null> {
    const s = [...this.bookingSources.values()].find((x) => x.hookHash === hookHash);
    return s ? { id: s.id, tenantId: s.tenantId, status: s.status } : null;
  }

  async upsertBooking(tenantId: string, b: BookingRecord): Promise<string> {
    const cur = [...this.bookings.values()].find((x) => x.tenantId === tenantId && x.sourceKey === b.sourceKey && x.externalId === b.externalId);
    if (cur) {
      Object.assign(cur, { startsAt: b.startsAt, menu: b.menu, status: b.status, updatedAt: b.at });
      return cur.id;
    }
    const { at, ...rest } = b;
    this.bookings.set(b.id, { ...rest, tenantId, updatedAt: at });
    return b.id;
  }

  private viewBooking(b: Omit<BookingRecord, 'at'> & { tenantId: string; updatedAt: string }): InventoryBooking {
    const src = this.bookingSources.get(b.sourceKey);
    return {
      id: b.id, sourceKey: b.sourceKey, sourceName: src?.name, externalId: b.externalId, startsAt: b.startsAt, menu: b.menu,
      status: b.status, mapped: b.mapped, updatedAt: b.updatedAt,
      lines: [...this.reservations.values()].filter((r) => r.tenantId === b.tenantId && r.bookingId === b.id)
        .map((r) => ({ id: r.id, itemId: r.itemId, itemName: this.items.get(r.itemId)?.name, unit: this.items.get(r.itemId)?.unit, qty: r.qty, status: r.status })),
    };
  }

  async getBooking(tenantId: string, id: string): Promise<InventoryBooking | null> {
    const b = this.bookings.get(id);
    return b && b.tenantId === tenantId ? this.viewBooking(b) : null;
  }

  async listBookings(tenantId: string, q: BookingQuery): Promise<InventoryBooking[]> {
    return [...this.bookings.values()]
      .filter((b) => b.tenantId === tenantId && (!q.from || (b.startsAt ?? '') >= q.from) && (!q.to || (b.startsAt !== null && b.startsAt < q.to))
        && (!q.status || b.status === q.status) && (!q.unmappedOnly || !b.mapped) && (q.menuKey === undefined || b.menu.toLowerCase() === q.menuKey))
      .sort((a, b) => (a.startsAt ?? '9999').localeCompare(b.startsAt ?? '9999'))
      .slice(0, q.limit ?? 200).map((b) => this.viewBooking(b));
  }

  async updateBooking(tenantId: string, id: string, patch: { status?: InventoryBookingStatus; mapped?: boolean; startsAt?: string | null; at: string }): Promise<void> {
    const b = this.bookings.get(id);
    if (!b || b.tenantId !== tenantId) return;
    if (patch.status) b.status = patch.status;
    if (patch.mapped !== undefined) b.mapped = patch.mapped;
    if (patch.startsAt !== undefined) b.startsAt = patch.startsAt;
    b.updatedAt = patch.at;
  }

  async addReservation(tenantId: string, r: ReservationRecord): Promise<void> {
    this.reservations.set(r.id, { ...r, tenantId, status: 'held' });
  }

  async setReservationStatus(tenantId: string, id: string, status: 'used' | 'cancelled'): Promise<void> {
    const r = this.reservations.get(id);
    if (r && r.tenantId === tenantId && r.status === 'held') r.status = status;
  }

  async setReservationTime(tenantId: string, bookingId: string, bookedAt: string | null): Promise<void> {
    for (const r of this.reservations.values()) if (r.tenantId === tenantId && r.bookingId === bookingId && r.status === 'held') r.bookedAt = bookedAt;
  }

  async listMenuItems(tenantId: string, menuKey: string): Promise<MenuItemRecord[]> {
    return [...(this.menuItems.get(`${tenantId}\u0000${menuKey}`) ?? [])];
  }

  async setMenuItems(tenantId: string, menuKey: string, rows: MenuItemRecord[]): Promise<void> {
    this.menuItems.set(`${tenantId}\u0000${menuKey}`, [...rows]);
  }

  readonly publications = new Map<string, PublicationRecord & { tenantId: string }>();

  private pub(tenantId: string, id: string) {
    const p = this.publications.get(`${tenantId}\u0000${id}`);
    return p && p.tenantId === tenantId ? p : null;
  }

  async listPublications(tenantId: string): Promise<PublicationRecord[]> {
    return [...this.publications.values()].filter((p) => p.tenantId === tenantId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).map(({ tenantId: _t, ...p }) => ({ ...p }));
  }

  async getPublication(tenantId: string, id: string): Promise<PublicationRecord | null> {
    const p = this.pub(tenantId, id);
    if (!p) return null;
    const { tenantId: _t, ...rest } = p;
    return { ...rest };
  }

  async createPublication(tenantId: string, p: { id: string; name: string; at: string }): Promise<void> {
    if (this.publications.has(`${tenantId}\u0000${p.id}`)) return;
    this.publications.set(`${tenantId}\u0000${p.id}`, {
      tenantId, id: p.id, name: p.name, key: null, scope: null, approvedBy: null, approvedAt: null, status: 'draft', snapshot: null, snapshotAt: null, createdAt: p.at,
    });
  }

  async renamePublication(tenantId: string, id: string, name: string): Promise<void> {
    const p = this.pub(tenantId, id);
    if (p) p.name = name;
  }

  async approvePublication(tenantId: string, id: string, a: { key: string; scope: InventoryPublicationScope; approvedBy: string; approvedAt: string }): Promise<void> {
    const p = this.pub(tenantId, id);
    if (!p) return;
    Object.assign(p, { key: p.key ?? a.key, scope: a.scope, approvedBy: a.approvedBy, approvedAt: a.approvedAt, status: 'live' });
  }

  async setPublicationStatus(tenantId: string, id: string, status: 'live' | 'stopped'): Promise<void> {
    const p = this.pub(tenantId, id);
    if (p) p.status = status;
  }

  async savePublicationSnapshot(tenantId: string, id: string, snapshot: InventoryPublicSnapshot, at: string): Promise<void> {
    const p = this.pub(tenantId, id);
    if (p) { p.snapshot = snapshot; p.snapshotAt = at; }
  }

  async deletePublication(tenantId: string, id: string): Promise<void> {
    this.publications.delete(`${tenantId}\u0000${id}`);
  }

  async findPublicationByKey(key: string): Promise<{ tenantId: string; status: 'draft' | 'live' | 'stopped'; snapshot: InventoryPublicSnapshot | null } | null> {
    for (const p of this.publications.values()) if (p.key === key) return { tenantId: p.tenantId, status: p.status, snapshot: p.snapshot };
    return null;
  }
}
