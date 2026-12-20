/**
 * @file 会計の「科目の一覧の読み込み」のサービス（仕様書 第58.24節）。ファイルを読む・案を作る・まとめて入れる・1 回だけ元に戻す。
 *
 * 使えるのは経理の担当だけ。秘書と業務には出さない。AI に渡すのは科目の名前と区分だけで、額と取引先は渡さない
 * （試算表・決算書そのものを読ませるときを除く）。仕訳と残高は変えない。
 */

import { randomUUID } from 'node:crypto';
import { bkCanBeKin, type BkAccount, type BkAccountFile, type BkAccountPlan, type BkListRow, type BkSection, BK_LIMITS, BK_SECTION_LABELS, type BkVoucher } from '@m2office/shared';
import { readSheet } from '../files/sheet.js';
import type { LlmProvider } from '../llm/provider.js';
import type { Logger } from '../log/logger.js';
import { applyPlan, detectAccountLayout, planAccounts, readAccountList, unknownRows } from './account-import.js';
import { askAccountKin, askAccountLayout, askAccountNames } from './ai.js';
import type { BkUser } from './service.js';
import type { AccountingStore } from './store.js';

type Fail = { error: string };
const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', pdf: 'application/pdf' } as const;

/** 区切りをタブにして書き出す会計ソフトがある。どの行も 1 列で、タブが入っていれば、タブで分ける。 */
const splitTabs = (rows: unknown[][]): unknown[][] => (rows.some((r) => r.length === 1 && String(r[0] ?? '').includes('\t')) && rows.every((r) => r.length <= 1)
  ? rows.map((r) => String(r[0] ?? '').split('\t').map((x) => x.replace(/^"(.*)"$/, '$1'))) : rows);

/** サービスが使うもの。 */
export interface AccountsDeps {
  store: AccountingStore;
  llmFor: (tenantId: string) => Promise<LlmProvider>;
  log: Logger;
  /** 経理の担当なら、いまの科目 */
  open: (who: BkUser) => Promise<Fail | BkAccount[]>;
  record: (who: BkUser, action: string, detail: Record<string, unknown>, counts: Record<string, unknown>) => Promise<void>;
}

/** 科目の一覧の読み込み。 */
export class AccountingAccounts {
  constructor(private readonly deps: AccountsDeps) {}

  /** 1 つのファイル（科目の一覧・試算表・決算書）を読む。まだ何も変えない。 */
  async read(who: BkUser, file: { bytes: Uint8Array; kind: 'csv' | 'xlsx' | BkVoucher['kind'] }): Promise<Fail | { file: BkAccountFile }> {
    const list = await this.deps.open(who);
    if ('error' in list) return list;
    const none: Fail = { error: '科目を読み取れませんでした。会計ソフトから書き出した科目の一覧か、試算表を選んでください' };
    const named = (r: Awaited<ReturnType<typeof askAccountNames>>): BkAccountFile => ({ kind: r.kind, rows: r.rows.map((x) => ({ ...x, tax: null, active: true })), bad: 0, subs: 0, manufacturing: false });
    try {
      let read: BkAccountFile;
      if (file.kind === 'csv' || file.kind === 'xlsx') {
        const rows = splitTabs((await readSheet(file.bytes, file.kind, { maxRows: BK_LIMITS.rowsPerFile })).rows);
        let layout = detectAccountLayout(rows);
        if (layout === null) layout = await askAccountLayout(await this.deps.llmFor(who.tenantId), rows).catch(() => null);
        read = layout && layout !== 'trial' ? readAccountList(rows, layout) : named(await askAccountNames(await this.deps.llmFor(who.tenantId), { text: rows.map((r) => r.map((x) => String(x ?? '')).join('\t')).join('\n') }));
      } else read = named(await askAccountNames(await this.deps.llmFor(who.tenantId), { bytes: file.bytes, mimeType: MIME[file.kind] }));
      if (read.rows.length > BK_LIMITS.accountsMax) return { error: `科目は ${BK_LIMITS.accountsMax} までです（${read.rows.length} ありました）` };
      return read.rows.length > 0 ? { file: read } : none;
    } catch (err) {
      this.deps.log.warn('科目の一覧を読み取れませんでした', { tenantId: who.tenantId, err });
      return none;
    }
  }

