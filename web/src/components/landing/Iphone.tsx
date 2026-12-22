import { useEffect, useRef, useState } from 'react';

const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const KEY = { width: 88, height: 104, gap: 12, rowGap: 20 };
const TOP = 112;

const KEYS = ROWS.flatMap((row, rowIndex) => {
  const width = row.length * KEY.width + (row.length - 1) * KEY.gap;
  return [...row].map((letter, i) => ({
    letter,
    x: (1000 - width) / 2 + i * (KEY.width + KEY.gap),
    y: TOP + rowIndex * (KEY.height + KEY.rowGap),
  }));
});

/** The path a finger takes across the keys for "coffee". */
const SWIPE = (() => {
  const [c, o, f, e] = [...'cofe'].map((letter) => {
    const key = KEYS.find((candidate) => candidate.letter === letter)!;
    return [key.x + KEY.width / 2, key.y + KEY.height / 2] as const;
  }) as [Point, Point, Point, Point];
  return `M${c} C${c[0] + 120},${c[1] - 60} ${o[0] - 120},${o[1] + 120} ${o} S${f[0] + 160},${f[1] + 30} ${f} S${e[0] + 10},${e[1] + 60} ${e}`;
})();
type Point = readonly [number, number];

export function Iphone() {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry!.isIntersecting) return;
      setSeen(true);
      observer.disconnect();
    }, { threshold: 0.6 });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);

  return (
    <section id="iphone" className="grid gap-x-12 gap-y-10 px-gutter pt-14 lg:grid-cols-12 lg:pt-20">
      <div className="lg:col-span-7 lg:pb-20">
        <h2>A full keyboard for iPhone</h2>
        <p className="mt-4 max-w-[42ch] text-soft">
          Type, swipe or dictate in other apps. Speech recognition can run on the phone. The orange key takes commands for the agent. It needs a keyboard session started in the app, and so does dictation before iOS 26.
        </p>
        <p className="mt-3 max-w-[42ch] text-soft">
          It isn’t in the App Store. You install it from a computer with a free Apple ID, and re-sign it every seven days.
        </p>
      </div>

      <div ref={ref} data-seen={seen} className="self-end lg:col-span-5">
        <p className="mx-auto max-w-[42rem] pb-4 lg:max-w-none text-[clamp(1.5rem,1.2rem+0.9vw,2rem)]">
          Want to get coffee
          <span aria-hidden="true" className="ml-1 inline-block h-[0.9em] w-0.5 translate-y-[0.1em] bg-voice" />
        </p>
        <Keyboard />
      </div>
    </section>
  );
}

function Keyboard() {
  return (
    <svg
      viewBox="-20 0 1040 600"
      className="mx-auto block w-full max-w-[42rem] lg:max-w-none font-app"
      role="img"
      aria-label="The Shuddhalekhan keyboard: an agent key, word suggestions and a microphone key above the letters, with a swipe across c, o, f and e"
    >
      <path d="M-20 600V44a44 44 0 0 1 44-44h952a44 44 0 0 1 44 44v556z" className="fill-rule" />
      <g className="fill-ink" textAnchor="middle" fontSize="36">
        {['cover', 'coffee', 'coffees'].map((word, i) => (
          <text key={word} x={260 + i * 240} y={68} fontWeight={i === 1 ? 600 : 400}>
            {word}
          </text>
        ))}
      </g>
      <rect x={8} y={18} width={76} height={76} rx={14} className="fill-agent" />
      <path d="M46 32v8M30 40h32a6 6 0 0 1 6 6v24a6 6 0 0 1-6 6H30a6 6 0 0 1-6-6V46a6 6 0 0 1 6-6zM38 54v7M54 54v7" className="fill-none stroke-ink" strokeWidth={5} strokeLinecap="round" />
      <circle cx={954} cy={56} r={38} className="fill-voice" />
      <path d="M954 34a8 8 0 0 1 8 8v12a8 8 0 0 1-16 0V42a8 8 0 0 1 8-8zM936 53a18 18 0 0 0 36 0M954 71v8" className="fill-none stroke-white" strokeWidth={5} strokeLinecap="round" />

      {KEYS.map(({ letter, x, y }) => (
        <g key={letter}>
          <rect x={x} y={y} width={KEY.width} height={KEY.height} rx={14} className="fill-white" />
          <text x={x + KEY.width / 2} y={y + 68} textAnchor="middle" fontSize="48" className="fill-ink">
            {letter}
          </text>
        </g>
      ))}
      <path d={SWIPE} pathLength={1} className="trail fill-none stroke-voice" strokeWidth={16} strokeLinecap="round" strokeLinejoin="round" opacity={0.7} />
      <g className="fill-white">
        <rect x={0} y={484} width={238} height={96} rx={14} />
        <rect x={250} y={484} width={500} height={96} rx={14} />
        <rect x={762} y={484} width={238} height={96} rx={14} />
      </g>
      <g className="fill-ink" textAnchor="middle" fontSize="34">
        <text x={119} y={543}>123</text>
        <text x={500} y={543}>space</text>
        <text x={881} y={543}>return</text>
      </g>
    </svg>
  );
}
