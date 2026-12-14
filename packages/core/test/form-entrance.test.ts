/**
 * @file Web のフォームの入口の単体テスト（仕様書 第54.5.5節）。
 *
 * - 入口の宣言（`"kind": "form"`）を読み、項目・選択肢・残し方を確かめる
 * - 公開は管理者だけで、承認した中身を出す。項目が変わっても承認し直すまで前の項目のまま。止める・URL を作り直す
 * - 送られたものは、問い合わせの記録に残し（宣言で残すものだけ）、入れた人の権限で業務を始める（起点はフォーム）
 * - 囮の欄・早すぎる送信・偽の署名・回数の上限は、同じ「送りました」で受けない。古いページは開き直してもらう
 * - 1 日の上限で受けず、管理者に一度だけ知らせる。要配慮の情報を含む長い文は業務に渡さない
 * - ページはスクリプトを持たず、値を逃がす
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type Job, type Run, type User } from '@m2office/shared';
import {
  BUILTIN_TOOLS, FORM_DAILY_LIMIT, FORM_TOKEN_FIELD, FORM_TRAP_FIELD, FormEntrance, FormRateLimiter, MemoryFormEntranceStore, ToolRegistry,
  formWindowsOf, loadExtensionFiles, readTriggers, renderFormDone, renderFormPage, validateForm,
  type ExtensionEntry, type ExtensionPackage,
} from '../src/index.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const enc = (s: string) => new TextEncoder().encode(s);

const FIELDS = [
  { key: 'name', label: 'お名前', type: 'text', required: true },
  { key: 'email', label: 'メールアドレス', type: 'email', required: true },
  { key: 'phone', label: '電話', type: 'tel' },
  { key: 'day', label: '希望日', type: 'date' },
  { key: 'menu', label: 'メニュー', type: 'select', options: ['カット', 'カラー'] },
  { key: 'note', label: 'ご要望', type: 'textarea' },
  { key: 'agree', label: '個人情報の扱いに同意します', type: 'consent', required: true },
];

/** フォームを 1 つ持つ拡張機能。 */
function formPkg(fields: object[] = FIELDS, extra: Record<string, unknown> = {}): ExtensionPackage {
  const skill = `---\nname: booking\ndescription: 予約のリクエストを受ける\nallowed-tools: tasks.list\nmetadata:\n  m2office-id: skill.booking\n---\n# 予約\n受けた予約のリクエストを扱う。\n`;
  const res = loadExtensionFiles(new Map([['SKILL.md', enc(skill)], ['triggers/booking.json', enc(JSON.stringify({ kind: 'form', name: '予約のリクエスト', fields, ...extra }))]]), registry);
  assert.deepEqual(res.problems, []);
  return res.pkg!;
}

const entryOf = (pkg: ExtensionPackage, active = true): ExtensionEntry => ({
  pkg, origin: 'private', needsReconsent: false, unmet: [], active,
  installed: { tenantId: 't', extensionId: pkg.manifest.id, version: pkg.manifest.version, consentedPermissions: { tools: [], max_risk_level: 'read' }, installedBy: 'u-admin', installedAt: '2026-12-01T00:00:00.000Z', enabled: active },
});

function setup(opts: { active?: boolean; pkg?: ExtensionPackage; inquiries?: boolean } = {}) {
  let pkg = opts.pkg ?? formPkg();
  let entries: ExtensionEntry[] = [entryOf(pkg, opts.active ?? true)];
  const users: User[] = [
    { id: 'u-tanaka', tenantId: 't', email: 'tanaka@corp.example', displayName: '田中', roles: ['member'], status: 'active' } as User,
    { id: 'u-admin', tenantId: 't', email: 'admin@corp.example', displayName: '管理者', roles: ['admin'], status: 'active' } as User,
  ];
  const jobs: Job[] = [];
  const runs: Run[] = [];
  const audits: { action: string; detail: Record<string, unknown> }[] = [];
  const notifications: { userId: string; title: string }[] = [];
  const intakes: { actor: string; owner: string; input: { from: Record<string, string>; subject: string; body: string } }[] = [];
  const settings = structuredClone(DEFAULT_TENANT_SETTINGS);
  const repo = {
    findTenantById: async () => ({ id: 't', name: '見本の美容室', status: 'active' }),
    listUsers: async () => users,
    findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings,
    listUserGroupIds: async () => [],
    listUserCompartments: async () => [],
    createJob: async (j: Job) => { jobs.push(j); },
    createRun: async (r: Run) => { runs.push(r); },
    appendAudit: async (a: { action: string; detail: Record<string, unknown> }) => { audits.push(a); },
    listNotifications: async (_t: string, userId: string) => notifications.filter((n) => n.userId === userId),
    createNotification: async (n: { userId: string; title: string }) => { notifications.push(n); },
  };
  const store = new MemoryFormEntranceStore();
  const def = () => pkg.agents[0]!;
  const entrance = new FormEntrance({
    store, repo: repo as never, entries: async () => entries,
    checks: { repo: repo as never, resolveDefinition: (id) => (id === def().id ? def() : undefined), isAvailable: async () => opts.active ?? true },
    appUrl: async () => 'https://t.example.test',
    ...(opts.inquiries === false ? {} : {
      inquiries: { intakeFromApp: async (_t: string, actor: string, owner: string, input: never) => { intakes.push({ actor, owner, input }); return { kind: 'created' as const, inquiryId: 'inq-1' }; } },
    }),
    counterparts: { of: async (_t, email) => (email === 'known@cust.example' ? { name: '佐藤', company: '佐藤商店', relation: 'customer' } as never : null) },
  });
  return {
    entrance, store, jobs, audits, notifications, intakes,
    replace: (p: ExtensionPackage) => { pkg = p; entries = [entryOf(p, opts.active ?? true)]; },
    removeExtension: () => { entries = []; },
  };
}

