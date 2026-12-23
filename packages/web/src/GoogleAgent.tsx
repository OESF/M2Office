/**
 * @file AI のための Google のつなぎ（MCP）の画面の部品（仕様書 第14.3.6節、ADR-0199）。
 *
 * - 管理者: AI 用の OAuth クライアントの登録・準備の確かめ・切り替え・きょうの回数（管理者ページ「接続」の Google の中）
 * - 本人: AI のための許可（個人設定「Google 連携」の中）
 * - 本人: Google の確かめへの答え（承認の依頼の中）
 *
 * まだ使えない会社（作りかけの版・ローカルの形）では、何も出さない。
 */

import { useEffect, useState } from 'react';
import { api, describeError, type ApprovalView, type GoogleAgentStatusView, type MyGoogleAgentView } from './api.js';
import { ResultNote, SaveButton } from './save.js';

type Note = { ok: boolean; text: string } | null;

const fmt = (at: string) => new Date(at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const STATE_TEXT: Record<GoogleAgentStatusView['state'], { cls: string; text: string }> = {
  rest: { cls: 'badge muted-badge', text: '準備がそろっていません' },
  ready: { cls: 'badge ok', text: '切り替えられます' },
  mcp: { cls: 'badge ok', text: '切り替え済み' },
};

/** 管理者の、準備と切り替え。 */
export function GoogleAgentAdmin() {
  const [s, setS] = useState<GoogleAgentStatusView | null>(null);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Note>(null);
  const take = (r: GoogleAgentStatusView) => { setS(r); setClientId(r.client?.clientId ?? ''); };
  const load = () => api.admin.googleAgent().then(take).catch(() => setS(null));
  useEffect(() => { void load(); }, []);
  if (!s?.available) return null;
  const act = async (fn: () => Promise<string>) => {
    setBusy(true); setMsg(null);
    try { setMsg({ ok: true, text: await fn() }); } catch (e) { setMsg({ ok: false, text: describeError(e) }); } finally { setBusy(false); }
  };
  const used = s.usage.filter((u) => u.units > 0);
  return (
    <div className="card" id="google-agent">
      <h3>AI のための接続 <span className={STATE_TEXT[s.state].cls}>{STATE_TEXT[s.state].text}</span></h3>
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
          <>
            <button className="btn ghost" disabled={busy} onClick={() => void act(async () => {
              const r = await api.admin.checkGoogleAgent();
              take(r.status);
              const lacking = r.status.checks.filter((x) => !x.ok).length;
              if (lacking > 0) throw new Error(`足りないものが ${lacking} つあります`);
              return r.externalMail === false ? '準備はそろっています。ただ、社外の人からのメールを読むたびに Google の確かめが要ります' : '準備がそろいました';
            })}>{busy ? '確かめています…' : '準備を確かめる'}</button>
            <button className="btn danger" disabled={busy} onClick={() => {
              if (!confirm(`AI 用のクライアントを削除します。${s.granted.length} 人の AI のための許可も取り消します。よろしいですか。`)) return;
              void act(async () => { await api.admin.deleteGoogleAgentClient(); await load(); return '登録を削除しました'; });
            }}>登録を削除</button>
          </>
        )}
      </div>
      <ResultNote note={msg} />
      {s.checkedAt && (
        <ul className="google-status" style={{ marginTop: 12 }}>
          {s.checks.map((x) => (
            <li key={x.product}>
              <span>{x.label}{x.reason && <span className="muted small" style={{ display: 'block' }}>{x.reason}</span>}</span>
              <span className={x.ok ? 'badge ok' : 'badge warn'}>{x.ok ? '使えます' : '使えません'}</span>
            </li>
          ))}
        </ul>
      )}
      <dl className="kv">
        <dt>AI のための許可</dt><dd>{s.granted.length} 人</dd>
        <dt>期限の日</dt><dd>{s.deadline.replaceAll('-', '/')}{s.pastDeadline && <span className="badge warn">過ぎています</span>}</dd>
        {s.state === 'mcp' && (
          <><dt>きょうの回数</dt><dd>{used.length === 0 ? '0' : used.map((u) => `${u.label} ${u.units.toLocaleString('ja-JP')}`).join('、')} ／ それぞれ {s.dailyLimit.toLocaleString('ja-JP')} まで</dd></>
        )}
      </dl>
      {s.state === 'ready' && (
        <button className="btn" disabled={busy} onClick={() => {
          if (!confirm(`AI が使う Google の接続を切り替えます。${s.deadline.replaceAll('-', '/')} までは元に戻せます。よろしいですか。`)) return;
          void act(async () => { take(await api.admin.switchGoogleAgent('mcp')); return '切り替えました'; });
        }}>AI のための接続に切り替える</button>
      )}
      {s.state === 'mcp' && !s.pastDeadline && (
        <button className="btn ghost" disabled={busy} onClick={() => void act(async () => { take(await api.admin.switchGoogleAgent('rest')); return '元の接続に戻しました'; })}>元の接続に戻す</button>
      )}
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
