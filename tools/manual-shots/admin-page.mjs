/**
 * @file 管理者向けのヘルプの記事に載せる図の、共通の部分。管理者ページ（`/admin/…`）を本物のまま開き、中央の画面だけを写す。
 *
 * 部品を 1 つずつ出すのではなくページごと開くのは、管理者ページの画面の多くが、ほかの画面から使われない（名前を外に出していない）部品のため。
 * 画面からの要求（`/v1/`）はすべて架空の会社のデータで答える。API・データベース・AI には届かない。
 */

import { OFFICIAL_AGENTS, RETIRED_AGENT_IDS } from '../../packages/core/src/agents/index.ts';
import { json, takeHelpShots } from './help.mjs';

/** 待つ操作（読み込みと、図の描き直しのため）。 */
export const wait = (ms = 600) => `await new Promise((r) => setTimeout(r, ${ms}));`;
/** 日本時間の日時（`at('12-21 10:30')`。2026 年）を、記録の形にする。 */
export const at = (s) => new Date(`2026-${s.replace(' ', 'T')}:00+09:00`).toISOString();

/** 架空の会社の管理者。 */
export const ME = {
  tenant: { id: 't-mihon', name: '見本商事株式会社', shortName: '見本商事', logo: null, status: 'active' },
  user: { id: 'u-suzuki', displayName: '鈴木 美咲', email: 'suzuki@mihon-shoji.example', roles: ['admin', 'approver', 'member'] },
  auth: { method: 'session' }, csrfToken: 'x', workspaceSource: 'google', photo: null, serverVersion: null, deployment: 'cloud',
};
export const USERS = [
  { id: 'u-suzuki', displayName: '鈴木 美咲', email: 'suzuki@mihon-shoji.example', roles: ['admin', 'approver', 'member'], status: 'active' },
  { id: 'u-tanaka', displayName: '田中 一郎', email: 'tanaka@mihon-shoji.example', roles: ['approver', 'member'], status: 'active' },
  { id: 'u-takahashi', displayName: '高橋 健', email: 'takahashi@mihon-shoji.example', roles: ['member'], status: 'active' },
  { id: 'u-ogawa', displayName: '小川 さやか', email: 'ogawa@mihon-shoji.example', roles: ['member'], status: 'active' },
];
/** 同梱の業務（使わなくなったものを除く）。 */
export const AGENTS = OFFICIAL_AGENTS.filter((a) => !RETIRED_AGENT_IDS.has(a.id));
/** 業務の ID から名前を引く（図の名前を本物とそろえる）。 */
export const agentName = (id) => { const a = AGENTS.find((x) => x.id === id); if (!a) throw new Error(`業務がありません: ${id}`); return a.name; };

/** 左のメニューと上の帯を外し、中央の画面だけを、中身の高さのまま出す。番号を置く余白を左に取る。 */
const ONLY_MAIN = `{ const css = document.createElement('style'); css.textContent = '.topbar,.left,.pane-footer{display:none!important}html,body,.app,.panes,main.canvas{display:block!important;height:auto!important;min-height:0!important;overflow:visible!important}main.canvas{padding:34px 24px 8px 44px!important;max-width:none!important}'; document.head.append(css);
const main = document.querySelector('main.canvas'); main.dataset.shot = '1'; }`;
/** 開いた画面から、残す所だけを残す（`sel` に当たらない、画面のすぐ下の部分を消す）。 */
export const keep = (...sels) => `for (const el of [...document.querySelector('main.canvas').children]) if (!${JSON.stringify(sels)}.some((s) => el.matches(s) || el.querySelector(s))) el.style.display = 'none';`;
/** 選んだ所を消す。 */
export const off = (sel) => `document.querySelectorAll(${JSON.stringify(sel)}).forEach((x) => { x.style.display = 'none'; });`;

/** コマンドに名前を並べたときは、その図だけを撮る。 */
const only = process.argv.slice(2);

/** 画面の本体が出るまで待つ（はじめの読み込みは、機械の混み具合で数秒かかる）。 */
const READY = "for (let n = 0; n < 60 && !document.querySelector('main.canvas, .wizard-steps'); n++) await new Promise((r) => setTimeout(r, 100)); await new Promise((r) => setTimeout(r, 300));";

/**
 * 管理者ページの図を撮る。
 *
 * @param paths 要求の道（`/v1` を除く。`?` より後ろも除く）→ 答え。関数なら `({ path, method, body })` を渡して答えを作る
 * @param shots [名前, 開く所（`/admin/usage` など）, 続けて行う操作, 任意（`width`・`me`・`full`: 左のメニューも写す）] の並び
 */
export async function takeAdminShots(paths, shots) {
  const list = shots.filter(([name]) => only.length === 0 || only.includes(name));
  for (const [name, path, steps, o = {}] of list) {
    const base = { '/me': { ...ME, ...o.me }, '/onboarding/checklist': { items: [], done: true }, '/admin/users': { items: USERS } };
    const answer = (q) => {
      const p = q.path.replace(/^\/v1/, '').split('?')[0];
      const v = o.paths?.[p] ?? paths[p] ?? base[p];
      if (v === undefined) { console.warn(`  見本の答えがありません: ${q.method} ${p}`); return json({ error: 'x' }, 404); }
      const r = typeof v === 'function' ? v(q) : v;
      return r?.type ? r : json(r);
    };
    await takeHelpShots(answer, [[name, READY, [o.full ? '' : ONLY_MAIN, wait(), ...steps, wait(200)], { path, width: o.width ?? 900, ...(o.height ? { height: o.height } : {}), ...(o.clip ? { clip: o.clip, pad: o.pad } : {}) }]]);
  }
}
