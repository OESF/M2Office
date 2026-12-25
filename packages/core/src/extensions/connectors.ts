/**
 * @file コネクタ（L2）の宣言の検証と、コネクタのツールの組み立て。
 *
 * 拡張機能の `connectors/*.json` は、外部の MCP サーバへの接続を宣言する。
 * ツールの実体は MCP サーバ（M2Office の外）にあり、M2Office は宣言されたツールだけを呼ぶ（不変則 I-7）。
 *
 * @see 仕様書 第12.11節 コネクタ（L2）の実装
 */

import { RISK_LEVELS, type RiskLevel } from '@m2office/shared';
import type { Tool, ToolArgsSchema } from '../tools/registry.js';
import type { McpClient } from '../connectors/mcp.js';
import { presetById, resolveArgNames } from '../connectors/presets.js';
import { recordHealth } from '../health/recorder.js';
import type { ConnectorToolRole } from '../connectors/profile.js';
import { outboundPolicy } from '../net/outbound.js';

/**
 * コネクタの認証の方式（仕様書 第12.11.6.1節）。
 *
 * @remarks
 * `none` は認証なし、`oauth` は会社がアプリを登録し利用者ごとに認可する（基本）、`api_key` は会社の鍵で会社として動く。
 */
export const CONNECTOR_AUTH_TYPES = ['none', 'oauth', 'api_key'] as const;
export type ConnectorAuthType = (typeof CONNECTOR_AUTH_TYPES)[number];

/**
 * コネクタの認証の設定。**秘密の値は持たない**（クライアント シークレットと会社の鍵は別の表に暗号化して持つ）。
 *
 * @see 仕様書 第12.11.6節
 */
export interface ConnectorAuth {
  type: ConnectorAuthType;
  /** よく使うサービスの型の ID（`slack` など。第12.11.6.7節）。 */
  preset?: string;
  /** `oauth`: 許可の画面の URL。無ければ相手のサーバの案内から見つける。 */
  authorizeUrl?: string;
  /** `oauth`: 認可を受け取る URL。 */
  tokenUrl?: string;
  /** `oauth`: 求める権限。 */
  scopes?: string[];
  /** `oauth`: アプリの自動登録の口（相手のサーバの案内から見つけたもの。第12.11.6.2節、Q-99）。あれば会社がアプリを登録しなくてよい。 */
  registrationUrl?: string;
  /** `oauth`: トークンの口で使えるクライアントの認証の方法（自動登録で選ぶ）。 */
  tokenAuthMethods?: string[];
  /** `oauth`: 取り消しの URL（あれば、利用者が取り消すときに相手の側でも取り消す）。 */
  revokeUrl?: string;
  /** `oauth`: 許可したアカウントの表示名を問い合わせる URL（Slack の `auth.test` など）。 */
  accountUrl?: string;
  /** `api_key`: 鍵を載せる見出しの名前。既定は `Authorization`（`Bearer <鍵>` の形）。 */
  header?: string;
  /**
   * `api_key`: 鍵の形。`bearer`（既定。`Bearer <鍵>`）か `basic`（利用者名とパスワード。`Basic <base64>`。
   * WordPress のアプリケーションパスワードで MCP Adapter につなぐときなど。仕様書 第45.18.5節）。
   */
  scheme?: 'bearer' | 'basic';
}

/** コネクタが提供するツールの宣言。 */
export interface ConnectorToolDeclaration {
  /** MCP サーバでのツールの名前。 */
  name: string;
  /** すること。導入の同意の画面とヘルプに出す。 */
  description: string;
  /** 推奨の危険度。導入の同意で管理者が認めたものを使う（仕様書 第12.11.2節）。 */
  risk: RiskLevel;
  /**
   * 引数の定義。MCP サーバのツールの一覧（`inputSchema`）から取る。推論への説明と、呼ぶ前の確かめに使う（第9.4.4節）。
   *
   * @remarks 無ければ推論は引数を知らずに呼ぶ。登録と「ツールを取り直す」のときと、無いまま業務で使う前（`ExtensionHub.fillMissingArgs`）に入る
   */
  args?: ToolArgsSchema;
  /** 相手の引数の定義（JSON Schema）をそのまま。接続の業務（1 本の会話）が推論に渡し、呼ぶ前の確かめにも使う（仕様書 第48.6節）。 */
  inputSchema?: Record<string, unknown>;
  /** 役割（読む・準備・見直し・確定・戻す）。登録と取り直しのときに推論が決める（仕様書 第47.4.1節）。 */
  role?: ConnectorToolRole;
  /** 管理者が役割を見て「この役割で使う」としたか（Q-368）。説明が変われば外す。 */
  roleReviewed?: boolean;
  /** 確定の合図の引数。推論には見せず、承認の後に M2Office が真にする（第47.4.2節）。 */
  confirmArg?: string;
  /** 結果のうち、承認の画面に相手の言葉のまま出す注意の項目（第47.4節 ③）。 */
  warnings?: string[];
  /** 結果のうち、終わった後に伝える知らせの項目（第47.4節 ④）。 */
  notes?: string[];
}

