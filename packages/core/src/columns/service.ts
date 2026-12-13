/**
 * @file Web のコラムの操作（仕様書 第32章・第32.18.1節）。画面（API）とツール（秘書と業務）が同じものを使う。
 *
 * 書く（裏で書き上げる）・直す（版を足す）・書き直しを頼む・直し案に置き換える・前の版に戻す・承認へ進める・
 * WordPress に下書きとして入れる・削除する。**承認した版だけを入れる。** 承認の後に版が変わっていれば入れない。
 * WordPress のアプリケーションパスワードは会社の接続の秘密の値として暗号化して預け、ここでだけ取り出す。
 * カバー画像（第32.7.1節・第32.18.2節）は版に含め、書き上げたときと「作り直す」で作る。
 */

import { mcpSiteOf, type SiteHandOff } from '../connectors/site-handoff.js';
import { resolveCitations, withoutQuotes } from './citation.js';
import type { OutputSite } from '../connectors/sites.js';
import type { CompanyDesignTokens } from '@m2office/shared';
import { createHash, randomUUID } from 'node:crypto';
import {
  canUseAgent, stripSourceMarks, WEB_COLUMNS_EXTENSION_ID,
  type ColumnCoverKind, type ColumnImageStyle, type ColumnReviewItem, type ColumnRuleSet, type ColumnWordPress, type WebColumn, type WebColumnCover,
  type WebColumnSettings, type WebColumnVersion,
} from '@m2office/shared';
import type { LlmProvider } from '../llm/provider.js';
import { designImageHint, designVoiceLine } from '../design/hints.js';
import type { ResearchProvider } from '../research/provider.js';
import type { Repository } from '../repository/types.js';
import type { SecretBox } from '../secrets/box.js';
import type { FileStore } from '../files/store.js';
import { saveFile } from '../files/service.js';
import { silentLogger, type Logger } from '../log/logger.js';
import type { ColumnStore, NewColumnVersion } from './store.js';
import { aiReview, mergeReview, ruleReview } from './review.js';
import { inferRuleSets } from './rules.js';
import { ColumnWriteError, rewriteColumn, writeColumn } from './writer.js';
import { categoryFieldOf, checkWordPress, columnHtml, createWordPressDraft, ensureWordPressTerm, listPostTypes, listTaxonomies, normalizeSiteUrl, pickColumnTypes, setWordPressStatus, uploadWordPressMedia, wpRef, type WordPressAuth, type WordPressPostType, type WordPressTaxonomy } from './wordpress.js';
import { similarityReview } from './plan.js';
import type { PageFetcher } from '../competitors/fetcher.js';
import { imageModel } from '../llm/models.js';
import {
  COVER_AI_MONTHLY_LIMIT, COVER_AI_TRIES, COVER_MIN_PHOTO_BRIGHTNESS, brandColor, brightness, checkBeforeAfter, choosePhoto, describePhoto, fallbackColor,
  illustrationPrompt, imageWish, pickPattern, renderCover, type CoverInput,
} from './cover.js';

/** コラムを扱う人。 */
export interface ColumnViewer {
  tenantId: string;
  userId: string;
}

/** 使うもの。 */
export interface ColumnServiceDeps {
  /**
   * MCP でつないだサイトに入れるとき、そのサイトの業務に頼む口（仕様書 第47.6節）。入れるサイトの設定が MCP のサイトのときだけ使う。
   * 無ければ MCP のサイトには入れられない
   */
  handOffToSite?: SiteHandOff;
  /**
   * 本人が入れるサイト（仕様書 第47.6節）。使えるサイトが 1 つならそれ、2 つ以上なら個人設定の既定のサイト。決まらなければ `ask`。
   * 無ければ、会社の REST API の WordPress に入れる（いままでどおり）
   */
  siteOf?(tenantId: string, userId: string): Promise<OutputSite>;
  /** 会社の見た目（第46.5節）。あれば型の色と挿絵の雰囲気に使う。無ければロゴから推し量る */
  design?(tenantId: string): Promise<CompanyDesignTokens | null>;
  store: ColumnStore;
  repo: Repository;
  box: SecretBox;
  llmFor(tenantId: string): Promise<LlmProvider>;
  researchFor(tenantId: string): Promise<ResearchProvider>;
  /** カバー画像と会社の写真の置き場。 */
  files: FileStore;
  /** 出典のページを読む口（似すぎの確かめ。第32.18.4節）。見本の会社・読めない環境では `null` */
  pagesFor?(tenantId: string): PageFetcher | null;
  /** 読まれたコラムの書き方の傾向（Webの分析。第32.18.5節）。無ければ `null` */
  tendencyFor?(tenantId: string): Promise<string | null>;
  /**
   * 承認へ進める口（付属の業務「コラムを WordPress に入れる」を始め、実行の ID を返す。第32.18.1節）。
   * 画面の「承認へ進む」と道具 `columns.submit` が使う（{@link ColumnService.submit}）。無ければ承認へ進められない
   *
   * @param input 業務の入力（コラムの ID と、承認する人に見せるカバーのファイル）
   */
  submitter?(tenantId: string, userId: string, input: { columnId: string; coverFileId?: string }): Promise<string>;
  logger?: Logger;
}

/**
 * 時間のかかる作業（コラムを書く）の状態（仕様書 第54.4.5節「作り直しの決まり」4、共通の読む道具 `work.status`）。
 * 頼んだ本人が始めた作業だけを返す（{@link ColumnService.workStatus}）。
 */
export interface ColumnWorkStatus {
  /** コラムの ID。 */
  id: string;
  /** 作業の進み（`running` は書いている途中、`done` は書けた、`failed` は書けなかった）。 */
  state: 'running' | 'done' | 'failed';
  /** コラムの状態（書けた後は、下書き・承認待ちなどへ進む）。 */
  status: WebColumn['status'];
  /** 題名（書いている間はテーマ）。 */
  title: string;
  /** 残った指摘の数（書いている間は 0）。 */
  reviewCount: number;
  /** 書けなかった理由（書けなかったときだけ。ほかは `null`）。 */
  reason: string | null;
}

/** カバーを作り直すときの頼み方（画面と秘書）。 */
export interface CoverRequest {
  /** 背景の種類。無ければ決まった順（AI の挿絵 → 会社の写真 → 型）で選ぶ。 */
  kind?: ColumnCoverKind;
  /** 雰囲気の頼み（「もっと明るく」など）。AI の挿絵に渡す。 */
  hint?: string;
  /** 使う会社の写真（写真を入れたとき）。 */
  photoId?: string;
  /** AI の画像の作風（無ければリアル。第 0.351.0 版）。 */
  style?: ColumnImageStyle;
}

/** 写真として受け取れる形。 */
const PHOTO_MIME: Record<string, 'png' | 'jpeg'> = { 'image/png': 'png', 'image/jpeg': 'jpeg' };
/** 写真の大きさの上限。 */
export const COLUMN_PHOTO_MAX_BYTES = 10 * 1024 * 1024;

/** 1 つのコラムと版の一覧。 */
export interface ColumnDetail {
  column: WebColumn;
  /** 版（新しい順）。 */
  versions: WebColumnVersion[];
  /** 入れ先の WordPress（無ければ `null`）。 */
  wordpress: ColumnWordPress | null;
}

/** 承認の画面に出す要約と、承認した版を見分ける指紋。 */
export interface ColumnPreview {
  id: string;
  version: number;
  title: string;
  /** 本文の字数。 */
  chars: number;
  /** 残った指摘の数。 */
  reviewCount: number;
  /** 入れ先（「WordPress（https://…）の下書き」か「承認済みにするだけ」）。 */
  destination: string;
  /** 今の版のカバー画像（無ければ `null`）。 */
  cover: WebColumnCover | null;
  /** 入れられない理由。空なら承認へ進める。 */
  problems: string[];
  digest: string;
  /** 公開の日時（予約。無ければ `null`。第32.18.4節） */
  publishAt: string | null;
}

/** テーマの長さの上限。 */
const THEME_MAX = 200;
/** リクエスト（書く人の希望・経験・考え。画像の希望も書ける）の長さの上限。 */
const MEMO_MAX = 4000;
/** 本文の長さの上限。 */
const BODY_MAX = 40_000;
/** 「書いています」のまま止まったとみなす時間（ミリ秒）。 */
const WRITING_STUCK_MS = 15 * 60_000;

