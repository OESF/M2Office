/**
 * @file 管理者ページ「接続 › 外部のサービス（MCP）」。会社の接続を登録し、ツールの危険度と入り切りを決める（仕様書 第6.6.3.0節、ADR-0037）。
 *
 * コネクタは拡張機能の一部ではなく、ツールを供給する会社の資源である。秘書・公式の業務・拡張機能のどれからでも使う。
 * 認証の要る接続（Slack など）は、認証情報を登録し、管理者が自分で接続して確かめてからツールを取り直す（仕様書 第12.11.6.2節）。
 */

import { copyText } from './clipboard.js';
import { useCallback, useEffect, useState } from 'react';
import { api, describeError, type ConnectionPresetView, type ConnectorCheck, type McpConnectionView } from './api.js';
import { PageTitle } from './help.js';
import { Icon, useRememberedSet } from './nav.js';

/** 会社の接続の一覧と追加。 */
export function ConnectorList() {
  const [items, setItems] = useState<McpConnectionView[] | null>(null);
  const [risks, setRisks] = useState<{ value: string; text: string }[]>([]);
  const [roles, setRoles] = useState<{ value: string; text: string }[]>([]);
  // ローカルの方針の会社か（接続ごとに、社外に送ってよいものを決める。仕様書 第16.3.7.1節）
  const [localPolicy, setLocalPolicy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, ConnectorCheck | 'busy'>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [authType, setAuthType] = useState<'none' | 'oauth' | 'api_key' | 'basic'>('none');
  const [presets, setPresets] = useState<ConnectionPresetView[]>([]);
  // 開いているコネクタ（アコーディオン。パソコンごとに覚える）と、追加の欄を開いているか
  const [openIds, setOpen] = useRememberedSet('m2office.mcp-open');
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => {
    api.admin.mcpConnections()
      .then((r) => { setItems(r.items); setRisks(r.risks); setRoles(r.roles ?? []); setPresets(r.presets ?? []); setLocalPolicy(!!r.localPolicy); })
      .catch((e) => setError(describeError(e, '読み込めませんでした')));
  }, []);
  useEffect(load, [load]);

  /** 失敗を画面に出して、一覧を読み直す。 */
  const run = async (key: string, fn: () => Promise<unknown>, failed: string) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      load();
    } catch (e) {
      setError(describeError(e, failed));
    } finally {
      setBusy(null);
    }
  };

  const add = () => run('add', async () => {
    await api.admin.addMcpConnection({ url: url.trim(), auth: authType, ...(name.trim() ? { name: name.trim() } : {}) });
    setUrl('');
    setName('');
    setAdding(false);
  }, '登録できませんでした');

  /** よく使うサービスの型から登録する（第12.11.6.7節）。 */
  const addPreset = (p: ConnectionPresetView) => run(`preset/${p.id}`, () => api.admin.addMcpConnection({ preset: p.id }), '登録できませんでした');

  /** ツールを止めるときは、使えなくなる業務を先に示す（第6.6.3.1節）。 */
  const toggle = (c: McpConnectionView, tool: string, enabled: boolean) => run(`${c.id}/${tool}`, async () => {
    if (!enabled) {
      const impact = await api.admin.mcpToolImpact(c.id, tool);
      const names = impact.agents.map((a) => `・${a.name}`).join('\n');
      const ok = window.confirm(impact.agents.length === 0
        ? `ツール「${tool}」を止めます。いま止まる業務はありません。止めてよろしいですか。`
        : `ツール「${tool}」を止めます。次の業務が使えなくなります。\n${names}\n`
          + (impact.schedules > 0 ? `\nこれらの定時実行 ${impact.schedules} 件も、次の回から飛ばします。\n` : '')
          + '\n止めてよろしいですか。');
      if (!ok) return;
    }
    await api.admin.setMcpToolEnabled(c.id, tool, enabled);
  }, enabled ? '戻せませんでした' : '止められませんでした');

  /** 消すときは、使えなくなる業務を先に示す（第12.11.0節）。 */
  const remove = (c: McpConnectionView) => run(`${c.id}/delete`, async () => {
    const impact = await api.admin.mcpConnectionImpact(c.id);
    const names = impact.agents.map((a) => `・${a.name}`).join('\n');
    const people = impact.connectedUsers > 0 ? `\n接続している ${impact.connectedUsers} 人の許可も消えます。` : '';
    const ok = window.confirm(impact.agents.length === 0
      ? `接続「${c.name}」を消します。${people}よろしいですか。`
      : `接続「${c.name}」を消します。次の業務が使えなくなります。\n${names}\n${people}\nよろしいですか。`);
    if (!ok) return;
    await api.admin.deleteMcpConnection(c.id);
  }, '削除できませんでした');

  const check = async (c: McpConnectionView) => {
    setChecks((x) => ({ ...x, [c.id]: 'busy' }));
    const res = await api.admin.checkMcpConnection(c.id).catch((e): ConnectorCheck => ({ ok: false, error: describeError(e) }));
    setChecks((x) => ({ ...x, [c.id]: res }));
  };

  return (
    <>
      <PageTitle trail={['接続', '外部のサービス（MCP）']} help={{
        article: 'admin-connectors',
        text: '外部のサービス（MCP サーバ）への接続です。秘書・業務・クルー・拡張機能のどれからでも使えます。',
      }} />
      {error && <p className="error">{error}</p>}
      {/* 追加の欄。接続があるときは畳んでおき、「＋ 接続を追加」で開く（1 件も無ければはじめから開く） */}
      {!adding && items && items.length > 0 && (
        <p><button className="btn ghost small" onClick={() => setAdding(true)}>＋ 接続を追加</button></p>
      )}
      {(adding || (items && items.length === 0)) && (
      <div className="card">
        <h3>接続を追加</h3>
        {presets.filter((p) => !items?.some((c) => c.id === p.id)).length > 0 && (
          <div className="row small preset-row">
            {presets.filter((p) => !items?.some((c) => c.id === p.id)).map((p) => (
              <button key={p.id} className="btn small ghost" title={p.description} disabled={busy === `preset/${p.id}`}
                onClick={() => void addPreset(p)}>{p.name} を追加</button>
            ))}
          </div>
        )}
        <div className="field"><label>接続先の URL</label>
          <input value={url} placeholder="https://mcp.example.com/mcp" onChange={(e) => setUrl(e.target.value)} /></div>
        <div className="grid2">
          <div className="field"><label>名前</label>
            <input value={name} placeholder="空なら URL から" onChange={(e) => setName(e.target.value)} /></div>
          <div className="field"><label>認証</label>
            <select value={authType} onChange={(e) => setAuthType(e.target.value as typeof authType)}>
              <option value="none">認証なし</option>
              <option value="oauth">利用者ごとに許可（OAuth）</option>
              <option value="api_key">会社の鍵</option>
              <option value="basic">会社の利用者名とパスワード（Basic）</option>
            </select></div>
        </div>
        <div className="row">
          <button className="btn small" disabled={!url.trim() || busy === 'add'} onClick={() => void add()}>
            {busy === 'add' ? '問い合わせています…' : '追加'}
          </button>
          {items && items.length > 0 && <button className="btn ghost small" onClick={() => setAdding(false)}>キャンセル</button>}
        </div>
      </div>
      )}
      {!items && !error && <p className="muted">読み込み中…</p>}
      {items && items.length === 0 && <p className="muted">接続はまだありません</p>}
      {items?.map((c) => {
        const st = checks[c.id];
        return (
          <div key={c.id} className={`card fold-row conn-row${openIds.has(c.id) ? ' open' : ''}`}>
            {/* 閉じているときは名前・認証の状態・ツールの数・出どころを 1 行で出す（接続が増えても見渡せるように） */}
            <button className="fold-head" onClick={() => setOpen(c.id, !openIds.has(c.id))} aria-expanded={openIds.has(c.id)}>
              <Icon name={openIds.has(c.id) ? 'caret-down' : 'caret-right'} className="nav-caret" />
              <strong>{c.name}</strong>
              <span className="muted small">{c.authState.text}・ツール {c.tools.length} 件</span>
              {st && st !== 'busy' && <span className={`badge ${st.ok ? 'ok' : 'warn'}`}>{st.ok ? '接続できました' : '接続できませんでした'}</span>}
              <span className="muted small tail">{c.originText}</span>
            </button>
            {openIds.has(c.id) && (
            <div className="fold-body">
            <p className="muted small"><code>{c.url}</code>（{c.id}）</p>
            {c.description && <p className="small">{c.description}</p>}
            {localPolicy && (
              // ローカルの方針の会社では、送ってよいと決めた接続にだけ送る。既定は送らない（仕様書 第16.3.7.1節）
              <div className="row small">
                <span>この接続（社外）に送るもの</span>
                <select value={c.sendPolicy} disabled={busy === `${c.id}/send`}
                  onChange={(e) => void run(`${c.id}/send`, () => api.admin.updateMcpConnection(c.id, { sendPolicy: e.target.value as 'block' | 'deidentified' }), '変えられませんでした')}>
                  <option value="block">送らない</option>
                  <option value="deidentified">個人を特定する情報を除いて送る</option>
                </select>
              </div>
            )}
            {c.authState.type !== 'none' && <AuthSettings conn={c} onSaved={load} onError={setError} />}
            {/* この接続で何ができるか（秘書の振り分けに出す説明）と、役割を見たか（仕様書 第47.4.1節・第47.7節） */}
            {c.profile && (
              <ConnectionProfileRow conn={c} busy={busy}
                onSave={(summary) => void run(`${c.id}/summary`, () => api.admin.updateMcpConnection(c.id, { summary }), '直せませんでした')}
                onReview={() => void run(`${c.id}/review`, () => api.admin.reviewMcpRoles(c.id), '決められませんでした')} />
            )}
            {c.tools.length === 0 && <p className="muted small">ツールはまだありません</p>}
            {c.tools.length > 0 && (
            // ツールが多い接続（Slack など）でも画面が埋まらないよう、ツールの一覧は畳んでおく（仕様書 第6.6.3.0節）
            <details className="tool-list">
              <summary>ツール {c.tools.length} 件（{toolSummary(c.tools, risks)}）</summary>
            <table className="table small tool-table">
              <thead><tr><th>ツール</th>{roles.length > 0 && c.profile && <th className="nowrap">役割</th>}<th className="nowrap">危険度</th><th className="nowrap">利用</th></tr></thead>
              <tbody>
                {c.tools.map((t) => {
                  const provided = st && st !== 'busy' && st.ok ? st.tools.find((x) => x.name === t.name)?.provided : undefined;
                  return (
                    <tr key={t.name}>
                      <td title={t.description}>
                        <code>{t.name}</code>
                        {provided === false && <span className="status failed">提供なし</span>}
                        {/* 説明は 2 行まで（長い英語の説明でも表が埋まらないように）。全文は指し示すと出る */}
                        <div className="muted small tool-desc">{t.description}</div>
                      </td>
                      {roles.length > 0 && c.profile && (
                        <td>
                          <select value={t.role ?? ''} disabled={busy === `${c.id}/role`} className={t.role && !t.roleReviewed ? 'unreviewed' : ''}
                            aria-label={`${t.name}の役割`}
                            onChange={(e) => void run(`${c.id}/role`, () => api.admin.updateMcpConnection(c.id, { tools: [{ name: t.name, role: e.target.value }] }), '変えられませんでした')}>
                            {!t.role && <option value="">—</option>}
                            {roles.map((r) => <option key={r.value} value={r.value}>{r.text}</option>)}
                          </select>
                        </td>
                      )}
                      <td>
                        <select value={t.risk} disabled={busy === `${c.id}/risk`}
                          onChange={(e) => void run(`${c.id}/risk`, () => api.admin.updateMcpConnection(c.id, { tools: [{ name: t.name, risk: e.target.value }] }), '変えられませんでした')}>
                          {risks.map((r) => <option key={r.value} value={r.value}>{r.text}</option>)}
                        </select>
                      </td>
                      <td>
                        <input type="checkbox" checked={t.enabled} disabled={busy === `${c.id}/${t.name}`}
                          aria-label={`${t.name}を利用する`} onChange={(e) => void toggle(c, t.name, e.target.checked)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </details>
            )}
            {c.usedBy.length > 0 && <p className="muted small">利用する業務: {c.usedBy.map((a) => a.name).join('、')}</p>}
            <div className="row small">
              <button className="btn small ghost" disabled={st === 'busy'} onClick={() => void check(c)}>
                {st === 'busy' ? '確認しています…' : '接続を確認'}
              </button>
              <button className="btn small ghost" disabled={busy === `${c.id}/refresh`}
                onClick={() => void run(`${c.id}/refresh`, () => api.admin.refreshMcpConnection(c.id), '取り直せませんでした')}>
                ツールを取り直す
              </button>
              <button className="btn small ghost danger" disabled={busy === `${c.id}/delete`} onClick={() => void remove(c)}>削除</button>
              {st && st !== 'busy' && (st.ok
                ? <span className="ok-inline">接続できました（提供のあるツール {st.tools.filter((t) => t.provided).length} ／ {st.tools.length}）</span>
                : <span className="error">接続できませんでした: {st.error}</span>)}
            </div>
            </div>
            )}
          </div>
        );
      })}
    </>
  );
}

/**
 * 接続の説明と、役割を見たか（仕様書 第47.4.1節・第47.7節）。
 *
 * @remarks
 * 説明は推論がツールから作ったもので、秘書の振り分けの候補に出る。管理者は直せる。
 * 推論が決めた役割を管理者が 1 度見て「この役割で使う」とするまで、承認の要らない側の役割でも承認を通す（Q-368）
 */
function ConnectionProfileRow({ conn, busy, onSave, onReview }: {
  conn: McpConnectionView; busy: string | null; onSave: (summary: string) => void; onReview: () => void;
}) {
  const p = conn.profile!;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(p.summary);
  useEffect(() => setText(p.summary), [p.summary]);
  const needsReview = !p.reviewedAt || p.unreviewed > 0;
  return (
    <div className="connection-profile small">
      {editing ? (
        <div className="row">
          <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} aria-label="この接続でできること" />
          <button className="btn small" disabled={!text.trim() || busy === `${conn.id}/summary`} onClick={() => { onSave(text.trim()); setEditing(false); }}>保存</button>
          <button className="btn small ghost" onClick={() => { setText(p.summary); setEditing(false); }}>キャンセル</button>
        </div>
      ) : (
        <p>
          {p.summary}
          <button className="btn link small" onClick={() => setEditing(true)}>直す</button>
        </p>
      )}
      {needsReview ? (
        <div className="row">
          <span className="badge warn">{p.reviewedAt ? `まだ見ていない役割 ${p.unreviewed} 件` : '役割はまだ見ていません'}</span>
          <button className="btn small" disabled={busy === `${conn.id}/review`} onClick={onReview}>この役割で使う</button>
        </div>
      ) : (
        p.agentId && <span className="badge ok">秘書から使えます</span>
      )}
    </div>
  );
}

/**
 * 認証の要る接続の設定（仕様書 第12.11.6.2節・第12.11.6.6節）。秘密の値は登録したかだけを示し、中身は出さない。
 *
 * @remarks
 * `oauth`: 戻り先の URL と求める権限を示し、クライアント ID とシークレットを登録する。管理者が自分で接続して確かめ、
 * そのあと「ツールを取り直す」でツールが並ぶ。クライアント ID を替えると、接続している全員の許可が消える。
 * `api_key`: 会社の鍵を登録すると、その鍵でツールを問い合わせる。
 */
function AuthSettings({ conn, onSaved, onError }: {
  conn: McpConnectionView; onSaved: () => void; onError: (m: string | null) => void;
}) {
  const st = conn.authState;
  const [clientId, setClientId] = useState(st.type === 'oauth' ? st.clientId : '');
  const [secret, setSecret] = useState('');
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const save = async () => {
    setBusy(true);
    onError(null);
    setNote(null);
    try {
      if (st.type === 'oauth') {
        if (st.clientId && clientId.trim() !== st.clientId && st.connectedUsers > 0
          && !window.confirm(`クライアント ID を替えると、接続している ${st.connectedUsers} 人の許可が使えなくなります。替えてよろしいですか。`)) return;
        const r = await api.admin.setMcpCredentials(conn.id, { clientId: clientId.trim(), ...(secret.trim() ? { clientSecret: secret.trim() } : {}) });
        setNote(r.reset ? `登録しました。${r.reset} 人の許可を消しました` : '登録しました');
      } else {
        const basic = st.type === 'api_key' && st.scheme === 'basic';
        const r = await api.admin.setMcpCredentials(conn.id, basic ? { username: username.trim(), password: secret } : { apiKey: secret.trim() });
        setNote(r.warning ?? `登録しました（ツール ${r.tools ?? 0} 件）`);
      }
      setSecret('');
      onSaved();
    } catch (e) {
      onError(describeError(e, '登録できませんでした'));
    } finally {
      setBusy(false);
    }
  };

  /** 管理者が自分で接続して確かめる（第12.11.6.2節 手順 4）。戻ってきたら「ツールを取り直す」。 */
  const connectSelf = async () => {
    try {
      location.href = (await api.connectConnection(conn.id)).url;
    } catch (e) {
      onError(describeError(e, '接続を始められませんでした'));
    }
  };

  if (st.type === 'api_key' && st.scheme === 'basic') {
    return (
      <div className="auth-settings">
        <div className="form-grid">
          <div className="field span-2"><label>利用者名</label>
            <input autoComplete="off" value={username} placeholder={st.keySet ? '登録済み（変えるときだけ入れる）' : ''} onChange={(e) => setUsername(e.target.value)} /></div>
          <div className="field span-2"><label>パスワード</label>
            <input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} /></div>
        </div>
        <div className="row small">
          <button className="btn small" disabled={busy || !secret.trim() || !username.trim()} onClick={() => void save()}>登録</button>
          {note && <span className="ok-inline">{note}</span>}
        </div>
      </div>
    );
  }
  if (st.type === 'api_key') {
    return (
      <div className="auth-settings">
        <div className="form-grid">
          <div className="field span-4"><label>会社の鍵（{st.header}）</label>
            <input type="password" autoComplete="off" value={secret} placeholder={st.keySet ? '登録済み（変えるときだけ入れる）' : ''}
              onChange={(e) => setSecret(e.target.value)} /></div>
        </div>
        <div className="row small">
          <button className="btn small" disabled={busy || !secret.trim()} onClick={() => void save()}>登録</button>
          {note && <span className="ok-inline">{note}</span>}
        </div>
      </div>
    );
  }
  if (st.type !== 'oauth') return null;
  const connectRow = (
    <div className="row small">
      <button className="btn small ghost" disabled={!st.ready} onClick={() => void connectSelf()}>自分で接続して確かめる</button>
      <span className="muted">接続している人 {st.connectedUsers} 人</span>
      {note && <span className="ok-inline">{note}</span>}
    </div>
  );
  // 相手がアプリの自動登録に対応していれば、アプリを作って登録する欄は畳む（第12.11.6.2節、Q-99）。手で登録したいときだけ開く
  if (st.autoRegister && !st.clientId) {
    return (
      <div className="auth-settings">
        <div className="row small">
          <span className="badge">{st.autoRegistered ? '自動で登録' : '自動で登録できます'}</span>
        </div>
        {connectRow}
        <details className="small">
          <summary>アプリを手で登録する</summary>
          <ManualClient st={st} clientId={clientId} setClientId={setClientId} secret={secret} setSecret={setSecret} busy={busy} save={save} copied={copied} setCopied={setCopied} />
        </details>
      </div>
    );
  }
  return (
    <div className="auth-settings">
      <ManualClient st={st} clientId={clientId} setClientId={setClientId} secret={secret} setSecret={setSecret} busy={busy} save={save} copied={copied} setCopied={setCopied} />
      {connectRow}
    </div>
  );
}

/** 会社がアプリ（クライアント ID とシークレット）を手で登録する欄（第12.11.6.2節）。 */
function ManualClient({ st, clientId, setClientId, secret, setSecret, busy, save, copied, setCopied }: {
  st: Extract<McpConnectionView['authState'], { type: 'oauth' }>;
  clientId: string; setClientId: (v: string) => void; secret: string; setSecret: (v: string) => void;
  busy: boolean; save: () => Promise<void>; copied: boolean; setCopied: (v: boolean) => void;
}) {
  return (
    <>
      <div className="field"><label>戻り先の URL</label>
        <div className="copy-row small">
          <input readOnly value={st.redirectUri} onFocus={(e) => e.target.select()} />
          <button className="btn small ghost" onClick={() => {
            void copyText(st.redirectUri).then((ok) => { if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500); } });
          }}>{copied ? 'コピーしました' : 'コピー'}</button>
        </div>
      </div>
      <details className="small">
        <summary>{st.preset ? `${st.preset.name} の側で行うこと` : '相手のサービスで行うこと'}（権限 {st.scopes.length} 件）</summary>
        {st.preset && <ol>{st.preset.setup.map((s) => <li key={s}>{s}</li>)}</ol>}
        <p><code>{st.scopes.join(' ')}</code></p>
        {st.preset && <p className="muted">出典: {st.preset.source}（{st.preset.checkedAt} 確認）</p>}
      </details>
      <div className="form-grid">
        <div className="field span-3"><label>クライアント ID</label>
          <input value={clientId} autoComplete="off" onChange={(e) => setClientId(e.target.value)} /></div>
        <div className="field span-3"><label>クライアント シークレット</label>
          <input type="password" autoComplete="off" value={secret} placeholder={st.secretSet ? '登録済み（変えるときだけ入れる）' : ''}
            onChange={(e) => setSecret(e.target.value)} /></div>
      </div>
      <div className="row small">
        <button className="btn small" disabled={busy || !clientId.trim() || (!st.secretSet && !secret.trim())} onClick={() => void save()}>登録</button>
      </div>
    </>
  );
}


/**
 * 畳んだツールの一覧の見出しに添える、危険度ごとの数と止めている数（「読むだけ 7・社外や他の人へ送る 5・止めている 2」）。
 */
function toolSummary(tools: { risk: string; enabled: boolean }[], risks: { value: string; text: string }[]): string {
  const parts = risks.map((r) => ({ text: r.text, n: tools.filter((t) => t.risk === r.value).length })).filter((x) => x.n > 0).map((x) => `${x.text} ${x.n}`);
  const off = tools.filter((t) => !t.enabled).length;
  return [...parts, ...(off > 0 ? [`止めている ${off}`] : [])].join('・');
}
