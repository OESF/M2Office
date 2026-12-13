/**
 * @file お知らせの作成のツール（仕様書 第35.9節）。下書きを作る・直す・承認へ進める・一覧と LINE の残り・出す（承認の後）。
 * 秘書と付属の業務が使う。
 *
 * 会社がお知らせの作成を切っているときと、利用範囲の外の人には「使えない」と返す（呼ぶたびに `ctx.announcements.access()` で確かめる）。
 * **出すのは承認の後だけ**（`announcements.publish` は危険度 `external-send`。承認の画面に出し先ごとの見え方を出す）。
 */

import { ANNOUNCEMENT_CHANNEL_LABELS, ANNOUNCEMENT_STATUS_LABELS, type Announcement, type AnnouncementChannel, type AnnouncementSettings } from '@m2office/shared';
import type { Tool, ToolContext } from '../tools/registry.js';
import { common, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import { periodText, type DraftFixed } from './draft.js';
import type { AnnouncementService } from './service.js';

/** ツールに渡すお知らせの作成の文脈。 */
export interface AnnouncementToolContext {
  service: AnnouncementService;
  /**
   * 依頼者がいまお知らせの作成を使えるか。使えるなら会社の設定を返す。
   *
   * @returns 使えなければ `null`
   */
  access(): Promise<AnnouncementSettings | null>;
}

const UNAVAILABLE = { available: false, reason: 'お知らせの作成は使えません（会社で切っているか、利用範囲の外です）' };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

async function serviceOf(ctx: ToolContext): Promise<AnnouncementService | null> {
  if (!ctx.announcements) return null;
  return (await ctx.announcements.access()) ? ctx.announcements.service : null;
}

const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });

/** お知らせの画面の場所。 */
export const announcementPath = (id: string) => `/announcements/${encodeURIComponent(id)}`;

/** 秘書に返す 1 件の形。 */
function brief(a: Announcement) {
  return {
    path: announcementPath(a.id), title: a.title, status: ANNOUNCEMENT_STATUS_LABELS[a.status],
    period: periodText(a.startDate, a.endDate) || null, publishAt: a.publishAt, channels: a.channels.map((c) => ANNOUNCEMENT_CHANNEL_LABELS[c]),
  };
}

/** お知らせの ID（入れるもの）。 */
const ANNOUNCEMENT_ID_ARG = {
  type: 'string',
  description: 'お知らせの ID（announcements.draft・announcements.list の結果の announcementId か id）。省くと、頼んだ本人が作ったいちばん新しい下書き',
} as const;

/** 入れるもののお知らせの ID。無ければ `null`（頼んだ本人のいちばん新しい下書きを使う）。 */
const idOf = (args: Record<string, unknown>) => str(args['announcementId']) || null;

/** 1 件の形（{@link brief}）と、お知らせの ID の返すもの。 */
const BRIEF_RETURNS = {
  announcementId: rStr('お知らせの ID（announcements.revise・announcements.recipients・announcements.submit の announcementId に渡す）'),
  path: rStr('お知らせの画面の場所'),
  title: rStr('題名', { label: true }),
  status: rStr('状態', { enum: Object.values(ANNOUNCEMENT_STATUS_LABELS) }),
  period: rStr('期間（「12 月 28 日（月）〜1 月 5 日（火）」の形。無ければ null）', { nullable: true }),
  publishAt: rStr('出す予約の日時（ISO 8601。予約が無ければ null）', { nullable: true }),
  channels: rArr(rStr('出し先', { enum: Object.values(ANNOUNCEMENT_CHANNEL_LABELS) }), '出し先'),
};

/** 出し先の ID か名前（「LINE」「Web サイト」）を、出し先の ID にする。読めないものはそのまま残す（処理が断る）。 */
function channelOf(v: unknown): AnnouncementChannel {
  const t = str(v);
  const byLabel = (Object.entries(ANNOUNCEMENT_CHANNEL_LABELS) as [AnnouncementChannel, string][]).find(([, label]) => label === t)?.[0];
  return byLabel ?? (t.toLowerCase() as AnnouncementChannel);
}

