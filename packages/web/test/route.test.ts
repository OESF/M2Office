/**
 * @file 画面の URL の単体テスト。URL と画面の対応、読めない URL の扱い、お知らせのリンクを確かめる。
 *
 * @see 仕様書 第6.1.6節 画面の URL
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notificationPath } from '@m2office/shared';
import { adminPath, parseAdminRoute, parseRoute, routePath, type Route } from '../src/route.js';

test('ワークスペースの画面と URL は行き来できる', () => {
  const routes: [string, Route][] = [
    ['/', { kind: 'home' }],
    ['/agents/minutes', { kind: 'agent', agentId: 'minutes' }],
    ['/runs/3c982953-a432-4011-bc8b-469c0f991e15', { kind: 'run', runId: '3c982953-a432-4011-bc8b-469c0f991e15' }],
    ['/approvals', { kind: 'approvals' }],
    ['/history', { kind: 'history' }],
    ['/notifications', { kind: 'notifications' }],
    ['/schedules', { kind: 'schedules' }],
    ['/inventory', { kind: 'inventory', itemId: null }],
    ['/media', { kind: 'media', workId: null }],
    ['/media/mdw-3c982953-a432-4011-bc8b-469c0f991e15', { kind: 'media', workId: 'mdw-3c982953-a432-4011-bc8b-469c0f991e15' }],
    ['/inventory/3c982953-a432-4011-bc8b-469c0f991e15', { kind: 'inventory', itemId: '3c982953-a432-4011-bc8b-469c0f991e15' }],
    ['/accounting', { kind: 'accounting', tab: null }],
    ['/accounting/close', { kind: 'accounting', tab: 'close' }],
    ['/accounting/closing', { kind: 'accounting', tab: 'closing' }],
    ['/accounting/return', { kind: 'accounting', tab: 'return' }],
    ['/accounting/slip', { kind: 'accounting', tab: 'slip' }],
    ['/accounting/advice', { kind: 'accounting', tab: 'advice' }],
    ['/sole-accounting', { kind: 'soleAccounting', tab: null }],
    ['/sole-accounting/shares', { kind: 'soleAccounting', tab: 'shares' }],
    ['/sole-accounting/close', { kind: 'soleAccounting', tab: 'close' }],
    ['/sole-accounting/closing', { kind: 'soleAccounting', tab: 'closing' }],
    ['/sole-accounting/statement', { kind: 'soleAccounting', tab: 'statement' }],
    ['/sole-accounting/return', { kind: 'soleAccounting', tab: 'return' }],
    ['/expenses', { kind: 'expenses', tab: null }],
    ['/expenses/review', { kind: 'expenses', tab: 'review' }],
    ['/expenses/people', { kind: 'expenses', tab: 'people' }],
    ['/mail', { kind: 'mail', threadId: null }],
    ['/mail/19abc', { kind: 'mail', threadId: '19abc' }],
    ['/mail/category/mc-1', { kind: 'mail', threadId: null, categoryId: 'mc-1' }],
    ['/crm', { kind: 'crm', tab: null, accountId: null }],
    ['/crm/deals', { kind: 'crm', tab: 'deals', accountId: null }],
    ['/crm/followups', { kind: 'crm', tab: 'followups', accountId: null }],
    ['/crm/followups/all', { kind: 'crm', tab: 'followups-all', accountId: null }],
    ['/crm/review', { kind: 'crm', tab: 'review', accountId: null }],
    ['/crm/review/2026-11', { kind: 'crm', tab: 'review', accountId: null, month: '2026-11' }],
    ['/crm/expired', { kind: 'crm', tab: 'expired', accountId: null }],
    ['/crm/accounts/acc-1', { kind: 'crm', tab: null, accountId: 'acc-1' }],
    ['/projects', { kind: 'projects', mine: false, projectId: null }],
    ['/projects/mine', { kind: 'projects', mine: true, projectId: null }],
    ['/projects/prj-1', { kind: 'projects', mine: false, projectId: 'prj-1' }],
    ['/settings/google', { kind: 'settings', section: 'google' }],
    ['/help', { kind: 'help', articleId: null }],
    ['/help/start-approvals', { kind: 'help', articleId: 'start-approvals' }],
  ];
  for (const [path, route] of routes) {
    assert.deepEqual(parseRoute(path), route, path);
    assert.equal(routePath(route), path, path);
  }
  assert.deepEqual(parseRoute('/runs/abc/'), { kind: 'run', runId: 'abc' }, '末尾の / は無視する');
});

test('知らない URL・読めない ID は、知らない画面として扱う（最初の画面に戻す）', () => {
  for (const path of ['/unknown', '/sole-accounting/outlook', '/accounting/statement', '/runs', '/runs/a/b', '/agents/%E0%A4%A', '/agents/<script>', '/approvals/x']) {
    assert.deepEqual(parseRoute(path), { kind: 'unknown' }, path);
  }
  assert.equal(routePath({ kind: 'unknown' }), '/');
  assert.deepEqual(parseRoute('/settings/<x>'), { kind: 'settings', section: null }, '区分が読めなければ、区分なしの個人設定');
});

test('管理者ページは /admin/{区分}/{小分け}', () => {
  assert.deepEqual(parseAdminRoute('/admin'), { tab: null, page: null });
  assert.deepEqual(parseAdminRoute('/admin/knowledge/synonyms'), { tab: 'knowledge', page: 'synonyms' });
  assert.deepEqual(parseAdminRoute('/admin/help/admin-audit'), { tab: 'help', page: 'admin-audit' });
  assert.deepEqual(parseAdminRoute('/admin/a/b/c'), { tab: null, page: null }, '深すぎる URL は最初の画面');
  assert.equal(parseAdminRoute('/runs/x'), null, '管理者ページでない');
  assert.equal(adminPath('knowledge', 'synonyms'), '/admin/knowledge/synonyms');
  assert.equal(adminPath('usage', ''), '/admin/usage');
});

test('お知らせのリンクは、承認の依頼なら承認トレイ、実行に結び付くものは実行の詳細', () => {
  assert.equal(notificationPath({ kind: 'approval', runId: 'r1' }), '/approvals');
  assert.equal(notificationPath({ kind: 'run', runId: 'r1' }), '/runs/r1');
  assert.equal(notificationPath({ kind: 'failure', runId: 'r1' }), '/runs/r1');
  assert.equal(notificationPath({ kind: 'brief', runId: null }), '/');
  assert.equal(notificationPath({ kind: 'run', runId: '../../x' }), '/', '読めない ID は載せない');
  assert.equal(notificationPath({ kind: 'extension', runId: null, body: '返されました\n\n[プロジェクター](/x/skill.lending/loans/r-1) を開く' }), '/x/skill.lending/loans/r-1', '拡張機能の決まりの知らせは記録を開く');
  assert.equal(notificationPath({ kind: 'extension', runId: null, body: '[外](https://evil.example/x) を開く' }), '/', '社外の URL は道にしない');
  assert.equal(notificationPath({ kind: 'extension', runId: null, body: '確かめてください\n\n[拡張機能を開く](/admin/extensions?focus=skill.visits)' }), '/admin/extensions?focus=skill.visits', '入れる前に確かめる知らせは管理者ページを開く');
  assert.equal(notificationPath({ kind: 'extension', runId: null, body: '確かめてください\n\n[クルーを開く](/admin/crews?focus=skill.visits)' }), '/admin/crews?focus=skill.visits', 'クルーの知らせはクルーの画面を開く（第12.1.2節）');
  assert.equal(notificationPath({ kind: 'accounting', runId: null, body: '締めていません\n\n[月の締めを開く](/sole-accounting/close)' }), '/sole-accounting/close', '個人事業会計の知らせは個人事業会計の画面を開く（第61.3節）');
  assert.equal(notificationPath({ kind: 'accounting', runId: null, body: '[月の締めを開く](/accounting/close)' }), '/accounting/close');
});
