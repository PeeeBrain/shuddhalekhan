import { useEffect, useRef, useState } from 'react';

/* Logos from svgl.app (light variants), saved under public/logos. */
type Model = { name: string; logo?: string };

const ROWS: { use: string; seconds: number; reverse?: boolean; models: Model[] }[] = [
  {
    use: 'Speech, on your computer',
    seconds: 70,
    models: [
      { name: 'Parakeet', logo: 'nvidia' },
      { name: 'Whisper', logo: 'openai' },
      { name: 'Qwen3-ASR', logo: 'qwen' },
      { name: 'Voxtral', logo: 'mistral' },
      { name: 'Granite', logo: 'ibm' },
      { name: 'Cohere Transcribe', logo: 'cohere' },
      { name: 'Canary', logo: 'nvidia' },
      { name: 'Moonshine' },
      { name: 'SenseVoice' },
      { name: 'GigaAM' },
    ],
  },
  {
    use: 'Speech, from a provider',
    seconds: 60,
    reverse: true,
    models: [
      { name: 'OpenAI', logo: 'openai' },
      { name: 'Sarvam' },
      { name: 'Azure Speech', logo: 'azure' },
      { name: 'Google Cloud', logo: 'google-cloud' },
      { name: 'NVIDIA NIM', logo: 'nvidia' },
      { name: 'whisper.cpp server' },
      { name: 'WhisperLiveKit' },
      { name: 'Any OpenAI-compatible endpoint' },
    ],
  },
  {
    use: 'Agent Mode',
    seconds: 50,
    models: [
      { name: 'Sign in with ChatGPT', logo: 'openai' },
      { name: 'OpenAI API', logo: 'openai' },
      { name: 'Azure OpenAI', logo: 'azure' },
      { name: 'OpenRouter', logo: 'openrouter' },
      { name: 'Ollama', logo: 'ollama' },
      { name: 'Any OpenAI-compatible endpoint' },
    ],
  },
];

export function Models() {
  const ref = useRef<HTMLElement>(null);
  const [inView, setInView] = useState(false);
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setInView(entry!.isIntersecting));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);

  return (
    <section id="models" ref={ref} className="py-14 lg:py-20">
      <div className="grid items-end gap-x-12 gap-y-4 px-gutter lg:grid-cols-12">
        <h2 className="lg:col-span-7">Bring your own models</h2>
        <p className="max-w-[44ch] text-xl text-soft lg:col-span-5">
          Download any of 55 speech models and dictate offline, or use a provider you already pay for. No account and no telemetry.
        </p>
      </div>
      <dl className="mt-8 lg:mt-10">
        {ROWS.map(({ use, seconds, reverse, models }) => (
          <div key={use} className="pb-5">
            <dt className="px-gutter text-soft">{use}</dt>
            <dd className="marquee mt-1 overflow-hidden" data-paused={stopped || !inView}>
              <div className="marquee-track flex w-max" data-reverse={reverse} style={{ '--duration': `${seconds}s` } as React.CSSProperties}>
                {[0, 1].map((copy) => (
                  <ul key={copy} aria-hidden={copy === 1} className="flex shrink-0 items-center gap-x-14 pr-14">
                    {models.map(({ name, logo }) => (
                      <li key={name} className="flex items-center gap-4 text-[clamp(1.75rem,1.2rem+2.1vw,3.25rem)] leading-[1.25] font-semibold whitespace-nowrap">
                        {logo && <img src={`/logos/${logo}.svg`} alt="" className="h-[0.85em] w-auto max-w-[1.6em] -translate-y-[0.08em] object-contain" />}
                        {name}
                      </li>
                    ))}
                  </ul>
                ))}
              </div>
            </dd>
          </div>
        ))}
      </dl>
      <button type="button" onClick={() => setStopped(!stopped)} className="link mx-gutter font-medium motion-reduce:hidden">
        {stopped ? 'Resume scrolling' : 'Pause scrolling'}
      </button>
    </section>
  );
}
