/**
 * @file お客様との関係の置き場（仕様書 第60.13節・第60.18.11節）。PostgreSQL（行単位の制限つき）と、テスト用のメモリ。
 *
 * お客様（見せる人を含む）・結び・商談・段階とその動き・出来事・フォロー・覚えた直し・本人の答えを持つ。
 * ほかの業務の記録（名刺・書類・問い合わせ・契約・来訪）は写さず、ID で結ぶだけにする（第60.3節の考え方 2）。
 * まとめたお客様は消さずに `mergedInto` を持たせ、結び・出来事・商談・フォローは初めに結んだお客様（`homeId`）を覚えておく
 * （「別の会社」と言われたら戻すため）。
 */

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { CRM_ONE_WAY_EVENT_KINDS } from '@m2office/shared';
import type {
  CrmAccount, CrmAccountStatus, CrmLineStats, CrmOutreachChannel, CrmOutreachKind, CrmOutreachSource, CrmImportKind, CrmImportReport, CrmImportState, CrmImportUndoReport, CrmReview, CrmDeal, CrmDealStep, CrmEvent, CrmFollowup, CrmLink, CrmLinkKind, CrmRecordConsent, CrmRelationKind, CrmRelationSource, CrmStageSet, CrmStepBy,
} from '@m2office/shared';
import { createPool } from '../repository/pool.js';

/** 置き場に持つお客様（担当の名前は持たない。見せるときに引く）。 */
export type StoredAccount = CrmAccount & {
  nameKey: string;
  /** 会社の代表の電話と、番地までそろえた住所の鍵（第60.18.7節。画面には出さない）。 */
  phoneKeys: string[];
  addressKeys: string[];
  /** 見せる人がだれもいなくなったことを、管理者に知らせた日時（第60.18.2節）。 */
  audienceAskedAt: string | null;
};

/** 新しく入れるお客様。 */
export type NewAccount = Omit<StoredAccount, 'id' | 'createdAt' | 'updatedAt' | 'summary' | 'summaryAt' | 'mergedInto' | 'lastEventAt' | 'audience' | 'audienceAskedAt' | 'phoneKeys' | 'addressKeys' | 'phone' | 'importId'>
  & Partial<Pick<StoredAccount, 'summary' | 'summaryAt' | 'lastEventAt' | 'audience' | 'phoneKeys' | 'addressKeys' | 'phone' | 'importId'>>;

/** 直せるお客様の項目。 */
export type AccountPatch = Partial<Pick<StoredAccount,
  'name' | 'nameKey' | 'kana' | 'kind' | 'status' | 'statusByPerson' | 'ownerId' | 'ownerByPerson' | 'industry' | 'address' | 'website'
  | 'phone' | 'domains' | 'referral' | 'summary' | 'summaryAt' | 'mergedInto' | 'lastEventAt' | 'audience' | 'audienceAskedAt' | 'phoneKeys' | 'addressKeys'>>;

/** お客様の一覧の絞り込み。 */
export interface AccountQuery {
  /** 名前・ふりがな・ドメインの一部 */
  search?: string;
  status?: CrmAccountStatus;
  ownerId?: string;
  limit?: number;
  offset?: number;
}

/** 置き場に持つ商談（名前は持たない。見せるときに引く）。 */
export type StoredDeal = Omit<CrmDeal, 'accountName' | 'ownerName'> & { homeId: string };

/** 新しく入れる商談。競合は、後から一覧の会社に結ぶ（第60.18.9節）。 */
export type NewDeal = Omit<StoredDeal, 'id' | 'createdAt' | 'updatedAt' | 'homeId' | 'competitorId' | 'importId'> & Partial<Pick<StoredDeal, 'importId'>>;

/** 直せる商談の項目。 */
export type DealPatch = Partial<Omit<StoredDeal, 'id' | 'createdAt' | 'updatedAt' | 'homeId' | 'importId'>>;

/** 商談の段階を動かした元（だれが・いつ）。段階の動きの記録に残す（第60.18.3節）。 */
export interface DealMove {
  by: CrmStepBy;
  /** 動かした人（プログラムなら空）。 */
  byId: string;
  at: string;
}

/** 会社の商談のすべてを読むときの上限（取り込んだものも入れて、欠けずに読めるだけ大きく置く）。 */
export const ALL_DEALS = 200_000;

/** 置き場に持つ出来事。 */
export type StoredEvent = Omit<CrmEvent, 'userName'> & { homeId: string };

/** 新しく入れる出来事。 */
export type NewEvent = Omit<StoredEvent, 'id' | 'homeId'>;

/** 置き場に持つフォロー（名前は持たない）。 */
export type StoredFollowup = Omit<CrmFollowup, 'accountName' | 'ownerName'> & {
  /** 担当に知らせた日時。 */
  notifiedAt: string | null;
  /** 期限を過ぎて、担当にもう一度知らせた日時（第60.18.8節）。 */
  remindedAt: string | null;
  /** 期限を過ぎて、営業の責任者に知らせた日時（第60.18.8節）。 */
  escalatedAt: string | null;
  homeId: string;
};

/** 新しく入れるフォロー。 */
export type NewFollowup = Omit<StoredFollowup, 'id' | 'createdAt' | 'doneAt' | 'doneBy' | 'notifiedAt' | 'remindedAt' | 'escalatedAt' | 'runId' | 'homeId'>;

/** 直せるフォローの項目。 */
export type FollowupPatch = Partial<Pick<StoredFollowup, 'title' | 'reason' | 'dueOn' | 'ownerId' | 'draft' | 'runId' | 'doneAt' | 'doneBy' | 'notifiedAt' | 'remindedAt' | 'escalatedAt' | 'dealId'>>;

/** フォローの絞り込み。 */
export interface FollowupQuery {
  ownerId?: string;
  accountId?: string;
  /** 済んでいないものだけ（既定） */
  open?: boolean;
  limit?: number;
}

/** 覚えた直し（第60.13節 `crm_lessons`）。 */
export interface CrmLesson {
  id: string;
  /**
   * `same` は同じ会社、`different` は別の会社、`no_followup` はフォローしない（a はお客様の ID）、
   * `no_relation` は関係として結ばない（a はお客様の ID、b は相手の名前の鍵。第60.18.7節）。
   */
  kind: 'same' | 'different' | 'no_followup' | 'no_relation';
  /** 同じ・別の会社では、比べた 2 つの名前の鍵（小さいほうを a）。 */
  a: string;
  b: string;
  note: string;
  untilOn: string | null;
  byKind: 'ai' | 'person';
  byId: string;
  createdAt: string;
}

/** 月の初めに控えた見込み（その月の分。円・税込。第60.18.3節）。見せる人を決めたお客様の商談は入れない。 */
export interface CrmOpening {
  /** 控えた日（`YYYY-MM-DD`）。 */
  on: string;
  /** 見込み（控えた日までにまとまった額を含む）と、すべてまとまったときの額。 */
  forecast: number;
  all: number;
}

/** 月が終わってから締めた数字（{@link CrmReview} のうち、AI の文のほか）。`moved` は、商談の動きがあったか（無ければ振り返りを作らない）。 */
export type CrmClosing = Pick<CrmReview, 'figures' | 'half' | 'stalled' | 'partial' | 'madeAt'> & { moved: boolean };

/** 月の控え（第60.13節 `crm_months`）。 */
export interface StoredMonth {
  month: string;
  opening: CrmOpening | null;
  closing: CrmClosing | null;
  /** 振り返りの文（AI。書いていなければ空）。 */
  review: string;
  notifiedAt: string | null;
  /** 5 年たったお客様を、その月に管理者へ知らせた日時（第60.18.10節）。 */
  expiredNotifiedAt: string | null;
}

/** お客様の記録から消すもの（第60.18.10節）。 */
export interface CrmErasure {
  /** 消す出来事とフォロー。 */
  events: string[];
  followups: string[];
  /** 外す結び（名刺・問い合わせなど）。 */
  links: { kind: CrmLinkKind; refId: string }[];
  /** 消す関係（紹介してくれた人として名前だけが残っているもの）。 */
  relations: string[];
  /** 出来事の元のうち、もう付けないもの。すでに付いている出来事も、どのお客様のものでも消す。 */
  forget: { source: StoredEvent['source']; sourceId: string }[];
}

/** 置き場に持つ、お客様どうしの関係 1 つ（第60.18.7節）。相手がお客様にいなければ `otherAccountId` は空で、名前だけを持つ。 */
export interface StoredRelation {
  id: string;
  accountId: string;
  otherAccountId: string | null;
  otherName: string;
  /** 相手が何に当たるか。 */
  kind: CrmRelationKind;
  source: CrmRelationSource;
  sourceId: string;
  createdAt: string;
}

/** 本人の答えと読んだ位置。 */
export interface CrmConsentRow {
  userId: string;
  choice: Exclude<CrmRecordConsent, 'unasked'>;
  answeredAt: string;
  mailCursor: string | null;
  calendarCursor: string | null;
}

/** 置き場に持つ取り込み 1 回（第60.19.7節）。`key` は、渡されたファイルの置き場の鍵（読み終えて消したら空）。 */
export interface StoredImport {
  id: string;
  userId: string;
  files: { name: string; size: number; key: string }[];
  state: CrmImportState;
  report: CrmImportReport | null;
  undoReport: CrmImportUndoReport | null;
  error: string;
  /** 進め始めた回数（途中で止まるファイルを、取り直し続けないため）。 */
  tries: number;
  createdAt: string;
  finishedAt: string | null;
  undoneAt: string | null;
}

/** 直せる取り込みの項目。 */
export type ImportPatch = Partial<Pick<StoredImport, 'files' | 'state' | 'report' | 'undoReport' | 'error' | 'tries' | 'finishedAt' | 'undoneAt'>>;

/** 取り込んだもの 1 つ（第60.19.7節）。`sourceKey` は元の CRM での鍵、`refId` は入った先。 */
export interface CrmImportItem {
  importId: string;
  kind: CrmImportKind;
  sourceKey: string;
  refId: string;
  action: 'added' | 'filled' | 'matched';
  /** 埋める前と後の値（取り消すため。取り消せる期間を過ぎたら `null`）。足したものは `after` だけを持つ。 */
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/** 置き場に持つ、配った案内 1 つ（第60.19.7節）。`shared` が `false` なら、送った人だけが読める。 */
export interface StoredOutreach {
  id: string;
  source: CrmOutreachSource;
  sourceId: string;
  title: string;
  sentAt: string;
  channels: CrmOutreachChannel[];
  advertising: boolean;
  shared: boolean;
  senderId: string;
  mailSent: number;
  lineSent: number | null;
  stopped: number;
  repliesCounted: boolean;
  webViews: number | null;
  lineStats: CrmLineStats | null;
  /** 返事をどこまで読んだか。 */
  repliesUntil: string | null;
  countedAt: string | null;
}

/** 案内を記すときに書くもの（数え直しの結果は {@link OutreachPatch} で書く）。 */
export type NewOutreach = Pick<StoredOutreach, 'id' | 'source' | 'sourceId' | 'title' | 'sentAt' | 'channels' | 'advertising' | 'shared' | 'senderId' | 'mailSent' | 'lineSent'>;

/** 数え直しで書くもの。 */
export type OutreachPatch = Partial<Pick<StoredOutreach, 'stopped' | 'repliesCounted' | 'webViews' | 'lineStats' | 'repliesUntil' | 'countedAt'>>;

/** 案内とつながったもの 1 つ（第60.19.7節）。返事の `refId` は相手のアドレスの照合の印。 */
export interface StoredOutreachResult {
  outreachId: string;
  kind: CrmOutreachKind;
  refId: string;
  /** 結んだときのお客様（まとめた先は、読むときにたどる）。 */
  accountId: string | null;
  at: string;
  direct: boolean;
  basis: string;
  /** AI が中身を読んだか。 */
  judged: boolean;
  /** 数に入れるか（案内のことでないと分かったものは、読み直さないために残すだけ）。 */
  counted: boolean;
}

/** 案内を読み書きする人（会社で見せないものは、送った本人として読み書きする）。 */
export interface OutreachReader {
  tenantId: string;
  userId: string;
}

/** お客様との関係の置き場。 */
export interface CrmStore {
  listAccounts(tenantId: string, q?: AccountQuery): Promise<StoredAccount[]>;
  countAccounts(tenantId: string, q?: AccountQuery): Promise<number>;
  /** まとめたお客様も返す（まとめた先をたどるため）。 */
  getAccount(tenantId: string, id: string): Promise<StoredAccount | null>;
  /** まとめていないお客様のすべて（束ねるときに使う）。 */
  allAccounts(tenantId: string): Promise<StoredAccount[]>;
  /** 見せる人を決めたお客様のすべて（まとめたものも。見せてよいかを確かめるときに使う。第60.18.2節）。 */
  limitedAccounts(tenantId: string): Promise<StoredAccount[]>;
  /** ほかのお客様にまとめたお客様のすべて。 */
  foldedAccounts(tenantId: string): Promise<StoredAccount[]>;
  /** このお客様にまとめたお客様（「別の会社」で戻す候補）。 */
  mergedAccounts(tenantId: string, intoId: string): Promise<StoredAccount[]>;
  createAccount(tenantId: string, a: NewAccount): Promise<string>;
  updateAccount(tenantId: string, id: string, patch: AccountPatch): Promise<void>;

