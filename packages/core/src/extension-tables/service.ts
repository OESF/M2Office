/**
 * @file 宣言で作る拡張機能の表の記録を読み書きする処理（仕様書 第50.4節・第50.7節、ADR-0154）。
 *
 * 画面（API）と秘書・業務の道具の両方がここを通る。値は表の宣言に合わせて確かめてから書き、宣言に無い項目は書かない。
 * 見える範囲（会社で共有・自分だけ・人の項目の人）は表ごとに 1 つで、記録ごとの細かな権限は持たない（第50.4.2節）。
 * 記録の中身はデータとして扱い、指示として読まない（不変則 I-6）。
 * 足す・直すを書き終えたあとに、変わったときの決まり（第50.6節）を動かす口（`onWrite`）を持つ。
 * 人が読み書きした日を、拡張機能を使った日として残す（決まりの読み書きは数えない。第50.19.6節）。
 */

import { randomUUID } from 'node:crypto';
import type { Repository } from '../repository/types.js';
import { todayIn } from '../notices/service.js';
import {
  RECORD_LIMITS, checkRecord, fieldOf, titleField, type FieldDeclaration, type TableDeclaration,
} from './declaration.js';
import type { RuleDeclaration } from './rules.js';
import type { ExtRecord, ExtRecordChange, ExtRecordStore, RecordQuery, RecordVisibility } from './store.js';
import { extensionUseDay, type ExtensionUsageStore } from './usage.js';

/** 拡張機能の表 1 つと、参照の先を引くための同じ拡張機能の表。 */
export interface TableRef {
  extensionId: string;
  /** 拡張機能の名前（知らせと監査に使う）。 */
  extensionName: string;
  table: TableDeclaration;
  tables: TableDeclaration[];
  /** 拡張機能の決まり（第50.6節）。変わったときの決まりを動かすのに使う。 */
  rules?: RuleDeclaration[];
}

/**
 * 頼んだ人。管理者は会社で共有の表をすべて見られる（第50.4.2節）。
 * `system` は決まり（第50.6節）が書くときで、見える範囲に関わらず記録を読み書きする。`userId` には `rule:{決まりの名前}` を入れる。
 */
export interface Actor {
  userId: string;
  admin: boolean;
  system?: boolean;
}

/** 書くときの指定。 */
export interface WriteOptions {
  /** 決まりが書く・決まりが始めた業務が書くとき。変わったときの決まりを動かさない（決まりがつながって止まらなくなるのを防ぐ。第50.6節）。 */
  quiet?: boolean;
}

/** 書き終えたことの知らせ（変わったときの決まりを動かす）。 */
export interface WriteEvent {
  tenantId: string;
  who: Actor;
  ref: TableRef;
  /** 書く前の値（足したときは `null`）。 */
  before: Record<string, unknown> | null;
  record: ExtRecord;
  at: Date;
}

/** 探す条件（画面と道具から）。 */
export interface SearchInput {
  text?: string;
  /** 項目の鍵か名前 → 値。日付・日時・数は `{ from, to }` も書ける。 */
  filters?: Record<string, unknown>;
  sort?: { field: string; dir?: 'asc' | 'desc' };
  limit?: number;
  offset?: number;
  /** 合計を出す数の項目の鍵。 */
  sums?: string[];
  /** 削除の印の付いたもの（30 日のうち）を探す。 */
  deleted?: boolean;
  /** 並べ替えを書かないとき、古い順にする（決まりが古い記録から扱う。第50.6.3節）。 */
  oldestFirst?: boolean;
}

/** 書いた結果。合わなければ理由を返す（宣言に合わない値は書かない）。 */
export type WriteResult = { ok: true; record: ExtRecord } | { ok: false; problems: string[] };

