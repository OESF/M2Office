/**
 * @file 経費の精算の段 1 の単体テスト（仕様書 第57章）。入れる・直す・出す・取り下げる、領収書の保管と読み取り（読めなくても残す・場所の情報を消す）、
 * 点検の印、運賃を調べる順番（サービス → 会社の覚え → AI の目安 → 本人）、確定できる人（自分の分は確定できない）、代わりに入れる、
 * アカウントの無い人のスマホ（登録してからの自分の経費だけ・取り消し・退職・会社の違い）、会計への書き出し（弥生・マネーフォワード・文字コード）、
 * 残す期間、秘書のツール、PostgreSQL の置き場。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import JSZip from 'jszip';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type ExpenseItem, type Notification, type TenantSettings } from '@m2office/shared';
import {
  BUILTIN_TOOLS, EXPENSES_PACKAGE, ExpenseService, MemoryExpenseStore, MockFareProvider, PostgresExpenseStore, PostgresRepository, encodeShiftJis, expenseReceiptKey, invoiceTreatment,
  accountingGap, lookupFare, moneyForwardCsv, parseFareText, parseReceipt, receiptPrompt, routeKeyOf, stripPhotoInfo, yayoiCsv,
  type ExpenseUser, type FareProvider, type LedgerPerson, type Repository, type ToolContext,
} from '../src/index.js';

/** 2026-12-21（月）10:00（日本時間） */
const NOW = new Date('2026-12-21T01:00:00Z');
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3]);

function setup(opts: { ledger?: LedgerPerson[]; read?: object | Error; fare?: string; provider?: FareProvider; users?: string[]; officers?: string[] } = {}) {
  let clock = NOW;
  let settings: TenantSettings = {
    ...DEFAULT_TENANT_SETTINGS, expenses: { ...DEFAULT_TENANT_SETTINGS.expenses, enabled: true, officerUserIds: opts.officers ?? [] },
  };
  const users = [
    { id: 'boss', email: 'boss@alpha.example.jp', displayName: '社長 一郎', roles: ['admin'], status: 'active' },
    { id: 'u1', email: 'u1@alpha.example.jp', displayName: '佐藤 花子', roles: ['member'], status: 'active' },
    { id: 'u2', email: 'u2@alpha.example.jp', displayName: '鈴木 次郎', roles: ['member'], status: 'active' },
  ].filter((u) => !opts.users || opts.users.includes(u.id));
  const notes: Notification[] = [];
  const audits: { action: string; detail: unknown }[] = [];
  const files = new Map<string, Uint8Array>();
  let read = opts.read ?? { kind: 'none' };
  const prompts: string[] = [];
  const repo = {
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, value: unknown) => { settings = { ...settings, [section]: value }; },
    listUserGroupIds: async () => [],
    getUserSettings: async () => DEFAULT_USER_SETTINGS,
    createNotification: async (n: Notification) => { notes.push(n); },
    appendAudit: async (e: { action: string; detail: unknown }) => { audits.push(e); },
  } as unknown as Repository;
  const store = new MemoryExpenseStore();
  let ledger = opts.ledger ?? [];
  const service = new ExpenseService({
    store, repo, now: () => clock, people: { list: async (t) => (t === 't1' ? ledger : []) },
    files: {
      put: async (t: string, k: string, b: Uint8Array) => { files.set(`${t}/${k}`, b); }, get: async (t: string, k: string) => files.get(`${t}/${k}`) ?? null,
      remove: async (t: string, k: string) => { files.delete(`${t}/${k}`); },
    } as never,
    llmFor: async () => ({
      name: 'test',
      extractFromImage: async (r: { prompt: string }) => { prompts.push(r.prompt); if (read instanceof Error) throw read; return { text: JSON.stringify(read), tokensUsed: 1 }; },
    }) as never,
    researchFor: async () => (opts.fare ? ({ name: 'test', research: async () => ({ topic: '', text: opts.fare!, sources: [{ title: '運賃の表', url: 'https://fare.example' }], source: 'gemini' }) }) as never : null),
    fareProviderFor: async () => opts.provider ?? null,
  });
  return {
    service, store, notes, audits, files, repo, prompts, setRead: (r: object | Error) => { read = r; }, setClock: (d: Date) => { clock = d; },
    setLedger: (l: LedgerPerson[]) => { ledger = l; }, setSettings: (p: Partial<TenantSettings['expenses']>) => { settings = { ...settings, expenses: { ...settings.expenses, ...p } }; },
  };
}

const who = (userId: string, tenantId = 't1'): ExpenseUser => ({ tenantId, userId });
const part = (id: string, name: string, more: Partial<LedgerPerson> = {}): LedgerPerson => ({ id, name, callName: '', code: '', email: '', userId: null, leftOn: null, ...more });
const ok = <T extends object>(r: T | { error: string }): T => { assert.ok(!('error' in r), 'error' in r ? String(r.error) : ''); return r as T; };
const lunch = { date: '2026-12-18', categoryId: 'meeting', payee: '喫茶ベータ', amount: 1200, note: '領収書なし' };

test('下書きを入れて出すと、経費の担当（決めていなければ管理者）に知らせ、自分の経費だけが見える', async () => {
  const s = setup();
  const { item } = ok(await s.service.add(who('u1'), lunch));
  assert.deepEqual([item.status, item.person.name, item.flags], ['draft', '佐藤 花子', ['no-receipt']]);
  assert.equal((await s.service.search(who('boss'), {}))!.total, 0, '出していない下書きは担当にも見せない');
  assert.deepEqual(ok(await s.service.submit(who('u1'), [item.id])), { submitted: 1, left: [] });
  assert.deepEqual(s.notes.map((n) => [n.userId, n.kind, n.title]), [['boss', 'expense', '佐藤 花子さんの経費 1 件が出ました']]);
  assert.equal((await s.service.myItems(who('u1')))!.total, 1);
  assert.equal((await s.service.myItems(who('u2')))!.total, 0, 'ほかの人の経費は見えない');
  assert.equal(await s.service.search(who('u2'), {}), null, '担当でなければ開けない');
  assert.ok('error' in await s.service.update(who('u2'), item.id, { amount: 1 }));
  assert.ok('error' in await s.service.update(who('u1'), item.id, { amount: 1 }), '出したあとは直せない');
});