  getLink(tenantId: string, kind: CrmLinkKind, refId: string): Promise<CrmLink | null>;
  /** 結びのすべて（束ねるときに使う）。 */
  allLinks(tenantId: string): Promise<CrmLink[]>;
  linksOf(tenantId: string, accountId: string): Promise<CrmLink[]>;
  /** 結ぶ（同じ記録がほかに結んであれば、付け替える。初めに結んだお客様は変えない）。 */
  saveLink(tenantId: string, link: CrmLink): Promise<void>;

  /** 出来事を足す。同じ元の出来事があるか、その元を削除していれば足さない。 @returns 足したか */
  addEvent(tenantId: string, e: NewEvent): Promise<boolean>;
  /** 記録の元ごとの、付けた出来事の元の ID（束ね直しで、もう読んだものを飛ばすため）。削除したものの覚えも入れる。 */
  eventSourceIds(tenantId: string, source: StoredEvent['source']): Promise<Set<string>>;
  eventsOf(tenantId: string, accountId: string, limit?: number): Promise<StoredEvent[]>;
  /** ある時刻より後の出来事（フォローが済んだかを見る）。 */
  eventsSince(tenantId: string, since: string): Promise<StoredEvent[]>;
  /** 出来事のある時刻（お客様ごとの最後と数）。 */
  eventStats(tenantId: string): Promise<Map<string, { last: string; count: number; users: Record<string, number> }>>;
  /** 本人のメールと予定から付けた出来事を消す（本人が「これまでの分も消して」と言ったとき。第60.5.2節）。 @returns 消した数 */
  deleteUserEvents(tenantId: string, userId: string): Promise<number>;

  listDeals(tenantId: string, q?: { accountId?: string; open?: boolean; ownerId?: string; limit?: number }): Promise<StoredDeal[]>;
  getDeal(tenantId: string, id: string): Promise<StoredDeal | null>;
  /** 商談を作り、初めの段階を動きの記録に残す。 */
  createDeal(tenantId: string, d: NewDeal, move: DealMove): Promise<string>;
  /**
   * 商談を直す。段階が変わったら、動きの記録に残す（第60.18.3節）。
   *
   * @param move 段階を動かした元。`patch.stage` を渡すときは必ず渡す（渡さなければ投げる。記録の付け忘れを防ぐため）
   */
  updateDeal(tenantId: string, id: string, patch: DealPatch, move?: DealMove): Promise<void>;
  /** 段階の動き（古い順）。`dealId` を省くと会社のすべて。 */
  dealSteps(tenantId: string, dealId?: string): Promise<CrmDealStep[]>;
  /**
   * 段階の並びを直したときに、商談と動きの記録の段階の鍵を付け替える（1 度に入れ替える）。
   * 並びを直しただけで商談は動いていないので、動きの記録は足さない。
   *
   * @param map 前の鍵 → 新しい鍵
   */
  renameStages(tenantId: string, map: Record<string, string>): Promise<void>;

  getStages(tenantId: string): Promise<CrmStageSet | null>;
  saveStages(tenantId: string, set: Omit<CrmStageSet, 'updatedAt'>): Promise<void>;

  listFollowups(tenantId: string, q?: FollowupQuery): Promise<StoredFollowup[]>;
  getFollowup(tenantId: string, id: string): Promise<StoredFollowup | null>;
  /** フォローを足す。同じきっかけの、済んでいないフォローがあれば足さない。 @returns 足した ID（足さなければ `null`） */
  createFollowup(tenantId: string, f: NewFollowup): Promise<string | null>;
  updateFollowup(tenantId: string, id: string, patch: FollowupPatch): Promise<void>;
  /** 期限を過ぎたフォローを、営業の責任者に最後に知らせた日時（済んだものも数える。週に 1 回にするため）。 */
  lastEscalatedAt(tenantId: string): Promise<string | null>;
  /** その日に作ったフォローの数（作りすぎを止める）。 */
  followupsCreatedOn(tenantId: string, day: string): Promise<number>;

  lessons(tenantId: string, kind?: CrmLesson['kind']): Promise<CrmLesson[]>;
  addLesson(tenantId: string, l: Omit<CrmLesson, 'id' | 'createdAt'>): Promise<void>;
  removeLessons(tenantId: string, kind: CrmLesson['kind'], a: string, b: string): Promise<void>;

  /**
   * お客様どうしの関係のすべて（古い順）。相手がほかのお客様にまとめられていても、結んだときの相手のまま返す
   * （まとめた先は呼ぶ側がたどる。まとめたのを戻しても、結び直さなくてよいように）。
   */
  relations(tenantId: string): Promise<StoredRelation[]>;
  addRelation(tenantId: string, r: Omit<StoredRelation, 'id' | 'createdAt'>): Promise<string>;
  /** 名前だけだった相手に、できたお客様を結ぶ。 */
  linkRelation(tenantId: string, id: string, otherAccountId: string): Promise<void>;
  removeRelation(tenantId: string, id: string): Promise<void>;

  getMonth(tenantId: string, month: string): Promise<StoredMonth | null>;
  /** 月の控えを書く（渡した項目だけ。無ければ作る）。 */
  saveMonth(tenantId: string, month: string, patch: Partial<Omit<StoredMonth, 'month'>>): Promise<void>;
  /** 月の控え（新しい順）。 */
  listMonths(tenantId: string, limit?: number): Promise<StoredMonth[]>;

  /** 出来事 1 つ。 */
  getEvent(tenantId: string, id: string): Promise<StoredEvent | null>;

  /** お客様をまとめる（結び・出来事・商談・フォロー・関係をまとめた先に移し、元に `mergedInto` を付ける）。 */
  merge(tenantId: string, fromId: string, intoId: string): Promise<void>;
  /** まとめたのを戻す（初めに結んだのが元のお客様のものを戻し、`mergedInto` を外す）。 */
  unmerge(tenantId: string, id: string, fromId: string): Promise<void>;

  /** 本人の求めで記録を消し、元の ID だけを覚える（残した書類から、同じ出来事をもう一度付けないため。第60.18.10節）。 */
  erase(tenantId: string, what: CrmErasure): Promise<void>;
  /** 本人の求めなどで消した出来事の覚えがあるか（取り込みの結果に、確かめるよう添えるため）。 */
  hasForgotten(tenantId: string): Promise<boolean>;
  /** お客様を、まとめたお客様・出来事・商談・フォロー・結び・関係ごと消す（第60.18.10節）。 */
  removeAccount(tenantId: string, id: string): Promise<void>;

  /** 出来事のすべて（古い順。書き出しに使う）。 */
  allEvents(tenantId: string): Promise<StoredEvent[]>;
  /** 出来事をまとめて足す。同じ元のものか、その元を削除したものは足さない。 @returns 足した出来事の、元の ID → 出来事の ID */
  addEvents(tenantId: string, events: NewEvent[]): Promise<Map<string, string>>;
  /** 出来事を消し、お客様の最後の出来事の時刻を数え直す（覚えは残さない。取り消しに使う）。 @returns 消した数 */
  removeEvents(tenantId: string, ids: string[]): Promise<number>;
  /** 配った案内（新しい順）。会社で見せるものと、本人が送ったものだけ。 */
  listOutreach(who: OutreachReader, q?: { since?: string; source?: CrmOutreachSource; sourceId?: string; limit?: number }): Promise<StoredOutreach[]>;
  /** 案内を記す（同じ ID があれば、題名・配った数・会社で見せるかを新しくする。数えた結果は変えない）。 */
  saveOutreach(who: OutreachReader, o: NewOutreach): Promise<void>;
  updateOutreach(who: OutreachReader, id: string, patch: OutreachPatch): Promise<void>;
  /** 案内とつながったもの（新しい順。数に入れないものも返す）。 */
  outreachResults(who: OutreachReader, ids: string[]): Promise<StoredOutreachResult[]>;
  /** 返事を足す（同じ人の返事があれば足さない）。 */
  addOutreachReplies(who: OutreachReader, rows: StoredOutreachResult[]): Promise<void>;
  /** 返事のほかの、つながったものを置き換える。 */
  replaceOutreachResults(who: OutreachReader, outreachId: string, rows: StoredOutreachResult[]): Promise<void>;
  /** 本人のまとめてのメールを、会社で見せる・見せないに変える（第60.5.2節の答えに合わせる）。`forget` なら、お客様に付けた「案内を送った」も消す。 @returns 消した出来事の数 */
  shareOutreach(who: OutreachReader, shared: boolean, forget?: boolean): Promise<number>;
  /** 相手の照合の印に当たる返事を消す（本人の求め。第60.18.10節）。 */
  removeOutreachReplies(who: OutreachReader, refIds: string[]): Promise<void>;

  /** 商談を消す（AI がその商談に作ったフォローも消す。取り消しに使う）。 */
  removeDeal(tenantId: string, id: string): Promise<void>;

  createImport(tenantId: string, userId: string, files: StoredImport['files']): Promise<string>;
  getImport(tenantId: string, id: string): Promise<StoredImport | null>;
  /** 取り込み（新しい順）。 */
  listImports(tenantId: string, limit?: number): Promise<StoredImport[]>;
  /** 取り込みを直す。直すたびに、動いている印（`touched_at`）も新しくする。 */
  updateImport(tenantId: string, id: string, patch: ImportPatch): Promise<void>;
  /** 次に進める取り込みか取り消しを 1 つ確保する（会社をまたぐ。ワーカーだけが呼ぶ）。無ければ `null`。 */
  claimImport(): Promise<{ id: string; tenantId: string; state: 'running' | 'undoing' } | null>;
  /** 取り込んだもの（古い順）。`importId` を省くと、会社のすべての取り込みの分。 */
  importItems(tenantId: string, importId?: string): Promise<CrmImportItem[]>;
  /** 取り込んだものを書く（同じ取り込みの同じ鍵は書き換える）。 */
  saveImportItems(tenantId: string, items: CrmImportItem[]): Promise<void>;
  removeImportItems(tenantId: string, importId: string, keys: { kind: CrmImportKind; sourceKey: string }[]): Promise<void>;
  /** この日時より前に終わった取り込みの、戻すための値を消す（元の鍵と入った先は残す）。 */
  dropImportValues(tenantId: string, before: string): Promise<void>;

  getConsent(tenantId: string, userId: string): Promise<CrmConsentRow | null>;
  saveConsent(tenantId: string, userId: string, choice: 'yes' | 'no'): Promise<void>;
  setCursor(tenantId: string, userId: string, kind: 'mail' | 'calendar', at: string): Promise<void>;
  consents(tenantId: string): Promise<CrmConsentRow[]>;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ''));
