import type { HelperStatus } from './computer-use';

/**
 * Browser Use: the agent drives its own Chrome (a profile it owns, headless during a run) through a pinned agent-browser
 * binary that main installs on request. Desktop-only; iOS has no sidecar. The model sees these tools as
 * `native-browser__<name>` and reads pages as text only: no screenshot reaches it.
 *
 * Approval is per site, not per tool: the first call that would read or act on a site asks, and approving lets the
 * agent use that site (and its subdomains) for the rest of the browser session, replies included.
 */
export const BROWSER_USE_SOURCE_ID = 'native-browser';
export const BROWSER_USE_VERSION = '0.45.0';
/** What the card answers when the user takes over the agent browser; they can reply to continue. */
export const TAKE_OVER_ANSWER = 'You took over the agent browser, so I stopped here. Reply when you want me to continue.';

/** The reviewed subset of agent-browser's catalog. No upload, download, cookie, clipboard or screenshot tools. */
export const BROWSER_USE_TOOLS = [
  { name: 'browser_read_page', label: 'Read the page' },
  { name: 'browser_wait_for_text', label: 'Wait for text' },
  { name: 'browser_tab_list', label: 'List tabs' },
  { name: 'browser_eval', label: 'Run a script on the page' },
  { name: 'browser_open', label: 'Open a web address' },
  { name: 'browser_back', label: 'Go back' },
  { name: 'browser_click', label: 'Click' },
  { name: 'browser_fill', label: 'Fill a field' },
  { name: 'browser_select', label: 'Choose an option' },
  { name: 'browser_press', label: 'Press a key' },
  { name: 'browser_scroll', label: 'Scroll' },
  { name: 'browser_tab_new', label: 'Open a new tab' },
  { name: 'browser_tab_switch', label: 'Switch tabs' },
] as const satisfies ReadonlyArray<{ name: string; label: string }>;

export type BrowserUseToolName = typeof BROWSER_USE_TOOLS[number]['name'];

/** Persisted under `agent.browserUse`. Off for every existing profile. */
export interface BrowserUseConfig {
  enabled: boolean;
}

export const DEFAULT_BROWSER_USE_CONFIG: BrowserUseConfig = { enabled: false };

/** The helper's install state plus whether Google Chrome, which Browser Use drives, is installed. Owned by main. */
export type BrowserUseStatus = HelperStatus & { chrome: boolean };
