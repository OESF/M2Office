/**
 * @file ヘルプの記事「人事・給与」「給与・勤怠」（docs/help/start-hr.md・start-attendance.md）に載せる、画面の見本を撮る。
 *
 * 本物の画面の部品に、架空の会社（見本商事）の従業員だけを渡して撮る。API・データベース・AI には届かない（`/v1/` への要求は、すべてこの道具が答える）。
 * 勤怠の集計・シフトの案・給与・年度更新・期限は、本物の計算の部品で出す（手で書いた数が、本物の作りと食い違わないように）。
 * 画面の形や文言を変えたら、撮り直して図を新しくする。
 *
 * 使い方: 画面の開発サーバーを動かしたまま `npm run docs:help-shots`（この 2 本だけなら `node --import tsx tools/manual-shots/help-hr.mjs`。図の名前を並べれば、その図だけ撮る）
 *   SHOTS_URL で画面のアドレスを変えられる（既定 http://a.localhost:3104。`WEB_HTTPS=false WEB_PORT=3104 npm run dev -w packages/web`）
 */

import { createRequire } from 'node:module';
import {
  Law, LAW_BOOK, agreementAlerts, buildShiftBoard, buildTermsNotice, calcSlip, checkPlan, dayType, explainDiff, fiscalMonths, generatePlan, laborCalc, laborMonths, leaveBalance, periodOf, periodTotals, reviewRun, summarizeDay,
} from '../../packages/core/src/hr/index.ts';
import { buildDeadlines } from '../../packages/core/src/hr/calendar.ts';
import { hireProcedures, leaveProcedures } from '../../packages/core/src/hr/procedures.ts';
import { DEFAULT_HR_SETTINGS } from '../../packages/shared/src/index.ts';
import { GUTTER, ago, hide, json, marks, takeHelpShots, type } from './help.mjs';
import { mount } from './shots.mjs';

const QRCode = createRequire(new URL('../../packages/api/package.json', import.meta.url))('qrcode');
const TODAY = '2026-12-21';
const law = new Law(LAW_BOOK);
const wait = (ms) => `await new Promise((r) => setTimeout(r, ${ms}));`;

// ---- 会社と従業員 ----------------------------------------------------------------------------------

const PATTERNS = [{ id: 'early', name: '早番', start: '09:00', end: '15:00', breakMinutes: 45 }, { id: 'late', name: '遅番', start: '13:00', end: '19:00', breakMinutes: 45 }];
/** 日〜土と祝日（7）に要る人数。日曜は休み。 */
const NEEDS = [1, 2, 3, 4, 5, 6].flatMap((day) => [{ day, patternId: 'early', count: day === 6 ? 2 : 1 }, { day, patternId: 'late', count: 1 }]).concat({ day: 7, patternId: 'early', count: 0 });
const settings = {
  ...DEFAULT_HR_SETTINGS, enabled: true, office: { name: '見本商事株式会社', address: '東京都見本区見本町 1-2-3', form: 'corporation' }, health: { kind: 'kyokai', prefecture: '東京都' },
  payroll: { ...DEFAULT_HR_SETTINGS.payroll, avgMonthlyHours: 160 }, duties: { ...DEFAULT_HR_SETTINGS.duties, healthCheckMonth: 2 }, shift: { variable: false, special44: false, patterns: PATTERNS, needs: NEEDS },
  agreement: { ...DEFAULT_HR_SETTINGS.agreement, enabled: true }, terminal: { pinAllowed: true, badgeAllowed: true, badgePin: false }, notice: { ...DEFAULT_HR_SETTINGS.notice, raise: '毎年 4 月に見直します', bonus: '年 2 回（7 月・12 月）', severance: 'なし' },
};
const person = (n, name, kana, birthDate, hiredOn, employment, department, o = {}) => ({
  id: `e${n}`, code: `00${n}`, name, kana, birthDate, gender: '', address: '東京都見本区見本町 4-5-6', phone: '03-0000-0000', email: '', hiredOn, leftOn: null, leaveReason: '', employment, category: 'employee', department, title: '',
  userId: null, status: 'active', note: '', updatedAt: ago(5000), callName: '', photoAt: null, ...o,
});
const EMPLOYEES = [
  person(1, '鈴木 美咲', 'スズキ ミサキ', '1988-05-01', '2019-04-01', 'regular', '営業部', { title: '主任', email: 'suzuki@mihon.example', userId: 'u-suzuki', callName: 'みさきさん' }),
  person(2, '高橋 健', 'タカハシ ケン', '1992-09-12', '2021-10-01', 'regular', '総務部', { userId: 'u-takahashi' }),
  person(3, '森 健一', 'モリ ケンイチ', '1986-12-03', '2016-04-01', 'regular', '製造部', { title: '部長', userId: 'u-mori' }),
  person(4, '小川 さやか', 'オガワ サヤカ', '1995-02-20', '2024-06-01', 'part', '本店', { userId: 'u-ogawa' }),
  person(5, '石井 ゆり', 'イシイ ユリ', '1998-07-15', '2025-09-01', 'arbeit', '本店', { userId: 'u-ishii' }),
  person(6, '見本 太一', 'ミホン タイチ', '2003-03-30', '2026-02-02', 'arbeit', '本店'),
  person(7, '佐藤 陸', 'サトウ リク', '1999-11-08', '2026-12-16', 'regular', '営業部'),
];
const terms = (id, o) => ({
  id: `t-${id}`, employeeId: id, effectiveOn: '2026-04-01', contractStart: null, contractEnd: null, renewal: '', renewalLimit: '', probationUntil: null, weeklyHours: 40, weeklyDays: 5, startTime: '09:00', endTime: '18:00', breakMinutes: 60,
  wageType: 'monthly', wageAmount: 0, allowances: [], workplace: '本社', work: '', workplaceScope: '', workScope: '', socialInsurance: true, employmentInsurance: true, schedule: 'fixed', createdAt: ago(9000), ...o,
});
const SHOP = { wageType: 'hourly', weeklyHours: 21, weeklyDays: 4, startTime: '', endTime: '', breakMinutes: null, workplace: '本店', work: '接客とレジ', socialInsurance: false, schedule: 'shift' };
const TERMS = new Map([
  ['e1', [terms('e1', { wageAmount: 320000, allowances: [{ name: '役職手当', amount: 20000 }], work: '営業' }), terms('e1', { id: 't-e1-old', effectiveOn: '2025-04-01', wageAmount: 300000, allowances: [{ name: '役職手当', amount: 20000 }], work: '営業' })]],
  ['e2', [terms('e2', { wageAmount: 265000, work: '総務と経理' })]], ['e3', [terms('e3', { wageAmount: 350000, allowances: [{ name: '役職手当', amount: 30000 }], work: '製造の管理' })]],
  ['e4', [terms('e4', { ...SHOP, wageAmount: 1300 })]], ['e5', [terms('e5', { ...SHOP, wageAmount: 1300 })]], ['e6', [terms('e6', { ...SHOP, wageAmount: 1250, weeklyDays: 4, weeklyHours: 21 })]],
  ['e7', [terms('e7', { effectiveOn: '2026-12-16', wageAmount: 240000, work: '営業' })]],
]);
const nowTerms = (id) => TERMS.get(id)[0];
const tasks = hireProcedures({ ...EMPLOYEES[6], socialInsurance: true, employmentInsurance: true }, settings)
  .map((t, i) => ({ id: `task${i}`, employeeId: 'e7', employeeName: '佐藤 陸', kind: 'hire', code: t.code, title: t.title, dueOn: t.dueOn, doneAt: null, doneBy: null }));
