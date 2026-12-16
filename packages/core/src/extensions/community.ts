/**
 * @file 拡張機能のコミュニティの配布元（仕様書 第54.7.2節、第 0.670.0 版、Q-454）。
 *
 * M2Office 本体とは別の GitHub の公開のリポジトリに置いた目録（`catalog.json`）を読み、載っている拡張機能を、
 * 目録に書いた**コミットの版**のフォルダから読む（載せたあとに中身がすり替わらない）。
 * 運営は載せる前に読むが、動きは保証しない（第54.7.3節）。読んだものは、ファイルからの取り込みと同じ確かめに通す（第12.9.2節）。
 * 目録の場所は配備ごとの設定（`M2O_COMMUNITY_CATALOG`）で、製品の既定値には書かない。空ならコミュニティは出さない。
 * 読む先は GitHub の決まった宛先（`raw.githubusercontent.com` と `api.github.com`）だけで、会社のことは何も送らない。
 */

import { randomUUID } from 'node:crypto';
import { isCrewIcon } from '@m2office/shared';
import { fetchGithubFolder } from './github.js';
import type { ExtensionFiles } from './loader.js';
import type { ExtensionEntry } from './hub.js';
import type { Repository } from '../repository/types.js';

/** 目録の 1 件。 */
export interface CatalogEntry {
  /** 拡張機能の ID（読んだ拡張機能の ID と同じでなければ入れない）。 */
  id: string;
  name: string;
  description: string;
  /** 作った人（GitHub の名前など）。 */
  author: string;
  /** ライセンス（SPDX の名前など）。 */
  license: string;
  /** 版（読んだ拡張機能の版と同じでなければ入れない）。 */
  version: string;
  /** リポジトリの中のフォルダ。 */
  path: string;
  /** 読むコミット（40 桁）。 */
  commit: string;
  /** アイコンの名前（`m2office-icon`。第54.8.3節）。目録を作るときに入れる。無いか一覧に無ければ出さない。 */
  icon?: string;
}

/** 目録から下げたもの。 */
export interface WithdrawnEntry {
  id: string;
  /** 下げた理由（管理者に知らせる）。 */
  reason: string;
}

/** 目録。 */
export interface CommunityCatalogData {
  entries: CatalogEntry[];
  withdrawn: WithdrawnEntry[];
}

/** 目録の置き場（GitHub のリポジトリ）。 */
export interface CatalogSource {
  owner: string;
  repo: string;
  /** 目録を読む版（ブランチ・タグ）。既定は `main`。 */
  ref: string;
}

/** 目録の上限。 */
export const CATALOG_LIMITS = { entries: 500, withdrawn: 500, nameChars: 60, descriptionChars: 300, reasonChars: 300, bytes: 1024 * 1024 };

const NAME = /^[A-Za-z0-9_.-]+$/;
const ID = /^[a-z0-9][a-z0-9.-]{1,79}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const VERSION = /^\d+\.\d+\.\d+([.-][0-9A-Za-z.-]+)?$/;

/**
 * 目録の置き場の URL を読む（`https://github.com/{持ち主}/{リポジトリ}` か、`…/tree/{版}`）。
 *
 * @returns 読めなければ `null`（コミュニティを出さない）
 */
export function parseCatalogSource(url: string | undefined | null): CatalogSource | null {
  if (!url?.trim()) return null;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.port) return null;
  const [owner, repo, kind, ref, ...rest] = u.pathname.split('/').filter(Boolean).map((p) => decodeURIComponent(p));
  if (!owner || !repo || rest.length > 0) return null;
  if (kind !== undefined && (kind !== 'tree' || !ref)) return null;
  const r = ref ?? 'main';
  if (![owner, repo, r].every((p) => NAME.test(p))) return null;
  return { owner, repo: repo.replace(/\.git$/, ''), ref: r };
}

/**
 * `catalog.json` を読んで確かめる。形の合わない行は除き、理由を返す（ほかの行は使う）。
 */