/** WordPress の鍵の置き場の種類。 */
const WP_KIND = 'wordpress' as const;

/** 版の指紋（承認の後に版が変わっていないかを確かめる）。 */
function versionDigest(id: string, v: Pick<WebColumnVersion, 'version' | 'title' | 'body' | 'description' | 'cover'>, publishAt: string | null = null): string {
  // 公開の日時（予約）も承認した中身に含める（第32.18.4節）。日時が無い版は前と同じ指紋になる
  return createHash('sha256').update(JSON.stringify([id, v.version, v.title, v.body, v.description, v.cover?.fileId ?? null, ...(publishAt ? [publishAt] : [])])).digest('hex');
}

/** 今月の始まり（日本の時刻。月の上限を数える）。 */
function monthStartIso(now = new Date()): string {
  const jst = new Date(now.getTime() + 9 * 3600_000);
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), 1) - 9 * 3600_000).toISOString();
}

/** 文字の数（空白を除く）。 */
const charCount = (s: string) => s.replace(/\s/g, '').length;

/**
 * 記事に入れる本文（Markdown）。末尾に監修者・AI が書いたことの表示（入のとき）を足す（第32.9節）。
 *
 * @remarks 調べたページ（出典）は記事に載せない。本文に残った出典の番号も外す（第32.7.2節）
 */
export function finalMarkdown(v: Pick<WebColumnVersion, 'body'> & { cover?: WebColumnCover | null }, s: Pick<WebColumnSettings, 'supervisor' | 'aiNotice'>): string {
  const parts = [stripSourceMarks(v.body.trim())];
  if (s.supervisor?.name) parts.push(`監修: ${[s.supervisor.title, s.supervisor.name].filter(Boolean).join(' ')}`);
  if (s.aiNotice) parts.push(`この記事は AI の下書きをもとに、担当者が確かめて掲載しています。${v.cover?.kind === 'ai' ? 'カバー画像は AI で作成しました。' : ''}`);
  return parts.join('\n\n');
}

/**
 * 利用者が Web のコラムを使えるかを確かめる関数を作る。使えるなら会社の設定を返す。
 *
 * @remarks 会社が切っているか、利用範囲（第16.7節）の外なら `null`
 */
export function webColumnsAccess(repo: Repository) {
  return async (tenantId: string, userId: string): Promise<WebColumnSettings | null> => {
    const settings = await repo.getTenantSettings(tenantId);
    if (!settings.webColumns.enabled) return null;
    const groups = await repo.listUserGroupIds(tenantId, userId);
    if (!canUseAgent(settings.access, WEB_COLUMNS_EXTENSION_ID, userId, groups)) return null;
    return settings.webColumns;
  };
}

/**
 * Web のコラムの操作。
 *
 * @remarks 呼ぶ前に、利用者が使えるかを {@link webColumnsAccess} で確かめること。設定と WordPress の鍵を管理者に限るのは呼ぶ側（API）
 */
export class ColumnService {
  private readonly log: Logger;
  /** 会社のロゴから選んだ色（会社とロゴのファイルごと）。ロゴを替えると選び直す。 */
  private readonly colors = new Map<string, string | null>();

  constructor(private readonly deps: ColumnServiceDeps) {
    this.log = deps.logger ?? silentLogger;
  }

  get store(): ColumnStore {
    return this.deps.store;
  }

  /** コラムの一覧（新しい順）。止まった書き上げは「書けませんでした」にしてから返す。`page` で 1 ページ分だけ返す（仕様書 第6.8節 原則 u14）。 */
  async list(tenantId: string, page: { limit?: number; offset?: number } = {}): Promise<WebColumn[]> {
    await this.failStuck(tenantId);
    const [columns, users] = await Promise.all([this.deps.store.list(tenantId, page.limit, page.offset), this.deps.repo.listUsers(tenantId)]);
    const nameOf = new Map(users.map((u) => [u.id, u.displayName]));
    return columns.map((c) => ({ ...c, createdByName: nameOf.get(c.createdBy) ?? '（取得できませんでした）' }));
  }

  /** 一覧と同じ絞り込みでの数（ページを数える。仕様書 第6.8節 原則 u14）。 */
  async count(tenantId: string): Promise<number> {
    return this.deps.store.count(tenantId);
  }

  /** 1 つのコラムと版。見つからなければ `null`。承認待ちで実行が終わっていれば下書きに戻してから返す。 */
  async detail(who: ColumnViewer, id: string): Promise<ColumnDetail | null> {
    await this.failStuck(who.tenantId);
    await this.syncAwaiting(who, id);
    const column = await this.deps.store.get(who.tenantId, id);
    if (!column) return null;
    const [versions, users, settings] = await Promise.all([
      this.deps.store.versions(who.tenantId, id), this.deps.repo.listUsers(who.tenantId), this.deps.repo.getTenantSettings(who.tenantId),
    ]);
    const nameOf = (uid: string) => (uid === 'system' ? '秘書' : users.find((u) => u.id === uid)?.displayName ?? '（取得できませんでした）');
    return {
      column: { ...column, createdByName: nameOf(column.createdBy) },
      versions: versions.map((v) => ({ ...v, createdByName: nameOf(v.createdBy) })),
      wordpress: settings.webColumns.wordpress,
    };
  }

  /**
   * コラムを書き始める。記録を作り、書き上げは裏で進める（終わると下書き、書けなければ「書けませんでした」）。
   *
   * @param wait 書き上げを待つか（自動テストは待つ。画面と道具 `columns.draft` は待たない。第54.4.5節、Q-466）
   * @returns 作ったコラムの ID。作れなければ理由
   * @remarks 書き上がったとき・書けなかったときは、頼んだ人に知らせる（仕組みが書くときは、予定表の知らせに任せて知らせない）
   */
  async create(who: ColumnViewer, input: { theme: string; memo?: string }, wait = false): Promise<{ id: string } | { error: string }> {
    const theme = input.theme.trim().slice(0, THEME_MAX);
    if (!theme) return { error: 'テーマを入れてください' };
    const memo = (input.memo ?? '').trim().slice(0, MEMO_MAX);
    const id = await this.deps.store.create(who.tenantId, { theme, memo, createdBy: who.userId });
    await this.audit(who, 'column.create', id, { theme });
    const job = this.write(who, id);
    if (wait) await job;
    else void job;
    return { id };
  }

  /** 書けなかったコラムを、もう一度書く。 */
  async retry(who: ColumnViewer, id: string, wait = false): Promise<string | null> {
    const c = await this.deps.store.get(who.tenantId, id);
    if (!c) return 'コラムが見つかりません';
    if (c.status !== 'failed') return '書けなかったコラムだけを書き直せます';
    await this.deps.store.update(who.tenantId, id, { status: 'writing', failure: null });
    const job = this.write(who, id);
    if (wait) await job;
    else void job;
    return null;
  }

