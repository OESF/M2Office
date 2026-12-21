/**
 * @file プロジェクト管理の画面（仕様書 第62.10節）。一覧（気にするべき順）・プロジェクト 1 件（ゴール・AI の一言・ガント・ボード・一覧・記録）・自分の作業。
 *
 * 計画は、やりたいことを書けば AI が案を作る（足りなければ 3 つまで聞く）。進み具合は「書く」に打つか秘書に話せば記録する。
 * 決まった値は欄でも入れられる（作業を足す・担当・日付・状態）。日付と遅れはサーバーのプログラムが計算し、画面は表すだけにする。
 * 人ごとの数（作業の数・遅れの数）は出さない（第62.12節）。説明文は常には出さない（原則 u11）。結果の知らせは押したボタンの横に出す（原則 u12）。
 * 協力者（社外の人と、アカウントの無い社内の人）も担当にでき、ほかの道具の表を取り込み、作業の表を CSV で保存できる（第62.19節）。
 * 秘書がプロジェクトを直し終えたら読み直す（`changeKey`）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PROJECT_EVENT_KIND_LABELS, PROJECT_IMPACT_LABELS, PROJECT_LIMITS, PROJECT_STATUS_LABELS, PROJECT_TASK_STATUSES, PROJECT_TASK_STATUS_LABELS,
  type ProjectCalendarChoice, type ProjectImpact, type ProjectStatus, type ProjectTaskStatus,
} from '@m2office/shared';
import { api, describeError, type MyProjectTaskView, type ProjectDetailView, type ProjectListView, type ProjectReportView } from './api.js';
import { BackButton } from './back-button.js';
import { ExportButton } from './ExportButton.js';
import { useBriefNote } from './save.js';
import { ganttDayWidth, ganttDays, ganttLayout, ganttZoomFor, shiftDay, type GanttZoom } from './gantt.js';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const md = (d: string | null) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '未定');
const when = (iso: string) => new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const IMPACT_BADGE: Record<ProjectImpact, string> = { large: 'badge danger', medium: 'badge warn', small: 'badge' };
const STATUS_BADGE: Record<ProjectTaskStatus, string> = { todo: 'badge', doing: 'badge info', review: 'badge warn', done: 'badge ok', blocked: 'badge danger' };
type Users = { id: string; name: string }[];

type Note = { kind: 'ok' | 'error'; text: string } | null;

/** 担当の欄の値（`u:` は会社の人、`p:` は協力者）。 */
const whoValue = (t: { assigneeId: string; partnerId: string }) => (t.partnerId ? `p:${t.partnerId}` : t.assigneeId ? `u:${t.assigneeId}` : '');
const whoPatch = (v: string) => (v.startsWith('p:') ? { partnerId: v.slice(2) } : v.startsWith('u:') ? { assigneeId: v.slice(2) } : { assigneeId: '', partnerId: '' });

