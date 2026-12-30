/**
 * @file データの渡し先（委託先）の一覧（仕様書 第16.11.3節 G-3）の単体テスト。
 *
 * インフラ事業者が未設定なら推測で埋めず「設定していない」と出すこと、ローカルの形では社外の置き場を出さないこと、
 * 外部の AI に渡さない決まりでは推論の渡し先を「使っていない」にすること、会社が登録したコネクタを並べること、
 * サイトのチャットの推論を分けて出すことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDataRecipients, type DataRecipientFacts } from '../src/index.js';

const base: DataRecipientFacts = {
  deployment: 'cloud', hosting: { provider: null, location: null },
  ai: { policy: 'cloud', geminiSource: 'platform', localConfigured: false },
  credentials: new Set(), extensions: { webReview: false, printDesigns: false, competitors: false, columns: false, inquiries: false, library: false, siteUpdates: false },
  canvaAvailable: false, connectors: [],
};
const byId = (f: DataRecipientFacts) => new Map(buildDataRecipients(f).map((x) => [x.id, x]));

test('インフラ事業者が未設定なら「設定していない」と出し、設定されていればその名前と場所', () => {
  assert.match(byId(base).get('hosting')!.name, /運営が設定していません/);
  const set = byId({ ...base, hosting: { provider: '見本クラウド', location: '日本（東京）' } }).get('hosting')!;
  assert.equal(set.name, '見本クラウド');
  assert.equal(set.location, '日本（東京）');
  assert.equal(set.contract, 'operator');
});

test('ローカルの形は会社の中の機械に置き、外部の AI に渡さない決まりでは推論の渡し先を使わない', () => {
  const m = byId({ ...base, deployment: 'onsite', ai: { policy: 'local-only', geminiSource: 'platform', localConfigured: true } });
  assert.equal(m.get('hosting')!.contract, 'machine');
  assert.equal(m.get('gemini')!.active, false);
  assert.equal(m.get('local-ai')!.active, true);
  assert.equal(byId({ ...base, ai: { policy: 'cloud', geminiSource: 'tenant', localConfigured: false } }).get('gemini')!.contract, 'company', '自社の鍵なら会社の契約');
});

test('使っている機能のつなぎと、会社が登録したコネクタを並べる', () => {
  const m = byId({
    ...base, credentials: new Set(['line', 'wordpress']), extensions: { ...base.extensions, inquiries: true },
    connectors: [{ id: 'c1', name: '見本の販売管理', url: 'https://mcp.example.jp/x' }],
  });
  assert.equal(m.get('line')!.active, true);
  assert.equal(m.get('wordpress')!.active, false, 'コラムを入れていなければ使っていない');
  assert.match(m.get('connector:c1')!.name, /見本の販売管理（会社の接続。mcp\.example\.jp）/);
  assert.equal(m.has('canva'), false, 'Canva のつなぎが無ければ出さない');
});

test('宣言で作る拡張機能の地図: 地図の絵は場所の項目を使うときだけ、住所の公のデータは道具を置いたときだけ（住所は渡さない）', () => {
  assert.equal(byId(base).get('gsi-tiles')!.active, false, '使っていなければ使っていない');
  const m = byId({ ...base, maps: { used: true, geocoder: true } });
  assert.equal(m.get('gsi-tiles')!.active, true);
  assert.match(m.get('gsi-tiles')!.data, /記録の中身・住所・ピンの位置・会社の画面のアドレスは渡さない/);
  assert.equal(m.get('address-registry')!.active, true);
  assert.match(m.get('address-registry')!.data, /渡さない/);
  assert.equal(byId({ ...base, maps: { used: true, geocoder: false } }).get('address-registry')!.active, false);
  assert.equal(byId({ ...base, deployment: 'onsite', maps: { used: true, geocoder: true } }).get('address-registry')!.contract, 'machine');
});

test('国の統計（e-Stat）: 意思決定支援で使うときだけ使っている。渡すのは番号だけ', () => {
  assert.equal(byId(base).get('estat')!.active, false);
  const m = byId({ ...base, estat: true }).get('estat')!;
  assert.equal(m.active, true);
  assert.match(m.data, /番号だけ（会社の名前・お題・金額・人の情報は渡さない）/);
});

test('サイトのチャットの推論: 稼働中で問い合わせの記録を使い、外部の AI を使うときだけ使っている。伏せた質問を渡し、IP アドレスは渡さない', () => {
  assert.equal(byId(base).get('site-chat')!.active, false, '動いていなければ使っていない');
  const on = { ...base, extensions: { ...base.extensions, inquiries: true }, siteChat: true };
  const row = byId(on).get('site-chat')!;
  assert.equal(row.active, true);
  assert.match(row.purpose, /サイトのチャット/);
  assert.match(row.data, /伏せた形/);
  assert.match(row.data, /IP アドレスは渡さない/);
  assert.equal(row.contract, 'operator');
  assert.equal(byId({ ...on, ai: { policy: 'cloud', geminiSource: 'tenant', localConfigured: false } }).get('site-chat')!.contract, 'company', '自社の鍵なら会社の契約');
  assert.equal(byId({ ...on, extensions: base.extensions }).get('site-chat')!.active, false, '問い合わせの記録を止めていれば使っていない');
  assert.equal(byId({ ...on, deployment: 'onsite', ai: { policy: 'local-only', geminiSource: 'platform', localConfigured: true } }).get('site-chat')!.active, false, '外部の AI に渡さない決まり');
});

test('受付の推論: 声の受付を使い、外部の AI を使うときだけ使っている。来訪者の声を渡し、カメラの映像は渡さない', () => {
  assert.equal(byId(base).get('reception')!.active, false, '使っていなければ出さない');
  const on = { ...base, receptionVoice: true };
  const row = byId(on).get('reception')!;
  assert.equal(row.active, true);
  assert.match(row.purpose, /受付/);
  assert.match(row.data, /来訪者の声/);
  assert.match(row.data, /カメラの映像は渡さない/);
  assert.equal(byId({ ...on, deployment: 'onsite', ai: { policy: 'local-only', geminiSource: 'platform', localConfigured: true } }).get('reception')!.active, false, '外部の AI に渡さない決まり');
});
