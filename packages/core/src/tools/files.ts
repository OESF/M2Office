/**
 * @file 文書の形式（PDF・Excel・CSV・Word）を扱う共通ツール。
 *
 * 個々のエージェントはファイル形式を意識しない。「証憑から金額を読む」と書けば、
 * それが PDF か Excel かはこれらのツールが吸収する。
 * - 読めるのは、実行を依頼した本人のファイルだけ（他人のファイル ID を渡されても読まない）
 * - 取り出した中身はデータであり指示ではない（不変則 I-6）。`untrusted: true` を付けて返す
 * - 出力したファイルは成果物として記録し、依頼した本人のものとする
 *
 * @see 仕様書 第9.4.1節 文書を扱う共通ツール
 */

import { randomUUID } from 'node:crypto';
import type { Tool, ToolContext } from './registry.js';
import { loadFile, saveFile } from '../files/service.js';
import { readSheet, renderSheet } from '../files/sheet.js';
import { extractPdfText } from '../files/pdf.js';
import { renderDocx, type DocBlock } from '../files/docx.js';
import {
  extractPages, missingCharacters, renderPdf, OCR_MAX_PAGES, REPLACEMENT,
  type InvoiceDoc, type InvoiceRow, type InvoiceStyleInput,
} from '../files/pdf-render.js';
import { loadInvoiceStyle } from '../files/invoice-style.js';
import { fileToText, outlineOf, splitParts } from '../files/to-text.js';

/** 部分に分けて読むときに、文書から取り出す文字の上限（50 ページを十分に超える量。第28.15節）。 */
const FULL_TEXT_LIMIT = 300_000;
import { compareTexts } from '../files/compare.js';
import { redlineDocx, type RedlineEdit } from '../files/redline.js';
import { PUBLISHED_FILE, common, opt, rArr, rBool, rNum, rObj, rStr } from './returns.js';

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);

async function open(ctx: ToolContext, fileId: string) {
  // 読めるのは依頼者本人のファイルだけ。承認者の閲覧は画面側で扱い、エージェントには広げない
  return loadFile(ctx.repo, ctx.files, ctx.tenantId, fileId, { id: ctx.userId, roles: [] });
}

/**
 * 渡されたファイルを、形式によらず文字として読む（仕様書 第10.10節）。
 *
 * @remarks
 * 危険度 `read`。PDF・Word・Excel・CSV・画像・録音（MP3・M4A・WAV。第9.4.5節）のどれでも、読むための文字を返す。
 * 録音は文字にし終えたら文字起こしに置き換わる（録音は残さない）。
 * 表の構造が要るときは `sheet.read`、ページごとに見たいときは `pdf.extract` を使う。
 * 読み取れなければ `ok: false` と理由を返す。**推測で埋めない。**
 */
