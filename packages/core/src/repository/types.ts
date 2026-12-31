/**
 * @file 永続化層のインターフェース。取得系はすべてテナント ID を引数に取る。
 *
 * @see 仕様書 第19章 データモデル
 */

import type {
  Approval, Artifact, AuditEvent, Brief, Job, JobOrigin, Notification, Run, RunStatus, RunStep, Schedule, Session,
  StoredFile, Tenant, TenantSettings, User, UserGroup, GroupChatSpace, UserSettings, TaxCategory, CrewGuide,
} from '@m2office/shared';
import type { ConnectorDeclaration } from '../extensions/connectors.js';
import type { ToolGap } from '../tools/gaps.js';
import type { ConnectionProfile } from '../connectors/profile.js';

/**
 * 実行の絞り込み（一覧と件数で同じ条件を使う）。
 *
 * @remarks 本人が実行履歴から削除したものは、`requestedBy` で絞ったときは除く。`removed` を付ければ含める（管理者の一覧・同じ業務を 2 度始めないための確かめ）
 */
export interface RunFilter {
  requestedBy?: string; agentId?: string; status?: RunStatus; origin?: JobOrigin;
  /** この時刻から後に始まったものだけ（管理者の一覧は 1 年まで。仕様書 第19.3節） */
  since?: string;
  removed?: boolean;
}

/** 質問に答える業務の実行 1 件（{@link Repository.listAskedRuns}）。 */
export interface AskedRun {
  runId: string;
  jobId: string;
  requestedBy: string;
  /** 質問の文。無ければ空。 */
  question: string;
  status: string;
  startedAt: string;
}

/**
 * 永続化層のインターフェース。
 *
 * @remarks
 * テナント境界: 取得系はすべて `tenantId` を引数に取る。
 * 実装側では、さらにデータベースの行レベルセキュリティで二重に守る
 * （仕様書 第8.5.5節、不変則 I-2）。
 */
export interface Repository {
  /** サブドメインからテナントを解決する。見つからなければ `null`。 */
  findTenantBySubdomain(subdomain: string): Promise<Tenant | null>;
  /** ID でテナントを引く。サブドメインを持たない要求（Google からの戻りなど）で状態を確かめるのに使う。 */
  findTenantById(tenantId: string): Promise<Tenant | null>;
  findUserByEmail(tenantId: string, email: string): Promise<User | null>;
  findUserById(tenantId: string, userId: string): Promise<User | null>;
  listUsers(tenantId: string): Promise<User[]>;

  createJob(job: Job): Promise<void>;
  createRun(run: Run): Promise<void>;
  /** 実行を取得する。テナントを跨いだ取得は `null` を返す。 */
  getRun(tenantId: string, runId: string): Promise<Run | null>;
  getJob(tenantId: string, jobId: string): Promise<Job | null>;
  updateRun(run: Run): Promise<void>;
  listRuns(tenantId: string, limit: number): Promise<Run[]>;
  /**
   * 実行とジョブを組にして新しい順に返す。
   *
   * @param opts.requestedBy 指定すれば、その利用者が依頼したものに絞る
   * @param opts.agentId 指定すれば、その業務の実行に絞る（社内ナレッジ Q&A のこれまでの質問。第9.5.4節）
   * @param opts.before 指定すれば、この時刻より前に始まったものだけ（続きを読む）
   * @param opts.offset 先頭から飛ばす件数（実行履歴の画面のページ。第6.8節 原則 u14）
   * @param opts.kept 中身（依頼の入力と答え）を消していないものだけにする。中身を読む所で使う（第9.5.4節）
   */
  listRunsWithJobs(
    tenantId: string,
    opts: RunFilter & { limit: number; before?: string; offset?: number; kept?: boolean },
  ): Promise<{ run: Run; job: Job }[]>;
  /** 実行の数（一覧と同じ条件で絞れる）。画面のページを数える（第6.8節 原則 u14）。 */
  countRuns(tenantId: string, opts: RunFilter): Promise<number>;
  /** `since` から後の実行にある、業務・依頼した人・起動経路の種類（管理者の一覧の絞り込みの選択肢。仕様書 第6.6.8.2節）。 */
  runFacets(tenantId: string, since: string): Promise<{ agents: { id: string; name: string | null }[]; userIds: string[]; origins: JobOrigin[] }>;
  /**
   * 本人が実行履歴から削除する（仕様書 第6.2.4.2節）。結果・途中の記録・通知の本文・ブリーフを消し、本人の一覧に出さない。扱ったファイルの ID を返す（中身は呼び出し側が置き場から消す）。
   *
   * @remarks 承認で見せた中身は、承認した人の履歴（第6.2.5節）なので残す。書類・ナレッジ・配信など、ほかの所で使っているファイルも残す
   */
  removeRun(tenantId: string, userId: string, runId: string, at: string): Promise<string[]>;
  /** `before` より前に削除された実行の、依頼の入力を消す（仕様書 第6.2.4.2節）。消した数を返す。 */
  clearRemovedInputs(tenantId: string, before: string): Promise<number>;
  /** 終わった実行のうち、`before` より前に始まり、途中の記録をまだ消していないもの（古い順。仕様書 第19.3節）。 */
  listRunsToCompact(tenantId: string, before: string, limit: number): Promise<string[]>;
  /** 実行の途中の記録を消す。`kept` は残す段（途中の記録を落としたもの）、`removed` は消す段の ID。 */
  compactRun(tenantId: string, runId: string, kept: RunStep[], removed: string[], at: string): Promise<void>;
  /** エージェント別の実行件数・トークン・費用を集計する。 */
  usageByAgent(tenantId: string): Promise<{ agentId: string; runs: number; tokens: number; costJpy: number }[]>;
  /**
   * 実行待ちのジョブを 1 件取り出して `running` にする（ワーカー用。仕様書 第9.3節「同時に動かす数」）。
   * 動いている実行が `perTenant` 件に達している会社の分は取り出さない。動いている数の少ない会社を先にする。
   *
   * @param perTenant 1 社で同時に動かす数の上限
   * @param freshMs 生きている印がこれより古い実行は、動いている数に入れない（ミリ秒）
   */
  claimNextRun(perTenant: number, freshMs: number): Promise<Run | null>;
  /** 進めている実行に、生きている印を付ける（30 秒おき。仕様書 第9.3節）。`running` でなければ何もしない。 */
  touchRun(tenantId: string, runId: string): Promise<void>;
  /**
   * 印が `before` より古い `running` の実行を、止まったものとして `queued` に戻す（ワーカー用。仕様書 第9.3節）。
   * 戻した回数が `max` に達していたら `failed` にする。
   */
  recoverStaleRuns(before: Date, max: number): Promise<{ id: string; tenantId: string; resumed: boolean }[]>;

  appendRunStep(tenantId: string, step: RunStep): Promise<void>;
  updateRunStep(tenantId: string, step: RunStep): Promise<void>;
  listRunSteps(tenantId: string, runId: string): Promise<RunStep[]>;
  /** ステップ ID から 1 件取得する。テナントを跨いだ取得は `null` を返す。 */
  getRunStepById(tenantId: string, runStepId: string): Promise<RunStep | null>;

  createApproval(approval: Approval): Promise<void>;
  getApproval(tenantId: string, approvalId: string): Promise<Approval | null>;
  listPendingApprovals(tenantId: string): Promise<Approval[]>;
  /** 1 つの実行の承認（判断済みを含む）。実行の中身を見られる人の判定に使う（仕様書 第6.2.1節）。 */
  listRunApprovals(tenantId: string, runId: string): Promise<Approval[]>;
  /**
   * その人が判断した承認と却下（仕様書 第6.2.5節）。新しい順。自動で通過したもの・期限切れ・取り消しは含まない。
   *
   * @returns 承認と、その実行と依頼の要点（業務・依頼した人）
   */
  listDecidedApprovals(tenantId: string, userId: string, limit: number, offset?: number): Promise<DecidedApproval[]>;
  /** 本人が判断した承認の数（「判断したもの」のページを数える。仕様書 第6.8節 原則 u14）。 */
  countDecidedApprovals(tenantId: string, userId: string): Promise<number>;
  /** ファイルを上げた本人が依頼し、入力にそのファイルの ID を含む実行の承認（判断済みを含む）。利用者が上げたファイルを開ける人の判定に使う。 */
  listApprovalsForFileInput(tenantId: string, fileId: string, ownerUserId: string): Promise<Approval[]>;
  /** 指定した時刻より前から承認待ちの承認（期限切れの見回り。仕様書 第14.3.2節）。 */
  listStaleApprovals(tenantId: string, createdBefore: string): Promise<Approval[]>;
  /** 権限区画をまだ持たない（移行 138 より前に作った）承認と、その業務（第9.2.3節。ワーカーが一度だけ埋める）。`after` の ID より後を、ID の順に返す。 */
  listApprovalsWithoutCompartment(tenantId: string, after: string, limit: number): Promise<{ id: string; agentId: string; agentVersion: number }[]>;
  /** 承認の権限区画を埋める（区画に属さない業務は空の文字）。 */
  setApprovalCompartment(tenantId: string, id: string, compartment: string): Promise<void>;

  /**
   * 会社の ID の一覧（見回りのため。テナント台帳の参照）。解約済みの会社は入れない（解約した会社のメールや予定を読まない）。
   *
   * @param opts.closed 解約済みの会社も入れる。保持期間の片付けと証拠保全だけが使う（解約の後の 90 日も、古いものは消し続ける）
   */
  listTenantIds(opts?: { closed?: boolean }): Promise<string[]>;
  /** 終わった実行のうち、保持期間の処理がまだで、指定した時刻より前に終わったもの（古い順）。 */
  listRunsForRetention(tenantId: string, endedBefore: string, limit: number): Promise<Run[]>;
  /** その人が依頼した終わった実行のうち、Google 由来の中身をまだ消していないもの（連携の解除のとき）。 */
  listUserRunsForPurge(tenantId: string, userId: string): Promise<Run[]>;
  /**
   * 保持期間の処理を済ませたことを記録する。`steps` を渡せば、1 つのトランザクションでステップの中身を置き換え、
   * 承認の表示（`present`）と、その実行の通知の本文も消す。`null` なら、消すものが無かったとして記録だけする。
   */
  markRunRetention(tenantId: string, runId: string, steps: RunStep[] | null, redactedPresent: string, at: string): Promise<void>;
  /**
   * 承認を書き換える。判断（`decision`）を書くときは、**まだ判断していない承認だけ**を書き換える（2 人が同時に押したとき、後の判断で上書きしない）。
   *
   * @returns 書き換えたか（判断済みで書き換えなかったら `false`。返さない置き場は書き換えたとみなす）
   */
  updateApproval(approval: Approval): Promise<boolean | void>;

