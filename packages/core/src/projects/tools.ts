/**
 * @file プロジェクト管理のツール（仕様書 第62.9節）。秘書と付属の業務が使う。
 *
 * 会社がプロジェクト管理を切っているときと、利用範囲の外の人には「使えない」と返す（呼ぶたびに `access()` で確かめる）。
 * 社外に送るのは協力者への問い合わせ（`project.partner_send`。承認の直後の段だけ）だけで、ほかは社内に書くか読むだけ。
 * 日付と遅れの数字はプログラムが計算したものを返し、AI に計算させない。
 */

import { randomUUID } from 'node:crypto';

import { PROJECT_IMPACT_LABELS, PROJECT_STATUS_LABELS, PROJECT_TASK_STATUS_LABELS, type ProjectStatus, type ProjectVisibility } from '@m2office/shared';
import type { Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import { loadFile, saveFile } from '../files/service.js';
import { readSheet } from '../files/sheet.js';
import { unlessAsked } from '../google/agent/errors.js';
import { delayLine, projectPath, type MyTask, type ProjectService } from './service.js';

/** ツールに渡すプロジェクト管理の文脈。 */
export interface ProjectToolContext {
  service: ProjectService;
}

const UNAVAILABLE = { available: false, reason: 'プロジェクト管理は使えません（会社で切っているか、利用範囲の外です）' };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const dayArg = (v: unknown): string | null | undefined =>
  v === null || v === '' ? null : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : undefined;

async function serviceOf(ctx: ToolContext): Promise<ProjectService | null> {
  if (!ctx.projects) return null;
  return (await ctx.projects.service.access(ctx.tenantId, ctx.userId)) ? ctx.projects.service : null;
}

const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });

const TASK_RETURN = rObj({
  title: rStr('作業の題名', { label: true }),
  project: rStr('プロジェクトの名前'),
  status: rStr('状態（未着手・進行中・確認待ち・完了・止まっている）'),
  startOn: rStr('始める日（YYYY-MM-DD）', { nullable: true }),
  dueOn: rStr('期日（YYYY-MM-DD）', { nullable: true }),
  late: rStr('遅れ（無ければ空。響きは小・中・大）'),
  waiting: rArr(rStr('名前'), 'この作業が終わるのを待っている人'),
  blockedReason: rStr('止まっている・待っている理由（無ければ空）'),
  path: opt(rStr('プロジェクトの画面の場所')),
}, '作業 1 つ');

function myTaskOf(m: MyTask) {
  return {
    title: m.task.title, project: m.projectName, status: PROJECT_TASK_STATUS_LABELS[m.task.status], startOn: m.task.startOn, dueOn: m.task.dueOn,
    late: m.impact ? `遅れ（響き ${PROJECT_IMPACT_LABELS[m.impact]}）` : m.task.dueOn && m.group === 'late' ? '期日を過ぎています' : '',
    waiting: m.waitingNames, blockedReason: m.task.blockedReason, path: projectPath(m.projectId),
  };
}

/**
 * プロジェクトの様子を引く（「新しいお店の準備はどうなってる？」「遅れているプロジェクトは？」）。
 *
 * @remarks 危険度 `read`
 */
