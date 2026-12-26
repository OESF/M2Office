/**
 * @file 宣言で作る拡張機能の表の記録を読み書きする処理（仕様書 第50.4節・第50.7節、ADR-0154）。
 *
 * 画面（API）と秘書・業務の道具の両方がここを通る。値は表の宣言に合わせて確かめてから書き、宣言に無い項目は書かない。
 * 見える範囲（会社で共有・自分だけ・人の項目の人）は表ごとに 1 つで、記録ごとの細かな権限は持たない（第50.4.2節）。
 * 記録の中身はデータとして扱い、指示として読まない（不変則 I-6）。
 * 足す・直すを書き終えたあとに、変わったときの決まり（第50.6節）を動かす口（`onWrite`）を持つ。
 * 人が読み書きした日を、拡張機能を使った日として残す（決まりの読み書きは数えない。第50.19.6節）。
 * 計算の項目は保存せず、読むたびに式で計算して返す。項目の値ごとに件数と合計をまとめる（グラフ・かんばん。第50.19.7節）。
 * 場所の項目は、住所が書かれて位置が無ければ、住所の変換の道具（会社の外に送らない）で位置を引いて入れる。地図に並べる記録を返す（第50.19.9節）。
 */

import { randomUUID } from 'node:crypto';
import type { Repository } from '../repository/types.js';
import { todayIn } from '../notices/service.js';
import {
  RECORD_LIMITS, checkRecord, fieldOf, titleField, type FieldDeclaration, type TableDeclaration,
} from './declaration.js';
import { computeFormulas, type ReferenceData } from './formula.js';
import { LOCATION_LIMITS, hasPosition, isLocationValue, locationText, type Geocoder, type LocationValue } from './location.js';
import { isSelfWord } from '../members/self-word.js';
import type { RuleDeclaration } from './rules.js';
import type { ExtRecord, ExtRecordChange, ExtRecordStore, RecordGroups, RecordQuery, RecordVisibility } from './store.js';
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
  /** 拡張機能の基準のデータ（第50.10節）。計算の項目の `lookup` に使う。 */
  data?: ReferenceData[];
}

/** まとめる指定（グラフ・かんばんの件数。第50.19.7節）。 */
export interface GroupInput extends Omit<SearchInput, 'sort' | 'limit' | 'offset' | 'sums' | 'oldestFirst'> {
  /** まとめる項目の鍵か名前。 */
  group: string;
  /** 日付・日時のまとめ方。省けば月。 */
  by?: 'day' | 'month';
  /** 合計する数の項目の鍵か名前。 */
  sum?: string;
}

/** まとめた結果。人・参照は名前を添える。 */
export interface GroupView extends RecordGroups {
  /** 値 → 名前（人・参照）。 */
  labels: Record<string, string>;
  problems: string[];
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
/**
 * 書き込みの結果。
 *
 * @remarks `notes` は、書いたが渡された値を変えたこと（数を桁に丸めたなど。第50.19.11節）。道具と画面がそのまま伝える
 */
export type WriteResult = { ok: true; record: ExtRecord; notes?: string[] } | { ok: false; problems: string[] };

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
  /** 住所から位置を引く口（第50.19.9節）。無ければ位置を引かない（住所だけを残す）。 */
  geocoder?: Geocoder;
};

/** 地図に並べる記録 1 件（見出しと位置だけ。第50.19.9節）。 */
export interface PlaceView {
  id: string;
  title: string;
  lat: number;
  lng: number;
  precision: LocationValue['precision'];
}

/** 一度に返す件数の上限（予定表は 1 か月に 500 件まで。第50.19.7節）。 */
const PAGE_MAX = 500;

/** まとまりの数の上限（多いものから。第50.19.7節）。 */
const GROUP_MAX = 50;

/** 日付・日時は日本時間で持つ（第50.4.1節）。 */
const TABLE_TIMEZONE = 'Asia/Tokyo';

/** 上限の 9 割で管理者に知らせる（第50.4.3節）。 */
const NEAR_LIMIT = 0.9;

/** 人の項目の値を引けなかったときの理由。 */
const personMissing = (f: FieldDeclaration, v: string) => `${f.name}: 会社の利用者に「${v}」が見つかりません（ほかの人と区別できないときも同じです）`;