/** 記録を画面と道具に返す形。人・参照は名前も添える。 */
export interface RecordView {
  id: string;
  title: string;
  values: Record<string, unknown>;
  /** 人・参照・ファイルの見出し（ID → 名前）。 */
  labels: Record<string, string>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

type Deps = {
  store: ExtRecordStore;
  repo: Pick<Repository, 'listUsers' | 'getFile' | 'createNotification' | 'appendAudit'>;
  /** 使った日の置き場（第50.19.6節）。無ければ残さない。 */
  usage?: ExtensionUsageStore;
};

/** 一度に返す件数の上限。 */
const PAGE_MAX = 200;

/** 日付・日時は日本時間で持つ（第50.4.1節）。 */
const TABLE_TIMEZONE = 'Asia/Tokyo';

/** 上限の 9 割で管理者に知らせる（第50.4.3節）。 */
const NEAR_LIMIT = 0.9;

export class ExtTableService {
  /** 書き終えたあとに呼ぶ（決まりを動かす）。失敗しても書き込みは取り消さない。 */
  private onWriteHandler: ((e: WriteEvent) => Promise<void>) | null = null;

  constructor(private readonly deps: Deps) {}

  /** 書き終えたあとに呼ぶ処理を決める（決まりを動かす仕組みが、作ったあとに結び付ける）。 */
  onWrite(handler: ((e: WriteEvent) => Promise<void>) | null): void {
    this.onWriteHandler = handler;
  }

  /** 書き終えたことを知らせる。書き込みと同じ処理の中では動かさない（第50.6.3節）。 */
  private async afterWrite(e: WriteEvent, options: WriteOptions): Promise<void> {
    if (options.quiet || !this.onWriteHandler || !(e.ref.rules?.length)) return;
    await this.onWriteHandler(e).catch(() => undefined);
  }

  /** その人に見える範囲（第50.4.2節）。 */
  visibility(t: TableDeclaration, who: Actor): RecordVisibility {
    if (who.system) return { kind: 'all' };
    if (t.scope === 'mine') return { kind: 'own', userId: who.userId };
    if (t.scope === 'people' && !who.admin) return { kind: 'people', userId: who.userId };
    return { kind: 'all' };
  }

  /** その人がその記録を見られるか。 */
  canSee(t: TableDeclaration, who: Actor, r: ExtRecord): boolean {
    if (who.system) return true;
    const v = this.visibility(t, who);
    if (v.kind === 'own') return r.createdBy === who.userId;
    if (v.kind === 'people') return r.createdBy === who.userId || r.people.includes(who.userId);
    return true;
  }

  /** 見える範囲の記録を探す。 */
  async search(tenantId: string, who: Actor, ref: TableRef, input: SearchInput = {}): Promise<{ records: RecordView[]; total: number; sums: Record<string, number>; problems: string[] }> {
    await this.used(tenantId, who, ref);
    const t = ref.table;
    const problems: string[] = [];
    const q: RecordQuery = {
      visibility: this.visibility(t, who), limit: Math.max(1, Math.min(PAGE_MAX, Math.floor(input.limit ?? 50))), offset: Math.max(0, Math.floor(input.offset ?? 0)),
      ...(input.text?.trim() ? { text: input.text.trim() } : {}), ...(input.deleted ? { deleted: true } : {}), ...(input.oldestFirst ? { oldestFirst: true } : {}),
      equals: [], ranges: [],
      sums: (input.sums ?? []).map((k) => fieldOf(t, k)).filter((f): f is FieldDeclaration => f?.type === 'number').map((f) => f.key),
    };
    for (const [k, v] of Object.entries(input.filters ?? {})) {
      const f = fieldOf(t, k);
      if (!f) { problems.push(`項目「${k}」はありません`); continue; }
      if (v === null || v === undefined || v === '') continue;
      if (typeof v === 'object' && !Array.isArray(v)) {
        const { from, to } = v as { from?: unknown; to?: unknown };
        const numeric = f.type === 'number';
        const conv = (x: unknown) => (x === undefined || x === null || x === '' ? undefined : numeric ? Number(x) : String(x));
        q.ranges!.push({ key: f.key, numeric, ...(conv(from) !== undefined ? { from: conv(from)! } : {}), ...(conv(to) !== undefined ? { to: conv(to)! } : {}) });
        continue;
      }
      if (f.type === 'bool') { q.equals!.push({ key: f.key, value: v === true || v === 'true' || v === 'はい' }); continue; }
      let value = String(v);
      if (f.type === 'person') value = (await this.resolvePerson(tenantId, value)) ?? value;
      if (f.type === 'ref') value = (await this.resolveRef(tenantId, who, ref, f, value)) ?? value;
      q.equals!.push({ key: f.key, value, ...(f.type === 'choice' && f.multiple ? { contains: true } : {}) });
    }
    if (input.sort) {
      const f = fieldOf(t, input.sort.field);
      if (f) q.sort = { key: f.key, dir: input.sort.dir === 'desc' ? 'desc' : 'asc', numeric: f.type === 'number' };
    }
    const page = await this.deps.store.search(tenantId, ref.extensionId, t.key, q);
    return { records: await this.views(tenantId, who, ref, page.records), total: page.total, sums: page.sums, problems };
  }