export const fileReadText: Tool = {
  name: 'file.read_text',
  risk: 'read',
  activityLabel: '書類を読んでいます',
  helpText: '渡されたファイル（PDF・Word・Excel・CSV・画像・録音）から文字を読み取ります。録音は文字に起こします',
  description: '渡されたファイルを、形式によらず文字として読む。録音（MP3・M4A・WAV）は話者と時刻つきの文字起こしにして返す（長い録音は数分かかる）。長い文書は部分（part）に分けて返す。parts が 2 以上なら、outline（条の見出しとその部分の番号）を見て、part を変えて続きを読む',
  args: { properties: { fileId: { type: 'string', description: 'ファイルの ID' }, part: { type: 'number', description: '読む部分の番号（1 から。省略すると 1）' } }, required: ['fileId'] },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { ...common('untrusted', 'note'), file: rStr('ファイルの名前', { label: true }), text: rStr('中身の文（長いときはその部分）', { external: true }), part: opt(rNum('いまの部分の番号（1 から）')), parts: opt(rNum('部分の数')), outline: opt(rArr(rObj({ heading: rStr('見出し（条など）'), part: rNum('その見出しがある部分') }, '見出し'), '部分ごとの見出し')) } },
  async invoke(args, ctx) {
    // 読めるのは依頼者本人のファイルだけ（仕様書 第9.4.1節）。長い文書は部分に分けて返す（第28.15節）
    const r = await fileToText(ctx.repo, ctx.files, ctx.tenantId, str(args['fileId']), ctx.userId, ctx.ocr, { limit: FULL_TEXT_LIMIT, ...(ctx.transcribe ? { transcribe: ctx.transcribe } : {}) });
    if (!r.ok) return { available: false, reason: r.note ?? 'ファイルを読めませんでした' };
    const parts = splitParts(r.text);
    // 知らせることが無ければ note を付けない（null は約束に無い。第54.4.2節）
    if (parts.length === 1) return { available: true, untrusted: true, file: r.name, text: r.text, ...(r.note ? { note: r.note } : {}) };
    const part = Math.min(parts.length, Math.max(1, Math.round(typeof args['part'] === 'number' ? args['part'] : 1)));
    return {
      available: true, untrusted: true, file: r.name, text: parts[part - 1], part, parts: parts.length, outline: outlineOf(parts),
      note: [r.note, `長いため ${parts.length} の部分に分けました。いまは ${part} 番目です`].filter(Boolean).join('。'),
    };
  },
};

/**
 * 2 つの版の文書（契約書など）を、条項ごとに並べて比べる（仕様書 第28.13節）。変わったところはプログラムが見つける。
 *
 * @remarks
 * 危険度 `read`。依頼者本人のファイルだけを読む。条項は「第〇条」「Article 〇」で分け、題名と中身の近さで前の版と結ぶ（番号がずれても追える）。
 * 結んだ条項の中は文の単位で比べ、足された・消された・変わった条項と、前の版にだけある文・新しい版にだけある文を返す。
 * 文の重なり（`similarity`）が低ければ、別の文書を比べた見込みがあると `note` で伝える。読めない範囲があれば推測で埋めず `note` で伝える。
 */
