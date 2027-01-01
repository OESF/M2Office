/**
 * @file 前の年の決算書を、帳簿に入れる処理（仕様書 第61.22.4節、ADR-0240）: 固定資産の台帳・始めの残高・月ごとの売上。できるのは経理の担当だけ。
 *
 * - もう入っている資産・残高・売上は変えない。締めた月があれば、始めの残高は入れない
 * - 保存は、台帳と始めの残高のいつもの処理を通す（確かめと記録を 2 つに分けない）
 * - 渡したファイルは残さない
 */

import { bkSoleOf, type BkAsset, type BkPriorRead, type BkPriorUndo, type BkSoleHistory } from '@m2office/shared';
import type { LlmProvider } from '../llm/provider.js';
import { accountKey } from './account-import.js';
import { askAssetKinds } from './ai.js';
import type { AccountingClosing, ClosingBooks } from './closing-service.js';
import { obj, savedFiler, str, type Fail, type ReturnDeps, type Who } from './returns/common.js';
import { looksXml } from './returns/etax-read.js';
import { person } from './returns/income-proofs.js';
import { assetInputs, onlyKind, openingRows, PRIOR_NOTE, type PriorOpeningRow } from './returns/prior-books.js';
import type { PriorReturn } from './returns/prior-return.js';
import { askPrior, scanPrior } from './returns/prior-scan.js';
import { readPriorXtx } from './returns/prior-xtx.js';

/** 渡されたファイル。画像でも PDF でもなければ、`mimeType` は空。 */
export interface PriorFile { bytes: Uint8Array; mimeType: string }

/** `AccountingService` から借りる処理。 */
export interface PriorBooksDeps extends Pick<ReturnDeps, 'store' | 'company'> {
  closing: AccountingClosing;
  /** 経理の担当なら、帳簿の様子 */
  open: (who: Who) => Promise<ClosingBooks | Fail>;
  saveOpening: (who: Who, rows: PriorOpeningRow[]) => Promise<Fail | { ok: true }>;
  saveHistory: (who: Who, history: BkSoleHistory | null) => Promise<Fail | { ok: true }>;
  llmFor: (tenantId: string) => Promise<LlmProvider>;
  log: { warn: (message: string, extra?: Record<string, unknown>) => void };
}

/** 何も変えていないときの控え。 */
export const noUndo = (): BkPriorUndo => ({ year: null, answers: {}, filer: [], assets: [], opening: null, history: null });
/** 元に戻すものがあるか。 */
export const hasUndo = (u: BkPriorUndo): boolean => Object.keys(u.answers).length > 0 || u.filer.length > 0 || u.assets.length > 0 || !!u.opening || u.history !== null;

/** 同じ人の名前か。申告のデータに書けない字は「〓」になっているので、その字は問わない。 */
function sameName(a: string, b: string): boolean {
  const [x, y] = [[...person(a)], [...person(b)]];
  return x.length === y.length && x.every((c, i) => c === y[i] || c === '〓' || y[i] === '〓');
}

/** 前の年の決算書を、帳簿に入れる。 */
export class PriorBooks {
  constructor(private readonly deps: PriorBooksDeps) {}

  /**
   * ファイルを読む。年と、申告した人の名前が違えば、わけを返す。
   *
   * @param year 読みたい年
   * @param statementOnly 決算書だけを読むか
   */
  async readFile(who: Who, file: PriorFile, year: number, statementOnly: boolean): Promise<Fail | { prior: PriorReturn }> {
    let prior: PriorReturn;
    if (looksXml(file.bytes)) {
      const r = readPriorXtx(file.bytes, statementOnly);
      if ('error' in r) return r;
      if (r.year !== year) return { error: `これは ${r.year} 年分の申告です。${year} 年分を選んでください` };
      prior = r;
    } else {
      if (!file.mimeType) return { error: 'e-Tax のデータ（.xtx）か、PDF か、画像（JPEG・PNG・WebP）を選んでください' };
      try {
        const docs = await askPrior(await this.deps.llmFor(who.tenantId), file, statementOnly);
        if ('error' in docs) return docs;
        prior = scanPrior(docs, year, statementOnly);
      } catch (err) {
        this.deps.log.warn('前の年の申告書を読めませんでした', { tenantId: who.tenantId, err });
        return { error: '書類を読めませんでした。少し待ってから、もう一度読み込んでください' };
      }
    }
    const { name } = await savedFiler(this.deps, who.tenantId);
    if (name && prior.name && !sameName(name, prior.name)) return { error: `申告した人の名前（${prior.name}）が、この会社の事業主の名前と違うため、読み込みませんでした` };
    return { prior };
  }

