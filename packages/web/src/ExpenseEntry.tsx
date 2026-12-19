/**
 * @file アカウントの無い人が、自分のスマホで経費を入れるページ（`/expense-entry`。仕様書 第57.3.1節）。ログインを使わない。
 *
 * 社員が出した QR のアドレスの `#` の後ろに、1 回だけ使える印が入っている。ページが開いたらその印で登録し、すぐアドレスから消す。
 * 鍵はサーバーがスクリプトから読めないクッキーに置くので、この画面は鍵を持たない。
 */

import { useCallback, useEffect, useState } from 'react';
import type { ExpenseItem, ExpensePass } from '@m2office/shared';
import { ExpenseBoard, type ExpenseCategoryView, type ExpenseClient } from './ExpenseForm.js';

async function call<T>(path: string, method = 'GET', body?: BodyInit): Promise<T> {
  const res = await fetch(`/v1/expense-entry${path}`, {
    method, credentials: 'same-origin', ...(body !== undefined ? { body } : {}),
    headers: { 'x-m2o-expense': '1', ...(typeof body === 'string' ? { 'content-type': 'application/json' } : body instanceof Blob ? { 'content-type': body.type || 'application/octet-stream' } : {}) },
  }).catch(() => { throw new Error('つながりません。電波の良い所でもう一度お試しください'); });
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(json.error ?? 'うまくいきませんでした');
  return json as T;
}

const id = encodeURIComponent;
const client: ExpenseClient = {
  list: (offset) => (offset > 0 ? Promise.resolve({ items: [], total: 0 }) : call<{ items: ExpenseItem[]; total: number }>('').then((r) => ({ items: r.items, total: r.items.length }))),
  add: (i) => call('/items', 'POST', JSON.stringify(i)), update: (x, i) => call(`/items/${id(x)}`, 'PATCH', JSON.stringify(i)), remove: (x) => call(`/items/${id(x)}`, 'DELETE'),
  submit: (ids, matched) => call('/submit', 'POST', JSON.stringify({ ids, matched })), receipt: (f, o) => call(`/receipts${o.itemId ? `?item=${id(o.itemId)}` : ''}`, 'POST', f),
  receiptUrl: (x) => `/v1/expense-entry/receipts/${id(x)}`, fare: (q) => call('/fare', 'POST', JSON.stringify(q)),
  savePasses: (passes) => call('/passes', 'PUT', JSON.stringify({ passes })),
};

/** 開発の二重の実行で、1 回だけの印を 2 度送らないための覚え。 */
let registering: Promise<unknown> | null = null;

/** アカウントの無い人の経費の入力のページ。 */
export function ExpenseEntry() {
  const [home, setHome] = useState<{ name: string; companyName: string; categories: ExpenseCategoryView[]; carRate: number; scan: boolean; closing: string; passes: ExpensePass[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = useCallback(async () => {
    const token = location.hash.slice(1);
    try {
      if (token) {
        history.replaceState(null, '', '/expense-entry');
        registering = call('/register', 'POST', JSON.stringify({ token }));
      }
      // 使い終わった QR をもう一度読んだときも、登録が残っていればそのまま開く
      const failed = await (registering ?? Promise.resolve()).then(() => null, (e: Error) => e);
      setHome(await call<NonNullable<typeof home>>('').catch((e: Error) => { throw failed ?? e; }));
    } catch (e) { setError(e instanceof Error ? e.message : '開けません'); }
  }, []);
  useEffect(() => { document.title = '経費の入力'; void open(); }, [open]);
  if (error) return <main className="exp-entry"><p role="alert">{error}</p></main>;
  if (!home) return <main className="exp-entry"><p className="muted">読み込み中…</p></main>;
  return (
    <main className="exp-entry">
      <header>{home.companyName && <p className="muted small">{home.companyName}</p>}<h1>{home.name}さんの経費</h1></header>
      <ExpenseBoard client={client} categories={home.categories} carRate={home.carRate} scan={home.scan} closing={home.closing} passes={home.passes} />
    </main>
  );
}