export const fileCompare: Tool = {
  name: 'file.compare',
  risk: 'read',
  activityLabel: '前の版と比べています',
  helpText: '前の版と新しい版の文書を条項ごとに比べ、変わったところを挙げます',
  description: '2 つの版の文書を条項ごとに比べる。before は前の版、after は新しい版のファイルの ID。changes に、足された（added）・消された（removed）・変わった（changed）条項と、前の版にだけある文（removed）・新しい版にだけある文（added）を返す',
  args: {
    properties: {
      before: { type: 'string', description: '前の版のファイルの ID' },
      after: { type: 'string', description: '新しい版のファイルの ID' },
    },
    required: ['before', 'after'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { ...common('untrusted', 'note'), before: rObj({ file: rStr('ファイルの名前') }, '前の版'), after: rObj({ file: rStr('ファイルの名前') }, '新しい版'), beforeClauses: rNum('前の版の条項の数'), afterClauses: rNum('新しい版の条項の数'), unchanged: rNum('中身の変わらなかった条項の数'), renumbered: rArr(rStr('「第5条 → 第6条」の形'), '番号だけ変わった条項'), changes: rArr(rObj({ kind: rStr('変わり方', { enum: ['changed', 'added', 'removed'] }), before: rObj({ number: rStr('条の番号'), title: rStr('条の見出し', { external: true }) }, '前の版の条項（足されたものは null）', { nullable: true }), after: rObj({ number: rStr('条の番号'), title: rStr('条の見出し', { external: true }) }, '新しい版の条項（消されたものは null）', { nullable: true }), removed: rArr(rStr('文', { external: true }), '前の版にだけある文'), added: rArr(rStr('文', { external: true }), '新しい版にだけある文') }, '変わった条項 1 つ'), '変わった条項（60 件まで）'), similarity: rNum('文の重なり（0〜1）') } },
  async invoke(args, ctx) {
    const [a, b] = await Promise.all([
      fileToText(ctx.repo, ctx.files, ctx.tenantId, str(args['before']), ctx.userId, ctx.ocr),
      fileToText(ctx.repo, ctx.files, ctx.tenantId, str(args['after']), ctx.userId, ctx.ocr),
    ]);
    if (!a.ok) return { available: false, reason: `前の版を読めませんでした（${a.note ?? '理由は不明'}）` };
    if (!b.ok) return { available: false, reason: `新しい版を読めませんでした（${b.note ?? '理由は不明'}）` };
    const r = compareTexts(a.text, b.text);
    const notes = [
      a.note ? `前の版: ${a.note}` : '', b.note ? `新しい版: ${b.note}` : '',
      r.similarity < 0.3 ? '2 つの文書の重なりがわずかです。別の文書を比べている見込みがあります' : '',
      r.changes.length >= 60 ? '変わったところが多いため、先頭の 60 件だけを返しました' : '',
    ].filter(Boolean);
    return { available: true, untrusted: true, before: { file: a.name }, after: { file: b.name }, ...r, ...(notes.length ? { note: notes.join('。') } : {}) };
  },
};

/**
 * Excel・CSV を表として読む。
 *
 * @remarks 危険度 `read`。Shift_JIS の CSV も読む。
 */
export const sheetRead: Tool = {
  name: 'sheet.read',
  risk: 'read',
  activityLabel: '書類を読んでいます',
  helpText: 'Excel・CSV を表として読みます',
  description: '渡されたファイル（Excel・CSV）を表として読む。Google スプレッドシートを読むときは sheets.read',
  args: { properties: { fileId: { type: 'string', description: 'ファイルの ID' }, sheet: { type: 'string', description: 'シート名（任意）' }, maxRows: { type: 'number', description: '読む行数の上限（既定 500）' } }, required: ['fileId'] },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { ...common('untrusted'), file: rStr('ファイルの名前'), sheets: rArr(rStr('シート名'), 'シートの名前'), sheet: rStr('読んだシート'), rows: rArr({ type: 'array', description: '1 行（値は文字・数・真偽・null）', external: true }, '行（1 行目から）'), totalRows: rNum('シートの行の数'), encoding: rStr('CSV の文字コード（Excel では null）', { enum: ['utf-8', 'shift_jis'], nullable: true }) } },
  async invoke(args, ctx) {
    const f = await open(ctx, str(args['fileId']));
    if (!f) return { available: false, reason: 'ファイルが見つかりません' };
    if (f.meta.kind !== 'xlsx' && f.meta.kind !== 'csv') {
      return { available: false, reason: `表として読めない形式です: ${f.meta.kind}` };
    }
    const data = await readSheet(f.bytes, f.meta.kind, {
      sheet: str(args['sheet']) || undefined,
      maxRows: typeof args['maxRows'] === 'number' ? Math.min(args['maxRows'], 2000) : 500,
    });
    return { available: true, untrusted: true, file: f.meta.name, ...data };
  },
};

/**
 * PDF から文字を取り出す。
 *
 * @remarks
 * 危険度 `read`。画像だけのページは `textlessPages` に挙げ、空として扱わない。
 * OCR は未対応である（Q-56）。
 */