  createArtifact(artifact: Artifact): Promise<void>;
  listArtifacts(tenantId: string, runId: string): Promise<Artifact[]>;

  /**
   * 組織知識を検索し、関係の深い節を返す（仕様書 第11.7.3節）。区画外の利用者には区画内の節を返さない。
   *
   * @remarks 古い分け方で分けた知識があれば、検索の前に分け直す（第11.7.5節）。
   */
  searchKnowledge(
    tenantId: string,
    query: string,
    /** 探してよい区画（1 つか、いくつか。`null` なら区画の無い知識だけ）。区画の無い知識はいつも探す。 */
    compartment: string | readonly string[] | null,
    /** 秘書が考えた言い換え（第11.7.7.0節）。登録した言い換えと同じように効かせる。 */
    extraSynonyms?: readonly (readonly string[])[],
    opts?: KnowledgeSearchOptions,
  ): Promise<KnowledgeSearchResult>;

  /** 埋め込みを待つ節（まだ作っていない・やり直しの時刻を過ぎたもの。古い順。第11.7.6.1節）。pgvector が無ければ空。 */
  knowledgeEmbedPending(tenantId: string, limit: number): Promise<KnowledgeEmbedItem[]>;
  /** 作った埋め込みを保存する。 */
  saveKnowledgeEmbeddings(tenantId: string, rows: { itemId: string; ordinal: number; vector: number[] }[], model: string): Promise<void>;
  /** 埋め込みに失敗した節に、やり直しの時刻を付ける（5 回で諦め、言葉の検索だけで見つかる）。 */
  failKnowledgeEmbeddings(tenantId: string, keys: { itemId: string; ordinal: number }[], retryAt: string): Promise<void>;
  /** ほかのモデルで作った埋め込みを、作り直しの待ちに戻す（モデルを替えたとき）。戻した数を返す。 */
  resetKnowledgeEmbeddings(tenantId: string, model: string, limit: number): Promise<number>;
  /** 意味での検索の準備の状況。 */
  knowledgeEmbedStatus(tenantId: string): Promise<KnowledgeEmbedStatus>;

  /** 本人宛の通知を保存する。宛先の決定はツール側で行う。 */
  createNotification(n: Notification): Promise<void>;
  /**
   * 本人の通知を新しい順に返す。他人の通知は返さない。
   *
   * @param offset 先頭から飛ばす件数（お知らせの画面のページ。仕様書 第6.5.5節）。既定は 0
   */
  listNotifications(tenantId: string, userId: string, limit: number, offset?: number): Promise<Notification[]>;
  /**
   * 本人の通知の数（すべてと、未読のすべて。仕様書 第6.5.5節）。
   *
   * @remarks 一覧の件数の上限に関係なく数える。メニューの件数と秘書の言う数をそろえ、お知らせの画面のページを数えるため
   * （2026-11-17 に、一覧の 50 件の中だけを数えて 46、秘書は 86 と言った）
   */
  countNotifications(tenantId: string, userId: string): Promise<{ total: number; unread: number }>;
  /** ブリーフの本文を残す（同じ実行なら上書き。第9.5.5.1.2節）。 */
  saveBrief(tenantId: string, userId: string, b: Brief): Promise<void>;
  /**
   * 本人のブリーフを新しい順に返す（本文は省く）。
   *
   * @param before この時刻より前のもの（続きを読むとき）
   */
  listBriefs(tenantId: string, userId: string, agentId: string, opts: { before?: string; limit: number }): Promise<Brief[]>;
  /** 本人のブリーフ 1 件（本文つき）。本人のものでなければ `null`。 */
  getBrief(tenantId: string, userId: string, runId: string): Promise<Brief | null>;
  /** 本人のブリーフ 1 件を消す。消せたら `true`。 */
  deleteBrief(tenantId: string, userId: string, runId: string): Promise<boolean>;
  /** 本人のブリーフをすべて消す（Google の連携の解除・データの削除の求め）。消した数を返す。 */
  deleteUserBriefs(tenantId: string, userId: string): Promise<number>;
  /**
   * まだ控えを届けていない通知（仕様書 第6.5.5.2節）。古い順に返す。
   *
   * @param limit 1 回の見回りで扱う数
   */
  listUndeliveredNotifications(tenantId: string, limit: number): Promise<Notification[]>;
  /**
   * 控えの届け先と結果を記録する。
   *
   * @param deliveredAt 届け終えた時刻。`null` なら次の見回りでもう一度試す
   * @param note 届け先、または送れなかった理由
   */
  markNotificationDelivered(
    tenantId: string, id: string, deliveredAt: string | null, note: string,
  ): Promise<void>;
  /** 既読にする。本人の通知でなければ `false`。 */
  markNotificationRead(tenantId: string, userId: string, id: string): Promise<boolean>;
  /**
   * 本人の通知を消す（仕様書 第6.5.5節）。ほかの人の通知は消さない。
   *
   * @returns 消した数
   */
  deleteNotifications(tenantId: string, userId: string, ids: string[]): Promise<number>;

  createSchedule(s: Schedule): Promise<void>;
  /** 利用者の定時実行を返す。`userId` が `null` ならテナント全体。 */
  listSchedules(tenantId: string, userId: string | null): Promise<Schedule[]>;
  getSchedule(tenantId: string, id: string): Promise<Schedule | null>;
  updateSchedule(s: Schedule): Promise<void>;
  /** 定時実行を消す。消したら `true`（仕様書 第6.1.7節）。動いている実行は止めない。 */
  deleteSchedule(tenantId: string, id: string): Promise<boolean>;
  /**
   * 実行時刻を過ぎた定時実行を 1 件確保し、次回の時刻を進める（ワーカー用）。
   *
   * @param now 現在時刻
   * @param computeNext 次回の実行時刻を求める関数
   * @returns 確保した定時実行（次回時刻を進める前の値）。無ければ `null`
   *
   * @remarks
   * ワーカーを複数動かしても同じ回を二重に起動しない。
   */
  claimDueSchedule(now: Date, computeNext: (s: Schedule) => string): Promise<Schedule | null>;

  createSession(s: Session): Promise<void>;
  /** 有効なログイン状態を返す。失効・期限切れは `null`。 */
  findActiveSession(tenantId: string, id: string, now: Date): Promise<Session | null>;
  touchSession(tenantId: string, id: string, now: Date): Promise<void>;
  revokeSession(tenantId: string, id: string, now: Date): Promise<void>;

  /** 会社の設定を返す。未保存の区分は既定値で補う。 */
  getTenantSettings(tenantId: string): Promise<TenantSettings>;
  /** 会社の設定の 1 区分を保存する。 */
  saveTenantSettings<K extends keyof TenantSettings>(
    tenantId: string, section: K, value: TenantSettings[K], updatedBy: string,
  ): Promise<void>;

  /** 本人の設定を返す。未保存の区分は既定値で補う。 */
  getUserSettings(tenantId: string, userId: string): Promise<UserSettings>;
  /**
   * 会社の全員の、秘書の設定（名前・アバター）を返す（仕様書 第6.7.4.4節）。未保存の人は含めない。
   *
   * @remarks ダッシュボードで本人と秘書を 1 組にして並べるために使う。1 人ずつ引くと、更新のたびに人数ぶん問い合わせるため
   */
  listSecretarySettings(tenantId: string): Promise<Map<string, UserSettings['secretary']>>;

  /**
   * 会話ログを 1 往復ぶん残す（仕様書 第11.9.4.1節）。
   *
   * @remarks 本人が「会話を残す」を切っている場合、呼び出し側が呼ばない。
   */
  appendConversation(c: Conversation): Promise<void>;
  /**
   * 本人の会話ログ（新しい順）。本人以外に渡さない（不変則 I-10）。
   *
   * @param query 語句。空なら絞り込まない
   */
  listConversations(
    tenantId: string, userId: string, opts: { query?: string; limit: number; offset?: number },
  ): Promise<Conversation[]>;
  /** 本人の会話の数（語句で絞れる）。会話ログの画面のページを数える（仕様書 第6.8節 原則 u14）。 */
  countConversations(tenantId: string, userId: string, query?: string): Promise<number>;
  /** 1 件を消す。本人のものでなければ消さず `false`。 */
  deleteConversation(tenantId: string, userId: string, id: string): Promise<boolean>;
  /**
   * 本人の会話を消す。
   *
   * @param since この時刻より後のものだけを消す（「この会話は残さないで」）。省略ならすべて
   */
  clearConversations(tenantId: string, userId: string, since?: string): Promise<number>;
  /** 直近の会話に、そこから始まった実行を結び付ける（評価を引くため。第11.9.5節 第 4 項）。 */
  linkConversationRun(tenantId: string, userId: string, runId: string, since: string): Promise<void>;
  /** 保持期間（4 週）を過ぎた逐語を消す。テナントを横断して呼ぶ（第11.9.6節）。 */
  deleteConversationsBefore(tenantId: string, before: string): Promise<number>;

  /** ある日の会話（要約と候補を作るために読む。仕様書 第11.5.2節）。 */
  listConversationsOfDay(tenantId: string, userId: string, day: { from: string; to: string }): Promise<Conversation[]>;
  /**
   * 本人が秘書と話した日（日本時間の `YYYY-MM-DD`。新しい順）。1 週間の記憶の「使った日の 7 日分」を決める（仕様書 第10.7.4.1節、Q-363）。
   *
   * @param since この時刻より後のやり取りだけを見る
   */
  listConversationDays?(tenantId: string, userId: string, since: string): Promise<string[]>;
  /**
   * 期間のやり取りを古い順に返す。依頼と答えは `chars` 字に切って返す（1 週間の記憶に使う。仕様書 第10.7.4.1節）。
   */
  listConversationsBetween?(tenantId: string, userId: string, from: string, to: string, chars: number): Promise<Conversation[]>;
  /** 会話ログを持つ利用者の ID（その日ぶん）。 */
  listConversationUserIds(tenantId: string, day: { from: string; to: string }): Promise<string[]>;
  /** 会話を 1 往復読む。本人が消していれば `null`。 */
  getConversation(tenantId: string, id: string): Promise<Conversation | null>;

