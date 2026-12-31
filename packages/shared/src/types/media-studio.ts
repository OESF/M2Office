/**
 * @file 画像と動画の作成（内蔵の拡張。仕様書 第64章）の型と決まり。
 *
 * サイネージなどの画面に映す画像を、一言の頼みから作る。字は M2Office が組み、生成 AI には字の無い絵だけを描かせる（第64.3節）。
 * 動画の台本と作っている段の型は `media-video.ts` にある。
 */

import type { MediaVideo } from './media-video.js';
import type { ColumnImageStyle } from './web-columns.js';

/** 画像と動画の作成の拡張機能の ID。 */
export const MEDIA_STUDIO_EXTENSION_ID = 'media-studio';

/** 画面の向き。 */
export type MediaSide = 'landscape' | 'portrait';

/** 向きの名前と、できあがりの大きさ（画素。第64.5節）。 */
export const MEDIA_SIDES: Record<MediaSide, { label: string; w: number; h: number }> = {
  landscape: { label: '横', w: 1920, h: 1080 },
  portrait: { label: '縦', w: 1080, h: 1920 },
};

/** 絵の上に組む字（第64.5節）。使わない欄は空。 */
export interface MediaText {
  /** 見出し */
  headline: string;
  /** ひとこと */
  sub: string;
  /** 値段・割引 */
  price: string;
  /** 期間・日時 */
  period: string;
}

/** 字の欄の名前（画面と、道具の返すもので同じ言葉を使う）。 */
export const MEDIA_TEXT_LABELS: Record<keyof MediaText, string> = { headline: '見出し', sub: 'ひとこと', price: '値段', period: '期間' };

/** 字の無い絵。 */
export const EMPTY_MEDIA_TEXT: MediaText = { headline: '', sub: '', price: '', period: '' };

/** 字を置く所。`left` は横長だけ（縦長では下に置く）。 */
export type MediaTextPlace = 'bottom' | 'top' | 'left' | 'center';

/** 字を置く所の名前。 */
export const MEDIA_TEXT_PLACES: Record<MediaTextPlace, string> = { bottom: '下', top: '上', left: '左', center: '中央' };

/** 絵の出どころ。`none` は会社の色の地に字だけ。 */
export type MediaArt = 'ai' | 'photo' | 'none';

/** 組み方（絵を描き直さずに変えられるもの）。 */
export interface MediaLook {
  place: MediaTextPlace;
  /** 字の大きさの倍率（{@link MEDIA_LIMITS} の `scaleMin`〜`scaleMax`） */
  scale: number;
  /** 絵の明るさの倍率（1 はそのまま） */
  bright: number;
  /** 切り抜くときに残す所（絵の左上を 0、右下を 1 とした位置） */
  focus: { x: number; y: number };
}

/** はじめの組み方。 */
export const DEFAULT_MEDIA_LOOK: MediaLook = { place: 'bottom', scale: 1, bright: 1, focus: { x: 0.5, y: 0.5 } };

/** 1 つの版（直すたびに足す。第64.12節）。 */
export interface MediaVersion {
  id: string;
  workId: string;
  /** 版の番号（1 から） */
  no: number;
  text: MediaText;
  look: MediaLook;
  /** 主の色（`#rrggbb`） */
  color: string;
  art: MediaArt;
  /** 作風（絵を生成 AI が描いたときだけ） */
  style: ColumnImageStyle | null;
  /** できている向き */
  sides: MediaSide[];
  /** 伝えること（「期間は入れていません」など） */
  notes: string[];
  /** 動画の中身（画像なら `null`） */
  video: MediaVideo | null;
  /** この版を作った頼み（最初の版は空） */
  instruction: string;
  /** かかった AI の費用（円。絵の分） */
  costJpy: number;
  createdBy: string;
  createdAt: string;
}

/** サイネージに送った記録（画面ごとに、いま流している素材）。 */
export interface MediaSent {
  screenId: string;
  screenName: string;
  assetId: string;
  versionId: string;
  at: string;
}

/** 作るものの種類。 */
export type MediaKind = 'image' | 'video';

/** 作ったもの 1 つ。 */
export interface MediaWork {
  id: string;
  kind: MediaKind;
  title: string;
  /** 作った頼み */
  request: string;
  currentVersionId: string;
  sent: MediaSent[];
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

/** 会社の設定。 */
export interface MediaStudioSettings {
  enabled: boolean;
  /** 生成 AI が描く絵の、会社の月の上限（枚。コラムの絵とは別に数える。第64.10節） */
  monthlyImages: number;
  /** 生成 AI の動画の、会社の月の上限（秒。コラムのサイネージ用の動画と合わせて数える。第64.10節） */
  monthlyVideoSeconds: number;
}

/** 決まり。 */
export const MEDIA_LIMITS = {
  requestMax: 1000,
  titleMax: 40,
  headlineMax: 40,
  subMax: 60,
  priceMax: 30,
  periodMax: 40,
  /** 1 つのものの版の上限（古いものから消す） */
  versionsMax: 30,
  /** 動画の版の上限（1 本が大きいため、画像より少なくする） */
  videoVersionsMax: 10,
  /** 動画に渡せる写真の数 */
  photosMax: 6,
  scaleMin: 0.7,
  scaleMax: 1.5,
  brightMin: 0.7,
  brightMax: 1.5,
  /** 月の上限として入れられる値 */
  monthlyImagesMax: 3000,
  monthlyVideoSecondsMax: 6000,
  /** コラムやお知らせから渡す材料の長さ */
  materialMax: 6000,
  /** 部品を、最後に使ってから消すまでの日数（第64.16節） */
  partDays: 90,
} as const;

/** 画像と動画の作成は既定で切り（第64.4節）。 */
export const DEFAULT_MEDIA_STUDIO_SETTINGS: MediaStudioSettings = { enabled: false, monthlyImages: 300, monthlyVideoSeconds: 300 };

/** API が返す 1 つのもの（版は新しい順）。 */
export interface MediaWorkDetail {
  work: MediaWork;
  versions: MediaVersion[];
}

/** サイネージの画面（送り先を選ぶため）。 */
export interface MediaScreen {
  id: string;
  name: string;
  orientation: MediaSide;
}

/** 画面の道。ID が無ければ一覧。 */
export const mediaWorkPath = (id?: string) => (id ? `/media/${encodeURIComponent(id)}` : '/media');
