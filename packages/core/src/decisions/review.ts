/**
 * @file 報告の点検（仕様書 第43.20.2節、第55章 段 3）。判定の役が書いた報告を、討論に加わらない別の AI（点検の役）に点検させ、判定の役に直させる。
 *
 * 点検の役に渡すのは、材料・主張の記録・論点の表・報告だけ。役の考えた過程や、判定の役への指示は渡さない。
 * 指摘の引用が本当にあるかはプログラムが確かめ（`engine/review.ts`）、見つからない指摘は採らない。
 * 報告は、この処理が終わるまで置き場にも画面にも出さない（Q-723）。進み具合・記録・費用は呼ぶ側（`engine.ts`）が持つ。
 */

import type { DecisionReview, DecisionReviewPoint } from '@m2office/shared';
import {
  MAX_REVISIONS, mustFix, replyFor, revisionAsk, splitReply, type ReviewFinding, type ReviewMaterial, type ReviewOutcome, type ReviewReply,
} from '../engine/review.js';
import { splitReport } from './format.js';

/** 点検の観点。番号は指摘の `aspect` に入る。 */
export const DECISION_REVIEW_ASPECTS = [
  '経営者が決めるための報告です。次の 6 つを、観点ごとに確かめてください。',
  '1. **材料の裏づけ**: 報告が材料に書いてあるとしていること、数字や事実として書いていることが、材料か経営者の発言に本当に書いてあるか。材料に無い数字・違う数字・違う材料の番号は誤りです。',
  '2. **推測の書き方**: 材料に無く、討論で「推測」とされたことを、確かめた事実のように言い切っていないか。',
  '3. **見立てと論点の表**: 見立てと、その理由が、論点の表の優勢と食い違っていないか。慎重が優勢の論点が並ぶのに、条件も付けずに進めてよいとしているなら誤りです。優勢と違う見立てでも、理由を書いて説明していれば誤りではありません。',
  '4. **やめる目安と前提**: 進めてよい（条件つきを含む）とする報告に、やめる目安があるか。推測で議論した大事な点が「確かめていない前提」に書かれているか。',
  '5. **主張の番号**: 「議論の流れ」と「分かれ目」が挙げた番号の主張が、記録の中身・話し手・状態と合っているか。',
  '6. **確かめられる形**: やめる目安が、後で確かめられる形か（何が・いくつになったら・いつまでに）。「様子を見て戻す」のように、どれかが欠けていれば誤りです。見る数字は、何を見るかが分かればよく、いくつ・いつまでにが無くても誤りではありません。',
  '',
  '次のものは誤りにしないでください。',
  '- 条件・やめる目安・最初の一歩に書かれた率・額・期間（判定の役の案なので、材料に無くてよい）',
  '- 「推測」「見込み」「材料に無い」と断って書いていること',
  '- 単位の書き換え（3,000,000 円と 300 万円）と、材料の数字から誰でも出せる足し算・割り算',
  '- 書き方の好み・順序・詳しさ',
  '- 見送る・決められないとする報告に、やめる目安が無いこと',
  '',
  '返し方:',
  '- 誤りが無い観点は confirmed を 1 つだけ返してください。誤りの無い報告に、無理に指摘を作らないでください。',
  '- 直すべきことは fix・must。answerQuote に報告の該当の文を、sourceQuote に、それと食い違う材料・主張・論点の表の文を引用してください。',
  '- 材料に無いことの指摘では、sourceQuote は空にし、どの材料にも無いことを reason に書いてください。',
  '- 書き忘れ（やめる目安が無いなど）は fix にし、answerQuote に、書かれるべき見出しの中の文を引用してください。見出しごと無ければ、見立ての文を引用してください。',
].join('\n');

/** 点検の役に渡すもの（どれも、判定の役が報告を書くときに見たもの）。 */
export interface DecisionReviewSources {
  /** 判断の問いと、材料の一覧の文 */
  materials: string;
  /** 主張の記録（番号・話し手・種類・対象・論点・状態・根拠・本文） */
  claims: string;
  /** 論点の表（論点ごとの優勢と、その理由。突き合わせの結果も） */
  issues: string;
}

/** 直しの頼みの終わりに置く指示。指摘への返事だけや、直した所だけでなく、報告の全文を書かせる。 */
const REWRITE = [
  '',
  '# 書くもの',
  '指摘を直した**報告の全文**を、「## 見立て」から始めて、前の答えと同じ見出しで最後まで書いてください。直していない所も省かずに写します。',
  '「直しました」のような返事だけで終えないでください。「## 点検への返答」は、報告を最後まで書いた後に付けます。',
].join('\n');

/** 報告の形が保たれているか（前の報告にあった見出しが、どれも残っている）。 */
function keepsShape(next: string, before: string): boolean {
  const have = new Set(splitReport(next).map((s) => s.heading));
  return have.has('見立て') && splitReport(before).every((s) => have.has(s.heading));
}

