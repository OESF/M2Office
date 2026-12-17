/**
 * @file 問い合わせの記録の「チャット」のタブ（仕様書 第51.7.2節）。サイトのチャットの会話を、最後のやり取りの新しい順に並べる。
 *
 * 答えられなかったもの・「解決しない」のものだけに絞れる。会話を開くと、伏せた形の往復と、使った QA・出した案内を出す。
 * 質問はお客様の言葉であり、そのまま文字として出す（リンクやボタンにしない）。
 * 会話は「問い合わせとして残す」で経路「チャット」の問い合わせにできる（第51.13.1節。自動では入れない）。
 */

import { useCallback, useEffect, useState } from 'react';
import { api, describeError, type SiteChatConversationView, type SiteChatHistoryItem, type SiteChatHistoryView } from './api.js';

/** チャットのタブの URL の名前（`/inquiries/chat`）。問い合わせの ID とは重ならない。 */
export const SITE_CHAT_TAB = 'chat';

type Filter = 'all' | 'unanswered' | 'unresolved';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'すべて' },
  { id: 'unanswered', label: '答えられなかった' },
  { id: 'unresolved', label: '解決しない' },
];

const when = (iso: string) => new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * チャットを一度でも始めたかを読む（問い合わせの記録の画面に「チャット」のタブを出すかに使う）。
 *
 * @returns 読めるまでと読めなかったときは false
 */
export function useSiteChatStarted(): boolean {
  const [started, setStarted] = useState(false);
  useEffect(() => {
    let live = true;
    api.inquiries.chat('all').then((r) => { if (live) setStarted(r.started); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  return started;
}

/**
 * チャットのタブ。
 *
 * @param onInquiry 問い合わせを開く（会話から作った問い合わせ）
 */
export function SiteChatHistory({ onInquiry }: { onInquiry: (inquiryId: string) => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState<SiteChatHistoryView | null>(null);
  const [items, setItems] = useState<SiteChatHistoryItem[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback((before: string | null) => {
    setBusy(true);
    api.inquiries.chat(filter, before)
      .then((r) => { setPage(r); setItems((xs) => (before ? [...xs, ...r.items] : r.items)); setError(null); })
      .catch((e) => setError(describeError(e, '読めませんでした')))
      .finally(() => setBusy(false));
  }, [filter]);
  useEffect(() => { setOpen(null); load(null); }, [load]);

  if (open) return <Conversation id={open} onBack={() => { setOpen(null); load(null); }} onInquiry={onInquiry} />;
  return (
    <div className="site-chat-history">
      <div className="row inquiries-filter">
        {FILTERS.map((f) => (
          <button key={f.id} className={filter === f.id ? 'btn small' : 'btn ghost small'} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>
        ))}
        {page && page.status !== 'live' && <span className="badge warn">{page.status === 'stopped' ? '停止中' : '始める前'}</span>}
      </div>
      {error && <p className="error">{error}</p>}
      {page && items.length === 0 && <p className="muted">{filter === 'all' ? 'まだ会話がありません。' : '見つかりません。'}</p>}
      {items.length > 0 && (
        <div className="table-scroll"><table className="table">
          <thead><tr><th>最後</th><th>最初の質問</th><th>往復</th><th>答え</th><th>開いたページ</th></tr></thead>
          <tbody>
            {items.map((c) => (
              <tr key={c.id} className="clickable" onClick={() => setOpen(c.id)}>
                <td className="small">{when(c.lastAt)}</td>
                <td className="site-chat-history-q">
                  {c.trial && <span className="badge">試し</span>}{' '}
                  <button className="link" onClick={(e) => { e.stopPropagation(); setOpen(c.id); }}>{c.firstQuestion}</button>
                </td>
                <td>{c.turns}</td>
                <td className="small">
                  {c.unanswered > 0 && <span className="badge warn">答えられなかった {c.unanswered}</span>}{' '}
                  {c.unresolved > 0 && <span className="badge danger">解決しない {c.unresolved}</span>}{' '}
                  {c.resolved > 0 && <span className="badge">解決した {c.resolved}</span>}{' '}
                  {c.inquiryId && <span className="badge">問い合わせ</span>}
                </td>
                <td className="small muted">{c.pagePath || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {page?.next && <button className="btn ghost small" disabled={busy} onClick={() => load(page.next)}>{busy ? '読んでいます…' : 'もっと見る'}</button>}
    </div>
  );
}

/** 会話 1 つ。 */
function Conversation({ id, onBack, onInquiry }: { id: string; onBack: () => void; onInquiry: (inquiryId: string) => void }) {
  const [d, setD] = useState<SiteChatConversationView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api.inquiries.chatConversation(id).then(setD).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [id]);
  const save = () => {
    setSaving(true);
    api.inquiries.chatToInquiry(id)
      .then((r) => onInquiry(r.inquiryId))
      .catch((e) => { setError(describeError(e, '問い合わせにできませんでした')); setSaving(false); });
  };
  const inquiryId = d?.conversation.inquiryId ?? null;
  return (
    <div className="site-chat-history">
      <div className="row">
        <button className="btn ghost small" onClick={onBack}>一覧に戻る</button>
        {inquiryId && <button className="btn small" onClick={() => onInquiry(inquiryId)}>問い合わせを開く</button>}
        {d && !inquiryId && !d.conversation.trial && d.turns.length > 0 && (
          <button className="btn small" disabled={saving} onClick={save}>{saving ? '残しています…' : '問い合わせとして残す'}</button>
        )}
      </div>
      {error && <p className="error">{error}</p>}
      {d && (
        <>
          <p className="small muted">
            {new Date(d.conversation.startedAt).toLocaleString('ja-JP')}・{d.conversation.pagePath || '開いたページは不明'}・規約 第 {d.conversation.termsVersion} 版
            {d.conversation.trial && <>・<span className="badge">試し</span></>}
          </p>
          {d.turns.map((t) => (
            <div key={t.id} className="card site-chat-turn">
              <div className="site-chat-q">{t.question}</div>
              <div className="site-chat-text">{t.answer}</div>
              <div className="row wrap small">
                {!t.answered && <span className="badge warn">答えられなかった</span>}
                {t.resolved === true && <span className="badge">解決した</span>}
                {t.resolved === false && <span className="badge danger">解決しない</span>}
                {t.masked && <span className="badge">個人の情報を伏せた</span>}
                {t.links.map((l) => <span key={l.url} className="chip">{l.label}</span>)}
                {t.qaQuestions.map((q) => <span key={q} className="chip">QA: {q}</span>)}
                <span className="muted">{when(t.createdAt)}</span>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
