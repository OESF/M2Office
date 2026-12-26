/**
 * @file ヘルプの図に使う、頼んで作る台帳の見本（備品の貸し出し・修理の受付）。
 *
 * M2Office が持っているひな形から作り、一覧・予定表・かんばん・グラフの中身は本物の処理が作る。置き場はメモリーの中だけで、データベースにも AI にも届かない。
 */

import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { extensionAppsRoute } from '../../packages/api/src/routes/extension-apps.ts';
import { ExtTableService, MemoryExtRecordStore, readDeclarations, readExtensionDir } from '../../packages/core/src/index.ts';
import { DEFAULT_TENANT_SETTINGS } from '../../packages/shared/src/index.ts';
import { NOW } from './help.mjs';

const ME = { id: 'u1', name: '田中 一郎' };
const PEOPLE = [ME, { id: 'u2', name: '鈴木 美咲' }, { id: 'u3', name: '高橋 健' }, { id: 'u4', name: '小川 さやか' }];
const T = 't-mihon';
const [TANAKA, SUZUKI, TAKAHASHI, SATO] = PEOPLE.map((p) => p.id);
const users = PEOPLE.map((p) => ({ id: p.id, tenantId: T, email: `${p.id}@mihon-shoji.example`, displayName: p.name, roles: p.id === ME.id ? ['admin'] : ['member'], status: 'active' }));

const service = new ExtTableService({
  store: new MemoryExtRecordStore(),
  repo: { listUsers: async () => users, getFile: async () => null, createNotification: async () => undefined, appendAudit: async () => undefined },
  geocoder: { geocode: async () => null },
});
const entries = [];

/**
 * ひな形から台帳を 1 つ作る。返す関数で記録を足す。
 *
 * @param screen 画面の宣言（出す列・絞り込みなど。秘書に頼んで AI が書くものと同じ形）
 */
