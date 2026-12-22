import type { ReactNode } from 'react';
import { Word } from '@/components/brand/Word';
import { DownloadLink } from '@/components/landing/DownloadLink';
import { REPO } from '@/lib/links';

const FOOTER_LINKS = [
  { href: `${REPO}/releases`, label: 'Releases' },
  { href: `${REPO}/issues`, label: 'Report an issue' },
  { href: REPO, label: 'Source on GitHub' },
  { href: `${REPO}/blob/main/LICENSE`, label: 'MIT License' },
];

export function Download() {
  return (
    <footer id="download" className="bg-voice pt-10 text-white [--focus:white] lg:pt-20">
      <h2 className="px-gutter">Download</h2>
      <dl className="mt-6 lg:mt-10">
        <Platform name="Windows" note="Windows 10 and 11, x64">
          <File file=".exe">Installer</File>
        </Platform>
        <Platform name="Linux" note="On X11 it types into your app. On Wayland you copy the text yourself, except on KDE, which has an opt-in paste test.">
          <File file=".deb">Ubuntu, Debian</File>
          <File file=".rpm">Fedora, RHEL</File>
        </Platform>
        <Platform
          name="iPhone"
          note={
            <>
              iOS 17 or later. Sign the IPA with{' '}
              <a className="link" href={`${REPO}/blob/main/mobile/README.md#install-with-iloader`}>
                iLoader or Sideloadly
              </a>
              .
            </>
          }
        >
          <File file=".ipa">Unsigned IPA</File>
        </Platform>
      </dl>

      <div className="flex flex-wrap items-end justify-between gap-x-12 gap-y-6 mx-gutter border-t border-white/25 pt-8 pb-8">
        <div className="flex max-w-full flex-wrap items-end gap-x-5 gap-y-3">
          <Word className="w-[min(100%,13rem)]" />
          <p className="max-w-[24ch]">Shuddhalekhan is Marathi for “correct writing”.</p>
        </div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-7 gap-y-2">
          {FOOTER_LINKS.map(({ href, label }) => (
            <a key={label} href={href} className="link">
              {label}
            </a>
          ))}
        </nav>
      </div>
    </footer>
  );
}

function Platform({ name, note, children }: { name: string; note: ReactNode; children: ReactNode }) {
  return (
    <div className="grid items-baseline gap-x-12 gap-y-3 mx-gutter border-t border-white/25 pt-4 pb-3.5 lg:pt-5 lg:pb-4 lg:grid-cols-12">
      <dt className="text-[clamp(1.5rem,1.2rem+0.9vw,2rem)] leading-tight font-medium lg:col-span-3">{name}</dt>
      <dd className="max-w-[46ch] text-pretty lg:col-span-4">{note}</dd>
      <dd className="flex flex-wrap gap-3 lg:col-span-5 lg:justify-end">{children}</dd>
    </div>
  );
}

function File({ file, children }: { file: '.exe' | '.deb' | '.rpm' | '.ipa'; children: ReactNode }) {
  return (
    <DownloadLink file={file} className="inline-flex min-h-11 items-center gap-1 bg-white px-4 pt-0.5 font-semibold text-voice hover:bg-ink hover:text-white">
      {children}
      <span className="font-normal">{file}</span>
    </DownloadLink>
  );
}