  /** 書き上げる（調べもの → 下書き → 校正）。例外は外に出さず、「書けませんでした」と理由を残す。 */
  private async write(who: ColumnViewer, id: string): Promise<void> {
    const { store, repo } = this.deps;
    try {
      const c = await store.get(who.tenantId, id);
      if (!c) return;
      const settings = await repo.getTenantSettings(who.tenantId);
      const [llm, research, company] = await Promise.all([
        this.deps.llmFor(who.tenantId), this.deps.researchFor(who.tenantId), this.companyName(who.tenantId, settings.company.legalName),
      ]);
      const tendency = this.deps.tendencyFor ? await this.deps.tendencyFor(who.tenantId).catch(() => null) : null;
      // 文の調子は会社の見た目から（第46.5節）。自社の書き方を先にする
      const voice = designVoiceLine(await this.deps.design?.(who.tenantId).catch(() => null));
      const draft = await writeColumn(llm, research, {
        theme: c.theme, memo: c.memo, company, audience: settings.webColumns.audience, topics: settings.webColumns.topics,
        style: styleText({ ...settings.writingStyle, selfReference: '' }), selfReference: settings.writingStyle.selfReference,
        ...(tendency ? { tendency } : {}), ...(voice ? { voice } : {}),
      });
      // 引用の出典の印を、本物のページの題名と URL にする（第32.7.2節）
      const cited = await resolveCitations(draft.body, draft.sources, this.deps.pagesFor?.(who.tenantId) ?? null);
      draft.body = cited.body;
      const review = [...mergeReview(
        ruleReview(draft.body, settings.webColumns.rules, draft.sources.length),
        await aiReview(llm, draft.body, settings.webColumns.rules),
      ), ...cited.review, ...(await this.similar(who.tenantId, draft.body, draft.sources))];
      const title = draft.titles[0] ?? c.theme;
      // カバーを作れなくても、下書きは残す（画面の「画像を作成」で作れる）
      const made = await this.makeCover(who, { title, description: draft.description, request: c.memo }, {}).catch((err: unknown) => {
        this.log.warn('column.cover_failed', { columnId: id, error: err instanceof Error ? err.message : String(err) });
        return null;
      });
      const cover = typeof made === 'string' ? null : made;
      await store.addVersion(who.tenantId, id, {
        title, titles: draft.titles, body: draft.body, description: draft.description, sns: draft.sns,
        sources: draft.sources, review, cover, origin: 'writer', createdBy: who.userId,
      });
      await store.update(who.tenantId, id, { status: 'draft', failure: null });
      await this.notify(who, `コラム「${title}」を書き上げました`,
        `${review.length ? `直したほうがよい箇所が ${review.length} つあります。` : ''}コラムの画面で確かめて、承認へ進めてください`);
    } catch (err) {
      const reason = err instanceof ColumnWriteError ? err.message : 'コラムを書けませんでした。時間をおいて書き直してください';
      this.log.warn('column.write_failed', { columnId: id, error: err instanceof Error ? err.message : String(err) });
      await store.update(who.tenantId, id, { status: 'failed', failure: reason }).catch(() => undefined);
      const theme = (await store.get(who.tenantId, id).catch(() => null))?.theme ?? '';
      await this.notify(who, theme ? `コラム「${theme}」を書けませんでした` : 'コラムを書けませんでした', reason);
    }
  }

  /**
   * 書いている途中・書けた・書けなかったを読む（共通の読む道具 `work.status` が使う。仕様書 第54.4.5節）。
   *
   * @returns 頼んだ本人（`who.userId`）が書き始めたコラムだけ。見つからない・ほかの人が始めたものは `null`
   * @remarks 止まった書き上げは「書けませんでした」にしてから読む
   */
  async workStatus(who: ColumnViewer, id: string): Promise<ColumnWorkStatus | null> {
    await this.failStuck(who.tenantId);
    const c = await this.deps.store.get(who.tenantId, id);
    if (!c || c.createdBy !== who.userId) return null;
    return {
      id: c.id, state: c.status === 'writing' ? 'running' : c.status === 'failed' ? 'failed' : 'done', status: c.status,
      title: c.title || c.theme, reviewCount: c.status === 'writing' ? 0 : c.reviewCount, reason: c.status === 'failed' ? (c.failure ?? 'コラムを書けませんでした') : null,
    };
  }

  /**
   * 直して保存する（新しい版になる）。決まったプログラムの校正をやり直す。
   *
   * @returns 直せなければ理由
   */
  async saveEdit(who: ColumnViewer, id: string, patch: { title?: string; body?: string; description?: string; sns?: { short?: string; long?: string } }): Promise<string | null> {
    const cur = await this.editable(who, id);
    if (typeof cur === 'string') return cur;
    const next = {
      title: typeof patch.title === 'string' ? patch.title.trim().slice(0, 200) : cur.version.title,
      body: typeof patch.body === 'string' ? patch.body.slice(0, BODY_MAX) : cur.version.body,
      description: typeof patch.description === 'string' ? patch.description.trim().slice(0, 300) : cur.version.description,
      sns: {
        short: typeof patch.sns?.short === 'string' ? patch.sns.short.slice(0, 200) : cur.version.sns.short,
        long: typeof patch.sns?.long === 'string' ? patch.sns.long.slice(0, 600) : cur.version.sns.long,
      },
    };
    if (!next.title || !next.body.trim()) return '題名と本文を入れてください';
    if (next.title === cur.version.title && next.body === cur.version.body && next.description === cur.version.description
      && next.sns.short === cur.version.sns.short && next.sns.long === cur.version.sns.long) return null;
    await this.addVersion(who, id, cur.version, { ...cur.version, ...next, origin: 'edit' }, ruleReview(next.body, cur.settings.rules, cur.version.sources.length));
    return null;
  }

  /**
   * 指示で書き直してもらう（「もっと短く」など）。新しい版になり、校正をやり直す。
   *
   * @returns 書き直せなければ理由
   */
  async rewrite(who: ColumnViewer, id: string, instruction: string): Promise<string | null> {
    const text = instruction.trim().slice(0, 1000);
    if (!text) return '書き直しの指示を入れてください';
    const cur = await this.editable(who, id);
    if (typeof cur === 'string') return cur;
    const settings = await this.deps.repo.getTenantSettings(who.tenantId);
    const llm = await this.deps.llmFor(who.tenantId);
    try {
      const res = await rewriteColumn(llm, cur.version, text, styleText(settings.writingStyle), designVoiceLine(await this.deps.design?.(who.tenantId).catch(() => null)));
      const review = [...mergeReview(ruleReview(res.body, cur.settings.rules, cur.version.sources.length), await aiReview(llm, res.body, cur.settings.rules)),
        ...(await this.similar(who.tenantId, res.body, cur.version.sources))];
      await this.addVersion(who, id, cur.version, { ...cur.version, body: res.body, description: res.description, origin: 'rewrite' }, review);
      return null;
    } catch (err) {
      return err instanceof ColumnWriteError ? err.message : '書き直せませんでした。時間をおいてもう一度頼んでください';
    }
  }

  /**
   * 校正の直し案に置き換える（今の版の `index` 番目の指摘）。新しい版になる。
   *
   * @returns 置き換えられなければ理由
   */
  async applySuggestion(who: ColumnViewer, id: string, index: number): Promise<string | null> {
    const cur = await this.editable(who, id);
    if (typeof cur === 'string') return cur;
    const item = cur.version.review[index];
    if (!item || !item.quote) return 'この指摘には直し案がありません';
    if (!cur.version.body.includes(item.quote)) return '指摘の箇所が本文に見つかりません（すでに直したかもしれません）';
    const body = cur.version.body.replace(item.quote, item.suggestion);
    // 置き換えた指摘を除き、残りはそのまま引き継ぐ（推論の指摘も残す）。決まったプログラムの指摘は新しい本文で数え直す
    const kept = cur.version.review.filter((r, i) => i !== index && r.by === 'ai' && body.includes(r.quote));
    await this.addVersion(who, id, cur.version, { ...cur.version, body, origin: 'suggestion' },
      mergeReview(ruleReview(body, cur.settings.rules, cur.version.sources.length), kept));
    return null;
  }

  /**
   * 前の版に戻す（その版を写した新しい版を足す。版は消さない）。
   *
   * @returns 戻せなければ理由
   */
  async restore(who: ColumnViewer, id: string, version: number): Promise<string | null> {
    const cur = await this.editable(who, id);
    if (typeof cur === 'string') return cur;
    const old = (await this.deps.store.versions(who.tenantId, id)).find((v) => v.version === version);
    if (!old) return 'その版が見つかりません';
    await this.addVersion(who, id, cur.version, { ...old, origin: 'restore' }, old.review);
    return null;
  }

