import { createContext, Fragment, memo, useContext, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const HEADING = 'mb-1 mt-2 text-sm font-semibold first:mt-0';
const LINK = 'text-primary underline underline-offset-2';

/** Images inside a link render as its label, since anchors can't nest. */
const InsideLink = createContext(false);

/**
 * Agent responses, run history, and release notes share one GFM renderer.
 * Headings stay paragraph-sized so a model's `#` can't outshout the card, and
 * images render as links so untrusted output never loads remote URLs. Raw HTML
 * is never rendered, and unsafe URL schemes are stripped by react-markdown.
 */
const components: Components = {
  p: ({ node: _node, ...props }) => <p {...props} className="my-1.5 first:mt-0 last:mb-0" />,
  h1: ({ node: _node, ...props }) => <p {...props} className={HEADING} />,
  h2: ({ node: _node, ...props }) => <p {...props} className={HEADING} />,
  h3: ({ node: _node, ...props }) => <p {...props} className={HEADING} />,
  h4: ({ node: _node, ...props }) => <p {...props} className={HEADING} />,
  h5: ({ node: _node, ...props }) => <p {...props} className={HEADING} />,
  h6: ({ node: _node, ...props }) => <p {...props} className={HEADING} />,
  ul: ({ node: _node, className, ...props }) => (
    <ul {...props} className={`my-1.5 space-y-1 ${className === 'contains-task-list' ? 'list-none' : 'list-disc pl-4'}`} />
  ),
  ol: ({ node: _node, ...props }) => <ol {...props} className="my-1.5 list-decimal space-y-1 pl-4" />,
  li: ({ node: _node, ...props }) => <li {...props} className="[&>ol]:my-1 [&>ul]:my-1 [&>input]:mr-1.5 [&>input]:align-middle" />,
  blockquote: ({ node: _node, ...props }) => (
    <blockquote {...props} className="my-1.5 border-l-2 border-border pl-3 text-muted-foreground" />
  ),
  hr: () => <hr className="my-3 border-border/60" />,
  pre: ({ node: _node, ...props }) => (
    <pre
      {...props}
      className="my-2 max-w-full overflow-auto rounded-md border border-border bg-muted p-2 text-xs leading-relaxed [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-foreground"
    />
  ),
  code: ({ node: _node, className: _className, ...props }) => (
    <code {...props} className="rounded bg-muted px-1 py-px text-xs text-primary" />
  ),
  table: ({ node: _node, ...props }) => (
    <div className="my-2 max-w-full overflow-x-auto">
      <table {...props} className="border-collapse text-xs tabular-nums" />
    </div>
  ),
  th: ({ node: _node, ...props }) => <th {...props} className="border border-border px-2 py-1 text-left font-semibold" />,
  td: ({ node: _node, ...props }) => <td {...props} className="border border-border px-2 py-1 align-top" />,
  strong: ({ node: _node, ...props }) => <strong {...props} className="font-semibold text-foreground" />,
  em: ({ node: _node, ...props }) => <em {...props} className="italic" />,
  // Unsafe schemes are stripped to an empty href, which would reload this window; keep them as text.
  a: ({ node: _node, href, children, ...props }) => (href ? (
    <InsideLink.Provider value>
      <a {...props} href={href} className={LINK}>{children}</a>
    </InsideLink.Provider>
  ) : <>{children}</>),
  img: function ImageLink({ src, alt }) {
    const insideLink = useContext(InsideLink);
    const label = alt || (typeof src === 'string' ? src : '');
    if (insideLink || typeof src !== 'string' || !src) return label ? <>{label}</> : null;
    return <a href={src} className={LINK}>{label}</a>;
  },
};

type MdNode = { type: string; value?: string; children?: MdNode[] };

/** Single newlines become line breaks, the way chat models expect their text to read. */
function remarkSoftBreaks() {
  return (tree: MdNode) => splitNewlines(tree);
}

function splitNewlines(node: MdNode): void {
  if (!node.children) return;
  node.children = node.children.flatMap((child): MdNode[] => {
    if (child.type !== 'text' || !child.value?.includes('\n')) {
      splitNewlines(child);
      return [child];
    }
    return child.value.split('\n').flatMap((value, index) => (
      index === 0 ? [{ type: 'text', value }] : [{ type: 'break' }, { type: 'text', value }]
    ));
  });
}

const remarkPlugins = [remarkGfm, remarkSoftBreaks];

const BLANK_LINE = /^[ \t]*\r?$/;
/** A line that may continue the block above it without a blank line, so it can't start a new block. */
const MAY_CONTINUE = /^[\s>|<*+-]|^\d+[.)]/;
/** Text that resolves across blank lines (reference definitions, footnotes) or holds HTML blocks renders as one block. */
const SPANS_BLOCKS = /\]:|\[\^|^[ \t]*</m;
/** Backticks later on the line make it inline code, not a fence. */
const FENCE_OPEN = /^(`{3,}(?=[^`]*$)|~{3,})/;
/** Usually a fence inside a list item, where only the full parser knows what closes it. */
const INDENTED_FENCE = /^[ \t]+(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t\r]*$/;

/** The fence run that is open after `line`, or '' when no fence is open. */
function fenceAfter(open: string, line: string): string {
  if (!open) return FENCE_OPEN.exec(line)?.[1] ?? '';
  const close = FENCE_CLOSE.exec(line)?.[1];
  return close && close[0] === open[0] && close.length >= open.length ? '' : open;
}

/**
 * Splits Markdown at blank lines that end a top-level block, so a streaming answer re-parses only its last
 * block. Joining the blocks' renders with newlines gives the same HTML as rendering the whole text.
 */
function splitMarkdownBlocks(markdown: string): string[] {
  if (SPANS_BLOCKS.test(markdown)) return [markdown];
  const blocks: string[] = [];
  let block: string[] = [];
  let blanks: string[] = [];
  let fence = '';
  let canSplit = true;
  for (const line of markdown.split('\n')) {
    if (!fence && BLANK_LINE.test(line)) {
      blanks.push(line);
      continue;
    }
    if (canSplit && !fence && blanks.length > 0 && block.length > 0 && !MAY_CONTINUE.test(line)) {
      blocks.push(block.join('\n'));
      block = [];
    }
    // Blank lines before a block's first line belong to no block.
    if (block.length === 0) blanks = [];
    block.push(...blanks, line);
    blanks = [];
    // From an indented fence on, the rest renders as one block.
    if (!fence && INDENTED_FENCE.test(line)) canSplit = false;
    fence = fenceAfter(fence, line);
  }
  // Blank lines after the last block still count: an indented code block keeps them.
  if (block.length > 0) blocks.push([...block, ...blanks].join('\n'));
  return blocks;
}

/** Keyed by its text, so an unchanged block keeps its DOM and skips the Markdown parse on every publish. */
const MarkdownBlock = memo(function MarkdownBlock({ text }: { text: string }) {
  return <Markdown remarkPlugins={remarkPlugins} components={components}>{text}</Markdown>;
});

export function renderMarkdown(markdown: string): ReactNode {
  // Blocks stay siblings of one parent (the `first:`/`last:` margins depend on it), separated by the newline react-markdown emits.
  return splitMarkdownBlocks(markdown).map((text, index) => (
    <Fragment key={index}>
      {index > 0 ? '\n' : null}
      <MarkdownBlock text={text} />
    </Fragment>
  ));
}
