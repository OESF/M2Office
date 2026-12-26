/**
 * @file AI が拡張機能を作る処理のテストで共に使う部品（決まった答えを返す推論・偽の置き場・機材の貸し出しの下書き）。
 *
 * @see 仕様書 第50.8節・第50.19.5節・第50.19.6節・第50.19.10節
 */

import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, type CrewGuide, type TenantSettings } from '@m2office/shared';
import {
  BUILTIN_TOOLS, ExtTableService, ExtensionBuilder, ExtensionLifecycle, MemoryExtRecordStore, MemoryExtensionUsageStore, MemoryExtensionVersionStore,
  MemoryRuleFiringStore, MemoryTemplateShareStore, ToolRegistry, decodeFiles, loadExtensionFiles,
  type ConversationDigest, type ExtensionPackage, type InstalledExtension, type LlmProvider, type PrivateExtension,
} from '../src/index.js';

/** 内蔵のツールの登録簿。 */
export const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

/** 機材の貸し出しの下書き。 */
export const DRAFT = {
  name: 'equipment-lending', title: '機材の貸し出し', description: '機材の貸し出しを記録し、誰が何を借りているかに答える',
  instructions: '貸し出しの頼みは loans に足す。返したら状態を返却済みにする。', help: '機材の貸し出しの台帳です。',
  examples: ['プロジェクターを田中さんに貸した', 'いま貸し出し中の機材は？'],
  tables: [
    { key: 'equipment', name: '機材', scope: 'shared', fields: [{ key: 'name', name: '機材の名前', type: 'text', required: true, search: true }] },
    {
      key: 'loans', name: '貸し出し', scope: 'shared', title: 'item', fields: [
        { key: 'item', name: '機材', type: 'ref', table: 'equipment', required: true },
        { key: 'borrower', name: '借りた人', type: 'text' },
        { key: 'due', name: '返す予定日', type: 'date' },
        { key: 'status', name: '状態', type: 'choice', choices: ['貸し出し中', '修理中', '返却済み'], default: '貸し出し中' },
      ],
    },
  ],
  summary: '機材と貸し出しの 2 つの表を作りました',
};

/** 決まった答えを順に返す推論。 */
export function fakeLlm(answers: string[]): LlmProvider & { calls: number } {
  const llm = {
    name: 'fake',
    calls: 0,
    async complete() { llm.calls++; return { text: answers.shift() ?? '{}', tokensUsed: 0 }; },
  };
  return llm as unknown as LlmProvider & { calls: number };
}

/**
 * 偽の置き場と、それを使う作る処理。`official` は公式の配布元にある拡張機能。
 *
 * @param extra.templates 公式のひな形（入れ替えられるよう、同じ配列を読み続ける。第50.19.10節）
 * @param extra.deployment 配備の形（既定はクラウド版）
 * @param extra.fetch GitHub から読むときの fetch
 */
