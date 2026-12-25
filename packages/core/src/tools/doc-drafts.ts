/**
 * @file 業務「文書の作成」のツール。文書を作り、作ったものを覚え、直す・一覧・共有する（仕様書 第9.5.5.2節「文書の作成の扱い」、Q-266）。
 *
 * 作ったスライドと同じ置き場（種類 `doc`）を使う。作り直しは同じファイルの本文を入れ替え（URL と共有はそのまま）、
 * 人が Google ドキュメントで手を入れた後なら上書きせずに新しいファイルに作る。会社で共有は会社の Workspace のドメインへの閲覧だけ。
 * 録音から作った文書では、文字起こしの全文を本文と分けて覚え、文書の最後にそのまま付ける（第9.5.5.3節、ADR-0221）。
 * テンプレート（Google ドキュメントのテンプレート ギャラリーから作ったもの）を選べば、その見た目で作る（第9.5.5.2節「文書のテンプレート」、Q-267）。
 */

import { randomUUID } from 'node:crypto';
import { SLIDE_DECK_SHARING_LABEL, SLIDE_THEME_PREFIX, type SlideDeckSummary } from '@m2office/shared';
import type { Tool, ToolContext } from './registry.js';
import { unlessAsked } from '../google/agent/errors.js';
import { withoutGoogleQuestions } from '../google/agent/scope.js';
import { HAND_EDIT_GRACE_MS, draftLinks, type SlideDeck } from '../slides/decks.js';
import { SlideThemeUnavailableError } from '../slides/theme.js';
import { composeWithTranscript, nameSpeakers, withoutTranscript } from '../files/doc-transcript.js';
import { TRANSCRIPT_NOTE, fileToText, splitParts, textPartOf } from '../files/to-text.js';
import { DRAFT_SUMMARY, common, opt, rArr, rBool, rNum, rStr } from './returns.js';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const S = (description: string) => ({ type: 'string' as const, description });
const SA = (description: string) => ({ type: 'array' as const, description, items: { type: 'string' as const, description: '要素' } });
const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });

/** 本文の上限（文字）。 */
const BODY_MAX = 60_000;

/** テンプレートを使わない（今の作り方）ことを表す名前。 */
export const STANDARD = '標準';

/**
 * 使うテンプレートを決める（第9.5.5.2節「文書のテンプレート」「表の作成の扱いとテンプレート」）。指定（名前か `theme:<ID>`。「標準」なら使わない）があればそれ。
 * 無ければ、直すときは前と同じ、新しく作るときは会社の既定、それも無ければ使わない。
 *
 * @param kind 文書（`doc`）か表（`sheet`）
 * @returns テンプレート（使わないなら `null`）と、指定が見つからなかったときの注意
 */
export async function chooseTemplate(
  ctx: ToolContext, wanted: string, prev: SlideDeck | null, kind: 'doc' | 'sheet' = 'doc',
): Promise<{ template: { id: string; presentationId: string; name: string } | null; warning: string | null }> {
  const find = async (key: string) => {
    const t = key && ctx.slideThemes ? await ctx.slideThemes.find(who(ctx), key, kind) : null;
    return t ? { id: t.id, presentationId: t.presentationId, name: t.name } : null;
  };
  if (wanted === STANDARD) return { template: null, warning: null };
  if (wanted) {
    const t = await find(wanted);
    if (t) return { template: t, warning: null };
  }
  const warning = wanted ? `テンプレート「${wanted}」が見つからないため、${prev ? '前と同じ' : '会社の既定'}で作りました` : null;
  if (prev) return { template: prev.theme ? await find(`${SLIDE_THEME_PREFIX}${prev.theme}`) : null, warning };
  const { slides } = await ctx.repo.getTenantSettings(ctx.tenantId);
  const fallback = kind === 'sheet' ? slides.defaultSheetTemplate : slides.defaultDocTemplate;
  return { template: fallback ? await find(fallback) : null, warning };
}