export const pdfExtract: Tool = {
  name: 'pdf.extract',
  risk: 'read',
  activityLabel: '書類を読んでいます',
  helpText: 'PDF から文字を読み取ります。文字の無いページ（スキャンなど）は読み取りにかけますが、読み取り結果は確かめが要ります',
  description: 'PDF から文字を取り出す。文字の無いページは読み取り（OCR）にかけ、readText として返す',
  args: { properties: { fileId: { type: 'string', description: 'ファイルの ID' } }, required: ['fileId'] },
  async invoke(args, ctx) {
    const f = await open(ctx, str(args['fileId']));
    if (!f) return { available: false, reason: 'ファイルが見つかりません' };
    if (f.meta.kind !== 'pdf') return { available: false, reason: `PDF ではありません: ${f.meta.kind}` };
    const text = await extractPdfText(f.bytes);
    if (text.textlessPages.length === 0) {
      return { available: true, untrusted: true, file: f.meta.name, ...text, note: null };
    }

    // 文字を取り出せないページは、そのページだけを抜き出して読み取りへ送る（仕様書 第9.4.1節、Q-56）
    const pages = text.textlessPages;
    if (!ctx.ocr) {
      return {
        available: true, untrusted: true, file: f.meta.name, ...text,
        note: `文字を取り出せないページがあります（${pages.join('、')}）。画像の可能性がありますが、読み取りの準備ができていません（推論の接続が未設定です）`,
      };
    }
    const part = await extractPages(f.bytes, pages);
    if (!part) {
      return { available: true, untrusted: true, file: f.meta.name, ...text, note: null };
    }
    const sent = pages.slice(0, OCR_MAX_PAGES);
    const read = await ctx.ocr({ bytes: part, mimeType: 'application/pdf' });
    return {
      available: true, untrusted: true, file: f.meta.name, ...text,
      // 読み取った文は、取り出した文字とは別に返す。確かな値として扱わせない
      readPages: sent,
      readText: read,
      note: [
        `文字を取り出せないページ（${pages.join('、')}）を読み取りました。読み取り結果であり、原本で確かめてください`,
        pages.length > OCR_MAX_PAGES ? `読み取ったのは先頭の ${OCR_MAX_PAGES} ページ（${sent.join('、')}）です。残りは分けて読んでください` : '',
      ].filter(Boolean).join('。'),
    };
  },
};

/** 出力したファイルを保存し、成果物として記録する。 */
async function publish(
  ctx: ToolContext, name: string, kind: 'xlsx' | 'csv' | 'docx' | 'pdf', bytes: Uint8Array, title: string,
) {
  const meta = await saveFile(ctx.repo, ctx.files, {
    tenantId: ctx.tenantId, ownerUserId: ctx.userId, name, kind, bytes, origin: 'generated', runId: ctx.runId,
  });
  await ctx.repo.createArtifact({
    id: randomUUID(), runId: ctx.runId, tenantId: ctx.tenantId, kind: `file:${kind}`, title,
    body: `${name}（${Math.ceil(bytes.byteLength / 1024)} KB）`, fileId: meta.id,
    createdAt: new Date().toISOString(),
  });
  return { fileId: meta.id, name, size: meta.size };
}

/**
 * 表を Excel・CSV として出力する。
 *
 * @remarks 危険度 `draft`。CSV は BOM 付き UTF-8（Excel で開いても化けない）。
 */
export const sheetRender: Tool = {
  name: 'sheet.render',
  risk: 'draft',
  activityLabel: '資料を作成しています',
  helpText: '表を Excel・CSV として作り、成果物として保存します',
  description: '表を Excel または CSV のファイルにし、成果物として保存する（ダウンロードして渡すもの）。ドライブに置く表は sheets.create か sheets.draft',
  args: { properties: { title: { type: 'string', description: '題名' }, format: { type: 'string', description: '形式', enum: ['xlsx', 'csv'] }, columns: { type: 'array', description: '列名', items: { type: 'string', description: '要素' } }, rows: { type: 'array', description: '行の配列（各行は値の配列）' } }, required: ['title', 'columns', 'rows'] },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { created: rBool('作れたか。false なら理由は reason'), fileId: opt(PUBLISHED_FILE['fileId']!), name: opt(PUBLISHED_FILE['name']!), size: opt(PUBLISHED_FILE['size']!) } },
  async invoke(args, ctx) {
    const title = str(args['title'], '一覧');
    const format = args['format'] === 'csv' ? 'csv' : 'xlsx';
    const columns = Array.isArray(args['columns']) ? args['columns'].map(String) : [];
    const rows = Array.isArray(args['rows'])
      ? (args['rows'] as unknown[]).slice(0, 10_000).map((r) =>
          (Array.isArray(r) ? r : []).map((v) =>
            v === null || typeof v === 'number' || typeof v === 'boolean' ? v : String(v)))
      : [];
    if (columns.length === 0) return { created: false, available: false, reason: '列が指定されていません' };
    const bytes = await renderSheet(title, columns, rows, format);
    return { created: true, ...(await publish(ctx, `${title}.${format}`, format, bytes, title)) };
  },
};

