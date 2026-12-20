/**
 * @file 制度の見張りを、マスター管理のサーバーで動かす（仕様書 第59章、ADR-0178）。
 *
 * 運営の鍵と法令の表の両方を持つのがこのサーバーだけなので、ワーカーではなくここで見回る。ローカル・自社運用の形では
 * このサーバーが動かないので、見張りも動かない（第59.9節の段 3）。
 */

import { readFileSync } from 'node:fs';
import {
  appPath, crawlerUserAgent, defaultGeminiModels, HttpPageFetcher, jstMonth, LAW_BOOK, lawTableStates, LawWatch, lawWatchNotice, OpenAiCompatibleProvider, settleLlm,
  type LawWatchStore, type LlmProvider, type Logger, type OpsStore, type SecretBox,
} from '@m2office/core';
import { TAX_RATE_TABLE } from '@m2office/shared';

/** 見回りの時刻かを確かめる間隔（15 分）。 */
export const LAW_WATCH_INTERVAL_MS = 15 * 60_000;

/** 名乗りに付ける、この M2Office の版（読めなければ空）。 */
function appVersion(): string {
  try { return String((JSON.parse(readFileSync(appPath('package.json'), 'utf8')) as { version?: unknown }).version ?? ''); } catch { return ''; }
}

/** 組み立てに要るもの。 */
export interface OpsLawWatchOptions {
  store: OpsStore;
  lawStore: LawWatchStore;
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
      cached = { key, llm: settleLlm(new OpenAiCompatibleProvider(key, m, o.env['GEMINI_BASE_URL'] ?? 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini', o.log)) };
    }
    return { llm: cached.llm };
  };
  // 相手のサイトに負荷をかけないよう、1 本ずつ 2 秒空けて読む
  return new LawWatch({ store: o.lawStore, fetcher: new HttpPageFetcher(crawlerUserAgent(appVersion(), o.env['CRAWLER_CONTACT_URL']), 2_000), ai, logger: o.log });
}

/** 法令の表の様子（税率の表は運営の表、無ければ同梱の表）。 */
export async function opsLawTables(store: Pick<OpsStore, 'listTaxRates'>, today: string) {
  const rows = await store.listTaxRates();
  return lawTableStates(LAW_BOOK, rows.length ? rows : TAX_RATE_TABLE, today);
}

/**
 * 見回りの後に、運営者へ知らせる（第59.7節）。送り先は、警戒の知らせと同じ運営者の受け口。
 *
 * 新しい変更は見つけた回に、残りの催促は月曜だけに知らせる（12 月と 3 月は毎日見回るため）。
 *
 * @param send 送る（失敗なら投げる。知らせた印は付けず、次の見回りの後にもう一度送る）
 * @remarks 危険度: 外へ送る。送り先は運営者が `setup.sh` で決めた先だけで、中身は公の制度の話だけ（会社のデータを含まない）
 */
export async function notifyLawWatch(watch: LawWatch, lawStore: LawWatchStore, store: Pick<OpsStore, 'listTaxRates'>, send: (t: { title: string; body: string }) => Promise<void>, now = new Date()): Promise<boolean> {
  const jst = new Date(now.getTime() + 9 * 3_600_000);
  const today = jst.toISOString().slice(0, 10);
  const fresh = await lawStore.unnotified();
  const text = lawWatchNotice({
    fresh, open: (await lawStore.changes()).filter((c) => c.status === 'open'), sources: await watch.sourceStates(), tables: await opsLawTables(store, today), today, freshOnly: jst.getUTCDay() !== 1,
  });
  if (!text) return false;
  await send(text);
  await lawStore.markNotified(fresh.map((c) => c.id));
  return true;
}

/** 定時の見回りを動かすか。本番では動かし、開発では `M2O_LAW_WATCH=on` のときだけ（開発の機械から外のサイトを読み続けないため）。 */
export function lawWatchScheduled(env: Record<string, string | undefined>): boolean {
  const v = env['M2O_LAW_WATCH']?.trim().toLowerCase();
  return v === 'on' ? true : v === 'off' ? false : env['NODE_ENV'] === 'production';
}