/** 日付・日時の入れるもの。`null` は「無し」と決めたもの、空や無いものは推論に任せる（`undefined`）。 */
const nullableOf = (v: unknown): string | null | undefined => (v === null ? null : str(v) || undefined);

/** 下書きの決まった値（入れるもの）を読む。渡さなかった項目は `undefined` のまま（推論で決める）。 */
function fixedOf(args: Record<string, unknown>): DraftFixed {
  const f: DraftFixed = {};
  if (str(args['title'])) f.title = str(args['title']);
  if (typeof args['body'] === 'string' && args['body'].trim()) f.body = args['body'];
  const start = nullableOf(args['startDate']);
  const end = nullableOf(args['endDate']);
  const at = nullableOf(args['publishAt']);
  if (start !== undefined) f.startDate = start;
  if (end !== undefined) f.endDate = end;
  if (at !== undefined) f.publishAt = at;
  const ch = args['channels'];
  if (Array.isArray(ch)) f.channels = [...new Set(ch.map(channelOf))];
  else if (typeof ch === 'string' && ch.trim()) f.channels = [channelOf(ch)];
  return f;
}

/**
 * お知らせの下書きを作る（第35.5節 ②）。
 *
 * @remarks 危険度 `write-internal`。社内の下書きを作るだけで、外には何も出さない。
 * 頼みの文から推論で中身を決める。決まった値（題名・本文・期間・予約・出し先）を渡せば、それは推論で変えない（仕様書 第54.4.5節）
 */