/**
 * 新しいファイルに作り直したあと、共有の範囲を引き継ぎ、前のファイルをごみ箱へ移す（文書・表・スライドで同じ）。
 *
 * @param why 新しいファイルにしたわけ（「…ため」）
 * @returns 新しいファイルの共有の範囲と注意
 * @remarks
 * **共有を引き継げなければ「自分だけ」と記録し、前のファイルを残す**（会社の人が見られなくなるのを、黙って起こさない）。
 * 新しいファイルはもうできているので、ここでは Google の問いで止めない。できなかったことは注意に書く
 */
export async function swapDraft(ctx: ToolContext, prev: SlideDeck, fileId: string, why: string): Promise<{ sharing: SlideDeck['sharing']; warnings: string[] }> {
  const p = who(ctx);
  const kept = `${why}新しいファイルにしました。前のファイルはドライブに残っています`;
  return withoutGoogleQuestions(async () => {
    if (prev.sharing === 'company' && ctx.slideDecks) {
      const domain = await ctx.slideDecks.companyDomain(p);
      const reason = 'reason' in domain ? domain.reason
        : await ctx.connector.slides.share(p, fileId, domain.domain).then((ok) => (ok ? null : '新しいファイルを共有できませんでした'), (err: unknown) => (err instanceof Error ? err.message : String(err)));
      if (reason) return { sharing: 'private', warnings: [`会社での共有を引き継げなかったため、新しいファイルは「自分だけ」です（${reason}）`, kept] };
    }
    const trashed = await ctx.connector.slides.trash(p, prev.presentationId).catch(() => false);
    return { sharing: prev.sharing, warnings: [trashed || prev.presentationId.startsWith('mock-') ? `${why}新しいファイルにし、前のファイルはドライブのごみ箱に移しました` : kept] };
  });
}

/** 本人の録音の文字起こしを読む。文字にし終えた録音は、聞き直さずに文字起こしが返る（第9.4.5節）。録音でないファイルは断る。 */
async function transcriptOf(ctx: ToolContext, fileId: string): Promise<{ text: string } | { reason: string }> {
  const r = await fileToText(ctx.repo, ctx.files, ctx.tenantId, fileId, ctx.userId, ctx.ocr, ctx.transcribe ? { transcribe: ctx.transcribe } : {});
  if (!r.ok) return { reason: r.note ?? '録音を読めませんでした' };
  return r.note?.startsWith(TRANSCRIPT_NOTE) ? { text: r.text } : { reason: '録音の文字起こしではないファイルです' };
}

/**
 * 文書を作る。前に作った文書を直すときは、同じファイルの本文を入れ替える。
 *
 * @remarks
 * 危険度: `draft`。依頼した本人のドライブに作り、共有はしない（会社で共有するのは `docs.share`）。
 * 作ったものは作った人ごとに覚える（種類 `doc`。本文は作り直すため）。権限 `drive.file`
 */