  /** 経理の担当が、決算書だけを読み込む。申告書のページは読まない。 */
  async read(who: Who, file: PriorFile): Promise<Fail | { read: BkPriorRead }> {
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    if (c.form !== 'sole') return { error: '個人事業会計で使います' };
    const year = Number(c.start.slice(0, 4)) - 1;
    const got = await this.readFile(who, file, year, true);
    if ('error' in got) return got;
    const { read, undo } = await this.apply(who, got.prior, year);
    return { read: { done: read.done, check: [...got.prior.check, ...read.check], skipped: [...got.prior.skipped, ...read.skipped], undo: hasUndo(undo) ? undo : null } };
  }

  /**
   * 読んだ決算書を帳簿に入れる。経理の担当でなければ、入れずにそのことを伝える。
   *
   * @param year 決算書の年
   */
  async apply(who: Who, { statement: s }: PriorReturn, year: number): Promise<{ read: Omit<BkPriorRead, 'undo'>; undo: BkPriorUndo }> {
    const read = { done: [] as string[], check: [] as string[], skipped: [] as string[] };
    const undo = noUndo();
    const out = { read, undo };
    if (!s.history && !s.assets && !s.balance) return out;
    const c = await this.deps.open(who);
    if ('error' in c) { read.skipped.push('決算書: 帳簿に入れられるのは経理の担当だけです。会計の「設定」で、担当に読み込んでもらってください'); return out; }
    const start = Number(c.start.slice(0, 4));
    if (year !== start - 1) { read.skipped.push(`決算書: 帳簿は ${start} 年から付けているので、${year} 年の決算書は帳簿に入れていません`); return out; }
    const mode = bkSoleOf(c.settings).filing;
    if (s.filing && s.filing !== mode) read.check.push(`前の年は${s.filing === 'blue' ? '青色' : '白色'}申告です。「設定」では${mode === 'blue' ? '青色' : '白色'}申告になっています。今年はどちらかを確かめてください`);
    if (s.assets) await this.assets(who, c, s, `${start}-01`, out);
    if (s.balance) await this.opening(who, c, s.balance, out);
    if (s.history && !bkSoleOf(c.settings).history) {
      const r = await this.deps.saveHistory(who, s.history);
      if ('error' in r) read.skipped.push(`月ごとの売上: ${r.error}`);
      else { undo.history = s.history.year; read.done.push(`${s.history.year} 年の月ごとの売上（合計 ${(s.history.sales.reduce((n, x) => n + x, 0) + s.history.misc).toLocaleString('ja-JP')} 円）`); }
    }
    return out;
  }

  private async assets(who: Who, c: ClosingBooks, s: PriorReturn['statement'], from: string, { read, undo }: { read: Omit<BkPriorRead, 'undo'>; undo: BkPriorUndo }): Promise<void> {
    const { rows, skipped } = assetInputs(s.assets!, from);
    const have = await this.deps.store.listAssets(who.tenantId);
    const fresh = rows.filter((r) => !have.some((a) => a.cost === r.asset.cost && accountKey(a.name) === accountKey(r.asset.name)));
    read.skipped.push(...skipped);
    if (rows.length > fresh.length) read.skipped.push(`固定資産 ${rows.length - fresh.length} 件: もう台帳にあるので、入れていません`);
    if (fresh.length === 0) return;
    const one = onlyKind(s.balance);
    const kinds = one ? fresh.map(() => one) : await this.kindsOf(who, fresh.map((r) => `${r.asset.name}（耐用年数 ${r.asset.life ?? '不明'} 年）`));
    const added: string[] = [];
    for (const [i, r] of fresh.entries()) {
      const saved = await this.deps.closing.saveAsset(who, { ...r.input, kind: kinds?.[i] ?? 'equipment' });
      if ('error' in saved) { read.skipped.push(`${r.asset.name}: ${saved.error}`); continue; }
      undo.assets.push(saved.asset.id);
      added.push(r.asset.name);
    }
    if (added.length === 0) return;
    read.done.push(`固定資産 ${added.length} 件（${added.slice(0, 3).join('・')}${added.length > 3 ? 'ほか' : ''}）`);
    const unsure = kinds ? fresh.filter((r, i) => !kinds[i] && added.includes(r.asset.name)).map((r) => r.asset.name) : added;
    if (unsure.length > 0) read.check.push(`「${unsure.slice(0, 3).join('」「')}」${unsure.length > 3 ? 'など' : ''}の種類が分からず、「工具器具備品」にしました。「決算」の固定資産で確かめてください`);
  }

