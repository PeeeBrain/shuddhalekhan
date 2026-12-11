import { createElement, type ComponentType } from 'react';
import { BookOpen, Bot, Brain, FileText, Globe, History, House, Info, Keyboard, MousePointerClick, Plug, Puzzle, ScrollText } from 'lucide-react';
import { ComputerUseSettings } from './ComputerUseSettings';
import { BrowserUseSettings } from './BrowserUseSettings';
import { HomeSettings } from './HomeSettings';
import { TranscriptionSettings } from './TranscriptionSettings';
import { ShortcutsSettings } from './ShortcutsSettings';
import { AgentSettings } from './AgentSettings';
import { McpSettings } from './McpSettings';
import { SkillsSettings } from './SkillsSettings';
import { PluginsSettings } from './PluginsSettings';
import { MemorySettings } from './MemorySettings';
import { AuditHistorySettings } from './AuditHistorySettings';
import { DictationHistorySettings } from './DictationHistorySettings';
import { AboutSettings } from './AboutSettings';
import type { SettingsSectionProps } from './settings-section-props';

export interface SettingsPageProps extends SettingsSectionProps {
  onOpenRun: (id: string) => void;
  initialRunId: string | null;
}

function McpPage(props: SettingsPageProps) {
  return createElement(McpSettings, {
    servers: props.config.agent.mcpServers,
    statuses: props.mcpStatuses,
    agentEnabled: props.config.agent.enabled,
    saveError: props.persistence.fieldErrors['mcp-servers'],
    onChange: (mcpServers) => { void props.persistence.commit('agent', { ...props.config.agent, mcpServers }, 'mcp-servers'); },
    onTest: props.settingsIpc.testMcpServer,
  });
}

/**
 * Every settings page. Pages with a `parent` are reached from that page rather than the sidebar,
 * which highlights the parent while they show. `navLabel` overrides `label` in the sidebar only.
 */
export const SETTINGS_NAV_SECTIONS = [
  { id: 'home', label: 'Home', icon: House, component: HomeSettings },
  { id: 'transcription', label: 'Transcription', icon: FileText, component: TranscriptionSettings },
  { id: 'shortcuts', label: 'Shortcuts & Mic', icon: Keyboard, component: ShortcutsSettings },
  { id: 'agent', label: 'Agent', icon: Bot, component: AgentSettings },
  { id: 'mcp', label: 'MCP Servers', icon: Plug, component: McpPage, parent: 'agent' },
  { id: 'computer-use', label: 'Computer Use', icon: MousePointerClick, component: ComputerUseSettings, parent: 'agent' },
  { id: 'browser-use', label: 'Browser Use', icon: Globe, component: BrowserUseSettings, parent: 'agent' },
  { id: 'plugins', label: 'Plugins', icon: Puzzle, component: PluginsSettings, parent: 'agent' },
  { id: 'skills', label: 'Skills', icon: BookOpen, component: SkillsSettings, parent: 'agent' },
  { id: 'memory', label: 'Memory', icon: Brain, component: MemorySettings, parent: 'agent' },
  { id: 'dictation-history', label: 'Dictation History', navLabel: 'History', icon: ScrollText, component: DictationHistorySettings },
  { id: 'history', label: 'Agent History', icon: History, component: AuditHistorySettings, parent: 'dictation-history' },
  { id: 'about', label: 'About', icon: Info, component: AboutSettings },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  navLabel?: string;
  icon: typeof House;
  component: ComponentType<SettingsPageProps>;
  parent?: string;
}>;

export type SettingsNavSection = typeof SETTINGS_NAV_SECTIONS[number];
export type SettingsSectionId = SettingsNavSection['id'];

export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = 'home';

/** The sidebar entries, in order. */
export const SIDEBAR_SECTIONS = SETTINGS_NAV_SECTIONS.filter((section) => !('parent' in section));

/** The sidebar entry that stays highlighted while `id` shows. */
export function sidebarSectionFor(id: SettingsSectionId): SettingsSectionId {
  const section = SETTINGS_NAV_SECTIONS.find((candidate) => candidate.id === id);
  return section && 'parent' in section ? section.parent : id;
}

/** Command palette entries: settings sections and agent runs. */
export type PaletteItem =
  | { kind: 'section'; id: SettingsSectionId; label: string }
  | { kind: 'run'; id: string; label: string; meta: string };

/** Sections first, then agent runs; every word in the query must appear. */
export function matchPaletteItems(items: PaletteItem[], query: string): PaletteItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    const text = `${item.label} ${item.kind === 'run' ? item.meta : ''}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