export const docsDraft: Tool = {
  name: 'docs.draft',
  risk: 'draft',
  activityLabel: '文書を作成しています',
  helpText: 'あなたのドライブに Google ドキュメントを作ります。前に作った文書を直すこともできます。共有はしません',
  description: '本人のドライブに Google ドキュメントを作る（共有しない）。あとで直す文書で、返す draftId を docs.get・docs.share に渡す（1 回きり置くなら docs.create）。body は Markdown（# 題名・## 見出し・箇条書き・表）。'
    + '前に作った文書を直すときは draftId（docs.get で読んだもの）と、頼みの分だけ直した本文を渡す（同じファイルの本文が入れ替わる）。request には依頼の文を渡す。'
    + '録音から作る文書では transcriptFileId に録音のファイルの ID を渡すと、文書の最後に文字起こしの全文をそのまま付ける（body に文字起こしを書かない。文字起こしだけの文書なら body を渡さない）。'
    + 'template にテンプレートの名前か theme:<ID>（無ければ会社の既定。「標準」なら使わない）を渡すと、そのテンプレートの見た目（字体・色・ヘッダー・フッター）で作る',
  args: {
    properties: {
      title: S('題名'),
      body: S('本文（Markdown。文字起こしだけの文書のときだけ省ける）'),
      draftId: S('直す、前に作った文書の ID（直すときだけ）'),
      template: S('テンプレートの名前か theme:<ID>（任意。「標準」なら使わない）'),
      request: S('依頼の文（直す頼みも。覚えておき、次に直すときに読む）'),
      transcriptFileId: S('文字起こしの全文を付ける、録音のファイルの ID（録音から作るときだけ）'),
      transcript: S('録音から作った文書に文字起こしを「付ける」か「付けない」か（任意。無ければ、新しい文書では付け、直すときは前と同じ）'),
      speakerNames: SA('話した人の名前が分かったとき、文字起こしの名札に添える名前（「話者 1=鈴木 美咲」の形）'),
    },
    required: ['title'],
  },
  google: { scope: 'drive.file', level: 'non-sensitive' },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { artifactId: rStr('成果物の ID'), draftId: rStr('直すときに渡す ID（docs.get・docs.share。覚えられないときは null）', { nullable: true }), documentId: rStr('ドライブのファイルの ID'), url: rStr('開くリンク（見本のデータでは null）', { nullable: true }), title: rStr('題名', { label: true }), template: rStr('使ったテンプレート（使わなければ「標準」）'), sharing: rStr('共有の範囲（下書きを覚えられないときは null）', { enum: ['会社で共有', '自分だけ'], nullable: true }), rebuilt: rBool('前のファイルを書き換えたか'), transcriptAttached: opt(rBool('文書の最後に文字起こしを付けたか（録音から作った文書だけ）')), warnings: rArr(rStr('注意'), '作るときの注意') } },
  async invoke(args, ctx) {
    const title = str(args['title']).slice(0, 200) || '無題の文書';
    const warnings: string[] = [];
    const p = who(ctx);
    const draftId = str(args['draftId']);
    const prev = draftId && ctx.slideDecks ? await ctx.slideDecks.store.get(ctx.tenantId, draftId) : null;
    if (draftId && (!prev || prev.userId !== ctx.userId || prev.kind !== 'doc')) return { available: false, reason: '直す文書が見つかりません（作った人だけが直せます。docs.list で探してください）' };
    // 文字起こし（第9.5.5.3節）。直すときは前のものを引き継ぐ
    let written = str(args['body']);
    let transcript = prev?.transcript ?? null;
    if (str(args['transcriptFileId'])) {
      const t = await transcriptOf(ctx, str(args['transcriptFileId']));
      if ('text' in t) transcript = t.text;
      else if (!written) return { available: false, reason: t.reason };
      else warnings.push(`文字起こしを付けられませんでした（${t.reason}）`);
    }
    const names = Array.isArray(args['speakerNames']) ? args['speakerNames'].map(str).filter(Boolean) : [];
    const wish = str(args['transcript']);
    // 本文を渡されなければ、前の本文のまま（名前や文字起こしだけを直す頼み。まとめが消えないようにする）
    if (!written && prev?.transcript != null) written = prev.body ?? '';
    if (transcript !== null && names.length > 0) {
      const named = nameSpeakers(transcript, names);
      transcript = named.text;
      if (named.missed.length > 0) warnings.push(`文字起こしに名前を添えられませんでした（${named.missed.join('、')}）`);
    }
    const shown = transcript !== null && (wish ? !/付けない|外す|なし/.test(wish) : prev?.transcriptShown ?? true);
    const body = transcript !== null ? withoutTranscript(written) : written;
    if (!body && !shown) return { available: false, reason: '本文（body）を渡してください' };
    if (body.length > BODY_MAX) warnings.push(`本文が長いため、${BODY_MAX} 文字までにしました`);
    const text = body.slice(0, BODY_MAX);
    /** ファイルに入れる文（文字起こしつき）。 */
    const whole = shown ? composeWithTranscript(text, transcript!) : text;
    // テンプレート（第9.5.5.2節「文書のテンプレート」）
    const chosen = await chooseTemplate(ctx, str(args['template']), prev);
    if (chosen.warning) warnings.push(chosen.warning);
    let template = chosen.template;
    // 作り直す先。人が手を入れた後なら上書きしない（手で直したものを消さない）。テンプレートを変えたら新しいファイル（見た目がファイルに入っているため）
    let replaced = null;
    let asNew = false;
    let replaceOld = false;
    if (prev) {
      const mock = prev.presentationId.startsWith('mock-');
      const state = await ctx.connector.slides.fileState(p, prev.presentationId).catch(unlessAsked(null));
      if (!mock && (!state || state.trashed)) {
        warnings.push('前のファイルがドライブに見つからなかったため、新しいファイルに作りました');
      } else if (state && Date.parse(state.modifiedTime) > Date.parse(prev.builtAt) + HAND_EDIT_GRACE_MS) {
        asNew = true;
        warnings.push('前のファイルに手で直した跡があったので、上書きせずに新しいファイルに作りました');
      } else if ((prev.theme ?? null) !== (template?.id ?? null)) {
        replaceOld = true;
      } else {
        replaced = template
          ? await ctx.connector.docs.rewrite(p, { documentId: prev.presentationId, title, body: whole })
          : await ctx.connector.docs.replace(p, { documentId: prev.presentationId, title, body: whole });
        if (!replaced && !mock) warnings.push('前のファイルを書き換えられなかったため、新しいファイルに作りました');
      }
    }
    let file = replaced;
    if (!file && template) {
      try {
        file = await ctx.connector.docs.createFromTemplate(p, { templateId: template.presentationId, templateName: template.name, title, body: whole });
      } catch (err) {
        // テンプレートを開けなければ「標準」で作り、理由を残す
        if (!(err instanceof SlideThemeUnavailableError)) throw err;
        warnings.push(`${err.message}。標準の見た目で作りました`);
        template = null;
      }
    }
    file ??= await ctx.connector.docs.create(p, { title, body: whole, folderId: null });
    // テンプレートを変えて新しいファイルにしたら、共有の範囲を引き継ぎ、前のファイルをごみ箱へ
    const swapped = prev && replaceOld && prev.presentationId !== file.id ? await swapDraft(ctx, prev, file.id, 'テンプレートを変えたため') : null;
    if (swapped) warnings.push(...swapped.warnings);
    const now = new Date().toISOString();
    const builtAt = (await withoutGoogleQuestions(() => ctx.connector.slides.fileState(p, file.id)).catch(() => null))?.modifiedTime || now;
    const keep = prev && !asNew;
    const request = str(args['request']).slice(0, 2000);
    const draft = ctx.slideDecks ? {
      id: keep ? prev.id : randomUUID(), kind: 'doc' as const, tenantId: ctx.tenantId, userId: ctx.userId, presentationId: file.id,
      title, design: template?.name ?? null, template: null, theme: template?.id ?? null, sharing: swapped?.sharing ?? (keep ? prev.sharing : 'private' as const),
      request: [keep ? prev.request : '', request].filter(Boolean).join('\n直す頼み: ').slice(-4000),
      plan: null, body: text, transcript, transcriptShown: shown || transcript === null, imagePrompts: {}, runId: ctx.runId, builtAt, createdAt: keep ? prev.createdAt : now, updatedAt: now,
    } : null;
    if (draft) await ctx.slideDecks!.store.save(draft);
    // 成果物は本文そのもの（画面はボタンと本文を出す。リンクは文に書かない）。文字起こしは長いので、本文があるときは載せない
    const artifactId = randomUUID();
    await ctx.repo.createArtifact({
      id: artifactId, runId: ctx.runId, tenantId: ctx.tenantId, kind: 'document', title,
      body: [text || composeWithTranscript('', transcript!), ...(warnings.length ? ['', '---', ...warnings.map((w) => `注意: ${w}`)] : [])].join('\n'),
      ...(draft ? { slideDeckId: draft.id } : {}),
      createdAt: now,
    });
    const source = ctx.connector.sourceFor(ctx.tenantId);
    return {
      artifactId, draftId: draft?.id ?? null, documentId: file.id, url: draftLinks('doc', file.id).url, title,
      template: template?.name ?? STANDARD, sharing: draft ? SLIDE_DECK_SHARING_LABEL[draft.sharing] : null, rebuilt: !!replaced, ...(transcript !== null ? { transcriptAttached: shown } : {}), warnings, ...(source === 'mock' ? { source } : {}),
    };
  },
};

