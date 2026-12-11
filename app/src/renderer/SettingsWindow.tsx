import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type {
  AppConfig,
  AppInfo,
  McpServerRuntimeStatus,
  McpStatusSnapshot,
  UpdateStatus,
  VersionReleaseNotes,
} from '../types/ipc';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Kbd, KbdGroup } from '@/components/ui/kbd';
import { ArrowLeft, ChevronLeft, Search } from 'lucide-react';
import { createSettingsIpc } from './settings/settings-ipc';
import {
  DEFAULT_SETTINGS_SECTION,
  SETTINGS_NAV_SECTIONS,
  SIDEBAR_SECTIONS,
  sidebarSectionFor,
  type SettingsSectionId,
} from './settings/settings-nav';
import { isListboxNavKey, getNextListboxIndex } from './settings/audit-history-nav';
import { useSettingsPersistence } from './settings/use-settings-persistence';
import { SaveToast } from './settings/SaveToast';
import { CommandPalette } from './settings/CommandPalette';
import type { SettingsIpc } from './settings/settings-ipc';
import { Onboarding } from './settings/Onboarding';

interface SettingsWindowProps {
  settingsIpc?: SettingsIpc;
}

export function SettingsWindow({ settingsIpc: provided }: SettingsWindowProps = {}) {
  const settingsIpc = useMemo(
    () => provided ?? createSettingsIpc(window.electronAPI),
    [provided],
  );
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(
    DEFAULT_SETTINGS_SECTION,
  );
  const [config, setConfigState] = useState<AppConfig | null>(null);
  const [showAdvancedDuringOnboarding, setShowAdvancedDuringOnboarding] = useState(false);
  /** Main confirmed the first inserted Dictation; onboarding stays up to show it until the user continues. */
  const [onboardingJustCompleted, setOnboardingJustCompleted] = useState(false);
  const [onboardingMicVerified, setOnboardingMicVerified] = useState(false);
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [bundledReleaseNotes, setBundledReleaseNotes] =
    useState<VersionReleaseNotes | null>(null);
  const [mcpStatuses, setMcpStatuses] = useState<
    Record<string, McpServerRuntimeStatus>
  >({});
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** Run History opens on; null shows the newest. */
  const [historyRunId, setHistoryRunId] = useState<string | null>(null);
  const latestMcpStatusRevision = useRef(-1);

  const applyConfig = useCallback((patch: Partial<AppConfig>) => {
    setConfigState((current) => (current ? { ...current, ...patch } : current));
  }, []);

  const persistence = useSettingsPersistence(settingsIpc, applyConfig);
  const { onAgentConfigChanged } = persistence;

  useEffect(() => {
    const applyMcpStatusSnapshot = (snapshot: McpStatusSnapshot) => {
      if (snapshot.revision < latestMcpStatusRevision.current) return;
      latestMcpStatusRevision.current = snapshot.revision;
      setMcpStatuses(Object.fromEntries(
        snapshot.servers.map((status) => [status.serverId, status]),
      ));
    };

    // Main changes agent config on its own (discovered tools, imported skills).
    // Subscribe before the initial read: a push that lands first is newer than it.
    let pushedAgent: AppConfig['agent'] | null = null;
    const offAgentConfig = settingsIpc.onAgentConfigChanged((agent) => {
      pushedAgent = agent;
      onAgentConfigChanged(agent);
    });
    settingsIpc.getConfig().then((loaded) => {
      setConfigState((current) => current
        ?? (pushedAgent ? { ...loaded, agent: pushedAgent } : loaded));
    }).catch((err) => {
      console.error('Failed to load settings config:', err);
    });
    settingsIpc.getAppInfo().then(setAppInfo).catch((err) => {
      console.error('Failed to load app info:', err);
    });
    settingsIpc.getUpdateStatus().then(setUpdateStatus).catch((err) => {
      console.error('Failed to load update status:', err);
    });
    settingsIpc.getReleaseNotes().then(setBundledReleaseNotes).catch((err) => {
      console.error('Failed to load release notes:', err);
    });
    const offMcpSnapshot = settingsIpc.onMcpStatusSnapshot(applyMcpStatusSnapshot);
    settingsIpc.getMcpStatusSnapshot().then(applyMcpStatusSnapshot).catch((err) => {
      console.error('Failed to load MCP status:', err);
    });

    const offUpdater = settingsIpc.onUpdateStatusChanged(setUpdateStatus);
    const offNavigate = settingsIpc.onNavigateRequested((section) => {
      setActiveSection(section);
    });
    const offOnboarding = settingsIpc.onOnboardingCompleted(() => {
      setOnboardingJustCompleted(true);
      // Mirrors main's completeOnboarding writes, so no reload can replace edits made after Open Settings.
      setConfigState((current) => current && { ...current, onboarding: { status: 'complete' }, setupChecklistDismissed: true });
    });
    const handlePaletteShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      // A confirmation is modal; the palette must not open behind it.
      if (document.querySelector('[role=alertdialog]')) return;
      event.preventDefault();
      setPaletteOpen((open) => !open);
    };
    window.addEventListener('keydown', handlePaletteShortcut);

    return () => {
      window.removeEventListener('keydown', handlePaletteShortcut);
      offUpdater?.();
      offNavigate?.();
      offMcpSnapshot?.();
      offOnboarding?.();
      offAgentConfig?.();
    };
  }, [settingsIpc, onAgentConfigChanged]);

  if (!config) {
    return (
      <TitleBarFrame>
        <main className="settings-root flex h-full items-center justify-center bg-background text-foreground">
          <p className="text-muted-foreground">Loading settings…</p>
        </main>
      </TitleBarFrame>
    );
  }

  if (
    (config.onboarding.status === 'pending' || onboardingJustCompleted)
    && config.transcription.activeProvider === 'managed-local'
    && !showAdvancedDuringOnboarding
  ) {
    return (
      <TitleBarFrame>
        <Onboarding
          config={config}
          settingsIpc={settingsIpc}
          completed={onboardingJustCompleted}
          micVerified={onboardingMicVerified}
          onMicVerified={() => setOnboardingMicVerified(true)}
          onOpenAdvanced={(section) => {
            if (section) setActiveSection(section);
            setShowAdvancedDuringOnboarding(true);
          }}
          onFinish={() => setOnboardingJustCompleted(false)}
        />
      </TitleBarFrame>
    );
  }

  const sidebarSection = sidebarSectionFor(activeSection);

  /** Shows `id` (on Agent History, `runId` or the newest run) and focuses `focusId`: by default its sidebar tab, or the control that leads back for a page without one. */
  const selectSection = (id: SettingsSectionId, focusId = sidebarSectionFor(id) === id ? `tab-${id}`
    : id === 'history' ? 'history-switch-history' : 'settings-back', runId: string | null = null) => {
    // Commit page and run together, so History loads once, and before focus moves, so the target exists
    // and a closing palette has lifted `inert`.
    flushSync(() => {
      setActiveSection(id);
      setHistoryRunId(runId);
    });
    document.getElementById(focusId)?.focus();
  };

  const openRun = (agentRunId: string) => selectSection('history', undefined, agentRunId);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!isListboxNavKey(event.key)) return;
    event.preventDefault();
    const currentIndex = SIDEBAR_SECTIONS.findIndex((section) => section.id === sidebarSection);
    const nextIndex = getNextListboxIndex(currentIndex, event.key, SIDEBAR_SECTIONS.length);
    const next = SIDEBAR_SECTIONS[nextIndex];
    if (next) selectSection(next.id);
  };

  const sectionProps = {
    onOpenRun: openRun,
    initialRunId: historyRunId,
    config,
    appInfo,
    updateStatus,
    bundledReleaseNotes,
    mcpStatuses,
    settingsIpc,
    persistence,
    onNavigate: selectSection,
    onUpdateStatusChange: setUpdateStatus,
  };

  const active = SETTINGS_NAV_SECTIONS.find((section) => section.id === activeSection)!;
  const Section = active.component;
  // Agent detail pages lead back to Agent; the two histories switch between each other.
  const pageNav = 'parent' in active && active.parent === 'agent' ? (
    <button
      type="button"
      id="settings-back"
      // Back to the row that opened this page, so a keyboard user can carry on down the list.
      onClick={() => selectSection('agent', `open-${activeSection}`)}
      className="-ml-1.5 mb-3 inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ChevronLeft className="size-4" aria-hidden="true" />
      Agent
    </button>
  ) : sidebarSection === 'dictation-history' ? (
    <HistorySwitch active={activeSection} onSelect={selectSection} />
  ) : null;

  return (
    <main className="settings-root relative flex h-full overflow-hidden bg-background text-foreground">
      <aside
        inert={paletteOpen}
        className="flex w-52 shrink-0 flex-col border-r border-border/60 bg-canvas"
        aria-label="Settings sections"
      >
        {/* The header doubles as this column's drag strip, so the sidebar color reaches the window top. */}
        <div className="flex h-20 shrink-0 flex-col justify-center px-5 [-webkit-app-region:drag]">
          <p className="text-sm font-semibold tracking-tight">Shuddhalekhan</p>
          <p className="text-xs text-muted-foreground">
            Settings{appInfo?.version ? ` · v${appInfo.version}` : ''}
          </p>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2.5 pb-5">
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-keyshortcuts="Control+K"
            className="settings-nav-item mb-5 border border-border/60"
          >
            <Search className="size-4 shrink-0" aria-hidden="true" />
            <span className="flex-1 text-left">Search</span>
            <KbdGroup aria-hidden="true"><Kbd>Ctrl</Kbd><Kbd>K</Kbd></KbdGroup>
          </button>
          {showAdvancedDuringOnboarding && config.onboarding.status === 'pending' && config.transcription.activeProvider === 'managed-local' ? (
            <button type="button" onClick={() => setShowAdvancedDuringOnboarding(false)} className="settings-nav-item -mt-3 mb-5">
              <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
              <span className="flex-1 text-left">Back to setup</span>
            </button>
          ) : null}

          <nav
            role="tablist"
            aria-orientation="vertical"
            aria-label="Settings"
            className="flex flex-1 flex-col gap-0.5"
          >
            {SIDEBAR_SECTIONS.map((section) => {
              const isActive = sidebarSection === section.id;
              const Icon = section.icon;
              return (
                <button
                  key={section.id}
                  type="button"
                  role="tab"
                  id={`tab-${section.id}`}
                  aria-selected={isActive}
                  aria-controls={`panel-${section.id}`}
                  tabIndex={isActive ? 0 : -1}
                  data-active={isActive}
                  // About sits at the bottom, away from the everyday pages.
                  className={`settings-nav-item ${section.id === 'about' ? 'mt-auto' : ''}`}
                  onClick={() => selectSection(section.id)}
                  onKeyDown={handleTabKeyDown}
                >
                  <Icon className={`size-4 shrink-0 ${isActive ? 'text-primary' : ''}`} aria-hidden="true" />
                  {'navLabel' in section ? section.navLabel : section.label}
                </button>
              );
            })}
          </nav>
        </div>
      </aside>

      <section inert={paletteOpen} className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <div className="title-bar-drag" aria-hidden="true" />
        <div
          key={activeSection}
          role="tabpanel"
          id={`panel-${sidebarSection}`}
          aria-labelledby={`tab-${sidebarSection}`}
          tabIndex={0}
          className="content-enter flex min-h-0 flex-1 flex-col overflow-hidden focus:outline-none"
        >
          {/* The History switch stays put above both histories while they scroll. */}
          {sidebarSection === 'dictation-history' ? <div className="shrink-0 px-10 pt-9">{pageNav}</div> : null}
          {activeSection === 'history' ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <SectionFrame
                sectionId="history"
                title="Agent History"
                description="Review past agent runs, tool activity, and responses."
              />
              <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-10 pb-8">
                <Section key={historyRunId ?? 'latest'} {...sectionProps} />
              </div>
            </div>
          ) : (
            <ScrollArea className="h-full min-h-0 flex-1">
              {/* Both histories span the width, so the switch above them doesn't move when toggled. */}
              <div className={sidebarSection === 'dictation-history' ? 'w-full px-10 pb-9' : 'mx-auto w-full max-w-3xl px-10 py-9'}>
                {sidebarSection === 'dictation-history' ? null : pageNav}
                <Section {...sectionProps} />
              </div>
            </ScrollArea>
          )}
        </div>
        <SaveToast toast={persistence.toast} />
      </section>
      {paletteOpen ? (
        <CommandPalette
          settingsIpc={settingsIpc}
          onClose={() => setPaletteOpen(false)}
          onNavigate={selectSection}
          onOpenRun={openRun}
        />
      ) : null}
    </main>
  );
}

