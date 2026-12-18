/**
 * @file サイトのチャットの設定・承認・会話（仕様書 第51章、ADR-0156）。
 *
 * 管理者が承認した情報（会社の案内・案内する URL・よくある QA・規約）だけで、会社のサイトのお客様の質問に AI が答える。
 * 承認は情報の側で行う: 人が書いたものは登録を承認とみなし、AI が書いた文は人が確かめるまで使わない。
 * 管理者が初めて動かす（「始める」）までは何も答えない（承認ゲート。第9.4.0節）。チャットは何も実行せず、残すのは伏せた形の履歴だけ。
 * 公開の口は鍵から会社を引き、鍵が違う・会社を止めたものは区別せずに「無い」とする。発信元はそのまま残さない。
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  DEFAULT_SITE_CHAT_CONFIG, SITE_CHAT_DAILY_MAX, SITE_CHAT_DOMAINS_MAX, SITE_CHAT_KEEP_DAYS, SITE_CHAT_LINKS_MAX, SITE_CHAT_PER_HOUR, SITE_CHAT_QA_MAX,
  SITE_CHAT_QUESTION_MAX, SITE_CHAT_TURNS_MAX, siteChatAnswerHasBlank, siteChatIcon, SITE_CHAT_ANSWER_BLANK,
  type CompanyDesignTokens, type SiteChatAiField, type SiteChatConfig, type SiteChatLink, type SiteChatLook, type SiteChatQa, type SiteChatState, type SiteChatVersion,
} from '@m2office/shared';
import type { LlmProvider } from '../llm/provider.js';
import type { Logger } from '../log/logger.js';
import type { Repository } from '../repository/types.js';
import { withAiUsage } from '../usage/ai-usage.js';
import {
  SITE_CHAT_PERSONAL_NOTE, SITE_CHAT_UNAVAILABLE, answerSiteChat, canAnswer, fallbackLinks, materialText, usableQa, type SiteChatCompanyFacts, type SiteChatShownLink,
} from './answer.js';
import { readSite } from '../competitors/reader.js';
import type { PageFetcher } from '../competitors/fetcher.js';
import type { RobotsCache } from '../competitors/robots.js';
import { draftGuideFromPages, draftQaFromQuestions, draftTitleAndGreeting, mapQaHeaders, pickGuidePages, sampleQuestions } from './assist.js';
import { siteChatPalette, type SiteChatPalette } from './look.js';
import { maskPersonal } from './mask.js';
import type { SiteChatConversation, SiteChatConversationSummary, SiteChatHistoryFilter, SiteChatKeyed, SiteChatPeriodStats, SiteChatStore, SiteChatTurn } from './store.js';

/** 公開の鍵の形（32 字）。 */
export const SITE_CHAT_PUBLIC_KEY = /^[A-Za-z0-9_-]{32}$/;
/** 会話の ID の形（32 字。推測されにくい）。 */
export const SITE_CHAT_CONVERSATION_ID = /^[A-Za-z0-9_-]{32}$/;
/** 混み合っているときの文。 */
export const SITE_CHAT_BUSY = 'ただいま混み合っています。お手数ですが、下のご案内からお問い合わせください。';
/** 止めているときの文。 */
export const SITE_CHAT_CLOSED = 'ただいまご利用いただけません。';
/** 会話の長さの上限を超えたときの文。 */
export const SITE_CHAT_TOO_LONG_TALK = 'この会話はここまでです。続きは、新しい会話を始めてお尋ねください。';
/** 会社ごとの上限に近づいたと知らせる割合。 */
const NEAR_LIMIT = 0.8;
/** AI の利用の記録の用途。 */
const PURPOSE = 'site-chat';

/** 履歴から作る QA の案の決まり（第51.13.1節。Q-499）。 */
export const SITE_CHAT_QA_DRAFT = {
  /** さかのぼる日数（過去 4 週）。 */
  days: 28,
  /** 1 回に作る案の数の上限。 */
  max: 5,
  /** 管理者が消した話題を案にしない日数。 */
  dismissDays: 90,
  /** 推論に渡す質問の数の上限（新しいものから）。 */
  questions: 300,
  /** 月曜の何時（日本時間）を過ぎたら作るか。 */
  hour: 8,
} as const;

/** 履歴から QA の案を作ったことを残す監査ログの名前（週に 1 回かを見るのにも使う）。 */
const QA_DRAFTS_ACTION = 'site_chat.qa_drafts';

/** 操作する人。 */
export interface SiteChatActor { userId: string; admin: boolean }

/** サイトのチャットの依存。 */
export interface SiteChatServiceDeps {
  store: SiteChatStore;
  repo: Pick<Repository, 'findTenantById' | 'getTenantSettings' | 'listUsers' | 'listNotifications' | 'createNotification' | 'appendAudit' | 'listAuditSince'>;
  /** 会社の推論（利用の記録つき）。使えなければ `null`。 */
  llm(tenantId: string): LlmProvider | null | Promise<LlmProvider | null>;
  /** 会社の見た目（第46章）。まだ無ければ `null`。無い依存なら M2Office の既定の色を使う。 */
  design?(tenantId: string): Promise<CompanyDesignTokens | null>;
  /** 会社のロゴ（PNG・JPEG。第6.6.1節）。無ければ `null`。無い依存なら、ボタンはいつも吹き出し。 */
  logo?(tenantId: string): Promise<SiteChatLogo | null>;
  /**
   * 会話を問い合わせの記録に残す（第51.13.1節）。無い依存なら、問い合わせとして残せない。
   *
   * @returns 作った問い合わせの ID。作れなければ理由
   */
  toInquiry?(tenantId: string, userId: string, chat: SiteChatForInquiry): Promise<{ id: string } | { error: string }>;
  /**
   * 会社のサイトの公開のページを読む口（競合の分析と同じ口。robots.txt を守り、社内のアドレスを断る。第51.13.1節）。
   * 外を読めない会社（見本の会社）では見本の口、無い依存か `null` なら、案内の文をサイトから下書きできない。
   */
  siteReader?(tenantId: string): { fetcher: PageFetcher; robots: RobotsCache; sleep?: (ms: number) => Promise<void> } | null;
  logger?: Logger;
}

/** 案内の文をサイトから下書きした結果（第51.13.1節）。 */
export interface SiteChatGuideResult {
  ok: true;
  /** 下書き */
  draft: string;
  /** 下書きに使ったページの URL */
  sources: string[];
  /** 下書きの前の案内の文（空なら、下書きをそのまま入れた） */
  current: string;
  /** 下書きを案内の文に入れたか（前が空のときだけ入れる。前があれば、管理者が「使う」を押して入れる） */
  saved: boolean;
  state: SiteChatState;
  /** 読めたページ・読めなかったページの数 */
  read: number;
  failed: number;
}

/** 問い合わせの記録に渡す会話（伏せた形。誰かは持たない）。 */
export interface SiteChatForInquiry {
  conversationId: string;
  startedAt: string;
  turns: { question: string; answer: string; answered: boolean; at: string }[];
}

/** 今週と先週の数（第51.13.1節「週の数」）。週は月曜から（日本時間）。 */
export interface SiteChatWeekStats {
  thisWeek: SiteChatPeriodStats;
  lastWeek: SiteChatPeriodStats;
}

/**
 * 発信元ごとの回数の制限を通ったか。
 *
 * @remarks 関数を渡すと、会社ごとの秘密（発信元の印を作る値）を渡して呼ぶ。呼ぶ側は {@link SiteChatRateLimiter} で数える。
 * 秘密を公開の口に出さないため、関数の形で受ける
 */
export type SiteChatGate = boolean | ((ipSecret: string) => boolean);

/** 会社のロゴ（ボタンのアイコンに使う。第51.8.1節）。 */
export interface SiteChatLogo {
  /** ロゴのファイル ID（替えると変わる。公開の口には混ぜた印にして出す）。 */
  fileId: string;
  type: 'image/png' | 'image/jpeg';
  /** 中身を読む。読めなければ `null`。 */
  read(): Promise<Uint8Array | null>;
}

/** 失敗の結果。 */
export type SiteChatFailure = { ok: false; reason: string };

/** お客様の画面に出すもの（承認した情報から。確かめていない AI の文は出さない）。 */
export interface SiteChatPublicView {
  company: string;
  title: string;
  greeting: string;
  terms: string;
  termsVersion: number;
  position: SiteChatConfig['position'];
  look: SiteChatConfig['look'];
  /** ボタンのロゴの版（ロゴを使うときだけ。`null` なら吹き出し。第51.8.1節）。ファイル ID は出さず、混ぜた印にする。 */
  icon: string | null;
  /** 会社の見た目と上書きから決めた色（第51.8.1節）。 */
  palette: SiteChatPalette;
  /** 動いていない（止めた・問い合わせの記録を切った）。 */
  closed: boolean;
  /** 止めているときに出す案内（すべての案内する URL）。 */
  links: SiteChatShownLink[];
  /** 置いてよいサイトのドメイン（枠の中で開けるところ）。 */
  domains: string[];
}

