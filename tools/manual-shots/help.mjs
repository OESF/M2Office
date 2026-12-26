/**
 * @file ヘルプの記事の図（docs/help/images/）を撮る道具の、共通の部分（仕様書 第6.10.9.1節）。画面の中の時計・幅・番号の付け方をそろえる。
 *
 * 記事ごとの道具（help-mail.mjs など）から使う。図の番号は、本文の説明と対にするために撮るときだけ重ねる（本物の画面には無い）。
 */

import { writeFileSync } from 'node:fs';
import { BUILTIN_TOOLS, ToolRegistry, composeApprovalPresent } from '../../packages/core/src/index.ts';
import { BASE, js, openShots } from './shots.mjs';

const OUT = new URL('../../docs/help/images/', import.meta.url);
/** 画面の中の時計（2026 年 12 月 21 日 月曜の朝 10 時半）。 */
export const NOW = '2026-12-21T01:30:00Z';
/** いまから `min` 分前の時刻。 */
export const ago = (min) => new Date(Date.parse(NOW) - min * 60_000).toISOString();
/** 画面からの要求への答え（JSON）。 */
export const json = (v, status = 200) => ({ status, type: 'application/json', body: JSON.stringify(v) });

/** 番号の丸（直径 24px）を置く所。`r` は要素の枠、`mid` は縦の真ん中（長い要素では上のほう）。 */
const PLACES = `{
  left: [r.left - 30, mid], right: [r.right - 26, mid], after: [r.right + 8, mid], middle: [center, mid],
  top: [center, r.top - 28], bottom: [center, r.bottom + 4], corner: [r.right - 34, r.top + 10],
}`;
/**
 * 番号の丸を、見つけた要素に重ねる操作を作る。
 *
 * @param list [番号, 要素の選び方, 文字の始まり（任意）, 置く所（任意）] の並び。見つからなければ止める（画面の形が変わったことに気づくため）。置く所は次のどれか
 *   - `left`（既定）: 左の外 ／ `after`: 右の外（短い字やボタン）
 *   - `right`: 右端の内側（左に余白が無いとき） ／ `middle`: 真ん中（横に長い帯）
 *   - `top`・`bottom`: 真上・真下（ボタンが横に並ぶとき。字を隠さないほう） ／ `corner`: 右上の角の内側（画面の区画を指すとき）
 */
export const marks = (list) => `for (const [n, sel, text, side] of ${js(list)}) {
  const el = [...document.querySelectorAll(sel)].find((x) => !text || x.textContent.trim().startsWith(text)); if (!el) throw new Error('番号を付ける所がありません: ' + n);
  const r = el.getBoundingClientRect(), center = r.left + r.width / 2 - 12, mid = r.top + Math.min(r.height / 2, 60) - 12;
  const [x, y] = (${PLACES})[side || 'left']; const b = document.createElement('div'); b.textContent = n;
  b.style.cssText = 'position:absolute;z-index:99;width:24px;height:24px;border-radius:50%;background:#d9480f;color:#fff;font:700 14px/24px sans-serif;text-align:center;box-shadow:0 0 0 2px #fff;left:' + (x + scrollX) + 'px;top:' + (y + scrollY) + 'px';
  document.body.append(b); }`;
/** 番号を置く余白を左に取る。 */
export const GUTTER = "document.querySelector('[data-shot]').style.paddingLeft = '44px'; document.activeElement?.blur();";
/** React の管理する入力欄に、文字を入れる。 */
export const type = (sel, text) => `{ const el = document.querySelector(${js(sel)}); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, ${js(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); }`;
/** 図に要らない部分を隠す。 */
export const hide = (...sels) => `for (const el of document.querySelectorAll(${js(sels.join(', '))})) el.style.display = 'none';`;
/**
 * スマホのページを 2 つ、横に並べて出す操作を作る。1 つ目は `.phone:nth-child(1)`、2 つ目は `.phone:nth-child(2)` で指す。
 *
 * カメラの映像の代わりに `camera`（SVG の文字）を写す。カメラは求めない。
 */
