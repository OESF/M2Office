/**
 * @file プロジェクト管理のユーザーマニュアル（docs/manual/projects/）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空のデータ（新しいお店の準備・田中 一郎・見本工務店など）だけを渡して撮る。API・データベース・AI には届かない
 * （`/v1/` への要求は、すべてこの道具が答える）。画面の形や文言を変えたら、撮り直して図を新しくする。
 * ガントと協力者の欄はパソコンの幅で、「書く」と自分の作業はスマホの幅で撮る（現場や外出先から伝えることが多いため）。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:projects-shots`
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { NOW, WRITTEN, answer } from './projects-sample.mjs';
import { BASE, js, openShots } from './shots.mjs';

const OUT = new URL('../../docs/manual/projects/images/', import.meta.url);
/** プロジェクト管理の画面の中身だけを、同じ見た目で出す（画面の中で押せば、一覧・自分の作業・プロジェクトが切り替わる）。 */
const projects = (to, pad = '16px') => `
const main = await (await fetch('/src/main.tsx')).text();
const ReactDOM = (await import(main.match(/"([^"]*deps\\/react-dom_client[^"]*)"/)[1])).default;
const React = (await import(main.match(/"([^"]*deps\\/react\\.js[^"]*)"/)[1])).default;
const { Projects } = await import('/src/Projects.tsx');
document.getElementById('root').remove();
const box = document.createElement('div'); box.dataset.shot = '1'; box.style.padding = ${js(pad)}; document.body.append(box);
const h = document.createElement('h1'); h.textContent = 'プロジェクト管理'; h.style.cssText = 'font-size:18px;margin:0 0 12px'; box.append(h);
const body = document.createElement('div'); box.append(body);
const root = ReactDOM.createRoot(body);
const render = (to) => root.render(React.createElement(Projects, { changeKey: '', mine: to.mine, projectId: to.projectId, onGo: render }));
render(${js(to)});
await new Promise((r) => setTimeout(r, 1200));`;

/** 「書く」の欄に打つ。 */
const type = (text) => `const el = document.querySelector('textarea[aria-label="書く"]'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${js(text)}); el.dispatchEvent(new Event('input', { bubbles: true }));`;
/** 図に要らない部分を外す（React が出した部品を先に外すと描き直しで落ちるので、最後の手順にだけ置く）。 */
const trim = (sel) => `document.querySelectorAll(${js(sel)}).forEach((x) => x.remove());`;
/** 見出しの文字で、その節（`section`）だけを残す。 */
const only = (heading) => `{
  const h = [...document.querySelectorAll('.projects h4')].find((x) => x.textContent.trim() === ${js(heading)});
  if (!h) throw new Error('見つかりません: ' + ${js(heading)});
  const keep = h.closest('section');
  const top = document.querySelector('.projects.projects-stack');
  [...top.children].forEach((x) => { if (x !== keep) x.remove(); });
}`;
const wait = 'await new Promise((r) => setTimeout(r, 1200));';

// ---- 撮る ---------------------------------------------------------------------------------------

const { shot, compose, close } = await openShots(OUT);
const page = ({ scene = {}, width = 960, mobile = false, ...o }) => shot({ url: `${BASE}/expense-entry`, width, mobile, now: NOW, answer: (r) => answer(r.path, r.method, scene), ...o });
const phone = (o) => page({ width: 390, mobile: true, ...o });
const OPEN = { mine: false, projectId: 'p1' };

try {
  await compose('plan', [
    { caption: '', data: await page({ steps: [projects(OPEN, '20px 24px'), "click('月')", 'await new Promise((r) => setTimeout(r, 300));', trim('.projects.projects-stack > section, .projects-write')] }) },
  ], 1100);
  // 「書く」の欄より下（表し方・メンバー・協力者）は、この図には要らない
  const tidy = `{ const w = document.querySelector('.projects-write'); while (w.nextElementSibling) w.nextElementSibling.remove(); }`;
  await compose('write', [
    { caption: '①「書く」の欄に、進んだことを打つ', data: await phone({ steps: [projects(OPEN), type(WRITTEN), tidy] }) },
    { caption: '②「書く」を押すと、AI が作業に振り分けます', data: await phone({ steps: [projects(OPEN), type(WRITTEN), "click('書く')", wait, tidy] }) },
  ], 860);
  await compose('mine', [
    { caption: '「自分の作業」（スマホ）', data: await phone({ steps: [projects({ mine: true, projectId: null })] }) },
    { caption: 'プロジェクトの一覧', data: await phone({ steps: [projects({ mine: false, projectId: null }), trim('.projects-new, .projects-stack > .row:has(input[type=file])')] }) },
  ], 860);
  await compose('partners', [
    { caption: '', data: await page({ steps: [projects(OPEN, '20px 24px'), only('協力者')] }) },
  ], 1100);
} finally {
  await close();
}