/** 退職した人の手続き（退職を記録した後の、小川 さやかの画面）。 */
const leaveTasks = [
  ...leaveProcedures({ ...EMPLOYEES[3], leftOn: '2026-12-31', socialInsurance: true, employmentInsurance: true }, settings).map((t) => ({ code: t.code, title: t.title, dueOn: t.dueOn })),
  { code: 'stop-login', title: 'M2Office の利用を止める', dueOn: '2027-01-01' },
].sort((a, b) => String(a.dueOn).localeCompare(String(b.dueOn))).map((t, i) => ({ id: `leave${i}`, employeeId: 'e4', employeeName: '小川 さやか', kind: 'leave', doneAt: null, doneBy: null, ...t }));
const listed = EMPLOYEES.map((e) => { const t = nowTerms(e.id); return { ...e, current: { wageType: t.wageType, wageAmount: t.wageAmount, weeklyHours: t.weeklyHours, socialInsurance: t.socialInsurance, employmentInsurance: t.employmentInsurance }, openTasks: e.id === 'e7' ? tasks.length : 0 }; });

// ---- シフト ----------------------------------------------------------------------------------------

const daysOf = (p) => { const out = []; for (let d = p.start; d <= p.end; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) out.push(d); return out; };
const NEXT = periodOf('2027-01', 31);
const shopMembers = ['e4', 'e5', 'e6'].map((id) => { const e = EMPLOYEES.find((x) => x.id === id), t = nowTerms(id); return { employeeId: id, name: e.name, weeklyDays: t.weeklyDays, weeklyHours: t.weeklyHours, hiredOn: e.hiredOn, leftOn: null }; });
const WISHES = [['e4', '2027-01-09'], ['e4', '2027-01-18'], ['e5', '2027-01-12'], ['e6', '2027-01-22'], ['e6', '2027-01-23']];
const planInput = { days: daysOf(NEXT), members: shopMembers, settings: settings.shift, requests: new Set(WISHES.map((w) => w.join('|'))), weekStart: 0 };
const shifts = generatePlan(planInput);
const minutes = (s) => (s.patternId ? 315 : 0);
const shiftView = {
  period: NEXT, plan: { periodStart: NEXT.start, periodEnd: NEXT.end, status: 'draft', generatedAt: ago(10), publishedAt: null }, shifts, requests: WISHES.map(([employeeId, date]) => ({ employeeId, date, note: '' })), settings: settings.shift,
  members: shopMembers.map((m) => ({ employeeId: m.employeeId, name: m.name, weeklyDays: m.weeklyDays, weeklyHours: m.weeklyHours, scheduledMinutes: shifts.filter((s) => s.employeeId === m.employeeId).reduce((n, s) => n + minutes(s), 0), capMinutes: null })),
  issues: checkPlan(planInput, shifts),
};
const board = (date) => buildShiftBoard([{ date, status: 'draft', shifts: shifts.filter((s) => s.date === date), members: shopMembers, settings: settings.shift }]);
/** 日ごとの表に出す日: 2 人が入っていて、まだ 1 人足りない日。 */
const BOARD_DAY = planInput.days.find((d) => shifts.filter((s) => s.date === d && s.patternId).length === 2 && shiftView.issues.some((i) => i.date === d)) ?? '2027-01-09';
const workSystems = { annual: settings.annual, flex: settings.flex, terminal: settings.terminal, terminals: [{ id: 'tm1', name: '本店の入口', lastSeenAt: ago(3), registeredAt: ago(50_000) }] };