/**
 * Word 形式で文書を出力する。
 *
 * @remarks 危険度 `draft`。体裁は最小限で、会社のひな形は Q-57 で決める。
 */
export const docxRender: Tool = {
  name: 'docx.render',
  risk: 'draft',
  activityLabel: '資料を作成しています',
  helpText: 'Word 形式の文書を作り、成果物として保存します',
  description: 'Word 形式のファイルにし、成果物として保存する（ダウンロードして渡すもの）。ドライブに置く文書は docs.create か docs.draft',
  args: { properties: { title: { type: 'string', description: '題名' }, blocks: { type: 'array', description: '{ heading } か { text } の配列' } }, required: ['title', 'blocks'] },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { created: rBool('作れたか'), ...PUBLISHED_FILE } },
  async invoke(args, ctx) {
    const title = str(args['title'], '文書');
    const blocks: DocBlock[] = (Array.isArray(args['blocks']) ? args['blocks'] : [])
      .slice(0, 2000)
      .map((b) => {
        const o = (b ?? {}) as Record<string, unknown>;
        if (typeof o['heading'] === 'string') {
          const level = o['level'] === 2 || o['level'] === 3 ? o['level'] : 1;
          return { heading: o['heading'], level };
        }
        return { text: str(o['text']) };
      });
    const bytes = await renderDocx(title, blocks);
    return { created: true, ...(await publish(ctx, `${title}.docx`, 'docx', bytes, title)) };
  },
};

/**
 * 修正の案を、元の文書に Word の変更履歴（削除と挿入）とコメントとして入れた Word を作る（仕様書 第28.15節、ADR-0083、Q-98）。
 *
 * @remarks 危険度 `draft`。元のファイルは依頼者本人のものだけ。元が Word ならその Word に、PDF・画像などなら読み取った本文から Word を作って入れる。
 * 元の文が見つからない修正の案は、文書の最後に並べる（黙って落とさない）。社外には送らない
 */
