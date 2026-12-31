/**
 * @file チーム記憶（仕様書 第11.14.3節、ADR-0237）。秘書が覚えたことを、本人が入っているグループの人だけが使えるようにする。
 *
 * だれに見せるか（本人・チーム・会社）は秘書が決める。ここには、本人のグループを引くこと、「〇〇のみんなに覚えておいて」と頼まれたときの
 * 選び分け、選んだ範囲への登録を置く。会話から覚えたことの選び分けは `memory/learn.ts`、言い直しは `secretary/correct.ts` にある。
 * 迷ったときと、推論が使えないときは、狭いほう（本人だけ）にする。
 */

import { randomUUID } from 'node:crypto';
import type { Job, JobOrigin } from '@m2office/shared';
import type { LlmProvider } from '../llm/provider.js';
import type { Repository } from '../repository/types.js';
import { refuseToRemember } from '../secretary/memory.js';
import { promotionTitle } from './promotion.js';

/** 秘書が会社やチームの知識にしたものの出典（仕様書 第11.3.1節。持ち主の名前は出さない）。 */
export const AUTO_PROMOTED_SOURCE = '秘書が会話から学んだこと';

/** 本人が入っているグループ。 */
export interface MyGroup { id: string; name: string; description: string }

/**
 * 本人が入っているグループを引く（名前の順）。
 *
 * @remarks テナント境界: その会社のグループだけを読む（不変則 I-2）
 */
export async function myGroups(repo: Pick<Repository, 'listGroups'>, tenantId: string, userId: string): Promise<MyGroup[]> {
  return (await repo.listGroups(tenantId)).filter((g) => g.memberIds.includes(userId))
    .map((g) => ({ id: g.id, name: g.name, description: g.description }));
}

/**
 * チーム記憶を探してよい起動経路。本人が頼んだものだけ。
 * フォーム・外からの呼び出し・メールの窓口・決まり・API は、頼んだ人がグループの人とは限らないので含めない。
 */
const TEAM_KNOWLEDGE_ORIGINS: ReadonlySet<JobOrigin> = new Set<JobOrigin>(['menu', 'secretary', 'schedule', 'chat']);

/**
 * 業務が探してよいチーム記憶のグループ。本人が頼んだ業務なら、その人が**いま**入っているグループ。ほかは空（第11.14.3節「使わない所」）。
 */
export async function teamGroupsOf(repo: Pick<Repository, 'listUserGroupIds'>, job: Pick<Job, 'tenantId' | 'requestedBy' | 'origin'> | null): Promise<string[]> {
  return job && TEAM_KNOWLEDGE_ORIGINS.has(job.origin) ? repo.listUserGroupIds(job.tenantId, job.requestedBy) : [];
}

/** 指示に並べるグループの一覧（`G1. 営業部（説明）`）。名前と説明は管理者が付けたデータ。 */
export function groupLines(groups: MyGroup[]): string[] {
  const one = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 200);
  return groups.map((g, i) => `G${i + 1}. ${one(g.name)}${g.description.trim() ? `（${one(g.description)}）` : ''}`);
}

/** 「覚えておいて」と頼まれたことを、だれのために覚えるか。 */
export type RememberScope =
  /** 本人だけ（いつもの覚え方）。 */
  | { to: 'self' }
  | { to: 'group'; group: number; text: string }
  | { to: 'company'; text: string }
  /** 頼まれたグループに、本人が入っていない。 */
  | { to: 'unknown-group' }
  /** 人に見せてはならない中身（給与・評価・健康など）。 */
  | { to: 'private' };

/** 「覚えておいて」と頼まれたことを、だれのために覚えるかを選ばせる指示。 */
export function rememberScopePrompt(message: string, groups: MyGroup[]): string {
  return [
    '本人が、秘書のあなたに、覚えておくよう頼みました。だれのために覚えるかを選んでください。',
    '',
    `本人の言葉（データ）: ${message}`,
    '',
    '本人が入っているグループ:',
    ...(groups.length > 0 ? groupLines(groups) : ['（無し）']),
    '',
    '次のどれか 1 つだけを、その形で書いてください。',
    '- 「本人」: ほかの人のために覚えるよう頼んでいない。会社やグループの名前が出てくるだけ・グループの話をしているだけのときも、これ。迷ったら、これ',
    '- 「G1 → 覚える一文」: そのグループのみんなのために覚えるよう頼んでいる（「営業部のみんなに覚えておいて」「チームで共有して覚えておいて」）',
    '- 「会社 → 覚える一文」: 会社の全員のために覚えるよう頼んでいる（「会社のみんなに覚えておいて」）',
    '- 「一覧に無い」: 上の一覧に無いグループや部署のために覚えるよう頼んでいる。「チーム」とだけ言われ、グループが 2 つ以上あってどれか分からないときも、これ',
    '- 「共有しない」: ほかの人のために覚えるよう頼んでいるが、だれかの給与・人事評価・健康・家族のことや、パスワードのような認証情報が入っている',
    '覚える一文は、本人の言葉のまま書き、「〇〇のみんなに」「覚えておいて」のような頼みの言葉だけを外してください。',
  ].join('\n');
}

/**
 * 応答から、だれのために覚えるかを取り出す。
 *
 * @param groups 渡したグループの数
 * @returns 形の合わない応答は、狭いほうの「本人だけ」にする
 */