const admin = { userId: 'u-admin', admin: true };
const t0 = new Date('2026-12-14T03:00:00.000Z');
const later = (s: number) => new Date(t0.getTime() + s * 1000);
const good = { f_name: '山田 花子', f_email: 'Hanako@Cust.example', f_phone: '090-1234-5678', f_day: '2026-12-20', f_menu: 'カット', f_note: '前髪を短めに', f_agree: '1' };

/** 公開して、開いたページの署名を返す。 */
async function published(s: ReturnType<typeof setup>): Promise<{ key: string; token: string }> {
  const r = await s.entrance.publish('t', admin, '予約のリクエスト', t0);
  assert.equal(r.ok, true);
  const key = (r as { url: string }).url.split('/').at(-1)!;
  const view = await s.entrance.page(key, t0);
  return { key, token: view!.token };
}

test('入口の宣言（kind form）を読み、項目・選択肢・残し方を確かめる', () => {
  const files = (o: Record<string, object>) => new Map(Object.entries(o).map(([k, v]) => [k, JSON.stringify(v)]));
  const ok = readTriggers(files({ 'triggers/f.json': { kind: 'form', name: '資料請求', fields: [{ key: 'email', label: 'メール', type: 'email', required: true }] } }), 'skill.x', ['x']);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.triggers, [{ key: 'f', name: '資料請求', kind: 'form', agent: 'skill.x:x', fields: [{ key: 'email', label: 'メール', type: 'email', required: true }], inquiry: true }]);
  const off = readTriggers(files({ 'triggers/f.json': { kind: 'form', name: '応募', inquiry: false, done: '応募を受け付けました', fields: [{ key: 'a', label: 'A' }] } }), 'skill.x', ['x']);
  assert.equal((off.triggers[0] as { inquiry: boolean }).inquiry, false, '問い合わせに残さない宣言');
  const bad = readTriggers(files({
    'triggers/a.json': { kind: 'form', name: 'A', fields: [] },
    'triggers/b.json': { kind: 'form', name: 'B', fields: [{ key: 'x', label: 'X', type: 'file' }] },
    'triggers/c.json': { kind: 'form', name: 'C', fields: [{ key: 'm', label: 'M', type: 'select' }] },
    'triggers/d.json': { kind: 'form', name: 'D', fields: [{ key: 'x', label: 'X' }, { key: 'x', label: 'Y' }] },
  }), 'skill.x', ['x']);
  assert.ok(bad.problems.some((p) => p.includes('1 つ以上')));
  assert.ok(bad.problems.some((p) => p.includes('type は')));
  assert.ok(bad.problems.some((p) => p.includes('選択肢')));
  assert.ok(bad.problems.some((p) => p.includes('ほかの項目で使っています')));
  assert.equal(bad.triggers.length, 0);
  assert.equal(formWindowsOf([entryOf(formPkg())])[0]!.name, '予約のリクエスト');
});