/** 点検に要るもの。 */
export interface DecisionReviewDeps {
  /** 点検の役を 1 回呼ぶ。 */
  review(m: ReviewMaterial): Promise<ReviewOutcome>;
  /** 判定の役に、直しの頼みを足して報告を書き直させる。 */
  revise(ask: string): Promise<string>;
  /** 段が変わったことを知らせる（画面の進み）。 */
  onPhase?(phase: 'review' | 'revise'): Promise<void>;
  /** 点検を途中で終えるわけ（止めるよう頼まれた）。続けてよければ `null`。 */
  halted?(): Promise<string | null>;
}

const pointOf = (f: ReviewFinding, result: DecisionReviewPoint['result'], judge = ''): DecisionReviewPoint => ({
  result, reason: f.reason, reportQuote: f.answerQuote, sourceQuote: f.sourceQuote, judge,
});

/** 同じところへの指摘か（報告か材料の引用が重なる）。直したと返されたのに残った指摘を、「直した」に数えないために見る。 */
const samePoint = (p: DecisionReviewPoint, f: ReviewFinding): boolean =>
  [[p.reportQuote, f.answerQuote], [p.sourceQuote, f.sourceQuote]].some(([a, b]) => !!a && !!b && (a.includes(b) || b.includes(a)));

/**
 * 報告を点検し、直すべき点があれば判定の役に直させて、もう一度点検する（直しは 2 回まで。Q-477）。
 *
 * @param draft 判定の役が書いた報告（見出しつきの文）
 * @returns 届ける報告の文と、点検の結果。点検できなくても報告は返す（点検していないことを結果に書く）
 * @remarks 直した報告の形が崩れたとき（前の報告にあった見出しが消えたなど）は、1 度だけ頼み直す。それでも崩れていれば、直す前の報告を届け、直せなかった点として残す
 */
export async function reviewReport(draft: string, sources: DecisionReviewSources, deps: DecisionReviewDeps): Promise<{ text: string; review: DecisionReview }> {
  const given = [
    { title: '材料', text: sources.materials },
    { title: '主張の記録', text: sources.claims },
    { title: '論点の表', text: sources.issues },
  ];
  let text = draft;
  let fixed: DecisionReviewPoint[] = [];
  let kept: DecisionReviewPoint[] = [];
  let previous: { must: ReviewFinding[]; replies: ReviewReply[] } | null = null;
  const done = (points: DecisionReviewPoint[], problem = ''): { text: string; review: DecisionReview } => ({ text, review: { ok: true, problem, points } });

  for (let revision = 0; ; revision++) {
    const stop = await deps.halted?.() ?? null;
    if (stop) return revision === 0 ? { text, review: { ok: false, problem: stop, points: [] } } : done([...kept, ...fixed], `${stop}、直した後の点検はしていません`);
    await deps.onPhase?.('review');
    const got = await deps.review({ aspects: DECISION_REVIEW_ASPECTS, input: {}, answer: text, files: [], sources: given });
    if (!got.ok) {
      const why = (got.error ?? '').slice(0, 200);
      return revision === 0 ? { text, review: { ok: false, problem: why, points: [] } } : done([...kept, ...fixed], `直した後の点検を行えませんでした: ${why}`);
    }
    const must = mustFix(got.findings);
    kept = got.findings.flatMap((f) => (f.kind === 'confirmed' ? [pointOf(f, 'confirmed')] : f.kind !== 'unknown' && f.weight === 'note' ? [pointOf(f, 'note')] : []));
    fixed = fixed.filter((p) => !must.some((f) => samePoint(p, f)));
    if (must.length === 0) return done([...kept, ...fixed]);
    if (revision >= MAX_REVISIONS) {
      return done([...kept, ...fixed, ...must.map((f) => {
        const reply = replyFor(f, previous);
        return pointOf(f, 'disputed', reply ? `直していません（${reply.reason || 'わけは書かれていません'}）` : `${MAX_REVISIONS} 回直しましたが、点検の役はまだ足りないとしています`);
      })]);
    }

    await deps.onPhase?.('revise');
    let failure = '';
    let rewritten = splitReply('');
    try {
      const ask = `${revisionAsk(text, must)}\n${REWRITE}`;
      rewritten = splitReply(await deps.revise(ask));
      if (!keepsShape(rewritten.answer, text)) rewritten = splitReply(await deps.revise(`${ask}\n\n前に頼んだときは、報告の全文がありませんでした。見出しを 1 つも省かずに書いてください。`));
    } catch (err) {
      failure = err instanceof Error ? err.message.slice(0, 200) : String(err);
    }
    const { answer, replies } = rewritten;
    if (!failure && !keepsShape(answer, text)) failure = '直した報告の形が崩れていました';
    if (failure) return done([...kept, ...fixed, ...must.map((f) => pointOf(f, 'unfixed'))], failure);
    fixed = [...fixed, ...must.filter((f) => !replies.some((r) => r.index === f.index && !r.fixed)).map((f) => pointOf(f, 'fixed'))];
    previous = { must, replies };
    text = answer;
  }
}
