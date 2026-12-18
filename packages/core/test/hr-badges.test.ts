/**
 * @file 社員証の QR での打刻の単体テスト（仕様書 第30.6.4節・第56.27節、ADR-0172）。
 *
 * 発行と作り直し（前の社員証が使えなくなる）、打刻の種類の決め方、続けて見せたとき、番号を求める会社、取り消し、
 * 退職した人と知らない社員証、受付係の声（名前の声とその日の一声・決まった文）、呼び名（愛称。ADR-0174）、その日の一声の作り方（第56.28節）、
 * 打刻のおかしさ、カードの PDF を確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, HR_BADGE_PREFIX, type AttPunch, type AttPunchKind, type HrEmployee } from '@m2office/shared';
import {
  BadgeService, MemoryBadgeStore, badgeCallName, badgeGreeting, badgePunchIssues, cleanCallName, badgePunchKind, cleanGreetingLines, familyName, greetingDay, greetingPrompt, greetingSlot,
  receptionMoment, type BadgeServiceDeps, type Repository,
} from '../src/index.js';

const emp = (id: string, over: Partial<HrEmployee> = {}): HrEmployee => ({
  id, code: id.toUpperCase(), name: '山田 花子', kana: 'やまだ はなこ', birthDate: null, gender: '', address: '', phone: '', email: '',
  hiredOn: '2026-04-01', leftOn: null, leaveReason: '', employment: 'part', category: 'employee', department: '', title: '',
  userId: null, status: 'active', note: '', updatedAt: '', ...over,
} as HrEmployee);

/** 打刻と状態の取り替え（24 時間の決まりは本物と同じ）。 */
function setup(opts: { pin?: boolean; voice?: boolean; employees?: HrEmployee[]; write?: (system: string, user: string) => Promise<string | null> } = {}) {
  let now = Date.parse('2026-12-18T00:02:00Z'); // 9:02
  const punches: (AttPunch & { replaced?: boolean })[] = [];
  const employees = opts.employees ?? [emp('e1')];
  const audits: string[] = [];
  const spoken: string[] = [];
  const settings = structuredClone(DEFAULT_TENANT_SETTINGS);
  settings.hr.enabled = true;
  settings.hr.terminal.badgeAllowed = true;
  settings.hr.terminal.badgePin = !!opts.pin;
  const live = (id: string) => punches.filter((p) => p.employeeId === id && !p.replaced);
  const state = async (_t: string, id: string) => {
    const last = live(id).at(-1);
    if (!last || last.kind === 'out' || now - Date.parse(last.at) > 24 * 3_600_000) return { state: 'off' as const, since: null };
    return { state: last.kind === 'break_start' ? 'break' as const : 'working' as const, since: last.at };
  };
  const store = new MemoryBadgeStore();
  const deps: BadgeServiceDeps = {
    store,
    repo: { getTenantSettings: async () => settings, appendAudit: async (e: { action: string }) => { audits.push(e.action); } } as unknown as Repository,
    hrStore: {
      getEmployee: async (_t: string, id: string) => employees.find((e) => e.id === id) ?? null,
      listEmployees: async () => employees,
    } as unknown as BadgeServiceDeps['hrStore'],
    attendance: {
      state,
      punch: async (_t: string, _a: string, e: HrEmployee, kind: AttPunchKind, source: AttPunch['source'], terminalId: string | null) => {
        const p: AttPunch = { id: `p${punches.length + 1}`, employeeId: e.id, kind, at: new Date(now).toISOString(), source, terminalId };
        punches.push(p);
        return { punch: p, state: await state('', e.id) };
      },
    } as unknown as BadgeServiceDeps['attendance'],
    punches: {
      lastPunch: async (_t: string, id: string) => live(id).at(-1) ?? null,
      replacePunches: async (_t: string, _e: string, ids: string[]) => { let n = 0; for (const p of punches) if (ids.includes(p.id) && !p.replaced) { p.replaced = true; n++; } return n; },
    } as unknown as BadgeServiceDeps['punches'],
    terminals: { checkPin: async (_t: string, _e: HrEmployee, pin: unknown) => (pin === '4826' ? { ok: true as const } : { error: '番号が違います', status: 401 }) },
    box: { encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.slice(4) },
    ...(opts.voice ? { voiceOf: async () => 'Kore', speak: async (_t: string, _v: string, text: string) => { spoken.push(text); return new Uint8Array([1, 2, 3]); } } : {}),
    ...(opts.write ? {
      write: async (_t: string, system: string, user: string) => opts.write!(system, user),
      momentOf: async () => receptionMoment(new Date(now), { area: '東京地方', text: '雨', rain: 80 }, settings.company),
    } : {}),
    now: () => new Date(now),
  };
  const svc = new BadgeService(deps);
  return { svc, store, punches, audits, spoken, settings, advance: (ms: number) => { now += ms; } };
}

