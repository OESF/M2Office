/**
 * @file Web のコラム（内蔵の拡張）の入口。置き場・書く・校正・WordPress・操作・ツール・付属の業務をまとめて出す。
 *
 * @see 仕様書 第32章 Web のコラム
 */

export { PostgresColumnStore, MemoryColumnStore, type ColumnStore, type NewColumnVersion } from './store.js';
export { ruleReview, aiReview, mergeReview } from './review.js';
export { resolveCitations, withoutQuotes, CITE_MARK } from './citation.js';
export { inferRuleSets, guessRuleSets, type RuleClues } from './rules.js';
export { writeColumn, rewriteColumn, parseDraft, selfReferenceRule, ColumnWriteError, type ColumnBrief, type ColumnDraft } from './writer.js';
export { checkWordPress, createWordPressDraft, createWordPressPost, uploadWordPressMedia, columnHtml, normalizeSiteUrl, setWordPressStatus, getWordPressPost, listPostTypes, listTaxonomies, pickNewsTypes, pickColumnTypes, categoryFieldOf, ensureWordPressTerm, wpRef, parseWpRef, type WordPressAuth, type WordPressPostType, type WordPressTaxonomy } from './wordpress.js';
export {
  renderCover, coverSvg, wrapTitle, pickPattern, fallbackColor, readableColor, tint, brightness, wantsDark, imageWish, brandColor, illustrationPrompt, checkIllustration, checkBeforeAfter, STYLE_PROMPTS, describePhoto, choosePhoto,
  COVER_WIDTH, COVER_HEIGHT, COVER_AI_TRIES, COVER_AI_MONTHLY_LIMIT, COVER_MIN_BRIGHTNESS, COVER_MIN_PHOTO_BRIGHTNESS, COVER_PATTERNS, type CoverInput, type CoverPattern,
} from './cover.js';
export { ColumnService, webColumnsAccess, finalMarkdown, COLUMN_PHOTO_MAX_BYTES, type CoverRequest, type ColumnServiceDeps, type ColumnViewer, type ColumnDetail, type ColumnPreview, type ColumnWorkStatus } from './service.js';
export { COLUMN_TOOLS, type ColumnToolContext } from './tools.js';
export { monthSlots, slotTime, plainThemes, writeThemes, normalizeTheme, overlapRatio, similarityReview, type ThemeMaterials } from './plan.js';
export { ColumnPlanner, columnPublicUrl, type ColumnPlannerDeps, type ColumnThemeMaterials, type PastePageColumn, type PublishedColumn } from './planner.js';
export { WEB_COLUMN_AGENTS, WEB_COLUMN_DRAFT, WEB_COLUMN_PLACE, WEB_COLUMN_COVER, WEB_COLUMN_RULES, WEB_COLUMN_SIGNAGE, WEB_COLUMNS_PACKAGE, WEB_COLUMNS_EXTENSION_VERSION } from './agents.js';
export { columnMaterialsFrom } from './materials.js';
export { PostgresColumnSignageStore, MemoryColumnSignageStore, type ColumnSignageStore, type StoredColumnSignage, type ColumnSignagePatch } from './signage-store.js';
export {
  ColumnSignageService, signageForColumns, planScenes, narrationScript, scenePrompt, slideSvg, signageDigest, cleanCaption, videoPrompts, videoCaption, SIGNAGE_SIZE,
  type ColumnSignageDeps, type ColumnSignageOutlet, type ColumnSignageViewer, type ColumnSignageWorkStatus, type SlideInput, type SignageSide,
} from './signage.js';
