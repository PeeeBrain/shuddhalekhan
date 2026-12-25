import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { render, screen } from '@testing-library/react';
import RealMarkdown from 'react-markdown';

// Records the text each Markdown parse receives, and delegates to the real component. The real component is
// captured first: mock.module rebinds the static import too, so calling RealMarkdown inside the mock would recurse.
const Real = RealMarkdown;
const parsed: string[] = [];
mock.module('react-markdown', () => ({
  default: function CountingMarkdown(props: Parameters<typeof Real>[0]) {
    parsed.push(String(props.children));
    return Real(props);
  },
}));
const { renderMarkdown } = await import('../markdown');

describe('renderMarkdown while an answer streams', () => {
  beforeEach(() => {
    parsed.length = 0;
  });

  it('streaming more text does not re-render the finished parts of the answer', () => {
    const finished = 'First finished paragraph.\n\nSecond finished paragraph.\n\n';
    const { rerender } = render(<div>{renderMarkdown(`${finished}Live`)}</div>);
    parsed.length = 0;

    rerender(<div>{renderMarkdown(`${finished}Live answer`)}</div>);

    expect(parsed).toEqual(['Live answer']);
  });

  it('keeps a code block whole after a list item left its own code block open', () => {
    const { container } = render(<div>{renderMarkdown('- item\n\n  ```\n  unclosed\n\n```\nfirst\n\nsecond\n```')}</div>);

    expect([...container.querySelectorAll('pre')].map((pre) => pre.textContent)).toEqual(['unclosed\n', 'first\n\nsecond\n']);
  });

  it('keeps a link whose reference definition comes after the text that uses it', () => {
    render(<div>{renderMarkdown('See [the docs] for more.\n\nAnother paragraph.\n\n[the docs]: https://example.com/docs')}</div>);

    expect(screen.getByRole('link', { name: 'the docs' })).toHaveAttribute('href', 'https://example.com/docs');
  });
});