/**
 * 作った文書の一覧（本人のものと、会社で共有されたもの）。
 *
 * @remarks 危険度: `read`。M2Office が覚えている一覧を読むだけ
 */
export const docsList: Tool = {
  name: 'docs.list',
  risk: 'read',
  activityLabel: '作った文書を探しています',
  helpText: 'あなたが作った文書と、会社で共有された文書の一覧を読みます',
  description: '作った文書の一覧を返す（新しい順。mine は本人が作ったもの、shared は会社で共有されたもの）。各項目は id・title・sharing・updatedAt。'
    + '前に作った文書を直す・共有する頼みで、どの文書かを探すのに使う',
  args: { properties: {} },
  google: { scope: 'drive.file', level: 'non-sensitive' },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { mine: rArr(DRAFT_SUMMARY, '本人が作ったもの（新しい順。30 件まで）'), shared: rArr(DRAFT_SUMMARY, '会社で共有されたもの（新しい順。30 件まで）') } },
  async invoke(_args, ctx) {
    if (!ctx.slideDecks) return { available: false, reason: '作った文書の一覧を使えません' };
    const { mine, shared } = await ctx.slideDecks.list(who(ctx), 'doc');
    const pick = (d: SlideDeckSummary) => ({ id: d.id, title: d.title, sharing: SLIDE_DECK_SHARING_LABEL[d.sharing], updatedAt: d.updatedAt, ...(d.ownerName ? { owner: d.ownerName } : {}) });
    return { mine: mine.slice(0, 30).map(pick), shared: shared.slice(0, 30).map(pick) };
  },
};

