/**
 * @file 会社の決まりづくりの画面（仕様書 第63章）。
 *
 * - {@link CompanyRules}: 管理者ページの「会社の決まり」と、セットアップウィザードの段で使う。見直すとよいこと・勧める決まり・聞く・約束の確かめ・決める・知らせる
 * - {@link CompanyRuleReader}: 従業員が、決めた決まりを読むページ（`/rules/{ID}`）
 *
 * 下書きは文書の前に「あなたの会社の約束になること」を見せる。長い条文を読まずに決めても、何を約束したかが分かるようにするため（第63.5節の 5）。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  COMPANY_RULE_DOC_LABELS, type CompanyRuleAnswer, type CompanyRuleDecidedView, type CompanyRuleDocKind, type CompanyRuleDraftView, type CompanyRuleField, type CompanyRuleQuestion,
  type CompanyRuleReading, type CompanyRuleReview, type CompanyRulesOverview, type WorkRulesForm,
} from '@m2office/shared';
import { api, describeError } from './api.js';

const jstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const jstDay = (iso: string) => new Date(iso).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' });

/** 押している間は止め、失敗の理由を出す。 */
function useAct() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await f(); return true; } catch (e) { setError(describeError(e, 'できませんでした')); return false; } finally { setBusy(false); }
  }, []);
  return { busy, run, setError, view: error ? <p className="error">{error}</p> : null };
}

/** 決まりの本文。見出し（第○条・附則・## …）を太字にし、`marks` の行に色を付ける。 */
function RuleBody({ text, marks }: { text: string; marks?: Set<number> }) {
  return (
    <div className="rule-body">
      {text.split('\n').map((line, i) => {
        const mark = marks?.has(i) ? ' rule-new' : '';
        if (!line.trim()) return null;
        if (line.startsWith('## ')) return <h4 key={i} className={mark}>{line.slice(3)}</h4>;
        if (/^第\d+条（.+）$/.test(line) || line === '附則') return <h4 key={i} className={mark}>{line}</h4>;
        return <p key={i} className={`${/^(（\d+）|・)/.test(line) ? 'rule-item' : ''}${mark}`}>{line}</p>;
      })}
    </div>
  );
}

