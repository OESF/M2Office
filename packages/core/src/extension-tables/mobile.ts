/**
 * @file 宣言で作る拡張機能のスマホのページ（バーコードを読んで記録を引き、ボタン 1 つで直す・足す）の宣言と動き（仕様書 第50.5.1節、Q-404）。
 *
 * 画面の宣言（`screens/{表}.json`）の `mobile` に、出す項目と操作のボタンを書く。宣言が無くても、
 * バーコードの項目を持つ表なら M2Office がスマホのページを作る（ボタンは「直す」と、参照する表の「〇〇を足す」だけ）。
 * ボタンで書いた記録も、表の道具と同じ確かめ（ExtTableService）を通り、変えた記録に残る。
 */

import { todayIn } from '../notices/service.js';
import { fieldOf, type ScreenDeclaration, type TableDeclaration } from './declaration.js';
import { matchesConditions, normalizeRule, resolveSpecial, specialProblem, type RuleCondition } from './rules.js';
import type { Actor, ExtTableService, RecordView, TableRef } from './service.js';
import type { ExtRecord } from './store.js';

/** 操作のボタン（第50.5.1節）。 */
export interface MobileAction {
  /** ボタンの名前（「貸す」「返す」）。 */
  name: string;
  /** update: 読んだ記録を直す・create: 読んだ記録を参照する表に足す・update-related: 読んだ記録を参照する記録の新しい 1 件を直す。 */
  kind: 'update' | 'create' | 'update-related';
  /** create・update-related の相手の表の鍵。 */
  table?: string;
  /** 相手の表の、読んだ記録を指す参照の項目の鍵（1 つしか無ければ省ける）。 */
  field?: string;
  /** 入れる値。決まった値・`$me`・`$today`・`$now`・`$record`・空（null）。 */
  values: Record<string, unknown>;
  /** 読んだ記録がこの条件に合うときだけボタンを出す。 */
  if?: RuleCondition[];
  /** update-related で直す相手の条件（「貸し出し中」）。 */
  where?: RuleCondition[];
}

/** スマホのページの宣言（画面の宣言の `mobile`）。 */
export interface MobileScreen {
  /** 読んだ記録に出す項目の鍵。省けば一覧の列。 */
  fields?: string[];
  actions?: MobileAction[];
}

/** 画面に渡すスマホのページの形。バーコードの項目が無い表は `null`。 */
export interface MobileView {
  /** 読んだ値を引く項目（バーコードの項目）。 */
  barcode: string[];
  fields: string[];
  actions: { name: string; kind: MobileAction['kind']; table: string }[];
  /** 宣言が無いときに出す「〇〇を足す」の相手（この表を参照する表と参照の項目）。 */
  related: { table: string; field: string }[];
}

/** ボタンの上限。 */
const ACTIONS_MAX = 6;

/**
 * スマホのページの宣言を確かめ、項目を鍵に直す。
 *
 * @returns 直した宣言（問題があれば `null`）と問題
 */
export function normalizeMobile(raw: unknown, t: TableDeclaration, tables: TableDeclaration[]): { mobile: MobileScreen | null; problems: string[] } {
  const p: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { mobile: null, problems: ['mobile はオブジェクトで書きます'] };
  const m = raw as Record<string, unknown>;
  if (!t.fields.some((f) => f.type === 'barcode')) p.push(`スマホのページには、表「${t.name}」にバーコードの項目が要ります`);
  const fields: string[] = [];
  if (m['fields'] !== undefined) {
    if (!Array.isArray(m['fields'])) p.push('mobile.fields は項目の一覧で書きます');
    else for (const k of m['fields'] as unknown[]) {
      const f = typeof k === 'string' ? fieldOf(t, k) : undefined;
      if (f) fields.push(f.key); else p.push(`mobile.fields の ${String(k)} は表「${t.name}」にありません`);
    }
  }
  const actions: MobileAction[] = [];
  const rawActions = m['actions'] ?? [];
  if (!Array.isArray(rawActions) || rawActions.length > ACTIONS_MAX) p.push(`mobile.actions は ${ACTIONS_MAX} までの一覧で書きます`);
  else for (const [i, a] of rawActions.entries()) {
    const n = normalizeAction(a, t, tables, `mobile.actions ${i + 1}`, p);
    if (n) actions.push(n);
  }
  return { mobile: p.length > 0 ? null : { ...(fields.length > 0 ? { fields } : {}), actions }, problems: p };
}

