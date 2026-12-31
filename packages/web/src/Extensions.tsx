/**
 * @file 管理者ページ「拡張機能」。ブラウザの拡張機能と同じ感覚で、取り込み・導入・スイッチ・削除を行う。
 *
 * 導入済みの拡張機能はカードで並べ、スイッチで有効と無効を切り替える。
 * 「追加」では、公式・ひな形・コミュニティ・GitHub・ファイルのどこからでも、同じ「内容を確認して導入する」で導入する（ひな形は「コピーして導入する」）。
 * 導入の前に、業務エージェント・コネクタ・ツールごとに、何をするかと危険度を示して同意を得る。画面の言葉は「導入」「導入済み」「未導入」にそろえる。
 * 自社専用のものはファイル（`.m2ext`）に書き出せ、コミュニティに公開できる（クラウド版だけ。管理者の承認で送る）。
 *
 * @see 仕様書 第50.19.10節 M4（書き出し・ひな形・一般のスキルの当て直し）
 * @see 仕様書 第12.10.5節 画面（管理者ページ「拡張機能」）
 */

import { copyText } from './clipboard.js';
import { currentText, editPayload } from './crew-editor.js';
import { Fragment, useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { adminPath } from './route.js';
import { JinglePlayer } from './signage-audio.js';
import { api, ApiError, describeError, importLossOf, type ImportedExtension, type ImportLoss, type AccessOptions, type CommunityExtensionView, type CrewFilesView, type ExtCompanySettings, type ExtensionTemplateView, type ExtensionView, type HrProposalField, type ScopeValue, type TemplateShareDraftView, type WebReviewSetupView } from './api.js';
import {
  INVENTORY_FEATURES, SIGNAGE_DEFAULT_COLOR, SIGNAGE_JINGLES, type HrSettings, type InventoryBookingSource, type InventoryFeature, type InventorySettings,
  type SignageSettings, type SignageSound, COLUMN_INDUSTRIES, COLUMN_RULE_SET_LABELS, COLUMN_PLAN_FREQUENCY_LABELS, type ColumnPlanFrequency, type ColumnBgmTrack, type WebColumnSettings, COMPETITORS_AUTO_RANGE, MEDIA_LIMITS, COMPETITORS_NOTIFY_MAX, CRM_IMPORT_KIND_LABELS, CRM_MANAGERS_MAX, type CrmImport, type CrmImportState, COMPETITOR_WATCH_LABELS, competitorAutoMax, competitorWatch, competitorsMax, type CompetitorSettings, type AnnouncementSettings, type ContractSettings, type SalesDocsSettings, type MemberSettings, type WebReviewSettings, crewFileKind, crewFileStarter, guessCrewIcon, isCrewIcon, type CrewStarterContext } from '@m2office/shared';
import { HelpTip, Markdown } from './help.js';
import { Icon } from './nav.js';
import { SITE_CHAT_STATUS_LABEL } from './SiteChat.js';
import { ScopeEditor, ScopeField, useAccessOptions } from './Scope.js';
import { SaveButton } from './save.js';

/** 画面の下に出す知らせ。 */
type Notice = { kind: 'ok' | 'error'; text: string; problems?: string[] } | null;

/** 外から乗り込むクルーか（運営が組み込んだ拡張機能でないか。仕様書 第12.1.2節）。 */
function isCrew(x: { origin: ExtensionView['origin'] }): boolean {
  return x.origin !== 'builtin';
}

/** 画面の文に出す呼び名。クルーか拡張機能か（第12.1.2節）。 */
function nounOf(x: { origin: ExtensionView['origin'] }): string {
  return isCrew(x) ? 'クルー' : '拡張機能';
}

/**
 * クルーの画面と、拡張機能の画面（仕様書 第6.6.5節・第12.1.2節）。
 *
 * 作りの中では同じ「拡張機能」の一覧を読み、出どころで分けて出す。クルー（公式・自社・コミュニティ）は
 * 迎える・作る・入り切りを、拡張機能（運営が組み込んだもの）は入り切りと機能ごとの設定だけを行う。
 *
 * @param kind `crew` はクルーの画面、`builtin` は拡張機能の画面
 * @param focus 詳細を開いて見せるものの ID（「接続 › コネクタ」から移ったとき。仕様書 第6.6.3.0節）
 * @param onOtherKind 開くよう頼まれたもの（`?focus=…`）がもう一方の画面のものだったときに呼ぶ
 *
 * @remarks
 * クルーの画面は「導入済み」と「追加」の 2 つの小分けに分ける。同意と編集の画面は、押したもののすぐ下に開く（ページを飛ばさない）
 */
export function ExtensionSettings({ kind = 'crew', focus = null, onOtherKind, page = 'installed', onPage }: {
  kind?: 'crew' | 'builtin'; focus?: string | null; onOtherKind?: () => void;
  /** クルーの画面の小分け（`installed` 導入済み・`add` 追加。第6.6.5節） */
  page?: string;
  /** 小分けを移る（追加し終えたら「導入済み」へ） */
  onPage?: (page: 'installed' | 'add') => void;
} = {}) {
  const crewPage = kind === 'crew';
  const [items, setItems] = useState<ExtensionView[] | null>(null);
  const [consenting, setConsenting] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [templates, setTemplates] = useState<ExtensionTemplateView[] | null>(null);
  // コミュニティの配布元（第54.7.2節）。秘書の案内から開いたとき（?community=…）は、配布元から追加を開いてその行へ送る
  const [community, setCommunity] = useState<{ enabled: boolean; items: CommunityExtensionView[]; error?: string } | null>(null);
  const [communityFocus] = useState<string | null>(() => new URLSearchParams(location.search).get('community'));
  // 「追加」の小分けを開いているか（第6.6.5節）。クルーの画面だけが小分けを持つ
  const adding = crewPage && page === 'add';
  // 入れたばかりのクルー。「導入済み」でカードを開いて見せる
  const [opened, setOpened] = useState<string | null>(null);
  const [canShare, setCanShare] = useState(false);
  const [url, setUrl] = useState('');
  // コミュニティに公開する形の下書き（管理者が見て承認する。第54.7.3節）
  const [sharing, setSharing] = useState<string | null>(() => new URLSearchParams(location.search).get('share'));
  // ファイルから取り込んだ自社のクルーを出す前の、「自分たちで書いたもの」かの確かめ（第54.7.3節）
  const [replacing, setReplacing] = useState<{ name: string; loss: ImportLoss; go: () => void } | null>(null);
  const [askOwn, setAskOwn] = useState<ExtensionView | null>(null);
  // 画面で直しているクルー（第54.8.2節「編集」）
  const [editing, setEditing] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const access = useAccessOptions();

  const load = () => api.admin.extensions().then((r) => { setItems(r.items); setCanShare(r.canShareTemplates === true); return r.items; })
    .catch((e) => { setNotice({ kind: 'error', text: describeError(e, '読み込めませんでした') }); return null; });
  useEffect(() => {
    if (adding && !templates) void api.admin.extensionTemplates().then((r) => setTemplates(r.templates)).catch(() => setTemplates([]));
    if (adding && !community) void api.admin.communityExtensions().then(setCommunity).catch(() => setCommunity({ enabled: true, items: [], error: '読み込めませんでした' }));
  }, [adding]);
  useEffect(() => {
    if (communityFocus && community) document.getElementById(`community-${communityFocus}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [community]);
  useEffect(() => {
    // 知らせから開いたとき（?focus=…）、未導入のものなら同意の画面を開く（仕様書 第50.19.5節）
    const wanted = focus ?? new URLSearchParams(location.search).get('focus');
    void load().then((list) => {
      const hit = list?.find((x) => x.id === wanted);
      if (hit && isCrew(hit) !== crewPage) { onOtherKind?.(); return; }
      if (hit && (!hit.installed || hit.needsReconsent)) setConsenting(hit.id);
    });
  }, []);

  /** 操作を 1 つ行い、結果を知らせて読み直す。 */
  const act = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
      setNotice({ kind: 'ok', text: done });
      // コミュニティの並びの「入れています」も、入れる・消すたびに読み直す
      setCommunity(null);
      await Promise.all([load(), access.reload()]);
    } catch (e) {
      setNotice({
        kind: 'error', text: describeError(e, 'うまくいきませんでした'),
        problems: e instanceof ApiError ? e.problems : [],
      });
    } finally {
      setBusy(false);
    }
  };

  /**
   * 取り込んで、通れば同意の画面を開く（ファイル・GitHub・コミュニティで同じ）。
   *
   * @param read 取り込む。会社で直した内容などが消えるときは断られるので、消えるものを見せ、「置き換える」を選んだら `replace` を付けて送り直す（第12.10.2.1節）
   */
  const importWith = async (name: string, read: (replace: boolean) => Promise<ImportedExtension>, done: string, replace = false) => {
    setReplacing(null);
    // スキルの形式で除いたファイル（プログラムなど）や、移した値があれば、取り込めたことと一緒に知らせる（仕様書 第12.12.4節・第50.9節）
    let notes: string[] = [];
    const lost: { loss: ImportLoss | null } = { loss: null };
    await act(async () => {
      try {
        const res = await read(replace);
        notes = res.notices ?? [];
        if (res.item) {
          if (res.item.installed && !res.item.needsReconsent) setOpened(res.item.id);
          else setConsenting(res.item.id);
          onPage?.('installed');
        }
      } catch (e) {
        lost.loss = importLossOf(e);
        if (!lost.loss) throw e;
      }
    }, done);
    if (lost.loss) {
      setNotice(null);
      setReplacing({ name, loss: lost.loss, go: () => void importWith(name, read, done, true) });
    } else if (notes.length > 0) setNotice((n) => (n?.kind === 'ok' ? { kind: 'ok', text: done, problems: notes } : n));
  };

  const importFile = (file: File) =>
    importWith(file.name, (replace) => api.admin.importExtension(file, replace), `「${file.name}」の内容を確認して導入してください`);

  /** GitHub の公開のスキルのフォルダから取り込む（第50.19.10節 M4-2）。当て直しは後ろで行い、終わったら知らせが届く。 */
  const importUrl = async () => {
    const target = url.trim();
    if (!target) return;
    await importWith(target.split('/').filter(Boolean).pop() ?? target, async (replace) => {
      const res = await api.admin.importExtensionUrl(target, replace);
      setUrl('');
      return res;
    }, '内容を確認して導入してください');
  };

  /** コミュニティの拡張機能を取り込み（新しい版への更新も同じ）、同意の画面を開く（第54.7.2節）。 */
  const importCommunity = (x: CommunityExtensionView) =>
    importWith(x.name, (replace) => api.admin.importCommunityExtension(x.id, replace),
      x.installed ? `「${x.name}」を ${x.version} にしました。使う道具が増えていれば、確かめてから使えます` : `「${x.name}」の内容を確認して導入してください`);

  /**
   * コミュニティに公開する形を作る（まだ送らない）。できたら中身を見せる。
   * ファイルから取り込んだ自社のクルーは、先に「自分たちで書いたもの」かを確かめる（第54.7.3節）
   */
  const prepareShare = (x: ExtensionView, ownWork = false) => {
    if (!x.built && !ownWork) { setAskOwn(x); return; }
    setAskOwn(null);
    void act(async () => {
      const r = await api.admin.prepareTemplateShare(x.id, ownWork);
      setSharing(r.draftId);
    }, `「${x.name}」から、コミュニティに公開する形を作りました。中身を確かめてください`);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) void importFile(file);
  };

  if (!items) return notice ? <p className="error">{notice.text}</p> : <p className="muted">読み込んでいます…</p>;
  // この画面で扱うもの（クルーか、運営が組み込んだ拡張機能か。第12.1.2節）
  const mine = items.filter((x) => isCrew(x) === crewPage);
  const installed = mine.filter((x) => x.installed);
  // 自社のもので入っていないもの（社外へ送る道具を使うので、AI が作ったまま管理者を待つもの。第50.19.5節）は、配布元の一覧と分けて上に出す
  const waiting = mine.filter((x) => !x.installed && x.origin === 'private');
  const available = mine.filter((x) => !x.installed && x.origin !== 'private');
  const consentItem = items.find((x) => x.id === consenting) ?? null;

  if (!crewPage) return (
    <div className="ext-page">
      <div className="ext-head">
        <h1>
          拡張機能{' '}
          <HelpTip article="admin-extensions">
            運営が M2Office に組み込んだ、どの業種にも使える機能です。会社ごとにスイッチで入り切りし、機能ごとの設定をここで行います。
            業務を受け持つクルーは、左の「クルー」で迎えます。
          </HelpTip>
        </h1>
      </div>
      {notice && <div className={notice.kind === 'ok' ? 'ok-msg' : 'error'}>{notice.text}</div>}
      {consentItem && (
        <Consent
          item={consentItem} busy={busy} options={access.options}
          onCancel={() => setConsenting(null)}
          onAgree={(scope) => void act(async () => {
            await api.admin.installExtension(consentItem.id, scope);
            setConsenting(null);
          }, `「${consentItem.name}」を導入しました`)}
        />
      )}
      {available.length > 0 && !consentItem && (
        <section className="ext-add">
          <h2>未導入</h2>
          <div className="ext-grid">
            {available.map((x) => (
              <div className="card ext-card" key={x.id}>
                <Title item={x} />
                <p className="small">{x.description}</p>
                <button className="btn small" onClick={() => setConsenting(x.id)}>内容を確認して導入する</button>
              </div>
            ))}
          </div>
        </section>
      )}
      <h2>導入済み</h2>
      {installed.length === 0 && <p className="muted">まだありません</p>}
      {installed.map((x) => (
        <InstalledCard
          key={x.id} item={x} busy={busy} focused={x.id === focus}
          options={access.options} onChanged={() => void Promise.all([load(), access.reload()])}
          onToggle={(on) => void act(
            () => api.admin.setExtensionEnabled(x.id, on),
            on ? `「${x.name}」を有効にしました` : `「${x.name}」を無効にしました。業務はメニューから消えます`,
          )}
          onReconsent={() => setConsenting(x.id)}
          onDelete={() => {
            if (confirm(`「${x.name}」を削除しますか。業務は使えなくなります（実行の記録は残ります）。`)) {
              void act(() => api.admin.uninstallExtension(x.id), `「${x.name}」を削除しました`);
            }
          }}
        />
      ))}
    </div>
  );

  // 同意の画面は、押したもののすぐ下に開く（ページを飛ばさない）。この小分けに無いものだけ上に出す（知らせから開いたときなど）
  const consentPanel = consentItem && (
    <InlinePanel key={`consent-${consentItem.id}`}>
      <Consent
        item={consentItem} busy={busy} options={access.options}
        onCancel={() => setConsenting(null)}
        onAgree={(scope) => void act(async () => {
          await api.admin.installExtension(consentItem.id, scope);
          setConsenting(null);
          setOpened(consentItem.id);
          if (adding) onPage?.('installed');
        }, `「${consentItem.name}」を導入しました。左のメニューに業務が加わります`)}
      />
    </InlinePanel>
  );
  const consentHere = !!consentItem && (adding
    ? available.some((x) => x.id === consentItem.id)
    : waiting.some((x) => x.id === consentItem.id) || installed.some((x) => x.id === consentItem.id));
  const noticeBox = notice && (
    <div className={notice.kind === 'ok' ? 'ok-msg' : 'error'}>
      {notice.text}
      {notice.problems && notice.problems.length > 0 && (
        <ul className="small">{notice.problems.map((p) => <li key={p}>{p}</li>)}</ul>
      )}
    </div>
  );

  return (
    <div
      className={dragging ? 'ext-page dragging' : 'ext-page'}
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <div className="ext-head">
        <h1>
          {adding ? 'クルーを追加' : 'クルー'}{' '}
          <HelpTip article="admin-crews">
            業務を受け持つクルーを導入します。秘書に頼んで作る・ひな形をコピーする・コミュニティやファイルや GitHub から導入する、のどれでも導入できます。
            クルーの力の定義はロール（ROLE.md）です。運営が組み込んだ機能は、左の「拡張機能」で入り切りします。
          </HelpTip>
        </h1>
        <div className="row">
          {adding
            ? <button className="btn" onClick={() => fileInput.current?.click()}>ファイルから導入する</button>
            : <button className="btn ghost" onClick={() => onPage?.('add')}>追加</button>}
          <input
            ref={fileInput} type="file" accept=".m2ext,.zip,.skill,.md" hidden
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importFile(f); }}
          />
        </div>
      </div>

      {noticeBox}
      {replacing && <ReplacePanel name={replacing.name} loss={replacing.loss} busy={busy} onReplace={replacing.go} onCancel={() => setReplacing(null)} />}
      {consentItem && !consentHere && consentPanel}

      {/* 追加（第6.6.5節）: 作ってもらう・公式・ひな形・コミュニティ・GitHub・ファイル */}
      {adding && (
        <>
          <p className="muted small">ROLE.md・SKILL.md・.zip・.m2ext はドラッグでも追加できます</p>
          <BuildBox />
          <section className="ext-add">
            <h2>公式</h2>
            {available.length === 0 && <p className="muted small">いま導入できる公式のクルーはありません</p>}
            <div className="ext-grid">
              {available.map((x) => (
                <Fragment key={x.id}>
                  <div className="card ext-card">
                    <Title item={x} />
                    <p className="small">{x.description}</p>
                    <button className="btn small" disabled={consenting === x.id} onClick={() => setConsenting(x.id)}>内容を確認して導入する</button>
                  </div>
                  {consenting === x.id && <div className="ext-grid-full">{consentPanel}</div>}
                </Fragment>
              ))}
            </div>
            {/* 公式のひな形（第50.19.10節）。直さずに写して入れる。直したいことは写したあと秘書に頼む */}
            {templates && templates.length > 0 && (
              <>
                <h2>ひな形</h2>
                <div className="ext-grid">
                  {templates.map((t) => (
                    <div className="card ext-card" key={t.id}>
                      <div className="ext-title">
                        <CrewIcon name={t.name} description={t.description} iconName={t.iconName} />
                        <div>
                          <div><strong>{t.name}</strong> <span className="muted small">{t.version}</span> <span className="badge">ひな形</span></div>
                          {t.tables.length > 0 && <div className="muted small">表: {t.tables.join('・')}</div>}
                        </div>
                      </div>
                      <p className="small">{t.description}</p>
                      <button className="btn small" disabled={busy} onClick={() => {
                        // 社外へ送る道具を使うひな形は、コピーしたあと内容を確認して導入する（第50.19.10節）
                        let text = '';
                        void act(async () => {
                          const r = await api.admin.copyExtensionTemplate(t.id);
                          if (r.pending.length > 0) setConsenting(r.extensionId);
                          else setOpened(r.extensionId);
                          text = r.pending.length > 0 ? `ひな形の「${t.name}」をコピーしました。内容を確認して導入してください`
                            : `ひな形の「${t.name}」を導入しました。左の「業務」の並びから開けます`;
                          onPage?.('installed');
                        }, '').then(() => { if (text) setNotice({ kind: 'ok', text }); });
                      }}>コピーして導入する</button>
                    </div>
                  ))}
                </div>
              </>
            )}
            {/* コミュニティの配布元（第54.7.2節）。誰でも出せて、運営が読んでから載せる（動きは保証しない。第54.7.3節）。使わない M2Office では出さない */}
            {community?.enabled && (
              <>
                <h2>コミュニティ</h2>
                {community.error && <p className="error small">{community.error}</p>}
                {!community.error && community.items.length === 0 && <p className="muted small">まだありません</p>}
                <div className="ext-grid">
                  {community.items.map((x) => (
                    <div className={`card ext-card${x.id === communityFocus ? ' focused' : ''}`} key={x.id} id={`community-${x.id}`}>
                      <div className="ext-title">
                        <CrewIcon name={x.name} description={x.description} iconName={x.iconName} />
                        <div>
                          <div><strong>{x.name}</strong> <span className="muted small">{x.version}</span> <span className="badge warn">コミュニティ</span></div>
                          <div className="muted small">作った人: {x.author || '（書かれていません）'}・ライセンス: {x.license}</div>
                        </div>
                      </div>
                      <p className="small">{x.description}</p>
                      {/* 導入済みかは、導入まで済んだかで決める（取り込んだだけのものは「未導入」に並ぶ） */}
                      {x.installed && !x.newer ? <span className="muted small">導入済み</span>
                        : x.pending && !x.newer && x.extensionId ? (
                          <button className="btn small" disabled={busy} onClick={() => { setConsenting(x.extensionId); onPage?.('installed'); }}>内容を確認して導入する</button>
                        ) : (
                          <button className="btn small" disabled={busy} onClick={() => void importCommunity(x)}>
                            {x.newer ? `${x.version} にする` : '内容を確認して導入する'}
                          </button>
                        )}
                    </div>
                  ))}
                </div>
              </>
            )}
            {/* GitHub の公開のスキルのフォルダ（第50.19.10節 M4-2）。そのままでは働かないところは AI が当て直す */}
            <h2>GitHub から</h2>
            <div className="row wrap">
              <input
                type="url" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="スキルのフォルダの URL"
                placeholder="https://github.com/…/tree/main/skills/…" style={{ flex: 1, minWidth: '16em' }}
                onKeyDown={(e) => { if (e.key === 'Enter') void importUrl(); }}
              />
              <button className="btn small" disabled={busy || !url.trim()} onClick={() => void importUrl()}>内容を確認して導入する</button>
            </div>
          </section>
        </>
      )}

      {/* 導入済み（第6.6.5節）: 未導入のもの・入れたクルー */}
      {!adding && (
        <>
          {askOwn && (
            <section className="card consent">
              <h2>コミュニティに公開: {askOwn.name}</h2>
              <p className="small">ファイルから取り込んだクルーです。出せるのは、自分たちで書いたもので、公開してよいものだけです。</p>
              <div className="row">
                <button className="btn" disabled={busy} onClick={() => prepareShare(askOwn, true)}>自分たちで書いたもの。出す形を作る</button>
                <button className="btn ghost" disabled={busy} onClick={() => setAskOwn(null)}>キャンセル</button>
              </div>
            </section>
          )}
          {sharing && (
            <ShareReview
              draftId={sharing} busy={busy}
              onClose={() => { setSharing(null); history.replaceState(null, '', location.pathname); }}
              onSubmit={(author) => void act(async () => {
                await api.admin.submitTemplateShare(sharing, author);
                setSharing(null);
                history.replaceState(null, '', location.pathname);
              }, '公開を申し込みました。運営が確かめて、載せるか断るかが決まったら知らせが届きます')}
              onCancel={() => void act(async () => {
                await api.admin.cancelTemplateShare(sharing);
                setSharing(null);
                history.replaceState(null, '', location.pathname);
              }, '公開の申し込みをキャンセルしました')}
            />
          )}

          {waiting.length > 0 && (
            <section className="ext-add">
              <h2>未導入</h2>
              <div className="ext-grid">
                {waiting.map((x) => (
                  <Fragment key={x.id}>
                    <div className="card ext-card">
                      <Title item={x} />
                      <p className="small">{x.description}</p>
                      <div className="row">
                        <button className="btn small" disabled={consenting === x.id} onClick={() => setConsenting(x.id)}>内容を確認して導入する</button>
                        {/* 要らなくなった取り込み・作りかけを消す（取り込んだファイルも消える） */}
                        <button className="link danger" disabled={busy} onClick={() => {
                          if (confirm(`「${x.name}」を削除しますか。取り込んだファイルも消えます。`)) {
                            if (consenting === x.id) setConsenting(null);
                            void act(() => api.admin.uninstallExtension(x.id), `「${x.name}」を削除しました`);
                          }
                        }}>削除</button>
                      </div>
                    </div>
                    {consenting === x.id && <div className="ext-grid-full">{consentPanel}</div>}
                  </Fragment>
                ))}
              </div>
            </section>
          )}

          <h2>導入済み</h2>
          {installed.length === 0 && (
            <p className="muted">まだありません。<button className="link" onClick={() => onPage?.('add')}>追加</button>から迎えます</p>
          )}
          {installed.map((x) => (
            <InstalledCard
              key={x.id} item={x} busy={busy} focused={x.id === focus || x.id === opened}
              options={access.options} onChanged={() => void Promise.all([load(), access.reload()])}
              onShare={canShare && shareable(x) ? () => prepareShare(x) : null}
              onEdit={x.editable ? () => { setEditing(editing === x.id ? null : x.id); setConsenting(null); } : null}
              onToggle={(on) => void act(
                () => api.admin.setExtensionEnabled(x.id, on),
                on ? `「${x.name}」を有効にしました` : `「${x.name}」を無効にしました。業務はメニューから消えます`,
              )}
              onReconsent={() => { setConsenting(x.id); setEditing(null); }}
              onDelete={() => {
                const extra = x.origin === 'private' ? '取り込んだファイルも消えます。' : '';
                if (confirm(`「${x.name}」を削除しますか。業務は使えなくなります（実行の記録は残ります）。${extra}`)) {
                  void act(() => api.admin.uninstallExtension(x.id), `「${x.name}」を削除しました`);
                }
              }}
              panel={
                consenting === x.id ? consentPanel
                  : editing === x.id ? (
                    <CrewEditor
                      id={x.id}
                      onClose={() => setEditing(null)}
                      onSaved={(text, notes) => {
                        setEditing(null);
                        setNotice({ kind: 'ok', text, problems: notes });
                        void Promise.all([load(), access.reload()]);
                      }}
                    />
                  ) : null
              }
            />
          ))}
        </>
      )}
    </div>
  );
}

/** 押したもののすぐ下に開く画面（同意・編集）。開いたら、その画面が見える位置まで送る（ページを飛ばさない）。 */
function InlinePanel({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, []);
  return <div ref={box} className="ext-inline">{children}</div>;
}

/**
 * クルーのアイコン（仕様書 第54.8.3節）。画像（`icon.png`）→ 線のアイコン（`m2office-icon`・会社のアイコン）→ 名前と説明から決まりで選んだ線のアイコンの順に出す。
 *
 * @remarks 見回りで会社のアイコンを持てない未導入のクルーや、見回りの前のクルーでも、頭の 1 文字にしない
 */
function CrewIcon({ name, description = '', image = null, iconName = null }: { name: string; description?: string; image?: string | null; iconName?: string | null }) {
  if (image) return <img src={image} alt="" className="ext-icon" />;
  return <div className="ext-icon crew-line"><Icon name={isCrewIcon(iconName) ? iconName : guessCrewIcon(name, description)} /></div>;
}

/** クルーの出どころ（公式・自社・コミュニティ）の印（第12.1.2節）。 */
function OriginBadge({ item: x }: { item: ExtensionView }) {
  // 運営が組み込んだ拡張機能は印を持たない（第12.1.2節）
  if (!isCrew(x)) return null;
  return <span className={x.origin === 'private' ? 'badge warn' : 'badge'}>{x.originText}</span>;
}

/** コミュニティの配布元から入れたものの、作った人・ライセンス・動きを保証しないこと（第54.7.2節・第54.7.3節）。 */
function CommunityNote({ item: x }: { item: ExtensionView }) {
  if (!x.community) return null;
  return (
    <p className="warn-msg small">
      コミュニティのクルーです。運営は載せる前に読みますが、動きは保証しません。作った人: {x.community.author || '（書かれていません）'}・ライセンス: {x.community.license}
    </p>
  );
}

/**
 * コミュニティに公開できるクルーか（第54.7.3節「出せるもの」）。自社で作ったものだけ。
 *
 * @remarks コミュニティから入れたもの・公式のクルーの写しは、ほかの人が書いたものなので出せない。
 * GitHub から取り込んだものは、出す形を作るときにサーバーが断る
 */
function shareable(x: ExtensionView): boolean {
  return x.origin === 'private' && !x.community && x.copiedFrom?.kind !== 'official' && !(x.copiedFrom && !x.built);
}

/**
 * アイコン・名前・版・区分・提供者・構成要素の数。
 *
 * @param badge 区分の印を名前の横に出すか。導入済みの一覧では、列をそろえるため別の列に出す（`false`）
 */
function Title({ item: x, badge = true }: { item: ExtensionView; badge?: boolean }) {
  const parts = [
    x.counts.agents > 0 && `業務エージェント ${x.counts.agents}`,
    x.counts.connectors > 0 && `接続 ${x.counts.connectors}`,
    x.counts.tools > 0 && `ツール ${x.counts.tools}`,
  ].filter(Boolean);
  return (
    <div className="ext-title">
      <CrewIcon name={x.name} description={x.description ?? ''} image={x.icon} iconName={x.iconName} />
      <div>
        <div>
          <strong>{x.name}</strong> <span className="muted small">{x.version}</span>
          {badge && <>{' '}<OriginBadge item={x} /></>}
          {x.tidied && <>{' '}<span className="badge">メニューから外しています</span></>}
        </div>
        <div className="muted small">提供: {x.publisher.name}{parts.length > 0 && `・${parts.join('・')}`}</div>
        {x.copiedFrom && (
          <div className="muted small">
            {x.copiedFrom.kind === 'template' ? 'ひな形' : '公式'}の「{x.copiedFrom.name}」（{x.copiedFrom.version}）の写し
            {x.copiedFrom.latest && x.copiedFrom.latest !== x.copiedFrom.version && (
              <>{' '}<span className="badge warn">{x.copiedFrom.kind === 'template' ? 'ひな形' : '公式'}は {x.copiedFrom.latest} に上がりました</span></>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 作りたいもの・直したいことを書いて、業務「拡張機能を作る」を始める入口（仕様書 第50.19.5節）。結果は業務の結果の画面で見る。
 */
function BuildBox() {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { runId } = await api.createJob('extension-builder', { request: text.trim() });
      location.href = `/runs/${encodeURIComponent(runId)}`;
    } catch (e) {
      setError(describeError(e, '始められませんでした'));
      setBusy(false);
    }
  };
  return (
    <div className="ext-build">
      <textarea
        rows={2} value={text} onChange={(e) => setText(e.target.value)} aria-label="作りたいもの・直したいこと"
        placeholder="例: 来客の受付簿を作って。来客を記録したら予定に入れてほしい"
      />
      <button className="btn" disabled={busy || !text.trim()} onClick={() => void start()}>{busy ? '始めています…' : 'AI に作ってもらう'}</button>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/**
 * 導入済みの拡張機能のカード（仕様書 第6.6.5節。第 0.252.2 版でアコーディオンにした）。
 *
 * どのカードも、閉じているときは同じ形（アイコン・名前・提供者・スイッチ）で並べる。名前の行を押すと開き、
 * 利用できる人・拡張ごとの設定・業務と説明・削除が出る。同意のやり直しが要るときは、閉じていても出す（使えないため）。
 */
function InstalledCard({ item: x, busy, focused = false, options, onChanged, onToggle, onReconsent, onDelete, onShare = null, onEdit = null, panel = null }: {
  item: ExtensionView; busy: boolean;
  /** カードのすぐ下に開く画面（同意・編集）。あるあいだはカードを開いておく */
  panel?: ReactNode;
  /** コミュニティに公開する（自社で作ったもので、クラウド版のときだけ。第54.7.3節） */
  onShare?: (() => void) | null;
  /** 画面で直す（自社のクルー。第54.8.2節） */
  onEdit?: (() => void) | null;
  /** 詳細を開いた状態で出し、画面の中へ送る（「接続 › コネクタ」から移ったとき） */
  focused?: boolean;
  options: AccessOptions | null;
  /** 利用範囲の保存と、ツールの入り切りのあとに呼ぶ。一覧を読み直す */
  onChanged: () => void;
  onToggle: (on: boolean) => void; onReconsent: () => void; onDelete: () => void;
}) {
  const [open, setOpen] = useState(focused);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focused) return;
    setOpen(true);
    card.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [focused]);
  const on = x.enabled && !x.needsReconsent;
  return (
    <div ref={card} className={`card ext-card ext-accordion${on ? '' : ' off'}${open ? ' open' : ''}`}>
      {/* 名前は左・区分の印とスイッチはどのカードも同じ列・開く印はいちばん右（4 列の格子） */}
      <div className="ext-acc-row">
        <button type="button" className="ext-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Title item={x} badge={false} />
        </button>
        <span className="ext-origin"><OriginBadge item={x} /></span>
        <label className="switch-label ext-switch">
          <span className="small switch-state">{on ? '有効' : '無効'}</span>
          <button
            type="button" role="switch" aria-checked={on} aria-label={`${x.name}を${on ? '無効' : '有効'}にする`}
            className={on ? 'switch on' : 'switch'} disabled={busy || x.needsReconsent}
            onClick={() => onToggle(!on)}
          ><span /></button>
        </label>
        <button type="button" className="ext-caret" aria-expanded={open} aria-label={open ? `${x.name}を閉じる` : `${x.name}を開く`} onClick={() => setOpen(!open)}>
          <Icon name={open ? 'caret-down' : 'caret-right'} />
        </button>
      </div>
      {/* 要るもの（内蔵の業務と会社の接続）が足りない（仕様書 第54.4.6節） */}
      {!!x.unmet?.length && <p className="warn-msg small">足りないもの: {x.unmet.join('・')}</p>}
      {x.needsReconsent && (
        <p className="warn-msg small">
          新しい版で必要な権限が増えています。内容を確認して同意するまで使えません。{' '}
          <button className="btn small" onClick={onReconsent}>内容を確認して同意する</button>
        </p>
      )}
      {(open || !!panel) && <div className="ext-body">
      {/* 会社の呼び名（第54.8.2節）。働きとは別に、名前だけを変える */}
      {x.renamable && <CrewName item={x} onChanged={onChanged} />}
      {/* 人事・給与は利用範囲ではなく人事区画で決まる（仕様書 第30.2節）。区画の画面で人を足す */}
      {options && !x.hr && (
        <div className="small">利用できる人: <ScopeField target={x.id} options={options} onSaved={onChanged} /></div>
      )}
      {x.hr && <div className="small">利用できる人: 権限区画「hr」の人</div>}
      {x.cards && (
        // 名刺管理の会社の設定（仕様書 第27.7節）。すぐに反映する
        <div className="row small">
          <span>取り込んだ名刺の既定の範囲</span>
          <div className="segmented small" role="group" aria-label="取り込んだ名刺の既定の範囲">
            {(['company', 'personal'] as const).map((s) => (
              <button key={s} className={x.cards!.defaultScope === s ? 'on' : ''} aria-pressed={x.cards!.defaultScope === s} disabled={busy}
                onClick={() => { if (x.cards!.defaultScope !== s) void api.admin.setCardsDefaultScope(s).then(onChanged); }}>
                {s === 'company' ? '会社で共有' : '自分だけ'}
              </button>
            ))}
          </div>
        </div>
      )}
      {x.cards && (
        // メールの署名から異動・昇進・電話の変更を名刺に反映する（仕様書 第27.6.1節）。すぐに反映する
        <div className="small">
          <label className="check">
            <input type="checkbox" checked={x.cards.mailSignature} disabled={busy}
              onChange={(e) => void api.admin.setCardsMailSignature(e.target.checked).then(onChanged)} />
            メールの署名から名刺を新しくする
          </label>
          {/* まとめてのメールで、本人の承認のあとに管理者の承認を加える（仕様書 第27.9.1節） */}
          <label className="check">
            <input type="checkbox" checked={x.cards.bulkMailAdminApproval} disabled={busy}
              onChange={(e) => void api.admin.setCardsBulkMailAdminApproval(e.target.checked).then(onChanged)} />
            まとめてのメールは管理者も承認する
          </label>
          {/* まとめてメールで配信の停止を申し出た人（仕様書 第27.9.1節「停止を外す」）。開いたときだけアドレスを出す */}
          {x.cards.optOuts > 0 && <OptOuts count={x.cards.optOuts} onChanged={onChanged} />}
        </div>
      )}
      {x.inventory && on && <InventoryFields settings={x.inventory} busy={busy} onChanged={onChanged} />}
      {x.hr && on && <HrFields settings={x.hr} busy={busy} onChanged={onChanged} />}
      {x.signage && on && <SignageFields settings={x.signage} busy={busy} onChanged={onChanged} />}
      {x.webColumns && on && <WebColumnsFields settings={x.webColumns} usage={x.columnAiUsage ?? null} busy={busy} onChanged={onChanged} />}
      {x.inquiries && on && (
        <div className="small ext-inventory">
          <ConnectorStatus label="窓口のメール" page="mailbox" connected={x.inquiries.mailbox?.email ?? null} />
          <ConnectorStatus label="LINE 公式アカウント" page="line" connected={x.inquiries.line ? x.inquiries.line.botName : null} />
          {/* サイトのチャット（仕様書 第51.10節）。問い合わせの記録を使う会社だけに出す */}
          <SiteChatEntry />
        </div>
      )}
      {x.competitors && on && <CompetitorMapKeyFields settings={x.competitors} busy={busy} onChanged={onChanged} />}
      {x.announcements && on && <AnnouncementFields settings={x.announcements} busy={busy} onChanged={onChanged} />}
      {/* お知らせの出し先の WordPress と LINE は「接続」でつなぐ（第35章・第6.6.2.1節） */}
      {x.announcements && on && <div className="row wrap small ext-inventory"><ConnectorLink page="wordpress">更新サイトの接続</ConnectorLink><ConnectorLink page="line">LINE 公式アカウントの接続</ConnectorLink></div>}
      {/* サイトの更新: 管理者の承認も加えるか（第45.6節）。直すサイトは「接続」の WordPress（第45.2節） */}
      {x.siteUpdates && on && (
        <div className="small ext-inventory">
          <label className="check">
            <input type="checkbox" checked={x.siteUpdates.adminApproval} disabled={busy}
              onChange={(e) => void api.admin.setSiteUpdatesAdminApproval(e.target.checked).then(onChanged)} />
            サイトの直しは管理者も承認する
          </label>
          <div className="row wrap"><ConnectorLink page="wordpress">更新サイトの接続</ConnectorLink></div>
        </div>
      )}
      {x.webReview && on && <WebReviewFields settings={x.webReview} busy={busy} onChanged={onChanged} />}
      {x.contracts && on && <ContractStorageFields settings={x.contracts} busy={busy} onChanged={onChanged} />}
      {x.salesDocs && on && <SalesDocsFields settings={x.salesDocs} busy={busy} onChanged={onChanged} />}
      {x.decisions && on && <DecisionFields publicData={x.decisions.publicData} busy={busy} onChanged={onChanged} />}
      {x.mediaStudio && on && <MediaStudioFields limits={x.mediaStudio} busy={busy} onChanged={onChanged} />}
      {x.crm && on && <CrmFields managers={x.crm.managers} survey={x.crm.survey} busy={busy} onChanged={onChanged} />}
      {x.subsidies && on && <SubsidyFields settings={x.subsidies} busy={busy} onChanged={onChanged} />}
      {x.members && on && <MemberFields settings={x.members} busy={busy} onChanged={onChanged} />}
      {/* 会社ごとの設定（仕様書 第54.7.1節）。秘書に頼んでも入れられる */}
      {x.hasSettings && x.installed && <CompanySettingsFields id={x.id} busy={busy} onChanged={onChanged} />}
      <Details item={x} onChanged={onChanged} />
      {/* 内蔵の拡張は削除しない。スイッチで切る（データは消えない。第12.13節） */}
      {x.origin !== 'builtin' && (
        <div className="row small ext-foot">
          {onEdit && <button className="link" disabled={busy} onClick={onEdit}>編集</button>}
          {/* 自社専用のものはファイルに書き出せる（記録は入らない。第50.19.10節） */}
          {x.origin === 'private' && <a className="link" href={`/v1/extension-apps/${encodeURIComponent(x.id)}/export`} download>ファイルに書き出す</a>}
          {onShare && <button className="link" disabled={busy} onClick={onShare}>コミュニティに公開</button>}
          <button className="link danger" disabled={busy} onClick={onDelete}>削除</button>
        </div>
      )}
      </div>}
      {panel}
    </div>
  );
}

/**
 * クルーの名前を会社の呼び名に変える（仕様書 第54.8.2節「名前を変える」）。クルーのファイルと働きには触らず、版も上げない。
 *
 * @remarks 呼び名があるときは元の名前も出す（ひな形の写しで、写しの行が元の名前を示しているときは出さない）
 */
function CrewName({ item: x, onChanged }: { item: ExtensionView; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(x.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (next: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.admin.renameExtension(x.id, next);
      setEditing(false);
      onChanged();
    } catch (e) {
      setError(describeError(e, '名前を変えられませんでした'));
    } finally {
      setBusy(false);
    }
  };
  const original = x.originalName && x.originalName !== x.copiedFrom?.name ? x.originalName : null;
  if (!editing) {
    return (
      <div className="row wrap small">
        {original && <span className="muted">元の名前: {original}</span>}
        <button className="link" onClick={() => { setName(x.name); setEditing(true); }}>名前を変える</button>
      </div>
    );
  }
  return (
    <div className="small">
      <form className="row wrap" onSubmit={(e) => { e.preventDefault(); void save(name); }}>
        <input value={name} maxLength={60} autoFocus aria-label="新しい名前" onChange={(e) => setName(e.target.value)} />
        <button className="btn small" disabled={busy || !name.trim() || name.trim() === x.name}>保存</button>
        {x.originalName && <button type="button" className="btn ghost small" disabled={busy} onClick={() => void save('')}>元の名前に戻す</button>}
        <button type="button" className="btn ghost small" disabled={busy} onClick={() => { setEditing(false); setError(null); }}>キャンセル</button>
      </form>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/**
 * 自社のクルーのファイルを画面で直し、新しい版として入れる（仕様書 第54.8.2節「編集」「ファイルを足す・消す」）。
 *
 * @remarks
 * 確かめ・同意・記録の移し方は取り込みと同じ道を通る。開いたときの版を覚えておき、保存のときにいまの版と違えば断られる
 * （秘書やほかの人が先に直していたら上書きしない）。文でないファイル（画像など）は直せない。
 * 足すパスは自由で、宣言の場所なら宣言（書き始めの中身付き）、ほかは AI が参照する資料になる。どちらになるかを出す
 */
function CrewEditor({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: (text: string, notes: string[]) => void }) {
  const [data, setData] = useState<CrewFilesView | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({});
  // 足したファイル（パス → 中身）と、消すファイル
  const [added, setAdded] = useState<Record<string, string>>({});
  const [removed, setRemoved] = useState<string[]>([]);
  const [newPath, setNewPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; problems: string[] } | null>(null);
  const [checked, setChecked] = useState<{ version: string; removed: string[] } | null>(null);
  // カードのすぐ下に開くので、読み込んで背が伸びたら、見える位置まで送る
  const box = useRef<HTMLElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [id, !!data]);
  useEffect(() => {
    void api.extensionApps.files(id).then((d) => {
      setData(d);
      setCurrent(d.files.find((f) => f.text !== null)?.path ?? null);
    }).catch((e) => setError({ text: describeError(e, 'ファイルを読めませんでした'), problems: [] }));
  }, [id]);
  if (!data) {
    return (
      <section ref={box} className="consent crew-editor">
        {error ? <p className="error">{error.text}</p> : <p className="muted">読み込んでいます…</p>}
        <button className="btn ghost small" onClick={onClose}>閉じる</button>
      </section>
    );
  }
  const state = { files: data.files, edits, added, removed };
  const { files: payload, changed, dirty } = editPayload(state);
  const paths = [...data.files.map((f) => f.path), ...Object.keys(added)];
  const textOf = (path: string) => currentText(state, path);
  const touch = () => setChecked(null);

  // 書き始めの中身に使う、いまの表と業務（直しかけの中身を読む）
  const starterContext = (): CrewStarterContext => {
    const tables: CrewStarterContext['tables'] = [];
    for (const p of paths) {
      const m = /^tables\/([^/]+)\.json$/.exec(p);
      if (!m || removed.includes(p)) continue;
      try {
        const t = JSON.parse(textOf(p) ?? '') as { fields?: { key?: string }[] };
        tables.push({ key: m[1]!, fields: (t.fields ?? []).map((f) => f.key ?? '').filter(Boolean) });
      } catch { /* 読めない表は使わない */ }
    }
    const agent = /^name:\s*["']?([^"'\n]+)/m.exec(textOf('ROLE.md') ?? '')?.[1]?.trim() ?? '';
    return { tables, agent };
  };
  const newKind = newPath?.trim() ? crewFileKind(newPath.trim()) : null;
  const newProblem = !newPath?.trim() ? '' : newKind?.kind === 'blocked' ? newKind.label
    : newKind?.kind === 'role' ? 'ロールはすでにあります' : paths.includes(newPath.trim()) ? '同じパスのファイルがあります' : '';
  const add = () => {
    const path = newPath?.trim() ?? '';
    if (!path || newProblem) return;
    if (removed.includes(path)) setRemoved(removed.filter((p) => p !== path));
    setAdded({ ...added, [path]: crewFileStarter(path, starterContext()) });
    setCurrent(path);
    setNewPath(null);
    touch();
  };
  const remove = (path: string) => {
    if (path in added) {
      const { [path]: _gone, ...rest } = added;
      setAdded(rest);
    } else {
      setRemoved([...removed, path]);
    }
    setCurrent(null);
    touch();
  };

  const run = async (check: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (check) {
        const r = await api.extensionApps.checkFiles(id, data.version, payload, removed);
        setChecked({ version: r.version, removed: r.removed });
      } else {
        const r = await api.extensionApps.saveFiles(id, data.version, payload, removed);
        onSaved(r.summary, [...r.changes, ...(r.pending.length > 0 ? [`社外へ送る道具（${r.pending.join('・')}）を使うので、内容を確認して導入してください`] : [])]);
      }
    } catch (e) {
      setChecked(null);
      setError({ text: describeError(e, check ? '確かめられませんでした' : '保存できませんでした'), problems: e instanceof ApiError ? e.problems : [] });
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (!dirty || confirm('直した中身を保存せずに閉じますか')) onClose();
  };
  const text = current && !removed.includes(current) ? textOf(current) : null;
  const kind = current ? crewFileKind(current) : null;
  return (
    <section ref={box} className="consent crew-editor">
      <h2>編集: {data.name} <span className="muted small">{data.version}</span></h2>
      <div className="crew-editor-body">
        <div className="crew-editor-side">
          <ul className="crew-editor-files">
            {paths.map((path) => {
              const gone = removed.includes(path);
              const mark = path in added ? ' ＋' : changed[path] !== undefined ? ' ●' : '';
              return (
                <li key={path} className={gone ? 'removed' : undefined}>
                  <button
                    type="button" className={path === current ? 'link on' : 'link'} disabled={gone || textOf(path) === null}
                    onClick={() => setCurrent(path)}
                  >{path}{mark}</button>
                  {gone && <>{' '}<button type="button" className="link small" onClick={() => { setRemoved(removed.filter((p) => p !== path)); touch(); }}>元に戻す</button></>}
                </li>
              );
            })}
          </ul>
          {newPath === null ? (
            <button type="button" className="link small" disabled={busy} onClick={() => setNewPath('')}>ファイルを足す</button>
          ) : (
            <form className="crew-editor-add small" onSubmit={(e) => { e.preventDefault(); add(); }}>
              <input
                value={newPath} autoFocus aria-label="足すファイルのパス" placeholder="references/手順.md"
                onChange={(e) => setNewPath(e.target.value)}
              />
              {newKind && <span className={newProblem ? 'error' : 'muted'}>{newProblem || newKind.label}</span>}
              <span className="row">
                <button className="btn small" disabled={!newPath.trim() || !!newProblem}>足す</button>
                <button type="button" className="btn ghost small" onClick={() => setNewPath(null)}>キャンセル</button>
              </span>
            </form>
          )}
        </div>
        {current && text !== null ? (
          <div className="crew-editor-main">
            <div className="row small">
              <span className="muted">{kind?.label}</span>
              {kind?.kind !== 'role' && <button type="button" className="link danger" disabled={busy} onClick={() => remove(current)}>削除</button>}
            </div>
            <textarea
              className="crew-editor-text" spellCheck={false} aria-label={current}
              value={text}
              onChange={(e) => { setEdits({ ...edits, [current]: e.target.value }); touch(); }}
            />
          </div>
        ) : <p className="muted">直すファイルを選んでください</p>}
      </div>
      {checked && (
        <div className="ok-msg small">
          確かめを通りました。保存すると版 {checked.version} になります。
          {checked.removed.length > 0 && <>消えるもの（30 日のうちは戻せます）:<ul>{checked.removed.map((r) => <li key={r}>{r}</li>)}</ul></>}
        </div>
      )}
      {error && (
        <div className="error small">
          {error.text}
          {error.problems.length > 0 && <ul>{error.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        </div>
      )}
      <div className="row">
        <button className="btn ghost" disabled={busy || !dirty} onClick={() => void run(true)}>確かめる</button>
        <button className="btn" disabled={busy || !dirty} onClick={() => void run(false)}>{busy ? '導入しています…' : '保存して導入する'}</button>
        <button className="btn ghost" disabled={busy} onClick={close}>閉じる</button>
      </div>
    </section>
  );
}

/**
 * 取り込み直すと消えるものを見せ、置き換えるかを決める（仕様書 第12.10.2.1節、ADR-0228）。消えるものがあるときだけ出る。
 */
function ReplacePanel({ name, loss, busy, onReplace, onCancel }: {
  name: string; loss: ImportLoss; busy: boolean; onReplace: () => void; onCancel: () => void;
}) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, []);
  const day = (at: string) => new Date(at).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' });
  return (
    <section ref={box} className="consent">
      <h2>「{name}」で置き換えると、消えるものがあります</h2>
      {loss.files.length > 0 && (
        <>
          <h3>会社で直した所</h3>
          <ul className="small">{loss.files.map((f) => <li key={f}>{f}</li>)}</ul>
          {loss.edits.length > 0 && <ul className="small muted">{loss.edits.map((e) => <li key={`${e.at}${e.note}`}>{day(e.at)} {e.note}</li>)}</ul>}
        </>
      )}
      {loss.removed.length > 0 && (
        <>
          <h3>表と項目</h3>
          <ul className="small">{loss.removed.map((r) => <li key={r}>{r}</li>)}</ul>
        </>
      )}
      <p className="small">いまの版は残ります。表と項目の値は、30 日のうちに秘書に「前の版に戻して」と頼めば戻せます。</p>
      <div className="row">
        <button className="btn" disabled={busy} onClick={onReplace}>置き換える</button>
        <button className="btn ghost" disabled={busy} onClick={onCancel}>キャンセル</button>
      </div>
    </section>
  );
}

/**
 * コミュニティに公開する形を見て、出すかを決める（仕様書 第54.7.3節・第50.19.10節 会社が出す 3）。社外に出るものなので、管理者がここで「出す」を押すことが承認になる。
 *
 * @remarks 作った人の名前は、入れたときだけ載る（空なら既定の名前）。会社の名前を出すかは管理者が決める
 */
function ShareReview({ draftId, busy, onSubmit, onCancel, onClose }: {
  draftId: string; busy: boolean; onSubmit: (author: string) => void; onCancel: () => void; onClose: () => void;
}) {
  const [d, setD] = useState<TemplateShareDraftView | null>(null);
  const [author, setAuthor] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.admin.templateShareDraft(draftId).then(setD).catch((e) => setError(describeError(e, '公開する形を読めませんでした')));
  }, [draftId]);
  if (error) return <section className="card consent"><p className="error">{error}</p><button className="btn ghost small" onClick={onClose}>閉じる</button></section>;
  if (!d) return <p className="muted">読み込んでいます…</p>;
  return (
    <section className="card consent">
      <h2>コミュニティに公開: {d.title}</h2>
      {d.summary && <p className="small">{d.summary}</p>}
      <h3>除いたもの</h3>
      {d.removed.length === 0 ? <p className="muted small">ありません</p> : <ul className="small">{d.removed.map((r) => <li key={r}>{r}</li>)}</ul>}
      {d.changed.length > 0 && (
        <>
          <h3>直したもの</h3>
          <ul className="small">{d.changed.map((r) => <li key={r}>{r}</li>)}</ul>
        </>
      )}
      <details className="small">
        <summary>出す中身（{d.files.length} 個のファイル）</summary>
        <pre className="ext-share-file">{d.skill}</pre>
        {d.tables.map((t) => <pre key={t.path} className="ext-share-file">{`${t.path}\n${t.text}`}</pre>)}
        {d.help && <pre className="ext-share-file">{d.help}</pre>}
      </details>
      {d.review.length > 0 && (
        <>
          <h3>AI の点検で気になったこと</h3>
          <ul className="small">{d.review.map((r) => <li key={r}>{r}</li>)}</ul>
        </>
      )}
      <label className="small">
        作った人として載せる名前
        <input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder={d.defaultAuthor} maxLength={60} />
      </label>
      <p className="warn-msg small">
        運営が確かめたうえで、Apache License 2.0 で公開のリポジトリ（コミュニティ）に載り、誰でも読めて写せます。
        あとから取り下げを頼めます。記録（表のデータ）は入りません。会社の名前は、作った人に入れたときだけ出ます。
        {d.ownWork && ' 自分たちで書いたもので、公開してよいものだけを出してください。'}
      </p>
      <div className="row">
        <button className="btn" disabled={busy} onClick={() => onSubmit(author)}>公開を申し込む</button>
        <button className="btn ghost" disabled={busy} onClick={onCancel}>キャンセル</button>
      </div>
    </section>
  );
}

/**
 * 詳細。業務エージェント、同梱の接続、説明。
 *
 * @remarks 接続のツールの危険度と入り切りは「接続 › 外部のサービス（MCP）」で決める（会社の接続。仕様書 第12.11.0節）
 */
function Details({ item: x, onChanged }: { item: ExtensionView; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hideGuide = async (hidden: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api.admin.hideCrewGuide(x.id, hidden);
      onChanged();
    } catch (e) {
      setError(describeError(e, '変えられませんでした'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ext-details">
      {x.agents.length > 0 && (
        <>
          <h4>業務エージェント</h4>
          <ul className="small">{x.agents.map((a) => <li key={a.id}><strong>{a.name}</strong>: {a.summary}</li>)}</ul>
        </>
      )}
      {x.connectors.length > 0 && (
        <>
          <h4>同梱の接続 <HelpTip article={isCrew(x) ? 'admin-crews' : 'admin-extensions'}>導入すると会社の接続として登録されます。ツールの危険度と入り切りは「接続 › 外部のサービス（MCP）」で決めます。</HelpTip></h4>
          <ul className="small">
            {x.connectors.map((c) => <li key={c.id}>{c.name}（<code>{c.id}</code>）: <code>{c.url}</code></li>)}
          </ul>
        </>
      )}
      {x.readme && (
        <details className="fold">
          <summary>説明</summary>
          <div className="ext-readme"><Markdown text={x.readme} /></div>
        </details>
      )}
      {/* 説明が足りないので AI が書いた使い方（仕様書 第6.10.5.2節）。違っていれば、管理者が出さないことにできる */}
      {x.aiGuide && (
        <details className="fold">
          <summary>AI が書いた使い方{x.aiGuide.hidden && '（出していません）'}</summary>
          <div className="ext-readme"><Markdown text={x.aiGuide.text} lineBreaks /></div>
          <div className="row small">
            <button className="btn ghost small" disabled={busy} onClick={() => void hideGuide(!x.aiGuide!.hidden)}>
              {x.aiGuide.hidden ? 'この使い方を出す' : 'この使い方を出さない'}
            </button>
          </div>
          {error && <p className="error small">{error}</p>}
        </details>
      )}
    </div>
  );
}

/** 導入の同意。構成要素ごとに、何をするかと危険度を平易な言葉で並べる（第12.10.5節）。 */
function Consent({ item: x, busy, options, onAgree, onCancel }: {
  item: ExtensionView; busy: boolean; options: AccessOptions | null;
  onAgree: (scope: ScopeValue) => void; onCancel: () => void;
}) {
  const [scope, setScope] = useState<ScopeValue>(x.scope ?? 'all');
  const empty = scope !== 'all' && scope.groups.length === 0 && scope.users.length === 0;
  return (
    <div className="card consent">
      <Title item={x} />
      <CommunityNote item={x} />
      <p className="small">{x.description}</p>
      <h4>この{nounOf(x)}に許可すること</h4>
      {x.agents.length > 0 && (
        <>
          <p className="small"><strong>業務エージェント</strong>（メニュー・秘書・定時実行に加わります）</p>
          <ul className="small">{x.agents.map((a) => <li key={a.id}><strong>{a.name}</strong>: {a.summary}</li>)}</ul>
        </>
      )}
      {(x.mailWindows ?? []).length > 0 && (
        <>
          <p className="small"><strong>メールの窓口</strong></p>
          <ul className="small">
            {(x.mailWindows ?? []).map((w) => (
              <li key={w.address}>
                {w.name}（<code>{w.address}@</code>）: {w.external
                  ? '社内の人と社外の人のメールで業務を始めます。社外の人には、受け取ったことの連絡を承認なしに自動で返します（返事は承認の後）'
                  : '社内の人のメールで業務を始め、結果を返します'}
              </li>
            ))}
          </ul>
        </>
      )}
      {(x.companyRules ?? []).length > 0 && (
        <>
          <p className="small"><strong>会社の決まり</strong>（問いに答えて作れる決まりが増えます。使うかは管理者が決めます）</p>
          <ul className="small">{(x.companyRules ?? []).map((r) => <li key={r.title}>{r.title}{r.reason && `: ${r.reason}`}</li>)}</ul>
        </>
      )}
      {x.connectors.length > 0 && (
        <>
          <p className="small"><strong>外部のサービスへの接続</strong>（入力の一部がこの接続先へ送られます）</p>
          <ul className="small">
            {x.connectors.map((c) => <li key={c.id}>{c.name}: <code>{c.url}</code>・{c.authText}</li>)}
          </ul>
        </>
      )}
      <p className="small"><strong>使う操作</strong></p>
      <ul className="small">{x.permissions.tools.map((t) => <li key={t.name}>{t.does}</li>)}</ul>
      <p className="small">扱う最大の危険度: <strong>{x.permissions.maxRiskText}</strong></p>
      {options && (
        <>
          <h4>利用できる人</h4>
          <ScopeEditor value={scope} onChange={setScope} options={options} />
        </>
      )}
      <div className="row">
        <button className="btn" disabled={busy || empty} onClick={() => onAgree(scope)}>同意して導入する</button>
        <button className="btn ghost" onClick={onCancel}>キャンセル</button>
      </div>
    </div>
  );
}

/**
 * 画面で入り切りできる在庫管理の機能（仕様書 第29.4節）。Web への公開は段 5（第 0.213.0 版）で足した。
 *
 * @remarks 働かない機能のスイッチを出さない（入れても何も起きないと、管理者を惑わせるため）。
 * 新しい機能を作ったら、ここに足すのを忘れない（`INVENTORY_FEATURES` のすべてが揃えば、この絞り込みは要らない）
 */
const INVENTORY_READY: InventoryFeature[] = ['lots', 'units', 'order', 'reserve', 'publish', 'forecast', 'market'];

/**
 * 在庫管理の会社の設定（仕様書 第29.4節・第29.4.1節）。機能の入り切りと、残りわずか・仕入れの日数の既定。すぐに反映する。
 *
 * @remarks 説明文は出さない（原則 u11）。何の機能かは秘書に聞けばよい
 */
/**
 * 配信を停止したアドレスの一覧と「停止を外す」（仕様書 第27.9.1節）。管理者ページだけに出す。
 *
 * @remarks アドレスは相手の個人情報なので、開いたときだけ読む。外すのは本人から「また送ってほしい」と求められたときだけ
 */
function OptOuts({ count, onChanged }: { count: number; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [items, setItems] = useState<{ email: string; source: 'url' | 'reply' | 'import'; createdAt: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.admin.cardsOptOuts(q).then((r) => setItems(r.items)).catch((e) => setError(describeError(e, '読み込めませんでした')));
  }, [q]);
  useEffect(() => {
    if (!open) return undefined;
    const t = setTimeout(load, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [open, q, load]);
  const remove = async (email: string) => {
    try {
      await api.admin.removeCardsOptOut(email);
      load();
      onChanged();
    } catch (e) {
      setError(describeError(e, '外せませんでした'));
    }
  };
  return (
    <div className="opt-outs">
      <button className="link" onClick={() => setOpen(!open)}>配信の停止 {count} 件</button>
      {open && (
        <div className="opt-outs-body">
          <input type="search" placeholder="アドレスで探す" value={q} onChange={(e) => setQ(e.target.value)} aria-label="停止したアドレスを探す" />
          {error && <p className="error small">{error}</p>}
          <ul>
            {(items ?? []).map((o) => (
              <li key={o.email}>
                <span>{o.email}</span>
                <span className="muted">{new Date(o.createdAt).toLocaleDateString('ja-JP')}・{{ url: '停止の URL', reply: '返信', import: '取り込み' }[o.source]}</span>
                <button className="link small" onClick={() => void remove(o.email)}>停止を外す</button>
              </li>
            ))}
          </ul>
          {items && items.length === 0 && <p className="muted">見つかりませんでした</p>}
        </div>
      )}
    </div>
  );
}

/**
 * サイネージの会社の設定（仕様書 第31.4節）。「スケジュール」「割り込み」「呼び出しの言い回し」に分けて並べる。
 * 画面の数と容量の上限は全社共通の決まり。外のシステムからの呼び出しは、外部のアプリの機能で受ける（第13.4.3節）。
 */
function SignageFields({ settings, busy, onChanged }: { settings: SignageSettings; busy: boolean; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [sounds, setSounds] = useState<SignageSound[]>([]);
  // 背景色を決めていないときの色は、会社の見た目の主の色（仕様書 第46.5節）
  const [companyColor, setCompanyColor] = useState<string | null>(null);
  useEffect(() => { api.companyDesign.get().then((r) => setCompanyColor(r.current?.tokens.colors.primary ?? null)).catch(() => undefined); }, []);
  const soundFile = useRef<HTMLInputElement>(null);
  const player = useRef<JinglePlayer | null>(null);
  const reload = () => {
    api.signage.sounds().then((r) => setSounds(r.sounds)).catch(() => undefined);
  };
  useEffect(reload, []);
  const fail = (e: unknown, text: string) => setError(describeError(e, text));
  const save = (patch: Partial<Omit<SignageSettings, 'enabled'>>) =>
    void api.admin.setSignageSettings(patch).then(() => { setError(null); onChanged(); }).catch((e) => fail(e, '保存できませんでした'));
  /** 選んでいるジングルを手元で鳴らす（M2Office の音は合成し、会社の音はファイルを読んで鳴らす）。 */
  const play = async () => {
    if (!player.current) player.current = new JinglePlayer();
    if (!(await player.current.unlock())) { setError('このブラウザでは音を出せませんでした'); return; }
    const id = settings.jingle;
    const file = SIGNAGE_JINGLES.some((j) => j.id === id) ? null : await api.admin.signageSoundFile(id).catch(() => null);
    setError(null);
    void player.current.play(id, 70, file);
  };
  const addSound = async (f: File) => {
    // 長さは手元で確かめる（5 秒まで）
    const url = URL.createObjectURL(f);
    const ms = await new Promise<number>((res) => { const a = new Audio(); a.preload = 'metadata'; a.onloadedmetadata = () => res(a.duration * 1000); a.onerror = () => res(0); a.src = url; });
    URL.revokeObjectURL(url);
    api.admin.addSignageSound(f, f.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 20), ms).then(() => { setError(null); reload(); }).catch((e) => fail(e, '入れられませんでした'));
  };
  const seconds = (key: 'imageSeconds' | 'interruptSeconds', min: number, max: number, label: string) => (
    <span className="ext-signage-control">
      <input key={settings[key]} type="number" min={min} max={max} className="num" defaultValue={settings[key]} disabled={busy} aria-label={label}
        onBlur={(e) => { const n = Number(e.target.value); if (Number.isInteger(n) && n !== settings[key]) save({ [key]: n }); }} /> 秒
    </span>
  );
  return (
    <div className="small ext-signage">
      <section className="ext-signage-group">
        <h4>スケジュール</h4>
        <div className="signage-settings">
          <span className="signage-settings-label">画像表示時間</span>
          {seconds('imageSeconds', 3, 120, '画像表示時間')}
          <span className="signage-settings-label">在庫の入荷と品切れ</span>
          <label className="switch-label">
            <button type="button" role="switch" aria-checked={!!settings.stockNotices} aria-label="在庫の入荷と品切れを流す" disabled={busy}
              className={settings.stockNotices ? 'switch on' : 'switch'} onClick={() => save({ stockNotices: !settings.stockNotices })}><span /></button>
            <span className="muted">在庫の Web への公開で承認した品目を流す</span>
          </label>
        </div>
      </section>
      <section className="ext-signage-group">
        <h4>割り込み</h4>
        <div className="signage-settings">
          <span className="signage-settings-label">割り込み表示時間</span>
          {seconds('interruptSeconds', 5, 60, '割り込み表示時間')}
          <span className="signage-settings-label">背景色</span>
          <span className="ext-signage-control">
            <input type="color" value={settings.color ?? companyColor ?? SIGNAGE_DEFAULT_COLOR} disabled={busy} onChange={(e) => save({ color: e.target.value })} aria-label="背景色" />
            {settings.color && <button className="link" disabled={busy} onClick={() => save({ color: null })}>元の色に戻す</button>}
          </span>
          <span className="signage-settings-label">ジングル</span>
          <span className="ext-signage-control">
            <button type="button" role="switch" aria-checked={settings.chime} aria-label="ジングル" disabled={busy}
              className={settings.chime ? 'switch on' : 'switch'} onClick={() => save({ chime: !settings.chime })}><span /></button>
            <select value={settings.jingle} disabled={busy} aria-label="既定のジングル" onChange={(e) => save({ jingle: e.target.value })}>
              {SIGNAGE_JINGLES.map((j) => <option key={j.id} value={j.id}>{j.label}</option>)}
              {sounds.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
            <button type="button" className="btn ghost small" onClick={() => void play()} aria-label="選んでいるジングルを再生">▶ 再生</button>
          </span>
          <span className="signage-settings-label">会社の音</span>
          <span className="ext-signage-control">
            {sounds.map((x) => (
              <span key={x.id} className="ext-chip">{x.name}（{(x.durationMs / 1000).toFixed(1)} 秒）
                <button className="link danger small" onClick={() => void api.admin.deleteSignageSound(x.id).then(() => { reload(); onChanged(); }).catch((e) => fail(e, '削除できませんでした'))} aria-label={`${x.name}を削除`}>削除</button>
              </span>
            ))}
            <button className="btn ghost small" onClick={() => soundFile.current?.click()}>追加</button>
            <input ref={soundFile} type="file" accept="audio/mpeg,audio/wav,.mp3,.wav" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void addSound(f); }} />
          </span>
        </div>
      </section>
      <section className="ext-signage-group">
        <h4>呼び出しの言い回し</h4>
        <div className="signage-settings">
          <span className="signage-settings-label">番号と場所</span>
          <input key={settings.callTemplate} defaultValue={settings.callTemplate} disabled={busy} aria-label="番号と場所の呼び出しの言い回し"
            onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== settings.callTemplate) save({ callTemplate: v }); }} />
          <span className="signage-settings-label">番号だけ</span>
          <input key={settings.callTemplateNoPlace} defaultValue={settings.callTemplateNoPlace} disabled={busy} aria-label="番号だけの呼び出しの言い回し"
            onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== settings.callTemplateNoPlace) save({ callTemplateNoPlace: v }); }} />
        </div>
      </section>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
/**
 * Webの分析の担当の許可（仕様書 第34.18節）。「Google とつなぐ」で Google の認可の画面へ移り、アナリティクスと Search Console を
 * 見られるアカウントを選んで、読み取りの 2 つだけを許す。つないだ管理者が担当。戻ってきたら結果（`?webreview=`）を出す。
 * 会社の Web サイトに合うプロパティとサイトを決められなかったときだけ、候補から選ぶ欄を出す。
 * 使う API が有効になっていなければ、名前と「まとめて有効にする」を出す（第34.22節）。つなぐ前は、3 つとも有効にする道を置く。
 */
function WebReviewFields({ settings, busy, onChanged }: { settings: WebReviewSettings; busy: boolean; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [view, setView] = useState<WebReviewSetupView | null>(null);
  const [apiNote, setApiNote] = useState<string | null>(null);
  const [result] = useState(() => {
    const r = new URLSearchParams(location.search).get('webreview');
    if (r) history.replaceState(null, '', location.pathname);
    return r;
  });
  const RESULT_TEXT: Record<string, string> = {
    connected: 'Google とつなぎました', cancelled: 'つなぐのをキャンセルしました', scopes: 'アナリティクスと Search Console を見る許可が足りません。もう一度つないで、どちらも許可してください',
    client: '会社の Google 接続の設定に誤りがあります', failed: 'つなげませんでした',
  };
  const connected = !!settings.connection;
  useEffect(() => {
    api.admin.webReviewCandidates().then(setView).catch(() => setView(null));
  }, [connected, settings.property?.id, settings.siteUrl]);
  const run = (p: Promise<unknown>, fallback: string) => {
    setWorking(true);
    p.then(() => { setError(null); onChanged(); }).catch((e) => setError(describeError(e, fallback))).finally(() => setWorking(false));
  };
  /** API を有効にした後の確かめ直し。まだなら、反映まで待つことがあると伝える。 */
  const recheck = () => {
    setWorking(true);
    setApiNote(null);
    api.admin.recheckWebReview().then((r) => {
      setView(r); setError(null);
      setApiNote(r.apis.disabled.length ? 'まだ有効になっていません。有効にしたばかりなら、数分たってから確かめてください' : '有効になっています');
      onChanged();
    }).catch((e) => setError(describeError(e, '確かめられませんでした'))).finally(() => setWorking(false));
  };
  const connect = () => {
    setWorking(true);
    api.admin.connectWebReview().then((r) => { if (r.url) location.href = r.url; else { setError(null); onChanged(); } })
      .catch((e) => setError(describeError(e, 'つなげませんでした'))).finally(() => setWorking(false));
  };
  const disconnect = () => {
    if (!window.confirm('Google の許可を外しますか。Web の数字を読まなくなり、月の便りも届かなくなります（これまでの便りは消えません）')) return;
    run(api.admin.disconnectWebReview(), '外せませんでした');
  };
  const c = view?.candidates;
  const missing = view?.apis.disabled ?? [];
  return (
    <div className="small ext-inventory">
      <div className="row wrap">
        <span>担当のアカウント: {settings.connection ? <strong>{settings.connection.email}</strong> : <span className="muted">つないでいません</span>}</span>
        {connected
          ? <button className="btn ghost small" disabled={busy || working} onClick={disconnect}>外す</button>
          : <button className="btn small" disabled={busy || working} onClick={connect}>{working ? 'つないでいます…' : 'Google とつなぐ'}</button>}
        {result && <span className={`inquiries-note is-${result === 'connected' ? 'ok' : 'error'}`}>{RESULT_TEXT[result] ?? 'つなげませんでした'}</span>}
      </div>
      {view && !connected && (
        <div className="row wrap">
          <a className="btn ghost small" href={view.apis.enableUrl} target="_blank" rel="noreferrer">使う API をまとめて有効にする</a>
        </div>
      )}
      {view && connected && (missing.length > 0 || apiNote) && (
        <div className="row wrap">
          {missing.length > 0 && (
            <>
              <span className="warn-msg">有効になっていない API: {missing.map((x) => x.label).join('・')}</span>
              <a className="btn small" href={view.apis.enableUrl} target="_blank" rel="noreferrer">まとめて有効にする</a>
              <button className="btn ghost small" disabled={busy || working} onClick={recheck}>{working ? '確かめています…' : '確かめ直す'}</button>
            </>
          )}
          {apiNote && <span className={`inquiries-note is-${missing.length ? 'error' : 'ok'}`} role="status">{apiNote}</span>}
        </div>
      )}
      {connected && c && (
        <div className="row wrap">
          <label className="row">アナリティクス
            <select value={settings.property?.id ?? ''} disabled={busy || working} aria-label="アナリティクスのプロパティ"
              onChange={(e) => run(api.admin.selectWebReview({ propertyId: e.target.value || null }), '選べませんでした')}>
              <option value="">選ばない</option>
              {c.properties.map((p) => <option key={p.id} value={p.id}>{p.name}{p.uris[0] ? `（${p.uris[0]}）` : ''}</option>)}
            </select>
          </label>
          <label className="row">Search Console
            <select value={settings.siteUrl ?? ''} disabled={busy || working} aria-label="Search Console のサイト"
              onChange={(e) => run(api.admin.selectWebReview({ siteUrl: e.target.value || null }), '選べませんでした')}>
              <option value="">選ばない</option>
              {c.sites.map((s) => <option key={s.siteUrl} value={s.siteUrl}>{s.siteUrl}</option>)}
            </select>
          </label>
        </div>
      )}
      {connected && (
        <div className="row wrap">
          <label className="row">制作会社のメールアドレス
            <input type="email" key={settings.agency?.email ?? ''} defaultValue={settings.agency?.email ?? ''} disabled={busy || working} aria-label="制作会社のメールアドレス"
              onBlur={(e) => { const v = e.target.value.trim(); if (v !== (settings.agency?.email ?? '')) run(api.admin.setWebReviewAgency(v || null), '保存できませんでした'); }} />
          </label>
        </div>
      )}
      {view && connected && !missing.length && view.status.state !== 'ready' && view.status.advice && <p className="muted">{view.status.advice}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * 「接続」の小分けへ移るリンク（仕様書 第6.6.2.1節）。会社の外のサービスとのつなぎは「接続」で行い、拡張機能の側はつないでいるかだけを出す。
 *
 * @remarks 管理者ページは URL の変化（戻る・進む）で画面を切り替えるので、URL を積んでから知らせる
 */
function ConnectorLink({ page, children }: { page: 'wordpress' | 'line' | 'mailbox'; children: ReactNode }) {
  const href = adminPath('connectors', page);
  return (
    <a href={href} onClick={(e) => { e.preventDefault(); history.pushState(null, '', href); window.dispatchEvent(new PopStateEvent('popstate')); }}>{children}</a>
  );
}

/**
 * サイトのチャットの入口（仕様書 第51.10節）。問い合わせの記録の設定の中に、独立した機能として目に付くボタンと今の状態を出す。
 *
 * @remarks 状態が読めなければ、ボタンだけを出す
 */
function SiteChatEntry() {
  const [status, setStatus] = useState<keyof typeof SITE_CHAT_STATUS_LABEL | null>(null);
  useEffect(() => {
    let alive = true;
    api.siteChat.get().then((v) => { if (alive) setStatus(v.state.status); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  const href = adminPath('extensions', 'site-chat');
  return (
    <div className="site-chat-entry">
      <a className="btn" href={href} onClick={(e) => { e.preventDefault(); history.pushState(null, '', href); window.dispatchEvent(new PopStateEvent('popstate')); }}>
        <Icon name="chat" /> サイトのチャット
      </a>
      {status && <span className={`badge${status === 'live' ? '' : ' warn'}`}>{SITE_CHAT_STATUS_LABEL[status]}</span>}
    </div>
  );
}

/** つないでいるかの 1 行（つないだ先と「接続で設定」）。 */
function ConnectorStatus({ label, page, connected }: { label: string; page: 'wordpress' | 'line' | 'mailbox'; connected: string | null }) {
  return (
    <div className="row wrap">
      <span>{label}: {connected ? <strong>{connected}</strong> : <span className="muted">未接続</span>}</span>
      <ConnectorLink page={page}>接続で設定</ConnectorLink>
    </div>
  );
}

/**
 * 競合の分析の設定（仕様書 第36.18節）。自動で覚える数（既定 10。都心と山あい・業種で同業の数が違うため）と、地図の鍵（Google Cloud コンソールで作った API キー。鍵そのものは画面に出さない）。
 */
function CompetitorMapKeyFields({ settings, busy, onChanged }: { settings: CompetitorSettings; busy: boolean; onChanged: () => void }) {
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const save = () => {
    setWorking(true);
    api.admin.setCompetitorMapKey(key.trim()).then(() => { setKey(''); setError(null); onChanged(); })
      .catch((e) => setError(describeError(e, '預けられませんでした'))).finally(() => setWorking(false));
  };
  const remove = () => {
    if (!window.confirm('地図の鍵を外しますか。近くの同業を地図から探せなくなります（覚えた競合は消えません）')) return;
    setWorking(true);
    api.admin.removeCompetitorMapKey().then(() => { setError(null); onChanged(); })
      .catch((e) => setError(describeError(e, '外せませんでした'))).finally(() => setWorking(false));
  };
  const autoMax = competitorAutoMax(settings);
  const changeAutoMax = (n: number) => {
    setWorking(true);
    api.admin.setCompetitorAutoMax(n).then(() => { setError(null); onChanged(); })
      .catch((e) => setError(describeError(e, '変えられませんでした'))).finally(() => setWorking(false));
  };
  return (
    <div className="small ext-inventory">
      <div className="row wrap">
        <label className="row">自動で覚える数
          <select value={autoMax} disabled={busy || working} onChange={(e) => changeAutoMax(Number(e.target.value))} aria-label="自動で覚える競合の数">
            {Array.from({ length: COMPETITORS_AUTO_RANGE.max - COMPETITORS_AUTO_RANGE.min + 1 }, (_, i) => i + COMPETITORS_AUTO_RANGE.min).map((n) => <option key={n} value={n}>{n} 社</option>)}
          </select>
        </label>
        <span className="muted">（手で入れるのを含めて {competitorsMax(autoMax)} 社まで）</span>
      </div>
      <div className="row wrap">
        <label className="row">見回り
          <select value={competitorWatch(settings)} disabled={busy || working} aria-label="定期の見回りの間隔"
            onChange={(e) => {
              setWorking(true);
              api.admin.setCompetitorWatch(e.target.value as 'monthly' | 'weekly' | 'off').then(() => { setError(null); onChanged(); })
                .catch((err) => setError(describeError(err, '変えられませんでした'))).finally(() => setWorking(false));
            }}>
            {(['monthly', 'weekly', 'off'] as const).map((w) => <option key={w} value={w}>{COMPETITOR_WATCH_LABELS[w]}</option>)}
          </select>
        </label>
      </div>
      <CompetitorNotifyUsers settings={settings} disabled={busy || working} onChanged={onChanged} onError={setError} />
      <div className="row wrap">
        <span>地図の鍵: {settings.mapKey ? <strong>預けています</strong> : <span className="muted">預けていません</span>}</span>
        {settings.mapKey && <button className="btn ghost small" disabled={busy || working} onClick={remove}>外す</button>}
      </div>
      <div className="row wrap">
        <input type="password" value={key} autoComplete="off" placeholder="Google Cloud の API キー（AIza…）" aria-label="地図の鍵" onChange={(e) => setKey(e.target.value)} />
        <button className="btn small" disabled={busy || working || !key.trim()} onClick={save}>{working ? '確かめています…' : settings.mapKey ? '預け直す' : '預ける'}</button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * 競合の見回りの結果を、管理者のほかに届ける人（仕様書 第36.22節）。管理者は選ばなくても届くので並べない。
 * 利用範囲の外の人を選んでも届かない（サーバーが確かめる）。
 */
function CompetitorNotifyUsers({ settings, disabled, onChanged, onError }: {
  settings: CompetitorSettings; disabled: boolean; onChanged: () => void; onError: (m: string) => void;
}) {
  const [users, setUsers] = useState<{ id: string; name: string }[] | null>(null);
  useEffect(() => {
    api.admin.users()
      .then((r) => setUsers(r.items.filter((u) => u.status === 'active' && !u.roles.includes('admin')).map((u) => ({ id: u.id, name: u.displayName || u.email }))))
      .catch(() => setUsers([]));
  }, []);
  const chosen = settings.notifyUsers ?? [];
  const toggle = (id: string, on: boolean) => {
    const next = on ? [...chosen, id] : chosen.filter((x) => x !== id);
    api.admin.setCompetitorNotifyUsers(next).then(onChanged).catch((e) => onError(describeError(e, '変えられませんでした')));
  };
  if (!users) return null;
  return (
    <div className="row wrap">
      <span>見回りの結果を届ける人: 管理者{users.length ? 'と' : ''}</span>
      {users.map((u) => (
        <label key={u.id} className="check">
          <input type="checkbox" checked={chosen.includes(u.id)} disabled={disabled || (!chosen.includes(u.id) && chosen.length >= COMPETITORS_NOTIFY_MAX)}
            onChange={(e) => toggle(u.id, e.target.checked)} />{u.name}
        </label>
      ))}
    </div>
  );
}

/**
 * 拡張機能の会社ごとの設定（仕様書 第54.7.1節）。拡張機能が宣言した項目を出し、まとめて保存する。
 * 人・グループ・選択肢は選び、ほかは入れる。必須が空のあいだは拡張機能が動かない。値は秘書に頼んでも入れられる。
 */
function CompanySettingsFields({ id, busy, onChanged }: { id: string; busy: boolean; onChanged: () => void }) {
  const [data, setData] = useState<ExtCompanySettings | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    api.admin.extensionCompanySettings(id).then((r) => {
      setData(r);
      // フォルダはリンクで見せ、そのまま直せるようにする
      setDraft(Object.fromEntries(r.items.map((i) => [i.key, i.value === null ? '' : i.type === 'folder' ? (i.text ?? '') : String(i.value)])));
    }).catch((e) => setError(describeError(e, '読み込めませんでした')));
  }, [id]);
  useEffect(load, [load]);
  if (!data) return error ? <p className="error small">{error}</p> : null;
  const original = (key: string) => {
    const i = data.items.find((x) => x.key === key)!;
    return i.value === null ? '' : i.type === 'folder' ? (i.text ?? '') : String(i.value);
  };
  const changed = data.items.filter((i) => (draft[i.key] ?? '') !== original(i.key));
  const save = async () => {
    setSaving(true);
    try {
      await api.admin.setExtensionCompanySettings(id, Object.fromEntries(changed.map((i) => [i.key, draft[i.key] ?? ''])));
      setError(null); load(); onChanged();
    } finally { setSaving(false); }
  };
  const set = (key: string, v: string) => setDraft({ ...draft, [key]: v });
  return (
    <div className="small ext-inventory ext-company-settings">
      <strong>会社ごとの設定</strong>
      {data.missing.length > 0 && <p className="warn-msg">入るまで動きません: {data.missing.join('・')}</p>}
      {data.items.map((i) => {
        const v = draft[i.key] ?? '';
        const label = `${i.name}${i.required ? '（必須）' : ''}`;
        return (
          <label key={i.key} className="row wrap" title={i.hint}>
            <span>{label}</span>
            {i.type === 'person' ? (
              <select value={v} disabled={busy || saving} onChange={(e) => set(i.key, e.target.value)} aria-label={i.name}>
                <option value="">（未設定）</option>
                {data.choices.people.map((p) => <option key={p.id} value={p.id}>{p.name || p.email}</option>)}
              </select>
            ) : i.type === 'group' ? (
              <select value={v} disabled={busy || saving} onChange={(e) => set(i.key, e.target.value)} aria-label={i.name}>
                <option value="">（未設定）</option>
                {data.choices.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            ) : i.type === 'choice' ? (
              <select value={v} disabled={busy || saving} onChange={(e) => set(i.key, e.target.value)} aria-label={i.name}>
                <option value="">（未設定）</option>
                {(i.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            ) : (
              <input
                type={i.type === 'number' ? 'number' : i.type === 'email' ? 'email' : i.type === 'folder' ? 'url' : 'text'}
                value={v} disabled={busy || saving} aria-label={i.name} onChange={(e) => set(i.key, e.target.value)}
                placeholder={i.type === 'folder' ? 'https://drive.google.com/drive/folders/…' : undefined}
              />
            )}
          </label>
        );
      })}
      <div className="row"><SaveButton className="btn small" value={draft} saved={Object.fromEntries(data.items.map((i) => [i.key, original(i.key)]))} disabled={busy} run={save} /></div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * 契約の管理の設定（仕様書 第38.7節）。契約書の置き場（会社の Google ドライブのフォルダ）をつなぐ・つなぎ直す。
 * 入れたときに、入れた管理者のドライブに自動で作る。作れなかったときと、つないだ管理者が止まったときに使う。
 */
function ContractStorageFields({ settings, busy, onChanged }: { settings: ContractSettings; busy: boolean; onChanged: () => void }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connect = () => {
    setWorking(true);
    api.admin.connectContractStorage().then(() => { setError(null); onChanged(); })
      .catch((e) => setError(describeError(e, 'つなげませんでした'))).finally(() => setWorking(false));
  };
  return (
    <div className="small ext-inventory">
      <div className="row wrap">
        <span>契約書の置き場: {settings.storage ? <strong>{settings.storage.folderName}（Google ドライブ）</strong> : <span className="muted">つないでいません</span>}</span>
        <button className="btn ghost small" disabled={busy || working} onClick={connect}>{working ? 'つないでいます…' : settings.storage ? 'つなぎ直す' : 'つなぐ'}</button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** 販売の書類と受注の設定（仕様書 第42.13.1節）。メールに届いた注文書を受注に入れるか（人の受信箱を読むため既定は切り）。 */
function SalesDocsFields({ settings, busy, onChanged }: { settings: SalesDocsSettings; busy: boolean; onChanged: () => void }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (v: boolean) => {
    setWorking(true);
    api.admin.setSalesDocsMailIntake(v).then(() => { setError(null); onChanged(); })
      .catch((e) => setError(describeError(e, '保存できませんでした'))).finally(() => setWorking(false));
  };
  return (
    <div className="small ext-inventory">
      <label className="check"><input type="checkbox" checked={settings.mailIntake} disabled={busy || working} onChange={(e) => toggle(e.target.checked)} />メールに届いた注文書を受注に入れる</label>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * 顧客管理の設定（仕様書 第60.18.8節・第60.19.5節）。営業の責任者を選び、お客様に満足度を聞くかを決める。責任者を選ばなければ会社の管理者が受け持つ。
 * 顧客管理を使えない人を選ぶと、サーバーが理由を返す。
 */
function CrmFields({ managers, survey, busy, onChanged }: { managers: string[]; survey: boolean; busy: boolean; onChanged: () => void }) {
  const [users, setUsers] = useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.admin.users().then((r) => setUsers(r.items.filter((u) => u.status === 'active').map((u) => ({ id: u.id, name: u.displayName || u.email })))).catch((e) => setError(describeError(e, '利用者を読めませんでした')));
  }, []);
  const chosen = managers.filter((id) => !users || users.some((u) => u.id === id));
  const toggle = (id: string, on: boolean) => {
    api.admin.setCrmManagers(on ? [...chosen, id] : chosen.filter((x) => x !== id)).then(() => { setError(null); onChanged(); }).catch((e) => setError(describeError(e, '変えられませんでした')));
  };
  const ask = (on: boolean) => {
    api.admin.setCrmSurvey(on).then(() => { setError(null); onChanged(); }).catch((e) => setError(describeError(e, '変えられませんでした')));
  };
  return (
    <div className="small ext-inventory">
      <div className="row wrap">
        <span>営業の責任者: {users && chosen.length === 0 && <span className="muted">会社の管理者</span>}</span>
        {users?.map((u) => (
          <label key={u.id} className="check">
            <input type="checkbox" checked={chosen.includes(u.id)} disabled={busy || (!chosen.includes(u.id) && chosen.length >= CRM_MANAGERS_MAX)} onChange={(e) => toggle(u.id, e.target.checked)} />{u.name}
          </label>
        ))}
      </div>
      <label className="check"><input type="checkbox" checked={survey} disabled={busy} onChange={(e) => ask(e.target.checked)} />お客様に満足度を聞く</label>
      {error && <p className="error">{error}</p>}
      <CrmMove />
    </div>
  );
}

/** 意思決定支援の設定（国の統計と、お題に書かれた公開のページを材料にするか。仕様書 第43.20.9節）。 */
function DecisionFields({ publicData, busy, onChanged }: { publicData: boolean; busy: boolean; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const use = (on: boolean) => {
    api.admin.setDecisionPublicData(on).then(() => { setError(null); onChanged(); }).catch((e) => setError(describeError(e, '変えられませんでした')));
  };
  return (
    <div className="small ext-inventory">
      <label className="check"><input type="checkbox" checked={publicData} disabled={busy} onChange={(e) => use(e.target.checked)} />国の統計と、お題に書かれた公開のページを使う</label>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** 画像と動画の作成の設定: 月に描ける絵の数と、AI の動画の秒数（仕様書 第64.10節）。欄を離れたときに保存する。 */
function MediaStudioFields({ limits, busy, onChanged }: { limits: { monthlyImages: number; monthlyVideoSeconds: number }; busy: boolean; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const save = (k: keyof typeof limits, n: number) => {
    if (n === limits[k]) return;
    api.admin.setMediaLimits({ [k]: n }).then(() => { setError(null); onChanged(); }).catch((e) => setError(describeError(e, '変えられませんでした')));
  };
  return (
    <div className="small ext-inventory">
      <label className="row">AI の絵の上限
        <input key={limits.monthlyImages} type="number" min={0} max={MEDIA_LIMITS.monthlyImagesMax} step={10} defaultValue={limits.monthlyImages} disabled={busy} style={{ width: '6em' }} onBlur={(e) => save('monthlyImages', Number(e.target.value))} />枚／月
      </label>
      <label className="row">AI の動画の上限（コラムの動画を含む）
        <input key={limits.monthlyVideoSeconds} type="number" min={0} max={MEDIA_LIMITS.monthlyVideoSecondsMax} step={10} defaultValue={limits.monthlyVideoSeconds} disabled={busy} style={{ width: '6em' }} onBlur={(e) => save('monthlyVideoSeconds', Number(e.target.value))} />秒／月
      </label>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

const IMPORT_STATE: Record<CrmImportState, string> = { queued: '待っています', running: '取り込んでいます…', done: '取り込みました', failed: '取り込めませんでした', undo_queued: '取り消しています…', undoing: '取り消しています…', undone: '取り消しました' };
const importing = (i: Pick<CrmImport, 'state'>) => ['queued', 'running', 'undo_queued', 'undoing'].includes(i.state);

/** ほかの CRM からの取り込みと、書き出し（仕様書 第60.19.2節・第60.19.3節）。取り込みは後ろで進むので、動いている間だけ読み直す。 */
function CrmMove() {
  const [items, setItems] = useState<(CrmImport & { lines: string[] })[]>([]);
  const [working, setWorking] = useState<'import' | 'csv' | 'xlsx' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leftOut, setLeftOut] = useState(0);
  const load = useCallback(() => api.crm.imports().then((r) => setItems(r.items)).catch((e) => setError(describeError(e, '取り込みの様子を読めませんでした'))), []);
  useEffect(() => { void load(); }, [load]);
  const moving = items.some(importing);
  useEffect(() => {
    if (!moving) return undefined;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [moving, load]);
  const run = (kind: 'import' | 'csv' | 'xlsx', what: () => Promise<unknown>, failed: string) => {
    setWorking(kind);
    setError(null);
    what().catch((e) => setError(describeError(e, failed))).finally(() => setWorking(null));
  };
  const pick = (files: File[]) => run('import', () => api.crm.startImport(files).then(load), '取り込めませんでした');
  const save = (format: 'csv' | 'xlsx') => run(format, () => api.crm.exportTables(format).then(setLeftOut), '書き出せませんでした');
  const undo = (id: string) => {
    if (!window.confirm('この取り込みを取り消しますか。取り込んだ後に使い始めたお客様と、人が直した値は残ります')) return;
    run('import', () => api.crm.undoImport(id).then(load), '取り消せませんでした');
  };
  return (
    <>
      <div className="row wrap">
        <span>ほかの CRM から:</span>
        <label className={`btn ghost small exp-pick${working ? ' is-busy' : ''}`}>{working === 'import' ? '送っています…' : '取り込む'}
          <input type="file" accept=".csv,.tsv,.txt,.xlsx,.zip" multiple disabled={!!working} aria-label="ほかの CRM の表を取り込む" onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; if (f.length) pick(f); }} />
        </label>
        <span>お客様の記録:</span>
        <button className="btn ghost small" disabled={!!working} onClick={() => save('xlsx')}>{working === 'xlsx' ? '書き出しています…' : 'Excel で書き出す'}</button>
        <button className="btn ghost small" disabled={!!working} onClick={() => save('csv')}>{working === 'csv' ? '書き出しています…' : 'CSV で書き出す'}</button>
        {leftOut > 0 && <span className="muted">あなたが見られないお客様 {leftOut} 件を除きました</span>}
      </div>
      {error && <p className="error">{error}</p>}
      {items.slice(0, 5).map((i) => (
        <details key={i.id} className="crm-import" open={i.id === items[0]?.id && !importing(i) && i.state !== 'undone'}>
          <summary>{new Date(i.createdAt).toLocaleDateString('ja-JP')}・{i.files[0]?.name}{i.files.length > 1 ? ` ほか ${i.files.length - 1} つ` : ''}・{IMPORT_STATE[i.state]}</summary>
          {!importing(i) && (
            <>
              <ul>{i.lines.map((l) => <li key={l}>{l}</li>)}</ul>
              {i.state !== 'undone' && !!i.report?.problems.length && (
                <details>
                  <summary>読めなかった所{i.report.problemCount > i.report.problems.length ? `（はじめの ${i.report.problems.length} 件）` : ''}</summary>
                  <ul>{i.report.problems.map((p, n) => <li key={n}>{p.table} の {p.row} 行目: {p.reason}</li>)}</ul>
                </details>
              )}
              {i.state === 'undone' && !!i.undoReport?.kept.length && (
                <details>
                  <summary>残したもの</summary>
                  <ul>{i.undoReport.kept.map((k, n) => <li key={n}>{CRM_IMPORT_KIND_LABELS[k.kind]}「{k.name}」: {k.reason}</li>)}</ul>
                </details>
              )}
              {i.canUndo && <button className="link" disabled={!!working} onClick={() => undo(i.id)}>取り消す</button>}
            </>
          )}
        </details>
      ))}
    </>
  );
}

/** 会員とポイントの設定（仕様書 第40.4節）。来店のポイント・購入の率・有効期限と、LINE の会員証（LIFF）。 */
function MemberFields({ settings, busy, onChanged }: { settings: MemberSettings; busy: boolean; onChanged: () => void }) {
  const saved = {
    visitPoints: String(settings.visitPoints), yenPerPoint: String(settings.yenPerPoint), expiryDays: String(settings.expiryDays),
    liffId: settings.liffId, lineLoginChannelId: settings.lineLoginChannelId,
  };
  const [v, setV] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const save = () => api.members.saveSettings({
    visitPoints: Number(v.visitPoints), yenPerPoint: Number(v.yenPerPoint), expiryDays: Number(v.expiryDays), liffId: v.liffId.trim(), lineLoginChannelId: v.lineLoginChannelId.trim(),
  }).then(() => { setError(null); onChanged(); });
  return (
    <div className="small ext-inventory">
      <div className="row wrap">
        <label>来店のポイント <input type="number" min={0} max={100} value={v.visitPoints} onChange={(e) => setV({ ...v, visitPoints: e.target.value })} /></label>
        <label>何円で 1 ポイント <input type="number" min={1} value={v.yenPerPoint} onChange={(e) => setV({ ...v, yenPerPoint: e.target.value })} /></label>
        <label>有効期限（日） <input type="number" min={30} max={3650} value={v.expiryDays} onChange={(e) => setV({ ...v, expiryDays: e.target.value })} /></label>
      </div>
      <div className="row wrap">
        <label>LINE の LIFF ID <input value={v.liffId} placeholder="1234567890-AbCdEfGh" onChange={(e) => setV({ ...v, liffId: e.target.value })} /></label>
        <label>LINE ログインのチャネル ID <input value={v.lineLoginChannelId} inputMode="numeric" onChange={(e) => setV({ ...v, lineLoginChannelId: e.target.value })} /></label>
        <SaveButton className="btn ghost small" value={v} saved={saved} disabled={busy} run={save} />
      </div>
      <p className="muted">LIFF のエンドポイント URL: <code>{`${location.origin}/v1/member-card/line`}</code></p>
      <div className="row wrap">
        {/* サイネージに特典を流す（第40.19節。サイネージを使っている会社だけ流れる） */}
        <label className="check"><input type="checkbox" checked={!!settings.signage} disabled={busy}
          onChange={(e) => void api.members.saveSettings({ signage: e.target.checked }).then(() => { setError(null); onChanged(); }).catch((err) => setError(describeError(err, '保存できませんでした')))} />サイネージに特典を流す</label>
        <span className="muted">
          ランク: {settings.rankGold != null && settings.rankSilver != null ? `直近 1 年の来店 ゴールド ${settings.rankGold} 回・シルバー ${settings.rankSilver} 回` : '来店のある会員が 10 人になったら決めます'}
          {settings.rankAuto === false ? '（固定）' : '（毎月自動）'}
        </span>
        {settings.rankAuto === false && <button className="link small" disabled={busy}
          onClick={() => void api.members.saveSettings({ rankAuto: true }).then(() => { setError(null); onChanged(); }).catch((err) => setError(describeError(err, '保存できませんでした')))}>自動に戻す</button>}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** 補助金・助成金の案内の設定（仕様書 第39.3節）。会社の関心（一言）と、AI がまとめた業種が違うときの直し。 */
function SubsidyFields({ settings, busy, onChanged }: { settings: { interest: string; industry: string; profile: { industry: string } | null }; busy: boolean; onChanged: () => void }) {
  const [interest, setInterest] = useState(settings.interest);
  const [industry, setIndustry] = useState(settings.industry || settings.profile?.industry || '');
  const save = () => api.subsidies.saveSettings({ interest, industry }).then(onChanged);
  return (
    <div className="small ext-inventory">
      <div className="row wrap">
        <label>会社の関心 <input value={interest} maxLength={100} placeholder="IT の導入・人の採用など" onChange={(e) => setInterest(e.target.value)} /></label>
        <label>業種 <input value={industry} maxLength={60} placeholder="空なら AI がまとめます" onChange={(e) => setIndustry(e.target.value)} /></label>
        <SaveButton className="btn ghost small" value={{ interest, industry }} saved={{ interest: settings.interest, industry: settings.industry || settings.profile?.industry || '' }} disabled={busy} run={save} />
      </div>
    </div>
  );
}

/**
 * お知らせの作成の設定（仕様書 第35.4節）。Web サイト（WordPress）に公開まで行うか下書きまでか、お知らせを入れるカテゴリー。
 * WordPress・LINE・サイネージの画面は、ほかの拡張でつないだものを使う（同じ接続を 2 度預けさせない）。
 */
/** コラムを入れる WordPress の記事の種類（第45.20.2節）。M2Office が選んだものを出し、違えば選び直す。 */
function ColumnTypeField({ busy, onSave }: { busy: boolean; onSave: (v: string) => void }) {
  const [types, setTypes] = useState<{ types: { restBase: string; name: string; column: boolean }[]; current: string; auto: boolean } | null>(null);
  const load = () => { api.admin.columnWebTypes().then(setTypes).catch(() => setTypes(null)); };
  useEffect(load, []);
  if (!types || types.types.length < 2) return null;
  return (
    <label className="row">入れる種類
      <select value={types.auto ? '' : types.current} disabled={busy} aria-label="コラムを入れる WordPress の記事の種類" onChange={(e) => { onSave(e.target.value); setTimeout(load, 500); }}>
        <option value="">{`自動（${types.types.find((t) => t.restBase === types.current)?.name ?? types.current}）`}</option>
        {types.types.map((t) => <option key={t.restBase} value={t.restBase}>{`${t.name}（${t.restBase}）`}</option>)}
      </select>
    </label>
  );
}

/** コラムを入れる WordPress のカテゴリー（第45.20.2節）。離れたときに保存する。 */
function ColumnCategoryField({ value, busy, onSave }: { value: string; busy: boolean; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  return (
    <label className="row">カテゴリー
      <input value={v} maxLength={40} disabled={busy} placeholder="付けない" aria-label="コラムの WordPress のカテゴリー" onChange={(e) => setV(e.target.value)}
        onBlur={() => { if (v.trim() !== value) onSave(v.trim()); }} />
    </label>
  );
}

function AnnouncementFields({ settings, busy, onChanged }: { settings: AnnouncementSettings; busy: boolean; onChanged: () => void }) {
  const [category, setCategory] = useState(settings.webCategory);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  // 流す画面（サイネージの画面。既定はすべて。第35.17節）
  const [screens, setScreens] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { api.admin.announcementScreens().then((r) => setScreens(r.screens)).catch(() => setScreens([])); }, []);
  const chosen = settings.screens ?? screens.map((s) => s.id);
  const toggle = (id: string, on: boolean) => {
    const next = on ? [...new Set([...chosen, id])] : chosen.filter((x) => x !== id);
    // すべて選んだら「すべて」（あとで足した画面にも流す）に戻す
    save({ screens: screens.every((s) => next.includes(s.id)) ? null : next });
  };
  // お知らせを入れる記事の種類（第45.20節）。M2Office が選んだものを出し、違えば選び直す
  const [types, setTypes] = useState<{ types: { restBase: string; name: string; news: boolean }[]; current: string; auto: boolean } | null>(null);
  useEffect(() => { api.admin.announcementWebTypes().then(setTypes).catch(() => setTypes(null)); }, []);
  const save = (patch: Partial<{ webPublish: 'publish' | 'draft'; webCategory: string; webPostType: string; screens: string[] | null }>) => {
    setWorking(true);
    api.admin.setAnnouncementSettings(patch).then(() => {
      setError(null); onChanged();
      if (patch.webPostType !== undefined) api.admin.announcementWebTypes().then(setTypes).catch(() => undefined);
    })
      .catch((e) => setError(describeError(e, '変えられませんでした'))).finally(() => setWorking(false));
  };
  return (
    <div className="small ext-inventory">
      <div className="row wrap">
        <label className="row">Web サイト
          <select value={settings.webPublish} disabled={busy || working} aria-label="Web サイトの出し方" onChange={(e) => save({ webPublish: e.target.value as 'publish' | 'draft' })}>
            <option value="publish">承認の後に公開まで</option>
            <option value="draft">下書きまで</option>
          </select>
        </label>
        {types && types.types.length > 0 && (
          <label className="row">入れる種類
            <select value={types.auto ? '' : types.current} disabled={busy || working} aria-label="お知らせを入れる WordPress の記事の種類" onChange={(e) => save({ webPostType: e.target.value })}>
              <option value="">{`自動${types.current ? `（${types.types.find((t) => t.restBase === types.current)?.name ?? types.current}）` : ''}`}</option>
              {types.types.map((t) => <option key={t.restBase} value={t.restBase}>{`${t.name}（${t.restBase}）`}</option>)}
            </select>
          </label>
        )}
        <label className="row">カテゴリー
          <input value={category} maxLength={40} disabled={busy || working} aria-label="WordPress のカテゴリー" onChange={(e) => setCategory(e.target.value)}
            onBlur={() => { if (category.trim() !== settings.webCategory) save({ webCategory: category.trim() }); }} />
        </label>
      </div>
      {screens.length > 1 && (
        <div className="row wrap">
          <span>流す画面</span>
          {screens.map((s) => (
            <label key={s.id} className="row">
              <input type="checkbox" checked={chosen.includes(s.id)} disabled={busy || working || (chosen.length === 1 && chosen.includes(s.id))}
                onChange={(e) => toggle(s.id, e.target.checked)} />{s.name}
            </label>
          ))}
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * コラムの貼るだけのページ（第32.10節・第32.18.4節）。WordPress につないでいない会社だけに出す。入れると鍵の URL を作り、ページ・埋め込みの文・RSS を出す。
 */
function ColumnPageFields({ settings, busy, onChanged }: { settings: WebColumnSettings; busy: boolean; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const url = settings.pastePage ? `${location.origin}/v1/public/columns/${settings.pastePage.key}` : null;
  const toggle = (on: boolean) => {
    if (!on && !window.confirm('貼るだけのページを止めますか。貼ってあるページは見られなくなります（コラムは消えません）')) return;
    (on ? api.admin.enableColumnPage() : api.admin.disableColumnPage()).then(() => { setError(null); onChanged(); }).catch((e) => setError(describeError(e, '変えられませんでした')));
  };
  const embed = url ? `<iframe src="${url}" style="width:100%;min-height:800px;border:0" title="コラム"></iframe>` : '';
  return (
    <div className="row wrap">
      <label className="check"><input type="checkbox" checked={!!settings.pastePage} disabled={busy} onChange={(e) => toggle(e.target.checked)} /> 貼るだけのページ</label>
      {url && (
        <>
          <a href={url} target="_blank" rel="noreferrer">ページを開く</a>
          <button className="btn ghost small" onClick={() => void copyText(embed).then((ok) => setCopied(ok))}>{copied ? 'コピーしました' : '埋め込みの文をコピー'}</button>
          <a href={`${url}.rss`} target="_blank" rel="noreferrer">RSS</a>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function WebColumnsFields({ settings, usage, busy, onChanged }: { settings: WebColumnSettings; usage: { used: number; limit: number } | null; busy: boolean; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown, text: string) => setError(describeError(e, text));
  const save = (patch: Partial<Omit<WebColumnSettings, 'enabled' | 'wordpress'>>) =>
    void api.admin.setWebColumnSettings(patch).then(() => { setError(null); onChanged(); }).catch((e) => fail(e, '保存できませんでした'));
  const topics = settings.topics.join('\n');
  return (
    <div className="small ext-inventory ext-columns">
      <div className="row wrap">
        <label>業種 <select value={settings.industry} disabled={busy} onChange={(e) => save({ industry: e.target.value })}>
          {COLUMN_INDUSTRIES.map((i) => <option key={i.code} value={i.code}>{i.name}</option>)}
        </select></label>
        {/* 当てる表現の決まり（AI が選ぶ。違っていれば秘書に頼んで直す。第32.18.3節） */}
        <span className="muted">表現の決まり: {['景品表示法', ...settings.rules.map((r) => COLUMN_RULE_SET_LABELS[r])].join('・')}{settings.rulesBy === 'person' ? '（秘書で直した）' : ''}</span>
        <label className="check"><input type="checkbox" checked={settings.aiNotice} disabled={busy} onChange={(e) => save({ aiNotice: e.target.checked })} /> AI が書いたことを記事の末尾に入れる</label>
        {/* コラムを入れる WordPress のカテゴリー（第45.20.2節。空なら付けない） */}
        <ColumnTypeField busy={busy} onSave={(wpPostType) => save({ wpPostType })} />
        <ColumnCategoryField value={settings.wpCategory ?? 'コラム'} busy={busy} onSave={(wpCategory) => save({ wpCategory })} />
        {/* カバー画像の背景を生成 AI で描く（第32.7.1節。既定は切り）。今月の枚数と上限を添える */}
        <label className="check"><input type="checkbox" checked={settings.aiIllustration} disabled={busy} onChange={(e) => save({ aiIllustration: e.target.checked })} /> AI で挿絵を描く</label>
        {settings.aiIllustration && usage && <span className="muted">今月 {usage.used} / {usage.limit} 枚</span>}
      </div>
      <label className="ext-columns-wide">読み手 <input key={settings.audience} defaultValue={settings.audience} maxLength={200} disabled={busy} placeholder="市内の子育て世帯"
        onBlur={(e) => { const v = e.target.value.trim(); if (v !== settings.audience) save({ audience: v }); }} /></label>
      <label className="ext-columns-wide">分野 <textarea key={topics} rows={3} defaultValue={topics} disabled={busy} placeholder={'1 行に 1 つ'}
        onBlur={(e) => { const v = e.target.value.split('\n').map((t) => t.trim()).filter(Boolean); if (v.join('\n') !== topics) save({ topics: v }); }} /></label>
      <div className="row wrap">
        <label>監修者 <input key={`n${settings.supervisor?.name ?? ''}`} defaultValue={settings.supervisor?.name ?? ''} maxLength={60} disabled={busy} placeholder="名前" aria-label="監修者の名前"
          onBlur={(e) => { const name = e.target.value.trim(); if (name !== (settings.supervisor?.name ?? '')) save({ supervisor: name ? { name, title: settings.supervisor?.title ?? '' } : null }); }} /></label>
        <input key={`t${settings.supervisor?.title ?? ''}`} defaultValue={settings.supervisor?.title ?? ''} maxLength={60} disabled={busy || !settings.supervisor} placeholder="肩書" aria-label="監修者の肩書"
          onBlur={(e) => { const title = e.target.value.trim(); if (settings.supervisor && title !== settings.supervisor.title) save({ supervisor: { ...settings.supervisor, title } }); }} />
      </div>
      {/* 予定表（月の本数と曜日。第32.18.4節）。決めると、公開の 7 日前に下書きを先回りで用意する */}
      <div className="row wrap">
        <label>予定表 <select value={settings.plan ? String(settings.plan.perMonth) : ''} disabled={busy} aria-label="月の本数"
          onChange={(e) => save({ plan: e.target.value ? { perMonth: Number(e.target.value) as ColumnPlanFrequency, weekday: settings.plan?.weekday ?? 3 } : null })}>
          <option value="">作らない</option>
          {([1, 2, 4] as const).map((n) => <option key={n} value={n}>{COLUMN_PLAN_FREQUENCY_LABELS[n]}</option>)}
        </select></label>
        {settings.plan && (
          <select value={settings.plan.weekday} disabled={busy} aria-label="曜日" onChange={(e) => save({ plan: { ...settings.plan!, weekday: Number(e.target.value) } })}>
            {[...'日月火水木金土'].map((d, i) => <option key={d} value={i}>{d}曜日</option>)}
          </select>
        )}
      </div>
      {!settings.wordpress && <ColumnPageFields settings={settings} busy={busy} onChanged={onChanged} />}
      {/* 入れるサイトは使う人ごと（個人設定の既定のサイト。仕様書 第47.6節）。特定のサイトを出さず、接続の場所だけを示す */}
      <div className="row wrap"><span>更新サイト</span><ConnectorLink page="wordpress">接続で設定</ConnectorLink></div>
      <ColumnBgmFields onError={(m) => setError(m)} />
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/**
 * 会社の曲（ナレーション付きスライドの BGM。仕様書 第32.18.6節 段 3）。会社が使う権利を持つ MP3・WAV（1 曲 5 MB・5 分まで、10 曲まで）。
 * 長さはブラウザで調べてから送る。
 */
function ColumnBgmFields({ onError }: { onError: (m: string) => void }) {
  const [tracks, setTracks] = useState<ColumnBgmTrack[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const reload = () => { api.admin.columnBgm().then((r) => setTracks(r.tracks)).catch(() => undefined); };
  useEffect(reload, []);
  const add = async (f: File) => {
    const url = URL.createObjectURL(f);
    const ms = await new Promise<number>((res) => { const a = new Audio(); a.preload = 'metadata'; a.onloadedmetadata = () => res(a.duration * 1000); a.onerror = () => res(0); a.src = url; });
    URL.revokeObjectURL(url);
    api.admin.addColumnBgm(f, f.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 40), ms).then(reload).catch((e) => onError(describeError(e, '入れられませんでした')));
  };
  return (
    <div className="row wrap">
      <span>ナレーションの BGM（会社の曲）</span>
      {tracks.map((t) => (
        <span key={t.id} className="ext-chip">{t.name}（{Math.round(t.durationMs / 1000)} 秒）
          <button className="link danger small" onClick={() => void api.admin.deleteColumnBgm(t.id).then(reload).catch((e) => onError(describeError(e, '削除できませんでした')))} aria-label={`${t.name}を削除`}>削除</button>
        </span>
      ))}
      <button className="btn ghost small" title="会社が使う権利を持つ曲だけを入れてください（MP3・WAV、5 MB・5 分まで）" onClick={() => file.current?.click()}>曲を追加</button>
      <input ref={file} type="file" accept="audio/mpeg,audio/wav,.mp3,.wav" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void add(f); }} />
    </div>
  );
}

/**
 * JAN から商品名を引く Yahoo!ショッピングの Client ID（第29.11.3節）。入れたものは末尾だけを出し、入れ直す・削除できる。
 */
function YahooClientIdField({ current, busy, onChanged }: { current: string; busy: boolean; onChanged: () => void }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = (yahooClientId: string) => {
    setError(null);
    api.admin.setInventorySettings({ yahooClientId }).then(() => { setDraft(''); onChanged(); }).catch((e) => setError(describeError(e, '保存できませんでした')));
  };
  return (
    <div className="row wrap">
      <label>JAN 検索（Yahoo!ショッピングの Client ID）
        <input className="mono" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={current ? `設定済み（${current}）` : 'Client ID'} autoComplete="off" spellCheck={false} />
      </label>
      <button className="btn small" disabled={busy || !draft.trim()} onClick={() => save(draft.trim())}>{current ? '入れ直す' : '保存'}</button>
      {current && <button className="btn ghost small danger" disabled={busy} onClick={() => save('')}>削除</button>}
      {error && <span className="error small">{error}</span>}
    </div>
  );
}

function InventoryFields({ settings, busy, onChanged }: { settings: InventorySettings; busy: boolean; onChanged: () => void }) {
  const [low, setLow] = useState(String(settings.lowDefault));
  const [lead, setLead] = useState(String(settings.leadDaysDefault));
  const save = (patch: Partial<InventorySettings>) => void api.admin.setInventorySettings(patch).then(onChanged);
  const saveNumber = (v: string, key: 'lowDefault' | 'leadDaysDefault', current: number) => {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0 && n !== current) save({ [key]: n });
  };
  return (
    <div className="small ext-inventory">
      <div className="row wrap">
        {INVENTORY_FEATURES.filter((f) => INVENTORY_READY.includes(f.id)).map((f) => (
          <label key={f.id} className="check">
            <input type="checkbox" checked={settings.features[f.id]} disabled={busy}
              onChange={(e) => save({ features: { ...settings.features, [f.id]: e.target.checked } })} />
            {f.label}
          </label>
        ))}
      </div>
      <div className="row wrap">
        <label>品薄の目安 <input type="number" min={0} className="num" value={low} onChange={(e) => setLow(e.target.value)}
          onBlur={() => saveNumber(low, 'lowDefault', settings.lowDefault)} /></label>
        <label>入荷日数 <input type="number" min={0} className="num" value={lead} onChange={(e) => setLead(e.target.value)}
          onBlur={() => saveNumber(lead, 'leadDaysDefault', settings.leadDaysDefault)} /> 日</label>
      </div>
      <YahooClientIdField current={settings.yahooClientId ?? ''} busy={busy} onChanged={onChanged} />
      {settings.features.reserve && <BookingSources />}
    </div>
  );
}

/** 都道府県（健康保険の料率の区分。協会けんぽは都道府県ごと）。 */
const PREFECTURES = ['北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県', '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県',
  '鳥取県', '島根県', '岡山県', '広島県', '山口県', '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県'];

/** 曜日（0=日曜）。 */
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

/** 締め日・支払日の選び（31 は末日）。 */
const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);
const dayLabel = (d: number) => (d === 31 ? '末日' : `${d} 日`);

/** 割増率の欄（設定の名前・画面の名前・法定の下限 %）。下限より下はサーバーが断る（第30.10.1節）。 */
const PREMIUMS: [keyof HrSettings['payroll']['premiums'], string, number][] = [
  ['overtime', '時間外', 25], ['over60', '月 60 時間超', 50], ['night', '深夜', 25], ['holiday', '休日', 35],
];

/**
 * 手当の扱い（仕様書 第30.10.1節）。雇用条件に入っている手当を並べ、割増の単価の基礎に入れるか・所得税の対象かを手当ごとに直す。
 * 設定していない手当は名前から決めた扱い。直した手当は会社の設定に残り、「戻す」で名前から決めた扱いに戻る。
 */
function HrAllowances({ settings, busy, save }: { settings: HrSettings; busy: boolean; save: (patch: Partial<HrSettings>) => void }) {
  const [items, setItems] = useState<{ name: string; premiumBase: boolean; taxable: boolean; set: boolean }[] | null>(null);
  const rules = settings.payroll.items;
  useEffect(() => { api.admin.hrAllowances().then((r) => setItems(r.items)).catch(() => setItems([])); }, [rules]);
  if (!items || items.length === 0) return null;
  const put = (name: string, patch: { premiumBase?: boolean; taxable?: boolean } | null) => {
    const cur = items.find((x) => x.name === name)!;
    const rest = rules.filter((r) => r.name !== name);
    save({ payroll: { ...settings.payroll, items: patch ? [...rest, { name, premiumBase: patch.premiumBase ?? cur.premiumBase, taxable: patch.taxable ?? cur.taxable }] : rest } });
  };
  return (
    <table className="table hr-allowances">
      <thead><tr><th>手当</th><th>割増の基礎に入れる</th><th>所得税の対象</th><th /></tr></thead>
      <tbody>
        {items.map((x) => (
          <tr key={x.name}>
            <td>{x.name}</td>
            <td><input type="checkbox" checked={x.premiumBase} disabled={busy} onChange={(e) => put(x.name, { premiumBase: e.target.checked })} aria-label={`${x.name}を割増の基礎に入れる`} /></td>
            <td><input type="checkbox" checked={x.taxable} disabled={busy} onChange={(e) => put(x.name, { taxable: e.target.checked })} aria-label={`${x.name}を所得税の対象にする`} /></td>
            <td>{x.set && <button className="link small" disabled={busy} onClick={() => put(x.name, null)}>名前から決めた扱いに戻す</button>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * 人事・給与の会社の設定（仕様書 第30.8.1節）。事業所・保険・締めと支払・手続き・勤怠と休暇・給与の計算・振込元。すぐに反映する。
 *
 * @remarks 説明文は出さない（原則 u11）。何の設定かは秘書に聞けばよい
 */
function HrFields({ settings, busy, onChanged }: { settings: HrSettings; busy: boolean; onChanged: () => void }) {
  const [industries, setIndustries] = useState<{ code: string; category: string; name: string; rate: number }[]>([]);
  useEffect(() => { api.admin.hrLaborIndustries().then((r) => setIndustries(r.industries)).catch(() => setIndustries([])); }, []);
  const [name, setName] = useState(settings.office.name);
  const [address, setAddress] = useState(settings.office.address);
  const [error, setError] = useState<string | null>(null);
  const save = (patch: Partial<HrSettings>) => {
    setError(null);
    void api.admin.setHrSettings(patch).then(onChanged).catch((e) => setError(describeError(e, '保存できませんでした')));
  };
  return (
    <div className="small ext-inventory">
      {error && <p className="error">{error}</p>}
      <HrProposal settings={settings} onApply={save} />
      <div className="row wrap">
        <label>事業所 <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name !== settings.office.name && save({ office: { ...settings.office, name } })} /></label>
        <label>所在地 <input value={address} onChange={(e) => setAddress(e.target.value)} onBlur={() => address !== settings.office.address && save({ office: { ...settings.office, address } })} /></label>
        <select value={settings.office.form} disabled={busy} onChange={(e) => save({ office: { ...settings.office, form: e.target.value as HrSettings['office']['form'] } })} aria-label="事業の形態">
          <option value="corporation">法人</option><option value="sole">個人事業</option>
        </select>
      </div>
      <div className="row wrap">
        <select value={settings.health.kind} disabled={busy} onChange={(e) => save({ health: { ...settings.health, kind: e.target.value as HrSettings['health']['kind'] } })} aria-label="健康保険">
          <option value="kyokai">協会けんぽ</option><option value="kumiai">健康保険組合</option><option value="kokuho-kumiai">国民健康保険組合</option><option value="none">加入なし</option>
        </select>
        <select value={settings.health.prefecture} disabled={busy} onChange={(e) => save({ health: { ...settings.health, prefecture: e.target.value } })} aria-label="都道府県">
          <option value="">都道府県</option>
          {PREFECTURES.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <select value={settings.socialApply} disabled={busy} onChange={(e) => save({ socialApply: e.target.value as HrSettings['socialApply'] })} aria-label="社会保険の適用">
          <option value="mandatory">社会保険: 強制適用</option><option value="voluntary">社会保険: 任意適用</option><option value="none">社会保険: 適用なし</option>
        </select>
      </div>
      <div className="row wrap">
        <label>締め日 <select value={settings.pay.closingDay} disabled={busy} onChange={(e) => save({ pay: { ...settings.pay, closingDay: Number(e.target.value) } })}>
          {DAYS.map((d) => <option key={d} value={d}>{dayLabel(d)}</option>)}
        </select></label>
        <label>支払日 <select value={settings.pay.payMonth} disabled={busy} onChange={(e) => save({ pay: { ...settings.pay, payMonth: e.target.value as 'same' | 'next' } })}>
          <option value="same">当月</option><option value="next">翌月</option>
        </select> <select value={settings.pay.payDay} disabled={busy} onChange={(e) => save({ pay: { ...settings.pay, payDay: Number(e.target.value) } })}>
          {DAYS.map((d) => <option key={d} value={d}>{dayLabel(d)}</option>)}
        </select></label>
        <select value={settings.procedures} disabled={busy} onChange={(e) => save({ procedures: e.target.value as HrSettings['procedures'] })} aria-label="保険の手続き">
          <option value="self">保険の手続き: 自社</option><option value="sharoushi">保険の手続き: 社会保険労務士に依頼</option>
        </select>
      </div>
      <div className="row wrap">
        <span>所定の労働日</span>
        {WEEK.map((w, i) => (
          <label key={w} className="check">
            <input type="checkbox" checked={settings.work.weekdays.includes(i)} disabled={busy}
              onChange={(e) => save({ work: { ...settings.work, weekdays: e.target.checked ? [...settings.work.weekdays, i] : settings.work.weekdays.filter((x) => x !== i) } })} />{w}
          </label>
        ))}
        <label className="check"><input type="checkbox" checked={settings.work.nationalHolidays} disabled={busy}
          onChange={(e) => save({ work: { ...settings.work, nationalHolidays: e.target.checked } })} /> 祝日を休みにする</label>
        <label>法定休日 <select value={settings.work.legalHoliday} disabled={busy} onChange={(e) => save({ work: { ...settings.work, legalHoliday: Number(e.target.value) } })}>
          {WEEK.map((w, i) => <option key={w} value={i}>{w}曜</option>)}
        </select></label>
      </div>
      <div className="row wrap">
        <label className="check"><input type="checkbox" checked={settings.agreement.enabled} disabled={busy} onChange={(e) => save({ agreement: { ...settings.agreement, enabled: e.target.checked } })} /> 36 協定</label>
        {settings.agreement.enabled && (
          <>
            <label>月 <input type="number" min={1} max={100} className="num" defaultValue={settings.agreement.monthly}
              onBlur={(e) => Number(e.target.value) !== settings.agreement.monthly && save({ agreement: { ...settings.agreement, monthly: Number(e.target.value) } })} /> 時間</label>
            <label>年 <input type="number" min={1} max={720} className="num" defaultValue={settings.agreement.yearly}
              onBlur={(e) => Number(e.target.value) !== settings.agreement.yearly && save({ agreement: { ...settings.agreement, yearly: Number(e.target.value) } })} /> 時間</label>
            <label className="check"><input type="checkbox" checked={settings.agreement.special} disabled={busy} onChange={(e) => save({ agreement: { ...settings.agreement, special: e.target.checked } })} /> 特別条項</label>
            <label>起算の月 <select value={settings.agreement.startMonth} disabled={busy} onChange={(e) => save({ agreement: { ...settings.agreement, startMonth: Number(e.target.value) } })}>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <option key={m} value={m}>{m} 月</option>)}
            </select></label>
          </>
        )}
        <label className="check"><input type="checkbox" checked={settings.leave.halfDay} disabled={busy} onChange={(e) => save({ leave: { halfDay: e.target.checked } })} /> 半日の有給</label>
      </div>
      <div className="row wrap">
        <label>社会保険料 <select value={settings.payroll.collect} disabled={busy} onChange={(e) => save({ payroll: { ...settings.payroll, collect: e.target.value as 'next' | 'current' } })}>
          <option value="next">翌月徴収</option><option value="current">当月徴収</option>
        </select></label>
        <label>月の平均所定労働時間 <input type="number" min={1} max={250} step="0.01" className="num" defaultValue={settings.payroll.avgMonthlyHours ?? ''} placeholder="自動"
          onBlur={(e) => { const v = e.target.value === '' ? null : Number(e.target.value); if (v !== settings.payroll.avgMonthlyHours) save({ payroll: { ...settings.payroll, avgMonthlyHours: v } }); }} /> 時間</label>
        <label className="check"><input type="checkbox" checked={settings.payroll.deductAbsence} disabled={busy} onChange={(e) => save({ payroll: { ...settings.payroll, deductAbsence: e.target.checked } })} /> 欠勤・遅刻早退を引く</label>
      </div>
      <div className="row wrap">
        {PREMIUMS.map(([k, label, floor]) => (
          <label key={k}>{label} <input key={settings.payroll.premiums[k]} type="number" min={floor} max={200} step="1" className="num" defaultValue={settings.payroll.premiums[k]} aria-label={`${label}の割増率`}
            onBlur={(e) => {
              const empty = e.target.value === '';
              const v = Number(e.target.value);
              // 空や法定の下限より下は保存せず、今の率に戻す（下限より下なら理由を示す）
              if (empty || v < floor) {
                e.target.value = String(settings.payroll.premiums[k]);
                if (!empty) setError(`${label}の割増率は法定の下限（${floor}%）以上で入れてください`);
                return;
              }
              if (v !== settings.payroll.premiums[k]) save({ payroll: { ...settings.payroll, premiums: { ...settings.payroll.premiums, [k]: v } } });
            }} /> %</label>
        ))}
        {settings.health.kind === 'kumiai' && (
          <>
            <label>組合の健康保険料率 <input type="number" min={0} max={30} step="0.001" className="num" defaultValue={settings.payroll.kumiai.health ?? ''}
              onBlur={(e) => save({ payroll: { ...settings.payroll, kumiai: { ...settings.payroll.kumiai, health: e.target.value === '' ? null : Number(e.target.value) } } })} /> %</label>
            <label>介護 <input type="number" min={0} max={30} step="0.001" className="num" defaultValue={settings.payroll.kumiai.care ?? ''}
              onBlur={(e) => save({ payroll: { ...settings.payroll, kumiai: { ...settings.payroll.kumiai, care: e.target.value === '' ? null : Number(e.target.value) } } })} /> %</label>
          </>
        )}
      </div>
      <HrAllowances settings={settings} busy={busy} save={save} />
      <div className="row wrap">
        {([['officeSymbol', '事業所整理記号', 20], ['officeNumber', '事業所番号', 10]] as const).map(([k, l, max]) => (
          <input key={k} className="short" placeholder={l} aria-label={l} maxLength={max} defaultValue={settings.insurance[k]} disabled={busy}
            onBlur={(e) => { if (e.target.value !== settings.insurance[k]) save({ insurance: { ...settings.insurance, [k]: e.target.value } }); }} />
        ))}
        <select value={settings.insurance.specificOffice} disabled={busy} aria-label="特定適用事業所" onChange={(e) => save({ insurance: { ...settings.insurance, specificOffice: e.target.value as HrSettings['insurance']['specificOffice'] } })}>
          <option value="auto">特定適用事業所: 人数から見込む</option><option value="yes">特定適用事業所: 該当（任意特定を含む）</option><option value="no">特定適用事業所: 該当しない</option>
        </select>
        <label>通常の労働者の週の所定 <input type="number" min={10} max={60} step="0.5" className="num" defaultValue={settings.insurance.fullTimeWeeklyHours}
          onBlur={(e) => Number(e.target.value) !== settings.insurance.fullTimeWeeklyHours && save({ insurance: { ...settings.insurance, fullTimeWeeklyHours: Number(e.target.value) } })} /> 時間</label>
      </div>
      <div className="row wrap">
        <select value={settings.labor.business} disabled={busy} aria-label="雇用保険の事業の種類" onChange={(e) => save({ labor: { ...settings.labor, business: e.target.value as HrSettings['labor']['business'] } })}>
          <option value="general">雇用保険: 一般の事業</option><option value="agriculture">雇用保険: 農林水産・清酒製造</option><option value="construction">雇用保険: 建設</option>
        </select>
        <select value={settings.labor.industry} disabled={busy || industries.length === 0} aria-label="労災保険の事業の種類" onChange={(e) => save({ labor: { ...settings.labor, industry: e.target.value } })}>
          {industries.length === 0 && <option value={settings.labor.industry}>労災保険: {settings.labor.industry}</option>}
          {industries.map((r) => <option key={r.code} value={r.code}>労災保険: {r.code} {r.name}（{r.rate}/1000）</option>)}
        </select>
        <input className="short" placeholder="労働保険番号" aria-label="労働保険番号" maxLength={20} defaultValue={settings.labor.number} disabled={busy}
          onBlur={(e) => { if (e.target.value !== settings.labor.number) save({ labor: { ...settings.labor, number: e.target.value } }); }} />
      </div>
      <div className="row wrap">
        <label>振込元 <select value={settings.transfer.format} disabled={busy} onChange={(e) => save({ transfer: { ...settings.transfer, format: e.target.value as 'sogo' | 'kyuyo' } })}>
          <option value="sogo">総合振込</option><option value="kyuyo">給与振込</option>
        </select></label>
        {([['clientCode', '委託者コード', 10], ['clientName', '委託者名（カナ）', 40], ['bankCode', '銀行コード', 4], ['bankName', '銀行名（カナ）', 15],
          ['branchCode', '支店コード', 3], ['branchName', '支店名（カナ）', 15], ['accountNumber', '口座番号', 7]] as const).map(([k, l, max]) => (
          <input key={k} className={max <= 10 ? 'short' : ''} placeholder={l} aria-label={l} maxLength={max} defaultValue={settings.transfer[k]} disabled={busy}
            onBlur={(e) => { if (e.target.value !== settings.transfer[k]) save({ transfer: { ...settings.transfer, [k]: e.target.value } }); }} />
        ))}
        <select value={settings.transfer.accountType} disabled={busy} aria-label="預金の種目" onChange={(e) => save({ transfer: { ...settings.transfer, accountType: e.target.value as '普通' | '当座' } })}>
          <option>普通</option><option>当座</option>
        </select>
      </div>
      <div className="row wrap">
        <label className="check"><input type="checkbox" checked={settings.duties.withholdingSpecial} disabled={busy} onChange={(e) => save({ duties: { ...settings.duties, withholdingSpecial: e.target.checked } })} /> 源泉所得税の納期の特例</label>
        <label className="check"><input type="checkbox" checked={settings.duties.residentSpecial} disabled={busy} onChange={(e) => save({ duties: { ...settings.duties, residentSpecial: e.target.checked } })} /> 住民税の納期の特例</label>
        <label>定期健康診断 <select value={settings.duties.healthCheckMonth ?? ''} disabled={busy} onChange={(e) => save({ duties: { ...settings.duties, healthCheckMonth: e.target.value ? Number(e.target.value) : null } })}>
          <option value="">決めていない</option>
          {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => <option key={m} value={m}>{m} 月</option>)}
        </select></label>
      </div>
    </div>
  );
}

/** 受け取った日時の出し方。 */
const receivedAt = (iso: string | null) =>
  iso ? `${new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}に受信` : 'まだ受信していません';

/**
 * 予約の受け口（仕様書 第29.13.1節）。予約のシステムの Webhook の送り先を作る。URL は作ったときに一度だけ出す。
 * 項目の対応（型）は最初の予約から AI が推論するので、人は設定しない。推論が違っていたら「型をやり直す」で次の予約から推論し直す。
 */
function BookingSources() {
  const [sources, setSources] = useState<InventoryBookingSource[] | null>(null);
  const [name, setName] = useState('');
  const [created, setCreated] = useState<{ name: string; url: string } | null>(null);
  // 削除した直後の受け口（「取り消す」を出す）
  const [removed, setRemoved] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => void api.admin.bookingSources().then((r) => setSources(r.sources)).catch((e) => setError(describeError(e, '読み込めませんでした')));
  useEffect(load, []);
  const act = (fn: () => Promise<unknown>) => void fn().then(() => { setError(null); load(); }).catch((e) => setError(describeError(e, '変更できませんでした')));
  return (
    <div className="booking-sources">
      <strong>予約の受け口</strong>
      {sources?.map((s) => (
        <div key={s.id} className="row wrap">
          <span className="grow">{s.name}<span className="muted">（{s.status === 'stopped' ? '止めています' : receivedAt(s.lastReceivedAt)}{s.mapping ? '' : '・型はまだ'}）</span></span>
          {s.mapping && <button className="btn ghost small" onClick={() => act(() => api.admin.setBookingSourceMapping(s.id, null))}>型をやり直す</button>}
          {/* 止める・再開する（サイネージの流れ・予約できるものと同じスライドのスイッチ） */}
          <button type="button" role="switch" aria-checked={s.status !== 'stopped'} aria-label={`${s.name}を${s.status === 'stopped' ? '再開する' : '止める'}`}
            title={s.status === 'stopped' ? '止めています' : '受け付けています'} className={s.status === 'stopped' ? 'switch' : 'switch on'}
            onClick={() => act(() => api.admin.setBookingSourceStatus(s.id, s.status === 'stopped' ? 'active' : 'stopped'))}><span /></button>
          <button className="btn ghost small danger" onClick={() => act(async () => { await api.admin.deleteBookingSource(s.id); setRemoved({ id: s.id, name: s.name }); })}>削除</button>
        </div>
      ))}
      {removed && (
        <p className="small" role="status">
          「{removed.name}」を削除しました <button className="link small" onClick={() => act(async () => { await api.admin.restoreBookingSource(removed.id); setRemoved(null); })}>取り消す</button>
        </p>
      )}
      {created && (
        <div className="booking-created">
          <div>{created.name}の送り先（この画面を閉じると二度と出ません）</div>
          <code className="copyable">{created.url}</code>
          <button className="btn ghost small" onClick={() => void copyText(created.url)}>コピー</button>
        </div>
      )}
      <div className="row">
        <input placeholder="予約のシステムの名前" value={name} onChange={(e) => setName(e.target.value)} aria-label="予約のシステムの名前" />
        <button className="btn small" disabled={!name.trim()} onClick={() => void api.admin.createBookingSource(name.trim())
          .then((r) => { setCreated({ name: r.source.name, url: r.url }); setName(''); load(); })
          .catch((e) => setError(describeError(e, '作れませんでした')))}>受け口を作る</button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** 選んだ案を、会社の設定の変更にする（`pay.closingDay` のような場所に値を入れる）。 */
function proposalPatch(fields: HrProposalField[], current: HrSettings): Partial<HrSettings> {
  const patch: Record<string, Record<string, unknown>> = {};
  for (const f of fields) {
    if (f.problem) continue;
    const [top, a, b] = f.key.split('.') as [string, string, string | undefined];
    const base = (patch[top] ??= structuredClone((current as unknown as Record<string, Record<string, unknown>>)[top] ?? {}));
    if (b === undefined) base[a] = f.value;
    else (base[a] as Record<string, unknown>)[b] = f.value;
  }
  return patch as Partial<HrSettings>;
}

/**
 * 規程から読んだ案と今の設定を並べた表。入れる項目を選ぶ（決まりに合わない案は選べない）。
 */
function ProposalTable({ fields, onApply, onCancel, cancelLabel = 'キャンセル' }: {
  fields: HrProposalField[]; onApply: (chosen: HrProposalField[]) => void; onCancel: () => void; cancelLabel?: string;
}) {
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(fields.filter((x) => !x.problem && x.current !== x.proposed).map((x) => x.key)));
  return (
    <>
      <div className="table-scroll"><table className="table small">
        <thead><tr><th /><th>項目</th><th>今</th><th>案</th><th>規程の文</th></tr></thead>
        <tbody>
          {fields.map((f) => (
            <tr key={f.key}>
              <td><input type="checkbox" disabled={!!f.problem} checked={chosen.has(f.key)} aria-label={`${f.label}を入れる`}
                onChange={() => setChosen((cur) => { const n = new Set(cur); if (n.has(f.key)) n.delete(f.key); else n.add(f.key); return n; })} /></td>
              <td>{f.label}</td>
              <td className="muted">{f.current}</td>
              <td>{f.proposed}{f.problem && <div className="error">{f.problem}</div>}</td>
              <td className="muted">{f.quote}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <div className="row">
        <button className="btn small" disabled={chosen.size === 0} onClick={() => onApply(fields.filter((f) => chosen.has(f.key)))}>選んだ {chosen.size} 項目を入れる</button>
        <button className="btn ghost small" onClick={onCancel}>{cancelLabel}</button>
      </div>
    </>
  );
}

/**
 * 就業規則・賃金規程から設定の案を作る（仕様書 第30.8.2節）。AI が読み、今の設定と並べる。入れるかは管理者が選ぶ。
 * ファイルのほか、知識に登録した社内規程からも読める。社内規程を登録・改定して今の設定と食い違う項目が見つかっていれば、ここに出す（第11.11.2節）。
 */
function HrProposal({ settings, onApply }: { settings: HrSettings; onApply: (patch: Partial<HrSettings>) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [fields, setFields] = useState<HrProposalField[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rules, setRules] = useState<{ id: string; title: string }[]>([]);
  const [checks, setChecks] = useState<{ itemId: string; version: number; title: string; effectiveFrom: string; fields: HrProposalField[] }[]>([]);
  const loadChecks = () => api.admin.hrRuleChecks().then((r) => setChecks(r.checks)).catch(() => setChecks([]));
  useEffect(() => {
    void api.admin.knowledge().then((r) => setRules(r.items.filter((k) => k.category === 'rule' && (k.status ?? 'active') === 'active').map((k) => ({ id: k.id, title: k.title })))).catch(() => undefined);
    void loadChecks();
  }, []);
  const read = (job: Promise<{ fields: HrProposalField[] }>) => {
    setBusy(true);
    setError(null);
    setFields(null);
    void job.then((r) => setFields(r.fields)).catch((e) => setError(describeError(e, '規程を読めませんでした'))).finally(() => setBusy(false));
  };
  return (
    <div className="hr-proposal">
      {checks.map((c) => (
        <div key={`${c.itemId}:${c.version}`} className="hr-rule-check">
          <p><strong>「{c.title}」第 {c.version} 版（施行 {c.effectiveFrom}）</strong>と今の設定が食い違っています</p>
          <ProposalTable fields={c.fields} cancelLabel="このままにする"
            onApply={(chosen) => { onApply(proposalPatch(chosen, settings)); void api.admin.dismissHrRuleCheck(c.itemId, c.version).then(loadChecks); }}
            onCancel={() => void api.admin.dismissHrRuleCheck(c.itemId, c.version).then(loadChecks)} />
        </div>
      ))}
      <div className="row wrap">
        <button className="btn ghost small" disabled={busy} onClick={() => input.current?.click()}>{busy ? '規程を読んでいます…' : '就業規則・賃金規程から設定の案を作る'}</button>
        {rules.length > 0 && (
          <select value="" disabled={busy} aria-label="登録した会社の決まりから案を作る" onChange={(e) => { if (e.target.value) read(api.admin.hrProposalFromRule(e.target.value)); }}>
            <option value="">登録した会社の決まりから…</option>
            {rules.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
          </select>
        )}
      </div>
      <input ref={input} type="file" hidden accept=".pdf,.docx,.txt,.md,image/*" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) read(api.admin.hrProposal(f)); }} />
      {error && <p className="error">{error}</p>}
      {fields && <ProposalTable key={fields.map((f) => f.key).join()} fields={fields} onApply={(chosen) => { onApply(proposalPatch(chosen, settings)); setFields(null); }} onCancel={() => setFields(null)} />}
    </div>
  );
}
