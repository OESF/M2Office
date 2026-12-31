/**
 * @file 基盤が提供するツールの全体と、知識の検索と登録・会議の記録・文書作成のツール。
 *
 * 危険度は仕様書 第9.4節の区分に従う。
 * `external-send` 以上のツールは、定義に承認ゲートが無ければ実行前に拒否される。
 *
 * @see 仕様書 第9.4節 ツールと承認の対応
 */

import { randomUUID } from 'node:crypto';
import type { Tool } from './registry.js';
import { WORKSPACE_TOOLS } from './workspace.js';
import { FILE_TOOLS } from './files.js';
import { QUOTE_TOOLS } from './quote.js';
import { SCHEDULE_TOOLS } from '../scheduling/external.js';
import { DELIVERY_TOOLS } from '../deliveries/tools.js';
import { RECRUIT_TOOLS } from './recruit.js';
import { RESEARCH_TOOLS } from './research.js';
import { DOC_DRAFT_TOOLS } from './doc-drafts.js';
import { SHEET_DRAFT_TOOLS } from './sheet-drafts.js';
import { GOOGLE_TOOLS } from './google.js';
import { PROFILE_TOOLS } from './profile.js';
import { CARD_TOOLS } from '../cards/tools.js';
import { BRIEF_TOOLS } from '../brief/tools.js';
import { WEATHER_TOOLS } from '../weather/tools.js';
import { NOTICE_TOOLS } from '../notices/tools.js';
import { MEMO_TOOLS } from '../memos/tools.js';
import { EXTENSION_BUILDER_TOOLS } from '../extension-tables/builder-tools.js';
import { INVENTORY_TOOLS } from '../inventory/tools.js';
import { COLUMN_TOOLS } from '../columns/tools.js';
import { workStatus } from './work-status.js';
import { INQUIRY_TOOLS } from '../inquiries/tools.js';
import { SITE_CHAT_TOOLS } from '../site-chat/tools.js';
import { COUNTERPART_TOOLS } from '../counterparts/tools.js';
import { MAIL_TOOLS } from '../mail/tools.js';
import { COMPETITOR_TOOLS } from '../competitors/tools.js';
import { ANNOUNCEMENT_TOOLS } from '../announcements/tools.js';
import { CONTRACT_TOOLS } from '../contracts/tools.js';
import { SALES_DOC_TOOLS } from '../sales-docs/tools.js';
import { SUBSIDY_TOOLS } from '../subsidies/tools.js';
import { DECISION_TOOLS } from '../decisions/tools.js';
import { PRINT_DESIGN_TOOLS } from '../print-designs/tools.js';
import { MEDIA_STUDIO_TOOLS } from '../media-studio/tools.js';
import { LIBRARY_TOOLS } from '../library/tools.js';
import { RECEPTION_TOOLS } from '../reception/tools.js';
import { EXPENSE_TOOLS } from '../expenses/tools.js';
import { ACCOUNTING_TOOLS } from '../accounting/tools.js';
import { CRM_TOOLS } from '../crm/tools.js';
import { PROJECT_TOOLS } from '../projects/tools.js';
import { COMPANY_RULE_TOOLS } from '../company-rules/tools.js';
import { LAW_BULLETIN_TOOLS } from '../law-bulletins/tools.js';
import { SITE_UPDATE_TOOLS } from '../site-updates/tools.js';
import { COMPANY_DESIGN_TOOLS } from '../design/tools.js';
import { REPORT_EXPORT_TOOLS } from '../exports/tools.js';
import { MEMBER_TOOLS } from '../members/tools.js';
import { WEB_REVIEW_TOOLS } from '../web-review/tools.js';
import { HR_TOOLS } from '../hr/tools.js';
import { KNOWLEDGE_CATEGORY_LABEL, KNOWLEDGE_PRIORITY_NOTE, rewriteNote } from '../knowledge/search.js';
import { approvedArtifact, jstDate } from './approved-artifact.js';
import { common, opt, rArr, rNum, rObj, rStr } from './returns.js';

/**
 * 組織知識を検索する。関係の深い節（条など）を、出典を伴って返す（仕様書 第11.7.4節）。
 *
 * @remarks 危険度 read。区画の外の人には区画内の節を、グループの外の人にはチーム記憶を返さない。見つからなければ `found: 0` を返し、推測させない。
 */
