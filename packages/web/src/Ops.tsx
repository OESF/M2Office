/**
 * @file マスター管理画面（仕様書 第23.8.15節、ADR-0078）。名前が `ops.` で始まるときだけ出す運営の画面。
 *
 * 会社一覧（CSV）・会社を作る・試用と稼働の切り替え・会社の詳細・サーバー全体の稼働状況・ローカルの形の機械・運営主体の設定・運営者・操作履歴（段 1）。
 * 業務の中身は出さない（件数・金額・状態だけ。第23.8.4節）。権限の判定は運営の API が行い、画面の出し分けは利便のため。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { copyText } from './clipboard.js';
import { SystemLogs, type LogSource } from './SystemLogs.js';
import { NavItem, SideNavLayout, ThemeToggle, type IconName } from './nav.js';
import { useTheme, type ThemeChoice } from './theme.js';
import {
  opsApi, OpsApiError, setOpsSignedOutHandler, TENANTS_CSV_URL, type OpsSignupSettingsView, type OperatorProfileView, type OpsAiSettingsView, type TaxRateRow, type OperatorRole, type OperatorView, type OpsAuditRow, type OpsMe,
  type CloudBackupViewRow, type EdgeStatusViewRow, type IncidentRow, type ProxyGrantRow, type ServerStatusView, type StatusRequestRow, type TenantDetailView, type TenantRow, type OpsTemplateSubmission, type OpsGoogleAgentState,
} from './ops-api.js';
import { BackButton } from './back-button.js';
import { RuntimeCard } from './runtime-card.js';
import { OpsHelp, OpsSubTitle, OpsTitle } from './ops-help.js';
import { DemoDefaultsCard, OpsDemos } from './ops-demos.js';
import { openHelp, useOpenHelp } from './help.js';
import { HealthNotes, HealthPanel, healthAnchor, type HealthViewRow } from './health-panel.js';
import { EdgeTrend } from './edge-trend.js';
import { LawWatchCard } from './ops-law-watch.js';
import { ResultNote, SaveButton } from './save.js';
import { rememberReturnPath, takeReturnPath } from './Login.js';
import { syncUrl } from './route.js';
import { opsPath, parseOpsRoute, type OpsPage, type OpsRoute } from './ops-route.js';

const STATUS_LABEL: Record<TenantRow['status'], string> = { trial: '試用', active: '稼働中', suspended: '停止', locked: '緊急停止', cancelled: '解約済み' };
const ROLE_LABEL: Record<OperatorRole, string> = { admin: '運営管理者', support: 'サポート', monitor: '監視' };
const ACTION_LABEL: Record<string, string> = {
  'billing.paid': '入金済みにした', 'billing.category': '請求の区分を変えた', 'billing.contract': 'クラスの契約を入れた', 'billing.cancel': '定額の契約を更新しないことにした', 'billing.settings': '料金の設定を変えた',
  'signup.settings': '申し込みの設定を変えた', 'tenant.signup': '申し込みで会社ができた',
  'ops.login': 'ログイン', 'ops.logout': 'ログアウト', 'tenant.create': '会社を作った', 'tenant.status': '状態を変えた', 'tenant.purged': '解約から 90 日を過ぎた会社を削除した',
  'log.view': 'システムログを見た', 'log.download': 'システムログをダウンロードした', 'evidence.create': '証拠保全を始めた', 'evidence.download': '保全したものをダウンロードした', 'evidence.delete': '保全したものを削除した',
  'operator.add': '運営者を足した', 'operator.update': '運営者を変えた',
  'passkey.add': 'パスキーを登録した', 'passkey.verify': 'パスキーで確かめた', 'passkey.delete': 'パスキーを削除した',
  'operator.enroll_code': '登録の合言葉を出した', 'operator.reset_passkeys': 'パスキーを削除してやり直させた',
  'tenant.view': '会社の詳細を開いた', 'tenants.export': '会社一覧を書き出した', 'settings.operator': '運営主体の設定を変えた', 'settings.ai_key': '運営の鍵を入れた', 'settings.ai_key_rejected': '運営の鍵を入れようとした（試して通らなかった）', 'settings.ai_key_delete': '運営の鍵を削除した', 'settings.ai_test': '運営の鍵を試した', 'settings.ai_limits': 'AI の上限を変えた', 'settings.google_deadline': 'AI の Google の接続の期限の日を変えた', 'settings.demo': '体験版の既定を変えた', 'demo.create': '体験版を作成した', 'demo.extend': '体験版を延ばした', 'demo.password': '体験版のパスワードを再発行した', 'demo.end': '体験版を終えた', 'demo.self_signup': '申し込み画面から体験版を作成した', 'law.tax_rates': '消費税の税率の表を変えた',
  'tenant.suspend_request': '停止を申請した', 'tenant.lock_request': '緊急停止した', 'tenant.resume_request': '再開を申請した',
  'tenant.status_approve': '申請を承認した', 'tenant.status_reject': '申請を承認しなかった', 'tenant.status_withdraw': '申請を取り下げた', 'tenant.lock_confirm': '緊急停止を確認した',
  'tenant.suspend_requested': '停止の申請', 'tenant.suspend_scheduled': '停止の予告', 'tenant.suspend': '停止した', 'tenant.lock': '緊急停止した',
  'tenant.lock_confirmed': '緊急停止の確認', 'tenant.resume_requested': '再開の申請', 'tenant.resume': '再開した',
  'proxy.request': '代理アクセスを申請した', 'proxy.open': '代理アクセスで開いた', 'proxy.end': '代理アクセスを終えた',
  'law.watch_run': '制度の見張りを動かした', 'law.watch_change': '制度の変更を処理した', 'law.watch_reflect': '制度の変更を税率の表に入れた', 'law.table_enter': '給与の表を入れた', 'law.table_confirm': '給与の表を確かめた', 'law.table_send_back': '給与の表を案に戻した', 'law.table_withdraw': '給与の表を取り下げた',
  'law.bulletin_draft': '会社に知らせる文を作った', 'law.bulletin_edit': '会社に知らせる文を直した', 'law.bulletin_send': '制度の変更を会社に知らせた', 'law.bulletin_dismiss': '会社に知らせないことにした', 'law.bulletin_reopen': '会社に知らせる文を案に戻した', 'law.bulletin_withdraw': '会社への知らせを取り下げた',
  'incident.open': '障害の知らせを出した', 'incident.update': '障害の経過を知らせた', 'incident.close': '障害の終わりを知らせた',
};
const IMPACT_LABEL: Record<IncidentRow['impact'], string> = { down: '障害（止まった）', degraded: '一部の不具合', maintenance: '計画停止' };
const KIND_LABEL: Record<StatusRequestRow['kind'], string> = { suspend: '通常の停止', lock: '緊急停止', resume: '再開' };
const STATE_LABEL: Record<StatusRequestRow['state'], string> = { pending: '承認待ち', scheduled: '予告中', done: '行った', rejected: '承認しなかった', withdrawn: '取り下げた' };
const REASONS: Record<StatusRequestRow['kind'], Record<string, string>> = {
  suspend: { unpaid: '未入金', violation: '規約違反', other: 'そのほか' },
  lock: { abuse: '不正利用', takeover: 'アカウントの乗っ取り', leak: '情報漏洩の疑い', other: 'そのほか' },
  resume: { resolved: '解消した' },
};

const when = (iso: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const bytes = (b: number | null) => (b === null ? '—' : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const yen = (n: number) => `${Math.round(n).toLocaleString()} 円`;
const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** 会社に付ける注意の印。 */
function attention(t: TenantRow, now = Date.now()): string[] {
  const out: string[] = [];
  if (t.runs30d >= 5 && t.runsFailed30d / t.runs30d >= 0.2) out.push('失敗が多い');
  if ((t.status === 'trial' || t.status === 'active') && (!t.lastUsedAt || now - Date.parse(t.lastUsedAt) > 30 * 86_400_000)) out.push('30 日使われていない');
  if (t.usersActive > 0 && t.usersInvited === t.usersActive) out.push('まだ誰もログインしていない');
  // 不正の兆し（第16.8節・第23.8.3節の異常検知の件数）。重いものがあれば、その数も添える
  if ((t.securitySignals24h ?? 0) > 0) out.push(`不正の兆し ${t.securitySignals24h} 件${(t.securityHigh24h ?? 0) > 0 ? `（重い ${t.securityHigh24h}）` : ''}`);
  return out;
}

/** マスター管理画面の入口。ログインの状態を確かめ、ログインか運営の画面を出す。 */
export function OpsRoot() {
  const [me, setMe] = useState<OpsMe | null>(null);
  const [state, setState] = useState<'loading' | 'login' | 'ready'>('loading');
  const load = useCallback(() => {
    opsApi.me().then((m) => {
      // Google のログインは最初の画面に戻るので、ログインの前に開いていた画面へ戻す
      const back = takeReturnPath();
      if (back && location.pathname === '/') history.replaceState(null, '', back);
      setMe(m);
      setState('ready');
    }).catch(() => { setMe(null); setState('login'); });
  }, []);
  useEffect(() => { document.title = 'M2Office マスター管理'; load(); }, [load]);
  // 読み直しの途中でログインが切れたら、ログインの状態を確かめ直す（ログインかパスキーの画面に戻り、運営の画面の読み直しも止まる）
  useEffect(() => { setOpsSignedOutHandler(load); return () => setOpsSignedOutHandler(null); }, [load]);
  if (state === 'loading') return <p className="muted center">読み込み中…</p>;
  if (state === 'login' || !me) return <OpsLogin onLoggedIn={load} />;
  // Google のあと、ログインのたびにパスキーで確かめる（第23.8.15節）
  if (!me.verified) return <PasskeyGate me={me} onDone={load} onLogout={() => { void opsApi.logout().catch(() => undefined).then(() => { setMe(null); setState('login'); }); }} />;
  return <OpsConsole me={me} onLogout={() => { void opsApi.logout().catch(() => undefined).then(() => { setMe(null); setState('login'); }); }} />;
}

/** 運営者のログイン（Google だけ。開発では運営者を選ぶ）。 */
function OpsLogin({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [providers, setProviders] = useState<Awaited<ReturnType<typeof opsApi.providers>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { opsApi.providers().then(setProviders).catch((e) => setError(errText(e, '読み込めませんでした'))); }, []);
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const ticket = q.get('ticket');
    const result = q.get('login');
    if (ticket || result) history.replaceState(null, '', location.pathname);
    if (ticket) {
      setBusy(true);
      opsApi.exchange(ticket).then(onLoggedIn).catch(() => setError('ログインできませんでした。もう一度お試しください。')).finally(() => setBusy(false));
      return;
    }
    if (result === 'denied') setError('このアカウントは運営者として登録されていません。');
    if (result === 'failed') setError('ログインできませんでした。もう一度お試しください。');
  }, [onLoggedIn]);
  const google = async () => {
    setBusy(true);
    rememberReturnPath();
    try { location.href = (await opsApi.googleLoginUrl()).url; } catch (e) { setError(errText(e, 'ログインを始められませんでした')); setBusy(false); }
  };
  const dev = async (email: string) => {
    setBusy(true);
    try { await opsApi.devLogin(email); onLoggedIn(); } catch (e) { setError(errText(e, 'ログインできませんでした')); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <div className="card login-card">
        <h1>M2Office</h1>
        <p className="lead">マスター管理</p>
        <button className="btn google" disabled={!providers?.google.enabled || busy} onClick={() => void google()}>{busy ? '…' : 'Google アカウントでログイン'}</button>
        {providers?.dev.enabled && (
          <div className="dev-login">
            <h3>開発用ログイン</h3>
            {providers.dev.operators.map((o) => (
              <button key={o.email} className="btn ghost wide" disabled={busy} onClick={() => void dev(o.email)}>
                {o.displayName}<span className="sub">{o.email}（{ROLE_LABEL[o.role]}）</span>
              </button>
            ))}
            {providers.dev.operators.length === 0 && <p className="muted small">運営者がいません（npm run ops:operator で作る）</p>}
          </div>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}

const PAGES: { id: OpsPage; label: string; icon: IconName }[] = [
  { id: 'tenants', label: '会社一覧', icon: 'company' },
  { id: 'signup', label: '申し込み', icon: 'report' },
  { id: 'demos', label: '体験版', icon: 'sample' },
  { id: 'requests', label: '停止と再開', icon: 'approvals' },
  { id: 'server', label: '稼働状況', icon: 'usage' },
  { id: 'incidents', label: '障害の知らせ', icon: 'notifications' },
  { id: 'logs', label: 'システムログ', icon: 'console' },
  { id: 'operators', label: '運営者', icon: 'users' },
  { id: 'audit', label: '操作履歴', icon: 'audit' },
  { id: 'law', label: '法令の表', icon: 'doc' },
  // 秘書の学びのベータテスト（第11.13.7節）。本人が共有を頼んだ人の週ごとの数だけ
  { id: 'learning', label: '秘書の学び', icon: 'agent' },
  // 会社が出したクルーの受け付けと、クルーの利用動向（第54.7.3節・第50.19.10節）
  { id: 'templates', label: 'クルーの公開', icon: 'extensions' },
  // 拡張機能が使えなかった道具・足りなかった道具の数（第54.4.8節）。次に作る道具を決める材料
  { id: 'tool-gaps', label: '道具の足りなさ', icon: 'connectors' },
  { id: 'settings', label: '設定', icon: 'settings' },
  // 運営者のヘルプ（第23.8.16節）。いちばん下
  { id: 'help', label: 'ヘルプ', icon: 'help' },
];

/**
 * 運営の鍵の残高がなくなったか、全体の上限に近いか（第20.2.8.6節・第23.8.14節）。残高切れと、上限の 8 割・10 割で、どの画面の上にも印を出す。5 分ごとに読み直す。
 *
 * @returns 出す文。残高があり、上限を決めていないか 8 割に届かないときは `null`
 */
function usePlatformAiAlert(): string | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    const load = () => {
      opsApi.aiSettings().then((s) => {
        const cap = s.platformCapJpy;
        const used = s.month.usedJpy;
        const yen = (v: number) => `${v.toLocaleString('ja-JP')} 円`;
        setText(s.balanceEmptyAt ? '運営の鍵の AI の残高がなくなり、体験版と制度の見張りの AI が止まっています。Google AI Studio で残高を足してください'
          : !cap || used < cap * 0.8 ? null : used >= cap
          ? `運営の鍵の今月の AI の費用が全体の上限に達し、体験版の AI を止めています（${yen(used)} ／ ${yen(cap)}）`
          : `運営の鍵の今月の AI の費用が全体の上限の 8 割を超えました（${yen(used)} ／ ${yen(cap)}）`);
      }).catch(() => setText(null));
    };
    load();
    const t = window.setInterval(load, 300_000);
    return () => clearInterval(t);
  }, []);
  return text;
}

