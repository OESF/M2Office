/**
 * @file ヘルプの目次の木の単体テスト（仕様書 第6.10.7節）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTree } from '../src/help-tree.js';
import type { HelpArticleMeta } from '../src/api.js';

const meta = (id: string, title: string, category: string, o: Partial<HelpArticleMeta> = {}) => ({ id, title, category, audience: 'all', related: [], source: 'official', ...o }) as HelpArticleMeta;

test('1 つの業務の使い方の記事は、「はじめに」ではなく「業務」のその分野の先頭に入る', () => {
  const tree = buildTree([
    meta('start-screen', '画面の見方', 'start', { order: 1 }),
    meta('agent-morning-brief', '朝のブリーフ', 'agents', { group: 'ブリーフ' }),
    meta('agent-mail-reply-send', 'メールの返事を送る', 'agents', { group: 'メール' }),
    meta('start-briefs', '朝のブリーフ・週次ブリーフの使い方', 'start', { group: 'ブリーフ' }),
    meta('mail', 'メール', 'start', { group: 'メール' }),
  ], [], 'workspace');
  assert.deepEqual(tree.find((n) => n.key === 'start')!.items.map((i) => i.id), ['start-screen']);
  assert.deepEqual(tree.find((n) => n.key === 'business')!.nodes!.map((n) => [n.label, n.items.map((i) => i.id)]), [
    ['メール', ['mail', 'agent-mail-reply-send']],
    ['ブリーフ', ['start-briefs', 'agent-morning-brief']],
  ]);
});
