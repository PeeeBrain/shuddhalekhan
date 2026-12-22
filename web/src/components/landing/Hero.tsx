import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { DownloadLink } from '@/components/landing/DownloadLink';
import { RecordingPill } from '@/components/landing/Pill';
import { VoiceWord } from '@/components/landing/VoiceWord';
import { useReducedMotion } from '@/lib/voice';

/* What was said, with the fillers the app really removes (um, uh, ah, er, hmm) marked, and what gets typed. */
const TAKES: { said: [text: string, filler?: boolean][]; typed: string }[] = [
  {
    said: [['Can you move the standup to, '], ['uh, ', true], ['ten thirty?']],
    typed: 'Can you move the standup to ten thirty?',
  },
  {
    said: [['Um, ', true], ['the installer is ready. '], ['Uh, ', true], ['we can ship it tomorrow.']],
    typed: 'The installer is ready. We can ship it tomorrow.',
  },
  {
    said: [['Hmm, ', true], ['I think the auth fix just needs, '], ['er, ', true], ['one more review.']],
    typed: 'I think the auth fix just needs one more review.',
  },
];

/** A shorter press is a tap, which starts or stops recording instead of recording while held. */
const TAP_MS = 350;
const TRANSCRIBE_MS = 450;
const MAX_SECONDS = 12;

type Phase = 'ready' | 'recording' | 'transcribing';

export function Hero() {
  const reducedMotion = useReducedMotion();
  const [phase, setPhase] = useState<Phase>('ready');
  const [take, setTake] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const pressedAt = useRef<number | null>(null);
  const releasedAt = useRef(0);
  const touched = useRef(false);

  const start = () => {
    setSeconds(0);
    setPhase('recording');
  };
  const stop = () => {
    setTake((current) => (current + 1) % TAKES.length);
    setPhase('transcribing');
  };

  const press = () => {
    touched.current = true;
    if (phase === 'recording') {
      stop();
    } else if (phase === 'ready') {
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
    if (reducedMotion) return undefined;
    const timers = [
      setTimeout(() => !touched.current && start(), 700),
      setTimeout(() => !touched.current && stop(), 3300),
    ];
    return () => timers.forEach(clearTimeout);
  }, [reducedMotion]);

  const isKey = (event: KeyboardEvent) => event.key === ' ' || event.key === 'Enter';
  const { said, typed } = TAKES[take]!;

  return (
    <section>
      <div className="word relative grid gap-x-12 gap-y-10 px-gutter pb-14 lg:grid-cols-12 lg:pb-20">
        <div className="lg:col-span-7">
          <VoiceWord recording={phase === 'recording'} waiting={phase !== 'ready'} />
          <h1 className="mt-6 text-[clamp(2.125rem,1.5rem+1.9vw,3.25rem)] lg:mt-8">Voice typing for Windows, Linux and iPhone</h1>
          <p className="mt-4 max-w-[42ch] text-soft">
            Hold a shortcut and talk. When you let go, the text goes into the app you’re using. Free and open source.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3 font-semibold">
            <DownloadLink file=".exe" className="bg-voice px-5 pt-3 pb-2.5 text-lg text-white hover:bg-ink">
              Download for Windows
            </DownloadLink>
            <a href="#download" className="link">
              Linux and iPhone
            </a>
          </div>
        </div>

        <div className="word-demo lg:col-span-5">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <button
              type="button"
              className="min-h-11 touch-none border border-voice px-4 pt-0.5 text-lg font-semibold text-voice select-none hover:bg-tint active:bg-voice active:text-white"
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                press();
              }}
              onPointerUp={release}
              onPointerCancel={release}
              onContextMenu={(event) => event.preventDefault()}
              onKeyDown={(event) => {
                if (!isKey(event)) return;
                event.preventDefault();
                if (!event.repeat) press();
              }}
              onKeyUp={(event) => isKey(event) && release()}
              onBlur={() => pressedAt.current !== null && release()}
              // Screen readers click without pointer or key events, which counts as a tap.
              onClick={() => {
                if (performance.now() - releasedAt.current < 100) return;
                press();
                release();
              }}
            >
              {phase === 'recording' ? 'Stop' : 'Hold to talk'}
            </button>
            <p className="text-soft">
              {phase === 'recording' ? 'Listening' : phase === 'transcribing' ? 'Transcribing' : 'Or tap to start, and tap again to stop.'}
            </p>
          </div>

          <div aria-live="polite">
            <p className="ruled mt-3 min-h-[calc(var(--line)*3)] text-[clamp(1.5rem,1.2rem+0.9vw,2rem)]">
              {phase === 'ready' && typed}
              <span aria-hidden="true" key={phase} className="caret ml-1 inline-block h-[0.9em] w-0.5 translate-y-[0.1em] bg-voice" />
            </p>
            <p className="mt-4 min-h-6 text-soft">
              {phase === 'ready' && (
                <>
                  You said: {said.map(([text, filler], i) => (filler ? <s key={i}>{text}</s> : <span key={i}>{text}</span>))}
                </>
              )}
            </p>
          </div>
        </div>
      </div>
      {phase === 'recording' && <RecordingPill seconds={seconds} />}
    </section>
  );
}