test('日付や額の無いもの、領収書も理由も無いものは出せない。先の日付・形の違う値は断る', async () => {
  const s = setup();
  const a = ok(await s.service.add(who('u1'), { payee: '店' })).item;
  const b = ok(await s.service.add(who('u1'), { ...lunch, note: '' })).item;
  assert.deepEqual(ok(await s.service.submit(who('u1'), [a.id, b.id])).left.map((l) => l.reason), ['日付がありません', '領収書が無いので、理由を摘要に書いてください']);
  for (const bad of [{ date: '2026-12-22' }, { date: '2026-02-30' }, { amount: 1.5 }, { amount: 0 }, { amount: 99_999_999 }, { categoryId: 'x' }, { invoiceNumber: 'T123' }, { amount: -500 }]) {
    assert.ok('error' in await s.service.add(who('u1'), bad), JSON.stringify(bad));
  }
  assert.equal(ok(await s.service.add(who('u1'), { ...lunch, amount: -500, note: '入れ間違いの直し' })).item.flags.includes('negative'), true);
});

test('出していない下書きは削除でき、一度出したものは取り下げとして残る', async () => {
  const s = setup();
  const a = ok(await s.service.addReceipt(who('u1'), { bytes: JPEG, kind: 'jpeg' })).item;
  assert.equal(s.files.size, 1);
  assert.deepEqual(ok(await s.service.remove(who('u1'), a.id)), { removed: 'deleted' });
  assert.equal(s.files.size, 0, '画像も消す');
  const b = ok(await s.service.add(who('u1'), lunch)).item;
  await s.service.submit(who('u1'), [b.id]);
  assert.deepEqual(ok(await s.service.remove(who('u1'), b.id)), { removed: 'withdrawn' });
  assert.equal((await s.store.getItem('t1', b.id))!.status, 'withdrawn');
});

test('領収書を 1 枚渡すと、読み取って 1 件の下書きになり、画像を保管する。税率ごとの額は合計と合うときだけ使う', async () => {
  const s = setup({ read: { kind: 'receipt', date: '2026-12-18', payee: 'ガンマ文具', total: 1320, tax10: 1100, tax8: 220, invoiceNumber: 'T1234567890123', category: 'supplies' } });
  const { item, message } = ok(await s.service.addReceipt(who('u1'), { bytes: JPEG, kind: 'jpeg' }));
  assert.deepEqual([item.date, item.payee, item.amount, item.categoryId, item.invoiceNumber, item.taxLines, item.flags, message],
    ['2026-12-18', 'ガンマ文具', 1320, 'supplies', 'T1234567890123', [{ rate: 10, amount: 1100 }, { rate: 8, amount: 220 }], [], '']);
  assert.ok(s.files.has(`t1/${expenseReceiptKey(item.receipt!.id)}`));
  assert.ok(!s.prompts[0]!.includes('佐藤'), '申請した人の名前は推論に渡さない');
  assert.deepEqual(ok(await s.service.update(who('u1'), item.id, { amount: 1500 })).item.flags, ['amount-differs']);
  assert.ok(ok(await s.service.addReceipt(who('u2'), { bytes: JPEG, kind: 'jpeg' })).item.flags.includes('same-receipt'), '同じ写真はほかの人の分とも比べる');
  assert.ok(await s.service.receiptFile(who('boss'), item.receipt!.id), '担当は開ける');
  assert.equal(await s.service.receiptFile(who('u2'), item.receipt!.id), null, 'ほかの人は開けない');
  assert.deepEqual(parseReceipt('{"kind":"receipt","total":1000,"tax10":900}', s.service && DEFAULT_TENANT_SETTINGS.expenses.categories).kind, 'receipt');
  assert.deepEqual((parseReceipt('{"kind":"receipt","total":"1,000円","tax10":900,"date":"2026-02-30"}', []) as { taxLines: unknown[]; amount: number; date: null }), { kind: 'receipt', date: null, payee: '', amount: 1000, taxLines: [], invoiceNumber: '', categoryId: null });
});

test('読み取れなくても画像は残り、撮り直したときも前の画像を残す。本人が入れた値は書き換えない', async () => {
  const s = setup({ read: new Error('つながらない') });
  const first = ok(await s.service.addReceipt(who('u1'), { bytes: JPEG, kind: 'jpeg' }));
  assert.match(first.message, /画像は残したので/);
  assert.deepEqual([first.item.amount, first.item.date], [null, null], '推測で埋めない');
  ok(await s.service.update(who('u1'), first.item.id, { amount: 900, payee: '本人が入れた店' }));
  s.setRead({ kind: 'receipt', date: '2026-12-17', payee: '読み取りの店', total: 1000 });
  const again = ok(await s.service.addReceipt(who('u1'), { bytes: Uint8Array.from([...JPEG, 9]), kind: 'jpeg' }, { itemId: first.item.id })).item;
  assert.deepEqual([again.amount, again.payee, again.date], [900, '本人が入れた店', '2026-12-17']);
  assert.ok(again.flags.includes('amount-differs'));
  assert.equal(s.files.size, 2);
  assert.equal((await s.store.receiptIds('t1', first.item.id)).length, 2);
});

