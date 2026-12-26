/**
 * @file プロジェクト管理の図を撮る 2 つの道具（`projects.mjs` はマニュアル、`help-office.mjs` はヘルプ）で使う、架空のプロジェクト（新しいお店の準備）。
 */

/** 画面の中の時計（2026 年 12 月 21 日 月曜の朝 9 時半）。 */
export const NOW = '2026-12-21T00:30:00Z';
const ME = { id: 'u1', name: '田中 一郎' };
const SUZUKI = { id: 'u2', name: '鈴木 美咲' };
const TAKAHASHI = { id: 'u3', name: '高橋 健' };
const USERS = [ME, SUZUKI, TAKAHASHI];
const AT = '2026-12-01T00:00:00Z';

const project = {
  id: 'p1', name: '新しいお店の準備', purpose: '駅前の人通りを取り込み、売上を 2 割増やす', doneWhen: ['お店が開いて、最初のお客様を迎えられる'], dueOn: '2027-04-01',
  priorities: '費用は 300 万円まで。開店日は動かさない', ownerId: ME.id, status: 'active', visibility: 'company', meetingKeys: ['2 号店'],
  summary: '内装の設計が今週の山場です。看板のデザインが 2 営業日遅れていますが、開店日には響きません。', summaryAt: NOW,
  weeklyOff: false, chatSpace: '', weeklyOn: null, weeklyProgress: 18, retroAt: null, lessonId: null, sourceKind: '', sourceId: '', sourceTitle: '',
  consultId: null, consultDone: false, createdBy: ME.id, createdAt: AT, updatedAt: NOW,
};

const PARTNERS = [
  { id: 'q1', name: '山田', company: '見本工務店', email: 'yamada@komuten.example', cardId: 'c1', hrEmployeeId: null, label: '山田さん（見本工務店）' },
  { id: 'q2', name: '佐藤', company: '', email: 'sato@mihon-shoten.example', cardId: null, hrEmployeeId: 'h1', label: '佐藤さん（社内）' },
];
const nameOf = (t) => (t.partnerId ? PARTNERS.find((x) => x.id === t.partnerId).label : USERS.find((u) => u.id === t.assigneeId)?.name ?? '');

let sort = 0;
/** 作業 1 つ（日付はプログラムが置いた形）。 */
const task = (id, title, startOn, dueOn, o = {}) => {
  const t = {
    id, projectId: 'p1', parentId: null, kind: 'task', title, detail: '', assigneeId: '', partnerId: '', startOn, startByPerson: false, dueOn, dueByPerson: false,
    estimateDays: 5, estimated: true, status: 'todo', blockedReason: '', remainingDays: null, doneAt: null, movedAt: AT, toldAt: null, sort: sort++, origin: 'ai',
    createdAt: AT, updatedAt: AT, critical: false, forecastOn: dueOn, ...o,
  };
  return { ...t, assigneeName: nameOf(t) };
};
const milestone = (id, title, on, o = {}) => task(id, title, on, on, { kind: 'milestone', estimateDays: 0, ...o });

const tasks = (written) => [
  task('t1', '物件を探す', '2026-12-07', '2026-12-16', { assigneeId: ME.id, status: 'done', doneAt: '2026-12-16T08:00:00Z', estimateDays: 8 }),
  milestone('m1', '物件の契約', '2026-12-18', { status: 'done', doneAt: '2026-12-18T05:00:00Z' }),
  task('t2', '看板のデザイン', '2026-12-14', '2026-12-18', { assigneeId: SUZUKI.id, status: 'doing', forecastOn: '2026-12-22', remainingDays: 2 }),
  task('t3', '内装の設計', '2026-12-21', '2027-01-15', { assigneeId: ME.id, status: 'doing', critical: true, estimateDays: 15 }),
  task('t4', '内装の工事', '2027-01-18', '2027-02-26', { partnerId: 'q1', critical: true, estimateDays: 30 }),
  milestone('m2', '内装の完成', '2027-02-26', { critical: true }),
  task('t5', 'チラシを作る', '2027-01-18', '2027-01-29', written
    ? { assigneeId: SUZUKI.id, status: 'doing', remainingDays: 3, forecastOn: '2027-01-22', estimateDays: 10 }
    : { assigneeId: SUZUKI.id, estimateDays: 10 }),
  task('t6', 'チラシの配布', '2027-03-15', '2027-03-19', { partnerId: 'q2' }),
  task('t7', '開店の準備（品出し・レジ）', '2027-03-01', '2027-03-31', { assigneeId: TAKAHASHI.id, critical: true, estimateDays: 20 }),
  milestone('m3', '開店', '2027-04-01', { critical: true }),
];
const links = [['t1', 'm1'], ['m1', 't3'], ['t3', 't4'], ['t4', 'm2'], ['m2', 't7'], ['t7', 'm3'], ['t2', 't5'], ['t5', 't6']].map(([fromId, toId]) => ({ fromId, toId }));
const member = (u, role = 'member') => ({ projectId: 'p1', userId: u.id, role, note: '', name: u.name });

