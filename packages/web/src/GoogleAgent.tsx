/**
 * @file AI のための Google のつなぎ（MCP）の画面の部品（仕様書 第14.3.6節、ADR-0199）。
 *
 * - 管理者: 準備の 4 つの段・切り替え・回数の見積もり（管理者ページ「接続」の Google の中）。ローカルの形では、Google への届け出の記録
 * - 本人: AI のための許可（個人設定「Google 連携」の中）
 * - 本人: Google の確かめへの答え（承認の依頼の中）
 *
 * まだ使えない会社（作りかけの版）では、何も出さない。
 */

import { useEffect, useState, type ReactNode } from 'react';
import { googleEnableApiUrl } from '@m2office/shared';
import { api, describeError, type ApprovalView, type GoogleAgentStatusView, type MyGoogleAgentView } from './api.js';
import { copyText } from './clipboard.js';
import { openHelp } from './help.js';
import { ResultNote, SaveButton } from './save.js';

type Note = { ok: boolean; text: string } | null;

const fmt = (at: string) => new Date(at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const STATE_TEXT: Record<GoogleAgentStatusView['state'], { cls: string; text: string }> = {
  rest: { cls: 'badge muted-badge', text: '準備がそろっていません' },
  ready: { cls: 'badge ok', text: '切り替えられます' },
  mcp: { cls: 'badge ok', text: '切り替え済み' },
};

/** 会社の Google の設定の区分（英語の名前は、Google の管理コンソールの表示）と、勧める値。 */
const REVIEW_SETTINGS = [
  { name: '社外のデータの読み取り（External data access）', to: '「許可」（Allow）にする' },
  { name: '社内の共同作業（Internal collaboration）', to: '「許可」（Allow）を勧めます' },
  { name: '社外との共同作業（External collaboration）', to: '変えない' },
  { name: '社内のデータの読み取り（Internal data access）', to: '変えない' },
];

/** 準備の 1 段（番号・名前・済んだか）。 */
function Step({ n, name, done, text, children }: { n: number; name: string; done: boolean | null; text: string; children?: ReactNode }) {
  return (
    <section className="google-step">
      <h4><span className="google-step-no">{n}</span>{name} <span className={done === null ? 'badge muted-badge' : done ? 'badge ok' : 'badge warn'}>{text}</span></h4>
      {children}
    </section>
  );
}

/** 間隔の言い方（「30 分ごと（8 時〜20 時）」）。 */
const paceText = (p: GoogleAgentStatusView['mailPace']) => `${p.minutes} 分ごと${p.daytime ? '（8 時〜20 時）' : ''}`;

/** 管理者の、準備と切り替え。ローカルの形では、Google への届け出の記録だけを出す。 */
export function GoogleAgentAdmin({ redirectUri, projectNumber }: { redirectUri: string; projectNumber: string | null }) {
  const [s, setS] = useState<GoogleAgentStatusView | null>(null);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<Note>(null);
  const take = (r: GoogleAgentStatusView) => { setS(r); setClientId(r.client?.clientId ?? ''); };
  const load = () => api.admin.googleAgent().then(take).catch(() => setS(null));
  useEffect(() => { void load(); }, []);
  if (!s) return null;
  if (s.exception) return <GoogleException filedAt={s.exception.filedAt} deadline={s.deadline} projectNumber={projectNumber} onChange={take} />;
  if (!s.available) return null;
  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setMsg(null);
    try { setMsg({ ok: true, text: await fn() }); } catch (e) { setMsg({ ok: false, text: describeError(e) }); } finally { setBusy(false); }
  };
  const used = s.usage.filter((u) => u.units > 0);
  const lacking = s.checks.filter((x) => x.ok === false);
  return (
    <div className="card" id="google-agent">
      <div className="row wrap">
        <h3>AI のための接続 <span className={STATE_TEXT[s.state].cls}>{STATE_TEXT[s.state].text}</span></h3>
        <button type="button" className="link" onClick={() => openHelp('admin-google-agent')}>手順を見る</button>
      </div>
      <dl className="kv">
        <dt>期限の日</dt><dd>{s.deadline.replaceAll('-', '/')}{s.pastDeadline && <span className="badge warn">過ぎています</span>}</dd>
      </dl>

      <Step n={1} name="MCP のサービスを有効にする" done={s.checkedAt ? lacking.length === 0 : null} text={!s.checkedAt ? 'まだ確かめていません' : lacking.length === 0 ? '使えます' : `${lacking.length} つ使えません`}>
        <a className="btn ghost small" href={googleEnableApiUrl(s.checks.map((x) => x.service), projectNumber)} target="_blank" rel="noreferrer">まとめて有効にする</a>
        {lacking.length > 0 && (
          <ul className="google-status">
            {lacking.map((x) => (
              <li key={x.product}><span>{x.label}{x.reason && <span className="muted small" style={{ display: 'block' }}>{x.reason}</span>}</span><span className="badge warn">使えません</span></li>
            ))}
          </ul>
        )}
      </Step>

      <Step n={2} name="AI 用のクライアントを登録する" done={!!s.client} text={s.client ? '登録済み' : '未登録'}>
        <p className="small">
          <a className="link" href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">Google Cloud の「クライアント」</a>
          で新しく作り、「Use this client for an AI-powered agent」に印を付けます。
        </p>
        <div className="field">
          <label>リダイレクト URI</label>
          <div className="row">
            <code className="uri">{redirectUri}</code>
            <button type="button" className="btn ghost small" onClick={() => {
              void copyText(redirectUri).then((ok) => { if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500); } });
            }}>{copied ? 'コピーしました' : 'コピー'}</button>
          </div>
        </div>
        <div className="grid2">
          <div className="field">
            <label htmlFor="google-agent-id">AI 用のクライアント ID</label>
            <input id="google-agent-id" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="123456-abc.apps.googleusercontent.com" />
          </div>
          <div className="field">
            <label htmlFor="google-agent-secret">クライアント シークレット</label>
            <input id="google-agent-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)}
              placeholder={s.client ? `●●●●●●●●（登録済み・${fmt(s.client.updatedAt)}）` : 'GOCSPX-…'} />
          </div>
        </div>
        <div className="row wrap">
          <SaveButton
            value={{ clientId, secret, at: s.client?.updatedAt }} saved={{ clientId: s.client?.clientId ?? '', secret: '', at: s.client?.updatedAt }}
            disabled={busy || !clientId.trim() || !secret.trim()}
            run={async () => {
              if (s.client && s.client.clientId !== clientId.trim() && s.granted.length > 0
                && !confirm(`クライアント ID を替えます。${s.granted.length} 人の AI のための許可を取り消します。よろしいですか。`)) return null;
              const r = await api.admin.saveGoogleAgentClient({ clientId, clientSecret: secret });
              setSecret('');
              await load();
              return r;
            }}
            done={(r) => (r === null ? '' : { text: r.message, warn: r.verdict !== 'ok' })}
          />
          {s.client && (
            <button className="btn danger" disabled={busy} onClick={() => {
              if (!confirm(`AI 用のクライアントを削除します。${s.granted.length} 人の AI のための許可も取り消します。よろしいですか。`)) return;
              void act(async () => { await api.admin.deleteGoogleAgentClient(); await load(); return '登録を削除しました'; });
            }}>登録を削除</button>
          )}
        </div>
      </Step>

      <Step n={3} name="Google の確かめの設定を見直す" done={s.externalMail} text={s.externalMail === null ? 'まだ試していません' : s.externalMail ? '社外からのメールを読めます' : '社外からのメールを読めません'}>
        <p className="small">
          <a className="link" href="https://admin.google.com/" target="_blank" rel="noreferrer">Google の管理コンソール</a>
          の「AI and agents」→「Agent access controls」→「View settings」→「User review for external agents」
        </p>
        <ul className="google-status">
          {REVIEW_SETTINGS.map((x) => <li key={x.name}><span>{x.name}</span><span className="small">{x.to}</span></li>)}
        </ul>
        <p className="warn-msg small">この設定は、M2Office だけでなく、会社で使うすべての社外の AI に効きます。部署やグループを絞って設定できます。</p>
      </Step>

      <Step n={4} name="従業員が AI に許可する" done={s.connected > 0 && s.granted.length >= s.connected} text={`${s.granted.length} / ${s.connected} 人`} />

      <dl className="kv">
        <dt>メールの整理の間隔</dt><dd>{paceText(s.mailPace)}</dd>
        {s.state === 'mcp'
          ? <><dt>きょうの回数</dt><dd>{used.length === 0 ? '0' : used.map((u) => `${u.label} ${u.units.toLocaleString('ja-JP')}`).join('、')} ／ それぞれ {s.dailyLimit.toLocaleString('ja-JP')} まで</dd></>
          : s.restAverage.length > 0 && <><dt>今の回数（1 日の平均）</dt><dd>{s.restAverage.map((u) => `${u.label} ${u.calls.toLocaleString('ja-JP')}`).join('、')} ／ 切り替えた後は、それぞれ {s.dailyLimit.toLocaleString('ja-JP')} まで</dd></>}
      </dl>
      <div className="row wrap">
        {s.client && (
          <button className="btn ghost" disabled={busy} onClick={() => void act(async () => {
            const r = await api.admin.checkGoogleAgent();
            take(r.status);
            const n = r.status.checks.filter((x) => !x.ok).length;
            if (n > 0) throw new Error(`足りないものが ${n} つあります`);
            return r.externalMail === false ? '準備はそろっています。ただ、社外の人からのメールを読むたびに Google の確かめが要ります' : '準備がそろいました';
          })}>{busy ? '確かめています…' : '準備を確かめる'}</button>
        )}
        {s.state === 'ready' && (
          <button className="btn" disabled={busy} onClick={() => {
            const waiting = s.connected - s.granted.length;
            if (!confirm(`AI が使う Google の接続を切り替えます。${waiting > 0 ? `まだ許可していない ${waiting} 人は、許可するまで秘書や業務がメールや予定を扱えません。` : ''}${s.deadline.replaceAll('-', '/')} の前日までは元に戻せます。よろしいですか。`)) return;
            void act(async () => { take(await api.admin.switchGoogleAgent('mcp')); return '切り替えました'; });
          }}>AI のための接続に切り替える</button>
        )}
        {s.state === 'mcp' && !s.pastDeadline && (
          <button className="btn ghost" disabled={busy} onClick={() => void act(async () => { take(await api.admin.switchGoogleAgent('rest')); return '元の接続に戻しました'; })}>元の接続に戻す</button>
        )}
      </div>
      <ResultNote note={msg} />
    </div>
  );
}

