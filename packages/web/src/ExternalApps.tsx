/**
 * @file 管理者ページ「接続」の「外部のアプリ」（仕様書 第13.4.1節、ADR-0090）。
 *
 * 外のシステム（販売管理・M2Medical など）をアプリとして登録すると、鍵が一度だけ出る（M2Office はハッシュだけを持つ）。
 * アプリごとに使える機能を選び、機能ごとの設定（「商品の一覧を読む」で渡す品目・お知らせの宛先・予約できるもの・規程の区画・依頼してよい業務）を
 * 確かめて「この内容で許す」を押す（第13.4.2節）。
 * 押すことが承認である（社外への送信・社外からの書き込みを、範囲で一度承認する。第9.4.0節）。説明文を常に出さない（原則 u11）。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { APP_JOB_RISKS, DELIVERY_MAX_RECIPIENTS, type AppFunctionId, type DeliveryView, type AppFunctionInfo, type AppSettingOptions, type AppSettings, type ExternalApp, type InventoryCatalogScope, type InventoryItemView, type RiskLevel } from '@m2office/shared';
import { api, describeError, type InventorySalesItemView } from './api.js';
import { copyText } from './clipboard.js';
import { InventoryItemPicker, withRuleItems } from './InventoryItemPicker.js';
import { PageTitle } from './help.js';
import { Pager, usePaged } from './Pager.js';

/** 日本時間の日時。 */
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

const STATUS_LABEL = { in_stock: '在庫あり', low: '残りわずか', out: '終了' } as const;

/** 承認する前の、商品の一覧のはじめの選び方（区分が販売品の条件。第29.6.1節・第29.12.3節。社員価格は渡さない）。 */
function initialCatalog(items: InventoryItemView[]): InventoryCatalogScope {
  const sale = items.filter((i) => i.status === 'active' && i.kind === 'sale').map((i) => i.id);
  return { itemIds: sale, showCount: true, price: true, employeePrice: false, ...(sale.length ? { rule: { kinds: ['sale'], categories: [], excluded: [] } } : {}) };
}

/** 危険度の言い方。 */
const RISK_LABEL: Record<RiskLevel, string> = { read: '読むだけ', draft: '下書きまで', 'write-internal': '社内に書き込む', 'external-send': '社外に送る（承認は本人の画面）', financial: 'お金' };

/** 機能ごとの設定のはじめの値。 */
const EMPTY_EXTRA: Required<Omit<AppSettings, 'catalog' | 'inventoryPlace'>> & Pick<AppSettings, 'inventoryPlace'> = {
  notices: { all: false, groupIds: [] }, reservations: { all: true, itemIds: [] }, knowledgeRules: { compartments: [] }, jobs: { agentIds: [], maxRisk: 'read' },
  signage: { all: true, screenIds: [] }, deliveries: { maxRecipients: DELIVERY_MAX_RECIPIENTS },
};

/** 在庫の数を動かす機能（販売・入庫を知らせる）を選んでいるか。 */
const movesStock = (functions: AppFunctionId[]) => functions.includes('inventory.sales') || functions.includes('inventory.receipts');

/** 選んだ機能の設定だけを残す（承認に送る形）。 */
function settingsFor(functions: AppFunctionId[], catalog: InventoryCatalogScope, extra: typeof EMPTY_EXTRA): AppSettings {
  return {
    ...(functions.includes('inventory.catalog') ? { catalog } : {}),
    ...(functions.includes('notices.post') ? { notices: extra.notices } : {}),
    ...(functions.includes('reservations.book') ? { reservations: extra.reservations } : {}),
    ...(functions.includes('knowledge.rules') ? { knowledgeRules: extra.knowledgeRules } : {}),
    ...(functions.includes('jobs.run') ? { jobs: extra.jobs } : {}),
    // サイネージの 2 つの機能は、使ってよい画面を一緒に決める（第13.4.3節）
    ...(functions.some((f) => f.startsWith('signage.')) ? { signage: extra.signage } : {}),
    // 在庫の機能で動かす倉庫（第29.25.3節）
    ...(movesStock(functions) && extra.inventoryPlace ? { inventoryPlace: extra.inventoryPlace } : {}),
    // 配信を頼む（第13.4.4節）: 1 回の上限と、結果を返してよい場所
    ...(functions.includes('deliveries.send') ? { deliveries: extra.deliveries } : {}),
  };
}