export const knowledgeSearch: Tool = {
  name: 'knowledge.search',
  risk: 'read',
  activityLabel: '社内の知識を調べています（リサーチ中）',
  helpText: '社内の知識（規程・議事録など）を調べます。区画の外の人には区画内の文書を見せません',
  description: '組織知識を検索し、関係の深い節（条など）を出典つきで返す。出典は citation をそのまま示す',
  args: { properties: { query: { type: 'string', description: '調べる言葉' } }, required: ['query'] },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { query: rStr('探した言葉'), hits: rArr(rObj({ kind: rStr('種類（社内規程・議事録・秘書が学んだこと など）'), citation: rStr('出典（文書名 › 見出しの経路）', { label: true }), title: rStr('文書の題名'), heading: rStr('節の見出し（無ければ空）'), source: rStr('登録したときの出典（リンク・ファイル名など）'), body: rStr('節の本文'), foundBy: opt(rStr('言葉が合わず、意味で見つけたときの印')), lawChange: opt(rStr('会社の決まりより後に法律が変わったときの、いまの法律。答えに必ず添える')) }, '見つけた節'), '見つけた節（関係の深い順）'), found: rNum('見つけた節の数'), priority: opt(rStr('食い違ったときの従い方')), rewrites: rArr(rObj({ from: rStr('もとの言葉'), to: rArr(rStr('読み替えた言葉'), '読み替えた言葉') }, '読み替え'), '言い換えで読み替えた言葉'), ...common('note') } },
  async invoke(args, ctx) {
    const query = String(args['query'] ?? '');
    // 言い換えは秘書が考える（第11.7.7.0節）
    const synonyms = ctx.expandQuery ? await ctx.expandQuery(query) : [];
    // 意味でも探す（第11.7.6節）。埋め込めなければ言葉だけで探す
    const { hits, rewrites } = await ctx.repo.searchKnowledge(ctx.tenantId, query, ctx.compartment, synonyms, {
      groups: await ctx.teamGroups?.() ?? [], ...(ctx.embedQuery ? { embed: ctx.embedQuery } : {}),
    });
    // 会社の決まりより法律のほうが強いので、追いついていない変更を添える（第63.19.1節）
    const law = await ctx.companyRules?.service.lawNotes(ctx.tenantId, hits.filter((h) => h.category === 'rule').map((h) => h.id)).catch(() => null);
    return {
      query,
      // 種類（社内規程・議事録・秘書が学んだこと）を添え、食い違えば社内規程に従わせる（第11.7.3節・第11.11.1節）
      hits: hits.map((h) => ({
        kind: KNOWLEDGE_CATEGORY_LABEL[h.category], citation: h.citation, title: h.title, heading: h.heading, source: h.source, body: h.body,
        // 言葉が合わず、意味だけで見つけた節。答えの出典の横に「言い換えで見つけました」と示す（第11.7.6.3節）
        ...(h.matchedBy === 'meaning' ? { foundBy: '言い換えで見つけました' } : {}),
        ...(law?.get(h.id) ? { lawChange: law.get(h.id)! } : {}),
      })),
      found: hits.length,
      ...(hits.length > 0 ? { priority: KNOWLEDGE_PRIORITY_NOTE } : {}),
      // 言い換えで読み替えた言葉。答えに「〜と読み替えて探しました」と示す（第11.7.7節）
      rewrites,
      ...(rewrites.length > 0 ? { note: rewriteNote(rewrites) } : {}),
    };
  },
};

/**
 * スキルの補助のファイルを読む（仕様書 第12.12.2節）。スキルと同じく、本文から参照したファイルを必要なときに開く。
 *
 * @remarks 危険度 read。読めるのは、実行中のスキルに入っていた Markdown・テキストだけ。書き手が用意した業務の資料として扱う
 */
