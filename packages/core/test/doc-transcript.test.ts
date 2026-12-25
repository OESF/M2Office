/**
 * @file 録音から作った文書に文字起こしを付ける仕組みと、作り直すときの扱いの単体テスト。
 *
 * @see 仕様書 第9.5.5.3節 録音のまとめ、ADR-0221
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_TOOLS, InMemorySlideDeckStore, MockWorkspaceConnector, SlideDeckService, TRANSCRIPT_NOTE, ToolRegistry,
  composeWithTranscript, nameSpeakers, withoutTranscript, type ToolContext,
} from '../src/index.js';
import { RECORDING_NOTES } from '../src/agents/basic.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

const TRANSCRIPT = '録音「棚の話.m4a」の文字起こし（長さ 02:10。AI による聞き取り）\n\n[00:01] 話者 1: 棚は低いほうがいい。話者 2 さんはどう思いますか\n[00:09] 話者 2: 見本家具の寸法を見てから決めましょう';

test('文字起こしは 1 つの発言を 1 つの段落にして本文の後ろに付け、推論が書いてしまった節は外す', () => {
  const whole = composeWithTranscript('# 棚\n要点', TRANSCRIPT);
  assert.match(whole, /^# 棚\n要点\n\n## 文字起こし\n\n録音「棚の話/);
  assert.match(whole, /どう思いますか\n\n\[00:09\]/);
  assert.equal(withoutTranscript('# 棚\n要点\n\n## 文字起こし\n[00:01] 話者 1: 違う言葉'), '# 棚\n要点');
  assert.equal(withoutTranscript('文字起こしを読んで決める'), '文字起こしを読んで決める', '見出しでない言葉は外さない');
  assert.doesNotMatch(composeWithTranscript('', TRANSCRIPT), /##/, '文字起こしだけの文書には見出しを付けない');
});

test('話した人の名前は行の始めの名札だけに添え、話の中身は変えない。居ない人と形の違うものは返す', () => {
  const r = nameSpeakers(TRANSCRIPT, ['話者 2=鈴木 美咲', '話者 3=高橋', '鈴木さん']);
  assert.match(r.text, /^\[00:09\] 話者 2（鈴木 美咲）: 見本家具/m);
  assert.match(r.text, /話者 2 さんはどう思いますか/);
  assert.deepEqual(r.missed, ['話者 3=高橋', '鈴木さん']);
  assert.match(nameSpeakers(r.text, ['話者 2=田中']).text, /話者 2（田中）: /, '前に添えた名前は入れ替える');
});

/** 文字にし終えた録音を 1 つ持つ会社と、書き込まれた中身を覚えるドキュメントの接続口。 */
function setup(kind = 'txt') {
  const written = new Map<string, string>();
  const connector = new MockWorkspaceConnector();
  let n = 0;
  const file = (id: string, name: string) => ({ id, name, kind: 'document' as const, modifiedAt: new Date().toISOString(), url: null });
  (connector as unknown as { docs: unknown }).docs = {
    create: async (_p: unknown, d: { title: string; body: string }) => { const id = `DOC${++n}`; written.set(id, d.body); return file(id, d.title); },
    replace: async (_p: unknown, d: { documentId: string; title: string; body: string }) => { written.set(d.documentId, d.body); return file(d.documentId, d.title); },
  };
  const slides = connector.slides as unknown as Record<string, unknown>;
  slides['fileState'] = async () => ({ modifiedTime: new Date().toISOString(), trashed: false });
  (connector as unknown as { sourceFor: () => string }).sourceFor = () => 'google';
  const artifacts: { body: string; slideDeckId?: string | null }[] = [];
  const repo = {
    createArtifact: async (a: { body: string; slideDeckId?: string | null }) => { artifacts.push(a); },
    getTenantSettings: async () => ({ slides: { templates: [], defaultDesign: null, defaultDocTemplate: null } }),
    findUserById: async (_t: string, id: string) => ({ id, displayName: id }),
    listApprovalsForFileInput: async () => [],
    getFile: async (_t: string, id: string) => (id === 'f1' ? { id, tenantId: 't', ownerUserId: 'u', name: '棚の話', kind, mime: 'text/plain', size: 1 } : null),
  };
  const files = { get: async () => new TextEncoder().encode(kind === 'csv' ? 'a,b\n1,2' : TRANSCRIPT) };
  const decks = new SlideDeckService({ store: new InMemorySlideDeckStore(), repo: repo as never, connector });
  const ctx = (userId = 'u', more: Partial<ToolContext> = {}): ToolContext => ({ tenantId: 't', userId, runId: 'r', compartment: null, repo: repo as never, connector, files: files as never, slideDecks: decks, ...more });
  const call = (name: string, args: Record<string, unknown>, c = ctx()) => registry.get(name)!.invoke(args, c) as Promise<Record<string, any>>;
  return { written, artifacts, decks, ctx, call };
}

test('録音から作ると、文書の最後に文字起こしがそのまま付き、本文と分けて覚える。画面に出す成果物には載せない', async () => {
  const s = setup();
  const made = await s.call('docs.draft', { title: '棚', body: '# 棚\n低くする\n\n## 文字起こし\n書き写し', transcriptFileId: 'f1' });
  assert.equal(made['transcriptAttached'], true);
  assert.equal(s.written.get('DOC1'), composeWithTranscript('# 棚\n低くする', TRANSCRIPT));
  const d = (await s.decks.store.get('t', made['draftId']))!;
  assert.deepEqual([d.body, d.transcript], ['# 棚\n低くする', TRANSCRIPT]);
  assert.equal(s.artifacts[0]!.body, '# 棚\n低くする');
  assert.equal(s.artifacts[0]!.slideDeckId, d.id);
});

