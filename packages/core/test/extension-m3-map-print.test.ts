/**
 * @file 宣言で作る拡張機能の M3-3（地図と、決まった体裁の帳票）の単体テスト。
 *
 * 場所の項目の値の確かめ、住所の変換の道具（ABR ジオコーダ）への問い合わせと答えの読み方、住所から位置を引いて入れること
 * （住所を変えたら引き直す・手で置いた位置は残す）、地図に並べる記録、地図と帳票の宣言の確かめと既定、
 * 帳票（記録の票・一覧・ラベル）の PDF・上限・書体に無い字・監査ログ、秘書の帳票の道具を確かめる。
 *
 * @see 仕様書 第50.19.9節
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { User } from '@m2office/shared';
import { DEFAULT_TENANT_SETTINGS } from '@m2office/shared';
import {
  AbrGeocoder, ExtTableService, MemoryExtRecordStore, MemoryFileStore, PRINT_MAX_RECORDS, checkLocationValue, displayValue, exportRows,
  geocoderFromUrl, precisionOfLevel, printFor, printTable, readDeclarations, screenFor, tableToolName, tableTools, viewsFor,
  type Geocoder, type TableRef, type ToolContext,
} from '../src/index.js';

const users: User[] = [
  { id: 'u-sato', tenantId: 't1', email: 'sato@a.example', displayName: '佐藤 次郎', roles: ['member'], status: 'active' } as User,
];
const who = { userId: 'u-sato', admin: false };

test('場所の値: 住所だけ・位置だけ・両方を受け、範囲の外や片方だけの位置は受けない', () => {
  assert.deepEqual(checkLocationValue('  東京都千代田区霞が関1-1-1\n'), { ok: true, value: { address: '東京都千代田区霞が関1-1-1', lat: null, lng: null, precision: null } });
  assert.deepEqual(checkLocationValue({ lat: '35.6812345678', lng: 139.7671 }), { ok: true, value: { address: null, lat: 35.681235, lng: 139.7671, precision: 'manual' } }, '細かさを書かなければ手で置いた');
  assert.deepEqual(checkLocationValue({ address: 'a', lat: 35, lng: 139, precision: 'here' }), { ok: true, value: { address: 'a', lat: 35, lng: 139, precision: 'here' } });
  assert.deepEqual(checkLocationValue({ address: 'a', lat: null, lng: null, precision: 'block' }), { ok: true, value: { address: 'a', lat: null, lng: null, precision: null } }, '位置の無い値に細かさは付けない');
  assert.deepEqual(checkLocationValue(''), { ok: true, value: null });
  assert.deepEqual(checkLocationValue({ address: '', lat: null }), { ok: true, value: null });
  for (const [v, word] of [
    [{ lat: 35 }, '2 つそろえて'], [{ lat: 91, lng: 0 }, '緯度'], [{ lat: 0, lng: 181 }, '経度'], ['x'.repeat(201), '200 字'], [[1, 2], '住所'],
  ] as const) {
    const r = checkLocationValue(v);
    assert.equal(r.ok, false, JSON.stringify(v));
    assert.match((r as { problem: string }).problem, new RegExp(word));
  }
});

test('住所の変換の道具: 住所を尋ね、位置の段階を細かさにする。都道府県まで・失敗・時間切れは位置なし', async () => {
  assert.equal(precisionOfLevel('residential_detail'), 'block');
  assert.equal(precisionOfLevel('parcel'), 'block');
  assert.equal(precisionOfLevel('machiaza_detail'), 'town');
  assert.equal(precisionOfLevel('city'), 'city');
  assert.equal(precisionOfLevel('prefecture'), null);
  const asked: string[] = [];
  const reply = (body: unknown, ok = true) => (async (url: URL | string) => {
    asked.push(String(url));
    return { ok, json: async () => body } as Response;
  }) as typeof fetch;
  const g = new AbrGeocoder('http://127.0.0.1:3100/geocode', { fetch: reply([{ query: { input: 'x' }, result: { lat: 35.6762301, lon: 139.7429802, coordinate_level: 'residential_block' } }]) });
  assert.deepEqual(await g.geocode('東京都千代田区紀尾井町1-3'), { lat: 35.67623, lng: 139.74298, precision: 'block' });
  const u = new URL(asked[0]!);
  assert.equal(u.host, '127.0.0.1:3100');
  assert.equal(u.searchParams.get('address'), '東京都千代田区紀尾井町1-3');
  assert.equal(u.searchParams.get('format'), 'json');
  assert.equal(await new AbrGeocoder('http://x', { fetch: reply([{ result: { lat: 35, lon: 139, coordinate_level: 'prefecture' } }]) }).geocode('東京都'), null);
  assert.equal(await new AbrGeocoder('http://x', { fetch: reply([{ result: { lat: null, lon: null, coordinate_level: 'unknown' } }]) }).geocode('どこか'), null);
  assert.equal(await new AbrGeocoder('http://x', { fetch: reply({}, false) }).geocode('a'), null);
  assert.equal(await new AbrGeocoder('http://x', { fetch: (async () => { throw new Error('つながらない'); }) as typeof fetch }).geocode('a'), null);
  assert.equal(await new AbrGeocoder('http://x', { fetch: reply([]) }).geocode('   '), null, '空の住所は尋ねない');
  assert.equal(geocoderFromUrl(undefined), undefined);
  assert.equal(geocoderFromUrl('ftp://x'), undefined);
  assert.equal(geocoderFromUrl('読めない'), undefined);
  assert.ok(geocoderFromUrl('http://127.0.0.1:3100/geocode') instanceof AbrGeocoder);
});

/** 住所ごとに決まった位置を返す、試験の道具。尋ねた住所を残す。 */
function fakeGeocoder(): Geocoder & { asked: string[] } {
  const known: Record<string, { lat: number; lng: number; precision: 'block' | 'town' }> = {
    '東京都千代田区丸の内1-9-1': { lat: 35.681236, lng: 139.767125, precision: 'block' },
    '大阪府大阪市北区梅田3丁目': { lat: 34.702485, lng: 135.495951, precision: 'town' },
  };
  const asked: string[] = [];
  return { asked, geocode: async (a: string) => { asked.push(a); return known[a] ?? null; } };
}