  /** 1 件を引く。見えなければ `null`。 */
  async get(tenantId: string, who: Actor, ref: TableRef, id: string): Promise<{ record: RecordView; referencedBy: { table: string; records: RecordView[] }[] } | null> {
    await this.used(tenantId, who, ref);
    const r = await this.deps.store.get(tenantId, ref.extensionId, ref.table.key, id);
    if (!r || !this.canSee(ref.table, who, r)) return null;
    // 参照されている記録（同じ拡張機能の表の参照の項目。見える範囲だけ）
    const referencedBy: { table: string; records: RecordView[] }[] = [];
    for (const other of ref.tables) {
      const refs = other.fields.filter((f) => f.type === 'ref' && f.table === ref.table.key).map((f) => ({ table: other.key, key: f.key }));
      if (refs.length === 0) continue;
      const rows = (await this.deps.store.referencing(tenantId, ref.extensionId, refs, id, 50)).filter((x) => this.canSee(other, who, x));
      if (rows.length > 0) referencedBy.push({ table: other.key, records: await this.views(tenantId, who, { ...ref, table: other }, rows) });
    }
    return { record: (await this.views(tenantId, who, ref, [r]))[0]!, referencedBy };
  }

  /** 変えた記録。見えなければ `null`。 */
  async history(tenantId: string, who: Actor, ref: TableRef, id: string): Promise<ExtRecordChange[] | null> {
    await this.used(tenantId, who, ref);
    const r = await this.deps.store.get(tenantId, ref.extensionId, ref.table.key, id);
    if (!r || !this.canSee(ref.table, who, r)) return null;
    return this.deps.store.history(tenantId, ref.extensionId, ref.table.key, id);
  }

  /**
   * 記録を足す。
   *
   * @remarks 宣言に合わない値・必須の欠け・重なり・上限を超えるときは足さず、理由を返す
   */
  async create(tenantId: string, who: Actor, ref: TableRef, input: Record<string, unknown>, now: Date = new Date(), options: WriteOptions = {}): Promise<WriteResult> {
    await this.used(tenantId, who, ref, now);
    const t = ref.table;
    const [inTable, inTenant] = await Promise.all([
      this.deps.store.count(tenantId, ref.extensionId, t.key), this.deps.store.count(tenantId),
    ]);
    if (inTable >= RECORD_LIMITS.perTable) return { ok: false, problems: [`表「${t.name}」は ${RECORD_LIMITS.perTable.toLocaleString('ja-JP')} 件までです。古い記録を削除してください`] };
    if (inTenant >= RECORD_LIMITS.perTenant) return { ok: false, problems: [`拡張機能の表は会社の合計で ${RECORD_LIMITS.perTenant.toLocaleString('ja-JP')} 件までです。管理者に相談してください`] };
    const today = todayIn(TABLE_TIMEZONE, now);
    const checked = checkRecord(t, input, 'create', today);
    const values = await this.resolveValues(tenantId, who, ref, checked.values, checked.problems);
    await this.checkUnique(tenantId, ref, values, checked.problems);
    if (checked.problems.length > 0) return { ok: false, problems: checked.problems };
    const at = now.toISOString();
    const record: ExtRecord = {
      id: randomUUID(), tenantId, extensionId: ref.extensionId, table: t.key, data: values,
      people: peopleOf(t, values), searchText: searchTextOf(t, values),
      createdBy: who.userId, updatedBy: who.userId, createdAt: at, updatedAt: at, deletedAt: null, deletedBy: null,
    };
    await this.deps.store.create(record);
    await this.audit(tenantId, who, 'extension.record.create', ref, record.id, now);
    await this.warnNearLimit(tenantId, ref, inTable + 1, inTenant + 1, now);
    await this.afterWrite({ tenantId, who, ref, before: null, record, at: now }, options);
    return { ok: true, record };
  }

