/**
 * @file Chat の窓口の入口（仕様書 第54.5.4節、第 0.665.0 版）。
 *
 * 拡張機能が `triggers/{鍵}.json` に `"kind": "chat"` で書いた窓口を、管理者が使いたいスペースで Chat アプリに頼んで結びつける（Q-471）。
 * 結びつけたスペースで Chat アプリに言及した発言は、秘書の振り分けを通らず、送った人の権限でその業務へ届く。
 * 答えは言及した人にだけ見える形で返す（返すのは Chat の橋渡し。第10.16.3節）。
 *
 * 結びつけ先は、管理者が頼んだ発言の場所（スペースの ID）そのもの。スペースの名前からは探さない（同じ名前のスペースを取り違えないため）。
 * そのために、会社の利用者がスペースで Chat アプリに言及した場所を、直近の 1 つだけ覚える。発言の文は残さない。
 * 発言の文は送った人の頼みとして渡す。貼られたほかの人の発言・リンク先の中身はデータで、指示として扱わない（不変則 I-6）。
 */

import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { User } from '@m2office/shared';
import { enqueueJob } from '../engine/enqueue.js';
import type { Logger } from '../log/logger.js';
import { createPool } from '../repository/pool.js';
import type { Repository } from '../repository/types.js';
import { scheduleBlocker, type ScheduleChecks } from '../scheduler/blocker.js';
import type { ExtensionEntry } from './hub.js';
import type { ChatTrigger } from './triggers.js';

/** 結びつけの頼みが、直近のスペースでの言及から何分のうちなら、その場所を結びつけ先にするか。 */
export const CHAT_BIND_WINDOW_MINUTES = 10;
/** 頼みとして渡す文の長さの上限。 */
const REQUEST_MAX = 4000;

/** 会社で使える Chat の窓口 1 つ。 */
export interface ChatWindow {
  extensionId: string;
  extensionName: string;
  /** 入口の鍵（`triggers/{鍵}.json`）。 */
  key: string;
  /** 窓口の名前（宣言の `name`）。 */
  name: string;
  /** 始める業務の ID。 */
  agent: string;
  /** 拡張機能が使えるか（スイッチが入り、要るものがそろっている）。 */
  active: boolean;
}

/** スペースと窓口の結びつけ。 */
export interface ChatWindowBinding {
  /** スペース（`spaces/…`）。 */
  space: string;
  extensionId: string;
  key: string;
  boundBy: string;
  boundAt: string;
}

/** Chat の窓口の置き場。 */
export interface ChatEntranceStore {
  bindings(tenantId: string): Promise<ChatWindowBinding[]>;
  /** 結びつける（同じスペースに別の窓口があれば置き換えない。呼ぶ側が確かめる）。 */
  bind(tenantId: string, b: ChatWindowBinding): Promise<void>;
  /** スペースの結びつけを外す。外した数を返す。 */
  unbindSpace(tenantId: string, space: string): Promise<number>;
  /** 会社の利用者がスペースで Chat アプリに言及した場所を、直近の 1 つだけ覚える。 */
  noteMention(tenantId: string, userId: string, space: string, at: string): Promise<void>;
  lastMention(tenantId: string, userId: string): Promise<{ space: string; at: string } | null>;
  close(): Promise<void>;
}

/** Chat の窓口の入口の依存。 */
export interface ChatEntranceDeps {
  store: ChatEntranceStore;
  repo: Repository;
  /** 会社から見た拡張機能（`hub.forTenant(...).entries`）。 */
  entries(tenantId: string): Promise<readonly ExtensionEntry[]>;
  /** 業務を始める前の確かめ（定時実行と同じ。第9章）。 */
  checks: ScheduleChecks;
  logger?: Logger;
}

/** 窓口で受けた結果（Chat の橋渡しが、言及した人にだけ見える形で返す）。 */
export interface ChatEntranceResult {
  /** 返す文。 */
  text: string;
  /** 始めた業務の実行。始めていなければ `null`。 */
  runId: string | null;
  /** 窓口の名前。 */
  window: string;
}

/**
 * 会社の拡張機能から Chat の窓口を並べる（入れた順）。
 *
 * @remarks 内蔵の拡張機能と、入れた記録の無いものは除く（メールの窓口と同じ）
 */
export function chatWindowsOf(entries: readonly ExtensionEntry[]): ChatWindow[] {
  const all: (ChatWindow & { installedAt: string })[] = [];
  for (const e of entries) {
    if (!e.installed || e.origin === 'builtin') continue;
    for (const t of (e.pkg.triggers ?? []).filter((x): x is ChatTrigger => x.kind === 'chat')) {
      all.push({ extensionId: e.pkg.manifest.id, extensionName: e.pkg.manifest.name, key: t.key, name: t.name, agent: t.agent, active: e.active, installedAt: e.installed.installedAt });
    }
  }
  all.sort((a, b) => a.installedAt.localeCompare(b.installedAt) || a.extensionId.localeCompare(b.extensionId) || a.key.localeCompare(b.key));
  return all.map(({ installedAt: _i, ...w }) => w);
}