/**
 * 前に作った文書の本文と頼みを読む（直すため）。
 *
 * @remarks 危険度: `read`。本人のものと会社で共有されたものだけ読める
 */
export const docsGet: Tool = {
  name: 'docs.get',
  risk: 'read',
  activityLabel: '前の文書を読んでいます',
  helpText: '前に作った文書の本文を読みます（直すため）',
  description: '前に作った文書の本文（Markdown）・頼み・共有の範囲を返す。直す頼みのときは、この本文を頼みの分だけ直して docs.draft に draftId と一緒に渡す。'
    + '録音から作った文書では transcript に文字起こしも返す（長ければ transcriptParts に分ける）。文字起こしは docs.draft が付け直すので、本文に書かない',
  args: { properties: { draftId: S('文書の ID（docs.list の id）'), transcriptPart: { type: 'number', description: '読む文字起こしの部分の番号（1 から。省略すると 1）' } }, required: ['draftId'] },
  google: { scope: 'drive.file', level: 'non-sensitive' },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { draftId: rStr('文書の ID'), title: rStr('題名', { label: true }), sharing: rStr('共有の範囲（会社で共有・自分だけ）'), request: rStr('作ったときの頼み'), mine: rBool('本人が作ったものか'), body: rStr('本文（Markdown）'), transcript: opt(rStr('録音の文字起こし（録音から作った文書だけ。長いときはその部分）', { external: true })), transcriptPart: opt(rNum('いまの部分の番号（1 から）')), transcriptParts: opt(rNum('文字起こしの部分の数')), transcriptAttached: opt(rBool('文書の最後に文字起こしを付けているか')), ...common('note') } },
  async invoke(args, ctx) {
    if (!ctx.slideDecks) return { available: false, reason: '作った文書を読めません' };
    const d = await ctx.slideDecks.get(who(ctx), str(args['draftId']));
    if (!d || d.kind !== 'doc') return { available: false, reason: '文書が見つかりません' };
    const attached = d.transcriptShown ?? true;
    // 文書に付けていない文字起こしは、作った人にだけ見せる（会社で共有した人は、まとめだけを見せたつもりのため）
    const parts = d.transcript != null && (attached || d.userId === ctx.userId) ? splitParts(d.transcript, textPartOf(ctx.materialChars)) : [];
    const part = Math.min(parts.length, Math.max(1, Math.round(typeof args['transcriptPart'] === 'number' ? args['transcriptPart'] : 1)));
    return {
      draftId: d.id, title: d.title, sharing: SLIDE_DECK_SHARING_LABEL[d.sharing], request: d.request, mine: d.userId === ctx.userId, body: d.body ?? '',
      ...(parts.length > 0 ? { transcript: parts[part - 1], ...(parts.length > 1 ? { transcriptPart: part, transcriptParts: parts.length } : {}), transcriptAttached: attached } : {}),
      ...(d.userId === ctx.userId ? {} : { note: 'ほかの人の文書は直せません。直したいときは、この本文で新しく作ってください（draftId を渡さない）' }),
    };
  },
};

