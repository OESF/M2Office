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

test('業務の 2 冊目のマニュアルは、同じ業務の下に、その本の題の枝として 1 冊目の後ろに並ぶ', () => {
  const chapter = (manual: string, n: number) => meta(`manual-${manual}-0${n}`, `第 ${n} 章`, 'manual', { source: 'manual', business: 'hr-payroll', manual, order: n });
  const tree = buildTree([
    chapter('hr-basis', 1), chapter('hr-basis', 0), chapter('hr-payroll', 1), meta('start-hr', '人事・給与', 'start', { business: 'hr-payroll' }),
  ], [{ id: 'hr-basis', title: '計算の根拠', under: 'hr-payroll', pdf: true }, { id: 'hr-payroll', title: '人事・給与' }], 'workspace');
  const [hr, ...rest] = tree.find((n) => n.key === 'business')!.nodes!;
  assert.deepEqual([hr!.label, rest.length], ['人事・給与', 0]);
  assert.deepEqual(hr!.nodes!.map((n) => [n.label, n.items.map((i) => i.id)]), [
    ['マニュアル', ['manual-hr-payroll-01']], ['計算の根拠', ['manual-hr-basis-00', 'manual-hr-basis-01']],
  ]);
});
