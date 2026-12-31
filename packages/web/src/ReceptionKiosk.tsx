/**
 * @file 受付の端末の画面（`/reception/kiosk`。仕様書 第56.4節・第56.6節・第56.7節）。会社の入口のタブレットかパソコンで開いたままにする。ログインを使わない。
 *
 * - 登録の前は 6 桁の番号と QR を出し、受付の担当がスマホで読むか番号を入れて登録する（サイネージと同じ）。登録の後は端末の鍵で名乗る
 * - 受付係（3D か写真の人物）を出し、待つ間は瞬きと小さな揺れ、話す間は声に合わせて口を動かす（第56.10節）
 * - 待つ間は会社の名前を出す。カメラで人の気配に気づくか、言葉のボタンが押されたら、声の受付を始める。QR が見えたら、そのまま知らせる
 * - QR をかざす場所が分かるよう、カメラの小さな映像（鏡のように左右を返す）を出す。読めたら短い音を鳴らす。話している間に読めても受け付ける（第56.25節）
 * - **カメラの映像は端末の中だけで使う。** 画像を送らず、残さず、顔で人を見分けない（第56.12節）
 * - 受付係の言葉と聞き取った言葉は、大きな字で出す（字幕）。「担当者を呼ぶ」は、声で話せない人のため
 * - サーバーにつながらないときは、会社が登録した「止まったときの案内」と内線の番号を出す（第56.30.5節）
 * - 会社が「帰るときも受け付ける」を入れていれば、同じ QR をもう一度かざすか「お帰りの方」を押して、帰った時刻を残せる（第56.30.3節）
 * - 端末の役割が「出退勤」「両方」なら、社員証の QR（`M2O-B1:`）で打刻する。名前と種類と時刻を大きく出し、受付係が声をかける。
 *   「取り消す」を 10 秒出す。「出退勤」だけの端末は、人の気配で声の受付を始めず、来訪者の QR も受けない（第56.27節）
 * 説明文は常に出さない（原則 u11）。カメラとマイクの掲示だけは、待つ間に小さく出す（第56.12節）。
 */

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { HR_BADGE_PREFIX, RECEPTION_LANGUAGE_LABELS, receptionistOf, type BadgePunchResult, type ReceptionDrawingIssue, type ReceptionKioskState, type ReceptionLanguage } from '@m2office/shared';
import { WORKLET, toPcm16 } from './voice.js';
import { Receptionist } from './Receptionist.js';

const devTenant = new URLSearchParams(location.search).get('tenant');
const KEY = 'm2o.receptionKiosk.key';
const STATE_KEY = 'm2o.receptionKiosk.state';
/** 送りと受けの標本化周波数（サーバーと合わせる）。 */
const INPUT_HZ = 16_000;
const OUTPUT_HZ = 24_000;
/** 声の受付を終えてから、次の気配で始めるまでの間（ミリ秒）。立ったままの人に、続けて話しかけない */
const COOLDOWN_MS = 20_000;
/** 返事や結果を画面に出したままにする時間（ミリ秒）。 */
const RESULT_MS = 45_000;
/** お帰りのお礼を出したままにする時間（ミリ秒）。 */
const FAREWELL_MS = 10_000;
/** 言葉のボタン（会社の決めたはじめの言葉を先頭に。第56.30.4節）。 */
const languagesFrom = (first: ReceptionLanguage | undefined): ReceptionLanguage[] => {
  const all = Object.keys(RECEPTION_LANGUAGE_LABELS) as ReceptionLanguage[];
  return first ? [first, ...all.filter((l) => l !== first)] : all;
};
/** 打刻を画面に出す時間と、「取り消す」を出す時間（ミリ秒）。 */
const PUNCH_MS = 5_000;
const CANCEL_MS = 10_000;
/** 番号の入力を待つ時間（ミリ秒）。 */
const PIN_MS = 30_000;

/** 端末の API を呼ぶ（ログインの Cookie を送らない）。 */
async function kioskFetch(path: string, init: RequestInit = {}, key: string | null = null): Promise<Response> {
  return fetch(`/v1/reception-kiosk${path}`, {
    ...init,
    credentials: 'omit',
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(devTenant ? { 'x-tenant': devTenant } : {}),
      ...(key ? { authorization: `Bearer ${key}` } : {}),
    },
  });
}