  /** 読んだ行を、いまの科目と合わせた案にする。まだ何も変えない。 */
  async plan(who: BkUser, input: Record<string, unknown>): Promise<Fail | { plan: BkAccountPlan }> {
    const accounts = await this.deps.open(who);
    if ('error' in accounts) return accounts;
    const raw = input['rows'];
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > BK_LIMITS.accountsMax) return { error: '科目の一覧を選んでください' };
    const rows = raw.flatMap((r: Partial<BkListRow> | null): BkListRow[] => {
      const name = String(r?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
      return name ? [{ name, section: Object.hasOwn(BK_SECTION_LABELS, String(r?.section)) ? r!.section as BkSection : null, tax: (['none', 'standard', 'food', 'news', 'exempt', 'export'] as const).find((t) => t === r?.tax) ?? null, active: r?.active !== false }] : [];
    });
    const moved = Array.isArray(input['moved']) ? input['moved'].map((x) => String(x).slice(0, 40)).slice(0, BK_LIMITS.accountsMax) : null;
    const used = await this.deps.store.usedAccounts(who.tenantId);
    const unknown = unknownRows(rows, accounts, moved);
    let guesses: Awaited<ReturnType<typeof askAccountKin>> | null = new Map();
    if (unknown.length > 0) {
      guesses = await this.deps.llmFor(who.tenantId).then((llm) => askAccountKin(llm, unknown)).catch((err) => { this.deps.log.warn('科目の仲間を探せませんでした', { tenantId: who.tenantId, err }); return null; });
    }
    return { plan: planAccounts(rows, accounts, used, moved, guesses) };
  }

  /** 人が直した案を、まとめて入れる。 */
  async apply(who: BkUser, input: Record<string, unknown>): Promise<Fail | { changed: number; added: number }> {
    const accounts = await this.deps.open(who);
    if ('error' in accounts) return accounts;
    const r = applyPlan({ items: input['items'], off: input['off'] }, accounts, await this.deps.store.usedAccounts(who.tenantId), () => `a-${randomUUID().slice(0, 8)}`);
    if ('error' in r) return r;
    if (r.after.length === 0) return { changed: 0, added: 0 };
    await this.deps.store.saveAccounts(who.tenantId, r.after);
    await this.deps.record(who, 'accounts-import', { before: r.before, after: r.after, added: r.added }, { changed: r.before.length, added: r.added.length });
    return { changed: r.before.length, added: r.added.length };
  }

  /** 元に戻せる、最後の読み込みの日時。無ければ `null`。 */
  async undoable(who: BkUser): Promise<Fail | { at: string | null }> {
    const accounts = await this.deps.open(who);
    if ('error' in accounts) return accounts;
    const e = await this.deps.store.latestEvent(who.tenantId, ['accounts-import', 'accounts-undo']);
    return { at: e?.action === 'accounts-import' ? e.at : null };
  }

  /**
   * 最後の読み込みを元に戻す（1 回だけ）。読み込みの後に人が直した所は、直したまま残す。足した科目は、どこにも使われていなければ消す。
   *
   * @returns `kept` は、もう使っているので残した科目の名前
   */
  async undo(who: BkUser): Promise<Fail | { kept: string[] }> {
    const accounts = await this.deps.open(who);
    if ('error' in accounts) return accounts;
    const { store } = this.deps;
    const e = await store.latestEvent(who.tenantId, ['accounts-import', 'accounts-undo']);
    if (e?.action !== 'accounts-import') return { error: '元に戻せる読み込みがありません' };
    const d = e.detail as { before?: BkAccount[]; after?: BkAccount[]; added?: string[] };
    const used = await store.usedAccounts(who.tenantId);
    const added = new Set(d.added ?? []);
    const gone = accounts.filter((a) => added.has(a.id) && !used.has(a.id));
    const rest = new Map(accounts.filter((a) => !gone.includes(a)).map((a) => [a.id, a]));
    const back: BkAccount[] = [];
    for (const b of d.before ?? []) {
      const [cur, after] = [rest.get(b.id), (d.after ?? []).find((x) => x.id === b.id)];
      if (!cur || !after) continue;
      const next: BkAccount = { ...cur };
      for (const k of ['tax', 'variable', 'active', 'sort', 'kin'] as const) if (cur[k] === after[k]) { if (b[k] === undefined) delete next[k as 'kin']; else Object.assign(next, { [k]: b[k] }); }
      if (cur.name === after.name && ![...rest.values()].some((x) => x.id !== cur.id && x.name === b.name)) next.name = b.name;
      if (cur.section === after.section && !used.has(cur.id)) next.section = b.section;
      if (next.active !== cur.active && !next.active && used.has(cur.id)) next.active = true;
      back.push(next);
    }
    await store.removeAccounts(who.tenantId, gone.map((a) => a.id));
    await store.saveAccounts(who.tenantId, back);
    const kept = accounts.filter((a) => added.has(a.id) && used.has(a.id)).map((a) => a.name);
    await this.deps.record(who, 'accounts-undo', { removed: gone.length, kept }, { removed: gone.length, kept: kept.length });
    return { kept };
  }

  /** 会社だけの科目の仲間を変える。標準の科目そのものには、仲間を付けない。 */
  static kinOf(section: BkSection, value: unknown): string | null | undefined {
    if (value === '' || value === null) return null;
    return typeof value === 'string' && bkCanBeKin(section, value) ? value : undefined;
  }
}