test('写真から撮った場所の情報を消し、向きだけを残す', () => {
  const exif = Uint8Array.from([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
  const gps = Uint8Array.from([0xff, 0xe1, 0, 8, 0x47, 0x50, 0x53, 0x21, 1, 2]);
  const quant = Uint8Array.from([0xff, 0xdb, 0, 4, 7, 7]);
  const scan = Uint8Array.from([0xff, 0xda, 0, 2, 5, 5, 0xff, 0xd9]);
  const out = stripPhotoInfo(Uint8Array.from([0xff, 0xd8, ...exif, ...gps, ...quant, ...scan]));
  assert.equal(Buffer.from(out).includes('GPS!'), false);
  assert.equal(Buffer.from(out).indexOf('Exif') > 0, true);
  assert.deepEqual([...out.slice(-14)], [...quant, ...scan], '画素の部分は変えない');
  assert.deepEqual(stripPhotoInfo(out), out, '向きは 2 度通しても残る');
  const plain = Uint8Array.from([0xff, 0xd8, ...quant, ...scan]);
  assert.deepEqual(stripPhotoInfo(plain), plain);
});

test('運賃は、契約したサービス → 会社の覚え → AI の目安 → 本人の順に調べる。分からない額は推測しない', async () => {
  const none = { provider: null, history: async () => null, research: null };
  const research = (text: string, source = 'gemini') => ({ name: 'r', research: async () => ({ topic: '', text, sources: [], source }) }) as never;
  const q = { from: '新宿駅', to: '横浜' };
  const a = await lookupFare({ ...none, provider: new MockFareProvider(), history: async () => ({ oneWay: 1, date: '2026-12-01' }) }, q);
  assert.deepEqual([a.oneWay, a.source], [580, 'provider']);
  const b = await lookupFare({ ...none, history: async (k) => (k === routeKeyOf('横浜', '新宿') ? { oneWay: 590, date: '2026-12-01' } : null), research: research('運賃: 1 円') }, q);
  assert.deepEqual([b.oneWay, b.source], [590, 'history']);
  const c = await lookupFare({ ...none, research: research('JR の運賃です。\n運賃：1,240円') }, q);
  assert.deepEqual([c.oneWay, c.source], [1240, 'ai']);
  for (const r of [research('運賃: 不明'), research('運賃: 580 円', 'mock'), null]) {
    const d = await lookupFare({ ...none, research: r }, q);
    assert.deepEqual([d.oneWay, d.source], [null, 'manual']);
    assert.match(d.mapUrl, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&origin=%E6%96%B0/);
  }
  assert.equal(parseFareText('たぶん 580 円くらい'), null);
  assert.equal(routeKeyOf('新宿', ''), null);
});

test('往復は 2 倍にし、目安の運賃には印を付ける。額を直したら本人の入力に改める。同じ日の同じ向きの区間に印を付ける', async () => {
  const s = setup({ fare: '運賃: 580 円' });
  const f = ok(await s.service.fare(who('u1'), { from: '新宿', to: '横浜' }));
  const route = { from: '新宿', to: '横浜', roundTrip: true, mode: 'transit', oneWay: f.oneWay };
  const input = { date: '2026-12-18', categoryId: 'transport', route, amountSource: f.source, sourceNote: f.note };
  const { item } = ok(await s.service.add(who('u1'), input));
  assert.deepEqual([item.amount, item.amountSource, item.flags], [1160, 'ai', ['estimate']], '区間があれば領収書は要らない');
  assert.deepEqual(ok(await s.service.add(who('u1'), input)).item.flags, ['same-route', 'estimate']);
  assert.deepEqual(ok(await s.service.add(who('u1'), { ...input, route: { ...route, from: '横浜', to: '新宿' } })).item.flags, ['estimate'], '帰りの片道は重なりとみなさない');
  const fixed = ok(await s.service.update(who('u1'), item.id, { amount: 1200 })).item;
  assert.deepEqual([fixed.amountSource, fixed.flags.includes('estimate')], ['manual', false]);
  assert.equal(ok(await s.service.add(who('u1'), { ...input, date: '2026-12-16', amountSource: 'provider' })).item.amountSource, 'manual', '調べていない出どころを名乗っても認めない');
  s.setSettings({ carRate: 20 });
  assert.equal(ok(await s.service.add(who('u1'), { ...input, amountSource: 'distance', route: { from: '本社', to: '倉庫', roundTrip: true, mode: 'car', distanceKm: 12.5 } })).item.amount, 500);
});

test('確定した区間は会社の覚えになり、次から同じ運賃を出す', async () => {
  const s = setup();
  const { item } = ok(await s.service.add(who('u1'), { date: '2026-12-18', categoryId: 'transport', route: { from: '新宿駅', to: '横浜駅', mode: 'transit', oneWay: 580 } }));
  await s.service.submit(who('u1'), [item.id]);
  assert.equal(ok(await s.service.fare(who('u2'), { from: '横浜', to: '新宿' })).oneWay, null, '確定の前は覚えにしない');
  await s.service.confirm(who('boss'), [item.id]);
  const f = ok(await s.service.fare(who('u2'), { from: '横浜', to: '新宿' }));
  assert.deepEqual([f.oneWay, f.source, f.note], [580, 'history', '2026-12-18 の経費と同じ']);
});

test('確定は担当だけで、自分の分は確定できない。会社に 1 人のときだけ許して記録に残す', async () => {
  const s = setup({ officers: ['u1'] });
  const mine = ok(await s.service.add(who('u1'), lunch)).item;
  const other = ok(await s.service.add(who('u2'), { ...lunch, payee: '別の店' })).item;
  await s.service.submit(who('u1'), [mine.id]);
  await s.service.submit(who('u2'), [other.id]);
  assert.ok('error' in await s.service.confirm(who('u2'), [other.id]), '担当でない');
  const r = ok(await s.service.confirm(who('u1'), [mine.id, other.id]));
  assert.equal(r.confirmed, 1);
  assert.match(r.skipped, /あなたの経費 1 件は、自分では確定できません/);
  assert.equal((await s.store.getItem('t1', mine.id))!.status, 'submitted');
  assert.ok(s.notes.some((n) => n.userId === 'u2' && /確定しました/.test(n.title)));
  assert.equal(ok(await s.service.confirm(who('u1'), [other.id])).confirmed, 0, '2 度は確定しない');
  ok(await s.service.unconfirm(who('u1'), [other.id]));
  assert.equal((await s.store.getItem('t1', other.id))!.status, 'submitted');
  ok(await s.service.confirm(who('u1'), [other.id]));
  ok(await s.service.markPaid(who('u1'), [other.id]));
  assert.equal(ok(await s.service.unconfirm(who('u1'), [other.id])).count, 0, '精算済みは戻せない');

  const alone = setup({ users: ['boss'] });
  const x = ok(await alone.service.add(who('boss'), lunch)).item;
  await alone.service.submit(who('boss'), [x.id]);
  assert.equal(ok(await alone.service.confirm(who('boss'), [x.id])).confirmed, 1);
  assert.deepEqual((await alone.store.listEvents('t1', x.id)).at(-1)!.detail, { selfConfirmed: true });
});

test('台帳と結び付いた自分の経費も「自分の分」として、確定できない', async () => {
  const s = setup({ ledger: [part('e1', '佐藤 花子', { email: 'U1@alpha.example.jp' })], officers: ['u1'] });
  const { item } = ok(await s.service.add(who('u2'), lunch));
  await s.store.updateItem('t1', { ...item, person: { kind: 'employee', id: 'e1', name: '佐藤 花子' } }, null);
  await s.service.submit(who('u2'), [item.id]);
  assert.equal(ok(await s.service.confirm(who('u1'), [item.id])).confirmed, 0);
});

test('差し戻しには理由が要り、本人が直して出し直せる', async () => {
  const s = setup();
  const { item } = ok(await s.service.add(who('u1'), lunch));
  await s.service.submit(who('u1'), [item.id]);
  assert.ok('error' in await s.service.giveBack(who('boss'), [item.id], ' '));
  assert.equal(ok(await s.service.giveBack(who('boss'), [item.id], '人数を書いてください')).count, 1);
  assert.match(s.notes.at(-1)!.body, /人数を書いてください/);
  ok(await s.service.update(who('u1'), item.id, { attendees: 'ベータ商事 2 名' }));
  assert.equal(ok(await s.service.submit(who('u1'), [item.id])).submitted, 1);
  assert.equal((await s.store.getItem('t1', item.id))!.returnReason, '');
});

test('アカウントの無い人は、代わりに入れるか、本人のスマホを許す。候補に出るのは名前だけ', async () => {
  const s = setup({ ledger: [part('e1', '田中 実', { code: '101' }), part('e2', '田中 実', { code: '102' }), part('e3', '佐藤 花子', { userId: 'u1' }), part('e4', '退職 済', { leftOn: '2026-11-20' })] });
  const people = (await s.service.people(who('u1')))!;
  assert.deepEqual(people.filter((p) => p.kind === 'employee'), [{ kind: 'employee', id: 'e1', name: '田中 実（101）' }, { kind: 'employee', id: 'e2', name: '田中 実（102）' }]);
  const { item } = ok(await s.service.add(who('u1'), { ...lunch, person: { kind: 'employee', id: 'e1' } }));
  assert.deepEqual([item.person.name, item.enteredBy.name], ['田中 実', '佐藤 花子']);
  assert.ok('error' in await s.service.add(who('u1'), { ...lunch, person: { kind: 'employee', id: 'e4' } }), '退職から 30 日を過ぎた');

  const { token } = ok(await s.service.allowPhone(who('u1'), 'e1'));
  assert.ok(s.notes.some((n) => n.userId === 'boss' && /入力を許しました/.test(n.title)));
  assert.equal(await s.service.registerPhone('t2', token), null, 'ほかの会社では使えない');
  s.setClock(new Date(NOW.getTime() + 60_000));
  const { key } = (await s.service.registerPhone('t1', token))!;
  assert.equal(await s.service.registerPhone('t1', token), null, 'QR は 1 回だけ');
  const a = (await s.service.phoneActor('t1', key))!;
  assert.equal((await s.service.myItems(a))!.total, 0, '登録の前の経費は見せない');
  assert.ok('error' in await s.service.update(a, item.id, { amount: 1 }));
  const own = ok(await s.service.add(a, { ...lunch, person: { kind: 'user', id: 'boss' } })).item;
  assert.deepEqual([own.person.id, own.enteredBy.kind], ['e1', 'self'], '本人の分しか入れられない');
  assert.equal(ok(await s.service.submit(a, [own.id])).submitted, 1);
  assert.equal(Object.keys((await s.service.phoneHome(a))!).sort().join(), 'carRate,categories,closing,companyName,name,passes,scan');
  assert.ok(!JSON.stringify(await s.service.phoneHome(a)).includes('会議費'), '勘定科目は渡さない');

  assert.deepEqual((await s.service.outsidePeople(who('u1')))!.map((p) => [p.employeeId, p.phone]), [['e1', 'registered'], ['e2', 'none']]);
  const second = (await s.service.registerPhone('t1', ok(await s.service.allowPhone(who('u2'), 'e1')).token))!;
  assert.equal(await s.service.phoneActor('t1', key), null, '新しいスマホを登録すると前の登録は切れる');
  s.setLedger([part('e1', '田中 実', { leftOn: '2026-12-01' })]);
  assert.ok(await s.service.phoneActor('t1', second.key), '退職から 30 日までは入れられる');
  assert.ok('error' in await s.service.add((await s.service.phoneActor('t1', second.key))!, lunch), '退職日より後の日付は断る');
  ok(await s.service.revokePhone(who('u2'), 'e1'));
  assert.equal(await s.service.phoneActor('t1', second.key), null);
});

test('スマホの登録: QR は 7 日、使わなければ 90 日で切れ、会社が切れば開けない。1 日の件数に上限がある', async () => {
  const s = setup({ ledger: [part('e1', '田中 実')] });
  const old = ok(await s.service.allowPhone(who('u1'), 'e1')).token;
  s.setClock(new Date(NOW.getTime() + 7 * 86_400_000 + 1));
  assert.equal(await s.service.registerPhone('t1', old), null);
  const { key } = (await s.service.registerPhone('t1', ok(await s.service.allowPhone(who('u1'), 'e1')).token))!;
  const a = (await s.service.phoneActor('t1', key))!;
  for (let i = 0; i < 50; i++) ok(await s.service.add(a, lunch));
  assert.ok('error' in await s.service.add(a, lunch));
  s.setSettings({ enabled: false });
  assert.equal(await s.service.phoneActor('t1', key), null);
  s.setSettings({ enabled: true });
  s.setClock(new Date(NOW.getTime() + 98 * 86_400_000));
  assert.equal(await s.service.phoneActor('t1', key), null);
  assert.equal(await s.service.phoneActor('t1', 'x'.repeat(32)), null);
});

const item = (more: Partial<ExpenseItem> = {}): ExpenseItem => ({
  id: 'abcdef12-0000', person: { kind: 'user', id: 'u1', name: '佐藤 花子' }, enteredBy: { kind: 'user', id: 'u1', name: '' }, date: '2026-12-18', categoryId: 'supplies', amount: 1320, payee: 'ガンマ文具',
  note: '', attendees: '', invoiceNumber: 'T1234567890123', taxLines: [{ rate: 10, amount: 1100 }, { rate: 8, amount: 220 }], route: null, amountSource: 'receipt', sourceNote: '', status: 'confirmed', returnReason: '',
  flags: [], checks: [], receipt: null, submittedAt: null, confirmedAt: null, confirmedBy: null, paidAt: null, payMonth: null, exportedAt: null, createdAt: '', updatedAt: '', ...more,
});

test('税の扱い: 登録番号・公共交通・出張旅費等・少額特例は適格、ほかは取引の日の経過措置の割合', () => {
  const s = DEFAULT_TENANT_SETTINGS.expenses;
  const bare = { invoiceNumber: '' };
  const route = { from: '新宿', to: '横浜', via: '', roundTrip: false, mode: 'transit' as const, oneWay: 580, distanceKm: null };
  assert.deepEqual(invoiceTreatment(item(), s), { kind: 'qualified', reason: '' });
  assert.deepEqual(invoiceTreatment(item({ ...bare, categoryId: 'transport', amount: 580, route }), s), { kind: 'qualified', reason: '3万円未満の公共交通の料金' });
  assert.deepEqual(invoiceTreatment(item({ ...bare, categoryId: 'transport', amount: 30_000, route }), s), { kind: 'qualified', reason: '出張旅費等' });
  assert.deepEqual(invoiceTreatment(item({ ...bare, categoryId: 'lodging' }), s), { kind: 'qualified', reason: '出張旅費等' });
  assert.deepEqual(invoiceTreatment(item(bare), { ...s, smallAmountRule: true }), { kind: 'qualified', reason: '少額特例' });
  assert.deepEqual(invoiceTreatment(item({ ...bare, date: '2029-10-01' }), { ...s, smallAmountRule: true }), { kind: 'transitional', percent: 50 });
  assert.deepEqual(['2026-09-30', '2026-10-01', '2028-10-01', '2030-10-01', '2031-10-01'].map((date) => { const t = invoiceTreatment(item({ ...bare, date }), s); return t.kind === 'transitional' ? t.percent : t.kind; }), [80, 70, 50, 30, 'none']);
});

test('弥生会計の形: 25 項目・見出しなし・税率ごとに 1 行・マイナスは借方と貸方を入れ替える', () => {
  const s = DEFAULT_TENANT_SETTINGS.expenses;
  const rows = yayoiCsv([item({ note: '会議用, "急ぎ"\n改行' }), item({ amount: -500, taxLines: [], invoiceNumber: '', date: '2026-12-19' })], s).trimEnd().split('\r\n').map((r) => r.split(','));
  assert.deepEqual(rows.map((r) => r.length), [25, 25, 25]);
  assert.deepEqual(rows[0]!.slice(0, 16), ['2000', '', '', '2026/12/18', '消耗品費', '', '', '課対仕入内10%適格', '1100', '100', '未払金', '', '', '対象外', '1100', '']);
  assert.deepEqual(rows[1]!.slice(7, 10), ['課対仕入内軽減8%適格', '220', '16']);
  assert.equal(rows[0]![16], '消耗品 ガンマ文具 佐藤 花子 会議用 急ぎ 改行 Eabcdef12');
  assert.deepEqual([rows[0]![19], rows[0]![24]], ['0', 'no']);
  assert.deepEqual([rows[2]![4], rows[2]![8], rows[2]![10], rows[2]![13], rows[2]![15]], ['未払金', '500', '消耗品費', '課対仕入内10%区分70%', '']);
});

test('食料品の 1%: 領収書の日に効いている税率だけを読み、税率の名前が分かるまで会計の形に入れない（第15.1.1.2節）', async () => {
  const read = (more: Record<string, unknown>) => parseReceipt(JSON.stringify({ kind: 'receipt', total: 1320, ...more }), []) as { taxLines: unknown[] };
  assert.deepEqual(read({ date: '2027-04-02', tax10: 1219, tax1: 101 }).taxLines, [{ rate: 10, amount: 1219 }, { rate: 1, amount: 101 }]);
  assert.deepEqual(read({ date: '2027-03-31', tax10: 1219, tax1: 101 }).taxLines, [], 'まだ 1% の無い日');
  assert.deepEqual(read({ date: '2029-04-01', tax1: 1320 }).taxLines, [], '8% に戻った後');
  assert.ok(!receiptPrompt([], [10, 8, 0]).includes('tax1"') && receiptPrompt([], [10, 8, 1, 0]).includes('"tax1": 軽減税率 1%'));
  const one = item({ taxLines: [{ rate: 1, amount: 1320 }] });
  assert.deepEqual([accountingGap(one, 'yayoi'), accountingGap(one, 'moneyforward'), accountingGap(item(), 'yayoi')], [true, true, false]);

  const s = setup({ read: { kind: 'receipt', date: '2026-12-18', payee: 'ガンマ文具', total: 1320, tax10: 1100, tax8: 220 } });
  const ids: string[] = [];
  for (let n = 0; n < 3; n++) {
    const a = ok(await s.service.addReceipt(who('u1'), { bytes: new Uint8Array([...JPEG, n]), kind: 'jpeg' })).item;
    if (n < 2) await s.store.updateItem('t1', { ...(await s.store.getItem('t1', a.id))!, taxLines: n === 0 ? [{ rate: 1, amount: 1320 }] : [] }, null);
    await s.service.submit(who('u1'), [a.id]);
    ids.push(a.id);
  }
  ok(await s.service.confirm(who('boss'), ids));
  const out = ok(await s.service.exportFile(who('boss'), { format: 'yayoi', from: '2026-12-01', to: '2026-12-31' }));
  assert.equal(out.count, 2);
  assert.equal(out.notes!.length, 2);
  assert.match(out.notes![0]!, /1% の税率を含む 1 件は.*入れていません/);
  assert.match(out.notes![1]!, /税率を読めなかった 1 件は、全額を 10%/);
  assert.equal((await s.store.getItem('t1', ids[0]!))!.exportedAt, null, '渡した印を付けない');
  assert.match((await s.service.exportFile(who('boss'), { format: 'yayoi', from: '2026-12-01', to: '2026-12-31' }) as { error: string }).error, /まだ発表されていない/);
  assert.equal(ok(await s.service.exportFile(who('boss'), { format: 'csv', from: '2026-12-01', to: '2026-12-31' })).count, 3, '汎用の一覧には入れる');
});

test('マネーフォワードの形: 見出しと 27 列・税額は空・インボイスの扱い', () => {
  const rows = moneyForwardCsv([item(), item({ invoiceNumber: '', taxLines: [] })], DEFAULT_TENANT_SETTINGS.expenses).trimEnd().split('\r\n').map((r) => r.split(','));
  assert.deepEqual(rows.map((r) => r.length), [27, 27, 27, 27]);
  assert.deepEqual(rows[1]!.slice(0, 10), ['1', '2026/12/18', '消耗品費', '', '', '', '課税仕入 10%', '適格', '1100', '']);
  assert.deepEqual([rows[2]![6], rows[3]![7]], ['課税仕入 (軽)8%', '70％控除']);
});

test('Shift_JIS: 漢字・機種依存文字・波線が往復し、表に無い字は〓にする', () => {
  const d = new TextDecoder('shift_jis');
  const t = '髙橋①㈱ｱｲｳ〇〜10%仕入￥A';
  assert.equal(d.decode(encodeShiftJis(t)), t.replace('〜', '～'));
  assert.equal(d.decode(encodeShiftJis('寿司🍣')), '寿司〓');
  assert.deepEqual([...encodeShiftJis('表')], [0x95, 0x5c]);
});

test('書き出し: 確定したものだけ・二度渡さない・担当だけ・まとめの ZIP に領収書を入れる', async () => {
  const s = setup({ read: { kind: 'receipt', date: '2026-12-18', payee: 'ガンマ/文具', total: 1320 } });
  const { item: a } = ok(await s.service.addReceipt(who('u1'), { bytes: JPEG, kind: 'jpeg' }));
  const { item: b } = ok(await s.service.add(who('u1'), { ...lunch, payee: '確定しない店' }));
  await s.service.submit(who('u1'), [a.id, b.id]);
  await s.service.confirm(who('boss'), [a.id]);
  const range = { from: '2026-12-01', to: '2026-12-31' };
  assert.ok('error' in await s.service.exportFile(who('u1'), { ...range, format: 'csv' }));
  const zip = await JSZip.loadAsync(ok(await s.service.exportFile(who('boss'), { ...range, format: 'zip' })).bytes);
  const names = Object.keys(zip.files).filter((n) => !n.endsWith('/'));
  assert.deepEqual(names, ['経費_20261201-20261231.csv', `領収書/2026-12-18_ガンマ_文具_1320円_E${a.id.slice(0, 8)}.jpg`]);
  const list = await zip.file(names[0]!)!.async('string');
  assert.ok(list.includes(names[1]!.slice(4)) && !list.includes('確定しない店'));
  assert.equal((await s.store.getItem('t1', a.id))!.exportedAt, null, '汎用の一覧では印を付けない');
  await s.repo.saveTenantSettings('t1', 'bookkeeping', { ...DEFAULT_TENANT_SETTINGS.bookkeeping, enabled: true, startMonth: range.from.slice(0, 7) } as never, 'boss');
  const y = ok(await s.service.exportFile(who('boss'), { ...range, format: 'yayoi' }));
  assert.match((y as { notes?: string[] }).notes!.join(), /帳簿にも入っています/);
  assert.deepEqual([y.name, y.count], ['経費_弥生_20261201-20261231.csv', 1]);
  assert.match(new TextDecoder('shift_jis').decode(y.bytes), /ガンマ\/文具/);
  assert.ok('error' in await s.service.exportFile(who('boss'), { ...range, format: 'moneyforward' }), '渡したものは出さない');
  assert.equal(ok(await s.service.exportFile(who('boss'), { ...range, format: 'moneyforward', again: true })).count, 1);
  assert.equal(ok(await s.service.exportFile(who('boss'), { ...range, format: 'totals' })).count, 1);
  for (const bad of [{ ...range, format: 'x' }, { format: 'csv', from: '2026-12-31', to: '2026-12-01' }, { format: 'csv' }]) assert.ok('error' in await s.service.exportFile(who('boss'), bad));
  assert.ok(s.audits.some((e) => e.action === 'expenses.export'));
});

test('設定: 担当が費目と科目を変えられ、担当の人を変えられるのは管理者だけ', async () => {
  const s = setup({ officers: ['u1'] });
  assert.ok('error' in await s.service.updateSettings(who('u2'), { creditAccount: '仮払金' }));
  assert.equal(ok(await s.service.updateSettings(who('u1'), { creditAccount: '仮払金' })).settings.creditAccount, '仮払金');
  assert.ok('error' in await s.service.updateSettings(who('u1'), { officerUserIds: ['u2'] }));
  assert.deepEqual(ok(await s.service.updateSettings(who('boss'), { officerUserIds: ['u2', 'nobody'] })).settings.officerUserIds, ['u2']);
  assert.ok('error' in await s.service.updateSettings(who('boss'), { categories: [{ label: '雑費', account: '雑費' }] }), '交通費は外せない');
});

test('残す期間: 下書きは 1 年、ほかは 10 年で、画像と一緒に消す', async () => {
  const s = setup();
  const draft = ok(await s.service.addReceipt(who('u1'), { bytes: JPEG, kind: 'jpeg' })).item;
  const sent = ok(await s.service.add(who('u1'), lunch)).item;
  await s.service.submit(who('u1'), [sent.id]);
  assert.equal(await s.service.purge('t1'), 0);
  s.setClock(new Date(NOW.getTime() + 366 * 86_400_000));
  assert.equal(await s.service.purge('t1'), 1);
  assert.deepEqual([await s.store.getItem('t1', draft.id), s.files.size], [null, 0]);
  s.setClock(new Date('2036-12-22T01:00:00Z'));
  assert.equal(await s.service.purge('t1'), 1);
});

test('秘書のツール: 区間から運賃を調べて入れる・確定のツールは無い・切った会社では使えない', async () => {
  const s = setup({ fare: '運賃: 580 円', ledger: [part('e1', '田中 実')] });
  const tool = (n: string) => BUILTIN_TOOLS.find((t) => t.name === n)!;
  const ctx = { tenantId: 't1', userId: 'u1', repo: s.repo, expenses: { service: s.service } } as unknown as ToolContext;
  const r = await tool('expenses.add').invoke({ date: '2026-12-18', from: '新宿', to: '横浜', roundTrip: true }, ctx) as { available: boolean; note: string; item: { id: string; amount: number; category: string } };
  assert.deepEqual([r.available, r.item.amount, r.item.category], [true, 1160, '交通費']);
  assert.match(r.note, /目安/);
  const p = await tool('expenses.add').invoke({ date: '2026-12-18', category: '消耗品', payee: '店', amount: 500, person: '田中さん' }, ctx) as { item: { person: string } };
  assert.equal(p.item.person, '田中 実');
  const sent = await tool('expenses.submit').invoke({ ids: [r.item.id] }, ctx) as { submitted: number };
  assert.equal(sent.submitted, 1);
  const l = await tool('expenses.list').invoke({ status: 'draft' }, ctx) as { count: number; waiting?: unknown };
  assert.deepEqual([l.count, l.waiting], [1, undefined], '担当でない人には会社の件数を返さない');
  const w = await tool('expenses.list').invoke({}, { ...ctx, userId: 'boss' } as ToolContext) as { waiting: unknown };
  assert.deepEqual(w.waiting, { count: 1, total: 1160 });
  assert.deepEqual(BUILTIN_TOOLS.filter((t) => t.name.startsWith('expenses.')).map((t) => t.name).sort(), ['expenses.add', 'expenses.add_receipt', 'expenses.list', 'expenses.submit']);
  assert.equal(EXPENSES_PACKAGE.manifest.permissions.max_risk_level, 'write-internal');
  s.setSettings({ enabled: false });
  assert.equal((await tool('expenses.list').invoke({}, ctx) as { available: boolean }).available, false);
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const dbReady = await (async () => {
  const c = new pg.Client({ connectionString: APP, connectionTimeoutMillis: 1500 });
  try { await c.connect(); await c.query(`select set_config('app.tenant_id', 't-alpha', false)`); await c.query('select pay_month from exp_items limit 1'); return true; } catch { return false; } finally { await c.end().catch(() => undefined); }
})();

test('置き場（PostgreSQL）: 読み書き・探す・状態を進める・重なり・領収書・スマホ・消す。ほかの会社からは見えない', { skip: dbReady ? false : '開発のデータベース（移行 245 まで）が動いていません' }, async () => {
  const repo = new PostgresRepository(APP);
  const store = new PostgresExpenseStore(APP);
  const t = 't-alpha';
  const tag = `test-exp-${Date.now()}`;
  const person = { kind: 'employee' as const, id: `${tag}-e`, name: '田中 実' };
  const at = '2030-01-07T05:00:00.000Z';
  const route = { from: `${tag}A`, to: 'B', via: '', roundTrip: false, mode: 'transit' as const, oneWay: 580, distanceKm: null };
  const base = item({ person, status: 'draft', date: '2030-01-05', amount: 580, payee: `${tag} 100%`, taxLines: [], invoiceNumber: '', route, createdAt: at, updatedAt: at });
  const key = routeKeyOf(route.from, route.to)!;
  try {
    await store.createItem(t, { ...base, id: `${tag}-1` }, key);
    await store.createItem(t, { ...base, id: `${tag}-2`, date: null, amount: null, route: null, payee: '' }, null);
    const got = (await store.getItem(t, `${tag}-1`))!;
    assert.deepEqual([got.date, got.amount, got.createdAt, got.route], ['2030-01-05', 580, at, route]);
    assert.equal(await store.getItem('t-beta', `${tag}-1`), null);
    assert.deepEqual((await store.listItems(t, { person, q: '100%' })).map((i) => i.id), [`${tag}-1`], '% は文字として探す');
    assert.equal(await store.countItems(t, { person, from: '2030-01-01', to: '2030-01-31', min: 500, max: 600, statuses: ['draft'] }), 1);
    const sha = 'a'.repeat(64);
    const receipt = { id: `${tag}-r1`, kind: 'jpeg' as const, bytes: 3, sha256: `${tag}${sha}`.slice(0, 64), readAmount: 580, uploadedAt: at };
    await store.addReceipt(t, `${tag}-1`, receipt, 'u');
    await store.addReceipt(t, `${tag}-1`, { ...receipt, id: `${tag}-r2` }, 'u');
    assert.equal((await store.getItem(t, `${tag}-1`))!.receipt!.id, `${tag}-r2`);
    assert.equal((await store.receiptIds(t, `${tag}-1`)).length, 2);
    assert.deepEqual(await store.duplicates(t, { ...base, id: 'other', receipt }, key), ['same-receipt', 'duplicate', 'same-route']);
    const ids = [`${tag}-1`, `${tag}-2`];
    assert.deepEqual(await store.transition(t, ids, ['draft'], { status: 'submitted', at }), [`${tag}-1`], '日付と額の無いものは進めない');
    assert.deepEqual(await store.transition(t, ids, ['submitted'], { status: 'confirmed', at, by: 'boss' }), [`${tag}-1`]);
    assert.deepEqual(await store.transition(t, ids, ['submitted'], { status: 'confirmed', at, by: 'boss' }), []);
    assert.deepEqual(await store.lastFare(t, key), { oneWay: 580, date: '2030-01-05' });
    await store.markExported(t, [`${tag}-1`], at);
    assert.equal(await store.countItems(t, { person, notExported: true }), 1);
    const c = (await store.getItem(t, `${tag}-1`))!;
    assert.deepEqual([c.status, c.confirmedBy, c.submittedAt, c.exportedAt], ['confirmed', 'boss', at, at]);
    assert.equal(await store.updateItem(t, { ...c, amount: 1 }, key), false, '確定したものは書き換えない');
    await store.addEvents(t, [{ itemId: `${tag}-1`, action: 'confirm', actorKind: 'user', actorId: 'boss', detail: { a: 1 }, at }]);
    assert.deepEqual(await store.listEvents(t, `${tag}-1`), [{ itemId: `${tag}-1`, action: 'confirm', actorKind: 'user', actorId: 'boss', detail: { a: 1 }, at }]);

    // 開発のデータベースにある本物の登録を消さないよう、昔の日付で試す
    const past = '2001-01-07T05:00:00.000Z';
    const phone = { employeeId: person.id, inviteExpires: '2001-01-08T00:00:00.000Z', keyHash: null, issuedBy: 'u', issuedAt: past, registeredAt: null, lastUsedAt: null, revokedAt: null };
    await store.createPhone(t, { ...phone, id: `${tag}-p1`, inviteHash: `${tag}-i1` });
    await store.createPhone(t, { ...phone, id: `${tag}-p2`, inviteHash: `${tag}-i2` });
    assert.equal(await store.registerPhone(t, `${tag}-i1`, `${tag}-k1`, '2001-01-09T00:00:00.000Z'), null, '期限切れ');
    assert.equal(await store.registerPhone('t-beta', `${tag}-i1`, `${tag}-k1`, past), null);
    assert.ok(await store.registerPhone(t, `${tag}-i1`, `${tag}-k1`, past));
    assert.equal(await store.registerPhone(t, `${tag}-i2`, `${tag}-k2`, past), null, 'ほかの QR も切れる');
    assert.equal((await store.phoneByKey(t, `${tag}-k1`))!.employeeId, person.id);
    assert.equal(await store.phoneByKey('t-beta', `${tag}-k1`), null);
    assert.equal(await store.revokePhones(t, person.id, past), 1);
    assert.equal(await store.phoneByKey(t, `${tag}-k1`), null);

    assert.equal(await store.purgePhones(t, '2001-01-01T00:00:00.000Z'), 0, '新しい登録は残す');
    assert.equal(await store.purgePhones(t, '2001-02-01T00:00:00.000Z') >= 2, true, '取り消したものと使われなかった QR を消す');

    assert.equal(await store.deleteDraft(t, `${tag}-1`), false);
    assert.equal(await store.deleteDraft(t, `${tag}-2`), true);
    assert.equal(await store.purge(t, [`${tag}-1`]), 1, '記録と目録も一緒に消える');
    assert.equal((await store.listEvents(t, `${tag}-1`)).length, 0);
  } finally {
    await store.purge(t, [`${tag}-1`, `${tag}-2`]).catch(() => undefined);
    await store.close();
    await (repo as unknown as { close?: () => Promise<void> }).close?.();
  }
});