function normalizeAction(raw: unknown, t: TableDeclaration, tables: TableDeclaration[], label: string, p: string[]): MobileAction | null {
  if (!raw || typeof raw !== 'object') { p.push(`${label}: オブジェクトで書いてください`); return null; }
  const a = raw as Record<string, unknown>;
  const name = typeof a['name'] === 'string' ? a['name'].trim() : '';
  if (!name || name.length > 12) p.push(`${label}: name（ボタンの名前）を 12 字までで書いてください`);
  const kind = a['kind'];
  if (kind !== 'update' && kind !== 'create' && kind !== 'update-related') { p.push(`${label}: kind は update・create・update-related のどれかです`); return null; }
  let target = t;
  let refField: string | undefined;
  if (kind !== 'update') {
    const other = tables.find((x) => x.key === a['table']) ?? tables.find((x) => x.name === a['table']);
    if (!other) { p.push(`${label}: table（${String(a['table'] ?? '書かれていません')}）の表がありません`); return null; }
    const refs = other.fields.filter((f) => f.type === 'ref' && f.table === t.key);
    const chosen = a['field'] !== undefined ? refs.find((f) => f.key === a['field'] || f.name === a['field']) : refs.length === 1 ? refs[0] : undefined;
    if (!chosen) { p.push(`${label}: 表「${other.name}」に、表「${t.name}」を指す参照の項目が 1 つに決まりません（field に書いてください）`); return null; }
    target = other;
    refField = chosen.key;
  }
  // 条件と値の確かめは決まりと同じ（読んだ記録の条件は if、相手の条件は where）
  const conds = (rawConds: unknown, table: TableDeclaration, at: string): RuleCondition[] => {
    if (rawConds === undefined) return [];
    const r = normalizeRule('x', { name: 'x', table: table.key, when: { kind: 'created' }, if: rawConds, do: [{ type: 'notify', to: ['creator'] }] }, [table]);
    p.push(...r.problems.map((x) => `${label}.${at}: ${x}`));
    return r.rule?.if ?? [];
  };
  const ifConds = conds(a['if'], t, 'if');
  const whereConds = kind === 'update-related' ? conds(a['where'], target, 'where') : [];
  if (kind !== 'update-related' && a['where'] !== undefined) p.push(`${label}: where は update-related にだけ書けます`);
  const values: Record<string, unknown> = {};
  const rawValues = a['values'];
  if (!rawValues || typeof rawValues !== 'object' || Array.isArray(rawValues)) p.push(`${label}: values（入れる値）を書いてください`);
  else for (const [k, v] of Object.entries(rawValues as Record<string, unknown>)) {
    const f = fieldOf(target, k);
    if (!f) { p.push(`${label}: values の ${k} は表「${target.name}」にありません`); continue; }
    const special = specialProblem(f, v, true);
    if (special === null) { values[f.key] = v; continue; }
    if (special) { p.push(`${label}: ${special}`); continue; }
    if (['person', 'ref', 'file'].includes(f.type) && v !== null) { p.push(`${label}: 人・参照・ファイルの項目には $me・$record・空（null）だけを入れられます`); continue; }
    values[f.key] = v;
  }
  if (kind === 'create' && refField) values[refField] = '$record';
  if (kind !== 'create' && Object.keys(values).length === 0) p.push(`${label}: 直す項目を values に書いてください`);
  return {
    name, kind, values,
    ...(kind !== 'update' ? { table: target.key, field: refField } : {}),
    ...(ifConds.length > 0 ? { if: ifConds } : {}), ...(whereConds.length > 0 ? { where: whereConds } : {}),
  };
}

/**
 * 表のスマホのページ（第50.5.1節）。宣言が無くても、バーコードの項目があれば作る（Q-404 は案 A）。
 *
 * @param columns 宣言が無いときに出す項目（一覧の列）
 */
export function mobileFor(t: TableDeclaration, declared: ScreenDeclaration | undefined, tables: TableDeclaration[], columns: string[]): MobileView | null {
  const barcode = t.fields.filter((f) => f.type === 'barcode').map((f) => f.key);
  if (barcode.length === 0) return null;
  const m = declared?.mobile;
  const related = tables.flatMap((o) => o.fields.filter((f) => f.type === 'ref' && f.table === t.key).map((f) => ({ table: o.key, field: f.key })));
  return {
    barcode, fields: m?.fields ?? columns,
    actions: (m?.actions ?? []).map((a) => ({ name: a.name, kind: a.kind, table: a.table ?? t.key })),
    related: m?.actions?.length ? [] : related,
  };
}

/** 読んだ記録に出すもの。 */
export interface ScanHit {
  record: RecordView;
  /** 使えるボタン（宣言の順の番号と、その場で尋ねる項目）。 */
  actions: { index: number; name: string; needs: string[] }[];
  /** この記録を参照する記録のうち新しいもの（表ごとに 3 件まで）。 */
  related: { table: string; records: RecordView[] }[];
}

