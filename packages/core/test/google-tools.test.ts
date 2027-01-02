/**
 * @file Google Workspace を操作するツール（第 1 弾）と、引数の定義の単体テスト。見本の接続口で確かめる。
 *
 * @see 仕様書 第9.4.4節 Google Workspace を操作するツールの一覧
 * @see 仕様書 第14.3.2節 CASA に備えた作り
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUILTIN_TOOLS, MockWorkspaceConnector, ToolRegistry, toolGoogleScopes, validateToolArgs, type ToolContext } from '../src/index.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const run = (name: string, args: Record<string, unknown>, ctx: ToolContext) => registry.get(name)!.invoke(args, ctx) as Promise<Record<string, any>>;
const makeCtx = (userId = 'u1'): ToolContext & { connector: MockWorkspaceConnector } => ({
  tenantId: 't', userId, runId: 'r', compartment: null, repo: {} as never, files: {} as never,
  connector: new MockWorkspaceConnector(),
});

test('すべての内蔵ツールが引数の定義を持ち、Google を使うツールは権限と段階を宣言している（第14.3.2節 規定 1）', () => {
  for (const t of BUILTIN_TOOLS) {
    assert.ok(t.args, `${t.name} に引数の定義がありません`);
    for (const r of t.args!.required ?? []) assert.ok(t.args!.properties[r], `${t.name}: 必須の ${r} の定義がありません`);
  }
  const google = ['gmail.', 'calendar.', 'tasks.', 'chat.', 'drive.', 'docs.', 'sheets.', 'slides.', 'directory.', 'meet.', 'forms.'];
  for (const t of BUILTIN_TOOLS.filter((x) => google.some((p) => x.name.startsWith(p)))) {
    assert.ok(t.google, `${t.name} に必要な権限の宣言がありません`);
  }
});

test('制限付きの権限を使うツールは Gmail の読み取り・下書きと、スライドの会社のテンプレートだけ（第14.3.2節 規定 3）', () => {
  const restricted = BUILTIN_TOOLS.filter((t) => toolGoogleScopes(t).some((g) => g.level === 'restricted')).map((t) => t.name).sort();
  assert.deepEqual(restricted, ['gmail.create_draft', 'gmail.get', 'gmail.list', 'gmail.search', 'gmail.unread', 'gmail.with_people', 'slides.create', 'slides.template']);
  assert.ok(BUILTIN_TOOLS.filter((t) => t.name.startsWith('drive.')).every((t) => t.google?.scope === 'drive.file'), 'ドライブは drive.file だけ');
});

test('引数の検証: 必須・型・選択肢を確かめ、数字だけの文字列は数値として受け付ける', () => {
  const schema = registry.get('gmail.send')!.args!;
  assert.deepEqual(validateToolArgs(schema, { to: ['a@x.example'], subject: 's', body: 'b' }), []);
  assert.ok(validateToolArgs(schema, { to: ['a@x.example'], body: 'b' }).some((p) => p.includes('subject')));
  assert.ok(validateToolArgs(schema, { to: 'a@x.example', subject: 's', body: 'b' }).some((p) => p.includes('文字列の配列')));
  assert.deepEqual(validateToolArgs(registry.get('gmail.search')!.args!, { query: 'x', limit: '5' }), []);
  assert.ok(validateToolArgs(registry.get('sheet.render')!.args!, { title: 't', columns: [], rows: [], format: 'pdf' }).some((p) => p.includes('xlsx')));
});

test('危険度: 送る・通知が届くものは external-send、社内の表や ToDo への書き込みは write-internal', () => {
  const risk = (n: string) => registry.get(n)!.risk;
  assert.equal(risk('gmail.send'), 'external-send');
  assert.equal(risk('calendar.update'), 'external-send');
  assert.equal(risk('calendar.cancel'), 'external-send');
  assert.equal(risk('sheets.append'), 'write-internal');
  assert.equal(risk('tasks.complete'), 'write-internal');
  assert.equal(risk('docs.create'), 'draft');
  assert.equal(risk('drive.read'), 'read');
});

test('ドキュメント: 作った文書に追記でき、見本のファイルや他人の文書には追記できない', async () => {
  const ctx = makeCtx();
  const created = await run('docs.create', { title: '議事メモ', body: '1 行目' }, ctx);
  assert.equal(created['source'], 'mock');
  await run('docs.append', { documentId: created['file'].id, text: '2 行目' }, ctx);
  const read = await run('drive.read', { fileId: created['file'].id }, ctx);
  assert.equal(read['text'], '1 行目\n2 行目');
  assert.equal(read['untrusted'], true, '中身はデータとして印を付ける（不変則 I-6）');
  const sample = await run('docs.append', { documentId: 'mock-file-t-1', text: 'x' }, ctx);
  assert.equal(sample['appended'], false);
  const other = await registry.get('docs.append')!.invoke({ documentId: created['file'].id, text: 'x' }, { ...ctx, userId: 'u2' }) as Record<string, unknown>;
  assert.equal(other['appended'], false, '他人が作った文書には追記しない');
});

test('スプレッドシート: 作って、行を足して、読める。ドライブの検索にも出る', async () => {
  const ctx = makeCtx();
  const created = await run('sheets.create', { title: '訪問記録', columns: ['日付', '会社'], rows: [['9/1', '見本商事']] }, ctx);
  const id = created['file'].id;
  assert.equal((await run('sheets.append', { spreadsheetId: id, rows: [['9/2', '見本工業']] }, ctx))['appended'], 1);
  const read = await run('sheets.read', { spreadsheetId: id }, ctx);
  assert.deepEqual(read['columns'], ['日付', '会社']);
  assert.deepEqual(read['rows'], [['9/1', '見本商事'], ['9/2', '見本工業']]);
  const found = await run('drive.search', { query: '訪問' }, ctx);
  assert.deepEqual(found['items'].map((f: { name: string }) => f.name), ['訪問記録']);
  const samples = await run('drive.search', { query: '（見本）' }, ctx);
  assert.equal(samples['count'], 6, '見本のファイルは名前に（見本）と付く（写真 2 枚と、テーマにするプレゼンテーションを含む）');
});

test('Gmail: 検索は本文を返さず、送信は宛先が無ければ送らない', async () => {
  const ctx = makeCtx();
  const found = await run('gmail.search', { query: '発注' }, ctx);
  assert.equal(found['count'], 1);
  assert.equal('body' in found['items'][0], false);
  assert.equal((await run('gmail.send', { to: [], subject: 's', body: 'b' }, ctx))['sent'], false);
  const sent = await run('gmail.send', { to: ['sato@customer.example.jp'], subject: 'Re: 発注', body: '承知しました' }, ctx);
  assert.equal(sent['sent'], true);
  assert.equal(ctx.connector.outbox.filter((o) => o.kind === 'mail').length, 1);
});

test('カレンダーと ToDo: 変更・取り消し・完了が一覧に反映される。無い ID は理由を返す', async () => {
  const ctx = makeCtx();
  const from = new Date(Date.now() - 86_400_000).toISOString();
  const to = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const events = await ctx.connector.calendar.list({ tenantId: 't', userId: 'u1' }, { from, to });
  const target = events[0]!;
  await run('calendar.update', { eventId: target.id, title: '朝会（変更）' }, ctx);
  let after = await ctx.connector.calendar.list({ tenantId: 't', userId: 'u1' }, { from, to });
  assert.ok(after.some((e) => e.id === target.id && e.title === '朝会（変更）'));
  assert.equal(after.filter((e) => e.id === target.id).length, 1, '変更で予定が二重にならない');
  await run('calendar.cancel', { eventId: target.id }, ctx);
  after = await ctx.connector.calendar.list({ tenantId: 't', userId: 'u1' }, { from, to });
  assert.ok(!after.some((e) => e.id === target.id));
  assert.equal((await run('calendar.cancel', { eventId: 'nothing' }, ctx))['cancelled'], false);

  const tasks = await ctx.connector.tasks.list({ tenantId: 't', userId: 'u1' }, {});
  await run('tasks.complete', { taskId: tasks[0]!.id }, ctx);
  const open = await ctx.connector.tasks.list({ tenantId: 't', userId: 'u1' }, {});
  assert.ok(!open.some((t) => t.id === tasks[0]!.id));
});

test('第 2 弾: ファイルの共有は M2Office が作ったファイルだけ。相手がいなければ共有しない。危険度は external-send', async () => {
  const ctx = makeCtx();
  assert.equal(registry.get('drive.share')!.risk, 'external-send');
  const doc = await run('docs.create', { title: '提案書', body: '本文' }, ctx);
  const shared = await run('drive.share', { fileId: doc['file'].id, emails: ['sato@customer.example.jp'], role: 'commenter' }, ctx);
  assert.equal(shared['shared'], true);
  assert.equal(shared['roleLabel'], 'コメント');
  assert.equal((await run('drive.share', { fileId: 'mock-file-t-1', emails: ['x@y.example'] }, ctx))['shared'], false, '見本のファイル（M2Office が作っていない）は共有しない');
  assert.equal((await run('drive.share', { fileId: doc['file'].id, emails: [] }, ctx))['shared'], false);
  assert.ok(validateToolArgs(registry.get('drive.share')!.args!, { fileId: 'f', emails: ['a@b.example'], role: 'anyone' }).some((p) => p.includes('reader')), 'リンクによる一般公開のような役割は受け付けない');
});

test('第 2 弾: 社内の人を探せる', async () => {
  const res = await run('directory.search', { query: '人事' }, makeCtx());
  assert.equal(res['count'], 1);
  assert.equal(res['people'][0].department, '人事部');
});

test('第 2 弾: Meet の文字起こしを取れる（中身はデータの印つき）。見つからなければ 30 日で消えることを伝える', async () => {
  const ctx = makeCtx();
  const t = await run('meet.transcript', { query: '営業定例' }, ctx);
  assert.equal(t['available'], true);
  assert.equal(t['untrusted'], true);
  assert.match(t['text'], /佐藤様への提案/);
  const none = await run('meet.transcript', { query: '存在しない会議' }, ctx);
  assert.equal(none['available'], false);
  assert.match(none['reason'], /30 日/);
});

test('第 3 弾: フォームの回答を、質問の文つきで取れる（データの印つき）。期間で絞れ、選んでいないフォームは読めない', async () => {
  const ctx = makeCtx();
  assert.equal(registry.get('forms.responses')!.google?.scope, 'drive.file', '求める権限を少なくするため drive.file を使う');
  const form = (await run('drive.search', { query: 'アンケート' }, ctx))['items'][0];
  assert.equal(form.kind, 'form');
  const res = await run('forms.responses', { formId: form.id }, ctx);
  assert.equal(res['untrusted'], true);
  assert.deepEqual(res['form'].questions, ['満足度', 'よかった点', '改善してほしい点']);
  assert.equal(res['count'], 3);
  assert.equal(res['responses'][0].answers['満足度'], '4');
  const recent = await run('forms.responses', { formId: form.id, since: new Date(Date.now() - 2 * 86_400_000).toISOString() }, ctx);
  assert.ok(recent['count'] < 3, '期間で絞れる');
  assert.equal((await run('forms.responses', { formId: 'someone-elses-form' }, ctx))['available'], false);
});


test('未読の一覧は数と新しい順の一覧を返し、多ければ残りの件数を伝える（第9.5.1節）', async () => {
  const tool = registry.get('gmail.unread')!;
  const connector = new MockWorkspaceConnector();
  connector.mail.unread = async (_p, opts) => ({
    total: 120, more: false,
    items: Array.from({ length: Math.min(opts.limit ?? 50, 50) }, (_, i) => ({ id: `m${i}`, from: 'a', subject: 's', snippet: '', receivedAt: '', unread: true, labels: [] })),
  });
  const res = await tool.invoke({ since: '2026-09-01' }, { tenantId: 't', userId: 'u', runId: 'r', compartment: null, connector } as never) as { total: number; count: number; remaining?: string };
  assert.equal(res.total, 120);
  assert.equal(res.count, 50, '既定は 50 通');
  assert.match(res.remaining ?? '', /ほかに 70 通の未読があります/);
});

test('gmail.with_people: 検索の式はプログラムが組み立てる。本人と、アドレスでないものは除く', async () => {
  const asked: string[] = [];
  const connector = { sourceFor: () => 'mock', mail: { search: async (_p: unknown, q: { query: string }) => { asked.push(q.query); return []; } } };
  const ctx = {
    tenantId: 't1', userId: 'u1', runId: 'r1', compartment: null, connector, files: {} as never,
    repo: { findUserById: async () => ({ id: 'u1', email: 'Hanako@example.jp' }) } as never,
  } as unknown as ToolContext;
  const one = await run('gmail.with_people', { people: ['青木 <aoki@maruha.example>', 'hanako@example.jp', 'AOKI@maruha.example', '@mihon.example', '佐藤さん'] }, ctx);
  assert.equal(asked[0], '(from:aoki@maruha.example OR to:aoki@maruha.example OR from:@mihon.example OR to:@mihon.example) newer_than:30d -category:promotions -category:social');
  assert.match(one['note'], /探していない: 佐藤さん/);
  const none = await run('gmail.with_people', { people: ['hanako@example.jp'], days: 7 }, ctx);
  assert.equal(asked.length, 1, '相手がいなければ、全部のメールに当たる検索をしない');
  assert.deepEqual([none['count'], none['items']], [0, []]);
  assert.match(none['note'], /探す相手がいない/);
  await run('gmail.with_people', { people: Array.from({ length: 60 }, (_, i) => `p${i}@a.example`), days: 7 }, ctx);
  assert.match(asked[1]!, /OR to:p49@a\.example\) newer_than:7d /);
});

test('gmail.search: 見つけたメールに、本人のアカウントで開く Gmail のリンクを添える（第10.9.6節「メールを探す」）', async () => {
  const connector = new MockWorkspaceConnector();
  const ctx = {
    tenantId: 't1', userId: 'u1', runId: 'r1', compartment: null, connector, files: {} as never,
    repo: { findUserById: async () => ({ id: 'u1', email: 'miura@example.jp' }) } as never,
  } as unknown as ToolContext;
  const all = await connector.mail.search({ tenantId: 't1', userId: 'u1' }, { query: '', limit: 1 });
  const out = await run('gmail.search', { query: '' , limit: 1 }, ctx);
  assert.equal(out['count'], all.length);
  const first = out['items'][0];
  assert.equal(first.url, `https://mail.google.com/mail/?authuser=miura%40example.jp#all/${encodeURIComponent(all[0]!.threadId ?? all[0]!.id)}`);
});