const isoOrNull = (v: unknown): string | null => (v == null ? null : iso(v));
const day = (v: unknown): string | null => {
  if (!v) return null;
  if (v instanceof Date) return new Date(v.getTime() - v.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};
const like = (s: string) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/* eslint-disable @typescript-eslint/no-explicit-any -- 行の形は列と 1 対 1 で、下の変換だけが読む */
const toAccount = (r: any): StoredAccount => ({
  id: r.id, name: r.name, nameKey: r.name_key, kana: r.kana, kind: r.kind, status: r.status, statusByPerson: r.status_by_person,
  ownerId: r.owner_id, ownerByPerson: r.owner_by_person, industry: r.industry, address: r.address, website: r.website, domains: r.domains ?? [],
  referral: r.referral, summary: r.summary, summaryAt: isoOrNull(r.summary_at), mergedInto: r.merged_into, lastEventAt: isoOrNull(r.last_event_at),
  audience: r.audience ? { groups: r.audience.groups ?? [], users: r.audience.users ?? [] } : null, audienceAskedAt: isoOrNull(r.audience_asked_at),
  phoneKeys: r.phone_keys ?? [], addressKeys: r.address_keys ?? [], phone: r.phone ?? '', importId: r.import_id ?? null,
  createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
});
const toStep = (r: any): CrmDealStep => ({ id: r.id, dealId: r.deal_id, from: r.from_stage, to: r.to_stage, by: r.by_kind, byId: r.by_id, at: iso(r.at) });
const toLink = (r: any): CrmLink => ({ accountId: r.account_id, kind: r.kind, refId: r.ref_id, label: r.label, reason: r.reason });
const toDeal = (r: any): StoredDeal => ({
  id: r.id, accountId: r.account_id, title: r.title, ownerId: r.owner_id, stage: r.stage, stageByPerson: r.stage_by_person,
  amount: r.amount == null ? null : Number(r.amount), amountEstimated: r.amount_estimated, amountBasis: r.amount_basis,
  probability: r.probability, probabilityBasis: r.probability_basis, expectedOn: day(r.expected_on), source: r.source, outcome: r.outcome,
  lostReason: r.lost_reason, outcomeNote: r.outcome_note, competitor: r.competitor, competitorId: r.competitor_id ?? null, revisitOn: day(r.revisit_on), quoteIds: r.quote_ids ?? [],
  orderIds: r.order_ids ?? [], contractIds: r.contract_ids ?? [], nextStep: r.next_step, lastActivityAt: iso(r.last_activity_at),
  importId: r.import_id ?? null, closedAt: isoOrNull(r.closed_at), homeId: r.home_id, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
});
const toEvent = (r: any): StoredEvent => ({
  id: r.id, accountId: r.account_id, dealId: r.deal_id, kind: r.kind, at: iso(r.at), direction: r.direction, summary: r.summary,
  source: r.source, sourceId: r.source_id, userId: r.user_id, homeId: r.home_id,
});
const toFollowup = (r: any): StoredFollowup => ({
  id: r.id, accountId: r.account_id, dealId: r.deal_id, title: r.title, reason: r.reason, signal: r.signal, dueOn: day(r.due_on) ?? '',
  ownerId: r.owner_id, origin: r.origin, needsContact: r.needs_contact, draft: r.draft ?? null, runId: r.run_id, doneAt: isoOrNull(r.done_at),
  doneBy: r.done_by, notifiedAt: isoOrNull(r.notified_at), remindedAt: isoOrNull(r.reminded_at), escalatedAt: isoOrNull(r.escalated_at), homeId: r.home_id, createdAt: iso(r.created_at),
});
const toLesson = (r: any): CrmLesson => ({
  id: r.id, kind: r.kind, a: r.a, b: r.b, note: r.note, untilOn: day(r.until_on), byKind: r.by_kind, byId: r.by_id, createdAt: iso(r.created_at),
});
const toRelation = (r: any): StoredRelation => ({
  id: r.id, accountId: r.account_id, otherAccountId: r.other_account_id, otherName: r.other_name, kind: r.kind, source: r.source, sourceId: r.source_id, createdAt: iso(r.created_at),
});
const toMonth = (r: any): StoredMonth => ({ month: r.month, opening: r.opening ?? null, closing: r.closing ?? null, review: r.review, notifiedAt: isoOrNull(r.notified_at), expiredNotifiedAt: isoOrNull(r.expired_notified_at) });
const toConsent = (r: any): CrmConsentRow => ({
  userId: r.user_id, choice: r.choice, answeredAt: iso(r.answered_at), mailCursor: isoOrNull(r.mail_cursor), calendarCursor: isoOrNull(r.calendar_cursor),
});
const toImport = (r: any): StoredImport => ({
  id: r.id, userId: r.user_id, files: r.files ?? [], state: r.state, report: r.report ?? null, undoReport: r.undo_report ?? null, error: r.error, tries: r.tries,
  createdAt: iso(r.created_at), finishedAt: isoOrNull(r.finished_at), undoneAt: isoOrNull(r.undone_at),
});
const toOutreach = (r: any): StoredOutreach => ({
  id: r.id, source: r.source, sourceId: r.source_id, title: r.title, sentAt: iso(r.sent_at), channels: r.channels ?? [], advertising: r.advertising, shared: r.shared,
  senderId: r.sender_id, mailSent: r.mail_sent, lineSent: r.line_sent ?? null, stopped: r.stopped, repliesCounted: r.replies_counted, webViews: r.web_views ?? null,
  lineStats: r.line_stats ?? null, repliesUntil: isoOrNull(r.replies_until), countedAt: isoOrNull(r.counted_at),
});
const toOutreachResult = (r: any): StoredOutreachResult => ({
  outreachId: r.outreach_id, kind: r.kind, refId: r.ref_id, accountId: r.account_id ?? null, at: iso(r.at), direct: r.direct, basis: r.basis, judged: r.judged, counted: r.counted,
});
const toImportItem = (r: any): CrmImportItem => ({
  importId: r.import_id, kind: r.kind, sourceKey: r.source_key, refId: r.ref_id, action: r.action, before: r.before_values ?? null, after: r.after_values ?? null,
});
/* eslint-enable @typescript-eslint/no-explicit-any */

/** お客様の直せる項目と列の対応（利用者の入力を列名に使わない）。 */
const ACCOUNT_COLUMNS: Record<keyof AccountPatch, string> = {
  name: 'name', nameKey: 'name_key', kana: 'kana', kind: 'kind', status: 'status', statusByPerson: 'status_by_person', ownerId: 'owner_id',
  ownerByPerson: 'owner_by_person', industry: 'industry', address: 'address', phone: 'phone', website: 'website', domains: 'domains', referral: 'referral',
  summary: 'summary', summaryAt: 'summary_at', mergedInto: 'merged_into', lastEventAt: 'last_event_at',
  audience: 'audience', audienceAskedAt: 'audience_asked_at', phoneKeys: 'phone_keys', addressKeys: 'address_keys',
};

/** 商談の直せる項目と列の対応。 */
const DEAL_COLUMNS: Record<keyof DealPatch, string> = {
  accountId: 'account_id', title: 'title', ownerId: 'owner_id', stage: 'stage', stageByPerson: 'stage_by_person', amount: 'amount',
  amountEstimated: 'amount_estimated', amountBasis: 'amount_basis', probability: 'probability', probabilityBasis: 'probability_basis',
  expectedOn: 'expected_on', source: 'source', outcome: 'outcome', lostReason: 'lost_reason', outcomeNote: 'outcome_note', competitor: 'competitor', competitorId: 'competitor_id',
  revisitOn: 'revisit_on', quoteIds: 'quote_ids', orderIds: 'order_ids', contractIds: 'contract_ids', nextStep: 'next_step',
  lastActivityAt: 'last_activity_at', closedAt: 'closed_at',
};

/** フォローの直せる項目と列の対応。 */
const FOLLOWUP_COLUMNS: Record<keyof FollowupPatch, string> = {
  title: 'title', reason: 'reason', dueOn: 'due_on', ownerId: 'owner_id', draft: 'draft', runId: 'run_id', doneAt: 'done_at', doneBy: 'done_by',
  notifiedAt: 'notified_at', remindedAt: 'reminded_at', escalatedAt: 'escalated_at', dealId: 'deal_id',
};

/** 取り込みの直せる項目と列の対応。 */
const IMPORT_COLUMNS: Record<keyof ImportPatch, string> = {
  files: 'files', state: 'state', report: 'report', undoReport: 'undo_report', error: 'error', tries: 'tries', finishedAt: 'finished_at', undoneAt: 'undone_at',
};

/** 案内の数え直しで書く項目と列の対応。 */
const OUTREACH_COLUMNS: Record<keyof OutreachPatch, string> = {
  stopped: 'stopped', repliesCounted: 'replies_counted', webViews: 'web_views', lineStats: 'line_stats', repliesUntil: 'replies_until', countedAt: 'counted_at',
};

/** まとめて書くときの、1 回の行の数。 */
const BULK = 500;
const chunks = <T>(list: readonly T[], size = BULK): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** `jsonb` の列に入る項目（文字にして渡す）。 */
const JSON_FIELDS: ReadonlySet<string> = new Set(['draft', 'audience', 'files', 'report', 'undoReport', 'lineStats']);

const NO_MOVE = '商談の段階を変えるときは、動かした元が要ります（第60.18.3節）';

/** 直す文（`set` の並び）を、決まった列の対応から作る。 */
function setsOf<P extends object>(patch: P, columns: Record<keyof P, string>, params: unknown[]): string[] {
  const sets: string[] = [];
  for (const [k, v] of Object.entries(patch) as [keyof P, unknown][]) {
    if (v === undefined || !columns[k]) continue;
    params.push(JSON_FIELDS.has(String(k)) && v !== null ? JSON.stringify(v) : v);
    sets.push(`${columns[k]} = $${params.length}`);
  }
  return sets;
}

/** PostgreSQL の置き場。会社ごとに `app.tenant_id` を入れて行単位の制限を効かせる。 */
export class PostgresCrmStore implements CrmStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 4, name: 'crm' });
  }

  /** つなぎを閉じる（テストの後片付け）。 */
  async close(): Promise<void> { await this.pool.end(); }

  private async tx<T>(tenantId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const r = await fn(c);
      await c.query('commit');
      return r;
    } catch (err) {
      await c.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }

  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<T[]> {
    return this.tx(tenantId, async (c) => (await c.query<T>(text, params)).rows);
  }

  private accountFilter(tenantId: string, q: AccountQuery): { where: string; params: unknown[] } {
    const where = ['tenant_id = $1', 'merged_into is null'];
    const params: unknown[] = [tenantId];
    if (q.status) { params.push(q.status); where.push(`status = $${params.length}`); }
    if (q.ownerId) { params.push(q.ownerId); where.push(`owner_id = $${params.length}`); }
    if (q.search?.trim()) {
      params.push(like(q.search.trim()));
      const p = `$${params.length}`;
      where.push(`(name ilike ${p} or kana ilike ${p} or array_to_string(domains, ' ') ilike ${p})`);
    }
    return { where: where.join(' and '), params };
  }

  async listAccounts(tenantId: string, q: AccountQuery = {}): Promise<StoredAccount[]> {
    const { where, params } = this.accountFilter(tenantId, q);
    params.push(Math.min(Math.max(q.limit ?? 200, 1), 5000), Math.max(0, Math.floor(q.offset ?? 0)));
    return (await this.q(tenantId, `select * from crm_accounts where ${where} order by last_event_at desc nulls last, created_at desc
      limit $${params.length - 1} offset $${params.length}`, params)).map(toAccount);
  }

  async countAccounts(tenantId: string, q: AccountQuery = {}): Promise<number> {
    const { where, params } = this.accountFilter(tenantId, q);
    return (await this.q<{ n: number }>(tenantId, `select count(*)::int as n from crm_accounts where ${where}`, params))[0]?.n ?? 0;
  }

  async getAccount(tenantId: string, id: string): Promise<StoredAccount | null> {
    const r = (await this.q(tenantId, `select * from crm_accounts where tenant_id = $1 and id = $2`, [tenantId, id]))[0];
    return r ? toAccount(r) : null;
  }

  async allAccounts(tenantId: string): Promise<StoredAccount[]> {
    return (await this.q(tenantId, `select * from crm_accounts where tenant_id = $1 and merged_into is null order by created_at`, [tenantId])).map(toAccount);
  }

  async foldedAccounts(tenantId: string): Promise<StoredAccount[]> {
    return (await this.q(tenantId, `select * from crm_accounts where tenant_id = $1 and merged_into is not null`, [tenantId])).map(toAccount);
  }

  async hasForgotten(tenantId: string): Promise<boolean> {
    return (await this.q(tenantId, 'select 1 from crm_forgotten where tenant_id = $1 limit 1', [tenantId])).length > 0;
  }

  async limitedAccounts(tenantId: string): Promise<StoredAccount[]> {
    return (await this.q(tenantId, `select * from crm_accounts where tenant_id = $1 and audience is not null`, [tenantId])).map(toAccount);
  }

  async mergedAccounts(tenantId: string, intoId: string): Promise<StoredAccount[]> {
    return (await this.q(tenantId, `select * from crm_accounts where tenant_id = $1 and merged_into = $2 order by name limit 200`, [tenantId, intoId])).map(toAccount);
  }

  async createAccount(tenantId: string, a: NewAccount): Promise<string> {
    const id = `cra-${randomUUID()}`;
    await this.q(tenantId,
      `insert into crm_accounts (id, tenant_id, name, name_key, kana, kind, status, status_by_person, owner_id, owner_by_person, industry, address,
         website, domains, referral, summary, summary_at, last_event_at, audience, phone_keys, address_keys, phone, import_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)`,
      [id, tenantId, a.name, a.nameKey, a.kana, a.kind, a.status, a.statusByPerson, a.ownerId, a.ownerByPerson, a.industry, a.address, a.website,
        a.domains, a.referral, a.summary ?? '', a.summaryAt ?? null, a.lastEventAt ?? null, a.audience ? JSON.stringify(a.audience) : null, a.phoneKeys ?? [], a.addressKeys ?? [],
        a.phone ?? '', a.importId ?? null]);
    return id;
  }

  async updateAccount(tenantId: string, id: string, patch: AccountPatch): Promise<void> {
    const params: unknown[] = [tenantId, id];
    const sets = setsOf(patch, ACCOUNT_COLUMNS, params);
    if (!sets.length) return;
    await this.q(tenantId, `update crm_accounts set ${sets.join(', ')}, updated_at = now() where tenant_id = $1 and id = $2`, params);
  }

  async getLink(tenantId: string, kind: CrmLinkKind, refId: string): Promise<CrmLink | null> {
    const r = (await this.q(tenantId, `select * from crm_links where tenant_id = $1 and kind = $2 and ref_id = $3`, [tenantId, kind, refId]))[0];
    return r ? toLink(r) : null;
  }

  async allLinks(tenantId: string): Promise<CrmLink[]> {
    return (await this.q(tenantId, `select * from crm_links where tenant_id = $1`, [tenantId])).map(toLink);
  }

  async linksOf(tenantId: string, accountId: string): Promise<CrmLink[]> {
    return (await this.q(tenantId, `select * from crm_links where tenant_id = $1 and account_id = $2 order by kind, created_at`, [tenantId, accountId])).map(toLink);
  }

  async saveLink(tenantId: string, l: CrmLink): Promise<void> {
    await this.q(tenantId,
      `insert into crm_links (tenant_id, account_id, kind, ref_id, label, reason, home_id) values ($1, $2, $3, $4, $5, $6, $2)
       on conflict (tenant_id, kind, ref_id) do update set account_id = excluded.account_id, label = excluded.label, reason = excluded.reason`,
      [tenantId, l.accountId, l.kind, l.refId, l.label.slice(0, 300), l.reason]);
  }

  async eventSourceIds(tenantId: string, source: StoredEvent['source']): Promise<Set<string>> {
    const rows = await this.q<{ source_id: string }>(tenantId,
      `select source_id from crm_events where tenant_id = $1 and source = $2 union select source_id from crm_forgotten where tenant_id = $1 and source = $2`, [tenantId, source]);
    return new Set(rows.map((r) => r.source_id));
  }

  async addEvent(tenantId: string, e: NewEvent): Promise<boolean> {
    return this.tx(tenantId, async (c) => {
      const r = await c.query(
        `insert into crm_events (id, tenant_id, account_id, deal_id, kind, at, direction, summary, source, source_id, user_id, home_id)
         select $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $3
          where not exists (select 1 from crm_forgotten where tenant_id = $2 and source = $9 and source_id = $10)
         on conflict (tenant_id, source, source_id) do nothing`,
        [`cre-${randomUUID()}`, tenantId, e.accountId, e.dealId, e.kind, e.at, e.direction, e.summary.slice(0, 2000), e.source, e.sourceId.slice(0, 300), e.userId]);
      if (!r.rowCount) return false;
      // 案内を送っただけ・満足度を聞いただけでは、最後のやり取りの日を新しくしない（疎遠になったお客様へのフォローを止めないため。第60.19.4節）
      if (CRM_ONE_WAY_EVENT_KINDS.includes(e.kind)) return true;
      await c.query(`update crm_accounts set last_event_at = greatest(coalesce(last_event_at, $3), $3), updated_at = now() where tenant_id = $1 and id = $2`,
        [tenantId, e.accountId, e.at]);
      return true;
    });
  }

  async eventsOf(tenantId: string, accountId: string, limit = 200): Promise<StoredEvent[]> {
    return (await this.q(tenantId, `select * from crm_events where tenant_id = $1 and account_id = $2 order by at desc limit $3`,
      [tenantId, accountId, Math.min(Math.max(limit, 1), 100_000)])).map(toEvent);
  }

  async eventsSince(tenantId: string, since: string): Promise<StoredEvent[]> {
    return (await this.q(tenantId, `select * from crm_events where tenant_id = $1 and created_at > $2 order by at`, [tenantId, since])).map(toEvent);
  }

  async eventStats(tenantId: string): Promise<Map<string, { last: string; count: number; users: Record<string, number> }>> {
    const rows = await this.q<{ account_id: string; user_id: string; n: number; last: unknown }>(tenantId,
      `select account_id, user_id, count(*)::int as n, max(at) as last from crm_events where tenant_id = $1 and kind not in ('outreach', 'survey_sent') group by account_id, user_id`, [tenantId]);
    const out = new Map<string, { last: string; count: number; users: Record<string, number> }>();
    for (const r of rows) {
      const s = out.get(r.account_id) ?? { last: '', count: 0, users: {} };
      const last = iso(r.last);
      if (last > s.last) s.last = last;
      s.count += r.n;
      if (r.user_id) s.users[r.user_id] = (s.users[r.user_id] ?? 0) + r.n;
      out.set(r.account_id, s);
    }
    return out;
  }

  async deleteUserEvents(tenantId: string, userId: string): Promise<number> {
    const r = await this.tx(tenantId, async (c) => c.query(`delete from crm_events where tenant_id = $1 and user_id = $2 and source in ('mail', 'calendar')`, [tenantId, userId]));
    return r.rowCount ?? 0;
  }

  async listDeals(tenantId: string, q: { accountId?: string; open?: boolean; ownerId?: string; limit?: number } = {}): Promise<StoredDeal[]> {
    const where = ['tenant_id = $1'];
    const params: unknown[] = [tenantId];
    if (q.accountId) { params.push(q.accountId); where.push(`account_id = $${params.length}`); }
    if (q.ownerId) { params.push(q.ownerId); where.push(`owner_id = $${params.length}`); }
    if (q.open === true) where.push('outcome is null');
    if (q.open === false) where.push('outcome is not null');
    params.push(Math.min(Math.max(q.limit ?? 1000, 1), ALL_DEALS));
    return (await this.q(tenantId, `select * from crm_deals where ${where.join(' and ')} order by last_activity_at desc limit $${params.length}`, params)).map(toDeal);
  }

  async getDeal(tenantId: string, id: string): Promise<StoredDeal | null> {
    const r = (await this.q(tenantId, `select * from crm_deals where tenant_id = $1 and id = $2`, [tenantId, id]))[0];
    return r ? toDeal(r) : null;
  }

  private async addStep(c: pg.PoolClient, tenantId: string, dealId: string, from: string | null, to: string, move: DealMove): Promise<void> {
    await c.query(`insert into crm_deal_steps (id, tenant_id, deal_id, from_stage, to_stage, by_kind, by_id, at) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [`crs-${randomUUID()}`, tenantId, dealId, from, to, move.by, move.byId, move.at]);
  }

  async createDeal(tenantId: string, d: NewDeal, move: DealMove): Promise<string> {
    const id = `crd-${randomUUID()}`;
    await this.tx(tenantId, async (c) => {
      await c.query(
        `insert into crm_deals (id, tenant_id, account_id, title, owner_id, stage, stage_by_person, amount, amount_estimated, amount_basis, probability,
           probability_basis, expected_on, source, outcome, lost_reason, outcome_note, competitor, revisit_on, quote_ids, order_ids, contract_ids,
           next_step, last_activity_at, closed_at, import_id, home_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $3)`,
        [id, tenantId, d.accountId, d.title.slice(0, 200), d.ownerId, d.stage, d.stageByPerson, d.amount, d.amountEstimated, d.amountBasis.slice(0, 300),
          d.probability, d.probabilityBasis.slice(0, 300), d.expectedOn, d.source.slice(0, 100), d.outcome, d.lostReason, d.outcomeNote.slice(0, 2000),
          d.competitor.slice(0, 200), d.revisitOn, d.quoteIds, d.orderIds, d.contractIds, d.nextStep.slice(0, 300), d.lastActivityAt, d.closedAt, d.importId ?? null]);
      await this.addStep(c, tenantId, id, null, d.stage, move);
    });
    return id;
  }

  async updateDeal(tenantId: string, id: string, patch: DealPatch, move?: DealMove): Promise<void> {
    if (patch.stage !== undefined && !move) throw new Error(NO_MOVE);
    const params: unknown[] = [tenantId, id];
    const sets = setsOf(patch, DEAL_COLUMNS, params);
    if (!sets.length) return;
    await this.tx(tenantId, async (c) => {
      // 前の段階を読んでから直す（2 つの直しが重なっても、動きが 1 つずつ残るように行をおさえる）
      const before = patch.stage === undefined ? null
        : (await c.query<{ stage: string }>(`select stage from crm_deals where tenant_id = $1 and id = $2 for update`, [tenantId, id])).rows[0]?.stage ?? null;
      await c.query(`update crm_deals set ${sets.join(', ')}, updated_at = now() where tenant_id = $1 and id = $2`, params);
      if (move && before !== null && patch.stage !== undefined && before !== patch.stage) await this.addStep(c, tenantId, id, before, patch.stage, move);
    });
  }

  async dealSteps(tenantId: string, dealId?: string): Promise<CrmDealStep[]> {
    return (await this.q(tenantId, `select * from crm_deal_steps where tenant_id = $1 and ($2::text is null or deal_id = $2) order by at, created_at`,
      [tenantId, dealId ?? null])).map(toStep);
  }

  async renameStages(tenantId: string, map: Record<string, string>): Promise<void> {
    if (!Object.keys(map).length) return;
    const params = [tenantId, JSON.stringify(map)];
    await this.tx(tenantId, async (c) => {
      await c.query(`update crm_deals set stage = $2::jsonb ->> stage, updated_at = now() where tenant_id = $1 and $2::jsonb ? stage`, params);
      await c.query(`update crm_deal_steps set to_stage = coalesce($2::jsonb ->> to_stage, to_stage), from_stage = coalesce($2::jsonb ->> from_stage, from_stage)
        where tenant_id = $1 and ($2::jsonb ? to_stage or $2::jsonb ? from_stage)`, params);
    });
  }

  async getStages(tenantId: string): Promise<CrmStageSet | null> {
    const r = (await this.q<{ stages: CrmStageSet['stages']; source: CrmStageSet['source']; version: number; updated_at: unknown }>(tenantId,
      `select stages, source, version, updated_at from crm_stages where tenant_id = $1`, [tenantId]))[0];
    return r ? { stages: r.stages, source: r.source, version: r.version, updatedAt: iso(r.updated_at) } : null;
  }

  async saveStages(tenantId: string, set: Omit<CrmStageSet, 'updatedAt'>): Promise<void> {
    await this.q(tenantId,
      `insert into crm_stages (tenant_id, stages, source, version) values ($1, $2, $3, $4)
       on conflict (tenant_id) do update set stages = excluded.stages, source = excluded.source, version = excluded.version, updated_at = now()`,
      [tenantId, JSON.stringify(set.stages), set.source, set.version]);
  }

  async listFollowups(tenantId: string, q: FollowupQuery = {}): Promise<StoredFollowup[]> {
    const where = ['tenant_id = $1'];
    const params: unknown[] = [tenantId];
    if (q.ownerId) { params.push(q.ownerId); where.push(`owner_id = $${params.length}`); }
    if (q.accountId) { params.push(q.accountId); where.push(`account_id = $${params.length}`); }
    if (q.open !== false) where.push('done_at is null');
    params.push(Math.min(Math.max(q.limit ?? 500, 1), 100_000));
    return (await this.q(tenantId, `select * from crm_followups where ${where.join(' and ')}
      order by (done_at is null) desc, due_on, created_at limit $${params.length}`, params)).map(toFollowup);
  }

  async getFollowup(tenantId: string, id: string): Promise<StoredFollowup | null> {
    const r = (await this.q(tenantId, `select * from crm_followups where tenant_id = $1 and id = $2`, [tenantId, id]))[0];
    return r ? toFollowup(r) : null;
  }

  async createFollowup(tenantId: string, f: NewFollowup): Promise<string | null> {
    const id = `crf-${randomUUID()}`;
    const rows = await this.q(tenantId,
      `insert into crm_followups (id, tenant_id, account_id, deal_id, title, reason, signal, due_on, owner_id, origin, needs_contact, draft, home_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $3)
       on conflict (tenant_id, signal) where done_at is null and signal <> '' do nothing returning id`,
      [id, tenantId, f.accountId, f.dealId, f.title.slice(0, 200), f.reason.slice(0, 500), f.signal.slice(0, 300), f.dueOn, f.ownerId, f.origin,
        f.needsContact, f.draft ? JSON.stringify(f.draft) : null]);
    return rows[0] ? id : null;
  }

  async updateFollowup(tenantId: string, id: string, patch: FollowupPatch): Promise<void> {
    const params: unknown[] = [tenantId, id];
    const sets = setsOf(patch, FOLLOWUP_COLUMNS, params);
    if (!sets.length) return;
    await this.q(tenantId, `update crm_followups set ${sets.join(', ')} where tenant_id = $1 and id = $2`, params);
  }

  async lastEscalatedAt(tenantId: string): Promise<string | null> {
    return isoOrNull((await this.q<{ at: unknown }>(tenantId, `select max(escalated_at) as at from crm_followups where tenant_id = $1`, [tenantId]))[0]?.at);
  }

  async followupsCreatedOn(tenantId: string, d: string): Promise<number> {
    return (await this.q<{ n: number }>(tenantId,
      `select count(*)::int as n from crm_followups where tenant_id = $1 and origin = 'ai' and (created_at at time zone 'Asia/Tokyo')::date = $2::date`,
      [tenantId, d]))[0]?.n ?? 0;
  }

  async lessons(tenantId: string, kind?: CrmLesson['kind']): Promise<CrmLesson[]> {
    return (await this.q(tenantId, `select * from crm_lessons where tenant_id = $1 and ($2::text is null or kind = $2) order by created_at`,
      [tenantId, kind ?? null])).map(toLesson);
  }

  async addLesson(tenantId: string, l: Omit<CrmLesson, 'id' | 'createdAt'>): Promise<void> {
    await this.q(tenantId,
      `insert into crm_lessons (id, tenant_id, kind, a, b, note, until_on, by_kind, by_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [`crl-${randomUUID()}`, tenantId, l.kind, l.a.slice(0, 300), l.b.slice(0, 300), l.note.slice(0, 500), l.untilOn, l.byKind, l.byId]);
  }

  async removeLessons(tenantId: string, kind: CrmLesson['kind'], a: string, b: string): Promise<void> {
    await this.q(tenantId, `delete from crm_lessons where tenant_id = $1 and kind = $2 and a = $3 and b = $4`, [tenantId, kind, a, b]);
  }

  async relations(tenantId: string): Promise<StoredRelation[]> {
    return (await this.q(tenantId, `select * from crm_relations where tenant_id = $1 order by created_at`, [tenantId])).map(toRelation);
  }

  async addRelation(tenantId: string, r: Omit<StoredRelation, 'id' | 'createdAt'>): Promise<string> {
    const id = `crr-${randomUUID()}`;
    await this.q(tenantId,
      `insert into crm_relations (id, tenant_id, account_id, other_account_id, other_name, kind, source, source_id, home_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $3)`,
      [id, tenantId, r.accountId, r.otherAccountId, r.otherName.slice(0, 200), r.kind, r.source, r.sourceId.slice(0, 300)]);
    return id;
  }

  async linkRelation(tenantId: string, id: string, otherAccountId: string): Promise<void> {
    await this.q(tenantId, `update crm_relations set other_account_id = $3 where tenant_id = $1 and id = $2`, [tenantId, id, otherAccountId]);
  }

  async removeRelation(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `delete from crm_relations where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async getMonth(tenantId: string, month: string): Promise<StoredMonth | null> {
    const r = (await this.q(tenantId, `select * from crm_months where tenant_id = $1 and month = $2`, [tenantId, month]))[0];
    return r ? toMonth(r) : null;
  }

  async saveMonth(tenantId: string, month: string, patch: Partial<Omit<StoredMonth, 'month'>>): Promise<void> {
    const json = (v: unknown) => (v == null ? null : JSON.stringify(v));
    await this.q(tenantId,
      `insert into crm_months (tenant_id, month, opening, closing, review, notified_at, expired_notified_at) values ($1, $2, $3, $4, coalesce($5, ''), $6, $7)
       on conflict (tenant_id, month) do update set opening = coalesce(excluded.opening, crm_months.opening), closing = coalesce(excluded.closing, crm_months.closing),
         review = coalesce($5, crm_months.review), notified_at = coalesce(excluded.notified_at, crm_months.notified_at),
         expired_notified_at = coalesce(excluded.expired_notified_at, crm_months.expired_notified_at), updated_at = now()`,
      [tenantId, month, json(patch.opening), json(patch.closing), patch.review ?? null, patch.notifiedAt ?? null, patch.expiredNotifiedAt ?? null]);
  }

  async listMonths(tenantId: string, limit = 60): Promise<StoredMonth[]> {
    return (await this.q(tenantId, `select * from crm_months where tenant_id = $1 order by month desc limit $2`, [tenantId, limit])).map(toMonth);
  }

  async getEvent(tenantId: string, id: string): Promise<StoredEvent | null> {
    const r = (await this.q(tenantId, `select * from crm_events where tenant_id = $1 and id = $2`, [tenantId, id]))[0];
    return r ? toEvent(r) : null;
  }

  async merge(tenantId: string, fromId: string, intoId: string): Promise<void> {
    await this.tx(tenantId, async (c) => {
      for (const t of ['crm_links', 'crm_events', 'crm_deals', 'crm_followups', 'crm_relations']) {
        await c.query(`update ${t} set account_id = $3 where tenant_id = $1 and account_id = $2`, [tenantId, fromId, intoId]);
      }
      await c.query(`update crm_accounts set merged_into = $3, updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, fromId, intoId]);
      await c.query(`update crm_accounts set merged_into = $3 where tenant_id = $1 and merged_into = $2`, [tenantId, fromId, intoId]);
      await c.query(`update crm_accounts set last_event_at = (select max(at) from crm_events where tenant_id = $1 and account_id = $2 and kind not in ('outreach', 'survey_sent')), updated_at = now()
        where tenant_id = $1 and id = $2`, [tenantId, intoId]);
    });
  }

  async unmerge(tenantId: string, id: string, fromId: string): Promise<void> {
    await this.tx(tenantId, async (c) => {
      for (const t of ['crm_links', 'crm_events', 'crm_deals', 'crm_followups', 'crm_relations']) {
        await c.query(`update ${t} set account_id = $2 where tenant_id = $1 and home_id = $2 and account_id = $3`, [tenantId, id, fromId]);
      }
      await c.query(`update crm_accounts set merged_into = null, updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, id]);
      for (const a of [id, fromId]) {
        await c.query(`update crm_accounts set last_event_at = (select max(at) from crm_events where tenant_id = $1 and account_id = $2 and kind not in ('outreach', 'survey_sent')), updated_at = now()
          where tenant_id = $1 and id = $2`, [tenantId, a]);
      }
    });
  }

  async erase(tenantId: string, what: CrmErasure): Promise<void> {
    await this.tx(tenantId, async (c) => {
      const sources = what.forget.map((f) => f.source);
      const ids = what.forget.map((f) => f.sourceId.slice(0, 300));
      const gone = await c.query<{ account_id: string }>(
        `delete from crm_events where tenant_id = $1 and (id = any($2::text[]) or (source, source_id) in (select * from unnest($3::text[], $4::text[]))) returning account_id`,
        [tenantId, what.events, sources, ids]);
      await c.query('delete from crm_followups where tenant_id = $1 and id = any($2::text[])', [tenantId, what.followups]);
      await c.query('delete from crm_links where tenant_id = $1 and (kind, ref_id) in (select * from unnest($2::text[], $3::text[]))',
        [tenantId, what.links.map((l) => l.kind), what.links.map((l) => l.refId)]);
      await c.query('delete from crm_relations where tenant_id = $1 and id = any($2::text[])', [tenantId, what.relations]);
      await c.query(`insert into crm_forgotten (tenant_id, source, source_id) select $1, s, i from unnest($2::text[], $3::text[]) as t(s, i) on conflict do nothing`, [tenantId, sources, ids]);
      await c.query(`update crm_accounts a set last_event_at = (select max(at) from crm_events e where e.tenant_id = $1 and e.account_id = a.id and e.kind not in ('outreach', 'survey_sent')), updated_at = now()
        where a.tenant_id = $1 and a.id = any($2::text[])`, [tenantId, [...new Set(gone.rows.map((r) => r.account_id))]]);
    });
  }

  async removeAccount(tenantId: string, id: string): Promise<void> {
    await this.tx(tenantId, async (c) => {
      const ids = (await c.query<{ id: string }>('select id from crm_accounts where tenant_id = $1 and (id = $2 or merged_into = $2)', [tenantId, id])).rows.map((r) => r.id);
      // 出来事・商談・フォロー・結び・関係は、お客様と一緒に消える
      await c.query('delete from crm_lessons where tenant_id = $1 and (a = any($2::text[]) or b = any($2::text[]))', [tenantId, ids]);
      await c.query('delete from crm_accounts where tenant_id = $1 and id = any($2::text[])', [tenantId, ids]);
    });
  }

  private async as<T extends pg.QueryResultRow>(who: OutreachReader, text: string, params: unknown[] = []): Promise<T[]> {
    return this.tx(who.tenantId, async (c) => {
      await c.query(`select set_config('app.user_id', $1, true)`, [who.userId]);
      return (await c.query<T>(text, params)).rows;
    });
  }

  async listOutreach(who: OutreachReader, q: { since?: string; source?: CrmOutreachSource; sourceId?: string; limit?: number } = {}): Promise<StoredOutreach[]> {
    const where = ['tenant_id = $1'];
    const params: unknown[] = [who.tenantId];
    if (q.since) { params.push(q.since); where.push(`sent_at >= $${params.length}`); }
    if (q.source) { params.push(q.source); where.push(`source = $${params.length}`); }
    if (q.sourceId) { params.push(q.sourceId); where.push(`source_id = $${params.length}`); }
    params.push(q.limit ?? 1000);
    return (await this.as(who, `select * from crm_outreach where ${where.join(' and ')} order by sent_at desc, id limit $${params.length}`, params)).map(toOutreach);
  }

  async saveOutreach(who: OutreachReader, o: NewOutreach): Promise<void> {
    await this.as(who,
      `insert into crm_outreach (id, tenant_id, source, source_id, title, sent_at, channels, advertising, shared, sender_id, mail_sent, line_sent)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       on conflict (id) do update set title = excluded.title, sent_at = excluded.sent_at, channels = excluded.channels, advertising = excluded.advertising,
         shared = excluded.shared, mail_sent = excluded.mail_sent, line_sent = excluded.line_sent`,
      [o.id, who.tenantId, o.source, o.sourceId, o.title.slice(0, 200), o.sentAt, o.channels, o.advertising, o.shared, o.senderId, o.mailSent, o.lineSent]);
  }

  async updateOutreach(who: OutreachReader, id: string, patch: OutreachPatch): Promise<void> {
    const params: unknown[] = [who.tenantId, id];
    const sets = setsOf(patch, OUTREACH_COLUMNS, params);
    if (sets.length) await this.as(who, `update crm_outreach set ${sets.join(', ')} where tenant_id = $1 and id = $2`, params);
  }

  async outreachResults(who: OutreachReader, ids: string[]): Promise<StoredOutreachResult[]> {
    if (!ids.length) return [];
    return (await this.as(who, `select * from crm_outreach_results where tenant_id = $1 and outreach_id = any($2::text[]) order by at desc, ref_id`, [who.tenantId, ids])).map(toOutreachResult);
  }

  private async putResults(c: pg.PoolClient, tenantId: string, rows: StoredOutreachResult[], onConflict: string): Promise<void> {
    if (!rows.length) return;
    await c.query(
      `insert into crm_outreach_results (tenant_id, outreach_id, kind, ref_id, account_id, at, direct, basis, judged, counted)
       select $1, x."outreachId", x.kind, x."refId", x."accountId", x.at, x.direct, x.basis, x.judged, x.counted
         from jsonb_to_recordset($2::jsonb) as x("outreachId" text, kind text, "refId" text, "accountId" text, at timestamptz, direct boolean, basis text, judged boolean, counted boolean)
       on conflict (tenant_id, outreach_id, kind, ref_id) ${onConflict}`,
      [tenantId, JSON.stringify(rows.map((r) => ({ ...r, basis: r.basis.slice(0, 300) })))]);
  }

  async addOutreachReplies(who: OutreachReader, rows: StoredOutreachResult[]): Promise<void> {
    await this.tx(who.tenantId, async (c) => {
      await c.query(`select set_config('app.user_id', $1, true)`, [who.userId]);
      await this.putResults(c, who.tenantId, rows, 'do nothing');
    });
  }

  async replaceOutreachResults(who: OutreachReader, outreachId: string, rows: StoredOutreachResult[]): Promise<void> {
    await this.tx(who.tenantId, async (c) => {
      await c.query(`select set_config('app.user_id', $1, true)`, [who.userId]);
      await c.query(`delete from crm_outreach_results where tenant_id = $1 and outreach_id = $2 and kind <> 'reply'`, [who.tenantId, outreachId]);
      await this.putResults(c, who.tenantId, rows, 'do nothing');
    });
  }

  async shareOutreach(who: OutreachReader, shared: boolean, forget = false): Promise<number> {
    return this.tx(who.tenantId, async (c) => {
      await c.query(`select set_config('app.user_id', $1, true)`, [who.userId]);
      await c.query(`update crm_outreach set shared = $3 where tenant_id = $1 and sender_id = $2 and source = 'bulk' and shared <> $3`, [who.tenantId, who.userId, shared]);
      if (!forget) return 0;
      const r = await c.query(`delete from crm_events where tenant_id = $1 and source = 'outreach'
        and split_part(source_id, ':', 1) in (select id from crm_outreach where tenant_id = $1 and sender_id = $2 and source = 'bulk')`, [who.tenantId, who.userId]);
      return r.rowCount ?? 0;
    });
  }

  async removeOutreachReplies(who: OutreachReader, refIds: string[]): Promise<void> {
    await this.as(who, `delete from crm_outreach_results where tenant_id = $1 and kind = 'reply' and ref_id = any($2::text[])`, [who.tenantId, refIds]);
  }

  async allEvents(tenantId: string): Promise<StoredEvent[]> {
    return (await this.q(tenantId, `select * from crm_events where tenant_id = $1 order by at, created_at`, [tenantId])).map(toEvent);
  }

  async addEvents(tenantId: string, events: NewEvent[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const part of chunks(events)) {
      await this.tx(tenantId, async (c) => {
        const rows = part.map((e) => ({ ...e, id: `cre-${randomUUID()}`, summary: e.summary.slice(0, 2000), sourceId: e.sourceId.slice(0, 300) }));
        const r = await c.query<{ id: string; source_id: string }>(
          `insert into crm_events (id, tenant_id, account_id, deal_id, kind, at, direction, summary, source, source_id, user_id, home_id)
           select x.id, $1, x."accountId", x."dealId", x.kind, x.at, x.direction, x.summary, x.source, x."sourceId", x."userId", x."accountId"
             from jsonb_to_recordset($2::jsonb) as x(id text, "accountId" text, "dealId" text, kind text, at timestamptz, direction text, summary text, source text, "sourceId" text, "userId" text)
            where not exists (select 1 from crm_forgotten f where f.tenant_id = $1 and f.source = x.source and f.source_id = x."sourceId")
           on conflict (tenant_id, source, source_id) do nothing returning id, source_id`, [tenantId, JSON.stringify(rows)]);
        for (const x of r.rows) out.set(x.source_id, x.id);
        await this.recount(c, tenantId, [...new Set(part.map((e) => e.accountId))]);
      });
    }
    return out;
  }

  /** お客様の最後の出来事の時刻を数え直す。 */
  private async recount(c: pg.PoolClient, tenantId: string, accountIds: string[]): Promise<void> {
    await c.query(`update crm_accounts a set last_event_at = (select max(at) from crm_events e where e.tenant_id = $1 and e.account_id = a.id and e.kind not in ('outreach', 'survey_sent')), updated_at = now()
      where a.tenant_id = $1 and a.id = any($2::text[])`, [tenantId, accountIds]);
  }

  async removeEvents(tenantId: string, ids: string[]): Promise<number> {
    let n = 0;
    for (const part of chunks(ids, 5000)) {
      await this.tx(tenantId, async (c) => {
        const r = await c.query<{ account_id: string }>('delete from crm_events where tenant_id = $1 and id = any($2::text[]) returning account_id', [tenantId, part]);
        n += r.rowCount ?? 0;
        await this.recount(c, tenantId, [...new Set(r.rows.map((x) => x.account_id))]);
      });
    }
    return n;
  }

  async removeDeal(tenantId: string, id: string): Promise<void> {
    await this.tx(tenantId, async (c) => {
      await c.query(`delete from crm_followups where tenant_id = $1 and deal_id = $2 and origin = 'ai'`, [tenantId, id]);
      await c.query('delete from crm_deals where tenant_id = $1 and id = $2', [tenantId, id]);
    });
  }

  async createImport(tenantId: string, userId: string, files: StoredImport['files']): Promise<string> {
    const id = `cri-${randomUUID()}`;
    await this.q(tenantId, 'insert into crm_imports (id, tenant_id, user_id, files) values ($1, $2, $3, $4)', [id, tenantId, userId, JSON.stringify(files)]);
    return id;
  }

  async getImport(tenantId: string, id: string): Promise<StoredImport | null> {
    const r = (await this.q(tenantId, 'select * from crm_imports where tenant_id = $1 and id = $2', [tenantId, id]))[0];
    return r ? toImport(r) : null;
  }

  async listImports(tenantId: string, limit = 20): Promise<StoredImport[]> {
    return (await this.q(tenantId, 'select * from crm_imports where tenant_id = $1 order by created_at desc limit $2', [tenantId, limit])).map(toImport);
  }

  async updateImport(tenantId: string, id: string, patch: ImportPatch): Promise<void> {
    const params: unknown[] = [tenantId, id];
    const sets = setsOf(patch, IMPORT_COLUMNS, params);
    await this.q(tenantId, `update crm_imports set ${[...sets, 'touched_at = now()'].join(', ')} where tenant_id = $1 and id = $2`, params);
  }

  async claimImport(): Promise<{ id: string; tenantId: string; state: 'running' | 'undoing' } | null> {
    const r = (await this.pool.query<{ id: string; tenant_id: string; state: 'running' | 'undoing' }>('select id, tenant_id, state from m2o_claim_crm_import()')).rows[0];
    return r ? { id: r.id, tenantId: r.tenant_id, state: r.state } : null;
  }

  async importItems(tenantId: string, importId?: string): Promise<CrmImportItem[]> {
    return (await this.q(tenantId,
      `select i.* from crm_import_items i join crm_imports m on m.id = i.import_id
        where i.tenant_id = $1 and ($2::text is null or i.import_id = $2) order by m.created_at, i.created_at`, [tenantId, importId ?? null])).map(toImportItem);
  }

  async saveImportItems(tenantId: string, items: CrmImportItem[]): Promise<void> {
    for (const part of chunks(items)) {
      await this.q(tenantId,
        `insert into crm_import_items (tenant_id, import_id, kind, source_key, ref_id, action, before_values, after_values)
         select $1, x."importId", x.kind, x."sourceKey", x."refId", x.action, nullif(x.before, 'null'::jsonb), nullif(x.after, 'null'::jsonb)
           from jsonb_to_recordset($2::jsonb) as x("importId" text, kind text, "sourceKey" text, "refId" text, action text, before jsonb, after jsonb)
         on conflict (tenant_id, import_id, kind, source_key) do update set ref_id = excluded.ref_id, action = excluded.action,
           before_values = excluded.before_values, after_values = excluded.after_values`, [tenantId, JSON.stringify(part)]);
    }
  }

  async removeImportItems(tenantId: string, importId: string, keys: { kind: CrmImportKind; sourceKey: string }[]): Promise<void> {
    for (const part of chunks(keys, 5000)) {
      await this.q(tenantId, 'delete from crm_import_items where tenant_id = $1 and import_id = $2 and (kind, source_key) in (select * from unnest($3::text[], $4::text[]))',
        [tenantId, importId, part.map((k) => k.kind), part.map((k) => k.sourceKey)]);
    }
  }

  async dropImportValues(tenantId: string, before: string): Promise<void> {
    await this.q(tenantId,
      `update crm_import_items i set before_values = null, after_values = null from crm_imports m
        where i.tenant_id = $1 and m.id = i.import_id and m.finished_at < $2 and (i.before_values is not null or i.after_values is not null)`, [tenantId, before]);
  }

  async getConsent(tenantId: string, userId: string): Promise<CrmConsentRow | null> {
    const r = (await this.q(tenantId, `select * from crm_consents where tenant_id = $1 and user_id = $2`, [tenantId, userId]))[0];
    return r ? toConsent(r) : null;
  }

  async saveConsent(tenantId: string, userId: string, choice: 'yes' | 'no'): Promise<void> {
    await this.q(tenantId,
      `insert into crm_consents (tenant_id, user_id, choice) values ($1, $2, $3)
       on conflict (tenant_id, user_id) do update set choice = excluded.choice, answered_at = now(),
         mail_cursor = case when excluded.choice = 'no' then null else crm_consents.mail_cursor end,
         calendar_cursor = case when excluded.choice = 'no' then null else crm_consents.calendar_cursor end`,
      [tenantId, userId, choice]);
  }

  async setCursor(tenantId: string, userId: string, kind: 'mail' | 'calendar', at: string): Promise<void> {
    const col = kind === 'mail' ? 'mail_cursor' : 'calendar_cursor';
    await this.q(tenantId, `update crm_consents set ${col} = $3 where tenant_id = $1 and user_id = $2`, [tenantId, userId, at]);
  }

  async consents(tenantId: string): Promise<CrmConsentRow[]> {
    return (await this.q(tenantId, `select * from crm_consents where tenant_id = $1`, [tenantId])).map(toConsent);
  }
}

/** テスト用のメモリの置き場。 */
export class MemoryCrmStore implements CrmStore {
  readonly accounts = new Map<string, StoredAccount & { tenantId: string }>();
  readonly links: (CrmLink & { tenantId: string; homeId: string })[] = [];
  readonly events: (StoredEvent & { tenantId: string; createdAt: string })[] = [];
  readonly forgotten: { tenantId: string; source: StoredEvent['source']; sourceId: string }[] = [];
  readonly deals = new Map<string, StoredDeal & { tenantId: string }>();
  readonly steps: (CrmDealStep & { tenantId: string })[] = [];
  readonly followups = new Map<string, StoredFollowup & { tenantId: string }>();
  readonly lessonRows: (CrmLesson & { tenantId: string })[] = [];
  readonly monthRows = new Map<string, StoredMonth>();
  readonly relationRows: (StoredRelation & { tenantId: string; homeId: string })[] = [];
  readonly stageSets = new Map<string, CrmStageSet>();
  readonly consentRows = new Map<string, CrmConsentRow & { tenantId: string }>();
  readonly importRows = new Map<string, StoredImport & { tenantId: string; touchedAt: string }>();
  readonly importItemRows: (CrmImportItem & { tenantId: string })[] = [];
  readonly outreachRows: (StoredOutreach & { tenantId: string })[] = [];
  private outreachLinks: (StoredOutreachResult & { tenantId: string })[] = [];
  private seq = 0;
  private readonly clock: () => Date;

  /** @param clock 今の時刻（テストで処理と同じ時計にそろえる） */
  constructor(clock: () => Date = () => new Date()) {
    this.clock = clock;
  }

  private now = () => new Date(this.clock().getTime() + this.seq++).toISOString();

  private strip<T extends { tenantId: string }>(r: T): Omit<T, 'tenantId'> {
    const { tenantId: _t, ...rest } = r;
    return structuredClone(rest);
  }

  async listAccounts(tenantId: string, q: AccountQuery = {}): Promise<StoredAccount[]> {
    const w = q.search?.trim().toLowerCase() ?? '';
    return [...this.accounts.values()].filter((a) => a.tenantId === tenantId && !a.mergedInto)
      .filter((a) => !q.status || a.status === q.status).filter((a) => !q.ownerId || a.ownerId === q.ownerId)
      .filter((a) => !w || [a.name, a.kana, ...a.domains].some((x) => x.toLowerCase().includes(w)))
      .sort((a, b) => (b.lastEventAt ?? '').localeCompare(a.lastEventAt ?? '') || b.createdAt.localeCompare(a.createdAt))
      .slice(q.offset ?? 0, (q.offset ?? 0) + (q.limit ?? 200)).map((a) => this.strip(a));
  }

  async countAccounts(tenantId: string, q: AccountQuery = {}): Promise<number> {
    return (await this.listAccounts(tenantId, { ...q, limit: Number.MAX_SAFE_INTEGER, offset: 0 })).length;
  }

  async getAccount(tenantId: string, id: string): Promise<StoredAccount | null> {
    const a = this.accounts.get(id);
    return a && a.tenantId === tenantId ? this.strip(a) : null;
  }

  async allAccounts(tenantId: string): Promise<StoredAccount[]> {
    return [...this.accounts.values()].filter((a) => a.tenantId === tenantId && !a.mergedInto).map((a) => this.strip(a));
  }

  async foldedAccounts(tenantId: string): Promise<StoredAccount[]> {
    return [...this.accounts.values()].filter((a) => a.tenantId === tenantId && a.mergedInto).map((a) => this.strip(a));
  }

  async hasForgotten(tenantId: string): Promise<boolean> {
    return this.forgotten.some((f) => f.tenantId === tenantId);
  }

  async limitedAccounts(tenantId: string): Promise<StoredAccount[]> {
    return [...this.accounts.values()].filter((a) => a.tenantId === tenantId && a.audience).map((a) => this.strip(a));
  }

  async mergedAccounts(tenantId: string, intoId: string): Promise<StoredAccount[]> {
    return [...this.accounts.values()].filter((a) => a.tenantId === tenantId && a.mergedInto === intoId).map((a) => this.strip(a));
  }

  async createAccount(tenantId: string, a: NewAccount): Promise<string> {
    const id = `cra-${randomUUID()}`;
    const at = this.now();
    this.accounts.set(id, { summary: '', summaryAt: null, lastEventAt: null, audience: null, audienceAskedAt: null, phoneKeys: [], addressKeys: [], phone: '', importId: null, ...structuredClone(a), id, tenantId, mergedInto: null, createdAt: at, updatedAt: at });
    return id;
  }

  async updateAccount(tenantId: string, id: string, patch: AccountPatch): Promise<void> {
    const a = this.accounts.get(id);
    if (!a || a.tenantId !== tenantId) return;
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (a as unknown as Record<string, unknown>)[k] = structuredClone(v);
    a.updatedAt = this.now();
  }

  async getLink(tenantId: string, kind: CrmLinkKind, refId: string): Promise<CrmLink | null> {
    const l = this.links.find((x) => x.tenantId === tenantId && x.kind === kind && x.refId === refId);
    return l ? { accountId: l.accountId, kind: l.kind, refId: l.refId, label: l.label, reason: l.reason } : null;
  }

  async allLinks(tenantId: string): Promise<CrmLink[]> {
    return this.links.filter((x) => x.tenantId === tenantId).map(({ tenantId: _t, homeId: _h, ...l }) => ({ ...l }));
  }

  async linksOf(tenantId: string, accountId: string): Promise<CrmLink[]> {
    return (await this.allLinks(tenantId)).filter((l) => l.accountId === accountId);
  }

  async saveLink(tenantId: string, l: CrmLink): Promise<void> {
    const old = this.links.find((x) => x.tenantId === tenantId && x.kind === l.kind && x.refId === l.refId);
    if (old) Object.assign(old, { accountId: l.accountId, label: l.label, reason: l.reason });
    else this.links.push({ ...l, tenantId, homeId: l.accountId });
  }

  async eventSourceIds(tenantId: string, source: StoredEvent['source']): Promise<Set<string>> {
    return new Set([...this.events, ...this.forgotten].filter((e) => e.tenantId === tenantId && e.source === source).map((e) => e.sourceId));
  }

  async addEvent(tenantId: string, e: NewEvent): Promise<boolean> {
    if ([...this.events, ...this.forgotten].some((x) => x.tenantId === tenantId && x.source === e.source && x.sourceId === e.sourceId)) return false;
    this.events.push({ ...structuredClone(e), id: `cre-${randomUUID()}`, tenantId, homeId: e.accountId, createdAt: this.now() });
    const a = this.accounts.get(e.accountId);
    if (a && !CRM_ONE_WAY_EVENT_KINDS.includes(e.kind) && (!a.lastEventAt || a.lastEventAt < e.at)) a.lastEventAt = e.at;
    return true;
  }

  async eventsOf(tenantId: string, accountId: string, limit = 200): Promise<StoredEvent[]> {
    return this.events.filter((e) => e.tenantId === tenantId && e.accountId === accountId).sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, limit).map(({ tenantId: _t, createdAt: _c, ...e }) => ({ ...e }));
  }

  async eventsSince(tenantId: string, since: string): Promise<StoredEvent[]> {
    return this.events.filter((e) => e.tenantId === tenantId && e.createdAt > since).sort((a, b) => a.at.localeCompare(b.at))
      .map(({ tenantId: _t, createdAt: _c, ...e }) => ({ ...e }));
  }

  async eventStats(tenantId: string): Promise<Map<string, { last: string; count: number; users: Record<string, number> }>> {
    const out = new Map<string, { last: string; count: number; users: Record<string, number> }>();
    for (const e of this.events.filter((x) => x.tenantId === tenantId && !CRM_ONE_WAY_EVENT_KINDS.includes(x.kind))) {
      const s = out.get(e.accountId) ?? { last: '', count: 0, users: {} };
      if (e.at > s.last) s.last = e.at;
      s.count += 1;
      if (e.userId) s.users[e.userId] = (s.users[e.userId] ?? 0) + 1;
      out.set(e.accountId, s);
    }
    return out;
  }

  async deleteUserEvents(tenantId: string, userId: string): Promise<number> {
    const before = this.events.length;
    for (let i = this.events.length - 1; i >= 0; i--) {
      const e = this.events[i]!;
      if (e.tenantId === tenantId && e.userId === userId && (e.source === 'mail' || e.source === 'calendar')) this.events.splice(i, 1);
    }
    return before - this.events.length;
  }

  async listDeals(tenantId: string, q: { accountId?: string; open?: boolean; ownerId?: string; limit?: number } = {}): Promise<StoredDeal[]> {
    return [...this.deals.values()].filter((d) => d.tenantId === tenantId)
      .filter((d) => !q.accountId || d.accountId === q.accountId).filter((d) => !q.ownerId || d.ownerId === q.ownerId)
      .filter((d) => q.open === undefined || (q.open ? d.outcome === null : d.outcome !== null))
      .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt)).slice(0, q.limit ?? 1000).map((d) => this.strip(d));
  }

  async getDeal(tenantId: string, id: string): Promise<StoredDeal | null> {
    const d = this.deals.get(id);
    return d && d.tenantId === tenantId ? this.strip(d) : null;
  }

  private addStep(tenantId: string, dealId: string, from: string | null, to: string, move: DealMove): void {
    this.steps.push({ id: `crs-${randomUUID()}`, tenantId, dealId, from, to, ...move });
  }

  async createDeal(tenantId: string, d: NewDeal, move: DealMove): Promise<string> {
    const id = `crd-${randomUUID()}`;
    const at = this.now();
    this.deals.set(id, { importId: null, ...structuredClone(d), competitorId: null, id, tenantId, homeId: d.accountId, createdAt: at, updatedAt: at });
    this.addStep(tenantId, id, null, d.stage, move);
    return id;
  }

  async updateDeal(tenantId: string, id: string, patch: DealPatch, move?: DealMove): Promise<void> {
    if (patch.stage !== undefined && !move) throw new Error(NO_MOVE);
    const d = this.deals.get(id);
    if (!d || d.tenantId !== tenantId) return;
    if (move && patch.stage !== undefined && patch.stage !== d.stage) this.addStep(tenantId, id, d.stage, patch.stage, move);
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (d as Record<string, unknown>)[k] = structuredClone(v);
    d.updatedAt = this.now();
  }

  async dealSteps(tenantId: string, dealId?: string): Promise<CrmDealStep[]> {
    return this.steps.filter((x) => x.tenantId === tenantId && (!dealId || x.dealId === dealId)).sort((a, b) => a.at.localeCompare(b.at)).map((x) => this.strip(x));
  }

  async renameStages(tenantId: string, map: Record<string, string>): Promise<void> {
    const to = (k: string) => (Object.hasOwn(map, k) ? map[k]! : k);
    for (const d of this.deals.values()) if (d.tenantId === tenantId) d.stage = to(d.stage);
    for (const x of this.steps) if (x.tenantId === tenantId) { x.to = to(x.to); x.from = x.from === null ? null : to(x.from); }
  }

  async getStages(tenantId: string): Promise<CrmStageSet | null> {
    const s = this.stageSets.get(tenantId);
    return s ? structuredClone(s) : null;
  }

  async saveStages(tenantId: string, set: Omit<CrmStageSet, 'updatedAt'>): Promise<void> {
    this.stageSets.set(tenantId, { ...structuredClone(set), updatedAt: this.now() });
  }

  async listFollowups(tenantId: string, q: FollowupQuery = {}): Promise<StoredFollowup[]> {
    return [...this.followups.values()].filter((f) => f.tenantId === tenantId)
      .filter((f) => !q.ownerId || f.ownerId === q.ownerId).filter((f) => !q.accountId || f.accountId === q.accountId)
      .filter((f) => q.open === false || !f.doneAt)
      .sort((a, b) => Number(!!a.doneAt) - Number(!!b.doneAt) || a.dueOn.localeCompare(b.dueOn) || a.createdAt.localeCompare(b.createdAt))
      .slice(0, q.limit ?? 500).map((f) => this.strip(f));
  }

  async getFollowup(tenantId: string, id: string): Promise<StoredFollowup | null> {
    const f = this.followups.get(id);
    return f && f.tenantId === tenantId ? this.strip(f) : null;
  }

  async createFollowup(tenantId: string, f: NewFollowup): Promise<string | null> {
    if (f.signal && [...this.followups.values()].some((x) => x.tenantId === tenantId && !x.doneAt && x.signal === f.signal)) return null;
    const id = `crf-${randomUUID()}`;
    this.followups.set(id, { ...structuredClone(f), id, tenantId, homeId: f.accountId, runId: null, doneAt: null, doneBy: null, notifiedAt: null, remindedAt: null, escalatedAt: null, createdAt: this.now() });
    return id;
  }

  async updateFollowup(tenantId: string, id: string, patch: FollowupPatch): Promise<void> {
    const f = this.followups.get(id);
    if (!f || f.tenantId !== tenantId) return;
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (f as Record<string, unknown>)[k] = structuredClone(v);
  }

  async lastEscalatedAt(tenantId: string): Promise<string | null> {
    return [...this.followups.values()].filter((f) => f.tenantId === tenantId && f.escalatedAt).map((f) => f.escalatedAt!).sort().at(-1) ?? null;
  }

  async followupsCreatedOn(tenantId: string, d: string): Promise<number> {
    const jst = (s: string) => new Date(Date.parse(s) + 9 * 3_600_000).toISOString().slice(0, 10);
    return [...this.followups.values()].filter((f) => f.tenantId === tenantId && f.origin === 'ai' && jst(f.createdAt) === d).length;
  }

  async lessons(tenantId: string, kind?: CrmLesson['kind']): Promise<CrmLesson[]> {
    return this.lessonRows.filter((l) => l.tenantId === tenantId && (!kind || l.kind === kind)).map((l) => this.strip(l));
  }

  async addLesson(tenantId: string, l: Omit<CrmLesson, 'id' | 'createdAt'>): Promise<void> {
    this.lessonRows.push({ ...l, id: `crl-${randomUUID()}`, tenantId, createdAt: this.now() });
  }

  async removeLessons(tenantId: string, kind: CrmLesson['kind'], a: string, b: string): Promise<void> {
    for (let i = this.lessonRows.length - 1; i >= 0; i--) {
      const l = this.lessonRows[i]!;
      if (l.tenantId === tenantId && l.kind === kind && l.a === a && l.b === b) this.lessonRows.splice(i, 1);
    }
  }

  async relations(tenantId: string): Promise<StoredRelation[]> {
    return this.relationRows.filter((r) => r.tenantId === tenantId).map(({ tenantId: _t, homeId: _h, ...r }) => ({ ...r }));
  }

  async addRelation(tenantId: string, r: Omit<StoredRelation, 'id' | 'createdAt'>): Promise<string> {
    const id = `crr-${randomUUID()}`;
    this.relationRows.push({ ...r, id, tenantId, homeId: r.accountId, createdAt: this.now() });
    return id;
  }

  async linkRelation(tenantId: string, id: string, otherAccountId: string): Promise<void> {
    for (const r of this.relationRows) if (r.tenantId === tenantId && r.id === id) r.otherAccountId = otherAccountId;
  }

  async removeRelation(tenantId: string, id: string): Promise<void> {
    const i = this.relationRows.findIndex((r) => r.tenantId === tenantId && r.id === id);
    if (i >= 0) this.relationRows.splice(i, 1);
  }

  async getMonth(tenantId: string, month: string): Promise<StoredMonth | null> {
    const m = this.monthRows.get(`${tenantId} ${month}`);
    return m ? structuredClone(m) : null;
  }

  async saveMonth(tenantId: string, month: string, patch: Partial<Omit<StoredMonth, 'month'>>): Promise<void> {
    const now = this.monthRows.get(`${tenantId} ${month}`) ?? { month, opening: null, closing: null, review: '', notifiedAt: null, expiredNotifiedAt: null };
    this.monthRows.set(`${tenantId} ${month}`, structuredClone({
      month, opening: patch.opening ?? now.opening, closing: patch.closing ?? now.closing, review: patch.review ?? now.review, notifiedAt: patch.notifiedAt ?? now.notifiedAt,
      expiredNotifiedAt: patch.expiredNotifiedAt ?? now.expiredNotifiedAt,
    }));
  }

  async listMonths(tenantId: string, limit = 60): Promise<StoredMonth[]> {
    return [...this.monthRows].filter(([k]) => k.startsWith(`${tenantId} `)).map(([, m]) => structuredClone(m)).sort((x, y) => y.month.localeCompare(x.month)).slice(0, limit);
  }

  async getEvent(tenantId: string, id: string): Promise<StoredEvent | null> {
    const e = this.events.find((x) => x.tenantId === tenantId && x.id === id);
    if (!e) return null;
    const { tenantId: _t, createdAt: _c, ...rest } = e;
    return { ...rest };
  }

  async merge(tenantId: string, fromId: string, intoId: string): Promise<void> {
    for (const r of this.relationRows) if (r.tenantId === tenantId && r.accountId === fromId) r.accountId = intoId;
    for (const l of this.links) if (l.tenantId === tenantId && l.accountId === fromId) l.accountId = intoId;
    for (const e of this.events) if (e.tenantId === tenantId && e.accountId === fromId) e.accountId = intoId;
    for (const d of this.deals.values()) if (d.tenantId === tenantId && d.accountId === fromId) d.accountId = intoId;
    for (const f of this.followups.values()) if (f.tenantId === tenantId && f.accountId === fromId) f.accountId = intoId;
    for (const a of this.accounts.values()) if (a.tenantId === tenantId && a.mergedInto === fromId) a.mergedInto = intoId;
    const from = this.accounts.get(fromId);
    if (from) from.mergedInto = intoId;
    this.recountLast(tenantId, intoId);
  }

  async unmerge(tenantId: string, id: string, fromId: string): Promise<void> {
    for (const r of this.relationRows) if (r.tenantId === tenantId && r.homeId === id && r.accountId === fromId) r.accountId = id;
    for (const l of this.links) if (l.tenantId === tenantId && l.homeId === id && l.accountId === fromId) l.accountId = id;
    for (const e of this.events) if (e.tenantId === tenantId && e.homeId === id && e.accountId === fromId) e.accountId = id;
    for (const d of this.deals.values()) if (d.tenantId === tenantId && d.homeId === id && d.accountId === fromId) d.accountId = id;
    for (const f of this.followups.values()) if (f.tenantId === tenantId && f.homeId === id && f.accountId === fromId) f.accountId = id;
    const a = this.accounts.get(id);
    if (a) a.mergedInto = null;
    this.recountLast(tenantId, id);
    this.recountLast(tenantId, fromId);
  }

  async erase(tenantId: string, what: CrmErasure): Promise<void> {
    const drop = <T extends { tenantId: string }>(list: T[], hit: (x: T) => boolean) => {
      for (let i = list.length - 1; i >= 0; i--) if (list[i]!.tenantId === tenantId && hit(list[i]!)) list.splice(i, 1);
    };
    const touched = new Set<string>();
    drop(this.events, (e) => {
      const hit = what.events.includes(e.id) || what.forget.some((f) => f.source === e.source && f.sourceId === e.sourceId);
      if (hit) touched.add(e.accountId);
      return hit;
    });
    for (const id of what.followups) if (this.followups.get(id)?.tenantId === tenantId) this.followups.delete(id);
    drop(this.links, (l) => what.links.some((x) => x.kind === l.kind && x.refId === l.refId));
    drop(this.relationRows, (r) => what.relations.includes(r.id));
    for (const f of what.forget) if (!this.forgotten.some((x) => x.tenantId === tenantId && x.source === f.source && x.sourceId === f.sourceId)) this.forgotten.push({ tenantId, ...f });
    for (const id of touched) this.recountLast(tenantId, id);
  }

  async removeAccount(tenantId: string, id: string): Promise<void> {
    const ids = [...this.accounts.values()].filter((a) => a.tenantId === tenantId && (a.id === id || a.mergedInto === id)).map((a) => a.id);
    const drop = <T extends { tenantId: string }>(list: T[], hit: (x: T) => boolean) => {
      for (let i = list.length - 1; i >= 0; i--) if (list[i]!.tenantId === tenantId && hit(list[i]!)) list.splice(i, 1);
    };
    const deals = [...this.deals.values()].filter((d) => d.tenantId === tenantId && ids.includes(d.accountId)).map((d) => d.id);
    drop(this.events, (e) => ids.includes(e.accountId));
    this.outreachLinks = this.outreachLinks.filter((r) => !(r.tenantId === tenantId && r.accountId && ids.includes(r.accountId)));
    drop(this.links, (l) => ids.includes(l.accountId));
    drop(this.relationRows, (r) => ids.includes(r.accountId) || (!!r.otherAccountId && ids.includes(r.otherAccountId)));
    drop(this.steps, (x) => deals.includes(x.dealId));
    drop(this.lessonRows, (l) => ids.includes(l.a) || ids.includes(l.b));
    for (const f of [...this.followups.values()]) if (f.tenantId === tenantId && ids.includes(f.accountId)) this.followups.delete(f.id);
    for (const d of deals) this.deals.delete(d);
    for (const a of ids) this.accounts.delete(a);
  }

  private recountLast(tenantId: string, id: string): void {
    const a = this.accounts.get(id);
    if (!a) return;
    a.lastEventAt = this.events.filter((e) => e.tenantId === tenantId && e.accountId === id && !CRM_ONE_WAY_EVENT_KINDS.includes(e.kind)).map((e) => e.at).sort().at(-1) ?? null;
  }

  /** 案内を読めるか（会社で見せるものか、本人が送ったもの。データベースの行単位の分離と同じ決まり）。 */
  private outreachFor(who: OutreachReader): (StoredOutreach & { tenantId: string })[] {
    return this.outreachRows.filter((o) => o.tenantId === who.tenantId && (o.shared || o.senderId === who.userId));
  }

  async listOutreach(who: OutreachReader, q: { since?: string; source?: CrmOutreachSource; sourceId?: string; limit?: number } = {}): Promise<StoredOutreach[]> {
    return this.outreachFor(who).filter((o) => (!q.since || o.sentAt >= q.since) && (!q.source || o.source === q.source) && (!q.sourceId || o.sourceId === q.sourceId))
      .sort((a, b) => b.sentAt.localeCompare(a.sentAt) || a.id.localeCompare(b.id)).slice(0, q.limit ?? 1000).map(({ tenantId: _t, ...o }) => structuredClone(o));
  }

  async saveOutreach(who: OutreachReader, o: NewOutreach): Promise<void> {
    const old = this.outreachRows.find((x) => x.tenantId === who.tenantId && x.id === o.id);
    if (old) Object.assign(old, structuredClone(o));
    else this.outreachRows.push({ stopped: 0, repliesCounted: false, webViews: null, lineStats: null, repliesUntil: null, countedAt: null, ...structuredClone(o), tenantId: who.tenantId });
  }

  async updateOutreach(who: OutreachReader, id: string, patch: OutreachPatch): Promise<void> {
    const o = this.outreachFor(who).find((x) => x.id === id);
    if (o) Object.assign(o, structuredClone(patch));
  }

  async outreachResults(who: OutreachReader, ids: string[]): Promise<StoredOutreachResult[]> {
    const mine = new Set(this.outreachFor(who).map((o) => o.id));
    return this.outreachLinks.filter((r) => r.tenantId === who.tenantId && ids.includes(r.outreachId) && mine.has(r.outreachId))
      .sort((a, b) => b.at.localeCompare(a.at) || a.refId.localeCompare(b.refId)).map(({ tenantId: _t, ...r }) => ({ ...r }));
  }

  async addOutreachReplies(who: OutreachReader, rows: StoredOutreachResult[]): Promise<void> {
    for (const r of rows) {
      if (this.outreachLinks.some((x) => x.tenantId === who.tenantId && x.outreachId === r.outreachId && x.kind === r.kind && x.refId === r.refId)) continue;
      this.outreachLinks.push({ ...r, tenantId: who.tenantId });
    }
  }

  async replaceOutreachResults(who: OutreachReader, outreachId: string, rows: StoredOutreachResult[]): Promise<void> {
    this.outreachLinks = this.outreachLinks.filter((r) => !(r.tenantId === who.tenantId && r.outreachId === outreachId && r.kind !== 'reply'));
    await this.addOutreachReplies(who, rows);
  }

  async shareOutreach(who: OutreachReader, shared: boolean, forget = false): Promise<number> {
    const before = this.events.length;
    for (const o of this.outreachRows.filter((x) => x.tenantId === who.tenantId && x.senderId === who.userId && x.source === 'bulk')) {
      o.shared = shared;
      if (forget) for (let i = this.events.length - 1; i >= 0; i--) if (this.events[i]!.source === 'outreach' && this.events[i]!.sourceId.startsWith(`${o.id}:`)) this.events.splice(i, 1);
    }
    return before - this.events.length;
  }

  async removeOutreachReplies(who: OutreachReader, refIds: string[]): Promise<void> {
    const mine = new Set(this.outreachFor(who).map((o) => o.id));
    this.outreachLinks = this.outreachLinks.filter((r) => !(r.tenantId === who.tenantId && r.kind === 'reply' && mine.has(r.outreachId) && refIds.includes(r.refId)));
  }

  async allEvents(tenantId: string): Promise<StoredEvent[]> {
    return this.events.filter((e) => e.tenantId === tenantId).sort((a, b) => a.at.localeCompare(b.at)).map(({ tenantId: _t, createdAt: _c, ...e }) => ({ ...e }));
  }

  async addEvents(tenantId: string, events: NewEvent[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const e of events) if (await this.addEvent(tenantId, e)) out.set(e.sourceId, this.events.at(-1)!.id);
    return out;
  }

  async removeEvents(tenantId: string, ids: string[]): Promise<number> {
    const gone = new Set(ids);
    const touched = new Set<string>();
    let n = 0;
    for (let i = this.events.length - 1; i >= 0; i--) {
      const e = this.events[i]!;
      if (e.tenantId === tenantId && gone.has(e.id)) { touched.add(e.accountId); this.events.splice(i, 1); n += 1; }
    }
    for (const id of touched) this.recountLast(tenantId, id);
    return n;
  }

  async removeDeal(tenantId: string, id: string): Promise<void> {
    if (this.deals.get(id)?.tenantId !== tenantId) return;
    this.deals.delete(id);
    for (const f of [...this.followups.values()]) if (f.tenantId === tenantId && f.dealId === id) { if (f.origin === 'ai') this.followups.delete(f.id); else f.dealId = null; }
    for (const e of this.events) if (e.tenantId === tenantId && e.dealId === id) e.dealId = null;
    for (let i = this.steps.length - 1; i >= 0; i--) if (this.steps[i]!.tenantId === tenantId && this.steps[i]!.dealId === id) this.steps.splice(i, 1);
  }

  async createImport(tenantId: string, userId: string, files: StoredImport['files']): Promise<string> {
    const id = `cri-${randomUUID()}`;
    const at = this.now();
    this.importRows.set(id, { id, tenantId, userId, files: structuredClone(files), state: 'queued', report: null, undoReport: null, error: '', tries: 0, createdAt: at, finishedAt: null, undoneAt: null, touchedAt: at });
    return id;
  }

  async getImport(tenantId: string, id: string): Promise<StoredImport | null> {
    const r = this.importRows.get(id);
    if (!r || r.tenantId !== tenantId) return null;
    const { tenantId: _t, touchedAt: _a, ...rest } = r;
    return structuredClone(rest);
  }

  async listImports(tenantId: string, limit = 20): Promise<StoredImport[]> {
    const ids = [...this.importRows.values()].filter((r) => r.tenantId === tenantId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit).map((r) => r.id);
    return (await Promise.all(ids.map((id) => this.getImport(tenantId, id)))).filter((r): r is StoredImport => !!r);
  }

  async updateImport(tenantId: string, id: string, patch: ImportPatch): Promise<void> {
    const r = this.importRows.get(id);
    if (!r || r.tenantId !== tenantId) return;
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (r as unknown as Record<string, unknown>)[k] = structuredClone(v);
    r.touchedAt = this.now();
  }

  async claimImport(): Promise<{ id: string; tenantId: string; state: 'running' | 'undoing' } | null> {
    const r = [...this.importRows.values()].filter((x) => x.state === 'queued' || x.state === 'undo_queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!r) return null;
    const state = r.state === 'queued' ? 'running' as const : 'undoing' as const;
    Object.assign(r, { state, tries: r.tries + 1, touchedAt: this.now() });
    return { id: r.id, tenantId: r.tenantId, state };
  }

  async importItems(tenantId: string, importId?: string): Promise<CrmImportItem[]> {
    const at = (id: string) => this.importRows.get(id)?.createdAt ?? '';
    return this.importItemRows.filter((i) => i.tenantId === tenantId && (!importId || i.importId === importId))
      .sort((a, b) => at(a.importId).localeCompare(at(b.importId))).map((i) => this.strip(i));
  }

  async saveImportItems(tenantId: string, items: CrmImportItem[]): Promise<void> {
    for (const i of items) {
      const old = this.importItemRows.find((x) => x.tenantId === tenantId && x.importId === i.importId && x.kind === i.kind && x.sourceKey === i.sourceKey);
      if (old) Object.assign(old, structuredClone(i)); else this.importItemRows.push({ ...structuredClone(i), tenantId });
    }
  }

  async removeImportItems(tenantId: string, importId: string, keys: { kind: CrmImportKind; sourceKey: string }[]): Promise<void> {
    const gone = new Set(keys.map((k) => `${k.kind}|${k.sourceKey}`));
    for (let i = this.importItemRows.length - 1; i >= 0; i--) {
      const x = this.importItemRows[i]!;
      if (x.tenantId === tenantId && x.importId === importId && gone.has(`${x.kind}|${x.sourceKey}`)) this.importItemRows.splice(i, 1);
    }
  }

  async dropImportValues(tenantId: string, before: string): Promise<void> {
    for (const i of this.importItemRows) {
      const m = this.importRows.get(i.importId);
      if (i.tenantId === tenantId && m?.finishedAt && m.finishedAt < before) { i.before = null; i.after = null; }
    }
  }

  async getConsent(tenantId: string, userId: string): Promise<CrmConsentRow | null> {
    const r = this.consentRows.get(`${tenantId}:${userId}`);
    return r ? this.strip(r) : null;
  }

  async saveConsent(tenantId: string, userId: string, choice: 'yes' | 'no'): Promise<void> {
    const old = this.consentRows.get(`${tenantId}:${userId}`);
    this.consentRows.set(`${tenantId}:${userId}`, {
      tenantId, userId, choice, answeredAt: this.now(),
      mailCursor: choice === 'no' ? null : old?.mailCursor ?? null, calendarCursor: choice === 'no' ? null : old?.calendarCursor ?? null,
    });
  }

  async setCursor(tenantId: string, userId: string, kind: 'mail' | 'calendar', at: string): Promise<void> {
    const r = this.consentRows.get(`${tenantId}:${userId}`);
    if (!r) return;
    if (kind === 'mail') r.mailCursor = at;
    else r.calendarCursor = at;
  }

  async consents(tenantId: string): Promise<CrmConsentRow[]> {
    return [...this.consentRows.values()].filter((r) => r.tenantId === tenantId).map((r) => this.strip(r));
  }
}
