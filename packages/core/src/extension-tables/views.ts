/**
 * @file 拡張機能の箱に入れた HTML の画面（`views/{鍵}.json` と `views/{鍵}.html`）を読んで確かめ、囲いの文書を作る（仕様書 第54.6.1節、Q-449）。
 *
 * 画面は使う人のブラウザーの、外と通信できない囲い（`<iframe sandbox="allow-scripts">` と CSP）の中だけで描く。
 * M2Office は宣言した表の記録のうち、その人が見てよいものだけを渡し、画面からは宣言した操作の鍵と値だけを受け取って、
 * その人の表の操作（宣言の画面と同じ道）に直す。ここでは画面を動かさない。宣言と中身を確かめ、囲いの文書を組み立てるだけ。
 *
 * 入れる前に、外へ届く書き方（外の読み込み・通信・フォームの送り先・画面の移動・別の窓）を書き方で探して断る。
 * 書き方の確かめは、わざと隠した書き方をすり抜けうる。そのぶんは囲いと見出しが止め、囲いが別のページへ移ったら画面がすぐ捨てる。
 */

import { createHash } from 'node:crypto';

/** 箱に入れた画面の上限（第54.6.1節）。 */
export const VIEW_LIMITS = { views: 5, htmlBytes: 200 * 1024, tables: 5, actions: 10, nameChars: 40, records: 1000 };

/** 画面から頼める操作。 */
export const VIEW_ACTION_OPS = ['create', 'update', 'delete'] as const;
export type ViewActionOp = typeof VIEW_ACTION_OPS[number];

/** 画面から頼める操作の宣言。 */
export interface ViewAction {
  key: string;
  name: string;
  /** どの表の操作か。`tables` に書いた表だけ。 */
  table: string;
  op: ViewActionOp;
}

/** 箱に入れた画面。 */
export interface ViewDeclaration {
  key: string;
  name: string;
  /** 読む表の鍵（宣言した表だけ）。 */
  tables: string[];
  actions: ViewAction[];
  /** 画面の HTML（作り手が書いたまま）。 */
  html: string;
  /** 宣言と HTML の指紋（画面が古い囲いを使わないように）。 */
  hash: string;
}

/** 箱に入れた画面のファイル。 */
export const VIEW_FILE = /^views\/[^/]+\.(json|html)$/;

const KEY = /^[a-z][a-z0-9_]{0,31}$/;

/**
 * 外へ届く書き方（第54.6.1節「確かめ」）。見つかれば入れない。
 *
 * @remarks 書き方で探すので、わざと隠した書き方はすり抜けうる（囲いと見出しが止める）。
 *          `data:` の画像・字体と、ページの中の印（`#`）へのリンクは外へ届かないので許す
 */