/** 会話を始めた結果。 */
export type SiteChatOpenResult =
  | { kind: 'not_found' }
  | { kind: 'closed'; view: SiteChatPublicView }
  | { kind: 'terms'; view: SiteChatPublicView }
  | { kind: 'busy'; view: SiteChatPublicView }
  | { kind: 'ok'; conversationId: string; view: SiteChatPublicView };

/** 1 回の質問の結果。 */
export type SiteChatAskResult =
  | { kind: 'not_found' }
  | { kind: 'closed'; text: string; links: SiteChatShownLink[] }
  | { kind: 'invalid'; reason: string }
  | { kind: 'busy'; text: string; links: SiteChatShownLink[] }
  | { kind: 'ended'; text: string; links: SiteChatShownLink[] }
  | { kind: 'answer'; turnId: string; text: string; links: SiteChatShownLink[]; answered: boolean; remaining: number };

/** 管理の画面に出すもの。 */
/** 履歴の一覧（第51.7.2節）。`next` は続きを読むときに `before` に渡す（無ければ null）。 */
export interface SiteChatHistoryPage {
  items: SiteChatConversationSummary[];
  next: string | null;
}

/** 会話 1 つの中身（伏せた形。使った QA は質問の文で返す）。 */
export interface SiteChatConversationDetail {
  conversation: SiteChatConversation;
  turns: (SiteChatTurn & { qaQuestions: string[] })[];
}

/** 期間の質問（秘書が「今週のチャットで多かった質問は？」に答えるため。第51.7.2節）。 */
export interface SiteChatQuestions {
  since: string;
  until: string;
  /** 質問の数（試しを除く）。 */
  total: number;
  /** 質問のあった会話の数。 */
  conversations: number;
  answered: number;
  /** 「解決した」「解決しない」の数。 */
  resolved: number;
  unresolved: number;
  /** 質問（伏せた形。古い順。{@link SITE_CHAT_QUESTIONS_MAX} 件まで）。 */
  questions: { question: string; answered: boolean; resolved: boolean | null; at: string }[];
  /** 数が多く、質問を一部しか返していないか。 */
  truncated: boolean;
}

/** 期間の質問を返す数の上限。 */
export const SITE_CHAT_QUESTIONS_MAX = 300;

export interface SiteChatOverview {
  state: SiteChatState;
  /** 始めるのに足りないもの（無ければ空）。 */
  missing: string[];
  /** 今週と先週の数（試しを除く）。 */
  week: SiteChatWeekStats;
  /** 会社情報（第6.6.1節）の基本の情報。チャットに使うものを選ぶ。 */
  facts: SiteChatCompanyFacts;
}

/** よくある QA の取り込みの結果。 */
export interface SiteChatQaImport {
  added: number;
  updated: number;
  /** 取り込まなかった行（行の番号は表の 1 行目を 1 とする）。 */
  skipped: { row: number; reason: string }[];
  /** 当てた見出し（見つからなければ空文字）。 */
  headers: { question: string; answer: string };
}

/** 始める前に見せる見本の答え 1 つ。 */
export interface SiteChatSample {
  question: string;
  text: string;
  links: SiteChatShownLink[];
  answered: boolean;
}

/** 取り込める行の数の上限（QA の上限と同じ）。 */
const IMPORT_ROWS_MAX = SITE_CHAT_QA_MAX;

const weekStartJst = (now: Date): string => {
  const jst = new Date(now.getTime() + 9 * 3_600_000);
  const back = (jst.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - back) - 9 * 3_600_000).toISOString();
};

const dayStartJst = (now: Date): string => {
  const jst = new Date(now.getTime() + 9 * 3_600_000);
  return new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()) - 9 * 3_600_000).toISOString();
};

const passes = (gate: SiteChatGate, secret: string): boolean => (typeof gate === 'function' ? gate(secret) : gate);

const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const COLOR = /^#[0-9a-f]{6}$/;

/**
 * 発信元ごとの回数の制限（メモリの中だけ。第51.9節）。
 *
 * @remarks 発信元は会社ごとの秘密で混ぜた印にして持ち、1 時間で忘れる。そのままは残さない
 */
export class SiteChatRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly perHour = SITE_CHAT_PER_HOUR) {}

  /** 1 回数える。上限を超えていれば偽。 */
  allow(address: string, secret: string, now: Date = new Date()): boolean {
    const id = createHash('sha256').update(`${secret}\u0000${address}`).digest('base64url');
    const since = now.getTime() - 3_600_000;
    const list = (this.hits.get(id) ?? []).filter((t) => t > since);
    if (this.hits.size > 50_000) for (const [k, v] of this.hits) if (!v.some((t) => t > since)) this.hits.delete(k);
    if (list.length >= this.perHour) { this.hits.set(id, list); return false; }
    list.push(now.getTime());
    this.hits.set(id, list);
    return true;
  }
}

/** 中身ごと捨てる HTML の要素（規約の文。第51.4節）。 */
const TERMS_DROP_BLOCKS = ['script', 'style', 'iframe', 'object', 'embed'] as const;

/**
 * スクリプトなどの要素を、中身ごと前から順に取り除く。閉じていなければ、そこから後を捨てる。
 *
 * @remarks 正規表現の後戻りで遅くならないよう、1 度読んだ所へは戻らない
 */
function dropTermsBlocks(html: string): string {
  let out = '';
  let i = 0;
  while (i < html.length) {
    const open = html.indexOf('<', i);
    if (open < 0) { out += html.slice(i); break; }
    const name = TERMS_DROP_BLOCKS.find((b) => html.slice(open + 1, open + 1 + b.length).toLowerCase() === b && !/[A-Za-z0-9]/.test(html.charAt(open + 1 + b.length)));
    if (!name) { out += html.slice(i, open + 1); i = open + 1; continue; }
    out += html.slice(i, open);
    const closing = new RegExp(`</${name}`, 'gi');
    closing.lastIndex = open;
    const close = closing.exec(html);
    if (!close) break;
    const end = html.indexOf('>', close.index);
    i = end < 0 ? html.length : end + 1;
  }
  return out;
}

/**
 * タグを前から 1 字ずつ読んで取り除く。閉じていない `<` と、対になっていない `>` は、その 1 字だけを消す。
 *
 * @remarks 正規表現で取り除くと、取り除いたあとにタグが組み上がることがあるため、山かっこを 1 つも残さない形で読む
 */
function stripTags(html: string): string {
  let out = '';
  let gt = html.indexOf('>');
  let i = 0;
  while (i < html.length) {
    const ch = html.charAt(i);
    if (ch === '>') { i += 1; continue; }
    if (ch !== '<') { out += ch; i += 1; continue; }
    if (gt !== -1 && gt < i) gt = html.indexOf('>', i);
    const lt = html.indexOf('<', i + 1);
    if (gt !== -1 && (lt === -1 || gt < lt)) { i = gt + 1; continue; }
    i += 1;
  }
  return out;
}

/** 規約の文から HTML を除き、見出し・段落・太字・箇条書き・リンクの形だけを残す（第51.4節）。 */
export function cleanTerms(input: string): string {
  const shaped = dropTermsBlocks(input.slice(0, 40_000))
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, n: string, t: string) => `\n${'#'.repeat(Math.max(2, Number(n)))} ${t}\n`)
    .replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, '**$2**')
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1')
    .replace(/<a [^>]*href="(https:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n');
  return stripTags(shaped)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 20_000);
}

