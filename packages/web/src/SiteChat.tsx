/**
 * @file 管理者ページの「拡張機能 › 問い合わせの記録 › サイトのチャット」（仕様書 第51.10節）。
 *
 * 状態（始める・止める・見本の答え・試し・前の版）・答えに使う情報・案内する URL・よくある QA・規約・見た目・置き方を、小分けに割って出す。
 * 1 つの小分けに保存は 1 つだけ（第6.6.0節）。説明文は常に出さない（原則 u11）。AI が書いた文は、確かめるまで印を付けて出す（第51.3.4節）。
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { SITE_CHAT_DAILY_MAX, SITE_CHAT_DEFAULT_TERMS, SITE_CHAT_DOMAINS_MAX, SITE_CHAT_LINKS_MAX, siteChatAnswerHasBlank, siteChatIcon, siteChatRates, type SiteChatAiField, type SiteChatConfig, type SiteChatLink, type SiteChatQa } from '@m2office/shared';
import { api, describeError, type SiteChatAdminView, type SiteChatGuideDraftView, type SiteChatPeriodStats, type SiteChatSampleView, type SiteChatShownLinkView } from './api.js';
import { HelpTip } from './help.js';

type Part = 'status' | 'material' | 'links' | 'qa' | 'terms' | 'look' | 'place';

const PARTS: { id: Part; label: string }[] = [
  { id: 'status', label: '状態' },
  { id: 'material', label: '答えに使う情報' },
  { id: 'links', label: '案内する URL' },
  { id: 'qa', label: 'よくある QA' },
  { id: 'terms', label: '規約' },
  { id: 'look', label: '見た目' },
  { id: 'place', label: '置き方' },
];

/** 状態の言葉（この画面と、拡張機能の問い合わせの記録の入口で使う）。 */
export const SITE_CHAT_STATUS_LABEL = { draft: '始める前', live: '稼働中', stopped: '停止中' } as const;
const AI_LABEL: Record<SiteChatAiField, string> = { guide: '案内の文', title: '名前', greeting: '最初のあいさつ' };
const DAY = ['日', '月', '火', '水', '木', '金', '土'];