const device = { id: 'd1', name: '裏口' };

test('打刻の種類: 出勤していなければ出勤、出勤中なら退勤、休憩中なら休憩終わり。呼び名は姓', () => {
  assert.equal(badgePunchKind('off'), 'in');
  assert.equal(badgePunchKind('working'), 'out');
  assert.equal(badgePunchKind('break'), 'break_end');
  assert.equal(familyName('山田 花子'), '山田');
  assert.equal(familyName('山田　花子'), '山田');
  assert.equal(badgeGreeting('in', 'やまだ'), 'やまださん、おはようございます。今日もよろしくお願いします。');
  assert.equal(badgeGreeting('out', ''), 'お疲れさまでした。');
  assert.equal(badgeGreeting('in', '', true), 'さきほど出勤を記録しました。');
});

test('発行と作り直し: 作り直すと前の社員証は使えない。QR は決まった頭と印だけ', async () => {
  const { svc, audits } = setup();
  assert.ok(!('error' in await svc.issue('t1', 'u1', 'e1')));
  const first = (await svc.qrText('t1', 'e1'))!;
  assert.ok(first.startsWith(HR_BADGE_PREFIX));
  assert.equal(first.length, HR_BADGE_PREFIX.length + 32);
  await svc.issue('t1', 'u1', 'e1');
  const second = (await svc.qrText('t1', 'e1'))!;
  assert.notEqual(first, second);
  const old = await svc.punchByBadge('t1', device, first);
  assert.ok('error' in old && old.unknown, '前の社員証は知らない社員証として扱う');
  assert.equal((await svc.punchByBadge('t1', device, second) as { status: string }).status, 'punched');
  assert.deepEqual(audits, ['hr.badge.issue', 'hr.badge.reissue']);
  assert.equal((await svc.list('t1')).length, 1);
});

test('打刻: 出勤 → 10 分のうちは打たない → 退勤。端末と打ち方を残す', async () => {
  const { svc, punches, advance } = setup();
  await svc.issue('t1', 'u1', 'e1');
  const qr = (await svc.qrText('t1', 'e1'))!;
  const a = await svc.punchByBadge('t1', device, qr);
  assert.deepEqual([(a as { status: string }).status, (a as { label: string }).label, (a as { name: string }).name], ['punched', '出勤', '山田さん']);
  assert.deepEqual([punches[0]!.source, punches[0]!.terminalId], ['reception', 'd1']);
  advance(5 * 60_000);
  const again = await svc.punchByBadge('t1', device, qr);
  assert.deepEqual([(again as { status: string }).status, (again as { label: string }).label], ['repeat', '出勤']);
  assert.equal(punches.length, 1);
  advance(8 * 3_600_000);
  const out = await svc.punchByBadge('t1', device, qr);
  assert.equal((out as { label: string }).label, '退勤');
  // 勤怠や給与は返さない（H-3）
  assert.deepEqual(Object.keys(out).sort(), ['at', 'label', 'line', 'name', 'punchId', 'status', 'voices']);
});

test('取り消し: 打った端末から 30 秒のうちだけ。取り消すと次はまた出勤になる', async () => {
  const { svc, punches, advance, audits } = setup();
  await svc.issue('t1', 'u1', 'e1');
  const qr = (await svc.qrText('t1', 'e1'))!;
  const a = await svc.punchByBadge('t1', device, qr) as { punchId: string };
  assert.equal(await svc.cancel('t1', 'other', a.punchId), false, 'ほかの端末からは取り消せない');
  assert.equal(await svc.cancel('t1', 'd1', a.punchId), true);
  assert.equal(punches[0]!.replaced, true);
  assert.ok(audits.includes('hr.badge.punch_cancel'));
  advance(60_000);
  const b = await svc.punchByBadge('t1', device, qr) as { punchId: string; label: string };
  assert.equal(b.label, '出勤');
  advance(31_000);
  assert.equal(await svc.cancel('t1', 'd1', b.punchId), false, '30 秒を過ぎたら取り消せない');
});