/** 直した決まりで、いまの決まりに無い行（条の番号の違いは数えない）と、無くなった行。 */
export function ruleChanges(before: string, after: string): { added: Set<number>; removed: string[] } {
  const plain = (l: string) => l.replace(/^第\d+条/, '').trim();
  // 施行日と、文書の末尾の表示は比べない（決めるたびに変わるため）
  const main = (s: string) => s.split(/\n附則\n|\n## この文書について/)[0]!.split('\n');
  const old = new Set(main(before).map(plain));
  const lines = main(after);
  const now = new Set(lines.map(plain));
  return { added: new Set(lines.flatMap((l, i) => (plain(l) && !old.has(plain(l)) ? [i] : []))), removed: [...old].filter((l) => l && !now.has(l)) };
}

const EMPTY: CompanyRuleAnswer = { state: 'answered', picks: [], texts: {}, numbers: {} };

/** 問いの欄 1 つ。 */
function Field({ f, value, onChange }: { f: CompanyRuleField; value: CompanyRuleAnswer; onChange: (v: CompanyRuleAnswer) => void }) {
  const id = `rule-${f.id}`;
  return (
    <div className="field rule-field">
      <label htmlFor={id}>{f.label}</label>
      {f.type === 'shifts' ? (
        <textarea id={id} rows={3} value={value.texts[f.id] ?? ''} placeholder={f.placeholder} onChange={(e) => onChange({ ...value, texts: { ...value.texts, [f.id]: e.target.value } })} />
      ) : f.type === 'time' ? (
        <input id={id} type="time" value={value.texts[f.id] ?? ''} onChange={(e) => onChange({ ...value, texts: { ...value.texts, [f.id]: e.target.value } })} />
      ) : f.type === 'text' ? (
        <input id={id} value={value.texts[f.id] ?? ''} placeholder={f.placeholder} onChange={(e) => onChange({ ...value, texts: { ...value.texts, [f.id]: e.target.value } })} />
      ) : (
        <span className="rule-number">
          <input id={id} type="number" min={f.min ?? 1} max={f.type === 'day' ? 31 : f.max} inputMode="numeric" value={value.numbers[f.id] ?? ''}
            onChange={(e) => {
              const { [f.id]: _old, ...numbers } = value.numbers;
              onChange({ ...value, numbers: e.target.value === '' ? numbers : { ...numbers, [f.id]: Number(e.target.value) } });
            }} />
          {f.type === 'day' ? '日' : f.type === 'number' ? f.unit : '円'}
        </span>
      )}
    </div>
  );
}

/** 問い 1 つ。選ぶか、下の欄に自由に書いて答える。 */
function Question({ draft, onDraft }: { draft: CompanyRuleDraftView; onDraft: (d: CompanyRuleDraftView) => void }) {
  const q = draft.question as CompanyRuleQuestion;
  const [value, setValue] = useState<CompanyRuleAnswer>(EMPTY);
  const [text, setText] = useState('');
  const act = useAct();
  const head = useRef<HTMLHeadingElement>(null);
  // 次の問いに進んだら欄を空にし、問いの文に目線を戻す
  const first = useRef(true);
  useEffect(() => {
    setValue(EMPTY);
    setText('');
    if (first.current) { first.current = false; return; }
    head.current?.focus();
  }, [q.id]);
  const send = (answer: CompanyRuleAnswer) => void act.run(async () => onDraft(await api.companyRules.answer(draft.id, q.id, answer)));
  const toggle = (id: string) => setValue((v) => ({ ...v, picks: q.multiple ? (v.picks.includes(id) ? v.picks.filter((p) => p !== id) : [...v.picks, id]) : [id] }));
  const byId = (id: string) => q.allFields.find((f) => f.id === id)!;
  return (
    <div className="rule-question">
      <p className="muted small">{q.block && `${q.block}　`}{draft.step} / {draft.total}</p>
      <h4 ref={head} tabIndex={-1}>{q.text}</h4>
      {q.hint && <p className="muted small">{q.hint}</p>}
      <form onSubmit={(e) => { e.preventDefault(); send(value); }}>
        {q.choices.length > 0 && (
          <fieldset className="rule-choices" disabled={act.busy}>
            <legend className="sr-only">{q.topic}</legend>
            {q.choices.map((c) => (
              <div key={c.id}>
                <label className="rule-choice">
                  <input type={q.multiple ? 'checkbox' : 'radio'} name={q.id} checked={value.picks.includes(c.id)} onChange={() => toggle(c.id)} />
                  <span>{c.label}</span>
                </label>
                {value.picks.includes(c.id) && c.fields?.map((id) => <Field key={id} f={byId(id)} value={value} onChange={setValue} />)}
              </div>
            ))}
          </fieldset>
        )}
        {q.fields.map((f) => <Field key={f.id} f={f} value={value} onChange={setValue} />)}
        {act.view}
        <div className="row rule-row">
          <button className="btn" disabled={act.busy || (q.choices.length > 0 && value.picks.length === 0)}>{act.busy ? '進めています…' : '次へ'}</button>
          {!q.required && <button type="button" className="btn ghost" disabled={act.busy} onClick={() => send({ ...EMPTY, state: 'undecided' })}>まだ決めていない</button>}
          {!q.own && <button type="button" className="btn ghost" disabled={act.busy} onClick={() => send({ ...EMPTY, state: 'omakase' })}>おまかせ</button>}
        </div>
      </form>
      <form className="rule-free" onSubmit={(e) => { e.preventDefault(); void act.run(async () => onDraft(await api.companyRules.answerText(draft.id, text))); }}>
        <input value={text} aria-label="自分の言葉で答える" placeholder="自分の言葉で答える（いくつ分をまとめて書いても構いません）" onChange={(e) => setText(e.target.value)} />
        <button className="btn ghost" disabled={act.busy || !text.trim()}>送る</button>
      </form>
    </div>
  );
}

/** 人事・給与の設定で分かっている答え。違うところの印を外すと、その問いだけを続けて聞く。 */
function Preset({ draft, onDraft }: { draft: CompanyRuleDraftView; onDraft: (d: CompanyRuleDraftView) => void }) {
  const preset = draft.preset!;
  const [off, setOff] = useState<string[]>([]);
  const act = useAct();
  return (
    <form className="rule-question" onSubmit={(e) => { e.preventDefault(); void act.run(async () => onDraft(await api.companyRules.preset(draft.id, preset.items.map((i) => i.question.id).filter((id) => !off.includes(id))))); }}>
      <p className="muted small">{preset.block}</p>
      <h4>いまの設定では、こうなっています。このままでよいですか</h4>
      <fieldset className="rule-choices" disabled={act.busy}>
        <legend className="sr-only">{preset.block}</legend>
        {preset.items.map((i) => (
          <label key={i.question.id} className="rule-choice">
            <input type="checkbox" checked={!off.includes(i.question.id)} onChange={(e) => setOff((v) => (e.target.checked ? v.filter((x) => x !== i.question.id) : [...v, i.question.id]))} />
            <span><span className="muted small">{i.question.topic}</span><br />{i.text}</span>
          </label>
        ))}
      </fieldset>
      <div className="row rule-row">
        <button className="btn" disabled={act.busy}>{off.length === 0 ? 'このままでよい' : off.length === preset.items.length ? 'すべて聞いてもらう' : `印を外した ${off.length} つだけ、聞いてもらう`}</button>
      </div>
      {act.view}
    </form>
  );
}

/** 就業規則の形（短い形・ふつうの形）。10 人以上の会社では選べないので出さない。 */
function FormSwitch({ draft, onDraft }: { draft: CompanyRuleDraftView; onDraft: (d: CompanyRuleDraftView) => void }) {
  const act = useAct();
  if (!draft.form || draft.form.fixed) return null;
  const value = draft.form.value;
  const FORMS: [WorkRulesForm, string][] = [['short', '短い形'], ['normal', 'ふつうの形（特別な休み・休職・守ること・処分も入れる）']];
  return (
    <>
      <div className="segmented" role="group" aria-label="就業規則の形">
        {FORMS.map(([id, label]) => (
          <button key={id} type="button" className={value === id ? 'on' : ''} aria-pressed={value === id} disabled={act.busy} onClick={() => value !== id && void act.run(async () => onDraft(await api.companyRules.form(draft.id, id)))}>{label}</button>
        ))}
      </div>
      {act.view}
    </>
  );
}

/** 従業員の代表の意見を聴いた日と名前。離れた欄に移ったときに残す。 */
function Hearing({ draft, onDraft }: { draft: CompanyRuleDraftView; onDraft: (d: CompanyRuleDraftView) => void }) {
  const h = draft.hearing!;
  const [on, setOn] = useState(h.on);
  const [name, setName] = useState(h.name);
  const act = useAct();
  const save = () => { if (on && (on !== h.on || name !== h.name)) void act.run(async () => onDraft(await api.companyRules.hearing(draft.id, { on, name }))); };
  return (
    <div className="rule-hearing">
      <h4>従業員の代表の意見</h4>
      <p className="small">{h.nameNeeded
        ? '下書きと意見書の用紙を代表に渡し、意見を聴いてから決めます。代表は、管理職でない人の中から、従業員が投票や挙手で選びます。'
        : '小さな子がいる人の働き方は、決める前に従業員の代表の意見を聴きます。代表は、管理職でない人の中から、従業員が投票や挙手で選びます。'}</p>
      <Files docs={draft.docs.map((d) => d.kind).filter((k) => k !== 'filing' && (h.nameNeeded || k === 'childcare'))} base={(d, format) => api.companyRules.file(draft.id, d, format)} />
      <div className="row rule-row">
        <label className="rule-from">聴いた日 <input type="date" max={jstToday()} value={on} onChange={(e) => setOn(e.target.value)} onBlur={save} /></label>
        {h.nameNeeded && <label className="rule-from">代表の名前 <input value={name} onChange={(e) => setName(e.target.value)} onBlur={save} /></label>}
      </div>
      {act.view}
    </div>
  );
}

/** 従業員に不利になる直しと、だれに・なぜを書く欄。止めない。 */
function Worse({ draft, onDraft }: { draft: CompanyRuleDraftView; onDraft: (d: CompanyRuleDraftView) => void }) {
  const [who, setWho] = useState(draft.change.who);
  const [why, setWhy] = useState(draft.change.why);
  const act = useAct();
  const save = () => { if (who !== draft.change.who || why !== draft.change.why) void act.run(async () => onDraft(await api.companyRules.change(draft.id, { who, why }))); };
  return (
    <div className="rule-worse">
      <h4>会社だけでは決められないことがあります</h4>
      <ul className="rule-promises">{draft.worse.map((w) => <li key={w}>{w}</li>)}</ul>
      <p className="small">従業員に不利になる直しは、わけを説明して、一人ひとりの同意をもらうのが確かなやり方です。書いたことは、従業員への知らせに入ります。</p>
      <div className="field rule-field"><label htmlFor="rule-worse-who">だれに関わるか</label><input id="rule-worse-who" value={who} onChange={(e) => setWho(e.target.value)} onBlur={save} /></div>
      <div className="field rule-field"><label htmlFor="rule-worse-why">なぜ変えるか</label><textarea id="rule-worse-why" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} onBlur={save} /></div>
      {act.view}
    </div>
  );
}