function setup(opts: { geocoder?: Geocoder; screen?: unknown } = {}) {
  const fields = [
    { key: 'name', name: '訪問先', type: 'text', required: true, search: true },
    { key: 'place', name: '場所', type: 'location', search: true },
    { key: 'code', name: '管理番号', type: 'barcode' },
    { key: 'visits', name: '訪問回数', type: 'number', unit: '回' },
    { key: 'memo', name: 'メモ', type: 'longtext' },
  ];
  const files = new Map([['tables/sites.json', JSON.stringify({ name: '訪問先', scope: 'shared', fields })]]);
  if (opts.screen) files.set('screens/sites.json', JSON.stringify({ table: 'sites', ...(opts.screen as object) }));
  const r = readDeclarations(files, 'skill.visits');
  assert.deepEqual(r.problems, []);
  const audits: { action: string; detail: unknown }[] = [];
  const service = new ExtTableService({
    store: new MemoryExtRecordStore(),
    repo: { listUsers: async () => users, getFile: async () => null, createNotification: async () => undefined, appendAudit: async (e: { action: string; detail: unknown }) => { audits.push(e); } } as never,
    ...(opts.geocoder ? { geocoder: opts.geocoder } : {}),
  });
  const ref: TableRef = { extensionId: 'skill.visits', extensionName: '訪問', table: r.tables[0]!, tables: r.tables };
  return { service, ref, tables: r.tables, screens: r.screens, audits };
}

