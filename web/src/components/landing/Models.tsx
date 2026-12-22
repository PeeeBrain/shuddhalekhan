import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from '@/lib/voice';

/* Logos from svgl.app (light variants), saved under public/logos. */
type Model = { name: string; logo?: string };

const ROWS: { use: string; seconds: number; reverse?: boolean; models: Model[] }[] = [
  {
    use: 'Local speech',
    seconds: 50,
    models: [
      { name: 'Parakeet', logo: 'nvidia' },
      { name: 'Whisper', logo: 'openai' },
      { name: 'Qwen3-ASR', logo: 'qwen' },
      { name: 'Voxtral', logo: 'mistral' },
      { name: 'Granite', logo: 'ibm' },
      { name: 'Cohere Transcribe', logo: 'cohere' },
    ],
  },
  {
    use: 'Cloud speech',
    seconds: 42,
    reverse: true,
    models: [
      { name: 'OpenAI', logo: 'openai' },
      { name: 'Sarvam' },
      { name: 'Azure Speech', logo: 'azure' },
      { name: 'Google Cloud', logo: 'google-cloud' },
      { name: 'NVIDIA NIM', logo: 'nvidia' },
    ],
  },
  {
    use: 'Agent Mode',
    seconds: 36,
    models: [
      { name: 'ChatGPT', logo: 'openai' },
      { name: 'Azure OpenAI', logo: 'azure' },
      { name: 'OpenRouter', logo: 'openrouter' },
      { name: 'Ollama', logo: 'ollama' },
    ],
  },
];

const NAME = 'text-[clamp(1.375rem,1.1rem+1.1vw,2.125rem)] leading-[1.35] font-medium whitespace-nowrap';

export function Models() {
  const ref = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(false);
  const [paused, setPaused] = useState(false);
  const reducedMotion = useReducedMotion();
  const stopped = paused || reducedMotion;

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setInView(entry!.isIntersecting));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);

  return (
    <section id="providers" ref={ref} className="py-14 lg:py-20">
      <div className="grid items-start gap-x-12 gap-y-4 px-gutter lg:grid-cols-12">
        <h2 className="lg:col-span-7">Bring your own models</h2>
        <div className="lg:col-span-5">
          <p className="max-w-[44ch] text-soft">
            Run speech offline, or use a provider you already pay for.
          </p>
          {!reducedMotion && (
            <button type="button" onClick={() => setPaused(!paused)} className="link mt-3">
              {paused ? 'Resume scrolling' : 'Pause scrolling'}
            </button>
          )}
        </div>
      </div>
      <dl className="mt-8 lg:mt-10">
        {ROWS.map(({ use, seconds, reverse, models }) => (
          <div key={use} className="pb-5 last:pb-0">
            <dt className="px-gutter text-soft">{use}</dt>
            <dd className="marquee mt-1 overflow-hidden" data-stopped={stopped} data-paused={!inView}>
              <div className="marquee-track flex w-max" data-reverse={reverse} style={{ '--duration': `${seconds}s` } as React.CSSProperties}>
                {[0, 1, 2, 3, 4].map((copy) => (
                  <ul key={copy} aria-hidden={copy > 0} className="flex shrink-0 items-center gap-x-12 pr-12">
                    {models.map(({ name, logo }) => (
                      <li key={name} className={`${NAME} flex items-center gap-3`}>
                        {logo && <img src={`/logos/${logo}.svg`} alt="" className="h-[0.85em] w-auto max-w-[1.6em] -translate-y-[0.08em] object-contain" />}
                        {name}
                      </li>
                    ))}
                    <li className={`${NAME} text-soft`}>and more</li>
                  </ul>
                ))}
              </div>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