/** 登録の合言葉（端末だけが知る乱数）。 */
function newSecret(): string {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const readKey = (): string | null => { try { return localStorage.getItem(KEY); } catch { return null; } };
const saveKey = (k: string | null) => { try { if (k) localStorage.setItem(KEY, k); else localStorage.removeItem(KEY); } catch { /* 覚えられなくても動く */ } };
/** 止まったときの案内を出すため、最後に読めた設定を覚えておく。 */
const readState = (): ReceptionKioskState | null => { try { return JSON.parse(localStorage.getItem(STATE_KEY) ?? 'null') as ReceptionKioskState | null; } catch { return null; } };
const saveState = (s: ReceptionKioskState) => { try { localStorage.setItem(STATE_KEY, JSON.stringify(s)); } catch { /* 覚えられなくても動く */ } };

/** 登録を待つ（番号と QR を出し、登録されたら鍵を受け取る）。 */
function Pairing({ onKey }: { onKey: (key: string) => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let stop = false;
    let timer: number | undefined;
    let url: string | null = null;
    const secret = newSecret();
    const retry = (ms: number) => { if (!stop) timer = window.setTimeout(() => setRound((r) => r + 1), ms); };
    void (async () => {
      try {
        const r = await kioskFetch('/pairings', { method: 'POST', body: JSON.stringify({ secret }) });
        if (r.status === 404) { setOff(true); retry(5 * 60_000); return; }
        if (!r.ok) { retry(30_000); return; }
        const got = (await r.json()) as { code: string };
        if (stop) return;
        setOff(false);
        setCode(got.code);
        const svg = await kioskFetch(`/pairings/qr.svg?code=${got.code}`);
        if (svg.ok && !stop) { url = URL.createObjectURL(await svg.blob()); setQr(url); }
        const poll = async () => {
          if (stop) return;
          try {
            const p = await kioskFetch('/pairings/poll', { method: 'POST', body: JSON.stringify({ secret }) });
            const b = (await p.json()) as { status: string; key?: string };
            if (b.status === 'registered' && b.key) { onKey(b.key); return; }
            if (b.status === 'expired') { setRound((x) => x + 1); return; }
          } catch { /* つながらない間は尋ね続ける */ }
          timer = window.setTimeout(() => void poll(), 4000);
        };
        timer = window.setTimeout(() => void poll(), 4000);
      } catch {
        retry(10_000);
      }
    })();
    return () => { stop = true; if (timer) clearTimeout(timer); if (url) URL.revokeObjectURL(url); };
  }, [round, onKey]);
  if (off) return <div className="rk"><p className="rk-sub">受付を使っていません</p></div>;
  return (
    <div className="rk">
      <p className="rk-sub">受付の端末の登録の番号</p>
      <div className="rk-code">{code ? `${code.slice(0, 3)} ${code.slice(3)}` : '…'}</div>
      {qr && <img className="rk-qr" src={qr} alt="登録の QR" />}
    </div>
  );
}

/** 画面に出す受付の様子。 */
type Phase =
  | { kind: 'idle' }
  | { kind: 'talking' }
  /** `extension` なら内線の番号も出す（担当者を待っている間と、呼べなかったとき） */
  | { kind: 'result'; text: string; extension?: boolean }
  /** 社員証で打刻した（`punchId` があれば取り消せる） */
  | { kind: 'punch'; name: string; label: string; time: string; punchId: string | null; note: string }
  /** 社員証の後に 4 桁の番号を入れる */
  | { kind: 'pin'; name: string; text: string; digits: string; error: string };

/** 声の受付の 1 回分。 */
interface Talk {
  ws: WebSocket;
  stop(): void;
  /** 「お帰りの方」から始めた */
  leaving: boolean;
  /** もう担当者に知らせてあるか */
  hasCheckin(): boolean;
  /** 話している間に QR で受け付けた記録を、この受付の記録にする */
  checkin(id: string): void;
}

/** QR が読めたときの短い音（受付係の声とは別に鳴らし、口は動かさない）。 */
function chime(ctx: AudioContext | null): void {
  if (!ctx) return;
  const t = ctx.currentTime;
  for (const [f, at] of [[880, 0], [1320, 0.12]] as const) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t + at);
    g.gain.exponentialRampToValueAtTime(0.2, t + at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.18);
    o.connect(g).connect(ctx.destination);
    o.start(t + at);
    o.stop(t + at + 0.2);
  }
}