test('番号を求める会社: QR だけなら番号を聞き、違う番号では打たない', async () => {
  const { svc, punches } = setup({ pin: true });
  await svc.issue('t1', 'u1', 'e1');
  const qr = (await svc.qrText('t1', 'e1'))!;
  assert.deepEqual(await svc.punchByBadge('t1', device, qr), { status: 'pin', name: '山田さん' });
  assert.equal((await svc.punchByBadge('t1', device, qr, '0000') as { status: number }).status, 401);
  assert.equal(punches.length, 0);
  assert.equal((await svc.punchByBadge('t1', device, qr, '4826') as { status: string }).status, 'punched');
});

test('使えない社員証: 退職日の翌日から・外した社員証・知らない文字列・会社が許していないとき', async () => {
  const left = emp('e2', { leftOn: '2026-12-17' });
  const { svc, settings } = setup({ employees: [emp('e1'), left] });
  await svc.issue('t1', 'u1', 'e1');
  assert.equal((await svc.issue('t1', 'u1', 'e2') as { status: number }).status, 409, '退職した人には発行しない');
  const qr = (await svc.qrText('t1', 'e1'))!;
  assert.ok('unknown' in (await svc.punchByBadge('t1', device, `${HR_BADGE_PREFIX}xxxx`) as object));
  assert.ok('unknown' in (await svc.punchByBadge('t1', device, 'https://example.jp/r/abc') as object));
  settings.hr.terminal.badgeAllowed = false;
  assert.equal((await svc.punchByBadge('t1', device, qr) as { status: number }).status, 403);
  settings.hr.terminal.badgeAllowed = true;
  assert.equal(await svc.revoke('t1', 'u1', 'e1'), true);
  assert.ok('unknown' in (await svc.punchByBadge('t1', device, qr) as object));
  assert.equal(await svc.qrText('t1', 'e1'), null);
});

test('まとめて発行: 在籍していて社員証の無い人だけ', async () => {
  const { svc } = setup({ employees: [emp('e1'), emp('e2'), emp('e3', { status: 'left' })] });
  await svc.issue('t1', 'u1', 'e1');
  assert.equal(await svc.issueMissing('t1', 'u1'), 1);
  assert.deepEqual((await svc.list('t1')).map((b) => b.employeeId).sort(), ['e1', 'e2']);
});

test('受付係の声: 発行のときに名前の声と決まった声を作り、打刻では名前の声に続けて一声を流す', async () => {
  const { svc, spoken, store, advance } = setup({ voice: true });
  await svc.issue('t1', 'u1', 'e1');
  await svc.prepareVoices('t1', emp('e1'));
  assert.ok(spoken.includes('やまださん、'), '呼び名はふりがなで読む');
  assert.ok(spoken.includes('お疲れさまでした。'));
  const qr = (await svc.qrText('t1', 'e1'))!;
  // 一声を作れない会社では、決まった文を画面と声の両方に使う
  const r = await svc.punchByBadge('t1', device, qr) as { voices: string[]; line: string };
  assert.equal(r.line, badgeGreeting('in', ''));
  assert.equal(r.voices.length, 2);
  for (const v of r.voices) assert.match(v, /^[0-9a-f]{40}$/);
  assert.deepEqual(await svc.voice('t1', r.voices[0]!), new Uint8Array([1, 2, 3]));
  // 名前の声が無ければ、一声だけを流す（名前の声は裏で作り直す）
  await store.deleteVoices('t1', 'e1');
  advance(8 * 3_600_000);
  const out = await svc.punchByBadge('t1', device, qr) as { voices: string[]; label: string };
  assert.equal(out.label, '退勤');
  assert.equal(out.voices.length, 1);
  assert.equal(await svc.voice('t1', '../x'), null, '鍵の形でなければ読まない');
});