test('住所から位置を引いて入れる。住所を変えたら引き直し、手で置いた位置は残す。道具が無ければ住所だけ', async () => {
  const g = fakeGeocoder();
  const { service, ref } = setup({ geocoder: g });
  const a = await service.create('t1', who, ref, { name: '本社', place: '東京都千代田区丸の内1-9-1' });
  assert.ok(a.ok);
  assert.deepEqual(a.record.data['place'], { address: '東京都千代田区丸の内1-9-1', lat: 35.681236, lng: 139.767125, precision: 'block' });
  // 住所だけを変え、位置は前のまま送った（画面の古い値など）→ 前の位置を捨てて引き直す
  const moved = await service.update('t1', who, ref, a.record.id, { place: { ...(a.record.data['place'] as object), address: '大阪府大阪市北区梅田3丁目' } });
  assert.ok(moved.ok);
  assert.deepEqual(moved.record.data['place'], { address: '大阪府大阪市北区梅田3丁目', lat: 34.702485, lng: 135.495951, precision: 'town' });
  // ピンを動かした（手で置いた）→ 引かない
  const asked = g.asked.length;
  const pinned = await service.update('t1', who, ref, a.record.id, { place: { address: '大阪府大阪市北区梅田3丁目', lat: 34.7, lng: 135.5 } });
  assert.ok(pinned.ok);
  assert.deepEqual(pinned.record.data['place'], { address: '大阪府大阪市北区梅田3丁目', lat: 34.7, lng: 135.5, precision: 'manual' });
  assert.equal(g.asked.length, asked);
  // 引けない住所は位置なしで残す（推測で埋めない）
  const unknown = await service.create('t1', who, ref, { name: '支店', place: 'どこにもない町1-1' });
  assert.ok(unknown.ok);
  assert.deepEqual(unknown.record.data['place'], { address: 'どこにもない町1-1', lat: null, lng: null, precision: null });
  const none = setup();
  const b = await none.service.create('t1', who, none.ref, { name: '本社', place: '東京都千代田区丸の内1-9-1' });
  assert.ok(b.ok);
  assert.equal((b.record.data['place'] as { lat: unknown }).lat, null, '道具が無ければ位置は空');
});

test('地図に並べる記録: 位置のある記録だけを見出しと位置で返し、位置の無い数を数える。絞り込み・500 件を超えたとき', async () => {
  const { service, ref } = setup({ geocoder: fakeGeocoder() });
  await service.create('t1', who, ref, { name: '本社', place: '東京都千代田区丸の内1-9-1' });
  await service.create('t1', who, ref, { name: '梅田', place: '大阪府大阪市北区梅田3丁目' });
  await service.create('t1', who, ref, { name: '不明', place: 'どこにもない町1-1' });
  await service.create('t1', who, ref, { name: '場所なし' });
  const all = await service.places('t1', who, ref, '場所');
  assert.deepEqual(all.places.map((p) => [p.title, p.precision]).sort(), [['本社', 'block'], ['梅田', 'town']]);
  assert.equal(all.missing, 2);
  assert.equal(all.over, false);
  assert.deepEqual(Object.keys(all.places[0]!).sort(), ['id', 'lat', 'lng', 'precision', 'title'], '見出しと位置だけ');
  const found = await service.places('t1', who, ref, 'place', { text: '丸の内' });
  assert.deepEqual(found.places.map((p) => p.title), ['本社'], '住所でも探せる');
  assert.match((await service.places('t1', who, ref, 'name')).problems.join(), /場所の項目ではありません/);
  assert.match((await service.search('t1', who, ref, { filters: { place: '東京' } })).problems.join(), /場所の項目「場所」では絞り込めません/);
  assert.match((await service.group('t1', who, ref, { group: 'place' })).problems.join(), /まとめられません/);
  for (let i = 0; i < 500; i++) await service.create('t1', who, ref, { name: `N${i}`, place: { lat: 35, lng: 139 } });
  const over = await service.places('t1', who, ref, 'place');
  assert.equal(over.over, true);
  assert.equal(over.places.length, 0);
  assert.equal(over.total, 504);
});