  /**
   * 承認の画面に出す要約と、入れられない理由。見つからなければ `null`。
   */
  async preview(who: ColumnViewer, id: string): Promise<ColumnPreview | null> {
    const c = await this.deps.store.get(who.tenantId, id);
    if (!c) return null;
    const v = (await this.deps.store.versions(who.tenantId, id)).find((x) => x.version === c.currentVersion);
    const settings = await this.deps.repo.getTenantSettings(who.tenantId);
    // 入れるサイト（本人ごと。第47.6節）。MCP のサイトなら、そのサイトの業務に頼む
    const site = this.deps.siteOf ? await this.deps.siteOf(who.tenantId, who.userId).catch(() => null) : null;
    const mcpSite = site && 'key' in site && site.key.startsWith('mcp:') ? site : null;
    const wp = mcpSite ? null : settings.webColumns.wordpress;
    const hasKey = wp ? !!(await this.deps.repo.getTenantCredential(who.tenantId, WP_KIND)) : false;
    const problems: string[] = [];
    if (site && 'ask' in site) problems.push(site.ask);
    if (!v) problems.push('まだ書き上がっていません');
    if (c.status === 'writing') problems.push('書いている途中です');
    if (c.status === 'failed') problems.push('書けなかったコラムです。書き直してください');
    if (c.status === 'placed' && c.submittedVersion === c.currentVersion) problems.push('この版は WordPress に入れてあります');
    if (wp && !hasKey) problems.push('WordPress のアプリケーションパスワードが預けられていません。管理者に頼んでください');
    if (v && !v.cover && !mcpSite) problems.push('カバー画像がありません。「画像を作成」で作ってください');
    const publishAt = c.publishAt ?? null;
    if (publishAt && c.status !== 'scheduled' && Date.parse(publishAt) < Date.now()) problems.push('公開の日時が過ぎています。日時を直すか、外してください');
    const at = publishAt ? new Date(publishAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const page = settings.webColumns.pastePage ? '貼るだけのページに出す' : '承認済みにするだけ（本文をコピーして使う）';
    return {
      id, version: c.currentVersion, title: v?.title ?? '', chars: v ? charCount(v.body) : 0, reviewCount: v?.review.length ?? 0,
      destination: `${mcpSite ? `${mcpSite.name}（MCP）の下書き` : wp ? `WordPress（${wp.siteUrl}）の下書き` : `WordPress につないでいないため、${page}`}${at ? `（${at} に入れる。予約）` : ''}`,
      cover: v?.cover ?? null, problems, digest: v ? versionDigest(id, v, publishAt) : '', publishAt,
    };
  }

  /**
   * 承認へ進める（付属の業務「コラムを WordPress に入れる」を始め、責任者の承認を待つ。第32.18.1節）。
   * 道具 `columns.submit` が使う（画面の「承認へ進む」と同じく、承認待ちにして版の指紋を残す）。
   *
   * @returns 始めた実行の ID。進められなければ理由
   * @remarks 危険度 write-internal（承認の依頼を出すだけ。社外に出すのは承認の後の `columns.place`）
   */
  async submit(who: ColumnViewer, id: string): Promise<{ runId: string } | { error: string }> {
    await this.syncAwaiting(who, id);
    const c = await this.deps.store.get(who.tenantId, id);
    if (!c) return { error: 'コラムが見つかりません' };
    if (c.status === 'awaiting') return { error: 'すでに承認へ進めています' };
    const p = await this.preview(who, id);
    if (!p) return { error: 'コラムが見つかりません' };
    if (p.problems.length > 0) return { error: p.problems.join('／') };
    if (!this.deps.submitter) return { error: '承認へ進める仕組みがありません' };
    let runId: string;
    try {
      // カバーのファイルを入力に含め、承認する人がその画像を見られるようにする（第32.18.2節）
      runId = await this.deps.submitter(who.tenantId, who.userId, { columnId: id, ...(p.cover ? { coverFileId: p.cover.fileId } : {}) });
    } catch (err) {
      this.log.warn('column.submit_failed', { columnId: id, error: err instanceof Error ? err.message : String(err) });
      return { error: err instanceof Error && err.message ? err.message : '承認へ進められませんでした' };
    }
    await this.markAwaiting(who, id, runId, p);
    return { runId };
  }

  /** 承認待ちにする（業務の実行を始めたとき）。承認へ進めた版の指紋を残す。 */
  async markAwaiting(who: ColumnViewer, id: string, runId: string, p: ColumnPreview): Promise<void> {
    await this.deps.store.update(who.tenantId, id, { status: 'awaiting', runId, submittedVersion: p.version, submittedDigest: p.digest });
    await this.audit(who, 'column.submit', id, { version: p.version, reviewCount: p.reviewCount });
  }

  /** 承認待ちで、実行が承認を待たなくなっていれば（却下・失敗・取り消し）、下書きに戻す。 */
  async syncAwaiting(who: ColumnViewer, id: string): Promise<void> {
    const c = await this.deps.store.get(who.tenantId, id);
    if (c?.status !== 'awaiting' || !c.runId) return;
    const run = await this.deps.repo.getRun(who.tenantId, c.runId);
    if (!run || ['completed', 'failed', 'cancelled', 'expired'].includes(run.status)) {
      await this.deps.store.update(who.tenantId, id, { status: 'draft', runId: null });
    }
  }

  /**
   * 承認されたコラムを WordPress に下書きとして入れる（`columns.place` が承認の後に呼ぶ）。WordPress が無ければ承認済みにする。
   *
   * @param digest 承認したときの版の指紋。今の版と違えば入れない
   * @returns 入れた先（編集の画面の URL）。MCP のサイトに頼んだときは、そのサイトの名前と頼んだ業務（子）の実行の ID。入れられなければ理由
   */
  async place(who: ColumnViewer, id: string, digest: string): Promise<{ placed: boolean; editUrl: string | null; scheduledAt?: string; handedTo?: string; runId?: string } | { error: string }> {
    const { store, repo } = this.deps;
    const c = await store.get(who.tenantId, id);
    if (!c) return { error: 'コラムが見つかりません' };
    if (c.status !== 'awaiting' && c.status !== 'draft') return { error: 'このコラムは承認へ進めた状態ではありません' };
    const p = await this.preview(who, id);
    if (!p) return { error: 'コラムが見つかりません' };
    if (p.problems.length > 0) return { error: p.problems.join('／') };
    if (p.digest !== digest) return { error: '承認した後にコラムが直されたため、入れませんでした。もう一度承認へ進めてください' };
    // 公開の日時が先なら予約にして待つ（その日時にワーカーが入れる。第32.18.4節）
    if (p.publishAt && Date.parse(p.publishAt) > Date.now()) {
      await store.update(who.tenantId, id, { status: 'scheduled', submittedVersion: p.version, submittedDigest: p.digest, runId: null });
      await this.audit(who, 'column.schedule', id, { version: p.version, publishAt: p.publishAt });
      return { placed: false, editUrl: null, scheduledAt: p.publishAt };
    }
    const placed = await this.placeVersion(who, id, p.version);
    // 入れられなければ、承認待ちのまま残さず下書きに戻す（直してから、もう一度承認へ進められるように）
    if ('error' in placed) {
      await store.update(who.tenantId, id, { status: 'draft', runId: null });
      await this.audit(who, 'column.place_failed', id, { version: p.version, reason: placed.error });
    }
    return placed;
  }

  /**
   * MCP でつないだサイトに頼んだ業務（子）の結果を受け取る（仕様書 第48.8節）。入れられたら「入れた」、入らなければ下書きに戻す。
   *
   * @param runId 子の実行（コラムが待っている実行と違えば、古い頼みなので何もしない）
   * @remarks 危険度: write-internal（コラムの状態を変えるだけ）
   */
  async siteResult(who: ColumnViewer, id: string, runId: string, done: boolean, reason: string | null, notes: string[] = []): Promise<void> {
    const { store } = this.deps;
    const c = await store.get(who.tenantId, id);
    if (!c || c.runId !== runId || c.status !== 'awaiting') return;
    await store.update(who.tenantId, id, done ? { status: 'placed', runId: null } : { status: 'draft', runId: null });
    await this.audit(who, done ? 'column.place' : 'column.place_failed', id, { via: 'mcp', runId, ...(reason ? { reason } : {}), ...(notes.length ? { notes } : {}) });
  }

  /**
   * 予約のコラムを、公開の日時に入れる（ワーカーが呼ぶ）。承認した版の指紋と違えば入れず、下書きに戻す。
   *
   * @returns 入れた先。入れられなければ理由
   */
  async placeScheduled(who: ColumnViewer, id: string): Promise<{ placed: boolean; editUrl: string | null } | { error: string }> {
    const { store } = this.deps;
    const c = await store.get(who.tenantId, id);
    if (c?.status !== 'scheduled') return { error: 'このコラムは予約ではありません' };
    const v = (await store.versions(who.tenantId, id)).find((x) => x.version === c.currentVersion);
    const approved = await store.submittedDigest(who.tenantId, id);
    if (!v || !approved || versionDigest(id, v, c.publishAt ?? null) !== approved) {
      await store.update(who.tenantId, id, { status: 'draft' });
      return { error: '承認した後にコラムが直されたため、入れませんでした。もう一度承認へ進めてください' };
    }
    return this.placeVersion(who, id, v.version);
  }

  /** 承認した版を入れる（WordPress の下書き。無ければ承認済みにする）。 */
  private async placeVersion(who: ColumnViewer, id: string, version: number): Promise<{ placed: boolean; editUrl: string | null; handedTo?: string; runId?: string } | { error: string }> {
    const { store, repo } = this.deps;
    const v = (await store.versions(who.tenantId, id)).find((x) => x.version === version)!;
    const settings = (await repo.getTenantSettings(who.tenantId)).webColumns;
    // 入れるサイトが MCP でつないだサイトなら、そのサイトの業務に下書きを頼む（公開はしない。第47.6節）
    const site = this.deps.siteOf ? await this.deps.siteOf(who.tenantId, who.userId).catch(() => null) : null;
    if (site && 'ask' in site) return { error: site.ask };
    const mcp = site ? mcpSiteOf(site.key) : null;
    if (mcp) {
      if (!this.deps.handOffToSite) return { error: 'MCP でつないだサイトに入れる準備がありません' };
      const r = await this.deps.handOffToSite(who, mcp, [
        '次のコラムを、サイトの読み物の記事（ブログ・コラムなど）の**下書き**として、道具で入れてください。本文は書き直さず、このまま使ってください。公開はしません（公開するときは、あとで人が頼みます）。',
        `題名: ${v.title}`,
        v.description ? `抜粋: ${v.description}` : '',
        '本文（HTML）:',
        v.cover ? 'アイキャッチ画像: 渡したファイル（カバー画像）を相手に送り、記事のアイキャッチにしてください。本文には入れません。' : '',
        columnHtml(finalMarkdown(v, settings)),
      ].filter(Boolean).join('\n'), {
        parent: { kind: 'column', id }, label: `コラム「${v.title}」をサイトの下書きに入れる`,
        // 承認した版のカバー画像を預ける（相手への送信は子の会話で M2Office が行う。第48.8.1節）
        ...(v.cover ? { files: [{ fileId: v.cover.fileId, name: `column-cover-${id.slice(4, 12)}.png`, mimeType: 'image/png', alt: v.cover.alt, purpose: '記事のアイキャッチ画像（カバー画像）' }] } : {}),
      });
      if ('error' in r) return { error: r.error };
      // 下書きを作るのは相手の道具（頼んだ業務＝子が後で行う）。子が終わるまで「承認待ち」にし、結果で「入れた」か「下書き」にする（親と子。第48.8節）
      await store.update(who.tenantId, id, { status: 'awaiting', submittedVersion: v.version, wpPostId: null, wpEditUrl: null, runId: r.runId });
      await this.audit(who, 'column.place', id, { version: v.version, site: `mcp:${mcp}`, handedRun: r.runId });
      return { placed: false, editUrl: null, handedTo: r.siteName, runId: r.runId };
    }
    if (!settings.wordpress) {
      await store.update(who.tenantId, id, { status: 'approved', submittedVersion: v.version, runId: null });
      await this.audit(who, 'column.approve', id, { version: v.version });
      return { placed: false, editUrl: null };
    }
    const auth = await this.wordpressAuth(who.tenantId, settings.wordpress);
    if (!auth) return { error: 'WordPress のアプリケーションパスワードが預けられていません' };
    // カバーをメディアに入れ、アイキャッチにする（第32.18.2節）
    let media: string | null = null;
    if (v.cover) {
      const bytes = await this.deps.files.get(who.tenantId, v.cover.fileId);
      if (!bytes) return { error: 'カバー画像を読めませんでした。カバーを作り直してから、もう一度承認へ進めてください' };
      const up = await uploadWordPressMedia(auth, { bytes, fileName: `column-cover-${id.slice(4, 12)}.png`, mimeType: 'image/png', alt: v.cover.alt });
      if ('error' in up) return { error: up.error };
      media = up.id;
    }
    // 入れる種類と分類（第45.20.2節）。カテゴリーは既定で「コラム」、無ければ作る。空なら付けない
    const target = await this.columnTarget(auth, settings);
    const categoryName = (settings.wpCategory ?? 'コラム').trim();
    const category = categoryName && target.taxonomy ? await ensureWordPressTerm(auth, target.taxonomy.restBase, categoryName) : null;
    const res = await createWordPressDraft(auth, {
      title: v.title, html: columnHtml(finalMarkdown(v, settings)), excerpt: v.description, featuredMedia: media,
      restBase: target.type.restBase, ...(category && target.taxonomy ? { terms: { field: target.taxonomy.restBase, ids: [category] } } : {}),
    });
    if ('error' in res) return { error: res.error };
    await store.update(who.tenantId, id, { status: 'placed', submittedVersion: v.version, wpPostId: wpRef(target.type.restBase, res.id), wpEditUrl: res.editUrl, runId: null });
    await this.audit(who, 'column.place', id, { version: v.version, site: settings.wordpress.siteUrl, postId: res.id, restBase: target.type.restBase });
    return { placed: true, editUrl: res.editUrl };
  }

  /**
   * 公開の日時（予約）を入れる・外す（下書きのときだけ。第32.18.4節）。
   *
   * @param at ISO の日時。`null` で外す
   * @returns 入れられなければ理由
   */
  async setPublishAt(who: ColumnViewer, id: string, at: string | null): Promise<string | null> {
    const c = await this.deps.store.get(who.tenantId, id);
    if (!c) return 'コラムが見つかりません';
    if (c.status !== 'draft' && c.status !== 'writing' && c.status !== 'failed' && c.status !== 'withdrawn') return '下書きのときだけ、公開の日時を変えられます';
    if (at !== null && (Number.isNaN(Date.parse(at)) || Date.parse(at) < Date.now())) return '公開の日時は、これからの日時にしてください';
    await this.deps.store.update(who.tenantId, id, { publishAt: at === null ? null : new Date(at).toISOString() });
    await this.audit(who, 'column.publish_at', id, { publishAt: at });
    return null;
  }

  /**
   * 取り下げる（承認済み・予約・入れたもの。第32.10節）。貼るだけのページから外し、WordPress では記事を下書きに戻す。
   *
   * @returns 取り下げられなければ理由
   */
  async withdraw(who: ColumnViewer, id: string): Promise<string | null> {
    const { store, repo } = this.deps;
    const c = await store.get(who.tenantId, id);
    if (!c) return 'コラムが見つかりません';
    if (c.status !== 'approved' && c.status !== 'scheduled' && c.status !== 'placed') return '承認済み・予約・入れたコラムだけを取り下げられます';
    if (c.status === 'placed') {
      const settings = (await repo.getTenantSettings(who.tenantId)).webColumns;
      const postId = (await store.placed(who.tenantId)).find((x) => x.id === id)?.wpPostId ?? null;
      const auth = settings.wordpress ? await this.wordpressAuth(who.tenantId, settings.wordpress) : null;
      if (postId && auth) {
        const err = await setWordPressStatus(auth, postId, 'draft');
        if (err) return err;
      }
    }
    await store.update(who.tenantId, id, { status: 'withdrawn', webUrl: null });
    await this.audit(who, 'column.withdraw', id, { from: c.status });
    return null;
  }

  /** 似すぎの確かめ（出典のページを読める会社だけ。読めなければ空）。 */
  private async similar(tenantId: string, body: string, sources: { title: string; url: string }[]): Promise<ColumnReviewItem[]> {
    const fetcher = this.deps.pagesFor?.(tenantId) ?? null;
    if (!fetcher || !sources.length) return [];
    // 出典を明示した引用は、似すぎとして指摘しない（第32.7.2節）
    return similarityReview(withoutQuotes(body), sources, fetcher).catch(() => []);
  }

  // ---- カバー画像（第32.7.1節・第32.18.2節） -----------------------------------

  /**
   * カバーを作り直す（新しい版になる）。
   *
   * @returns 作り直せなければ理由
   */
  async recover(who: ColumnViewer, id: string, req: CoverRequest = {}): Promise<string | null> {
    const cur = await this.editable(who, id);
    if (typeof cur === 'string') return cur;
    if (req.photoId && !(await this.deps.store.photos(who.tenantId)).some((p) => p.id === req.photoId)) return 'その写真が見つかりません';
    const request = (await this.deps.store.get(who.tenantId, id))?.memo ?? '';
    const cover = await this.makeCover(who, { title: cur.version.title, description: cur.version.description, request }, req);
    if (typeof cover === 'string') return cover;
    await this.addVersion(who, id, cur.version, { ...cur.version, cover, origin: 'cover' }, cur.version.review);
    return null;
  }

  /**
   * 前に作ったカバーに戻す（そのカバーを写した新しい版を足す。本文はいまのまま。第32.18.2節）。
   *
   * @param fileId このコラムの前の版のカバーのファイル。`previous` なら、いまのカバーの 1 つ前のもの
   * @returns 戻せなければ理由
   */
  async useCover(who: ColumnViewer, id: string, fileId: string | 'previous'): Promise<string | null> {
    const cur = await this.editable(who, id);
    if (typeof cur === 'string') return cur;
    const covers = this.pastCovers(await this.deps.store.versions(who.tenantId, id), cur.version.cover?.fileId ?? null);
    const pick = fileId === 'previous' ? covers[0] : covers.find((c) => c.cover.fileId === fileId);
    if (!pick) return fileId === 'previous' ? '前に作った画像がありません' : 'その画像が見つかりません';
    await this.addVersion(who, id, cur.version, { ...cur.version, cover: pick.cover, origin: 'cover' }, cur.version.review);
    return null;
  }

  /** 前に作ったカバー（新しい順。いまのカバーと同じものは除き、同じ画像は 1 つにする）。画面の「以前の画像」に出す。 */
  pastCovers(versions: WebColumnVersion[], currentFileId: string | null): { version: number; cover: WebColumnCover }[] {
    const seen = new Set<string>(currentFileId ? [currentFileId] : []);
    const out: { version: number; cover: WebColumnCover }[] = [];
    for (const v of versions) {
      if (!v.cover || seen.has(v.cover.fileId)) continue;
      seen.add(v.cover.fileId);
      out.push({ version: v.version, cover: v.cover });
    }
    return out;
  }

  /**
   * 会社の写真の置き場に写真を入れ、そのコラムのカバーにする。写真の説明と人が写っているかは推論が読む。
   *
   * @returns 入れられなければ理由
   */
  async addPhoto(who: ColumnViewer, id: string, photo: { bytes: Uint8Array; mimeType: string; name: string }): Promise<string | null> {
    const kind = PHOTO_MIME[photo.mimeType];
    if (!kind) return '写真は JPEG か PNG にしてください';
    if (photo.bytes.byteLength > COLUMN_PHOTO_MAX_BYTES) return '写真は 10 MB までです';
    const cur = await this.editable(who, id);
    if (typeof cur === 'string') return cur;
    const llm = await this.deps.llmFor(who.tenantId);
    const meta = await saveFile(this.deps.repo, this.deps.files, {
      tenantId: who.tenantId, ownerUserId: who.userId, name: photo.name || `photo.${kind === 'png' ? 'png' : 'jpg'}`, kind, bytes: photo.bytes, origin: 'upload', runId: null,
    });
    const read = await describePhoto(llm, { bytes: photo.bytes, mimeType: photo.mimeType });
    const saved = await this.deps.store.addPhoto(who.tenantId, { fileId: meta.id, description: read.description, hasPeople: read.hasPeople, createdBy: who.userId });
    await this.audit(who, 'column.photo_add', id, { photoId: saved.id });
    return this.recover(who, id, { kind: 'photo', photoId: saved.id });
  }

  /** カバー画像の中身（PNG）。見つからなければ `null`。 */
  async coverBytes(who: ColumnViewer, id: string, version?: number): Promise<Uint8Array | null> {
    const c = await this.deps.store.get(who.tenantId, id);
    if (!c) return null;
    const v = (await this.deps.store.versions(who.tenantId, id)).find((x) => x.version === (version ?? c.currentVersion));
    return v?.cover ? this.deps.files.get(who.tenantId, v.cover.fileId) : null;
  }

  /** 今月、AI の挿絵を描いた枚数と上限。 */
  async aiUsage(tenantId: string): Promise<{ used: number; limit: number }> {
    return { used: await this.deps.store.aiAttemptsSince(tenantId, monthStartIso()), limit: COVER_AI_MONTHLY_LIMIT };
  }

  /**
   * カバーを作る。決まった順（頼まれた種類があればそれ）で背景を選び、題名を重ねて PNG にする。
   *
   * @returns 作ったカバー。頼まれた種類で作れなければ理由
   */
  private async makeCover(who: ColumnViewer, a: { title: string; description: string; request?: string }, req: CoverRequest): Promise<WebColumnCover | string> {
    const { repo, store } = this.deps;
    const settings = await repo.getTenantSettings(who.tenantId);
    const llm = await this.deps.llmFor(who.tenantId);
    const logo = await this.logo(who.tenantId, settings.company.logoFileId);
    // ロゴは画像に入れず、型の色を選ぶのにだけ使う（第32.18.2節）
    const base = { title: a.title };
    const notes: string[] = [];
    let aiAttempts = 0;

    // ① AI の挿絵（会社が入れていて、描けて確かめられ、今月の上限の内のとき）
    const wantAi = req.kind === 'ai' || (!req.kind && settings.webColumns.aiIllustration);
    if (wantAi) {
      const can = settings.webColumns.aiIllustration && llm.generateImage;
      const usage = can ? await this.aiUsage(who.tenantId) : null;
      if (!settings.webColumns.aiIllustration) notes.push('AI で挿絵を描く設定が切りのため、型にしました');
      else if (!can) notes.push('この会社の AI では挿絵を描けないため、型にしました');
      else if (usage && usage.used >= usage.limit) notes.push(`今月の AI の挿絵の上限（${usage.limit} 枚）に達したため、型にしました`);
      else {
        const tries = Math.min(COVER_AI_TRIES, usage!.limit - usage!.used);
        // 雰囲気: 秘書への頼みを先に、無ければ「リクエスト」に書いた画像の希望（画像の希望だけを取り出し、会社やお客様の情報は渡さない）
        const wish = (req.hint?.trim() || (a.request ? await imageWish(llm, a.request) : '')).slice(0, 200);
        // 会社の見た目の雰囲気と色の調子を添える（頼まれた雰囲気を先に。第46.5節）
        const design = await this.deps.design?.(who.tenantId).catch(() => null);
        const hint = [wish, designImageHint(design)].filter(Boolean).join('。').slice(0, 300);
        for (let i = 0; i < tries; i++) {
          aiAttempts += 1;
          const img = await llm.generateImage!({
            model: imageModel(), aspectRatio: '16:9',
            prompt: illustrationPrompt({ title: a.title, description: a.description, rules: settings.webColumns.rules, hint, style: req.style }),
          }).catch(() => null);
          if (!img) { notes.push('挿絵を描けませんでした'); continue; }
          // 人物・文字・暗さなどの禁止は設けない（第 0.351.0 版）。医療・健康の会社の前と後の比較だけを確かめる
          const check = await checkBeforeAfter(llm, img, settings.webColumns.rules);
          if (!check.ok) { notes.push(check.reason); continue; }
          return this.saveCover(who, { ...base, background: { kind: 'image', image: img } }, { kind: 'ai', pattern: null, photoId: null, aiAttempts, note: notes.join('／'), alt: altText(a.title, 'ai') });
        }
        notes.push('確かめを通る挿絵ができなかったため、型にしました');
      }
    }

    // ② 会社の写真（選んだ写真か、推論が記事に合うと選んだもの）
    if (req.kind === 'photo' || (!req.kind && req.photoId === undefined)) {
      const photos = await store.photos(who.tenantId);
      const photo = req.photoId ? photos.find((p) => p.id === req.photoId) ?? null : await choosePhoto(llm, photos, a);
      if (photo) {
        const bytes = await this.deps.files.get(who.tenantId, photo.fileId);
        const meta = bytes ? await repo.getFile(who.tenantId, photo.fileId) : null;
        // 推論が選んだ写真が暗ければ使わない（人が選んだ写真はそのまま使う）
        const dark = !req.photoId && bytes && meta && (brightness({ bytes, mimeType: meta.mime }) ?? 1) < COVER_MIN_PHOTO_BRIGHTNESS;
        if (dark) notes.push('記事に合う写真が暗かったため、型にしました');
        else if (bytes && meta) {
          return this.saveCover(who, { ...base, background: { kind: 'image', image: { bytes, mimeType: meta.mime } } },
            { kind: 'photo', pattern: null, photoId: photo.id, aiAttempts, note: notes.join('／'), alt: photo.description || altText(a.title, 'photo') });
        }
      }
      if (req.kind === 'photo') return photos.length === 0 ? 'まだ会社の写真がありません。「ファイルから選択」で選んでください' : '記事に合う写真が見つかりませんでした。「ファイルから選択」で選んでください';
    }

    // ③ 型
    const pattern = pickPattern(await store.recentPatterns(who.tenantId, 6));
    // 型の色: 会社の見た目の主の色 → ロゴから推し量った色 → 題名から決める色（第46.5節）
    const design = await this.deps.design?.(who.tenantId).catch(() => null);
    const color = design?.colors.primary ?? (logo ? await this.logoColor(who.tenantId, settings.company.logoFileId!, llm, logo) : null) ?? fallbackColor(a.title);
    return this.saveCover(who, { ...base, background: { kind: 'template', pattern, color } },
      { kind: 'template', pattern, photoId: null, aiAttempts, note: notes.join('／'), alt: altText(a.title, 'template') });
  }

  private async saveCover(who: ColumnViewer, input: CoverInput, cover: Omit<WebColumnCover, 'fileId'>): Promise<WebColumnCover> {
    const bytes = renderCover(input);
    const meta = await saveFile(this.deps.repo, this.deps.files, {
      tenantId: who.tenantId, ownerUserId: who.userId, name: 'column-cover.png', kind: 'png', bytes, origin: 'generated', runId: null,
    });
    return { fileId: meta.id, ...cover };
  }

  /** 会社のロゴ（PNG・JPEG）。無ければ `null`。 */
  private async logo(tenantId: string, fileId: string | null): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    if (!fileId) return null;
    const meta = await this.deps.repo.getFile(tenantId, fileId).catch(() => null);
    if (!meta || (meta.kind !== 'png' && meta.kind !== 'jpeg')) return null;
    const bytes = await this.deps.files.get(tenantId, fileId);
    return bytes ? { bytes, mimeType: meta.mime } : null;
  }