// ---- 勤怠と有給 ------------------------------------------------------------------------------------

const DEC = periodOf('2026-12', 31);
const at = (date, time) => new Date(`${date}T${time}:00+09:00`).toISOString();
/** 人と日ごとの打刻。決めたとおりに少しずつずらす（乱数は使わない）。 */
const OUT = { e1: ['18:04', '19:32', '18:01', '20:10', '18:35'], e2: ['18:02', '18:20', '18:05', '18:00', '18:48'], e3: ['20:40', '21:30', '20:15', '22:20', '21:05'] };
const LEAVE = { e1: ['2026-12-11'], e2: ['2026-12-04'] };
function attendance(id, period = DEC) {
  const n = Number(id.slice(1));
  return daysOf(period).filter((d) => d >= EMPLOYEES[n - 1].hiredOn).map((date) => {
    const kind = dayType(date, settings.work), day = Number(date.slice(8)), off = (LEAVE[id] ?? []).includes(date), punches = [];
    if (kind === 'workday' && date <= TODAY && !off) {
      const p = (k, t) => punches.push({ id: `${id}${date}${k}`, employeeId: id, kind: k, at: at(date, t), source: 'mobile' });
      p('in', `08:${50 + ((day * n) % 9)}`);
      if (date < TODAY) { p('break_start', '12:00'); p('break_end', '13:00'); if (!(id === 'e2' && date === '2026-12-15')) p('out', (OUT[id] ?? OUT.e2)[(day * 3 + n) % 5]); }
    }
    return summarizeDay(date, punches, kind, { start: '09:00', end: '18:00', breakMinutes: 60 }, off ? 1 : 0, TODAY);
  });
}
const DAYS = new Map(['e1', 'e2', 'e3', 'e7'].map((id) => [id, attendance(id)]));
const shopTotals = (workDays) => ({ workDays, workMinutes: workDays * 315, overtimeMinutes: 0, weeklyOvertimeMinutes: 0, extraMinutes: 0, nightMinutes: 0, holidayMinutes: 0, over60Minutes: 0, lateMinutes: 0, earlyMinutes: 0, leaveDays: 0, missingDays: 0 });
const totalsOf = (id) => (DAYS.has(id) ? periodTotals(DAYS.get(id), DEC, 0) : shopTotals({ e4: 12, e5: 11, e6: 8 }[id]));
const attRows = EMPLOYEES.map((e) => { const t = totalsOf(e.id); return { employeeId: e.id, name: e.name, totals: t, issues: (DAYS.get(e.id) ?? []).filter((d) => d.issues.length > 0 && d.date < TODAY).length, alerts: agreementAlerts([{ label: DEC.label, totals: t }], settings.agreement).map((a) => a.text) }; });
const GRANTS = { e1: [['2025-10-01', 20], ['2026-10-01', 20]], e2: [['2025-04-01', 12], ['2026-04-01', 14]], e3: [['2025-10-01', 20], ['2026-10-01', 20]], e4: [['2025-12-01', 8], ['2026-12-01', 9]], e5: [['2026-03-01', 7]], e6: [['2026-08-02', 5]], e7: [] };
const TAKES = { e1: ['2026-05-07', '2026-08-13', '2026-08-14', '2026-10-16', '2026-12-11', '2026-12-28'], e2: ['2026-07-21', '2026-12-04'], e3: ['2026-08-13', '2026-11-02'], e4: ['2026-08-15'], e5: ['2026-10-10'], e6: [], e7: [] };
const leaveOf = (id) => {
  const takes = TAKES[id].map((date, i) => ({ id: `${id}-t${i}`, employeeId: id, date, days: 1, status: 'taken', source: 'screen' }));
  const grants = GRANTS[id].map(([grantedOn, days], i) => ({ id: `${id}-g${i}`, employeeId: id, grantedOn, days, expiresOn: `${Number(grantedOn.slice(0, 4)) + 2}${grantedOn.slice(4)}`, basis: 'auto', note: '' }));
  return { balance: leaveBalance(grants, takes, TODAY), takes };
};

// ---- 給与 ------------------------------------------------------------------------------------------