/** 案内する URL を確かめて整える。 */
export function cleanLinks(input: readonly Partial<SiteChatLink>[]): { ok: true; links: SiteChatLink[] } | SiteChatFailure {
  if (input.length > SITE_CHAT_LINKS_MAX) return { ok: false, reason: `案内する URL は ${SITE_CHAT_LINKS_MAX} までです` };
  const out: SiteChatLink[] = [];
  for (const raw of input) {
    const label = String(raw.label ?? '').trim().slice(0, 40);
    let url = String(raw.url ?? '').trim();
    if (!label) return { ok: false, reason: '案内する URL に名前がありません' };
    const tel = /^(?:tel:)?([+0-9][0-9\s-]{5,20})$/.exec(url);
    if (tel) url = `tel:${tel[1]!.replace(/[\s-]/g, '')}`;
    else if (!/^https:\/\/[^\s<>"]+$/.test(url) || url.length > 2000) return { ok: false, reason: `「${label}」の URL は https:// から始めてください（電話は番号を書きます）` };
    let id = String(raw.id ?? '').trim();
    if (!/^[a-z0-9-]{1,20}$/.test(id) || out.some((l) => l.id === id)) id = `l${out.length + 1}`;
    while (out.some((l) => l.id === id)) id = `${id}x`;
    out.push({ id, label, url, when: String(raw.when ?? '').trim().slice(0, 200), fallback: raw.fallback === true });
  }
  return { ok: true, links: out };
}

/** 置いてよいサイトのドメインを整える（`https://` や道を除き、小文字にする）。 */
export function cleanDomains(input: readonly string[]): { ok: true; domains: string[] } | SiteChatFailure {
  const out: string[] = [];
  for (const raw of input) {
    const host = String(raw).trim().toLowerCase().replace(/^https?:\/\//, '').split(/[/?#]/, 1)[0]!.replace(/:\d+$/, '');
    if (!host) continue;
    if (!HOST.test(host)) return { ok: false, reason: `「${raw}」はドメインの形ではありません（例: www.example.jp）` };
    if (!out.includes(host)) out.push(host);
  }
  if (out.length > SITE_CHAT_DOMAINS_MAX) return { ok: false, reason: `置いてよいサイトは ${SITE_CHAT_DOMAINS_MAX} つまでです` };
  return { ok: true, domains: out };
}

/** サイトのチャット。 */
export class SiteChatService {
  constructor(private readonly deps: SiteChatServiceDeps) {}

  /** 状態（無ければ初めて開いたときの形）。秘密は返さない。 */
  async state(tenantId: string): Promise<SiteChatState> {
    const { ipSecret: _s, ...rest } = await this.keyed(tenantId);
    return rest;
  }

  private async keyed(tenantId: string): Promise<SiteChatKeyed> {
    return await this.deps.store.get(tenantId) ?? {
      tenantId, status: 'draft', version: 0, config: structuredClone(DEFAULT_SITE_CHAT_CONFIG), publicKey: null, ipSecret: randomBytes(32).toString('base64url'),
      startedBy: null, startedAt: null, updatedAt: new Date(0).toISOString(),
    };
  }

  /** 問い合わせの記録を使っているか（使っていなければチャットも出さない。第51.10節）。 */
  private async inquiriesOn(tenantId: string): Promise<boolean> {
    return (await this.deps.repo.getTenantSettings(tenantId)).inquiries?.enabled === true;
  }

  /**
   * 設定を直す（管理者だけ）。直すたびに版を残す。
   *
   * @param ai AI が書いた欄（人が確かめるまで使わない）。人が直した欄は、確かめたものとして扱う
   * @remarks 規約の文が変わったときだけ規約の版を上げる（お客様の同意を取り直す）
   */
  async saveConfig(tenantId: string, actor: SiteChatActor, patch: Partial<SiteChatConfig>, ai: readonly SiteChatAiField[] = [], now: Date = new Date()): Promise<{ ok: true; state: SiteChatState } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: 'サイトのチャットの設定を直せるのは管理者だけです' };
    const cur = await this.keyed(tenantId);
    const next: SiteChatConfig = structuredClone(cur.config);
    if (patch.company) next.company = { ...next.company, ...patch.company };
    if (patch.guide !== undefined) next.guide = String(patch.guide).slice(0, 20_000);
    if (patch.avoid !== undefined) next.avoid = String(patch.avoid).slice(0, 2_000);
    if (patch.links) {
      const r = cleanLinks(patch.links);
      if (!r.ok) return r;
      next.links = r.links;
    }
    if (patch.terms !== undefined) {
      const terms = cleanTerms(String(patch.terms));
      if (terms !== next.terms) { next.terms = terms; next.termsVersion = cur.config.termsVersion + 1; }
    }
    if (patch.title !== undefined) next.title = String(patch.title).trim().slice(0, 40);
    if (patch.greeting !== undefined) next.greeting = String(patch.greeting).trim().slice(0, 300);
    if (patch.position) next.position = patch.position === 'left' ? 'left' : 'right';
    if (patch.icon) next.icon = patch.icon === 'chat' ? 'chat' : 'logo';
    if (patch.look) {
      const primary = patch.look.primary === undefined ? next.look.primary : patch.look.primary;
      if (primary !== null && !COLOR.test(String(primary).toLowerCase())) return { ok: false, reason: '色は #rrggbb の形で書きます' };
      const radius = patch.look.radius === undefined ? next.look.radius : patch.look.radius;
      next.look = { primary: primary === null ? null : String(primary).toLowerCase(), radius: radius === null ? null : Math.max(0, Math.min(24, Math.round(Number(radius) || 0))) };
    }
    if (patch.domains) {
      const r = cleanDomains(patch.domains);
      if (!r.ok) return r;
      next.domains = r.domains;
    }
    if (patch.dailyLimit !== undefined) {
      const n = Math.round(Number(patch.dailyLimit));
      if (!Number.isFinite(n) || n < 0 || n > SITE_CHAT_DAILY_MAX) return { ok: false, reason: `1 日の上限は 0〜${SITE_CHAT_DAILY_MAX} 回で決めます` };
      next.dailyLimit = n;
    }
    const touched: SiteChatAiField[] = (['guide', 'title', 'greeting'] as const).filter((f) => patch[f] !== undefined);
    next.unchecked = [...new Set([...next.unchecked.filter((f) => !touched.includes(f)), ...ai.filter((f) => touched.includes(f))])];
    if (cur.status !== 'draft' && next.links.length > 0 && !next.links.some((l) => l.fallback)) {
      return { ok: false, reason: '「答えられないときの案内」を 1 つ以上決めてください' };
    }
    return { ok: true, state: await this.commit(tenantId, actor.userId, cur, next, 'site_chat.save', { fields: Object.keys(patch), ai }, now) };
  }

  /** 新しい版として保存する。 */
  private async commit(tenantId: string, userId: string, cur: SiteChatKeyed, config: SiteChatConfig, action: string, detail: Record<string, unknown>, now: Date): Promise<SiteChatState> {
    const at = now.toISOString();
    const saved: SiteChatKeyed = { ...cur, config, version: cur.version + 1, updatedAt: at };
    await this.deps.store.save(saved);
    await this.deps.store.addVersion(tenantId, { version: saved.version, config, savedBy: userId, savedAt: at });
    await this.audit(tenantId, userId, action, { ...detail, version: saved.version });
    const { ipSecret: _s, ...rest } = saved;
    return rest;
  }

  /** AI が書いた欄を、管理者が確かめた（第51.3.4節）。 */
  async checkAiText(tenantId: string, actor: SiteChatActor, field: SiteChatAiField, now: Date = new Date()): Promise<{ ok: true; state: SiteChatState } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: 'AI の文を確かめられるのは管理者だけです' };
    const cur = await this.keyed(tenantId);
    if (!cur.config.unchecked.includes(field)) return { ok: false, reason: 'その欄に、確かめる AI の文はありません' };
    const config = { ...structuredClone(cur.config), unchecked: cur.config.unchecked.filter((f) => f !== field) };
    return { ok: true, state: await this.commit(tenantId, actor.userId, cur, config, 'site_chat.check', { field }, now) };
  }

  /** 前の版（新しい順。30 まで）。 */
  async versions(tenantId: string): Promise<SiteChatVersion[]> {
    return this.deps.store.versions(tenantId, 30);
  }

  /** 前の版に戻す（戻したことも新しい版になる）。管理者だけ。 */
  async rollback(tenantId: string, actor: SiteChatActor, version: number, now: Date = new Date()): Promise<{ ok: true; state: SiteChatState } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: '版を戻せるのは管理者だけです' };
    const v = await this.deps.store.version(tenantId, version);
    if (!v) return { ok: false, reason: `第 ${version} 版が見つかりません` };
    const cur = await this.keyed(tenantId);
    const config = structuredClone(v.config);
    // 規約は文が違えば新しい版にする（戻した規約にも同意を取り直す）
    config.termsVersion = config.terms === cur.config.terms ? cur.config.termsVersion : cur.config.termsVersion + 1;
    return { ok: true, state: await this.commit(tenantId, actor.userId, cur, config, 'site_chat.rollback', { from: version }, now) };
  }

  /** よくある QA（足した順）。 */
  /**
   * AI の受付の受付係（第56.29節）に渡す、社外向けに承認した案内（会社の案内・答えない話題・案内の名前・よくある QA）。
   * チャットを動かしている会社だけ。確かめていない AI の文は入れない（第51.3.4節）。
   *
   * @remarks 危険度: read
   * @returns 受付係への文（6,000 字まで）。無ければ空
   */
  async approvedForReception(tenantId: string): Promise<string> {
    const s = await this.deps.store.get(tenantId);
    if (!s || s.status !== 'live') return '';
    const c = s.config;
    const lines: string[] = [];
    const guide = c.unchecked.includes('guide') ? '' : c.guide.trim();
    if (guide) lines.push(`会社の案内:\n${guide}`);
    if (c.avoid.trim()) lines.push(`答えない話題: ${c.avoid.trim()}`);
    if (c.links.length) lines.push(`案内できるページ（名前だけ。URL は読み上げない）: ${c.links.map((l) => l.label).join('、')}`);
    const qa = usableQa(await this.deps.store.listQa(tenantId));
    if (qa.length) lines.push(`よくある質問:\n${qa.map((q) => `Q: ${q.question}\nA: ${q.answer}`).join('\n')}`);
    const text = lines.join('\n\n');
    return [...text].length > 6000 ? `${[...text].slice(0, 6000).join('')}…` : text;
  }

  async listQa(tenantId: string): Promise<SiteChatQa[]> {
    return this.deps.store.listQa(tenantId);
  }

  /**
   * よくある QA を足す（管理者だけ）。人が書いたものは登録を承認とし、AI の案は確かめるまで使わない（第51.3.4節）。
   */
  async addQa(tenantId: string, actor: SiteChatActor, input: { question: string; answer: string; origin?: SiteChatQa['origin'] }, now: Date = new Date()): Promise<{ ok: true; qa: SiteChatQa } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: 'よくある QA を足せるのは管理者だけです' };
    const question = String(input.question ?? '').trim().slice(0, 500);
    const answer = String(input.answer ?? '').trim().slice(0, 2_000);
    if (!question || !answer) return { ok: false, reason: '質問と答えの両方を書いてください' };
    const all = await this.deps.store.listQa(tenantId);
    if (all.length >= SITE_CHAT_QA_MAX) return { ok: false, reason: `よくある QA は ${SITE_CHAT_QA_MAX} 組までです` };
    const at = now.toISOString();
    const origin = input.origin === 'ai' ? 'ai' : 'human';
    const qa: SiteChatQa = { id: randomUUID(), question, answer, origin, checked: origin === 'human', createdAt: at, updatedAt: at };
    await this.deps.store.saveQa(tenantId, qa);
    await this.audit(tenantId, actor.userId, 'site_chat.qa_add', { qaId: qa.id, origin });
    return { ok: true, qa };
  }

  /** よくある QA を直す（管理者だけ）。人が直したものは確かめたものとして扱う。 */
  async updateQa(tenantId: string, actor: SiteChatActor, id: string, input: { question?: string; answer?: string }, now: Date = new Date()): Promise<{ ok: true; qa: SiteChatQa } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: 'よくある QA を直せるのは管理者だけです' };
    const cur = (await this.deps.store.listQa(tenantId)).find((q) => q.id === id);
    if (!cur) return { ok: false, reason: 'その QA は見つかりません' };
    const question = input.question === undefined ? cur.question : String(input.question).trim().slice(0, 500);
    const answer = input.answer === undefined ? cur.answer : String(input.answer).trim().slice(0, 2_000);
    if (!question || !answer) return { ok: false, reason: '質問と答えの両方を書いてください' };
    if (siteChatAnswerHasBlank(answer)) return { ok: false, reason: `答えの「${SITE_CHAT_ANSWER_BLANK}」を書き直してください` };
    const qa: SiteChatQa = { ...cur, question, answer, checked: true, updatedAt: now.toISOString() };
    await this.deps.store.saveQa(tenantId, qa);
    await this.audit(tenantId, actor.userId, 'site_chat.qa_update', { qaId: id });
    return { ok: true, qa };
  }

  /** AI の QA の案を確かめた（答えに使い始める）。 */
  async checkQa(tenantId: string, actor: SiteChatActor, id: string, now: Date = new Date()): Promise<{ ok: true; qa: SiteChatQa } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: 'AI の案を確かめられるのは管理者だけです' };
    const cur = (await this.deps.store.listQa(tenantId)).find((q) => q.id === id);
    if (!cur) return { ok: false, reason: 'その QA は見つかりません' };
    // 書いていなかったところが残る案は、確かめられない（空けたまま答えに出さない。第51.13.1節）
    if (siteChatAnswerHasBlank(cur.answer)) return { ok: false, reason: `答えの「${SITE_CHAT_ANSWER_BLANK}」を書き直してから確かめてください` };
    const qa: SiteChatQa = { ...cur, checked: true, updatedAt: now.toISOString() };
    await this.deps.store.saveQa(tenantId, qa);
    await this.audit(tenantId, actor.userId, 'site_chat.qa_check', { qaId: id });
    return { ok: true, qa };
  }

  /**
   * よくある QA を削除する（管理者だけ）。
   *
   * @remarks 確かめていない AI の案を消したら、その話題を覚えて 90 日は案にしない（第51.13.1節）
   */
  async removeQa(tenantId: string, actor: SiteChatActor, id: string, now: Date = new Date()): Promise<{ ok: true } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: 'よくある QA を削除できるのは管理者だけです' };
    const cur = (await this.deps.store.listQa(tenantId)).find((q) => q.id === id);
    if (!cur || !await this.deps.store.removeQa(tenantId, id)) return { ok: false, reason: 'その QA は見つかりません' };
    if (cur.origin === 'ai' && !cur.checked) await this.deps.store.dismiss(tenantId, cur.question, now.toISOString());
    await this.audit(tenantId, actor.userId, 'site_chat.qa_remove', { qaId: id });
    return { ok: true };
  }

  /** 始めるのに足りないもの（無ければ空）。 */
  async missing(tenantId: string): Promise<string[]> {
    const s = await this.keyed(tenantId);
    const out: string[] = [];
    if (!await this.inquiriesOn(tenantId)) out.push('問い合わせの記録を使う');
    if (!s.config.links.some((l) => l.fallback)) out.push('「答えられないときの案内」を 1 つ以上決める');
    if (!s.config.terms.trim()) out.push('利用規約を書く');
    if (s.config.domains.length === 0) out.push('置いてよいサイトのドメインを登録する');
    const qa = await this.deps.store.listQa(tenantId);
    const guide = s.config.unchecked.includes('guide') ? '' : s.config.guide.trim();
    if (!guide && !qa.some((q) => q.origin === 'human' || q.checked)) out.push('案内の文か、よくある QA を用意する');
    return out;
  }

  /**
   * 初めて動かす・止めたものを再開する（管理者だけ。管理者が見て押すことが承認。第51.3.4節）。
   *
   * @remarks 鍵は初めて動かすときに作り、再開では変えない
   */
  async start(tenantId: string, actor: SiteChatActor, now: Date = new Date()): Promise<{ ok: true; state: SiteChatState; resumed: boolean } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: 'サイトのチャットを始められるのは管理者だけです' };
    const lacks = await this.missing(tenantId);
    if (lacks.length > 0) return { ok: false, reason: `始める前に、次を済ませてください: ${lacks.join('・')}` };
    const cur = await this.keyed(tenantId);
    if (cur.status === 'live') return { ok: false, reason: 'サイトのチャットはもう動いています' };
    const at = now.toISOString();
    const resumed = cur.status === 'stopped';
    const saved: SiteChatKeyed = {
      ...cur, status: 'live', publicKey: cur.publicKey ?? randomBytes(24).toString('base64url'),
      startedBy: cur.startedBy ?? actor.userId, startedAt: cur.startedAt ?? at, updatedAt: at,
    };
    if (cur.version === 0) {
      saved.version = 1;
      await this.deps.store.addVersion(tenantId, { version: 1, config: saved.config, savedBy: actor.userId, savedAt: at });
    }
    await this.deps.store.save(saved);
    await this.audit(tenantId, actor.userId, resumed ? 'site_chat.resume' : 'site_chat.start', { version: saved.version });
    const { ipSecret: _s, ...rest } = saved;
    return { ok: true, state: rest, resumed };
  }

  /** 止める（サイトのボタンは「ただいまご利用いただけません」と案内する URL だけを出す）。管理者だけ。 */
  async stop(tenantId: string, actor: SiteChatActor, now: Date = new Date()): Promise<{ ok: true; state: SiteChatState } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: 'サイトのチャットを止められるのは管理者だけです' };
    const cur = await this.keyed(tenantId);
    if (cur.status !== 'live') return { ok: false, reason: 'サイトのチャットは動いていません' };
    const saved: SiteChatKeyed = { ...cur, status: 'stopped', updatedAt: now.toISOString() };
    await this.deps.store.save(saved);
    await this.audit(tenantId, actor.userId, 'site_chat.stop', {});
    const { ipSecret: _s, ...rest } = saved;
    return { ok: true, state: rest };
  }

  /** 鍵を作り直す（前の鍵の 1 行は動かなくなる）。管理者だけ。 */
  async renewKey(tenantId: string, actor: SiteChatActor, now: Date = new Date()): Promise<{ ok: true; state: SiteChatState } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: '鍵を作り直せるのは管理者だけです' };
    const cur = await this.keyed(tenantId);
    if (!cur.publicKey) return { ok: false, reason: 'まだ始めていないので、鍵はありません' };
    const saved: SiteChatKeyed = { ...cur, publicKey: randomBytes(24).toString('base64url'), ipSecret: randomBytes(32).toString('base64url'), updatedAt: now.toISOString() };
    await this.deps.store.save(saved);
    await this.audit(tenantId, actor.userId, 'site_chat.renew_key', {});
    const { ipSecret: _s, ...rest } = saved;
    return { ok: true, state: rest };
  }

  /** 会社の基本の情報（会社情報から）。 */
  private async companyFacts(tenantId: string): Promise<SiteChatCompanyFacts> {
    const [tenant, settings] = await Promise.all([this.deps.repo.findTenantById(tenantId), this.deps.repo.getTenantSettings(tenantId)]);
    const c = settings.company;
    return {
      name: c?.shortName || c?.legalName || tenant?.name || '', address: c?.address ?? '', phone: c?.phone ?? '', website: c?.website ?? '',
      businessDays: c?.businessDays ?? [], holidaysClosed: c?.holidaysClosed ?? false,
    };
  }

  /** お客様の画面に出すもの。 */
  private async publicView(s: SiteChatKeyed): Promise<SiteChatPublicView> {
    const [facts, design, logo] = await Promise.all([
      this.companyFacts(s.tenantId),
      this.deps.design ? this.deps.design(s.tenantId).catch(() => null) : Promise.resolve(null),
      siteChatIcon(s.config) === 'logo' ? this.logoVersion(s.tenantId) : Promise.resolve(null),
    ]);
    const c = s.config;
    return {
      icon: logo,
      company: facts.name, title: c.unchecked.includes('title') ? '' : c.title, greeting: c.unchecked.includes('greeting') ? '' : c.greeting,
      terms: c.terms, termsVersion: c.termsVersion, position: c.position, look: c.look, palette: siteChatPalette(design, c.look),
      closed: s.status !== 'live' || !await this.inquiriesOn(s.tenantId),
      links: c.links.map((l) => ({ label: l.label, url: l.url })), domains: c.domains,
    };
  }

  /**
   * 会社のロゴの版（ファイル ID を混ぜた印。管理の画面の見本と、公開の口の URL に使う）。ロゴが無ければ `null`。
   *
   * @param tenantId 会社
   */
  async logoVersion(tenantId: string): Promise<string | null> {
    const logo = this.deps.logo ? await this.deps.logo(tenantId).catch(() => null) : null;
    return logo ? createHash('sha256').update(`site-chat-logo\u0000${logo.fileId}`).digest('base64url').slice(0, 16) : null;
  }

  /**
   * ボタンのロゴ（公開の口 `GET …/icon`。第51.8.1節）。
   *
   * @remarks 鍵が違う・始めていない・会社を止めた・アイコンを吹き出しにした・ロゴが無いものは、区別せずに `null`
   * @param publicKey 公開の鍵
   */
  async publicIcon(publicKey: string): Promise<{ type: SiteChatLogo['type']; bytes: Uint8Array } | null> {
    const r = await this.resolveKey(publicKey);
    if (!r?.view.icon || !this.deps.logo) return null;
    const logo = await this.deps.logo(r.s.tenantId).catch(() => null);
    const bytes = logo ? await logo.read().catch(() => null) : null;
    return logo && bytes ? { type: logo.type, bytes } : null;
  }

  /** 鍵から会社のチャットを引く。鍵が違う・始めていない・会社を止めたものは `null`。 */
  private async resolveKey(publicKey: string): Promise<{ s: SiteChatKeyed; view: SiteChatPublicView } | null> {
    if (!SITE_CHAT_PUBLIC_KEY.test(publicKey)) return null;
    const s = await this.deps.store.byPublicKey(publicKey);
    if (!s || s.status === 'draft') return null;
    const tenant = await this.deps.repo.findTenantById(s.tenantId).catch(() => null);
    if (!tenant || tenant.status === 'suspended' || tenant.status === 'locked' || tenant.status === 'cancelled') return null;
    return { s, view: await this.publicView(s) };
  }

  /**
   * お客様の画面に出すもの（公開の口。ボタンとポップアップの中身）。
   *
   * @returns 鍵が違う・会社を止めたものは `null`（区別を返さない）
   */
  async view(publicKey: string): Promise<SiteChatPublicView | null> {
    return (await this.resolveKey(publicKey))?.view ?? null;
  }

  /**
   * 規約に同意して会話を始める（公開の口）。
   *
   * @param termsVersion お客様が同意した規約の版（いまの版と違えば、規約を出し直す）
   * @param pagePath 開いたページの URL のパス（問い合わせの文字列は捨てる）
   * @param allowed 発信元ごとの会話を始める回数の制限を通ったか（超えたら「混み合っています」の扱い）
   */
  async open(publicKey: string, input: { termsVersion: number; pagePath?: string; allowed?: SiteChatGate }, now: Date = new Date()): Promise<SiteChatOpenResult> {
    const r = await this.resolveKey(publicKey);
    if (!r) return { kind: 'not_found' };
    if (r.view.closed) return { kind: 'closed', view: r.view };
    if (input.termsVersion !== r.s.config.termsVersion) return { kind: 'terms', view: r.view };
    if (!passes(input.allowed ?? true, r.s.ipSecret)) return { kind: 'busy', view: r.view };
    const conversationId = await this.openConversation(r.s.tenantId, r.s.config.termsVersion, input.pagePath ?? '', false, now);
    return { kind: 'ok', conversationId, view: r.view };
  }

  private async openConversation(tenantId: string, termsVersion: number, pagePath: string, trial: boolean, now: Date): Promise<string> {
    const at = now.toISOString();
    const path = String(pagePath).slice(0, 2_000).split(/[?#]/, 1)[0]!.slice(0, 300);
    const c: SiteChatConversation = {
      id: randomBytes(24).toString('base64url'), tenantId, pagePath: path.startsWith('/') ? path : '', termsVersion, consentedAt: at, trial, startedAt: at, lastAt: at, inquiryId: null,
    };
    await this.deps.store.openConversation(c);
    return c.id;
  }

  /**
   * お客様の質問に答える（公開の口。第51.5節）。
   *
   * @param allowed 発信元ごとの回数の制限を通ったか（{@link SiteChatGate}）
   */
  async ask(publicKey: string, conversationId: string, question: string, allowed: SiteChatGate, now: Date = new Date()): Promise<SiteChatAskResult> {
    const r = await this.resolveKey(publicKey);
    if (!r) return { kind: 'not_found' };
    const fallback = fallbackLinks(r.s.config.links);
    if (r.view.closed) return { kind: 'closed', text: SITE_CHAT_CLOSED, links: r.view.links };
    if (!SITE_CHAT_CONVERSATION_ID.test(conversationId)) return { kind: 'invalid', reason: '会話を始め直してください' };
    const c = await this.deps.store.conversation(r.s.tenantId, conversationId);
    if (!c || c.trial) return { kind: 'invalid', reason: '会話を始め直してください' };
    if (c.termsVersion !== r.s.config.termsVersion) return { kind: 'invalid', reason: '利用規約が変わりました。会話を始め直してください' };
    if (!passes(allowed, r.s.ipSecret)) return { kind: 'busy', text: SITE_CHAT_BUSY, links: fallback };
    const used = await this.deps.store.countTurnsSince(r.s.tenantId, dayStartJst(now));
    if (used >= r.s.config.dailyLimit) return { kind: 'busy', text: SITE_CHAT_BUSY, links: fallback };
    if (used + 1 === Math.ceil(r.s.config.dailyLimit * NEAR_LIMIT)) await this.tellNearLimit(r.s, now).catch(() => undefined);
    return this.reply(r.s, c, question, now);
  }

  /**
   * 管理者が試しに質問する（始める前も使える。履歴には「試し」の印を付け、数に入れない。第51.10節）。
   *
   * @param conversationId 続ける試しの会話（無ければ新しく始める）
   */
  async trial(tenantId: string, actor: SiteChatActor, conversationId: string | null, question: string, now: Date = new Date()): Promise<SiteChatAskResult & { conversationId?: string }> {
    if (!actor.admin) return { kind: 'invalid', reason: '試せるのは管理者だけです' };
    const s = await this.keyed(tenantId);
    let c = conversationId && SITE_CHAT_CONVERSATION_ID.test(conversationId) ? await this.deps.store.conversation(tenantId, conversationId) : null;
    if (!c || !c.trial) {
      const id = await this.openConversation(tenantId, s.config.termsVersion, '', true, now);
      c = await this.deps.store.conversation(tenantId, id);
      if (!c) return { kind: 'invalid', reason: '試しの会話を始められませんでした' };
    }
    const res = await withAiUsage({ userId: actor.userId, purpose: PURPOSE }, () => this.reply(s, c!, question, now, true));
    return { ...res, conversationId: c.id };
  }

  /** 伏せ、答え、伏せた形で残す（第51.5節 ②〜⑤）。 */
  private async reply(s: SiteChatKeyed, c: SiteChatConversation, raw: string, now: Date, trial = false): Promise<SiteChatAskResult> {
    const fallback = fallbackLinks(s.config.links);
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) return { kind: 'invalid', reason: '質問を書いてください' };
    if (trimmed.length > SITE_CHAT_QUESTION_MAX) return { kind: 'invalid', reason: `質問は ${SITE_CHAT_QUESTION_MAX} 字までです` };
    const past = await this.deps.store.turns(s.tenantId, c.id);
    if (past.length >= SITE_CHAT_TURNS_MAX) return { kind: 'ended', text: SITE_CHAT_TOO_LONG_TALK, links: fallback };
    const first = maskPersonal(trimmed);
    const [company, qa, llm] = await Promise.all([this.companyFacts(s.tenantId), this.deps.store.listQa(s.tenantId), Promise.resolve(this.deps.llm(s.tenantId)).catch(() => null)]);
    const run = () => answerSiteChat(llm, { config: s.config, company, qa }, past.map((t) => ({ question: t.question, answer: t.answer })), first.text);
    const got = await (trial ? run() : withAiUsage({ purpose: PURPOSE }, run)).catch((err: unknown) => {
      this.deps.logger?.warn('サイトのチャットの推論に失敗しました', { tenantId: s.tenantId, error: err instanceof Error ? err.message : String(err) });
      return null;
    });
    const masked = first.masked || !!got?.masked;
    const body = got ? got.text : SITE_CHAT_UNAVAILABLE;
    const text = masked ? `${SITE_CHAT_PERSONAL_NOTE}\n${body}` : body;
    const links = got ? got.links : fallback;
    const turnId = randomUUID();
    await this.deps.store.addTurn({
      id: turnId, tenantId: s.tenantId, conversationId: c.id, seq: past.length + 1, question: got?.question ?? first.text, answer: body, qaIds: got?.qaIds ?? [],
      links, answered: got?.answered ?? false, resolved: null, masked, trial: trial || c.trial, createdAt: now.toISOString(),
    });
    return { kind: 'answer', turnId, text, links, answered: got?.answered ?? false, remaining: SITE_CHAT_TURNS_MAX - past.length - 1 };
  }

  /** 「解決した」「解決しない」を残す（公開の口）。 */
  async feedback(publicKey: string, conversationId: string, turnId: string, resolved: boolean): Promise<boolean> {
    const r = await this.resolveKey(publicKey);
    if (!r || !SITE_CHAT_CONVERSATION_ID.test(conversationId)) return false;
    return this.deps.store.setResolved(r.s.tenantId, conversationId, String(turnId).slice(0, 64), resolved === true);
  }

  /** 管理の画面に出すもの（状態・足りないもの・今週と先週の数・会社の基本の情報）。 */
  async overview(tenantId: string, now: Date = new Date()): Promise<SiteChatOverview> {
    const [state, missing, week, facts] = await Promise.all([this.state(tenantId), this.missing(tenantId), this.weekStats(tenantId, now), this.companyFacts(tenantId)]);
    return { state, missing, week, facts };
  }

  /**
   * 今週と先週の数（第51.13.1節「週の数」）。数はプログラムで数え、推論に数えさせない。
   *
   * @remarks 今週は月曜の 0 時（日本時間）から `now` まで。先週は、その前の 7 日
   */
  async weekStats(tenantId: string, now: Date = new Date()): Promise<SiteChatWeekStats> {
    const start = weekStartJst(now);
    const prev = new Date(Date.parse(start) - 7 * 86_400_000).toISOString();
    const [thisWeek, lastWeek] = await Promise.all([
      this.deps.store.stats(tenantId, start, new Date(now.getTime() + 1).toISOString()), this.deps.store.stats(tenantId, prev, start),
    ]);
    return { thisWeek, lastWeek };
  }

  /**
   * 会話を問い合わせとして残す（第51.13.1節。Q-501・Q-502）。押した人が頼んだときだけ動く（自動では入れない。Q-421）。
   *
   * @remarks 見られるかどうか（問い合わせの記録の利用範囲）は呼ぶ側が確かめる。同じ会話は 1 件の問い合わせにしかしない
   * （2 度目は前に作った問い合わせを返す）。試しの会話は残さない
   * @returns 問い合わせの ID と、新しく作ったか
   */
  async saveAsInquiry(tenantId: string, userId: string, conversationId: string): Promise<{ ok: true; inquiryId: string; created: boolean } | SiteChatFailure> {
    if (!this.deps.toInquiry) return { ok: false, reason: '問い合わせの記録を使えません' };
    if (!SITE_CHAT_CONVERSATION_ID.test(conversationId)) return { ok: false, reason: '会話が見つかりません' };
    const c = await this.deps.store.conversation(tenantId, conversationId);
    if (!c) return { ok: false, reason: '会話が見つかりません' };
    if (c.inquiryId) return { ok: true, inquiryId: c.inquiryId, created: false };
    if (c.trial) return { ok: false, reason: '試しの会話は問い合わせにしません' };
    const turns = await this.deps.store.turns(tenantId, conversationId);
    if (turns.length === 0) return { ok: false, reason: 'この会話には質問がありません' };
    const r = await this.deps.toInquiry(tenantId, userId, {
      conversationId, startedAt: c.startedAt,
      turns: turns.map((t) => ({ question: t.question, answer: t.answer, answered: t.answered, at: t.createdAt })),
    });
    if ('error' in r) return { ok: false, reason: r.error };
    if (!(await this.deps.store.linkInquiry(tenantId, conversationId, r.id))) {
      // ほぼ同時に 2 度押されたときは、先に結んだほうを返す（後に作ったものは、そのまま問い合わせに残る）
      const again = await this.deps.store.conversation(tenantId, conversationId);
      if (again?.inquiryId) return { ok: true, inquiryId: again.inquiryId, created: false };
    }
    await this.audit(tenantId, userId, 'site_chat.to_inquiry', { inquiryId: r.id, turns: turns.length });
    return { ok: true, inquiryId: r.id, created: true };
  }

  /**
   * よくある QA を表（CSV・Excel を読んだもの）から取り込む（管理者だけ。第51.3.3節）。1 行目を見出しとして読む。
   *
   * @remarks 見出しは決まった言い方で読み、読めなければ推論で読む（人に対応表を作らせない）。同じ質問があれば答えを直す。
   * 人が取り込んだものは、登録を承認とみなす（第51.3.4節）
   */
  async importQa(tenantId: string, actor: SiteChatActor, rows: readonly (readonly (string | number | boolean | null)[])[], now: Date = new Date()): Promise<{ ok: true; result: SiteChatQaImport } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: 'よくある QA を取り込めるのは管理者だけです' };
    const headers = (rows[0] ?? []).map((h) => String(h ?? '').trim());
    const llm = await Promise.resolve(this.deps.llm(tenantId)).catch(() => null);
    const col = await withAiUsage({ userId: actor.userId, purpose: PURPOSE }, () => mapQaHeaders(headers, llm));
    if (col.question < 0 || col.answer < 0) return { ok: false, reason: '質問の列と答えの列が見つかりませんでした。1 行目に見出しを書いてください' };
    const at = now.toISOString();
    const all = await this.deps.store.listQa(tenantId);
    const norm = (t: string) => t.normalize('NFKC').replace(/\s/g, '');
    const result: SiteChatQaImport = { added: 0, updated: 0, skipped: [], headers: { question: headers[col.question] ?? '', answer: headers[col.answer] ?? '' } };
    const body = rows.slice(1, IMPORT_ROWS_MAX + 1);
    for (let i = 0; i < body.length; i++) {
      const row = body[i]!;
      const question = String(row[col.question] ?? '').trim().slice(0, 500);
      const answer = String(row[col.answer] ?? '').trim().slice(0, 2_000);
      if (!question && !answer) continue;
      if (!question || !answer) { result.skipped.push({ row: i + 2, reason: '質問か答えが空です' }); continue; }
      const same = all.find((q) => norm(q.question) === norm(question));
      if (same) {
        if (same.answer === answer && same.checked) continue;
        const qa: SiteChatQa = { ...same, answer, checked: true, updatedAt: at };
        await this.deps.store.saveQa(tenantId, qa);
        Object.assign(same, qa);
        result.updated++;
        continue;
      }
      if (all.length >= SITE_CHAT_QA_MAX) { result.skipped.push({ row: i + 2, reason: `よくある QA は ${SITE_CHAT_QA_MAX} 組までです` }); continue; }
      const qa: SiteChatQa = { id: randomUUID(), question, answer, origin: 'human', checked: true, createdAt: at, updatedAt: at };
      await this.deps.store.saveQa(tenantId, qa);
      all.push(qa);
      result.added++;
    }
    if (rows.length - 1 > IMPORT_ROWS_MAX) result.skipped.push({ row: IMPORT_ROWS_MAX + 2, reason: `${IMPORT_ROWS_MAX} 行を超えた分は取り込んでいません` });
    await this.audit(tenantId, actor.userId, 'site_chat.qa_import', { added: result.added, updated: result.updated, skipped: result.skipped.length });
    return { ok: true, result };
  }

  /**
   * 始める前に見せる見本の答え（管理者だけ。第51.3.4節）。よく来そうな質問を作り、試しとして答える（数に入れない）。
   *
   * @returns 推論が使えなければ失敗（推測の見本を出さない）
   */
  async samples(tenantId: string, actor: SiteChatActor, now: Date = new Date()): Promise<{ ok: true; samples: SiteChatSample[] } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: '見本を作れるのは管理者だけです' };
    const s = await this.keyed(tenantId);
    const [company, qa, llm] = await Promise.all([this.companyFacts(tenantId), this.deps.store.listQa(tenantId), Promise.resolve(this.deps.llm(tenantId)).catch(() => null)]);
    if (!canAnswer(llm)) return { ok: false, reason: 'AI が使えないため、見本を作れません（管理者ページの「接続」で Gemini をつなぎます）' };
    const questions = await withAiUsage({ userId: actor.userId, purpose: PURPOSE }, () => sampleQuestions(llm, materialText({ config: s.config, company, qa })));
    if (questions.length === 0) return { ok: false, reason: '見本の質問を作れませんでした。もう一度お試しください' };
    const out: SiteChatSample[] = [];
    for (const question of questions) {
      const r = await this.trial(tenantId, actor, null, question, now);
      if (r.kind === 'answer') out.push({ question, text: r.text, links: r.links, answered: r.answered });
    }
    return { ok: true, samples: out };
  }

  /**
   * チャットの名前と最初のあいさつを AI が下書きする（管理者だけ。第51.8.1節）。社外に出る文なので、確かめるまで使わない。
   */
  async draftTexts(tenantId: string, actor: SiteChatActor, now: Date = new Date()): Promise<{ ok: true; state: SiteChatState } | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: 'サイトのチャットの設定を直せるのは管理者だけです' };
    const s = await this.keyed(tenantId);
    const [company, qa, llm] = await Promise.all([this.companyFacts(tenantId), this.deps.store.listQa(tenantId), Promise.resolve(this.deps.llm(tenantId)).catch(() => null)]);
    if (!canAnswer(llm)) return { ok: false, reason: 'AI が使えないため、下書きを作れません（管理者ページの「接続」で Gemini をつなぎます）' };
    const d = await withAiUsage({ userId: actor.userId, purpose: PURPOSE }, () => draftTitleAndGreeting(llm, company.name, materialText({ config: s.config, company, qa })));
    if (!d) return { ok: false, reason: '下書きを作れませんでした。もう一度お試しください' };
    return this.saveConfig(tenantId, actor, d, ['title', 'greeting'], now);
  }

  /**
   * 会社のサイトの公開のページから、案内の文を下書きする（管理者だけ。頼まれたときだけ。第51.13.1節）。
   *
   * @remarks 会社情報の Web サイトのトップから、同じサイトのページを 10 ページまで読む（robots.txt を守る。サイトには何も書き込まない）。
   * 案内の文が空なら、下書きを AI の文（確かめるまで使わない）として入れる。すでにあれば入れずに前と後を返し、
   * 管理者が「使う」を押したとき（{@link saveConfig} に `ai: ['guide']`）に入れ替える。読んだページの文字は残さない
   * @param opts.replace 前の案内の文があっても入れ替える（秘書に「置き換えて」と頼まれたとき）
   */
  async draftGuide(tenantId: string, actor: SiteChatActor, opts: { replace?: boolean } = {}, now: Date = new Date()): Promise<SiteChatGuideResult | SiteChatFailure> {
    if (!actor.admin) return { ok: false, reason: 'サイトのチャットの設定を直せるのは管理者だけです' };
    const [s, company, llm] = await Promise.all([this.keyed(tenantId), this.companyFacts(tenantId), Promise.resolve(this.deps.llm(tenantId)).catch(() => null)]);
    if (!canAnswer(llm)) return { ok: false, reason: 'AI が使えないため、下書きを作れません（管理者ページの「接続」で Gemini をつなぎます）' };
    if (!company.website) return { ok: false, reason: '会社情報に Web サイトが入っていません（管理者ページの「会社情報」で入れます）' };
    const reader = this.deps.siteReader?.(tenantId) ?? null;
    if (!reader) return { ok: false, reason: 'このサーバーからは、会社のサイトを読めません' };
    const reading = await withAiUsage({ userId: actor.userId, purpose: PURPOSE }, () => readSite({ ...reader, llm, pick: (l, links) => pickGuidePages(l, links) }, company.website));
    await this.audit(tenantId, actor.userId, 'site_chat.draft_guide', { read: reading.read, failed: reading.failed });
    if (reading.read === 0) return { ok: false, reason: reading.note || '会社のサイトを読めませんでした' };
    const d = await withAiUsage({ userId: actor.userId, purpose: PURPOSE }, () => draftGuideFromPages(llm, company.name, reading.pages.map((p) => ({ url: p.url, title: p.title, text: p.text }))));
    if (!d) return { ok: false, reason: '下書きを作れませんでした。もう一度お試しください' };
    const current = s.config.guide.trim();
    const base = { draft: d.guide, sources: d.sources, current: s.config.guide, read: reading.read, failed: reading.failed };
    if (current && !opts.replace) {
      const { ipSecret: _s, ...state } = s;
      return { ok: true, ...base, saved: false, state };
    }
    const saved = await this.saveConfig(tenantId, actor, { guide: d.guide }, ['guide'], now);
    if (!saved.ok) return saved;
    return { ok: true, ...base, saved: true, state: saved.state };
  }

  /**
   * 管理画面の見た目の見本に出すもの（第51.8.1節）。確かめていない名前とあいさつも、そのまま出す。
   *
   * @param look 保存する前の上書き（色を選んでいる途中の見本）
   */
  async preview(tenantId: string, look?: Partial<SiteChatLook>): Promise<SiteChatPublicView> {
    const s = await this.keyed(tenantId);
    const config = structuredClone(s.config);
    if (look?.primary !== undefined) config.look.primary = look.primary !== null && COLOR.test(String(look.primary).toLowerCase()) ? String(look.primary).toLowerCase() : null;
    if (look?.radius !== undefined) config.look.radius = look.radius === null || !Number.isFinite(Number(look.radius)) ? null : Math.max(0, Math.min(24, Math.round(Number(look.radius))));
    const view = await this.publicView({ ...s, config });
    return { ...view, title: config.title, greeting: config.greeting, closed: false };
  }

  /**
   * 履歴の一覧（第51.7.2節）。最後のやり取りの新しい順。
   *
   * @remarks 見られるかどうか（問い合わせの記録の利用範囲）は呼ぶ側が確かめる
   */
  async history(tenantId: string, opts: { filter?: SiteChatHistoryFilter; before?: string | null; limit?: number } = {}): Promise<SiteChatHistoryPage> {
    const limit = Math.max(1, Math.min(100, Math.floor(opts.limit ?? 50)));
    const before = opts.before && !Number.isNaN(Date.parse(opts.before)) ? new Date(opts.before).toISOString() : undefined;
    const filter: SiteChatHistoryFilter = opts.filter === 'unanswered' || opts.filter === 'unresolved' ? opts.filter : 'all';
    const items = await this.deps.store.listConversations(tenantId, { filter, limit: limit + 1, ...(before ? { before } : {}) });
    const more = items.length > limit;
    const page = items.slice(0, limit);
    return { items: page, next: more ? page[page.length - 1]!.lastAt : null };
  }

  /** 会話 1 つの中身。無ければ null。 */
  async conversationDetail(tenantId: string, id: string): Promise<SiteChatConversationDetail | null> {
    if (!SITE_CHAT_CONVERSATION_ID.test(id)) return null;
    const conversation = await this.deps.store.conversation(tenantId, id);
    if (!conversation) return null;
    const [turns, qa] = await Promise.all([this.deps.store.turns(tenantId, id), this.deps.store.listQa(tenantId)]);
    const byId = new Map(qa.map((q) => [q.id, q.question]));
    return { conversation, turns: turns.map((t) => ({ ...t, qaQuestions: t.qaIds.map((q) => byId.get(q)).filter((q): q is string => !!q) })) };
  }

  /** 期間の質問と数（試しを除く。秘書の道具が使う）。 */
  async questions(tenantId: string, since: Date, until: Date): Promise<SiteChatQuestions> {
    const rows = await this.deps.store.turnsBetween(tenantId, since.toISOString(), until.toISOString(), 5000);
    return {
      since: since.toISOString(), until: until.toISOString(), total: rows.length, conversations: new Set(rows.map((t) => t.conversationId)).size,
      answered: rows.filter((t) => t.answered).length,
      resolved: rows.filter((t) => t.resolved === true).length, unresolved: rows.filter((t) => t.resolved === false).length,
      // 新しいものを残す
      questions: rows.slice(-SITE_CHAT_QUESTIONS_MAX).map((t) => ({ question: t.question, answered: t.answered, resolved: t.resolved, at: t.createdAt })),
      truncated: rows.length > SITE_CHAT_QUESTIONS_MAX,
    };
  }

  /** 1 年を過ぎた会話と前の版を消す（ワーカーの見回り）。消した会話の数。 */
  async purge(tenantId: string, now: Date = new Date()): Promise<number> {
    const s = await this.deps.store.get(tenantId);
    if (!s) return 0;
    await this.deps.store.purgeDismissed(tenantId, new Date(now.getTime() - SITE_CHAT_QA_DRAFT.dismissDays * 86_400_000).toISOString());
    return this.deps.store.purge(tenantId, new Date(now.getTime() - SITE_CHAT_KEEP_DAYS * 86_400_000).toISOString(), s.version);
  }

  /** 会社ごとの上限の 8 割に近づいたら、管理者にその日に 1 回知らせる。 */
  /**
   * 履歴から QA の案を作る番か（週に 1 回、月曜の 8 時（日本時間）を過ぎてから。ワーカーが見る）。
   *
   * @remarks 前に作った日時は監査ログで見る（作れる案が無かった週も残すので、同じ週に 2 度は作らない）
   */
  async qaDraftsDue(tenantId: string, now: Date = new Date()): Promise<boolean> {
    const s = await this.deps.store.get(tenantId);
    if (!s || s.status !== 'live') return false;
    const mondayStart = Date.parse(weekStartJst(now)) + SITE_CHAT_QA_DRAFT.hour * 3_600_000;
    if (now.getTime() < mondayStart) return false;
    const last = (await this.deps.repo.listAuditSince(tenantId, [QA_DRAFTS_ACTION], 1))[0];
    return !last || Date.parse(last.occurredAt) < mondayStart;
  }

  /**
   * 履歴から QA の案を作り、できた週だけ管理者に知らせる（第51.13.1節。Q-499・Q-500）。
   *
   * @remarks 材料は過去 4 週の、答えられなかった質問と「解決しない」の質問（伏せた形・試しを除く）。2 回以上聞かれた話題だけを
   * 1 回 5 件まで、確かめていない AI の案として足す（確かめるまで答えに使わない）。いまの QA・案と、管理者が消した話題（90 日）は作らない。
   * チャットが動いていない・問い合わせの記録を切っている・推論が使えない会社では作らない
   * @returns 足した案の数
   */
  async draftQaFromHistory(tenantId: string, now: Date = new Date()): Promise<number> {
    const s = await this.deps.store.get(tenantId);
    if (!s || s.status !== 'live' || !await this.inquiriesOn(tenantId)) return 0;
    const llm = await Promise.resolve(this.deps.llm(tenantId)).catch(() => null);
    if (!canAnswer(llm)) return 0;
    const at = now.toISOString();
    const since = new Date(now.getTime() - SITE_CHAT_QA_DRAFT.days * 86_400_000).toISOString();
    const rows = await this.deps.store.turnsBetween(tenantId, since, new Date(now.getTime() + 1).toISOString(), 5000);
    const questions = rows.filter((t) => !t.answered || t.resolved === false).map((t) => t.question).slice(-SITE_CHAT_QA_DRAFT.questions);
    const [qa, dismissed, company] = await Promise.all([
      this.deps.store.listQa(tenantId), this.deps.store.dismissed(tenantId, new Date(now.getTime() - SITE_CHAT_QA_DRAFT.dismissDays * 86_400_000).toISOString()),
      this.companyFacts(tenantId),
    ]);
    const room = Math.min(SITE_CHAT_QA_DRAFT.max, SITE_CHAT_QA_MAX - qa.length);
    const drafts = questions.length >= 2 && room > 0
      ? await withAiUsage({ purpose: PURPOSE }, () => draftQaFromQuestions(llm, materialText({ config: s.config, company, qa }), questions, [...qa.map((q) => q.question), ...dismissed], room))
      : [];
    const key = (v: string) => v.normalize('NFKC').replace(/\s+/g, '');
    const taken = new Set([...qa.map((q) => key(q.question)), ...dismissed.map(key)]);
    const made: SiteChatQa[] = [];
    for (const d of drafts) {
      if (taken.has(key(d.question))) continue;
      taken.add(key(d.question));
      const q: SiteChatQa = { id: randomUUID(), question: d.question, answer: d.answer, origin: 'ai', checked: false, asked: d.asked, createdAt: at, updatedAt: at };
      await this.deps.store.saveQa(tenantId, q);
      made.push(q);
    }
    if (made.length > 0) await this.tellQaDrafts(tenantId, made, now);
    // 質問の文は残さない（数だけ）
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId, actorType: 'system', actorId: 'site-chat', action: QA_DRAFTS_ACTION, targetType: 'site_chat', targetId: tenantId,
      detail: { questions: questions.length, made: made.length }, occurredAt: at,
    }).catch(() => undefined);
    return made.length;
  }

  /** 確かめていない AI の QA の案（秘書の道具が使う。古い順）。 */
  async qaDrafts(tenantId: string): Promise<SiteChatQa[]> {
    return (await this.deps.store.listQa(tenantId)).filter((q) => q.origin === 'ai' && !q.checked);
  }

  /** 案ができたことを管理者に知らせる（M2Office の知らせを 1 件。第51.13.1節・Q-500）。 */
  private async tellQaDrafts(tenantId: string, made: readonly SiteChatQa[], now: Date): Promise<void> {
    const title = `サイトのチャットの QA の案が ${made.length} 件あります`;
    const body = [
      ...made.map((q) => `・${q.question.slice(0, 60)}（${q.asked ?? 0} 回）`),
      '管理者ページの「拡張機能」→「問い合わせの記録」→「サイトのチャット」の「よくある QA」で、答えを直して確かめてください。確かめるまで、お客様への答えには使いません。',
    ].join('\n').slice(0, 600);
    const admins = (await this.deps.repo.listUsers(tenantId)).filter((u) => u.roles.includes('admin') && u.status === 'active');
    for (const a of admins) {
      await this.deps.repo.createNotification({ id: randomUUID(), tenantId, userId: a.id, kind: 'extension', title, body, runId: null, readAt: null, createdAt: now.toISOString() })
        .catch((err: unknown) => this.deps.logger?.warn('QA の案の知らせを作れませんでした', { tenantId, error: String(err) }));
    }
  }

  private async tellNearLimit(s: SiteChatKeyed, now: Date): Promise<void> {
    const day = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
    const title = `サイトのチャットが今日の上限に近づいています（${day}）`;
    const body = `サイトのチャットの今日の質問が、1 日の上限（${s.config.dailyLimit} 回）の 8 割を超えました。上限を超えると「ただいま混み合っています」と案内します。上限は、管理者ページの問い合わせの記録の設定の「サイトのチャット」か、秘書に頼んで変えられます。`;
    const admins = (await this.deps.repo.listUsers(s.tenantId)).filter((u) => u.roles.includes('admin') && u.status === 'active');
    for (const a of admins) {
      const seen = (await this.deps.repo.listNotifications(s.tenantId, a.id, 100)).some((n) => n.title === title);
      if (seen) continue;
      await this.deps.repo.createNotification({ id: randomUUID(), tenantId: s.tenantId, userId: a.id, kind: 'extension', title, body, runId: null, readAt: null, createdAt: now.toISOString() });
    }
  }

  private async audit(tenantId: string, userId: string, action: string, detail: Record<string, unknown>): Promise<void> {
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId, actorType: 'user', actorId: userId, action, targetType: 'site_chat', targetId: tenantId, detail, occurredAt: new Date().toISOString(),
    }).catch(() => undefined);
  }
}
