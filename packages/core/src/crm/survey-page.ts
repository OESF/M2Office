/**
 * @file 満足度の答えのページ（仕様書 第60.19.5節）。メールのリンクから、ログインの無いお客様が開く。
 *
 * 作りは Web のフォーム（第54.5.5節）と同じ: スクリプトを持たず、外のものを読まず、送り先は同じページだけ。色と字体は会社の見た目（第46章）。
 * 開いただけでは答えにしない（メールの点検の仕組みが、先にリンクを開くことがあるため）。宣伝とほかのページへのリンクは載せない。
 */

import { CRM_SURVEY_COMMENT_MAX, CRM_SURVEY_SCORES } from '@m2office/shared';
import type { FormLook } from '../extensions/form-entrance.js';
import { escapeHtml as esc, pageShell } from '../extensions/form-page.js';

/** ページに出すもの。 */
export interface SurveyPageView {
  company: string;
  look: FormLook | null;
  question: string;
  /** 前に答えた点（答え直すときに、選んだ形で出す）。一言は出さない（リンクが転送されることがあるため）。 */
  score: number | null;
  /** 期限が過ぎたか。 */
  closed: boolean;
}

const TITLE = '満足度のお伺い';
const head = (v: SurveyPageView) => `<h1>${esc(v.question)}</h1><p class="co">${esc(v.company)}</p>`;

/** 答えのページ。 @param missing 点を選ばずに送った（選んでほしいと出す） */
export function renderSurveyPage(v: SurveyPageView, missing = false): string {
  if (v.closed) return pageShell(TITLE, v.look, `${head(v)}<p class="msg">お答えの受付は終わりました。ありがとうございました。</p>`);
  const choices = ([5, 4, 3, 2, 1] as const).map((s) => `<div class="c"><input type="radio" id="s${s}" name="score" value="${s}"${v.score === s ? ' checked' : ''} required><label for="s${s}">${CRM_SURVEY_SCORES[s]}</label></div>`).join('');
  return pageShell(TITLE, v.look, `${head(v)}${missing ? '<p class="top" role="alert">1 つ選んでください。</p>' : ''}<form method="post" accept-charset="utf-8">`
    + `<div class="f" role="radiogroup" aria-label="${esc(v.question)}">${choices}</div>`
    + `<div class="f"><label class="l" for="comment">一言（書かなくてもかまいません）</label><textarea id="comment" name="comment" maxlength="${CRM_SURVEY_COMMENT_MAX}"></textarea></div>`
    + '<p class="co">お答えは、当社の担当が今後の対応に使います。</p><button type="submit">送信する</button></form>');
}

/** 答えを受け取った後のページ。 */
export function renderSurveyDone(v: SurveyPageView): string {
  return pageShell(TITLE, v.look, `${head(v)}<div class="msg" role="status"><p>お答えをいただき、ありがとうございました。</p><p class="co"><a href="">答えを直す</a></p></div>`);
}

/** 回数の上限を超えたときのページ。 */
export function renderSurveyBusy(v: SurveyPageView): string {
  return pageShell(TITLE, v.look, `${head(v)}<p class="msg">続けて送られたため、受け付けられませんでした。しばらくしてから、もう一度お試しください。</p>`);
}
