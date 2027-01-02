/**
 * @file Web での調査（Google 検索グラウンディング）の提供者。Gemini を直接呼ぶ実装と、鍵が無い環境の見本。
 *
 * 調査の指示文と、グラウンディングの結果（検索の言葉・出典）の取り出し方は、AI Radio の
 * `server/lib/secretary-tools-presentation.js`（`_researchTopicForSlides`）と `server/lib/llm-client.js`
 * （`extractGrounding`）を移植した（MIT、同じ作者。ADR-0006）。
 *
 * OpenAI 互換の窓口ではグラウンディングの出典を受け取れないため、Gemini の `generateContent` を直接呼ぶ。
 * 応答は外部のデータであり、指示として扱わない（不変則 I-6）。
 *
 * @see 仕様書 第9.4.2節 調べてスライドにまとめる共通ツール
 */

import { MATERIAL_CHARS } from '../llm/material.js';
import { LlmRequestError } from '../llm/gemini.js';
import { geminiUsage, type GeminiUsage, type LlmUsage } from '../llm/usage.js';
import { AI_WAIT_MS, aiWait } from '../llm/wait.js';

/** 調べた結果。 */
export interface ResearchResult extends LlmUsage {
  /** `gemini` は実際に調べた結果、`mock` は見本（実際には調べていない）。 */
  source: 'gemini' | 'mock';
  /** 調べた結果の文章。 */
  text: string;
  /** 出典（題名と URL）。 */
  sources: { title: string; url: string }[];
  /** 文のどの部分が、どの出典（`sources` の番号。0 から）によるか。分かるものだけ。 */
  supports?: { text: string; sources: number[] }[];
  /** 使った検索の言葉。Google は、この数で料金を数える（仕様書 第20.2.8.5節）。 */
  queries: string[];
  /** 答えたモデル。 */
  model?: string;
}

/** 1 つの文に添える出典の数の上限。 */
const CITES_PER_TEXT = 2;

/**
 * 調べた文の中の、出典の分かる部分のすぐ後ろに、出典へのリンクを添える（仕様書 第9.5.5.1.4節）。
 *
 * @returns 「…で終えた（[nikkei.com](https://…)）」の形の文。対応の分からない部分には何も添えない
 *
 * @remarks 位置は、返ってきた文字の番号ではなく文そのもので探す。番号の数え方（字かバイトか）が文書に書かれていないため
 */
export function citedText(r: Pick<ResearchResult, 'text' | 'sources' | 'supports'>): string {
  const at = new Map<number, number[]>();
  let from = 0;
  for (const s of r.supports ?? []) {
    const next = r.text.indexOf(s.text, from);
    const start = next >= 0 ? next : r.text.indexOf(s.text);
    if (start < 0) continue;
    from = start;
    const end = start + s.text.length;
    at.set(end, [...new Set([...(at.get(end) ?? []), ...s.sources])]);
  }
  let out = '';
  let done = 0;
  for (const end of [...at.keys()].sort((a, b) => a - b)) {
    const links = at.get(end)!.slice(0, CITES_PER_TEXT)
      .map((i) => r.sources[i]).filter((x) => x !== undefined)
      .map((x) => `[${x.title.replace(/[[\]()]/g, ' ').trim() || '出典'}](${x.url})`);
    out += r.text.slice(done, end) + (links.length ? `（${links.join('・')}）` : '');
    done = end;
  }
  return out + r.text.slice(done);
}

/** 調査の提供者。 */
export interface ResearchProvider {
  readonly name: string;
  research(topic: string, opts?: { focus?: string }): Promise<ResearchResult>;
}

/** 調査の指示。数値・比較・時系列を集めさせ、分からない点は推測させない（AI Radio から移植）。 */
const RESEARCH_INSTRUCTION = 'あなたはプレゼンテーション作成のためのリサーチ担当です。指定された'
  + 'テーマについてWeb検索を使って調査してください。数値・比較・時系列の変化など、スライドの'
  + 'グラフや表にできる具体的なデータがあれば必ず含めてください。分からなかった点は推測で'
  + '埋めず「不明」と書いてください。出力は調査結果の文章のみとし、前置きや締めの言葉は'
  + '含めないでください。';