  /** 資産の種類を、名前から AI に選ばせる。使えなければ `null`（すべて工具器具備品にして、そのことを伝える）。 */
  private async kindsOf(who: Who, names: string[]): Promise<(BkAsset['kind'] | null)[] | null> {
    try { return await askAssetKinds(await this.deps.llmFor(who.tenantId), names); } catch (err) {
      this.deps.log.warn('資産の種類を選べませんでした', { tenantId: who.tenantId, err });
      return null;
    }
  }

  private async opening(who: Who, c: ClosingBooks, balance: NonNullable<PriorReturn['statement']['balance']>, { read, undo }: { read: Omit<BkPriorRead, 'undo'>; undo: BkPriorUndo }): Promise<void> {
    const no = (why: string) => { read.skipped.push(`始めの残高: ${why}`); };
    if (!c.start.endsWith('-01')) return no('帳簿を年の途中から付け始めているので、前の年の終わりの残高は入れられません。付け始める前の月の残高を、「設定」で入れてください');
    if (c.periods.length > 0) return no('締めた月があるので、入れていません');
    if ((await this.deps.store.listEntries(who.tenantId, { source: 'opening' })).length > 0) return no('もう入っているので、変えていません');
    const { rows, check } = openingRows(balance, c.accounts, c.banks.map((b) => b.accountId));
    const r = await this.deps.saveOpening(who, rows);
    if ('error' in r) return no(r.error);
    undo.opening = (await this.deps.store.listEntries(who.tenantId, { source: 'opening' }))[0]?.id ?? null;
    read.done.push(`始めの残高 ${rows.filter((x) => x.amount !== 0).length} 科目（前の年の貸借対照表から）`);
    read.check.push(...check);
  }

  /**
   * 帳簿に入れたものを、元に戻す。読み込んだ後に直したものは残し、そのことを返す。
   *
   * @returns 戻さなかったもの
   */
  async undo(who: Who, input: unknown): Promise<Fail | { kept: string[] }> {
    const p = obj(input);
    const ids = (Array.isArray(p['assets']) ? p['assets'] : []).map((x) => str(x, 80)).filter(Boolean).slice(0, 200);
    const [opening, history] = [str(p['opening'], 80), Number(p['history'] ?? 0)];
    const kept: string[] = [];
    if (ids.length === 0 && !opening && !history) return { kept };
    const c = await this.deps.open(who);
    if ('error' in c) return c;
    if (opening) {
      const cur = (await this.deps.store.listEntries(who.tenantId, { source: 'opening' }))[0];
      const r = cur?.id === opening ? await this.deps.saveOpening(who, []) : null;
      if (!r && cur) kept.push('始めの残高: 読み込んだ後に直したので、残しました');
      else if (r && 'error' in r) kept.push(`始めの残高: ${r.error}`);
    }
    if (ids.length > 0) {
      const mine = new Map((await this.deps.store.listAssets(who.tenantId)).map((a) => [a.id, a]));
      for (const id of ids) {
        const a = mine.get(id);
        if (!a) continue;
        // 帳簿の資産をこの口から消せないよう、読み込んだときのままのものだけを外す
        const r = a.note === PRIOR_NOTE && a.updatedAt === a.createdAt ? await this.deps.closing.removeAsset(who, id) : { error: '読み込んだ後に直したので、残しました' };
        if ('error' in r) kept.push(`${a.name}: ${r.error}`);
      }
    }
    if (history && bkSoleOf(c.settings).history?.year === history) {
      const r = await this.deps.saveHistory(who, null);
      if ('error' in r) kept.push(`月ごとの売上: ${r.error}`);
    }
    return { kept };
  }
}