  /**
   * 次に処理する業務と秘書のイベントを 1 件確保する（仕様書 第10.13節、ADR-0039）。
   *
   * @remarks 会社をまたいで見るのはデータベースの関数だけ。確保すると 2 分間はほかのワーカーに渡らない
   */
  claimAgentEvent(): Promise<{ id: string; tenantId: string } | null>;
  getAgentEvent(tenantId: string, id: string): Promise<AgentEvent | null>;
  /** 処理を終える。`error` があれば処理済みにせず、理由を残す（確保の期限のあとにやり直す）。 */
  finishAgentEvent(tenantId: string, id: string, error: string | null): Promise<void>;
  /** 処理済みで、指定の時刻より古いイベントを消す。消した数を返す。 */
  purgeAgentEvents(tenantId: string, before: string): Promise<number>;

  /** 段取りを作る（仕様書 第10.14節）。作るとデータベースがイベント `plan.requested` を書く。 */
  createPlan(p: Plan): Promise<void>;
  getPlan(tenantId: string, id: string): Promise<Plan | null>;
  /** 本人の、まだ終わっていない段取り（新しい順）。 */
  listActivePlans(tenantId: string, userId: string): Promise<Plan[]>;
  /**
   * 段取りを書き換える。`waiting_input` から `running` にするとイベント `plan.resumed` が書かれる。
   *
   * @remarks 取りやめた段取りは書き換えない（読んでから書くまでの間に本人が取りやめたとき、動いている状態に戻さないため）。段も同じ
   */
  updatePlan(p: Plan): Promise<void>;
  createPlanSteps(steps: PlanStep[]): Promise<void>;
  listPlanSteps(tenantId: string, planId: string): Promise<PlanStep[]>;
  getPlanStep(tenantId: string, id: string): Promise<PlanStep | null>;
  updatePlanStep(step: PlanStep): Promise<void>;
  /** その日の会話の要約を保存する（長期に持つ。第11.9.6節）。 */
  saveConversationDigest(d: ConversationDigest): Promise<void>;
  /** 本人の会話の要約（新しい順）。 */
  listConversationDigests(tenantId: string, userId: string, limit: number): Promise<ConversationDigest[]>;

  /** 記憶の候補（第11.5.2節）。`status` で絞る。 */
  listMemoryCandidates(tenantId: string, userId: string, status: 'pending' | 'dismissed'): Promise<MemoryCandidate[]>;
  createMemoryCandidate(c: MemoryCandidate): Promise<void>;
  /** 候補の判断を記録する。採ったものは呼び出し側が記憶にしてから消す。 */
  updateMemoryCandidate(tenantId: string, userId: string, id: string, status: 'dismissed'): Promise<boolean>;
  deleteMemoryCandidate(tenantId: string, userId: string, id: string): Promise<MemoryCandidate | null>;

  /** 昇華の提案を作る（仕様書 第11.3.1節）。 */
  createPromotion(p: Promotion): Promise<void>;
  /** 会社の昇華の提案。`status` で絞る（組織の承認待ちの一覧などに使う）。 */
  listPromotions(tenantId: string, opts: { status?: Promotion['status']; userId?: string }): Promise<Promotion[]>;
  getPromotion(tenantId: string, id: string): Promise<Promotion | null>;
  updatePromotion(p: Promotion): Promise<void>;

  /**
   * 本人の個人記憶（使っているものだけ。新しい順。仕様書 第11.5.1節）。本人以外に渡さない。
   *
   * @remarks 取り次ぎの好み（`routing`）は含めない（事実や好みとして答えの材料に混ぜないため）。取り次ぎの好みは {@link Repository.listRoutingMemories}
   */
  listMemories(tenantId: string, userId: string): Promise<Memory[]>;
  /**
   * 本人の取り次ぎの好み（使っているものだけ。新しい順。第11.13.7節）。
   *
   * @param limit 秘書が業務を選ぶときは新しい 200 件（既定）。記憶の画面は `null` ですべて（見て、直して、消せるように。第6.8節 原則 u14）
   */
  listRoutingMemories(tenantId: string, userId: string, limit?: number | null): Promise<Memory[]>;
  /**
   * 道具の足りなさを、今日（日本時間）の回数に足す（仕様書 第54.4.8節「磨き方」）。あわせて、保存期間を過ぎたその会社の分を消す。
   *
   * @remarks 名前と種類と回数だけ。頼みの文・引数・結果は渡さない。無い永続化層（自動テストの見本など）では数えない
   */
  addToolGaps?(tenantId: string, gaps: readonly ToolGap[]): Promise<void>;
  /** 週ごとの直しの数と頼んだ数を足す（第11.13.7節「数える」。種類は `conversation`・`remake`・`reject`・`reroute`・`requests`）。 */
  addLearningCount(tenantId: string, userId: string, week: string, kind: string, n: number): Promise<void>;
  /** 週ごとの直しの数と頼んだ数（`since` の週から。新しい週から）。 */
  learningCounts(tenantId: string, userId: string, since: string): Promise<{ week: string; kind: string; count: number }[]>;
  /**
   * 取り消しと頼み直しを 1 回数える（第11.13.7節「取り次ぎの学び」）。
   *
   * @returns 同じ言い方と業務の、これまでの回数（今回を含む）
   */
  noteReroute(tenantId: string, userId: string, phraseKey: string, phrase: string, agentId: string, at: string): Promise<number>;
  /** 取り次ぎの好みとして覚えた後に、数えていたものを消す。 */
  clearReroute(tenantId: string, userId: string, phraseKey: string, agentId: string): Promise<void>;
  /** 本人の記憶のうち、整理でしまったもの（新しい順。第11.11.4節）。 */
  listArchivedMemories(tenantId: string, userId: string): Promise<Memory[]>;
  /**
   * 記憶をしまう・戻す（第11.11.4節）。本人のものでなければ変えず `false` を返す。
   *
   * @param reason しまう理由（`merged`・`stale`・`unused`）。戻すときは `null`
   */
  setMemoryStatus(tenantId: string, userId: string, id: string, status: 'active' | 'archived', reason: string | null, mergedInto: string | null, at: string): Promise<boolean>;
  /** 会話の材料に使った記憶の、使った日を記録する（第11.11.4節「使われないもの」）。 */
  touchMemories(tenantId: string, userId: string, ids: string[], at: string): Promise<void>;
  /** 記憶を持っている利用者（週 1 回の整理の対象）。 */
  listMemoryOwners(tenantId: string): Promise<string[]>;
  /** しまってから指定の日時より前の記憶を消す。消した数を返す。 */
  purgeArchivedMemories(tenantId: string, before: string): Promise<number>;
  createMemory(memory: Memory): Promise<void>;
  /** 1 件を消す。本人のものでなければ消さず `false` を返す。 */
  deleteMemory(tenantId: string, userId: string, id: string): Promise<boolean>;
  /**
   * 1 件の文を本人が直す（仕様書 第11.5.2節）。きっかけは本人の指示（`secretary`）に改める。
   * 本人のものでなければ直さず `false` を返す。
   */
  updateMemory(tenantId: string, userId: string, id: string, text: string): Promise<boolean>;
  /** 本人の記憶をすべて消す。本人の像も消す（第11.13.1節）。 */
  clearMemories(tenantId: string, userId: string): Promise<number>;
  /**
   * 埋め込みを待つ記憶と会話の要約（第11.13.4節）。記憶を先に、足りなければ要約で埋める。埋め込みの列が無ければ空。
   *
   * @remarks 要約の `id` は日付（`YYYY-MM-DD`）。権限区画の印の付いた要約は返さない
   */
  memoryEmbedPending(tenantId: string, limit: number): Promise<MemoryEmbedItem[]>;
  saveMemoryEmbeddings(tenantId: string, rows: (Pick<MemoryEmbedItem, 'kind' | 'id' | 'userId'> & { vector: number[] })[], model: string): Promise<void>;
  /** 埋め込めなかったものの失敗を数え、`retryAt` まで待たせる（5 回で諦める）。 */
  failMemoryEmbeddings(tenantId: string, keys: Pick<MemoryEmbedItem, 'kind' | 'id' | 'userId'>[], retryAt: string): Promise<void>;
  /** ほかのモデルで作った埋め込みを、作り直しの待ちに戻す（`limit` 件まで）。戻した数 */
  resetMemoryEmbeddings(tenantId: string, model: string, limit: number): Promise<number>;
  /** 本人の覚えていることを、依頼の埋め込みに近い順に（同じモデルで作ったものだけ）。使えなければ `null` */
  searchMemoriesByMeaning(tenantId: string, userId: string, vector: number[], model: string, limit: number): Promise<{ id: string; similarity: number }[] | null>;
  /** 本人の会話の要約を、依頼の埋め込みに近い順に（権限区画の印の付いていないものだけ）。使えなければ `null` */
  searchDigestsByMeaning(tenantId: string, userId: string, vector: number[], model: string, limit: number): Promise<{ day: string; similarity: number }[] | null>;
  /** 秘書が学んだ会社の知識の、確かめた人の数を 1 つ増やす（第11.13.6節）。 */
  confirmKnowledge(tenantId: string, id: string): Promise<void>;
  /** 本人の案件ノート（第11.13.5節）。`status` が無ければ進んでいるものだけ。最後に動いた日の新しい順。 */
  listCaseNotes(tenantId: string, userId: string, opts?: { status?: 'open' | 'closed' | 'all'; limit?: number; offset?: number }): Promise<CaseNote[]>;
  /** 本人の案件ノートの数（記憶の画面のページを数える。仕様書 第6.8節 原則 u14）。 */
  countCaseNotes(tenantId: string, userId: string, status?: 'open' | 'closed' | 'all'): Promise<number>;
  /** 案件ノートを置く（同じ ID は書き換える）。 */
  saveCaseNote(note: CaseNote): Promise<void>;
  /** 本人の案件ノートを 1 つ消す。本人のものでなければ `false`。 */
  deleteCaseNote(tenantId: string, userId: string, id: string): Promise<boolean>;
  /** 最後に動いた日が `before` より前の、進んでいる案件を終える。終えた数。 */
  closeIdleCaseNotes(tenantId: string, userId: string, before: string, at: string): Promise<number>;
  /** 終えてから `before` より前の案件ノートを消す（会社の全員分）。消した数。 */
  purgeClosedCaseNotes(tenantId: string, before: string): Promise<number>;
  /** 本人の案件ノートを最後に作った時刻。 */
  getCaseNoteRun(tenantId: string, userId: string): Promise<string | null>;
  setCaseNoteRun(tenantId: string, userId: string, at: string): Promise<void>;
  /** 本人の像（秘書がまとめた本人についての文。第11.13.1節）。本人以外に渡さない。 */
  getUserProfile(tenantId: string, userId: string): Promise<UserProfile | null>;
  /** 本人の像を置く（作り直す印は外す）。 */
  saveUserProfile(profile: UserProfile): Promise<void>;
  /** 本人の像に作り直す印を付ける（本人が記憶を直した・消したとき）。 */
  markUserProfileStale(tenantId: string, userId: string): Promise<void>;
  deleteUserProfile(tenantId: string, userId: string): Promise<void>;
  saveUserSettings<K extends keyof UserSettings>(
    tenantId: string, userId: string, section: K, value: UserSettings[K],
  ): Promise<void>;
  /** 本人の有効なログイン状態の一覧（第6.5.8節）。 */
  listSessions(tenantId: string, userId: string, now: Date): Promise<Session[]>;
  /** 本人の実行件数と費用（期間内）。 */
  usageForUser(tenantId: string, userId: string, since: string): Promise<{ runs: number; costJpy: number }>;
  /** 本人が所属する権限区画の名前。 */
  /** 本人が入れる権限区画の名前。個別の割当と、割り当てたグループへの所属の両方を含む（第16.7.5節）。 */
  listUserCompartments(tenantId: string, userId: string): Promise<string[]>;