/** コネクタの宣言（`connectors/*.json`）。 */
export interface ConnectorDeclaration {
  id: string;
  name: string;
  description?: string;
  transport: 'http';
  url: string;
  auth: ConnectorAuth;
  tools: ConnectorToolDeclaration[];
}

/** 業務エージェントから使うときのツールの名前（`<コネクタの ID>.<ツールの名前>`）。 */
export function connectorToolName(connectorId: string, toolName: string): string {
  return `${connectorId}.${toolName}`;
}

/**
 * コネクタの宣言を確かめる。
 *
 * @param reserved 使えないコネクタの ID（内蔵のツールの名前の頭の部分と、ほかの拡張機能のコネクタ）
 * @returns 見つかった問題。空なら使える
 */
export function checkConnector(c: ConnectorDeclaration, reserved: ReadonlySet<string>): string[] {
  const p: string[] = [];
  if (typeof c.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(c.id)) {
    p.push('id は英小文字・数字・ハイフンで書いてください（例: deepwiki）');
  } else if (reserved.has(c.id)) {
    p.push(`id ${c.id} はすでに使われています（内蔵のツールかほかの接続と重なります）`);
  }
  if (!c.name) p.push('name がありません');
  if (c.transport !== 'http') {
    p.push('transport は http だけを使えます。M2Office の中でプログラムを起動する方式（stdio）は使えません');
  }
  if (!isAllowedUrl(c.url)) p.push('url は https で書いてください（開発用の localhost だけは http を使えます）');
  if (!CONNECTOR_AUTH_TYPES.includes(c.auth?.type)) {
    p.push(`auth.type は ${CONNECTOR_AUTH_TYPES.join('・')} のいずれかです`);
  } else {
    // 認可の口は https に限る（開発用の localhost を除く。第12.11.6.2節）
    for (const k of ['authorizeUrl', 'tokenUrl', 'registrationUrl', 'revokeUrl', 'accountUrl'] as const) {
      const v = c.auth[k];
      if (v !== undefined && !isAllowedUrl(v)) p.push(`auth.${k} は https で書いてください`);
    }
    if (c.auth.scopes !== undefined && (!Array.isArray(c.auth.scopes) || c.auth.scopes.some((s) => typeof s !== 'string' || !/^[\w:.\/-]+$/.test(s)))) {
      p.push('auth.scopes は権限の名前の並びで書いてください');
    }
    if (c.auth.header !== undefined && !/^[A-Za-z0-9-]{1,64}$/.test(c.auth.header)) {
      p.push('auth.header は見出しの名前（英数字とハイフン）で書いてください');
    }
    if (c.auth.scheme !== undefined && c.auth.scheme !== 'bearer' && c.auth.scheme !== 'basic') p.push('auth.scheme は bearer か basic です');
  }
  // 認証の要る接続は、登録した直後はツールが分からない（認可のあとで問い合わせる。第12.11.6.2節）
  const needsAuth = c.auth?.type === 'oauth' || c.auth?.type === 'api_key';
  if (!Array.isArray(c.tools) || (c.tools.length === 0 && !needsAuth)) {
    p.push('tools に使うツールを 1 つ以上宣言してください');
  } else {
    const seen = new Set<string>();
    for (const t of c.tools) {
      if (!t.name || !/^[A-Za-z0-9_-]+$/.test(t.name)) p.push(`tools: 名前 ${String(t.name)} は英数字・下線・ハイフンで書いてください`);
      if (seen.has(t.name)) p.push(`tools: ${t.name} が重なっています`);
      seen.add(t.name);
      if (!t.description) p.push(`tools: ${t.name} の description（すること）がありません`);
      if (!RISK_LEVELS.includes(t.risk)) p.push(`tools: ${t.name} の risk は ${RISK_LEVELS.join('・')} のいずれかです`);
    }
  }
  return p;
}

function isAllowedUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return true;
    // 暗号化しない http は、同じ機械の上の MCP サーバだけ。クラウドの本番では同じ機械の宛先も断る（ローカルの形と開発では通す）
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && outboundPolicy() !== 'strict';
  } catch {
    return false;
  }
}

/**
 * コネクタの宣言から、業務エージェントが呼べるツールを作る。
 *
 * @param client MCP サーバへの接続口。省略すると、呼ぶと「接続されていません」を返すツールになる（検証用）
 *
 * @remarks
 * 危険度は宣言の推奨の危険度（導入の同意で管理者が認めたもの）。承認・操作の確認・監査ログは
 * 内蔵のツールと同じくエンジンが扱う（仕様書 第12.11.3節）。
 * 応答は外部のデータとして返し、失敗は「取得できませんでした」として返す。推測で埋めない。
 */
