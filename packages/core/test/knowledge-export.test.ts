/**
 * @file 会社の知識の書き出し（仕様書 第11.14.2節、ADR-0237）の確かめ。
 *
 * 入れるもの（施行している版・次の版・前の版・廃止した決まり）と、入れないもの（しまったもの・削除した議事録・入っていない区画）、
 * 頭書きの形、名前を書かないこと、一覧のリンクの先がすべてあることを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { exportKnowledge, type KnowledgeExportRepo, type KnowledgeItem, type KnowledgeVersion } from '../src/index.js';

const JSZip = createRequire(import.meta.url)('jszip') as { loadAsync(b: Uint8Array): Promise<{ files: Record<string, { dir: boolean; async(t: 'string'): Promise<string> }> }> };
const NOW = new Date('2026-12-31T16:00:00Z');
const item = (id: string, over: Partial<KnowledgeItem>): KnowledgeItem => ({
  id, tenantId: 't', kind: 'rule', title: id, body: `${id} の本文`, source: '', compartment: null, updatedAt: '2026-04-01T00:00:00.000Z', category: 'rule', status: 'active', version: 1, ...over,
});
const version = (itemId: string, n: number, over: Partial<KnowledgeVersion> = {}): KnowledgeVersion => ({
  itemId, version: n, effectiveFrom: `202${n}-04-01`, title: '就業規則', body: `第 ${n} 版の本文`, source: '', compartment: null, savedBy: 'u-taro', savedAt: `202${n}-03-01T00:00:00.000Z`,
  current: false, pending: false, chars: 9, ...over,
} as KnowledgeVersion);

async function take(items: KnowledgeItem[], versions: Record<string, KnowledgeVersion[]> = {}, compartments: string[] = []) {
  const repo: KnowledgeExportRepo = {
    listKnowledge: async () => items,
    listGroups: async () => [{ id: 'g1', tenantId: 't', name: '営業部', description: '', memberIds: [] }],
    listKnowledgeVersions: async (_t, id) => (versions[id] ?? []).map((v) => ({ ...v, body: '' })),
    getKnowledgeVersion: async (_t, id, n) => (versions[id] ?? []).find((v) => v.version === n) ?? null,
  };
  const { name, counts, body } = await exportKnowledge(repo, 't', compartments, NOW);
  const chunks: Uint8Array[] = [];
  for await (const c of body) chunks.push(c);
  const zip = await JSZip.loadAsync(Buffer.concat(chunks));
  const files = new Map<string, string>();
  for (const [path, f] of Object.entries(zip.files)) if (!f.dir) files.set(path, await f.async('string'));
  return { name, counts, files };
}
/** Markdown のリンクの行き先（`from` のファイルから見た相対の道筋）。 */
const links = (text: string, from = '') => [...text.matchAll(/\]\(([^)]*)\)/g)].map((m) => `${from}${decodeURI(m[1]!).replace(/%28/g, '(').replace(/%29/g, ')')}`);

test('会社の決まりは、いまの版・次の版・前の版・廃止したものを入れ、前の版から新しい版へリンクを張る', async () => {
  const { name, counts, files } = await take([
    item('k-00000000-aaaa1111', { title: '就業規則（正社員）/ 本社', source: 'https://docs.example/rule', version: 2, effectiveFrom: '2022-04-01' }),
    item('k-00000000-bbbb2222', { title: '旧 旅費規程', status: 'retired', statusAt: '2026-10-01T00:00:00.000Z' }),
  ], { 'k-00000000-aaaa1111': [version('k-00000000-aaaa1111', 3, { pending: true, effectiveFrom: '2027-04-01' }), version('k-00000000-aaaa1111', 2, { current: true }), version('k-00000000-aaaa1111', 1)] });
  assert.equal(name, 'knowledge-2027-01-01.zip', '日本時間の日付');
  assert.deepEqual(counts, { count: 4, rules: 4, minutes: 0, learned: 0, hidden: 0 });
  const paths = [...files.keys()].filter((p) => p !== 'index.md');
  assert.ok(paths.every((p) => p.startsWith('company-rules/') && p.split('/').length === 2), '題名の「/」でフォルダを作らない');
  const of = (s: string) => files.get(paths.find((p) => files.get(p)!.includes(s))!)!;
  const now = of('k-00000000-aaaa1111 の本文');
  assert.match(now, /^---\ntype: "会社の決まり" {2}\ntitle: "就業規則（正社員）\/ 本社" {2}\nresource: "https:\/\/docs\.example\/rule" {2}\n/);
  assert.match(now, /generated: \{ by: "human:admin", at: "2026-04-01T00:00:00\.000Z" \}/);
  assert.match(now, /status: "stable"[\s\S]*- 施行日: 2022-04-01/);
  assert.match(of('第 3 版の本文'), /status: "draft"/, '次に施行する版は、まだ効いていない');
  const old = of('第 1 版の本文');
  assert.match(old, /status: "deprecated"[\s\S]*- 新しい版: /);
  assert.ok(files.get(links(old, 'company-rules/')[0]!)?.includes('k-00000000-aaaa1111 の本文'), '新しい版へのリンクが開ける');
  assert.match(of('k-00000000-bbbb2222 の本文'), /status: "deprecated"[\s\S]*- 廃止した日: 2026-10-01/);
  const listed = links(files.get('index.md')!);
  assert.deepEqual([...listed].sort(), [...paths].sort(), '一覧に全部があり、リンクの先がすべてある');
  assert.match(files.get('index.md')!, /okf_version: "0\.2"/);
  assert.ok(![...files.values()].some((t) => t.includes('u-taro')), '登録した人を書かない');
});