/**
 * 会社の画像（ロゴ・受付係の絵）を端末の鍵で読み、画面で使える URL にする（第56.10節・第56.31.2節）。
 * `version` は画像を替えると変わる印なので、変わったときだけ読み直す。読めなければ、1 分ごとに読み直す。
 *
 * @returns URL。読んでいる間は `undefined`、画像が無い・読めなければ `null`
 */
function useKioskImage(path: string, key: string | null, version: string | null): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(version ? undefined : null);
  useEffect(() => {
    if (!key || !version) { setUrl(null); return; }
    let made: string | null = null;
    let stopped = false;
    let again: number | undefined;
    setUrl(undefined);
    const read = async () => {
      try {
        const r = await kioskFetch(path, {}, key);
        if (!r.ok) throw new Error(String(r.status));
        const blob = await r.blob();
        if (stopped) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      } catch {
        if (stopped) return;
        setUrl(null);
        again = window.setTimeout(() => void read(), 60_000);
      }
    };
    void read();
    return () => { stopped = true; clearTimeout(again); if (made) URL.revokeObjectURL(made); };
  }, [path, key, version]);
  return url;
}

/**
 * 会社の名前の場所。ロゴがあればロゴ（代わりの文字は正式名称）、無ければ正式名称を文字で出す（第56.10節）。
 */
function CompanyMark({ name, logo, placeholder = '' }: { name: string | undefined; logo: string | null; placeholder?: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [logo]);
  if (logo && !broken) return <div className="rk-company"><img className="rk-logo" src={logo} alt={name ?? ''} onError={() => setBroken(true)} /></div>;
  return <div className="rk-company">{name ?? placeholder}</div>;
}

/**
 * 受付の端末の画面（`/reception/kiosk`）。
 */