const STAFF = ['e1', 'e2', 'e3', 'e4', 'e5', 'e6'];
const STANDARD = { e1: 340000, e2: 260000, e3: 380000 };
const DEPENDENTS = { e1: 1, e3: 2 };
const profileOf = (id) => ({
  employeeId: id, taxColumn: 'ko', dependents: DEPENDENTS[id] ?? 0, residentTax: [{ fiscalYear: 2026, municipality: '見本市', june: { e1: 14900, e3: 18200 }[id] ?? 9800, monthly: { e1: 14200, e3: 17800 }[id] ?? 9100 }],
  commute: { means: '電車', monthly: 9800, taxFree: 9800 }, bank: { bank: '見本銀行', bankCode: '0000', branch: '駅前', branchCode: '001', type: '普通', number: '0000000', holder: EMPLOYEES.find((e) => e.id === id).kana },
  payslipConsentAt: id === 'e6' ? null : ago(90_000), insurance: { number: id.slice(1), overtimeEstimate: 0 },
});
const work = (o) => ({ ...shopTotals(20), workMinutes: 9600, ...o });
const TOTALS = {
  '2026-12': { e1: work({ workMinutes: 10320, overtimeMinutes: 720 }), e2: work({ workMinutes: 9780, overtimeMinutes: 180 }), e3: work({ workMinutes: 11100, overtimeMinutes: 1500, nightMinutes: 40 }), e4: shopTotals(17), e5: shopTotals(16), e6: shopTotals(12) },
  '2026-11': { e1: work({ workMinutes: 9900, overtimeMinutes: 300 }), e2: work({ workMinutes: 9720, overtimeMinutes: 120 }), e3: work({ workMinutes: 10800, overtimeMinutes: 1200 }), e4: shopTotals(18), e5: shopTotals(16), e6: shopTotals(12) },
};
const RUN_DATES = { '2026-12': ['2026-12-25', '2026-11-01', '2026-11-30'], '2026-11': ['2026-11-25', '2026-10-01', '2026-10-31'] };
function slipsOf(payMonth, runId) {
  const [payDate, , periodEnd] = RUN_DATES[payMonth];
  return STAFF.map((id) => {
    const employee = EMPLOYEES.find((e) => e.id === id), r = calcSlip({ employee, terms: nowTerms(id), profile: profileOf(id), standardPay: STANDARD[id] ?? null, totals: TOTALS[payMonth][id], days: [], settings, payMonth, payDate, periodEnd, law });
    return { id: `${runId}-${id}`, runId, employeeId: id, employeeName: employee.name, gross: r.gross, deductions: r.deductions, net: r.net, lines: r.lines, warnings: r.warnings };
  });
}
const PREVIOUS = slipsOf('2026-11', 'pr11');
const SLIPS = slipsOf('2026-12', 'pr12');
const byId = (list) => new Map(list.map((s) => [s.employeeId, s]));
const CHECKS = reviewRun({
  payMonth: '2026-12', premiumMonth: '2026-11', slips: SLIPS, previous: byId(PREVIOUS), employees: new Map(EMPLOYEES.map((e) => [e.id, e])), profiles: new Map(STAFF.map((id) => [id, profileOf(id)])),
  family: new Map(), terms: TERMS, attendanceClosed: true, periodLabel: '2026 年 11 月分', periodEnd: '2026-11-30', unverified: false,
});
const run = (id, kind, o = {}) => ({ id, kind, payMonth: '2026-12', payDate: '2026-12-25', periodStart: '2026-11-01', periodEnd: '2026-11-30', status: 'draft', law: {}, warnings: [], calculatedAt: ago(12), checks: [], ...o });
const MONTHLY = { run: run('pr12', 'monthly', { checks: CHECKS }), slips: SLIPS, blockers: [], canConfirm: true, adjustments: [] };
const BONUS_AMOUNTS = { e1: 480000, e2: 350000, e3: 620000, e4: 30000, e5: 30000, e6: 0 };
const amountOf = (s, codes) => s.lines.filter((l) => codes.includes(l.code)).reduce((n, l) => n + l.amount, 0);
/** 今の表計算の給与と比べる（2 人目の住民税だけ、今の表が違う）。 */
const compare = {
  columns: [], unmatched: [], missing: [],
  rows: SLIPS.slice(0, 3).map((s) => ({ employeeId: s.employeeId, name: s.employeeName, items: [['総支給', s.gross], ['社会保険', amountOf(s, ['health', 'child', 'pension'])], ['所得税', amountOf(s, ['income-tax'])], ['住民税', amountOf(s, ['resident-tax'])], ['差引支給', s.net]]
    .map(([label, ours]) => { const off = s.employeeId === 'e2' ? { 住民税: 400, 差引支給: -400 }[label] ?? 0 : 0; return { label, ours, theirs: ours + off, diff: off ? -off : 0 }; }) })),
};

// ---- 社会保険・年度更新・年末調整・期限 ----------------------------------------------------------------