/**
 * 読んだ値で記録を引き、使えるボタンを添える。
 *
 * @remarks 見える範囲の記録だけ。バーコードの項目のどれかが読んだ値と等しいものを返す（重ならない項目でなければ 2 件以上もある）
 */
export async function scanRecords(service: ExtTableService, tenantId: string, who: Actor, ref: TableRef, actions: MobileAction[], code: string, now: Date = new Date()): Promise<ScanHit[]> {
  const t = ref.table;
  const value = code.trim();
  if (!value) return [];
  const seen = new Set<string>();
  const hits: ScanHit[] = [];
  for (const f of t.fields.filter((x) => x.type === 'barcode')) {
    const res = await service.search(tenantId, who, ref, { filters: { [f.key]: value }, limit: 10 });
    for (const r of res.records) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      hits.push({ record: r, actions: [], related: [] });
    }
  }
  const today = todayIn('Asia/Tokyo', now);
  for (const h of hits) {
    const full = await service.get(tenantId, who, ref, h.record.id);
    h.related = (full?.referencedBy ?? []).map((x) => ({ table: x.table, records: x.records.slice(0, 3) }));
    for (const [index, a] of actions.entries()) {
      if (!matchesConditions(t, a.if, h.record.values, today)) continue;
      if (a.kind === 'update-related' && !(await relatedTarget(service, tenantId, who, ref, a, h.record.id, today))) continue;
      const target = a.kind === 'update' ? t : ref.tables.find((x) => x.key === a.table)!;
      // 足すときは、決めていない必須の項目だけをその場で尋ねる
      const needs = a.kind === 'create'
        ? target.fields.filter((f) => f.required && (f.default === undefined || f.default === null) && !(f.key in a.values)).map((f) => f.key)
        : [];
      hits[hits.indexOf(h)]!.actions.push({ index, name: a.name, needs });
    }
  }
  return hits;
}

/** update-related の相手（読んだ記録を参照し、条件に合う新しい 1 件）。 */
async function relatedTarget(service: ExtTableService, tenantId: string, who: Actor, ref: TableRef, a: MobileAction, recordId: string, today: string): Promise<RecordView | null> {
  const target = ref.tables.find((x) => x.key === a.table);
  if (!target || !a.field) return null;
  const res = await service.search(tenantId, who, { ...ref, table: target }, { filters: { [a.field]: recordId }, limit: 50 });
  return res.records.find((r) => matchesConditions(target, a.where, r.values, today)) ?? null;
}

/**
 * ボタンを押したときの書き込み（第50.5.1節）。
 *
 * @param input その場で尋ねた項目の値（鍵か名前 → 値）
 * @returns 書いた記録（相手の表のこともある）と、その表の鍵。書けなければ理由
 */
export async function runMobileAction(
  service: ExtTableService, tenantId: string, who: Actor, ref: TableRef, actions: MobileAction[], recordId: string, index: number,
  input: Record<string, unknown>, now: Date = new Date(),
): Promise<{ ok: true; table: string; record: ExtRecord } | { ok: false; problems: string[] }> {
  const a = actions[index];
  if (!a) return { ok: false, problems: ['そのボタンはありません'] };
  const cur = await service.get(tenantId, who, ref, recordId);
  if (!cur) return { ok: false, problems: ['記録が見つかりません'] };
  const today = todayIn('Asia/Tokyo', now);
  if (!matchesConditions(ref.table, a.if, cur.record.values, today)) return { ok: false, problems: ['いまはこのボタンを使えません（記録の状態が変わりました）'] };
  const values = resolveSpecial(a.values, { today, now, me: who.userId, record: recordId });
  if (a.kind === 'update') {
    const r = await service.update(tenantId, who, ref, recordId, values, now);
    return r.ok ? { ok: true, table: ref.table.key, record: r.record } : r;
  }
  const target = ref.tables.find((x) => x.key === a.table);
  if (!target) return { ok: false, problems: ['相手の表がありません'] };
  const tref: TableRef = { ...ref, table: target };
  if (a.kind === 'create') {
    // その場で尋ねた項目は、宣言で決めていないものだけを受ける
    const asked = Object.fromEntries(Object.entries(input).filter(([k]) => {
      const f = fieldOf(target, k);
      return f && !(f.key in a.values);
    }));
    const r = await service.create(tenantId, who, tref, { ...asked, ...values }, now);
    return r.ok ? { ok: true, table: target.key, record: r.record } : r;
  }
  const rel = await relatedTarget(service, tenantId, who, ref, a, recordId, today);
  if (!rel) return { ok: false, problems: ['直す相手の記録が見つかりません（すでに直されたかもしれません）'] };
  const r = await service.update(tenantId, who, tref, rel.id, values, now);
  return r.ok ? { ok: true, table: target.key, record: r.record } : r;
}
