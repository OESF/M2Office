/**
 * @file Web のフォームの公開のページ（仕様書 第54.5.5節）。会社のサイトに貼られ、ログインの無い人が開く。
 *
 * スクリプトを持たず、外のものを読まない。送り先は同じページだけ（`form-action 'self'`）。
 * 見た目は会社の見た目（第46章）の色と字体を使い、無ければ決まった色にする。値と見出しはすべて HTML の文字として逃がす。
 */

import type { FormLook, FormPageView } from './form-entrance.js';
import { FORM_DONE_DEFAULT, FORM_TOKEN_FIELD, FORM_TRAP_FIELD } from './form-entrance.js';
import type { FormField } from './triggers.js';

/** HTML の文字として逃がす（公開のページで、外から来た値と会社の値を入れるとき）。 */
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const esc = escapeHtml;
const HEX = /^#[0-9a-fA-F]{3,8}$/;
const FONT = /^[\p{L}\p{N} ,'"-]{1,200}$/u;
const BASE_FONT = 'system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif';

/** 会社の見た目から、ページの色と字体を決める（変な値は使わない）。 */
function style(look: FormLook | null): string {
  const primary = look && HEX.test(look.primary) ? look.primary : '#0f766e';
  const text = look && HEX.test(look.text) ? look.text : '#1a1a1a';
  const bg = look && HEX.test(look.background) ? look.background : '#ffffff';
  const font = look && FONT.test(look.font) ? `${look.font},${BASE_FONT}` : BASE_FONT;
  return `*{box-sizing:border-box}body{margin:0;padding:16px;font-family:${font};color:${text};background:${bg};line-height:1.7}
main{max-width:600px;margin:0 auto}h1{font-size:1.35em;line-height:1.4;margin:0 0 4px}.co{font-size:.9em;opacity:.75;margin:0 0 20px}
.f{display:flex;flex-direction:column;gap:6px;margin:0 0 18px}label.l{font-weight:600}.req{font-size:.75em;color:#fff;background:${primary};border-radius:4px;padding:1px 6px;margin-left:6px;vertical-align:middle}
input[type=text],input[type=email],input[type=tel],input[type=date],input[type=number],select,textarea{font:inherit;color:inherit;background:transparent;width:100%;padding:10px 12px;border:1px solid currentColor;border-color:rgba(127,127,127,.55);border-radius:8px}
textarea{min-height:8em;resize:vertical}input:focus,select:focus,textarea:focus{outline:2px solid ${primary};outline-offset:1px}
.c{display:flex;gap:10px;align-items:flex-start}.c input{margin-top:.35em;width:1.1em;height:1.1em;accent-color:${primary}}
.err{color:#b91c1c;font-size:.9em}.bad input,.bad select,.bad textarea{border-color:#b91c1c}
button{font:inherit;font-weight:600;color:#fff;background:${primary};border:0;border-radius:8px;padding:12px 28px;cursor:pointer;width:100%;max-width:320px}
.trap{position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden}.msg{padding:16px;border-radius:8px;border:1px solid rgba(127,127,127,.4)}
.top{color:#b91c1c;margin:0 0 16px}`;
}

/** 公開のページの外側（フォームと、満足度の答えのページ。第60.19.5節）。 */
export function pageShell(title: string, look: FormLook | null, body: string): string {
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="robots" content="noindex"><title>${esc(title)}</title><style>${style(look)}</style></head><body><main>${body}</main></body></html>`;
}

/** 項目 1 つの HTML。 */
function fieldHtml(f: FormField, value: string, error: string | undefined): string {
  const id = `f_${f.key}`;
  const req = f.required ? ' required' : '';
  const mark = f.required ? '<span class="req">必須</span>' : '';
  const err = error ? `<span class="err" id="${id}_e">${esc(error)}</span>` : '';
  const desc = error ? ` aria-invalid="true" aria-describedby="${id}_e"` : '';
  const cls = `f${error ? ' bad' : ''}`;
  if (f.type === 'consent') {
    return `<div class="${cls}"><div class="c"><input type="checkbox" id="${id}" name="${id}" value="1"${value ? ' checked' : ''}${req}${desc}>`
      + `<label for="${id}">${esc(f.label)}${mark}</label></div>${err}</div>`;
  }
  const label = `<label class="l" for="${id}">${esc(f.label)}${mark}</label>`;
  let input: string;
  if (f.type === 'textarea') input = `<textarea id="${id}" name="${id}" maxlength="4000"${req}${desc}>${esc(value)}</textarea>`;
  else if (f.type === 'select') {
    input = `<select id="${id}" name="${id}"${req}${desc}><option value="">選んでください</option>`
      + (f.options ?? []).map((o) => `<option${o === value ? ' selected' : ''}>${esc(o)}</option>`).join('') + '</select>';
  } else {
    const type = { text: 'text', email: 'email', tel: 'tel', date: 'date', number: 'number' }[f.type];
    const auto = { name: 'name', company: 'organization', email: 'email', phone: 'tel' }[f.key] ?? 'off';
    const max = { text: 200, email: 254, tel: 40, date: 10, number: 30 }[f.type];
    input = `<input type="${type}" id="${id}" name="${id}" value="${esc(value)}" maxlength="${max}" autocomplete="${auto}"${f.type === 'number' ? ' step="any"' : ''}${req}${desc}>`;
  }
  return `<div class="${cls}">${label}${input}${err}</div>`;
}

/**
 * フォームのページ（開いたとき・直してほしいとき）。
 *
 * @param errors 項目ごとの問題（直してほしいとき）
 * @param values 送られた値（直してほしいとき、書いたものを残す）
 */
export function renderFormPage(view: FormPageView, errors: Record<string, string> = {}, values: Record<string, string> = {}): string {
  const s = view.snapshot;
  const head = `<h1>${esc(s.name)}</h1><p class="co">${esc(view.company)}</p>`;
  if (view.closed) return pageShell(s.name, view.look, `${head}<p class="msg">このフォームは、いまは受け付けていません。</p>`);
  const top = Object.keys(errors).length > 0 ? '<p class="top" role="alert">入力を確かめてください。</p>' : '';
  const fields = s.fields.map((f) => fieldHtml(f, values[f.key] ?? '', errors[f.key])).join('');
  const trap = `<div class="trap" aria-hidden="true"><label for="${FORM_TRAP_FIELD}">空のままにしてください</label>`
    + `<input type="text" id="${FORM_TRAP_FIELD}" name="${FORM_TRAP_FIELD}" tabindex="-1" autocomplete="off"></div>`;
  return pageShell(s.name, view.look, `${head}${top}<form method="post" accept-charset="utf-8">`
    + `<input type="hidden" name="${FORM_TOKEN_FIELD}" value="${esc(view.token)}">${trap}${fields}<button type="submit">送信する</button></form>`);
}

/** 送った後のページ。 */
export function renderFormDone(view: FormPageView, at: string): string {
  const s = view.snapshot;
  const when = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(at));
  return pageShell(s.name, view.look, `<h1>${esc(s.name)}</h1><p class="co">${esc(view.company)}</p>`
    + `<div class="msg" role="status"><p>${esc(s.done || FORM_DONE_DEFAULT)}</p><p class="co">受け付けた日時: ${esc(when)}</p></div>`);
}

/** 開いてから時間がたちすぎたときのページ。 */
export function renderFormExpired(view: FormPageView): string {
  const s = view.snapshot;
  return pageShell(s.name, view.look, `<h1>${esc(s.name)}</h1><p class="co">${esc(view.company)}</p>`
    + `<p class="msg">ページを開いてから時間がたったため、送信できませんでした。お手数ですが、<a href="">ページを開き直して</a>もう一度入力してください。</p>`);
}

/** 表示できないときのページ（鍵が違う・外した。区別を出さない）。 */
export function renderFormMissing(): string {
  return pageShell('表示できません', null, '<p class="msg">このページは表示できません。</p>');
}