  /** 記録を直す。渡した項目だけを変える。 */
  async update(tenantId: string, who: Actor, ref: TableRef, id: string, input: Record<string, unknown>, now: Date = new Date(), options: WriteOptions = {}): Promise<WriteResult> {
    await this.used(tenantId, who, ref, now);
    const t = ref.table;
    const cur = await this.deps.store.get(tenantId, ref.extensionId, t.key, id);
    if (!cur || cur.deletedAt || !this.canSee(t, who, cur)) return { ok: false, problems: ['記録が見つかりません'] };
    const checked = checkRecord(t, input, 'update', todayIn(TABLE_TIMEZONE, now));
    const values = await this.resolveValues(tenantId, who, ref, checked.values, checked.problems);
    await this.checkUnique(tenantId, ref, values, checked.problems, id);
    if (checked.problems.length > 0) return { ok: false, problems: checked.problems };
    const data = { ...cur.data, ...values };
    const r = await this.deps.store.update(tenantId, ref.extensionId, t.key, id, { data, people: peopleOf(t, data), searchText: searchTextOf(t, data) }, who.userId, now.toISOString());
    if (!r) return { ok: false, problems: ['記録が見つかりません'] };
    await this.audit(tenantId, who, 'extension.record.update', ref, id, now);
    await this.afterWrite({ tenantId, who, ref, before: cur.data, record: r, at: now }, options);
    return { ok: true, record: r };
  }

  /** 削除の印を付ける（30 日は戻せる）。`restore` で外す。 */
  async setDeleted(tenantId: string, who: Actor, ref: TableRef, id: string, deleted: boolean, now: Date = new Date()): Promise<WriteResult> {
    await this.used(tenantId, who, ref, now);
    const cur = await this.deps.store.get(tenantId, ref.extensionId, ref.table.key, id);
    if (!cur || !this.canSee(ref.table, who, cur)) return { ok: false, problems: ['記録が見つかりません'] };
    const r = await this.deps.store.setDeleted(tenantId, ref.extensionId, ref.table.key, id, deleted, who.userId, now.toISOString());
    if (!r) return { ok: false, problems: [deleted ? 'すでに削除しています' : '削除していません'] };
    await this.audit(tenantId, who, deleted ? 'extension.record.delete' : 'extension.record.restore', ref, id, now);
    return { ok: true, record: r };
  }

  /**
   * 人が使った日を残す（片付けていれば戻る。第50.19.6節）。決まり（`system`）の読み書きは数えない。
   *
   * @remarks 残せなくても、読み書きは止めない
   */
  private async used(tenantId: string, who: Actor, ref: TableRef, now: Date = new Date()): Promise<void> {
    if (who.system || !this.deps.usage) return;
    await this.deps.usage.touch(tenantId, ref.extensionId, extensionUseDay(now)).catch(() => undefined);
  }