export function parseCatalog(text: string): { catalog: CommunityCatalogData; problems: string[] } {
  const problems: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { catalog: { entries: [], withdrawn: [] }, problems: [`目録が JSON として読めません: ${(err as Error).message}`] };
  }
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const entries: CatalogEntry[] = [];
  const list = Array.isArray(o['extensions']) ? (o['extensions'] as unknown[]).slice(0, CATALOG_LIMITS.entries) : [];
  if (!Array.isArray(o['extensions'])) problems.push('目録に extensions（クルーの並び）がありません');
  for (const [i, v] of list.entries()) {
    const e = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
    const entry: CatalogEntry = {
      id: str(e['id'], 80), name: str(e['name'], CATALOG_LIMITS.nameChars), description: str(e['description'], CATALOG_LIMITS.descriptionChars),
      author: str(e['author'], 80), license: str(e['license'], 80), version: str(e['version'], 40), path: str(e['path'], 300), commit: str(e['commit'], 40).toLowerCase(),
    };
    const at = `目録の ${i + 1} 番目（${entry.id || '名前なし'}）`;
    if (!ID.test(entry.id)) { problems.push(`${at}: id が形に合いません`); continue; }
    if (entries.some((x) => x.id === entry.id)) { problems.push(`${at}: id が重なっています`); continue; }
    if (!entry.name) { problems.push(`${at}: name がありません`); continue; }
    if (!entry.license) { problems.push(`${at}: license がありません`); continue; }
    if (!VERSION.test(entry.version)) { problems.push(`${at}: version が形に合いません`); continue; }
    if (!COMMIT.test(entry.commit)) { problems.push(`${at}: commit は 40 桁のコミットの ID で書いてください`); continue; }
    if (!entry.path || entry.path.split('/').some((p) => !p || p === '.' || p === '..' || !NAME.test(p))) { problems.push(`${at}: path が形に合いません`); continue; }
    if (isCrewIcon(e['icon'])) entry.icon = e['icon'];
    entries.push(entry);
  }
  const withdrawn = (Array.isArray(o['withdrawn']) ? (o['withdrawn'] as unknown[]) : []).slice(0, CATALOG_LIMITS.withdrawn).flatMap((v) => {
    const w = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
    const id = str(w['id'], 80);
    return ID.test(id) ? [{ id, reason: str(w['reason'], CATALOG_LIMITS.reasonChars) || '理由は書かれていません' }] : [];
  });
  // 下げたものは並べない
  return { catalog: { entries: entries.filter((e) => !withdrawn.some((w) => w.id === e.id)), withdrawn }, problems };
}

/** コミュニティの配布元の依存。 */
export interface CommunityCatalogDeps {
  /** 目録の置き場の URL（`M2O_COMMUNITY_CATALOG`）。空ならコミュニティを出さない。 */
  source: string | undefined | null;
  /** 読み込みの口（試すときに差し替える）。 */
  fetch?: typeof fetch;
  /** 目録を覚えておく長さ。既定は 1 時間。 */
  ttlMs?: number;
  now?: () => number;
}

/** 目録を読んだ結果。 */
export type CatalogResult = { ok: true; catalog: CommunityCatalogData; problems: string[] } | { ok: false; reason: string };

/**
 * コミュニティの配布元。目録はサーバーごとに覚えておき（既定 1 時間）、読めないときは前に読めたものを使う。
 *
 * @remarks 危険度: read。GitHub から読むだけで、会社のことは何も送らない（会社をまたいで同じ目録を使う）
 */
export class CommunityCatalog {
  private readonly source: CatalogSource | null;
  private cached: { at: number; result: Extract<CatalogResult, { ok: true }> } | null = null;

  constructor(private readonly deps: CommunityCatalogDeps) {
    this.source = parseCatalogSource(deps.source);
  }

  /** この M2Office でコミュニティを使うか（目録の置き場が決まっているか）。 */
  get enabled(): boolean {
    return this.source !== null;
  }

  /** 目録の置き場の URL（画面に出す）。 */
  get url(): string | null {
    return this.source ? `https://github.com/${this.source.owner}/${this.source.repo}` : null;
  }

