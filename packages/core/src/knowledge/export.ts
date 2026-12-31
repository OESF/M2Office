/**
 * @file 会社の知識の書き出し（仕様書 第11.14.2節、ADR-0237）。会社の決まり・議事録・秘書が学んだことを、OKF v0.2 の形の ZIP にする。
 *
 * - 1 件を Markdown 1 つにし、`company-rules/`・`minutes/`・`learned/` に分け、`index.md` に一覧を置く
 * - 会社の決まりは、施行している版・次に施行する版・前の版・廃止したものを入れる。議事録の削除したものと、秘書が学んだことのしまったものは入れない
 * - **書き出す人が入っている権限区画のものだけを入れる。** 入らなかったものは、区画の名前を出さずに件数だけを書く（第16.3節）
 * - チーム記憶（第11.14.3節）は、グループの名前を添えて入れる（書き出せるのは、一覧ですべて見られる管理者だけ）
 * - 登録した人の名前は書かない（`human:admin`・`process:m2office-secretary`）
 */

import type { KnowledgeItem, KnowledgeVersion, Repository } from '../repository/types.js';
import { zipStream, type ZipEntry } from '../closing/zip.js';
import { OKF_VERSION, okfFileBase, okfFrontMatter, okfLabel, okfLink, okfText } from '../okf.js';

/** 書き出しに使う読み出し。 */
export type KnowledgeExportRepo = Pick<Repository, 'listKnowledge' | 'listKnowledgeVersions' | 'getKnowledgeVersion' | 'listGroups'>;

/** 書き出した件数（監査ログに残す。ファイルの数で数える）。 */
export interface KnowledgeExportCounts {
  /** 入れたファイルの数（一覧を除く）。 */
  count: number;
  rules: number;
  minutes: number;
  learned: number;
  /** 入っていない権限区画のため、入れなかったファイルの数。 */
  hidden: number;
}

const ADMIN = 'human:admin';
const SECRETARY = 'process:m2office-secretary';
const FOLDERS = { rule: 'company-rules', minutes: 'minutes', learned: 'learned' } as const;
const TYPES = { rule: '会社の決まり', minutes: '議事録', learned: '秘書が学んだこと' } as const;

/** 書き出す文書 1 つ。本文は、ZIP に流すときに読む（前の版が多くても、全部を一度に持たない）。 */
interface Doc {
  category: keyof typeof FOLDERS;
  /** 一覧に出す題名。 */
  title: string;
  file: string;
  /** `stable`（いまのもの）・`draft`（施行日が先の版）・`deprecated`（前の版・廃止したもの）。 */
  status: 'stable' | 'draft' | 'deprecated';
  source: string;
  at: string;
  effectiveFrom: string | null;
  version: number | null;
  /** 廃止した日。 */
  retiredAt: string | null;
  /** チーム記憶なら、見せているグループの名前。 */
  team: string | null;
  /** 前の版から見た、いまの版。 */
  newer: Pick<Doc, 'title' | 'file'> | null;
  body(): Promise<string>;
}

/** 文書の題名（秘書が学んだことには題名が無いことがあるので、本文の頭を使う）。 */
const titleOf = (k: { title: string; body: string }) => k.title.trim() || okfLabel(k.body.slice(0, 200)).slice(0, 40) || '無題';