export function setup(official: ExtensionPackage[] = [], extra: { templates?: ExtensionPackage[]; deployment?: 'cloud' | 'onsite'; fetch?: typeof fetch } = {}) {
  const privates: PrivateExtension[] = [];
  let settings: TenantSettings = structuredClone(DEFAULT_TENANT_SETTINGS);
  const installed: string[] = [];
  const records_: InstalledExtension[] = [];
  const audits: string[] = [];
  const notifications: { userId: string; title: string; body: string }[] = [];
  const auditRows: { action: string; occurredAt: string }[] = [];
  const digests: ConversationDigest[] = [];
  const learningOff = new Set<string>();
  const repo = {
    listPrivateExtensions: async () => privates,
    savePrivateExtension: async (p: PrivateExtension) => { const i = privates.findIndex((x) => x.extensionId === p.extensionId); if (i >= 0) privates[i] = p; else privates.push(p); },
    installExtension: async (r: InstalledExtension) => {
      installed.push(`${r.extensionId}@${r.version}`);
      const i = records_.findIndex((x) => x.extensionId === r.extensionId);
      if (i >= 0) records_[i] = r; else records_.push(r);
    },
    listInstalledExtensions: async () => records_,
    setExtensionEnabled: async (_t: string, id: string, on: boolean) => { const x = records_.find((r) => r.extensionId === id); if (x) x.enabled = on; return !!x; },
    setExtensionDisplayName: async (_t: string, id: string, name: string | null) => { const x = records_.find((r) => r.extensionId === id); if (x) x.displayName = name; return !!x; },
    setExtensionIconName: async (_t: string, id: string, icon: string | null) => { const x = records_.find((r) => r.extensionId === id); if (x) x.iconName = icon; return !!x; },
    patchExtensionGuide: async (_t: string, id: string, patch: CrewGuide) => { const x = records_.find((r) => r.extensionId === id); if (x) x.guide = { ...x.guide, ...patch }; return !!x; },
    listUsers: async () => [
      { id: 'u-admin', tenantId: 't1', email: 'a@x.example', displayName: '管理者', roles: ['admin'], status: 'active' },
      { id: 'u-admin2', tenantId: 't1', email: 'b@x.example', displayName: '副管理者', roles: ['admin'], status: 'active' },
      { id: 'u-sato', tenantId: 't1', email: 's@x.example', displayName: '佐藤', roles: ['member'], status: 'active' },
    ],
    createNotification: async (n: { userId: string; title: string; body: string }) => { notifications.push(n); },
    appendAudit: async (e: { action: string; occurredAt: string }) => { audits.push(e.action); auditRows.push(e); },
    listAuditSince: async (_t: string, actions: string[], limit: number) => auditRows.filter((a) => actions.includes(a.action)).reverse().slice(0, limit),
    listUserGroupIds: async () => [],
    getUserSettings: async (_t: string, userId: string) => ({ ...DEFAULT_USER_SETTINGS, memory: { ...DEFAULT_USER_SETTINGS.memory, learning: !learningOff.has(userId) } }),
    listConversationDigests: async (_t: string, userId: string, limit: number) => digests.filter((d) => d.userId === userId).sort((a, b) => b.day.localeCompare(a.day)).slice(0, limit),
    getTenantSettings: async () => settings,
    findTenantById: async () => ({ id: 't1', name: 'ひかり工房', subdomain: 'hikari-kobo', workspaceDomain: 'hikari.example' }),
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, v: unknown) => { settings = { ...settings, [section]: v }; },
  };
  const templates = extra.templates ?? [];
  // 会社の呼び名と会社のアイコンを、本物の置き場の組み立て（ExtensionHub.forTenant）と同じに付ける（第54.8.2節・第54.8.3節）
  const aliased = <T extends { pkg: ExtensionPackage; installed: InstalledExtension | null }>(e: T): T & { originalName?: string; companyIcon?: string } => {
    const alias = e.installed?.displayName?.trim();
    const icon = e.installed?.iconName ? { companyIcon: e.installed.iconName } : {};
    return alias && alias !== e.pkg.manifest.name
      ? { ...e, ...icon, pkg: { ...e.pkg, manifest: { ...e.pkg.manifest, name: alias } }, originalName: e.pkg.manifest.name } : { ...e, ...icon };
  };
  const hub = {
    templatePackages: () => templates,
    validateImport: async (_t: string, files: Map<string, Uint8Array>) => loadExtensionFiles(files, registry, {}),
    forTenant: async () => ({
      registry,
      isAvailable: () => true,
      entries: [
        ...official.map((pkg) => aliased({ pkg, origin: 'official' as const, installed: records_.find((r) => r.extensionId === pkg.manifest.id) ?? null, needsReconsent: false, active: true })),
        // 自社専用のものは、入っていて有効なときだけ使える（入れずに保存しただけのものは使えない）
        ...privates.map((p) => {
          const rec = records_.find((r) => r.extensionId === p.extensionId) ?? null;
          return aliased({ pkg: loadExtensionFiles(decodeFiles(p.files), registry, {}).pkg!, origin: 'private' as const, installed: rec, needsReconsent: false, active: !!rec?.enabled });
        }),
      ],
    }),
  };
  const records = new MemoryExtRecordStore();
  const versions = new MemoryExtensionVersionStore();
  const usage = new MemoryExtensionUsageStore();
  const firings = new MemoryRuleFiringStore();
  const shares = new MemoryTemplateShareStore();
  const builder = new ExtensionBuilder({
    hub: hub as never, repo: repo as never, records, versions, usage, shares, deployment: extra.deployment ?? 'cloud', ...(extra.fetch ? { fetch: extra.fetch } : {}),
  });
  const tables = new ExtTableService({ store: records, usage, repo: { listUsers: async () => [], getFile: async () => null, createNotification: async () => undefined, appendAudit: async () => undefined } as never });
  /** 使い捨てと定着の処理。`llm` は先回りの推論（作る推論も同じものを使う）。 */
  const lifecycle = (llm: LlmProvider) => new ExtensionLifecycle({
    hub: hub as never, repo: repo as never, usage, firings, versions, builder, llmFor: async () => llm,
  });
  return {
    builder, repo: repo as unknown as Repository, privates, installed, installedRecords: records_, audits, notifications, records, versions, tables, usage, firings, digests, learningOff, lifecycle, shares, templates,
    settings: () => settings,
  };
}