  /** 会社が導入した拡張機能（仕様書 第12.9.3節）。 */
  listInstalledExtensions(tenantId: string): Promise<InstalledExtension[]>;
  /**
   * 管理者が個別に止めたコネクタのツール（仕様書 第6.6.3.1節）。
   *
   * @remarks 止めたものだけが返る。載っていないツールは有効である。
   */
  listDisabledConnectorTools(tenantId: string): Promise<DisabledConnectorTool[]>;
  /** 会社の接続（コネクタ。MCP サーバ。仕様書 第12.11節、ADR-0037）。ID の順。 */
  listConnections(tenantId: string): Promise<TenantConnection[]>;
  /** 会社の接続を登録する・書き換える（ID が同じなら置き換える）。 */
  saveConnection(c: TenantConnection): Promise<void>;
  /** 会社の接続を消す。無ければ `false`。認証情報と利用者ごとの認可も一緒に消える。 */
  deleteConnection(tenantId: string, id: string): Promise<boolean>;
  /** 会社の接続の認証情報（仕様書 第12.11.6節）。無ければ `null`。 */
  getConnectionSecret(tenantId: string, connectionId: string): Promise<ConnectionSecret | null>;
  saveConnectionSecret(s: ConnectionSecret): Promise<void>;
  /** 利用者の接続の認可。無ければ `null`。 */
  getUserConnection(tenantId: string, userId: string, connectionId: string): Promise<UserConnection | null>;
  /** 接続の認可の一覧。`userId` を渡せばその人のもの、`connectionId` を渡せばその接続のものだけ。 */
  listUserConnections(tenantId: string, filter?: { userId?: string; connectionId?: string }): Promise<UserConnection[]>;
  saveUserConnection(c: UserConnection): Promise<void>;
  /** 利用者の接続の認可を消す。無ければ `false`。 */
  deleteUserConnection(tenantId: string, userId: string, connectionId: string): Promise<boolean>;
  /** その接続の全員の認可を消す（クライアント ID を替えたとき。第12.11.6.2節）。消した数を返す。 */
  deleteUserConnectionsFor(tenantId: string, connectionId: string): Promise<number>;
  /**
   * 調べものの結果を伝えたことを記録する（仕様書 第10.11.7節「持ち越し」）。
   *
   * @returns **この呼び出しで記録できたら `true`**。すでに誰かが記録していれば `false`
   * @remarks
   * 伝える前に呼び、`true` のときだけ伝える。
   * 画面と音声の両方から伝えうるため、これで二度伝えることを防ぐ。
   */
  claimLookupDelivery(tenantId: string, runId: string): Promise<boolean>;
  /** すでに伝えた調べものの実行の ID（仕様書 第10.11.7節）。 */
  listToldLookups(tenantId: string, runIds: string[]): Promise<string[]>;
  /**
   * 本人のアバター。本人が入れた画像（第6.5.1.2節）を先に、無ければ Google のプロフィール写真（第6.5.1.1節）を返す。
   *
   * @returns どちらも無ければ `null`。`source` でどちらかが分かる
   */
  getUserPhoto(tenantId: string, userId: string): Promise<UserPhoto | null>;
  /** Google のプロフィール写真を上書きする。1 人 1 枚で、古い写真は残さない。本人が入れた画像には触れない。 */
  saveUserPhoto(photo: Omit<UserPhoto, 'source'>): Promise<void>;
  /** 本人が入れたアバターを上書きする（第6.5.1.2節）。1 人 1 枚で、古いものは残さない。 */
  saveUploadedUserPhoto(photo: Omit<UserPhoto, 'source'>): Promise<void>;
  /** 本人が入れたアバターを消す（Google の写真に戻る）。消したら `true`。 */
  deleteUploadedUserPhoto(tenantId: string, userId: string): Promise<boolean>;
  /**
   * 写真を持っている人と、取り込んだ時刻（仕様書 第6.7.4.4節）。画像そのものは読まない。
   *
   * @returns 利用者の ID → 取り込んだ時刻（本人が入れた画像があれば、その時刻）。画面の URL に添え、入れ直したら読み直させる
   */
  listUserPhotoStamps(tenantId: string): Promise<Map<string, string>>;
  /**
   * 同じ依頼で動いている調べものを探す（仕様書 第10.11.4節）。
   *
   * @returns 動いていればその実行の ID。無ければ `null`
   * @remarks
   * 同じ依頼を二度起こさないために使う。推論は結果が返らないと
   * 「まだ実行できていない」と解釈して同じ依頼を繰り返す性質がある。
   */
  findActiveJobByInput(
    tenantId: string, userId: string, agentId: string, key: string, value: string,
  ): Promise<string | null>;
  /**
   * 秘書に渡しただけのファイルを消す（仕様書 第10.10.5節）。
   *
   * @param before この時刻より前に上げたものを消す
   * @returns 消したファイルの ID。呼び出し側が実体も消す
   *
   * @remarks
   * **どの依頼の入力にも使われていないもの**だけを消す。
   * 1 つのファイルは複数の実行で使われうるため、実行との 1 対 1 の紐づけは持たない。
   * **秘書のアバターに使っている画像も消さない**（仕様書 第10.10.5節）。
   */
  deleteLooseUploadsBefore(tenantId: string, before: string): Promise<string[]>;
  /**
   * コネクタのツールを 1 つ、有効または無効にする。
   *
   * @param by 決めた管理者。監査のために残す
   */
  setConnectorToolEnabled(
    tenantId: string, connectorId: string, toolName: string, enabled: boolean, by: string,
  ): Promise<void>;
  installExtension(record: InstalledExtension): Promise<void>;
  /** 導入をやめる。導入していなければ `false`。 */
  uninstallExtension(tenantId: string, extensionId: string): Promise<boolean>;
  /** 権限区画と、その割当（グループと個人）。管理者ページで使う。無効な区画も含む。 */
  listCompartmentAssignments(tenantId: string): Promise<CompartmentAssignment[]>;
  /** 権限区画を作る。名前は会社の中で重ならない。 */
  createCompartment(c: { id: string; tenantId: string; name: string; description: string }): Promise<void>;
  /**
   * 区画を使うか（仕様書 第16.3.6.1節）。無効の間は誰も区画に入れない。
   *
   * @returns 変えられたら `true`。区画が無ければ `false`
   */
  setCompartmentEnabled(tenantId: string, compartmentId: string, enabled: boolean): Promise<boolean>;
  /**
   * 区画を消す（割当も消える）。
   *
   * @remarks 区画に属する知識・業務が残っていないことは、呼び出し側が先に確かめる（第16.3.6.1節）。
   */
  deleteCompartment(tenantId: string, compartmentId: string): Promise<boolean>;
  /** その区画に属する組織知識の数（削除してよいかの判断に使う）。 */
  countKnowledgeInCompartment(tenantId: string, compartment: string): Promise<number>;
  /** 権限区画の割当を丸ごと置き換える。その会社のグループと利用者だけを入れる。 */
  setCompartmentAssignment(
    tenantId: string, compartmentId: string, a: { groups: string[]; users: string[] }, assignedBy: string,
  ): Promise<void>;
  /** 会社の接続の設定（仕様書 第14.3.3節）。秘密の値は暗号化されたまま返す。無ければ `null`。 */
  getTenantCredential(tenantId: string, kind: CredentialKind): Promise<TenantCredential | null>;
  saveTenantCredential(c: TenantCredential): Promise<void>;
  deleteTenantCredential(tenantId: string, kind: CredentialKind): Promise<boolean>;
  /** 利用者の Google の接続。無ければ `null`。 */
  getGoogleConnection(tenantId: string, userId: string): Promise<GoogleConnection | null>;
  /** 会社の全員の Google の接続（管理者の一覧に使う。トークンは画面に出さない）。 */
  listGoogleConnections(tenantId: string): Promise<GoogleConnection[]>;
  saveGoogleConnection(c: GoogleConnection): Promise<void>;
  deleteGoogleConnection(tenantId: string, userId: string): Promise<boolean>;
  /**
   * 指定したリフレッシュ トークン（暗号化したもの）のままなら、本人の Google 接続を消す（仕様書 第6.5.2.1節 経路 2・3）。
   *
   * @remarks 取り直しに失敗したあとで本人が接続し直していれば、新しい接続は消さない
   * @returns 消したら `true`
   */
  deleteGoogleConnectionIf(tenantId: string, userId: string, refreshTokenEnc: string): Promise<boolean>;
  /** 会社のグループ（仕様書 第16.7節）。所属する人の ID を含む。名前の順。 */
  listGroups(tenantId: string): Promise<UserGroup[]>;
  /** グループを作る、または名前と説明を変える。 */
  saveGroup(group: Omit<UserGroup, 'memberIds'>): Promise<void>;
  /** グループを消す。所属も消える。無ければ `false`。そのグループのチーム記憶は、会社の全員に開かずにしまう（第11.14.3節）。 */
  deleteGroup(tenantId: string, groupId: string): Promise<boolean>;
  /** グループに合う Chat のスペースを覚える・忘れる（`null`。仕様書 第16.7.12.1節）。 */
  setGroupChatSpace(tenantId: string, groupId: string, link: GroupChatSpace | null): Promise<void>;
  /** グループの所属を丸ごと置き換える。その会社の利用者だけを入れる。 */
  setGroupMembers(tenantId: string, groupId: string, userIds: string[]): Promise<void>;
  /** 利用者が所属するグループの ID。利用範囲の判定に使う。 */
  listUserGroupIds(tenantId: string, userId: string): Promise<string[]>;
  /** 導入した拡張機能の有効・無効を切り替える（第12.10.4節）。導入していなければ `false`。 */
  setExtensionEnabled(tenantId: string, extensionId: string, enabled: boolean): Promise<boolean>;
  /** 入れたクルーの会社の呼び名を変える（`null` で元の名前に戻す。第54.8.2節）。導入していなければ `false`。 */
  setExtensionDisplayName(tenantId: string, extensionId: string, name: string | null): Promise<boolean>;
  /** 入れたクルーの会社のアイコン（線のアイコンの名前）を変える（`null` でクルーのファイルのアイコンに戻す。第54.8.3節）。導入していなければ `false`。 */
  setExtensionIconName(tenantId: string, extensionId: string, icon: string | null): Promise<boolean>;
  /** 入れたクルーの、AI が書いた使い方（第6.10.5.2節）を直す。渡した項目だけを変える（書く処理と、管理者が出さないことにする操作が重なっても消し合わない）。導入していなければ `false`。 */
  patchExtensionGuide(tenantId: string, extensionId: string, patch: CrewGuide): Promise<boolean>;
  /** ファイルから取り込んだ拡張機能（自社専用。第12.10.3節）。 */
  listPrivateExtensions(tenantId: string): Promise<PrivateExtension[]>;
  /** 取り込んだ拡張機能を保存する。同じ ID があれば置き換える。 */
  savePrivateExtension(record: PrivateExtension): Promise<void>;
  /** 取り込んだ拡張機能を消す。無ければ `false`。 */
  deletePrivateExtension(tenantId: string, extensionId: string): Promise<boolean>;