/** 担当の選択肢（会社の人と協力者）。 */
function WhoOptions({ users, d }: { users: Users; d: ProjectDetailView }) {
  return (
    <>
      <option value="">担当なし</option>
      {users.map((u) => <option key={u.id} value={`u:${u.id}`}>{u.name}</option>)}
      {d.partners.length > 0 && <optgroup label="協力者">{d.partners.map((x) => <option key={x.id} value={`p:${x.id}`}>{x.label}</option>)}</optgroup>}
    </>
  );
}
function NoteText({ note: given }: { note: Note }) {
  const note = useBriefNote(given);
  return note ? <span className={`inquiries-note is-${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</span> : null;
}

/** 書く欄の結果を 1 行にする。 */
function reportLine(r: ProjectReportView): Note {
  if (r.handover?.length) return { kind: 'ok', text: [...r.done.map((x) => `${x}を記録しました`), ...r.handover, ...r.refused].join('。') };
  if (r.refused.length) return { kind: 'error', text: r.refused.join('。') };
  if (r.done.length) return { kind: 'ok', text: `${r.done.join('・')}を記録しました` };
  if (r.candidates.length) return { kind: 'error', text: `どの作業のことか決められませんでした（${r.candidates.map((c) => c.title).slice(0, 3).join('・')} など）。作業の名前を入れて書いてください` };
  return { kind: 'error', text: 'どの作業のことか分かりませんでした' };
}

/**
 * プロジェクト管理の画面。
 *
 * @param mine 自分の作業を開いているか
 * @param projectId 開いているプロジェクト（無ければ一覧）
 * @param onGo 一覧・自分の作業・プロジェクトを開く
 * @param changeKey 秘書がプロジェクトを直し終えるたびに変わる値。変わったら読み直す
 */
export function Projects({ mine, projectId, onGo, changeKey = '' }: {
  mine: boolean; projectId: string | null;
  onGo: (to: { mine: boolean; projectId: string | null }) => void;
  changeKey?: string;
}) {
  const [users, setUsers] = useState<Users | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.projects.overview().then((r) => setUsers(r.users)).catch((e) => setError(describeError(e, '読めませんでした'))); }, []);
  if (error) return <p className="error">{error}</p>;
  if (!users) return <p className="muted">読み込んでいます…</p>;
  if (projectId) return <ProjectView key={projectId} id={projectId} users={users} changeKey={changeKey} onBack={() => onGo({ mine: false, projectId: null })} />;
  return (
    <div className="projects">
      <div className="segmented" role="tablist" aria-label="プロジェクト">
        <button role="tab" aria-selected={!mine} className={!mine ? 'on' : ''} onClick={() => onGo({ mine: false, projectId: null })}>プロジェクト</button>
        <button role="tab" aria-selected={mine} className={mine ? 'on' : ''} onClick={() => onGo({ mine: true, projectId: null })}>自分の作業</button>
      </div>
      {mine
        ? <MyTasks changeKey={changeKey} onOpen={(id) => onGo({ mine: false, projectId: id })} />
        : <ProjectList users={users} changeKey={changeKey} onOpen={(id) => onGo({ mine: false, projectId: id })} />}
    </div>
  );
}

/** プロジェクトの一覧（気にするべき順）と、新しいプロジェクトの入口。 */
function ProjectList({ users, changeKey, onOpen }: { users: Users; changeKey: string; onOpen: (id: string) => void }) {
  const [items, setItems] = useState<ProjectListView[] | null>(null);
  const [closed, setClosed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.projects.list(closed).then((r) => { setItems(r.items); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [closed, changeKey]);
  return (
    <div className="projects-stack">
      <NewProject users={users} onCreated={onOpen} />
      <div className="row"><ImportButton onDone={onOpen} /></div>
      {error && <p className="error">{error}</p>}
      {items && items.length === 0 && <p className="muted">{closed ? 'プロジェクトがありません。' : '動いているプロジェクトはありません。'}</p>}
      <div className="projects-cards">
        {items?.map((i) => (
          <button key={i.project.id} className="card projects-card" onClick={() => onOpen(i.project.id)}>
            <span className="row projects-card-head">
              <strong>{i.project.name}</strong>
              {i.impact && <span className={IMPACT_BADGE[i.impact]}>遅れ {PROJECT_IMPACT_LABELS[i.impact]}</span>}
              {i.project.status !== 'active' && <span className="badge">{PROJECT_STATUS_LABELS[i.project.status]}</span>}
              {i.project.visibility === 'members' && <span className="badge">メンバーだけ</span>}
            </span>
            <span className="projects-bar" aria-label={`進んだ割合 ${i.progress}%`}><span style={{ width: `${i.progress}%` }} /></span>
            <span className="small muted">
              {i.ownerName}・期日 {md(i.project.dueOn)}
              {i.forecastEnd && i.project.dueOn && i.forecastEnd > i.project.dueOn ? `・見込み ${md(i.forecastEnd)}` : ''}
              {i.nextMilestone ? `・次の節目 ${i.nextMilestone.title}（${md(i.nextMilestone.dueOn)}）` : ''}
            </span>
            {i.project.summary && <span className="small">{i.project.summary}</span>}
          </button>
        ))}
      </div>
      <label className="row small"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} />終わったものも見る</label>
    </div>
  );
}

/** 新しいプロジェクト（やりたいことを書けば AI が計画の案を作る。手で作ることもできる）。 */
function NewProject({ users, onCreated }: { users: Users; onCreated: (id: string) => void }) {
  const [request, setRequest] = useState('');
  const [questions, setQuestions] = useState<string[] | null>(null);
  const [answers, setAnswers] = useState('');
  const [membersOnly, setMembersOnly] = useState(false);
  const [manual, setManual] = useState(false);
  const [name, setName] = useState('');
  const [due, setDue] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const visibility = membersOnly ? 'members' as const : 'company' as const;
  const plan = (withAnswers: boolean) => {
    setBusy(true);
    setNote(null);
    api.projects.plan({ request, ...(withAnswers ? { answers } : {}), visibility }).then((r) => {
      if (r.status === 'questions') { setQuestions(r.questions); return; }
      onCreated(r.projectId);
    }).catch((e) => setNote({ kind: 'error', text: describeError(e, '計画の案を作れませんでした') })).finally(() => setBusy(false));
  };
  const create = () => {
    setBusy(true);
    api.projects.create({ name, dueOn: due || null, visibility, memberIds: members }).then((r) => onCreated(r.projectId))
      .catch((e) => setNote({ kind: 'error', text: describeError(e, '作れませんでした') })).finally(() => setBusy(false));
  };
  return (
    <div className="card projects-stack projects-new">
      {!manual && (
        <>
          <textarea value={request} rows={2} maxLength={PROJECT_LIMITS.textChars} aria-label="新しいプロジェクト" placeholder="例: 4 月に駅前に 2 号店を開く準備をしたい。田中さんと鈴木さんと"
            onChange={(e) => { setRequest(e.target.value); setQuestions(null); }} />
          {questions && (
            <div className="projects-stack">
              <ol className="projects-questions">{questions.map((q) => <li key={q}>{q}</li>)}</ol>
              <textarea value={answers} rows={2} maxLength={PROJECT_LIMITS.textChars} aria-label="答え" onChange={(e) => setAnswers(e.target.value)} />
            </div>
          )}
        </>
      )}
      {manual && (
        <div className="row projects-form">
          <input value={name} maxLength={PROJECT_LIMITS.nameChars} placeholder="名前" aria-label="名前" onChange={(e) => setName(e.target.value)} />
          <label className="projects-field small">期日<input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
          <select multiple value={members} aria-label="メンバー" onChange={(e) => setMembers(Array.from(e.target.selectedOptions, (o) => o.value))}>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </div>
      )}
      <div className="row projects-form">
        {!manual && !questions && <button className="btn small" disabled={busy || !request.trim()} onClick={() => plan(false)}>{busy ? '計画の案を作っています…' : '計画を作る'}</button>}
        {!manual && questions && <button className="btn small" disabled={busy || !answers.trim()} onClick={() => plan(true)}>{busy ? '計画の案を作っています…' : '答えて計画を作る'}</button>}
        {manual && <button className="btn small" disabled={busy || !name.trim()} onClick={create}>作る</button>}
        <label className="row small"><input type="checkbox" checked={membersOnly} onChange={(e) => setMembersOnly(e.target.checked)} />メンバーだけ</label>
        <button className="btn ghost small" onClick={() => setManual(!manual)}>{manual ? 'AI に計画を作ってもらう' : '手で作る'}</button>
        <NoteText note={note} />
      </div>
    </div>
  );
}

type Tab = 'gantt' | 'board' | 'list' | 'log';

/** プロジェクト 1 件。 */
function ProjectView({ id, users, changeKey, onBack }: { id: string; users: Users; changeKey: string; onBack: () => void }) {
  const [d, setD] = useState<ProjectDetailView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('gantt');
  const [edit, setEdit] = useState(false);
  const load = useCallback(() => {
    api.projects.get(id).then((r) => { setD(r); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [id]);
  useEffect(load, [load, changeKey]);
  if (error) return <><BackButton label="プロジェクトの一覧" onClick={onBack} /><p className="error">{error}</p></>;
  if (!d) return <p className="muted">読み込んでいます…</p>;
  const p = d.project;
  const owner = d.role === 'owner';
  return (
    <div className="projects projects-stack">
      <BackButton label="プロジェクトの一覧" onClick={onBack} />
      <div className="row projects-head">
        <h3>{p.name}</h3>
        {p.status !== 'active' && <span className="badge">{PROJECT_STATUS_LABELS[p.status]}</span>}
        {owner && <button className="btn ghost small" aria-expanded={edit} onClick={() => setEdit(!edit)}>ゴールを直す</button>}
        <ExportButton kind="project" id={p.id} />
        <CsvButton id={p.id} name={p.name} />
        {d.canEdit && <ImportButton projectId={p.id} onDone={() => load()} />}
      </div>
      {edit && owner && <GoalForm d={d} users={users} onSaved={() => { setEdit(false); load(); }} onRemoved={onBack} />}
      <div className="card projects-goal">
        {p.purpose && <p>{p.purpose}</p>}
        {p.doneWhen.length > 0 && <ul className="projects-done-when">{p.doneWhen.map((x) => <li key={x}>{x}</li>)}</ul>}
        <p className="small">
          責任者 {d.ownerName}・期日 {md(p.dueOn)}・終わる見込み {md(d.forecastEnd)}
          {d.shortBy > 0 && <strong className="projects-short">（{d.shortBy} 営業日足りません）</strong>}
        </p>
        {p.priorities && <p className="small muted projects-pre">{p.priorities}</p>}
        <span className="projects-bar" aria-label={`進んだ割合 ${d.progress}%`}><span style={{ width: `${d.progress}%` }} /></span>
        {p.summary && <p className="projects-summary">{p.summary}</p>}
      </div>
      {d.alerts.length > 0 && (
        <div className="projects-stack">
          {d.alerts.map((a) => (
            <div key={a.id} className={`card projects-alert is-${a.impact}`}>
              <span className={IMPACT_BADGE[a.impact]}>響き {PROJECT_IMPACT_LABELS[a.impact]}</span>{' '}
              「{a.taskTitle}」{a.kind === 'overdue' ? '期日を過ぎています' : a.kind === 'not_started' ? '始める日を過ぎています' : '期日に間に合わない見込みです'}
              {a.slipDays > 0 && <>（{a.slipDays} 営業日はみ出す見込み）</>}
              {a.remedies.length > 0 && <ul className="small">{a.remedies.map((r) => <li key={r}>{r}</li>)}</ul>}
            </div>
          ))}
        </div>
      )}
      {d.canEdit && <WriteBox projectId={p.id} onDone={load} />}
      <div className="segmented" role="tablist" aria-label="表し方">
        {(['gantt', 'board', 'list', 'log'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {t === 'gantt' ? 'ガント' : t === 'board' ? 'ボード' : t === 'list' ? '一覧' : '記録'}
          </button>
        ))}
      </div>
      {tab === 'gantt' && <Gantt d={d} onChanged={load} />}
      {tab === 'board' && <Board d={d} onChanged={load} />}
      {tab === 'list' && <TaskList d={d} users={users} onChanged={load} />}
      {tab === 'log' && <Log d={d} />}
      <Members d={d} users={users} onChanged={load} />
      <Partners d={d} users={users} onChanged={load} />
    </div>
  );
}

/** 作業の表を CSV で保存する（第62.19.5節）。 */
function CsvButton({ id, name }: { id: string; name: string }) {
  const [note, setNote] = useState<Note>(null);
  return (
    <>
      <button className="btn ghost small" onClick={() => { api.projects.saveCsv(id, name).then(() => setNote(null)).catch((e) => setNote({ kind: 'error', text: describeError(e, '保存できませんでした') })); }}>CSV</button>
      <NoteText note={note} />
    </>
  );
}

/** ほかの道具の表（Backlog の課題・Excel の工程表など）を取り込む（第62.19.4節）。`projectId` があればそこに足す。 */
function ImportButton({ projectId, onDone }: { projectId?: string; onDone: (projectId: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const pick = (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    api.projects.importTable(f, projectId)
      .then((r) => {
        const rest = [
          r.duplicates ? `同じ題名の ${r.duplicates} 件は足していません` : '',
          r.unknownPeople.length ? `担当が分からなかった名前: ${r.unknownPeople.join('・')}` : '',
          r.skipped.length ? `読めなかった行: ${r.skipped.slice(0, 5).map((x) => `${x.row} 行目（${x.reason}）`).join('・')}${r.skipped.length > 5 ? ` ほか ${r.skipped.length - 5} 件` : ''}` : '',
        ].filter(Boolean);
        setNote({ kind: 'ok', text: `作業 ${r.tasks} 件と節目 ${r.milestones} 件を取り込みました${rest.length ? `。${rest.join('。')}` : ''}` });
        onDone(r.projectId);
      })
      .catch((e) => setNote({ kind: 'error', text: describeError(e, '取り込めませんでした') }))
      .finally(() => { setBusy(false); if (input.current) input.current.value = ''; });
  };
  return (
    <>
      <input ref={input} type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => pick(e.target.files?.[0])} />
      <button className="btn ghost small" disabled={busy} onClick={() => input.current?.click()}>{busy ? '取り込んでいます…' : '表を取り込む'}</button>
      <NoteText note={note} />
    </>
  );
}

/** 協力者（社外の人と、アカウントの無い社内の人。足す・窓口・メールアドレス・問い合わせ・外す。第62.19.1節）。 */
function Partners({ d, users, onChanged }: { d: ProjectDetailView; users: Users; onChanged: () => void }) {
  const [name, setName] = useState('');
  const [company, setCompany] = useState('');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState<Note>(null);
  const contacts = users.filter((u) => d.members.some((m) => m.userId === u.id));
  const fail = (e: unknown, text: string) => setNote({ kind: 'error', text: describeError(e, text) });
  const add = () => {
    api.projects.addPartner(d.project.id, { name, company, email })
      .then((r) => {
        setName(''); setCompany(''); setEmail('');
        setNote({ kind: 'ok', text: r.linked === 'hr' ? '人事の台帳の人として足しました' : r.linked === 'card' ? '会社の名刺に結んで足しました' : r.created ? '足しました' : 'すでにいる協力者です' });
        onChanged();
      })
      .catch((e) => fail(e, '足せませんでした'));
  };
  if (!d.canEdit && d.partners.length === 0) return null;
  return (
    <section className="projects-stack">
      <h4>協力者</h4>
      {d.partners.length > 0 && (
        <ul className="projects-members">
          {d.partners.map((x) => (
            <li key={x.id} className="row">
              <span>{x.label}</span>
              {x.hrEmployeeId && <span className="badge">人事の台帳</span>}
              {x.cardId && <span className="badge">名刺</span>}
              <span className="small muted">作業 {x.openTasks} 件{x.lastMailAt ? `・問い合わせ ${when(x.lastMailAt)}` : ''}</span>
              {d.canEdit && (
                <>
                  <select value={x.contactId} aria-label="窓口" onChange={(e) => { api.projects.updatePartner(x.id, { contactId: e.target.value }).then(onChanged).catch((er) => fail(er, '直せませんでした')); }}>
                    <option value="">窓口: {d.ownerName}</option>
                    {contacts.filter((u) => u.id !== d.project.ownerId).map((u) => <option key={u.id} value={u.id}>窓口: {u.name}</option>)}
                  </select>
                  {!x.hrEmployeeId && <PartnerEmail partnerId={x.id} email={x.email} onSaved={onChanged} onError={(er) => fail(er, '直せませんでした')} />}
                  {x.email && x.openTasks > 0 && (
                    <button className="btn ghost small" onClick={() => { api.projects.askPartner(d.project.id, x.id).then(() => setNote({ kind: 'ok', text: `${x.label}への問い合わせのメールを下書きしています。届いた確認で宛先と本文を確かめてください` })).catch((er) => fail(er, '下書きできませんでした')); }}>問い合わせる</button>
                  )}
                  <button className="btn ghost small" onClick={() => { api.projects.removePartner(x.id).then(onChanged).catch((er) => fail(er, '外せませんでした')); }}>外す</button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {d.canEdit && d.partners.length < PROJECT_LIMITS.partners && (
        <div className="row projects-form">
          <input value={name} maxLength={100} placeholder="名前" aria-label="協力者の名前" onChange={(e) => setName(e.target.value)} />
          <input value={company} maxLength={200} placeholder="会社（社内の人なら空）" aria-label="会社" onChange={(e) => setCompany(e.target.value)} />
          <input type="email" value={email} maxLength={320} placeholder="メールアドレス" aria-label="メールアドレス" onChange={(e) => setEmail(e.target.value)} />
          <button className="btn small" disabled={!name.trim()} onClick={add}>足す</button>
        </div>
      )}
      <NoteText note={note} />
    </section>
  );
}

/** 協力者のメールアドレス（離れたら保存）。 */
function PartnerEmail({ partnerId, email, onSaved, onError }: { partnerId: string; email: string; onSaved: () => void; onError: (e: unknown) => void }) {
  const [v, setV] = useState(email);
  useEffect(() => setV(email), [email]);
  return (
    <input type="email" value={v} maxLength={320} placeholder="メールアドレス" aria-label="メールアドレス" className="projects-email"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => { if (v.trim() !== email) api.projects.updatePartner(partnerId, { email: v.trim() }).then(onSaved).catch(onError); }} />
  );
}

/** ゴールと設定を直す（責任者だけ）。 */
function GoalForm({ d, users, onSaved, onRemoved }: { d: ProjectDetailView; users: Users; onSaved: () => void; onRemoved: () => void }) {
  const p = d.project;
  const [name, setName] = useState(p.name);
  const [purpose, setPurpose] = useState(p.purpose);
  const [doneWhen, setDoneWhen] = useState(p.doneWhen.join('\n'));
  const [due, setDue] = useState(p.dueOn ?? '');
  const [priorities, setPriorities] = useState(p.priorities);
  const [status, setStatus] = useState<ProjectStatus>(p.status);
  const [membersOnly, setMembersOnly] = useState(p.visibility === 'members');
  const [ownerId, setOwnerId] = useState(p.ownerId);
  const [keys, setKeys] = useState(p.meetingKeys.join('、'));
  const [weekly, setWeekly] = useState(!p.weeklyOff);
  const [space, setSpace] = useState(p.chatSpace);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const save = () => {
    setBusy(true);
    api.projects.update(p.id, {
      name, purpose, doneWhen: doneWhen.split('\n').map((x) => x.trim()).filter(Boolean), dueOn: due || null, priorities, status,
      visibility: membersOnly ? 'members' : 'company', ownerId, meetingKeys: keys.split(/[、,\s]+/).map((x) => x.trim()).filter(Boolean),
      ...(weekly === p.weeklyOff ? { weeklyOff: !weekly } : {}), ...(space.trim() !== p.chatSpace ? { chatSpace: space.trim() } : {}),
    }).then(onSaved).catch((e) => setNote({ kind: 'error', text: describeError(e, '直せませんでした') })).finally(() => setBusy(false));
  };
  return (
    <div className="card projects-stack projects-goal-form">
      <label className="projects-field">名前<input value={name} maxLength={PROJECT_LIMITS.nameChars} onChange={(e) => setName(e.target.value)} /></label>
      <label className="projects-field">目的<textarea rows={2} value={purpose} onChange={(e) => setPurpose(e.target.value)} /></label>
      <label className="projects-field">終わりの姿（1 行に 1 つ）<textarea rows={3} value={doneWhen} onChange={(e) => setDoneWhen(e.target.value)} /></label>
      <label className="projects-field">大事にすること<textarea rows={2} value={priorities} onChange={(e) => setPriorities(e.target.value)} /></label>
      <div className="row projects-form">
        <label className="projects-field small">期日<input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
        <label className="projects-field small">状態
          <select value={status} onChange={(e) => setStatus(e.target.value as ProjectStatus)}>
            {(Object.keys(PROJECT_STATUS_LABELS) as ProjectStatus[]).map((s) => <option key={s} value={s}>{PROJECT_STATUS_LABELS[s]}</option>)}
          </select>
        </label>
        <label className="projects-field small">責任者
          <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
        </label>
        <label className="projects-field small">会議を結ぶ言葉<input value={keys} onChange={(e) => setKeys(e.target.value)} /></label>
        <label className="row small"><input type="checkbox" checked={membersOnly} onChange={(e) => setMembersOnly(e.target.checked)} />メンバーだけ</label>
        <label className="row small"><input type="checkbox" checked={weekly} onChange={(e) => setWeekly(e.target.checked)} />週の報告</label>
        {weekly && <label className="projects-field small">週の報告を流す Chat のスペース<input value={space} maxLength={300} placeholder="例: 営業部" onChange={(e) => setSpace(e.target.value)} /></label>}
      </div>
      <div className="row">
        <button className="btn small" disabled={busy || !name.trim()} onClick={save}>保存</button>
        {!sure && <button className="btn ghost small" onClick={() => setSure(true)}>削除</button>}
        {sure && <button className="btn danger small" disabled={busy} onClick={() => { api.projects.remove(p.id).then(onRemoved).catch((e) => setNote({ kind: 'error', text: describeError(e, '削除できませんでした') })); }}>削除する（元に戻せません）</button>}
        <NoteText note={note} />
      </div>
    </div>
  );
}

/** 書く欄（打った一言を AI が作業に振り分ける）。 */
function WriteBox({ projectId, onDone }: { projectId?: string; onDone: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const write = () => {
    setBusy(true);
    api.projects.write(text, projectId).then((r) => {
      const n = reportLine(r);
      if (n?.kind === 'ok') setText('');
      setNote(n);
      onDone();
    }).catch((e) => setNote({ kind: 'error', text: describeError(e, '書けませんでした') })).finally(() => setBusy(false));
  };
  return (
    <div className="projects-stack projects-write">
      <textarea value={text} rows={2} maxLength={PROJECT_LIMITS.textChars} aria-label="書く" placeholder="例: チラシは半分できた。金曜には終わりそう"
        onChange={(e) => setText(e.target.value)} />
      <div className="row">
        <button className="btn small" disabled={busy || !text.trim()} onClick={write}>{busy ? '読み取っています…' : '書く'}</button>
        <NoteText note={note} />
      </div>
    </div>
  );
}

/**
 * ガントチャート（日付はサーバーの計算のまま。遅れの見込みは棒の先に足して表す）。
 * 棒とひし形を横に動かすと、始める日と期日をその日数だけずらす（人が決めた日付になり、後ろの作業はサーバーがずらす。第62.5節）。
 */
function Gantt({ d, onChanged }: { d: ProjectDetailView; onChanged: () => void }) {
  const t = today();
  const layout = useMemo(() => ganttLayout(d.tasks, d.project.dueOn, t), [d, t]);
  const days = useMemo(() => ganttDays(layout.from, layout.days), [layout]);
  const [zoom, setZoom] = useState<GanttZoom | null>(null);
  const [drag, setDrag] = useState<{ id: string; x0: number; shift: number } | null>(null);
  const [note, setNote] = useState<Note>(null);
  const moved = useRef(false);
  if (!d.tasks.length) return <p className="muted">まだ作業がありません。</p>;
  const z = zoom ?? ganttZoomFor(layout.days);
  const w = ganttDayWidth(z);
  const canMove = (k: ProjectDetailView['tasks'][number]) => d.canEdit && k.status !== 'done' && !!k.dueOn && !d.tasks.some((c) => c.parentId === k.id);
  const offset = (id: string) => (drag && drag.id === id ? drag.shift * w : 0);
  const start = (k: ProjectDetailView['tasks'][number]) => (e: React.PointerEvent<SVGElement>) => {
    if (!canMove(k)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    moved.current = false;
    setDrag({ id: k.id, x0: e.clientX, shift: 0 });
  };
  const move = (e: React.PointerEvent<SVGElement>) => {
    if (!drag) return;
    const n = Math.round((e.clientX - drag.x0) / w);
    if (n !== drag.shift) { moved.current = true; setDrag({ ...drag, shift: n }); }
  };
  const end = () => {
    if (!drag) return;
    const k = d.tasks.find((x) => x.id === drag.id);
    const n = drag.shift;
    setDrag(null);
    if (!k || !n || !moved.current) return;
    const patch = k.kind === 'milestone' || !k.startOn ? { dueOn: shiftDay(k.dueOn!, n) } : { startOn: shiftDay(k.startOn, n), dueOn: shiftDay(k.dueOn!, n) };
    api.projects.updateTask(k.id, patch)
      .then((r) => { setNote(r.conflicts?.length ? { kind: 'error', text: `日付が前の作業と重なっています: ${r.conflicts.join('・')}` } : { kind: 'ok', text: `${k.title}を${Math.abs(n)}日${n > 0 ? '後ろ' : '前'}にずらしました` }); onChanged(); })
      .catch((err) => setNote({ kind: 'error', text: describeError(err) }));
  };
  const rowH = 28;
  const head = 34;
  const label = 200;
  const width = label + layout.days * w;
  const height = head + layout.rows.length * rowH + 4;
  const rowOf = new Map(layout.rows.map((r, i) => [r.item.id, i]));
  const x = (n: number) => label + n * w;
  return (
    <div className="projects-stack">
    <div className="row">
      <div className="segmented" role="group" aria-label="縮め方">
        {(['day', 'week', 'month'] as const).map((v) => (
          <button key={v} className={z === v ? 'on' : ''} aria-pressed={z === v} onClick={() => setZoom(v)}>{v === 'day' ? '日' : v === 'week' ? '週' : '月'}</button>
        ))}
      </div>
      <NoteText note={note} />
    </div>
    <div className="projects-gantt" role="figure" aria-label="ガントチャート">
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        {days.map((day, i) => {
          const wd = new Date(`${day}T00:00:00Z`).getUTCDay();
          const first = day.endsWith('-01') || i === 0;
          return (
            <g key={day}>
              {(wd === 0 || wd === 6) && <rect className="g-off" x={x(i)} y={head} width={w} height={height - head} />}
              {(w >= 12 || (w >= 6 && wd === 1)) && <text className="g-day" x={x(i) + w / 2} y={head - 6} textAnchor="middle">{w >= 12 ? Number(day.slice(8)) : md(day)}</text>}
              {first && <text className="g-month" x={x(i) + 2} y={12}>{Number(day.slice(5, 7))}月</text>}
            </g>
          );
        })}
        {layout.rows.map((r, i) => {
          const y = head + i * rowH;
          const task = d.tasks.find((k) => k.id === r.item.id)!;
          const cls = `g-bar${task.critical ? ' is-critical' : ''}${task.status === 'done' ? ' is-done' : ''}`;
          return (
            <g key={r.item.id}>
              <text className={`g-label${task.status === 'done' ? ' is-done' : ''}`} x={8 + r.depth * 14} y={y + rowH / 2 + 4}>
                {task.title.length > 14 ? `${task.title.slice(0, 13)}…` : task.title}
                <title>{`${task.title}（${task.assigneeName || '担当なし'}・${PROJECT_TASK_STATUS_LABELS[task.status]}・${md(task.startOn)}〜${md(task.dueOn)}）`}</title>
              </text>
              {task.kind === 'milestone' && r.start !== null && (
                <path className={`g-milestone${task.status === 'done' ? ' is-done' : ''}${canMove(task) ? ' is-movable' : ''}`} d={`M ${x(r.start) + w / 2 + offset(task.id)} ${y + 6} l 8 8 l -8 8 l -8 -8 z`}
                  onPointerDown={start(task)} onPointerMove={move} onPointerUp={end} onPointerCancel={() => setDrag(null)}><title>{`${task.title}（${md(task.dueOn)}）`}</title></path>
              )}
              {task.kind === 'task' && r.start !== null && r.end !== null && (
                <>
                  <rect className={`${cls}${canMove(task) ? ' is-movable' : ''}`} x={x(r.start) + 1 + offset(task.id)} y={y + 7} width={Math.max((r.end - r.start) * w - 2, 3)} height={rowH - 14} rx={3}
                    onPointerDown={start(task)} onPointerMove={move} onPointerUp={end} onPointerCancel={() => setDrag(null)}>
                    <title>{`${task.title}（${task.assigneeName || '担当なし'}・${md(task.startOn)}〜${md(task.dueOn)}）`}</title>
                  </rect>
                  {r.lateEnd !== null && r.lateEnd > r.end && <rect className="g-late" x={x(r.end)} y={y + 7} width={(r.lateEnd - r.end) * w} height={rowH - 14} rx={3}><title>{`見込み ${md(task.forecastOn)}`}</title></rect>}
                </>
              )}
            </g>
          );
        })}
        {d.links.map((l) => {
          const a = rowOf.get(l.fromId);
          const b = rowOf.get(l.toId);
          const ra = a === undefined ? null : layout.rows[a]!;
          const rb = b === undefined ? null : layout.rows[b]!;
          if (!ra || !rb || ra.end === null || rb.start === null) return null;
          const x1 = x(ra.end);
          const y1 = head + a! * rowH + rowH / 2;
          const x2 = x(rb.start) + (rb.item.kind === 'milestone' ? w / 2 - 8 : 1);
          const y2 = head + b! * rowH + rowH / 2;
          return <path key={`${l.fromId}-${l.toId}`} className="g-link" d={`M ${x1} ${y1} H ${Math.max(x1 + 4, x2 - 6)} V ${y2} H ${x2}`} />;
        })}
        {layout.today !== null && <line className="g-today" x1={x(layout.today) + w / 2} x2={x(layout.today) + w / 2} y1={head - 2} y2={height} />}
        {layout.due !== null && <line className="g-due" x1={x(layout.due + 1)} x2={x(layout.due + 1)} y1={head - 2} y2={height}><title>{`期日 ${md(d.project.dueOn)}`}</title></line>}
      </svg>
    </div>
    </div>
  );
}

/** ボード（状態ごと）。 */
function Board({ d, onChanged }: { d: ProjectDetailView; onChanged: () => void }) {
  const work = d.tasks.filter((t) => t.kind === 'task' && !d.tasks.some((c) => c.parentId === t.id));
  return (
    <div className="projects-board">
      {PROJECT_TASK_STATUSES.map((s) => (
        <section key={s} className="projects-column">
          <h4>{PROJECT_TASK_STATUS_LABELS[s]}</h4>
          {work.filter((t) => t.status === s).map((t) => (
            <div key={t.id} className={`card projects-task${t.critical ? ' is-critical' : ''}`}>
              <strong>{t.title}</strong>
              <span className="small muted">{t.assigneeName || '担当なし'}・{md(t.dueOn)}まで{t.forecastOn && t.dueOn && t.forecastOn > t.dueOn ? `（見込み ${md(t.forecastOn)}）` : ''}</span>
              {t.blockedReason && <span className="small">{t.blockedReason}</span>}
              {d.canEdit && <StatusPicker taskId={t.id} status={t.status} reason={t.blockedReason} onChanged={onChanged} />}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

/** 状態を変える（止まっているときは理由も）。 */
function StatusPicker({ taskId, status, reason, onChanged }: { taskId: string; status: ProjectTaskStatus; reason: string; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const [why, setWhy] = useState(reason);
  const [note, setNote] = useState<Note>(null);
  const set = (s: ProjectTaskStatus, blockedReason?: string) => {
    api.projects.updateTask(taskId, { status: s, ...(blockedReason !== undefined ? { blockedReason } : {}) })
      .then((r) => { setAsking(false); setNote(r.conflicts?.length ? { kind: 'error', text: `日付が前の作業と重なっています: ${r.conflicts.join('・')}` } : null); onChanged(); })
      .catch((e) => setNote({ kind: 'error', text: describeError(e, '変えられませんでした') }));
  };
  return (
    <span className="row small projects-status">
      <select value={status} aria-label="状態" onChange={(e) => { const s = e.target.value as ProjectTaskStatus; if (s === 'blocked') setAsking(true); else set(s); }}>
        {PROJECT_TASK_STATUSES.map((s) => <option key={s} value={s}>{PROJECT_TASK_STATUS_LABELS[s]}</option>)}
      </select>
      {asking && (
        <>
          <input value={why} placeholder="止まっている理由" aria-label="止まっている理由" onChange={(e) => setWhy(e.target.value)} />
          <button className="btn small" disabled={!why.trim()} onClick={() => set('blocked', why.trim())}>保存</button>
        </>
      )}
      <NoteText note={note} />
    </span>
  );
}

/** 一覧（担当・日付・見込み・状態を直せる。作業と節目を足せる）。 */
function TaskList({ d, users, onChanged }: { d: ProjectDetailView; users: Users; onChanged: () => void }) {
  const [note, setNote] = useState<Note>(null);
  const patch = (taskId: string, p: Parameters<typeof api.projects.updateTask>[1]) => {
    api.projects.updateTask(taskId, p)
      .then((r) => { setNote(r.conflicts?.length ? { kind: 'error', text: `日付が前の作業と重なっています: ${r.conflicts.join('・')}` } : { kind: 'ok', text: '直しました' }); onChanged(); })
      .catch((e) => setNote({ kind: 'error', text: describeError(e, '直せませんでした') }));
  };
  const top = d.tasks.filter((t) => !t.parentId);
  const ordered = top.flatMap((t) => [t, ...d.tasks.filter((c) => c.parentId === t.id)]);
  const after = (id: string) => d.links.filter((l) => l.toId === id).map((l) => d.tasks.find((t) => t.id === l.fromId)?.title).filter(Boolean).join('・');
  return (
    <div className="projects-stack">
      <NoteText note={note} />
      <div className="table-scroll"><table className="table projects-table">
        <thead><tr><th>作業</th><th>担当</th><th>始める日</th><th>期日</th><th>日数</th><th>状態</th><th>前の作業</th><th>結んだもの</th>{d.canEdit && <th />}</tr></thead>
        <tbody>
          {ordered.map((t) => (
            <tr key={t.id} className={t.critical ? 'is-critical' : ''}>
              <td className="projects-wrap">{t.parentId ? '　└ ' : ''}{t.kind === 'milestone' ? '◆ ' : ''}{t.title}{t.estimated && t.kind === 'task' ? <span className="small muted">（日数は推定）</span> : null}</td>
              <td>
                {t.kind === 'task' && d.canEdit
                  ? <select value={whoValue(t)} aria-label="担当" onChange={(e) => patch(t.id, whoPatch(e.target.value))}>
                    <WhoOptions users={users} d={d} />
                  </select>
                  : t.assigneeName}
              </td>
              <td>{t.kind === 'task' && d.canEdit ? <input type="date" value={t.startOn ?? ''} aria-label="始める日" onChange={(e) => patch(t.id, { startOn: e.target.value || null })} /> : md(t.startOn)}</td>
              <td>{d.canEdit ? <input type="date" value={t.dueOn ?? ''} aria-label="期日" onChange={(e) => patch(t.id, { dueOn: e.target.value || null })} /> : md(t.dueOn)}</td>
              <td>{t.kind === 'task' && d.canEdit
                ? <input type="number" min={1} max={PROJECT_LIMITS.estimateDays} value={t.estimateDays} aria-label="日数" className="projects-days" onChange={(e) => { const n = Number(e.target.value); if (n >= 1) patch(t.id, { estimateDays: n }); }} />
                : t.kind === 'task' ? t.estimateDays : ''}</td>
              <td><span className={STATUS_BADGE[t.status]}>{PROJECT_TASK_STATUS_LABELS[t.status]}</span></td>
              <td className="small projects-wrap">{after(t.id)}</td>
              <td className="small projects-wrap"><Refs d={d} taskId={t.id} onChanged={onChanged} /></td>
              {d.canEdit && <td><button className="btn ghost small" onClick={() => { api.projects.removeTask(t.id).then(onChanged).catch((e) => setNote({ kind: 'error', text: describeError(e, '削除できませんでした') })); }}>削除</button></td>}
            </tr>
          ))}
        </tbody>
      </table></div>
      {d.canEdit && <AddTask d={d} users={users} onAdded={onChanged} />}
    </div>
  );
}

/** 作業に結んだもの（開く・外す）と、結ぶ欄（M2Office の画面か Google のファイルの URL を貼る）。 */
function Refs({ d, taskId, onChanged }: { d: ProjectDetailView; taskId: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [note, setNote] = useState<Note>(null);
  const refs = d.refs.filter((r) => r.taskId === taskId);
  const add = () => {
    api.projects.addRef(taskId, url).then(() => { setUrl(''); setOpen(false); setNote(null); onChanged(); })
      .catch((e) => setNote({ kind: 'error', text: describeError(e, '結べませんでした') }));
  };
  return (
    <div className="projects-refs">
      {refs.map((r) => (
        <span key={r.id} className="row">
          {r.kind === 'google'
            ? <a href={r.url} target="_blank" rel="noopener noreferrer">{r.title}</a>
            : <a href={r.url}>{r.title}</a>}
          {d.canEdit && <button className="btn ghost small" aria-label={`${r.title}を外す`} onClick={() => { api.projects.removeRef(d.project.id, r.id).then(onChanged).catch((e) => setNote({ kind: 'error', text: describeError(e, '外せませんでした') })); }}>外す</button>}
        </span>
      ))}
      {d.canEdit && !open && <button className="btn ghost small" onClick={() => setOpen(true)}>結ぶ</button>}
      {open && (
        <span className="row">
          <input value={url} placeholder="画面か Google のファイルの URL" aria-label="結ぶものの URL" onChange={(e) => setUrl(e.target.value)} />
          <button className="btn small" disabled={!url.trim()} onClick={add}>結ぶ</button>
          <button className="btn ghost small" onClick={() => { setOpen(false); setUrl(''); setNote(null); }}>キャンセル</button>
        </span>
      )}
      <NoteText note={note} />
    </div>
  );
}

/** 作業か節目を足す。 */
function AddTask({ d, users, onAdded }: { d: ProjectDetailView; users: Users; onAdded: () => void }) {
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<'task' | 'milestone'>('task');
  const [assignee, setAssignee] = useState('');
  const [days, setDays] = useState('');
  const [after, setAfter] = useState('');
  const [parentId, setParentId] = useState('');
  const [note, setNote] = useState<Note>(null);
  const add = () => {
    api.projects.addTask(d.project.id, {
      title, kind, ...(kind === 'task' ? whoPatch(assignee) : {}), ...(Number(days) >= 1 ? { estimateDays: Number(days) } : {}),
      ...(after ? { after: [after] } : {}), ...(parentId ? { parentId } : {}),
    }).then(() => { setTitle(''); setDays(''); setNote({ kind: 'ok', text: '足しました' }); onAdded(); })
      .catch((e) => setNote({ kind: 'error', text: describeError(e, '足せませんでした') }));
  };
  const tasks = d.tasks.filter((t) => t.kind === 'task');
  return (
    <div className="row projects-form">
      <select value={kind} aria-label="種類" onChange={(e) => setKind(e.target.value as 'task' | 'milestone')}><option value="task">作業</option><option value="milestone">節目</option></select>
      <input value={title} maxLength={PROJECT_LIMITS.titleChars} placeholder="題名" aria-label="題名" onChange={(e) => setTitle(e.target.value)} />
      {kind === 'task' && (
        <>
          <select value={assignee} aria-label="担当" onChange={(e) => setAssignee(e.target.value)}><WhoOptions users={users} d={d} /></select>
          <input type="number" min={1} value={days} placeholder="日数" aria-label="日数" className="projects-days" onChange={(e) => setDays(e.target.value)} />
          <select value={parentId} aria-label="親の作業" onChange={(e) => setParentId(e.target.value)}><option value="">親の作業なし</option>{tasks.filter((t) => !t.parentId).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select>
        </>
      )}
      <select value={after} aria-label="前の作業" onChange={(e) => setAfter(e.target.value)}><option value="">前の作業なし</option>{tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select>
      <button className="btn small" disabled={!title.trim()} onClick={add}>足す</button>
      <NoteText note={note} />
    </div>
  );
}

/** 記録（報告・やり取り・変更・聞き取り・会議・遅れ・週の報告・振り返り。週の報告と振り返りは行を分けて見せる）。 */
function Log({ d }: { d: ProjectDetailView }) {
  if (!d.events.length) return <p className="muted">まだ記録がありません。</p>;
  return (
    <ul className="projects-log">
      {d.events.map((e) => (
        <li key={e.id}><span className="small">{when(e.at)}</span> <span className="badge">{PROJECT_EVENT_KIND_LABELS[e.kind]}</span> {e.text}<span className="small muted">（{e.userName}）</span></li>
      ))}
    </ul>
  );
}

/** メンバー（責任者は足す・外すができる）。 */
function Members({ d, users, onChanged }: { d: ProjectDetailView; users: Users; onChanged: () => void }) {
  const [add, setAdd] = useState('');
  const [note, setNote] = useState<Note>(null);
  const owner = d.role === 'owner';
  const others = users.filter((u) => !d.members.some((m) => m.userId === u.id));
  return (
    <section className="projects-stack">
      <h4>メンバー</h4>
      <ul className="projects-members">
        {d.members.map((m) => (
          <li key={m.userId}>
            {m.name}{m.role === 'owner' ? '（責任者）' : ''}{m.note ? <span className="small muted">・{m.note}</span> : null}
            {owner && m.role !== 'owner' && <button className="btn ghost small" onClick={() => { api.projects.removeMember(d.project.id, m.userId).then(onChanged).catch((e) => setNote({ kind: 'error', text: describeError(e, '外せませんでした') })); }}>外す</button>}
          </li>
        ))}
      </ul>
      {owner && others.length > 0 && (
        <div className="row">
          <select value={add} aria-label="メンバーに入れる人" onChange={(e) => setAdd(e.target.value)}><option value="">メンバーに入れる人</option>{others.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
          <button className="btn small" disabled={!add} onClick={() => { api.projects.addMember(d.project.id, add).then(() => { setAdd(''); onChanged(); }).catch((e) => setNote({ kind: 'error', text: describeError(e, '入れられませんでした') })); }}>入れる</button>
          <NoteText note={note} />
        </div>
      )}
    </section>
  );
}

const GROUP_LABELS: Record<MyProjectTaskView['group'], string> = { late: '遅れ', today: '今日', week: '今週', waiting: 'ほかの人が待っています', later: 'そのほか' };

/** 自分の作業（すべてのプロジェクト。スマホでも使う）。 */
function MyTasks({ changeKey, onOpen }: { changeKey: string; onOpen: (projectId: string) => void }) {
  const [items, setItems] = useState<MyProjectTaskView[] | null>(null);
  const [calendar, setCalendar] = useState<ProjectCalendarChoice>('no');
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    api.projects.mine().then((r) => { setItems(r.items); setCalendar(r.calendar); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [changeKey, n]);
  const reload = () => setN((x) => x + 1);
  // 期日と節目をカレンダーに入れるかは 1 度だけ聞く（第62.18.6節。あとは秘書に話して変える）
  const answer = (choice: 'yes' | 'no') => {
    setCalendar(choice);
    api.projects.setCalendar(choice).catch((e) => { setCalendar(null); setError(describeError(e, '答えを残せませんでした')); });
  };
  if (error) return <p className="error">{error}</p>;
  if (!items) return <p className="muted">読み込んでいます…</p>;
  return (
    <div className="projects-stack">
      {calendar === null && items.length > 0 && (
        <div className="card row projects-calendar-ask">
          <span>自分の作業の期日と節目を、カレンダーに入れますか</span>
          <button className="btn small" onClick={() => answer('yes')}>入れる</button>
          <button className="btn ghost small" onClick={() => answer('no')}>入れない</button>
        </div>
      )}
      <WriteBox onDone={reload} />
      {items.length === 0 && <p className="muted">あなたが担当の作業はありません。</p>}
      {(Object.keys(GROUP_LABELS) as MyProjectTaskView['group'][]).map((g) => {
        const list = items.filter((i) => i.group === g);
        if (!list.length) return null;
        return (
          <section key={g} className="projects-stack">
            <h4>{GROUP_LABELS[g]}</h4>
            {list.map((i) => (
              <div key={i.task.id} className={`card projects-task${g === 'late' ? ' is-late' : ''}`}>
                <span className="row projects-card-head">
                  <strong>{i.task.title}</strong>
                  {i.impact && <span className={IMPACT_BADGE[i.impact]}>遅れ {PROJECT_IMPACT_LABELS[i.impact]}</span>}
                </span>
                <span className="small muted">
                  <button className="link" onClick={() => onOpen(i.projectId)}>{i.projectName}</button>・{md(i.task.startOn)}〜{md(i.task.dueOn)}
                  {i.waitingNames.length > 0 && `・${i.waitingNames.join('・')} さんが待っています`}
                </span>
                {i.task.blockedReason && <span className="small">{i.task.blockedReason}</span>}
                <StatusPicker taskId={i.task.id} status={i.task.status} reason={i.task.blockedReason} onChanged={reload} />
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}
