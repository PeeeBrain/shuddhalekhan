/* The Roman line is what packages/shared/src/romanize.ts writes for the native one. */
const SCRIPTS = [
  { name: 'Native', lang: 'mr', text: 'उद्या डेमो आहे का?' },
  { name: 'Code-mixed', note: 'with Sarvam', lang: 'mr', text: 'उद्या demo आहे का?' },
  { name: 'Roman', lang: 'mr-Latn', text: 'udya demo ahe ka?' },
];

export function Scripts() {
  return (
    <section className="grid items-center gap-x-12 gap-y-8 bg-tint px-gutter py-14 lg:grid-cols-12 lg:py-20">
      <div className="lg:col-span-5">
        <h2>Three ways to write Hindi and Marathi</h2>
        <p className="mt-4 max-w-[42ch] text-soft">
          Pick an output script and everything you dictate comes out that way. This is “Is there a demo tomorrow?” in Marathi.
        </p>
      </div>
      <dl className="space-y-4 lg:col-span-7 lg:space-y-1">
        {SCRIPTS.map(({ name, note, lang, text }) => (
          <div key={name} className="items-baseline gap-x-6 lg:grid lg:grid-cols-[7rem_1fr]">
            <dt className="font-semibold">
              {name} {note && <span className="font-normal text-soft lg:block">{note}</span>}
            </dt>
            <dd lang={lang} className="text-[clamp(1.875rem,8.4vw,3rem)] leading-[1.45] font-medium whitespace-nowrap text-voice lg:text-[clamp(2.75rem,4.6vw,5.5rem)]">
              {text}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