/** サイトのチャットの画面。 */
export function SiteChatSettings({ onBack }: { onBack: () => void }) {
  const [view, setView] = useState<SiteChatAdminView | null>(null);
  const [part, setPart] = useState<Part>('status');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    api.siteChat.get().then(setView).catch((e) => setError(describeError(e, '読み込めませんでした')));
  }, []);
  useEffect(load, [load]);

  /** 操作して読み直す。 */
  const act = async (key: string, fn: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
      load();
      return true;
    } catch (e) {
      setError(describeError(e, 'できませんでした'));
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (!view) return error ? <p className="error">{error}</p> : <p className="muted">読み込み中…</p>;
  const { state } = view;
  const props = { view, busy, act };
  return (
    <div className="site-chat">
      <h1>
        <button className="link" onClick={onBack}>拡張機能</button>{' › '}サイトのチャット{' '}
        <span className={`badge${state.status === 'live' ? '' : ' warn'}`}>{SITE_CHAT_STATUS_LABEL[state.status]}</span>{' '}
        <HelpTip article="admin-site-chat">会社のサイトに置くチャットです。ここで登録した情報だけを使って AI が答えます。</HelpTip>
      </h1>
      <div className="segmented site-chat-parts" role="tablist" aria-label="サイトのチャットの設定">
        {PARTS.map((p) => (
          <button key={p.id} role="tab" aria-selected={part === p.id} className={part === p.id ? 'on' : ''} onClick={() => { setPart(p.id); setNotice(null); setError(null); }}>
            {p.label}
          </button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      {notice && <p className="ok-msg small">{notice}</p>}
      {part === 'status' && <StatusPart {...props} onGo={setPart} />}
      {part === 'material' && <MaterialPart {...props} />}
      {part === 'links' && <LinksPart {...props} />}
      {part === 'qa' && <QaPart {...props} />}
      {part === 'terms' && <TermsPart {...props} />}
      {part === 'look' && <LookPart {...props} />}
      {part === 'place' && <PlacePart {...props} />}
    </div>
  );
}

interface PartProps {
  view: SiteChatAdminView;
  busy: string | null;
  act: (key: string, fn: () => Promise<unknown>, done?: string) => Promise<boolean>;
}

/**
 * 今週と先週の数（第51.13.1節「週の数」）。割合は {@link siteChatRates} で、サーバーと同じ数え方にする。
 * 解決した割合には、押された数を添える（押した人が少ないと割合が揺れるため）。
 */
function WeekTable({ week }: { week: SiteChatAdminView['week'] }) {
  const pct = (v: number | null) => (v === null ? '—' : `${v} %`);
  const row = (label: string, s: SiteChatPeriodStats) => {
    const r = siteChatRates(s);
    return (
      <tr>
        <th scope="row">{label}</th>
        <td>{s.conversations}</td>
        <td>{s.questions}</td>
        <td>{pct(r.answeredRate)}</td>
        <td>{pct(r.resolvedRate)}{s.resolved + s.unresolved > 0 && <span className="muted">（{s.resolved + s.unresolved} 件のうち）</span>}</td>
      </tr>
    );
  };
  return (
    <div className="table-scroll"><table className="table small site-chat-week">
      <thead><tr><th /><th>会話</th><th>質問</th><th>答えられた</th><th>解決した</th></tr></thead>
      <tbody>{row('今週', week.thisWeek)}{row('先週', week.lastWeek)}</tbody>
    </table></div>
  );
}

/** 状態: 始める・止める・見本の答え・確かめる AI の文・試し・前の版。 */
function StatusPart({ view, busy, act, onGo }: PartProps & { onGo: (p: Part) => void }) {
  const { state, missing } = view;
  const [samples, setSamples] = useState<SiteChatSampleView[] | null>(null);
  const unchecked = state.config.unchecked;
  const aiQa = view.qa.filter((q) => q.origin === 'ai' && !q.checked).length;
  return (
    <div className="site-chat-part">
      <p className="small muted">第 {state.version} 版・よくある QA {view.qa.length} 組</p>
      {state.status !== 'draft' && <WeekTable week={view.week} />}
      {missing.length > 0 && (
        <div className="warn-msg small">
          <strong>始めるのに足りないもの</strong>
          <ul>{missing.map((m) => <li key={m}>{m}</li>)}</ul>
        </div>
      )}
      {(unchecked.length > 0 || aiQa > 0) && (
        <div className="small site-chat-ai">
          <strong>確かめる AI の文</strong>
          <ul>
            {unchecked.map((f) => (
              <li key={f}>
                {AI_LABEL[f]}{' '}
                <button className="link" onClick={() => onGo(f === 'guide' ? 'material' : 'look')}>見る</button>
              </li>
            ))}
            {aiQa > 0 && <li>よくある QA の案 {aiQa} 組 <button className="link" onClick={() => onGo('qa')}>見る</button></li>}
          </ul>
        </div>
      )}
      <div className="row wrap">
        {state.status === 'draft' && (
          <>
            <button className="btn ghost" disabled={!!busy} onClick={() => void act('samples', async () => setSamples((await api.siteChat.samples()).samples))}>
              {busy === 'samples' ? '作っています…' : '見本の答えを作る'}
            </button>
            <button className="btn" disabled={!!busy || missing.length > 0} onClick={() => void act('start', () => api.siteChat.start(), 'サイトのチャットを始めました。「置き方」の 1 行をサイトに貼ると、ボタンが出ます')}>始める</button>
          </>
        )}
        {state.status === 'live' && <button className="btn ghost" disabled={!!busy} onClick={() => void act('stop', () => api.siteChat.stop(), '止めました。サイトのボタンは案内だけを出します')}>止める</button>}
        {state.status === 'stopped' && <button className="btn" disabled={!!busy || missing.length > 0} onClick={() => void act('start', () => api.siteChat.start(), '再開しました')}>再開する</button>}
      </div>
      {samples && (
        <div className="site-chat-samples">
          {samples.map((s, i) => (
            <div key={i} className="card site-chat-sample">
              <div className="site-chat-q">{s.question}</div>
              <Answer text={s.text} links={s.links} answered={s.answered} />
            </div>
          ))}
        </div>
      )}
      <Trial busy={busy} />
      {view.versions.length > 1 && (
        <div className="row small">
          <select value="" disabled={!!busy} aria-label="前の版に戻す" onChange={(e) => {
            const v = Number(e.target.value);
            if (v) void act('rollback', () => api.siteChat.rollback(v), `第 ${v} 版に戻しました`);
          }}>
            <option value="">前の版に戻す…</option>
            {view.versions.slice(1).map((v) => <option key={v.version} value={v.version}>第 {v.version} 版（{new Date(v.savedAt).toLocaleString('ja-JP')}）</option>)}
          </select>
        </div>
      )}
    </div>
  );
}

/** 答え 1 つ（見本・試し）。 */
function Answer({ text, links, answered }: { text: string; links: SiteChatShownLinkView[]; answered: boolean }) {
  return (
    <div className="site-chat-a">
      <div className="site-chat-text">{text}</div>
      {links.length > 0 && <div className="row wrap small">{links.map((l) => <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer" className="chip">{l.label}</a>)}</div>}
      {!answered && <span className="badge warn small">答えられない質問</span>}
    </div>
  );
}

/** 試しに質問する（数に入れない）。 */
function Trial({ busy: outer }: { busy: string | null }) {
  const [question, setQuestion] = useState('');
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [log, setLog] = useState<{ question: string; text: string; links: SiteChatShownLinkView[]; answered: boolean }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = async () => {
    const q = question.trim();
    if (!q) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.siteChat.trial(q, conversationId);
      if (r.conversationId) setConversationId(r.conversationId);
      setLog((l) => [...l, { question: q, text: r.text, links: r.links, answered: r.kind === 'answer' && r.answered }]);
      setQuestion('');
    } catch (e) {
      setError(describeError(e, '答えを受け取れませんでした'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="field site-chat-trial">
      <label htmlFor="site-chat-trial">試す</label>
      {log.map((t, i) => (
        <div key={i} className="site-chat-sample">
          <div className="site-chat-q">{t.question}</div>
          <Answer text={t.text} links={t.links} answered={t.answered} />
        </div>
      ))}
      <div className="row">
        <input id="site-chat-trial" value={question} maxLength={400} placeholder="お客様のつもりで質問を書く" onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void ask(); }} />
        <button className="btn small" disabled={busy || !!outer || !question.trim()} onClick={() => void ask()}>{busy ? '答えを待っています…' : '送信'}</button>
        {log.length > 0 && <button className="btn small ghost" disabled={busy} onClick={() => { setLog([]); setConversationId(null); }}>新しい会話</button>}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** 確かめていない AI の文の印と、確かめるボタン。 */
function AiMark({ field, config, busy, act }: { field: SiteChatAiField; config: SiteChatConfig } & Pick<PartProps, 'busy' | 'act'>) {
  if (!config.unchecked.includes(field)) return null;
  return (
    <span className="row site-chat-aimark">
      <span className="badge warn">AI が書いた文・確かめるまで使いません</span>
      <button className="btn small" disabled={!!busy} onClick={() => void act(`check-${field}`, () => api.siteChat.check(field), `${AI_LABEL[field]}を確かめました`)}>確かめた</button>
    </span>
  );
}

/** 答えに使う情報: 会社の基本の情報・案内の文・答えない話題。 */
function MaterialPart({ view, busy, act }: PartProps) {
  const c = view.state.config;
  const [company, setCompany] = useState(c.company);
  const [guide, setGuide] = useState(c.guide);
  const [avoid, setAvoid] = useState(c.avoid);
  // サイトから下書きした案内の文（第51.13.1節）。前の文があれば、前と後を並べて「使う」を待つ
  const [drafted, setDrafted] = useState<SiteChatGuideDraftView | null>(null);
  useEffect(() => { setCompany(c.company); setGuide(c.guide); setAvoid(c.avoid); }, [c]);
  const f = view.facts;
  const days = f.businessDays.length ? `${f.businessDays.map((d) => DAY[d]).join('・')}${f.holidaysClosed ? '（祝日は休み）' : ''}` : '';
  const facts: { key: keyof SiteChatConfig['company']; label: string; value: string }[] = [
    { key: 'name', label: '会社の名前', value: f.name },
    { key: 'address', label: '所在地', value: f.address },
    { key: 'phone', label: '電話番号', value: f.phone },
    { key: 'website', label: 'サイト', value: f.website },
    { key: 'businessDays', label: '営業日', value: days },
  ];
  const changed = JSON.stringify(company) !== JSON.stringify(c.company) || guide !== c.guide || avoid !== c.avoid;
  return (
    <div className="site-chat-part">
      <div className="field">
        <label>会社の基本の情報</label>
        {facts.map((x) => (
          <label key={x.key} className="check small">
            <input type="checkbox" checked={company[x.key]} disabled={!x.value} onChange={(e) => setCompany({ ...company, [x.key]: e.target.checked })} />
            {x.label}: {x.value || <span className="muted">会社情報に未入力</span>}
          </label>
        ))}
      </div>
      <div className="field">
        <label htmlFor="site-chat-guide">案内の文</label>
        <AiMark field="guide" config={c} busy={busy} act={act} />
        <textarea id="site-chat-guide" rows={10} value={guide} maxLength={20000} placeholder="サービスの一覧・料金の目安・アクセス・注意など" onChange={(e) => setGuide(e.target.value)} />
        <div className="row">
          <button className="btn small" disabled={!!busy} onClick={() => void act('guide-draft', async () => setDrafted(await api.siteChat.draftGuide()))}>
            {busy === 'guide-draft' ? 'サイトを読んでいます…' : 'サイトから下書きする'}
          </button>
        </div>
        {drafted && (
          <div className="card site-chat-guide-draft">
            {!drafted.saved && (
              <div className="site-chat-compare">
                <div><div className="muted small">いまの文</div><pre>{drafted.current}</pre></div>
                <div><div className="muted small">サイトからの下書き</div><pre>{drafted.draft}</pre></div>
              </div>
            )}
            <div className="muted small">
              読んだページ{drafted.failed > 0 ? `（読めなかったページ ${drafted.failed}）` : ''}:
              <ul>{drafted.sources.map((u) => <li key={u}><a href={u} target="_blank" rel="noreferrer noopener">{u}</a></li>)}</ul>
            </div>
            <div className="row">
              {!drafted.saved && (
                <button className="btn small primary" disabled={!!busy} onClick={() => void act('guide-use', () => api.siteChat.save({ guide: drafted.draft }, ['guide']), '下書きに入れ替えました').then((ok) => { if (ok) setDrafted(null); })}>使う</button>
              )}
              <button className="btn small" onClick={() => setDrafted(null)}>{drafted.saved ? '閉じる' : '使わない'}</button>
            </div>
          </div>
        )}
      </div>
      <div className="field">
        <label htmlFor="site-chat-avoid">答えない話題</label>
        <textarea id="site-chat-avoid" rows={3} value={avoid} maxLength={2000} placeholder="個別の見積・症状の相談" onChange={(e) => setAvoid(e.target.value)} />
      </div>
      <SaveRow id="material" busy={busy} disabled={!changed} onSave={() => void act('material', () => api.siteChat.save({ company, guide, avoid }), '保存しました')} />
    </div>
  );
}

/** 保存のボタンの行。 */
function SaveRow({ id, busy, disabled, onSave, children }: { id: string; busy: string | null; disabled: boolean; onSave: () => void; children?: ReactNode }) {
  return (
    <div className="row">
      <button className="btn" disabled={!!busy || disabled} onClick={onSave}>{busy === id ? '保存しています…' : '保存'}</button>
      {children}
    </div>
  );
}

/** 案内する URL。 */
function LinksPart({ view, busy, act }: PartProps) {
  const c = view.state.config;
  const [links, setLinks] = useState<SiteChatLink[]>(c.links);
  useEffect(() => setLinks(c.links), [c]);
  const set = (i: number, patch: Partial<SiteChatLink>) => setLinks(links.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const changed = JSON.stringify(links) !== JSON.stringify(c.links);
  return (
    <div className="site-chat-part">
      {links.map((l, i) => (
        <div key={i} className="card site-chat-link">
          <div className="row wrap">
            <input aria-label="名前" value={l.label} maxLength={40} placeholder="ご予約" onChange={(e) => set(i, { label: e.target.value })} />
            <input aria-label="URL か電話番号" className="grow" value={l.url.replace(/^tel:/, '')} placeholder="https://… か電話番号" onChange={(e) => set(i, { url: e.target.value })} />
          </div>
          <input aria-label="いつ出すか" value={l.when} maxLength={200} placeholder="予約・空き・日時の変更を聞かれたとき" onChange={(e) => set(i, { when: e.target.value })} />
          <div className="row small">
            <label className="check">
              <input type="checkbox" checked={l.fallback} onChange={(e) => set(i, { fallback: e.target.checked })} />
              答えられないときの案内
            </label>
            <button className="link danger" onClick={() => setLinks(links.filter((_, j) => j !== i))}>削除</button>
          </div>
        </div>
      ))}
      {links.length < SITE_CHAT_LINKS_MAX && (
        <button className="btn small ghost" onClick={() => setLinks([...links, { id: '', label: '', url: '', when: '', fallback: links.length === 0 }])}>追加</button>
      )}
      <SaveRow id="links" busy={busy} disabled={!changed} onSave={() => void act('links', () => api.siteChat.save({ links }), '保存しました')} />
    </div>
  );
}

/** よくある QA: 足す・直す・確かめる・削除・取り込み。 */
function QaPart({ view, busy, act }: PartProps) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [imported, setImported] = useState<string | null>(null);
  const add = async () => {
    if (await act('qa-add', () => api.siteChat.addQa(question.trim(), answer.trim()), '足しました')) { setQuestion(''); setAnswer(''); }
  };
  const importFile = (file: File) => void act('qa-import', async () => {
    const { result: r } = await api.siteChat.importQa(file);
    setImported([
      `${r.added} 組を足し、${r.updated} 組を直しました（質問の列「${r.headers.question}」・答えの列「${r.headers.answer}」）`,
      ...r.skipped.slice(0, 5).map((s) => `${s.row} 行目: ${s.reason}`),
    ].join('\n'));
  });
  return (
    <div className="site-chat-part">
      <div className="row">
        <label className="btn small ghost">
          {busy === 'qa-import' ? '取り込んでいます…' : 'Excel・CSV から取り込む'}
          <input type="file" accept=".xlsx,.csv,text/csv" hidden disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importFile(f); }} />
        </label>
      </div>
      {imported && <p className="small site-chat-text">{imported}</p>}
      <div className="card site-chat-qa-new">
        <input aria-label="質問" value={question} maxLength={500} placeholder="質問（駐車場はありますか）" onChange={(e) => setQuestion(e.target.value)} />
        <textarea aria-label="答え" rows={3} value={answer} maxLength={2000} placeholder="答え" onChange={(e) => setAnswer(e.target.value)} />
        <div className="row"><button className="btn small" disabled={!!busy || !question.trim() || !answer.trim()} onClick={() => void add()}>追加</button></div>
      </div>
      {view.qa.length === 0 && <p className="muted small">まだありません</p>}
      {[...view.qa].reverse().map((q) => (
        editing === q.id
          ? <QaEdit key={q.id} qa={q} busy={busy} act={act} onDone={() => setEditing(null)} />
          : (
            <div key={q.id} className="card site-chat-qa">
              <div className="site-chat-q">{q.question}</div>
              <div className="site-chat-text">{q.answer}</div>
              <div className="row small">
                {q.origin === 'ai' && !q.checked && (
                  <>
                    <span className="badge warn">AI の案・確かめるまで使いません</span>
                    {q.asked != null && <span className="badge">聞かれた {q.asked} 回</span>}
                    {siteChatAnswerHasBlank(q.answer)
                      ? <button className="btn small" onClick={() => setEditing(q.id)}>答えを書く</button>
                      : <button className="btn small" disabled={!!busy} onClick={() => void act('qa-check', () => api.siteChat.checkQa(q.id), '確かめました')}>確かめた</button>}
                  </>
                )}
                {!(q.origin === 'ai' && !q.checked && siteChatAnswerHasBlank(q.answer)) && <button className="link" onClick={() => setEditing(q.id)}>編集</button>}
                <button className="link danger" disabled={!!busy} onClick={() => { if (confirm('この QA を削除しますか。')) void act('qa-remove', () => api.siteChat.removeQa(q.id), '削除しました'); }}>削除</button>
              </div>
            </div>
          )
      ))}
    </div>
  );
}

/** QA 1 組を直す。 */
function QaEdit({ qa, busy, act, onDone }: { qa: SiteChatQa; onDone: () => void } & Pick<PartProps, 'busy' | 'act'>) {
  const [question, setQuestion] = useState(qa.question);
  const [answer, setAnswer] = useState(qa.answer);
  return (
    <div className="card site-chat-qa-new">
      <input aria-label="質問" value={question} maxLength={500} onChange={(e) => setQuestion(e.target.value)} />
      <textarea aria-label="答え" rows={3} value={answer} maxLength={2000} onChange={(e) => setAnswer(e.target.value)} />
      <div className="row">
        <button className="btn small" disabled={!!busy || !question.trim() || !answer.trim()} onClick={() => void act('qa-update', () => api.siteChat.updateQa(qa.id, { question, answer }), '保存しました').then((ok) => { if (ok) onDone(); })}>保存</button>
        <button className="btn small ghost" onClick={onDone}>キャンセル</button>
      </div>
    </div>
  );
}

/** 規約。 */
function TermsPart({ view, busy, act }: PartProps) {
  const c = view.state.config;
  const [terms, setTerms] = useState(c.terms);
  useEffect(() => setTerms(c.terms), [c]);
  return (
    <div className="site-chat-part">
      <p className="small muted">第 {c.termsVersion} 版</p>
      <div className="field">
        <label htmlFor="site-chat-terms">利用規約</label>
        <textarea id="site-chat-terms" rows={16} value={terms} maxLength={20000} onChange={(e) => setTerms(e.target.value)} />
      </div>
      <SaveRow id="terms" busy={busy} disabled={terms === c.terms} onSave={() => void act('terms', () => api.siteChat.save({ terms }), '保存しました。お客様には、次に開いたときに新しい規約を出します')}>
        {terms !== SITE_CHAT_DEFAULT_TERMS && <button className="btn ghost" onClick={() => setTerms(SITE_CHAT_DEFAULT_TERMS)}>見本を入れる</button>}
      </SaveRow>
    </div>
  );
}

/** 見た目: 名前・あいさつ・位置・アイコン・色・角の丸み・見本。 */
function LookPart({ view, busy, act }: PartProps) {
  const c = view.state.config;
  const version = view.state.version;
  const [title, setTitle] = useState(c.title);
  const [greeting, setGreeting] = useState(c.greeting);
  const [position, setPosition] = useState(c.position);
  const [icon, setIcon] = useState(siteChatIcon(c));
  const [primary, setPrimary] = useState<string | null>(c.look.primary);
  const [radius, setRadius] = useState<number | null>(c.look.radius);
  useEffect(() => { setTitle(c.title); setGreeting(c.greeting); setPosition(c.position); setIcon(siteChatIcon(c)); setPrimary(c.look.primary); setRadius(c.look.radius); }, [c]);
  const changed = title !== c.title || greeting !== c.greeting || position !== c.position || icon !== siteChatIcon(c) || primary !== c.look.primary || radius !== c.look.radius;
  // ロゴを使うのは、ロゴがあるときだけ（無ければ吹き出しで出る。選んだ値はロゴのまま残し、ロゴを入れればロゴになる）
  const logo = icon === 'logo' ? view.companyLogo : null;
  const shown = view.companyLogo ? icon : 'chat';
  const fabColor = primary ?? view.companyPrimary;
  const src = api.siteChat.previewUrl(primary, radius);
  // 保存した名前とあいさつは見本に出る（保存する前の文は、保存してから見本に出す）
  const [frame, setFrame] = useState(src);
  useEffect(() => { const t = setTimeout(() => setFrame(src), 300); return () => clearTimeout(t); }, [src, version]);
  return (
    <div className="site-chat-part site-chat-look">
      <div className="site-chat-look-form">
        <div className="field">
          <label htmlFor="site-chat-title">名前</label>
          <AiMark field="title" config={c} busy={busy} act={act} />
          <input id="site-chat-title" value={title} maxLength={40} placeholder={`${view.facts.name || '会社'}のチャット`} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="site-chat-greeting">最初のあいさつ</label>
          <AiMark field="greeting" config={c} busy={busy} act={act} />
          <textarea id="site-chat-greeting" rows={3} value={greeting} maxLength={300} onChange={(e) => setGreeting(e.target.value)} />
        </div>
        <div className="row">
          <button className="btn small ghost" disabled={!!busy} onClick={() => void act('draft', () => api.siteChat.draft(), '名前とあいさつを下書きしました。確かめてから使います')}>
            {busy === 'draft' ? '書いています…' : 'AI が名前とあいさつを書く'}
          </button>
        </div>
        <div className="field">
          <label>ボタンの位置</label>
          <div className="segmented small" role="group" aria-label="ボタンの位置">
            {(['right', 'left'] as const).map((p) => (
              <button key={p} className={position === p ? 'on' : ''} aria-pressed={position === p} onClick={() => setPosition(p)}>{p === 'right' ? '右下' : '左下'}</button>
            ))}
          </div>
        </div>
        <div className="field">
          <label>ボタンのアイコン</label>
          <div className="segmented small" role="group" aria-label="ボタンのアイコン">
            {(['logo', 'chat'] as const).map((p) => (
              <button key={p} className={shown === p ? 'on' : ''} aria-pressed={shown === p} onClick={() => setIcon(p)}
                disabled={!view.companyLogo} title={!view.companyLogo ? '会社のロゴがありません（会社情報で入れると選べます）' : undefined}>
                {p === 'logo' ? 'ロゴ' : '吹き出し'}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <label htmlFor="site-chat-color">色</label>
          <div className="row">
            <input id="site-chat-color" type="color" value={primary ?? view.companyPrimary} onChange={(e) => setPrimary(e.target.value)} />
            {primary ? <button className="link" onClick={() => setPrimary(null)}>会社の見た目に戻す</button> : <span className="small muted">会社の見た目</span>}
          </div>
        </div>
        <div className="field">
          <label htmlFor="site-chat-radius">角の丸み</label>
          <div className="row">
            <input id="site-chat-radius" type="range" min={0} max={24} value={radius ?? 12} onChange={(e) => setRadius(Number(e.target.value))} />
            {radius !== null ? <button className="link" onClick={() => setRadius(null)}>会社の見た目に戻す</button> : <span className="small muted">会社の見た目</span>}
          </div>
        </div>
        <SaveRow id="look" busy={busy} disabled={!changed} onSave={() => void act('look', () => api.siteChat.save({ title, greeting, position, icon, look: { primary, radius } }), '保存しました')} />
      </div>
      <div className="site-chat-previews" aria-label="見た目の見本">
        <div className="site-chat-preview pc">
          <iframe key={version} title="パソコンの見本" src={frame} />
          <span className={`site-chat-fab${logo ? ' logo' : ''}`} style={logo ? { borderColor: fabColor, [position]: 0 } : { background: fabColor, [position]: 0 }} aria-hidden="true">
            {logo ? <img src={logo} alt="" /> : (
              <svg viewBox="0 0 24 24" width="24" height="24" style={{ color: 'var(--site-chat-on-primary, #fff)' }}>
                <path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill="currentColor" />
              </svg>
            )}
          </span>
        </div>
        <div className="site-chat-preview phone"><iframe key={version} title="スマホの見本" src={frame} /></div>
      </div>
    </div>
  );
}

/** 置き方: 置いてよいサイト・貼る 1 行・鍵の作り直し・1 日の上限。 */
function PlacePart({ view, busy, act }: PartProps) {
  const c = view.state.config;
  const [domains, setDomains] = useState<string[]>(c.domains);
  const [limit, setLimit] = useState(String(c.dailyLimit));
  const [copied, setCopied] = useState(false);
  useEffect(() => { setDomains(c.domains); setLimit(String(c.dailyLimit)); }, [c]);
  const key = view.state.publicKey;
  const line = key ? `<script src="${location.origin}/v1/public/site-chat/${key}/widget.js" async></script>` : '';
  const shown = [...domains, ...Array(Math.max(0, SITE_CHAT_DOMAINS_MAX - domains.length)).fill('')].slice(0, SITE_CHAT_DOMAINS_MAX);
  const clean = shown.map((d) => d.trim()).filter(Boolean);
  const changed = JSON.stringify(clean) !== JSON.stringify(c.domains) || Number(limit) !== c.dailyLimit;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(line);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="site-chat-part">
      <div className="field">
        <label>置いてよいサイト</label>
        {shown.map((d, i) => (
          <input key={i} aria-label={`置いてよいサイト ${i + 1}`} value={d} placeholder="www.example.jp" onChange={(e) => setDomains(shown.map((x, j) => (j === i ? e.target.value : x)))} />
        ))}
      </div>
      <div className="field">
        <label htmlFor="site-chat-limit">1 日の質問の上限</label>
        <input id="site-chat-limit" type="number" min={0} max={SITE_CHAT_DAILY_MAX} value={limit} onChange={(e) => setLimit(e.target.value)} />
      </div>
      <SaveRow id="place" busy={busy} disabled={!changed} onSave={() => void act('place', () => api.siteChat.save({ domains: clean, dailyLimit: Number(limit) }), '保存しました')} />
      {key && (
        <div className="field">
          <label>サイトに貼る 1 行</label>
          <pre className="site-chat-line">{line}</pre>
          <div className="row">
            <button className="btn small" onClick={() => void copy()}>{copied ? 'コピーしました' : 'コピー'}</button>
            <button className="btn small ghost" disabled={!!busy} onClick={() => {
              if (confirm('鍵を作り直しますか。いまサイトに貼ってある 1 行は動かなくなります。')) void act('renew', () => api.siteChat.renewKey(), '鍵を作り直しました。新しい 1 行を貼り直してください');
            }}>鍵を作り直す</button>
          </div>
        </div>
      )}
    </div>
  );
}
