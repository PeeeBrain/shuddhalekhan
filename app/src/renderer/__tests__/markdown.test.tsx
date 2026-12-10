import { describe, expect, it } from 'bun:test';
import { render, screen } from '@testing-library/react';
import { renderMarkdown } from '../markdown';

describe('renderMarkdown', () => {
  it('turns images into links so untrusted output never loads remote URLs', () => {
    const { container } = render(<div>{renderMarkdown('![chart](https://example.com/x.png)')}</div>);

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('link', { name: 'chart' })).toHaveAttribute('href', 'https://example.com/x.png');
  });

  it('keeps links with stripped unsafe schemes as plain text', () => {
    const { container } = render(<div>{renderMarkdown('[unsafe](javascript:alert%281%29) and [empty]()')}</div>);

    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toBe('unsafe and empty');
  });
});