test('呼び名: 書いたとおりに呼び、画面にもそのまま出す。空なら姓に「さん」。変えれば名前の声を作り直す', async () => {
  assert.equal(badgeCallName({ name: '山田 花子', callName: 'はなちゃん' }), 'はなちゃん');
  assert.equal(badgeCallName({ name: '山田 花子', callName: '  ' }), '山田さん');
  assert.equal(badgeCallName({ name: '山田 花子' }), '山田さん');
  // 敬称は足さない。かっこ・引用符・改行は除き、20 文字まで
  assert.equal(cleanCallName(' ジロー '), 'ジロー');
  assert.equal(cleanCallName('「はな」\nちゃん'), 'はな ちゃん');
  assert.equal([...cleanCallName('あ'.repeat(30))].length, 20);
  assert.equal(cleanCallName(undefined), '');

  const employees = [emp('e1', { callName: 'はなちゃん' })];
  const { svc, spoken, store } = setup({ voice: true, employees });
  await svc.issue('t1', 'u1', 'e1');
  await svc.prepareVoices('t1', employees[0]!);
  assert.ok(spoken.includes('はなちゃん、'), '呼び名を書いたとおりに読む');
  assert.ok(!spoken.some((t) => t.includes('山田') || t.includes('やまだ')), 'フルネームも姓も読まない');
  const qr = (await svc.qrText('t1', 'e1'))!;
  const r = await svc.punchByBadge('t1', device, qr) as { name: string; voices: string[] };
  assert.equal(r.name, 'はなちゃん');
  assert.equal(r.voices.length, 2);
  // 呼び名を変えると、名前の声を作り直す
  employees[0] = emp('e1', { callName: 'ハナ' });
  await svc.prepareName('t1', employees[0]);
  assert.ok(spoken.includes('ハナ、'));
  // 社員証の無い人の声は作らない
  await store.deleteVoices('t1', 'e1');
  const before = spoken.length;
  await svc.prepareName('t1', emp('e2', { callName: 'ジロー' }));
  assert.equal(spoken.length, before);
});

test('その日の一声: 様子だけを渡して 1 日 1 回作り、声にして持つ。続けて打刻した人には、もう 1 つの一声', async () => {
  let asked = 0;
  let given = '';
  const lines = {
    in_early: ['朝早くからご苦労さまです。'], in_morning: ['おはようございます。雨の中の出勤、ご苦労さまです。', 'おはようございます。足元に気をつけてくださいね。'],
    in_day: ['お疲れさまです。'], in_night: ['お疲れさまです。今夜もよろしくお願いします。'], out_day: ['お疲れさまでした。'],
    out_evening: ['お疲れさまでした。帰りも雨なので気をつけて。'], out_late: ['遅くまでお疲れさまでした。ゆっくり休んでくださいね。'], break_end: ['おかえりなさい。'],
  };
  const { svc, spoken, store } = setup({
    voice: true, employees: [emp('e1'), emp('e2', { name: '佐藤 一郎', kana: 'さとう いちろう' })],
    write: async (_s, user) => { asked += 1; given = user; return JSON.stringify(lines); },
  });
  await svc.prepareDay('t1');
  await svc.prepareDay('t1');
  assert.equal(asked, 1, '1 日 1 回だけ作る');
  assert.match(given, /雨/);
  assert.doesNotMatch(given, /山田|佐藤|やまだ/, '名前は推論に渡さない');
  assert.ok(spoken.includes('遅くまでお疲れさまでした。ゆっくり休んでくださいね。'), '一声は前もって声にする');
  assert.ok([...store.voices.values()].some((v) => v.day === '2026-12-18'));
  await svc.issue('t1', 'u1', 'e1');
  await svc.issue('t1', 'u1', 'e2');
  const a = await svc.punchByBadge('t1', device, (await svc.qrText('t1', 'e1'))!) as { line: string; voices: string[] };
  const b = await svc.punchByBadge('t1', device, (await svc.qrText('t1', 'e2'))!) as { line: string; voices: string[] };
  assert.equal(a.line, lines.in_morning[0]);
  assert.equal(b.line, lines.in_morning[1], '続けて打刻した人には違う一声');
  assert.equal(a.voices.length, 2);
});