export const projectFind: Tool = {
  name: 'project.find',
  risk: 'read',
  activityLabel: 'プロジェクトを見ています',
  helpText: 'プロジェクトのゴール・進んだ割合・終わる見込み・遅れ・次の節目を引きます',
  description: 'project にプロジェクトの名前を渡すと、その 1 件の様子（ゴール・進んだ割合・終わる見込み・期日に足りない日数・遅れと打ち手の案・次の節目・余裕の無い作業・最近の記録）を返す。空なら、見られるプロジェクトを気にするべき順に返す',
  args: { properties: { project: { type: 'string', description: 'プロジェクトの名前（一部でよい）。空なら一覧' } } },
  returns: {
    properties: {
      ...common('available', 'reason', 'candidates', 'untrusted'),
      path: opt(rStr('プロジェクトの画面の場所')),
      projects: opt(rArr(rObj({
        name: rStr('名前', { label: true }), status: rStr('状態'), owner: rStr('責任者'), progress: rNum('進んだ割合（0〜100）'),
        dueOn: rStr('期日', { nullable: true }), forecastEnd: rStr('終わる見込み', { nullable: true }), impact: rStr('いちばん大きい遅れの響き（無ければ空）'),
        nextMilestone: rStr('次の節目（無ければ空）'), path: rStr('画面の場所'),
      }, 'プロジェクト 1 件'), 'プロジェクトの一覧')),
      project: opt(rObj({
        name: rStr('名前', { label: true }), purpose: rStr('目的'), doneWhen: rArr(rStr('終わりの姿 1 つ'), '終わりの姿'), dueOn: rStr('期日', { nullable: true }),
        priorities: rStr('大事にすること'), owner: rStr('責任者'), role: rStr('依頼者の役目（責任者・メンバー・なし）'), status: rStr('状態'),
        progress: rNum('進んだ割合（0〜100。終わった作業の見込みの日数の割合）'), forecastEnd: rStr('終わる見込み（プログラムの計算）', { nullable: true }),
        shortBy: rNum('期日に足りない営業日（間に合うなら 0）'), summary: rStr('AI の一言（まだ無ければ空）'),
        members: rArr(rStr('名前と役目'), 'メンバー'),
        delays: rArr(rObj({ line: rStr('遅れの一言'), remedies: rArr(rStr('打ち手の案'), '打ち手の案（AI）') }, '遅れ 1 つ'), '解けていない遅れ'),
        milestones: rArr(rStr('節目（日付と状態）'), '節目'),
        critical: rArr(rStr('作業の題名'), '余裕の無い作業（遅れればそのまま期日が遅れる）'),
        tasks: rArr(rStr('作業（担当・状態・期日）'), '終わっていない作業（30 件まで）'),
        partners: rArr(rStr('協力者（呼び方・窓口・担当の作業の数・メールアドレスが分かるか）'), '協力者（社外の人と、アカウントの無い社内の人）'),
        recent: rArr(rStr('記録の一言'), '最近の記録（10 件）', { external: true }),
      }, 'プロジェクト 1 件の様子')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const name = str(args['project']);
    if (!name) {
      const list = await service.list(who(ctx));
      return {
        available: true,
        projects: list.slice(0, 30).map((i) => ({
          name: i.project.name, status: PROJECT_STATUS_LABELS[i.project.status], owner: i.ownerName, progress: i.progress, dueOn: i.project.dueOn, forecastEnd: i.forecastEnd,
          impact: i.impact ? PROJECT_IMPACT_LABELS[i.impact] : '', nextMilestone: i.nextMilestone ? `${i.nextMilestone.title}（${i.nextMilestone.dueOn ?? '未定'}）` : '', path: projectPath(i.project.id),
        })),
        path: '/projects',
      };
    }
    const f = await service.find(who(ctx), name);
    if (!f.project) {
      return f.candidates.length
        ? { available: true, candidates: f.candidates.map((p) => ({ id: p.id, label: p.name })) }
        : { available: false, reason: `「${name}」に当たるプロジェクトが見つかりません` };
    }
    const d = (await service.detail(who(ctx), f.project.id))!;
    const open = d.tasks.filter((t) => t.status !== 'done' && t.kind === 'task');
    return {
      available: true, untrusted: true, path: projectPath(d.project.id),
      project: {
        name: d.project.name, purpose: d.project.purpose, doneWhen: d.project.doneWhen, dueOn: d.project.dueOn, priorities: d.project.priorities, owner: d.ownerName,
        role: d.role === 'owner' ? '責任者' : d.role === 'member' ? 'メンバー' : 'なし', status: PROJECT_STATUS_LABELS[d.project.status],
        progress: d.progress, forecastEnd: d.forecastEnd, shortBy: d.shortBy, summary: d.project.summary,
        members: d.members.map((m) => `${m.name}${m.role === 'owner' ? '（責任者）' : ''}${m.note ? `・${m.note}` : ''}`),
        delays: d.alerts.map((a) => ({ line: delayLine(a, a.taskTitle), remedies: a.remedies })),
        milestones: d.tasks.filter((t) => t.kind === 'milestone').map((t) => `${t.title}（${t.dueOn ?? '未定'}・${t.status === 'done' ? '越えた' : 'まだ'}）`),
        critical: d.tasks.filter((t) => t.critical && t.kind === 'task').map((t) => t.title).slice(0, 15),
        tasks: open.slice(0, 30).map((t) => `${t.title}（${t.assigneeName || '担当なし'}・${PROJECT_TASK_STATUS_LABELS[t.status]}・${t.dueOn ?? '未定'}まで${t.blockedReason ? `・${t.blockedReason}` : ''}）`),
        partners: d.partners.map((x) => `${x.label}（窓口: ${x.contactName || d.ownerName} さん・担当の作業 ${x.openTasks} 件${x.email ? '' : '・メールアドレスは不明'}）`),
        recent: d.events.slice(0, 10).map((e) => `${e.at.slice(0, 10)} ${e.userName}: ${e.text.slice(0, 200)}`),
      },
    };
  },
};

/**
 * 自分の作業を引く（「今日やることは？」「私の作業で遅れているものは？」）。
 *
 * @remarks 危険度 `read`
 */
export const projectMine: Tool = {
  name: 'project.mine',
  risk: 'read',
  activityLabel: 'あなたの作業を見ています',
  helpText: 'すべてのプロジェクトから、あなたが担当の作業を、遅れ・今日・今週・待たせている の順に引きます',
  description: '依頼者が担当の、終わっていない作業（すべてのプロジェクト）を、遅れ・今日・今週・待たせている・そのほか に分けて返す',
  args: { properties: {} },
  returns: {
    properties: {
      ...common('available', 'reason'),
      late: opt(rArr(TASK_RETURN, '遅れている作業')), today: opt(rArr(TASK_RETURN, '今日の作業')), week: opt(rArr(TASK_RETURN, '今週の作業')),
      waiting: opt(rArr(TASK_RETURN, 'ほかの人が待っている作業')), later: opt(rNum('そのほかの作業の数')), path: opt(rStr('自分の作業の画面の場所')),
    },
  },
  async invoke(_args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const mine = await service.myTasks(who(ctx));
    const g = (k: MyTask['group']) => mine.filter((m) => m.group === k).slice(0, 20).map(myTaskOf);
    return { available: true, late: g('late'), today: g('today'), week: g('week'), waiting: g('waiting'), later: mine.filter((m) => m.group === 'later').length, path: '/projects/mine' };
  },
};

/**
 * ゴールから計画の案を作る（「4 月に新しいお店を開く準備をしたい。田中さんと鈴木さんと」）。
 *
 * @remarks 危険度 `write-internal`
 */
export const projectPlan: Tool = {
  name: 'project.plan',
  risk: 'write-internal',
  activityLabel: '計画の案を作っています',
  helpText: 'ゴール（目的・終わりの姿・期日）から、節目・作業・担当・見込みの日数の案を作り、日付を置いてプロジェクトを始めます',
  description: [
    '新しいプロジェクトを始める頼みのときに呼ぶ。request に頼みの文をそのまま渡す。',
    'questions が返ったら、プロジェクトはまだ作られていない。聞くことをそのまま聞き返し、答えを answers に入れて、もう一度 request と一緒に呼ぶ（2 回目は聞き返さない）。',
    'created のとき、期日（dueOn）に対して終わる見込み（finish）が遅ければ shortBy に足りない営業日が入る。数字はそのまま伝える。',
    '「この受注の納品までをプロジェクトにして」のように、顧客管理の商談か販売の受注から作る頼みなら、dealId（crm のツールが返す商談の ID）か orderId（販売の受注の ID）を渡す。中身がゴールの材料になり、プロジェクトに結ばれる',
  ].join(''),
  args: {
    properties: {
      request: { type: 'string', description: '頼みの文（プロジェクトの中身・期日・メンバー）' },
      answers: { type: 'string', description: '聞き返したことへの答え（2 回目に呼ぶとき）' },
      membersOnly: { type: 'boolean', description: 'メンバーだけが見られるようにする（「メンバーだけで」「社内には内緒で」と言われたとき）' },
      dealId: { type: 'string', description: '元にする顧客管理の商談の ID（商談から作るとき）' },
      orderId: { type: 'string', description: '元にする販売の受注の ID（受注から作るとき）' },
    },
    required: ['request'],
  },
  returns: {
    properties: {
      ...common('available', 'reason'),
      status: opt(rStr('questions（聞き返す）・created（作った）', { enum: ['questions', 'created'] })),
      questions: opt(rArr(rStr('聞くこと'), '聞き返すこと（3 つまで）')),
      name: opt(rStr('プロジェクトの名前', { label: true })), path: opt(rStr('プロジェクトの画面の場所')),
      tasks: opt(rNum('作業の数')), milestones: opt(rNum('節目の数')), dueOn: opt(rStr('期日', { nullable: true })), finish: opt(rStr('終わる見込み（プログラムの計算）', { nullable: true })),
      shortBy: opt(rNum('期日に足りない営業日（間に合うなら 0）')), critical: opt(rArr(rStr('作業の題名'), '余裕の無い作業')),
      doneWhen: opt(rArr(rStr('終わりの姿'), '終わりの姿')),
      unknownPeople: opt(rArr(rStr('名前'), '会社の人に当たらなかった名前（担当を空にした）')),
      basedOn: opt(rArr(rStr('プロジェクトの名前'), '参考にした、終わった似たプロジェクト')),
      membersOnly: opt(rBool('メンバーだけが見られるか（見せる人を決めたお客様の商談から作ると、頼まれなくても true になる。そのときは一言伝える）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const visibility: ProjectVisibility = args['membersOnly'] === true ? 'members' : 'company';
    const dealId = str(args['dealId']);
    const orderId = str(args['orderId']);
    const from = dealId ? { kind: 'crm-deal' as const, id: dealId } : orderId ? { kind: 'sales-order' as const, id: orderId } : undefined;
    const r = await service.planFromGoal(who(ctx), { request: str(args['request']), answers: str(args['answers']), visibility, ...(from ? { from } : {}) });
    if (r.status === 'error') return { available: false, reason: r.reason };
    if (r.status === 'questions') return { available: true, status: 'questions', questions: r.questions };
    return {
      available: true, status: 'created', name: r.name, path: projectPath(r.projectId), tasks: r.tasks, milestones: r.milestones, dueOn: r.dueOn, finish: r.finish,
      shortBy: r.shortBy, critical: r.critical, doneWhen: r.doneWhen, unknownPeople: r.unknownPeople, basedOn: r.basedOn, membersOnly: r.membersOnly,
    };
  },
};

/**
 * 進み具合を記録する（「チラシは半分できた。金曜には終わりそう」「仕入れ先の返事待ち」「看板の作業を鈴木さんに替えて」）。
 *
 * @remarks 危険度 `write-internal`
 */
export const projectReport: Tool = {
  name: 'project.report',
  risk: 'write-internal',
  activityLabel: '進み具合を記録しています',
  helpText: '話した一言から、どの作業かを決めて、状態・残り・待っている理由・担当・期日を記録します',
  description: [
    '作業の進み具合・終わった・止まっている・待っている・担当を替える・作業を足す・休む／抜ける（その間の作業を責任者に知らせる）、を言われたときに呼ぶ。text に話した一言をそのまま渡す。',
    'project はプロジェクトの名前が分かるときだけ渡す。candidates が返ったら、どの作業のことかを聞き返す。refused は断った理由（プロジェクトの期日は責任者だけが変えられる など）',
  ].join(''),
  args: {
    properties: {
      text: { type: 'string', description: '話した一言' },
      project: { type: 'string', description: 'プロジェクトの名前（分かるときだけ）' },
    },
    required: ['text'],
  },
  returns: {
    properties: {
      ...common('available', 'reason'),
      done: opt(rArr(rStr('記録した作業と状態'), '記録したこと')),
      candidates: opt(rArr(rObj({ id: rStr('作業の ID'), label: rStr('作業の題名とプロジェクト', { label: true }) }, '候補 1 つ'), 'どの作業か決められなかったときの、依頼者の作業')),
      refused: opt(rArr(rStr('断った理由'), '行えなかったこと')),
      handover: opt(rArr(rStr('プロジェクトごとの一言'), '休む・抜けると話されたときの、その間の作業と引き継ぎの扱い（引き継ぐ相手は責任者が決める）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    let projectId: string | undefined;
    const pn = str(args['project']);
    if (pn) {
      const f = await service.find(who(ctx), pn);
      if (f.project) projectId = f.project.id;
    }
    const r = await service.report(who(ctx), str(args['text']), projectId);
    if (!r.done.length && !r.candidates.length && !r.refused.length && !r.handover?.length) {
      return { available: false, reason: 'どの作業のことか分かりませんでした（あなたがメンバーのプロジェクトがまだ無いか、会社の AI が使えません）' };
    }
    return {
      available: true, done: r.done, candidates: r.candidates.map((c) => ({ id: c.id, label: `${c.title}（${c.project}）` })), refused: r.refused,
      ...(r.handover ? { handover: r.handover } : {}),
    };
  },
};

/**
 * ゴール・メンバー・状態を直す（「新しいお店の期日を 5 月 10 日にして」「佐藤さんもメンバーに入れて」「このプロジェクトは完了にして」）。
 *
 * @remarks 危険度 `write-internal`
 */
export const projectUpdate: Tool = {
  name: 'project.update',
  risk: 'write-internal',
  activityLabel: 'プロジェクトを直しています',
  helpText: 'プロジェクトの期日・終わりの姿・目的・大事にすること・メンバー・状態・見られる人を直します（責任者だけ）',
  description: [
    'プロジェクトのゴールや設定を直すときに呼ぶ。言われたことだけを渡す。期日・終わりの姿・目的・状態・見られる人・責任者・メンバーを直せるのは責任者だけ（refused が返る）。',
    'addMember・removeMember・owner は人の名前。meetingKeys は、会議の題名にこの言葉があれば議事録をこのプロジェクトの作業にする。',
    'weeklyReport は週の報告を送るか（「週の報告は要らない」なら false）。chatSpace は週の報告も流す Chat のスペースの名前かリンク（やめるなら空。流すのは毎回、責任者の承認の後）',
  ].join(''),
  args: {
    properties: {
      project: { type: 'string', description: 'プロジェクトの名前' },
      dueOn: { type: 'string', description: '新しい期日（YYYY-MM-DD。消すなら空）' },
      doneWhen: { type: 'array', items: { type: 'string', description: '終わりの姿 1 つ' }, description: '終わりの姿（すべてを書き直す）' },
      purpose: { type: 'string', description: '目的' },
      priorities: { type: 'string', description: '大事にすること' },
      status: { type: 'string', enum: ['active', 'paused', 'done', 'dropped'], description: '状態（進行中・止めている・完了・やめた）' },
      membersOnly: { type: 'boolean', description: 'true ならメンバーだけ、false なら会社で共有' },
      owner: { type: 'string', description: '新しい責任者の名前' },
      addMember: { type: 'string', description: 'メンバーに入れる人の名前' },
      memberNote: { type: 'string', description: '入れる人の役目の一言' },
      removeMember: { type: 'string', description: 'メンバーから外す人の名前' },
      meetingKeys: { type: 'array', items: { type: 'string', description: '言葉 1 つ' }, description: '会議を結ぶ言葉' },
      weeklyReport: { type: 'boolean', description: '週の報告を送るか（止めるなら false）' },
      chatSpace: { type: 'string', description: '週の報告も流す Chat のスペースの名前かリンク（やめるなら空）' },
    },
    required: ['project'],
  },
  returns: { properties: { ...common('available', 'reason', 'candidates'), done: opt(rArr(rStr('行ったこと'), '直したこと')), path: opt(rStr('プロジェクトの画面の場所')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const f = await service.find(who(ctx), str(args['project']));
    if (!f.project) {
      return f.candidates.length ? { available: true, candidates: f.candidates.map((p) => ({ id: p.id, label: p.name })) } : { available: false, reason: 'プロジェクトが見つかりません' };
    }
    const id = f.project.id;
    const done: string[] = [];
    const refuse = { available: false, reason: 'このプロジェクトの責任者ではないため、直せません。責任者に伝えてください' };
    const due = dayArg(args['dueOn']);
    const status = str(args['status']) as ProjectStatus;
    const patch = {
      ...(due !== undefined && 'dueOn' in args ? { dueOn: due } : {}),
      ...(Array.isArray(args['doneWhen']) ? { doneWhen: (args['doneWhen'] as unknown[]).map(String) } : {}),
      ...(typeof args['purpose'] === 'string' ? { purpose: str(args['purpose']) } : {}),
      ...(typeof args['priorities'] === 'string' ? { priorities: str(args['priorities']) } : {}),
      ...(['active', 'paused', 'done', 'dropped'].includes(status) ? { status } : {}),
      ...(typeof args['membersOnly'] === 'boolean' ? { visibility: (args['membersOnly'] ? 'members' : 'company') as ProjectVisibility } : {}),
      ...(Array.isArray(args['meetingKeys']) ? { meetingKeys: (args['meetingKeys'] as unknown[]).map(String) } : {}),
      ...(typeof args['weeklyReport'] === 'boolean' ? { weeklyOff: !args['weeklyReport'] } : {}),
      ...(typeof args['chatSpace'] === 'string' ? { chatSpace: str(args['chatSpace']) } : {}),
    };
    const userOf = async (name: string) => service.userIdByName(ctx.tenantId, name);
    if (str(args['owner'])) {
      const uid = await userOf(str(args['owner']));
      if (!uid) return { available: false, reason: `「${str(args['owner'])}」に当たる人が見つかりません` };
      Object.assign(patch, { ownerId: uid });
    }
    if (Object.keys(patch).length) {
      const r = await service.updateProject(who(ctx), id, patch);
      if (r === 'refused') return refuse;
      if (r === 'missing') return { available: false, reason: 'プロジェクトか人が見つかりません' };
      done.push('ゴールと設定');
    }
    if (str(args['addMember'])) {
      const uid = await userOf(str(args['addMember']));
      if (!uid) return { available: false, reason: `「${str(args['addMember'])}」に当たる人が見つかりません`, done };
      const r = await service.setMember(who(ctx), id, uid, str(args['memberNote']));
      if (r === 'refused') return refuse;
      if (r === 'full') return { available: false, reason: 'メンバーが上限に達しています', done };
      done.push(`${str(args['addMember'])} さんをメンバーに入れました（ゴールと、その人の作業を知らせました）`);
    }
    if (str(args['removeMember'])) {
      const uid = await userOf(str(args['removeMember']));
      if (!uid) return { available: false, reason: `「${str(args['removeMember'])}」に当たる人が見つかりません`, done };
      const r = await service.removeMember(who(ctx), id, uid);
      if (r !== 'ok') return refuse;
      done.push(`${str(args['removeMember'])} さんをメンバーから外しました`);
    }
    return { available: true, done, path: projectPath(id) };
  },
};

/**
 * 議事録の決定事項を、結んだプロジェクトの作業にする（業務「会議の議事録」の段から。第62.11節）。
 *
 * @remarks 危険度 `write-internal`
 */
export const projectFromMeeting: Tool = {
  name: 'project.from_meeting',
  risk: 'write-internal',
  activityLabel: '決まったことを作業にしています',
  helpText: '会議の題名がプロジェクトに当たるとき、議事録の決定事項をそのプロジェクトの作業にします',
  description: [
    '議事録の決定事項を ToDo にする前に呼ぶ。title は会議の題名、decisions は決定事項と宿題の文。',
    'linked が true なら、決定事項はプロジェクトの作業になったので、tasks.create で ToDo を作らない。false なら、これまでどおり ToDo にする',
  ].join(''),
  args: {
    properties: {
      title: { type: 'string', description: '会議の題名' },
      decisions: { type: 'string', description: '決定事項と宿題（担当と期日を含めて）' },
    },
    required: ['title', 'decisions'],
  },
  returns: {
    properties: {
      ...common('available', 'reason'),
      linked: rBool('プロジェクトに結んだか'), project: opt(rStr('結んだプロジェクトの名前')), path: opt(rStr('プロジェクトの画面の場所')),
      added: opt(rArr(rStr('作業の題名'), '足した作業')), finished: opt(rArr(rStr('作業の題名'), '終わったと話された作業')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, linked: false };
    const r = await service.fromMeeting(who(ctx), { title: str(args['title']), decisions: str(args['decisions']) });
    return {
      available: true, linked: r.linked, ...(r.reason ? { reason: r.reason } : {}),
      ...(r.project ? { project: r.project.name, path: projectPath(r.project.id) } : {}), added: r.added, finished: r.finished,
    };
  },
};

/**
 * 朝のブリーフに載せるもの（今日のあなたの作業・遅れ・待たせている・責任者として見ておくこと。第62.8節）。
 *
 * @remarks 危険度 `read`
 */
export const projectBrief: Tool = {
  name: 'project.brief',
  risk: 'read',
  activityLabel: 'プロジェクトの作業を見ています',
  helpText: '朝のブリーフに、今日のあなたの作業・遅れている作業・ほかの人が待っている作業を載せます',
  description: '朝のブリーフで呼ぶ。依頼者の今日の作業・遅れている作業・ほかの人が待っている作業と、責任者として見ておくプロジェクトの遅れを返す。どれも空なら、ブリーフに何も書かない',
  args: { properties: {} },
  returns: {
    properties: {
      ...common('available', 'reason'),
      today: opt(rArr(TASK_RETURN, '今日の作業')), late: opt(rArr(TASK_RETURN, '遅れている作業')), waiting: opt(rArr(TASK_RETURN, 'ほかの人が待っている作業')),
      owned: opt(rArr(rObj({ project: rStr('プロジェクトの名前', { label: true }), line: rStr('遅れの一言'), path: rStr('画面の場所') }, '責任者として見ておくこと'), '責任者のプロジェクトの、響きが中・大の遅れ')),
    },
  },
  async invoke(_args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const b = await service.brief(who(ctx));
    return { available: true, today: b.today.slice(0, 10).map(myTaskOf), late: b.late.slice(0, 10).map(myTaskOf), waiting: b.waiting.slice(0, 10).map(myTaskOf), owned: b.owned.slice(0, 10) };
  },
};

/**
 * 会議の準備に添える、会議の題名に当たるプロジェクトの進み具合（業務「会議の準備」から。第62.11節）。
 *
 * @remarks 危険度 `read`
 */
export const projectForMeeting: Tool = {
  name: 'project.for_meeting',
  risk: 'read',
  activityLabel: 'プロジェクトの進み具合を見ています',
  helpText: '会議の題名に当たるプロジェクトの、進んだこと・遅れ・次の節目・決めておくことを引きます',
  description: [
    '会議の準備で呼ぶ。title は会議の題名。題名にプロジェクトの名前か「会議を結ぶ言葉」があれば、そのプロジェクトの進み具合を返す。',
    'linked が false なら、プロジェクトの進み具合は書かない。数字（進んだ割合・終わる見込み・足りない営業日）はそのまま使い、計算し直さない',
  ].join(''),
  args: { properties: { title: { type: 'string', description: '会議の題名' } }, required: ['title'] },
  returns: {
    properties: {
      ...common('available', 'reason', 'untrusted'),
      linked: rBool('会議にプロジェクトが当たったか'),
      candidates: opt(rArr(rStr('プロジェクトの名前'), 'いくつも当たったときの候補')),
      project: opt(rStr('プロジェクトの名前')), path: opt(rStr('プロジェクトの画面の場所')),
      progress: opt(rNum('進んだ割合（0〜100）')), dueOn: opt(rStr('期日', { nullable: true })), forecastEnd: opt(rStr('終わる見込み', { nullable: true })),
      shortBy: opt(rNum('期日に足りない営業日（間に合うなら 0）')), nextMilestone: opt(rStr('次の節目（無ければ空）')),
      finished: opt(rArr(rStr('作業（担当）'), 'ここ 7 日に終わった作業')), doing: opt(rArr(rStr('作業（担当・状態・期日）'), '進行中の作業')),
      delays: opt(rArr(rObj({ line: rStr('遅れの一言'), remedies: rArr(rStr('打ち手の案'), '打ち手の案（AI）', { external: true }) }, '遅れ 1 つ'), '解けていない遅れ（響きの大きい順）')),
      blocked: opt(rArr(rStr('作業と理由'), '止まっている・待っている作業', { external: true })),
      upcoming: opt(rArr(rStr('作業（担当・期日）'), '5 営業日のうちに期日が来る作業')),
      decide: opt(rArr(rStr('決めること'), '会議で決めておくこと（プログラムが見つけたもの）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, linked: false };
    const r = await service.forMeeting(who(ctx), str(args['title']));
    if (!r.brief) return { available: true, linked: false, ...(r.candidates.length ? { candidates: r.candidates } : {}) };
    const b = r.brief;
    return {
      available: true, untrusted: true, linked: true, project: b.project.name, path: projectPath(b.project.id),
      progress: b.progress, dueOn: b.project.dueOn, forecastEnd: b.forecastEnd, shortBy: b.shortBy,
      nextMilestone: b.nextMilestone ? `${b.nextMilestone.title}（${b.nextMilestone.dueOn ?? '未定'}）` : '',
      finished: b.finished, doing: b.doing, delays: b.delays, blocked: b.blocked, upcoming: b.upcoming, decide: b.decide,
    };
  },
};

/**
 * 作業に、M2Office の画面のもの（販売の書類・契約・資料など）か Google のファイルを結ぶ（「この見積書をチラシの作業に結んで」。第62.6節）。
 *
 * @remarks 危険度 `write-internal`
 */
export const projectLink: Tool = {
  name: 'project.link',
  risk: 'write-internal',
  activityLabel: '作業に結んでいます',
  helpText: '作業に、M2Office の書類・契約・資料などの画面か、Google のファイルを結びます。結んだものに起きたことは作業の記録に残ります',
  description: [
    'task は作業の題名（一部でよい）、url は M2Office の画面の URL か場所（販売の書類と受注・契約・販促物・資料・お知らせ・コラム・問い合わせ・お客様）か Google のファイルの URL。',
    'title は結ぶものの呼び名（分かるときだけ）。candidates が返ったら、どの作業か聞き返す。結べるのは、依頼者がメンバーのプロジェクトの作業だけ',
  ].join(''),
  args: {
    properties: {
      task: { type: 'string', description: '作業の題名' },
      url: { type: 'string', description: '結ぶものの URL か画面の場所' },
      title: { type: 'string', description: '結ぶものの呼び名（分かるときだけ）' },
      project: { type: 'string', description: 'プロジェクトの名前（分かるときだけ）' },
    },
    required: ['task', 'url'],
  },
  returns: {
    properties: {
      ...common('available', 'reason'),
      linked: opt(rStr('結んだものの呼び名')), task: opt(rStr('結んだ作業の題名')), path: opt(rStr('プロジェクトの画面の場所')),
      candidates: opt(rArr(rObj({ id: rStr('作業の ID'), label: rStr('作業の題名とプロジェクト', { label: true }) }, '候補 1 つ'), 'どの作業か決められなかったときの候補')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    let projectId: string | undefined;
    const pn = str(args['project']);
    if (pn) projectId = (await service.find(who(ctx), pn)).project?.id;
    const found = await service.findTasks(who(ctx), str(args['task']), projectId);
    if (found.length !== 1) {
      return found.length
        ? { available: true, candidates: found.map((t) => ({ id: t.id, label: `${t.title}（${t.project}）` })) }
        : { available: false, reason: `「${str(args['task'])}」に当たる作業が、あなたがメンバーのプロジェクトに見つかりません` };
    }
    const t = found[0]!;
    const r = await service.addRef(who(ctx), t.id, str(args['url']), str(args['title']));
    if (!r.ok) return { available: false, reason: r.reason };
    const task = await service.deps.store.getTask(ctx.tenantId, t.id);
    return { available: true, linked: r.ref.title, task: t.title, ...(task ? { path: projectPath(task.projectId) } : {}) };
  },
};

/**
 * 終わったプロジェクトの進め方の学びを直す・消す（「新しいお店の学びを直して」。責任者だけ。第62.18.3節）。
 *
 * @remarks 危険度 `write-internal`
 */
export const projectLesson: Tool = {
  name: 'project.lesson',
  risk: 'write-internal',
  activityLabel: '進め方の学びを直しています',
  helpText: '終わったプロジェクトの振り返りから会社の知識に入れた、進め方の学びを直すか消します（責任者だけ）',
  description: [
    '終わったプロジェクトの「進め方の学び」を直す・消す頼みのときに呼ぶ。直すときは text に学びの全文（箇条書き。人の名前は書かない）を、消すときは remove を true にする。',
    'none は学びが無い、merged は週 1 回の整理でほかの学びとまとめられた（管理者ページの「知識」で見られる）',
  ].join(''),
  args: {
    properties: {
      project: { type: 'string', description: 'プロジェクトの名前' },
      text: { type: 'string', description: '直した学びの全文' },
      remove: { type: 'boolean', description: '消すなら true' },
    },
    required: ['project'],
  },
  returns: { properties: { ...common('available', 'reason', 'candidates'), result: opt(rStr('ok・none・merged', { enum: ['ok', 'none', 'merged'] })), path: opt(rStr('プロジェクトの画面の場所')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const f = await service.find(who(ctx), str(args['project']));
    if (!f.project) {
      return f.candidates.length ? { available: true, candidates: f.candidates.map((p) => ({ id: p.id, label: p.name })) } : { available: false, reason: 'プロジェクトが見つかりません' };
    }
    const r = await service.lesson(who(ctx), f.project.id, { text: str(args['text']), remove: args['remove'] === true });
    if (r === 'refused') return { available: false, reason: 'このプロジェクトの責任者ではないため、学びを直せません' };
    if (r === 'missing') return { available: false, reason: 'プロジェクトが見つかりません' };
    return { available: true, result: r, path: projectPath(f.project.id) };
  },
};

/**
 * いちばん新しい週の報告と、流す Chat のスペースを読む（業務「週の報告を Chat に流す」の最初の段。責任者だけ。第62.18.2節）。
 *
 * @remarks 危険度 `read`
 */
export const projectWeeklyPost: Tool = {
  name: 'project.weekly_post',
  risk: 'read',
  activityLabel: '週の報告を読んでいます',
  helpText: 'プロジェクトのいちばん新しい週の報告と、流す Chat のスペースを読みます',
  description: '入力の projectId を渡す。返った space と text を、そのまま投稿する文とスペースにする（書き換えない）',
  args: { properties: { projectId: { type: 'string', description: 'プロジェクトの ID（入力の projectId）' } }, required: ['projectId'] },
  returns: { properties: { ...common('available', 'reason'), space: opt(rStr('Chat のスペース')), text: opt(rStr('投稿する文')), name: opt(rStr('プロジェクトの名前', { label: true })) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const r = await service.weeklyPost(who(ctx), str(args['projectId']));
    return r.ok ? { available: true, space: r.space, text: r.text, name: r.name } : { available: false, reason: r.reason };
  },
};

/**
 * 自分の作業の期日と節目を、自分のカレンダーに入れるか決める（第62.18.6節。Q-629）。
 *
 * @remarks 危険度 `write-internal`（本人のカレンダーだけに、参加者なしの終日の予定を入れる。だれにも招待を送らない）
 */
export const projectCalendar: Tool = {
  name: 'project.calendar',
  risk: 'write-internal',
  activityLabel: 'カレンダーへの入れ方を変えています',
  helpText: '自分が担当の作業の期日と、メンバーのプロジェクトの節目を、自分のカレンダーに終日の予定で入れるか決めます',
  description: [
    '「作業の期日をカレンダーに入れて」「カレンダーに入れないで」と頼まれたときに呼ぶ。入れるなら choice を yes、やめるなら no。',
    'choice を省くと、いまの答え（yes・no・まだ聞いていなければ空）だけを返す。入れるのは本人のカレンダーだけで、だれにも招待は送らない。やめると M2Office が入れた予定を消す',
  ].join(''),
  args: { properties: { choice: { type: 'string', enum: ['yes', 'no'], description: 'yes（入れる）・no（入れない）' } } },
  returns: {
    properties: {
      ...common('available', 'reason'),
      choice: opt(rStr('いまの答え（yes・no・まだ聞いていなければ空）')),
      created: opt(rNum('入れた予定の数')), updated: opt(rNum('動かした予定の数')), removed: opt(rNum('消した予定の数')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const c = str(args['choice']);
    if (c !== 'yes' && c !== 'no') return { available: true, choice: (await service.calendarChoice(who(ctx))) ?? '' };
    const r = await service.setCalendar(who(ctx), c);
    return { available: true, choice: c, ...r };
  },
};

/**
 * 期日を延ばすか人を足すかなどを、意思決定支援に相談する（責任者だけ。第62.18.9節。Q-631）。
 *
 * @remarks 危険度 `write-internal`（意思決定支援の相談を 1 つ始める。討論は AI を使う）
 */
export const projectConsult: Tool = {
  name: 'project.consult',
  risk: 'write-internal',
  activityLabel: '意思決定支援に相談しています',
  helpText: '期日に間に合わない・大きな遅れがあるとき、期日を延ばすか人を足すかなどを、材料を添えて意思決定支援に相談します（責任者だけ）',
  description: [
    '責任者が「期日を延ばすか人を足すか相談したい」「どうするか討論して」と頼んだときだけ呼ぶ（自分からは呼ばない）。',
    'ゴール・期日に足りない日数・遅れと打ち手の案・余裕の無い作業・メンバーの数は、こちらで集めて添える。note に責任者の考えや気にしていることを入れる。',
    '始めたら、討論が終わると知らせが届き、結論はプロジェクトの記録に残ると伝える。期日を変えるのは、これまでどおり責任者',
  ].join(''),
  args: {
    properties: {
      project: { type: 'string', description: 'プロジェクトの名前' },
      note: { type: 'string', description: '責任者の考え・気にしていること（無ければ省く）' },
    },
    required: ['project'],
  },
  returns: { properties: { ...common('available', 'reason', 'candidates'), name: opt(rStr('プロジェクトの名前', { label: true })), path: opt(rStr('意思決定支援の画面の場所')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const f = await service.find(who(ctx), str(args['project']));
    if (!f.project) {
      return f.candidates.length ? { available: true, candidates: f.candidates.map((p) => ({ id: p.id, label: p.name })) } : { available: false, reason: 'プロジェクトが見つかりません' };
    }
    const r = await service.consult(who(ctx), f.project.id, str(args['note']));
    return r.ok ? { available: true, name: r.name, path: '/decisions' } : { available: false, reason: r.reason };
  },
};

/** プロジェクトを名前で決める（ツールの共通）。 */
async function projectByName(service: ProjectService, ctx: ToolContext, name: string) {
  const f = await service.find(who(ctx), name);
  if (f.project) return { project: f.project };
  return f.candidates.length
    ? { result: { available: true, candidates: f.candidates.map((p) => ({ id: p.id, label: p.name })) } }
    : { result: { available: false, reason: name ? `「${name}」に当たるプロジェクトが見つかりません` : 'どのプロジェクトか教えてください' } };
}

/**
 * 協力者（外注先・仕入れ先・業者などの社外の人と、パート・契約などアカウントの無い社内の人）を足す・直す・外し、作業の担当にする（第62.19.1節。Q-633）。
 *
 * @remarks 危険度 `write-internal`（社外には送らない。人事の台帳からは名前とメールアドレスだけを引く）
 */
export const projectPartner: Tool = {
  name: 'project.partner',
  risk: 'write-internal',
  activityLabel: '協力者を記録しています',
  helpText: '社外の協力者や、アカウントの無い社内の人（パート・契約など）をプロジェクトに足し、作業の担当にします',
  description: [
    '「内装は見本工務店の山田さんに頼んでいる」「チラシの配布はパートの佐藤さん」「山田さんのメールは …」「山田さんとのやり取りは田中さん」のように、',
    '会社の外の人か、M2Office を使っていない社内の人に作業を頼んでいると話されたときに呼ぶ。name に名前、company に会社の名前（社内の人なら空）、',
    'email にメールアドレス（話に出たときだけ）、contact に社内の窓口の名前（言われたときだけ）、tasks に担当にする作業の題名を渡す。外すときは remove を true。',
    '社内の人は人事の台帳に、社外の人は会社の名刺に当たれば結び、メールアドレスもそこから引く。M2Office を使っている人なら、協力者にせずメンバーとして担当にするよう返す（memberInstead）',
  ].join(''),
  args: {
    properties: {
      project: { type: 'string', description: 'プロジェクトの名前' },
      name: { type: 'string', description: '協力者の名前' },
      company: { type: 'string', description: '会社の名前（社内の人なら空）' },
      email: { type: 'string', description: 'メールアドレス（話に出たときだけ）' },
      contact: { type: 'string', description: '社内の窓口の名前（言われたときだけ。省くと責任者）' },
      tasks: { type: 'array', items: { type: 'string', description: '作業の題名' }, description: 'この協力者を担当にする作業の題名' },
      remove: { type: 'boolean', description: '協力者を外すとき true' },
    },
    required: ['project', 'name'],
  },
  returns: {
    properties: {
      ...common('available', 'reason', 'candidates'),
      partner: opt(rStr('協力者の呼び方', { label: true })),
      linked: opt(rStr('結んだ先（hr は人事の台帳、card は会社の名刺、空はどちらでもない）')),
      emailKnown: opt(rBool('メールアドレスが分かっているか（分からなければ、問い合わせのメールを下書きできない）')),
      assigned: opt(rArr(rStr('作業の題名'), '担当にした作業')),
      notFound: opt(rArr(rStr('作業の題名'), '見つからなかった作業')),
      memberInstead: opt(rBool('M2Office を使っている人なので、協力者にしなかった')),
      removed: opt(rBool('外したか')),
      path: opt(rStr('プロジェクトの画面の場所')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const pr = await projectByName(service, ctx, str(args['project']));
    if (!pr.project) return pr.result;
    const projectId = pr.project.id;
    const name = str(args['name']);
    if (args['remove'] === true) {
      const f = await service.findPartner(who(ctx), projectId, name);
      if (!f.partner) return { available: false, reason: `「${name}」に当たる協力者がいません`, ...(f.all.length ? { candidates: f.all.map((x) => ({ id: x.id, label: x.name })) } : {}) };
      const r = await service.removePartner(who(ctx), f.partner.id);
      return r === 'ok' ? { available: true, removed: true, partner: f.partner.name, path: projectPath(projectId) } : { available: false, reason: r === 'refused' ? 'このプロジェクトのメンバーではないため、外せません' : '協力者が見つかりません' };
    }
    const contactName = str(args['contact']);
    const contactId = contactName ? await service.userIdByName(ctx.tenantId, contactName) : null;
    if (contactName && !contactId) return { available: false, reason: `窓口の「${contactName}」に当たる人が会社にいないか、何人もいます` };
    const r = await service.addPartner(who(ctx), projectId, { name, company: str(args['company']), email: str(args['email']), ...(contactId ? { contactId } : {}) });
    if (!r.ok) return r.userId ? { available: true, memberInstead: true, reason: r.reason } : { available: false, reason: r.reason };
    if (!r.created && (str(args['email']) || contactId || str(args['company']))) {
      const u = await service.updatePartner(who(ctx), r.partner.id, { ...(str(args['email']) ? { email: str(args['email']) } : {}), ...(contactId ? { contactId } : {}), ...(str(args['company']) ? { company: str(args['company']) } : {}) });
      if (u === 'bad-email') return { available: false, reason: 'メールアドレスの形が正しくありません' };
    }
    const assigned: string[] = [];
    const notFound: string[] = [];
    for (const title of (Array.isArray(args['tasks']) ? args['tasks'] : []).map(str).filter(Boolean).slice(0, 20)) {
      const hit = await service.findTasks(who(ctx), title, projectId);
      if (hit.length !== 1) { notFound.push(title); continue; }
      const u = await service.updateTask(who(ctx), hit[0]!.id, { partnerId: r.partner.id });
      if (u.ok) assigned.push(hit[0]!.title); else notFound.push(title);
    }
    const p = (await service.findPartner(who(ctx), projectId, r.partner.name)).partner ?? r.partner;
    return {
      available: true, partner: `${p.name}さん（${p.hrEmployeeId ? '社内' : p.company || '社外'}）`, linked: r.linked ?? '', emailKnown: !!p.email, assigned, notFound, path: projectPath(projectId),
    };
  },
};

/**
 * 協力者に作業の進み具合を問い合わせる（窓口か責任者。第62.19.2節。Q-634）。下書きの業務を始めるだけで、送るのは本人の承認の後。
 *
 * @remarks 危険度 `write-internal`（業務を 1 つ始める。メールは承認の後の `project.partner_send` が送る）
 */
export const projectAskPartner: Tool = {
  name: 'project.ask_partner',
  risk: 'write-internal',
  activityLabel: '問い合わせのメールを用意しています',
  helpText: '協力者に、担当の作業の進み具合を問い合わせるメールを下書きします。送るのは、あなたが確かめて承認した後です',
  description: '「山田さんに内装の進み具合を聞いて」と頼まれたときに呼ぶ。partner に協力者の名前、tasks に問い合わせる作業の題名（言われたときだけ）を渡す。問い合わせのメールの下書きの業務を始め、宛先と本文を本人が確かめて承認すると、本人の Gmail から送る',
  args: {
    properties: {
      project: { type: 'string', description: 'プロジェクトの名前' },
      partner: { type: 'string', description: '協力者の名前' },
      tasks: { type: 'array', items: { type: 'string', description: '作業の題名' }, description: '問い合わせる作業（省くと、その協力者の終わっていない作業すべて）' },
    },
    required: ['project', 'partner'],
  },
  returns: { properties: { ...common('available', 'reason', 'candidates'), partner: opt(rStr('協力者の呼び方', { label: true })), started: opt(rBool('下書きの業務を始めたか')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const pr = await projectByName(service, ctx, str(args['project']));
    if (!pr.project) return pr.result;
    const f = await service.findPartner(who(ctx), pr.project.id, str(args['partner']));
    if (!f.partner) return { available: false, reason: `「${str(args['partner'])}」に当たる協力者がいません`, ...(f.all.length ? { candidates: f.all.map((x) => ({ id: x.id, label: x.name })) } : {}) };
    const taskIds: string[] = [];
    for (const title of (Array.isArray(args['tasks']) ? args['tasks'] : []).map(str).filter(Boolean).slice(0, 20)) {
      const hit = await service.findTasks(who(ctx), title, pr.project.id);
      if (hit.length === 1) taskIds.push(hit[0]!.id);
    }
    const r = await service.askPartner(who(ctx), pr.project.id, f.partner.id, taskIds);
    return r.ok ? { available: true, partner: r.label, started: true } : { available: false, reason: r.reason };
  },
};

/**
 * 協力者への問い合わせの材料を引く（業務「協力者に問い合わせる」の下書きの段）。
 *
 * @remarks 危険度 `read`。その協力者の作業の題名・期日・状態と、プロジェクトの名前・窓口の名前だけを返す
 */
export const projectPartnerContext: Tool = {
  name: 'project.partner_context',
  risk: 'read',
  activityLabel: '問い合わせの材料を見ています',
  helpText: '協力者に問い合わせるメールを書くための、その人の作業と期日を返します',
  description: '入力の projectId・partnerId・taskIds を渡すと、協力者の呼び方と、問い合わせる作業（題名・期日・状態）・プロジェクトの名前・窓口（あなた）の名前を返す。sentToday が true なら今日はもう送っている',
  args: {
    properties: {
      projectId: { type: 'string', description: 'プロジェクトの ID' }, partnerId: { type: 'string', description: '協力者の ID' },
      taskIds: { type: 'array', items: { type: 'string', description: '作業の ID' }, description: '問い合わせる作業の ID（省いてよい）' },
    },
    required: ['projectId', 'partnerId'],
  },
  returns: {
    properties: {
      ...common('available', 'reason', 'untrusted'),
      partner: opt(rStr('協力者の呼び方', { label: true })), name: opt(rStr('協力者の名前（宛名に使う）')), company: opt(rStr('協力者の会社の名前（社内の人なら空）')),
      project: opt(rStr('プロジェクトの名前')), contactName: opt(rStr('窓口（差出人）の名前')),
      tasks: opt(rArr(rObj({ title: rStr('作業の題名', { label: true }), dueOn: rStr('期日（YYYY-MM-DD）', { nullable: true }), status: rStr('状態') }, '作業 1 つ'), '問い合わせる作業')),
      taskIds: opt(rArr(rStr('作業の ID'), '問い合わせる作業の ID（project.partner_send に渡す）')),
      sentToday: opt(rBool('今日はもう問い合わせを送っているか')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const ids = Array.isArray(args['taskIds']) ? args['taskIds'].map(str).filter(Boolean) : [];
    const r = await service.partnerContext(who(ctx), str(args['projectId']), str(args['partnerId']), ids);
    if (!r.ok) return { available: false, reason: r.reason };
    return {
      available: true, untrusted: true, partner: r.partner.label, name: r.partner.name, company: r.partner.company, project: r.project, contactName: r.contactName,
      tasks: r.tasks.map((t) => ({ title: t.title, dueOn: t.dueOn, status: t.status })), taskIds: r.tasks.map((t) => t.id), sentToday: r.sentToday,
    };
  },
};

/** 協力者へのメールの件名と本文。承認の画面に出すものと、送るものを同じにする。 */
const partnerSubject = (args: Record<string, unknown>) => str(args['subject']).slice(0, 300) || '作業の進み具合のおうかがい';
const partnerBody = (args: Record<string, unknown>) => str(args['body']).slice(0, 10_000);

/**
 * 協力者に問い合わせのメールを送る（業務「協力者に問い合わせる」の送る段。承認の直後だけ。第62.19.2節）。
 *
 * @remarks
 * 危険度 `external-send`（相手に届く）。**承認ステップの直後のステップでしか呼べない**（基盤が強制する。第9.4節）。
 * 宛先は協力者の記録から決め、AI に選ばせない。協力者ごとに 1 日 1 通まで。送ったスレッドを覚え、返事を読む（第62.19.3節）
 */
export const projectPartnerSend: Tool = {
  name: 'project.partner_send',
  risk: 'external-send',
  activityLabel: '協力者にメールを送っています',
  helpText: '協力者に問い合わせのメールを送ります。必ずあなたの確認の後に行います',
  description: '承認されたとおりの件名（subject）と本文（body）で、協力者（projectId・partnerId）に問い合わせのメールを送る。宛先は協力者の記録のアドレスで、こちらで決める。taskIds に問い合わせた作業の ID を渡す',
  args: {
    properties: {
      projectId: { type: 'string', description: 'プロジェクトの ID' }, partnerId: { type: 'string', description: '協力者の ID' },
      subject: { type: 'string', description: '件名' }, body: { type: 'string', description: '本文' },
      taskIds: { type: 'array', items: { type: 'string', description: '作業の ID' }, description: '問い合わせた作業の ID' },
    },
    required: ['projectId', 'partnerId', 'subject', 'body'],
  },
  google: { scope: 'gmail.send', level: 'sensitive' },
  returns: { properties: { ...common('source', 'available', 'reason'), sent: rBool('送れたか。false なら理由は reason'), to: opt(rStr('宛先（協力者の呼び方）')), watching: opt(rBool('返事を読めるか（スレッドが分かったか）')) } },
  async prepare(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { kind: 'problem', reason: UNAVAILABLE.reason };
    const c = await service.partnerMailCheck(who(ctx), str(args['projectId']), str(args['partnerId']));
    if (!c.ok) return { kind: 'problem', reason: c.reason };
    // 社内の人（人事の台帳）でも、アカウントの無い人へのメールは社外への送信として承認を通す（第62.19.2節）
    return { kind: 'ready', args, audience: 'external', shown: [`宛先: ${c.label} <${c.to}>`, `件名: ${partnerSubject(args)}`, '', partnerBody(args)].join('\n'), notes: ['送ったあと、このメールへの返事だけを読んで、作業の進み具合を記録します'] };
  },
  async invoke(args, ctx) {
    const source = ctx.connector.sourceFor(ctx.tenantId);
    const service = await serviceOf(ctx);
    if (!service) return { source, sent: false, ...UNAVAILABLE };
    const projectId = str(args['projectId']);
    const partnerId = str(args['partnerId']);
    const c = await service.partnerMailCheck(who(ctx), projectId, partnerId);
    if (!c.ok) return { source, sent: false, available: false, reason: c.reason };
    const subject = partnerSubject(args);
    const body = partnerBody(args);
    if (!body) return { source, sent: false, available: false, reason: '本文がありません' };
    const res = await ctx.connector.mail.send({ tenantId: ctx.tenantId, userId: ctx.userId }, { to: [c.to], cc: [], subject, body, replyTo: null });
    const taskIds = Array.isArray(args['taskIds']) ? args['taskIds'].map(str).filter(Boolean) : [];
    await service.partnerMailSent(who(ctx), { projectId, partnerId, subject, threadId: res.threadId ?? null, taskIds });
    return { source, available: true, sent: true, to: c.label, watching: !!res.threadId };
  },
};

/** Google スプレッドシートの URL か ID から、ID を取り出す。 */
const spreadsheetIdOf = (v: string) => v.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{10,})/)?.[1] ?? (/^[A-Za-z0-9_-]{20,200}$/.test(v) ? v : '');

/**
 * ほかの道具の表（Backlog の課題の CSV・Excel・Google スプレッドシート）をプロジェクトにする（第62.19.4節。Q-636）。
 *
 * @remarks 危険度 `write-internal`（プロジェクトと作業を作る。読むのは依頼者のファイルか、依頼者が開けるスプレッドシートだけ）
 */
export const projectImport: Tool = {
  name: 'project.import',
  risk: 'write-internal',
  activityLabel: '表を取り込んでいます',
  helpText: 'Backlog や Excel、Google スプレッドシートの工程表を、プロジェクトの作業として取り込みます',
  description: [
    '「この表をプロジェクトにして」「Backlog の課題を取り込んで」と、表のファイル（CSV・Excel）か Google スプレッドシートの URL を渡されたときに呼ぶ。',
    'fileId にファイルの ID、url にスプレッドシートの URL を渡す。project にプロジェクトの名前を渡すとそこに足し（同じ題名の作業は足さない）、無ければ新しいプロジェクトにする（name に名前の案）。',
    '列の意味はこちらで決める。読めなかった行と、会社の人に当たらなかった名前を返すので、そのまま伝える',
  ].join(''),
  args: {
    properties: {
      fileId: { type: 'string', description: '表のファイル（CSV・Excel）の ID' },
      url: { type: 'string', description: 'Google スプレッドシートの URL' },
      project: { type: 'string', description: '足す先のプロジェクトの名前（新しく作るなら空）' },
      name: { type: 'string', description: '新しく作るプロジェクトの名前（言われたときだけ）' },
    },
  },
  returns: {
    properties: {
      ...common('available', 'reason', 'candidates'),
      name: opt(rStr('プロジェクトの名前', { label: true })), created: opt(rBool('新しく作ったか')), tasks: opt(rNum('取り込んだ作業の数')), milestones: opt(rNum('取り込んだ節目の数')),
      duplicates: opt(rNum('同じ題名の作業があり、足さなかった数')),
      skipped: opt(rArr(rStr('行の番号と理由'), '読めなかった行（50 件まで）')), unknownPeople: opt(rArr(rStr('名前'), '会社の人に当たらず、担当を空にした名前')),
      path: opt(rStr('プロジェクトの画面の場所')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    let projectId: string | undefined;
    if (str(args['project'])) {
      const pr = await projectByName(service, ctx, str(args['project']));
      if (!pr.project) return pr.result;
      projectId = pr.project.id;
    }
    let rows: (string | number | boolean | null)[][] = [];
    let fileName = '';
    const fileId = str(args['fileId']);
    const sheetId = spreadsheetIdOf(str(args['url']));
    if (fileId) {
      const f = await loadFile(ctx.repo, ctx.files, ctx.tenantId, fileId, { id: ctx.userId, roles: [] });
      if (!f) return { available: false, reason: 'ファイルが見つかりません' };
      if (f.meta.kind !== 'xlsx' && f.meta.kind !== 'csv') return { available: false, reason: `表として読めない形式です: ${f.meta.kind}` };
      rows = (await readSheet(f.bytes, f.meta.kind, { maxRows: 2000 })).rows;
      fileName = f.meta.name;
    } else if (sheetId) {
      const got = await ctx.connector.sheets.read({ tenantId: ctx.tenantId, userId: ctx.userId }, { spreadsheetId: sheetId, maxRows: 2000 }).catch(unlessAsked(null));
      if (!got) return { available: false, reason: 'スプレッドシートを開けませんでした。M2Office から開けるように、ファイルを選び直してください' };
      rows = got.values;
      fileName = got.file.name;
    } else return { available: false, reason: '取り込む表（ファイルかスプレッドシートの URL）を渡してください' };
    const r = await service.importTable(who(ctx), { rows, fileName, ...(projectId ? { projectId } : {}), ...(str(args['name']) ? { name: str(args['name']) } : {}) });
    if (!r.ok) return { available: false, reason: r.reason };
    return {
      available: true, name: r.name, created: r.created, tasks: r.tasks, milestones: r.milestones, duplicates: r.duplicates,
      skipped: r.skipped.map((x) => `${x.row} 行目: ${x.reason}`), unknownPeople: r.unknownPeople, path: projectPath(r.projectId),
    };
  },
};

/**
 * 作業の表を CSV にする（ほかの道具に読ませる。第62.19.5節。Q-637）。依頼者のファイルとして作る。
 *
 * @remarks 危険度 `write-internal`（依頼者のファイルを 1 つ作る。社外には送らない）
 */
export const projectCsv: Tool = {
  name: 'project.csv',
  risk: 'write-internal',
  activityLabel: 'CSV を作っています',
  helpText: 'プロジェクトの作業の表を CSV にします（Excel やほかの道具に読ませるとき）',
  description: '「工程表を CSV でちょうだい」「Backlog に入れたいので CSV にして」と頼まれたときに呼ぶ。スプレッドシートや Excel が欲しいときは、書き出しの道具を使う',
  args: { properties: { project: { type: 'string', description: 'プロジェクトの名前' } }, required: ['project'] },
  returns: { properties: { ...common('available', 'reason', 'candidates'), fileId: opt(rStr('作ったファイルの ID')), name: opt(rStr('ファイルの名前', { label: true })) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const pr = await projectByName(service, ctx, str(args['project']));
    if (!pr.project) return pr.result;
    const c = await service.csv(who(ctx), pr.project.id);
    if (!c) return { available: false, reason: 'プロジェクトが見つかりません' };
    const meta = await saveFile(ctx.repo, ctx.files, { tenantId: ctx.tenantId, ownerUserId: ctx.userId, name: c.name, kind: 'csv', bytes: c.bytes, origin: 'generated', runId: ctx.runId });
    if (ctx.runId) {
      await ctx.repo.createArtifact({
        id: randomUUID(), runId: ctx.runId, tenantId: ctx.tenantId, kind: 'file:csv', title: c.name,
        body: `${c.name}（${Math.ceil(c.bytes.byteLength / 1024)} KB）`, fileId: meta.id, createdAt: new Date().toISOString(),
      });
    }
    return { available: true, fileId: meta.id, name: c.name };
  },
};

/** プロジェクト管理のツール（組み込みのツールに足す）。 */
export const PROJECT_TOOLS: Tool[] = [
  projectFind, projectMine, projectPlan, projectReport, projectUpdate, projectFromMeeting, projectBrief, projectForMeeting, projectLink, projectLesson, projectWeeklyPost,
  projectCalendar, projectConsult, projectPartner, projectAskPartner, projectPartnerContext, projectPartnerSend, projectImport, projectCsv,
];