const grade = (amount, g) => ({ amount, grade: g, pensionAmount: amount, pensionGrade: g - 3 });
const social = {
  year: 2026, rules: null, specificOffice: { value: false, auto: true, insured: 4, size: 51 },
  changes: [{
    employeeId: 'e1', name: '鈴木 美咲', kind: 'change', applyMonth: '2026-07', direction: 'up', average: 379800, adjustedAverage: 379800, before: grade(340000, 24), after: grade(380000, 26), notes: [], excluded: null, filedAt: null,
    months: [['2026-04', 30, 372400], ['2026-05', 31, 381200], ['2026-06', 30, 385800]].map(([month, baseDays, pay]) => ({ month, baseDays, pay, retro: 0, counted: true })),
  }],
  events: [{ employeeId: 'e7', name: '佐藤 陸', kind: 'acquire', date: '2026-12-16', dueOn: '2026-12-20', cause: '入社', pay: 249800, grade: grade(240000, 19), notes: [], required: true, filedAt: null }],
  regular: [['e2', '高橋 健', 278300, grade(260000, 20), grade(280000, 21)], ['e3', '森 健一', 392600, grade(380000, 26), grade(380000, 26)]].map(([employeeId, name, avg, before, after]) => ({
    employeeId, name, kind: 'regular', applyMonth: '2026-09', average: avg, adjustedAverage: avg, before, after, notes: [], excluded: null, filedAt: '2026-07-06T01:00:00Z', months: [['2026-04', 30, avg - 1200], ['2026-05', 31, avg], ['2026-06', 30, avg + 1200]].map(([month, baseDays, pay]) => ({ month, baseDays, pay, retro: 0, counted: true })),
  })),
  eligibility: [{ employeeId: 'e4', name: '小川 さやか', social: { should: false, reason: '週 21 時間（特定適用事業所ではない）' }, employment: { should: true, reason: '週 20 時間以上' }, current: { social: false, employment: true } }],
};
const laborInput = {
  law, year: 2026, settings: { ...settings.labor, number: '' }, employees: new Map(EMPLOYEES.map((e) => [e.id, e])), termsAt: (id) => nowTerms(id), confirmedMonths: new Set(fiscalMonths(2025).slice(2)),
  slips: fiscalMonths(2025).slice(2).flatMap((m) => ['e1', 'e2', 'e3', 'e4'].map((id) => ({ slip: PREVIOUS.find((s) => s.employeeId === id), run: { kind: 'monthly', payDate: `${m}-25`, periodEnd: `${m}-28` } }))),
  data: { supplements: Object.fromEntries(fiscalMonths(2025).slice(0, 2).map((m) => [m, { workers: 4, wages: 1140000, insured: 4, insuredWages: 1140000 }])), declaredEstimate: 230000, estimateWages: null },
};
const labor = (() => { const months = laborMonths(laborInput), r = laborCalc(laborInput, months); if (r.error) throw new Error(r.error); return { year: 2026, period: { from: '2025-04-01', to: '2026-03-31' }, estimatePeriod: { from: '2026-04-01', to: '2027-03-31' }, months, missing: [], data: laborInput.data, result: r.result, tables: r.tables.map((t) => ({ ...t, reviewed: true })), error: null, notes: r.notes, filedAt: null }; })();
const DECLARATION = {
  year: 2026, self: { otherIncome: 0, disability: 'none', widow: 'none', workingStudent: false }, spouse: { name: '鈴木 大輔', relation: '配偶者', birthDate: '1986-08-20', incomeEstimate: 400000, disability: 'none', cohabiting: true }, dependents: [],
  insurance: { lifeNewGeneral: 84000, lifeOldGeneral: 0, lifeNewCare: 32000, lifeNewPension: 0, lifeOldPension: 0, earthquake: 18000, oldLongTerm: 0, social: 0, smallBusiness: 0 }, housingCredit: 0, previousJob: null,
};
const yea = {
  decemberConfirmed: true, runs: [],
  rows: [['e1', ago(9000), ago(4000), []], ['e2', ago(8000), null, []], ['e3', ago(7500), null, ['配偶者の所得の見積もりが要件を超えています']], ['e4', null, null, []], ['e5', null, null, []]]
    .map(([employeeId, submittedAt, checkedAt, problems]) => ({ employeeId, name: EMPLOYEES.find((e) => e.id === employeeId).name, target: true, reason: null, submittedAt, checkedAt, problems })),
};
const deadlines = buildDeadlines({
  today: TODAY, days: 90, settings, employees: EMPLOYEES, terms: new Map(EMPLOYEES.map((e) => [e.id, nowTerms(e.id)])), tasks, obligations: [{ employeeId: 'e2', name: '高橋 健', deadline: '2027-03-31', taken: 2, required: 5 }],
  payments: [{ month: '2026-12', people: STAFF.length, taxable: SLIPS.reduce((n, s) => n + s.gross, 0), gross: SLIPS.reduce((n, s) => n + s.gross, 0), tax: SLIPS.reduce((n, s) => n + amountOf(s, ['income-tax']), 0), resident: SLIPS.reduce((n, s) => n + amountOf(s, ['resident-tax']), 0) }],
});

// ---- 本人の画面 -------------------------------------------------------------------------------------

const myShift = shifts.filter((s) => s.employeeId === 'e4');
const FEB = periodOf('2027-02', 31);
const mySlips = [['pr12-e1', '2026-12', SLIPS[0]], ['pr11-e1', '2026-11', PREVIOUS[0]]].map(([id, payMonth, s]) => ({ id, payMonth, payDate: RUN_DATES[payMonth][0], kind: 'monthly', gross: s.gross, deductions: s.deductions, net: s.net }));
const mine = (id) => {
  const e = EMPLOYEES.find((x) => x.id === id), days = DAYS.get(id) ?? [], { balance, takes } = leaveOf(id);
  return { employee: { id, name: e.name, hiredOn: e.hiredOn }, state: { state: 'working', since: at(TODAY, '08:54') }, period: DEC, days, totals: totalsOf(id), today: TODAY, leave: { ...balance, takes }, halfDay: true, closed: false, pinAllowed: true, badge: { issued: true, pin: false, callName: e.callName, defaultCallName: '鈴木さん' } };
};
const qr = await QRCode.toString('https://m2office.example/', { type: 'svg', margin: 2 });