  private async logoColor(tenantId: string, fileId: string, llm: LlmProvider, logo: { bytes: Uint8Array; mimeType: string }): Promise<string | null> {
    const key = `${tenantId}:${fileId}`;
    if (!this.colors.has(key)) this.colors.set(key, await brandColor(llm, logo));
    return this.colors.get(key) ?? null;
  }

  /** 削除する（承認へ進めていないものだけ）。 */
  async remove(who: ColumnViewer, id: string): Promise<string | null> {
    await this.syncAwaiting(who, id);
    const c = await this.deps.store.get(who.tenantId, id);
    if (!c) return 'コラムが見つかりません';
    // 予約した（承認を経た）コラムも、承認へ進めたものと同じく削除させない（取り消しは管理者と承認者の「取り下げ」で行う）
    if (c.status === 'awaiting' || c.status === 'approved' || c.status === 'scheduled' || c.status === 'placed') return '承認へ進めたコラムは削除できません';
    if (c.status === 'writing') return '書いている途中は削除できません';
    await this.deps.store.delete(who.tenantId, id);
    await this.audit(who, 'column.delete', id, { theme: c.theme });
    return null;
  }

  /** 記事に入れる形（Markdown と HTML）。写して使う。見つからなければ `null`。 */
  async exported(who: ColumnViewer, id: string): Promise<{ title: string; markdown: string; html: string; description: string } | null> {
    const c = await this.deps.store.get(who.tenantId, id);
    if (!c) return null;
    const v = (await this.deps.store.versions(who.tenantId, id)).find((x) => x.version === c.currentVersion);
    if (!v) return null;
    const markdown = finalMarkdown(v, (await this.deps.repo.getTenantSettings(who.tenantId)).webColumns);
    return { title: v.title, markdown, html: columnHtml(markdown), description: v.description };
  }

