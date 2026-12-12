/**
 * @file 画面の報告の書き出しの単体テスト（仕様書 第52章）。中身の約束（地図の情報を外す・「不明」を入れる）・社外に届く置き場の見分け・
 * 既定の置き場・作り直しと手直しの見分け・社外の確かめ・ダウンロード・見られない報告・秘書の道具の承認の前の確かめ。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, REPORT_MAP_SOURCE_LINE, type Competitor, type Subsidy } from '@m2office/shared';
import {
  InMemoryReportExportStore, MockWorkspaceConnector, ReportExportService, competitorListContent, externalReach, extractDocxText,
  reportExport, stripMapInfo, subsidyListContent, type ExportContent, type ExportSourceResolver, type Repository, type ToolContext,
} from '../src/index.js';

function setup(resolve?: ExportSourceResolver) {
  const audits: { action: string; targetType: string; detail: Record<string, unknown> }[] = [];
  const users = [
    { id: 'u1', email: 'u1@alpha.example', displayName: '総務', roles: ['member'], status: 'active' },
    { id: 'boss', email: 'boss@alpha.example', displayName: '責任者', roles: ['admin'], status: 'active' },
  ];
  const repo = {
    findTenantById: async () => ({ id: 't1', workspaceDomain: 'alpha.example', subdomain: 'alpha' }),
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, shortName: 'アルファ' } }),
    getGoogleConnection: async () => null,
    appendAudit: async (e: { action: string; targetType: string; detail: Record<string, unknown> }) => { audits.push(e); },
  } as unknown as Repository;
  const connector = new MockWorkspaceConnector();
  const store = new InMemoryReportExportStore();
  const doc: ExportContent = { kind: 'doc', title: '競合の分析（2026 年 12 月）', body: '## 見立て\n\n近くに新しい店ができました。', ai: true, feature: '競合の分析', path: '/competitors' };
  const table: ExportContent = { kind: 'table', title: '補助金・助成金の候補', columns: ['制度', '締め切り'], rows: [['ものづくり補助金', '不明']], notes: ['金額と日付は出典の文のまま'], ai: true, feature: '補助金・助成金の案内', path: '/subsidies' };
  const fallback: ExportSourceResolver = async (who, source) => {
    if (source.kind === 'effect-report' && !who.roles.includes('admin')) return { error: '効果のレポートを書き出せるのは管理者です', status: 403 };
    if (source.kind === 'competitor-report') return doc;
    if (source.kind === 'subsidy-list') return table;
    return { error: '報告が見つかりません', status: 404 };
  };
  const service = new ReportExportService({ repo, connector, store, resolve: resolve ?? fallback, appOrigin: async () => 'https://alpha.example.test' });
  return { service, store, connector, audits, repo };
}

const u1 = { tenantId: 't1', userId: 'u1', roles: ['member'] };
const p1 = { tenantId: 't1', userId: 'u1' };

test('競合の分析のレポートから、地図の評価・口コミ・出典の行を外す（Q-429）', () => {
  const text = [
    '## 近くの同業',
    '',
    '| 店 | Google の評価 | 口コミの件数 | 特徴 |',
    '|---|---|---|---|',
    '| [カフェ・テスト](https://cafe.example) | 4.2 | 120 件 | 朝 7 時から開いている |',
    '',
    '- 星の数は ★4.5 と高い',
    '- 平日のランチを始めた',
    '',
    REPORT_MAP_SOURCE_LINE,
  ].join('\n');
  const out = stripMapInfo(text);
  assert.ok(!out.includes('4.2'), '評価の列が残っている');
  assert.ok(!out.includes('120 件'), '件数の列が残っている');
  assert.ok(!out.includes('★4.5'), '評価の数字の行が残っている');
  assert.ok(!out.includes(REPORT_MAP_SOURCE_LINE), '地図の出典の行が残っている');
  assert.ok(out.includes('| 店 | 特徴 |'), '残す列の見出しが崩れた');
  assert.ok(out.includes('| カフェ・テスト | 朝 7 時から開いている |'), '表の中のリンクを外していない');
  assert.ok(out.includes('平日のランチを始めた'));
});

test('競合の一覧は、地図で見つけた会社の名前と Web サイトを書き出さず、地図へのリンクにする（Q-429）', () => {
  const base = { reason: '同じ駅の前', status: 'watching', lastReadAt: null, pagesRead: 0, pagesFailed: 0, readNote: '', factCount: 2, attributions: [], rating: 4.1, ratingCount: 30, createdBy: 'u1', createdAt: '2026-12-01T00:00:00Z' };
  const list = [
    { ...base, id: 'c1', origin: 'map', name: 'カフェ・地図', url: 'https://map-cafe.example', distanceM: 320.4, placeId: 'ChIJtest' },
    { ...base, id: 'c2', origin: 'manual', name: 'ベーカリー・テスト', url: '', distanceM: null, placeId: null },
  ] as unknown as Competitor[];
  const t = competitorListContent(list, '2026-12-12T00:00:00Z');
  assert.deepEqual(t.rows[0]!.slice(0, 3), ['地図で見つけた会社', 'https://www.google.com/maps/place/?q=place_id:ChIJtest', '320 m']);
  assert.ok(!JSON.stringify(t).includes('カフェ・地図'), '地図の名前が残っている');
  assert.ok(!JSON.stringify(t).includes('4.1'), '評価が残っている');
  // 取れなかった値は空欄にせず「不明」
  assert.deepEqual(t.rows[1]!.slice(0, 3), ['ベーカリー・テスト', '不明', '不明']);
});

test('補助金の候補の一覧は、見送ったものを入れず、無い日付を「不明」にする', () => {
  const s = (id: string, status: Subsidy['status'], deadline: string | null) => ({
    id, name: `制度${id}`, provider: '', kind: 'subsidy', fit: 'likely', reason: '', conditions: '', amount: '', rate: '', startOn: null, deadline,
    sourceTitle: '', sourceUrl: '', origin: 'web', status, statusBy: null, foundAt: '', updatedAt: '',
  }) as Subsidy;
  const t = subsidyListContent([s('a', 'new', null), s('b', 'skipped', '2027-01-31')], '2026-12-12T00:00:00Z');
  assert.equal(t.rows.length, 1);
  assert.equal(t.rows[0]![1], '不明');
  assert.equal(t.rows[0]![7], '不明');
});

test('社外に届くかの見分け（第52.5節）', () => {
  assert.equal(externalReach([], 'alpha.example', 'u1@alpha.example', 'M2Office'), null);
  assert.equal(externalReach([{ type: 'user', email: 'u1@alpha.example', domain: null, role: 'owner' }, { type: 'user', email: 'u2@alpha.example', domain: null, role: 'writer' }], 'alpha.example', 'u1@alpha.example', 'F'), null);
  assert.equal(externalReach([{ type: 'domain', email: null, domain: 'alpha.example', role: 'reader' }], 'alpha.example', null, 'F'), null);
  assert.deepEqual(externalReach([{ type: 'user', email: 'tax@office.example', domain: null, role: 'reader' }], 'alpha.example', 'u1@alpha.example', 'F'),
    { folderName: 'F', people: 1, domains: [], anyone: false, unknown: false });
  assert.equal(externalReach([{ type: 'anyone', email: null, domain: null, role: 'reader' }], 'alpha.example', null, 'F')!.anyone, true);
  assert.deepEqual(externalReach([{ type: 'domain', email: null, domain: 'other.example', role: 'reader' }], 'alpha.example', null, 'F')!.domains, ['other.example']);
  // 共有を読めなければ社外とみなす
  assert.equal(externalReach(null, 'alpha.example', null, 'F')!.unknown, true);
  // 会社のドメインが分からなければ、本人以外の人はみな社外
  assert.equal(externalReach([{ type: 'user', email: 'u2@alpha.example', domain: null, role: 'reader' }], null, 'u1@alpha.example', 'F')!.people, 1);
});

test('既定の置き場（マイドライブ／M2Office／報告の種類）に Google ドキュメントで書き出し、同じ報告は同じファイルを入れ替える', async () => {
  const { service, store, connector, audits } = setup();
  const req = { source: { kind: 'competitor-report' as const, id: 'r1' }, format: 'gdoc' as const, destination: { kind: 'default' as const } };
  const first = await service.export(u1, req);
  assert.equal(first.kind, 'done');
  if (first.kind !== 'done') return;
  assert.equal(first.result.folderName, '競合の分析');
  assert.equal(first.result.replaced, false);
  const folders = (await connector.drive.search(p1, { query: '', limit: 50 })).filter((f) => f.kind === 'folder').map((f) => f.name).sort();
  assert.deepEqual(folders, ['M2Office', '競合の分析']);
  const file = await connector.drive.read(p1, store.records[0]!.fileId);
  assert.ok(file?.text.includes('アルファ'), '頭書きに会社名が無い');
  assert.ok(file?.text.includes('AI が作成した部分を含みます'), 'AI の断りが無い');
  assert.ok(file?.text.includes('https://alpha.example.test/competitors'), 'M2Office へのリンクが無い');
  assert.equal(audits[0]!.targetType, 'competitor-report');
  assert.equal(audits[0]!.detail['external'], false);

  const second = await service.export(u1, req);
  assert.equal(second.kind === 'done' && second.result.replaced, true);
  assert.equal(store.records.length, 1, '入れ替えたのに記録が増えた');
  // フォルダは作り直さない
  assert.equal((await connector.drive.search(p1, { query: '', limit: 50 })).filter((f) => f.kind === 'folder').length, 2);
});

test('人が手を入れた後は上書きせず、新しいファイルにする（第52.6節）', async () => {
  const { service, store } = setup();
  const req = { source: { kind: 'competitor-report' as const, id: 'r1' }, format: 'gdoc' as const, destination: { kind: 'default' as const } };
  await service.export(u1, req);
  // M2Office が書いた後に、ファイルが直された（書いた日時を 1 時間前にずらして見立てる）
  store.records[0]!.writtenAt = new Date(Date.now() - 3_600_000).toISOString();
  const again = await service.export(u1, req);
  assert.equal(again.kind, 'done');
  if (again.kind !== 'done') return;
  assert.equal(again.result.replaced, false);
  assert.match(again.result.note ?? '', /手で直した跡/);
  assert.match(again.result.name, /作り直し/);
  assert.equal(store.records.length, 2);
});

test('社外の人と共有しているフォルダは、本人がもう一度押すまで置かない（第52.5節、Q-426）', async () => {
  const { service, connector, store, audits } = setup();
  const folder = await connector.drive.createFolder(p1, { name: '税理士と共有', parentId: null });
  connector.setDrivePermissions(folder.id, [{ type: 'user', email: 'tax@office.example', domain: null, role: 'reader' }]);
  const req = { source: { kind: 'subsidy-list' as const, id: 'current' }, format: 'gsheet' as const, destination: { kind: 'folder' as const, folderId: folder.id } };
  const held = await service.export(u1, req);
  assert.equal(held.kind, 'external');
  if (held.kind === 'external') assert.deepEqual(held.external, { folderName: '税理士と共有', people: 1, domains: [], anyone: false, unknown: false });
  assert.equal(store.records.length, 0, '確かめの前に置いた');
  const done = await service.export(u1, { ...req, confirmExternal: true });
  assert.equal(done.kind, 'done');
  if (done.kind === 'done') {
    assert.equal(done.result.external, true);
    assert.equal(done.result.folderName, '税理士と共有');
  }
  assert.equal(audits.at(-1)!.detail['external'], true);
  // 1 枚目のシートは表だけ（1 行目が列名）。題名・頭書き・注・リンクは 2 枚目のシート「この表について」（第52.3.1節）
  const id = store.records[0]!.fileId;
  const sheet = await connector.sheets.read(p1, { spreadsheetId: id, maxRows: 20 });
  assert.deepEqual(sheet!.values, [['制度', '締め切り'], ['ものづくり補助金', '不明']]);
  const about = connector.sheetAbout(id)!;
  assert.equal(about[0], '補助金・助成金の候補');
  assert.match(about[1]!, /アルファ　.* 作成（M2Office の補助金・助成金の案内）/);
  assert.ok(about.includes('AI が作成した部分を含みます。内容を確かめてお使いください。'));
  assert.ok(about.includes('金額と日付は出典の文のまま'));
  assert.ok(about.includes('M2Office で開く: https://alpha.example.test/subsidies'));
});

test('選んだフォルダが見つからなければ、既定の置き場に置いて伝える', async () => {
  const { service } = setup();
  const r = await service.export(u1, { source: { kind: 'competitor-report', id: 'r1' }, format: 'gdoc', destination: { kind: 'folder', folderId: 'gone' } });
  assert.equal(r.kind, 'done');
  if (r.kind === 'done') {
    assert.equal(r.result.folderName, '競合の分析');
    assert.match(r.result.note ?? '', /既定の置き場/);
  }
});

test('ダウンロード: Word は Google の変換（見本では作る）で、途中のファイルは残さない。見本では PDF にできない', async () => {
  const { service, connector } = setup();
  const before = (await connector.drive.search(p1, { query: '', limit: 100 })).length;
  const r = await service.export(u1, { source: { kind: 'competitor-report', id: 'r1' }, format: 'docx', destination: { kind: 'download' } });
  assert.equal(r.kind, 'download');
  if (r.kind === 'download') {
    assert.equal(r.filename, '競合の分析（2026 年 12 月）.docx');
    assert.match(await extractDocxText(r.bytes), /近くに新しい店ができました/);
  }
  assert.equal((await connector.drive.search(p1, { query: '', limit: 100 })).length, before, '変換用のファイルが残った');
  const pdf = await service.export(u1, { source: { kind: 'competitor-report', id: 'r1' }, format: 'pdf', destination: { kind: 'download' } });
  assert.equal(pdf.kind, 'error');
  if (pdf.kind === 'error') assert.match(pdf.error, /見本の接続口では PDF/);
  // Google ドキュメントはダウンロードできない
  const bad = await service.export(u1, { source: { kind: 'competitor-report', id: 'r1' }, format: 'gdoc', destination: { kind: 'download' } });
  assert.equal(bad.kind === 'error' && bad.status, 400);
});

test('見られない報告・選べない形は書き出さない', async () => {
  const { service, store } = setup();
  const r = await service.export(u1, { source: { kind: 'effect-report', id: 'e1' }, format: 'gdoc', destination: { kind: 'default' } });
  assert.equal(r.kind === 'error' && r.status, 403);
  const x = await service.export(u1, { source: { kind: 'competitor-report', id: 'r1' }, format: 'xlsx', destination: { kind: 'default' } });
  assert.equal(x.kind === 'error' && x.status, 400);
  const k = await service.export(u1, { source: { kind: 'nope' as never, id: 'r1' }, format: 'gdoc', destination: { kind: 'default' } });
  assert.equal(k.kind === 'error' && k.status, 400);
  assert.equal(store.records.length, 0);
});

test('前回の選び方を覚え、選べる形の先頭にする', async () => {
  const { service } = setup();
  const before = await service.options(u1, 'competitor-report', 'r1');
  assert.ok(!('error' in before));
  if ('error' in before) return;
  assert.deepEqual(before.formats, ['gdoc', 'pdf', 'docx']);
  assert.equal(before.last.format, 'gdoc');
  // 手元に保存するときの保存の画面に入れる名前（第52.4.1節）
  assert.equal(before.fileTitle, '競合の分析（2026 年 12 月）');
  await service.export(u1, { source: { kind: 'competitor-report', id: 'r1' }, format: 'docx', destination: { kind: 'download' } });
  const after = await service.options(u1, 'competitor-report', 'r1');
  assert.ok(!('error' in after) && after.last.format === 'docx' && after.last.destination === 'download');
});

test('秘書の道具: 社内の置き場は承認の段を自動で通し、社外に届く置き場は承認に回す', async () => {
  const { service, connector } = setup();
  const ctx = {
    tenantId: 't1', userId: 'u1', repo: (setup().repo),
    reportExport: { service, catalog: async () => [] },
  } as unknown as ToolContext;
  const internal = await reportExport.prepare!({ kind: 'competitor-report', id: 'r1', format: 'Word' }, ctx);
  assert.equal(internal.kind, 'ready');
  if (internal.kind === 'ready') {
    assert.equal(internal.audience, 'internal');
    assert.equal(internal.args['format'], 'docx');
  }
  const folder = await connector.drive.createFolder(p1, { name: '外の人と', parentId: null });
  connector.setDrivePermissions(folder.id, [{ type: 'anyone', email: null, domain: null, role: 'reader' }]);
  const outside = await reportExport.prepare!({ kind: 'competitor-report', id: 'r1', folder: '外の人と' }, ctx);
  assert.equal(outside.kind, 'ready');
  if (outside.kind === 'ready') {
    assert.equal(outside.audience, 'external');
    assert.match(outside.notes?.[0] ?? '', /リンクを知っている全員/);
    // 承認のあとは、確かめたフォルダに置く
    const done = await reportExport.invoke(outside.args, ctx) as { exported: boolean; folderName: string; external: boolean };
    assert.equal(done.exported, true);
    assert.equal(done.folderName, '外の人と');
    assert.equal(done.external, true);
  }
  const missing = await reportExport.prepare!({ kind: 'competitor-report', id: 'r1', folder: '無いフォルダ' }, ctx);
  assert.equal(missing.kind, 'problem');
  const wrong = await reportExport.prepare!({ kind: 'competitor-report', id: 'r1', format: 'Excel' }, ctx);
  assert.equal(wrong.kind, 'problem');
});