const OUTSIDE: { re: RegExp; why: string }[] = [
  { re: /<script\b[^>]*\bsrc\s*=/i, why: '外のスクリプトを読み込んでいます（<script src>）。画面の中に書いてください' },
  { re: /<link\b/i, why: '<link> は使えません（外のスタイルや先読みは読み込めません）。スタイルは <style> に書いてください' },
  { re: /<(iframe|frame|object|embed|portal)\b/i, why: 'ほかのページを埋め込む書き方（iframe・object・embed）は使えません' },
  { re: /<base\b/i, why: '<base> は使えません' },
  { re: /<meta\b[^>]*http-equiv/i, why: '<meta http-equiv> は使えません（画面の移動や見出しの書き換えになるため）' },
  { re: /<form\b[^>]*\baction\s*=/i, why: 'フォームの送り先（action）は書けません。操作は m2o.act で頼んでください' },
  { re: /\b(src|href|action|formaction|poster|background|srcset|xlink:href)\s*=\s*["']?\s*(?!data:|#|["'\s>])[a-z][a-z0-9+.-]*:/i, why: '外のアドレス（http:// など）を指しています。画像は data: で埋め込み、リンクはページの中の印（#）だけにしてください' },
  { re: /\b(src|href|action|formaction|poster|srcset)\s*=\s*["']?\s*\/\//i, why: '外のアドレス（// で始まるもの）を指しています' },
  { re: /url\(\s*["']?\s*(?!data:|#)[a-z][a-z0-9+.-]*:/i, why: 'スタイルの url() が外のアドレスを指しています。data: で埋め込んでください' },
  { re: /url\(\s*["']?\s*\/\//i, why: 'スタイルの url() が外のアドレスを指しています' },
  { re: /@import\b/i, why: 'スタイルの @import は使えません' },
  { re: /\b(fetch|XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|webkitRTCPeerConnection|sendBeacon|importScripts|SharedWorker|ServiceWorker|serviceWorker|BroadcastChannel|WebTransport)\b/, why: '通信の書き方（fetch・XMLHttpRequest・WebSocket など）は使えません。データは m2o.onData で受け取ります' },
  { re: /\bimport\s*\(/, why: '外の部品を読み込む書き方（import()）は使えません' },
  { re: /\b(location|navigation|history)\s*(\.|\[|=)/, why: '画面の移動（location・history）は使えません' },
  { re: /\b(window|self|globalThis|top|parent|frames|opener|document)\s*\.\s*(open|location|top|parent|opener|domain|cookie)\b/, why: '別の窓・画面の移動・ほかのページへの手出しは使えません' },
  { re: /\b(window|self|globalThis|document|top|parent)\s*\[/, why: 'window や document を [ ] で引く書き方は使えません（確かめられないため）' },
  { re: /\b(eval|Function)\s*\(|new\s+Function\b|\bsetTimeout\s*\(\s*["'`]|\bsetInterval\s*\(\s*["'`]/, why: '文字からプログラムを作る書き方（eval・Function・文字の setTimeout）は使えません' },
  { re: /<a\b[^>]*\btarget\s*=/i, why: 'リンクの target は使えません（別の窓は開けません）' },
];

/** 画面の HTML の中の、外へ届く書き方を探す。 */
export function viewHtmlProblems(html: string): string[] {
  const out: string[] = [];
  for (const o of OUTSIDE) if (o.re.test(html) && !out.includes(o.why)) out.push(o.why);
  return out;
}

/**
 * 箱に入れた画面のファイルを読み、確かめる。
 *
 * @param files パス → 中身（文字）。`views/` の下だけを見る
 * @param tables 同じ拡張機能の表（`tables` と操作の表があるかを確かめる）
 * @returns 読めた画面と、見つかった問題（問題があれば入れない）
 * @remarks 画面は動かさない（不変則 I-7）
 */
export function readViews(files: Map<string, string>, tables: readonly { key: string; name: string }[]): { views: ViewDeclaration[]; problems: string[] } {
  const problems: string[] = [];
  const views: ViewDeclaration[] = [];
  const keys = new Set([...files.keys()].filter((p) => VIEW_FILE.test(p)).map((p) => p.slice('views/'.length).replace(/\.(json|html)$/, '')));
  if (keys.size > VIEW_LIMITS.views) problems.push(`箱に入れた画面は ${VIEW_LIMITS.views} までです`);
  for (const key of [...keys].sort()) {
    const at = `views/${key}`;
    const json = files.get(`${at}.json`);
    const html = files.get(`${at}.html`);
    if (!KEY.test(key)) { problems.push(`${at}: ファイルの名前（画面の鍵）は英小文字・数字・下線で書いてください（32 字まで）`); continue; }
    if (json === undefined) { problems.push(`${at}.html: 宣言（${at}.json）がありません`); continue; }
    if (html === undefined) { problems.push(`${at}.json: 画面（${at}.html）がありません`); continue; }
    if (Buffer.byteLength(html) > VIEW_LIMITS.htmlBytes) { problems.push(`${at}.html: 画面は ${VIEW_LIMITS.htmlBytes / 1024} KB までです`); continue; }
    let raw: Record<string, unknown>;
    try {
      const v = JSON.parse(json) as unknown;
      if (!v || typeof v !== 'object' || Array.isArray(v)) { problems.push(`${at}.json: JSON のオブジェクトで書いてください`); continue; }
      raw = v as Record<string, unknown>;
    } catch (err) {
      problems.push(`${at}.json: JSON として読めません: ${(err as Error).message}`);
      continue;
    }
    const p: string[] = [];
    const name = typeof raw['name'] === 'string' ? raw['name'].trim() : '';
    if (!name || name.length > VIEW_LIMITS.nameChars) p.push(`name（画面の名前）を ${VIEW_LIMITS.nameChars} 字までで書いてください`);
    const viewTables: string[] = [];
    if (raw['tables'] !== undefined && (!Array.isArray(raw['tables']) || raw['tables'].some((t) => typeof t !== 'string'))) p.push('tables は表の鍵の並びで書いてください');
    else {
      for (const t of (raw['tables'] as string[] | undefined) ?? []) {
        if (!tables.some((x) => x.key === t)) p.push(`tables の表「${t}」がありません（tables/${t}.json）`);
        else if (!viewTables.includes(t)) viewTables.push(t);
      }
      if (viewTables.length > VIEW_LIMITS.tables) p.push(`読む表は ${VIEW_LIMITS.tables} までです`);
    }
    const actions: ViewAction[] = [];
    if (raw['actions'] !== undefined && !Array.isArray(raw['actions'])) p.push('actions は並びで書いてください');
    else {
      const list = (raw['actions'] as unknown[] | undefined) ?? [];
      if (list.length > VIEW_LIMITS.actions) p.push(`操作は ${VIEW_LIMITS.actions} までです`);
      for (const [i, a] of list.slice(0, VIEW_LIMITS.actions).entries()) {
        const at2 = `actions の ${i + 1} 番目`;
        if (!a || typeof a !== 'object' || Array.isArray(a)) { p.push(`${at2}: オブジェクトで書いてください`); continue; }
        const o = a as Record<string, unknown>;
        const k = typeof o['key'] === 'string' ? o['key'] : '';
        const n = typeof o['name'] === 'string' ? o['name'].trim() : '';
        const t = typeof o['table'] === 'string' ? o['table'] : '';
        const op = o['op'];
        if (!KEY.test(k)) { p.push(`${at2}: key は英小文字・数字・下線で書いてください`); continue; }
        if (actions.some((x) => x.key === k)) { p.push(`${at2}: key の ${k} が重なっています`); continue; }
        if (!n || n.length > VIEW_LIMITS.nameChars) { p.push(`${at2}: name を ${VIEW_LIMITS.nameChars} 字までで書いてください`); continue; }
        if (!viewTables.includes(t)) { p.push(`${at2}: table は tables に書いた表の鍵にしてください`); continue; }
        if (!VIEW_ACTION_OPS.includes(op as ViewActionOp)) { p.push(`${at2}: op は create（足す）・update（直す）・delete（削除）のどれかです`); continue; }
        actions.push({ key: k, name: n, table: t, op: op as ViewActionOp });
      }
    }
    p.push(...viewHtmlProblems(html).map((x) => `（${at}.html）${x}`));
    if (p.length > 0) { problems.push(...p.map((x) => `${at}.json: ${x}`)); continue; }
    views.push({ key, name, tables: viewTables, actions, html, hash: createHash('sha256').update(json).update('\u0000').update(html).digest('hex').slice(0, 16) });
  }
  return { views, problems };
}

/**
 * 画面の囲いの文書に付ける見出し（第54.6.1節）。
 *
 * @remarks スクリプトとスタイルは文書の中だけ、画像と字体は `data:` だけ。通信・フォームの送り先・埋め込み・作業の筋は閉じる。
 *          `sandbox allow-scripts` で、同じ出どころにしない（Cookie・ログインの状態・M2Office の API に触れない）・別の窓・送信・ダイアログを許さない
 */
export const VIEW_FRAME_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; media-src 'none'; object-src 'none'; worker-src 'none'; manifest-src 'none'; form-action 'none'; frame-src 'none'; child-src 'none'; base-uri 'none'";

/** `<script>` の中に安全に置ける JSON。 */
function inlineJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, '\\u003c').split(String.fromCharCode(0x2028)).join('\\u2028').split(String.fromCharCode(0x2029)).join('\\u2029');
}

/**
 * 画面の囲いの文書（HTML）を作る。画面の HTML の前に、受け渡しの小さな部品（`window.m2o`）を足す。
 *
 * @remarks
 * 受け渡しは `postMessage` だけ。
 * - 画面へ: `{m2oView: true, type: 'data', tables, theme}`（宣言した表の、その人が見てよい記録）・`{type: 'result', id, ok, …}`
 * - 画面から: `{m2oView: true, type: 'ready' | 'height' | 'act', …}`
 *
 * 画面の書き方: `m2o.onData(function (d) { … })` で記録を受け取り（操作のあとにも呼ばれる）、
 * `m2o.act('操作の鍵', {項目の鍵: 値}, '記録の ID')` で操作を頼む（`Promise` で結果が返る）。色と字体は CSS の変数 `--m2o-*` で使える
 */
export function viewFrameHtml(view: ViewDeclaration): string {
  const boot = `(function () {
  var HASH = ${inlineJson(view.hash)};
  var ACTIONS = ${inlineJson(view.actions.map((a) => a.key))};
  var listeners = [], last = null, seq = 0, waiting = {};
  function post(m) { m.m2oView = true; parent.postMessage(m, '*'); }
  function setTheme(t) {
    if (!t || typeof t !== 'object') return;
    var root = document.documentElement;
    for (var k in t) if (Object.prototype.hasOwnProperty.call(t, k) && /^--m2o-[a-z0-9-]+$/.test(k)) root.style.setProperty(k, String(t[k]));
  }
  addEventListener('message', function (e) {
    if (e.source !== parent) return;
    var m = e.data;
    if (!m || m.m2oView !== true) return;
    if (m.type === 'data') {
      setTheme(m.theme);
      last = { tables: m.tables || {} };
      for (var i = 0; i < listeners.length; i++) { try { listeners[i](last); } catch (err) { console.error(err); } }
    } else if (m.type === 'result' && typeof m.id === 'number' && waiting[m.id]) {
      var done = waiting[m.id]; delete waiting[m.id];
      done(m.ok ? { ok: true, id: m.recordId || null } : { ok: false, error: String(m.error || '操作できませんでした') });
    }
  });
  window.m2o = Object.freeze({
    onData: function (fn) { if (typeof fn !== 'function') return; listeners.push(fn); if (last) { try { fn(last); } catch (err) { console.error(err); } } },
    act: function (action, values, recordId) {
      return new Promise(function (resolve) {
        if (ACTIONS.indexOf(action) < 0) { resolve({ ok: false, error: '宣言に無い操作です' }); return; }
        var id = ++seq; waiting[id] = resolve;
        var v = {};
        try { v = JSON.parse(JSON.stringify(values || {})); } catch (err) { v = {}; }
        post({ type: 'act', id: id, action: action, values: v, recordId: recordId == null ? null : String(recordId) });
      });
    },
  });
  var lastH = 0;
  function height() {
    var h = Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0));
    if (h !== lastH) { lastH = h; post({ type: 'height', h: h }); }
  }
  addEventListener('load', function () {
    height();
    try { new ResizeObserver(height).observe(document.documentElement); } catch (err) { setInterval(height, 500); }
  });
  post({ type: 'ready', hash: HASH });
})();`;
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{color-scheme:light dark}html,body{margin:0;font-family:var(--m2o-font,system-ui,sans-serif);color:var(--m2o-ink,#1a1a1a);background:var(--m2o-bg,transparent)}</style><script>${boot}</script>`;
  const html = view.html;
  const at = /<head\b[^>]*>/i.exec(html);
  if (at) return html.slice(0, at.index + at[0].length) + head + html.slice(at.index + at[0].length);
  const doc = /<html\b[^>]*>/i.exec(html);
  if (doc) return `${html.slice(0, doc.index + doc[0].length)}<head>${head}</head>${html.slice(doc.index + doc[0].length)}`;
  return `<!doctype html><html><head>${head}</head><body>${html}</body></html>`;
}
