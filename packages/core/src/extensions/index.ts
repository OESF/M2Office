/**
 * @file 拡張機能の部品の公開窓口。
 *
 * @see 仕様書 第12.9節 拡張機能の読み込みと導入
 * @see 仕様書 第12.10節 持ち運べる拡張機能
 * @see 仕様書 第12.11節 コネクタ（L2）の実装
 * @see 仕様書 第54.4.6節 要るものの業務と接続
 */

export {
  loadExtensions, loadExtension, loadExtensionFiles, loadCompiledExtension, readExtensionDir, isAllowedExtensionFile, JSON_FORMAT_RETIRED,
  loadTemplates, TEMPLATES_DIR, TEMPLATE_ID_PREFIX,
  type ExtensionManifest, type ExtensionPackage, type ExtensionFiles, type LoadResult, type LoadOptions,
} from './loader.js';
export {
  checkConnector, connectorTools, connectorToolName, connectionPlaceholder, isConnectionToolName, CONNECTOR_AUTH_TYPES,
  type ConnectorDeclaration, type ConnectorToolDeclaration, type ConnectorAuthType, type ConnectorAuth, type ConnectionAuthProvider,
} from './connectors.js';
export { packExtension, unpackExtension, EXTENSION_FILE_MAX_BYTES } from './package-file.js';
export { parseGithubFolderUrl, fetchGithubFolder, type GithubFolder } from './github.js';
export {
  buildSkillPackage, compileSkill, parseInputs, parseSkill, substituteArguments,
  ROLE_FILE, SKILL_FILE, toRoleFiles, SKILL_DEFAULT_TOOLS, SKILL_FILES_MAX_CHARS, SKILL_FOLDER_ENTRY, SKILL_READ_TOOL,
  type Frontmatter, type SkillPackage,
} from './skill.js';
export {
  ExtensionHub, bundledConnection, connectionOriginText, withListedArgs, withOriginalName, crewLabel, consentSnapshot, consentCovers, decodeFiles, encodeFiles, blockedByDisabledTool, BUILTIN_EXTENSIONS, builtinSection, builtinOn, unmetRequirements,
  type TenantExtensions, type ExtensionEntry, type ConsentSnapshot, type ExtensionHubDeps, type BuiltinSection, isFreshGuide,
} from './hub.js';
export {
  inferRequires, parseRequires, hasConnection, BUILTIN_BUSINESS_IDS, REQUIRABLE_CONNECTIONS, REQUIRED_CONNECTION_LABELS,
  type ExtensionRequires, type RequiredConnection,
} from './requires.js';
export * from './triggers.js';
export * from './trigger-sync.js';
export * from './mail-entrance.js';
export * from './chat-entrance.js';
export * from './form-entrance.js';
export * from './form-page.js';
export * from './call-entrance.js';
export * from './settings.js';
export * from './community.js';
export * from './devkit.js';
export * from './crew-flags.js';