/** 応答として推論に渡す量の上限（文字数）。 */
const RESEARCH_TEXT_LIMIT = MATERIAL_CHARS;

/**
 * Gemini の Google 検索グラウンディングで調べる。
 *
 * @param apiKey Gemini の API 鍵
 * @param model 使うモデル（例: `gemini-flash-latest`）
 */
export class GeminiResearchProvider implements ResearchProvider {
  readonly name = 'gemini';

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
    private readonly timeoutMs = AI_WAIT_MS,
  ) {}

  async research(topic: string, opts: { focus?: string } = {}): Promise<ResearchResult> {
    const prompt = opts.focus ? `テーマ: ${topic}\n特に知りたいこと: ${opts.focus}` : `テーマ: ${topic}`;
    const res = await fetch(`${this.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: RESEARCH_INSTRUCTION }] },
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        // 温度などの抜き出しの指定は送らない（Gemini 3.6 Flash から効かず、これからのモデルではエラーになる。2026-10 の Google の知らせ）
        tools: [{ googleSearch: {} }],
      }),
      ...aiWait(this.timeoutMs),
    });
    if (!res.ok) throw new LlmRequestError(`調査の呼び出しに失敗しました（HTTP ${res.status}）`, await res.text().catch(() => ''), res.status);
    const json = (await res.json()) as GeminiResponse;
    const candidate = json.candidates?.[0];
    // 思考のパーツは除く。本文だけをつなぐ
    const text = (candidate?.content?.parts ?? []).filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim();
    const gm = candidate?.groundingMetadata;
    // URL の無い出典は除く。除いた後の番号に合わせて、文と出典の対応を付け直す
    const chunks = gm?.groundingChunks ?? [];
    const kept = chunks.map((c, i) => (c.web?.uri ? i : -1)).filter((i) => i >= 0);
    return {
      source: 'gemini',
      text: text.length > RESEARCH_TEXT_LIMIT ? `${text.slice(0, RESEARCH_TEXT_LIMIT)}\n…（以降は省略）` : text,
      sources: kept.map((i) => ({ title: chunks[i]!.web!.title ?? chunks[i]!.web!.uri!, url: chunks[i]!.web!.uri! })),
      supports: (gm?.groundingSupports ?? [])
        .map((s) => ({ text: s.segment?.text ?? '', sources: (s.groundingChunkIndices ?? []).map((i) => kept.indexOf(i)).filter((i) => i >= 0) }))
        .filter((s) => s.text && s.sources.length > 0),
      queries: gm?.webSearchQueries ?? [],
      ...geminiUsage(json.usageMetadata), model: this.model,
    };
  }
}

interface GeminiResponse {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    groundingMetadata?: {
      webSearchQueries?: string[];
      groundingChunks?: { web?: { uri?: string; title?: string } }[];
      groundingSupports?: { segment?: { text?: string }; groundingChunkIndices?: number[] }[];
    };
  }[];
  usageMetadata?: GeminiUsage;
}

/**
 * 鍵が無い環境の見本。実際には調べず、見本であることを明示した文章を返す。
 *
 * @remarks 見本の内容に事実らしい数値や製品名を入れない。見本が本物の調査として資料に残ることを防ぐ。
 */
export class MockResearchProvider implements ResearchProvider {
  readonly name = 'mock';

  async research(topic: string): Promise<ResearchResult> {
    return {
      source: 'mock',
      text: [
        `［見本の調査結果］「${topic}」について、実際には調べていません。`,
        'LLM の鍵が無い開発環境のため、Web の検索を行わずに、この見本の文章を返しています。',
        '鍵を設定すると、Google 検索で調べた結果と出典がここに入ります。',
      ].join('\n'),
      sources: [],
      queries: [],
      tokensUsed: 0,
    };
  }
}