/** 答えの一覧。「答え直す」でその問いをもう一度聞く。 */
function Answers({ draft, onDraft }: { draft: CompanyRuleDraftView; onDraft: (d: CompanyRuleDraftView) => void }) {
  const act = useAct();
  if (draft.answered.length === 0) return null;
  return (
    <details className="rule-details">
      <summary>答えたこと <span className="muted small">{draft.answered.length} 件</span></summary>
      <ul className="rule-answers">
        {draft.answered.map((a) => (
          <li key={a.question.id}>
            <span><span className="muted small">{a.question.topic}</span><br />{a.text}</span>
            <button type="button" className="link-btn" disabled={act.busy} onClick={() => void act.run(async () => onDraft(await api.companyRules.askAgain(draft.id, a.question.id)))}>答え直す</button>
          </li>
        ))}
      </ul>
      {act.view}
    </details>
  );
}

/** Word と PDF のボタン。 */
function Files({ base, docs }: { base: (doc: CompanyRuleDocKind, format: 'pdf' | 'docx') => Promise<void>; docs: CompanyRuleDocKind[] }) {
  const act = useAct();
  return (
    <>
      <div className="row rule-row">
        {docs.map((doc) => (
          <span key={doc} className="rule-file">
            <span className="small">{COMPANY_RULE_DOC_LABELS[doc]}</span>
            <button type="button" className="btn ghost small" disabled={act.busy} onClick={() => void act.run(() => base(doc, 'pdf'))}>PDF</button>
            <button type="button" className="btn ghost small" disabled={act.busy} onClick={() => void act.run(() => base(doc, 'docx'))}>Word</button>
          </span>
        ))}
      </div>
      {act.view}
    </>
  );
}

