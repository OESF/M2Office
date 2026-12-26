/**
 * @file マニュアルの画面の見本を撮る道具の、共通の部分。Chrome を動かし、画面の部品だけを出して、PNG にする。
 *
 * 画面からの要求（`/v1/`）は、すべて呼ぶ側の `answer` が答える。API・データベース・AI には届かない。
 *
 * @remarks Chrome を、毎回新しい空のプロフィールで動かす（ふだんの Chrome のログインは使わない）
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** 画面の開発サーバーのアドレス。 */
export const BASE = process.env.SHOTS_URL ?? 'http://a.localhost:3104';

/**
 * 値を、画面で動かすコードの中に埋める文字にする。`JSON.stringify` だけでは残る、コードの区切りになりうる文字（`<`・`>`・`/`・行の区切り）も逃がす。
 * 画面の操作の文を組み立てるときは、必ずこれを通す。
 */
export const js = (value) => JSON.stringify(value).replace(/[<>/\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** 画面の中で使う小さな道具。押すもの・入れるものが無ければ止める（画面の文言が変わったことに気づくため）。 */
const HELPERS = `
const find = (text, sel = 'button, label, summary') => { const el = [...document.querySelectorAll(sel)].find((x) => x.textContent.trim().startsWith(text)); if (!el) throw new Error('見つかりません: ' + text); return el; };
const click = (text, sel) => find(text, sel).click();
const fill = (label, value) => { const el = find(label, 'label').querySelector('input, select'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); };
`;

/**
 * ワークスペースの業務の中身だけを、同じ見た目で出す操作を作る。
 *
 * @param file 画面の部品のファイル（`/src/` から）と、その中の名前
 * @param props 渡すもの（`tab` と `onTab` は、ここで足す。画面の中でタブを押せば切り替わる）
 * @param noop 何もしない関数として渡すものの名前。渡したときだけ出るボタンや欄を写すため
 */
export const mount = (title, file, name, tab, props = {}, noop = []) => `
const main = await (await fetch('/src/main.tsx')).text();
const ReactDOM = (await import(main.match(/"([^"]*deps\\/react-dom_client[^"]*)"/)[1])).default;
const React = (await import(main.match(/"([^"]*deps\\/react\\.js[^"]*)"/)[1])).default;
const { ${name}: View } = await import(${js(file)});
document.getElementById('root').remove();
const box = document.createElement('div'); box.dataset.shot = '1'; box.style.padding = '20px 24px'; document.body.append(box);
const h = document.createElement('h1'); h.textContent = ${js(title)}; h.style.cssText = 'font-size:18px;margin:0 0 12px'; box.append(h);
const body = document.createElement('div'); box.append(body);
const root = ReactDOM.createRoot(body);
const render = (tab) => root.render(React.createElement(View, { changeKey: '', ...${js(props)}, ...Object.fromEntries(${js(noop)}.map((n) => [n, () => undefined])), tab, onTab: render }));
render(${js(tab)});
await new Promise((r) => setTimeout(r, 1200));`;

/**
 * Chrome を開く。
 *
 * @param out 図を置くところ（`URL`。終わりは `/`）
 */
export async function openShots(out) {
  const profile = mkdtempSync(join(tmpdir(), 'm2o-shots-'));
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--lang=ja', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let text = '';
    chrome.stderr.on('data', (d) => { text += d; const m = /DevTools listening on (ws:\S+)/.exec(text); if (m) resolve(m[1]); });
    chrome.on('exit', () => reject(new Error('Chrome が終わりました')));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const waiting = new Map();
  const listeners = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result); return; }
    // 受け取るのは、止めた要求の知らせだけ（ほかの知らせは捨てる）
    if (m.method !== 'Fetch.requestPaused') return;
    const onPaused = listeners.get(m.sessionId);
    if (typeof onPaused === 'function') onPaused(m.params);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });

  /**
   * 新しいタブで開き、操作してから PNG を撮る。`answer` は `/v1/` への要求に答える関数、`now` は画面の中の時計（省けば、いまの時刻）。
   * `height` は画面の高さを決めて撮るとき（画面全体を写すとき）、`clip` は写す所の選び方の並び（それぞれを囲む範囲を、`pad`（横と縦）の余白を付けて切り抜く）。 */
  async function shot({ url, width, scale = 2, mobile = false, answer, now, steps = [], maxHeight = 6000, height: fixed, clip, pad: [padX, padY] = [8, 8] }) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cdp = (method, params) => send(method, params, sessionId);
    await cdp('Page.enable');
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: fixed ?? 700, deviceScaleFactor: scale, mobile });
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    if (now) await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `{ const Real = Date, at = Real.parse(${js(now)}); window.Date = class extends Real { constructor(...a) { if (a.length > 0) super(...a); else super(at); } static now() { return at; } }; }` });
    listeners.set(sessionId, ({ requestId, request }) => {
      const url = new URL(request.url);
      void Promise.resolve(answer({ path: url.pathname + url.search, method: request.method, body: request.postData }))
        .catch((e) => ({ status: 500, type: 'text/plain', body: String(e) }))
        .then((r) => cdp('Fetch.fulfillRequest', { requestId, responseCode: r.status ?? 200, responseHeaders: [{ name: 'content-type', value: r.type }], body: Buffer.from(r.body).toString('base64') }))
        // 画面を移った・閉じた後の要求には答えられない（撮る図には関わらない）
        .catch(() => undefined);
    });
    if (answer) await cdp('Fetch.enable', { patterns: [{ urlPattern: '*/v1/*' }] });
    const run = async (expression) => {
      const r = await cdp('Runtime.evaluate', { expression: `(async () => { ${HELPERS} ${expression} })()`, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(`${expression.slice(0, 80)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
      return r.result.value;
    };
    await cdp('Page.navigate', { url });
    await sleep(2500);
    for (const s of steps) { await run(s); await sleep(500); }
    const area = clip && await run(`const boxes = ${js(clip)}.map((sel) => { const el = document.querySelector(sel); if (!el) throw new Error('切り抜く所がありません: ' + sel); return el.getBoundingClientRect(); });
      const x = Math.max(0, Math.min(...boxes.map((b) => b.left)) - ${padX}), y = Math.max(0, Math.min(...boxes.map((b) => b.top)) - ${padY});
      return { x, y, width: Math.min(innerWidth, Math.max(...boxes.map((b) => b.right)) + ${padX}) - x, height: Math.min(innerHeight, Math.max(...boxes.map((b) => b.bottom)) + ${padY}) - y, scale: 1 };`);
    const height = fixed ?? Math.min(maxHeight, Math.ceil(await run('return (document.querySelector("[data-shot]") ?? document.querySelector("main") ?? document.body).getBoundingClientRect().bottom + 12')));
    // 高さを決めた画面では、大きさを変えない（開いた一覧は、大きさが変わると閉じるため）
    if (!fixed) await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile });
    await sleep(300);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png', ...(area ? { clip: area } : {}) });
    await send('Target.closeTarget', { targetId });
    return data;
  }

  /** 撮った画面を、番号と説明を添えて 1 枚の図に並べる。 */
  async function compose(name, parts, width) {
    const html = `<meta charset="utf-8"><style>body{margin:0;background:#fff;font-family:"Hiragino Sans",sans-serif;color:#1c2733}main{display:flex;gap:28px;padding:4px;align-items:flex-start}
  figure{margin:0;flex:1;min-width:0}figcaption{font-size:17px;font-weight:700;margin:0 0 10px;min-height:${parts.length > 1 ? '3em' : '0'};line-height:1.5}img{display:block;width:100%;border:1px solid #b9c4cd;border-radius:10px}</style>
  <main>${parts.map((p) => `<figure>${p.caption ? `<figcaption>${p.caption}</figcaption>` : ''}<img src="data:image/png;base64,${p.data}"></figure>`).join('')}</main>`;
    const file = join(profile, `${name}.html`);
    writeFileSync(file, html);
    const data = await shot({ url: `file://${file}`, width, scale: 1.6 });
    writeFileSync(new URL(`${name}.png`, out), Buffer.from(data, 'base64'));
    console.log(`${name}.png（${Math.round(Buffer.from(data, 'base64').length / 1024)} KB）`);
  }

  // Chrome の子の処理が知らせの口をつかんだまま残ることがあるので、口も閉じる（閉じないと、撮り終えても終わらない）
  const close = async () => { ws.close(); chrome.kill(); chrome.stderr.destroy(); chrome.unref(); await sleep(500); rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); };
  return { shot, compose, close };
}
