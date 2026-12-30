/**
 * @file 顧客管理の表の書き出し（仕様書 第60.19.3節、ADR-0230）。お客様・連絡先・商談・出来事・済んでいないフォローの 5 つの表を、
 * 表計算やほかの CRM で使える形にする。
 *
 * - 見出しは日本語の普通の言い方にし、M2Office にそのまま取り込み直せる（{@link ./import-read.ts}）
 * - 書き出す人が見られないお客様は、そのお客様の商談・出来事・フォロー・連絡先ごと除き、除いた数を添える
 * - 「自分だけ」の名刺と、一言のまとめなど AI が作った見立ては入れない
 */

import {
  CRM_ACCOUNT_STATUS_LABELS, CRM_EVENT_KIND_LABELS, CRM_LOST_REASON_LABELS,
  type Contact, type CrmLink, type CrmStageSet,
} from '@m2office/shared';
import { renderSheet, renderWorkbook } from '../files/sheet.js';
import type { StoredAccount, StoredDeal, StoredEvent, StoredFollowup } from './store.js';

/** 書き出しの形（表ごとの CSV を入れた ZIP か、1 つの Excel）。 */
export type CrmExportFormat = 'csv' | 'xlsx';

const HEADS = {
  お客様: ['お客様のID', 'お客様の名前', '会社か個人か', 'お客様の名前のふりがな', '業種', '所在地', '電話', 'Web', '担当', '状態', '最後の出来事の日'],
  連絡先: ['連絡先のID', 'お客様のID', 'お客様の名前', '連絡先の名前', 'ふりがな', '部署', '役職', 'メールアドレス', '電話', '携帯電話', 'FAX', '郵便番号', '所在地', '配信の停止'],
  商談: ['商談のID', 'お客様のID', 'お客様の名前', '商談の名前', '段階', '結果', '見込みの額', '額の根拠', 'まとまる見込みの時期', '閉じた日', '担当', 'まとまらなかった理由', '商談ができた日', '最後に動いた日'],
  出来事: ['出来事のID', 'お客様のID', 'お客様の名前', '商談のID', '出来事の種類', '出来事の日時', '件名', '担当'],
  フォロー: ['フォローのID', 'お客様のID', 'お客様の名前', '商談のID', 'やること', '理由', '期限', '担当'],
} as const;

/** M2Office から書き出した表の見出しか（取り込みで、AI を使わずに読む）。 */
export function isExportHeads(heads: readonly string[]): boolean {
  const text = heads.map((h) => h.trim()).join('\n');
  return Object.values(HEADS).some((h) => h.join('\n') === text);
}

/** 商談の結果の書き方。 */
export const CRM_OUTCOME_WORDS = { won: 'まとまった', lost: 'まとまらなかった' } as const;

/** 書き出すもの。`contacts` は、名刺管理を使っていなければ空。 */
export interface CrmExportInput {
  accounts: StoredAccount[];
  contacts: Contact[];
  links: CrmLink[];
  deals: StoredDeal[];
  events: StoredEvent[];
  followups: StoredFollowup[];
  stages: CrmStageSet;
  /** 利用者の ID → 名前。 */
  names: ReadonlyMap<string, string>;
  /** 配信を止めているアドレス（小文字）。 */
  optedOut: ReadonlySet<string>;
  sees(accountId: string): boolean;
}

/** 書き出した表と数。 */
export interface CrmExportTables {
  sheets: { title: string; columns: string[]; rows: (string | number | null)[][] }[];
  /** 見られないため除いたお客様の数。 */
  leftOut: number;
}

const jst = (iso: string | null, time = false): string => (iso ? new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, time ? 16 : 10).replace('T', ' ') : '');