  // ---- 表現の決まり（第32.18.3節） --------------------------------------------

  /**
   * 当てる表現の決まりを AI に選び直させる（業種・分野・読み手・監修者を変えたとき）。秘書で直した後は選び直さない。
   *
   * @returns 選び直した後の設定
   */
  async refreshRules(tenantId: string, userId: string): Promise<WebColumnSettings> {
    const { repo } = this.deps;
    const settings = await repo.getTenantSettings(tenantId);
    const cur = settings.webColumns;
    if (cur.rulesBy === 'person') return cur;
    const rules = await inferRuleSets(await this.deps.llmFor(tenantId), {
      industry: cur.industry, topics: cur.topics, audience: cur.audience, supervisorTitle: cur.supervisor?.title ?? '',
      company: await this.companyName(tenantId, settings.company.legalName),
    });
    if (rules.join() === cur.rules.join()) return cur;
    const next = { ...cur, rules };
    await repo.saveTenantSettings(tenantId, 'webColumns', next, userId);
    await this.audit({ tenantId, userId }, 'column.rules', tenantId, { rules, by: 'ai' });
    return next;
  }

  /**
   * 表現の決まりを人が直す（秘書から。管理者だけ）。`auto` なら AI に任せる形に戻し、選び直す。
   *
   * @returns 直した後の決まり。直せなければ理由
   */
  async setRules(who: ColumnViewer, change: { add?: ColumnRuleSet[]; remove?: ColumnRuleSet[]; auto?: boolean }): Promise<{ rules: ColumnRuleSet[]; by: 'ai' | 'person' } | { error: string }> {
    const { repo } = this.deps;
    const user = await repo.findUserById(who.tenantId, who.userId);
    if (!user?.roles.includes('admin')) return { error: '表現の決まりを直せるのは管理者だけです' };
    const settings = await repo.getTenantSettings(who.tenantId);
    if (change.auto) {
      await repo.saveTenantSettings(who.tenantId, 'webColumns', { ...settings.webColumns, rulesBy: 'ai' }, who.userId);
      const next = await this.refreshRules(who.tenantId, who.userId);
      return { rules: next.rules, by: 'ai' };
    }
    const order: ColumnRuleSet[] = ['medical', 'health-products', 'legal'];
    const set = new Set(settings.webColumns.rules);
    for (const r of change.add ?? []) if (order.includes(r)) set.add(r);
    for (const r of change.remove ?? []) set.delete(r);
    const rules = order.filter((r) => set.has(r));
    await repo.saveTenantSettings(who.tenantId, 'webColumns', { ...settings.webColumns, rules, rulesBy: 'person' }, who.userId);
    await this.audit(who, 'column.rules', who.tenantId, { rules, by: 'person' });
    return { rules, by: 'person' };
  }