/** 2 つの承認の中身が同じか（並びの違いは同じとみなす）。 */
function sameApproval(a: { functions: AppFunctionId[]; settings: AppSettings }, b: { functions: AppFunctionId[]; settings: AppSettings }): boolean {
  const norm = (v: unknown): unknown => (Array.isArray(v) ? [...v].map(norm).sort() : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, norm(x)])) : v);
  const pick = (x: { functions: AppFunctionId[]; settings: AppSettings }) => JSON.stringify(norm({ f: x.functions, s: settingsFor(x.functions, x.settings.catalog ?? { itemIds: [], showCount: false, price: false, employeePrice: false }, { ...EMPTY_EXTRA, ...x.settings } as typeof EMPTY_EXTRA) }));
  return pick(a) === pick(b);
}

/** 外部のアプリの画面（管理者ページ「接続」の「外部のアプリ」）。 */
export function ExternalApps() {
  const [list, setList] = useState<ExternalApp[] | null>(null);
  const [functions, setFunctions] = useState<AppFunctionInfo[]>([]);
  const [max, setMax] = useState(20);
  const [current, setCurrent] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const [shownKey, setShownKey] = useState<{ appId: string; key: string } | null>(null);
  const [items, setItems] = useState<InventoryItemView[]>([]);
  const [options, setOptions] = useState<AppSettingOptions>({ groups: [], reservableItems: [], compartments: [], agents: [], signageScreens: [] });

  const load = useCallback(async (select?: string | null) => {
    try {
      const r = await api.admin.apps();
      setMax(r.max);
      setFunctions(r.functions);
      setOptions(r.options);
      setList(r.items);
      setCurrent((cur) => {
        const want = select !== undefined ? select : cur;
        return want && r.items.some((a) => a.id === want) ? want : r.items[0]?.id ?? null;
      });
      // 在庫の機能を選べる会社だけ、品目を読む（商品の一覧で渡す品目を選ぶため）
      if (r.functions.some((f) => f.requires === 'inventory')) api.inventory.list({}).then((x) => setItems(x.items)).catch(() => setItems([]));
    } catch (e) {
      setMessage(describeError(e, '読み込めませんでした'));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const create = async () => {
    const name = (naming ?? '').trim();
    if (!name) return;
    try {
      const r = await api.admin.createApp(name);
      setNaming(null);
      setShownKey({ appId: r.app.id, key: r.key });
      await load(r.app.id);
    } catch (e) {
      setMessage(describeError(e, '登録できませんでした'));
    }
  };

  const app = list?.find((a) => a.id === current) ?? null;
  return (
    <>
      <PageTitle trail={['接続', '外部のアプリ']} help={{ article: 'admin-developer', text: '外のシステム（販売管理・M2Medical など）が M2Office を使うためのアプリです。鍵は登録したときに一度だけ出ます。' }} />
      <div className="card inventory-publish">
        {!list && (message ? <p className="error">{message}</p> : <p className="muted">読み込み中…</p>)}
        {list && (
          <>
            <div className="publish-tabs" role="tablist" aria-label="外部のアプリ">
              {list.map((a) => (
                <button key={a.id} role="tab" aria-selected={a.id === app?.id} className={`publish-tab${a.id === app?.id ? ' on' : ''}`} onClick={() => setCurrent(a.id)}>
                  {a.name}
                  <span className={`publish-tab-mark ${a.status === 'stopped' ? 'stopped' : a.functions.length ? 'live' : 'draft'}`}>{a.status === 'stopped' ? '止めています' : a.functions.length ? '許しています' : '未承認'}</span>
                </button>
              ))}
              {list.length < max && naming === null && <button className="publish-tab add" onClick={() => setNaming('')} aria-label="アプリを登録する">＋</button>}
            </div>
            {naming !== null && (
              <div className="row">
                <input value={naming} autoFocus maxLength={40} placeholder="レジ・M2Medical など" aria-label="アプリの名前"
                  onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void create(); }} />
                <button className="btn small" disabled={!naming.trim()} onClick={() => void create()}>登録</button>
                <button className="btn ghost small" onClick={() => setNaming(null)}>キャンセル</button>
              </div>
            )}
            {shownKey && shownKey.appId === app?.id && <KeyBanner value={shownKey.key} onClose={() => setShownKey(null)} />}
            {message && <p className="small muted" role="status">{message}</p>}
            {app
              ? <AppEditor key={app.id} app={app} functions={functions} items={items} options={options} onKey={(key) => setShownKey({ appId: app.id, key })} onChanged={(select) => void load(select)} />
              : naming === null && <p className="muted small">外部のアプリはまだありません</p>}
          </>
        )}
      </div>
    </>
  );
}

/** 鍵（一度だけ出す）。 */
function KeyBanner({ value, onClose }: { value: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="key-banner" role="status">
      <strong>鍵（いま一度だけ出ます）</strong>
      <span className="copy-row">
        <input readOnly value={value} onFocus={(e) => e.currentTarget.select()} aria-label="鍵" />
        <button className="btn ghost small" onClick={() => void copyText(value).then(setCopied)}>{copied ? 'コピーしました' : 'コピー'}</button>
        <button className="btn ghost small" onClick={onClose}>閉じる</button>
      </span>
    </div>
  );
}

/** 配信の状態の言い方。 */
const DELIVERY_STATUS: Record<DeliveryView['status'], string> = { awaiting_approval: '承認待ち', scheduled: '送る時を待っています', sending: '送っています', done: '送り終えました', rejected: '却下されました' };

/** そのアプリから届いた配信の依頼（宛先は出さず、人数と結果の数だけ。第13.4.4節）。 */
function DeliveryList({ appId }: { appId: string }) {
  // 50 件ずつのページで送る（第6.8節 原則 u14）。アプリを変えたら最初のページから
  const paged = usePaged((offset) => api.admin.appDeliveries(appId, offset), appId);
  const items: DeliveryView[] | null = paged.items;
  if (!items || items.length === 0) return null;
  const pager = <Pager page={paged.page} total={paged.total} onPage={paged.setPage} />;
  return (
    <>{pager}<div className="table-scroll"><table className="table small">
      <thead><tr><th>受けた日時</th><th>題名</th><th>状態</th><th className="num">宛先</th><th className="num">送れた</th><th className="num">送れなかった</th><th className="num">停止</th></tr></thead>
      <tbody>
        {items.map((d) => (
          <tr key={d.id}>
            <td className="nowrap">{new Date(d.createdAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
            <td>{d.title}</td>
            <td>{DELIVERY_STATUS[d.status]}{d.test && <span className="badge">テスト</span>}</td>
            <td className="num">{d.total}</td><td className="num">{d.sent}</td><td className="num">{d.failed}</td><td className="num">{d.stopped}</td>
          </tr>
        ))}
      </tbody>
    </table></div>{items.length > 10 && pager}</>
  );
}

/** アプリ 1 つの欄（名前・様子・機能・機能ごとの設定・承認・鍵・止める・削除）。 */
function AppEditor({ app: initial, functions, items, options, onKey, onChanged }: {
  app: ExternalApp; functions: AppFunctionInfo[]; items: InventoryItemView[]; options: AppSettingOptions; onKey: (key: string) => void; onChanged: (select?: string | null) => void;
}) {
  const [app, setApp] = useState(initial);
  const [name, setName] = useState(initial.name);
  const [chosen, setChosen] = useState<AppFunctionId[]>(initial.functions);
  const [catalog, setCatalog] = useState<InventoryCatalogScope>(initial.settings.catalog ?? initialCatalog(items));
  const [extra, setExtra] = useState<typeof EMPTY_EXTRA>({ ...EMPTY_EXTRA, ...initial.settings } as typeof EMPTY_EXTRA);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!initial.settings.catalog && items.length) setCatalog(initialCatalog(items)); }, [items, initial.settings.catalog]);

  const draft = { functions: chosen, settings: settingsFor(chosen, catalog, extra) };
  const unchanged = app.functions.length > 0 && sameApproval({ functions: app.functions, settings: app.settings }, draft);
  // 本人として行う機能は、アカウントの結び付けも一緒に選ぶ（外すと、それを要る機能も外す）
  const toggle = (id: AppFunctionId, on: boolean) => {
    const needs = functions.find((f) => f.id === id)?.needs;
    if (on) setChosen([...new Set([...chosen, id, ...(needs ? [needs] : [])])]);
    else setChosen(chosen.filter((x) => x !== id && functions.find((f) => f.id === x)?.needs !== id));
  };
  const incomplete = (chosen.includes('inventory.catalog') && catalog.itemIds.length === 0)
    || (chosen.includes('notices.post') && !extra.notices.all && extra.notices.groupIds.length === 0)
    || (chosen.includes('reservations.book') && !extra.reservations.all && extra.reservations.itemIds.length === 0)
    || (chosen.includes('jobs.run') && extra.jobs.agentIds.length === 0)
    || (chosen.some((f) => f.startsWith('signage.')) && !extra.signage.all && extra.signage.screenIds.length === 0)
    || (chosen.includes('deliveries.send') && !(extra.deliveries.maxRecipients >= 1 && extra.deliveries.maxRecipients <= DELIVERY_MAX_RECIPIENTS));
  const base = location.origin;

  const act = async (fn: () => Promise<ExternalApp>, failed: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const v = await fn();
      setApp(v);
      setChosen(v.functions);
      if (v.settings.catalog) setCatalog(v.settings.catalog);
      setExtra({ ...EMPTY_EXTRA, ...v.settings } as typeof EMPTY_EXTRA);
      onChanged(v.id);
    } catch (e) {
      setMessage(describeError(e, failed));
    } finally {
      setBusy(false);
    }
  };
  const saveName = () => {
    const n = name.trim();
    if (!n || n === app.name) { setName(app.name); return; }
    void act(() => api.admin.renameApp(app.id, n), '名前を変えられませんでした');
  };
  const rekey = async () => {
    setBusy(true);
    try {
      const r = await api.admin.rekeyApp(app.id);
      onKey(r.key);
      setApp(r.app);
    } catch (e) {
      setMessage(describeError(e, '鍵を出し直せませんでした'));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api.admin.deleteApp(app.id);
      onChanged(null);
    } catch (e) {
      setMessage(describeError(e, '削除できませんでした'));
      setBusy(false);
    }
  };

  return (
    <>
      <div className="publish-head">
        <input className="publish-name" value={name} onChange={(e) => setName(e.target.value)} onBlur={saveName}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} aria-label="アプリの名前" maxLength={40} />
        {app.approvedAt && <span className="muted small">{app.approvedByName ?? '管理者'}さんが {when(app.approvedAt)} に承認</span>}
      </div>
      <dl className="kv small">
        <dt>最後に呼ばれた</dt><dd>{when(app.lastUsedAt)}（この 7 日で {app.callsLast7Days} 回）</dd>
      </dl>

      <h4 className="app-section-title">機能</h4>
      <ul className="plain app-functions">
        {functions.map((f) => (
          <li key={f.id}>
            <label className="check">
              <input type="checkbox" checked={chosen.includes(f.id)} onChange={(e) => toggle(f.id, e.target.checked)} />
              <span>{f.label}</span>
              <span className="muted small">{f.routes.join('・')}</span>
            </label>
          </li>
        ))}
      </ul>
      {chosen.includes('inventory.catalog') && <CatalogEditor scope={catalog} items={items} onChange={setCatalog} />}
      {movesStock(chosen) && (options.warehouses ?? []).length > 1 && (
        <div className="app-setting">
          <label className="small">在庫を動かす倉庫
            <select value={extra.inventoryPlace?.warehouse ?? ''} onChange={(e) => {
              const { inventoryPlace: _before, ...rest } = extra;
              setExtra(e.target.value ? { ...rest, inventoryPlace: { warehouse: e.target.value } } : rest);
            }}>
              <option value="">今ある場所</option>
              {[...new Set([...(options.warehouses ?? []), ...(extra.inventoryPlace ? [extra.inventoryPlace.warehouse] : [])])].map((w) => <option key={w} value={w}>{w}</option>)}
            </select>
          </label>
        </div>
      )}
      {chosen.includes('notices.post') && (
        <PickList title="お知らせを出してよい宛先" allLabel="全員" all={extra.notices.all} chosen={extra.notices.groupIds} choices={options.groups}
          onChange={(all, ids) => setExtra({ ...extra, notices: { all, groupIds: ids } })} />
      )}
      {chosen.includes('reservations.book') && (
        <PickList title="見せてよい予約できるもの" allLabel="すべて" all={extra.reservations.all} chosen={extra.reservations.itemIds} choices={options.reservableItems}
          onChange={(all, ids) => setExtra({ ...extra, reservations: { all, itemIds: ids } })} />
      )}
      {chosen.some((f) => f.startsWith('signage.')) && (
        <PickList title="使ってよいサイネージの画面" allLabel="すべて" all={extra.signage.all} chosen={extra.signage.screenIds} choices={options.signageScreens}
          onChange={(all, ids) => setExtra({ ...extra, signage: { all, screenIds: ids } })} />
      )}
      {chosen.includes('deliveries.send') && (
        <div className="app-setting">
          <strong className="small">配信を頼む</strong>
          <label className="small">1 回の宛先の上限
            <input type="number" min={1} max={DELIVERY_MAX_RECIPIENTS} className="num" value={extra.deliveries.maxRecipients}
              onChange={(e) => setExtra({ ...extra, deliveries: { ...extra.deliveries, maxRecipients: Number(e.target.value) } })} /> 人
          </label>
          <label className="small">差出人
            <select value={extra.deliveries.from ?? ''}
              onChange={(e) => setExtra({ ...extra, deliveries: { maxRecipients: extra.deliveries.maxRecipients, ...(e.target.value ? { from: e.target.value } : {}) } })}>
              <option value="">窓口のアカウントのアドレス</option>
              {(options.mailboxSendAs ?? []).map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
          <DeliveryList appId={app.id} />
        </div>
      )}
      {chosen.includes('knowledge.rules') && (
        <PickList title="規程を書いてよい権限区画（区画なしはいつも書けます）" chosen={extra.knowledgeRules.compartments} choices={options.compartments.map((c) => ({ id: c, name: c }))}
          onChange={(_all, ids) => setExtra({ ...extra, knowledgeRules: { compartments: ids } })} />
      )}
      {chosen.includes('jobs.run') && (
        <div className="app-setting">
          <PickList title="依頼してよい業務" chosen={extra.jobs.agentIds}
            choices={options.agents.filter((a) => RISK_ORDER_UI[a.risk] <= RISK_ORDER_UI[extra.jobs.maxRisk]).map((a) => ({ id: a.id, name: `${a.name}（${RISK_LABEL[a.risk]}）` }))}
            onChange={(_all, ids) => setExtra({ ...extra, jobs: { ...extra.jobs, agentIds: ids } })} />
          <label className="small">危険度の上限
            <select value={extra.jobs.maxRisk} onChange={(e) => {
              const maxRisk = e.target.value as RiskLevel;
              const fits = new Set(options.agents.filter((a) => RISK_ORDER_UI[a.risk] <= RISK_ORDER_UI[maxRisk]).map((a) => a.id));
              setExtra({ ...extra, jobs: { maxRisk, agentIds: extra.jobs.agentIds.filter((x) => fits.has(x)) } });
            }}>
              {APP_JOB_RISKS.map((r) => <option key={r} value={r}>{RISK_LABEL[r]}</option>)}
            </select>
          </label>
        </div>
      )}

      <div className="publish-actions">
        <button className="btn" disabled={busy || unchanged || chosen.length === 0 || incomplete}
          onClick={() => void act(() => api.admin.approveApp(app.id, draft.functions, draft.settings), '承認できませんでした')}>
          {unchanged ? '許しています' : 'この内容で許す'}
        </button>
        <button className="btn ghost" disabled={busy} onClick={() => void rekey()}>鍵を出し直す</button>
        {app.status === 'active'
          ? <button className="btn ghost danger" disabled={busy} onClick={() => void act(() => api.admin.setAppStatus(app.id, false), '止められませんでした')}>止める</button>
          : <>
            <button className="btn ghost" disabled={busy} onClick={() => void act(() => api.admin.setAppStatus(app.id, true), '動かせませんでした')}>動かす</button>
            <button className="btn ghost danger" disabled={busy} onClick={() => void remove()}>削除</button>
          </>}
      </div>
      <div className="publish-urls">
        <label className="small">呼ぶ先
          <span className="copy-row"><input readOnly value={`${base}/v1`} onFocus={(e) => e.currentTarget.select()} /></span>
        </label>
        <a className="small" href="/admin/help/admin-developer" target="_blank" rel="noreferrer">開発者向けの説明と API の定義</a>
      </div>
      {message && <p className="small muted" role="status">{message}</p>}
    </>
  );
}

