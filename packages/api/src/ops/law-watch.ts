/**
 * @file 制度の見張りを、マスター管理のサーバーで動かす（仕様書 第59章、ADR-0178）。
 *
 * 運営の鍵と法令の表の両方を持つのがこのサーバーだけなので、ワーカーではなくここで見回る。ローカル・自社運用の形では
 * このサーバーが動かないので、見張りも動かない（第59.9節の段 3）。
 */

import { readFileSync } from 'node:fs';
import {
  appPath, crawlerUserAgent, defaultGeminiModels, HttpPageFetcher, jstMonth, lawTableStates, LawWatch, digestMonth, isUrgent, lawMonthlyNotice, lawUrgentNotice, isBalanceError, OpenAiCompatibleProvider, settleLlm,
  LAW_BOOK, lawGapDue, type lawGapOf, type LawBook, type LawBulletinStore, type LawTableStore, type LawWatchStore, type LiveLawBook, type LlmProvider, type LlmRequest, type Logger, type OpsStore, type SecretBox,
} from '@m2office/core';
import { LAW_ENTRY_TABLES, TAX_RATE_TABLE, type LawArea } from '@m2office/shared';

/** 見回りの時刻かを確かめる間隔（15 分）。 */
export const LAW_WATCH_INTERVAL_MS = 15 * 60_000;

/** この M2Office の版と、ソースの置き場（読めなければ空）。 */
export function appPackage(): { version: string; repository: string } {
  try {
    const p = JSON.parse(readFileSync(appPath('package.json'), 'utf8')) as { version?: unknown; repository?: unknown };
    return { version: String(p.version ?? ''), repository: typeof p.repository === 'string' ? p.repository : '' };
  } catch { return { version: '', repository: '' }; }
}

/** 組み立てに要るもの。 */
export interface OpsLawWatchOptions {
  store: OpsStore;
  lawStore: LawWatchStore;
  /** 画面から入れる給与の表の置き場と、それを足した法令の表（第59.12.5節）。 */
  entries?: LawTableStore;
  live?: LiveLawBook;
  /** 会社に知らせる文の置き場（第59.12.7節）。 */
  bulletins?: LawBulletinStore;
  box: Pick<SecretBox, 'decrypt'>;
  env: Record<string, string | undefined>;
  log: Logger;
}

/**
 * 運営の鍵で動く見張りを組み立てる。鍵は見回りのたびに読み直す（画面で入れ替えても、起動し直さずに効く）。
 */