/** 日本時間の日付。 */
const jstDay = (at: string | Date) => new Date(new Date(at).getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

/** 文書 1 つを Markdown にする。 */
async function render(d: Doc): Promise<string> {
  const by = d.category === 'rule' ? ADMIN : SECRETARY;
  const at = new Date(d.at).toISOString();
  const url = /^https?:\/\/\S+$/.test(d.source.trim()) ? d.source.trim() : null;
  const title = okfLabel(d.title);
  return [
    ...okfFrontMatter([
      `type: ${okfText(TYPES[d.category])}`,
      `title: ${okfText(title)}`,
      ...(url ? [`resource: ${okfText(url)}`] : []),
      `generated: { by: ${okfText(by)}, at: ${okfText(at)} }`,
      // 人が確かめたと言えるのは、管理者が登録した決まりだけ
      ...(d.category === 'rule' ? [`verified: { by: ${okfText(ADMIN)}, at: ${okfText(at)} }`] : []),
      `status: ${okfText(d.status)}`,
      ...(url ? ['sources:', `  - id: ${okfText('original')}`, `    resource: ${okfText(url)}`] : []),
    ]),
    `# ${title}`,
    '',
    ...(d.version ? [`- 版: 第 ${d.version} 版`] : []),
    ...(d.effectiveFrom ? [`- 施行日: ${d.effectiveFrom}`] : []),
    ...(d.team ? [`- 使える人: ${okfLabel(d.team)}`] : []),
    ...(d.retiredAt ? [`- 廃止した日: ${jstDay(d.retiredAt)}`] : []),
    ...(d.newer ? [`- 新しい版: [${okfLabel(d.newer.title)}](${okfLink(d.newer.file)})`] : []),
    ...(d.source.trim() ? [`- 出典: ${url ? `<${url}>` : okfLabel(d.source)}`] : []),
    `- 更新した日: ${jstDay(d.at)}`,
    '',
    await d.body(),
    '',
  ].join('\n');
}

/** 一覧（`index.md`）。入れなかったものは、区画の名前を出さずに件数だけを書く。 */
function indexOf(docs: Doc[], hidden: number, now: Date): string {
  const line = (d: Doc) => `* [${okfLabel(d.title)}](${okfLink(`${FOLDERS[d.category]}/${d.file}`)})${d.effectiveFrom ? ` - ${d.effectiveFrom} 施行` : ''}${d.team ? ` - ${okfLabel(d.team)}` : ''}`;
  const section = (title: string, list: Doc[]) => (list.length ? [`## ${title}`, '', ...list.map(line), ''] : []);
  const rules = docs.filter((d) => d.category === 'rule');
  return [
    ...okfFrontMatter([`okf_version: ${okfText(OKF_VERSION)}`]),
    '# 会社の知識', '',
    `- 書き出した日: ${jstDay(now)}`,
    ...(hidden ? [`- 書き出した人が見られないため、入れていないもの: ${hidden} 件`] : []),
    '',
    ...section('会社の決まり', rules.filter((d) => d.status === 'stable')),
    ...section('これから施行する決まり', rules.filter((d) => d.status === 'draft')),
    ...section('議事録', docs.filter((d) => d.category === 'minutes')),
    ...section('秘書が学んだこと', docs.filter((d) => d.category === 'learned')),
    ...section('前の版と、廃止した決まり', rules.filter((d) => d.status === 'deprecated')),
  ].join('\n');
}

/**
 * 会社の知識を ZIP にする。
 *
 * @param compartments 書き出す人が入っている権限区画（`listUserCompartments`）
 * @returns ファイルの名前・件数・流れる中身
 * @remarks テナント境界: `tenantId` の会社のものだけを読む（不変則 I-2）。監査ログは、呼ぶ側が件数だけを残す
 */
export async function exportKnowledge(
  repo: KnowledgeExportRepo, tenantId: string, compartments: readonly string[], now: Date,
): Promise<{ name: string; counts: KnowledgeExportCounts; body: AsyncGenerator<Uint8Array> }> {
  const visible = (c: string | null) => c === null || compartments.includes(c);
  const docs: Doc[] = [];
  const used = new Set<string>();
  let hidden = 0;
  /** 重ならないファイル名を決める（題名と ID の一部。大文字と小文字を区別しない置き場でも重ならないようにする）。 */
  const fileOf = (k: KnowledgeItem, title: string, suffix = '') => {
    const base = `${okfFileBase(title, '無題')} (${k.id.replace(/[^A-Za-z0-9]/g, '').slice(-8)})${suffix}`;
    let name = `${base}.md`;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-${n}.md`;
    used.add(name.toLowerCase());
    return name;
  };

  const items = await repo.listKnowledge(tenantId, { all: true, groups: 'all' });
  const teams = new Map((await repo.listGroups(tenantId)).map((g) => [g.id, g.name]));
  for (const k of items) {
    const category = k.category ?? 'rule';
    const active = (k.status ?? 'active') === 'active';
    if (category !== 'rule' && !active) continue;
    // 前の版は、その版の区画と、いまの区画の両方に入っている人にだけ渡す（後から区画に入れた決まりの前の版を出さない）
    const versions: KnowledgeVersion[] = category === 'rule' ? ((await repo.listKnowledgeVersions(tenantId, k.id)) ?? []).filter((v) => !v.current) : [];
    if (!visible(k.compartment)) { hidden += 1 + versions.length; continue; }
    const title = titleOf(k);
    const current: Doc = {
      category, title, file: fileOf(k, title), status: active ? 'stable' : 'deprecated', source: k.source, at: k.updatedAt,
      effectiveFrom: category === 'rule' ? k.effectiveFrom ?? null : null, version: category === 'rule' ? k.version ?? null : null,
      retiredAt: active ? null : k.statusAt ?? null, newer: null, team: k.groupId ? teams.get(k.groupId) ?? '削除したグループ' : null, body: async () => k.body,
    };
    docs.push(current);
    for (const v of versions) {
      if (!visible(v.compartment)) { hidden++; continue; }
      docs.push({
        category, title: `${v.title.trim() || title}（第 ${v.version} 版）`, file: fileOf(k, v.title || title, ` 第${v.version}版`),
        status: v.pending && active ? 'draft' : 'deprecated', source: v.source, at: v.savedAt, effectiveFrom: v.effectiveFrom, version: v.version,
        retiredAt: null, team: null, newer: v.pending ? null : current,
        // 一覧を作った後に、残す期間を過ぎて消えることがある。推測で埋めない
        body: async () => (await repo.getKnowledgeVersion(tenantId, k.id, v.version))?.body ?? '（この版の本文を取得できませんでした）',
      });
    }
  }

  const count = (c: Doc['category']) => docs.filter((d) => d.category === c).length;
  async function* entries(): AsyncGenerator<ZipEntry> {
    const entry = (path: string, text: string): ZipEntry => { const bytes = new TextEncoder().encode(text); return { path, size: bytes.length, body: [bytes] }; };
    yield entry('index.md', indexOf(docs, hidden, now));
    for (const d of docs) yield entry(`${FOLDERS[d.category]}/${d.file}`, await render(d));
  }
  return {
    name: `knowledge-${jstDay(now)}.zip`,
    counts: { count: docs.length, rules: count('rule'), minutes: count('minutes'), learned: count('learned'), hidden },
    body: zipStream(entries(), now),
  };
}
