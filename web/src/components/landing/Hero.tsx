import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { DownloadLink } from '@/components/landing/DownloadLink';
import { RecordingPill } from '@/components/landing/Pill';
import { VoiceWord } from '@/components/landing/VoiceWord';
import { useReducedMotion } from '@/lib/voice';

/* What was said, with the fillers the app removes marked, and exactly what it types for that (`cleanFillerWords`). */
const TAKES: { said: [text: string, filler?: boolean][]; typed: string }[] = [
  {
    said: [['Can you move the standup to '], ['uh,', true], [' ten thirty?']],
    typed: 'Can you move the standup to ten thirty?',
  },
  {
    said: [['The installer is '], ['um,', true], [' ready. We can '], ['uh,', true], [' ship it tomorrow.']],
    typed: 'The installer is ready. We can ship it tomorrow.',
  },
  {
    said: [['I think the auth fix '], ['hmm,', true], [' just needs '], ['er,', true], [' one more review.']],
    typed: 'I think the auth fix just needs one more review.',
  },
];

/** A shorter press is a tap, which starts or stops recording instead of recording while held. */
const TAP_MS = 350;
const TRANSCRIBE_MS = 450;
const MAX_SECONDS = 12;

/** The visitor's desktop, when there is an app for it. Android also calls itself Linux, on tablets without saying Android, so touch-first devices don't count. */
const DESKTOP = /Windows NT/.test(navigator.userAgent)
  ? 'Windows'
  : /^(?!.*Android).*Linux/.test(navigator.userAgent) && !matchMedia('(pointer: coarse)').matches
    ? 'Linux'
    : null;

const CTA = 'bg-voice px-5 pt-3 pb-2.5 text-lg text-white hover:bg-ink';

type Phase = 'ready' | 'recording' | 'transcribing';

export function Hero() {
  const reducedMotion = useReducedMotion();
  const [phase, setPhase] = useState<Phase>('ready');
  const [take, setTake] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const pressedAt = useRef<number | null>(null);
  const releasedAt = useRef(0);
  const [touched, setTouched] = useState(false);
  const [cancelled, setCancelled] = useState(false);

  const start = () => {
    setCancelled(false);
    setSeconds(0);
    setPhase('recording');
  };
  const stop = () => {
    pressedAt.current = null;
    setTake((current) => (current + 1) % TAKES.length);
    setPhase('transcribing');
  };

  const press = () => {
    setTouched(true);
    if (phase === 'recording') {
      stop();
    } else {
      pressedAt.current = performance.now();
      start();
    }
  };
  const release = () => {
    const held = pressedAt.current === null ? 0 : performance.now() - pressedAt.current;
    pressedAt.current = null;
    releasedAt.current = performance.now();
    if (held >= TAP_MS && phase === 'recording') stop();
  };
  /** A press the browser took away is neither a tap nor a take. */
  const cancel = () => {
    if (pressedAt.current === null) return;
    pressedAt.current = null;
    setCancelled(true);
    setPhase('ready');
  };

  useEffect(() => {
    if (phase !== 'transcribing') return undefined;
    const timer = setTimeout(() => setPhase('ready'), TRANSCRIBE_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  // A forgotten recording stops itself.
  useEffect(() => {
    if (phase !== 'recording') return undefined;
    const timer = setTimeout(() => (seconds + 1 >= MAX_SECONDS ? stop() : setSeconds(seconds + 1)), 1000);
    return () => clearTimeout(timer);
  }, [phase, seconds]);

  // One take plays on load, unless the visitor gets there first.
  useEffect(() => {
    if (reducedMotion || touched) return undefined;
    const timers = [setTimeout(start, 700), setTimeout(stop, 3300)];
    return () => timers.forEach(clearTimeout);
  }, [reducedMotion, touched]);

  const isKey = (event: KeyboardEvent) => event.key === ' ' || event.key === 'Enter';
  const { said, typed } = TAKES[take]!;

  return (
    <section className="pt-2 lg:pt-4">
      <div className="word relative grid gap-x-12 gap-y-7 px-gutter pb-14 lg:grid-cols-12 lg:pb-20">
        <div className="lg:col-span-7">
          <VoiceWord recording={phase === 'recording'} waiting={phase !== 'ready'} />
          <h1 className="mt-4 text-[clamp(2.125rem,1.5rem+1.9vw,3.25rem)] lg:mt-8">Voice typing for Windows, Linux and iPhone</h1>
          <p className="mt-3 max-w-[50ch] text-soft lg:mt-4">
            Press a shortcut and talk. Free and open source.
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3 font-semibold lg:mt-6">
            {/* Linux goes to the list, since a browser doesn't say which package the distribution uses. */}
            {DESKTOP === 'Windows' ? (
              <DownloadLink file=".exe" className={CTA}>
                Download for Windows
              </DownloadLink>
            ) : (
              <a href="#download" className={CTA}>
                Download{DESKTOP && ` for ${DESKTOP}`}
              </a>
            )}
            {DESKTOP && (
              <a href="#download" className="link">
                {DESKTOP === 'Windows' ? 'Linux' : 'Windows'} and iPhone
              </a>
            )}
          </div>
        </div>

        <div id="dictation" className="word-demo lg:col-span-5">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <button
              type="button"
              aria-describedby="demo-note"
              className="min-h-11 min-w-[min(100%,12rem)] touch-none border border-voice px-4 pt-0.5 text-lg font-semibold text-voice select-none hover:bg-tint active:bg-voice active:text-white"
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                press();
              }}
              onPointerUp={release}
              onPointerCancel={cancel}
              onContextMenu={(event) => event.preventDefault()}
              onKeyDown={(event) => {
                if (!isKey(event)) return;
                event.preventDefault();
                if (!event.repeat) press();
              }}
              onKeyUp={(event) => isKey(event) && release()}
              onBlur={cancel}
              // Screen readers click without pointer or key events, which counts as a tap.
              onClick={() => {
                if (performance.now() - releasedAt.current < 100) return;
                press();
                release();
              }}
            >
              {phase === 'recording' ? 'Stop' : 'Tap or hold to talk'}
            </button>
            <p id="demo-note" className="text-soft">Plays a sample, mic off.</p>
          </div>

          {/* The opening take is not announced, only the ones a visitor plays. */}
          <p role="status" className="sr-only">
            {touched && (phase === 'recording' ? 'Recording sample' : phase === 'transcribing' ? 'Transcribing sample' : cancelled ? 'Sample cancelled' : `Typed: ${typed}`)}
          </p>

          <div className="relative mt-3">
            <p className="ruled min-h-[calc(var(--line)*3)] text-[clamp(1.5rem,1.2rem+0.9vw,2rem)]">
              {phase === 'ready' && typed}
              <span aria-hidden="true" key={phase} className="caret ml-1 inline-block h-[0.85em] w-0.5 translate-y-[0.08em] bg-voice" />
            </p>
            {phase === 'recording' && <RecordingPill seconds={seconds} />}
          </div>
          <p className="mt-4 min-h-[2lh] text-soft xl:min-h-[1lh]">
            {phase === 'ready' && (
              <>
                Spoken:{' '}
                {said.map(([text, filler], i) =>
                  filler ? (
                    <s key={i}>
                      {text}
                      <span className="sr-only"> (removed)</span>
                    </s>
                  ) : (
                    <span key={i}>{text}</span>
                  ),
                )}
              </>
            )}
          </p>
        </div>
      </div>
    </section>
  );
}