/** 危険度の強さ（画面で上限に合う業務を絞る）。 */
const RISK_ORDER_UI: Record<RiskLevel, number> = { read: 0, draft: 1, 'write-internal': 2, 'external-send': 3, financial: 4 };

/** 機能ごとの設定の、選ぶ一覧（「全員」「すべて」を選べるものと、選んだものだけのもの）。 */
function PickList({ title, allLabel, all = false, chosen, choices, onChange }: {
  title: string; allLabel?: string; all?: boolean; chosen: string[]; choices: { id: string; name: string }[]; onChange: (all: boolean, ids: string[]) => void;
}) {
  const set = new Set(chosen);
  return (
    <div className="app-setting">
      <h4 className="app-section-title">{title}</h4>
      <ul className="plain app-functions">
        {allLabel && (
          <li><label className="check"><input type="checkbox" checked={all} onChange={(e) => onChange(e.target.checked, chosen)} /><span>{allLabel}</span></label></li>
        )}
        {!all && choices.map((x) => (
          <li key={x.id}>
            <label className="check">
              <input type="checkbox" checked={set.has(x.id)} onChange={(e) => onChange(false, e.target.checked ? [...chosen, x.id] : chosen.filter((y) => y !== x.id))} />
              <span>{x.name}</span>
            </label>
          </li>
        ))}
        {!all && choices.length === 0 && <li className="muted small">選べるものがありません</li>}
      </ul>
    </div>
  );
}