function ledger(template, name, screen) {
  const id = `skill.${template}`;
  const files = new Map([...readExtensionDir(fileURLToPath(new URL(`../../extensions/templates/${template}`, import.meta.url)))].filter(([k]) => /^tables\//.test(k)).map(([k, v]) => [k, new TextDecoder().decode(v)]));
  files.set(`screens/${screen.table}.json`, JSON.stringify(screen));
  const { tables, screens, problems } = readDeclarations(files, id);
  if (problems.length > 0) throw new Error(`${template}: ${problems.join('／')}`);
  entries.push({ active: true, origin: 'built', pkg: { manifest: { id, name, version: '1.0.0', description: '', publisher: { name: '見本商事' } }, agents: [{ id: `${id}:${template}` }], icon: 'box', tables, screens } });
  return async (key, by, data) => {
    const ref = { extensionId: id, extensionName: name, table: tables.find((t) => t.key === key), tables };
    const r = await service.create(T, { userId: by, admin: false }, ref, data, new Date(NOW));
    if (!r.ok) throw new Error(`${name}: ${r.problems.join('／')}`);
    return r.record.id;
  };
}

const lend = ledger('equipment-lending', '備品の貸し出し', { table: 'loans', list: { columns: ['item', 'borrower', 'lent_on', 'due', 'returned_on', 'status'], filters: ['status', 'borrower'], sort: { field: 'due', dir: 'desc' } }, calendar: { date: 'due' } });
const items = {};
for (const [name, code, place] of [['プロジェクター', 'B-001', '会議室の棚'], ['ノートパソコン 1', 'B-011', '事務所の鍵つき棚'], ['ノートパソコン 2', 'B-012', '事務所の鍵つき棚'], ['モバイルルーター', 'B-021', '総務の引き出し'],
  ['展示用のパネル', 'B-031', '倉庫 A'], ['デジタルカメラ', 'B-041', '総務の引き出し'], ['拡声器', 'B-051', '倉庫 A'], ['折りたたみの台車', 'B-061', '倉庫 B'], ['会議用のマイク', 'B-071', '会議室の棚']]) items[name] = await lend('items', TANAKA, { name, code, place });
for (const [item, borrower, lent_on, due, returned_on, status] of [
  ['折りたたみの台車', TAKAHASHI, '2026-12-01', '2026-12-04', '2026-12-04', '返却済み'], ['会議用のマイク', SATO, '2026-12-07', '2026-12-09', '2026-12-09', '返却済み'],
  ['プロジェクター', SUZUKI, '2026-12-08', '2026-12-11', '2026-12-10', '返却済み'], ['拡声器', TANAKA, '2026-12-10', null, null, '修理中'], ['展示用のパネル', SATO, '2026-12-14', '2026-12-25', null, '貸し出し中'],
  ['モバイルルーター', TAKAHASHI, '2026-12-15', '2026-12-22', null, '貸し出し中'], ['ノートパソコン 2', SUZUKI, '2026-12-16', '2026-12-28', null, '貸し出し中'], ['デジタルカメラ', TANAKA, '2026-12-17', '2026-12-23', null, '貸し出し中'],
  ['ノートパソコン 1', SATO, '2026-12-18', '2026-12-24', null, '貸し出し中'], ['プロジェクター', TAKAHASHI, '2026-12-21', '2026-12-22', null, '貸し出し中'],
]) await lend('loans', borrower, { item: items[item], borrower, lent_on, status, ...(due ? { due } : {}), ...(returned_on ? { returned_on } : {}) });

const repair = ledger('repair-intake', '修理の受付', { table: 'tickets', list: { columns: ['item', 'customer', 'due', 'owner', 'received_on', 'status'], filters: ['status', 'owner'] } });
for (const [n, customer, item, request, received_on, due, owner, status] of [
  [41, '見本 春子 様', '腕時計', '電池の交換', '2026-12-04', '2026-12-10', SUZUKI, 'お渡し済み'], [42, '見本 次郎 様', '革のかばん', '持ち手の縫い直し', '2026-12-07', '2026-12-18', TAKAHASHI, 'お渡し済み'],
  [43, '見本商店 様', '卓上の扇風機', '回らない', '2026-12-09', '2026-12-21', TAKAHASHI, '仕上がり'], [44, '見本 夏子 様', '置き時計', '時刻が遅れる', '2026-12-11', '2026-12-22', SUZUKI, '仕上がり'],
  [45, '見本 三郎 様', 'オーブントースター', '温まらない', '2026-12-14', '2026-12-28', TAKAHASHI, '部品待ち'], [46, '見本 秋子 様', 'ミシン', '糸が切れる', '2026-12-15', '2026-12-25', SUZUKI, '作業中'],
  [47, '見本食堂 様', '電気ポット', 'ふたの交換', '2026-12-16', '2026-12-24', TAKAHASHI, '作業中'], [48, '見本 四郎 様', '腕時計', 'ベルトの交換', '2026-12-18', '2026-12-23', SUZUKI, '作業中'],
  [49, '見本 冬子 様', '革の財布', '小銭入れの縫い直し', '2026-12-21', '2026-12-28', SUZUKI, '受付'], [50, '見本 五郎 様', 'ラジオ', '音が出ない', '2026-12-21', '2027-01-08', TAKAHASHI, '受付'],
]) await repair('tickets', owner, { number: `R-00${n}`, customer, item, request, received_on, due, owner, status });


const app = new Hono();
app.use('*', async (x, next) => { x.set('ctx', { tenant: { id: T }, user: { id: ME.id, roles: ['admin'] } }); await next(); });
app.route('/v1/extension-apps', extensionAppsRoute({
  tenantView: async () => ({ entries }), hub: { iconNameOf: () => null }, extensionTables: service, extensionUsage: { tidied: async () => new Set() }, extensionCalcChecks: { list: async () => [] },
  repo: { getTenantSettings: async () => DEFAULT_TENANT_SETTINGS, listUserGroupIds: async () => [], listUsers: async () => users, appendAudit: async () => undefined },
}));
/** 画面からの要求に、本物の口で答える。 */
export const ledgerAnswer = async ({ path, method, body }) => {
  const r = await app.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body && method !== 'GET' ? { body } : {}) });
  return { status: r.status, type: r.headers.get('content-type') ?? 'application/json', body: Buffer.from(await r.arrayBuffer()) };
};