const detail = (written) => ({
  project, ownerName: ME.name, role: 'owner', canEdit: true,
  members: [member(ME, 'owner'), member(SUZUKI), member(TAKAHASHI)],
  tasks: tasks(written), links, refs: [],
  events: [{ id: 'e1', projectId: 'p1', taskId: 'm1', kind: 'report', text: '物件の契約が済んだ', userId: ME.id, userName: ME.name, at: '2026-12-18T05:00:00Z' }],
  alerts: [{
    id: 'a1', projectId: 'p1', taskId: 't2', taskTitle: '看板のデザイン', kind: 'overdue', impact: 'medium', slipDays: 2, askedAt: '2026-12-21T00:00:00Z', escalatedAt: null,
    createdAt: '2026-12-21T00:00:00Z', resolvedAt: null,
    remedies: ['看板の文字だけ先に決め、色は後で決める', '「チラシを作る」の始まりを 2 営業日遅らせても、開店日には間に合います'],
  }],
  progress: written ? 21 : 18, forecastEnd: '2027-04-01', shortBy: 0,
  partners: PARTNERS.map((x) => ({
    ...x, projectId: 'p1', contactId: x.id === 'q2' ? SUZUKI.id : '', leftToldAt: null, createdBy: ME.id, createdAt: AT, updatedAt: AT,
    contactName: x.id === 'q2' ? SUZUKI.name : ME.name, openTasks: 1, lastMailAt: x.id === 'q1' ? '2026-12-17T01:00:00Z' : null,
  })),
});

const listItems = [
  { project, ownerName: ME.name, role: 'owner', progress: 18, tasks: 10, impact: 'medium', nextMilestone: { title: '内装の完成', dueOn: '2027-02-26' }, forecastEnd: '2027-04-01' },
  {
    project: { ...project, id: 'p2', name: '春の展示会', purpose: '', dueOn: '2027-03-10', summary: '出展の申し込みが済み、ブースの図面を待っています。' },
    ownerName: TAKAHASHI.name, role: 'member', progress: 35, tasks: 8, impact: null, nextMilestone: { title: 'ブースの図面', dueOn: '2027-01-20' }, forecastEnd: '2027-03-05',
  },
];

const mine = [
  { task: { ...tasks(false)[2], title: '看板の文字を決める', assigneeId: ME.id }, projectId: 'p1', projectName: '新しいお店の準備', group: 'late', waitingNames: [], impact: 'medium' },
  { task: tasks(false)[3], projectId: 'p1', projectName: '新しいお店の準備', group: 'today', waitingNames: [], impact: null },
  { task: task('x1', '出展の申込書を出す', '2026-12-21', '2026-12-24', { projectId: 'p2', assigneeId: ME.id }), projectId: 'p2', projectName: '春の展示会', group: 'week', waitingNames: [], impact: null },
  { task: task('x3', '展示する品を選ぶ', '2027-01-04', '2027-01-08', { projectId: 'p2', assigneeId: ME.id }), projectId: 'p2', projectName: '春の展示会', group: 'waiting', waitingNames: ['高橋 健'], impact: null },
  { task: task('x2', 'ブースの飾りを決める', '2027-01-06', '2027-01-15', { projectId: 'p2', assigneeId: ME.id }), projectId: 'p2', projectName: '春の展示会', group: 'later', waitingNames: [], impact: null },
];

/** 「書く」に打つ、進み具合の見本。 */
export const WRITTEN = 'チラシは原稿ができた。あと 3 日くらいで終わりそう';

/** 画面からの要求への答え。`scene.written` は「書く」を押した後。 */
export function answer(path, method, scene) {
  const p = path.replace(/^\/v1/, '').split('?')[0];
  const json = (v) => ({ type: 'application/json', body: JSON.stringify(v) });
  if (p === '/projects' && method === 'POST') return json({ status: 'questions', questions: ['いつまでに開きますか', 'だれと進めますか', '費用の上限はありますか'] });
  if (p === '/projects') return json({ users: USERS });
  if (p === '/projects/list') return json({ items: listItems });
  if (p === '/projects/mine') return json({ items: mine, calendar: 'no' });
  if (p === '/projects/p1/write' && method === 'POST') { scene.written = true; return json({ done: ['「チラシを作る」を進行中に（残り 3 日）'], candidates: [], read: true, refused: [] }); }
  if (p === '/projects/p1') return json(detail(scene.written));
  return { status: 404, ...json({ error: `見本の答えがありません: ${method} ${p}` }) };
}