test('地図と帳票の宣言: 場所の項目があれば地図を出し、帳票は既定で全部の項目。宣言で変える・出さない・合わないものは入れない', () => {
  const { tables } = setup();
  const t = tables[0]!;
  assert.deepEqual(viewsFor(t).map, { field: 'place' });
  assert.equal(viewsFor(t, { key: 's', table: 'sites', map: false }).map, null);
  assert.deepEqual(printFor(t), { title: '訪問先', fields: ['name', 'place', 'code', 'visits', 'memo'], labels: { barcode: 'code', fields: [] } }, 'ラベルの既定は見出しと QR だけ（見出しを下の段に重ねない）');
  assert.equal(printFor(t, { key: 's', table: 'sites', print: false }), null);
  assert.deepEqual(printFor(t, { key: 's', table: 'sites', print: { title: '訪問先の票', fields: ['name', 'place'], labels: { fields: ['place', 'visits'] } } }),
    { title: '訪問先の票', fields: ['name', 'place'], labels: { barcode: 'code', fields: ['place', 'visits'] } });
  const noBarcode = { ...t, fields: t.fields.filter((f) => f.type !== 'barcode') };
  assert.equal(printFor(noBarcode)?.labels, null, 'ラベルはバーコードの項目のある表だけ');
  const read = (screen: unknown, fields = t.fields) => readDeclarations(new Map([
    ['tables/sites.json', JSON.stringify({ name: '訪問先', scope: 'shared', fields })], ['screens/sites.json', JSON.stringify({ table: 'sites', ...(screen as object) })],
  ]), 'skill.visits').problems;
  assert.deepEqual(read({ map: { field: 'place' }, print: { title: '票', fields: ['name'], labels: { fields: ['name'] } } }), []);
  assert.ok(read({ map: { field: 'name' } }).some((p) => /map\.field/.test(p)));
  assert.ok(read({ print: { fields: ['nothing'] } }).some((p) => /print\.fields/.test(p)));
  assert.ok(read({ print: { title: 'x'.repeat(41) } }).some((p) => /print\.title/.test(p)));
  assert.ok(read({ print: { labels: { fields: ['name', 'place', 'visits'] } } }).some((p) => /2 つまで/.test(p)));
  assert.ok(read({ print: { labels: { fields: ['name'] } } }, t.fields.filter((f) => f.type !== 'barcode')).some((p) => /バーコードの項目のある表だけ/.test(p)));
  assert.ok(read({ print: 'PDF' }).some((p) => /print は/.test(p)));
});

test('書き出しと秘書の道具: 場所は住所で出し、道具の答えには位置の有無を添える', async () => {
  const { service, ref, tables } = setup({ geocoder: fakeGeocoder() });
  await service.create('t1', who, ref, { name: '本社', place: '東京都千代田区丸の内1-9-1' });
  await service.create('t1', who, ref, { name: '不明', place: 'どこにもない町1-1' });
  const rows = await exportRows(service, 't1', who, ref);
  assert.deepEqual(rows.slice(1).map((r) => r[1]).sort(), ['どこにもない町1-1', '東京都千代田区丸の内1-9-1']);
  assert.equal(displayValue(tables[0]!.fields[1]!, { address: null, lat: 35.5, lng: 139.5, precision: 'here' }, {}), '35.5, 139.5', '住所が無ければ緯度と経度');
  const tools = tableTools('skill.visits', '訪問', tables);
  const search = tools.find((x) => x.name === tableToolName('skill.visits', 'sites', 'search'))!;
  const create = tools.find((x) => x.name === tableToolName('skill.visits', 'sites', 'create'))!;
  assert.match(String(create.args.properties?.['place']?.description), /住所/);
  const ctx = { tenantId: 't1', userId: 'u-sato', extensionTables: { service, actor: async () => who } } as unknown as ToolContext;
  const res = await search.invoke({}, ctx) as { records: { title: string; fields: Record<string, string> }[] };
  const by = Object.fromEntries(res.records.map((r) => [r.title, r.fields['場所']]));
  assert.equal(by['本社'], '東京都千代田区丸の内1-9-1（位置: 番地）');
  assert.equal(by['不明'], 'どこにもない町1-1（地図の位置なし）');
});

const isPdf = (b: Uint8Array) => Buffer.from(b.slice(0, 5)).toString('latin1') === '%PDF-';

