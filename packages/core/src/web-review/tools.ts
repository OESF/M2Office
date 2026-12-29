/**
 * @file Webの分析のツール（仕様書 第34.10節・第34.18節・第34.19節）。月の便り・数字の問い・状態（始める前の手伝い）・サイトの選び直し・直すべき所。
 * 秘書と付属の業務「Web について聞く」、週次ブリーフが使う。
 *
 * 会社が Webの分析を切っているときと、利用範囲の外の人には「使えない」と返す（呼ぶたびに `ctx.webReview.access()` で確かめる）。
 * 数字はプログラムが計算したものを返す。推論はそれを言葉にするだけ（ADR-0067 決定 6）。
 */

import {
  WEB_REVIEW_BREAKDOWNS, WEB_REVIEW_FINDING_LABELS, WEB_REVIEW_FINDING_STATUS_LABELS, WEB_REVIEW_METRICS, WEB_REVIEW_PERIODS,
  type WebReviewBreakdown, type WebReviewMetric, type WebReviewPeriod, type WebReviewSettings,
} from '@m2office/shared';
import type { ReturnSpec, Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import type { WebReviewService } from './service.js';

/** ツールに渡す Webの分析の文脈。 */
export interface WebReviewToolContext {
  service: WebReviewService;
  /**
   * 依頼者がいま Webの分析を使えるか。使えるなら会社の設定を返す。
   *
   * @returns 使えなければ `null`
   */
  access(): Promise<WebReviewSettings | null>;
}

const UNAVAILABLE = { available: false, reason: 'Webの分析は使えません（会社で切っているか、利用範囲の外です）' };
const PATH = '/web-review';
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

async function serviceOf(ctx: ToolContext): Promise<WebReviewService | null> {
  if (!ctx.webReview) return null;
  return (await ctx.webReview.access()) ? ctx.webReview.service : null;
}

/** 画面のリンクの定義。 */
const PATH_RETURNS = rStr('画面のリンク（Webの分析）');

/** 便りの数字 1 つ（今月・前の月・前の年の同じ月。取れなければ null）。 */
const NUMBER_RETURNS = (what: string, more: Record<string, ReturnSpec> = {}): ReturnSpec => rObj({
  value: rNum(`${what}（その月）`, { nullable: true }),
  previous: rNum(`${what}（前の月）`, { nullable: true }),
  lastYear: rNum(`${what}（前の年の同じ月）`, { nullable: true }),
  ...more,
}, `${what}。取れなければ null`);

/** 月の便りの数字（`WebReviewFigures`。プログラムが API の値から計算したもの）。 */
const FIGURES_RETURNS: ReturnSpec = rObj({
  month: rStr('対象の月（YYYY-MM）'),
  start: rStr('期間の始め（YYYY-MM-DD）'),
  end: rStr('期間の終わり（YYYY-MM-DD）'),
  few: rBool('来た人が少ない月か（true なら率の上下を言わない）'),
  analytics: rObj({
    users: NUMBER_RETURNS('サイトに来た人'),
    newUsers: NUMBER_RETURNS('新しく来た人'),
    sessions: NUMBER_RETURNS('サイトに来た回数'),
    pageViews: NUMBER_RETURNS('ページが見られた回数'),
    engagementRate: NUMBER_RETURNS('じっくり読まれた割合（0〜1）'),
    inquiries: NUMBER_RETURNS('問い合わせのページへ進んだ数', { basis: rStr('数え方（keyEvents はキーイベント、pages は問い合わせのページを見た回数）', { enum: ['keyEvents', 'pages'] }) }),
    sources: rArr(rObj({ label: rStr('どこから来たか'), sessions: rNum('来た回数') }, '来た元 1 つ'), 'どこから来たか（多い順）'),
    topPages: rArr(rObj({ path: rStr('ページのパス'), title: rStr('ページの題名'), views: rNum('見られた回数') }, 'ページ 1 つ'), 'よく見られたページ（上位 5）'),
    mobileShare: rNum('スマホの割合（0〜1）', { nullable: true }),
    regions: rArr(rObj({ label: rStr('都道府県'), users: rNum('来た人') }, '都道府県 1 つ'), '都道府県（上位 3）'),
  }, 'アナリティクスの数字（取れなければ null）', { nullable: true }),
  search: rObj({
    impressions: NUMBER_RETURNS('検索で表示された回数'),
    clicks: NUMBER_RETURNS('検索で押された回数'),
    ctr: NUMBER_RETURNS('検索で表示されて押された割合（0〜1）'),
    position: NUMBER_RETURNS('検索の平均の順位（小さいほど上位）'),
    topQueries: rArr(rObj({ query: rStr('検索の言葉（検索した人が書いたもの）', { external: true }), clicks: rNum('押された回数'), impressions: rNum('表示された回数') }, '言葉 1 つ'), '押された言葉（上位 5）'),
    risingQueries: rArr(rObj({ query: rStr('検索の言葉（検索した人が書いたもの）', { external: true }), clicks: rNum('押された回数'), previous: rNum('前の月に押された回数') }, '言葉 1 つ'), '伸びた言葉（上位 3）'),
  }, 'Search Console の数字（取れなければ null）', { nullable: true }),
  missing: rArr(rStr('取れなかったものと理由'), '取れなかったもの'),
  inquiryRecords: opt(rObj({
    value: rNum('その月の問い合わせの件数'),
    previous: rNum('前の月の件数'),
    bySource: rArr(rObj({ label: rStr('どこから来たか'), count: rNum('件数') }, '来た元 1 つ'), '来た元ごとの件数'),
  }, '問い合わせの記録の件数（使っていなければ null か無い）', { nullable: true })),
  competitors: opt(rObj({
    changes: rNum('競合の公開のページの、その月の変化の数'),
    kinds: rArr(rObj({ label: rStr('種類'), count: rNum('数') }, '種類 1 つ'), '種類ごとの数（競合の名前は入れない）'),
  }, '競合の動きの数（使っていなければ null か無い）', { nullable: true })),
  closureDays: opt(rNum('その月の休業の日数')),
  noRecord: opt(rObj({ analytics: opt(rStr('アナリティクスの記録が無いわけ')), search: opt(rStr('Search Console の記録が無いわけ')) }, 'つながっているが、その月の記録がまだ無いもの（取れなかったのとは違う）')),
  trend: opt(rArr(rObj({
    month: rStr('月（YYYY-MM）'), users: rNum('サイトに来た人', { nullable: true }), clicks: rNum('検索で押された回数', { nullable: true }),
  }, '1 か月'), '13 か月の移り変わり（古い順。数字の無い月は null）')),
}, '便りの数字（プログラムが計算したもの）');

/** 直すべき所の依頼文の下書き（送らない）。 */
const REQUEST_DRAFT_RETURNS = (what: string): ReturnSpec => rObj({
  subject: rStr('件名'),
  body: rStr('本文'),
}, what, { nullable: true });

const list = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}（${v}）`).join('・');

/**
 * 月の便り（「先月の Web はどうだった？」）。
 *
 * @remarks 危険度 `read`。便りを作るのはワーカー（毎月 3 日）だけで、ここでは作らない
 */
export const webReviewReport: Tool = {
  name: 'web_review.report',
  risk: 'read',
  activityLabel: 'Web の便りを読んでいます',
  helpText: '会社の Web サイトの月の便り（要約・よかったこと・気になること・次にやること）を読みます',
  description: '会社の Web サイトの月の便りを返す。month（YYYY-MM）を言われなければいちばん新しいもの。recent が true なら、この 8 日に届いた便りの要点だけ（週次ブリーフ用。無ければ返さない）',
  args: {
    properties: {
      month: { type: 'string', description: '月（YYYY-MM）' },
      recent: { type: 'boolean', description: 'この 8 日に届いた便りの要点だけ' },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。recent のときは month・summary・next・path だけを返す。 */
  returns: {
    properties: {
      ...common('untrusted', 'note'),
      path: PATH_RETURNS,
      report: opt({ type: 'object', nullable: true, description: '便りがまだ無いときだけ null（ほかのときは無い）' }),
      month: opt(rStr('便りの月（YYYY-MM。web_review.report の month に渡せる）', { label: true })),
      summary: opt(rStr('要約（3 行まで。検索の言葉やページの題名を含むことがある）', { external: true })),
      good: opt(rStr('よかったこと', { external: true })),
      concern: opt(rStr('気になること', { external: true })),
      next: opt(rArr(rStr('次にやること 1 つ', { external: true }), '次にやること（1〜3 つ）')),
      figures: opt(FIGURES_RETURNS),
      missing: opt(rArr(rStr('取れなかったものと理由'), '取れなかったもの（figures.missing と同じ）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    if (args['recent'] === true) {
      const r = await service.recentSummary(ctx.tenantId);
      return r ? { available: true, untrusted: true, ...r, path: PATH } : { available: false, reason: 'この 8 日に届いた Web の便りはありません' };
    }
    const month = /^\d{4}-\d{2}$/.test(str(args['month'])) ? str(args['month']) : undefined;
    const r = await service.report(ctx.tenantId, month);
    if (!r) {
      const st = await service.status(ctx.tenantId);
      // 始める前（つないでいない・選んでいない）は「読めない」。始めていて便りがまだ無いだけなら、空として返す
      if (st.state !== 'ready') return { available: false, reason: st.advice, path: PATH };
      return { available: true, report: null, note: 'まだ便りがありません。毎月 3 日の朝に先月の分が届きます', path: PATH };
    }
    return {
      available: true, untrusted: true, month: r.month, summary: r.summary, good: r.good, concern: r.concern, next: r.next,
      figures: r.figures, missing: r.figures.missing, path: `${PATH}/${r.month}`,
    };
  },
};

/**
 * 数字の問い（「先月、料金のページは何人見た？」）。決まった指標と切り口の組み合わせだけを呼ぶ。
 *
 * @remarks 危険度 `read`。集計の数字だけを読む（個人の閲覧の履歴は扱わない）
 */
export const webReviewAsk: Tool = {
  name: 'web_review.ask',
  risk: 'read',
  activityLabel: 'Web の数字を調べています',
  helpText: 'アナリティクスと Search Console から、決まった指標と切り口で数字を読みます。期間と比べた相手を添えて答えます',
  description: [
    '会社の Web サイトの数字を読む。質問を次の決まった値に直して呼ぶ（一覧に無い組み合わせは扱わない）。',
    `metric: ${list(WEB_REVIEW_METRICS)}。`,
    `breakdown: ${list(WEB_REVIEW_BREAKDOWNS)}（アナリティクスの指標は none・page・source・device・region、検索の指標は none・searchQuery・searchPage・device）。`,
    `period: ${list(WEB_REVIEW_PERIODS)}。言われなければ lastMonth。custom なら start と end（YYYY-MM-DD）。`,
    'contains は、ページの URL か検索の言葉に含む文字（「料金のページ」なら price や料金。分からなければ breakdown を page にして一覧から探す）。',
  ].join(''),
  args: {
    properties: {
      metric: { type: 'string', enum: Object.keys(WEB_REVIEW_METRICS), description: '指標' },
      breakdown: { type: 'string', enum: Object.keys(WEB_REVIEW_BREAKDOWNS), description: '切り口' },
      period: { type: 'string', enum: Object.keys(WEB_REVIEW_PERIODS), description: '期間' },
      start: { type: 'string', description: '期間の始め（custom のとき。YYYY-MM-DD）' },
      end: { type: 'string', description: '期間の終わり（custom のとき。YYYY-MM-DD）' },
      contains: { type: 'string', description: 'ページの URL か検索の言葉に含む文字' },
    },
    required: ['metric'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...common('untrusted', 'note'),
      path: opt(PATH_RETURNS),
      metric: rStr('指標の名前（「サイトに来た人」など）'),
      breakdown: rStr('切り口の名前（「ページ」など。切り口なしなら null）', { nullable: true }),
      period: rObj({ start: rStr('始め（YYYY-MM-DD）'), end: rStr('終わり（YYYY-MM-DD）'), label: rStr('期間の言い方（「9 月」など）') }, '期間'),
      compare: rObj({ start: rStr('始め（YYYY-MM-DD）'), end: rStr('終わり（YYYY-MM-DD）') }, '比べた期間（直前の同じ長さの期間）'),
      value: rNum('期間の値（取れなければ null。割合は 0〜1）', { nullable: true }),
      previous: rNum('比べた期間の値（取れなければ null）', { nullable: true }),
      change: rNum('比べた期間からの増減の率（%。出せなければ null）', { nullable: true }),
      rows: rArr(rObj({
        label: rStr('切り口の値（ページ・検索の言葉・端末など。検索の言葉は検索した人が書いたもの）', { external: true }),
        value: rNum('期間の値'),
        previous: rNum('比べた期間の値（無ければ null）', { nullable: true }),
      }, '切り口の 1 行'), '切り口ごとの値（切り口なしなら空）'),
      // 共通の source（データの出どころ）とは値が違う。いまの名前のまま書き起こした（第54.4.2節「いまの名前を変えずに書き起こす」）
      source: rStr('数字の出どころ（アナリティクスか Search Console）', { enum: ['アナリティクス', 'Search Console'] }),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const r = await service.ask(ctx.tenantId, {
      metric: str(args['metric']) as WebReviewMetric,
      breakdown: (str(args['breakdown']) || 'none') as WebReviewBreakdown,
      period: (str(args['period']) || 'lastMonth') as WebReviewPeriod,
      ...(str(args['start']) ? { start: str(args['start']) } : {}),
      ...(str(args['end']) ? { end: str(args['end']) } : {}),
      ...(str(args['contains']) ? { contains: str(args['contains']) } : {}),
    });
    if ('error' in r) return { available: false, reason: r.error, path: PATH };
    // 検索の言葉は検索した人が書いたもの（不変則 I-6）
    return { available: true, ...(str(args['breakdown']) === 'searchQuery' ? { untrusted: true } : {}), ...r, note: '数字は Google の集計の値です。比べた相手は直前の同じ長さの期間です', path: PATH };
  },
};

/**
 * 状態と始める前の手伝い（「アナリティクスとつなぎたい」）。
 *
 * @remarks 危険度 `read`。依頼文は下書きを返すだけで、送らない
 */
export const webReviewStatus: Tool = {
  name: 'web_review.status',
  risk: 'read',
  activityLabel: 'Webの分析の状態を調べています',
  helpText: 'Google とつないだか・選んだプロパティとサイト・次にすることを読みます。制作会社への依頼文の下書きも作ります（送りません）',
  description: 'Webの分析の状態（つないだか・選んだアナリティクスのプロパティと Search Console のサイト・次にすること・制作会社に閲覧の権限をもらう依頼文の下書き）を返す',
  args: { properties: {} },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      state: rStr('状態（off は切っている、notConnected はつないでいない、noWebsite は会社情報に Web サイトが無い、apiDisabled は Google Cloud の API が有効でない、nothingVisible はプロパティもサイトも見えない、choose は選ぶのを待つ、ready は使える）', {
        enum: ['off', 'notConnected', 'noWebsite', 'apiDisabled', 'nothingVisible', 'choose', 'ready'],
      }),
      connection: rObj({
        email: rStr('担当の Google アカウント'),
        connectedByName: rStr('つないだ人の名前（引けなければ空）'),
        connectedAt: rStr('つないだ日時（ISO 8601）'),
      }, '担当の許可（つないでいなければ null）', { nullable: true }),
      property: rObj({ id: rStr('プロパティの ID（properties/123 の形）'), name: rStr('プロパティの名前', { label: true }) }, '選んだアナリティクスのプロパティ（選んでいなければ null）', { nullable: true }),
      siteUrl: rStr('選んだ Search Console のサイト（選んでいなければ null）', { nullable: true }),
      advice: rStr('次にすること（1 文。ready なら空）'),
      requestDraft: REQUEST_DRAFT_RETURNS('制作会社に閲覧の権限をもらう依頼文の下書き（nothingVisible のときだけ。送らない。ほかは null）'),
      settingsPath: rStr('設定の画面のリンク（拡張機能）'),
    },
  },
  async invoke(_args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    return { available: true, ...(await service.status(ctx.tenantId)), settingsPath: '/admin/extensions' };
  },
};

/**
 * プロパティとサイトを選び直す（「サイトは 〇〇 のほう」）。管理者だけ。
 *
 * @remarks 危険度 `write-internal`。会社の設定を変えるだけで、外には何も出さない
 */
export const webReviewSelect: Tool = {
  name: 'web_review.select',
  risk: 'write-internal',
  activityLabel: 'Webの分析のサイトを選び直しています',
  helpText: '見るアナリティクスのプロパティと Search Console のサイトを、見られるものの中から選び直します（管理者だけ）',
  description: '見るアナリティクスのプロパティか Search Console のサイトを選び直す（管理者だけ）。property と site には、名前か URL の一部を入れる（見られるものの中から、それを含むものが 1 つに決まれば選ぶ）',
  args: {
    properties: {
      property: { type: 'string', description: 'プロパティの名前か URL の一部' },
      site: { type: 'string', description: 'サイトの URL の一部' },
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    if (!(await service.isAdmin(ctx.tenantId, ctx.userId))) return { available: false, reason: '選び直せるのは管理者だけです' };
    const c = await service.candidates(ctx.tenantId);
    if ('error' in c) return { available: false, reason: c.error };
    const want = { p: str(args['property']).toLowerCase(), s: str(args['site']).toLowerCase() };
    const props = want.p ? c.properties.filter((p) => `${p.name} ${p.uris.join(' ')} ${p.id}`.toLowerCase().includes(want.p)) : [];
    const sites = want.s ? c.sites.filter((s) => s.siteUrl.toLowerCase().includes(want.s)) : [];
    if ((want.p && props.length !== 1) || (want.s && sites.length !== 1) || (!want.p && !want.s)) {
      return { available: false, reason: '1 つに決められませんでした。次の中から名前か URL で選んでください', properties: c.properties.map((p) => ({ name: p.name, uris: p.uris })), sites: c.sites.map((s) => s.siteUrl) };
    }
    const err = await service.select({ tenantId: ctx.tenantId, userId: ctx.userId }, {
      ...(want.p ? { propertyId: props[0]!.id } : {}), ...(want.s ? { siteUrl: sites[0]!.siteUrl } : {}),
    });
    if (err) return { available: false, reason: err };
    return { available: true, property: want.p ? props[0]!.name : undefined, site: want.s ? sites[0]!.siteUrl : undefined, path: PATH };
  },
};

/**
 * 直すべき所（「Web で直したほうがいい所は？」「制作会社に頼む文を書いて」）。
 *
 * @remarks 危険度 `read`。依頼文は下書きを返すだけで、送らない
 */
export const webReviewFindings: Tool = {
  name: 'web_review.findings',
  risk: 'read',
  activityLabel: 'Web の直すべき所を調べています',
  helpText: '週に 1 回の見回りで見つけた、Web サイトの直すべき所（理由・直し方・制作会社への依頼文の下書き）を読みます',
  description: 'Web サイトの直すべき所（新しい・見たもの。見つけた新しい順に 10 まで）を返す。種類・ページか検索の言葉・理由と直し方（advice）・制作会社への依頼文の下書き（requestDraft。コラムには無い）・コラムならその印。kind で種類を絞れる',
  args: {
    properties: {
      kind: { type: 'string', enum: Object.keys(WEB_REVIEW_FINDING_LABELS), description: '種類で絞る' },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...common('untrusted'),
      path: PATH_RETURNS,
      checkedAt: rStr('最後に見回った日時（ISO 8601。まだなら null）', { nullable: true }),
      items: rArr(rObj({
        id: rStr('直すべき所の ID（web_review.request_send の findingId に渡す）'),
        kind: rStr('種類（「スマホで遅いページ」など）'),
        page: rStr('ページの題名か検索の言葉', { label: true, external: true }),
        target: rStr('対象（ページの URL かパス、または検索の言葉）', { external: true }),
        status: rStr('状態', { enum: ['新しい', '見た', '済んだ', '見送り'] }),
        advice: rStr('何が起きているか・どう直すとよいか', { external: true }),
        requestDraft: REQUEST_DRAFT_RETURNS('制作会社への依頼文の下書き（送らない。コラムと検索の言葉には無く null）'),
        column: rStr('コラムのページならその印（ほかは null）', { nullable: true }),
      }, '直すべき所 1 つ'), '直すべき所（新しい・見たもの。見つけた新しい順に 10 まで）'),
      note: rStr('一覧が空のときの知らせ（まだ見回っていない・見つかっていない。空でなければ null）', { nullable: true }),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const kind = str(args['kind']);
    const items = (await service.findings(ctx.tenantId)).filter((f) => !kind || f.kind === kind).slice(0, 10);
    const checkedAt = (await ctx.webReview!.access())?.checkedAt ?? null;
    return {
      // ページの題名と検索の言葉は、外の人が書いたものを含む（不変則 I-6）
      available: true, ...(items.length ? { untrusted: true } : {}), checkedAt,
      items: items.map((f) => ({
        id: f.id, kind: WEB_REVIEW_FINDING_LABELS[f.kind], page: f.title, target: f.target, status: WEB_REVIEW_FINDING_STATUS_LABELS[f.status],
        advice: f.advice, requestDraft: f.requestDraft, column: f.columnId ? 'コラム（画面の「書き直しを頼む」で直せる）' : null,
      })),
      note: items.length ? null : checkedAt ? '直すべき所は見つかっていません' : 'まだ見回っていません。週に 1 回、自動で探します',
      path: PATH,
    };
  },
};

/**
 * 制作会社に依頼文を送る（付属の業務「Web の依頼文を送る」が承認の後に呼ぶ。第34.21節）。
 *
 * @remarks 危険度 `external-send`。承認の画面に宛先・差出人・件名・本文を出す。窓口のアカウントが無ければ本人の Gmail で送る
 */
export const webReviewRequestSend: Tool = {
  name: 'web_review.request_send',
  risk: 'external-send',
  activityLabel: '制作会社に依頼文を送っています',
  helpText: '直すべき所の依頼文を、承認の後に制作会社へ送ります',
  description: '直すべき所（findingId）の依頼文を、宛先（to）に送る。承認の後だけ',
  args: { properties: { findingId: { type: 'string', description: '直すべき所の ID（web_review.findings の結果の id）' }, to: { type: 'string', description: '宛先のメールアドレス' } }, required: ['findingId', 'to'] },
  returns: {
    properties: {
      sent: rBool('送ったか。false なら available も false で、理由は reason'),
      findingId: opt(rStr('依頼した直すべき所の ID')),
      to: opt(rStr('送った先のメールアドレス', { external: true })),
      path: opt(PATH_RETURNS),
    },
  },
  google: { scope: 'gmail.send', level: 'sensitive' },
  planKey: (args) => `web-review-request:${str(args['findingId'])}`,
  async prepare(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { kind: 'problem', reason: UNAVAILABLE.reason };
    const p = await service.requestPreview(ctx.tenantId, str(args['findingId']), str(args['to']) || undefined);
    if ('error' in p) return { kind: 'problem', reason: p.error };
    return {
      kind: 'ready', args: { findingId: str(args['findingId']), to: p.to, digest: p.digest }, audience: 'external',
      shown: [`宛先: ${p.to}`, `差出人: ${p.from}`, `件名: ${p.subject}`, '', p.body].join('\n'),
    };
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const r = await service.sendRequest({ tenantId: ctx.tenantId, userId: ctx.userId }, str(args['findingId']), str(args['to']), str(args['digest']),
      (m) => ctx.connector.mail.send({ tenantId: ctx.tenantId, userId: ctx.userId }, { to: [m.to], cc: [], subject: m.subject, body: m.body, replyTo: null }));
    if ('error' in r) return { available: false, sent: false, reason: r.error };
    return { available: true, sent: true, findingId: str(args['findingId']), to: r.to, path: PATH };
  },
};

/** Webの分析のツール。 */
export const WEB_REVIEW_TOOLS: Tool[] = [webReviewReport, webReviewAsk, webReviewStatus, webReviewSelect, webReviewFindings, webReviewRequestSend];