  /** 目録を返す（覚えておいたものがあればそれを）。 */
  async catalog(): Promise<CatalogResult> {
    if (!this.source) return { ok: false, reason: 'この M2Office ではコミュニティの配布元を使っていません' };
    const now = (this.deps.now ?? Date.now)();
    if (this.cached && now - this.cached.at < (this.deps.ttlMs ?? 60 * 60_000)) return this.cached.result;
    const { owner, repo, ref } = this.source;
    try {
      const res = await (this.deps.fetch ?? fetch)(`https://raw.githubusercontent.com/${owner}/${repo}/${ref}/catalog.json`, {
        headers: { 'User-Agent': 'M2Office' }, redirect: 'error', signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`目録を読めませんでした（${res.status}）`);
      const text = await res.text();
      if (text.length > CATALOG_LIMITS.bytes) throw new Error('目録が大きすぎます');
      const { catalog, problems } = parseCatalog(text);
      const result = { ok: true as const, catalog, problems };
      this.cached = { at: now, result };
      return result;
    } catch (err) {
      // 読めないときは前に読めたものを使う（GitHub が一時的に止まっても、並べたものが消えないように）
      if (this.cached) return this.cached.result;
      return { ok: false, reason: (err as Error).message.startsWith('目録') ? (err as Error).message : `コミュニティの目録を読めませんでした（${(err as Error).message}）` };
    }
  }

  /**
   * 目録の 1 件を、決めたコミットのフォルダから読む。
   *
   * @returns 読んだファイル。目録に無い・下げた・読めないときは理由
   */
  async read(id: string): Promise<{ ok: true; entry: CatalogEntry; files: ExtensionFiles } | { ok: false; reason: string; problems?: string[] }> {
    const c = await this.catalog();
    if (!c.ok) return c;
    const withdrawn = c.catalog.withdrawn.find((w) => w.id === id);
    if (withdrawn) return { ok: false, reason: `このクルーはコミュニティの目録から下げられています（${withdrawn.reason}）` };
    const entry = c.catalog.entries.find((e) => e.id === id);
    if (!entry || !this.source) return { ok: false, reason: 'コミュニティの目録にありません' };
    const read = await fetchGithubFolder({ owner: this.source.owner, repo: this.source.repo, ref: entry.commit, path: entry.path }, this.deps.fetch ?? fetch);
    if (read.problems.length > 0) return { ok: false, reason: '取り込めませんでした', problems: read.problems };
    return { ok: true, entry, files: read.files };
  }
}

/**
 * 頼みの言葉に合う目録の行を探す（名前・説明・作った人に言葉が含まれるもの。合うものが多い順）。
 *
 * @param max 返す数の上限
 */
export function searchCatalog(entries: readonly CatalogEntry[], query: string, max = 10): CatalogEntry[] {
  const words = query.toLowerCase().split(/[\s　、。・,]+/).filter((w) => w.length > 0);
  if (words.length === 0) return entries.slice(0, max);
  return entries
    .map((e) => {
      const hay = `${e.name} ${e.description} ${e.author} ${e.id}`.toLowerCase();
      return { e, score: words.filter((w) => hay.includes(w)).length };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((x) => x.e);
}

/**
 * 入れているコミュニティの拡張機能のうち、目録から下げられたものを切り、管理者に理由を知らせる（第54.7.2節。ワーカーが会社ごとに呼ぶ）。
 * 同じ出どころ（ID とコミット）で切るのは一度だけ。管理者が理由を読んでスイッチを入れ直したら、もう切らない。
 *
 * @returns 切った拡張機能の ID
 * @remarks 危険度: write-internal。その会社の拡張機能のスイッチを切るだけで、データは消さない
 */
export async function reviewWithdrawn(
  deps: { repo: Pick<Repository, 'listUsers' | 'setExtensionEnabled' | 'appendAudit' | 'listAuditSince' | 'createNotification'>; catalog: CommunityCatalog; entries(tenantId: string): Promise<readonly ExtensionEntry[]> },
  tenantId: string, now: Date = new Date(),
): Promise<string[]> {
  if (!deps.catalog.enabled) return [];
  const mine = (await deps.entries(tenantId)).filter((e) => e.community && e.installed);
  if (mine.length === 0) return [];
  const c = await deps.catalog.catalog();
  if (!c.ok) return [];
  const hit = mine.flatMap((e) => {
    const w = c.catalog.withdrawn.find((x) => x.id === e.community!.id);
    return w ? [{ e, w }] : [];
  });
  if (hit.length === 0) return [];
  const done = await deps.repo.listAuditSince(tenantId, ['extension.withdrawn'], 500);
  const admins = (await deps.repo.listUsers(tenantId)).filter((u) => u.roles.includes('admin') && u.status === 'active');
  const off: string[] = [];
  for (const { e, w } of hit) {
    const id = e.pkg.manifest.id;
    if (done.some((a) => a.targetId === id && (a.detail as { commit?: string }).commit === e.community!.commit)) continue;
    if (e.installed!.enabled) await deps.repo.setExtensionEnabled(tenantId, id, false);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId, actorType: 'system', actorId: 'system', action: 'extension.withdrawn', targetType: 'extension', targetId: id,
      detail: { commit: e.community!.commit, reason: w.reason, wasEnabled: e.installed!.enabled }, occurredAt: now.toISOString(),
    });
    for (const a of admins) {
      await deps.repo.createNotification({
        id: randomUUID(), tenantId, userId: a.id, kind: 'extension', runId: null, readAt: null, createdAt: now.toISOString(),
        title: `コミュニティのクルー「${e.pkg.manifest.name}」を切りました`,
        body: `コミュニティの目録から下げられました（理由: ${w.reason}）。データは消していません。理由を読んで使い続けるなら、管理者ページの「クルー」でスイッチを入れ直せます。`,
      });
    }
    off.push(id);
  }
  return off;
}