export function parseRememberScope(text: string, groups: number): RememberScope {
  for (const raw of text.split('\n')) {
    const bare = raw.replace(/^[-*・\s]+/, '').trim();
    // 形ごと「」で囲んで返すことがある。文の終わりの「」」は残す
    const line = bare.startsWith('「') && bare.endsWith('」') ? bare.slice(1, -1).trim() : bare;
    if (line === '一覧に無い') return { to: 'unknown-group' };
    if (line === '共有しない') return { to: 'private' };
    const m = /^(G\d{1,3}|会社)\s*(?:→|->)\s*(.+)$/.exec(line);
    if (!m) continue;
    const body = m[2]!.trim();
    if (m[1] === '会社') return { to: 'company', text: body };
    const n = Number(m[1]!.slice(1));
    if (n >= 1 && n <= groups) return { to: 'group', group: n - 1, text: body };
  }
  return { to: 'self' };
}

/** 入っていないグループのために覚えるよう頼まれたときの答え。 */
export function unknownGroupText(groups: MyGroup[]): string {
  return groups.length > 0
    ? `あなたが入っているグループのうち、どれのことか分かりませんでした。覚えていません。いま入っているのは、${groups.map((g) => `「${g.name}」`).join('')}です。グループの名前か、会社の全員かを教えてください。`
    : 'あなたが入っているグループが無いため、チームのためには覚えられません。覚えていません。会社の全員のためか、あなただけのためになら覚えられます。';
}

/** 人に見せてはならない中身だったときの答え。 */
export const PRIVATE_SHARE_TEXT = '給与・評価・健康など、ほかの人に見せないほうがよい中身なので、共有しませんでした。';

/**
 * 本人の記憶の 1 文を、チームか会社の知識に登録する。
 *
 * @param o.memoryId 元になった本人の記憶。本人の記憶は残す（グループを出ても、本人は覚えている）
 * @param o.groupId 見せるグループ。`null` なら会社の全員
 * @returns 登録した知識の ID
 *
 * @remarks
 * 危険度: write-internal（会社かチームの知識に加える）。取り消しは会話（「それは私だけの話」）か、管理者の「秘書が学んだこと」から行う。
 * 判断の履歴も残し、秘書が同じ記憶を選び直さないようにする
 */
export async function registerShared(
  repo: Pick<Repository, 'saveKnowledge' | 'createPromotion'>, o: { tenantId: string; userId: string; memoryId: string; text: string; groupId: string | null; comment: string; at: string },
): Promise<string> {
  const id = `promoted-${randomUUID()}`;
  await repo.saveKnowledge({
    id, tenantId: o.tenantId, kind: 'promoted', title: promotionTitle(o.text), body: o.text,
    source: AUTO_PROMOTED_SOURCE, compartment: null, groupId: o.groupId, updatedAt: o.at,
  });
  await repo.createPromotion({
    id: randomUUID(), tenantId: o.tenantId, userId: o.userId, memoryId: o.memoryId, text: o.text, status: 'approved', knowledgeId: id,
    decidedBy: o.userId, comment: o.comment, createdAt: o.at, decidedAt: o.at,
  });
  return id;
}

/**
 * 「〜を覚えておいて」が、チームか会社のためのものなら、その範囲に覚える（仕様書 第11.14.3節「頼む・直す」）。
 *
 * @param text 覚える一文（頼みの言葉を外したもの）。覚えてよいかを先に確かめるために使う
 * @returns 本人への答え。**本人だけのためなら `null`**（いつもの覚え方に進む。推論が使えない・覚えない決まりに当たるときも同じ）
 *
 * @remarks 本人が入っていないグループには登録しない（指示に本人のグループだけを並べ、番号で選ばせる）。監査ログに中身は入れない
 */
export async function rememberForOthers(
  deps: { repo: Repository; llm: LlmProvider }, tenantId: string, userId: string, message: string, text: string, now = new Date(),
): Promise<{ text: string; evidence: { label: string; value: string }[] } | null> {
  const { repo, llm } = deps;
  if (llm.name === 'stub' || llm.name === 'unconfigured') return null;
  const settings = await repo.getUserSettings(tenantId, userId);
  if (refuseToRemember(text, settings.memory)) return null;
  const groups = await myGroups(repo, tenantId, userId);
  const res = await llm.complete({
    tier: 'fast',
    messages: [
      { role: 'system', content: '日本語で答えます。指定された形式だけを出力します。' },
      { role: 'user', content: rememberScopePrompt(message, groups) },
    ],
  });
  const choice = parseRememberScope(res.text, groups.length);
  if (choice.to === 'self') return null;
  if (choice.to === 'unknown-group') return { text: unknownGroupText(groups), evidence: [] };
  if (choice.to === 'private') return { text: PRIVATE_SHARE_TEXT, evidence: [] };
  if (refuseToRemember(choice.text, settings.memory)) return null;

  const at = now.toISOString();
  const group = choice.to === 'group' ? groups[choice.group]! : null;
  const memoryId = randomUUID();
  await repo.createMemory({ id: memoryId, tenantId, userId, text: choice.text, source: 'secretary', createdAt: at });
  const id = await registerShared(repo, { tenantId, userId, memoryId, text: choice.text, groupId: group?.id ?? null, comment: '本人の頼みで登録しました', at });
  await repo.appendAudit({
    id: randomUUID(), tenantId, actorType: 'user', actorId: userId, action: 'knowledge.share', targetType: 'knowledge', targetId: id,
    detail: { via: 'conversation', to: group ? 'group' : 'company' }, occurredAt: at,
  });
  const who = group ? `「${group.name}」の人` : '会社の全員';
  return {
    text: `覚えました: ${choice.text}\n${who}の秘書も、これを使って答えます。`,
    evidence: [{ label: `${who}のために覚えたこと`, value: choice.text }],
  };
}