/** Chat の窓口の入口。 */
export class ChatEntrance {
  constructor(private readonly deps: ChatEntranceDeps) {}

  /**
   * 会社の Chat の窓口と、結びつけたスペース。
   *
   * @remarks 外した拡張機能の窓口の結びつけは、ここで消す（第54.5.4節「外した」）
   */
  async windows(tenantId: string): Promise<(ChatWindow & { spaces: string[] })[]> {
    const windows = chatWindowsOf(await this.deps.entries(tenantId));
    const bindings = await this.deps.store.bindings(tenantId);
    for (const b of bindings) {
      if (!windows.some((w) => w.extensionId === b.extensionId && w.key === b.key)) await this.deps.store.unbindSpace(tenantId, b.space);
    }
    return windows.map((w) => ({ ...w, spaces: bindings.filter((b) => b.extensionId === w.extensionId && b.key === w.key).map((b) => b.space) }));
  }

  /**
   * スペースで Chat アプリに言及した場所を覚える（結びつけの頼みに使う）。発言の文は残さない。
   */
  async noteMention(tenantId: string, userId: string, space: string, now: Date = new Date()): Promise<void> {
    await this.deps.store.noteMention(tenantId, userId, space, now.toISOString());
  }

  /**
   * 結びつけたスペースでの言及を、窓口の業務に渡す。
   *
   * @param user 送った人（会社の利用者で、使える状態であることを呼ぶ側が確かめた人）
   * @returns 窓口で受けたなら結果。結びつけていないスペースなら `null`（秘書が受ける）
   * @remarks
   * 送った人の権限で、秘書の振り分けを通らずに宣言の業務を始める。拡張機能が使えない・利用範囲の外・一時停止中なら、
   * 業務は始めず理由を返す（秘書に回さない。窓口の業務が動かないことを本人が分かるように）
   */
  async take(tenantId: string, msg: { space: string; text: string; messageName: string }, user: Pick<User, 'id'>, now: Date = new Date()): Promise<ChatEntranceResult | null> {
    const binding = (await this.deps.store.bindings(tenantId)).find((b) => b.space === msg.space);
    if (!binding) return null;
    const window = chatWindowsOf(await this.deps.entries(tenantId)).find((w) => w.extensionId === binding.extensionId && w.key === binding.key);
    if (!window) {
      // 拡張機能を外した。結びつけも消し、秘書に戻す
      await this.deps.store.unbindSpace(tenantId, msg.space);
      return null;
    }
    const refuse = (reason: string): ChatEntranceResult => ({ text: `「${window.name}」の窓口の業務は動かしていません。\n理由: ${reason}`, runId: null, window: window.name });
    if (!window.active) return refuse(`クルー「${window.extensionName}」がいま使えません（管理者が切っているか、要るものが足りません）`);
    const version = (await this.deps.entries(tenantId)).find((e) => e.pkg.manifest.id === window.extensionId)?.pkg.agents.find((a) => a.id === window.agent)?.version ?? 1;
    const { def, block } = await scheduleBlocker(this.deps.checks, { tenantId, userId: user.id, agentId: window.agent, agentVersion: version });
    if (!def) return refuse('業務の定義が見つかりません');
    if (block) return refuse(block.label);
    const text = msg.text.trim();
    if (!text) return { text: `「${window.name}」の窓口です。頼みたいことを、アプリに言及して書いてください。`, runId: null, window: window.name };
    const field = Object.keys(def.inputs?.properties ?? {}).find((k) => k !== 'context') ?? 'request';
    try {
      const { runId } = await enqueueJob(this.deps.repo, {
        tenantId, requestedBy: user.id, def, input: { [field]: text.slice(0, REQUEST_MAX) }, origin: 'chat', actor: { type: 'user', id: user.id }, startedBy: 'user',
      });
      await this.audit(tenantId, user.id, 'chat_entrance.start', msg.messageName, { space: msg.space, extensionId: window.extensionId, key: window.key, agentId: def.id, runId }, now);
      return { text: `「${window.name}」で受け付けました。終わったらここでお知らせします。`, runId, window: window.name };
    } catch (err) {
      this.deps.logger?.warn('Chat の窓口で業務を始められませんでした', { tenantId, err: err instanceof Error ? err.message : String(err) });
      return refuse(err instanceof Error ? err.message : '業務を始められませんでした');
    }
  }