export function ReceptionKiosk() {
  const [key, setKey] = useState<string | null>(readKey);
  const [state, setState] = useState<ReceptionKioskState | null>(readState);
  const logo = useKioskImage('/logo', key, state?.logo ?? null) ?? null;
  /** 会社が用意した受付係の絵（第56.31.2節） */
  const portrait = useKioskImage('/persona-image', key, state?.image ?? null);
  const [online, setOnline] = useState(true);
  const [started, setStarted] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [heard, setHeard] = useState('');
  const [reply, setReply] = useState('');
  const [voiceOff, setVoiceOff] = useState<string | null>(null);
  /** 受付係の声の分析の口（口の形を決める）。カメラとマイクを開いたときに作る */
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const onKey = useCallback((k: string) => { saveKey(k); setKey(k); }, []);

  const video = useRef<HTMLVideoElement>(null);
  const media = useRef<MediaStream | null>(null);
  const talk = useRef<Talk | null>(null);
  const busy = useRef(false);
  const coolUntil = useRef(0);
  const output = useRef<AudioContext | null>(null);
  const playing = useRef<{ at: number; sources: AudioBufferSourceNode[] }>({ at: 0, sources: [] });
  const resultTimer = useRef<number | undefined>(undefined);
  const checkinPoll = useRef<number | undefined>(undefined);
  const lastQr = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  /** QR の読み取りの短い知らせ（カメラの映像の下に数秒出す） */
  const [qrNote, setQrNote] = useState<string | null>(null);
  const qrNoteTimer = useRef<number | undefined>(undefined);
  /** 「取り消す」を出している間 */
  const [canCancel, setCanCancel] = useState(false);
  const cancelTimer = useRef<number | undefined>(undefined);
  /** 3D を描けず、写真の受付係に切り替えたわけ（生きている知らせに付ける。第56.26節） */
  const drawing = useRef<ReceptionDrawingIssue | null>(null);
  const role = state?.role ?? 'visitor';
  /** いまの様子（気配の見張りから読む） */
  const phaseRef = useRef<Phase['kind']>('idle');
  phaseRef.current = phase.kind;

  // 設定と生きている知らせ（1 分ごと）。つながらなければ、止まったときの案内を出す
  useEffect(() => {
    if (!key) return;
    let stop = false;
    const tick = async () => {
      try {
        const s = await kioskFetch('/state', {}, key);
        if (s.status === 401) { saveKey(null); setKey(null); return; }
        if (s.status === 404) { setOnline(false); return; }
        if (s.ok && !stop) {
          const next = (await s.json()) as ReceptionKioskState;
          setState(next);
          saveState(next);
          setVoiceOff(next.voice.available ? null : next.voice.reason);
          if (receptionistOf(next.persona).kind !== 'vrm') drawing.current = null;
        }
        const h = await kioskFetch('/heartbeat', { method: 'POST', body: JSON.stringify({ drawing: drawing.current }) }, key);
        if (!stop) setOnline(h.ok);
      } catch {
        if (!stop) setOnline(false);
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 60_000);
    return () => { stop = true; clearInterval(timer); };
  }, [key]);

  // 画面を消さない（端末が許せば）
  useEffect(() => {
    if (!started) return;
    let lock: { release(): Promise<void> } | null = null;
    const ask = async () => {
      try { lock = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen') ?? null; } catch { /* 許されなくても動く */ }
    };
    void ask();
    const again = () => { if (document.visibilityState === 'visible') void ask(); };
    document.addEventListener('visibilitychange', again);
    return () => { document.removeEventListener('visibilitychange', again); void lock?.release().catch(() => undefined); };
  }, [started]);

  /** 結果を出し、しばらくしたら待つ画面に戻る。 */
  const showResult = useCallback((text: string, opts: { extension?: boolean; ms?: number } = {}) => {
    setPhase({ kind: 'result', text, extension: opts.extension });
    clearTimeout(resultTimer.current);
    resultTimer.current = window.setTimeout(() => { setPhase({ kind: 'idle' }); setHeard(''); setReply(''); }, opts.ms ?? RESULT_MS);
  }, []);

  /** 声で話さないときに、担当者の返事を見に行く。 */
  const watchCheckin = useCallback((id: string, host: string) => {
    clearInterval(checkinPoll.current);
    const started = Date.now();
    checkinPoll.current = window.setInterval(() => {
      if (Date.now() - started > 10 * 60_000) { clearInterval(checkinPoll.current); return; }
      void kioskFetch(`/checkins/${encodeURIComponent(id)}`, {}, key).then(async (r) => {
        if (!r.ok) return;
        const { checkin } = (await r.json()) as { checkin: { message: string; outcome: string } };
        if (checkin.message) { clearInterval(checkinPoll.current); showResult(checkin.message); }
        else if (checkin.outcome === 'noResponse') { clearInterval(checkinPoll.current); showResult('担当の者が参ります。おかけになってお待ちください', { extension: true }); }
      }).catch(() => undefined);
    }, 3000);
    showResult(`${host || '担当の者'}にお知らせしました。少々お待ちください`, { extension: true });
  }, [key, showResult]);

  /** 鳴らしている受付係の声を止める（お客様が話し始めたとき）。 */
  const hush = useCallback(() => {
    for (const s of playing.current.sources) { try { s.stop(); } catch { /* 鳴り終わっている */ } }
    playing.current = { at: 0, sources: [] };
  }, []);

  /** 声の受付を始める。 */
  const startTalk = useCallback((opts: { language?: string; checkinId?: string; leaving?: boolean } = {}) => {
    if (!key || busy.current || !media.current) return;
    busy.current = true;
    clearTimeout(resultTimer.current);
    clearInterval(checkinPoll.current);
    setHeard('');
    setReply('');
    setPhase({ kind: 'talking' });
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/v1/reception-kiosk/voice`);
    ws.binaryType = 'arraybuffer';
    const input = new AudioContext({ sampleRate: INPUT_HZ });
    output.current ??= new AudioContext({ sampleRate: OUTPUT_HZ });
    void output.current.resume();
    let checkinId = opts.checkinId ?? null;
    let lastMessage = '';
    let ended = false;
    const stop = () => {
      if (ended) return;
      ended = true;
      try { ws.close(); } catch { /* すでに閉じている */ }
      void input.close();
      talk.current = null;
      busy.current = false;
      coolUntil.current = Date.now() + COOLDOWN_MS;
      if (lastMessage) showResult(lastMessage);
      else if (checkinId) showResult('担当の者が参ります。おかけになってお待ちください', { extension: true });
      else { setPhase({ kind: 'idle' }); setHeard(''); setReply(''); }
    };
    ws.addEventListener('open', async () => {
      ws.send(JSON.stringify({ type: 'auth', key, checkinId: opts.checkinId, language: opts.language, leaving: opts.leaving }));
      await input.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' })));
      const node = new AudioWorkletNode(input, 'm2o-mic', { processorOptions: { frames: INPUT_HZ / 10 } });
      node.port.onmessage = (ev: MessageEvent<Float32Array>) => { if (ws.readyState === WebSocket.OPEN) ws.send(toPcm16(ev.data)); };
      input.createMediaStreamSource(new MediaStream(media.current!.getAudioTracks())).connect(node);
      const silent = input.createGain();
      silent.gain.value = 0;
      node.connect(silent).connect(input.destination);
    });
    ws.addEventListener('message', (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        const out = output.current!;
        const view = new DataView(ev.data);
        const samples = new Float32Array(new ArrayBuffer(Math.floor(ev.data.byteLength / 2) * 4));
        for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 0x8000;
        const buffer = out.createBuffer(1, samples.length, OUTPUT_HZ);
        buffer.copyToChannel(samples, 0);
        const source = out.createBufferSource();
        source.buffer = buffer;
        // 声は分析の口を通して鳴らす（口の形を決めるため）
        source.connect(analyserRef.current ?? out.destination);
        const p = playing.current;
        p.at = Math.max(p.at, out.currentTime);
        source.start(p.at);
        p.at += buffer.duration;
        p.sources.push(source);
        source.onended = () => { p.sources = p.sources.filter((s) => s !== source); };
        return;
      }
      try {
        const m = JSON.parse(String(ev.data)) as { type: string; text?: string; id?: string; message?: string; code?: string };
        if (m.type === 'heard' && m.text) { const t = m.text; setHeard((h) => (h.length > 200 ? '' : h) + t); }
        if (m.type === 'reply' && m.text) { const t = m.text; setHeard(''); setReply((r) => (r.length > 300 ? '' : r) + t); }
        if (m.type === 'turn-end') setReply((r) => r);
        if (m.type === 'interrupted') { hush(); setReply(''); }
        if (m.type === 'checkin' && m.id) checkinId = m.id;
        if (m.type === 'response' && m.message) lastMessage = m.message;
        if (m.type === 'error') {
          if (m.code === 'limit' || m.code === 'ai') setVoiceOff(m.message ?? '声の受付を使えません');
          stop();
        }
      } catch { /* 読めない知らせは無視する */ }
    });
    ws.addEventListener('close', () => {
      // 最後の声を鳴らし終えてから戻す
      const left = output.current ? Math.max(0, playing.current.at - output.current.currentTime) : 0;
      window.setTimeout(stop, Math.min(8000, left * 1000));
    });
    ws.addEventListener('error', () => stop());
    talk.current = {
      ws, stop, leaving: opts.leaving === true,
      hasCheckin: () => checkinId !== null,
      checkin: (id) => {
        if (checkinId) return;
        checkinId = id;
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'checkin', id }));
        else ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'checkin', id })), { once: true });
      },
    };
  }, [key, hush, showResult]);

  /** QR の読み取りの短い知らせを出す。 */
  const flashQr = useCallback((text: string) => {
    setQrNote(text);
    clearTimeout(qrNoteTimer.current);
    qrNoteTimer.current = window.setTimeout(() => setQrNote(null), 5000);
  }, []);

  /** お帰りのお礼を出す（第56.30.3節）。立ったままでも、続けて話しかけない。 */
  const thank = useCallback(() => {
    coolUntil.current = Date.now() + COOLDOWN_MS;
    showResult('お帰りを承りました。ありがとうございました', { ms: FAREWELL_MS });
  }, [showResult]);

  /** 受付係の声を続けて鳴らす（名前の声と一声の声。口が動くよう、分析の口を通す）。無ければ短い音だけ。 */
  const say = useCallback(async (voices: string[]) => {
    const out = output.current;
    if (!out) return;
    if (!voices.length) { chime(out); return; }
    try {
      const buffers = await Promise.all(voices.map(async (v) => {
        const r = await kioskFetch(`/badge/voices/${v}`, {}, key);
        return r.ok ? out.decodeAudioData(await r.arrayBuffer()) : null;
      }));
      const ready = buffers.filter((b): b is AudioBuffer => !!b);
      if (!ready.length) { chime(out); return; }
      hush();
      let at = out.currentTime + 0.05;
      const sources = ready.map((buffer) => {
        const source = out.createBufferSource();
        source.buffer = buffer;
        source.connect(analyserRef.current ?? out.destination);
        source.start(at);
        at += buffer.duration;
        return source;
      });
      playing.current = { at, sources };
    } catch {
      chime(out);
    }
  }, [key, hush]);

  /** 社員証の打刻を出す（5 秒。「取り消す」は 10 秒）。 */
  const showPunch = useCallback((r: Extract<BadgePunchResult, { status: 'punched' | 'repeat' }>) => {
    const time = new Date(r.at).toLocaleTimeString('ja-JP', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Tokyo' });
    setPhase({ kind: 'punch', name: r.name, label: r.label, time, punchId: r.status === 'punched' ? r.punchId : null, note: r.line });
    setCanCancel(r.status === 'punched');
    // 打刻した人が立ったままでも、続けて声の受付を始めない
    coolUntil.current = Date.now() + COOLDOWN_MS;
    clearTimeout(cancelTimer.current);
    cancelTimer.current = window.setTimeout(() => setCanCancel(false), CANCEL_MS);
    clearTimeout(resultTimer.current);
    resultTimer.current = window.setTimeout(() => setPhase({ kind: 'idle' }), r.status === 'punched' ? CANCEL_MS : PUNCH_MS);
    void say(r.voices);
  }, [say]);

  /** 社員証の QR で打刻する（会社が求めれば番号も）。 */
  const badge = useCallback(async (text: string, pin?: string) => {
    busy.current = true;
    if (pin === undefined) { chime(output.current); flashQr('確認しています'); }
    try {
      const r = await kioskFetch('/badge', { method: 'POST', body: JSON.stringify({ text, ...(pin !== undefined ? { pin } : {}) }) }, key);
      const b = (await r.json().catch(() => ({}))) as BadgePunchResult | { error?: string };
      busy.current = false;
      setQrNote(null);
      if ('status' in b && b.status === 'pin') {
        setPhase({ kind: 'pin', name: b.name, text, digits: '', error: '' });
        clearTimeout(resultTimer.current);
        resultTimer.current = window.setTimeout(() => setPhase({ kind: 'idle' }), PIN_MS);
        return;
      }
      if ('status' in b) { showPunch(b); return; }
      const why = (b as { error?: string }).error ?? '打刻できませんでした';
      if (pin !== undefined && r.status === 401) { setPhase({ kind: 'pin', name: '', text, digits: '', error: why }); return; }
      showResult(r.status === 429 ? 'しばらく QR を使えません。担当者に伝えてください' : why);
    } catch {
      busy.current = false;
      setOnline(false);
    }
  }, [key, flashQr, showPunch, showResult]);

  /** 打ったばかりの打刻を取り消す。 */
  const cancelPunch = useCallback(async (punchId: string) => {
    setCanCancel(false);
    try {
      const r = await kioskFetch('/badge/cancel', { method: 'POST', body: JSON.stringify({ punchId }) }, key);
      showResult(r.ok ? '取り消しました' : '取り消せませんでした。担当者に伝えてください');
    } catch {
      setOnline(false);
    }
  }, [key, showResult]);

  /** 番号の 1 文字を足す（4 桁で送る）。 */
  const pinKey = useCallback((d: string) => {
    if (phase.kind !== 'pin') return;
    const digits = d === 'back' ? phase.digits.slice(0, -1) : (phase.digits + d).slice(0, 4);
    setPhase({ ...phase, digits, error: '' });
    if (digits.length === 4) void badge(phase.text, digits);
  }, [phase, badge]);

  /**
   * QR を読んだ。待つ間なら受け付けて声の受付を始め、話している間なら、その受付の記録にする（第56.25節）。
   * もう担当者に知らせてある受付では読まない（2 度知らせない）。
   */
  const onQr = useCallback(async (text: string) => {
    const now = Date.now();
    // 同じ QR は、カメラから 30 秒消えるまで読み直さない（置いたままの社員証で打刻が続かないよう、見えている間は延ばす）
    if (lastQr.current.text === text && now - lastQr.current.at < 30_000) { lastQr.current.at = now; return; }
    if (text.startsWith(HR_BADGE_PREFIX)) {
      if (role === 'visitor') return;
      if (talk.current) { flashQr('お話のあとで、もう一度かざしてください'); return; }
      if (busy.current) return;
      lastQr.current = { text, at: now };
      void badge(text);
      return;
    }
    if (role === 'attendance') { lastQr.current = { text, at: now }; flashQr('この端末は出退勤用です'); return; }
    const during = talk.current;
    if (during ? during.hasCheckin() : busy.current) return;
    lastQr.current = { text, at: now };
    chime(output.current);
    flashQr('QR コードを確認しています');
    if (!during) busy.current = true;
    try {
      const r = await kioskFetch('/pass', { method: 'POST', body: JSON.stringify({ text, leaving: during?.leaving || undefined }) }, key);
      const b = (await r.json().catch(() => ({}))) as { checkin?: { id: string; host: string }; left?: boolean; error?: string };
      if (!during) busy.current = false;
      if (r.ok && b.left) {
        flashQr('QR コードを確認しました');
        if (during && talk.current === during) { hush(); during.stop(); }
        thank();
        return;
      }
      if (!r.ok || !b.checkin) {
        const why = r.status === 429 ? 'お手数ですが「担当者を呼ぶ」を押してください' : 'この QR コードは使えませんでした';
        if (during && talk.current === during) flashQr(why); else showResult(why);
        return;
      }
      flashQr('QR コードを確認しました');
      if (during && talk.current === during) during.checkin(b.checkin.id);
      else if (!voiceOff) startTalk({ checkinId: b.checkin.id });
      else watchCheckin(b.checkin.id, b.checkin.host);
    } catch {
      if (!during) busy.current = false;
      setOnline(false);
    }
  }, [key, role, voiceOff, startTalk, watchCheckin, showResult, flashQr, badge, hush, thank]);

  /** タッチの「担当者を呼ぶ」。 */
  const call = useCallback(async () => {
    talk.current?.stop();
    try {
      const r = await kioskFetch('/call', { method: 'POST' }, key);
      const b = (await r.json().catch(() => ({}))) as { checkin?: { id: string; host: string } };
      if (r.ok && b.checkin) watchCheckin(b.checkin.id, '担当の者');
      else showResult(state?.fallback || 'しばらくお待ちください', { extension: true });
    } catch {
      setOnline(false);
    }
  }, [key, state, watchCheckin, showResult]);

  // カメラとマイクを開く（最初の 1 回だけ、置いた人がボタンを押す。ブラウザが操作なしに音を鳴らさせないため）
  const start = useCallback(async () => {
    setStartError(null);
    if (!navigator.mediaDevices?.getUserMedia) { setStartError('このブラウザではカメラとマイクを使えません（https で開いてください）'); return; }
    try {
      media.current = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      setStartError(`カメラとマイクを使えませんでした（${err instanceof Error ? err.name : '理由不明'}）`);
      return;
    }
    output.current = new AudioContext({ sampleRate: OUTPUT_HZ });
    const a = output.current.createAnalyser();
    a.fftSize = 1024;
    a.smoothingTimeConstant = 0.5;
    a.connect(output.current.destination);
    analyserRef.current = a;
    setAnalyser(a);
    setStarted(true);
  }, []);

  // 人の気配（前の画と今の画の違い）と QR を、端末の中だけで見る
  useEffect(() => {
    if (!started || !video.current || !media.current) return;
    const v = video.current;
    v.srcObject = media.current;
    void v.play().catch(() => undefined);
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    let prev: Uint8ClampedArray | null = null;
    let hits = 0;
    const timer = window.setInterval(() => {
      if (v.readyState < 2) return;
      ctx.drawImage(v, 0, 0, 64, 48);
      const cur = ctx.getImageData(0, 0, 64, 48).data;
      if (prev) {
        let diff = 0;
        for (let i = 0; i < cur.length; i += 4) diff += Math.abs(cur[i]! + cur[i + 1]! + cur[i + 2]! - prev[i]! - prev[i + 1]! - prev[i + 2]!) / 3;
        const moving = diff / (64 * 48) > 10;
        hits = moving ? hits + 1 : 0;
        if (hits >= 2 && !busy.current && Date.now() > coolUntil.current && !voiceOff && role !== 'attendance' && phaseRef.current !== 'punch' && phaseRef.current !== 'pin') startTalk();
        if (moving && talk.current) coolUntil.current = Date.now() + COOLDOWN_MS;
      }
      prev = cur;
    }, 400);
    let controls: { stop(): void } | null = null;
    let stopped = false;
    void (async () => {
      const [{ BrowserQRCodeReader }] = await Promise.all([import('@zxing/browser')]);
      if (stopped) return;
      const reader = new BrowserQRCodeReader(undefined, { delayBetweenScanAttempts: 300 });
      controls = await reader.decodeFromVideoElement(v, (result) => { if (result) void onQr(result.getText()); });
      if (stopped) controls.stop();
    })().catch(() => undefined);
    return () => { stopped = true; clearInterval(timer); controls?.stop(); };
  }, [started, voiceOff, role, startTalk, onQr]);

  if (!key) return <Pairing onKey={onKey} />;
  const extension = state?.extension ? <p className="rk-extension">内線 {state.extension}</p> : null;
  if (!online) {
    return (
      <div className="rk is-stopped">
        <CompanyMark name={state?.companyName} logo={logo} />
        <p className="rk-caption">{state?.fallback || 'お手数ですが、近くの者にお声がけください'}</p>
        {extension}
      </div>
    );
  }
  if (!started) {
    return (
      <div className="rk">
        <CompanyMark name={state?.companyName} logo={logo} placeholder="…" />
        <p className="rk-sub">{state?.deviceName}</p>
        <button className="rk-big" onClick={() => void start()}>受付を始める</button>
        {startError && <p className="rk-error" role="alert">{startError}</p>}
      </div>
    );
  }
  return (
    <div className={`rk is-${phase.kind}`} style={state?.colors ? { background: state.colors.background, color: state.colors.text, '--rk-ring': state.colors.primary } as CSSProperties : undefined}>
      <div className="rk-qr-spot">
        <video ref={video} className="rk-camera" muted playsInline aria-hidden="true" />
        <span className="rk-qr-hint" role="status">{qrNote ?? (role === 'attendance' ? '社員証の QR コードをかざしてください' : 'QR コードは上のカメラにかざしてください')}</span>
      </div>
      <span className="rk-ai">{role === 'attendance' ? '出退勤' : 'AI の受付'}</span>
      <CompanyMark name={state?.companyName} logo={logo} />
      <Receptionist persona={state?.persona ?? ''} image={portrait} analyser={analyser} active={phase.kind === 'talking' || phase.kind === 'result' || phase.kind === 'punch'} onIssue={(x) => { drawing.current = x; }} />
      {phase.kind === 'idle' && role !== 'attendance' && (
        <>
          {voiceOff ? <><p className="rk-caption">「担当者を呼ぶ」を押してください</p>{extension}</> : (
            <div className="rk-langs">
              {languagesFrom(state?.language).map((l) => <button key={l} className="rk-lang" onClick={() => startTalk({ language: l })}>{RECEPTION_LANGUAGE_LABELS[l]}</button>)}
            </div>
          )}
          {!voiceOff && state?.farewell && <button className="rk-leave" onClick={() => startTalk({ leaving: true })}>お帰りの方</button>}
        </>
      )}
      {phase.kind === 'talking' && (
        <div className="rk-captions" aria-live="polite">
          {reply && <p className="rk-caption is-reply">{reply}</p>}
          {heard && <p className="rk-caption is-heard">{heard}</p>}
        </div>
      )}
      {phase.kind === 'result' && <p className="rk-caption is-reply" role="status">{phase.text}</p>}
      {phase.kind === 'result' && phase.extension && extension}
      {phase.kind === 'punch' && (
        <div className="rk-punch" role="status">
          <p className="rk-punch-name">{phase.name}</p>
          <p className="rk-punch-kind">{phase.label}<span>{phase.time}</span></p>
          {phase.note && <p className="rk-punch-note">{phase.note}</p>}
          {canCancel && phase.punchId && <button className="rk-punch-cancel" onClick={() => void cancelPunch(phase.punchId!)}>取り消す</button>}
        </div>
      )}
      {phase.kind === 'pin' && (
        <div className="rk-pin">
          <p className="rk-punch-name">{phase.name}</p>
          <p className="rk-pin-dots" aria-label={`${phase.digits.length} 桁を入れました`}>{'●'.repeat(phase.digits.length)}{'○'.repeat(4 - phase.digits.length)}</p>
          {phase.error && <p className="rk-error" role="alert">{phase.error}</p>}
          <div className="rk-pin-keys">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'back', '0'].map((d) => (
              <button key={d} className="rk-pin-key" onClick={() => pinKey(d)} aria-label={d === 'back' ? '1 文字消す' : d}>{d === 'back' ? '←' : d}</button>
            ))}
            <button className="rk-pin-key" onClick={() => setPhase({ kind: 'idle' })}>キャンセル</button>
          </div>
        </div>
      )}
      <button className="rk-call" onClick={() => void call()}>担当者を呼ぶ</button>
      {phase.kind === 'idle' && role !== 'attendance' && <p className="rk-notice">カメラとマイクを使い、AI が受付をします。来訪の記録を残します</p>}
      {phase.kind === 'idle' && role === 'attendance' && <p className="rk-notice">カメラで社員証の QR コードを読みます。映像は残しません</p>}
    </div>
  );
}