  createFile(file: StoredFile): Promise<void>;
  getFile(tenantId: string, id: string): Promise<StoredFile | null>;
  /** ファイルの中身を置き換えたときに、名前・形式・大きさ・SHA-256 を書き換える（録音を文字起こしに置き換える。第9.4.5節）。 */
  replaceFileMeta(tenantId: string, id: string, meta: Pick<StoredFile, 'name' | 'kind' | 'mime' | 'size' | 'sha256'>): Promise<void>;
  /**
   * 文字にしないまま残っている録音（第9.4.5節。消す見回りが使う）。どの依頼の入力にも無く `before` より前に上げたもの、
   * または入力にした依頼の実行がすべて終わった（完了・失敗・取り消し・期限切れ）もの。
   */
  listStaleRecordings(tenantId: string, before: string): Promise<{ id: string; size: number }[]>;
  /** ファイルの記録を消す（中身は呼び出し側が置き場から消す）。 */
  deleteFile(tenantId: string, id: string): Promise<void>;
  /** その業務の実行のうち、`before` より前に始まり、中身をまだ消していないもの（採用支援の応募書類を消す。第9.6.6節）。 */
  listRunsToPurge(tenantId: string, agentId: string, before: string, limit: number): Promise<{ runId: string; jobId: string; input: Record<string, unknown> }[]>;
  /** 質問に答える業務の実行のうち、中身をまだ消していないもの（`userId` で依頼した人に絞れる。古い質問と答えの整理。第9.5.4節）。 */
  listAskedRuns(tenantId: string, agentId: string, userId?: string): Promise<AskedRun[]>;
  /**
   * 実行の中身を消す（ステップの入出力・承認の表示・通知の本文・成果物・依頼の入力）。扱ったファイルの ID を返す（中身は呼び出し側が置き場から消す）。
   * 実行の記録（いつ・誰が・何の業務を）は残す
   */
  purgeRunContents(tenantId: string, runId: string, jobId: string, at: string): Promise<string[]>;
  /** 社外との日程調整の記録を作る（第9.5.3.1節）。 */
  createScheduleRequest(r: ScheduleRequest): Promise<void>;
  getScheduleRequest(tenantId: string, id: string): Promise<ScheduleRequest | null>;
  /** 返事を待っている社外との日程調整（見張りが使う）。 */
  listWaitingScheduleRequests(tenantId: string): Promise<ScheduleRequest[]>;
  /** 社外との日程調整の状態などを変える。 */
  updateScheduleRequest(tenantId: string, id: string, patch: Partial<Pick<ScheduleRequest, 'status' | 'chosenIndex' | 'replyNote' | 'candidates'>>): Promise<void>;
  /** 見積書を記録する（第9.5.8節）。 */
  createQuote(q: QuoteRecord): Promise<void>;
  /** その日（日本時間の `YYYYMMDD`）に作った見積書の数（見積番号の連番に使う）。 */
  countQuotesOn(tenantId: string, day: string): Promise<number>;
  /** 見積書の一覧（新しい順）。`to` を渡すと宛先にその言葉を含むものだけ。 */
  listQuotes(tenantId: string, q?: { to?: string; limit?: number }): Promise<QuoteRecord[]>;
  /** 本人と会社の Chat アプリの個別メッセージの場所（`spaces/…`。第6.5.5.2.1節）。無ければ `null`。 */
  getChatDmSpace(tenantId: string, userId: string): Promise<string | null>;
  /** 個別メッセージの場所を覚える。`null` なら忘れる（場所が無くなったとき）。 */
  setChatDmSpace(tenantId: string, userId: string, space: string | null): Promise<void>;
  /** 本人が録っている途中の録音（第9.4.5.1節。1 人 1 つまで）。無ければ `null`。 */
  getLiveRecording(tenantId: string, userId: string): Promise<LiveRecording | null>;
  /** 途中の録音を作る。本人のものがすでにあれば作らず `false`。 */
  createLiveRecording(rec: { id: string; tenantId: string; userId: string; createdAt: string }): Promise<boolean>;
  /** 途中の録音の欠片の番号と大きさを記録し、最後に送った時刻を進める。同じ番号は置き換える。 */
  putLiveRecordingPart(tenantId: string, recordingId: string, seq: number, size: number, at: string): Promise<void>;
  /** 途中の録音の欠片（番号の順）。 */
  listLiveRecordingParts(tenantId: string, recordingId: string): Promise<{ seq: number; size: number }[]>;
  /** 途中の録音を消す（欠片の記録も消える。中身は呼び出し側が置き場から消す）。 */
  deleteLiveRecording(tenantId: string, recordingId: string): Promise<void>;
  /** 最後に欠片を受けたのが `before` より前の途中の録音（消す見回りが使う）。 */
  listStaleLiveRecordings(tenantId: string, before: string): Promise<LiveRecording[]>;

  createUser(user: User): Promise<void>;
  /** 表示名・ロール・状態を更新する。メールアドレスは変えない（Google 側で管理する）。 */
  updateUser(user: User): Promise<void>;

  /**
   * 組織知識の一覧（管理用）。本文を含む。
   *
   * @param opts.all 廃止した・しまったものも返す（管理者の一覧）。既定は使っているものだけ
   * @param opts.groups チーム記憶も返すグループの ID（本人が入っているもの）。`'all'` は、管理者の一覧と整理だけが使う。
   * 省けばチーム記憶を返さない（第11.14.3節。渡し忘れても漏れないようにする）
   */
  listKnowledge(tenantId: string, opts?: { all?: boolean; groups?: readonly string[] | 'all' }): Promise<KnowledgeItem[]>;
  /**
   * 秘書が学んだことを見せる範囲を変える（第11.14.3節）。`groupId` が `null` なら会社の全員。
   *
   * @returns 変えたら `true`。秘書が学んだことでなければ変えない
   */
  setKnowledgeGroup(tenantId: string, id: string, groupId: string | null): Promise<boolean>;
  /**
   * 社内規程の版を保存する（第11.11.2節）。新しい規程なら作る。施行日が今日（日本時間）までなら施行している版に写して節に分け直し、
   * 先なら版だけを残す（施行日に検索の時点で切り替わる）。
   *
   * @returns 保存した版の番号と、施行している版に写したか。ほかの会社の同じ ID なら `null`
   */
  saveRuleVersion(item: KnowledgeItem & { effectiveFrom: string }, savedBy: string, today: string): Promise<{ version: number; applied: boolean } | null>;
  /** 社内規程の版の一覧（新しい版から。本文は含めない）。知識が無ければ `null`。 */
  listKnowledgeVersions(tenantId: string, itemId: string): Promise<KnowledgeVersion[] | null>;
  /** 社内規程の 1 つの版（本文つき）。 */
  getKnowledgeVersion(tenantId: string, itemId: string, version: number): Promise<KnowledgeVersion | null>;
  /**
   * 知識の状態を変える（廃止・しまう・戻す。第11.11節）。変えれば `true`。
   *
   * @param reason しまう理由。廃止と戻すは `null`
   */
  setKnowledgeStatus(tenantId: string, id: string, status: KnowledgeStatus, reason: string | null, mergedInto: string | null, at: string): Promise<boolean>;
  /** 答えの根拠に使った知識の、使った日を記録する。 */
  touchKnowledge(tenantId: string, ids: string[], at: string): Promise<void>;
  /**
   * 残す期間を過ぎた知識を消す（第11.11節）。しまった秘書が学んだことと廃止した議事録は 1 年、廃止した規程と古い版は 7 年。
   *
   * @returns 消した知識の数と版の数
   */
  purgeKnowledge(tenantId: string, now: Date): Promise<{ items: number; versions: number }>;
  /** 規程の版に、人事・給与の設定と食い違う項目を残す（第30.8.2節）。 */
  setRuleHrCheck(tenantId: string, itemId: string, version: number, check: unknown): Promise<void>;
  /** 見終えていない、人事・給与の設定と食い違う項目のある規程の版（新しいものから）。 */
  listRuleHrChecks(tenantId: string): Promise<KnowledgeVersion[]>;
  /** 人事・給与の設定との食い違いを見終えた。 */
  dismissRuleHrCheck(tenantId: string, itemId: string, version: number, at: string): Promise<boolean>;
  /**
   * 保存し、本文を節に分け直す。古い節と新しい節は 1 つのトランザクションで入れ替える（第11.7.5節）。
   *
   * @remarks 見せるグループ（`groupId`）は、最初の登録のときだけ書く。変えるのは {@link Repository.setKnowledgeGroup} だけ（本文を直したついでに、会社の全員に開かない）
   */
  saveKnowledge(item: KnowledgeItem): Promise<void>;
  /** 1 件の知識の節（見出しと字数）。分け方の確認に使う（第6.6.6節）。知識が無ければ `null`。 */
  listKnowledgeSections(tenantId: string, itemId: string): Promise<KnowledgeSectionView[] | null>;
  deleteKnowledge(tenantId: string, id: string): Promise<boolean>;
  /** 権限区画の一覧。 */
  listCompartments(tenantId: string): Promise<{ id: string; name: string; description: string | null }[]>;

