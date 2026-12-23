/**
 * @file 会社の決まりづくり（仕様書 第63章、ADR-0196）の入口。
 */

export { addMinutes, cleanTime, isSettled, minutesText, parseShifts, picked as rulePicked, shiftLines, timeText, workMinutes, type RuleAnswers, type RuleFacts, type RuleHrFacts, type WorkSpan } from './answers.js';
export * from './worsened.js';
export * from './work-rules/legal.js';
export { WORK_RULES_PARTS, WORK_RULES_LEFT_OUT } from './work-rules/parts.js';
export { CHILDCARE_PARTS } from './work-rules/childcare.js';
export { WORK_RULES_DEFS } from './work-rules/questions.js';
export { hrPresets, hrProposalRaw } from './work-rules/hr.js';
export { FORM_LINKS, needsFiling, workRulesNotes } from './work-rules/papers.js';
export { ruleQuestionMax, answerText as ruleAnswerText, cleanRuleAnswer, nextQuestion as nextRuleQuestion, questionsFor as ruleQuestions } from './questions.js';
export * from './parts.js';
export * from './changes.js';
export * from './extension.js';
export * from './work-rules/terms.js';
export * from './citing.js';
export { changedSince, findReviews, reviewsToTell, REVIEW_MAX, REVIEW_REMIND_DAYS, type FoundReview, type ReviewInput as RuleReviewInput, type ReviewRule, type RuleHrDiff } from './reviews.js';
export { INFORMATION_PARTS } from './information/parts.js';
export { INFORMATION_DEFS } from './information/questions.js';
export { informationNotes } from './information/notes.js';
export { applyTerms, bannedReason, cautionOf, composeRule, ruleEffects, yenIn, type ComposeInput, type Composed } from './compose.js';
export * from './read.js';
export * from './recommend.js';
export * from './store.js';
export * from './service.js';
export * from './files.js';
export * from './tools.js';
export * from './agents.js';