/** 画面からの要求への答え。`scene.me` は「給与・勤怠」を開いている人、`scene.shop` はシフトの人の見本か。 */
const answerFor = (scene) => ({ path, method }) => {
  const [p, query = ''] = path.replace(/^\/v1/, '').split('?'), q = new URLSearchParams(query), id = decodeURIComponent(p.split('/').at(-1));
  // 本人
  if (p === '/me/hr') return json(mine(scene.me ?? 'e1'));
  if (p === '/me/hr/payslips') return json({ consentAt: scene.noConsent ? null : ago(90_000), slips: mySlips });
  if (p.startsWith('/me/hr/payslips/')) return json({ slip: { ...SLIPS[0], id: 'pr12-e1', run: { payMonth: '2026-12', payDate: '2026-12-25', periodStart: '2026-11-01', periodEnd: '2026-11-30' } }, diff: explainDiff(SLIPS[0], PREVIOUS[0]), previousNet: PREVIOUS[0].net });
  if (p === '/me/hr/badge.svg') return { type: 'image/svg+xml', body: qr };
  if (p === '/me/hr/yea') return json({ declaration: { employeeId: 'e1', year: 2026, data: DECLARATION, submittedAt: null, checkedAt: null }, target: true, reason: null, canEdit: true, result: null, problems: [] });
  if (p === '/me/hr/shifts') return json(scene.shop ? { patterns: PATTERNS, periods: [{ period: NEXT, published: true, shifts: myShift, requests: [], canRequest: false }, { period: FEB, published: false, shifts: [], requests: ['2027-02-11', '2027-02-20'], canRequest: true }] } : { patterns: [], periods: [] });
  // 担当者
  if (p === '/hr/employees') return json({ employees: listed, tasks, settings });
  if (p === '/hr/rule-terms') return json({ check: scene.rules ? { items: [{ key: 'k1', employeeId: 'e6', name: '見本 太一', label: '休憩', have: '30 分', rule: '45 分' }], unknown: [], notCompared: ['手当', '賞与', '退職手当'] } : null });
  if (p === '/hr/badges') return json({ allowed: true, pin: true, badges: EMPLOYEES.map((e) => ({ employeeId: e.id, issuedAt: ago(20_000) })) });
  if (p === '/hr/users') return json({ users: [{ id: 'u-suzuki', name: '鈴木 美咲', email: 'suzuki@mihon.example' }] });
  if (p.endsWith('/terms-notice')) return json({ notice: buildTermsNotice({ employee: EMPLOYEES[6], terms: nowTerms('e7'), settings, notice: settings.notice, company: settings.office.name, issuedOn: TODAY }), texts: settings.notice });
  if (/^\/hr\/employees\/[^/]+$/.test(p)) return json({ employee: EMPLOYEES.find((e) => e.id === id), terms: TERMS.get(id), tasks: (scene.left ? leaveTasks : tasks).filter((t) => t.employeeId === id), projects: [] });
  if (p === '/hr/calendar') return json({ items: deadlines });
  if (p === '/hr/attendance') return json({ period: DEC, rows: attRows, close: null });
  if (p.startsWith('/hr/attendance/')) return json({ employee: { id, name: '' }, period: DEC, days: DAYS.get(id).filter((d) => d.date >= '2026-12-14' && d.date <= '2026-12-18'), totals: totalsOf(id) });
  if (p === '/hr/shifts/board') return json(board(q.get('date')));
  if (p === '/hr/shifts') return json(shiftView);
  if (p === '/hr/work-systems') return json(workSystems);
  if (p === '/hr/leave') return json({ rows: EMPLOYEES.slice(0, 6).map((e) => ({ employeeId: e.id, name: e.name, lowAttendance: null, ...leaveOf(e.id) })) });
  if (p === '/hr/payroll/runs') return json({ runs: scene.kind === 'bonus' ? [] : [MONTHLY.run, ...(scene.trial ? [run('prt', 'trial')] : [])], schedule: { payDate: '2026-12-25', period: { start: '2026-11-01', end: '2026-11-30', label: '2026 年 11 月分' } } });
  if (p === '/hr/payroll/runs/prt') return json({ run: run('prt', 'trial', { compare }), slips: [], blockers: [], canConfirm: false, adjustments: [] });
  if (p.startsWith('/hr/payroll/runs/')) return json(MONTHLY);
  if (p === '/hr/payroll/bonus') return json({ plan: { payMonth: '2026-12', payDate: '2026-12-10', longPeriod: false, amounts: BONUS_AMOUNTS, saved: false }, employees: STAFF.map((x) => ({ id: x, name: EMPLOYEES.find((e) => e.id === x).name })) });
  if (p.startsWith('/hr/payroll/employees/')) return json({ profile: profileOf(id), standardPays: [{ id: 'sp', employeeId: id, fromMonth: '2026-09', amount: STANDARD[id] ?? 240000, kind: 'regular' }], family: [{ id: 'f1', employeeId: id, name: '鈴木 陽菜', relation: '子', birthDate: '2015-06-10', cohabiting: true, incomeEstimate: 0, dependent: true }] });
  if (p === '/hr/social') return json(social);
  if (p === '/hr/labor-insurance') return json(labor);
  if (p === '/hr/yea') return json(yea);
  if (p.startsWith('/hr/yea/')) return json({ declaration: { employeeId: id, year: 2026, data: DECLARATION, submittedAt: ago(8000), checkedAt: null } });
  return method === 'GET' ? json({}) : json({ ok: true });
};

// ---- 図 --------------------------------------------------------------------------------------------

const WIDE = { width: 940 };
const hr = (id = null) => mount('人事・給与', '/src/Hr.tsx', 'Hr', null, { employeeId: id }, ['onOpen']);
const me = mount('給与・勤怠', '/src/MyAttendance.tsx', 'MyAttendance', null);
const tab = (name) => [GUTTER, `click('${name}', '.hr-tabs button')`, wait(700)];
/** 従業員の画面の、題で始まる区画だけを残す。 */
const panel = (title) => `for (const c of document.querySelectorAll('.hr > .card, .hr > .row, .hr > nav')) if (!c.textContent.trim().startsWith('${title}') && !c.classList.contains('hr-head')) c.style.display = 'none';`;
/** 本人の画面の、いる区画だけを残す。 */
const only = (...sels) => `for (const c of document.querySelectorAll('.myhr > *')) if (!c.matches('${sels.join(', ')}')) c.style.display = 'none';`;