export const phones = (file, name, props, camera) => `
const image = new Image(); image.src = 'data:image/svg+xml,' + encodeURIComponent(${js(camera)}); await image.decode();
const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 480 }); const draw = () => canvas.getContext('2d').drawImage(image, 0, 0, 640, 480);
draw(); setInterval(draw, 100); navigator.mediaDevices.getUserMedia = async () => canvas.captureStream(15);
const main = await (await fetch('/src/main.tsx')).text();
const ReactDOM = (await import(main.match(/"([^"]*deps\\/react-dom_client[^"]*)"/)[1])).default;
const React = (await import(main.match(/"([^"]*deps\\/react\\.js[^"]*)"/)[1])).default;
const { ${name}: View } = await import(${js(file)});
document.getElementById('root').remove();
const box = document.createElement('div'); box.dataset.shot = '1'; box.style.cssText = 'display:flex;gap:56px;align-items:flex-start;padding:16px 16px 16px 44px'; document.body.append(box);
for (let i = 0; i < 2; i++) { const p = document.createElement('div'); p.className = 'phone'; p.style.cssText = 'flex:1;min-width:0;border:1px solid var(--line);border-radius:18px;overflow:hidden;background:var(--bg)'; box.append(p); ReactDOM.createRoot(p).render(React.createElement(View, ${js(props)})); }
await new Promise((r) => setTimeout(r, 1200)); for (const el of document.querySelectorAll('.m-inv')) el.style.minHeight = '0';`;

/**
 * 終わった業務の答えの画面に渡すもの（`RunView` の `detail`）を作る。
 *
 * @param o.steps 段（[ID, 表示名] の並び）。答えの文は最後の段に入れる
 * @param o.gates 自動で通過した承認の段の ID
 */
export const finishedRun = (agentId, input, answer, { steps, gates = [], artifacts = [] }) => ({
  run: { id: 'r1', jobId: 'j1', status: 'completed', startedAt: ago(4), endedAt: ago(1), failureReason: null },
  job: { agentId, input, requestedBy: 'u-tanaka' }, artifacts, decisions: [],
  steps: steps.map(([id, label], i) => ({
    id: `s${i}`, runId: 'r1', stepId: id, label, seq: i, kind: gates.includes(id) ? 'approval' : 'agent', status: 'succeeded', input: null,
    output: gates.includes(id) ? { automatic: true } : { text: i === steps.length - 1 ? answer : '' }, startedAt: ago(4), endedAt: ago(1),
  })),
});

/**
 * 承認の画面に渡すもの（`ApprovalRow` の `approval`）を、本物の組み立て（`composeApprovalPresent`）で作る。図だけが実際と違う文にならないようにするため。
 *
 * @param o.def 業務の定義
 * @param o.gate 承認の段の ID
 * @param o.texts 承認までの段の文（段の ID → 文）
 * @param o.calls 承認すると行う操作
 */
export function approvalOf({ def, gate, texts = {}, artifacts = [], calls, done = [] }) {
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const gateSeq = def.steps.findIndex((s) => s.id === gate);
  const steps = def.steps.slice(0, gateSeq).filter((s) => texts[s.id]).map((s) => ({
    id: s.id, runId: 'r1', stepId: s.id, seq: def.steps.indexOf(s), kind: 'agent', status: 'succeeded', input: null, output: { text: texts[s.id] }, startedAt: ago(4), endedAt: ago(3),
  }));
  const present = composeApprovalPresent({ def, gate: def.steps[gateSeq], gateSeq, steps, artifacts, plan: { step: def.steps[gateSeq + 1], calls, done }, registry });
  const own = def.steps[gateSeq].approver === 'requester';
  return { id: 'a1', runId: 'r1', agentName: def.name, present, createdAt: ago(2), approverRole: def.steps[gateSeq].approverRole, approverUserId: own ? 'u-tanaka' : null };
}

/**
 * 図をまとめて撮る。
 *
 * @param answer `/v1/` への要求に答える関数
 * @param shots [名前, 画面を出す操作, 続けて行う操作, 画面全体を写すときの指定（任意。`path`・`width`・`height`・`clip`・`pad`）] の並び。画面全体のときは、部品だけを出さずにそのままの画面を撮る
 * @remarks 1 枚ずつ撮る。同時に撮ると、画面の大きさを変えた直後の描き直しが間に合わず、同じ所が繰り返し写ることがある
 */
export async function takeHelpShots(answer, shots, { now = NOW } = {}) {
  const { shot, close } = await openShots(OUT);
  const take = async ([name, screen, steps, full]) => {
    const png = Buffer.from(await shot({ url: `${BASE}${full?.path ?? '/login'}`, width: 760, now, answer, steps: full ? [screen, ...steps] : [screen, GUTTER, ...steps], ...full && { width: full.width, height: full.height, clip: full.clip, pad: full.pad } }), 'base64');
    writeFileSync(new URL(`${name}.png`, OUT), png);
    console.log(`${name}.png（${Math.round(png.length / 1024)} KB）`);
  };
  try {
    for (const s of shots) await take(s);
  } finally { await close(); }
}
