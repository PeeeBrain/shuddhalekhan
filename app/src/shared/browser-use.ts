import type { AgentToolApprovalPolicy } from '@shuddhalekhan/shared/mcp';

/**
 * Browser use: the agent drives its own Chrome (separate profile, headless during a run) through a pinned
 * agent-browser binary. Desktop-only; iOS has no sidecar. The model sees these tools as `native-browser__<name>`.
 * Exploratory: no Settings UI yet; the bench and `agent.browserUse` in the config turn it on.
 */
export const BROWSER_USE_SOURCE_ID = 'native-browser';
export const BROWSER_USE_VERSION = '0.45.0';

/**
 * How the model sees a page. `text`, the default: an accessibility snapshot only. `hybrid`: an annotated screenshot
 * whose numbered labels map to refs, acted on by ref. Text matched or beat hybrid on cu-bench's web suite (10 tasks x 3:
 * 23/30 against 21/30, at about two thirds of the tokens per pass); hybrid missed content behind "load more" and collapsed
 * replies. Each run offers one of the two, so the bench compares them cleanly.
 */
export type BrowserObservation = 'hybrid' | 'text';

/** The reviewed subset of agent-browser's catalog. Reads run without asking; anything that changes a page asks. */
export const BROWSER_USE_TOOLS = [
  { name: 'browser_screenshot', label: 'Look at the page', defaultPolicy: 'alwaysAllow', observation: 'hybrid' },
  { name: 'browser_snapshot', label: 'Read the page', defaultPolicy: 'alwaysAllow', observation: 'text' },
  { name: 'browser_get_text', label: 'Read text', defaultPolicy: 'alwaysAllow' },
  { name: 'browser_tab_list', label: 'List tabs', defaultPolicy: 'alwaysAllow' },
  { name: 'browser_wait_for_text', label: 'Wait for text', defaultPolicy: 'alwaysAllow' },
  // Runs in the page, so it can change it like any action: asks by default. Lets the model filter a long page down to what it needs.
  { name: 'browser_eval', label: 'Run a script on the page', defaultPolicy: 'alwaysAsk' },
  { name: 'browser_open', label: 'Open a web address', defaultPolicy: 'alwaysAsk' },
  { name: 'browser_click', label: 'Click', defaultPolicy: 'alwaysAsk' },
  { name: 'browser_fill', label: 'Fill a field', defaultPolicy: 'alwaysAsk' },
  { name: 'browser_select', label: 'Choose an option', defaultPolicy: 'alwaysAsk' },
  { name: 'browser_press', label: 'Press a key', defaultPolicy: 'alwaysAsk' },
  { name: 'browser_scroll', label: 'Scroll', defaultPolicy: 'alwaysAsk' },
  { name: 'browser_back', label: 'Go back', defaultPolicy: 'alwaysAsk' },
  { name: 'browser_tab_new', label: 'Open a new tab', defaultPolicy: 'alwaysAsk' },
  { name: 'browser_tab_switch', label: 'Switch tabs', defaultPolicy: 'alwaysAsk' },
] as const satisfies ReadonlyArray<{ name: string; label: string; defaultPolicy: AgentToolApprovalPolicy; observation?: BrowserObservation }>;

export type BrowserUseToolName = typeof BROWSER_USE_TOOLS[number]['name'];

/** Persisted under `agent.browserUse`. Off for every existing profile. */
export interface BrowserUseConfig {
  enabled: boolean;
  observation?: BrowserObservation;
  /** Keyed by bare tool name; a missing entry means the tool's `defaultPolicy`. */
  toolPolicies: Partial<Record<BrowserUseToolName, AgentToolApprovalPolicy>>;
}

export function browserUseToolPolicy(config: BrowserUseConfig | undefined, name: BrowserUseToolName): AgentToolApprovalPolicy {
  return config?.toolPolicies[name] ?? BROWSER_USE_TOOLS.find(tool => tool.name === name)!.defaultPolicy;
}