/** 5 つの表を作る。 */
export function crmExportTables(o: CrmExportInput): CrmExportTables {
  const accounts = new Map(o.accounts.filter((a) => o.sees(a.id)).map((a) => [a.id, a]));
  const name = (id: string) => o.names.get(id) ?? '';
  const of = new Map(o.links.filter((l) => l.kind === 'contact').map((l) => [l.refId, l.accountId]));
  const stage = new Map(o.stages.stages.map((s) => [s.key, s.name]));
  const phones = (c: Contact, kinds: readonly string[]) => c.phones.find((p) => kinds.includes(p.kind))?.number ?? '';
  const mine = <T extends { accountId: string }>(list: T[]) => list.flatMap((x) => { const a = accounts.get(x.accountId); return a ? [[x, a] as const] : []; });
  const rows: Record<keyof typeof HEADS, (string | number | null)[][]> = {
    お客様: [...accounts.values()].map((a) => [a.id, a.name, a.kind === 'person' ? '個人' : '会社', a.kana, a.industry, a.address, a.phone, a.website, name(a.ownerId), CRM_ACCOUNT_STATUS_LABELS[a.status], jst(a.lastEventAt)]),
    // 見られないお客様の人は除く。どのお客様にも結んでいない人は入れる
    連絡先: o.contacts.filter((c) => !of.has(c.id) || accounts.has(of.get(c.id)!)).map((c) => {
      const a = accounts.get(of.get(c.id) ?? '');
      return [c.id, a?.id ?? '', a?.kind === 'person' ? '' : c.company || a?.name || '', c.name, c.nameKana, c.department, c.title, c.emails.join('、'), phones(c, ['main', 'direct']), phones(c, ['mobile']), phones(c, ['fax']),
        c.postalCode, c.address, c.emails.some((e) => o.optedOut.has(e.toLowerCase())) ? '停止' : ''];
    }),
    商談: mine(o.deals).map(([d, a]) => [d.id, a.id, a.name, d.title, stage.get(d.stage) ?? '', d.outcome ? CRM_OUTCOME_WORDS[d.outcome] : '', d.amount, d.amount === null ? '' : `${d.amountBasis}${d.amountEstimated && !d.amountBasis.includes('推定') ? '（推定）' : ''}`,
      d.expectedOn ?? '', jst(d.closedAt), name(d.ownerId), d.outcome === 'lost' ? d.outcomeNote || (d.lostReason ? CRM_LOST_REASON_LABELS[d.lostReason] : '') : '', jst(d.createdAt), jst(d.lastActivityAt)]),
    出来事: mine(o.events).map(([e, a]) => [e.id, a.id, a.name, e.dealId ?? '', CRM_EVENT_KIND_LABELS[e.kind], jst(e.at, true), e.summary, name(e.userId)]),
    フォロー: mine(o.followups).map(([f, a]) => [f.id, a.id, a.name, f.dealId ?? '', f.title, f.reason, f.dueOn, name(f.ownerId)]),
  };
  return {
    sheets: (Object.keys(HEADS) as (keyof typeof HEADS)[]).map((title) => ({ title, columns: [...HEADS[title]], rows: rows[title] })),
    leftOut: o.accounts.length - accounts.size,
  };
}

/** 表を、1 つずつ CSV にする（秘書が渡すとき）。 */
export async function crmExportCsvs(t: CrmExportTables, day: string): Promise<{ name: string; bytes: Uint8Array }[]> {
  return Promise.all(t.sheets.map(async (s) => ({ name: `${s.title}_${day}.csv`, bytes: await renderSheet(s.title, s.columns, s.rows, 'csv') })));
}

/** 書き出せる表の名前（並びの順）。 */
export const CRM_EXPORT_TITLES = Object.keys(HEADS) as readonly string[];

/** 表を、渡すファイルにする。 */
export async function crmExportFile(t: CrmExportTables, format: CrmExportFormat, day: string): Promise<{ name: string; mime: string; bytes: Uint8Array }> {
  if (format === 'xlsx') {
    return { name: `お客様の記録_${day}.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: await renderWorkbook(t.sheets) };
  }
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  for (const s of t.sheets) zip.file(`${s.title}.csv`, await renderSheet(s.title, s.columns, s.rows, 'csv'));
  return { name: `お客様の記録_${day}.zip`, mime: 'application/zip', bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) };
}