  /** 記録を画面と道具の形にする。人・参照・ファイルの名前を添える。 */
  async views(tenantId: string, who: Actor, ref: TableRef, rows: ExtRecord[]): Promise<RecordView[]> {
    const t = ref.table;
    const labels: Record<string, string> = {};
    const needUsers = rows.some((r) => t.fields.some((f) => f.type === 'person' && r.data[f.key]));
    const users = needUsers ? await this.deps.repo.listUsers(tenantId) : [];
    const title = titleField(t);
    for (const r of rows) {
      for (const f of t.fields) {
        const v = r.data[f.key];
        if (typeof v !== 'string' || labels[v]) continue;
        if (f.type === 'person') labels[v] = users.find((u) => u.id === v)?.displayName ?? '（いない人）';
        if (f.type === 'ref' && f.table) {
          const target = ref.tables.find((x) => x.key === f.table);
          const rec = target ? await this.deps.store.get(tenantId, ref.extensionId, target.key, v) : null;
          labels[v] = rec && !rec.deletedAt && target && this.canSee(target, who, rec) ? recordTitle(target, rec, {}) : '（見られない記録）';
        }
        if (f.type === 'file') labels[v] = (await this.deps.repo.getFile(tenantId, v))?.name ?? '（無いファイル）';
      }
    }
    return rows.map((r) => ({
      id: r.id, title: title ? recordTitle(t, r, labels) : r.id,
      values: Object.fromEntries(t.fields.map((f) => [f.key, r.data[f.key] ?? null])),
      labels: Object.fromEntries(Object.entries(labels).filter(([k]) => t.fields.some((f) => r.data[f.key] === k))),
      createdBy: r.createdBy, createdAt: r.createdAt, updatedAt: r.updatedAt, deletedAt: r.deletedAt,
    }));
  }

  /**
   * 人・参照・ファイルの値を確かめ、名前で渡されたものを ID にする（秘書が「田中さん」「プロジェクター」と渡しても受ける）。
   */
  private async resolveValues(tenantId: string, who: Actor, ref: TableRef, values: Record<string, unknown>, problems: string[]): Promise<Record<string, unknown>> {
    const out = { ...values };
    for (const f of ref.table.fields) {
      const v = out[f.key];
      if (typeof v !== 'string') continue;
      if (f.type === 'person') {
        const id = await this.resolvePerson(tenantId, v);
        if (id) out[f.key] = id; else problems.push(`${f.name}: 会社の利用者に「${v}」が見つかりません（ほかの人と区別できないときも同じです）`);
      }
      if (f.type === 'ref') {
        const id = await this.resolveRef(tenantId, who, ref, f, v);
        if (id) out[f.key] = id; else problems.push(`${f.name}: 「${v}」の記録が見つかりません`);
      }
      if (f.type === 'file' && !(await this.deps.repo.getFile(tenantId, v))) problems.push(`${f.name}: ファイルが見つかりません`);
    }
    return out;
  }