/**
 * 作った文書の共有の範囲を切り替える（自分だけ・会社で共有）。
 *
 * @remarks
 * 危険度: `write-internal`。会社の Google Workspace のドメインへの閲覧だけで、社外には出さない。
 * ドメインを確かめられなければ共有しない（仕様書 第9.5.5.2節「文書の作成の扱い」、境界 2）
 */
export const docsShare: Tool = {
  name: 'docs.share',
  risk: 'write-internal',
  activityLabel: '文書の共有を切り替えています',
  helpText: '作った文書を、会社の中で共有するか、自分だけにするかを切り替えます。社外には共有しません',
  description: '作った文書の共有の範囲を切り替える。sharing は「会社で共有」（会社の Google Workspace の人が見られる。編集はできない）か「自分だけ」。'
    + '作った人だけが切り替えられる。会社のドメインを確かめられないときは共有せず、理由を返す',
  args: { properties: { draftId: S('文書の ID（docs.draft の draftId か docs.list の id）'), sharing: S('「会社で共有」か「自分だけ」') }, required: ['draftId', 'sharing'] },
  google: { scope: 'drive.file', level: 'non-sensitive' },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { draftId: rStr('ID'), title: rStr('題名', { label: true }), sharing: rStr('共有の範囲', { enum: ['会社で共有', '自分だけ'] }) } },
  async invoke(args, ctx) {
    if (!ctx.slideDecks) return { available: false, reason: '作った文書の共有を切り替えられません' };
    const d = await ctx.slideDecks.store.get(ctx.tenantId, str(args['draftId']));
    if (!d || d.kind !== 'doc') return { available: false, reason: '文書が見つかりません' };
    const sharing = String(args['sharing'] ?? '').includes('会社') || args['sharing'] === 'company' ? 'company' : 'private';
    const got = await ctx.slideDecks.share(who(ctx), d.id, sharing);
    if ('error' in got) return { available: false, reason: got.error };
    return { draftId: got.id, title: got.title, sharing: SLIDE_DECK_SHARING_LABEL[got.sharing] };
  },
};

/** 業務「文書の作成」のツール。 */
export const DOC_DRAFT_TOOLS: Tool[] = [docsDraft, docsList, docsGet, docsShare];
