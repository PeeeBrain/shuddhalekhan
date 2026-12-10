import { describe, expect, it } from 'bun:test';
import {
  resolvePasteStrategy,
} from '../paste-strategy';
import type { PasteStrategyConfig } from '../../types/ipc';

describe('paste strategy resolver', () => {
  it('pastes into Linux terminals with Ctrl+Shift+V unless the user overrode them', () => {
    const config: PasteStrategyConfig = { default: 'ctrl-v', overrides: { kitty: 'shift-insert' } };

    expect(resolvePasteStrategy('org.kde.konsole', config)).toBe('ctrl-shift-v');
    expect(resolvePasteStrategy('/usr/libexec/gnome-terminal-server', config)).toBe('ctrl-shift-v');
    expect(resolvePasteStrategy('kitty', config)).toBe('shift-insert');
    expect(resolvePasteStrategy('org.kde.kate', config)).toBe('ctrl-v');
  });

});