export const announcementsDraft: Tool = {
  name: 'announcements.draft',
  risk: 'write-internal',
  activityLabel: 'お知らせの下書きを作っています',
  helpText: '頼みから、お知らせの題名・本文・期間と、Web サイト・LINE・サイネージの画面ごとの文を作ります。出すのは承認の後です',
  description: [
    'お知らせの下書きを作る。request には依頼者の頼みをそのまま入れる（「年末年始の休業のお知らせを出して。12/28〜1/5」「夏季休業のお知らせ、LINE だけで」）。外には出さない。',
    '題名・本文・期間・予約・出し先が決まっているときは title・body・startDate・endDate・publishAt・channels に入れる（入れた値は変えずに使い、出し先ごとの文はそれに合わせて作る）。',
    'request が空でも、title か body があれば作る。返す announcementId は announcements.revise・recipients・submit に渡せる',
  ].join(''),
  args: {
    properties: {
      request: { type: 'string', description: '依頼者の頼み（そのまま）' },
      title: { type: 'string', description: '題名（80 字まで。決まっているときだけ）' },
      body: { type: 'string', description: '本文（Markdown。6,000 字まで。決まっているときだけ）' },
      startDate: { type: 'string', description: '期間の始め（YYYY-MM-DD。決まっているときだけ）' },
      endDate: { type: 'string', description: '期間の終わり（YYYY-MM-DD。決まっているときだけ）' },
      publishAt: { type: 'string', description: '出す予約の日時（ISO 8601。決まっているときだけ。無ければ承認したときに出す）' },
      channels: {
        type: 'array',
        items: { type: 'string', enum: ['web', 'line', 'mail', 'signage'], description: '出し先（web は Web サイト、line は LINE、mail はメール、signage はサイネージの画面）' },
        description: '出し先（決まっているときだけ。いまつないでいない出し先を入れると作らない）',
      },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...BRIEF_RETURNS,
      body: rStr('本文（Markdown）'),
      line: rStr('LINE の文（200 字まで）'),
      ...common('note'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const r = await service.draft(who(ctx), str(args['request']), fixedOf(args));
    if ('error' in r) return { available: false, reason: r.error };
    const a = r.announcement;
    return { available: true, announcementId: a.id, ...brief(a), body: a.body, line: a.texts.line, note: '下書きを作りました。出すには承認が要ります' };
  },
};

/**
 * 下書きを直す（「もっと丁寧に」「来週月曜の朝 9 時に出して」）。
 *
 * @remarks 危険度 `write-internal`。ID を省いたときは、頼んだ本人が作ったいちばん新しい下書きだけを直す（ほかの人の下書きは暗に選ばない。仕様書 第54.4.5節）
 */
export const announcementsRevise: Tool = {
  name: 'announcements.revise',
  risk: 'write-internal',
  activityLabel: 'お知らせを直しています',
  helpText: '自分が作ったいちばん新しいお知らせの下書き（お知らせを指したときはそのお知らせ）を、頼みに合わせて直します（書き方・予約の日時）',
  description: [
    'お知らせの下書きを直す。announcementId で直すお知らせを指す（省くと、頼んだ本人が作ったいちばん新しい下書き）。',
    'instruction は書き方の頼み（「もっと丁寧に」）、publishAt は予約の日時（ISO。「来週月曜の朝 9 時に出して」なら、その日時を日本時間で計算して入れる）',
  ].join(''),
  args: {
    properties: {
      announcementId: ANNOUNCEMENT_ID_ARG,
      instruction: { type: 'string', description: '書き方の頼み' },
      publishAt: { type: 'string', description: '予約の日時（ISO 8601）' },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { ...BRIEF_RETURNS, body: rStr('直した後の本文（Markdown）') } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const r = await service.revise(who(ctx), idOf(args), str(args['instruction']), str(args['publishAt']) || null);
    if ('error' in r) return { available: false, reason: r.error };
    return { available: true, announcementId: r.announcement.id, ...brief(r.announcement), body: r.announcement.body };
  },
};

/**
 * 下書きのメールの宛先を、言葉で絞り直す（「取引先だけにして」「〇〇社は外して」。第35.19節）。
 *
 * @remarks 危険度 `write-internal`。宛先を直すだけで、送るのは承認の後。推論には頼みの言葉だけを渡す。
 * ID を省いたときは、頼んだ本人が作った、メールを出し先にしたいちばん新しい下書きだけを直す（仕様書 第54.4.5節）
 */
export const announcementsRecipients: Tool = {
  name: 'announcements.recipients',
  risk: 'write-internal',
  activityLabel: 'お知らせのメールの宛先を絞っています',
  helpText: '自分が作ったいちばん新しいお知らせの下書き（お知らせを指したときはそのお知らせ）の、メールの宛先を頼みに合わせて絞り直します（送るのは承認の後）',
  description: [
    'お知らせの下書きの、メールの宛先を絞り直す。announcementId で直すお知らせを指す（省くと、頼んだ本人が作った、メールを出し先にしたいちばん新しい下書き）。',
    'request は宛先の頼み（「名刺を交換した取引先だけにして」「〇〇社は外して」）を要約せずそのまま入れる',
  ].join(''),
  args: {
    properties: {
      announcementId: ANNOUNCEMENT_ID_ARG,
      request: { type: 'string', description: '宛先の頼み' },
    },
    required: ['request'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      done: rStr('何をしたかの一文（「「…」のメールの宛先を、… 42 人にしました」。当たる人がいなければ、宛先を変えていないこと）'),
      announcementId: BRIEF_RETURNS.announcementId,
      path: BRIEF_RETURNS.path,
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const r = await service.reviseRecipients(who(ctx), str(args['request']), idOf(args));
    if ('error' in r) return { available: false, reason: r.error };
    return { available: true, done: r.text, announcementId: r.announcementId, path: announcementPath(r.announcementId) };
  },
};

/**
 * 下書きを承認へ進める（「承認へ進めて」）。付属の業務「お知らせを出す」の実行を始め、承認を待つ実行の ID を返す（待たない）。
 *
 * @remarks 危険度 `write-internal`。承認の依頼を出すだけで、出すのは承認の後。
 * ID を省いたときは、頼んだ本人が作ったいちばん新しい下書きだけを選ぶ（仕様書 第54.4.5節）。
 * 出し終わり・出せなかった出し先・実行の失敗は、頼んだ人への知らせで伝わる
 */
export const announcementsSubmit: Tool = {
  name: 'announcements.submit',
  risk: 'write-internal',
  activityLabel: 'お知らせを承認へ進めています',
  helpText: '自分が作ったいちばん新しいお知らせの下書き（お知らせを指したときはそのお知らせ）を、承認へ進めます。出すのは承認の後です',
  description: [
    'お知らせの下書きを承認へ進める（管理者か承認者が承認すると出る）。announcementId で進めるお知らせを指す（省くと、頼んだ本人が作ったいちばん新しい下書き）。',
    '承認を待たずに、承認を待つ実行の ID（runId）と状態を返す。出し終わりと失敗は、頼んだ人に知らせで届く',
  ].join(''),
  args: { properties: { announcementId: ANNOUNCEMENT_ID_ARG } },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...BRIEF_RETURNS,
      runId: rStr('承認を待つ実行（付属の業務「お知らせを出す」）の ID'),
      ...common('note'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const id = idOf(args);
    const targetId = id ?? (await service.latestOwnDraft(who(ctx)))?.id ?? null;
    if (!targetId) return { available: false, reason: '承認へ進める、あなたが作った下書きがありません（ほかの人の下書きは、お知らせの ID で指してください）' };
    // すでに承認へ進めていれば、重ねて始めず、待っている実行を返す（失敗ではない）
    const before = await service.detail(who(ctx), targetId);
    if (before?.announcement.status === 'awaiting' && before.announcement.runId) {
      return { available: true, announcementId: targetId, ...brief(before.announcement), runId: before.announcement.runId, note: 'すでに承認へ進めています。管理者か承認者が承認すると出ます' };
    }
    const r = await service.submit(who(ctx), targetId);
    if ('error' in r) return { available: false, reason: r.error, ...(id && r.error.includes('見つかりません') ? {} : { announcementId: targetId, path: announcementPath(targetId) }) };
    const after = await service.detail(who(ctx), targetId);
    if (!after) return { available: false, reason: 'お知らせが見つかりません' };
    return { available: true, announcementId: targetId, ...brief(after.announcement), runId: r.runId, note: '承認へ進めました。管理者か承認者が承認すると出ます' };
  },
};

/**
 * お知らせの一覧と、LINE の友だちの数・今月の残り（「LINE の友だちは何人？今月あと何通送れる？」）。
 *
 * @remarks 危険度 `read`
 */
export const announcementsList: Tool = {
  name: 'announcements.list',
  risk: 'read',
  activityLabel: 'お知らせを調べています',
  helpText: 'お知らせの一覧（下書き・予約・出したもの）と、LINE の友だちの数・今月あと何通送れるかを読みます',
  description: 'お知らせの一覧（新しい順に 10 件）と、LINE の友だちの数・今月の残りの数を返す',
  args: { properties: {} },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      items: rArr(rObj({
        id: rStr('お知らせの ID（announcements.publish の announcementId に渡す）'),
        path: rStr('お知らせの画面の場所'),
        title: rStr('題名', { label: true }),
        status: rStr('状態', { enum: Object.values(ANNOUNCEMENT_STATUS_LABELS) }),
        period: rStr('期間（「12 月 28 日（月）〜1 月 5 日（火）」の形。無ければ null）', { nullable: true }),
        publishAt: rStr('出す予約の日時（ISO 8601。予約が無ければ null）', { nullable: true }),
        channels: rArr(rStr('出し先', { enum: Object.values(ANNOUNCEMENT_CHANNEL_LABELS) }), '出し先'),
      }, 'お知らせ 1 件'), 'お知らせ（新しい順。10 件まで）'),
      line: rObj({
        followers: rNum('友だちの数（読めなければ null）', { nullable: true }),
        limit: rNum('今月送れる通数（上限なしなら null）', { nullable: true }),
        used: rNum('今月送った通数'),
        remaining: rNum('今月の残りの通数（上限なしなら null）', { nullable: true }),
      }, 'LINE 公式アカウントの友だちの数と今月の残り（つないでいなければ null）', { nullable: true }),
      path: rStr('お知らせの一覧の画面の場所'),
    },
  },
  async invoke(_args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const list = await service.list(who(ctx), 10);
    const line = await service.lineStatus(ctx.tenantId);
    return { available: true, items: list.map((a) => ({ id: a.id, ...brief(a) })), line, path: '/announcements' };
  },
};

/**
 * 承認されたお知らせを出す（付属の業務「お知らせを出す」が承認の後に呼ぶ）。
 *
 * @remarks 危険度 `external-send`。Web への公開・LINE の一斉配信は社外への送信。承認の画面に出し先ごとの見え方・送る数を出す
 */
export const announcementsPublish: Tool = {
  name: 'announcements.publish',
  risk: 'external-send',
  activityLabel: 'お知らせを出しています',
  helpText: '承認されたお知らせを、Web サイト・LINE・サイネージの画面に出します（予約があればその時刻に）',
  description: '承認されたお知らせ（announcementId）を出し先ごとに出す。予約があれば予約にする。承認を通る',
  args: { properties: { announcementId: { type: 'string', description: 'お知らせの ID（announcements.draft・announcements.submit・announcements.list の結果の announcementId か id）' } }, required: ['announcementId'] },
  planKey: (args) => `announcement:${str(args['announcementId'])}`,
  async prepare(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { kind: 'problem', reason: UNAVAILABLE.reason };
    const id = str(args['announcementId']);
    const p = await service.preview(who(ctx), id).catch(() => null);
    const d = await service.detail(who(ctx), id).catch(() => null);
    if (!p || !d) return { kind: 'problem', reason: 'お知らせが見つかりません' };
    if (p.problems.length > 0) return { kind: 'problem', reason: p.problems.join('／') };
    const a = d.announcement;
    // メールの宛先は 1 人ずつ出す（承認する人が、誰に届くかを見て判断できるように。まとめてのメールと同じ）
    const people = a.channels.includes('mail') ? await service.mailRecipients(who(ctx), id).catch(() => []) : [];
    const lines = [
      `題名: ${a.title}`,
      a.startDate || a.endDate ? `期間: ${periodText(a.startDate, a.endDate)}（期間が終わったらサイネージの画面から外し、Web の記事の題名に「（終了しました）」を付けます）` : '',
      `出す日時: ${a.publishAt ? new Date(a.publishAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) : '承認したとき'}`,
      a.channels.includes('web') ? `■ Web サイト（${p.web}）\n${a.texts.web.title}\n${a.texts.web.body}` : '',
      a.channels.includes('line') ? `■ LINE（友だち ${p.line?.followers ?? '?'} 人に一斉配信。今月の残り ${p.line?.limit !== null && p.line ? `${Math.max(0, p.line.limit - p.line.used)} 通` : '上限なし'}。送った後は取り消せません）\n${a.texts.line}` : '',
      a.channels.includes('mail') && p.mail ? `■ メール（${p.mail.count} 人に、${p.mail.from}から 1 人に 1 通ずつ。配信を停止した人などは除きます。送った後は取り消せません）\n件名: ${a.texts.mail.subject}\n${a.texts.mail.body}\n宛先:\n${people.map((r) => `- ${r.name}${r.company ? `（${r.company}）` : ''} ${r.email}`).join('\n')}` : '',
      a.channels.includes('signage') ? `■ サイネージの画面（${p.screens.join('・')}）\n${[a.texts.signage.headline, a.texts.signage.period, a.texts.signage.detail ?? '', a.texts.signage.note].filter(Boolean).join('／')}` : '',
    ].filter(Boolean);
    return { kind: 'ready', args: { announcementId: id, digest: p.digest }, shown: lines.join('\n'), audience: 'external' };
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      announcementId: rStr('出したお知らせの ID'),
      status: rStr('出した（すぐに出した）か予約（予約の日時に出す。Web は予約公開で入れた）か', { enum: ['出した', '予約'] }),
      outputs: rArr(rObj({
        channel: rStr('出し先', { enum: Object.values(ANNOUNCEMENT_CHANNEL_LABELS) }),
        status: rStr('出し先の結果（waiting は予約の日時やサイトの業務を待っている、done は出した、failed は出せなかった、ended は期間の後に片付けた）', { enum: ['waiting', 'done', 'failed', 'ended'] }),
        reason: rStr('出せなかった理由（出せたら null）', { nullable: true }),
        link: rStr('Web の記事の URL（無ければ null）', { nullable: true }),
      }, '出し先 1 つの結果'), '出し先ごとの結果'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const id = str(args['announcementId']);
    if (!id) return { available: false, reason: 'お知らせの ID がありません' };
    const r = await service.publish(who(ctx), id, str(args['digest']));
    if ('error' in r) return { available: false, reason: r.error };
    return {
      available: true, announcementId: id, status: r.status === 'scheduled' ? '予約' : '出した',
      outputs: r.outputs.map((o) => ({ channel: ANNOUNCEMENT_CHANNEL_LABELS[o.channel], status: o.status, reason: o.reason || null, link: o.result.link ?? null })),
    };
  },
};

/**
 * 会社の営業日と、これからの休業の期間（「年末は何日まで営業？」「次の休みはいつ？」）。
 *
 * @remarks 危険度 `read`
 */
export const announcementsClosures: Tool = {
  name: 'announcements.closures',
  risk: 'read',
  activityLabel: '休業の予定を調べています',
  helpText: '会社の営業日（曜日と祝日）と、お知らせで出した休業の期間を読みます',
  description: '会社の営業する曜日・祝日を休むか・これからの休業の期間（お知らせで出したもの）を返す。「年末は何日まで営業？」「次の休みはいつ？」に答えるのに使う',
  args: { properties: {} },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...common('note'),
      businessDays: rStr('営業する曜日（「月・火・水・木・金」の形）'),
      holidaysClosed: rBool('祝日を休むか'),
      closures: rArr(rObj({
        period: rStr('期間（「12 月 28 日（月）〜1 月 5 日（火）」の形）', { label: true }),
        startDate: rStr('休業の始まり（YYYY-MM-DD）'),
        endDate: rStr('休業の終わり（YYYY-MM-DD）'),
      }, '休業の期間 1 つ'), 'これからの休業の期間（お知らせで出したもの。始まりの順。無ければ空で、note に知らせを添える）'),
    },
  },
  async invoke(_args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const r = await service.closures(ctx.tenantId);
    return { available: true, ...r, ...(r.closures.length ? {} : { note: 'お知らせで出した休業の期間はありません' }) };
  },
};

/**
 * お知らせを入れる WordPress の記事の種類を決める（「お知らせは news に入れて」。第45.20.2節）。
 *
 * @remarks 危険度 `write-internal`。会社の設定を変えるだけで、外には出さない。管理者の設定の画面でも変えられる
 */
export const announcementsWebTarget: Tool = {
  name: 'announcements.web_target',
  risk: 'write-internal',
  activityLabel: 'お知らせを入れる種類を決めています',
  helpText: 'お知らせを入れる会社の Web サイト（WordPress）の記事の種類（投稿・お知らせ（news）など）を決めます',
  description: 'お知らせを入れる WordPress の記事の種類を決める。restBase は種類の口の名前か表示名（「お知らせは news に入れて」なら news、「投稿に入れて」なら posts）',
  args: { properties: { restBase: { type: 'string', description: '記事の種類の口の名前か表示名' } }, required: ['restBase'] },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const r = await service.setWebTarget(who(ctx), str(args['restBase']));
    return 'error' in r ? { available: false, reason: r.error } : { available: true, done: `お知らせは「${r.name}」に入れます` };
  },
};

/** お知らせの作成のツール。 */
export const ANNOUNCEMENT_TOOLS: Tool[] = [announcementsDraft, announcementsRevise, announcementsRecipients, announcementsSubmit, announcementsList, announcementsPublish, announcementsClosures, announcementsWebTarget];