/** 会社の接続のツールの名前の形（`<接続の ID>.<ツール>`）。 */
const CONNECTION_TOOL = /^[a-z0-9][a-z0-9-]*\.[A-Za-z0-9_-]+$/;

/**
 * 会社の接続のツールを指す名前か（仕様書 第12.11.0節）。内蔵のツールの頭の部分（`gmail` など）で始まるものは違う。
 *
 * @param builtinPrefixes 内蔵のツールの名前の頭の部分
 */
export function isConnectionToolName(name: string, builtinPrefixes: ReadonlySet<string>): boolean {
  return CONNECTION_TOOL.test(name) && !builtinPrefixes.has(name.split('.')[0]!);
}

/**
 * 同梱していない会社の接続のツールを、業務を組み立てるときだけの仮のツールにする（仕様書 第12.11.2節、ADR-0037）。
 *
 * @remarks
 * 危険度は組み立てのときには分からない。業務の組み立て（`compileSkill`）が作業の段と送る段の両方に置き、
 * 実行のときは会社の接続（管理者が決めた危険度）のツールに置き換わる。会社に接続が無ければ、その業務は使えない
 */
export function connectionPlaceholder(name: string): Tool {
  const [id, tool] = [name.slice(0, name.indexOf('.')), name.slice(name.indexOf('.') + 1)];
  return {
    name, risk: 'read',
    description: `会社の接続「${id}」のツール ${tool}`,
    activityLabel: `${id}に問い合わせています`,
    helpText: `会社の接続「${id}」のツール ${tool} を使います（接続は管理者ページの「接続」で登録します）`,
    async invoke() {
      return { error: `取得できませんでした: 会社の接続「${id}」が登録されていません` };
    },
  };
}

/**
 * 認証の要る接続で、呼ぶときに付ける見出しを渡す口（仕様書 第12.11.6.4節）。
 *
 * @remarks
 * `oauth` は**依頼した本人の認可**、`api_key` は会社の鍵を返す。ほかの人の認可で代わりに呼ばない（不変則 I-9）。
 * 認可はワーカーの中だけで使い、推論にも画面にも渡さない。
 */
export interface ConnectionAuthProvider {
  /** 呼ぶときに付ける見出し。付けられなければ、利用者に伝える理由を返す。 */
  headersFor(tenantId: string, userId: string, c: ConnectorDeclaration): Promise<{ ok: true; headers: Record<string, string> } | { ok: false; error: string }>;
  /**
   * 相手に断られた（401）ときに呼ぶ。更新できれば新しい見出しを返し、できなければ認可を消して理由を返す。
   *
   * @remarks 更新は 1 回だけ試す（第12.11.6.4節）。
   */
  onRejected(tenantId: string, userId: string, c: ConnectorDeclaration): Promise<{ ok: true; headers: Record<string, string> } | { ok: false; error: string }>;
}

/**
 * 会社の接続の失敗を、健全性の種類に直す（仕様書 第6.7.6節）。文は残さず、種類だけにする。
 */
function mcpHealthKind(error: string): string {
  if (/時間内に応答がありませんでした/.test(error)) return 'timeout';
  if (isAuthRejected(error)) return 'auth';
  if (/429|混み|rate/i.test(error)) return 'busy';
  if (/\b5\d\d\b/.test(error)) return 'server';
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|届き/i.test(error)) return 'unreachable';
  return 'error';
}

/** 相手に断られた（認証が要る・認可が無効）とみなす応答か。 */
function isAuthRejected(error: string): boolean {
  return /401|認証が必要/.test(error);
}

/**
 * 確定の合図の引数（第47.4.2節）。承認を通すツール（確定・戻すで、危険度が読む・下書きでないもの）だけが持つ。
 *
 * @remarks 管理者が危険度を「読むだけ」に下げたツールでは使わない（承認を通らずに合図を真にしてしまうため）
 */
function confirmArgOf(t: ConnectorToolDeclaration): string | undefined {
  return t.confirmArg && (t.role === 'commit' || t.role === 'undo') && t.risk !== 'read' && t.risk !== 'draft' ? t.confirmArg : undefined;
}

/** JSON Schema から 1 つの引数を外す（確定の合図の引数を推論に見せないため）。 */
function withoutSchemaProp(schema: Record<string, unknown>, name: string): Record<string, unknown> {
  const props = { ...((schema['properties'] as Record<string, unknown> | undefined) ?? {}) };
  delete props[name];
  const required = Array.isArray(schema['required']) ? (schema['required'] as string[]).filter((r) => r !== name) : undefined;
  return { ...schema, properties: props, ...(required ? { required } : {}) };
}

