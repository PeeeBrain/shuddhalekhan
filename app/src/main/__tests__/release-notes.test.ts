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
});