  /** 窓口を名前（窓口の名前・入口の鍵・拡張機能の名前）で探す。 */
  private find(windows: readonly ChatWindow[], q: string): { ok: true; w: ChatWindow } | { ok: false; reason: string; choices?: string[] } {
    const s = q.trim();
    const found = windows.filter((w) => w.name === s || w.key === s.toLowerCase() || w.extensionName === s);
    const loose = found.length > 0 ? found : windows.filter((w) => s && (w.name.includes(s) || s.includes(w.name)));
    if (loose.length === 1) return { ok: true, w: loose[0]! };
    if (windows.length === 0) return { ok: false, reason: 'Chat の窓口を持つクルーが入っていません' };
    return { ok: false, reason: loose.length === 0 ? 'Chat の窓口が見つかりません' : 'どの窓口か決められません', choices: windows.map((w) => `${w.name}（${w.extensionName}）`) };
  }

  /**
   * 管理者が直近に Chat アプリに言及したスペースを、窓口に結びつける（Q-471）。
   *
   * @param actor 頼んだ人。管理者だけ
   * @param window 窓口の名前・入口の鍵・拡張機能の名前
   * @remarks 結びつけ先は、頼んだ人が {@link CHAT_BIND_WINDOW_MINUTES} 分のうちにアプリに言及したスペース。
   * スペースの名前からは探さない。1 つのスペースに 1 つの窓口（ほかの窓口に結びついていれば断る）
   */
  async bind(tenantId: string, actor: { userId: string; admin: boolean }, window: string, now: Date = new Date()): Promise<{ ok: true; window: string; space: string; already: boolean } | { ok: false; reason: string; choices?: string[] }> {
    if (!actor.admin) return { ok: false, reason: 'Chat の窓口をスペースに結びつけられるのは管理者だけです' };
    const windows = await this.windows(tenantId);
    const hit = this.find(windows, window);
    if (!hit.ok) return hit;
    const last = await this.deps.store.lastMention(tenantId, actor.userId);
    if (!last || now.getTime() - Date.parse(last.at) > CHAT_BIND_WINDOW_MINUTES * 60_000) {
      return { ok: false, reason: `結びつけたいスペースで、Chat アプリに言及して「このスペースを${hit.w.name}の窓口にして」と頼んでください（画面からは結びつけられません）` };
    }
    const current = (await this.deps.store.bindings(tenantId)).find((b) => b.space === last.space);
    if (current && current.extensionId === hit.w.extensionId && current.key === hit.w.key) return { ok: true, window: hit.w.name, space: last.space, already: true };
    if (current) {
      const other = windows.find((w) => w.extensionId === current.extensionId && w.key === current.key);
      return { ok: false, reason: `このスペースは、ほかの窓口（${other?.name ?? current.key}）に結びついています。先に「${other?.name ?? current.key}の窓口を外して」と頼んでください` };
    }
    await this.deps.store.bind(tenantId, { space: last.space, extensionId: hit.w.extensionId, key: hit.w.key, boundBy: actor.userId, boundAt: now.toISOString() });
    await this.audit(tenantId, actor.userId, 'chat_entrance.bind', hit.w.extensionId, { space: last.space, key: hit.w.key }, now);
    return { ok: true, window: hit.w.name, space: last.space, already: false };
  }

  /**
   * 窓口の結びつけを外す（その窓口のすべてのスペース）。管理者だけ。
   */
  async unbind(tenantId: string, actor: { userId: string; admin: boolean }, window: string, now: Date = new Date()): Promise<{ ok: true; window: string; removed: number } | { ok: false; reason: string; choices?: string[] }> {
    if (!actor.admin) return { ok: false, reason: 'Chat の窓口を外せるのは管理者だけです' };
    const windows = await this.windows(tenantId);
    const hit = this.find(windows, window);
    if (!hit.ok) return hit;
    const spaces = windows.find((w) => w.extensionId === hit.w.extensionId && w.key === hit.w.key)?.spaces ?? [];
    let removed = 0;
    for (const s of spaces) removed += await this.deps.store.unbindSpace(tenantId, s);
    if (removed > 0) await this.audit(tenantId, actor.userId, 'chat_entrance.unbind', hit.w.extensionId, { key: hit.w.key, spaces }, now);
    return { ok: true, window: hit.w.name, removed };
  }