test('公開は管理者だけ。承認した中身を出し、止める・再開する・URL を作り直す', async () => {
  const s = setup();
  assert.equal((await s.entrance.publish('t', { userId: 'u-tanaka', admin: false }, '予約のリクエスト', t0)).ok, false);
  const pv = await s.entrance.preview('t', admin, '予約');
  assert.equal(pv.ok, true);
  assert.ok((pv as { lines: string[] }).lines.includes('メニュー（選択肢: カット／カラー）'));
  const r = await s.entrance.publish('t', admin, '予約のリクエスト', t0) as { ok: true; url: string; embed: string; fresh: boolean };
  assert.match(r.url, /^https:\/\/t\.example\.test\/v1\/public\/forms\/[A-Za-z0-9_-]{32}$/);
  assert.match(r.embed, /^<iframe src="https:\/\/t\.example\.test\/v1\/public\/forms\//);
  assert.equal(r.fresh, true);
  const key = r.url.split('/').at(-1)!;
  const view = await s.entrance.page(key, t0);
  assert.equal(view?.company, '見本の美容室');
  assert.equal(view?.closed, false);
  assert.ok(s.audits.some((a) => a.action === 'form_entrance.publish'));
  // 止めると「いまは受け付けていません」、再開しても URL は同じ
  assert.equal((await s.entrance.stop('t', admin, '予約のリクエスト', t0)).ok, true);
  assert.equal((await s.entrance.page(key, t0))?.closed, true);
  const again = await s.entrance.publish('t', admin, '予約のリクエスト', t0) as { url: string; fresh: boolean };
  assert.equal(again.url, r.url);
  assert.equal(again.fresh, false);
  // 作り直すと前の URL は開けない
  const renewed = await s.entrance.renewKey('t', admin, '予約のリクエスト', t0) as { url: string };
  assert.notEqual(renewed.url, r.url);
  assert.equal(await s.entrance.page(key, t0), null);
  assert.equal(await s.entrance.page('short', t0), null);
});

test('項目が変わっても、承認し直すまで前の項目のまま出し、管理者に一度知らせる', async () => {
  const s = setup();
  await s.entrance.review('t', t0);
  assert.ok(s.notifications.some((n) => n.title === 'フォーム「予約のリクエスト」を公開してください'));
  const { key } = await published(s);
  s.replace(formPkg([{ key: 'email', label: 'メール', type: 'email', required: true }]));
  const w = (await s.entrance.windows('t'))[0]!;
  assert.equal(w.changed, true);
  assert.equal((await s.entrance.page(key, t0))!.snapshot.fields.length, FIELDS.length, '前の項目のまま');
  await s.entrance.review('t', t0);
  await s.entrance.review('t', t0);
  assert.equal(s.notifications.filter((n) => n.title.startsWith('フォーム「予約のリクエスト」の項目が変わりました')).length, 1);
  await s.entrance.publish('t', admin, '予約のリクエスト', t0);
  assert.equal((await s.entrance.page(key, t0))!.snapshot.fields.length, 1, '承認し直すと新しい項目');
});

test('送られたものを問い合わせの記録に残し、入れた人の権限で業務を始める', async () => {
  const s = setup();
  const { key, token } = await published(s);
  const r = await s.entrance.submit(key, { ...good, f_email: 'known@cust.example', [FORM_TOKEN_FIELD]: token }, true, later(30));
  assert.equal(r.kind, 'done');
  assert.equal(s.intakes.length, 1);
  assert.deepEqual(s.intakes[0]!.input.from, { name: '山田 花子', company: '', email: 'known@cust.example', phone: '090-1234-5678' });
  assert.equal(s.intakes[0]!.input.subject, '予約のリクエスト');
  assert.match(s.intakes[0]!.input.body, /希望日: 2026-12-20\nメニュー: カット\nご要望: 前髪を短めに/);
  assert.equal(s.intakes[0]!.owner, 'u-admin', '次にやることは入れた人に');
  assert.equal(s.jobs.length, 1);
  const job = s.jobs[0]!;
  assert.equal(job.origin, 'form');
  assert.equal(job.requestedBy, 'u-admin', '入れた人の権限で動く');
  const form = job.input['form'] as { fields: { key: string; value: string }[]; inquiryId: string; partner: { name: string } | null };
  assert.equal(form.inquiryId, 'inq-1');
  assert.equal(form.partner?.name, '佐藤', '知っている相手を添える');
  assert.equal(form.fields.find((f) => f.key === 'phone')?.value, '090-1234-5678', '電話の番号は消さない');
  assert.equal(form.fields.find((f) => f.key === 'agree')?.value, '同意する');
  assert.match(String(job.input['request']), /フォーム「予約のリクエスト」で受けたもの/);
  assert.equal((await s.store.recent('t', t0.toISOString(), 10))[0]!.outcome, 'started');
  assert.ok(s.audits.some((a) => a.action === 'form_entrance.start'));
});

test('ロボットとみなしたもの・回数の上限は同じ「送りました」で受けず、古いページは開き直してもらう', async () => {
  const s = setup();
  const { key, token } = await published(s);
  for (const [form, allowed, at] of [
    [{ ...good, [FORM_TOKEN_FIELD]: token, [FORM_TRAP_FIELD]: 'http://spam.example' }, true, later(30)],
    [{ ...good, [FORM_TOKEN_FIELD]: token }, true, later(1)],
    [{ ...good, [FORM_TOKEN_FIELD]: `${token.split('.')[0]}.forged` }, true, later(30)],
    [{ ...good, [FORM_TOKEN_FIELD]: token }, false, later(30)],
  ] as const) {
    assert.equal((await s.entrance.submit(key, form, allowed, at)).kind, 'done');
  }
  assert.equal(s.jobs.length, 0);
  assert.equal(s.intakes.length, 0);
  assert.equal((await s.entrance.submit(key, { ...good, [FORM_TOKEN_FIELD]: token }, true, later(25 * 3600))).kind, 'expired');
  // 発信元ごとの回数
  const limiter = new FormRateLimiter(2);
  assert.deepEqual([limiter.allow('192.0.2.1', key, t0), limiter.allow('192.0.2.1', key, t0), limiter.allow('192.0.2.1', key, t0), limiter.allow('192.0.2.2', key, t0)], [true, true, false, true]);
  assert.equal(limiter.allow('192.0.2.1', key, new Date(t0.getTime() + 3_700_000)), true, '1 時間で忘れる');
});

test('入力を確かめ、直してほしい項目を返す', async () => {
  const s = setup();
  const { key, token } = await published(s);
  const r = await s.entrance.submit(key, { f_name: '', f_email: 'not-mail', f_menu: 'パーマ', f_day: '12/20', [FORM_TOKEN_FIELD]: token }, true, later(30));
  assert.equal(r.kind, 'invalid');
  const errors = (r as { errors: Record<string, string> }).errors;
  assert.deepEqual(Object.keys(errors).sort(), ['agree', 'day', 'email', 'menu', 'name']);
  assert.equal(s.jobs.length, 0);
  assert.deepEqual(validateForm([{ key: 'n', label: 'N', type: 'number', required: false }], { f_n: '1,200' }).errors, {});
});

test('宣言で残さないものは問い合わせにせず、要配慮の情報を含む長い文は業務に渡さない', async () => {
  const s = setup({ pkg: formPkg(FIELDS, { inquiry: false }) });
  const { key, token } = await published(s);
  await s.entrance.submit(key, { ...good, f_note: '持病があるので短時間でお願いします', [FORM_TOKEN_FIELD]: token }, true, later(30));
  assert.equal(s.intakes.length, 0, '問い合わせにしない');
  const form = s.jobs[0]!.input['form'] as { fields: { key: string; value: string }[]; sensitiveOmitted: boolean; inquiryId: string | null };
  assert.equal(form.inquiryId, null);
  assert.equal(form.sensitiveOmitted, true);
  assert.equal(form.fields.find((f) => f.key === 'note')?.value, '（要配慮の情報を含むため渡していません）');
});

test('1 日の上限で受けず、管理者に一度だけ知らせる。使えない拡張機能では業務を始めない', async () => {
  const s = setup();
  const { key, token } = await published(s);
  for (let i = 0; i < FORM_DAILY_LIMIT; i++) {
    await s.store.addLog({ id: `x${i}`, tenantId: 't', extensionId: 'skill.booking', key: 'booking', outcome: 'started', reason: '', inquiryId: null, runId: null, createdAt: later(10).toISOString() });
  }
  await s.entrance.submit(key, { ...good, [FORM_TOKEN_FIELD]: token }, true, later(30));
  await s.entrance.submit(key, { ...good, [FORM_TOKEN_FIELD]: token }, true, later(40));
  assert.equal(s.jobs.length, 0);
  assert.equal(s.notifications.filter((n) => n.title.startsWith('フォーム「予約のリクエスト」の受け付けを止めています')).length, 1);
  // 拡張機能を切ったら「いまは受け付けていません」
  const off = setup({ active: false });
  await off.store.savePublication({ ...(await s.store.publications('t'))[0]! });
  assert.equal((await off.entrance.submit(key, { ...good, [FORM_TOKEN_FIELD]: token }, true, later(30))).kind, 'closed');
  // 外したら公開も消える
  s.removeExtension();
  assert.equal(await s.entrance.page(key, t0), null);
  await s.entrance.windows('t');
  assert.deepEqual(await s.store.publications('t'), []);
});

test('ページはスクリプトを持たず、値と見出しを逃がす', async () => {
  const s = setup({ pkg: formPkg([{ key: 'name', label: '<b>お名前</b>', type: 'text', required: true }]) });
  const { key } = await published(s);
  const view = (await s.entrance.page(key, t0))!;
  const html = renderFormPage(view, { name: '入力してください' }, { name: '"><script>alert(1)</script>' });
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('&lt;b&gt;お名前&lt;/b&gt;'));
  assert.ok(html.includes(`name="${FORM_TRAP_FIELD}"`));
  assert.ok(html.includes(`name="${FORM_TOKEN_FIELD}"`));
  assert.ok(html.includes('入力してください'));
  assert.match(renderFormDone(view, t0.toISOString()), /送信しました/);
});