/** Full-width drag strip above a single-column screen (loading, onboarding). */
function TitleBarFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col bg-background">
      <div className="title-bar-drag" aria-hidden="true" />
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </div>
  );
}

/** Dictation | Agent switch shown above both history pages. */
function HistorySwitch({ active, onSelect }: {
  active: SettingsSectionId;
  onSelect: (id: SettingsSectionId, focusId: string) => void;
}) {
  const options = [
    { id: 'dictation-history', label: 'Dictation' },
    { id: 'history', label: 'Agent' },
  ] as const;
  return (
    <div role="group" aria-label="History" className="mb-5 inline-flex rounded-lg bg-muted/40 p-0.5">
      {options.map((option) => (
        <button
          key={option.id}
          id={`history-switch-${option.id}`}
          type="button"
          // Named in full, so it is never confused with the sidebar's Agent tab.
          aria-label={`${option.label} History`}
          aria-pressed={active === option.id}
          // Pressing the shown history again must not reload it and drop an open run.
          onClick={() => { if (active !== option.id) onSelect(option.id, `history-switch-${option.id}`); }}
          className="h-7 rounded-md px-3 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function SectionFrame({
  sectionId,
  title,
  description,
}: {
  sectionId: SettingsSectionId;
  title: string;
  description: string;
}) {
  return (
    <header className="flex shrink-0 items-start justify-between gap-6 px-10 pb-6">
      <div>
        <h2
          id={`section-heading-${sectionId}`}
          className="text-xl font-semibold tracking-tight"
        >
          {title}
        </h2>
        <p className="mt-1 max-w-xl text-[13px] leading-5 text-muted-foreground">{description}</p>
      </div>
    </header>
  );
}
