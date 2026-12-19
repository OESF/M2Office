/**
 * @file 個人設定の画面（プロフィール・Google 連携・秘書・通知・表示・メニューの並び・セキュリティ・利用状況）。
 *
 * @see 仕様書 第6.5節 個人設定
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AVATAR_PRESETS, TEXT_SIZES, TEXT_SIZE_STANDARD, BRIEF_SECTIONS, WEEKLY_SECTIONS, VOICE_CHOICES, VOICE_STYLE_MAX, showsCaptions, DEFAULT_QUIET_HOURS, type AppBindingView, type BriefSettings, type UserSettings } from '@m2office/shared';
import {
  api, describeError, type MyConnectionView,
  type AgentSummary, type ConversationView, type Me, type MemoryView,
  type MyGoogle, type PromotionView, type CardsGoogle, type WordPressUserView,
} from './api.js';
import { useTheme, type ThemeChoice } from './theme.js';
import { useTextSize } from './text-size.js';
import { statusLabel } from './components.js';
import { Icon, SecretaryAvatar } from './nav.js';
import { shrinkPhoto } from './photo.js';
import { KEY_BINDINGS, isTouchOnly, keyLabel } from './keys.js';
import { SaveButton } from './save.js';
import { SortableList } from './Sortable.js';
import { HelpTip, Markdown } from './help.js';
import { profileSections } from './profile-sections.js';
import { playSample } from './voice.js';
import { openMailCategory } from './Mail.js';
import { PAGE_SIZE, Pager, usePaged } from './Pager.js';

/** 通知の種類（個人設定で切れるもの）。 */
type NotificationKindKey = keyof UserSettings['notifications']['kinds'];

/**
 * 個人設定（仕様書 第6.5節）。左ペインの最下部の利用者のカードの歯車のボタンから開く。
 *
 * @remarks
 * 昇華の履歴と会話ログ（第6.5.4節）は、昇華と会話ログの実装とあわせて追加する（Phase 2）。
 */
/**
 * 個人設定の区分（仕様書 第6.5.0節）。
 *
 * @remarks
 * **1 度に 1 区分だけを出す。** すべてを縦に並べると、目的の項目まで画面を延々と送ることになる。
 * 歯車を押したときの一覧も、この表から作る。
 */
export const SETTINGS_SECTIONS = [
  { id: 'profile', label: 'プロフィール', hint: '名前・所属・利用状況' },
  { id: 'google', label: 'Google 連携', hint: 'メール・予定への接続' },
  // 会社に利用者ごとに許可する接続があるときだけ出す（仕様書 第6.5.9節。出し分けは画面の上側で行う）
  { id: 'services', label: 'サービスとの接続', hint: 'Slack などへの接続' },
  { id: 'secretary', label: '秘書', hint: '名前・呼ばれ方・声・アバター・朝のブリーフ' },
  { id: 'notifications', label: '通知', hint: '種類・時間帯・受け取り方' },
  { id: 'memory', label: '記憶とデータ', hint: '記憶・会話ログ・見え方' },
  { id: 'display', label: '表示', hint: '明るさ・メニューの並び' },
  { id: 'keys', label: 'キーボード', hint: 'ショートカットの一覧' },
  { id: 'security', label: 'セキュリティ', hint: 'ログイン中の端末' },
] as const;

/** 個人設定の区分の ID。 */
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id'];

/** 覚えておく先。最後に開いた区分から始める（仕様書 第6.5.0節）。 */
export const SETTINGS_SECTION_KEY = 'm2office.settings-section';

/** 覚えている区分。知らない値なら先頭に戻す。 */
export function rememberedSection(): SettingsSection {
  try {
    const v = localStorage.getItem(SETTINGS_SECTION_KEY);
    if (SETTINGS_SECTIONS.some((x) => x.id === v)) return v as SettingsSection;
  } catch { /* 覚えられなくても動く */ }
  return 'profile';
}