  // ---- WordPress の鍵（管理者） ----------------------------------------------

  /**
   * WordPress の入れ先と鍵を預ける。つながるかを確かめてから預ける。
   *
   * @returns 預けた入れ先。つながらなければ理由
   */
  async saveWordPress(who: ColumnViewer, input: { siteUrl: string; username: string; password: string }): Promise<{ wordpress: ColumnWordPress } | { error: string }> {
    const siteUrl = normalizeSiteUrl(input.siteUrl);
    if (!siteUrl) return { error: 'サイトの URL を https:// から入れてください' };
    const username = input.username.trim();
    const password = input.password.trim();
    if (!username || !password) return { error: '利用者名とアプリケーションパスワードを入れてください' };
    const check = await checkWordPress({ siteUrl, username, password });
    if (!check.ok) return { error: check.error };
    const { repo, box } = this.deps;
    await repo.saveTenantCredential({
      tenantId: who.tenantId, kind: WP_KIND, secretEnc: box.encrypt(password), meta: { siteUrl, username },
      updatedBy: who.userId, updatedAt: new Date().toISOString(),
    });
    const settings = await repo.getTenantSettings(who.tenantId);
    const wordpress = { siteUrl, username };
    await repo.saveTenantSettings(who.tenantId, 'webColumns', { ...settings.webColumns, wordpress }, who.userId);
    await this.audit(who, 'column.wordpress_save', who.tenantId, { siteUrl, username });
    return { wordpress };
  }