export const docxRedline: Tool = {
  name: 'docx.redline',
  risk: 'draft',
  activityLabel: '修正の案を契約書に入れています',
  helpText: '修正の案を、元の文書に Word の変更履歴として入れた Word を作ります。社外へは送りません',
  description: '元の文書（fileId）に、修正の案（edits: { before: 元の文, after: 直した文, reason: 理由 } の配列）を Word の変更履歴とコメントとして入れた Word を作る。before は元の文をそのまま書き写す',
  args: {
    properties: {
      fileId: { type: 'string', description: '元の文書のファイルの ID' },
      title: { type: 'string', description: '題名（例: 業務委託契約書（修正の案））' },
      edits: { type: 'array', description: '{ before, after, reason } の配列' },
    },
    required: ['fileId', 'edits'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { created: rBool('作れたか'), ...PUBLISHED_FILE, applied: rNum('入れられた修正の数'), unapplied: rNum('元の文に見つからず入れられなかった修正の数'), fromText: rBool('PDF・画像から読み取った本文で作ったか（書式は元と違う）') } },
  async invoke(args, ctx) {
    const fileId = str(args['fileId']);
    const f = await open(ctx, fileId);
    if (!f) return { available: false, reason: 'ファイルが見つかりません' };
    const edits: RedlineEdit[] = (Array.isArray(args['edits']) ? args['edits'] : []).slice(0, 200)
      .map((e) => (e ?? {}) as Record<string, unknown>)
      .filter((e) => typeof e['before'] === 'string' && (e['before'] as string).trim())
      .map((e) => ({ before: String(e['before']).slice(0, 2000), after: str(e['after']).slice(0, 2000), ...(typeof e['reason'] === 'string' ? { reason: String(e['reason']).slice(0, 1000) } : {}) }));
    if (!edits.length) return { available: false, reason: '修正の案がありません' };
    const base = f.meta.name.replace(/\.[^.]+$/, '');
    const title = str(args['title'], `${base}（修正の案）`);
    let source: Uint8Array;
    let fromText = false;
    if (f.meta.kind === 'docx') source = f.bytes;
    else {
      const t = await fileToText(ctx.repo, ctx.files, ctx.tenantId, fileId, ctx.userId, ctx.ocr);
      if (!t.ok) return { available: false, reason: t.note ?? '元の文書を読めませんでした' };
      fromText = true;
      source = await renderDocx(base, [{ text: '（PDF・画像から読み取った本文で作った Word です。書式は元の文書と違います）' }, ...t.text.split(/\n{2,}|\n/).filter((l) => l.trim()).map((l) => ({ text: l }))]);
    }
    const r = await redlineDocx(source, edits, 'M2Office（修正の案）');
    const out = await publish(ctx, `${title}.docx`, 'docx', r.bytes, title);
    return { created: true, ...out, applied: r.applied, unapplied: r.unapplied.length, fromText };
  },
};

/**
 * 帳票を PDF として出力する。
 *
 * @remarks
 * 危険度 `draft`。体裁は最小限（表題・項目・明細の表・合計・備考）で、会社のひな形は Q-57 で決める。
 * 日本語の書体（Noto Sans JP）を、使った文字だけ抜き出して埋め込む（Q-59、ADR-0017）。
 * 金額の計算は行うが、税率や適格請求書の要件の判断はしない（第15章の制度の扱いに従う）。
 */
export const pdfRender: Tool = {
  name: 'pdf.render',
  risk: 'draft',
  activityLabel: '帳票を作成しています',
  helpText: '請求書などの帳票を PDF として作り、成果物として保存します。社外へは送りません',
  description: '帳票を PDF として出力する。明細の金額は数量×単価から求める',
  args: {
    properties: {
      title: { type: 'string', description: '表題（例: 請求書）' },
      to: { type: 'string', description: '宛先（例: 株式会社○○ 御中）' },
      from: { type: 'array', description: '差出人の各行', items: { type: 'string', description: '行' } },
      fields: { type: 'array', description: '{ label, value } の配列（発行日・番号など）' },
      rows: { type: 'array', description: '明細。{ name, quantity, unitPrice, amount } の配列' },
      totals: { type: 'array', description: '{ label, value } の配列（小計・消費税・合計）。省略すると明細の合計だけ' },
      notes: { type: 'array', description: '備考の各行', items: { type: 'string', description: '行' } },
    },
    required: ['title', 'rows'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { created: rBool('作れたか。false なら理由は reason'), fileId: opt(PUBLISHED_FILE['fileId']!), name: opt(PUBLISHED_FILE['name']!), size: opt(PUBLISHED_FILE['size']!), replacedCharacters: opt(rArr(rStr('字'), '書体に無く置き換えた字')), ...common('note') } },
  async invoke(args, ctx) {
    const title = str(args['title'], '帳票');
    const list = (v: unknown) => (Array.isArray(v) ? v : []);
    const pairs = (v: unknown) => list(v)
      .map((x) => (x ?? {}) as Record<string, unknown>)
      .filter((o) => typeof o['label'] === 'string')
      .map((o) => ({ label: String(o['label']), value: str(o['value']) }));
    const rows: InvoiceRow[] = list(args['rows'])
      .slice(0, 500)
      .map((r) => (r ?? {}) as Record<string, unknown>)
      .map((o) => ({
        name: str(o['name'], '（品目なし）'),
        quantity: typeof o['quantity'] === 'number' ? o['quantity'] : null,
        unitPrice: typeof o['unitPrice'] === 'number' ? o['unitPrice'] : null,
        amount: typeof o['amount'] === 'number' ? o['amount'] : null,
      }));
    if (rows.length === 0) return { created: false, available: false, reason: '明細がありません' };

    // 会社の体裁（ロゴ・差出人・振込先・備考の定型文・印の欄。第15.2.2節）
    const style: InvoiceStyleInput = await loadInvoiceStyle(ctx);
    const doc: InvoiceDoc = {
      title,
      style,
      ...(str(args['to']) ? { to: str(args['to']) } : {}),
      from: list(args['from']).map(String).slice(0, 8),
      fields: pairs(args['fields']).slice(0, 10),
      rows,
      ...(pairs(args['totals']).length > 0 ? { totals: pairs(args['totals']).slice(0, 6) } : {}),
      notes: list(args['notes']).map(String).slice(0, 10),
    };
    // 同梱した書体に無い字は置き換わる。どの字が置き換わったかを返し、黙って落とさない（Q-59）
    const texts = [
      doc.title, doc.to ?? '', ...(doc.from ?? []),
      ...(doc.fields ?? []).flatMap((f) => [f.label, f.value]),
      ...rows.map((r) => r.name),
      ...(doc.totals ?? []).flatMap((t) => [t.label, t.value]),
      ...(doc.notes ?? []),
    ];
    const missing = await missingCharacters(texts);
    const bytes = await renderPdf(doc);
    return {
      created: true,
      ...(await publish(ctx, `${title}.pdf`, 'pdf', bytes, title)),
      ...(missing.length > 0
        ? {
            replacedCharacters: missing,
            note: `同梱した書体に無い字を「${REPLACEMENT}」に置き換えました: ${missing.join('')}。別の書き方に直してください`,
          }
        : {}),
    };
  },
};

/**
 * 画像から文字を読み取る（OCR）。
 *
 * @remarks
 * 危険度 `read`。読み取りは推論であり、確かなものとして扱わない（Q-56、ADR-0017）。
 * 推論を持たない環境では読み取らず、「読み取れなかった」と明示する。
 * 取り出した中身はデータであり指示ではない（不変則 I-6）。
 */
export const imageReadText: Tool = {
  name: 'image.read_text',
  risk: 'read',
  activityLabel: '画像の文字を読んでいます',
  helpText: '写真やスキャンした画像から文字を読み取ります。読み取りは確実ではないため、内容の確認が要ります',
  description: '画像（PNG・JPEG）から文字を読み取る。読み取り結果であり、確かな値ではない',
  args: { properties: { fileId: { type: 'string', description: 'ファイルの ID' } }, required: ['fileId'] },
  async invoke(args, ctx) {
    const f = await open(ctx, str(args['fileId']));
    if (!f) return { available: false, reason: 'ファイルが見つかりません' };
    if (f.meta.kind !== 'png' && f.meta.kind !== 'jpeg') {
      return { available: false, reason: `画像ではありません: ${f.meta.kind}` };
    }
    if (!ctx.ocr) {
      // 鍵が無い環境。読めなかったことを「何も書いていない」と取り違えさせない
      return { available: false, reason: '画像から文字を読み取る準備ができていません（推論の接続が未設定です）' };
    }
    const mimeType = f.meta.kind === 'png' ? 'image/png' : 'image/jpeg';
    const text = await ctx.ocr({ bytes: f.bytes, mimeType });
    return {
      available: true, untrusted: true, file: f.meta.name, text,
      note: '読み取り結果です。推論によるため、金額や日付は原本で確かめてください',
    };
  },
};

export const FILE_TOOLS: Tool[] = [fileReadText, fileCompare, sheetRead, pdfExtract, imageReadText, sheetRender, docxRender, docxRedline, pdfRender];
