/**
 * @file AI が動かすものと人が動かすものを、会社の状態に応じて REST と MCP に振り分ける（仕様書 第14.3.6.2節・第14.3.6.3節）。
 */

import type { ConnectorPrincipal, WorkspaceConnector } from '../../connectors/types.js';
import { ConnectorUnavailableError } from '../../connectors/types.js';
import type { Deployment } from '../../llm/policy.js';
import { noteGoogleUse } from '../use.js';
import { pinnedRoute, type GoogleAgentRoute } from './scope.js';
import type { GoogleAgentState, GoogleAgentStore } from './store.js';

/** 期限の日を読み直すまでの間。 */
const DEADLINE_TTL_MS = 60_000;

/** 日本時間の日（`YYYY-MM-DD`）。 */
function jstDay(ms: number): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(ms));
}

/**
 * 会社のつなぎを決める。
 *
 * @remarks
 * - ローカルの形は、いつも REST（社内の例外。仕様書 第14.3.6.1節の 4）
 * - 期限の日までは、`mcp` に切り替えた会社だけが MCP
 * - 期限の日からは、`ready` と `mcp` が MCP。準備がそろっていない会社は `stopped`
 * - 状態か期限を読めなければ例外にする。**読めないときに REST へ倒さない**
 */
export class GoogleAgentRoutes {
  private deadlineCache: { day: string; at: number } | null = null;

  constructor(private readonly deps: { store: GoogleAgentStore; deployment: Deployment; now?: () => number }) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  /** 期限の日（`YYYY-MM-DD`）。 */
  async deadline(): Promise<string> {
    if (this.deadlineCache && this.now() - this.deadlineCache.at < DEADLINE_TTL_MS) return this.deadlineCache.day;
    const day = await this.deps.store.deadline();
    this.deadlineCache = { day, at: this.now() };
    return day;
  }

  /** 期限の日を迎えたか。 */
  async pastDeadline(): Promise<boolean> {
    return jstDay(this.now()) >= await this.deadline();
  }

  /** 記録の上の状態。ローカルの形は、いつも `rest`。 */
  async state(tenantId: string): Promise<GoogleAgentState> {
    if (this.deps.deployment === 'onsite') return 'rest';
    return (await this.deps.store.link(tenantId))?.state ?? 'rest';
  }

  /** AI が動かすものの、いまのつなぎ。1 回の実行の中では、始めたときのものを保つ。 */
  async of(tenantId: string): Promise<GoogleAgentRoute> {
    if (this.deps.deployment === 'onsite') return 'rest';
    const route = await pinnedRoute(tenantId, () => this.resolve(tenantId));
    // 実行の途中で期限の日を迎えたら、REST のままにしない
    return route === 'rest' && await this.pastDeadline() ? this.resolve(tenantId) : route;
  }

  private async resolve(tenantId: string): Promise<GoogleAgentRoute> {
    const state = await this.state(tenantId);
    if (state === 'mcp') return 'mcp';
    if (!await this.pastDeadline()) return 'rest';
    return state === 'ready' ? 'mcp' : 'stopped';
  }
}

/** 準備がそろっていない会社で、AI が動かす Google の読み書きを断る文。 */
export const GOOGLE_AGENT_NOT_READY = '管理者の準備が要ります。Google の決まりが変わったため、AI が Google のデータを読み書きするには、管理者ページの「接続」で準備を済ませる必要があります';

/**
 * REST と MCP の振り分け。
 *
 * @remarks **`agent` の呼び出しは、`mcp` の会社では REST に 1 回も届かない**（仕様書 第14.3.6.11節の 2。テストで見張る）
 */
export class GoogleAgentRoutingConnector implements WorkspaceConnector {
  constructor(private readonly rest: WorkspaceConnector, private readonly mcp: WorkspaceConnector, private readonly routes: Pick<GoogleAgentRoutes, 'of'>, private readonly grants?: Pick<GoogleAgentStore, 'grant'>) {}

  sourceFor(tenantId: string) { return this.rest.sourceFor(tenantId); }

  /** 止まっている会社では `undefined`（呼んだときに、わけを伝えて断る）。 */
  async agentGrant(p: ConnectorPrincipal): Promise<{ scopes: string[] } | null | undefined> {
    return this.grants && await this.routes.of(p.tenantId) === 'mcp' ? this.grants.grant(p.tenantId, p.userId) : undefined;
  }

  mail = this.route('mail');
  calendar = this.route('calendar');
  tasks = this.route('tasks');
  chat = this.route('chat');
  slides = this.route('slides');
  drive = this.route('drive');
  docs = this.route('docs');
  sheets = this.route('sheets');
  directory = this.route('directory');
  meet = this.route('meet');
  forms = this.route('forms');
  contacts = this.route('contacts');

  private route<K extends Exclude<keyof WorkspaceConnector, 'sourceFor' | 'agentGrant'>>(service: K): WorkspaceConnector[K] {
    type Ops = Record<string, ((...a: unknown[]) => unknown) | undefined>;
    return new Proxy({}, {
      get: (_t, op: string) => {
        const rest = this.rest[service] as unknown as Ops;
        if (typeof rest[op] !== 'function') return undefined;
        return async (p: ConnectorPrincipal, ...args: unknown[]) => {
          const route = p.by === 'person' ? 'rest' : await this.routes.of(p.tenantId);
          if (route === 'stopped') throw new ConnectorUnavailableError('not-ready', GOOGLE_AGENT_NOT_READY);
          const target = route === 'rest' ? rest : this.mcp[service] as unknown as Ops;
          const out = await target[op]!(p, ...args);
          noteGoogleUse();
          return out;
        };
      },
    }) as WorkspaceConnector[K];
  }
}