export const skillRead: Tool = {
  name: 'skill.read',
  risk: 'read',
  activityLabel: 'スキルの資料を読んでいます',
  helpText: 'このスキルに入っている資料を読みます',
  description: 'このスキルの補助のファイル（本文で参照しているもの）を読む。path は本文に書かれた相対パス（例: reference.md）',
  args: { properties: { path: { type: 'string', description: 'ファイルの相対パス' } }, required: ['path'] },
  async invoke(args, ctx) {
    const want = String(args['path'] ?? '').replace(/^\.\//, '').trim();
    const files = ctx.skillFiles ?? [];
    const hit = files.find((f) => f.path === want) ?? files.find((f) => f.path.endsWith(`/${want}`) || f.path.split('/').pop() === want);
    return hit
      ? { path: hit.path, text: hit.text }
      : { found: false, reason: `このスキルに ${want} はありません`, files: files.map((f) => f.path) };
  },
};

/** 会議の記録を取得する。プロトタイプでは入力に貼り付けた本文を用いる。 */
export const meetingGetTranscript: Tool = {
  name: 'meeting.get_transcript',
  risk: 'read',
  activityLabel: '会議の記録を読んでいます',
  helpText: '会議の記録（文字起こし）を読みます',
  description: '会議の文字起こしを取得する',
  args: { properties: { transcript: { type: 'string', description: '会議の記録（文字起こし）' } }, required: ['transcript'] },
  async invoke(args) {
    const text = String(args['transcript'] ?? '');
    if (!text.trim()) {
      // 取得できなかった値を推測で埋めない（仕様書 第9.2節）
      return { available: false, reason: '文字起こしを取得できませんでした' };
    }
    return { available: true, text };
  },
};

/** 文書を生成して成果物として保存する。 */
export const documentCreate: Tool = {
  name: 'document.create',
  // 推論が書いた文を会社の置き場に保存するだけで、会社のデータを読まない（第16.3.7.1節）
  externalSafe: true,
  risk: 'draft',
  activityLabel: '資料を作成しています',
  helpText: '文書を作り、成果物として保存します。社外へは出しません',
  description: '文書を作成し、成果物として保存する',
  args: { properties: { kind: { type: 'string', description: '種類（例: minutes・reply）' }, title: { type: 'string', description: '題名' }, body: { type: 'string', description: '本文' } }, required: ['title', 'body'] },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { artifactId: rStr('成果物の ID（docs.create・knowledge.register に渡す）'), title: rStr('題名', { label: true }) } },
  async invoke(args, ctx) {
    const id = randomUUID();
    await ctx.repo.createArtifact({
      id,
      runId: ctx.runId,
      tenantId: ctx.tenantId,
      kind: String(args['kind'] ?? 'document'),
      title: String(args['title'] ?? '無題'),
      body: String(args['body'] ?? ''),
      createdAt: new Date().toISOString(),
    });
    return { artifactId: id, title: String(args['title'] ?? '無題') };
  },
};

/** 業務から登録した知識の出典。業務の名前を添えて、どこから来た知識かを示す。 */
const REGISTER_SOURCE = '業務「議事録の作成・共有」で作成';

/**
 * 実行で作った成果物を、そのまま組織知識として登録する（仕様書 第9.5.2節の手順 7、ADR-0010）。
 *
 * @remarks
 * 危険度 write-internal。社内の全員の秘書と業務から引けるようになる。
 * 本文は受け取らず、承認より前に作られていた成果物の本文を使う。記録に紛れ込んだ指示で、
 * 承認した人が見ていない文を知識に入れさせないため（不変則 I-6）。
 * 定義の承認ステップをすべて通ったあとでなければ登録しない。知識の ID は実行から決め、1 回の実行で 1 件とする。
 */
export const knowledgeRegister: Tool = {
  name: 'knowledge.register',
  risk: 'write-internal',
  activityLabel: '社内の知識に登録しています',
  helpText: '承認された議事録などを、そのまま社内の知識に登録します。すべての承認のあとに行い、承認した人が見た内容だけを登録します',
  description: 'この実行で作った成果物（承認で確かめたもの）を、本文を変えずに組織知識へ登録する。artifactId には document.create の結果の artifactId をそのまま渡す',
  args: { properties: { artifactId: { type: 'string', description: '登録する成果物の ID（document.create の結果）' } }, required: ['artifactId'] },
  async invoke(args, ctx) {
    const artifactId = String(args['artifactId'] ?? '');
    // 後に承認が残っていれば登録しない。承認②を却下したら知識に入らないようにする
    if (ctx.approvalsAhead === undefined || ctx.approvalsAhead > 0) {
      return { registered: false, reason: 'すべての承認を通ったあとでなければ、知識に登録できません' };
    }
    // すべての承認で承認した人が見た成果物か。最初の承認で止めた時点にあったものでなければならない
    const picked = await approvedArtifact(ctx, artifactId);
    if ('reason' in picked) return { registered: false, reason: `${picked.reason}。知識に登録できません` };
    const { artifact } = picked;
    const steps = await ctx.repo.listRunSteps(ctx.tenantId, ctx.runId);
    // Google から読んだデータで作ったか。書き込み（ToDo の起票・投稿）は中身の出どころではないため数えない
    const isGoogleTool = ctx.isGoogleTool ?? (() => false);
    const googleDerived = steps.some((s) => {
      const tools = (s.output as { tools?: { name?: string; risk?: string }[] } | null)?.tools;
      return Array.isArray(tools) && tools.some((t) => t.risk === 'read' && !!t.name && isGoogleTool(t.name));
    });
    const id = `run-${ctx.runId}`;
    const title = `${artifact.title}（${jstDate(artifact.createdAt)}）`;
    await ctx.repo.saveKnowledge({
      id, tenantId: ctx.tenantId, kind: artifact.kind, title, body: artifact.body,
      source: REGISTER_SOURCE, compartment: ctx.compartment, updatedAt: new Date().toISOString(),
      originRunId: ctx.runId, googleDerived,
    });
    // 登録者は依頼した本人とする（第11.3節の「出典と登録者を記録」）。業務が代わりに行ったことは実行の ID で辿れる
    await ctx.repo.appendAudit({
      id: randomUUID(), tenantId: ctx.tenantId, actorType: 'user', actorId: ctx.userId,
      action: 'knowledge.register', targetType: 'knowledge', targetId: id,
      detail: { runId: ctx.runId, artifactId, googleDerived }, occurredAt: new Date().toISOString(),
    });
    return { registered: true, knowledgeId: id, title };
  },
};

