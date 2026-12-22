const SCRIPTS = [
  { name: 'Native', lang: 'mr', text: 'उद्या मीटिंग आहे का?' },
  { name: 'Code-mixed', note: 'with Sarvam', lang: 'mr', text: 'उद्या meeting आहे का?' },
  { name: 'Roman', lang: 'mr-Latn', text: 'udya miting ahe ka?' },
];

export function Scripts() {
  return (
    <section className="bg-voice px-gutter pt-14 pb-10 text-white lg:pt-20 lg:pb-10">
      <div className="grid items-end gap-x-12 gap-y-4 lg:grid-cols-12">
        <h2 className="lg:col-span-7">Three ways to write Hindi and Marathi</h2>
        <p className="max-w-[40ch] text-xl lg:col-span-5">
          Pick an output script and everything you dictate comes out that way. This is “Is there a meeting tomorrow?” in Marathi.
        </p>
      </div>
      <dl className="mt-8 lg:mt-12">
        {SCRIPTS.map(({ name, note, lang, text }) => (
          <div key={name} className="grid items-baseline gap-x-12 max-lg:pb-4 lg:grid-cols-12">
            <dt className="text-xl font-semibold lg:col-span-2">
              {name} {note && <span className="font-normal lg:block">{note}</span>}
            </dt>
            <dd lang={lang} className="text-[9.8vw] lg:text-[min(8.4vw,8.5rem)] leading-[1.35] font-semibold whitespace-nowrap lg:col-span-10">
              {text}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