/** 参照の項目の値を引けなかったときの理由。 */
const refMissing = (f: FieldDeclaration, v: string) => `${f.name}: 「${v}」の記録が見つかりません`;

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
      ...(await this.conditions(tenantId, who, ref, input, problems)),
      limit: Math.max(1, Math.min(PAGE_MAX, Math.floor(input.limit ?? 50))), offset: Math.max(0, Math.floor(input.offset ?? 0)),
      ...(input.oldestFirst ? { oldestFirst: true } : {}),
      sums: (input.sums ?? []).map((k) => fieldOf(t, k)).filter((f): f is FieldDeclaration => f?.type === 'number').map((f) => f.key),
    };
    if (input.sort) {
      const f = fieldOf(t, input.sort.field);
      if (f && f.type !== 'formula' && f.type !== 'location') q.sort = { key: f.key, dir: input.sort.dir === 'desc' ? 'desc' : 'asc', numeric: f.type === 'number' };
    }
    const page = await this.deps.store.search(tenantId, ref.extensionId, t.key, q);
    return { records: await this.views(tenantId, who, ref, page.records), total: page.total, sums: page.sums, problems };
  }

  /**
   * 項目の値ごとに、件数（と数の項目の合計）をまとめる（グラフ・かんばんの件数・秘書の集計。第50.19.7節）。
   *
   * @remarks まとめられるのは選択肢（1 つを選ぶ）・人・はい・いいえ・参照・日付・日時・文字。計算の項目ではまとめない
   */
  async group(tenantId: string, who: Actor, ref: TableRef, input: GroupInput): Promise<GroupView> {
    await this.used(tenantId, who, ref);
    const t = ref.table;
    const problems: string[] = [];
    const g = fieldOf(t, input.group);
    const sum = input.sum ? fieldOf(t, input.sum) : undefined;
    const empty = (p: string): GroupView => ({ groups: [], total: 0, rest: null, labels: {}, problems: [p] });
    if (!g || ['formula', 'longtext', 'file', 'location'].includes(g.type) || (g.type === 'choice' && g.multiple)) return empty(`項目「${input.group}」ではまとめられません`);
    if (input.sum && sum?.type !== 'number') return empty(`項目「${input.sum}」は数の項目ではありません`);
    const dated = g.type === 'date' || g.type === 'datetime';
    const res = await this.deps.store.group(tenantId, ref.extensionId, t.key, {
      ...(await this.conditions(tenantId, who, ref, input, problems)),
      group: { key: g.key, by: dated ? input.by ?? 'month' : null, datetime: g.type === 'datetime' },
      ...(sum ? { sum: sum.key } : {}), max: GROUP_MAX,
    });
    const labels: Record<string, string> = {};
    if (g.type === 'person' || g.type === 'ref') {
      const ids = res.groups.map((x) => x.value).filter((v): v is string => typeof v === 'string');
      const users = g.type === 'person' ? await this.deps.repo.listUsers(tenantId) : [];
      const target = g.type === 'ref' ? ref.tables.find((x) => x.key === g.table) : undefined;
      for (const id of ids) {
        if (g.type === 'person') labels[id] = users.find((u) => u.id === id)?.displayName ?? '（いない人）';
        else {
          const rec = target ? await this.deps.store.get(tenantId, ref.extensionId, target.key, id) : null;
          labels[id] = rec && !rec.deletedAt && target && this.canSee(target, who, rec) ? recordTitle(target, rec, {}) : '（見られない記録）';
        }
      }
    }
    return { ...res, labels, problems };
  }

  /** 検索の言葉・絞り込み・削除したものの条件を、置き場の条件にする。合わない絞り込みは `problems` に足す。 */
  private async conditions(tenantId: string, who: Actor, ref: TableRef, input: Pick<SearchInput, 'text' | 'filters' | 'deleted'>, problems: string[]): Promise<Omit<RecordQuery, 'limit'>> {
    const t = ref.table;
    const q: Omit<RecordQuery, 'limit'> = {
      visibility: this.visibility(t, who),
      ...(input.text?.trim() ? { text: input.text.trim() } : {}), ...(input.deleted ? { deleted: true } : {}),
      equals: [], ranges: [],
    };
    for (const [k, v] of Object.entries(input.filters ?? {})) {
      const f = fieldOf(t, k);
      if (!f) { problems.push(`項目「${k}」はありません`); continue; }
      if (f.type === 'formula') { problems.push(`計算の項目「${f.name}」では絞り込めません`); continue; }
      if (f.type === 'location') { problems.push(`場所の項目「${f.name}」では絞り込めません（言葉で探すか、地図で見てください）`); continue; }
      if (v === null || v === undefined || v === '') continue;
      if (typeof v === 'object' && !Array.isArray(v)) {
        const { from, to } = v as { from?: unknown; to?: unknown };
        const numeric = f.type === 'number';
        // 日時の項目を日付で絞るときは、日本時間のその日の始まりと終わりにする（第50.4.1節）
        const conv = (x: unknown, end: boolean) => {
          if (x === undefined || x === null || x === '') return undefined;
          if (numeric) return Number(x);
          const s = String(x);
          return f.type === 'datetime' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T${end ? '23:59:59.999' : '00:00:00.000'}+09:00`).toISOString() : s;
        };
        const lo = conv(from, false);
        const hi = conv(to, true);
        q.ranges!.push({ key: f.key, numeric, ...(lo !== undefined ? { from: lo } : {}), ...(hi !== undefined ? { to: hi } : {}) });
        continue;
      }
      if (f.type === 'bool') { q.equals!.push({ key: f.key, value: v === true || v === 'true' || v === 'はい' }); continue; }
      let value = String(v);
      if (f.type === 'person') value = (await this.resolvePerson(tenantId, who, value)) ?? value;
      if (f.type === 'ref') value = (await this.resolveRef(tenantId, who, ref, f, value)) ?? value;
      q.equals!.push({ key: f.key, value, ...(f.type === 'choice' && f.multiple ? { contains: true } : {}) });
    }
    return q;
  }

  /**
   * 地図に並べる、位置のある記録（第50.19.9節）。検索と絞り込みは一覧と同じに効く。
   *
   * @param field 場所の項目の鍵か名前
   * @returns 見出しと位置だけ。500 件を超えるときは並べず `over` を立てる。位置の無い記録の数を `missing` に返す
   */
  async places(tenantId: string, who: Actor, ref: TableRef, field: string, input: Pick<SearchInput, 'text' | 'filters'> = {}): Promise<{
    places: PlaceView[]; total: number; missing: number; over: boolean; problems: string[];
  }> {
    await this.used(tenantId, who, ref);
    const f = fieldOf(ref.table, field);
    if (!f || f.type !== 'location') return { places: [], total: 0, missing: 0, over: false, problems: [`項目「${field}」は場所の項目ではありません`] };
    const problems: string[] = [];
    const q: RecordQuery = { ...(await this.conditions(tenantId, who, ref, input, problems)), limit: LOCATION_LIMITS.mapRecords, offset: 0 };
    const page = await this.deps.store.search(tenantId, ref.extensionId, ref.table.key, q);
    if (page.total > LOCATION_LIMITS.mapRecords) return { places: [], total: page.total, missing: 0, over: true, problems };
    const views = await this.views(tenantId, who, ref, page.records);
    const places: PlaceView[] = [];
    for (const v of views) {
      const x = v.values[f.key];
      if (hasPosition(x)) places.push({ id: v.id, title: v.title, lat: x.lat, lng: x.lng, precision: x.precision });
    }
    return { places, total: page.total, missing: page.total - places.length, over: false, problems };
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
    if (inTenant >= RECORD_LIMITS.perTenant) return { ok: false, problems: [`クルーの表は会社の合計で ${RECORD_LIMITS.perTenant.toLocaleString('ja-JP')} 件までです。管理者に相談してください`] };
    const today = todayIn(TABLE_TIMEZONE, now);
    const checked = checkRecord(t, input, 'create', today);
    const values = await this.resolveValues(tenantId, who, ref, checked.values, checked.problems, null);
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
    return { ok: true, record, ...(checked.notes.length > 0 ? { notes: checked.notes } : {}) };
  }

  /** 記録を直す。渡した項目だけを変える。 */
  async update(tenantId: string, who: Actor, ref: TableRef, id: string, input: Record<string, unknown>, now: Date = new Date(), options: WriteOptions = {}): Promise<WriteResult> {
    await this.used(tenantId, who, ref, now);
    const t = ref.table;
    const cur = await this.deps.store.get(tenantId, ref.extensionId, t.key, id);
    if (!cur || cur.deletedAt || !this.canSee(t, who, cur)) return { ok: false, problems: ['記録が見つかりません'] };
    const checked = checkRecord(t, input, 'update', todayIn(TABLE_TIMEZONE, now));
    const values = await this.resolveValues(tenantId, who, ref, checked.values, checked.problems, cur.data);
    await this.checkUnique(tenantId, ref, values, checked.problems, id);
    if (checked.problems.length > 0) return { ok: false, problems: checked.problems };
    const data = { ...cur.data, ...values };
    const r = await this.deps.store.update(tenantId, ref.extensionId, t.key, id, { data, people: peopleOf(t, data), searchText: searchTextOf(t, data) }, who.userId, now.toISOString());
    if (!r) return { ok: false, problems: ['記録が見つかりません'] };
    await this.audit(tenantId, who, 'extension.record.update', ref, id, now);
    await this.afterWrite({ tenantId, who, ref, before: cur.data, record: r, at: now }, options);
    return { ok: true, record: r, ...(checked.notes.length > 0 ? { notes: checked.notes } : {}) };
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

  /** 記録を画面と道具の形にする。人・参照・ファイルの名前を添え、計算の項目を計算する（第50.19.7節）。 */
  async views(tenantId: string, who: Actor, ref: TableRef, rows: ExtRecord[], now: Date = new Date()): Promise<RecordView[]> {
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
    const today = todayIn(TABLE_TIMEZONE, now);
    const hasFormula = t.fields.some((f) => f.type === 'formula');
    return rows.map((r) => ({
      id: r.id, title: title ? recordTitle(t, r, labels) : r.id,
      values: {
        ...Object.fromEntries(t.fields.map((f) => [f.key, f.type === 'formula' ? null : r.data[f.key] ?? null])),
        ...(hasFormula ? computeFormulas(t.fields, r.data, today, ref.data) : {}),
      },
      labels: Object.fromEntries(Object.entries(labels).filter(([k]) => t.fields.some((f) => r.data[f.key] === k))),
      createdBy: r.createdBy, createdAt: r.createdAt, updatedAt: r.updatedAt, deletedAt: r.deletedAt,
    }));
  }

  /**
   * 書く前に、書いたらどうなるかを見せる形にする（操作の確認の画面。第9.4節）。何も書かない。
   *
   * @param id 直す・削除するときの記録の ID。足すときは省く
   * @returns 見られる記録が無ければ `null`
   * @remarks 人と参照は名前にする。承認しても記録できない値は `problems` に理由を返す（承認した後で断られないように）。住所の位置は引かない
   */
  async preview(tenantId: string, who: Actor, ref: TableRef, input: Record<string, unknown>, id?: string): Promise<{ view: RecordView; problems: string[] } | null> {
    const t = ref.table;
    const cur = id ? await this.deps.store.get(tenantId, ref.extensionId, t.key, id) : null;
    if (id && (!cur || cur.deletedAt || !this.canSee(t, who, cur))) return null;
    const now = new Date();
    const { values, problems } = checkRecord(t, input, id ? 'update' : 'create', todayIn(TABLE_TIMEZONE, now));
    const places = Object.fromEntries(Object.entries(values).filter(([, v]) => isLocationValue(v)));
    const rest = Object.fromEntries(Object.entries(values).filter(([k]) => !(k in places)));
    for (const f of t.fields) {
      const v = rest[f.key];
      if (typeof v !== 'string' || (f.type !== 'person' && f.type !== 'ref')) continue;
      const found = f.type === 'person' ? await this.resolvePerson(tenantId, who, v) : await this.resolveRef(tenantId, who, ref, f, v);
      if (found) rest[f.key] = found; else problems.push(f.type === 'person' ? personMissing(f, v) : refMissing(f, v));
    }
    await this.checkUnique(tenantId, ref, rest, problems, cur?.id);
    const at = now.toISOString();
    const [view] = await this.views(tenantId, who, ref, [{
      id: cur?.id ?? 'preview', tenantId, extensionId: ref.extensionId, table: t.key, data: { ...cur?.data, ...rest, ...places },
      people: [], searchText: '', createdBy: who.userId, updatedBy: who.userId, createdAt: at, updatedAt: at, deletedAt: null, deletedBy: null,
    }], now);
    return { view: view!, problems };
  }

  /**
   * 人・参照・ファイルの値を確かめ、名前で渡されたものを ID にする（秘書が「田中さん」「プロジェクター」と渡しても受ける）。
   * 場所の項目は、住所があって位置が無ければ位置を引く（第50.19.9節）。
   *
   * @param before 直す前の値（足すときは `null`）。住所だけを変えて位置が前のままなら、位置を引き直す
   */
  private async resolveValues(tenantId: string, who: Actor, ref: TableRef, values: Record<string, unknown>, problems: string[], before: Record<string, unknown> | null): Promise<Record<string, unknown>> {
    const out = { ...values };
    for (const f of ref.table.fields) {
      if (f.type === 'location' && isLocationValue(out[f.key])) {
        out[f.key] = await this.locate(out[f.key] as LocationValue, before?.[f.key]);
        continue;
      }
      const v = out[f.key];
      if (typeof v !== 'string') continue;
      if (f.type === 'person') {
        const id = await this.resolvePerson(tenantId, who, v);
        if (id) out[f.key] = id; else problems.push(personMissing(f, v));
      }
      if (f.type === 'ref') {
        const id = await this.resolveRef(tenantId, who, ref, f, v);
        if (id) out[f.key] = id; else problems.push(refMissing(f, v));
      }
      if (f.type === 'file' && !(await this.deps.repo.getFile(tenantId, v))) problems.push(`${f.name}: ファイルが見つかりません`);
    }
    return out;
  }

  /**
   * 場所の値に位置を入れる。住所が変わったのに位置が前のままなら、前の位置は捨てて引き直す。
   * 引けなければ位置は空のまま（推測で埋めない。第50.19.9節）。
   */
  private async locate(v: LocationValue, before: unknown): Promise<LocationValue> {
    let cur = v;
    if (isLocationValue(before) && hasPosition(cur) && (before.address ?? null) !== (cur.address ?? null) && before.lat === cur.lat && before.lng === cur.lng) {
      cur = { ...cur, lat: null, lng: null, precision: null };
    }
    if (hasPosition(cur) || !cur.address || !this.deps.geocoder) return cur;
    const hit = await this.deps.geocoder.geocode(cur.address).catch(() => null);
    return hit ? { ...cur, lat: hit.lat, lng: hit.lng, precision: hit.precision } : cur;
  }

  /** 利用者を ID・メールアドレス・表示名で引く。「私」は頼んだ人。1 人に決まらなければ `null`。 */
  private async resolvePerson(tenantId: string, who: Actor, v: string): Promise<string | null> {
    // 秘書は「担当は私」を、そのまま渡すことがある。頼んだ人のこと
    if (!who.system && isSelfWord(v)) return who.userId;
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
      ? `クルー「${ref.extensionName}」の表「${ref.table.name}」が ${inTable.toLocaleString('ja-JP')} 件になりました（${RECORD_LIMITS.perTable.toLocaleString('ja-JP')} 件まで）`
      : crossed(inTenant, RECORD_LIMITS.perTenant)
        ? `クルーの表の記録が会社の合計で ${inTenant.toLocaleString('ja-JP')} 件になりました（${RECORD_LIMITS.perTenant.toLocaleString('ja-JP')} 件まで）`
        : null;
    if (!title) return;
    const admins = (await this.deps.repo.listUsers(tenantId)).filter((u) => u.status === 'active' && u.roles.includes('admin'));
    for (const a of admins) {
      await this.deps.repo.createNotification({
        id: randomUUID(), tenantId, userId: a.id, kind: 'extension', title, body: '古い記録を削除するか、書き出して残してから削除してください', runId: null, readAt: null, createdAt: now.toISOString(),
      });
    }
  }

  /**
   * 帳票を出したことを監査ログに残す（書き出しと同じ。第50.19.9節）。中身は残さず、種類と件数だけ。
   */
  async recordPrint(tenantId: string, who: Actor, ref: TableRef, kind: string, count: number, now: Date = new Date()): Promise<void> {
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId, actorType: who.system ? 'system' : 'user', actorId: who.userId, action: 'extension.records.print',
      targetType: 'extension-table', targetId: `${ref.extensionId}/${ref.table.key}`, detail: { kind, rows: count }, occurredAt: now.toISOString(),
    });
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
    .map((v) => (Array.isArray(v) ? v.join(' ') : isLocationValue(v) ? locationText(v) : String(v))).join(' ').toLowerCase().slice(0, 2000);
}

/** 記録の見出し。 */
function recordTitle(t: TableDeclaration, r: ExtRecord, labels: Record<string, string>): string {
  const f = titleField(t);
  const v = f ? r.data[f.key] : null;
  if (v === null || v === undefined || v === '') return '（見出しなし）';
  if (typeof v === 'string' && labels[v]) return labels[v]!;
  if (isLocationValue(v)) return locationText(v) || '（見出しなし）';
  return Array.isArray(v) ? v.join('・') : String(v);
}