export function opsLawWatch(o: OpsLawWatchOptions): LawWatch {
  let cached: { key: string; llm: LlmProvider } | null = null;
  const ai = async (): Promise<{ llm: LlmProvider } | { reason: string }> => {
    if (o.env['LLM_PROVIDER'] === 'stub') return { reason: '自動テストの形なので、AI を使いません' };
    const enc = await o.store.platformAiKeyEnc();
    let key = o.env['GEMINI_API_KEY']?.trim() || null;
    if (enc) {
      try { key = o.box.decrypt(enc); } catch { return { reason: '運営の鍵を復号できないので、読み分けられません' }; }
    }
    if (!key) return { reason: '運営の鍵が無いので、読み分けられません。「設定」で入れてください' };
    const cap = (await o.store.platformAiSettings()).platformCapJpy;
    if (cap !== null && (await o.store.platformAiTotal(jstMonth(new Date()).start)) >= cap) return { reason: '運営の鍵の今月の上限に達したので、読み分けられません' };
    if (cached?.key !== key) {
      const m = defaultGeminiModels();
      cached = { key, llm: watchBalance(o.store, settleLlm(new OpenAiCompatibleProvider(key, m, o.env['GEMINI_BASE_URL'] ?? 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini', o.log))) };
    }
    return { llm: cached.llm };
  };
  // 相手のサイトに負荷をかけないよう、1 本ずつ 2 秒空けて読む
  const book = o.live?.book ?? LAW_BOOK;
  return new LawWatch({
    book, tables: (today) => opsLawTables(o.store, today, book), entries: o.entries, bulletins: o.bulletins, ai, logger: o.log, store: o.lawStore,
    fetcher: new HttpPageFetcher(crawlerUserAgent(appPackage().version, o.env['CRAWLER_CONTACT_URL']), 2_000),
  });
}

/** 残高切れを、マスター管理画面に出す印にする（仕様書 第20.2.8.6節）。答えが返れば印を外す。 */
function watchBalance(store: Pick<OpsStore, 'markPlatformBalance'>, llm: LlmProvider): LlmProvider {
  let empty: boolean | null = null;
  const mark = async (now: boolean) => {
    if (empty === now) return;
    empty = now;
    await store.markPlatformBalance(now).catch(() => { empty = null; });
  };
  return Object.assign(Object.create(llm) as LlmProvider, {
    complete: async (req: LlmRequest) => {
      try {
        const res = await llm.complete(req);
        await mark(false);
        return res;
      } catch (err) {
        if (isBalanceError(err)) await mark(true);
        throw err;
      }
    },
  });
}

/** 法令の表の様子（税率の表は運営の表、無ければ同梱の表）。 */
export async function opsLawTables(store: Pick<OpsStore, 'listTaxRates'>, today: string, book: LawBook = LAW_BOOK) {
  const rows = await store.listTaxRates();
  return lawTableStates(book, rows.length ? rows : TAX_RATE_TABLE, today);
}

/**
 * 開発に回した変更が、会社の画面に出ているか（第59.7.1節）。会社の側と同じ {@link lawGapOf} の結果から言う。
 *
 * @returns `shown` 出ている・`later` その日から出る・`ended` 期間が終わった・`hidden` 出ない（`why` にわけ）。対応待ちでなければ `null`
 */
export function gapState(g: ReturnType<typeof lawGapOf> | undefined, today: string): { state: 'shown' | 'later' | 'ended' | 'hidden'; from: string; areas: LawArea[]; why: string } | null {
  if (!g) return null;
  if ('hidden' in g) return { state: 'hidden', from: '', areas: [], why: g.hidden };
  return { state: lawGapDue(g, today) ? 'shown' : g.from > today ? 'later' : 'ended', from: g.from, areas: g.areas, why: '' };
}

/** 画面から入れる給与の表の部品。 */
export interface LawEntryDeps { entries: LawTableStore; live: LiveLawBook }

/** 知らせと画面に使う、いまの様子を集める。 */
export async function lawSituation(watch: LawWatch, lawStore: LawWatchStore, store: Pick<OpsStore, 'listTaxRates'>, today: string, hand?: LawEntryDeps, bulletinStore?: LawBulletinStore) {
  const [waiting, sources, tables, next, entries, bulletins] = await Promise.all([lawStore.waiting(), watch.sourceStates(), opsLawTables(store, today, hand?.live.book), watch.nextTables(), hand?.entries.entries() ?? [], bulletinStore?.list() ?? []]);
  const conflicts = (hand?.live.overlaps ?? []).filter((x) => !x.same).map((x) => `${LAW_ENTRY_TABLES[x.table]}（${x.effectiveOn} から）`);
  return { waiting, sources, tables, next, entries, conflicts, bulletins, drafts: bulletins.filter((b) => b.state === 'draft'), today };
}

/**
 * 見回りの後に、運営者へ知らせる（第59.12.6節）。送り先は、警戒の知らせと同じ運営者の受け口。
 *
 * 月のまとめは、その月の最初の月曜を過ぎた最初の見回りの後に 1 度。急ぐものは、見つけた回に 1 度と、毎週月曜。
 *
 * @param send 送る（失敗なら投げる。送った印は付けず、次の見回りの後にもう一度送る）
 * @returns 送ったか
 * @remarks 危険度: 外へ送る。送り先は運営者が `setup.sh` で決めた先だけで、中身は公の制度の話だけ（会社のデータを含まない）
 */
export async function notifyLawWatch(watch: LawWatch, lawStore: LawWatchStore, store: Pick<OpsStore, 'listTaxRates'>, send: (t: { title: string; body: string }) => Promise<void>, now = new Date(), hand?: LawEntryDeps, bulletinStore?: LawBulletinStore): Promise<boolean> {
  const jst = new Date(now.getTime() + 9 * 3_600_000);
  const today = jst.toISOString().slice(0, 10);
  const s = await lawSituation(watch, lawStore, store, today, hand, bulletinStore);
  const all = await lawStore.unnotified();
  const fresh = all.filter((c) => isUrgent(c, today));
  const lastRun = await lawStore.lastRun();
  // 会社に知らせる文は、この見回りで作ったものだけを、その日に知らせる（ほかは毎週月曜と月のまとめ）
  const drafted = s.drafts.filter((b) => !!lastRun && b.draftedAt >= lastRun.startedAt);
  const month = digestMonth(now);
  // まとめを送る回は、急ぐものもまとめの先頭に入れて 1 通にする
  const digest = month && !(await lawStore.digestSent(month)) ? month : null;
  if (digest) {
    const since = now.getTime() - 31 * 86_400_000;
    const cleared = (await lawStore.changes(1_000)).filter((c) => c.status === 'auto' && !!c.handledAt && Date.parse(c.handledAt) >= since);
    const text = lawMonthlyNotice({ ...s, month: digest, cleared, lastRun });
    await send(text);
    await lawStore.saveDigest(digest, text.body);
  }
  const urgent = digest ? null : lawUrgentNotice(s, jst.getUTCDay() === 1 ? null : new Set([...fresh, ...drafted].map((c) => c.id)));
  if (urgent) await send(urgent);
  // 急がないものにも印を付ける（月のまとめと、施行日が近づいたときの毎週月曜の知らせに載る）
  await lawStore.markNotified(all.map((c) => c.id));
  return !!digest || !!urgent;
}

/** 定時の見回りを動かすか。本番では動かし、開発では `M2O_LAW_WATCH=on` のときだけ（開発の機械から外のサイトを読み続けないため）。 */
export function lawWatchScheduled(env: Record<string, string | undefined>): boolean {
  const v = env['M2O_LAW_WATCH']?.trim().toLowerCase();
  return v === 'on' ? true : v === 'off' ? false : env['NODE_ENV'] === 'production';
}