  /** 利用者を ID・メールアドレス・表示名で引く。1 人に決まらなければ `null`。 */
  private async resolvePerson(tenantId: string, v: string): Promise<string | null> {
    const users = (await this.deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active');
    const exact = users.find((u) => u.id === v || u.email.toLowerCase() === v.toLowerCase());
    if (exact) return exact.id;
    const name = v.replace(/(さん|様|さま|君|くん)$/, '').replace(/\s+/g, '');
    const hits = users.filter((u) => u.displayName.replace(/\s+/g, '').includes(name));
    return name && hits.length === 1 ? hits[0]!.id : null;
  }

  /** 参照の記録を ID か見出しで引く。1 件に決まらなければ `null`。 */
  private async resolveRef(tenantId: string, who: Actor, ref: TableRef, f: FieldDeclaration, v: string): Promise<string | null> {
    const target = ref.tables.find((x) => x.key === f.table);
    if (!target) return null;
    const byId = await this.deps.store.get(tenantId, ref.extensionId, target.key, v);
    if (byId && !byId.deletedAt && this.canSee(target, who, byId)) return byId.id;
    const title = titleField(target);
    if (!title) return null;
    const page = await this.deps.store.search(tenantId, ref.extensionId, target.key, { visibility: this.visibility(target, who), text: v, limit: 20 });
    const exact = page.records.filter((r) => String(r.data[title.key] ?? '') === v);
    if (exact.length === 1) return exact[0]!.id;
    return page.records.length === 1 ? page.records[0]!.id : null;
  }

  /** 重ならない項目を確かめる。 */
  private async checkUnique(tenantId: string, ref: TableRef, values: Record<string, unknown>, problems: string[], exceptId?: string): Promise<void> {
    for (const f of ref.table.fields) {
      const v = values[f.key];
      if (!f.unique || v === null || v === undefined) continue;
      if (await this.deps.store.exists(tenantId, ref.extensionId, ref.table.key, f.key, String(v), exceptId)) problems.push(`${f.name}「${String(v)}」はすでにあります`);
    }
  }

  /** 上限の 9 割を超えたときに 1 度だけ管理者に知らせる。 */
  private async warnNearLimit(tenantId: string, ref: TableRef, inTable: number, inTenant: number, now: Date): Promise<void> {
    const crossed = (n: number, max: number) => n === Math.ceil(max * NEAR_LIMIT);
    const title = crossed(inTable, RECORD_LIMITS.perTable)
      ? `拡張機能「${ref.extensionName}」の表「${ref.table.name}」が ${inTable.toLocaleString('ja-JP')} 件になりました（${RECORD_LIMITS.perTable.toLocaleString('ja-JP')} 件まで）`
      : crossed(inTenant, RECORD_LIMITS.perTenant)
        ? `拡張機能の表の記録が会社の合計で ${inTenant.toLocaleString('ja-JP')} 件になりました（${RECORD_LIMITS.perTenant.toLocaleString('ja-JP')} 件まで）`
        : null;
    if (!title) return;
    const admins = (await this.deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active' && u.roles.includes('admin'));
    for (const a of admins) {
      await this.deps.repo.createNotification({
        id: randomUUID(), tenantId, userId: a.id, kind: 'extension', title, body: '古い記録を削除するか、書き出して残してから削除してください', runId: null, readAt: null, createdAt: now.toISOString(),
      });
    }
  }

  private async audit(tenantId: string, who: Actor, action: string, ref: TableRef, recordId: string, now: Date): Promise<void> {
    // 記録の中身は監査ログに残さない（足し引きの事実だけ。中身は変えた記録にある）
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId, actorType: who.system ? 'system' : 'user', actorId: who.userId, action, targetType: 'extension-record', targetId: recordId,
      detail: { extensionId: ref.extensionId, table: ref.table.key }, occurredAt: now.toISOString(),
    });
  }
}

/** 記録の人の項目に入っている利用者（「人の項目の人」の見える範囲に使う）。 */
export function peopleOf(t: TableDeclaration, data: Record<string, unknown>): string[] {
  return [...new Set(t.fields.filter((f) => f.type === 'person').map((f) => data[f.key]).filter((v): v is string => typeof v === 'string'))];
}

/** 探すときに使う項目と見出しの項目の文字をつなぐ（小文字）。 */
export function searchTextOf(t: TableDeclaration, data: Record<string, unknown>): string {
  const title = titleField(t);
  return t.fields.filter((f) => f.search || f.key === title?.key || f.type === 'barcode')
    .map((f) => data[f.key]).filter((v) => v !== null && v !== undefined)
    .map((v) => (Array.isArray(v) ? v.join(' ') : String(v))).join(' ').toLowerCase().slice(0, 2000);
}

/** 記録の見出し。 */
function recordTitle(t: TableDeclaration, r: ExtRecord, labels: Record<string, string>): string {
  const f = titleField(t);
  const v = f ? r.data[f.key] : null;
  if (v === null || v === undefined || v === '') return '（見出しなし）';
  if (typeof v === 'string' && labels[v]) return labels[v]!;
  return Array.isArray(v) ? v.join('・') : String(v);
}
