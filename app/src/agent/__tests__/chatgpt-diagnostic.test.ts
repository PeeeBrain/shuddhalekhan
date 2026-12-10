import { expect, it } from 'bun:test';
import { providerDiagnostic } from '../provider-diagnostic';

it('recognizes a mid-stream plan error code and removes token fields from technical details', () => {
  const diagnostic = providerDiagnostic({ code: 'subscription_sharing_usage_limit_exceeded', message: 'Limit reached',
    data: { refresh_token: 'private-refresh', id_token: 'private-identity', access_token: 'private-access' } });
  expect(diagnostic.action).toContain('https://chatgpt.com/settings/usage');
  expect(diagnostic.details).not.toMatch(/private-/);
});
