import type { AgentToolApprovalPolicy } from '@shuddhalekhan/shared/mcp';

/**
 * Computer Use: the agent operates desktop apps through their accessibility trees, via a
 * cua-driver binary that main installs on request. Desktop-only; iOS has no sidecar.
 * The model sees these tools as `native-computer__<name>`; policies use the existing
 * Ask each time / Always allow / Disabled values, keyed by the bare tool name.
 */
export const COMPUTER_USE_SOURCE_ID = 'native-computer';

export type ComputerUseToolGroup = 'observe' | 'act' | 'apps' | 'clipboard';

/** The reviewed subset of the cua-driver MCP catalog the model may call. Order is display order. */
export const COMPUTER_USE_TOOLS = [
  { name: 'desktop_list_apps', group: 'observe', label: 'List running apps', defaultPolicy: 'alwaysAsk' },
  { name: 'desktop_list_windows', group: 'observe', label: 'List windows', defaultPolicy: 'alwaysAsk' },
  { name: 'desktop_snapshot', group: 'observe', label: 'Read a window', defaultPolicy: 'alwaysAsk' },
  { name: 'desktop_click', group: 'act', label: 'Click', defaultPolicy: 'alwaysAsk' },
  { name: 'desktop_right_click', group: 'act', label: 'Open context menu', defaultPolicy: 'alwaysAsk' },
  { name: 'desktop_set_value', group: 'act', label: 'Set a field', defaultPolicy: 'alwaysAsk' },
  { name: 'desktop_type', group: 'act', label: 'Type text', defaultPolicy: 'alwaysAsk' },
  { name: 'desktop_scroll', group: 'act', label: 'Scroll', defaultPolicy: 'alwaysAsk' },
  { name: 'desktop_launch', group: 'apps', label: 'Run a program by name', defaultPolicy: 'alwaysAsk' },
  { name: 'desktop_clipboard_get', group: 'clipboard', label: 'Read the clipboard', defaultPolicy: 'disabled' },
  { name: 'desktop_clipboard_set', group: 'clipboard', label: 'Write the clipboard', defaultPolicy: 'disabled' },
] as const satisfies ReadonlyArray<{ name: string; group: ComputerUseToolGroup; label: string; defaultPolicy: AgentToolApprovalPolicy }>;

export type ComputerUseToolName = typeof COMPUTER_USE_TOOLS[number]['name'];

export const cuaTools = {
  desktop_list_apps: 'list_apps',
  desktop_list_windows: 'list_windows',
  desktop_snapshot: 'get_window_state',
  desktop_click: 'click',
  desktop_right_click: 'right_click',
  desktop_set_value: 'set_value',
  desktop_type: 'type_text',
  desktop_scroll: 'scroll',
  desktop_launch: 'launch_app',
  desktop_clipboard_get: 'clipboard_read',
  desktop_clipboard_set: 'clipboard_write',
} as const satisfies Record<ComputerUseToolName, string>;

/** Persisted under `agent.computerUse`. Off for every existing profile. */
export interface ComputerUseConfig {
  enabled: boolean;
  /** Missing for existing installs; false resumes setup, true suppresses the automatic tour. */
  tourCompleted?: boolean;
  /** Keyed by bare tool name; a missing entry means the tool's `defaultPolicy`. */
  toolPolicies: Partial<Record<ComputerUseToolName, AgentToolApprovalPolicy>>;
}

export const DEFAULT_COMPUTER_USE_CONFIG: ComputerUseConfig = { enabled: false, toolPolicies: {} };

export function computerUseToolPolicy(config: ComputerUseConfig | undefined, name: ComputerUseToolName): AgentToolApprovalPolicy {
  return config?.toolPolicies[name] ?? COMPUTER_USE_TOOLS.find(tool => tool.name === name)!.defaultPolicy;
}

/** A managed helper binary's install state, owned by main. Whether the agent may use it is the feature's `enabled`. */
export type HelperStatus =
  | { state: 'unsupported'; reason: string }
  | { state: 'absent' }
  | { state: 'installing'; version?: string; receivedBytes: number; totalBytes: number }
  | { state: 'installed'; version?: string; updateError?: string }
  | { state: 'failed'; reason: string };

export type ComputerUseStatus = HelperStatus;