const SHOTS = [
  ['hr-ledger', hr(), [GUTTER, marks([[1, '.hr-tabs'], [2, '.hr-toolbar'], [3, '.hr-tasks'], [4, '.hr-table .link', '鈴木'], [5, '.hr-table .badge', '手続き', 'after']])], WIDE],
  ['hr-new', hr(), [GUTTER, "click('従業員を追加')", type('input[aria-label="氏名"]', '佐藤 陸'), type('input[aria-label="ふりがな"]', 'サトウ リク'), hide('.hr-tasks', '.table-scroll', 'label.check.small:not(.hr-panel *)'), "for (const c of document.querySelectorAll('.hr-panel')) if (c.textContent.startsWith('済んで')) c.style.display = 'none'",
    marks([[1, 'input[aria-label="氏名"]'], [2, '.hr-panel button', '登録']])], WIDE],
  ['hr-employee', hr('e1'), [GUTTER, wait(900), "[...document.querySelectorAll('.hr > .card')].slice(2).forEach((c) => { c.style.display = 'none'; }); [...document.querySelectorAll('.hr > .row')].slice(1).forEach((c) => { c.style.display = 'none'; })",
    marks([[1, '.hr-photo-actions button', '写真を選ぶ', 'top'], [2, '.hr > .card'], [3, 'input[aria-label="呼び名"]', '', 'bottom'], [4, 'select[aria-label="結び付ける利用者"]', '', 'bottom']])], WIDE],
  ['hr-terms', hr('e1'), [GUTTER, panel('雇用条件'), marks([[1, 'button', '条件を変える', 'top'], [2, 'tbody tr:nth-child(1)'], [3, 'tbody tr:nth-child(2)']])], WIDE],
  ['hr-notice', hr('e7'), [GUTTER, "[...document.querySelectorAll('.hr-panel')].find((x) => x.textContent.startsWith('労働条件通知書')).querySelector('button').click()", wait(600), panel('労働条件通知書'), marks([[1, '.hr-panel p', '足りない事項'], [2, '.hr-notice-field'], [3, 'button', 'PDF をダウンロード']])], WIDE],
  ['hr-profile', hr('e1'), [GUTTER, panel('給与の情報'), marks([[1, 'select[aria-label="税の区分"]'], [2, '.hr-panel *', '住民税'], [3, '.hr-panel *', '振込'], [4, 'span', '標準報酬月額'], [5, 'li', '鈴木 陽菜']])], WIDE],
  ['hr-left', hr('e4'), [GUTTER, wait(600), panel('手続き'), marks([[1, '.hr-tasks li', 'M2Office の利用を止める'], [2, 'button', '止めない', 'top']])], WIDE, { left: true }],
  ['hr-rule-terms', hr(), [GUTTER, hide('.hr-tasks', '.hr-toolbar', '.table-scroll', 'label.check.small'), "for (const c of document.querySelectorAll('.hr-panel')) if (c.textContent.startsWith('済んで')) c.style.display = 'none'", marks([[1, '.hr-terms li'], [2, '.hr-terms button', 'このままにする', 'bottom']])], WIDE, { rules: true }],
  ['hr-calendar', hr(), [...tab('期限'), "[...document.querySelectorAll('.hr-calendar tr')].slice(10).forEach((x) => x.remove())", marks([[1, 'tbody tr'], [2, '.hr-calendar .muted', '所得税徴収高計算書', 'left']])], WIDE],
  ['hr-attendance', hr(), [...tab('勤怠'), "click('高橋 健', '.hr-table .link')", wait(600), marks([[1, '.hr-table .link', '高橋 健'], [2, '.hr-days button', '直す', 'top'], [3, '.hr-table div.error'], [4, '.hr-toolbar button', '締める', 'left'], [5, '.hr-toolbar button', '出勤簿', 'top']])], WIDE],
  ['hr-shift-settings', hr(), [...tab('シフト'), "click('勤務の型と要る人数')", hide('.shift-issues', '.shift-grid', '.hr > .small.muted'), marks([[1, 'details input[aria-label="型の名前"]'], [2, 'details table'], [3, 'details label', '1 か月単位']])], WIDE],
  ['hr-shift', hr(), [...tab('シフト'), marks([[1, '.shift-mode'], [2, '.hr-toolbar button', '案を作り直す', 'top'], [3, '.shift-issues'], [4, '.shift-grid td.wish', '', 'middle'], [5, '.hr-toolbar button', '公開する', 'top']])], WIDE],
  ['hr-shift-day', hr(), [...tab('シフト'), "click('日ごと')", wait(700), type('input[type="date"]', BOARD_DAY), wait(700), marks([[1, '.shift-board-bar', '', 'middle'], [2, '.shift-board-count'], [3, '.shift-pdf', '', 'bottom']])], WIDE],
  ['hr-terminal', hr(), [...tab('シフト'), "click('1 年単位の変形労働時間制・フレックスタイム制・打刻の端末')", hide('.shift-issues', '.shift-grid', '.hr > .small.muted'), marks([[1, 'details[open] label', '打刻の端末で'], [2, 'details[open] label', '受付の端末で', 'bottom'], [3, 'details[open] li', '', 'left'], [4, 'input[aria-label="端末に出ている番号"]']])], WIDE],
  ['hr-leave', hr(), [...tab('有給'), marks([[1, 'th', '残り', 'top'], [2, 'th', '使える付与', 'top'], [3, 'th', '取得義務', 'top'], [4, '.leave-table button', '有給を入れる', 'top'], [5, '.hr-toolbar button', '管理簿', 'top']])], WIDE],
  ['hr-payroll', hr(), [...tab('給与'), wait(600), marks([[1, '.hr-toolbar'], [2, '.hr-toolbar button', '計算し直す', 'top'], [3, 'button', '確定する'], [4, '.pay-checks'], [5, '.pay-table .link', '鈴木']])], WIDE],
  ['hr-slip', hr(), [...tab('給与'), wait(600), "click('鈴木 美咲', '.pay-table button')", wait(400), "document.querySelectorAll('.pay-checks').forEach((x) => x.remove()); document.querySelectorAll('.hr-toolbar').forEach((x) => { x.style.display = 'none'; }); [...document.querySelectorAll('.pay-table .hr-table > tbody > tr')].slice(2).forEach((x) => x.remove())",
    marks([[1, '.pay-slip tr:nth-child(3)'], [2, '.hr select'], [3, 'button', '台帳と給与の情報を開く']])], WIDE],
  ['hr-bonus', hr(), [...tab('給与'), "click('賞与', '.seg button')", wait(700), marks([[1, 'label', '支払日'], [2, '.hr-bonus'], [3, 'button', '保存して計算する', 'bottom']])], WIDE, { kind: 'bonus' }],
  ['hr-trial', hr(), [...tab('給与'), wait(700), "document.querySelectorAll('.pay-checks, .hr-toolbar:not(:first-child)').forEach((x) => { if (!x.textContent.includes('今の明細')) x.remove(); }); document.querySelectorAll('.pay-table').forEach((x) => { if (!x.closest('.pay-trial')) x.remove(); }); document.querySelectorAll('.hr > p.small.muted').forEach((x) => x.remove())",
    marks([[1, 'button', '今の明細と試しに比べる', 'bottom'], [2, '.pay-diff', '', 'left']])], WIDE, { trial: true }],
  ['hr-social', hr(), [...tab('社会保険'), marks([[1, 'h3', '随時改定'], [2, 'button', '月額変更届', 'top'], [3, 'h3', '資格の取得'], [4, 'h3', '定時決定'], [5, 'h3', '加入の判定']])], WIDE],
  ['hr-labor', hr(), [...tab('年度更新'), marks([[1, '.social-table tbody tr'], [2, '.hr-toolbar label', '前の年に'], [3, '.hr-table td', '確定保険料'], [4, 'button', '申告書の下書き', 'bottom']])], WIDE],
  ['hr-yea', hr(), [...tab('年末調整'), marks([[1, 'button', '申告を頼む', 'left'], [2, '.hr-table .link', '高橋'], [3, '.hr-toolbar button', '計算する', 'top'], [5, '.hr-table button', '源泉徴収票をダウンロード', 'top']])], WIDE],
  ['att-punch', me, [only('.myhr-punch', '.myhr-nav', '.myhr-totals', '.table-scroll'), "[...document.querySelectorAll('.myhr-days tbody tr')].slice(8).forEach((x) => x.remove())", marks([[1, '.myhr-punch .btn'], [2, '.myhr-totals'], [3, '.myhr-days button', '直す', 'left']])]],
  ['att-fix', me, [only('.myhr-nav', '.table-scroll'), "[...document.querySelectorAll('.myhr-days tbody tr')].find((x) => x.textContent.startsWith('12/18')).querySelector('button').click()", "[...document.querySelectorAll('.myhr-days tbody tr')].slice(6).forEach((x) => x.remove())", marks([[1, '.myhr-days tr', '12/18'], [2, '.myhr-days button', '保存', 'bottom']])]],
  ['att-slips', me, ["click('2026 年 12 月支給', '.myhr-slips .link')", wait(600), only('.myhr-slips'), marks([[1, '.myhr-slips .link', '2026 年 12 月'], [2, '.pay-slip p'], [3, 'button', 'PDF をダウンロード'], [4, 'button', '画面での受け取りをやめる', 'left']])]],
  ['att-yea', me, ["click('申告する', '.myhr-yea button')", wait(400), only('.myhr-yea'), marks([[1, 'button', '控除証明書を撮って入れる', 'after'], [2, '.yea-form h4', '配偶者'], [3, '.yea-form button', '出す', 'after']])]],
  ['att-shifts', me, [only('.myhr-shifts'), marks([[1, '.myhr-shifts strong', 'シフト 2027 年 1 月'], [2, '.myhr-shifts strong', 'シフト 2027 年 2 月']])], undefined, { me: 'e4', shop: true }],
  ['att-badge', me, ["click('QR を出す')", wait(500), hide('.myhr > *:not(.myhr-badge)'), marks([[1, '.myhr-badge input'], [2, '.myhr-badge-qr']])]],
  ['att-leave', me, [only('.myhr-leave'), type('input[aria-label="休む日"]', '2027-01-15'), marks([[1, '.myhr-leave strong'], [2, 'button', '有給を取る', 'after'], [3, '.myhr-leave li']])]],
];
const names = process.argv.slice(2);
for (const [name, screen, steps, full, scene = {}] of SHOTS) if (names.length === 0 || names.includes(name)) await takeHelpShots(answerFor(scene), [[name, screen, steps, full]]);