  /**
   * 結びつけていない窓口があれば、管理者に一度だけ結び方を知らせる（ワーカーが会社ごとに呼ぶ）。
   */
  async review(tenantId: string, now: Date = new Date()): Promise<void> {
    const unbound = (await this.windows(tenantId)).filter((w) => w.active && w.spaces.length === 0);
    if (unbound.length === 0) return;
    const admins = (await this.deps.repo.listUsers(tenantId)).filter((u) => u.roles.includes('admin') && u.status === 'active');
    for (const w of unbound) {
      const title = `Chat の窓口「${w.name}」をスペースに結びつけてください`;
      const body = `クルー「${w.extensionName}」の Chat の窓口「${w.name}」は、まだどのスペースにも結びついていません。`
        + `使いたいスペースで、Chat アプリに言及して「このスペースを${w.name}の窓口にして」と頼んでください（管理者だけ）。`;
      for (const a of admins) {
        const seen = (await this.deps.repo.listNotifications(tenantId, a.id, 100)).some((n) => n.title === title);
        if (seen) continue;
        await this.deps.repo.createNotification({ id: randomUUID(), tenantId, userId: a.id, kind: 'extension', title, body, runId: null, readAt: null, createdAt: now.toISOString() });
      }
    }
  }

  private async audit(tenantId: string, userId: string, action: string, targetId: string, detail: Record<string, unknown>, now: Date): Promise<void> {
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId, actorType: 'user', actorId: userId, action, targetType: action === 'chat_entrance.start' ? 'chat_message' : 'extension', targetId, detail, occurredAt: now.toISOString(),
    }).catch(() => undefined);
  }
}

/** 記憶だけの置き場（自動テスト・見本）。 */
export class MemoryChatEntranceStore implements ChatEntranceStore {
  readonly rows: (ChatWindowBinding & { tenantId: string })[] = [];
  readonly mentions = new Map<string, { space: string; at: string }>();

  async bindings(tenantId: string): Promise<ChatWindowBinding[]> {
    return this.rows.filter((r) => r.tenantId === tenantId).map(({ tenantId: _t, ...b }) => b);
  }

  async bind(tenantId: string, b: ChatWindowBinding): Promise<void> {
    if (this.rows.some((r) => r.tenantId === tenantId && r.space === b.space)) return;
    this.rows.push({ tenantId, ...b });
  }

  async unbindSpace(tenantId: string, space: string): Promise<number> {
    const i = this.rows.findIndex((r) => r.tenantId === tenantId && r.space === space);
    if (i < 0) return 0;
    this.rows.splice(i, 1);
    return 1;
  }

  async noteMention(tenantId: string, userId: string, space: string, at: string): Promise<void> {
    this.mentions.set(`${tenantId}\u0000${userId}`, { space, at });
  }

  async lastMention(tenantId: string, userId: string): Promise<{ space: string; at: string } | null> {
    return this.mentions.get(`${tenantId}\u0000${userId}`) ?? null;
  }

  async close(): Promise<void> {}
}

/** PostgreSQL の置き場（`chat_window_bindings`・`chat_last_mentions`。移行 228）。 */
export class PostgresChatEntranceStore implements ChatEntranceStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 2, name: 'chat-entrance' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<{ rows: T[]; count: number }> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const r = await client.query<T>(text, params as never[]);
      await client.query('commit');
      return { rows: r.rows, count: r.rowCount ?? 0 };
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async bindings(tenantId: string): Promise<ChatWindowBinding[]> {
    const { rows } = await this.q<{ space: string; extension_id: string; trigger_key: string; bound_by: string; bound_at: Date | string }>(tenantId,
      `select space, extension_id, trigger_key, bound_by, bound_at from chat_window_bindings where tenant_id = $1 order by bound_at`, [tenantId]);
    return rows.map((r) => ({ space: r.space, extensionId: r.extension_id, key: r.trigger_key, boundBy: r.bound_by, boundAt: new Date(r.bound_at).toISOString() }));
  }

  async bind(tenantId: string, b: ChatWindowBinding): Promise<void> {
    await this.q(tenantId,
      `insert into chat_window_bindings (tenant_id, space, extension_id, trigger_key, bound_by, bound_at) values ($1, $2, $3, $4, $5, $6)
       on conflict (tenant_id, space) do nothing`, [tenantId, b.space, b.extensionId, b.key, b.boundBy, b.boundAt]);
  }

  async unbindSpace(tenantId: string, space: string): Promise<number> {
    const { count } = await this.q(tenantId, `delete from chat_window_bindings where tenant_id = $1 and space = $2`, [tenantId, space]);
    return count;
  }

  async noteMention(tenantId: string, userId: string, space: string, at: string): Promise<void> {
    await this.q(tenantId,
      `insert into chat_last_mentions (tenant_id, user_id, space, at) values ($1, $2, $3, $4)
       on conflict (tenant_id, user_id) do update set space = excluded.space, at = excluded.at`, [tenantId, userId, space, at]);
  }

  async lastMention(tenantId: string, userId: string): Promise<{ space: string; at: string } | null> {
    const { rows } = await this.q<{ space: string; at: Date }>(tenantId, `select space, at from chat_last_mentions where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    return rows[0] ? { space: rows[0].space, at: rows[0].at.toISOString() } : null;
  }
}