test('チーム記憶は、グループの名前を添えて入れる', async () => {
  const { files } = await take([
    item('promoted-a-11111111', { category: 'learned', title: '見積の出し方', groupId: 'g1' }), item('promoted-b-22222222', { category: 'learned', title: '倉庫の鍵', groupId: 'g-gone' }),
    item('promoted-c-33333333', { category: 'learned', title: '会議室' }),
  ]);
  const of = (s: string) => [...files].find(([p]) => p.includes(s))![1];
  assert.match(of('見積の出し方'), /- 使える人: 営業部/);
  assert.match(of('倉庫の鍵'), /- 使える人: 削除したグループ/);
  assert.ok(!of('会議室').includes('使える人'));
  assert.match(files.get('index.md')!, /見積の出し方\]\([^)]*\) - 営業部/);
});

test('議事録と秘書が学んだこと: 削除した・しまったものは入れない。題名が無ければ本文の頭を使い、同じ題名でも重ならない', async () => {
  const { counts, files } = await take([
    item('run-1', { category: 'minutes', title: '定例', source: '業務「議事録の作成・共有」で作成' }),
    item('run-2', { category: 'minutes', title: '消した会議', status: 'retired' }),
    item('promoted-x-12345678', { category: 'learned', kind: 'promoted', title: '', body: '会議室 B の鍵は\n受付にある' }),
    item('promoted-y-12345678', { category: 'learned', kind: 'promoted', title: '', body: '会議室 B の鍵は\n受付にある' }),
    item('promoted-z', { category: 'learned', title: 'しまったもの', status: 'archived' }),
  ]);
  assert.deepEqual(counts, { count: 3, rules: 0, minutes: 1, learned: 2, hidden: 0 });
  assert.equal(files.size, 4);
  const learned = [...files].filter(([p]) => p.startsWith('learned/'));
  assert.equal(learned.length, 2);
  assert.match(learned[0]![1], /title: "会議室 B の鍵は 受付にある"[\s\S]*process:m2office-secretary/);
  assert.ok(!learned[0]![1].includes('verified:'), '人が確かめたとは書かない');
  assert.ok(![...files.values()].some((t) => /消した会議|しまったもの/.test(t)));
});

test('入っていない権限区画のものは、前の版も含めて入れず、区画の名前を出さずに件数だけを書く', async () => {
  const items = [
    item('k-pay', { title: '賃金規程', compartment: 'hr', version: 2 }),
    item('k-open', { title: '服務の心得', version: 2 }),
  ];
  const versions = {
    // 前の版には区画が付いていなかった
    'k-pay': [version('k-pay', 1, { title: '賃金規程' })],
    // 前の版だけが区画の中
    'k-open': [version('k-open', 1, { title: '服務の心得', compartment: 'hr' })],
  };
  const out = await take(items, versions);
  assert.deepEqual([out.counts.count, out.counts.hidden], [1, 3]);
  assert.match(out.files.get('index.md')!, /入れていないもの: 3 件/);
  assert.ok(![...out.files].some(([p, t]) => /賃金|hr/.test(p + t)));
  const staff = await take(items, versions, ['hr']);
  assert.deepEqual([staff.counts.count, staff.counts.hidden], [4, 0]);
  assert.ok(!staff.files.get('index.md')!.includes('入れていないもの'));
});