export function Settings({ me, agents, onChanged, section, photo, onPhoto }: {
  /** メニューの並びと表示に使う業務（名刺も業務の 1 つとして入る。第6.1.1節）。 */
  me: Me; agents: { id: string; name: string }[]; onChanged: () => void;
  /** 出す区分（仕様書 第6.5.0節）。 */
  section: SettingsSection;
  /** いまの本人のアバター（URL と出どころ。第6.5.1.2節）。 */
  photo: { url: string | null; source: Me['photoSource'] };
  /** アバターを入れた・削除したとき。左のメニューの本人の表示も変える */
  onPhoto: (photo: { url: string | null; source: Me['photoSource'] }) => void;
}) {
  const [s, setS] = useState<UserSettings | null>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(me.user.displayName);
  const [usage, setUsage] = useState<Awaited<ReturnType<typeof api.myUsage>> | null>(null);
  const [sessions, setSessions] = useState<Awaited<ReturnType<typeof api.mySessions>>['items']>([]);
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({});

  const loadSessions = () => api.mySessions().then((r) => setSessions(r.items));
  useEffect(() => {
    api.mySettings().then(setS).catch((e) => setMsg({ error: e.message }));
    api.myUsage().then(setUsage).catch(() => undefined);
    void loadSessions();
  }, []);

  if (!s) return <p className="muted">読み込み中…</p>;
  const set = <K extends keyof UserSettings>(k: K, v: Partial<UserSettings[K]>) =>
    setS({ ...s, [k]: { ...s[k], ...v } });

  const ordered = orderAgents(agents, s.menu.order);

  // 1 度に 1 区分だけを出す（仕様書 第6.5.0節）
  const on = (id: SettingsSection) => section === id;
  // 通知の種類（仕様書 第6.5.5節）。受け取る種類と、Chat に送る種類（第10.16.5節）の両方に使う
  const notifyGroups = ([
    ['基本', [
      ['brief', 'ブリーフ', '朝・週次', true],
      ['approval', '承認の依頼', '', true],
      ['run', '実行の完了', '', true],
      ['failure', '失敗', '', true],
      ['mail', 'メール', '急ぎのメール（期限が近いもの・すぐ知らせる相手から）', true],
    ]],
    ['業務', [
      ['inventory', '在庫', '残りわずか・無くなる見込み・使用期限', !!(me.inventory)],
      ['attendance', '給与・勤怠', '給与明細・打刻の直し・有給・時間外の上限・有給の取得義務', !!(me.hr || me.hrSelf)],
      ['signage', 'サイネージ', '画面が未接続', !!(me.signage)],
      ['inquiry', '問い合わせ', '次にやることの期限・対応中のまま', !!(me.inquiries)],
      ['competitor', '競合の分析', '探し終えた・見回り終えた', !!(me.competitors)],
      ['announcement', 'お知らせの作成', '出せなかった出し先', !!(me.announcements)],
      ['webReview', 'Webの分析', '月の便り', !!(me.webReview)],
      ['reservation', '予約', '管理者が変えた・取り消した、予約できるものを止めた', !!(me.reservations)],
      ['reception', '受付', '来訪者が来た・返事が無い', !!(me.reception)],
      ['bookkeeping', '帳簿づけ', '締めていない月がある・締めた月の数字を読んだ', !!(me.bookkeeping?.officer || me.bookkeeping?.viewer)],
      ['expense', '経費の精算', '経費が出た・確定した・差し戻された', !!(me.expenses)],
      ['subsidy', '補助金・助成金', '月の案内・「気になる」の締め切り', !!(me.subsidies)],
      ['decision', '意思決定支援', '討論が終わった', !!(me.decisions)],
      ['member', '会員', '週の見立て・LINE の知らせの結果', !!(me.members)],
      ['print', '販促物の作成', '掲示の期間が終わった', !!(me.printDesigns)],
      ['library', 'ナレッジの整理', '古い版が見つかった', !!(me.library)],
      ['contract', '契約', '解約の申し出の期限・契約の終わり・自動更新', !!(me.contracts)],
      ['column', 'コラムの作成', 'テーマ案・予定表・予約', !!(me.webColumns)],
      ['extension', 'クルー', '作ったクルーの決まりの知らせ', true],
    ]],
  ] as [string, [NotificationKindKey, string, string, boolean][]][]);

  return (
    <>
      {msg.error && <p className="error">{msg.error}</p>}

      {on('profile') && <>
      <UsageCard usage={usage} />

      <div className="card">
        <h3>プロフィール</h3>
        <AvatarField photo={photo} onPhoto={onPhoto} />
        <div className="grid2">
          <div className="field"><label>表示名</label><input value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="field"><label>ふりがな</label>
            <input value={s.profile.furigana} onChange={(e) => set('profile', { furigana: e.target.value })} /></div>
        </div>
        <div className="grid2">
          <div className="field"><label>役職・所属</label>
            <input value={s.profile.title} onChange={(e) => set('profile', { title: e.target.value })} /></div>
          <div className="field"><label>タイムゾーン</label>
            <input value={s.profile.timezone} onChange={(e) => set('profile', { timezone: e.target.value })} /></div>
        </div>
        {/* 行程の出発地と朝のブリーフの天気に使う。本人の秘書だけが使い、管理者には見せない（仕様書 第6.5.1節） */}
        <div className="grid2">
          <div className="field"><label>自宅</label>
            <input value={s.profile.home} placeholder="例: 横浜市港北区・日吉駅" onChange={(e) => set('profile', { home: e.target.value })} /></div>
          <div className="field"><label>いつもの勤務地</label>
            <input value={s.profile.workplace} placeholder="空なら会社の住所" onChange={(e) => set('profile', { workplace: e.target.value })} /></div>
        </div>
        <div className="field"><label>メールアドレス</label>
          <input value={me.user.email} disabled /><span className="muted small">Google 側で管理しているため変更できません</span></div>
        <SaveButton run={async () => {
          if (name !== me.user.displayName) await api.saveDisplayName(name);
          await api.saveMySettings('profile', s.profile);
          onChanged();
        }} />
      </div>
      </>}

      {on('google') && <GoogleSettings />}
      {on('google') && <CardsGoogleAuto />}

      {on('services') && <ServicesSettings />}

      {on('secretary') && (
      <>
      <div className="card">
        <h3>秘書</h3>
        <div className="grid2">
          <div className="field"><label>秘書の名前</label>
            <input value={s.secretary.name} placeholder="未設定" onChange={(e) => set('secretary', { name: e.target.value })} /></div>
          <div className="field"><label>自分の呼ばれ方</label>
            <input value={s.secretary.callMe} placeholder={`${me.user.displayName}さん`} onChange={(e) => set('secretary', { callMe: e.target.value })} /></div>
        </div>
        <div className="grid2">
          <div className="field"><label>応対スタイル</label>
            <select value={s.secretary.style} onChange={(e) => set('secretary', { style: e.target.value as 'polite' | 'concise' })}>
              <option value="polite">丁寧</option><option value="concise">簡潔</option>
            </select></div>
          <div className="field"><label>提案の積極性</label>
            <select value={s.secretary.proactivity} onChange={(e) => set('secretary', { proactivity: e.target.value as 'low' | 'normal' | 'high' })}>
              <option value="low">控えめ</option><option value="normal">標準</option><option value="high">積極的</option>
            </select></div>
          {/* 音声で話しかけたときの答え方（仕様書 第6.5.3節）。書いた依頼には、もともと声を使わない */}
          <div className="field"><label>音声で話したとき</label>
            <label className="check">
              <input type="checkbox" checked={s.secretary.speak}
                onChange={(e) => set('secretary', { speak: e.target.checked })} />
              声で答える
            </label>
            {/* 声で答えないときは字幕を消せない。声も文字も無いと答えが伝わらない */}
            <label className="check">
              <input type="checkbox" checked={showsCaptions(s.secretary)} disabled={!s.secretary.speak}
                onChange={(e) => set('secretary', { captions: e.target.checked })} />
              会話を文字で出す
            </label>
          </div>
          <div className="field"><label>声</label>
            <select value={s.secretary.voice} disabled={!s.secretary.speak}
              onChange={(e) => set('secretary', { voice: e.target.value })}>
              <option value="">おまかせ</option>
              {VOICE_CHOICES.map((v) => <option key={v.name} value={v.name}>{v.name}（{v.note}）</option>)}
            </select>
            <span className="muted small">（）内は声の印象の目安です</span>
          </div>
        </div>
        {/* 話し方の指示は幅いっぱいに取り、書いたらすぐ横の「声を試す」で確かめられるようにする（第10.5.8節） */}
        <div className="field"><label>話し方の指示</label>
          <VoiceTest secretary={s.secretary}>
            <input value={s.secretary.voiceStyle} disabled={!s.secretary.speak}
              placeholder="例: 関西弁で話して" maxLength={VOICE_STYLE_MAX}
              onChange={(e) => set('secretary', { voiceStyle: e.target.value.slice(0, VOICE_STYLE_MAX) })} />
          </VoiceTest>
        </div>
        <div className="field">
          <label>アバター</label>
          <div className="avatar-picker">
            <button type="button" title="出さない"
              className={`avatar-choice${s.secretary.avatar === '' ? ' on' : ''}`}
              onClick={() => set('secretary', { avatar: '' })}>
              <SecretaryAvatar avatar="" />
            </button>
            {AVATAR_PRESETS.map((a) => (
              <button key={a.id} type="button" title={a.label}
                className={`avatar-choice${s.secretary.avatar === `preset:${a.id}` ? ' on' : ''}`}
                onClick={() => set('secretary', { avatar: `preset:${a.id}` })}>
                <SecretaryAvatar avatar={`preset:${a.id}`} />
              </button>
            ))}
            {s.secretary.avatar.startsWith('file:') && (
              <span className="avatar-choice on" title="上げた画像">
                <SecretaryAvatar avatar={s.secretary.avatar} />
              </span>
            )}
          </div>
          <input ref={avatarInput} type="file" accept="image/png,image/jpeg" hidden
            onChange={async (e) => {
              const chosen = e.target.files?.[0];
              if (!chosen) return;
              // 会社のロゴと同じ仕組み。上げた本人のファイルとして保存される
              const up = await api.uploadFile(chosen);
              set('secretary', { avatar: `file:${up.id}` });
              e.target.value = '';
            }} />
          <button className="btn ghost small" type="button" onClick={() => avatarInput.current?.click()}>
            画像を上げる（PNG か JPEG）
          </button>
        </div>
        <SaveButton run={() => api.saveMySettings('secretary', s.secretary).then(onChanged)} />
      </div>
      <BriefCard brief={s.brief} onSaved={(brief) => setS({ ...s, brief })} />
      </>
      )}

      {on('notifications') && <>
      <div className="card">
        <h3>通知</h3>
        <p className="muted small">切った種類は画面内にも届きません</p>
        {notifyGroups.map(([group, kinds]) => {
          const shown = kinds.filter(([, , , on]) => on);
          if (shown.length === 0) return null;
          return (
            <div key={group} className="notify-group">
              <h4>{group}</h4>
              {/* 種類ごとに枠で並べる。入れているものは色を付ける（仕様書 第6.5.5節） */}
              <div className="notify-kinds">
                {shown.map(([k, name, detail]) => (
                  <label key={k} className={s.notifications.kinds[k] ? 'notify-kind on' : 'notify-kind'}>
                    <input type="checkbox" checked={s.notifications.kinds[k]}
                      onChange={(e) => set('notifications', { kinds: { ...s.notifications.kinds, [k]: e.target.checked } })} />
                    <span>
                      <strong>{name}</strong>
                      {detail && <small>{detail}</small>}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
        <h4>Chat に送らない時間</h4>
        <div className="row quiet-hours">
          {s.notifications.quietHours ? <>
            <input type="time" value={s.notifications.quietHours.from}
              onChange={(e) => e.target.value && set('notifications', { quietHours: { from: e.target.value, to: s.notifications.quietHours?.to ?? DEFAULT_QUIET_HOURS.to } })} />
            <span>〜</span>
            <input type="time" value={s.notifications.quietHours.to}
              onChange={(e) => e.target.value && set('notifications', { quietHours: { from: s.notifications.quietHours?.from ?? DEFAULT_QUIET_HOURS.from, to: e.target.value } })} />
            <button className="btn ghost small" onClick={() => set('notifications', { quietHours: null })}>いつでも送る</button>
          </> : <>
            <span className="muted">いつでも送る</span>
            <button className="btn ghost small" onClick={() => set('notifications', { quietHours: { ...DEFAULT_QUIET_HOURS } })}>時間を決める</button>
          </>}
        </div>
        <label className="check">
          <input type="checkbox" checked={s.notifications.quietDaysOff !== false} onChange={(e) => set('notifications', { quietDaysOff: e.target.checked })} />
          会社の休みの日は送らない
        </label>

        <h4>受け取り方 <HelpTip article="start-settings">会社の Chat アプリから、あなたへの個別メッセージで届きます。載せるのは種類・題名・画面へのリンクだけです（本文なし）</HelpTip></h4>
        <ChatCopy checked={s.notifications.channels.chat} onChange={(v) => set('notifications', { channels: { chat: v } })} />
        {s.notifications.channels.chat && <ChatKinds groups={notifyGroups} off={s.notifications.chatOff ?? []} received={s.notifications.kinds}
          onChange={(chatOff) => set('notifications', { chatOff })} />}
        <div style={{ marginTop: 'calc(12px * var(--space-scale))' }}>
          <SaveButton run={() => api.saveMySettings('notifications', s.notifications).then(onChanged)} />
        </div>
      </div>
      </>}

      {on('memory') && <>
      <MemorySettings settings={s} onChange={(v) => set('memory', v)}
        onSave={() => api.saveMySettings('memory', { ...s.memory }).then(onChanged)} />

      <ConversationSettings settings={s} onChange={(v) => set('memory', v)}
        onSave={() => api.saveMySettings('memory', { ...s.memory }).then(onChanged)} />
      </>}

      {on('keys') && <KeyboardSettings />}

      {on('display') && <>
      <DisplaySettings />
      <div className="card">
        <h3>メニューの並び</h3>
        {/* 左のつまみをつかんで動かす（第6.5.6節）。キーボードでは、つまみを選んで ↑・↓ キー */}
        <SortableList items={ordered} keyOf={(a) => a.id} nameOf={(a) => a.name}
          onMove={(next) => set('menu', { order: next.map((a) => a.id) })}
          render={(a) => (
            <label className="check">
              <input type="checkbox" checked={!s.menu.hidden.includes(a.id)}
                onChange={(e) => set('menu', {
                  hidden: e.target.checked ? s.menu.hidden.filter((x) => x !== a.id) : [...s.menu.hidden, a.id],
                })} />
              {a.name}
            </label>
          )} />
        <div style={{ marginTop: 'calc(12px * var(--space-scale))' }}>
          <SaveButton run={() => api.saveMySettings('menu', { ...s.menu, order: ordered.map((a) => a.id) }).then(onChanged)} />
        </div>
      </div>
      </>}

      {on('security') && (
      <div className="card">
        <h3>セキュリティ</h3>
        <p className="muted small">2 段階認証は Google 側で設定</p>
        <table className="table">
          <thead><tr><th>ログインした日時</th><th>最後の利用</th><th>端末</th><th /></tr></thead>
          <tbody>
            {sessions.map((x) => (
              <tr key={x.id}>
                <td>{new Date(x.createdAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}</td>
                <td>{new Date(x.lastSeenAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}</td>
                <td className="small">{x.userAgent ?? '不明'}{x.current && '（この端末）'}</td>
                <td className="num">
                  {!x.current && <button className="btn ghost small"
                    onClick={() => void api.revokeSession(x.id).then(loadSessions)}>ログアウトさせる</button>}
                </td>
              </tr>
            ))}
            {sessions.length === 0 && <tr><td colSpan={4} className="muted">表示できる端末はありません</td></tr>}
          </tbody>
        </table>
      </div>
      )}
    </>
  );
}

/**
 * ショートカットの一覧（仕様書 第6.11節）。
 *
 * @remarks
 * **割り当ての表（`keys.ts`）から作る。** ここに書き写すと、一覧と実際がずれる。
 * 外付けのキーボードが無さそうな端末では、割り当ての代わりにその旨を出す。
 */
/** アバターの出どころの言い方（第6.5.1.2節）。入れた画像には付けない。 */
const PHOTO_SOURCE: Record<string, string> = { google: 'Google の写真', hr: '人事の顔写真' };

/**
 * 本人のアバター（仕様書 第6.5.1.2節）。画像を選ぶと、向きを直して縮めた JPEG を送る。
 *
 * @remarks 入れた画像があるときだけ「削除」を出す。削除すると Google の写真（無ければ人事の顔写真）に戻る
 */
function AvatarField({ photo, onPhoto }: {
  photo: { url: string | null; source: Me['photoSource'] };
  onPhoto: (photo: { url: string | null; source: Me['photoSource'] }) => void;
}) {
  const pick = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [photo.url]);
  const run = async (work: () => Promise<{ url: string | null; source: Me['photoSource'] }>, fallback: string) => {
    setBusy(true);
    try {
      onPhoto(await work());
      setError(null);
    } catch (e) {
      setError(describeError(e, fallback));
    } finally {
      setBusy(false);
    }
  };
  const put = (f: File) => run(async () => ({ url: (await api.setMyPhoto(await shrinkPhoto(f, 512))).photo, source: 'upload' }), '画像を入れられませんでした');
  const remove = () => run(async () => {
    await api.deleteMyPhoto();
    const m = await api.me();
    return { url: m.photo, source: m.photoSource ?? null };
  }, '削除できませんでした');
  return (
    <div className="field">
      <label>アバター</label>
      <div className="profile-avatar">
        <span className="profile-avatar-img">
          {photo.url && !broken ? <img src={photo.url} alt="" onError={() => setBroken(true)} /> : <Icon name="user" />}
        </span>
        <button className="btn ghost small" disabled={busy} onClick={() => pick.current?.click()}>画像を選ぶ</button>
        {photo.source === 'upload' && <button className="btn danger small" disabled={busy} onClick={() => void remove()}>削除</button>}
        {photo.source && PHOTO_SOURCE[photo.source] && <span className="muted small">{PHOTO_SOURCE[photo.source]}</span>}
        <input ref={pick} type="file" accept="image/png,image/jpeg,image/*" hidden
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void put(f); }} />
      </div>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/**
 * 利用状況（仕様書 第6.5.7節）。数の枠の下に、区分・グループ・権限区画も枠で並べる（中身は札）。
 *
 * @remarks 区画は管理者が付けた説明（「人事・労務」など）で出す。説明が無ければ名前のまま
 */
function UsageCard({ usage }: { usage: Awaited<ReturnType<typeof api.myUsage>> | null }) {
  const tags = (names: string[] | undefined) => names?.length
    ? <span className="usage-tags">{names.map((n) => <span key={n} className="badge">{n}</span>)}</span>
    : <span className="usage-none">所属なし</span>;
  return (
    <div className="card">
      <h3>利用状況</h3>
      <div className="tiles">
        <div className="tile"><span>使える業務</span><strong>{usage ? usage.availableAgents.toLocaleString() : '—'}<small> 件</small></strong></div>
        <div className="tile"><span>今月の実行</span><strong>{usage ? usage.thisMonth.runs.toLocaleString() : '—'}<small> 件</small></strong></div>
        {usage?.ai && (
          <div className="tile">
            <span>今月の AI の利用</span>
            <strong>{Math.round(usage.ai.usedJpy).toLocaleString('ja-JP')}<small> 円</small></strong>
            {usage.ai.limitJpy !== null && <span>上限 {usage.ai.limitJpy.toLocaleString('ja-JP')} 円</span>}
          </div>
        )}
      </div>
      <div className="tiles usage-tiles">
        <div className="tile"><span>区分</span>{usage ? <span className="usage-tags"><span className="badge">{usage.seat}</span></span> : '—'}</div>
        <div className="tile"><span>グループ</span>{tags(usage?.groups)}</div>
        <div className="tile"><span>権限区画</span>{tags(usage?.compartmentLabels ?? usage?.compartments)}</div>
      </div>
    </div>
  );
}

function KeyboardSettings() {
  const groups = ['秘書', '画面', '業務'] as const;
  return (
    <div className="card">
      <h3>キーボード</h3>
      {isTouchOnly() ? (
        <p className="muted">キーボードが見つかりません</p>
      ) : groups.map((g) => (
        <div key={g}>
          <h4>{g}</h4>
          <table className="table">
            <tbody>
              {KEY_BINDINGS.filter((b) => b.group === g).map((b) => (
                <tr key={b.combo}>
                  <td style={{ width: '9em' }}><kbd>{keyLabel(b.combo)}</kbd></td>
                  <td>{b.what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

/**
 * 本人の並び順で業務を並べる。並び順に無い業務は後ろに既定の順で並べる。
 *
 * @param agents 使える業務（管理者が有効にしたもの）
 * @param order 本人が決めた並び順
 */
/**
 * 会話ログ（仕様書 第11.9.4.1節）。自分のやり取りを探して消せるようにする。
 *
 * @remarks 読めるのは本人だけである（不変則 I-10）。逐語は 4 週で消える。
 */
function ConversationSettings({ settings, onChange, onSave }: {
  settings: UserSettings;
  onChange: (v: UserSettings['memory']) => void;
  /** 保存の処理。終わるのを待って、結果をボタンの横に出す（第6.10.4.2節）。 */
  onSave: () => Promise<unknown>;
}) {
  const [query, setQuery] = useState('');
  // 探している言葉（「探す」を押したときに決まる）。変わったら最初のページから読む
  const [searched, setSearched] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  // 会話は 4 週残るので、50 件ずつのページで送る（第6.8節 原則 u14）
  const paged = usePaged<ConversationView>((offset) => api.myConversations(searched, offset), searched);
  const items = paged.items ?? [];
  useEffect(() => { if (paged.error) setMsg(describeError(paged.error)); }, [paged.error]);
  const load = (q?: string) => { if (q !== undefined && q !== searched) setSearched(q); else void paged.reload(); };

  return (
    <div className="card">
      <h3>会話ログ</h3>
      <p className="muted small">本人のみ閲覧可・4 週で自動削除</p>
      <label className="check">
        <input type="checkbox" checked={settings.memory.keepConversations}
          onChange={(e) => onChange({ ...settings.memory, keepConversations: e.target.checked })} />
        会話を残す
      </label>
      {/* 切っているときだけ示す（仕様書 第10.7.4.1節、Q-366）。1 週間の記憶を作らない */}
      {!settings.memory.keepConversations && <p className="muted small">切っている間、秘書はその日のことしか覚えていられません</p>}
      <div className="row">
        <SaveButton run={onSave} />
      </div>

      <div className="row">
        <input value={query} placeholder="言葉で探す" onChange={(e) => setQuery(e.target.value)} />
        <button className="btn ghost" onClick={() => load(query)}>探す</button>
        {items.length > 0 && (
          <button className="btn danger" onClick={() => {
            if (!confirm('会話ログをすべて削除しますか。元に戻せません。')) return;
            void api.clearConversations()
              .then((r) => setMsg(`${r.removed} 件を削除しました`))
              .then(() => { setQuery(''); load(''); })
              .catch((e) => setMsg(describeError(e)));
          }}>すべて削除</button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="muted small">会話はありません。</p>
      ) : (
        <>
        <Pager page={paged.page} total={paged.total} onPage={paged.setPage} />
        <table className="table conversation-log">
          <tbody>
            {items.map((c) => (
              <tr key={c.id}>
                <td>
                  <div>{c.message}</div>
                  <div className="muted small">{c.reply.slice(0, 120)}{c.reply.length > 120 ? '…' : ''}</div>
                  {/* 話に出たもの（第10.7.4.1節）。秘書が「さっきの」をたどるのに使う。このやり取りを削除すれば一緒に消える */}
                  {(c.mentions?.length ?? 0) > 0 && (
                    <div className="muted small conversation-mentions">
                      話に出たもの: {c.mentions!.slice(0, 5).map((m, i) => (
                        <span key={`${m.kind}:${m.id ?? i}`}>
                          {i > 0 && '、'}
                          {m.url ? <a href={m.url} target={m.url.startsWith('/') ? undefined : '_blank'} rel="noreferrer">{m.title}</a> : m.title}
                        </span>
                      ))}{c.mentions!.length > 5 ? ` ほか ${c.mentions!.length - 5} 件` : ''}
                    </div>
                  )}
                  <div className="muted small">{new Date(c.createdAt).toLocaleString('ja-JP')}</div>
                </td>
                <td className="num">
                  <button className="btn danger small"
                    onClick={() => void api.deleteConversation(c.id).then(() => load()).catch((e) => setMsg(describeError(e)))}>
                    削除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {items.length > 10 && <Pager page={paged.page} total={paged.total} onPage={paged.setPage} />}
        </>
      )}
      {msg && <p className="muted small">{msg}</p>}
    </div>
  );
}

/**
 * 自分の記憶から、秘書が会社の知識にしたもの（仕様書 第6.5.4節・第11.3節、ADR-0028）。
 *
 * @remarks 判断は秘書が行う。ここは見るだけの場所で、選ばせる操作は置かない。違っていれば秘書に話せば直る（第11.5.3節）。
 */
function PromotionHistory() {
  const [items, setItems] = useState<PromotionView[]>([]);
  useEffect(() => { api.myPromotions().then((r) => setItems(r.items.filter((p) => p.status === 'approved'))).catch(() => setItems([])); }, []);
  if (items.length === 0) return null;
  return (
    <details className="fold memory-fold">
      <summary>会社の知識になったこと（{items.length} 件）</summary>
      <ul className="plain-list">
        {items.map((p) => <li key={p.id}>{p.text}</li>)}
      </ul>
    </details>
  );
}

/** しまった理由の言い方（仕様書 第11.11.4節）。 */
const ARCHIVE_REASON: Record<string, string> = { merged: 'まとめた', stale: '新しい事実で古くなった', unused: '半年使われていない', 'speaking-style': '秘書の話し方（個人設定で決める）', momentary: 'その時だけのこと' };

/** 日本時間の今日（`YYYY-MM-DD`）。案件の期限が過ぎたかを見る。 */
const jstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

/**
 * 記憶とデータ（仕様書 第6.5.4節・第6.5.4.2節）。秘書の成長を先に出し、細かい一覧は畳んで置く。
 *
 * @remarks
 * 秘書は会話から自分で覚え、違っていれば本人が会話で指摘すると自分で直す（第11.5.2節・第11.5.3節、ADR-0028）。
 * ここで 1 件ずつ確かめる必要はない。確認を求める印は出さない。直す・消すは、画面でしたい人のために残す。
 */
function MemorySettings({ settings, onChange, onSave }: {
  settings: UserSettings;
  onChange: (v: UserSettings['memory']) => void;
  /** 保存の処理。終わるのを待って、結果をボタンの横に出す（第6.10.4.2節）。 */
  onSave: () => Promise<unknown>;
}) {
  const [items, setItems] = useState<MemoryView[]>([]);
  // メールの傾向（メールの学び。仕様書 第9.5.1.1.2節）。メールの画面を使っていなければ空
  const [mailLessons, setMailLessons] = useState<Awaited<ReturnType<typeof api.mail.lessons>>['items']>([]);
  const loadMail = () => api.mail.lessons().then((r) => setMailLessons(r.items)).catch(() => setMailLessons([]));
  // 進んでいる案件ノート（仕様書 第11.13.5節）
  // 案件ノートは 50 件ずつのページで送る（第6.8節 原則 u14）
  const casePaged = usePaged((offset) => api.myCases(offset));
  const cases = casePaged.items ?? [];
  // 覚えていることは画面でページを送る（API はすべてを返す）
  const [memPage, setMemPage] = useState(0);
  // 削除して件数が減り、いまのページが無くなったら、最後のページへ戻す
  useEffect(() => {
    const last = Math.max(0, Math.ceil(items.length / PAGE_SIZE) - 1);
    if (memPage > last) setMemPage(last);
  }, [items.length, memPage]);
  // 整理でしまったもの（仕様書 第11.11.4節）。開いたときに読む
  const [archived, setArchived] = useState<MemoryView[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // 直している 1 件（ID と書きかけの文）
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const load = () => api.myMemories().then((r) => setItems(r.items)).catch((e) => setMsg(describeError(e)));
  const loadCases = () => casePaged.reload();
  useEffect(() => { void load(); void loadCases(); void loadMail(); }, []);

  const saveEdit = async () => {
    if (!editing) return;
    try {
      await api.updateMemory(editing.id, editing.text);
      setEditing(null);
      setMsg('直しました');
      await load();
    } catch (e) {
      setMsg(describeError(e));
    }
  };
  const today = jstToday();

  return (
    <>
    <SecretaryGrowth reloadKey={items.length} />

    <div className="card">
      <h3>記憶とデータ</h3>
      <p className="muted small">違っていれば、秘書に「それは違う、〇〇だよ」と話すだけで直ります。</p>
      <label className="check">
        <input type="checkbox" checked={settings.memory.learning}
          onChange={(e) => onChange({ ...settings.memory, learning: e.target.checked })} />
        覚えることを許す
      </label>
      <div className="field">
        <label>覚えない言葉（1 行に 1 つ）</label>
        <textarea rows={2} value={settings.memory.excludes.join('\n')}
          onChange={(e) => onChange({ ...settings.memory, excludes: e.target.value.split('\n') })} />
      </div>
      <div className="row">
        <SaveButton run={onSave} />
      </div>

      {cases.length > 0 && (
        <details className="fold memory-fold">
          <summary>進んでいる案件（{casePaged.total}）</summary>
          <Pager page={casePaged.page} total={casePaged.total} onPage={casePaged.setPage} />
          <table className="table small">
            <thead><tr><th>案件</th><th className="nowrap">期限</th><th className="nowrap">最後に動いた日</th><th /></tr></thead>
            <tbody>
              {cases.map((c) => (
                <tr key={c.id}>
                  <td>
                    <strong>{c.title}</strong>
                    {c.mailCategory && (
                      <a className="chip mail-cat" href="/mail" onClick={(e) => { e.preventDefault(); openMailCategory(c.mailCategory!.id); }}>{c.mailCategory.name}</a>
                    )}
                    <br />{c.state}{c.nextStep && <><br /><span className="muted">次: {c.nextStep}</span></>}
                  </td>
                  <td className="nowrap">
                    {c.dueOn ? (c.dueOn < today ? <span className="error-inline">{c.dueOn}<br />過ぎています</span> : c.dueOn) : <span className="muted">—</span>}
                  </td>
                  <td className="nowrap muted">{c.lastDay}</td>
                  <td className="num">
                    <button className="btn danger small"
                      onClick={() => void api.deleteCase(c.id).then(loadCases).then(() => setMsg('削除しました')).catch((e) => setMsg(describeError(e)))}>
                      削除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}

      <details className="fold memory-fold">
        <summary>覚えていること（{items.length} 件）</summary>
        {items.length === 0 ? (
          <p className="muted small">まだ何も覚えていません。</p>
        ) : (
          <>
          <Pager page={memPage} total={items.length} onPage={setMemPage} />
          <table className="table">
            <tbody>
              {items.slice(memPage * PAGE_SIZE, (memPage + 1) * PAGE_SIZE).map((m) => (
                <tr key={m.id}>
                  {editing?.id === m.id ? (
                    <td colSpan={3}>
                      <textarea rows={2} value={editing.text} aria-label="覚えていることを直す"
                        onChange={(e) => setEditing({ id: m.id, text: e.target.value })} />
                      <div className="row">
                        <button className="btn small" disabled={!editing.text.trim()} onClick={() => void saveEdit()}>保存</button>
                        <button className="btn ghost small" onClick={() => setEditing(null)}>キャンセル</button>
                      </div>
                    </td>
                  ) : (
                    <>
                      <td>
                        {m.kind === 'preference' && <span className="badge">{m.agentName ? `好み・${m.agentName}` : '好み'}</span>}
                        {m.kind === 'routing' && <span className="badge">取り次ぎ</span>} {m.text}
                      </td>
                      <td className="num">
                        <button className="btn ghost small" onClick={() => setEditing({ id: m.id, text: m.text })}>直す</button>
                      </td>
                      <td className="num">
                        <button className="btn danger small"
                          onClick={() => void api.deleteMemory(m.id).then(load).then(() => setMsg('削除しました')).catch((e) => setMsg(describeError(e)))}>
                          削除
                        </button>
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          </>
        )}
        {(items.length > 0 || mailLessons.length > 0) && (
          <div className="row">
            <button className="btn danger ghost small"
              onClick={() => {
                if (!confirm('覚えていること（メールの傾向を含む）をすべて削除しますか。元に戻せません。')) return;
                void api.clearMemories().then((r) => setMsg(`${r.removed} 件を削除しました`)).then(load).then(loadCases).then(loadMail).catch((e) => setMsg(describeError(e)));
              }}>すべて削除</button>
          </div>
        )}
      </details>

      {mailLessons.length > 0 && (
        <details className="fold memory-fold">
          <summary>メールの傾向（{mailLessons.length} 件）</summary>
          <table className="table">
            <tbody>
              {mailLessons.map((l) => (
                <tr key={l.id}>
                  <td>{l.text}</td>
                  <td className="num">
                    <button className="btn danger small"
                      onClick={() => void api.mail.deleteLesson(l.id).then(loadMail).then(() => setMsg('削除しました')).catch((e) => setMsg(describeError(e)))}>
                      削除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}

      <details className="fold memory-fold" onToggle={(e) => {
        if (!(e.currentTarget as HTMLDetailsElement).open || archived) return;
        void api.myArchivedMemories().then((r) => setArchived(r.items)).catch((err) => setMsg(describeError(err)));
      }}>
        <summary>しまったもの</summary>
        {archived && (archived.length === 0 ? <p className="muted small">ありません。</p> : (
          <table className="table">
            <tbody>
              {archived.map((m) => (
                <tr key={m.id}>
                  <td>{m.text}</td>
                  <td className="muted small">{m.archivedAt?.slice(0, 10)}・{ARCHIVE_REASON[m.archiveReason ?? ''] ?? ''}</td>
                  <td className="num">
                    <button className="btn ghost small" onClick={() => void api.restoreMemory(m.id)
                      .then(() => Promise.all([load(), api.myArchivedMemories().then((r) => setArchived(r.items))]))
                      .then(() => setMsg('戻しました')).catch((e) => setMsg(describeError(e)))}>戻す</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </details>

      <PromotionHistory />
      {msg && <p className="muted small">{msg}</p>}
    </div>
    </>
  );
}

/**
 * 秘書の成長（仕様書 第11.13.3節・第6.5.4.2節、ADR-0095）。「記憶とデータ」のいちばん上に置く。
 *
 * @remarks
 * 覚えた数・好み・この 7 日・会社の知識になった数を数の枠で並べ、秘書から見たあなた（本人の像）を開いたまま見出しごとに出す。
 * 本人にだけ見える。像が違っていれば、秘書に「それは違う」と話すか、もとの記憶を直す・消す（次の見回りで作り直す）
 */
function SecretaryGrowth({ reloadKey }: { reloadKey: number }) {
  const [g, setG] = useState<Awaited<ReturnType<typeof api.myGrowth>> | null>(null);
  useEffect(() => { api.myGrowth().then(setG).catch(() => setG(null)); }, [reloadKey]);
  if (!g) return null;
  const sections = g.profile ? profileSections(g.profile.body) : [];
  return (
    <div className="card growth">
      <h3>秘書の成長</h3>
      <div className="tiles">
        <div className="tile"><span>覚えていること</span><strong>{g.memories.toLocaleString()}<small> 件</small></strong></div>
        <div className="tile"><span>この 7 日に覚えたこと</span><strong>{g.learnedThisWeek.toLocaleString()}<small> 件</small></strong></div>
        <div className="tile"><span>直して覚えた好み</span><strong>{g.preferences.toLocaleString()}<small> 件</small></strong></div>
        <div className="tile"><span>会社の知識になったもの</span><strong>{g.promoted.toLocaleString()}<small> 件</small></strong></div>
        {/* 直しの数（第11.13.7節）。減っていけば、秘書があなたのやり方に近づいている */}
        {g.corrections && (
          <div className="tile"><span>今週の直し</span><strong>{g.corrections.thisWeek.toLocaleString()}<small> 回{g.corrections.lastWeek !== null ? `（先週 ${g.corrections.lastWeek} 回）` : ''}</small></strong></div>
        )}
      </div>
      <div className="growth-head">
        <h4>秘書から見たあなた</h4>
        {g.profile && <span className="muted small">{new Date(g.profile.updatedAt).toLocaleDateString('ja-JP')} にまとめました</span>}
      </div>
      {!g.profile ? <p className="muted small">まだまとめていません</p>
        : sections.length === 0 ? <div className="growth-section"><Markdown text={g.profile.body} /></div>
        : (
          <div className="growth-profile">
            {sections.map((s) => (
              <section key={s.heading} className={s.unknown ? 'growth-section unknown' : 'growth-section'}>
                <h5>{s.heading}</h5>
                {s.unknown ? <p className="muted small">まだ分かりません</p> : <Markdown text={s.body} />}
              </section>
            ))}
          </div>
        )}
    </div>
  );
}

export function orderAgents<T extends { id: string }>(agents: T[], order: string[]): T[] {
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i === -1 ? order.length + agents.findIndex((a) => a.id === id) : i;
  };
  return [...agents].sort((a, b) => rank(a.id) - rank(b.id));
}

/**
 * 表示（画面の明るさと文字の大きさ）。どちらも保存の操作は要らない。
 * 明るさは端末ごと（仕様書 第6.1.2節）、文字の大きさはその人の設定として覚える（第6.1節、ADR-0122）。
 */
function DisplaySettings() {
  const { choice, set } = useTheme();
  const text = useTextSize();
  const options: [ThemeChoice, string][] = [['system', '端末の設定に合わせる'], ['light', 'ライト'], ['dark', 'ダーク']];
  const at = TEXT_SIZES.findIndex((t) => t.id === text.size);
  return (
    <div className="card">
      <h3>表示</h3>
      <h4>明るさ</h4>
      <p className="muted small">この端末にだけ効きます</p>
      <div className="row">
        {options.map(([v, label]) => (
          <label key={v} className="check">
            <input type="radio" name="theme" checked={choice === v} onChange={() => set(v)} /> {label}
          </label>
        ))}
      </div>
      <h4>文字の大きさ</h4>
      <div className="text-size-step" role="group" aria-label="文字の大きさ">
        <button type="button" className="btn ghost" disabled={at <= 0} onClick={() => text.step(-1)}>小さく</button>
        <span className="text-size-now" aria-live="polite">{TEXT_SIZES[at]?.label ?? `${text.size}%`}</span>
        <button type="button" className="btn ghost" disabled={at >= TEXT_SIZES.length - 1} onClick={() => text.step(1)}>大きく</button>
        <button type="button" className="btn ghost" disabled={text.size === TEXT_SIZE_STANDARD} onClick={text.reset}>標準</button>
      </div>
      {text.error && <p className="error small">{text.error}</p>}
    </div>
  );
}

/**
 * 個人設定「サービスとの接続」（仕様書 第6.5.9節・第12.11.6.3節）。本人が許可し、本人が取り消す。
 *
 * @remarks
 * 「鍵」「トークン」と言わない（原則 u1）。取り消す前に、使えなくなる業務と止まる定時実行を示す（第12.11.6.5節）。
 */
/**
 * 結び付いている外部のアプリ（M2Medical など。仕様書 第11.12節）。本人が「削除」で結び付きを消せる。
 * 消すと、そのアプリから本人の権限で行うこと（ナレッジの検索・予約・業務の依頼）はできなくなる。
 */
function AppLinkCards() {
  const [items, setItems] = useState<AppBindingView[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => api.myAppLinks().then((r) => setItems(r.items)).catch(() => setItems([]));
  useEffect(() => { void load(); }, []);
  const remove = async (b: AppBindingView) => {
    try {
      await api.deleteMyAppLink(b.id);
      setMsg(`${b.appName}との結び付きを削除しました`);
      await load();
    } catch (e) {
      setMsg(describeError(e, '削除できませんでした'));
    }
  };
  const at = (iso: string) => new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
  return (
    <>
      {msg && <p className="ok-msg" role="status">{msg}</p>}
      {items.map((b) => (
        <div key={b.id} className="card">
          <h3>{b.appName}</h3>
          <p>結び付いています（{at(b.createdAt)}）{b.lastUsedAt && <span className="muted small">・最後に使われた {at(b.lastUsedAt)}</span>}</p>
          <div className="row"><button className="btn ghost danger" onClick={() => void remove(b)}>削除</button></div>
        </div>
      ))}
    </>
  );
}

function ServicesSettings() {
  const [items, setItems] = useState<MyConnectionView[] | null>(null);
  const [canvaNone, setCanvaNone] = useState(false);
  const [wordpressNone, setWordpressNone] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => api.myConnections().then((r) => setItems(r.items)).catch((e) => setMsg({ ok: false, text: describeError(e, '読み込めませんでした') }));
  useEffect(() => { void load(); }, []);

  const connect = async (c: MyConnectionView) => {
    setBusy(c.id);
    try {
      location.href = (await api.connectConnection(c.id)).url;
    } catch (e) {
      setMsg({ ok: false, text: describeError(e, '接続を始められませんでした') });
      setBusy(null);
    }
  };

  const disconnect = async (c: MyConnectionView) => {
    const impact = await api.connectionImpact(c.id).catch(() => null);
    const lines = [`${c.name}を切断しますか。`];
    if (impact === null) lines.push('', '止まる業務を確かめられませんでした。');
    else {
      if (impact.agents.length > 0) lines.push('', '次の業務が使えなくなります:', ...impact.agents.map((a) => `・${a.name}`));
      if (impact.runs > 0) lines.push('', `実行中の業務 ${impact.runs} 件を止めます。`);
      if (impact.schedules > 0) lines.push('', `定時実行 ${impact.schedules} 件は、接続し直すまで飛ばします（設定は残ります）。`);
    }
    if (!confirm(lines.join('\n'))) return;
    setBusy(c.id);
    setMsg(null);
    try {
      const r = await api.disconnectConnection(c.id);
      setMsg({ ok: true, text: r.stopped > 0 ? `切断し、業務 ${r.stopped} 件を止めました` : '切断しました' });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: describeError(e) });
    } finally {
      setBusy(null);
    }
  };

  if (!items) return msg ? <p className={msg.ok ? 'ok-msg' : 'error'}>{msg.text}</p> : null;
  return (
    <>
      {msg && <p className={msg.ok ? 'ok-msg' : 'error'}>{msg.text}</p>}
      <CanvaCard onNone={() => setCanvaNone(true)} />
      <DefaultSiteCard />
      <WordPressUserCard onNone={() => setWordpressNone(true)} />
      <AppLinkCards />
      {items.length === 0 && canvaNone && wordpressNone && <p className="muted">接続できるサービスはありません</p>}
      {items.map((c) => (
        <div key={c.id} className="card">
          <h3>{c.name}</h3>
          {!c.available ? <p className="muted">管理者の設定待ちです</p> : (
            <>
              <p>
                {c.connected
                  ? <>接続しています（{c.account || 'アカウントを確かめられませんでした'}{c.connectedAt ? `・${new Date(c.connectedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}` : ''}）</>
                  : '未接続です'}
              </p>
              {c.usedBy.length > 0 && <p className="muted small">使う業務: {c.usedBy.map((a) => a.name).join('、')}</p>}
              {c.needsReconnect && <p className="warn-msg small">使える業務が増えて、新しい許可が要ります。「接続し直す」を押してください。</p>}
              <div className="row">
                <button className="btn" disabled={busy === c.id} onClick={() => void connect(c)}>
                  {c.connected ? '接続し直す' : `${c.name}と接続する`}
                </button>
                {c.connected && <button className="btn danger" disabled={busy === c.id} onClick={() => void disconnect(c)}>切断</button>}
              </div>
            </>
          )}
        </div>
      ))}
    </>
  );
}

/**
 * 既定のサイト（仕様書 第47.6節）。本人が使えるサイトが 2 つ以上あるときだけ出す。
 * サイトの更新の頼みにサイトの名前が無いとき、秘書はこのサイトを直す。使えるサイトが 1 つの人は選ばない（そのサイトになる）
 */
function DefaultSiteCard() {
  const [data, setData] = useState<{ sites: { key: string; name: string }[]; site: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.mySites().then(setData).catch(() => setData(null)); }, []);
  if (!data || data.sites.length < 2) return null;
  const choose = (site: string | null) => {
    setError(null);
    api.setMySite(site).then((r) => setData({ ...data, site: r.site })).catch((e) => setError(describeError(e, '選べませんでした')));
  };
  return (
    <div className="card">
      <h3>既定のサイト</h3>
      <select value={data.site ?? ''} aria-label="既定のサイト" onChange={(e) => choose(e.target.value || null)}>
        <option value="">決めない（秘書が聞き返す）</option>
        {data.sites.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
      </select>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}

/**
 * 本人の WordPress の接続（仕様書 第45.16節）。サイトの更新を使えて、会社が WordPress をつないでいるときだけ出す。
 * 本人の利用者名とアプリケーションパスワードを入れてつなぐと、サイトの更新は本人の利用者で直す。パスワードは画面に戻さない。
 */
function WordPressUserCard({ onNone }: { onNone: () => void }) {
  const [s, setS] = useState<WordPressUserView | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    api.siteUpdates.wordpressUser().then((r) => { setS(r); if (!r.siteUrl) onNone(); }).catch(() => onNone());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s?.siteUrl) return null;
  const connect = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.siteUpdates.connectWordPressUser(username.trim(), password);
      setS(r); setPassword('');
      setMsg(r.missing.length
        ? { ok: false, text: `つなぎました。ただし、この利用者では固定ページと記事を直せません（${r.missing.join('・')}）` }
        : { ok: true, text: 'つなぎました' });
    } catch (e) {
      setMsg({ ok: false, text: describeError(e, 'つなげませんでした') });
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    setBusy(true); setMsg(null);
    try {
      await api.siteUpdates.disconnectWordPressUser();
      setS({ ...s, connected: false, username: null, displayName: null, roles: [], connectedAt: null, missing: [] });
      setMsg({ ok: true, text: '切断しました' });
    } catch (e) {
      setMsg({ ok: false, text: describeError(e, '切断できませんでした') });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <h3>WordPress</h3>
      <p className="muted small">{s.siteUrl}</p>
      {s.connected ? (
        <>
          <p>接続しています（{s.displayName || s.username}{s.roles.length ? `・${s.roles.join('・')}` : ''}{s.connectedAt ? `・${new Date(s.connectedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}` : ''}）</p>
          <div className="row"><button className="btn danger" disabled={busy} onClick={() => void disconnect()}>切断</button></div>
        </>
      ) : (
        <div className="field">
          <input value={username} placeholder="WordPress の利用者名" autoComplete="off" spellCheck={false} onChange={(e) => setUsername(e.target.value)} />
          <input type="password" value={password} placeholder="アプリケーションパスワード" autoComplete="new-password" onChange={(e) => setPassword(e.target.value)} />
          <div className="row"><button className="btn" disabled={busy || !username.trim() || !password.trim()} onClick={() => void connect()}>{busy ? '確かめています…' : '接続'}</button></div>
        </div>
      )}
      {msg && <p className={msg.ok ? 'ok-msg small' : 'error small'}>{msg.text}</p>}
    </div>
  );
}

/**
 * 本人の Canva の接続（仕様書 第41.19.3節）。販促物の作成の「Canva で仕上げる」に使う。運営が設定していなければ出さない。
 */
function CanvaCard({ onNone }: { onNone: () => void }) {
  const [s, setS] = useState<{ configured: boolean; connected: boolean; connectedAt: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const load = () => api.myCanva().then((r) => { setS(r); if (!r.configured) onNone(); }).catch(() => onNone());
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s?.configured) return null;
  const connect = async () => {
    setBusy(true);
    try {
      location.href = (await api.connectCanva()).url;
    } catch (e) {
      setMsg({ ok: false, text: describeError(e, '接続を始められませんでした') });
      setBusy(false);
    }
  };
  const disconnect = async () => {
    if (!confirm('Canva との接続を切断しますか。Canva にあるデザインは消えません。')) return;
    setBusy(true);
    try {
      await api.disconnectCanva();
      setMsg({ ok: true, text: '切断しました' });
      await load();
    } catch (e) {
      setMsg({ ok: false, text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card">
      <h3>Canva</h3>
      <p>{s.connected ? `接続中${s.connectedAt ? `（${new Date(s.connectedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}）` : ''}` : '未接続'}</p>
      <div className="row">
        {s.connected
          ? <button className="btn danger" disabled={busy} onClick={() => void disconnect()}>切断</button>
          : <button className="btn" disabled={busy} onClick={() => void connect()}>接続する</button>}
      </div>
      {msg && <p className={msg.ok ? 'ok-msg' : 'error'}>{msg.text}</p>}
    </div>
  );
}

/**
 * Google 連携（仕様書 第6.5.2節）。本人が許可し、本人が取り消す。
 *
 * @remarks 「鍵」「トークン」という言葉を使わない。業務の言葉で、何を許可しているかを示す。
 */
function GoogleSettings() {
  const [g, setG] = useState<MyGoogle | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.myGoogle().then(setG).catch((e) => setMsg({ ok: false, text: describeError(e, '読み込めませんでした') }));
  useEffect(() => { void load(); }, []);
  const connect = async () => {
    setBusy(true);
    try {
      const { url } = await api.connectGoogle();
      location.href = url;
    } catch (e) {
      setMsg({ ok: false, text: describeError(e, '接続を始められませんでした') });
      setBusy(false);
    }
  };
  const act = async <R,>(fn: () => Promise<R>, done: string | ((r: R) => string)) => {
    setBusy(true); setMsg(null);
    try { const r = await fn(); setMsg({ ok: true, text: typeof done === 'function' ? done(r) : done }); await load(); }
    catch (e) { setMsg({ ok: false, text: describeError(e) }); }
    finally { setBusy(false); }
  };
  if (!g) return null;
  return (
    <div className="card">
      <h3>Google 連携</h3>
      {!g.available ? (
        <p className="muted">管理者の設定待ちです</p>
      ) : (
        <>
          <p>
            {g.connected
              ? <>接続しています（{g.googleEmail ?? 'アカウントを確かめられませんでした'}・{g.connectedAt ? new Date(g.connectedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) : ''}）。</>
              : '未接続です'}
          </p>
          <ul className="grant-list">
            {g.scopes.map((s) => (
              <li key={s.scope} className={s.granted ? 'granted' : 'missing'}>
                <span aria-hidden="true">{s.granted ? '✓' : '・'}</span> {s.label}
                {!s.granted && g.connected && <span className="warn-inline small">（未許可）</span>}
              </li>
            ))}
          </ul>
          {g.needsReconnect && <p className="warn-msg small">使える業務が増えて、新しい許可が要ります。「接続し直す」を押してください。</p>}
          <div className="row">
            <button className="btn" disabled={busy} onClick={() => void connect()}>{g.connected ? '接続し直す' : 'Google と接続する'}</button>
            {g.connected && (
              <>
                <button className="btn ghost" disabled={busy} onClick={() => void act(async () => {
                  const r = await api.checkGoogle();
                  if (!r.ok) throw new Error(r.error ?? '確かめられませんでした');
                }, '許可の状況を確かめました')}>許可の状況を確かめる</button>
                <button className="btn danger" disabled={busy} onClick={() => void (async () => {
                  // 取り消す前に、止まる業務と飛ばす定時実行を示して確かめる（仕様書 第6.5.2.1節）
                  const impact = await api.googleImpact().catch(() => null);
                  const lines = ['Google を切断しますか。許可はまとめて取り消されます。メールや予定を扱う業務が使えなくなります。'];
                  if (impact === null) lines.push('', '止まる業務を確かめられませんでした。');
                  else {
                    if (impact.runs.length > 0) lines.push('', `次の ${impact.runs.length} 件の業務が止まります:`, ...impact.runs.map((r) => `・${r.agentName}（${statusLabel(r.status)}）`));
                    if (impact.schedules > 0) lines.push('', `定時実行 ${impact.schedules} 件は、接続し直すまで飛ばします（設定は残ります）。`);
                  }
                  lines.push('', '業務が読んだメールや文書の中身も、すぐに消します。一部の許可だけを外したいときは、取り消してから、必要な許可だけで接続し直してください。');
                  if (!confirm(lines.join('\n'))) return;
                  await act(() => api.disconnectGoogle(),
                    (r) => (r.stoppedRuns > 0 ? `切断し、業務 ${r.stoppedRuns} 件を止めました` : '切断しました'));
                })()}>切断</button>
              </>
            )}
          </div>
        </>
      )}
      {msg && <p className={msg.ok ? 'ok-msg' : 'error'}>{msg.text}</p>}
    </div>
  );
}

/**
 * 自分が受け取った名刺を、自動で Google の連絡先に入れるか（仕様書 第27.15節。既定は切り）。
 *
 * @remarks 名刺管理を使えない人には出さない。入れたときに Google の連絡先の許可が無ければ、そのまま Google の同意の画面へ移る
 */
function CardsGoogleAuto() {
  const [g, setG] = useState<CardsGoogle | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { void api.cards.google().then(setG).catch(() => setG(null)); }, []);
  if (!g) return null;
  const change = async (auto: boolean) => {
    setMsg(null);
    try {
      await api.cards.setGoogleAuto(auto);
      setG({ ...g, auto });
      if (auto && !g.granted) location.href = (await api.connectGoogle({ extra: ['contacts'] })).url;
    } catch (e) {
      setMsg(describeError(e, '保存できませんでした'));
    }
  };
  return (
    <div className="card">
      <h3>名刺と Google の連絡先</h3>
      <label className="check">
        <input type="checkbox" checked={g.auto} onChange={(e) => void change(e.target.checked)} /> 自分が受け取った名刺を Google の連絡先に入れる
      </label>
      {msg && <p className="error">{msg}</p>}
    </div>
  );
}

/**
 * 声を試す（仕様書 第10.5.8節）。いま画面に入っている秘書の設定で、秘書に名乗りの挨拶を話させる。
 *
 * @remarks
 * 保存の前に試せる。試しても保存はしない。「声で答える」を切っている間は押せない（声を選ぶ欄と同じ）。
 * 話した文字も横に出す。音が聞こえない環境でも、設定が届いたかを確かめられるように。
 */
function VoiceTest({ secretary, children }: {
  secretary: UserSettings['secretary'];
  /** ボタンの左に並べる入力欄（話し方の指示）。 */
  children: ReactNode;
}) {
  const [state, setState] = useState<'idle' | 'preparing' | 'speaking'>('idle');
  const [said, setSaid] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState('');

  const run = async () => {
    setState('preparing');
    setSaid('');
    setNotes([]);
    setError('');
    try {
      const r = await api.voiceTest(secretary);
      setSaid(r.text);
      setNotes(r.notes);
      setState('speaking');
      if (r.audio) await playSample(r.audio, r.sampleRate);
    } catch (err) {
      setError(describeError(err, '声を試せませんでした'));
    } finally {
      setState('idle');
    }
  };

  return (
    <>
      <div className="voice-test">
        {children}
        <button type="button" className="btn ghost" disabled={!secretary.speak || state !== 'idle'} onClick={() => void run()}>
          {state === 'preparing' ? '準備しています…' : state === 'speaking' ? '話しています…' : '声を試す'}
        </button>
      </div>
      {(said || notes.length > 0 || error) && (
        <div className="voice-test-result">
          {said && <span className="muted small">「{said}」</span>}
          {notes.map((n) => <span key={n} className="muted small">{n}</span>)}
          {error && <span className="error small">{error}</span>}
        </div>
      )}
    </>
  );
}

/**
 * ブリーフ（朝・週）の中身（仕様書 第6.5.3.1節・第9.5.5.1.1節）。秘書が覚えた関心の分野と、朝と週それぞれで外した項目を見せる。
 *
 * @remarks
 * **足すのは秘書への会話で行う。** ここでは消す・戻すだけにする（人に一覧を作らせない。ADR-0028）。
 * 押したらすぐ保存する。説明の文は常に出さない（原則 u11）。
 */
function BriefCard({ brief, onSaved }: { brief: BriefSettings; onSaved: (b: BriefSettings) => void }) {
  const [error, setError] = useState<string | null>(null);
  const save = async (next: BriefSettings) => {
    setError(null);
    try {
      await api.saveMySettings('brief', next);
      onSaved(next);
    } catch (e) {
      setError(describeError(e, '保存できませんでした'));
    }
  };
  const label = (id: string) => BRIEF_SECTIONS.find((x) => x.id === id)?.label ?? id;
  const weeklyLabel = (id: string) => WEEKLY_SECTIONS.find((x) => x.id === id)?.label ?? id;
  const weeklyOmit = brief.weeklyOmit ?? [];
  return (
    <div className="card">
      <h3>ブリーフ（朝・週）</h3>
      {error && <p className="error">{error}</p>}
      <h4>関心の分野</h4>
      {brief.topics.length === 0
        ? <p className="muted small">一般のニュースだけをお伝えしています</p>
        : (
          <ul className="brief-list">
            {brief.topics.map((t) => (
              <li key={t.label} className="row">
                <strong>{t.label}</strong>
                <span className="muted small">{t.query}</span>
                <button className="btn ghost small" type="button" title={`「${t.label}」を外す`}
                  onClick={() => void save({ ...brief, topics: brief.topics.filter((x) => x.label !== t.label) })}>外す</button>
              </li>
            ))}
          </ul>
        )}
      {brief.omit.length > 0 && <>
        <h4>朝のブリーフで外した項目</h4>
        <ul className="brief-list">
          {brief.omit.map((id) => (
            <li key={id} className="row">
              <span className="grow">{label(id)}</span>
              <button className="btn ghost small" type="button"
                onClick={() => void save({ ...brief, omit: brief.omit.filter((x) => x !== id) })}>戻す</button>
            </li>
          ))}
        </ul>
      </>}
      {weeklyOmit.length > 0 && <>
        <h4>週のブリーフで外した項目</h4>
        <ul className="brief-list">
          {weeklyOmit.map((id) => (
            <li key={id} className="row">
              <span className="grow">{weeklyLabel(id)}</span>
              <button className="btn ghost small" type="button"
                onClick={() => void save({ ...brief, weeklyOmit: weeklyOmit.filter((x) => x !== id) })}>戻す</button>
            </li>
          ))}
        </ul>
      </>}
    </div>
  );
}

/**
 * 通知を Chat でも受け取るかの入り切りと、届けられるかの様子（仕様書 第6.5.5.2.1節）。
 *
 * @remarks
 * 入れたら、本人と会社の Chat アプリの個別メッセージの場所を M2Office が用意する。本人の Google の許可が足りなければ、
 * 許可を足すボタンを出す（許可の画面から戻ったら、開いたときにもう一度用意する）。会社の鍵が無ければ入れられない
 */
/**
 * Chat に送る種類（仕様書 第10.16.5節「種類ごとの Chat」）。受け取っている種類と社内のお知らせを並べ、外したものは画面にだけ届く。
 */
function ChatKinds({ groups, off, received, onChange }: {
  groups: [string, [NotificationKindKey, string, string, boolean][]][];
  off: string[];
  received: UserSettings['notifications']['kinds'];
  onChange: (off: string[]) => void;
}) {
  const kinds: [string, string][] = [
    ...groups.flatMap(([, list]) => list.filter(([k, , , shown]) => shown && received[k]).map(([k, name]) => [k, name] as [string, string])),
    ['notice', '社内のお知らせ'],
    ['memo', 'メモ'],
  ];
  return (
    <div className="chat-kinds">
      <h4>Chat に送る種類</h4>
      <div className="row wrap">
        {kinds.map(([k, name]) => (
          <label key={k} className="check">
            <input type="checkbox" checked={!off.includes(k)}
              onChange={(e) => onChange(e.target.checked ? off.filter((x) => x !== k) : [...off, k])} />
            {name}
          </label>
        ))}
      </div>
    </div>
  );
}

function ChatCopy({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const [status, setStatus] = useState<{ appReady: boolean; dmReady: boolean } | null>(null);
  const [needsScope, setNeedsScope] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const setup = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api.chatCopySetup();
      if ('needsScope' in r) { setNeedsScope(r.needsScope); return; }
      setNeedsScope(null);
      setStatus((cur) => (cur ? { ...cur, dmReady: true } : cur));
    } catch (e) {
      setError(describeError(e, 'Chat の個別メッセージを用意できませんでした'));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    api.chatCopyStatus().then((st) => {
      setStatus(st);
      // 入っているのに場所が無い（Google の許可の画面から戻った・場所が消えた）ときは、もう一度用意する
      if (checked && st.appReady && !st.dmReady) void setup();
    }).catch(() => setStatus(null));
    // 開いたときに 1 度だけ見る
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const toggle = (v: boolean) => {
    if (v && status && !status.appReady) { setError('会社の Chat アプリの鍵が登録されていません。管理者に登録を頼んでください'); return; }
    onChange(v);
    if (v && status && !status.dmReady) void setup();
  };
  const addScope = async () => {
    try {
      location.href = (await api.connectGoogle({ extra: [needsScope ?? 'chat.spaces.create'], back: '/settings/notifications' })).url;
    } catch (e) {
      setError(describeError(e, 'Google の許可の画面を開けませんでした'));
    }
  };
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={checked} disabled={busy} onChange={(e) => toggle(e.target.checked)} />
        Chat（本人への個別メッセージ）
        {checked && status?.dmReady && !needsScope && <span className="small ok-msg">Chat に届けます</span>}
        {busy && <span className="small muted">用意しています…</span>}
      </label>
      {checked && needsScope && (
        <p className="small">Chat に届けるには Google の許可を 1 つ足します。{' '}
          <button className="btn small" onClick={() => void addScope()}>Google の許可を足す</button>
        </p>
      )}
      {checked && status && status.appReady && !status.dmReady && !needsScope && !busy && !error && (
        <p className="small warn-text">届けられません。<button className="link small" onClick={() => void setup()}>入れ直す</button></p>
      )}
      {error && <p className="error small">{error}</p>}
    </>
  );
}