/** Google の社内の例外を届け出た記録（ローカルの形だけ。仕様書 第14.3.5.8節 Q-445）。 */
function GoogleException({ filedAt, deadline, projectNumber, onChange }: { filedAt: string | null; deadline: string; projectNumber: string | null; onChange: (s: GoogleAgentStatusView) => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Note>(null);
  const file = async (filed: boolean) => {
    setBusy(true); setMsg(null);
    try { onChange(await api.admin.fileGoogleException(filed)); } catch (e) { setMsg({ ok: false, text: describeError(e) }); } finally { setBusy(false); }
  };
  return (
    <div className="card" id="google-agent">
      <div className="row wrap">
        <h3>Google への届け出（社内だけの利用） <span className={filedAt ? 'badge ok' : 'badge warn'}>{filedAt ? `届け出済み（${fmt(filedAt)}）` : 'まだです'}</span></h3>
        <button type="button" className="link" onClick={() => openHelp('admin-google-agent')}>手順を見る</button>
      </div>
      {!filedAt && <dl className="kv"><dt>期限の日</dt><dd>{deadline.replaceAll('-', '/')}</dd></dl>}
      <div className="row wrap">
        <a className="btn ghost" href={`https://console.cloud.google.com/workspace-api/dashboard${projectNumber ? `?project=${encodeURIComponent(projectNumber)}` : ''}`} target="_blank" rel="noreferrer">Google Cloud で届け出る</a>
        {filedAt
          ? <button className="btn ghost" disabled={busy} onClick={() => void file(false)}>記録を取り消す</button>
          : <button className="btn" disabled={busy} onClick={() => void file(true)}>届け出た</button>}
      </div>
      <ResultNote note={msg} />
    </div>
  );
}

/** 本人の、AI のための許可。会社が準備していなければ出さない。 */
export function GoogleAgentConsent() {
  const [g, setG] = useState<MyGoogleAgentView | null>(null);
  const [msg, setMsg] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.myGoogleAgent().then(setG).catch(() => setG(null));
  useEffect(() => { void load(); }, []);
  if (!g || (!g.available && !g.connected)) return null;
  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setMsg(null);
    try { await fn(); } catch (e) { setMsg({ ok: false, text: describeError(e) }); } finally { setBusy(false); }
  };
  return (
    <div className="card">
      <h3>AI のための許可</h3>
      <p>{g.connected ? `許可しています（${g.googleEmail ?? ''}・${g.connectedAt ? fmt(g.connectedAt) : ''}）` : '未接続です'}</p>
      {g.missing.length > 0 && <p className="warn-msg small">足りない許可: {g.missing.join('、')}</p>}
      <div className="row">
        {g.available && (
          <button className="btn" disabled={busy} onClick={() => void act(async () => { location.href = (await api.connectGoogleAgent()).url; })}>{g.connected ? '許可し直す' : 'AI に許可する'}</button>
        )}
        {g.connected && (
          <button className="btn danger" disabled={busy} onClick={() => {
            if (!confirm('AI のための Google の許可を取り消します。よろしいですか。')) return;
            void act(async () => { await api.disconnectGoogleAgent(); await load(); setMsg({ ok: true, text: '切断しました' }); });
          }}>切断</button>
        )}
      </div>
      <ResultNote note={msg} />
    </div>
  );
}