/** 機能「商品の一覧を読む」の設定（渡す品目・数か状態か・販売価格・社員価格）と見本。 */
function CatalogEditor({ scope, items, onChange }: { scope: InventoryCatalogScope; items: InventoryItemView[]; onChange: (s: InventoryCatalogScope) => void }) {
  const active = useMemo(() => items.filter((i) => i.status === 'active'), [items]);
  const [preview, setPreview] = useState<InventorySalesItemView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (scope.itemIds.length === 0) { setPreview(null); return undefined; }
    const t = setTimeout(() => {
      api.admin.previewCatalog(scope).then((r) => setPreview(r.items)).catch((e) => setError(describeError(e, '見本を作れませんでした')));
    }, 300);
    return () => clearTimeout(t);
  }, [scope]);
  // 条件で選んでいれば、あとで足した品目で条件に当たるものを選んだ状態にする（渡すのは承認し直したとき。第29.12.3節）
  useEffect(() => {
    const { picked, added } = withRuleItems(scope, active);
    if (added > 0 || picked.itemIds.length !== scope.itemIds.length) onChange(picked);
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="app-setting">
      <h4 className="app-section-title">商品の一覧で渡すもの</h4>
      <div className="publish-options">
        <div className="segmented" role="radiogroup" aria-label="渡し方">
          <button role="radio" aria-checked={!scope.showCount} className={!scope.showCount ? 'on' : ''} onClick={() => onChange({ ...scope, showCount: false })}>状態だけ</button>
          <button role="radio" aria-checked={scope.showCount} className={scope.showCount ? 'on' : ''} onClick={() => onChange({ ...scope, showCount: true })}>数も渡す</button>
        </div>
        <label className="check"><input type="checkbox" checked={scope.price} onChange={(e) => onChange({ ...scope, price: e.target.checked })} />販売価格</label>
        <label className="check"><input type="checkbox" checked={scope.employeePrice} onChange={(e) => onChange({ ...scope, employeePrice: e.target.checked })} />社員価格</label>
      </div>
      <div className="publish-body">
        <InventoryItemPicker items={active} value={scope} onChange={onChange} />
        <div className="publish-preview" aria-label="見本">
          {preview && preview.length > 0 ? (
            <table className="table">
              <tbody>
                {preview.map((r) => (
                  <tr key={r.id}>
                    <td>{r.name}{r.code && <span className="muted small"> {r.code}</span>}</td>
                    {r.price !== undefined && <td className="num">{r.price ? `${r.price.amount.toLocaleString('ja-JP')}円${r.price.taxIncluded ? '（税込）' : '（税抜）'}` : '—'}</td>}
                    {r.employeePrice !== undefined && <td className="num">{r.employeePrice === null ? '—' : `社員 ${r.employeePrice.toLocaleString('ja-JP')}円`}</td>}
                    {r.available !== undefined && <td className="num">{r.available}{r.unit}</td>}
                    <td className={`publish-status ${r.status === 'in_stock' ? 'in' : r.status}`}>{STATUS_LABEL[r.status]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="muted small">品目を選んでください</p>}
        </div>
      </div>
      {error && <p className="small error">{error}</p>}
    </div>
  );
}