/** 聞き終えた下書き。約束になることを確かめ、直し、決める。 */
function DraftReview({ draft, onDraft, onDecided }: { draft: CompanyRuleDraftView; onDraft: (d: CompanyRuleDraftView) => void; onDecided: (effects: string[]) => void }) {
  const act = useAct();
  const fix = useAct();
  const [text, setText] = useState('');
  const [changed, setChanged] = useState<string[]>([]);
  const [from, setFrom] = useState(jstToday());
  const [doc, setDoc] = useState<CompanyRuleDocKind>('main');
  const shown = draft.docs.find((d) => d.kind === doc) ?? draft.docs[0];
  const diff = useMemo(() => (draft.currentBody && draft.docs[0] ? ruleChanges(draft.currentBody, draft.docs[0].body) : null), [draft]);
  const law = draft.promises.filter((p) => p.law);
  const revise = () => void fix.run(async () => {
    const r = await api.companyRules.revise(draft.id, text);
    setText('');
    setChanged(r.changed);
    onDraft(r.draft);
  });
  return (
    <>
      <FormSwitch draft={draft} onDraft={onDraft} />
      <h4>{law.length > 0 ? 'あなたの会社が決めたこと' : 'あなたの会社の約束になること'}</h4>
      <ul className="rule-promises">
        {draft.promises.filter((p) => !p.law).map((p, i) => <li key={i}>{p.text}{p.added && <>{' '}<span className="badge muted-badge">会社が足した文</span></>}</li>)}
      </ul>
      {law.length > 0 && (
        <details className="rule-details">
          <summary>法律で決まっていること（どの会社も同じ） <span className="muted small">{law.length} 件</span></summary>
          <ul className="rule-promises">{law.map((p, i) => <li key={i}>{p.text}</li>)}</ul>
        </details>
      )}
      {draft.notes.length > 0 && (
        <details className="rule-details">
          <summary>知っておいてほしいこと <span className="muted small">{draft.notes.length} 件</span></summary>
          <ul className="rule-promises">{draft.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </details>
      )}
      {draft.later.length > 0 && <p className="small">後で決めること: {draft.later.join('、')}</p>}
      {draft.additions.map((a) => (
        <div key={a.id} className="rule-addition">
          <span><strong>{a.heading}</strong>　{a.text}{a.caution && <span className="muted small rule-caution">{a.caution}</span>}</span>
          <button type="button" className="link-btn" disabled={fix.busy} onClick={() => void fix.run(async () => { setChanged([]); onDraft(await api.companyRules.removeAddition(draft.id, a.id)); })}>削除</button>
        </div>
      ))}
      <form className="rule-free" onSubmit={(e) => { e.preventDefault(); revise(); }}>
        <input value={text} aria-label="直したいこと" placeholder={`直したいことを書く${draft.from ? '' : `（例: ${draft.kind === 'work-rules' ? '辞めるときは 2 週間前までにして' : '宿泊は 1 万円までにして'}）`}`} onChange={(e) => setText(e.target.value)} />
        <button className="btn ghost" disabled={fix.busy || !text.trim()}>{fix.busy ? '直しています…' : '直す'}</button>
      </form>
      {changed.length > 0 && <p className="ok-msg small">直しました（{changed.join('、')}）</p>}
      {fix.view}
      {diff && (
        <p className="small">いまの決まりからの違い: {diff.added.size === 0 && diff.removed.length === 0 ? 'ありません' : `足すか直した行 ${diff.added.size}・無くなる行 ${diff.removed.length}`}</p>
      )}
      <details className="rule-details">
        <summary>本文を読む</summary>
        {draft.docs.length > 1 && (
          <div className="segmented" role="group" aria-label="文書">
            {draft.docs.map((d) => <button key={d.kind} type="button" className={shown?.kind === d.kind ? 'on' : ''} aria-pressed={shown?.kind === d.kind} onClick={() => setDoc(d.kind)}>{COMPANY_RULE_DOC_LABELS[d.kind]}</button>)}
          </div>
        )}
        {shown && <RuleBody text={shown.body} marks={shown.kind === 'main' ? diff?.added : undefined} />}
        {diff && diff.removed.length > 0 && shown?.kind === 'main' && (
          <div className="rule-removed"><p className="small muted">無くなる行</p>{diff.removed.map((l, i) => <p key={i}>{l}</p>)}</div>
        )}
        <Files docs={draft.docs.map((d) => d.kind)} base={(d, format) => api.companyRules.file(draft.id, d, format)} />
      </details>
      <Answers draft={draft} onDraft={onDraft} />
      {draft.worse.length > 0 && <Worse draft={draft} onDraft={onDraft} />}
      {draft.hearing && <Hearing draft={draft} onDraft={onDraft} />}
      {draft.problems.map((p) => <p key={p} className="error">{p}</p>)}
      <div className="row rule-row">
        <label className="rule-from">使い始める日 <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <button type="button" className="btn" disabled={act.busy || !from || draft.problems.length > 0 || (!!draft.hearing && (!draft.hearing.on || (draft.hearing.nameNeeded && !draft.hearing.name)))}
          onClick={() => void act.run(async () => onDecided((await api.companyRules.decide(draft.id, from)).effects))}>
          {act.busy ? '決めています…' : '会社の決まりにする'}
        </button>
      </div>
      {act.view}
    </>
  );
}

/** 決めた決まり 1 つ。知らせる・書き出す・直す・開いた日。 */
function Decided({ d, onChanged, onRevise, effects }: { d: CompanyRuleDecidedView; onChanged: () => Promise<void>; onRevise: () => Promise<void>; effects: string[] | null }) {
  const act = useAct();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState(d.message);
  const [mail, setMail] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const last = d.notices[0];
  const notify = () => void act.run(async () => {
    const r = await api.companyRules.notify(d.draftId, message, mail);
    setSent([...(r.users ? [`${r.users} 人に知らせました`] : []), ...(r.mailRunId ? ['メールの下書きを作っています。承認トレイで確かめると送ります'] : [])].join('。'));
    setOpen(false);
    await onChanged();
  });
  return (
    <div className="card rule-card">
      <h3>{d.title} <span className="badge ok">決めた</span></h3>
      <p className="muted small">第 {d.version} 版・{d.effectiveFrom} から</p>
      {d.related.map((x) => <p key={x.knowledgeId} className="small"><a href={`/rules/${encodeURIComponent(x.knowledgeId)}`} target="_blank" rel="noopener">{x.title}</a></p>)}
      {effects && <ul className="rule-promises">{effects.map((e) => <li key={e}>{e}</li>)}</ul>}
      <div className="row rule-row">
        <button type="button" className="btn small" aria-expanded={open} onClick={() => setOpen(!open)}>従業員に知らせる</button>
        <a className="btn ghost small" href={`/rules/${encodeURIComponent(d.knowledgeId)}`} target="_blank" rel="noopener">読む</a>
        {d.revisable ? <button type="button" className="btn ghost small" disabled={act.busy} onClick={() => void act.run(onRevise)}>直す</button>
          : <span className="muted small">直すには、この決まりを足したクルーを入れ直してください</span>}
      </div>
      {open && (
        <div className="rule-notify">
          <textarea rows={3} value={message} aria-label="知らせる文" onChange={(e) => setMessage(e.target.value)} />
          {d.mailable > 0 && (
            <label className="rule-choice"><input type="checkbox" checked={mail} onChange={(e) => setMail(e.target.checked)} /><span>アカウントの無い {d.mailable} 人にも、メールで送る（送る前に、承認トレイで確かめます）</span></label>
          )}
          <button type="button" className="btn small" disabled={act.busy || !message.trim()} onClick={notify}>{act.busy ? '知らせています…' : '知らせる'}</button>
        </div>
      )}
      {sent && <p className="ok-msg small">{sent}</p>}
      {d.filing && (d.filing.filedOn ? (
        <p className="small">{d.filing.filedOn} に労働基準監督署に届け出た　<button type="button" className="link-btn" disabled={act.busy} onClick={() => void act.run(async () => { await api.companyRules.filed(d.draftId, false); await onChanged(); })}>元に戻す</button></p>
      ) : (
        <div className="row rule-row">
          <span className="small">労働基準監督署への届出が要ります。</span>
          <button type="button" className="btn ghost small" disabled={act.busy} onClick={() => void act.run(async () => { await api.companyRules.filed(d.draftId, true); await onChanged(); })}>届け出た</button>
        </div>
      ))}
      {d.links.length > 0 && <div className="row rule-row">{d.links.map((l) => <a key={l.label} className="small" href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a>)}</div>}
      <Files docs={d.docs} base={(doc, format) => api.companyRules.file(d.draftId, doc, format)} />
      {last && (
        <details className="rule-details">
          <summary>{jstDay(last.notifiedAt)} に知らせた <span className="muted small">開いた人 {last.people.filter((p) => p.openedAt).length} / {last.people.filter((p) => p.how === 'app').length}</span></summary>
          <ul className="rule-answers">
            {last.people.map((p, i) => <li key={i}><span>{p.name}</span><span className="muted small">{p.how === 'mail' ? 'メールで送った' : p.openedAt ? `${jstDay(p.openedAt)} に開いた` : 'まだ'}</span></li>)}
          </ul>
        </details>
      )}
      {act.view}
    </div>
  );
}

/** 見直すとよいこと 1 つ（第63.19.4節）。1 年の見直しは、決まりごとの約束を並べて見せる。 */
function Review({ r, busy, onRevise, onKeep }: { r: CompanyRuleReview; busy: boolean; onRevise: (kind: CompanyRuleDraftView['kind']) => void; onKeep: () => void }) {
  return (
    <div className="card rule-card">
      <p><strong>{r.title}</strong>{r.kind === 'law' && <>{' '}<span className="badge warn">法律が変わった</span></>}<br /><span className="muted small">{r.why}</span></p>
      {r.checks.map((c) => (
        <details key={c.title} className="rule-details">
          <summary>{c.title} <span className="muted small">約束 {c.promises.length} 件</span></summary>
          <ul className="rule-promises">{c.promises.map((p, i) => <li key={i}>{p}</li>)}</ul>
          <button type="button" className="btn ghost small" disabled={busy} onClick={() => onRevise(c.kind)}>直す</button>
        </details>
      ))}
      <div className="row rule-row">
        {r.ruleKind && <button type="button" className="btn small" disabled={busy} onClick={() => onRevise(r.ruleKind!)}>直す</button>}
        {r.keepable && <button type="button" className={`btn small${r.kind === 'yearly' ? '' : ' ghost'}`} disabled={busy} onClick={onKeep}>{r.kind === 'yearly' ? '変わっていない' : 'このままにする'}</button>}
      </div>
    </div>
  );
}

/** 働いている人の数と、残業があるかを、1 度だけ聞く（人数は、人事の台帳が無い会社だけ）。 */
function Headcount({ known, onSaved }: { known: number | null; onSaved: (o: CompanyRulesOverview) => void }) {
  const [n, setN] = useState('');
  const [overtime, setOvertime] = useState<boolean | null>(null);
  const act = useAct();
  const count = known ?? (n === '' ? null : Number(n));
  return (
    <form className="card rule-card" onSubmit={(e) => { e.preventDefault(); void act.run(async () => onSaved(await api.companyRules.settings({ ...(known === null ? { headcount: Number(n) } : {}), ...(overtime === null ? {} : { overtime }) }))); }}>
      {known === null && (
        <>
          <label htmlFor="rule-headcount">社長のほかに、何人が働いていますか（パートとアルバイトも数えます）</label>
          <div className="row rule-row"><span className="rule-number"><input id="rule-headcount" type="number" min={0} max={100000} required inputMode="numeric" value={n} onChange={(e) => setN(e.target.value)} />人</span></div>
        </>
      )}
      {(count ?? 0) > 0 && (
        <fieldset className="rule-choices">
          <legend>残業や、休みの日の仕事はありますか</legend>
          {([[true, 'ある'], [false, '無い']] as const).map(([v, label]) => <label key={label} className="rule-choice"><input type="radio" name="rule-overtime" checked={overtime === v} onChange={() => setOvertime(v)} /><span>{label}</span></label>)}
        </fieldset>
      )}
      <div className="row rule-row"><button className="btn small" disabled={act.busy || count === null || (count > 0 && overtime === null)}>次へ</button></div>
      {act.view}
    </form>
  );
}

/**
 * 会社の決まりづくり。上から、勧める決まり（3 つまで）・下書き・決めた決まり。
 *
 * @param onChanged 決まりが増えたか変わったとき（呼ぶ側が一覧を読み直す）
 * @param after 勧める決まりの下に置くもの（管理者ページでは、登録した決まりの一覧）
 */
export function CompanyRules({ onChanged, after }: { onChanged: () => Promise<void> | void; after?: ReactNode }) {
  const [data, setData] = useState<CompanyRulesOverview | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [just, setJust] = useState<{ draftId: string; effects: string[] } | null>(null);
  const act = useAct();
  const load = useCallback(async () => setData(await api.companyRules.overview()), []);
  useEffect(() => { void act.run(load); }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return act.view ?? <p className="muted">読み込み中…</p>;
  const put = (d: CompanyRuleDraftView) => setData((o) => o && ({ ...o, drafts: o.drafts.some((x) => x.id === d.id) ? o.drafts.map((x) => (x.id === d.id ? d : x)) : [d, ...o.drafts], recommendations: o.recommendations.filter((r) => r.kind !== d.kind), others: o.others.filter((r) => r.kind !== d.kind) }));
  const start = async (kind: CompanyRuleDraftView['kind']) => { const d = await api.companyRules.start(kind); put(d); setOpenId(d.id); };
  const nothing = data.recommendations.length === 0 && data.drafts.length === 0 && data.decided.length === 0;
  return (
    <>
      {data.reviews.length > 0 && (
        <section aria-label="見直すとよいこと">
          <h3>見直すとよいこと</h3>
          {data.reviews.map((r) => <Review key={r.key} r={r} busy={act.busy} onRevise={(kind) => void act.run(() => start(kind))} onKeep={() => void act.run(async () => setData(await api.companyRules.keepReview(r.key)))} />)}
        </section>
      )}
      {data.termsTold && <p className="muted small">就業規則と労働条件の食い違いを、人事・給与の担当に知らせました</p>}
      {data.nearTen && (
        <div className="card rule-card">
          <p>{data.nearTen}</p>
          <button type="button" className="btn ghost small" disabled={act.busy} onClick={() => void act.run(async () => setData(await api.companyRules.settings({ closeNearTen: true })))}>閉じる</button>
        </div>
      )}
      {(data.headcount === null || (data.headcount > 0 && data.overtime === null && data.recommendations.length > 0)) && <Headcount known={data.headcount} onSaved={setData} />}
      {data.recommendations.length > 0 && (
        <section aria-label="あるとよい決まり">
          <h3>あるとよい決まり</h3>
          {data.recommendations.map((r) => (
            <div key={r.id} className="card rule-card rule-recommend">
              <span><strong>{r.label}</strong>{r.required && <>{' '}<span className="badge">法律で要る</span></>}<br /><span className="muted small">{r.reason}</span></span>
              {r.kind ? <button type="button" className="btn small" disabled={act.busy} onClick={() => void act.run(() => start(r.kind!))}>{r.id === r.kind ? '作る' : '開く'}</button>
                : r.link && (
                  <div className="row rule-row">
                    <a className="btn ghost small" href={r.link.url} target="_blank" rel="noopener noreferrer">{r.link.label}</a>
                    {r.id === 'agreement36' && <button type="button" className="link-btn" disabled={act.busy} onClick={() => void act.run(async () => setData(await api.companyRules.settings({ agreement36: true })))}>済んでいる</button>}
                  </div>
                )}
            </div>
          ))}
        </section>
      )}
      {data.drafts.map((d) => (
        <div key={d.id} className="card rule-card">
          <h3>{d.label} <span className="badge muted-badge">下書き（まだ会社の決まりではありません）</span></h3>
          {d.from && <p className="muted small">クルー「{d.from.crew}」（作った人: {d.from.author}）が足した決まり</p>}
          {openId === d.id ? (
            <>
              {d.question ? <>{d.answered.length === 0 && <FormSwitch draft={d} onDraft={put} />}{d.preset ? <Preset key={d.preset.block} draft={d} onDraft={put} /> : <Question draft={d} onDraft={put} />}<Answers draft={d} onDraft={put} /></>
                : <DraftReview draft={d} onDraft={put} onDecided={(effects) => { setJust({ draftId: d.id, effects }); setOpenId(null); void act.run(async () => { await load(); await onChanged(); }); }} />}
              <div className="row rule-row">
                <button type="button" className="btn ghost small" onClick={() => setOpenId(null)}>閉じる</button>
                <button type="button" className="btn ghost small" disabled={act.busy} onClick={() => { if (confirm('この下書きを削除しますか')) void act.run(async () => { await api.companyRules.drop(d.id); setOpenId(null); await load(); }); }}>下書きを削除</button>
              </div>
            </>
          ) : <button type="button" className="btn small" onClick={() => setOpenId(d.id)}>{d.question ? `続きから答える（残り ${d.total - d.step + 1} 問）` : '下書きを確かめる'}</button>}
        </div>
      ))}
      {data.decided.map((d) => <Decided key={`${d.draftId}:${d.version}`} d={d} effects={just?.draftId === d.draftId ? just.effects : null} onChanged={load} onRevise={() => start(d.kind)} />)}
      {data.headcount !== null && (data.others.length > 0 || (nothing && !data.notNeeded)) && (
        <div className="row rule-row">
          {data.others.map((o) => <button key={o.kind} type="button" className="btn ghost small" disabled={act.busy} onClick={() => void act.run(() => start(o.kind))}>{o.label}を作る{o.from && <span className="muted small">（{o.from.crew}・{o.from.author}）</span>}</button>)}
        </div>
      )}
      {!data.registered && data.drafts.length === 0 && (
        data.notNeeded
          ? <p className="muted small">「今は要らない」にしています　<button type="button" className="link-btn" disabled={act.busy} onClick={() => void act.run(async () => { setData(await api.companyRules.settings({ notNeeded: false })); await onChanged(); })}>元に戻す</button></p>
          : <button type="button" className="link-btn" disabled={act.busy} onClick={() => void act.run(async () => { setData(await api.companyRules.settings({ notNeeded: true })); await onChanged(); })}>今は要らない</button>
      )}
      {act.view}
      {after}
    </>
  );
}

/** 従業員が、決めた決まりを読むページ。開くと、開いた日が残る（「読みました」は押させない）。 */
export function CompanyRuleReader({ knowledgeId }: { knowledgeId: string }) {
  const [rule, setRule] = useState<CompanyRuleReading | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setRule(null);
    setError(null);
    api.companyRules.read(knowledgeId).then(setRule).catch((e) => setError(describeError(e, '読み込めませんでした')));
  }, [knowledgeId]);
  if (error) return <p className="error">{error}</p>;
  if (!rule) return <p className="muted">読み込み中…</p>;
  return (
    <article className="card rule-reader">
      <h2>{rule.title}</h2>
      {rule.effectiveFrom && <p className="muted small">第 {rule.version} 版・{rule.effectiveFrom} から{rule.effectiveFrom > jstToday() ? '（まだ始まっていません）' : ''}</p>}
      <RuleBody text={rule.body} />
      <Files docs={rule.poster ? ['main', 'poster'] : ['main']} base={(doc, format) => api.companyRules.readFile(knowledgeId, doc, format)} />
    </article>
  );
}
