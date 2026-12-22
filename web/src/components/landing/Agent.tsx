import { useId, useState } from 'react';
import { Check, ChevronDown, ShieldQuestion, X } from 'lucide-react';

type Choice = 'approved' | 'denied' | 'always-allow';

/* Card titles, tool names and buttons match the app's approval card. */
const COMMANDS = [
  {
    say: 'Open a pull request with this week’s release notes',
    using: 'Your connected tools',
    how: 'Add MCP servers, or install plugins like Linear, Notion and Sentry.',
    done: ['Listed 14 commits', 'Wrote the release notes'],
    ask: { source: 'GitHub', tool: 'create_pull_request', title: 'Create pull request', fields: [['title', 'Release notes, week 51'], ['base', 'main']] },
    approved: 'Opened a pull request against main with this week’s release notes.',
    denied: 'The release notes are written. No pull request was opened.',
  },
  {
    say: 'What’s new in Python 3.15?',
    using: 'A browser on your computer',
    how: 'It drives its own Chrome profile, never yours. Click the live view to take over.',
    done: ['Opened a new browser session'],
    ask: {
      source: 'Browser Use',
      tool: 'browser_open',
      title: 'Allow the agent on docs.python.org?',
      note: 'It can read and act on docs.python.org and its subdomains until this browser session ends.',
    },
    approved: 'Lazy imports with the new “lazy import” syntax, and UTF-8 as the default text encoding.',
    denied: 'You didn’t allow docs.python.org, so the page wasn’t opened.',
  },
  {
    say: 'Export this spread\u00ADsheet as a PDF',
    using: 'Apps on your computer',
    how: 'It reads windows, clicks and fills in fields through the interface screen readers use.',
    done: ['Read the LibreOffice Calc window', 'Opened the File menu'],
    ask: { source: 'Computer Use', tool: 'desktop_click', title: 'Click', fields: [['app', 'LibreOffice Calc'], ['element', 'Export as PDF…']] },
    approved: 'Exported budget.pdf next to the spreadsheet.',
    denied: 'The spreadsheet is still open. Nothing was exported.',
  },
] satisfies Command[];

type Command = {
  say: string;
  using: string;
  how: string;
  done: string[];
  ask: { source: string; tool: string; title: string; note?: string; fields?: string[][] };
  approved: string;
  denied: string;
};

export function Agent() {
  return (
    <section id="agent" className="bg-agent-tint pt-14 pb-10 lg:pt-20 lg:pb-12">
      <div className="grid items-end gap-x-12 gap-y-4 px-gutter lg:grid-cols-12">
        <h2 className="lg:col-span-7">Agent Mode carries out spoken commands</h2>
        <p className="max-w-[44ch] text-soft lg:col-span-5">
          Use a second shortcut to give a command. New tools ask before they run, until you set them to always allow.
        </p>
      </div>

      <p className="mt-8 px-gutter pb-2 text-soft lg:mt-10">Samples to try. Nothing here really runs.</p>
      <ul>
        {COMMANDS.map((command, index) => (
          <Sample key={command.say} command={command} startsOpen={index === 0} />
        ))}
      </ul>
    </section>
  );
}

/** Samples open independently, so opening one never moves it by collapsing another above it. */
function Sample({ command, startsOpen }: { command: Command; startsOpen: boolean }) {
  const [open, setOpen] = useState(startsOpen);
  return (
    <li className="mx-gutter border-t border-ink/20">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`flex w-full items-start justify-between gap-4 pt-5 pb-3.5 text-left text-[clamp(1.375rem,1.1rem+1.1vw,2.125rem)] leading-tight font-medium ${open ? '' : 'text-soft hover:text-ink'}`}
        >
          “{command.say}”
          <ChevronDown className={`mt-1 size-6 shrink-0 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
      </h3>
      {open && <Run command={command} />}
    </li>
  );
}

function Run({ command }: { command: Command }) {
  const { using, how, done, ask } = command;
  const [choice, setChoice] = useState<Choice | null>(null);
  // Answering swaps the card for its outcome and back, so focus follows to whichever replaced it.
  const [restarted, setRestarted] = useState(false);
  const outcomeId = useId();
  return (
    <div className="grid gap-x-12 gap-y-8 pt-3 pb-10 lg:grid-cols-12">
      <div className="lg:col-span-3">
        <p className="text-xl font-semibold">{using}</p>
        <p className="mt-1 max-w-[36ch] text-soft">{how}</p>
      </div>
      <ul className="space-y-1.5 lg:col-span-4">
        {done.map((step) => (
          <li key={step} className="flex items-start gap-2.5">
            <Check className="mt-0.5 size-5 shrink-0 text-agent" aria-hidden="true" /> {step}
          </li>
        ))}
        {choice === 'denied' && (
          <li className="flex items-start gap-2.5">
            <X className="mt-0.5 size-5 shrink-0" aria-hidden="true" /> Denied: {ask.tool}
          </li>
        )}
      </ul>
      <div className="min-w-0 lg:min-h-[14.5rem] lg:col-span-5">
        {choice ? (
          <>
            <p id={outcomeId} className="text-xl leading-tight font-medium">
              {choice === 'denied' ? command.denied : command.approved}
              {choice === 'always-allow' && ` Next time, ${ask.tool} won’t ask.`}
            </p>
            <button
              type="button"
              autoFocus
              aria-describedby={outcomeId}
              className="link mt-3"
              onClick={() => {
                setRestarted(true);
                setChoice(null);
              }}
            >
              Start over
            </button>
          </>
        ) : (
          <Approval ask={ask} onChoose={setChoice} focus={restarted} />
        )}
      </div>
    </div>
  );
}

function Approval({ ask, onChoose, focus }: { ask: Command['ask']; onChoose: (choice: Choice) => void; focus: boolean }) {
  const button = 'min-h-10 rounded-md px-4 text-[0.9375rem] font-medium';
  return (
    <div role="group" aria-label={ask.title} className="rounded-md bg-app font-app text-app-text [--focus:var(--color-app-text)]">
      <div className="flex flex-wrap items-center gap-x-2.5 px-5 pt-4 text-[0.9375rem]">
        <ShieldQuestion className="size-4 text-app-warning" aria-hidden="true" />
        <span className="font-semibold">Approval needed</span>
        <span className="min-w-0 text-[0.8125rem] wrap-anywhere text-app-soft sm:ml-auto">{ask.source}: {ask.tool}</span>
      </div>
      <div className="px-5 pt-4 pb-5 text-[0.9375rem] leading-6">
        <p className="text-xl font-semibold">{ask.title}</p>
        {ask.note && <p className="mt-1.5 text-app-soft">{ask.note}</p>}
        {ask.fields && (
          <dl className="mt-2 grid grid-cols-[minmax(max-content,min(4.5rem,30%))_1fr] gap-x-2 gap-y-1">
            {ask.fields.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-app-soft">{key}</dt>
                <dd className="wrap-anywhere">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-app-line p-3">
        {!ask.note && (
          <button type="button" onClick={() => onChoose('always-allow')} className={`${button} mr-auto px-2 hover:bg-app-raised`}>
            Always allow
          </button>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => onChoose('denied')} className={`${button} bg-app-raised hover:bg-app-line`}>
            Deny
          </button>
          <button type="button" autoFocus={focus} onClick={() => onChoose('approved')} className={`${button} bg-app-voice text-app hover:bg-app-text`}>
            {ask.note ? 'Allow' : 'Approve'}
          </button>
        </div>
      </div>
    </div>
  );
}