  /**
   * 有効なログイン状態を、利用者ごとに 1 つ（最後に操作したもの）返す（仕様書 第6.7.4.1節）。
   *
   * @remarks 人の状態を組み立てるのに使う。接続元の場所は持たない（第6.7.10節 規定 2）。
   */
  listActiveSessions(tenantId: string): Promise<{ userId: string; lastSeenAt: string; userAgent: string | null }[]>;
  /** 最近操作した利用者の人数（ダッシュボードの「ログイン中」。仕様書 第6.7.4節）。 */
  countActiveUsers(tenantId: string, since: Date): Promise<number>;
  /**
   * 動いている実行（待機・実行中・承認待ち）と、指定時刻以降に失敗した実行を返す。
   *
   * @remarks ジョブの入力（`job.input`）は空で返す。ダッシュボードは中身を見る画面ではない。
   * 管理者が確認した失敗（{@link dismissFailedRuns}）は返さない（仕様書 第6.7.5.1節）
   */
  listLiveRuns(tenantId: string, failedSince: string): Promise<{ run: Run; job: Job }[]>;
  /**
   * 失敗した実行を、管理者が確認したものとして印を付ける（仕様書 第6.7.5.1節）。
   *
   * ダッシュボードの「今日、失敗した業務」から外すためだけの印で、実行の記録は消さない。
   *
   * @param runIds - 外す実行。`null` なら `failedSince` 以降に失敗した、まだ確認していないものすべて
   * @returns 印を付けた件数（失敗していない実行・確認済みの実行は数えない）
   */
  dismissFailedRuns(tenantId: string, runIds: string[] | null, failedSince: string, userId: string): Promise<number>;
  /** 実行を日（日本時間）・時・エージェント・状態で束ねた集計。 */
  runStats(tenantId: string, since: string): Promise<RunStatRow[]>;
  /** 監査ログの操作を種類と対象で数える。 */
  countAuditActions(
    tenantId: string, since: string, actions: string[],
  ): Promise<{ action: string; targetId: string; n: number }[]>;
  /** 指定した種類の監査ログを新しい順に返す。 */
  listAuditSince(tenantId: string, actions: string[], limit: number): Promise<AuditEvent[]>;
  /** 対象の ID がどれかに当たる監査ログを、時刻より後のものから古い順に返す（プロジェクトの作業に結んだものの出来事。第62.6節）。 */
  listAuditForTargets(tenantId: string, targetIds: string[], since: string, limit: number): Promise<AuditEvent[]>;
  countKnowledge(tenantId: string): Promise<number>;

  /** 監査ログを追記する。更新と削除は用意しない（仕様書 第16.6節）。 */
  appendAudit(event: AuditEvent): Promise<void>;
  listAudit(tenantId: string, limit: number): Promise<AuditEvent[]>;
  /**
   * 監査ログを絞って探す（仕様書 第6.6.8.1節）。新しい順。
   *
   * @remarks
   * `userId` は、その人が行ったものと、その人の依頼で秘書や業務が行ったもの（記録の根拠の `runId` の実行を依頼した人）を返す。
   * `actions` は操作の名前の頭（`approval.` など）。どれかに当たれば返す
   */
  searchAudit(tenantId: string, q: AuditQuery): Promise<AuditEvent[]>;
}

/** 知識検索の結果の 1 節。出典を必ず伴う（仕様書 第11.7.4節）。 */
export interface KnowledgeHit {
  /** 知識（文書）の ID。 */
  id: string;
  /** 文書の題名。 */
  title: string;
  /** 節の見出し（例: `第23条（年次有給休暇）`）。見出しのない短い文書では空。 */
  heading: string;
  /** 上位の見出しの経路。 */
  path: string[];
  /** 出典（`文書名 › 見出しの経路`）。 */
  citation: string;
  /** 節の本文。文書の全文ではない。 */
  body: string;
  /** 登録時の出典（リンク・ファイル名など）。 */
  source: string;
  compartment: string | null;
  /** 並べ替えの点数（第11.7.3節）。 */
  score: number;
  /** 知識の種類（第11.11.1節）。根拠は社内規程 → 議事録 → 秘書が学んだことの順に並ぶ。 */
  category: KnowledgeCategory;
  /** 改定前の規程の版から見つけたとき、その版と施行日（第11.11.2節）。 */
  oldVersion?: { version: number; effectiveFrom: string };
  /** 言葉で見つけたか、意味で見つけたか、両方か（第11.7.6.3節）。意味での検索を使わなかったときは無い。 */
  matchedBy?: 'words' | 'meaning' | 'both';
}

/** 知識の種類（第11.11.1節）。`rule`: 社内規程、`minutes`: 議事録、`learned`: 秘書が学んだこと。 */
export type KnowledgeCategory = 'rule' | 'minutes' | 'learned';
/** 知識の状態。`retired`: 廃止した（社内規程・議事録）、`archived`: しまった（秘書が学んだこと）。 */
export type KnowledgeStatus = 'active' | 'retired' | 'archived';

/** 組織知識の検索の選び方。 */
export interface KnowledgeSearchOptions {
  /** 探す種類。既定はすべて。 */
  categories?: KnowledgeCategory[];
  /**
   * チーム記憶も探すグループの ID（頼んだ本人が入っているもの。第11.14.3節）。省けばチーム記憶を探さない。
   * 頼んだ人のいない所（窓口・サイトのチャット・AI の受付）と、外部のアプリからの検索では渡さない
   */
  groups?: readonly string[];
  /** 見つけた知識の「使った日」を記録するか。既定は記録する（整理の確かめのための検索では記録しない）。 */
  touch?: boolean;
  /**
   * 質問を埋め込む（意味での検索。仕様書 第11.7.6節）。無い・`null` を返す・失敗したときは、言葉の検索（段階 2）だけで答える。
   * 埋め込んだ節が 1 つも無い会社では呼ばない
   */
  embed?: (query: string) => Promise<{ vector: number[]; model: string } | null>;
}

/** 埋め込みを待つ節（仕様書 第11.7.6.1節）。 */
export interface KnowledgeEmbedItem {
  itemId: string;
  ordinal: number;
  /** 文書の題名と見出しの経路（埋め込む文の `title`）。 */
  title: string;
  body: string;
}

/** 意味での検索の準備の状況（管理者ページの知識。第11.7.6.1節）。 */
export interface KnowledgeEmbedStatus {
  /** データベースに pgvector があり、埋め込みの列があるか。 */
  available: boolean;
  /** 検索の対象の節の数。 */
  total: number;
  /** 埋め込みを作り終えた節の数。 */
  ready: number;
}

/** 社内規程の 1 つの版（第11.11.2節）。 */
export interface KnowledgeVersion {
  itemId: string;
  version: number;
  effectiveFrom: string;
  title: string;
  /** 本文。一覧では空。 */
  body: string;
  source: string;
  compartment: string | null;
  savedBy: string | null;
  savedAt: string;
  /** いま施行している版か。 */
  current: boolean;
  /** 施行日が先の版か。 */
  pending: boolean;
  /** 本文の字数。 */
  chars: number;
  /** 人事・給与の設定と食い違う項目（第30.8.2節）。無ければ `null`。 */
  hrCheck?: unknown;
}

/** 知識検索の結果。 */
export interface KnowledgeSearchResult {
  hits: KnowledgeHit[];
  /** 言い換えで読み替えて見つけた言葉（第11.7.7節）。答えに「読み替えて探しました」と示す。 */
  rewrites: { from: string; to: string[] }[];
}

/** 知識の節の見え方（管理者の確認用）。 */
export interface KnowledgeSectionView {
  heading: string;
  path: string[];
  chars: number;
}

/** 組織知識の 1 件（管理用）。 */
/**
 * 会話ログの 1 往復（仕様書 第11.9.4.1節）。
 *
 * @remarks 読めるのは本人だけである。管理者にも運営にも渡さない（不変則 I-10）。
 */
/**
 * 業務と秘書をつなぐイベント（仕様書 第10.13節、ADR-0039）。
 *
 * @remarks 実行の状態の変更と会話の保存と同じトランザクションの中で、データベースのトリガーが書く。
 */
export interface AgentEvent {
  id: string;
  tenantId: string;
  /** 持ち主（業務を依頼した人・会話した人）。この人の秘書だけが受け取る。 */
  userId: string;
  kind: 'run.finished' | 'run.awaiting_approval' | 'conversation.turn' | 'plan.requested' | 'plan.resumed';
  runId: string | null;
  conversationId: string | null;
  /** 段取り（`plan.*` のとき。第10.14節）。 */
  planId: string | null;
  /** 実行の状態（`run.*` のとき）。 */
  status: string | null;
  createdAt: string;
  attempts: number;
  processedAt: string | null;
  lastError: string | null;
}