/**
 * 稼働状況の警戒（第23.8.7節「警戒のときの知らせ」）。警戒のあいだは、どの画面の上にも帯を出す。5 分ごとに読み直す。
 *
 * @returns 出す文。警戒でない・読めないときは `null`
 */
function useHealthAlert(): string | null {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    const load = () => {
      opsApi.health().then(({ health }) => {
        const alerts = health.items.filter((i) => i.level === 'alert');
        setText(health.level !== 'alert' || !alerts[0] ? null : `警戒: ${alerts[0].title}${alerts.length > 1 ? `（ほか ${alerts.length - 1} 件）` : ''}`);
      }).catch(() => setText(null));
    };
    load();
    const t = window.setInterval(load, 300_000);
    return () => clearInterval(t);
  }, []);
  return text;
}

/** 運営の画面の枠。 */
function OpsConsole({ me, onLogout }: { me: OpsMe; onLogout: () => void }) {
  // 画面ごとに URL を持つ（第23.8.2節）。読み直しても、同じ画面に戻る
  const [{ page, item }, setRoute] = useState<OpsRoute>(() => parseOpsRoute(location.pathname));
  const open = useCallback((to: OpsPage, id: string | null = null) => setRoute({ page: to, item: id }), []);
  // 次に URL を合わせるとき、履歴に積まずに置き換える（最初に開いたとき・戻る・進むのあと）
  const replaceNext = useRef(true);
  useEffect(() => { syncUrl(opsPath({ page, item }), replaceNext.current); replaceNext.current = false; }, [page, item]);
  useEffect(() => {
    const onPop = () => {
      const r = parseOpsRoute(location.pathname);
      // 同じ画面なら描き直しが起きず、印だけが残って次の移動を置き換えてしまうので、印を付けない
      setRoute((now) => { if (now.page === r.page && now.item === r.item) return now; replaceNext.current = true; return r; });
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // 画面の「？」の「詳しく見る」で、その画面の章を開く（第23.8.16節）
  useOpenHelp(useCallback((id: string | null) => open('help', id), [open]));
  const aiAlert = usePlatformAiAlert();
  const healthAlert = useHealthAlert();
  const [requests, setRequests] = useState<StatusRequestRow[]>([]);
  // 承認できる運営者が自分だけか（自分の申請を理由を書いて承認・確認できる。ADR-0116）
  const [solo, setSolo] = useState(false);
  const loadRequests = useCallback(() => { opsApi.statusRequests().then((r) => { setRequests(r.requests); setSolo(r.solo); }).catch(() => undefined); }, []);
  useEffect(() => { loadRequests(); const t = window.setInterval(loadRequests, 60_000); return () => clearInterval(t); }, [loadRequests]);
  // 扱いの残っているもの（承認待ちと、確認待ちの緊急停止）。確認待ちの緊急停止は運営者全員に、どの画面の上にも出す
  const unconfirmed = requests.filter((r) => r.kind === 'lock' && r.state === 'done' && !r.confirmedAt);
  const todo = requests.filter((r) => r.state === 'pending').length + unconfirmed.length;
  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">M2Office マスター管理</span>
        <span className="spacer" />
        <ThemeToggle />
        <span className="badge">{me.operator.displayName}（{ROLE_LABEL[me.operator.role]}）</span>
        <button className="btn ghost small" onClick={onLogout}>ログアウト</button>
      </header>
      <SideNavLayout extraClass="no-talk" nav={<>{PAGES.map((p) => <NavItem key={p.id} icon={p.icon} label={p.label} hint={p.id === 'requests' && todo ? `要対応 ${todo}` : ''} active={page === p.id} onClick={() => open(p.id)} />)}</>}>
        <main className="canvas">
          {unconfirmed.length > 0 && (
            <div className="suspended-banner" role="alert">
              <strong>確認待ちの緊急停止: {unconfirmed.map((r) => `${r.tenantName ?? r.tenantId}（${when(r.requestedAt)}）`).join('、')}</strong>
              {' '}<button className="link-btn" onClick={() => open('requests')}>確かめる</button>
            </div>
          )}
          {/* 稼働状況を開いているときは、その画面の帯で分かるので出さない */}
          {healthAlert && page !== 'server' && (
            <div className="suspended-banner danger" role="alert">
              <strong>{healthAlert}</strong>
              {' '}<button className="link-btn" onClick={() => open('server')}>稼働状況を開く</button>
            </div>
          )}
          {aiAlert && (
            <div className="suspended-banner" role="alert">
              <strong>{aiAlert}</strong>
              {' '}<button className="link-btn" onClick={() => open('settings')}>設定を開く</button>
            </div>
          )}
          {page === 'tenants' && <Tenants me={me} openId={item} onOpen={(id) => open('tenants', id)} onChanged={loadRequests} />}
          {page === 'demos' && <OpsDemos me={me} />}
          {page === 'requests' && <Requests me={me} rows={requests} solo={solo} onChanged={loadRequests} />}
          {page === 'server' && <Server onOpenPage={open} />}
          {page === 'incidents' && <Incidents />}
          {page === 'logs' && <OpsLogs me={me} />}
          {page === 'settings' && <Settings me={me} />}
          {page === 'law' && <LawTables me={me} />}
          {page === 'learning' && <LearningShared />}
          {page === 'templates' && <Templates me={me} />}
          {page === 'tool-gaps' && <ToolGaps />}
          {page === 'operators' && <Operators me={me} />}
          {page === 'audit' && <Audit />}
          {page === 'signup' && <OpsSignup me={me} />}
          {page === 'help' && <OpsHelp chapter={item} onChapter={(id) => open('help', id)} />}
        </main>
      </SideNavLayout>
    </div>
  );
}

type SortKey = 'name' | 'subdomain' | 'status' | 'createdAt' | 'lastUsedAt' | 'runs30d' | 'aiCostMonth' | 'filesBytes';

/**
 * 会社一覧（要約・検索・状態の絞り込み・並べ替え）と、会社を作る。
 *
 * @param openId 詳細を開いている会社。一覧なら `null`
 */
function Tenants({ me, openId, onOpen, onChanged }: { me: OpsMe; openId: string | null; onOpen: (id: string | null) => void; onChanged: () => void }) {
  const [rows, setRows] = useState<TenantRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<'' | TenantRow['status'] | 'attention'>('');
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'createdAt', desc: true });
  const [creating, setCreating] = useState(false);
  const load = useCallback(() => { opsApi.tenants().then((r) => setRows(r.tenants)).catch((e) => setError(errText(e, '読み込めませんでした'))); }, []);
  // 詳細から戻ったときも読み直す
  useEffect(() => { if (!openId) load(); }, [load, openId]);

  const shown = useMemo(() => {
    const words = q.trim().toLowerCase();
    const list = (rows ?? []).filter((t) => (!words || `${t.name} ${t.subdomain} ${t.workspaceDomain ?? ''}`.toLowerCase().includes(words))
      && (!status || (status === 'attention' ? attention(t).length > 0 : t.status === status)));
    const val = (t: TenantRow) => t[sort.key] ?? '';
    return [...list].sort((a, b) => (val(a) < val(b) ? -1 : val(a) > val(b) ? 1 : 0) * (sort.desc ? -1 : 1));
  }, [rows, q, status, sort]);

  const totals = useMemo(() => {
    const all = rows ?? [];
    const by = (s: TenantRow['status']) => all.filter((t) => t.status === s).length;
    const runs30 = all.reduce((n, t) => n + t.runs30d, 0);
    const failed30 = all.reduce((n, t) => n + t.runsFailed30d, 0);
    return {
      count: all.length, active: by('active'), trial: by('trial'), stopped: by('suspended') + by('locked'), cancelled: by('cancelled'),
      runsToday: all.reduce((n, t) => n + t.runsToday, 0), runs30, failRate: runs30 ? Math.round((failed30 / runs30) * 1000) / 10 : 0,
      ai: all.reduce((n, t) => n + t.aiCostMonth, 0), attention: all.filter((t) => attention(t).length > 0).length,
    };
  }, [rows]);

  const head = (key: SortKey, label: string, num = false) => (
    <th className={num ? 'num' : undefined} style={{ cursor: 'pointer' }} onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : true }))}>
      {label}{sort.key === key ? (sort.desc ? ' ▼' : ' ▲') : ''}
    </th>
  );
  const toggle = (t: TenantRow) => {
    const to = t.status === 'trial' ? 'active' : 'trial';
    if (!confirm(`${t.name} を「${STATUS_LABEL[to]}」にしますか？`)) return;
    opsApi.setTenantStatus(t.id, to).then(load).catch((e) => setError(errText(e, '変えられませんでした')));
  };

  if (openId) return <TenantDetail id={openId} me={me} onBack={() => onOpen(null)} onChanged={onChanged} />;
  return (
    <>
      <OpsTitle title="会社一覧" help={{ chapter: '03-tenants', text: '会社ごとの使われ方と注意の印を見て、会社を作ります。' }} />
      {error && <p className="error">{error}</p>}
      <div className="stats">
        <div className="stat"><span>会社</span><strong>{totals.count}</strong><span>稼働中 {totals.active} ／ 試用 {totals.trial} ／ 停止 {totals.stopped} ／ 解約 {totals.cancelled}</span></div>
        <div className="stat"><span>業務の実行（今日 ／ 30 日）</span><strong>{totals.runsToday.toLocaleString()} ／ {totals.runs30.toLocaleString()}</strong><span>失敗 {totals.failRate}%</span></div>
        <div className="stat"><span>今月の AI の費用</span><strong>{yen(totals.ai)}</strong><span>概算</span></div>
        <div className="stat"><span>注意</span><strong>{totals.attention}</strong></div>
      </div>
      <div className="field" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <input placeholder="会社名・サブドメイン・ドメインで探す" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320 }} />
        <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} style={{ width: 'auto' }}>
          <option value="">すべての状態</option>
          {(Object.keys(STATUS_LABEL) as TenantRow['status'][]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          <option value="attention">注意のある会社</option>
        </select>
        {me.can['tenant.create'] && !creating && <button className="btn small" onClick={() => setCreating(true)}>会社を作る</button>}
        <a className="btn ghost small" href={TENANTS_CSV_URL} download>CSV をダウンロード</a>
      </div>
      {creating && <CreateTenant onClose={() => setCreating(false)} onCreated={load} />}
      {rows && (
        <div style={{ overflowX: 'auto' }}>
          <div className="table-scroll"><table className="table ops-table">
            <thead>
              <tr>
                {head('name', '会社名')}{head('subdomain', 'サブドメイン')}{head('status', '状態')}
                <th className="num">利用者（利用中 ／ 未ログイン）</th><th className="num">30 日に使った人</th>
                {head('lastUsedAt', '最後に使った')}{head('runs30d', '実行（今日 ／ 30 日）', true)}<th className="num">失敗</th>
                <th className="num">会話（30 日）</th>{head('aiCostMonth', '今月の AI', true)}{head('filesBytes', '保存', true)}
                <th className="num">拡張機能</th><th className="num">Google の接続</th><th>注意</th><th />
              </tr>
            </thead>
            <tbody>
              {shown.map((t) => (
                <tr key={t.id}>
                  <td><a className="link" href="#" onClick={(e) => { e.preventDefault(); onOpen(t.id); }}>{t.name}</a></td>
                  <td><a className="link" href={`${location.protocol}//${location.host.replace(/^ops\./, `${t.subdomain}.`)}/`} target="_blank" rel="noreferrer">{t.subdomain}</a></td>
                  <td><span className={`badge ${t.status === 'active' ? 'ok' : t.status === 'trial' ? '' : 'warn'}`}>{STATUS_LABEL[t.status]}</span>{t.purgeAt && <div className="small muted">{when(t.purgeAt)} に削除</div>}</td>
                  <td className="num">{t.usersActive} ／ {t.usersInvited}</td>
                  <td className="num">{t.users30d}</td>
                  <td>{when(t.lastUsedAt)}</td>
                  <td className="num">{t.runsToday} ／ {t.runs30d}</td>
                  <td className="num">{t.runs30d ? `${Math.round((t.runsFailed30d / t.runs30d) * 100)}%` : '—'}</td>
                  <td className="num">{t.conversations30d}</td>
                  <td className="num">{yen(t.aiCostMonth)}</td>
                  <td className="num">{bytes(t.filesBytes)}</td>
                  <td className="num">{t.extensions}</td>
                  <td className="num">{t.googleConnections}</td>
                  <td>{attention(t).map((a) => <span key={a} className="badge warn">{a}</span>)}</td>
                  <td>{me.can['tenant.status'] && (t.status === 'trial' || t.status === 'active') && (
                    <button className="btn ghost small" onClick={() => toggle(t)}>{t.status === 'trial' ? '稼働にする' : '試用に戻す'}</button>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          {shown.length === 0 && <p className="muted">当てはまる会社はありません</p>}
        </div>
      )}
    </>
  );
}

/** 会社を作る。作ったら、最初の管理者に渡すログインの URL と案内の文を出す（運営者が自分で渡す。Q-213）。 */
function CreateTenant({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [f, setF] = useState({ subdomain: '', name: '', domain: '', admin: '', status: 'trial' as 'trial' | 'active' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ loginUrl: string; welcome: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = () => {
    setBusy(true); setError(null);
    opsApi.createTenant(f).then((r) => { setDone(r); onCreated(); }).catch((e) => setError(errText(e, '作れませんでした'))).finally(() => setBusy(false));
  };
  if (done) {
    return (
      <div className="card">
        <h3>作りました</h3>
        <p><a className="link" href={done.loginUrl} target="_blank" rel="noreferrer">{done.loginUrl}</a></p>
        <div className="field"><label>最初の管理者に渡す案内</label><textarea readOnly value={done.welcome} rows={7} /></div>
        <button className="btn small" onClick={() => void copyText(done.welcome).then(setCopied)}>{copied ? 'コピーしました' : '案内をコピーする'}</button>{' '}
        <button className="btn ghost small" onClick={onClose}>閉じる</button>
      </div>
    );
  }
  return (
    <div className="card">
      <h3>会社を作る</h3>
      <div className="field"><label>会社名</label><input value={f.name} onChange={set('name')} /></div>
      <div className="field"><label>サブドメイン（英小文字・数字・ハイフン、3 文字以上）</label><input value={f.subdomain} onChange={set('subdomain')} /></div>
      <div className="field"><label>Google Workspace のドメイン</label><input value={f.domain} onChange={set('domain')} placeholder="example.co.jp" /></div>
      <div className="field"><label>最初の管理者のメールアドレス</label><input value={f.admin} onChange={set('admin')} /></div>
      <div className="field"><label>状態</label>
        <select value={f.status} onChange={set('status')}><option value="trial">試用</option><option value="active">稼働中</option></select>
      </div>
      {error && <p className="error">{error}</p>}
      <button className="btn small" disabled={busy} onClick={submit}>作る</button>{' '}
      <button className="btn ghost small" onClick={onClose}>キャンセル</button>
    </div>
  );
}

/** 運営者（追加・ロールの変更・無効化）。 */
function Operators({ me }: { me: OpsMe }) {
  const [rows, setRows] = useState<OperatorView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({ email: '', displayName: '', role: 'support' as OperatorRole });
  const [issued, setIssued] = useState<{ name: string; code: string; expiresAt: string } | null>(null);
  const manage = me.can['operator.manage'];
  const issue = (o: OperatorView) => { setError(null); opsApi.issueEnrollCode(o.id).then((r) => setIssued({ name: o.displayName, ...r })).catch((e) => setError(errText(e, '出せませんでした'))); };
  const reset = (o: OperatorView) => {
    if (!confirm(`${o.displayName} さんのパスキーをすべて削除し、新しい登録の合言葉を出しますか？（その人のログイン状態も切ります）`)) return;
    setError(null);
    opsApi.resetPasskeys(o.id).then(() => opsApi.issueEnrollCode(o.id)).then((r) => { setIssued({ name: o.displayName, ...r }); load(); }).catch((e) => setError(errText(e, '扱えませんでした')));
  };
  const load = useCallback(() => { opsApi.operators().then((r) => setRows(r.operators)).catch((e) => setError(errText(e, '読み込めませんでした'))); }, []);
  useEffect(() => { load(); }, [load]);
  const run = (p: Promise<unknown>, fallback: string) => { setError(null); p.then(load).catch((e) => setError(errText(e, fallback))); };
  return (
    <>
      <OpsTitle title="運営者" help={{ chapter: '02-operators', text: '運営者を足し、権限とパスキーを扱います。' }} />
      {error && <p className="error">{error}</p>}
      <MyPasskeys />
      {issued && (
        <div className="card">
          <h3>{issued.name} さんの登録の合言葉（いまだけ出します）</h3>
          <p><code style={{ fontSize: '1.4em' }}>{issued.code}</code> <span className="muted small">{when(issued.expiresAt)} まで・1 回だけ</span></p>
          <p className="small">本人に別の手段で渡してください。Google でログインしたあと、この合言葉でパスキーを登録します。</p>
          <button className="btn ghost small" onClick={() => setIssued(null)}>閉じる</button>
        </div>
      )}
      {manage && (
        <div className="field" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input placeholder="メールアドレス" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} style={{ maxWidth: 260 }} />
          <input placeholder="名前" value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} style={{ maxWidth: 180 }} />
          <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as OperatorRole })} style={{ width: 'auto' }}>
            {(Object.keys(ROLE_LABEL) as OperatorRole[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
          <button className="btn small" disabled={!f.email.trim()} onClick={() => { run(opsApi.addOperator(f), '足せませんでした'); setF({ email: '', displayName: '', role: 'support' }); }}>追加</button>
        </div>
      )}
      {rows && (
        <div style={{ overflowX: 'auto' }}>
        <div className="table-scroll"><table className="table ops-table">
          <thead><tr><th>名前</th><th>メールアドレス</th><th>権限</th><th>状態</th><th className="num">パスキー</th><th>最後のログイン</th><th /></tr></thead>
          <tbody>
            {rows.map((o) => (
              <tr key={o.id}>
                <td>{o.displayName}</td><td>{o.email}</td>
                <td>{manage && o.id !== me.operator.id
                  ? <select value={o.role} onChange={(e) => run(opsApi.updateOperator(o.id, { role: e.target.value as OperatorRole }), '変えられませんでした')}>
                    {(Object.keys(ROLE_LABEL) as OperatorRole[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </select>
                  : ROLE_LABEL[o.role]}</td>
                <td><span className={`badge ${o.status === 'active' ? 'ok' : 'warn'}`}>{o.status === 'active' ? '有効' : '無効'}</span></td>
                <td className="num">{o.passkeyCount ?? 0}</td>
                <td>{when(o.lastLoginAt)}</td>
                <td>{manage && o.id !== me.operator.id && (<>
                  <button className="btn ghost small" onClick={() => run(opsApi.updateOperator(o.id, { status: o.status === 'active' ? 'disabled' : 'active' }), '変えられませんでした')}>
                    {o.status === 'active' ? '無効にする' : '有効にする'}
                  </button>{' '}
                  {(o.passkeyCount ?? 0) === 0
                    ? <button className="btn ghost small" onClick={() => issue(o)}>登録の合言葉を出す</button>
                    : <button className="btn ghost small" onClick={() => reset(o)}>パスキーをやり直させる</button>}
                </>)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
        </div>
      )}
    </>
  );
}

/** すべての会社のシステムログと証拠保全（仕様書 第16.10.4節・第16.10.5節）。会社で絞れ、全体の保全もできる。 */
function OpsLogs({ me }: { me: OpsMe }) {
  const [tenants, setTenants] = useState<{ id: string; name: string }[] | null>(null);
  useEffect(() => { opsApi.tenants().then((r) => setTenants(r.tenants.map((t) => ({ id: t.id, name: `${t.name}（${t.subdomain}）` })))).catch(() => setTenants([])); }, []);
  const source = useMemo<LogSource | null>(() => tenants && ({
    load: (q) => opsApi.logs(q),
    digests: (q) => opsApi.logDigests(q),
    // 運営のログイン状態の Cookie で開く（ダウンロードしたことは運営の操作履歴に残る）
    exportLogs: (q, format) => { window.location.href = opsApi.logExportUrl(q, format); },
    tenants,
    evidence: {
      list: () => opsApi.evidence(),
      create: (tenantId, reason, days) => opsApi.createEvidence(tenantId, reason, days),
      download: (id) => { window.location.href = opsApi.evidenceUrl(id); },
      ...(me.can['evidence.delete'] ? { remove: (id: string, reason: string) => opsApi.deleteEvidence(id, reason) } : {}),
      canCreate: me.can['evidence.create'],
    },
    describe: (e, fallback) => (e instanceof OpsApiError ? e.message : fallback),
  }), [tenants, me]);
  return (
    <>
      <OpsTitle title="システムログ" help={{ chapter: '11-system-logs', text: 'API・ワーカーなどの記録を探し、書き出し、証拠として保全します。' }} />
      {source ? <SystemLogs source={source} /> : <p className="muted">読み込んでいます…</p>}
    </>
  );
}

/**
 * 申し込みの画面（第23.3.1節。第 0.630.0 版で「請求」から改めた。ADR-0157）。受付・受け付ける会社の数の上限・利用規約。
 */
function OpsSignup({ me }: { me: OpsMe }) {
  const [settings, setSettings] = useState<OpsSignupSettingsView | null>(null);
  const [kept, setKept] = useState<OpsSignupSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const manage = !!me.can['settings.manage'];
  const fail = (e: unknown) => setError(e instanceof OpsApiError ? e.message : 'できませんでした');
  const take = (r: { settings: OpsSignupSettingsView }) => { setSettings(r.settings); setKept(r.settings); };
  useEffect(() => { void opsApi.signup().then(take).catch(fail); }, []);
  return (
    <>
      <OpsTitle title="申し込み" help={{ chapter: '19-signup', text: 'クラウド版の申し込みの受付と、受け付ける会社の数、利用規約を設定します。' }} />
      {error && <p className="error">{error}</p>}
      {settings && (
        <div className="card">
          <p>いまの会社の数: {settings.count ?? 0}{settings.maxTenants > 0 ? ` / ${settings.maxTenants}` : '（上限なし）'}</p>
          <label className="check"><input type="checkbox" disabled={!manage} checked={settings.signupOpen} onChange={(e) => setSettings({ ...settings, signupOpen: e.target.checked })} /> 申し込みを受け付ける</label>
          <div className="grid2">
            <label className="field">受け付ける会社の数（0 は上限なし）<input type="number" min={0} disabled={!manage} value={settings.maxTenants} onChange={(e) => setSettings({ ...settings, maxTenants: Number(e.target.value) })} /></label>
            <label className="field">利用規約の版<input disabled={!manage} value={settings.termsVersion} onChange={(e) => setSettings({ ...settings, termsVersion: e.target.value })} /></label>
          </div>
          <label className="field">利用規約の本文（Markdown。本文を変えたら版も変える）<textarea rows={14} disabled={!manage} value={settings.termsText} onChange={(e) => setSettings({ ...settings, termsText: e.target.value })} /></label>
          {manage && <SaveButton value={settings} saved={kept} run={() => opsApi.setSignup(settings).then(take)} />}
        </div>
      )}
    </>
  );
}

/** 運営の操作履歴。 */
function Audit() {
  const [rows, setRows] = useState<OpsAuditRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { opsApi.audit().then((r) => setRows(r.entries)).catch((e) => setError(e instanceof OpsApiError ? e.message : '読み込めませんでした')); }, []);
  return (
    <>
      <OpsTitle title="操作履歴" help={{ chapter: '08-settings-audit', text: '運営者の操作の記録です。' }} />
      {error && <p className="error">{error}</p>}
      {rows && (
        <div className="table-scroll"><table className="table">
          <thead><tr><th>日時</th><th>運営者</th><th>操作</th><th>対象</th><th>内容</th></tr></thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id}>
                <td className="col-fit">{when(a.occurredAt)}</td><td className="col-fit">{a.operatorEmail ?? a.operatorId}</td><td className="col-fit">{ACTION_LABEL[a.action] ?? a.action}</td>
                <td className="col-id">{a.targetId}</td><td className="small muted col-rest">{Object.entries(a.detail).map(([k, v]) => `${k}: ${String(v)}`).join('、')}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </>
  );
}

/** 直しの種類の言い方（第11.13.7節「直しの入口」）。 */
const CORRECTION_LABEL: Record<string, string> = { conversation: '会話', remake: '作り直し', reject: '差し戻し', reroute: '頼み直し', mail: 'メール' };

/**
 * 秘書の学びのベータテスト（仕様書 第11.13.7節「見せ方」）。本人が秘書に共有を頼んだ人の、週ごとの直しの数（種類ごと）と、頼んだ 100 件あたりの直し。
 *
 * @remarks 名前・メールアドレス・直しの文・メールの中身は出さない。人は番号で表す。直しが週ごとに減るかで、秘書が賢くなっているかを見る
 */
function LearningShared() {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof opsApi.learning>>['rows'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { opsApi.learning().then((r) => setRows(r.rows)).catch((e) => setError(e instanceof OpsApiError ? e.message : '読み込めませんでした')); }, []);
  // 人と週ごとにまとめる
  const weeks = new Map<string, { tenantId: string; person: string; week: string; byKind: Record<string, number>; requests: number }>();
  for (const r of rows ?? []) {
    const k = `${r.tenantId} ${r.person} ${r.week}`;
    const w = weeks.get(k) ?? { tenantId: r.tenantId, person: r.person, week: r.week, byKind: {}, requests: 0 };
    if (r.kind === 'requests') w.requests += r.count; else w.byKind[r.kind] = (w.byKind[r.kind] ?? 0) + r.count;
    weeks.set(k, w);
  }
  const list = [...weeks.values()];
  return (
    <>
      <OpsTitle title="秘書の学び" help={{ chapter: '03-tenants', text: '共有を頼んだ人の、秘書への直しの数です。' }} />
      {error && <p className="error">{error}</p>}
      {rows && rows.length === 0 && <p className="muted">共有している人はいません</p>}
      {list.length > 0 && (
        <div className="table-scroll"><table className="table">
          <thead><tr><th>会社</th><th>人</th><th>週</th><th className="num">直し</th><th className="num">頼んだ数</th><th className="num">100 件あたり</th><th>種類</th></tr></thead>
          <tbody>
            {list.map((w) => {
              const total = Object.values(w.byKind).reduce((a, b) => a + b, 0);
              return (
                <tr key={`${w.tenantId}${w.person}${w.week}`}>
                  <td className="col-fit">{w.tenantId}</td><td className="col-fit">{w.person}</td><td className="col-fit">{w.week}</td>
                  <td className="num">{total}</td><td className="num">{w.requests}</td>
                  <td className="num">{w.requests > 0 ? Math.round((total / w.requests) * 1000) / 10 : '—'}</td>
                  <td className="small muted">{Object.entries(w.byKind).map(([k, n]) => `${CORRECTION_LABEL[k] ?? k} ${n}`).join('・')}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      )}
    </>
  );
}

const GAP_LABEL: Record<string, string> = {
  not_in_catalog: '一覧に無い', unusable: '会社で使えない', refused: '使うときに断られた', returns_mismatch: '返すものが約束と違う',
};

/**
 * 道具の足りなさ（仕様書 第54.4.8節「磨き方」）。拡張機能が使えなかった道具・足りなかった道具の、直近 90 日の回数。
 *
 * @remarks 会社の名前は出さない（記録のあった会社の数だけ）。頼みの文・引数・結果はもともと残していない。種類で絞れる
 */
function ToolGaps() {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof opsApi.toolGaps>>['rows'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState('');
  useEffect(() => { opsApi.toolGaps().then((r) => setRows(r.rows)).catch((e) => setError(errText(e, '読み込めませんでした'))); }, []);
  const shown = (rows ?? []).filter((r) => !kind || r.kind === kind);
  return (
    <>
      <OpsTitle title="道具の足りなさ" help={{ chapter: '03-tenants', text: '拡張機能が使えなかった道具の、直近 90 日の回数です。' }} />
      {error && <p className="error">{error}</p>}
      {rows && rows.length > 0 && (
        <div className="field">
          <select value={kind} onChange={(e) => setKind(e.target.value)} style={{ width: 'auto' }} aria-label="種類">
            <option value="">すべての種類</option>
            {Object.entries(GAP_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
      )}
      {rows && shown.length === 0 && <p className="muted">記録はありません</p>}
      {shown.length > 0 && (
        <div className="table-scroll"><table className="table">
          <thead><tr><th>道具</th><th>種類</th><th className="num">回数</th><th className="num">会社の数</th><th>最後</th></tr></thead>
          <tbody>
            {shown.map((r) => (
              <tr key={`${r.kind} ${r.tool}`}>
                <td className="col-rest"><code>{r.tool}</code></td><td className="col-fit">{GAP_LABEL[r.kind] ?? r.kind}</td>
                <td className="num">{r.count}</td><td className="num">{r.tenants}</td><td className="col-fit">{r.lastDay}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </>
  );
}

/**
 * 公開を申し込まれたクルー（仕様書 第54.7.3節・第50.19.10節、Q-416・Q-417・Q-498）。会社が出したクルーの受け付けと、クルーの利用動向。
 *
 * @remarks 出した会社の名前は出さない。確かめ待ちのものには、形の確かめ・インジェクションの印・会社の側の AI の点検を並べる。
 * コミュニティに載せるときは、ファイルで受け取り `npm run crews:add` で置いて push する。公式のひな形にするときは `extensions/templates/` に置く。
 * 受ける・断るは運営管理者だけ。断るときの理由は、出した会社の管理者に届く
 */
function Templates({ me }: { me: OpsMe }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof opsApi.templates>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const load = () => opsApi.templates().then(setData).catch((e) => setError(errText(e, '読み込めませんでした')));
  useEffect(() => { void load(); }, []);
  const decide = (id: string, decision: 'accepted' | 'rejected', destination: 'community' | 'template' | null = null) => {
    setBusy(true);
    setError(null);
    opsApi.decideTemplate(id, decision, reasons[id] ?? '', destination, names[id] ?? '').then(load).catch((e) => setError(errText(e, '決められませんでした'))).finally(() => setBusy(false));
  };
  const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 1000) / 10}%` : '—');
  const s = data?.stats;
  const stateText = (t: OpsTemplateSubmission) => t.state === 'pending' ? '確かめ待ち'
    : t.kind === 'withdraw' ? (t.state === 'accepted' ? '下げた' : '下げなかった')
      : t.state === 'rejected' ? '断った' : t.destination === 'community' ? `コミュニティに載せた（${t.publishedName ?? t.name}）` : '公式のひな形にした';
  return (
    <>
      <OpsTitle title="クルーの公開" help={{ chapter: '20-templates', text: '会社が出したクルーを確かめてコミュニティに載せ、ひな形がどれだけ使われているかを数で見ます。' }} />
      {error && <p className="error">{error}</p>}
      {!data && !error && <p className="muted">読み込んでいます…</p>}
      {data && (
        <>
          <OpsSubTitle title="受け付け" help={{ chapter: '20-templates', text: '会社の管理者が承認して出したクルーと、載せたものの取り下げの頼みです。読んで、載せるか断るかを決めます。' }} />
          {data.items.length === 0 && <p className="muted">届いたものはありません</p>}
          {data.items.map((t) => (
            <div className="card" key={t.id}>
              <div className="row wrap">
                <strong>{t.title}</strong> <span className="muted small">{t.crewId ?? t.name}</span>
                {t.kind === 'withdraw' && <span className="badge warn">取り下げの頼み</span>}
                <span className={t.state === 'pending' ? 'badge warn' : 'badge'}>{stateText(t)}</span>
                <span className="muted small">{t.submittedAt.slice(0, 10)}</span>
              </div>
              {t.kind === 'withdraw' ? <p className="small">理由: {t.summary}</p> : t.summary && <p className="small">{t.summary}</p>}
              {t.kind === 'submit' && (
                <>
                  <p className="small muted">作った人: {t.author ?? '（既定の名前）'}</p>
                  {(t.problems ?? []).length > 0 && <div className="error small">載せられない問題: <ul>{t.problems!.map((p) => <li key={p}>{p}</li>)}</ul></div>}
                  {(t.flags ?? []).length > 0 && <div className="warn-msg small">インジェクションの印（読んで確かめる）: <ul>{t.flags!.map((f) => <li key={f}>{f}</li>)}</ul></div>}
                  {t.review.length > 0 && <div className="warn-msg small">AI の点検で気になったこと: <ul>{t.review.map((r) => <li key={r}>{r}</li>)}</ul></div>}
                  {t.removed.length > 0 && <p className="small muted">会社の側で除いたもの: {t.removed.join('・')}</p>}
                  {t.changed.length > 0 && <p className="small muted">直したもの: {t.changed.join('・')}</p>}
                  <p className="small muted">ファイル: {t.files.join('・')}</p>
                </>
              )}
              <div className="row wrap">
                {t.kind === 'submit' && <a className="btn ghost small" href={`/v1/ops/templates/${encodeURIComponent(t.id)}/download`} download>ファイルで受け取る</a>}
                {t.state === 'pending' && me.can['template.manage'] && t.kind === 'submit' && (
                  <>
                    <input
                      value={names[t.id] ?? ''} onChange={(e) => setNames({ ...names, [t.id]: e.target.value })}
                      placeholder={t.name} aria-label="置く名前" style={{ width: '12em' }}
                    />
                    <button className="btn small" disabled={busy || (t.problems ?? []).length > 0} onClick={() => decide(t.id, 'accepted', 'community')}>コミュニティに載せる</button>
                    <button className="btn ghost small" disabled={busy || (t.problems ?? []).length > 0} onClick={() => decide(t.id, 'accepted', 'template')}>公式のひな形にする</button>
                  </>
                )}
                {t.state === 'pending' && me.can['template.manage'] && t.kind === 'withdraw' && (
                  <button className="btn small" disabled={busy} onClick={() => decide(t.id, 'accepted')}>下げる</button>
                )}
                {t.state === 'pending' && me.can['template.manage'] && (
                  <>
                    <input
                      value={reasons[t.id] ?? ''} onChange={(e) => setReasons({ ...reasons, [t.id]: e.target.value })}
                      placeholder="断る理由（出した会社に届きます）" aria-label="断る理由" style={{ flex: 1, minWidth: '14em' }}
                    />
                    <button className="btn ghost small" disabled={busy || !(reasons[t.id] ?? '').trim()} onClick={() => decide(t.id, 'rejected')}>{t.kind === 'withdraw' ? '下げない' : '断る'}</button>
                  </>
                )}
                {t.state === 'rejected' && t.reason && <span className="small muted">理由: {t.reason}</span>}
              </div>
            </div>
          ))}
          <OpsSubTitle title="クルーの利用動向" help={{ chapter: '20-templates', text: '会社の名前を付けない数だけです。よく定着するひな形を残し、片付けられるものを直す材料にします。' }} />
          {s && (
            <div className="table-scroll"><table className="table">
              <thead><tr><th className="num">AI が作った拡張機能</th><th className="num">ひな形から作った割合</th><th className="num">定着した割合</th><th className="num">作った会社</th></tr></thead>
              <tbody><tr>
                <td className="num">{s.built}</td><td className="num">{pct(s.fromTemplate, s.built)}</td><td className="num">{pct(s.settled, s.built)}</td><td className="num">{s.tenants}</td>
              </tr></tbody>
            </table></div>
          )}
          {s && s.templates.length > 0 && (
            <div className="table-scroll"><table className="table">
              <thead><tr><th>ひな形</th><th className="num">写した会社</th><th className="num">30 日後も使っている会社</th><th className="num">片付けられた数</th></tr></thead>
              <tbody>
                {s.templates.map((t) => (
                  <tr key={t.templateId}>
                    <td>{t.templateId}</td><td className="num">{t.copiedTenants}</td>
                    <td className="num">{t.retainedTenants} / {t.maturedTenants}</td><td className="num">{t.tidied}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
        </>
      )}
    </>
  );
}

/** 会社の詳細（概要・利用状況・稼働・シート・履歴）。業務の中身は出さない。 */
function TenantDetail({ id, me, onBack, onChanged }: { id: string; me: OpsMe; onBack: () => void; onChanged: () => void }) {
  const [data, setData] = useState<{ detail: TenantDetailView; opsHistory: OpsAuditRow[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => { opsApi.tenantDetail(id).then(setData).catch((e) => setError(errText(e, '読み込めませんでした'))); }, [id, n]);
  const d = data?.detail;
  const rate = (f: number, n: number) => (n ? `${Math.round((f / n) * 1000) / 10}%` : '—');
  return (
    <>
      <BackButton label="会社の一覧" onClick={onBack} />
      {error && <p className="error">{error}</p>}
      {d && (
        <>
          <OpsTitle title={d.tenant.name} help={{ chapter: '04-tenant-detail', text: '会社の利用状況・稼働・シート・履歴と、停止や代理アクセスの操作です。' }} />
          <div className="card">
            <h3>概要</h3>
            <dl className="kv">
              <dt>サブドメイン</dt><dd>{d.tenant.subdomain}</dd>
              <dt>Workspace のドメイン</dt><dd>{d.tenant.workspaceDomain ?? '—'}</dd>
              <dt>状態</dt><dd>{STATUS_LABEL[d.tenant.status]}</dd>
              <dt>作った日時</dt><dd>{when(d.tenant.createdAt)}</dd>
              <dt>先方の管理者</dt><dd>{d.seats.filter((s) => s.email).map((s) => `${s.displayName}（${s.email}）`).join('、') || '—'}</dd>
            </dl>
          </div>
          <StatusControl tenant={d.tenant} me={me} onChanged={() => { setN((x) => x + 1); onChanged(); }} />
          <ProxyControl tenant={d.tenant} me={me} />
          <div className="card">
            <h3>利用状況</h3>
            <div className="table-scroll"><table className="table">
              <thead><tr><th>月</th><th className="num">実行</th><th className="num">失敗</th><th className="num">会話</th><th className="num">AI の費用</th><th className="num">1 日に使った人の最多</th></tr></thead>
              <tbody>
                <tr><td>{d.currentMonth.month}（今月）</td><td className="num">{d.currentMonth.runs}</td><td className="num">{rate(d.currentMonth.failed, d.currentMonth.runs)}</td>
                  <td className="num">{d.currentMonth.conversations}</td><td className="num">{yen(Number(d.currentMonth.aiCost))}</td><td className="num">—</td></tr>
                {[...d.months].reverse().map((m) => (
                  <tr key={m.month}><td>{m.month}</td><td className="num">{m.runs}</td><td className="num">{rate(m.failed, m.runs)}</td>
                    <td className="num">{m.conversations}</td><td className="num">{yen(Number(m.aiCost))}</td><td className="num">{m.usersMax}</td></tr>
                ))}
              </tbody>
            </table></div>
          </div>
          <div className="card">
            <h3>稼働</h3>
            <dl className="kv">
              <dt>失敗（30 日）</dt><dd>{d.health.failed30d} 件 ／ {d.health.runs30d} 件（{rate(d.health.failed30d, d.health.runs30d)}）</dd>
              <dt>承認の滞留</dt><dd>{d.health.approvalsPending} 件{d.health.approvalsOldest ? `（最も古い ${when(d.health.approvalsOldest)}）` : ''}</dd>
              <dt>Google の接続</dt><dd>{d.health.googleConnections}</dd>
              <dt>失敗した業務（30 日）</dt><dd>{d.health.failedAgents.map((f) => `${f.agentId} ${f.count} 件`).join('、') || 'ありません'}</dd>
            </dl>
            {d.health.targets.length > 0 && (
              <div className="table-scroll"><table className="table">
                <thead><tr><th>接続先（24 時間）</th><th className="num">成功</th><th className="num">失敗</th><th className="num">平均の速さ</th><th>最後の失敗</th></tr></thead>
                <tbody>{d.health.targets.map((t) => (
                  <tr key={t.target}><td className="col-fit">{t.target}</td><td className="num">{t.ok}</td><td className="num">{t.fail}</td><td className="num">{t.avgMs === null ? '—' : `${t.avgMs} ms`}</td><td className="col-rest">{t.lastError ?? '—'}</td></tr>
                ))}</tbody>
              </table></div>
            )}
          </div>
          <div className="card">
            <h3>シート（{d.seats.filter((s) => s.status === 'active').length} 人）</h3>
            <table className="table">
              <thead><tr><th>氏名</th><th>権限</th><th>状態</th><th>最後に使った</th></tr></thead>
              <tbody>{d.seats.map((s, i) => (
                <tr key={i}><td>{s.displayName}</td><td>{s.roles.join('・')}</td><td className="col-fit">{s.status === 'active' ? '利用中' : '停止'}</td><td className="col-fit">{when(s.lastUsedAt)}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <div className="card">
            <h3>履歴</h3>
            <div className="table-scroll"><table className="table">
              <thead><tr><th>日時</th><th>操作</th><th>内容</th></tr></thead>
              <tbody>
                {[...d.history.map((h) => ({ at: h.occurredAt, what: ACTION_LABEL[h.action] ?? h.action, detail: h.detail })),
                  ...(data?.opsHistory ?? []).filter((a) => a.action !== 'tenant.view').map((a) => ({ at: a.occurredAt, what: `${ACTION_LABEL[a.action] ?? a.action}（${a.operatorEmail ?? a.operatorId}）`, detail: a.detail }))]
                  .sort((a, b) => (a.at < b.at ? 1 : -1))
                  // 申請の番号は内部の印なので出さない
                  .map((h, i) => <tr key={i}><td className="col-fit">{when(h.at)}</td><td className="col-text">{h.what}</td><td className="small muted col-rest">{Object.entries(h.detail).filter(([k]) => k !== 'request').map(([k, v]) => `${k}: ${String(v)}`).join('、')}</td></tr>)}
              </tbody>
            </table></div>
          </div>
        </>
      )}
      <BackButton label="会社の一覧" onClick={onBack} place="bottom" />
    </>
  );
}

/**
 * サーバー全体の稼働状況。いちばん上に全体の状態・対応が要るもの・区分ごとの札を出し（第23.8.7節「全体の状態」）、
 * その下に区分ごとの詳しい表を同じ順で並べる。1 分ごとに読み直し、帯の「更新」ですぐにも読み直す（第23.8.7節「読み直し」）。
 *
 * @param onOpenPage 会社一覧・設定など、ほかの画面を開く（会社と AI の費用の手順）
 */
function Server({ onOpenPage }: { onOpenPage: (page: OpsPage) => void }) {
  const [s, setS] = useState<ServerStatusView | null>(null);
  const [backup, setBackup] = useState<CloudBackupViewRow | null>(null);
  const [edge, setEdge] = useState<EdgeStatusViewRow | null>(null);
  const [health, setHealth] = useState<HealthViewRow | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => opsApi.server().then((r) => {
    setS(r.status); setBackup(r.backup); setEdge(r.edge); setHealth(r.health); setCheckedAt(new Date().toISOString()); setError(null);
  }).catch((e) => setError(errText(e, '読み込めませんでした'))), []);
  // 手順は運営者マニュアルの章か、ほかの画面（`page:tenants` など）
  const guide = useCallback((g: string) => { if (g.startsWith('page:')) onOpenPage(g.slice(5) as OpsPage); else openHelp(g); }, [onOpenPage]);
  useEffect(() => { void load(); const t = window.setInterval(() => void load(), 60_000); return () => clearInterval(t); }, [load]);
  // 「更新」は、要約と表に加えて、稼働環境とサーバーの資源の欄（`refresh` を渡す）も読み直す
  const reload = () => { setBusy(true); setRefresh((n) => n + 1); void load().finally(() => setBusy(false)); };
  const rate = (f: number, n: number) => (n ? `${Math.round((f / n) * 1000) / 10}%` : '—');
  const lastWorker = s?.workers[0]?.at ?? null;
  const workerOk = !!lastWorker && Date.now() - Date.parse(lastWorker) < 3 * 60_000;
  // いま動いているワーカー（3 分以内に知らせのあったもの）。起動し直して止めた前のワーカーの記録は数えない
  const liveWorkers = (s?.workers ?? []).filter((w) => Date.now() - Date.parse(w.at) < 3 * 60_000);
  const group: Record<string, string> = { ai: 'AI', google: 'Google', mcp: '会社の接続（MCP）' };
  const refreshButton = <button type="button" className="btn ghost small" disabled={busy} onClick={reload}>{busy ? '…' : '更新'}</button>;
  return (
    <>
      {/* 読めないあいだは、帯の代わりに題名の横に「更新」を置く */}
      <OpsTitle title="稼働状況" help={{ chapter: '07-server', text: '全体が問題なく動いているか、対応が要るものと、そのときにすることを見ます。' }}>{!health && refreshButton}</OpsTitle>
      {error && <p className="error">{error}</p>}
      {health && <HealthPanel health={health} onGuide={guide} tools={refreshButton} checkedAt={checkedAt ? `最終更新 ${when(checkedAt)}` : null} />}
      {/* 動いている環境（第8.6.7.1節）と機械の資源（第23.8.7節）。クラウドの形では運営の機械の情報なので、運営の画面だけに出す。
          データベースとファイルの置き場の量は、機械の資源のディスクの内訳に出す */}
      <div id={healthAnchor('runtime')}>
        <HealthNotes health={health} areas={['runtime', 'resources']} onGuide={guide} />
        <RuntimeCard load={opsApi.runtime} loadSamples={opsApi.runtimeSamples} filesBytes={s ? Number(s.filesBytes) : null} refresh={refresh} />
      </div>
      {s && (
        <>
          <h3 id={healthAnchor('jobs')}>業務の実行</h3>
          <HealthNotes health={health} areas={['jobs', 'ai']} onGuide={guide} />
          <div className="stats">
            <div className="stat"><span>待ち行列</span><strong>{s.queue.queued}</strong><span>{s.queue.oldestQueuedAt ? `最も古い ${when(s.queue.oldestQueuedAt)}` : '待ちなし'}・実行中 {s.queue.running}・承認待ち {s.queue.awaitingApproval}</span></div>
            <div className="stat"><span>実行（1 時間 ／ 今日）</span><strong>{s.runs.hour} ／ {s.runs.today}</strong><span>失敗 {rate(s.runs.hourFailed, s.runs.hour)} ／ {rate(s.runs.todayFailed, s.runs.today)}</span></div>
            <div className="stat"><span>ワーカー</span><strong><span className={`badge ${workerOk ? 'ok' : 'warn'}`}>{workerOk ? '稼働中' : '応答がありません'}</span></strong><span>最終応答 {when(lastWorker)}{liveWorkers.length > 1 ? `・${liveWorkers.length} 台` : ''}</span></div>
            <div className="stat"><span>遅れている定時実行</span><strong>{s.schedulesLate}</strong></div>
            <div className="stat"><span>AI の費用（今日 ／ 今月）</span><strong>{yen(Number(s.ai.today))} ／ {yen(Number(s.ai.month))}</strong><span>前の月の同じ時期 {yen(Number(s.ai.lastMonthSamePeriod))}</span></div>
          </div>
          {backup && <BackupDetail b={backup} health={health} onGuide={guide} />}
          {edge && <EdgeDetail e={edge} health={health} onGuide={guide} />}
          <h3 id={healthAnchor('external')}>外部の接続（24 時間）</h3>
          <HealthNotes health={health} areas={['external']} onGuide={guide} />
          {s.targets.length === 0 ? <p className="muted">まだありません</p> : <div className="table-scroll"><table className="table">
            <thead><tr><th>接続先</th><th className="num">成功</th><th className="num">失敗</th><th className="num">失敗の割合</th><th className="num">平均の速さ</th></tr></thead>
            <tbody>{s.targets.map((t) => (
              <tr key={t.group}><td>{group[t.group] ?? t.group}</td><td className="num">{t.ok}</td><td className="num">{t.fail}</td><td className="num">{rate(t.fail, t.ok + t.fail)}</td><td className="num">{t.avgMs === null ? '—' : `${t.avgMs} ms`}</td></tr>
            ))}</tbody>
          </table></div>}
          {liveWorkers.length > 1 && (
            <>
              <h3>ワーカー</h3>
              <div className="table-scroll"><table className="table">
                <thead><tr><th>名前</th><th>最終応答</th><th>版</th></tr></thead>
                <tbody>{liveWorkers.map((w) => <tr key={w.id}><td className="col-rest">{w.id}</td><td className="col-fit">{when(w.at)}</td><td className="col-fit">{w.version ?? '—'}</td></tr>)}</tbody>
              </table></div>
            </>
          )}
        </>
      )}
    </>
  );
}

/** 国の名前（ISO の 2 文字から。分からなければ「不明」）。 */
function countryName(code: string): string {
  if (!code) return '不明';
  try { return new Intl.DisplayNames(['ja'], { type: 'region' }).of(code) ?? code; } catch { return code; }
}

/** 国の名前の並び（`CN,RU,KP` の形から）。 */
function countryNames(codes: string): string {
  return codes.split(/[,\s]+/).filter(Boolean).map(countryName).join('・');
}

/** 期限までの日数（切れていれば負）。 */
function daysUntil(at: string): number {
  return Math.floor((Date.parse(at) - Date.now()) / 86_400_000);
}

/**
 * 多い順の一覧を、件数に比べた横の棒で出す（攻撃の種類・国、WAF に当たった要求の種類）。
 *
 * @param ok 読めたか（読めなければ「取得できなかった」）
 */
function EdgeRank({ title, ok, rows }: { title: string; ok: boolean; rows: [string, number][] }) {
  const max = Math.max(1, ...rows.map(([, c]) => c));
  return (
    <div className="edge-rank">
      <h4>{title}</h4>
      {!ok ? <p className="muted small">取得できなかった</p> : rows.length === 0 ? <p className="muted small">なし</p> : rows.map(([k, c]) => (
        <div key={k} className="edge-rank-row">
          <span className="edge-rank-name">{k}</span>
          <div className="hbar" aria-hidden="true"><span style={{ width: `${Math.max(4, Math.round((c / max) * 100))}%` }} /></div>
          <span className="num">{c.toLocaleString('ja-JP')}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * 入口の守りと VPN の様子（仕様書 第23.8.7節「ネットワークの様子」「見せ方」）。VPS の上で root の仕組みが 5 分ごとに書いた数を出す。
 * 上にこの区分の対応が要るもの（すること付き）と推移の図、その下に直近 24 時間の札 3 枚、攻撃の種類と国の棒、仕組みごとの守りの様子の表を出す。
 * 相手の IP アドレス・鍵・WAF の記録の中身は出さない。読めなかった値は「取得できなかった」と出す（推測で埋めない）。
 */
function EdgeDetail({ e, health, onGuide }: { e: EdgeStatusViewRow; health: HealthViewRow | null; onGuide: (guide: string) => void }) {
  const title = <OpsSubTitle title="セキュリティ" help={{ chapter: '18-architecture', text: '入口の守り（CrowdSec・国の遮断・WAF・証明書）と VPN の様子です。仕組みの全体は「詳しく見る」から開きます。' }} />;
  const notes = <HealthNotes health={health} areas={['security']} onGuide={onGuide} />;
  if (!e.configured || !e.last) return <section id={healthAnchor('security')}>{title}{notes}</section>;
  const l = e.last;
  const NONE = <span className="muted">取得できなかった</span>;
  const n = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString('ja-JP'));
  const engine: Record<string, string> = { DetectionOnly: '記録だけ', On: '止める' };
  const csOk = !!l.crowdsec && l.crowdsec.alerts7d !== undefined;
  const wafOk = !!l.waf && typeof l.waf.hits7d === 'number';
  const wafMode = l.waf?.engine ? engine[l.waf.engine] ?? l.waf.engine : null;
  const cs = l.crowdsec;
  const csTotal = cs && cs.local !== null && cs.shared !== null ? cs.local + cs.shared : null;
  const certDays = l.certs?.nearest ? daysUntil(l.certs.nearest) : null;
  // 証明書の状態: 期限切れは赤、30 日を切ったら黄（第23.8.7節「セキュリティの状態」と同じ目安）
  const certBadge = certDays === null ? null : certDays < 0 ? <span className="badge danger">期限切れ</span>
    : e.certSoon ? <span className="badge warn">期限が近い</span> : <span className="badge">正常</span>;
  return (
    <section id={healthAnchor('security')}>
      {title}
      <p className="small muted">
        最終収集 {e.stale ? <span className="badge warn">{when(l.at)}（止まっています）</span> : when(l.at)}
      </p>
      {notes}
      <EdgeTrend trend={l.trend} />
      <h4>直近 24 時間</h4>
      <div className="stats">
        <div className="stat"><span>見つけて止めた攻撃</span><strong>{cs ? `${n(cs.alerts24h)} 件` : NONE}</strong><span>CrowdSec</span></div>
        <div className="stat"><span>国の遮断で止めた通信</span>
          {l.geo && l.geo.in24h !== undefined ? <>
            <strong>{l.geo.in24h === null && l.geo.out24h === null ? '—' : `${n((l.geo.in24h ?? 0) + (l.geo.out24h ?? 0))} 件`}</strong>
            <span>入ってくる {n(l.geo.in24h)}・出ていく {(l.geo.out24h ?? 0) > 0 ? <span className="badge danger">{n(l.geo.out24h)}</span> : n(l.geo.out24h)}</span>
          </> : <strong>{NONE}</strong>}
        </div>
        <div className="stat"><span>WAF に当たった要求</span><strong>{l.waf ? `${n(l.waf.hits24h)} 件` : NONE}</strong><span>{wafMode ?? ''}</span></div>
      </div>
      <div className="edge-ranks">
        <EdgeRank title="攻撃の種類" ok={csOk} rows={e.top.kinds.map((k) => [k.label, k.count])} />
        <EdgeRank title="攻撃の国" ok={csOk} rows={e.top.countries.map((c) => [countryName(c.key), c.count])} />
        {wafOk && e.top.waf.length > 0 && <EdgeRank title="WAF に当たった要求の種類" ok rows={e.top.waf.map((k) => [k.label, k.count])} />}
      </div>
      <h4>守りの様子</h4>
      <div className="table-scroll"><table className="table edge-defense">
        <tbody>
          <tr><th>CrowdSec</th><td>{cs ? (cs.shared === 0 ? <span className="badge warn">中央とつながっていません</span> : <span className="badge">働いています</span>) : null}</td>
            <td>{cs ? <>止めている相手 {n(csTotal)}（このサーバーで見つけた {n(cs.local)}・共有の一覧 {n(cs.shared)}）</> : NONE}</td></tr>
          <tr><th>国の遮断</th><td>{l.geo ? (l.geo.countries ? <span className="badge">働いています</span> : <span className="badge muted-badge">止めていません</span>) : null}</td>
            <td>{l.geo ? (l.geo.countries ? <>{countryNames(l.geo.countries)}（一覧の更新 {when(l.geo.listAt)}）</> : '—') : NONE}</td></tr>
          <tr><th>WAF</th><td>{wafMode ? <span className={`badge ${l.waf?.engine === 'On' ? '' : 'warn'}`}>{wafMode}</span> : null}</td>
            <td>{l.waf ? (l.waf.engine === 'On' ? '規則に当たった要求を止めます' : '当たっても止めていません') : NONE}</td></tr>
          <tr><th>証明書</th><td>{certBadge}</td>
            <td>{l.certs ? <>{l.certs.count} 枚・次の期限 {when(l.certs.nearest)}{certDays !== null && certDays >= 0 && <>（あと {certDays} 日）</>}</> : NONE}</td></tr>
          <tr><th>VPN</th><td>{e.peers.length > 0 && (e.peers.every((p) => p.connected) ? <span className="badge">接続中</span> : e.peers.some((p) => p.connected) ? <span className="badge">一部が接続中</span> : <span className="badge muted-badge">未接続</span>)}</td>
            <td>{e.peers.length === 0 ? NONE : e.peers.map((p) => (
              <div key={p.address}><code>{p.address}</code> {p.connected ? '接続中' : <>最終接続 {p.lastHandshake ? when(p.lastHandshake) : 'まだありません'}</>}</div>
            ))}</td></tr>
        </tbody>
      </table></div>
    </section>
  );
}

/**
 * 社外の控えの様子（仕様書 第23.8.7節「控えの様子」）。いざというときに「どこまで戻せるか」「どの名前で戻すか」を、ここで確かめる。
 * 中身は VPS の毎晩の控えと `update.sh` が書いたファイルで、画面から Google Cloud へは見に行かない。
 */
function BackupDetail({ b, health, onGuide }: { b: CloudBackupViewRow; health: HealthViewRow | null; onGuide: (guide: string) => void }) {
  const last = b.last;
  const inv = last?.inventory ?? null;
  const done = (ok: boolean) => (ok ? '完了' : '失敗');
  const loc = inv?.location ?? null;
  const title = <OpsSubTitle title="バックアップ" help={{ chapter: '17-backup-recovery', text: 'バックアップのいまの状態と、戻せる範囲です。いざというときの手順は「詳しく見る」から開きます。' }} />;
  const notes = <HealthNotes health={health} areas={['backup']} onGuide={onGuide} />;
  // 入れていなければ、対応が要るもの（未導入）だけを出す
  if (!b.configured) return <section id={healthAnchor('backup')}>{title}{notes}</section>;
  return (
    <section id={healthAnchor('backup')}>
      {title}
      {notes}
      <div className="table-scroll"><table className="table">
        <tbody>
          <tr><th>毎晩のバックアップ</th><td>{last ? <>{when(last.at)}・データベース {done(last.database.ok)}・ファイル {done(last.files.ok)}</> : 'まだ取っていません'}</td></tr>
          <tr><th>次のバックアップ</th><td>{when(b.nextRunAt)} 過ぎ</td></tr>
          <tr><th>データベースを戻せる範囲</th><td>{b.recoverable.from ? `${when(b.recoverable.from)} 〜 ${when(b.recoverable.to)}` : '—'}</td></tr>
          <tr><th>データベースのバックアップ</th><td>{inv?.database ? `全体 ${inv.database.count} 回・最新 ${when(inv.database.newest)}・${bytes(inv.database.bytes)}` : '—'}</td></tr>
          <tr><th>変更の記録</th><td>
            最終更新 {when(b.archive?.lastArchivedAt ?? null)}
            {b.archiveFailing && <> <span className="badge warn">いま送れていません</span> 最終失敗 {when(b.archive?.lastFailedAt ?? null)}</>}
          </td></tr>
          <tr><th>ファイルのバックアップ</th><td>{inv?.files ? `${inv.files.count} 回（${when(inv.files.oldest)} 〜 ${when(inv.files.newest)}）・${bytes(inv.files.bytes)}` : '—'}</td></tr>
          <tr><th>データチェック</th><td>{last?.check ? <>{last.check.ok ? '正常' : <span className="badge warn">異常</span>}（{when(last.check.at)}）</> : 'まだしていません'}</td></tr>
          <tr><th>更新の前の戻す点</th><td>
            {b.restorePoints.length === 0 ? 'まだありません' : b.restorePoints.slice(0, 5).map((p) => (
              <div key={p.name + p.at}><code>{p.name}</code>（{when(p.at)}）{!p.restorable && <> <span className="badge warn">戻せる範囲の外</span></>}</div>
            ))}
          </td></tr>
          <tr><th>置き場</th><td>{loc ? <>Google Cloud Storage・<code>{loc.bucket}</code>{loc.project && <>（{loc.project}）</>}</> : '—'}</td></tr>
        </tbody>
      </table></div>
    </section>
  );
}

/**
 * 障害・計画停止の知らせ（仕様書 第16.11.3節 G-9）。起こす・経過を書く・終えるたびに、対象の会社の管理者に知らせる。
 * 運営者なら誰でも出せる（急ぐため）。対象は、すべての会社か、選んだ会社。
 */
function Incidents() {
  const [rows, setRows] = useState<IncidentRow[] | null>(null);
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState({ title: '', impact: 'down' as IncidentRow['impact'], body: '', all: true, picked: [] as string[], startedAt: '' });
  const [note, setNote] = useState<Record<string, string>>({});
  const load = useCallback(() => { opsApi.incidents().then((r) => setRows(r.incidents)).catch((e) => setError(errText(e, '読み込めませんでした'))); }, []);
  useEffect(() => { load(); opsApi.tenants().then((r) => setTenants(r.tenants)).catch(() => undefined); }, [load]);
  const nameOf = (id: string) => tenants.find((t) => t.id === id)?.name ?? id;
  const act = async (run: () => Promise<{ notified: number }>) => {
    setError(null); setNotice(null);
    try { const r = await run(); setNotice(`${r.notified} 社の管理者に知らせました`); load(); } catch (e) { setError(errText(e, '処理できませんでした')); }
  };
  return (
    <>
      <OpsTitle title="障害の知らせ" help={{ chapter: '14-incidents', text: '障害や計画停止を、対象の会社の管理者に知らせます。' }} />
      {error && <p className="error">{error}</p>}
      {notice && <p className="ok">{notice}</p>}
      <div className="card">
        <div className="row">
          <select value={form.impact} onChange={(e) => setForm({ ...form, impact: e.target.value as IncidentRow['impact'] })}>
            {(Object.keys(IMPACT_LABEL) as IncidentRow['impact'][]).map((k) => <option key={k} value={k}>{IMPACT_LABEL[k]}</option>)}
          </select>
          <input placeholder="題（例: 業務の実行が止まっています）" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} style={{ flex: 1 }} />
        </div>
        <textarea placeholder="いまの状況と、会社にお願いすること" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} rows={3} style={{ width: '100%' }} />
        <div className="row">
          <label className="check"><input type="checkbox" checked={form.all} onChange={(e) => setForm({ ...form, all: e.target.checked })} />すべての会社</label>
          {!form.all && (
            <select multiple value={form.picked} onChange={(e) => setForm({ ...form, picked: Array.from(e.target.selectedOptions, (o) => o.value) })}>
              {tenants.filter((t) => t.status !== 'cancelled').map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
          <label>始まり <input type="datetime-local" value={form.startedAt} onChange={(e) => setForm({ ...form, startedAt: e.target.value })} /></label>
          <button className="btn" disabled={!form.title.trim() || (!form.all && form.picked.length === 0)} onClick={() => void act(async () => {
            const r = await opsApi.openIncident({ title: form.title, impact: form.impact, body: form.body, tenants: form.all ? null : form.picked, startedAt: form.startedAt ? new Date(form.startedAt).toISOString() : null });
            setForm({ ...form, title: '', body: '' });
            return r;
          })}>知らせる</button>
        </div>
      </div>
      {rows && rows.length === 0 && <p className="muted">まだありません</p>}
      {rows && rows.map((i) => (
        <div className="card" key={i.id}>
          <div className="row">
            <span className={`badge ${i.endedAt ? 'ok' : 'warn'}`}>{i.endedAt ? '終わった' : '続いている'}</span>
            <strong>{IMPACT_LABEL[i.impact]}: {i.title}</strong>
            <span className="muted small">{when(i.startedAt)} 〜 {i.endedAt ? when(i.endedAt) : ''}・{i.tenantIds ? i.tenantIds.map(nameOf).join('、') : 'すべての会社'}・{i.createdLabel}</span>
          </div>
          <ul className="small">{i.updates.map((u, k) => <li key={k}>{when(u.at)} {u.body}</li>)}</ul>
          {!i.endedAt && (
            <div className="row">
              <input placeholder="経過・終わりの文" value={note[i.id] ?? ''} onChange={(e) => setNote({ ...note, [i.id]: e.target.value })} style={{ flex: 1 }} />
              <button className="btn ghost small" disabled={!(note[i.id] ?? '').trim()} onClick={() => void act(() => opsApi.updateIncident(i.id, note[i.id] ?? ''))}>経過を知らせる</button>
              <button className="btn small" onClick={() => void act(() => opsApi.closeIncident(i.id, note[i.id] ?? '', null))}>{i.impact === 'maintenance' ? '終わりを知らせる' : '復旧を知らせる'}</button>
            </div>
          )}
        </div>
      ))}
    </>
  );
}

/** 区分の呼び方（仕様書 第15.1.1節）。 */
const TAX_LABELS: Record<TaxRateRow['category'], string> = { standard: '標準', food: '軽減（飲食料品）', news: '軽減（新聞）', exempt: '対象外' };

/**
 * 法令の表（仕様書 第23.8.13節）。いまは消費税の税率の表（第15.1.1.1節）。全社に効く。
 * 予定の確定・税率と日付の直し・行の追加・取り下げ。直した行と足した行には出典の URL と確認した日が要る。
 */
function LawTables({ me }: { me: OpsMe }) {
  const [rows, setRows] = useState<TaxRateRow[] | null>(null);
  const [bundled, setBundled] = useState(false);
  const [drafts, setDrafts] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // 保存されている表。直したところがあるかを比べる
  const [kept, setKept] = useState<TaxRateRow[] | null>(null);
  const edit = me.can['settings.manage'];
  const load = () => opsApi.taxRates().then((r) => { setRows(r.rows); setKept(r.rows); setBundled(r.bundled); setDrafts(r.drafts); }).catch((e) => setError(errText(e, '読み込めませんでした')));
  useEffect(() => { void load(); }, []);
  const set = (i: number, patch: Partial<TaxRateRow>) => setRows((cur) => cur && cur.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const today = new Date().toISOString().slice(0, 10);
  const save = async () => {
    if (!rows) return null;
    const changes = rows.map((r) => `${TAX_LABELS[r.category]} ${r.rate}%（${r.from}〜${r.to ?? ''}）${r.planned ? '予定' : '確定'}`).join('\n');
    if (!window.confirm(`この表で保存します（全社に効きます）。\n\n${changes}\n\nいまの書類の下書き ${drafts} 件は、発行するときにこの表の税率で計算し直します。発行した書類は変わりません。`)) return null;
    const r = await opsApi.saveTaxRates(rows);
    setRows(r.rows); setKept(r.rows); setBundled(r.bundled);
    return r;
  };
  return (
    <>
      <OpsTitle title="法令の表" help={{ chapter: '15-law-tables', text: '制度の変更を公式の発表から見つけ、全社に効く消費税の税率の表を直します。' }} />
      {error && <p className="error">{error}</p>}
      <LawWatchCard edit={edit} onReflected={() => void load()} />
      {rows && (
        <div className="card">
          <h3>消費税の税率</h3>
          {bundled && <p className="small muted">M2Office に同梱した表です。保存すると運営の表になります。</p>}
          <div className="table-scroll"><table className="table law-table">
            <thead><tr><th>区分</th><th>税率（%）</th><th>始まり</th><th>終わり</th><th>状態</th><th>出典の URL</th><th>確認した日</th><th aria-label="操作" /></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id || `new-${i}`}>
                  <td><select value={r.category} disabled={!edit} onChange={(e) => set(i, { category: e.target.value as TaxRateRow['category'] })}>
                    {(Object.keys(TAX_LABELS) as TaxRateRow['category'][]).map((c) => <option key={c} value={c}>{TAX_LABELS[c]}</option>)}
                  </select></td>
                  <td><input type="number" min={0} max={100} step="0.01" className="num-input" value={r.rate} disabled={!edit} onChange={(e) => set(i, { rate: Number(e.target.value) })} /></td>
                  <td><input type="date" value={r.from} disabled={!edit} onChange={(e) => set(i, { from: e.target.value })} /></td>
                  <td><input type="date" value={r.to ?? ''} disabled={!edit} onChange={(e) => set(i, e.target.value ? { to: e.target.value } : { to: undefined })} /></td>
                  <td className="nowrap">{r.planned
                    ? <><span className="badge warn">予定</span>{edit && <> <button className="btn small" onClick={() => set(i, { planned: false, checkedOn: r.checkedOn ?? today })}>確定する</button></>}</>
                    : <span className="badge ok">確定</span>}</td>
                  <td><input value={r.sourceUrl} disabled={!edit} placeholder="https://" onChange={(e) => set(i, { sourceUrl: e.target.value })} /></td>
                  <td><input type="date" value={r.checkedOn ?? ''} disabled={!edit} onChange={(e) => set(i, { checkedOn: e.target.value || null })} /></td>
                  <td>{edit && <button className="btn ghost small" onClick={() => setRows(rows.filter((_, k) => k !== i))}>{r.planned ? '取り下げる' : '削除'}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          {edit && (
            <div className="row wrap">
              <button className="btn ghost small" onClick={() => setRows([...rows, { id: '', category: 'food', rate: 0, from: today, planned: true, sourceUrl: '', checkedOn: today, updatedBy: '', updatedAt: '' }])}>行を足す</button>
              {/* 同梱の表は、直さずに「運営の表」として保存できる */}
              <SaveButton className="btn small" value={rows} saved={kept} always={bundled} run={save}
                done={(r) => (r === null ? '' : r.notified ? `保存しました（${r.notified} 人の管理者に知らせました）` : '保存しました')} />
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** 設定（仕様書 第23.8.14節）。運営主体・運営の AI・表示。変えられるのは運営管理者だけ（表示は自分の端末のもの）。 */
function Settings({ me }: { me: OpsMe }) {
  // 欄が画面の幅いっぱいに伸びないよう、枠の幅に上限を置き、欄は中身の長さに合わせて並べる（form-grid）
  return (
    <div className="ops-settings">
      <OpsTitle title="設定" help={{ chapter: '08-settings-audit', text: '運営主体・運営の AI の鍵と上限・体験版の既定・表示を決めます。' }} />
      <OperatorProfileCard me={me} />
      <AiSettingsCard me={me} />
      <GoogleDeadlineCard me={me} />
      <DemoDefaultsCard me={me} />
      <DisplayCard />
    </div>
  );
}

/** 運営主体（法人名・郵便番号・所在地・Web・問い合わせの窓口）。 */
function OperatorProfileCard({ me }: { me: OpsMe }) {
  const [p, setP] = useState<OperatorProfileView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState<OperatorProfileView | null>(null);
  const edit = me.can['settings.manage'];
  const take = (r: { profile: OperatorProfileView }) => { setP(r.profile); setKept(r.profile); };
  useEffect(() => { opsApi.operatorProfile().then(take).catch((e) => setError(errText(e, '読み込めませんでした'))); }, []);
  const field = (k: keyof OperatorProfileView, label: string, span: string) => (
    <div className={`field ${span}`}><label htmlFor={`op-${k}`}>{label}</label><input id={`op-${k}`} value={p?.[k] ?? ''} disabled={!edit} onChange={(e) => p && setP({ ...p, [k]: e.target.value })} /></div>
  );
  return (
    <div className="card">
      <h3>運営主体</h3>
      {error && <p className="error">{error}</p>}
      {p && (
        <>
          <div className="form-grid">
            {field('nameJa', '法人名', 'span-6')}
            {field('nameEn', '法人名（英語）', 'span-6')}
            {field('postalCode', '郵便番号', 'span-3')}
            {field('address', '所在地', 'span-9')}
            {field('web', 'Web', 'span-6')}
            {field('contact', '問い合わせの窓口', 'span-6')}
          </div>
          {edit && <SaveButton className="btn small" value={p} saved={kept} run={() => opsApi.setOperatorProfile(p).then(take)} />}
        </>
      )}
    </div>
  );
}

/** 保存されている月の上限を、欄に入れる形（文字）にする。 */
const capsOf = (r: OpsAiSettingsView) => ({ tenant: r.tenantCapJpy?.toString() ?? '', platform: r.platformCapJpy?.toString() ?? '' });

/**
 * 運営の AI（仕様書 第23.8.14節「マスター管理画面の設定を広げる」）。運営の鍵は書くだけで、画面には末尾の 4 文字しか出さない。
 * 運営の鍵を使うのは、体験版（第23.4.5節、ADR-0151）と制度の見張り（第59章、ADR-0178）だけ。会社の AI には使わない。
 * 保存の前に Gemini に試し、通らなければ保存しない。体験版の会社ごとの月の上限の既定と、運営の鍵の全体の月の上限。
 */
function AiSettingsCard({ me }: { me: OpsMe }) {
  const [s, setS] = useState<OpsAiSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const [caps, setCaps] = useState({ tenant: '', platform: '' });
  const edit = me.can['settings.manage'];
  const load = useCallback(() => {
    opsApi.aiSettings().then((r) => { setS(r); setCaps(capsOf(r)); })
      .catch((e) => setError(errText(e, '読み込めませんでした')));
  }, []);
  useEffect(load, [load]);
  const run = async (fn: () => Promise<string>, fallback: string) => {
    setBusy(true); setError(null); setNotice(null);
    try { setNotice(await fn()); load(); } catch (e) { setError(errText(e, fallback)); } finally { setBusy(false); }
  };
  const yenText = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('ja-JP')} 円`);
  const keyText = !s ? '' : s.key.source === 'screen'
    ? `画面で入れた鍵（末尾 ${s.key.tail ?? '—'}・${when(s.key.setAt)}・${s.key.setBy ?? '—'}）`
    : s.key.source === 'env' ? `配備の設定の鍵（末尾 ${s.key.tail ?? '—'}）` : '入っていません';
  const used = s?.month.usedJpy ?? 0;
  const pct = s?.platformCapJpy ? Math.round((used / s.platformCapJpy) * 100) : null;
  return (
    <div className="card">
      <h3>AI</h3>
      {error && <p className="error">{error}</p>}
      <ResultNote note={notice} small />
      {s && (
        <>
          <dl className="kv">
            <dt>運営の鍵（Gemini）</dt>
            <dd>{s.key.source === 'none' ? <span className="badge warn">{keyText}</span> : keyText}
              {s.key.problem && <p className="error small">{s.key.problem}</p>}</dd>
            <dt>今月の運営の鍵の費用（{s.month.month}）</dt>
            <dd>{yenText(used)}{s.platformCapJpy ? ` ／ 全体の上限 ${yenText(s.platformCapJpy)}（${pct}%）` : ''}
              {pct !== null && pct >= 100 ? <span className="badge danger">上限に達しています</span> : pct !== null && pct >= 80 ? <span className="badge warn">8 割を超えました</span> : null}</dd>
          </dl>
          <div className="row wrap">
            <button className="btn ghost small" disabled={busy || s.key.source === 'none'} onClick={() => void run(async () => {
              const r = await opsApi.testAiKey();
              const which = r.tail ? `${r.source === 'screen' ? '画面で入れた鍵' : '配備の設定の鍵'}（末尾 ${r.tail}）` : '保存してある鍵';
              if (!r.ok) throw new OpsApiError(`${which}ではつながりませんでした。${r.error ?? ''}`, 0);
              return `${which}でつながりました（${r.ms} ms）`;
            }, 'つながりませんでした')}>保存してある鍵を試す</button>
            {edit && s.key.source === 'screen' && (
              <button className="btn danger small" disabled={busy} onClick={() => {
                if (!confirm('画面で入れた運営の鍵を削除しますか？（配備の設定の鍵があれば、それに戻ります）')) return;
                void run(async () => { await opsApi.deleteAiKey(); return '削除しました'; }, '削除できませんでした');
              }}>画面の鍵を削除</button>
            )}
          </div>
          {edit && (
            <>
              <div className="form-grid">
                <div className="field span-8">
                  <label>{s.key.source === 'screen' ? '新しい鍵に入れ替える' : '鍵を入れる'}</label>
                  <div className="row">
                    <input type="password" aria-label="運営の鍵" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} style={{ flex: 1 }} />
                    <button className="btn small" disabled={busy || !key.trim()} onClick={() => void run(async () => {
                      const r = await opsApi.setAiKey(key.trim()); setKey('');
                      return `試して通ったので保存しました（${r.ms} ms）。1 分以内にすべての処理で替わります`;
                    }, '保存できませんでした')}>試して保存</button>
                  </div>
                </div>
              </div>
              <div className="form-grid">
                <div className="field span-4">
                  <label>体験版の会社ごとの月の上限の既定（円）</label>
                  <input type="number" aria-label="体験版の会社ごとの月の上限の既定（円）" min={1} step={1} className="num-input" value={caps.tenant} placeholder={s.envTenantCapJpy ? `配備の設定 ${s.envTenantCapJpy}` : '上限なし'}
                    onChange={(e) => setCaps({ ...caps, tenant: e.target.value })} />
                </div>
                <div className="field span-4">
                  <label>運営の鍵の全体の月の上限（円）</label>
                  <input type="number" aria-label="運営の鍵の全体の月の上限（円）" min={1} step={1} className="num-input" value={caps.platform} placeholder="上限なし" onChange={(e) => setCaps({ ...caps, platform: e.target.value })} />
                </div>
                <div className="field span-12">
                  <SaveButton className="btn small" label="上限を保存" value={caps} saved={capsOf(s)} disabled={busy} run={async () => {
                    await opsApi.setAiLimits({ tenantCapJpy: caps.tenant.trim() ? Number(caps.tenant) : null, platformCapJpy: caps.platform.trim() ? Number(caps.platform) : null });
                    load();
                  }} />
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

/**
 * AI が使う Google の接続を MCP に切り替える期限の日（仕様書 第14.3.6.3節）。
 * この日からは元の接続に戻せず、準備のそろっていない会社では、AI が動かす Google の読み書きが止まる。
 * 1 日の上限と、人の頼みごとに残す分も決める（第14.3.6.8節。会社の見回りの間隔は、この数と人数から決まる）。
 */
function GoogleDeadlineCard({ me }: { me: OpsMe }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [day, setDay] = useState('');
  const [savedLimits, setSavedLimits] = useState<{ daily: string; reserve: string } | null>(null);
  const [limits, setLimits] = useState({ daily: '', reserve: '' });
  const takeLimits = (r: { daily: number; reserve: number }) => { const v = { daily: String(r.daily), reserve: String(r.reserve) }; setSavedLimits(v); setLimits(v); };
  const [tenants, setTenants] = useState<OpsGoogleAgentState[]>([]);
  useEffect(() => { opsApi.googleAgents().then((r) => setTenants(r.tenants)).catch(() => setTenants([])); }, []);
  useEffect(() => { opsApi.googleLimits().then(takeLimits).catch(() => setSavedLimits(null)); }, []);
  useEffect(() => { opsApi.googleDeadline().then((r) => { setSaved(r.deadline); setDay(r.deadline); }).catch(() => setSaved(null)); }, []);
  if (!saved) return null;
  return (
    <div className="card">
      <h3>AI の Google の接続（MCP）</h3>
      <div className="field">
        <label htmlFor="google-deadline">切り替えの期限の日</label>
        <input id="google-deadline" type="date" value={day} disabled={!me.can['settings.manage']} onChange={(e) => setDay(e.target.value)} />
      </div>
      {me.can['settings.manage'] && (
        <SaveButton className="btn small" value={day} saved={saved} disabled={!day} run={async () => setSaved((await opsApi.setGoogleDeadline(day)).deadline)} />
      )}
      {savedLimits && (
        <>
          <div className="grid2">
            <div className="field">
              <label htmlFor="google-daily">1 日の上限（会社・製品ごとの回数）</label>
              <input id="google-daily" type="number" min={100} value={limits.daily} disabled={!me.can['settings.manage']} onChange={(e) => setLimits({ ...limits, daily: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="google-reserve">人の頼みごとに残す分</label>
              <input id="google-reserve" type="number" min={0} value={limits.reserve} disabled={!me.can['settings.manage']} onChange={(e) => setLimits({ ...limits, reserve: e.target.value })} />
            </div>
          </div>
          {me.can['settings.manage'] && (
            <SaveButton className="btn small" value={limits} saved={savedLimits} disabled={!limits.daily || !limits.reserve}
              run={async () => takeLimits(await opsApi.setGoogleLimits({ daily: Number(limits.daily), reserve: Number(limits.reserve) }))} />
          )}
        </>
      )}
      {tenants.length > 0 && (
        <div className="table-scroll">
          <table className="table ops-table">
            <thead><tr><th>会社</th><th>状態</th><th>AI 用のクライアント</th><th>AI への許可</th><th>社外からのメール</th><th>確かめた日時</th><th>いちばん多い日の回数（7 日）</th></tr></thead>
            <tbody>
              {tenants.map((t) => (
                <tr key={t.tenantId}>
                  <td>{t.name}</td>
                  <td><span className={t.state === 'rest' ? 'badge warn' : 'badge ok'}>{GOOGLE_AGENT_STATE[t.state]}</span></td>
                  <td>{t.client ? '登録済み' : '未登録'}</td>
                  <td>{t.granted} / {t.connected} 人</td>
                  <td>{t.externalMail === null ? '' : t.externalMail ? '読めます' : '確かめが要ります'}</td>
                  <td className="small">{t.checkedAt ? new Date(t.checkedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' }) : ''}</td>
                  <td>{t.busiest.toLocaleString('ja-JP')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** 会社の準備の状態の言い方（会社の画面と同じ）。 */
const GOOGLE_AGENT_STATE: Record<OpsGoogleAgentState['state'], string> = { rest: '準備がそろっていません', ready: '切り替えられます', mcp: '切り替え済み' };

/** 表示（システムの設定・ライト・ダーク）。運営者ごと・端末ごとに覚える（会社の画面と同じ覚え方）。 */
function DisplayCard() {
  const { choice, set } = useTheme();
  const options: { id: ThemeChoice; label: string }[] = [{ id: 'system', label: 'システムの設定に合わせる' }, { id: 'light', label: 'ライト' }, { id: 'dark', label: 'ダーク' }];
  return (
    <div className="card">
      <h3>表示</h3>
      <div className="seg" role="group" aria-label="表示">
        {options.map((o) => <button key={o.id} type="button" className={choice === o.id ? 'on' : ''} onClick={() => set(o.id)}>{o.label}</button>)}
      </div>
    </div>
  );
}

/** 運営者が会社へ自分で渡す案内の文と、コピーするボタン。 */
function NoticeToSend({ text, onClose }: { text: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="card">
      <h3>会社の管理者へ渡す案内</h3>
      <div className="field"><textarea readOnly value={text} rows={6} /></div>
      <button className="btn small" onClick={() => void copyText(text).then(setCopied)}>{copied ? 'コピーしました' : '案内をコピーする'}</button>{' '}
      <button className="btn ghost small" onClick={onClose}>閉じる</button>
    </div>
  );
}

/** 会社の詳細の「利用の停止と再開」。申請・緊急停止と、その会社の申請の記録。 */
function StatusControl({ tenant, me, onChanged }: { tenant: TenantDetailView['tenant']; me: OpsMe; onChanged: () => void }) {
  const [rows, setRows] = useState<StatusRequestRow[] | null>(null);
  const [form, setForm] = useState<StatusRequestRow['kind'] | null>(null);
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [solo, setSolo] = useState(false);
  const load = useCallback(() => { opsApi.statusRequests(tenant.id).then((r) => { setRows(r.requests); setSolo(r.solo); }).catch((e) => setError(errText(e, '読み込めませんでした'))); }, [tenant.id]);
  useEffect(() => { load(); }, [load]);
  const open = (k: StatusRequestRow['kind']) => { setForm(k); setCode(Object.keys(REASONS[k])[0]!); setReason(''); setError(null); };
  const submit = () => {
    if (!form) return;
    if (form === 'lock' && !confirm(`${tenant.name} を緊急停止しますか？すぐにログインを含めてすべて止まります。`)) return;
    opsApi.requestStatus(tenant.id, { kind: form, reasonCode: code, reason }).then((r) => {
      setForm(null); if (r.notice) setNotice(r.notice); load(); onChanged();
    }).catch((e) => setError(errText(e, '申請できませんでした')));
  };
  const running = tenant.status === 'trial' || tenant.status === 'active';
  const stopped = tenant.status === 'suspended' || tenant.status === 'locked';
  const scheduled = rows?.find((r) => r.kind === 'suspend' && r.state === 'scheduled');
  // 同じ申請が残っている間は、重ねて申請させない
  const openSuspend = rows?.some((r) => r.kind === 'suspend' && (r.state === 'pending' || r.state === 'scheduled'));
  const openResume = rows?.some((r) => r.kind === 'resume' && r.state === 'pending');
  return (
    <div className="card">
      <h3>利用の停止と再開</h3>
      {scheduled && <p><span className="badge warn">停止の予告中</span> {when(scheduled.effectiveAt)} に止めます</p>}
      {error && <p className="error">{error}</p>}
      {!form && (
        <p>
          {running && !openSuspend && me.can['tenant.suspend'] && <button className="btn ghost small" onClick={() => open('suspend')}>停止を申請する</button>}{' '}
          {tenant.status !== 'locked' && tenant.status !== 'cancelled' && me.can['tenant.lock'] && <button className="btn ghost small" onClick={() => open('lock')}>緊急停止する</button>}{' '}
          {stopped && !openResume && me.can['tenant.suspend'] && <button className="btn ghost small" onClick={() => open('resume')}>再開を申請する</button>}
        </p>
      )}
      {form && (
        <>
          <div className="field"><label>{KIND_LABEL[form]}の理由</label>
            <select value={code} onChange={(e) => setCode(e.target.value)}>
              {Object.entries(REASONS[form]).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div className="field"><label>{form === 'resume' ? '解消したこと' : '理由の説明'}</label><textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} /></div>
          <button className="btn small" disabled={!reason.trim()} onClick={submit}>{form === 'lock' ? '緊急停止する' : '申請する'}</button>{' '}
          <button className="btn ghost small" onClick={() => setForm(null)}>キャンセル</button>
        </>
      )}
      {notice && <NoticeToSend text={notice} onClose={() => setNotice(null)} />}
      {rows && rows.length > 0 && <RequestTable me={me} rows={rows} solo={solo} onChanged={() => { load(); onChanged(); }} onNotice={setNotice} />}
    </div>
  );
}

/**
 * 申請の表。承認・承認しない・取り下げ・確認のボタン。申請した人は自分の申請を承認・確認できない。
 * ただし承認できる運営者が自分だけ（`solo`）なら、1 人で行う理由を書いて承認・確認できる（第23.8.6節、ADR-0116）。
 */
function RequestTable({ me, rows, solo, onChanged, onNotice, showTenant = false }: {
  me: OpsMe; rows: StatusRequestRow[]; solo: boolean; onChanged: () => void; onNotice: (t: string) => void; showTenant?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const act = (p: Promise<{ notice?: string | null } | unknown>, fallback: string) => {
    setError(null);
    p.then((r) => { const t = (r as { notice?: string | null })?.notice; if (t) onNotice(t); onChanged(); }).catch((e) => setError(errText(e, fallback)));
  };
  const mine = (r: StatusRequestRow) => r.requestedBy === me.operator.id;
  /** 自分の申請を 1 人で扱うときは理由を尋ねる。やめたら null。 */
  const soloNote = (r: StatusRequestRow, what: string): string | undefined | null => {
    if (!mine(r)) return undefined;
    const note = prompt(`ほかに運営者がいないため、1 人で${what}。理由を書いてください`);
    return note && note.trim() ? note.trim() : null;
  };
  const approve = (r: StatusRequestRow) => {
    const note = soloNote(r, '承認します');
    if (note !== null) act(opsApi.decideStatus(r.id, true, note), '承認できませんでした');
  };
  const confirmIt = (r: StatusRequestRow) => {
    const note = soloNote(r, '確かめます');
    if (note !== null) act(opsApi.confirmLock(r.id, note), '確認できませんでした');
  };
  return (
    <>
      {error && <p className="error">{error}</p>}
      <div className="table-scroll"><table className="table">
        <thead><tr><th>申請した日時</th>{showTenant && <th>会社</th>}<th>操作</th><th>理由</th><th>状態</th><th /></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id}>
            <td className="col-fit">{when(r.requestedAt)}</td>
            {showTenant && <td className="col-text">{r.tenantName ?? r.tenantId}</td>}
            <td className="col-fit">{KIND_LABEL[r.kind]}</td>
            <td className="col-rest">{REASONS[r.kind][r.reasonCode] ?? r.reasonCode}<div className="small muted">{r.reason}</div></td>
            <td className="col-text">{STATE_LABEL[r.state]}{r.state === 'scheduled' && r.effectiveAt ? `（${when(r.effectiveAt)} に止める）` : ''}
              {r.decidedSoloNote && <div className="small muted">1 人で承認: {r.decidedSoloNote}</div>}
              {r.kind === 'lock' && r.state === 'done' && <div className="small">{r.confirmedAt ? `確認済み ${when(r.confirmedAt)}${r.confirmedSoloNote ? '（1 人で）' : ''}` : <span className="badge warn">確認待ち</span>}</div>}
              {r.confirmedSoloNote && <div className="small muted">{r.confirmedSoloNote}</div>}</td>
            <td>
              {r.state === 'pending' && me.can['tenant.suspend'] && (!mine(r) || solo) && <>
                <button className="btn small" onClick={() => approve(r)}>承認する</button>{' '}
                {!mine(r) && <><button className="btn ghost small" onClick={() => act(opsApi.decideStatus(r.id, false), '扱えませんでした')}>承認しない</button>{' '}</>}
              </>}
              {(r.state === 'pending' || r.state === 'scheduled') && me.can['tenant.suspend'] &&
                <button className="btn ghost small" onClick={() => confirm('この申請を取り下げますか？') && act(opsApi.withdrawStatus(r.id), '取り下げられませんでした')}>取り下げる</button>}
              {r.kind === 'lock' && r.state === 'done' && !r.confirmedAt && me.can['tenant.suspend'] && (!mine(r) || solo) &&
                <button className="btn small" onClick={() => confirmIt(r)}>確認した</button>}
            </td>
          </tr>
        ))}</tbody>
      </table></div>
    </>
  );
}

/** 停止と再開の申請（承認待ち・予告中・確認待ちの緊急停止と、直近 30 日の記録）。 */
function Requests({ me, rows, solo, onChanged }: { me: OpsMe; rows: StatusRequestRow[]; solo: boolean; onChanged: () => void }) {
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <>
      <OpsTitle title="停止と再開" help={{ chapter: '05-suspension', text: '会社の利用を止める・再開する申請と承認です。' }} />
      {notice && <NoticeToSend text={notice} onClose={() => setNotice(null)} />}
      {rows.length === 0 ? <p className="muted">申請はありません</p> : <RequestTable me={me} rows={rows} solo={solo} onChanged={onChanged} onNotice={setNotice} showTenant />}
    </>
  );
}

const PROXY_STATE: Record<ProxyGrantRow['state'], string> = {
  requested: '会社の許し待ち', approved: '閲覧できる', denied: '断られた', revoked: '会社が切った', ended: '終えた', withdrawn: '取り下げた', expired: '期限で終わった',
};

/** 会社の詳細の「代理アクセス」（第23.6.1節）。申請と、許されたら会社の画面を開く（申請した運営者だけ）。 */
function ProxyControl({ tenant, me }: { tenant: TenantDetailView['tenant']; me: OpsMe }) {
  const [rows, setRows] = useState<ProxyGrantRow[] | null>(null);
  const [form, setForm] = useState(false);
  const [scope, setScope] = useState<'admin' | 'runs'>('admin');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { opsApi.proxyGrants(tenant.id).then((r) => setRows(r.grants)).catch((e) => setError(errText(e, '読み込めませんでした'))); }, [tenant.id]);
  useEffect(() => { load(); }, [load]);
  const act = (p: Promise<unknown>) => { setError(null); p.then(load).catch((e) => setError(errText(e, '扱えませんでした'))); };
  const open = (g: ProxyGrantRow) => {
    opsApi.openProxy(g.id).then((r) => { window.open(r.url, '_blank', 'noopener'); load(); }).catch((e) => setError(errText(e, '開けませんでした')));
  };
  if (!me.can['tenant.suspend']) return null;
  return (
    <div className="card">
      <h3>代理アクセス</h3>
      {error && <p className="error">{error}</p>}
      {!form && tenant.status !== 'locked' && tenant.status !== 'cancelled' && <button className="btn ghost small" onClick={() => { setForm(true); setReason(''); }}>閲覧を申請する</button>}
      {form && (
        <>
          <div className="field"><label>見る範囲</label>
            <select value={scope} onChange={(e) => setScope(e.target.value as 'admin' | 'runs')}>
              <option value="admin">管理者ページ</option>
              <option value="runs">管理者ページと、許した管理者が依頼した業務の結果</option>
            </select>
          </div>
          <div className="field"><label>理由（会社の管理者に届きます）</label><textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} /></div>
          <button className="btn small" disabled={!reason.trim()} onClick={() => { act(opsApi.requestProxy(tenant.id, scope, reason)); setForm(false); }}>申請する</button>{' '}
          <button className="btn ghost small" onClick={() => setForm(false)}>キャンセル</button>
        </>
      )}
      {rows && rows.length > 0 && (
        <div className="table-scroll"><table className="table">
          <thead><tr><th>申請した日時</th><th>運営者</th><th>範囲</th><th>状態</th><th className="num">閲覧</th><th /></tr></thead>
          <tbody>{rows.map((g) => (
            <tr key={g.id}>
              <td className="col-fit">{when(g.requestedAt)}</td><td className="col-fit">{g.operatorLabel}</td><td className="col-fit">{g.scope === 'runs' ? '業務の結果まで' : '管理者ページ'}</td>
              <td className="col-text">{PROXY_STATE[g.state]}{g.state === 'approved' && g.expiresAt ? `（${when(g.expiresAt)} まで）` : ''}</td>
              <td className="num">{g.views}</td>
              <td>
                {g.state === 'approved' && g.operatorId === me.operator.id && <><button className="btn small" onClick={() => open(g)}>会社の画面を開く</button>{' '}</>}
                {g.state === 'requested' && <button className="btn ghost small" onClick={() => act(opsApi.endProxy(g.id))}>取り下げる</button>}
                {g.state === 'approved' && <button className="btn ghost small" onClick={() => act(opsApi.endProxy(g.id))}>終える</button>}
              </td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </div>
  );
}

/** パスキーの操作の失敗を、分かる言葉にする（取りやめたときは何も言わない）。 */
function passkeyError(e: unknown, fallback: string): string | null {
  const name = (e as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') return null;
  return e instanceof Error ? e.message : fallback;
}

/**
 * パスキーで確かめる画面（第23.8.15節）。登録済みなら確かめ、まだなら登録の合言葉で登録する。
 *
 * @remarks 確かめるまでは、運営の画面のほかの操作はできない（API が断る）
 */
function PasskeyGate({ me, onDone, onLogout }: { me: OpsMe; onDone: () => void; onLogout: () => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enroll = me.passkeyCount === 0;
  const verify = async () => {
    setBusy(true); setError(null);
    try {
      const { options } = await opsApi.passkeyOptions();
      await opsApi.passkeyVerify(await startAuthentication({ optionsJSON: options as never }));
      onDone();
    } catch (e) { setError(passkeyError(e, 'パスキーで確かめられませんでした')); } finally { setBusy(false); }
  };
  const register = async () => {
    setBusy(true); setError(null);
    try {
      const { options } = await opsApi.passkeyRegisterOptions(code);
      await opsApi.passkeyRegister(await startRegistration({ optionsJSON: options as never }), name, code);
      onDone();
    } catch (e) { setError(passkeyError(e, 'パスキーを登録できませんでした')); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <div className="card login-card">
        <h1>M2Office</h1>
        <p className="lead">マスター管理</p>
        <p>{me.operator.displayName}（{me.operator.email}）</p>
        {enroll ? (
          <>
            <div className="field"><label>登録の合言葉（運営管理者から受け取ったもの）</label>
              <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX" autoComplete="off" /></div>
            <div className="field"><label>このパスキーの呼び名</label>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例: 会社の MacBook" /></div>
            <button className="btn" disabled={busy || !code.trim()} onClick={() => void register()}>{busy ? '…' : 'パスキーを登録する'}</button>
          </>
        ) : (
          <button className="btn" disabled={busy} onClick={() => void verify()}>{busy ? '…' : 'パスキーで確かめる'}</button>
        )}
        {error && <p className="error">{error}</p>}
        <p><button className="link-btn" onClick={onLogout}>別のアカウントでログインする</button></p>
      </div>
    </div>
  );
}

/** 自分のパスキー（予備を足す・削除する。最後の 1 つは削除できない）。 */
function MyPasskeys() {
  const [rows, setRows] = useState<{ id: string; name: string; createdAt: string; lastUsedAt: string | null }[] | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => { opsApi.myPasskeys().then((r) => setRows(r.passkeys)).catch((e) => setError(errText(e, '読み込めませんでした'))); }, []);
  useEffect(() => { load(); }, [load]);
  const add = async () => {
    setError(null);
    try {
      const { options } = await opsApi.passkeyRegisterOptions();
      await opsApi.passkeyRegister(await startRegistration({ optionsJSON: options as never }), name);
      setName(''); load();
    } catch (e) { setError(passkeyError(e, 'パスキーを登録できませんでした')); }
  };
  return (
    <div className="card">
      <h3>自分のパスキー</h3>
      {error && <p className="error">{error}</p>}
      {rows && (
        <table className="table">
          <thead><tr><th>呼び名</th><th>登録した日時</th><th>最後に使った</th><th /></tr></thead>
          <tbody>{rows.map((k) => (
            <tr key={k.id}><td className="col-rest">{k.name}</td><td className="col-fit">{when(k.createdAt)}</td><td className="col-fit">{when(k.lastUsedAt)}</td>
              <td>{rows.length > 1 && <button className="btn danger small" onClick={() => { if (confirm(`パスキー「${k.name}」を削除しますか？`)) void opsApi.deleteMyPasskey(k.id).then(load).catch((e) => setError(errText(e, '削除できませんでした'))); }}>削除</button>}</td></tr>
          ))}</tbody>
        </table>
      )}
      <div className="field" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <input placeholder="予備の呼び名（例: セキュリティキー）" value={name} onChange={(e) => setName(e.target.value)} style={{ maxWidth: 280 }} />
        <button className="btn ghost small" onClick={() => void add()}>予備のパスキーを追加</button>
      </div>
    </div>
  );
}
