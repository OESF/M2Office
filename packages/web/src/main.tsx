/**
 * @file 画面の入口。ログインの状態を確かめ、ワークスペース・管理者ページ・ログイン画面を出し分ける。
 *
 * @see 仕様書 第6章 ユーザー体験
 */

import { lazy, StrictMode, Suspense, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { TableColumns } from './TableColumns.js';
import { App } from './App.js';
import { Admin } from './Admin.js';
import { ClosedCompany } from './Closing.js';
import { Board } from './Dashboard.js';
import { Login, takeReturnPath } from './Login.js';
import { DemoTerms } from './demo-terms.js';
import { SetupWizard, setupLater } from './SetupWizard.js';
import { MobileInventory } from './MobileInventory.js';
import { MobileMembers } from './MobileMembers.js';
import { MobileExtension } from './MobileExtension.js';
import { MobileMemo } from './MobileMemo.js';
import { MobilePunch } from './MobilePunch.js';
import { HrTerminal } from './HrTerminal.js';
import { ReceptionInvite } from './Reception.js';
import { ReceptionKiosk } from './ReceptionKiosk.js';
import { ExpenseEntry } from './ExpenseEntry.js';
import { SignagePair } from './SignagePair.js';
import { MobileSignage } from './MobileSignage.js';
import { api, ApiError, setUnauthorizedHandler, type Me } from './api.js';
import './styles.css';
import { applyTheme } from './theme.js';
import { applyTextSize, resetTextSizeForLogin } from './text-size.js';
import { DebugOverlay } from './DebugPanel.js';
import { setDebugMode } from './debug.js';
import { installPressTracker } from './pressed.js';
import { installHomeScreen } from './home-screen.js';

// 読み込みの途中で明るさが変わらないよう、描画の前に反映する（仕様書 第6.1.2節）
// 申し込みのページは、紹介のサイトから移ってきたとき急に暗くならないよう、いつも明るい表示にする（第23.3.1節）
applyTheme(location.hostname.startsWith('signup.') ? 'light' : undefined);

/** サイネージの再生のページ（仕様書 第31.9.1節）。ログインを使わないため、ワークスペースとは別に、必要なときだけ読み込む。 */
const SignagePlayer = lazy(() => import('./SignagePlayer.js').then((m) => ({ default: m.SignagePlayer })));
/** マスター管理画面（仕様書 第23.8.15節）。名前が ops. のときだけ、必要なときに読み込む（顧客の画面には入れない）。 */
const OpsRoot = lazy(() => import('./Ops.js').then((m) => ({ default: m.OpsRoot })));
/** 申し込みのページ（仕様書 第23.3.1節）。名前が signup. のときだけ読み込む。 */
const SignupRoot = lazy(() => import('./Signup.js').then((m) => ({ default: m.SignupRoot })));
/** ローカルの形の機械の管理者（仕様書 第8.6.3節）。Google のログインを通さない別の入口なので、必要なときだけ読み込む。 */
const MachineAdminRoot = lazy(() => import('./MachineAdmin.js').then((m) => ({ default: m.MachineAdminRoot })));

/**
 * 画面の入口。ログインの状態を確かめ、ワークスペースか管理者ページを出す。
 *
 * @remarks
 * 管理者ページはテナントのサブドメイン配下の `/admin` に置く（仕様書 第6.6節）。
 * 掛け通しの画面（眺めるだけのダッシュボード）は `/board`（第6.7.2.1節）。スマホ用の在庫のページは `/m/inventory`（第29.11.1節）。
 * 画面の出し分けは利便のためであり、権限の判定は API 側で行う。
 */
function Root() {
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<'loading' | 'login' | 'ready' | 'closed' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  // セットアップウィザードを「中断」で閉じたか（このタブでは、もう出さない）
  const [wizardClosed, setWizardClosed] = useState(false);

  const load = useCallback(async () => {
    try {
      // 運営の画面から代理アクセスで開いたとき（仕様書 第23.6.1節）。引換券を閲覧だけのログイン状態に換え、管理者ページを開く
      const proxyTicket = new URLSearchParams(location.search).get('proxy');
      if (proxyTicket) {
        history.replaceState(null, '', '/admin');
        await api.proxyExchange(proxyTicket).catch(() => undefined);
      }
      const got = await api.me();
      // デバッグモード（仕様書 第20.4.1節「デバッグモード」）。画面から呼んだ API を記録し始める
      setDebugMode(!!got.debug);
      // 本人の文字の大きさ（仕様書 第6.1節）。代理アクセスと掛け通しの画面は標準のまま
      if (got.display && !got.proxy && !location.pathname.startsWith('/board')) applyTextSize(got.display.textSize);
      else resetTextSizeForLogin();
      setMe(got);
      // ログインの前に開こうとしていたページ（スマホ用の在庫のページなど）へ戻す（仕様書 第29.11.1節）
      const back = takeReturnPath();
      if (back && location.pathname === '/') history.replaceState(null, '', back);
      // 体験版の申し込みの画面は、ログインした後は使わない（第23.3.2節「自分で申し込む」）
      if (got.demo && location.pathname === '/start') history.replaceState(null, '', '/');
      setState('ready');
    } catch (err) {
      if (err instanceof ApiError && err.needsLogin) {
        resetTextSizeForLogin();
        setState('login');
      } else if (err instanceof ApiError && err.body['cancelled']) {
        // 解約した会社（仕様書 第23.3.3節）。使えるのは書き出しと、解約の取りやめだけ
        resetTextSizeForLogin();
        setState('closed');
      } else {
        setError(err instanceof Error ? err.message : '読み込みに失敗しました');
        setState('error');
      }
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => { resetTextSizeForLogin(); setMe(null); setState('login'); });
    void load();
  }, [load]);

  if (state === 'loading') return <p className="muted center">読み込み中…</p>;
  if (state === 'error') return <p className="error center">{error}</p>;
  if (state === 'closed') return <ClosedCompany onReopened={() => { location.href = '/'; }} onLogout={() => { void api.logout().catch(() => undefined).then(() => setState('login')); }} />;
  if (state === 'login' || !me) return <Login onLoggedIn={() => void load()} />;

  const logout = async () => {
    await api.logout().catch(() => undefined);
    resetTextSizeForLogin();
    setMe(null);
    setState('login');
  };
  // 体験版は、最初に利用規約に同意してから始める（仕様書 第23.3.2節「最初のログイン」）
  if (me.demo && !me.demo.termsAcceptedAt) return <DemoTerms demo={me.demo} onAccepted={() => void load()} onLogout={() => void logout()} />;
  // デバッグモードでは、どの画面にも上に「Debug mode」を出し、押すと記録を開く（仕様書 第20.4.1節「デバッグモード」）
  const withDebug = (page: JSX.Element) => (me.debug ? <>{page}<DebugOverlay /></> : page);
  // スマホ用の在庫のページ（仕様書 第29.11.1節）。ワークスペースの枠（左のメニュー・秘書の欄）を出さない
  if (location.pathname.startsWith('/m/inventory')) return withDebug(<MobileInventory me={me} />);
  // 店員の会員のページ（会員証の QR を読んでポイントを付ける・特典を使う。仕様書 第40.9節）
  if (location.pathname.startsWith('/m/members')) return withDebug(<MobileMembers me={me} />);
  // 宣言で作る拡張機能のスマホのページ（バーコードを読んでボタンで直す・足す。仕様書 第50.5.1節）
  if (location.pathname.startsWith('/m/x/')) return withDebug(<MobileExtension me={me} />);
  // 秘書のメモ（声で残す・打って残す・済み・あとで。仕様書 第10.17.7節）
  if (location.pathname.startsWith('/m/memo')) return withDebug(<MobileMemo />);
  // 共有の端末の QR を本人のスマホで読んだあとの打刻（仕様書 第30.6.3節）
  if (location.pathname.startsWith('/m/punch')) return withDebug(<MobilePunch />);
  // サイネージの画面の登録（端末の QR を管理者がスマホで読む。仕様書 第31.5.1節）
  if (location.pathname.startsWith('/m/signage/pair')) return withDebug(<SignagePair me={me} />);
  // サイネージのスタッフのページ（割り込みを出す・消す。仕様書 第31.9.3節）
  if (location.pathname.startsWith('/m/signage')) return withDebug(<MobileSignage me={me} />);
  if (location.pathname.startsWith('/board')) {
    // 権限の判定は API が行う。ここは案内だけ（仕様書 第6.7.2.1節）
    if (!me.user.roles.includes('admin')) {
      return <p className="error center">この画面は管理者だけが開けます。</p>;
    }
    return withDebug(<Board tenantName={me.tenant.name} />);
  }
  // 代理アクセスは管理者ページだけを見る（仕様書 第23.6.1節）
  if (me.proxy) return <Admin me={me} onLogout={logout} />;
  /*
    管理者のセットアップウィザード（仕様書 第6.10.3節、ADR-0130）。会社として終えるまで、ワークスペースと管理者ページの代わりに出す。
    `/setup` はチェックリストからいつでも開く入口。ヘルプは新しいタブで開くので、ヘルプの URL では出さない
  */
  const onHelp = /^\/(admin\/)?help(\/|$)/.test(location.pathname);
  if (me.user.roles.includes('admin') && !onHelp
    && (location.pathname === '/setup' || (me.setupWizard && !wizardClosed && !setupLater()))) {
    return withDebug(<SetupWizard me={me} onLater={() => setWizardClosed(true)} onLogout={() => void logout()} />);
  }
  return withDebug(location.pathname.startsWith('/admin')
    ? <Admin me={me} onLogout={logout} />
    : <App me={me} onLogout={logout} />);
}

const root = document.getElementById('root');
if (!root) throw new Error('#root が見つかりません');
// 押したボタンが答えを待つ間、回る印を出す（仕様書 第6.8節 原則 u13）
installPressTracker();
// スマホのページをホーム画面に置いたとき、そのページが開くようにする（ログインの後に URL を書き換えたときも。第6.1.1.3節）
installHomeScreen();
// 再生のページはログインの確かめ（/v1/me）を通さない。端末で何か月も開いたままにするため、開発の二重の実行もしない
createRoot(root).render(location.hostname.startsWith('ops.')
  ? <StrictMode><Suspense fallback={null}><OpsRoot /></Suspense><TableColumns /></StrictMode>
  : location.hostname.startsWith('signup.')
  ? <StrictMode><Suspense fallback={null}><SignupRoot /></Suspense></StrictMode>
  : location.pathname.startsWith('/signage/play')
  ? <Suspense fallback={null}><SignagePlayer /></Suspense>
  // 共有の端末の打刻の画面（仕様書 第30.6.3節）。端末で開いたままにするため、ログインを通さない
  : location.pathname.startsWith('/hr/terminal') ? <HrTerminal />
  // 受付の端末の画面（仕様書 第56.4節）。入口の端末で開いたままにするため、ログインを通さない
  : location.pathname === '/reception/kiosk' ? <ReceptionKiosk />
  // 来訪者が受付の QR のアドレスをスマホで開いたページ（仕様書 第56.6節）。ログインを通さない
  : /^\/r\/[A-Za-z0-9_-]{32}$/.test(location.pathname) ? <StrictMode><ReceptionInvite token={location.pathname.slice(3)} /></StrictMode>
  // アカウントの無い人が、自分のスマホで経費を入れるページ（仕様書 第57.3.1節）。ログインを通さない
  : location.pathname === '/expense-entry' ? <StrictMode><ExpenseEntry /></StrictMode>
  // 機械の管理者の画面（仕様書 第8.6.3節）。会社の利用者のログイン（/v1/me）を通さない
  : location.pathname === '/machine' || location.pathname.startsWith('/machine/') ? <StrictMode><Suspense fallback={null}><MachineAdminRoot /></Suspense><TableColumns /></StrictMode>
  : (
    <StrictMode>
      <Root />
      {/* 表の列を選ぶ（M2Office の中の表すべて） */}
      <TableColumns />
    </StrictMode>
  ));
