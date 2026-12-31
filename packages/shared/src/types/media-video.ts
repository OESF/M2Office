/**
 * @file 画像と動画の作成の、動画の台本の型と決まり（仕様書 第64.6節・第64.7節）。
 *
 * 動画は「台本」から作る。AI は台本（場面ごとの型・出す字・強める言葉・読み上げる文）だけを書き、動きは M2Office が用意した型で描く（ADR-0232）。
 */

import type { SolidSpec } from '../media/solid.js';
import type { MediaSide } from './media-studio.js';

/** 動画の長さ（秒）。 */
export type MediaSeconds = 15 | 30 | 60;

/** 選べる長さと、場面の数の目安、AI に描かせる絵の枚数と、AI の動画を入れる場面の数の上限（費用を目安に収めるため。第64.6節・第64.8節・第64.10節）。 */
export const MEDIA_SECONDS: Record<MediaSeconds, { min: number; max: number; pictures: number; movies: number }> = {
  15: { min: 3, max: 5, pictures: 2, movies: 1 }, 30: { min: 5, max: 8, pictures: 4, movies: 2 }, 60: { min: 8, max: 14, pictures: 6, movies: 3 },
};

/** AI の動画の決まり（第64.8節）。1 か所の長さと、1 本に入れる合計（秒）。 */
export const MEDIA_MOVIE = { min: 3, max: 5, total: 10 } as const;

/** 場面の型（第64.7節）。 */
export type MediaSceneKind = 'title' | 'impact' | 'barrage' | 'count' | 'list' | 'flow' | 'versus' | 'photo' | 'photos' | 'movie' | 'when' | 'end';

/** 場面の型の名前（画面の台本に出す）。 */
export const MEDIA_SCENE_KINDS: Record<MediaSceneKind, string> = {
  title: '跳ねる見出し', impact: '大きな一言', barrage: '言葉の畳みかけ', count: '数字が増える', list: '順に出る項目', flow: '流れ',
  versus: '二つを並べる', photo: '写真に帯', photos: '写真を並べる', movie: 'AI の動画に字', when: 'いつ・どこで', end: '締め',
};

/** 強め方（1 つの場面に 2 つまで）。 */
export type MediaAccent = 'underline' | 'marker' | 'pulse' | 'burst' | 'circle';

/** 強め方の名前。 */
export const MEDIA_ACCENTS: Record<MediaAccent, string> = { underline: '下線', marker: '蛍光ペン', pulse: '拍で大きく', burst: '放射の線', circle: '丸' };

/** 立体の文字の動き（第64.7.1節）。 */
export type MediaSolidMove = 'orbit' | 'drop' | 'spin' | 'rise' | 'fly';

/** 立体の文字の動きの名前。 */
export const MEDIA_SOLID_MOVES: Record<MediaSolidMove, string> = { orbit: '奥から回り込む', drop: '落ちて弾む', spin: '回って止まる', rise: '下からせり上がる', fly: '手前へ飛び抜ける' };

/** 立体の文字の質感。 */
export type MediaSolidFinish = 'metal' | 'gloss' | 'matte';

/** 立体の文字の質感の名前。 */
export const MEDIA_SOLID_FINISHES: Record<MediaSolidFinish, string> = { metal: '金属', gloss: 'つや', matte: 'つや消し' };

/** 立体の文字の見せ方。 */
export interface MediaSolid {
  move: MediaSolidMove;
  finish: MediaSolidFinish;
}

/** 立体の文字にできる型。 */
export const MEDIA_SOLID_KINDS: readonly MediaSceneKind[] = ['title', 'impact', 'count', 'end'];

/** 場面 1 つ。使わない欄は空にする。 */
export interface MediaScene {
  kind: MediaSceneKind;
  /** 見出し。`count` では数字の上の言葉、`end` では会社の名前 */
  head: string;
  /** 並べる字。`barrage` の言葉、`list` の項目、`flow` の手順、`versus` の左右、`when` の日時や場所、`end` の連絡先 */
  lines: string[];
  /** 添える一言 */
  sub: string;
  /** 数え上げる数（`count` だけ。「1,200」「30」「4.5」） */
  number: string;
  /** 数の後ろに付ける言葉（「円」「個」） */
  unit: string;
  /** 強める言葉（`head`・`lines`・`sub` の中の言葉） */
  strong: string[];
  accents: MediaAccent[];
  /** 絵の情景（描く絵の説明）。写真を使うときは空で、写真を順に使う */
  pictures: string[];
  /** 読み上げる文（空なら読まない） */
  narration: string;
  /** その文の読み方（「わくわくした声で、少し間をとって」）。読み上げの AI に、文とは別に渡す */
  delivery: string;
  /** 立体の文字にするなら、その動きと質感 */
  solid: MediaSolid | null;
  /** 字の大きさ（1 がふつう。会話で「もっと大きく」と言われた場面だけに付く。第64.12節） */
  scale?: number;
  /** 使う写真の番号（0 から）。無ければ、渡された写真を順に使う */
  photo?: number;
  /** 絵を別のものにした回数。同じ情景でも、前の絵を使い回さないため */
  take?: number;
}

