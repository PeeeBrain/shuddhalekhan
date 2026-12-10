import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as fs from 'fs';
import { electronMock, installElectronMock, resetElectronMock } from '../../test/electron-mock';
import { mockConfigModule } from '../../test/config-mock';

const vi = { fn: mock, mock: mock.module, spyOn };

const setContextMenu = vi.fn();
const setToolTip = vi.fn();
const setIgnoreDoubleClickEvents = vi.fn();
const trayOn = vi.fn();
const resize = vi.fn(() => ({ resized: true }));
const createFromPath = vi.fn(() => ({ isEmpty: () => false, resize }));
const createFromDataURL = vi.fn(() => ({ fallback: true, resize }));
const buildFromTemplate = vi.fn((template: unknown) => template);
const quit = vi.fn();
const existsSync = vi.fn(() => true);
const config = {
  whisperUrl: 'http://localhost:8080/inference',
  selectedDeviceId: null as string | null,
  removeFillerWords: true,
  dictionary: [],
  agent: {
    enabled: false,
    provider: {
      baseUrl: '',
      model: '',
      apiKeyEnvVar: '',
      thinkingEnabled: true,
    },
  },
};
const setConfig = vi.fn((key: keyof typeof config, value: never) => {
  config[key] = value;
});

type MenuItemSpec = {
  label?: string;
  submenu?: MenuItemSpec[];
  click?: () => void;
  checked?: boolean;
  enabled?: boolean;
  type?: string;
};

const menuAt = (): MenuItemSpec[] => (buildFromTemplate.mock.calls.at(-1)?.[0] ?? []) as MenuItemSpec[];
const item = (label: string): MenuItemSpec & { click(): void } => {
  const found = menuAt().find((entry) => entry.label === label);
  if (!found) throw new Error(`Tray menu is missing item "${label}"`);
  if (!found.click) throw new Error(`Tray item "${label}" has no click handler`);
  return found as MenuItemSpec & { click(): void };
};
installElectronMock();
let filesystemSpy: { mockRestore(): void };
mockConfigModule({ getConfig: () => config, setConfig });

describe('tray', () => {
  beforeEach(() => {
    filesystemSpy = spyOn(fs, 'existsSync').mockImplementation(existsSync);
    resetElectronMock();
    electronMock.Tray.mockImplementation(() => ({
      setToolTip,
      setIgnoreDoubleClickEvents,
      setContextMenu,
      on: trayOn,
    }));
    electronMock.Menu.buildFromTemplate.mockImplementation(buildFromTemplate);
    electronMock.nativeImage.createFromPath.mockImplementation(createFromPath);
    electronMock.nativeImage.createFromDataURL.mockImplementation(createFromDataURL);
    electronMock.app.quit.mockImplementation(quit);
    setContextMenu.mockClear();
    setToolTip.mockClear();
    setIgnoreDoubleClickEvents.mockClear();
    trayOn.mockClear();
    resize.mockClear();
    createFromPath.mockClear();
    createFromDataURL.mockClear();
    buildFromTemplate.mockClear();
    quit.mockClear();
    setConfig.mockClear();
    existsSync.mockReturnValue(true);
    config.selectedDeviceId = null;
    config.removeFillerWords = true;
  });

  afterEach(() => filesystemSpy.mockRestore());

  it('filters audio inputs and routes device selections through the onSelectDevice handler', async () => {
    const onSelectDevice = vi.fn();
    const { createTray, updateAudioDevices } = await import(`../tray?test=${Date.now()}-3`);
    createTray({ ...{ onPasteLastTranscript: vi.fn(), onCopyLastTranscript: vi.fn(), onCheckForUpdates: vi.fn(), onSelectDevice: vi.fn(), isShortcutsPaused: () => false, onTogglePause: vi.fn() }, onOpenSettings: vi.fn(), onSelectDevice });

    updateAudioDevices([
      { deviceId: 'default', label: 'Default Mic', kind: 'audioinput' },
      { deviceId: 'speaker', label: 'Speaker', kind: 'audioinput' },
      { deviceId: 'output', label: 'Output device', kind: 'audiooutput' },
    ]);
    const latestMenu = menuAt();
    const deviceItems = latestMenu.find((entry) => entry.label === 'Microphone')?.submenu ?? [];
    const speakerItem = deviceItems.find((entry) => entry.label === 'Speaker');

    expect(deviceItems).toHaveLength(2);
    expect(deviceItems[0]?.checked).toBe(true);
    speakerItem?.click?.();

    expect(onSelectDevice).toHaveBeenCalledWith('speaker');
  });

  it('shows and toggles the session-only shortcut pause action', async () => {
    const togglePause = vi.fn();
    const { createTray, updateShortcutPauseState } = await import(`../tray?test=${Date.now()}-pause`);

    createTray({ ...{ onPasteLastTranscript: vi.fn(), onCopyLastTranscript: vi.fn(), onCheckForUpdates: vi.fn(), onSelectDevice: vi.fn(), isShortcutsPaused: () => false, onTogglePause: vi.fn() },
      onOpenSettings: vi.fn(),
      isShortcutsPaused: () => false,
      onTogglePause: togglePause,
    });
    expect(item('Pause global shortcuts')).toMatchObject({ type: 'checkbox', checked: false });
    item('Pause global shortcuts').click();
    expect(togglePause).toHaveBeenCalledWith(true);

    updateShortcutPauseState(true);
    expect(item('Pause global shortcuts').checked).toBe(true);
    item('Pause global shortcuts').click();
    expect(togglePause).toHaveBeenLastCalledWith(false);
  });

});
