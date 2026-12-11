import { describe, expect, it } from 'bun:test';
import { installElectronMock } from '../../test/electron-mock';

installElectronMock();

const {
  fetchReleaseNotesForVersion,
} = await import('../release-notes');

describe('release notes', () => {
  it('rejects mismatched tags and invalid versions without exposing feed HTML', async () => {
    const fetcher = (() => Promise.resolve(new Response(JSON.stringify({
      tag_name: 'v4.6.1',
      body: '<h2>Rendered HTML</h2>',
    })))) as typeof fetch;

    await expect(fetchReleaseNotesForVersion('4.6.0', fetcher)).resolves.toBeNull();
    await expect(fetchReleaseNotesForVersion('latest', fetcher)).resolves.toBeNull();
  });

  it('shows the summary of a summarized release, not the folded full changelog', async () => {
    const fetcher = (() => Promise.resolve(new Response(JSON.stringify({
      tag_name: 'v4.8.0',
      body: '- **Roman output.** Hindi prints in Roman.\n\n<details>\n<summary>Full changelog</summary>\n\n* feat: add Roman output by @a in https://x/pull/1\n\n</details>\n',
    })))) as typeof fetch;

    await expect(fetchReleaseNotesForVersion('4.8.0', fetcher)).resolves.toEqual({
      version: '4.8.0',
      notes: '- **Roman output.** Hindi prints in Roman.',
    });
  });
});