  /** WordPress の入れ先と鍵を外す。 */
  async removeWordPress(who: ColumnViewer): Promise<void> {
    const { repo } = this.deps;
    await repo.deleteTenantCredential(who.tenantId, WP_KIND);
    const settings = await repo.getTenantSettings(who.tenantId);
    await repo.saveTenantSettings(who.tenantId, 'webColumns', { ...settings.webColumns, wordpress: null }, who.userId);
    await this.audit(who, 'column.wordpress_remove', who.tenantId, {});
  }

  /**
   * コラムを入れる記事の種類と分類（第45.20.2節）。設定にあればそれ、無ければコラムらしい種類が 1 つならそれ、無ければ投稿。
   */
  async columnTarget(auth: WordPressAuth, settings: WebColumnSettings): Promise<{ type: WordPressPostType; taxonomy: WordPressTaxonomy | null; candidates: WordPressPostType[]; types: WordPressPostType[] }> {
    const posts: WordPressPostType = { slug: 'post', name: '投稿', restBase: 'posts', taxonomies: ['category', 'post_tag'] };
    const [types, taxes] = await Promise.all([listPostTypes(auth), listTaxonomies(auth)]);
    const list = Array.isArray(types) ? types : [];
    const taxonomies = Array.isArray(taxes) ? taxes : [];
    const candidates = pickColumnTypes(list);
    const chosen = settings.wpPostType ? (settings.wpPostType === 'posts' ? list.find((t) => t.slug === 'post') ?? posts : list.find((t) => t.restBase === settings.wpPostType)) : null;
    const type = chosen ?? (candidates.length === 1 ? candidates[0]! : list.find((t) => t.slug === 'post') ?? posts);
    return { type, taxonomy: categoryFieldOf(type, taxonomies), candidates, types: list };
  }

  /** 管理者の設定の画面に出す、記事の種類の一覧と、いまの入れ先（第45.20節）。 */
  async webTypes(tenantId: string): Promise<{ types: { restBase: string; name: string; column: boolean }[]; current: string; auto: boolean } | { error: string }> {
    const settings = (await this.deps.repo.getTenantSettings(tenantId)).webColumns;
    const auth = settings.wordpress ? await this.wordpressAuth(tenantId, settings.wordpress) : null;
    if (!auth) return { error: 'WordPress につないでいません' };
    const t = await this.columnTarget(auth, settings);
    const col = new Set(t.candidates.map((x) => x.restBase));
    return { types: t.types.filter((x) => x.slug !== 'page').map((x) => ({ restBase: x.restBase, name: x.name, column: col.has(x.restBase) })), current: t.type.restBase, auto: !settings.wpPostType };
  }

  // ---- 内部 --------------------------------------------------------------------

  /** 直せる状態なら今の版と設定を返す。直せなければ理由。承認済み・入れたものは直すと下書きに戻る。 */
  private async editable(who: ColumnViewer, id: string): Promise<{ version: WebColumnVersion; settings: WebColumnSettings } | string> {
    await this.syncAwaiting(who, id);
    const c = await this.deps.store.get(who.tenantId, id);
    if (!c) return 'コラムが見つかりません';
    if (c.status === 'writing') return '書いている途中です。書き上がるまで待ってください';
    if (c.status === 'awaiting') return '承認待ちの間は直せません。承認か却下を待ってください';
    const version = (await this.deps.store.versions(who.tenantId, id)).find((v) => v.version === c.currentVersion);
    if (!version) return 'まだ書き上がっていません';
    return { version, settings: (await this.deps.repo.getTenantSettings(who.tenantId)).webColumns };
  }

  /** 版を足し、下書きにする（承認済み・入れたものを直したら、もう一度承認が要る）。 */
  private async addVersion(who: ColumnViewer, id: string, cur: WebColumnVersion, next: Omit<NewColumnVersion, 'review' | 'createdBy'>, review: ColumnReviewItem[]): Promise<void> {
    await this.deps.store.addVersion(who.tenantId, id, {
      title: next.title, titles: next.titles ?? cur.titles, body: next.body, description: next.description, sns: next.sns, sources: next.sources,
      review, cover: next.cover === undefined ? cur.cover : next.cover, origin: next.origin, createdBy: who.userId,
    });
    await this.deps.store.update(who.tenantId, id, { status: 'draft', failure: null });
  }

  /** 「書いています」のまま止まったものを「書けませんでした」にする（サーバーの再起動などで書き上げが途切れた）。 */
  private async failStuck(tenantId: string): Promise<void> {
    const ids = await this.deps.store.stuckWriting(tenantId, new Date(Date.now() - WRITING_STUCK_MS).toISOString()).catch(() => [] as string[]);
    for (const id of ids) {
      await this.deps.store.update(tenantId, id, { status: 'failed', failure: '書き上げが途中で止まりました。書き直してください' });
    }
  }

  private async wordpressAuth(tenantId: string, wp: ColumnWordPress): Promise<WordPressAuth | null> {
    const cred = await this.deps.repo.getTenantCredential(tenantId, WP_KIND);
    if (!cred?.secretEnc) return null;
    return { siteUrl: wp.siteUrl, username: wp.username, password: this.deps.box.decrypt(cred.secretEnc) };
  }

  private async companyName(tenantId: string, legalName: string): Promise<string> {
    if (legalName.trim()) return legalName.trim();
    const tenant = await this.deps.repo.findTenantById(tenantId).catch(() => null);
    return tenant?.name ?? '';
  }

  /**
   * 頼んだ人に知らせる（書き上がった・書けなかった）。仕組み（ワーカー）が書くときと、知らせを切った人には送らない。
   *
   * @remarks 知らせを作れなくても、書き上げは止めない
   */
  private async notify(who: ColumnViewer, title: string, body: string): Promise<void> {
    if (who.userId === 'system') return;
    try {
      const prefs = await this.deps.repo.getUserSettings(who.tenantId, who.userId).catch(() => null);
      if (prefs?.notifications.kinds.column === false) return;
      await this.deps.repo.createNotification({
        id: randomUUID(), tenantId: who.tenantId, userId: who.userId, kind: 'column', title: title.slice(0, 120), body: body.slice(0, 300),
        runId: null, readAt: null, createdAt: new Date().toISOString(),
      });
    } catch (err) {
      this.log.warn('column.notify_failed', { error: err instanceof Error ? err.message : String(err) });
    }
  }

  private async audit(who: ColumnViewer, action: string, id: string, detail: Record<string, unknown>): Promise<void> {
    await this.deps.repo.appendAudit({
      // 予定表の先回りと予約から入れるのは仕組み（ワーカー）が行う（第32.18.4節）
      id: randomUUID(), tenantId: who.tenantId, actorType: who.userId === 'system' ? 'system' : 'user', actorId: who.userId === 'system' ? 'column-watch' : who.userId,
      action, targetType: 'web_column', targetId: id,
      detail, occurredAt: new Date().toISOString(),
    });
  }
}

/** カバー画像の代わりの文。 */
function altText(title: string, kind: ColumnCoverKind): string {
  return kind === 'ai' ? `「${title}」のカバーの挿絵` : kind === 'photo' ? `「${title}」のカバーの写真` : `「${title}」のカバー`;
}

/** 自社の書き方（第15.2.1節）を、コラムを書く指示に渡す短い文にする。 */
function styleText(w: { selfReference: string; terms: { use: string; avoid: string }[]; notes: string }): string {
  return [
    w.selfReference ? `自社のことは「${w.selfReference}」と書く` : '',
    ...w.terms.map((t) => `「${t.avoid}」ではなく「${t.use}」と書く`),
    w.notes,
  ].filter(Boolean).join('。');
}
