/**
 * @file 会社の決まりづくり（仕様書 第63章、ADR-0196）の入口。
 */

export { RULE_QUESTION_MAX, answerText as ruleAnswerText, cleanRuleAnswer, nextQuestion as nextRuleQuestion, questionsFor as ruleQuestions, type RuleAnswers, type RuleFacts } from './questions.js';
export * from './parts.js';
export { applyTerms, bannedReason, cautionOf, composeRule, ruleEffects, yenIn, type ComposeInput, type Composed } from './compose.js';
export * from './read.js';
export * from './recommend.js';
export * from './store.js';
export * from './service.js';
export * from './files.js';
export * from './tools.js';
export * from './agents.js';