test('帳票: 記録の票・一覧・ラベルを決まった体裁で作り、書体に無い字を知らせ、監査ログに残す', { timeout: 60_000 }, async () => {
  const { service, ref, screens, audits } = setup({ geocoder: fakeGeocoder(), screen: { print: { title: '訪問先の票' } } });
  const t = ref.table;
  const a = await service.create('t1', who, ref, { name: '本社𠮷', place: '東京都千代田区丸の内1-9-1', code: 'V-0001', visits: 12, memo: 'とても長いメモ。'.repeat(400) });
  assert.ok(a.ok);
  await service.create('t1', who, ref, { name: '梅田', place: '大阪府大阪市北区梅田3丁目', code: 'V-0002', visits: 3 });
  await service.create('t1', who, ref, { name: '番号なし', visits: 1 });
  const plan = printFor(t, screens[0])!;
  const screen = screenFor(t, screens[0]);
  const ctx = { plan, columns: screen.list.columns, sums: screen.list.sums, company: '株式会社見本', now: new Date('2026-12-11T05:00:00Z') };

  const sheet = await printTable(service, 't1', who, ref, { kind: 'record', id: a.record.id }, ctx);
  assert.ok(sheet.ok);
  assert.ok(isPdf(sheet.bytes));
  assert.equal(sheet.name, '訪問先の票_本社𠮷_2026-12-11.pdf');
  assert.deepEqual(sheet.missing, ['𠮷'], '書体に無い字を知らせる');
  assert.equal((await printTable(service, 't1', who, ref, { kind: 'record', id: 'nothing' }, ctx)).ok, false);

  const list = await printTable(service, 't1', who, ref, { kind: 'list', search: { text: '梅田' } }, ctx);
  assert.ok(list.ok);
  assert.equal(list.count, 1, '一覧と同じ検索が効く');
  assert.equal(list.name, '訪問先の票_一覧_2026-12-11.pdf');

  const labels = await printTable(service, 't1', who, ref, { kind: 'labels' }, ctx);
  assert.ok(labels.ok);
  assert.equal(labels.count, 2, 'バーコードの値のある記録だけ');

  const noLabels = await printTable(service, 't1', who, ref, { kind: 'labels' }, { ...ctx, plan: { ...plan, labels: null } });
  assert.deepEqual(noLabels, { ok: false, problem: 'この表にはバーコードの項目が無いので、ラベルを作れません' });
  assert.deepEqual(audits.filter((x) => x.action === 'extension.records.print').map((x) => x.detail), [
    { kind: 'record', rows: 1 }, { kind: 'list', rows: 1 }, { kind: 'labels', rows: 2 },
  ], '出したことを残す（中身は残さない）');

  for (let i = 0; i < PRINT_MAX_RECORDS; i++) await service.create('t1', who, ref, { name: `N${i}` });
  const over = await printTable(service, 't1', who, ref, { kind: 'list' }, ctx);
  assert.equal(over.ok, false);
  assert.match((over as { problem: string }).problem, /500 件まで.*書き出し/);
});

test('秘書の帳票の道具: PDF を会社のファイルに置いて ID を返す。帳票を出さない表には道具を作らない', { timeout: 60_000 }, async () => {
  const { service, ref, tables, screens } = setup({ screen: { print: { title: '訪問先の票' } } });
  await service.create('t1', who, ref, { name: '本社', code: 'V-0001' });
  const tools = tableTools('skill.visits', '訪問', tables, undefined, undefined, screens);
  const print = tools.find((x) => x.name === tableToolName('skill.visits', 'sites', 'print'))!;
  assert.equal(print.risk, 'write-internal');
  assert.deepEqual(print.args.properties?.['kind']?.enum, ['record', 'list', 'labels']);
  const created: { name: string }[] = [];
  const artifacts: { kind: string; fileId: string }[] = [];
  const files = new MemoryFileStore();
  const ctx = {
    tenantId: 't1', userId: 'u-sato', runId: 'run-1', files,
    repo: {
      getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '株式会社見本' } }),
      createFile: async (m: { name: string }) => { created.push(m); },
      createArtifact: async (x: { kind: string; fileId: string }) => { artifacts.push(x); },
    },
    extensionTables: { service, actor: async () => who },
  } as unknown as ToolContext;
  const res = await print.invoke({ kind: 'labels' }, ctx) as { ok: boolean; fileId: string; fileName: string; records: number };
  assert.ok(res.ok, JSON.stringify(res));
  assert.equal(res.records, 1);
  assert.match(res.fileName, /^訪問先の票_ラベル_\d{4}-\d{2}-\d{2}\.pdf$/);
  assert.ok(isPdf((await files.get('t1', res.fileId))!));
  assert.deepEqual(artifacts.map((x) => [x.kind, x.fileId]), [['file:pdf', res.fileId]]);
  assert.deepEqual(await print.invoke({ kind: 'record' }, ctx), { ok: false, problems: ['記録が見つかりません'] });
  const off = setup({ screen: { print: false } });
  assert.equal(tableTools('skill.visits', '訪問', off.tables, undefined, undefined, off.screens).some((x) => x.name.endsWith('.print')), false);
});