/**
 * Google の確かめ 1 件（仕様書 第14.3.6.6節）。Google の文と選べる答えを、そのままの言葉で出す。
 *
 * @remarks 文は Google から届いたデータなので、書式として読まずに文字のまま出す（リンクや画像にしない）
 */
export function GoogleQuestionCard({ approval, onDone }: { approval: ApprovalView; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = approval.googleQuestion;
  if (!q) return null;
  const answer = async (choice: string) => {
    setBusy(true); setError(null);
    try {
      await api.answerGoogle(approval.id, choice);
      onDone();
    } catch (e) {
      setError(describeError(e, '答えを送れませんでした'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card fold-row open">
      <div className="fold-head">
        <strong>{approval.agentName ?? '業務'}</strong>
        <span className="muted small">Google の確かめ</span>
        <span className="muted small tail">{fmt(q.expiresAt)} まで</span>
      </div>
      <div className="fold-body">
        {q.title && <p><strong>{q.title}</strong></p>}
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{q.message}</p>
        <div className="row wrap">
          {q.choices.map((c) => (
            <button key={c.value} className={c.value.startsWith('DENY') ? 'btn danger' : 'btn'} disabled={busy} onClick={() => void answer(c.value)}>{c.label}</button>
          ))}
        </div>
        {error && <p className="error small">{error}</p>}
      </div>
    </div>
  );
}