/** 秘書の段取り（仕様書 第10.14節、ADR-0040）。 */
export interface Plan {
  id: string;
  tenantId: string;
  /** 依頼した本人。分身はこの人として業務を起こす。 */
  userId: string;
  request: string;
  /** 段取りを立てる材料（今日の会話・本人の返事）。 */
  context: string;
  status: 'planning' | 'running' | 'waiting_input' | 'reported' | 'cancelled';
  /** 本人に聞いていること（`waiting_input` のとき）。 */
  question: string | null;
  reportRunId: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

/** 段取りの段。1 つの業務への依頼。 */
export interface PlanStep {
  id: string;
  tenantId: string;
  planId: string;
  /** 1 から始まる順番。 */
  seq: number;
  agentId: string;
  /** この段で頼むこと。 */
  purpose: string;
  /** 先に終わっている必要がある段（`seq`）。 */
  dependsOn: number[];
  status: 'pending' | 'needs_input' | 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'skipped' | 'cancelled';
  runId: string | null;
  attempts: number;
  /** 本人に聞いたか（1 回だけ聞く）。 */
  asked: boolean;
  /** 業務の答え（完了したとき）。 */
  answer: string | null;
  note: string | null;
  updatedAt: string;
}

export interface Conversation {
  id: string;
  tenantId: string;
  userId: string;
  /** 本人の依頼。 */
  message: string;
  /** 秘書の応答。 */
  reply: string;
  /** 応答の層（仕様書 第10.9節）。 */
  layer: 'direct' | 'light' | 'full';
  /** 取り次いだ業務。 */
  agentId: string | null;
  /** そこから始まった実行。評価はこの実行の承認から引く。 */
  runId: string | null;
  createdAt: string;
  /** 頼まれた経路。Chat で頼まれたものは `chat`（第10.16.3節「会話の記録」）。画面と音声は無し。 */
  channel?: 'chat' | null;
  /**
   * このやり取りで話に出たもの（見つけたメール・資料・作ったもの・頼んだ業務・開いていた 1 件。仕様書 第10.7.4.1節、ADR-0147）。
   * 道具の結果と画面の操作から決まりで拾う。推論の文からは作らない。無ければ空
   */
  mentions?: ConversationMention[];
  /**
   * 応答に、Google のつなぎで読んだメールや予定が入っているか。本人が Google を切断したら、`true` のものを消す（仕様書 第14.3.5.9節）。
   *
   * @remarks 印を付け始める前の記録は `null`
   */
  google?: boolean | null;
}

/** 話に出たものの種類（仕様書 第10.7.4.1節）。 */
export type ConversationMentionKind = 'mail' | 'library' | 'artifact' | 'run' | 'drive' | 'screen';

/** 会話で話に出たもの 1 つ。「さっきのメール」を ID とリンクでたどるために持つ（仕様書 第10.7.4.1節）。 */
export interface ConversationMention {
  kind: ConversationMentionKind;
  /** 題名（メールなら件名と差出人と日付）。 */
  title: string;
  /** そのものの ID（メールならスレッドの ID、資料・実行ならその ID）。 */
  id?: string;
  /** 開くリンク（Gmail・ドライブの URL か、M2Office の画面のパス）。 */
  url?: string;
}

/** その日の会話の要約（仕様書 第11.9.6節）。逐語が消えた後も残る。 */
export interface ConversationDigest {
  tenantId: string;
  userId: string;
  /** 日本時間の `YYYY-MM-DD`。 */
  day: string;
  summary: string;
  compartment: string | null;
  createdAt: string;
}

/**
 * 昇華の提案（仕様書 第11.3.1節）。個人の記憶を組織知識へ引き上げる。
 *
 * @remarks 二重の承認を経る。`proposed`（本人の判断待ち）→ `pending`（組織の承認待ち）→ `approved`。
 */
export interface Promotion {
  id: string;
  tenantId: string;
  /** 記憶の持ち主（提案者）。 */
  userId: string;
  memoryId: string | null;
  /** 昇華する一文。記憶を消しても判断できるよう写しを持つ。 */
  text: string;
  status: 'proposed' | 'pending' | 'approved' | 'rejected' | 'withdrawn';
  /** 承認して登録した組織知識。 */
  knowledgeId: string | null;
  decidedBy: string | null;
  comment: string | null;
  createdAt: string;
  decidedAt: string | null;
}

/** 記憶の候補（仕様書 第11.5.2節）。本人が採ると個人記憶になる。 */
export interface MemoryCandidate {
  id: string;
  tenantId: string;
  userId: string;
  text: string;
  /** `pending`: 判断待ち、`dismissed`: 不要（同じ文を再び候補にしないために残す）。 */
  status: 'pending' | 'dismissed';
  /** 元にした日（日本時間の `YYYY-MM-DD`）。 */
  sourceDay: string;
  createdAt: string;
}

/**
 * 個人記憶の 1 件（仕様書 第11.1・11.5.1節）。
 *
 * @remarks 参照できるのは本人だけである。ほかの利用者にも業務エージェントにも渡さない。
 */
export interface Memory {
  id: string;
  tenantId: string;
  userId: string;
  /** 覚えた一文。本人が指示したそのまま。 */
  text: string;
  /** きっかけ（`secretary`: 本人の指示や本人が直したもの、`learned`: 秘書が会話から自分で覚えたもの。第11.5.2節）。 */
  source: string;
  createdAt: string;
  /** しまった日と理由（`merged`・`stale`・`unused`。第11.11.4節）。しまったものの一覧でだけ返す。 */
  archivedAt?: string | null;
  archiveReason?: string | null;
  /** 会話の材料に最後に使った日。 */
  lastUsedAt?: string | null;
  /** 種類（`fact`: 事実、`preference`: 仕事のやり方の好み、`routing`: 取り次ぎの好み。第11.13.2節・第11.13.7節）。無ければ事実。 */
  kind?: MemoryKind;
  /** どの業務の好みか（好みだけ。無ければ業務を決めない好み。取り次ぎの好みは頼みたかった業務。第11.13.7節）。 */
  agentId?: string | null;
}

/** 社外との日程調整の候補（第9.5.3.1節）。`holdEventId` は本人のカレンダーの仮押さえ。 */
export interface ScheduleCandidate {
  start: string;
  end: string;
  holdEventId: string | null;
}

/** 社外との日程調整（第9.5.3.1節）。候補を送ってから、相手の返事を待つ間の記録。 */
export interface ScheduleRequest {
  id: string;
  tenantId: string;
  requestedBy: string;
  runId: string | null;
  title: string;
  durationMin: number;
  internalAttendees: string[];
  externalAttendees: string[];
  candidates: ScheduleCandidate[];
  /** 候補を送ったメールのスレッド（返事はこのスレッドだけを見る）。 */
  threadId: string | null;
  sentAt: string;
  status: 'waiting' | 'chosen' | 'other' | 'expired' | 'cancelled' | 'done';
  chosenIndex: number | null;
  /** 相手の返事から読んだこと（別の日時の提案など。本人に知らせる短い文）。 */
  replyNote: string | null;
  expiresAt: string;
}

/** 見積書の 1 行（第9.5.8節）。 */
export interface QuoteItem {
  name: string;
  quantity: number;
  unit: string;
  unitPrice: number | null;
  /** 当てた消費税率（%。10・8・1・0）。区分と発行の日から決めたもの（仕様書 第15.1.1節）。 */
  taxRate: number;
  /** 消費税の区分（第15.1.1節）。持たない前の品目は税率から読む。 */
  taxCategory?: TaxCategory;
  /** 区分の見出し（例: 初期費用。第15.2.3節）。 */
  group?: string;
  /** 値引きの額（正の数。数量×単価から引く。第15.2.3節）。依頼に書かれた額だけを使う。 */
  discount?: number;
}

/** 作った見積書の記録（第9.5.8節）。金額は決まった計算で出したもの。 */
export interface QuoteRecord {
  id: string;
  tenantId: string;
  number: string;
  requestedBy: string;
  runId: string | null;
  toName: string;
  items: QuoteItem[];
  subtotal: number;
  tax: number;
  total: number;
  validUntil: string | null;
  fileId: string | null;
  createdAt: string;
}

/**
 * 画面で録っている途中の録音（仕様書 第9.4.5.1節、ADR-0099）。欠片の中身はファイルの置き場にあり、止めたときに 1 つの WAV にする。
 */
export interface LiveRecording {
  id: string;
  tenantId: string;
  userId: string;
  createdAt: string;
  /** 最後に欠片を受けた時刻。1 日たったら見回りが消す。 */
  updatedAt: string;
  /** 受けた欠片の数と、合わせた大きさ（バイト）。 */
  parts: number;
  bytes: number;
  /** 次に送る欠片の番号（受けた最大の番号 + 1）。 */
  nextSeq: number;
}

/**
 * 案件ノート（仕様書 第11.13.5節）。秘書が本人の会話の要約と頼んだ業務から書き足す。本人だけのもの。
 */
export interface CaseNote {
  id: string;
  tenantId: string;
  userId: string;
  /** 題名（40 字まで） */
  title: string;
  /** いまの状態（300 字まで） */
  state: string;
  /** 次にやること（200 字まで） */
  nextStep: string;
  /** 期限（`YYYY-MM-DD`） */
  dueOn: string | null;
  status: 'open' | 'closed';
  /** 最後に動いた日（`YYYY-MM-DD`） */
  lastDay: string;
  /** 結んだメールのカテゴリー（第11.13.8節）。本人の中で 1 つの案件にだけ結ぶ */
  mailCategoryId?: string | null;
  /** メールの材料だけから作った（メールの一覧を消すときに一緒に消す。第11.13.8節「消す」） */
  mailOnly?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 埋め込みを待つ記憶か会話の要約（第11.13.4節）。 */
export interface MemoryEmbedItem {
  kind: 'memory' | 'digest';
  /** 記憶の ID か、要約の日付 */
  id: string;
  userId: string;
  text: string;
}

/** 覚えていることの種類（第11.13.2節）。 */
export type MemoryKind = 'fact' | 'preference' | 'routing';

/**
 * 本人の像（秘書がまとめた本人についての文。仕様書 第11.13.1節）。
 *
 * @remarks 本人だけのもの。管理者にもほかの人にも業務にも渡さない（不変則 I-10）
 */
export interface UserProfile {
  tenantId: string;
  userId: string;
  /** 本文（Markdown。1,500 字ほど） */
  body: string;
  /** 材料にした記憶の数 */
  memoryCount: number;
  /** 作り直す印（本人が記憶を直した・消した） */
  stale: boolean;
  /** メールの学び・相手・カテゴリーを材料にした（メールの一覧を消すときに一緒に消す。第11.13.9節） */
  usedMail?: boolean;
  updatedAt: string;
}

export interface KnowledgeItem {
  id: string;
  tenantId: string;
  kind: string;
  title: string;
  body: string;
  source: string;
  /** 権限区画。区画外は `null`（仕様書 第16.3節）。 */
  compartment: string | null;
  updatedAt: string;
  /** 版。保存のたびに 1 つ上がる。一覧でだけ返す。 */
  version?: number;
  /** 分けた節の数。一覧でだけ返す。 */
  sectionCount?: number;
  /**
   * 業務から登録した場合、登録した実行の ID（仕様書 第9.5.2節）。管理者が登録したものは `null`。
   *
   * @remarks 最初に登録したときだけ書く。管理者が本文を直しても変わらない。
   */
  originRunId?: string | null;
  /**
   * Google から読んだデータで作ったか（第9.5.2節・第14.3.2節）。会社の求めに応じて探して消せるようにするための印。
   *
   * @remarks `originRunId` と同じく、最初に登録したときだけ書く。
   */
  googleDerived?: boolean;
  /** 種類（第11.11.1節）。保存のときに省けば、`kind` と由来から決める（`promoted` は秘書が学んだこと、業務から登録したものは議事録、ほかは社内規程）。最初の登録のときだけ書く。 */
  category?: KnowledgeCategory;
  /** 状態と、変えた日・理由（一覧でだけ返す）。 */
  status?: KnowledgeStatus;
  statusAt?: string | null;
  statusReason?: string | null;
  /** 施行している版の施行日（社内規程）。 */
  effectiveFrom?: string | null;
  /** 答えの根拠に最後に使った日。 */
  lastUsedAt?: string | null;
  /** まとめた先（しまったもの）。 */
  mergedInto?: string | null;
  /** 確かめた人の数（秘書が学んだこと。何人の秘書が同じことを学んだか。第11.13.6節）。 */
  confirmations?: number;
  /** 見せるグループ（チーム記憶。第11.14.3節）。`null` なら会社の知識。秘書が学んだことだけに付く。 */
  groupId?: string | null;
  /** 施行日が先の版（社内規程。一覧でだけ返す）。 */
  pending?: { version: number; effectiveFrom: string } | null;
}

/** 実行の集計の 1 行（日・時・エージェント・状態で束ねたもの）。 */
export interface RunStatRow {
  /** 日本時間の日付（YYYY-MM-DD）。 */
  day: string;
  /** 日本時間の時（0〜23）。 */
  hour: number;
  agentId: string;
  status: string;
  runs: number;
  costJpy: number;
  tokens: number;
  savedMinutes: number;
  /** 終了した実行の所要時間の合計（秒）。 */
  durationSec: number;
}

/** 接続の設定の種類。 */
export type CredentialKind = 'gemini' | 'google_oauth' | 'wordpress' | 'inquiry_mailbox' | 'line' | 'places' | 'web_review' | 'google_chat_app' | 'google_login_audit'
  // AI が動かす Google の読み書き（MCP）のためのもの（仕様書 第14.3.6.9節）
  | 'google_oauth_agent' | 'inquiry_mailbox_agent'
  // 受付の知らせを送る、会社の Slack のアプリ（仕様書 第56.31.1節）
  | 'slack';

/** 会社の接続の設定。`secretEnc` は暗号化した秘密の値、`meta` は秘密でない値。 */
export interface TenantCredential {
  tenantId: string;
  kind: CredentialKind;
  secretEnc: string | null;
  meta: Record<string, unknown>;
  updatedBy: string;
  updatedAt: string;
}

/** 利用者の Google の接続。`refreshTokenEnc` は暗号化したリフレッシュ トークン。 */
/** 本人のアバターの画像（仕様書 第6.5.1.1節・第6.5.1.2節）。 */
export interface UserPhoto {
  tenantId: string;
  userId: string;
  mime: 'image/png' | 'image/jpeg';
  bytes: Uint8Array;
  /** 取り込んだ・入れた時刻 */
  fetchedAt: string;
  /** 本人が入れた画像（`upload`）か、Google のプロフィール写真（`google`）か */
  source: 'upload' | 'google';
}

/** 判断した承認 1 件と、その実行の要点（仕様書 第6.2.5節）。 */
export interface DecidedApproval extends Approval {
  runId: string;
  agentId: string;
  agentVersion: number;
  requestedBy: string;
  /** 依頼のときの業務の名前（移行 078 より前の依頼には無い） */
  agentName?: string | null;
}

/** 監査ログの絞り込み（仕様書 第6.6.8.1節）。 */
export interface AuditQuery {
  /** この時刻以降（含む）。 */
  from?: string;
  /** この時刻より前。 */
  to?: string;
  userId?: string;
  /** 操作の名前の頭。 */
  actions?: string[];
  limit: number;
  offset?: number;
}

export interface GoogleConnection {
  tenantId: string;
  userId: string;
  refreshTokenEnc: string;
  googleEmail: string | null;
  /** Google に実際に許可された範囲（短い名前）。最後に確かめたとき。 */
  scopes: string[];
  connectedAt: string;
  checkedAt: string;
}

/** 権限区画と、その割当。 */
export interface CompartmentAssignment {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  /** 割り当てたグループの ID。 */
  groups: string[];
  /** 個別に割り当てた利用者の ID。 */
  users: string[];
}

/** 管理者が個別に止めたコネクタのツール（仕様書 第6.6.3.1節）。 */
/**
 * 会社の接続（コネクタ。仕様書 第12.11節、ADR-0037）。拡張機能の一部ではなく、ツールを供給する会社の資源。
 *
 * @remarks `tools` の危険度は管理者が決めたもの（初期値は同梱の宣言の推奨か、MCP の読むだけの目印）
 */
export interface TenantConnection extends ConnectorDeclaration {
  tenantId: string;
  /** 登録の由来。`manual`（管理者が登録）か `extension:<拡張機能の ID>`（同梱）。 */
  origin: string;
  /**
   * 会社の AI の方針が社内のとき、この接続（社外）に送ってよいもの（仕様書 第16.3.7.1節）。
   * `deidentified`: 個人を特定する情報を除いてから送ってよい。`block`（既定）: 送らない。クラウドの方針では使わない
   */
  sendPolicy?: 'block' | 'deidentified';
  /**
   * 接続の説明とツールの役割を管理者が見たか（仕様書 第47.4.1節・第47.7節）。
   * 推論が作った説明は、秘書の振り分けの候補に出す。無ければ汎用の業務を作らない
   */
  profile?: ConnectionProfile;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * 会社の接続の認証情報（仕様書 第12.11.6節）。**秘密の値は暗号化したまま**持ち、画面にも API にも出さない。
 */
export interface ConnectionSecret {
  tenantId: string;
  connectionId: string;
  /** `oauth`: クライアント ID（秘密ではない）。 */
  clientId: string | null;
  /** `oauth`: クライアント シークレット（暗号化）。 */
  clientSecretEnc: string | null;
  /** `api_key`: 会社の鍵（暗号化）。 */
  apiKeyEnc: string | null;
  /** `oauth`: アプリを M2Office が自動で登録したか（第12.11.6.2節、Q-99）。 */
  autoRegistered?: boolean;
  updatedBy: string;
  updatedAt: string;
}

/**
 * 利用者ごとの接続の認可（`oauth`。仕様書 第12.11.6.3節）。認可は暗号化したまま持つ。
 */
export interface UserConnection {
  tenantId: string;
  userId: string;
  connectionId: string;
  accessTokenEnc: string;
  refreshTokenEnc: string | null;
  /** 認可の期限。相手が期限を返さなければ `null`（期限なし）。 */
  expiresAt: string | null;
  /** 許可された権限。 */
  scopes: string[];
  /** 許可したアカウントの表示名（例: 「OESF / 三浦」）。 */
  accountLabel: string;
  /** 認可を受けたときのクライアント ID。会社がクライアント ID を替えたら使えない。 */
  clientId: string;
  connectedAt: string;
  updatedAt: string;
}

export interface DisabledConnectorTool {
  connectorId: string;
  toolName: string;
  disabledBy: string;
  disabledAt: string;
}

/** 会社が導入した拡張機能の記録。同意した権限を残す（不変則 I-8）。 */
export interface InstalledExtension {
  tenantId: string;
  extensionId: string;
  version: string;
  /** 同意した権限。コネクタの接続先とツールの危険度を含む（第12.11.2節）。 */
  consentedPermissions: { tools: string[]; max_risk_level: string; connectors?: unknown[] };
  installedBy: string;
  installedAt: string;
  /** 有効か（スイッチ）。無効なら業務エージェントもコネクタも使えない。 */
  enabled: boolean;
  /** 会社の呼び名（第54.8.2節）。無ければ、クルーのファイルの名前を出す。 */
  displayName?: string | null;
  /** 会社のアイコン（線のアイコンの名前。第54.8.3節）。無ければ、クルーのファイルのアイコンを出す。 */
  iconName?: string | null;
  /** AI がクルーの中身から書いた使い方（第6.10.5.2節）。 */
  guide?: CrewGuide | null;
}

/** ファイルから取り込んだ拡張機能（自社専用）。 */
export interface PrivateExtension {
  tenantId: string;
  extensionId: string;
  version: string;
  /** パッケージの中のパス → 中身（Base64）。 */
  files: Record<string, string>;
  sizeBytes: number;
  importedBy: string;
  importedAt: string;
  /**
   * どこから来たか（コミュニティの配布元から入れたもの。仕様書 第54.7.2節）。
   * 保存のとき、書かなければ（`undefined`）前のまま、`null` なら消す（ファイルから取り込み直したとき）。
   */
  source?: PrivateExtensionSource | null;
}

/** 自社専用の拡張機能の出どころ（コミュニティの配布元。仕様書 第54.7.2節）。 */
export interface PrivateExtensionSource {
  kind: 'community';
  /** 目録の ID。 */
  id: string;
  /** 入れたときの目録の版。 */
  version: string;
  /** 読んだコミット。 */
  commit: string;
  author: string;
  license: string;
}