test('その日の一声: 場面と日付の決め方、答えの確かめ、推論への指示', () => {
  assert.equal(greetingSlot('in', 6), 'in_early');
  assert.equal(greetingSlot('in', 9), 'in_morning');
  assert.equal(greetingSlot('in', 13), 'in_day');
  assert.equal(greetingSlot('in', 21), 'in_night');
  assert.equal(greetingSlot('out', 16), 'out_day');
  assert.equal(greetingSlot('out', 18), 'out_evening');
  assert.equal(greetingSlot('out', 23), 'out_late');
  assert.equal(greetingSlot('out', 2), 'out_late');
  assert.equal(greetingSlot('break_end', 12), 'break_end');
  // 朝 4 時で切り替える（夜中の 2 時の退勤は前の日の一声）
  assert.equal(greetingDay(new Date('2026-12-18T17:00:00Z')), '2026-12-18');
  assert.equal(greetingDay(new Date('2026-12-18T19:30:00Z')), '2026-12-19');
  const clean = cleanGreetingLines({
    in_morning: ['おはようございます。', '〇〇さん、おはようございます。', 'あ'.repeat(60), 3],
    out_late: 'お疲れさまでした', unknown: ['x'],
  });
  assert.deepEqual(clean, { in_morning: ['おはようございます。'] });
  assert.deepEqual(cleanGreetingLines('壊れた答え'), {});
  const p = greetingPrompt(receptionMoment(new Date('2026-12-18T00:00:00Z'), null, { businessDays: [1, 2, 3, 4, 5], holidaysClosed: true }));
  assert.match(p.system, /一人ひとりのこと/);
  assert.match(p.user, /天気: 分からない/);
  assert.match(p.user, /明日は休み/);
});

test('その日の一声: 推論が使えない・答えが壊れていれば決まった文。30 分は試し直さない', async () => {
  let asked = 0;
  const { svc, advance } = setup({ voice: true, write: async () => { asked += 1; return '壊れた答え'; } });
  await svc.issue('t1', 'u1', 'e1');
  const r = await svc.punchByBadge('t1', device, (await svc.qrText('t1', 'e1'))!) as { line: string };
  assert.equal(r.line, badgeGreeting('in', ''));
  await svc.prepareDay('t1');
  assert.equal(asked, 1);
  advance(31 * 60_000);
  await svc.prepareDay('t1');
  assert.equal(asked, 2);
});

test('打刻のおかしさ: 休みの日・深夜・同じ 10 分にスマホと端末の両方', () => {
  const at = (hm: string) => new Date(`2026-12-18T${hm}:00+09:00`).toISOString();
  const badge = (hm: string): AttPunch => ({ id: hm, employeeId: 'e1', kind: 'in', at: at(hm), source: 'reception', terminalId: 'd1' });
  const mobile = (hm: string): AttPunch => ({ id: `m${hm}`, employeeId: 'e1', kind: 'out', at: at(hm), source: 'mobile' });
  assert.deepEqual(badgePunchIssues('workday', [badge('09:00')]), []);
  assert.deepEqual(badgePunchIssues('workday', [mobile('09:00')]), [], '社員証の打刻が無ければ見ない');
  assert.deepEqual(badgePunchIssues('dayoff', [badge('09:00')]), ['社員証の打刻が休みの日にあります']);
  assert.deepEqual(badgePunchIssues('workday', [badge('23:10')]), ['社員証の打刻が深夜にあります']);
  assert.deepEqual(badgePunchIssues('workday', [badge('09:00'), mobile('09:05')]), ['同じ 10 分にスマホなどと受付の端末の両方から打刻があります']);
});

test('カードの PDF: 社員証のある人だけを A4 に並べる', async () => {
  const { svc } = setup({ employees: [emp('e1'), emp('e2')] });
  assert.equal(await svc.cardsPdf('t1', ['e1'], '試験の会社'), null, '社員証が無ければ作らない');
  await svc.issue('t1', 'u1', 'e1');
  const pdf = (await svc.cardsPdf('t1', ['e1', 'e2'], '試験の会社'))!;
  assert.equal(Buffer.from(pdf.slice(0, 5)).toString(), '%PDF-');
});