/** 使わない欄が空の場面。 */
export const EMPTY_MEDIA_SCENE: MediaScene = { kind: 'title', head: '', lines: [], sub: '', number: '', unit: '', strong: [], accents: [], pictures: [], narration: '', delivery: '', solid: null };

/** 動きの強さ。 */
export type MediaEnergy = 'calm' | 'normal' | 'lively';

/** 動きの強さの名前。 */
export const MEDIA_ENERGIES: Record<MediaEnergy, string> = { calm: '落ち着き', normal: 'ふつう', lively: 'にぎやか' };

/** 拍のある曲（第64.9節）。 */
export type MediaBeat = 'upbeat' | 'light' | 'power' | 'mellow';

/** 拍のある曲の名前と、1 分の拍の数。 */
export const MEDIA_BEATS: Record<MediaBeat, { label: string; bpm: number }> = {
  upbeat: { label: '元気', bpm: 128 }, light: { label: '軽やか', bpm: 112 }, power: { label: '力強い', bpm: 100 }, mellow: { label: 'しっとり', bpm: 80 },
};

/** 場面の切り替え方。 */
export type MediaTransition = 'bands' | 'circle' | 'push' | 'cross';

/** 場面の切り替え方の名前。 */
export const MEDIA_TRANSITIONS: Record<MediaTransition, string> = { bands: '帯', circle: '丸', push: '押し出し', cross: '重ねる' };

/** 動画の台本。 */
export interface MediaScript {
  seconds: MediaSeconds;
  energy: MediaEnergy;
  /** 曲。`null` なら曲を付けない */
  beat: MediaBeat | null;
  /** 読み上げの声（コラムのナレーションと同じ ID）。`null` なら読み上げない */
  voice: string | null;
  /** 会社の曲の ID。あれば `beat` の曲の代わりに流す（拍には合わせない） */
  track: string | null;
  /** 使う切り替え（2 種類まで。交互に使う） */
  transitions: MediaTransition[];
  scenes: MediaScene[];
}

/** 画面からの台本の直し。書かなかったものは、いまのまま。 */
export interface MediaScriptPatch extends Partial<Pick<MediaScript, 'seconds' | 'energy' | 'beat' | 'voice' | 'track'>> {
  /** 残す場面を、並べる順に。`from` はいまの場面の番号。書かなかった場面は消える */
  scenes?: ({ from: number } & Partial<Pick<MediaScene, 'head' | 'lines' | 'sub' | 'number' | 'unit' | 'narration'>>)[];
}

/** 台本の決まり。 */
export const MEDIA_SCRIPT_LIMITS = {
  headMax: 40, lineMax: 40, linesMax: 6, subMax: 60, unitMax: 8, narrationMax: 200, deliveryMax: 120, pictureMax: 300, accentsMax: 2,
  /** 言われなければ、立体にするのは 3 場面まで */
  solidDefault: 3,
  /** 立体にできる字数（1 行 8 字ほど、2 行まで） */
  solidChars: 16,
  /** 1 秒に読める字数（場面の字を、これより早く消さない） */
  charsPerSecond: 5,
} as const;

/** 動画を作っている段。 */
export type MediaVideoState = 'waiting' | 'making' | 'ready' | 'failed';

/** 動画の版の中身。 */
export interface MediaVideo {
  state: MediaVideoState;
  /** 進み具合（0〜1） */
  progress: number;
  /** 作れなかった理由 */
  error: string | null;
  script: MediaScript;
  /** 場面の始まりと長さ（秒）。できるまでは空。長さに入りきらず外した場面は、できたときに台本からも外す */
  starts: number[];
  durations: number[];
  /** 立体の文字を、作る人のパソコンで描いた本格版か */
  polished: boolean;
  /** できあがったら送るサイネージの画面（頼まれたときだけ） */
  sendTo: string[];
}

/** 本格版を描くのに要るもの（1 つの場面）。 */
export interface MediaSolidScene {
  /** 台本の何番目の場面か */
  index: number;
  spec: SolidSpec;
  finish: MediaSolidFinish;
  /** 描くコマの数（場面の切り替えで重なるぶんを含む） */
  frames: number;
  /** 地の真ん中とまわり・字・強める字・札の色 */
  colors: { glow: string; bg: string; ink: string; strong: string; mark: string };
}

/** 本格版を描くのに要るもの。向きごとに 1 つ。 */
export interface MediaSolidWork {
  side: MediaSide;
  width: number;
  height: number;
  fps: number;
  scenes: MediaSolidScene[];
  /** 字の幅と輪郭（大きさを 1 とし、字の真ん中が原点） */
  glyphs: Record<string, { w: number; outline: [number, number][][] }>;
}

/** 1 秒のコマの数。 */
export const MEDIA_FPS = 30;

/** 場面の切り替えの長さ（秒）。 */
export const MEDIA_TRANSITION_SECONDS = 0.42;