test('作り直すと文字起こしは元の言葉のまま付き、名前を教わると名札だけが変わる。外して、また付けられる', async () => {
  const s = setup();
  const { draftId } = await s.call('docs.draft', { title: '棚', body: '低くする', transcriptFileId: 'f1' });
  await s.call('docs.draft', { title: '棚', body: 'もっと低くする', draftId });
  assert.equal(s.written.get('DOC1'), composeWithTranscript('もっと低くする', TRANSCRIPT));
  await s.call('docs.draft', { title: '棚', draftId, speakerNames: ['話者 1=鈴木'] });
  assert.match(s.written.get('DOC1')!, /^もっと低くする\n[\s\S]*話者 1（鈴木）: 棚は低い/);
  await s.call('docs.draft', { title: '棚の高さ', draftId });
  assert.match(s.written.get('DOC1')!, /^もっと低くする\n/, '本文を渡し忘れても、まとめを消さない');
  const off = await s.call('docs.draft', { title: '棚', draftId, transcript: '付けない' });
  assert.equal(off['transcriptAttached'], false);
  assert.equal(s.written.get('DOC1'), 'もっと低くする');
  await s.call('docs.draft', { title: '棚', body: 'さらに直す', draftId });
  assert.equal(s.written.get('DOC1'), 'さらに直す', '外したことを、次の作り直しでも引き継ぐ');
  await s.call('docs.draft', { title: '棚', draftId, transcript: '付ける' });
  assert.match(s.written.get('DOC1')!, /話者 1（鈴木）: /);
});

test('文字起こしだけの文書は本文なしで作れ、画面に全文を出す。録音でないファイルと本文なしの頼みは断る', async () => {
  const s = setup();
  const only = await s.call('docs.draft', { title: '棚', transcriptFileId: 'f1' });
  assert.match(s.written.get('DOC1')!, /^録音「棚の話/);
  assert.match(s.artifacts[0]!.body, /話者 2: 見本家具/);
  assert.match(String((await s.call('docs.draft', { title: '棚', draftId: only['draftId'], transcript: '付けない' }))['reason']), /本文/);
  assert.match(String((await s.call('docs.draft', { title: '棚' }))['reason']), /本文/);
  assert.match(String((await s.call('docs.draft', { title: '棚', transcriptFileId: 'f9' }))['reason']), /見つかりません/);
  assert.match(String((await s.call('docs.draft', { title: '棚', transcriptFileId: 'f1' }, s.ctx('v')))['reason']), /見つかりません/, 'ほかの人の録音は読まない');
  const table = setup('csv');
  assert.match(String((await table.call('docs.draft', { title: '棚', transcriptFileId: 'f1' }))['reason']), /録音の文字起こしではない/);
});

test('docs.get は文字起こしを部分に分けて返し、文書から外した文字起こしは作った人にだけ見せる', async () => {
  const s = setup();
  const { draftId } = await s.call('docs.draft', { title: '棚', body: '低くする', transcriptFileId: 'f1' });
  const got = await s.call('docs.get', { draftId });
  assert.deepEqual([got['body'], got['transcript'], got['transcriptParts']], ['低くする', TRANSCRIPT, undefined]);
  const small = s.ctx('u', { materialChars: 60 });
  const first = await s.call('docs.get', { draftId }, small);
  assert.ok(first['transcriptParts'] > 1);
  assert.notEqual((await s.call('docs.get', { draftId, transcriptPart: 2 }, small))['transcript'], first['transcript']);
  const d = (await s.decks.store.get('t', draftId))!;
  await s.decks.store.save({ ...d, sharing: 'company' });
  assert.equal((await s.call('docs.get', { draftId }, s.ctx('v')))['transcript'], TRANSCRIPT);
  await s.decks.store.save({ ...d, sharing: 'company', transcriptShown: false });
  assert.equal((await s.call('docs.get', { draftId }, s.ctx('v')))['transcript'], undefined);
  assert.equal((await s.call('docs.get', { draftId }))['transcript'], TRANSCRIPT);
});

test('一覧は録音から作ったものだけに絞れ、数も合う', async () => {
  const s = setup();
  await s.call('docs.draft', { title: '案内', body: '本文' });
  await s.call('docs.draft', { title: '棚', body: '低くする', transcriptFileId: 'f1' });
  const me = { tenantId: 't', userId: 'u' };
  assert.deepEqual((await s.decks.list(me, 'doc')).mine.map((x) => [x.title, x.recording ?? false]).sort(), [['案内', false], ['棚', true]].sort());
  assert.deepEqual((await s.decks.list(me, 'doc', { recordings: true })).mine.map((x) => x.title), ['棚']);
  assert.deepEqual([(await s.decks.counts(me, 'doc')).mine, (await s.decks.counts(me, 'doc', true)).mine], [2, 1]);
});

test('録音のまとめは、覚えて作り直せる道具で作り、文字起こしを本文に書かせない', () => {
  const write = RECORDING_NOTES.steps[1]!;
  assert.deepEqual(write.required, ['docs.draft']);
  assert.ok(!RECORDING_NOTES.tools.includes('docs.create') && !RECORDING_NOTES.tools.includes('docs.share'));
  assert.match(write.instruction ?? '', /transcriptFileId/);
  assert.ok(TRANSCRIPT_NOTE.length > 0);
});