/** 基盤が提供するツールの全体。エージェント定義はここから選ぶ。 */
export const BUILTIN_TOOLS: Tool[] = [
  knowledgeSearch,
  workStatus,
  skillRead,
  knowledgeRegister,
  meetingGetTranscript,
  documentCreate,
  ...WORKSPACE_TOOLS,
  ...FILE_TOOLS,
  ...RESEARCH_TOOLS,
  // 業務「文書の作成」（第9.5.5.2節「文書の作成の扱い」）
  ...DOC_DRAFT_TOOLS,
  // 業務「表の作成」（第9.5.5.2節「表の作成の扱いとテンプレート」）
  ...SHEET_DRAFT_TOOLS,
  ...GOOGLE_TOOLS,
  ...PROFILE_TOOLS,
  // 名刺管理（内蔵の拡張。第27.9節）。会社が使っていて、依頼者が利用範囲の中のときだけ働く
  ...CARD_TOOLS,
  // 朝のブリーフの中身と社内のお知らせ（第9.5.5.1.1節・第10.15節）
  ...BRIEF_TOOLS,
  // ブリーフの天気（会社・自宅・出張先。第9.5.5.1.3節）
  ...WEATHER_TOOLS,
  ...NOTICE_TOOLS,
  ...MEMO_TOOLS,
  // 拡張機能を作る（第50.8節）
  ...EXTENSION_BUILDER_TOOLS,
  // 在庫管理（内蔵の拡張。第29.15節）。会社が使っていて、依頼者が利用範囲の中のときだけ働く
  ...INVENTORY_TOOLS,
  // Web のコラム（内蔵の拡張。第32.18.1節）。会社が使っていて、依頼者が利用範囲の中のときだけ働く
  ...COLUMN_TOOLS,
  // 問い合わせの記録（内蔵の拡張。第33.17節）。会社が使っていて、依頼者が利用範囲の中のときだけ働く
  ...INQUIRY_TOOLS,
  ...SITE_CHAT_TOOLS,
  ...COUNTERPART_TOOLS,
  ...MAIL_TOOLS,
  // 競合の分析（内蔵の拡張。第36.18節）。会社が使っていて、依頼者が利用範囲の中のときだけ働く
  ...COMPETITOR_TOOLS,
  // お知らせの作成（内蔵の拡張。第35.17節）。会社が使っていて、依頼者が利用範囲の中のときだけ働く
  ...ANNOUNCEMENT_TOOLS,
  ...CONTRACT_TOOLS, ...SALES_DOC_TOOLS, ...SUBSIDY_TOOLS, ...DECISION_TOOLS, ...MEMBER_TOOLS, ...PRINT_DESIGN_TOOLS, ...MEDIA_STUDIO_TOOLS, ...LIBRARY_TOOLS, ...RECEPTION_TOOLS, ...EXPENSE_TOOLS, ...ACCOUNTING_TOOLS, ...CRM_TOOLS, ...PROJECT_TOOLS, ...COMPANY_RULE_TOOLS, ...LAW_BULLETIN_TOOLS, ...SITE_UPDATE_TOOLS, ...COMPANY_DESIGN_TOOLS, ...REPORT_EXPORT_TOOLS,
  // 見積書（AG-07。第9.5.8節）
  ...QUOTE_TOOLS,
  // 社外の参加者を含む日程調整（AG-03。第9.5.3.1節）
  ...SCHEDULE_TOOLS,
  ...DELIVERY_TOOLS,
  // 採用支援（AG-16。第9.6.6節）
  ...RECRUIT_TOOLS,
  // Webの分析（内蔵の拡張。第34.18節）。会社が使っていて、依頼者が利用範囲の中のときだけ働く
  ...WEB_REVIEW_TOOLS,
  ...HR_TOOLS,
];
