/**
 * @file AI が動かす Google の読み書き（MCP）の入口（仕様書 第14.3.6節、ADR-0199）。
 */

export {
  GOOGLE_AGENT_SCOPES, GOOGLE_MCP_COMPLETE, GOOGLE_MCP_DAILY_LIMIT, GOOGLE_MCP_PRODUCTS, GOOGLE_MCP_PRODUCT_LIST, googleMcpUrl, pacificDayOf,
  type GoogleMcpProduct,
} from './products.js';
export { GoogleMcpClient, parseRpc, GoogleMcpToolError, type GoogleAgentTokens, type GoogleMcpMeter } from './client.js';
export { GoogleQuestionError, unlessAsked, type GoogleQuestion, type GoogleQuestionChoice } from './errors.js';
export { GoogleMcpUsageMeter, GOOGLE_MCP_NOTICE_UNITS, GOOGLE_MCP_PATROL_STOP_UNITS } from './meter.js';
export { GoogleQuestions, GOOGLE_QUESTION_TTL_MS } from './questions.js';
export { GoogleAgentRoutes, GoogleAgentRoutingConnector, GOOGLE_AGENT_NOT_READY } from './routing.js';
export { withGoogleInvocation, withGoogleRoute, withGoogleGaps, withoutGoogleQuestions, rememberForResume, type DoneGoogleCall, type GoogleAgentRoute, type GoogleInvocation } from './scope.js';
export {
  InMemoryGoogleAgentStore, PostgresGoogleAgentStore,
  type GoogleAgentChecks, type GoogleAgentGrant, type GoogleAgentLink, type GoogleAgentState, type GoogleAgentStore, type GoogleMcpUsageRow, type StoredGoogleQuestion,
} from './store.js';
export { GoogleAgentService, GoogleAgentSwitchError, buildGoogleAgent, googleAgentGrants, googleAgentPreview, type GoogleAgent, type GoogleAgentStatus } from './service.js';