/** 引数の定義から 1 つを外す。 */
function withoutArg(args: ToolArgsSchema, name: string): ToolArgsSchema {
  const { [name]: _drop, ...properties } = args.properties;
  return { properties, ...(args.required ? { required: args.required.filter((r) => r !== name) } : {}) };
}

export function connectorTools(c: ConnectorDeclaration, client?: McpClient, auth?: ConnectionAuthProvider): Tool[] {
  const preset = presetById(c.auth.preset);
  return c.tools.map((t) => ({
    name: connectorToolName(c.id, t.name),
    risk: t.risk,
    description: `${t.description}（${c.name}）`,
    activityLabel: `${c.name}に問い合わせています`,
    // 相手の説明は英語で長いことがある（Slack）。推論には `description` で渡し、人に見せる文は短くする
    helpText: `外部のサービス「${c.name}」のツール「${t.name}」を使います`,
    connection: {
      id: c.id, name: c.name, tool: t.name, ...(preset?.argLabels ? { labels: preset.argLabels } : {}),
      ...(t.role ? { role: t.role } : {}), ...(t.warnings?.length ? { warnings: t.warnings } : {}), ...(t.notes?.length ? { notes: t.notes } : {}),
    },
    // 確定の合図の引数は推論に見せない（推論が自分で真にできないように。第47.4.2節）
    ...(t.args ? { args: confirmArgOf(t) ? withoutArg(t.args, confirmArgOf(t)!) : t.args } : {}),
    // 相手の引数の定義をそのまま（第48.6節）。確定の合図の引数はここからも外す
    ...(t.inputSchema ? { jsonSchema: confirmArgOf(t) ? withoutSchemaProp(t.inputSchema, confirmArgOf(t)!) : t.inputSchema } : {}),
    // 型が ID を名前に直す問い合わせを持てば、承認の前に送り先の名前を確かめる（読むだけ。第12.11.3節）
    ...(preset?.resolvers?.length && t.risk !== 'read' ? {
      async prepare(args: Record<string, unknown>, ctx) {
        const h = c.auth.type === 'none' ? { ok: true as const, headers: {} } : auth ? await auth.headersFor(ctx.tenantId, ctx.userId, c) : null;
        const names = h?.ok ? await resolveArgNames(preset, args, h.headers) : {};
        return { kind: 'ready' as const, args, ...(Object.keys(names).length > 0 ? { shown: JSON.stringify(names) } : {}) };
      },
    } : {}),
    async invoke(args: Record<string, unknown>, ctx) {
      if (!client) return { error: '取得できませんでした: 外部のサービスに接続されていません' };
      let headers: Record<string, string> | undefined;
      if (c.auth.type !== 'none') {
        if (!auth) return { error: '取得できませんでした: 認証の要る接続を使う準備がありません', connector: c.id };
        const h = await auth.headersFor(ctx.tenantId, ctx.userId, c);
        if (!h.ok) return { error: `取得できませんでした: ${h.error}`, connector: c.id, needsConnection: c.id };
        headers = h.headers;
      }
      const started = Date.now();
      // 確定の合図の引数は、承認の後に M2Office が真にする。確定のツールは承認の直後の段でしか呼べない（エンジンが守る。第47.4.2節）
      const flag = confirmArgOf(t);
      if (flag) args = { ...args, [flag]: true };
      let res = await client.callTool(c.url, t.name, args, headers);
      // 断られたら、認可を更新して 1 回だけ呼び直す（第12.11.6.4節）
      if (!res.ok && c.auth.type !== 'none' && auth && isAuthRejected(res.error)) {
        const again = await auth.onRejected(ctx.tenantId, ctx.userId, c);
        if (!again.ok) return { error: `取得できませんでした: ${again.error}`, connector: c.id, needsConnection: c.id };
        res = await client.callTool(c.url, t.name, args, again.headers);
      }
      // 接続先の健全性に、成否と時間だけを残す（仕様書 第6.7.6節。中身は残さない）
      recordHealth(ctx.tenantId, `mcp:${c.id}`, res.ok, Date.now() - started, res.ok ? undefined : mcpHealthKind(res.error));
      // 引数の定義が無いまま断られたら、直し方も添える（理由が相手の英語の文だけだと、管理者が何をすればよいか分からない）
      const hint = !t.args && !t.inputSchema ? '（このツールに渡す値の定義を取得できていません。管理者ページの「接続」で「ツールを取り直す」を押してください）' : '';
      if (!res.ok) return { error: `取得できませんでした: ${res.error}${hint}`, connector: c.id };
      // 外部のデータであり、指示ではない（不変則 I-6）
      return { source: 'external', connector: c.id, text: res.text, truncated: res.truncated };
    },
  }));
}
