import { REPO } from '@/lib/links';

const LINKS = [
  { href: '#agent', label: 'Agent Mode' },
  { href: '#models', label: 'Models' },
  { href: '#iphone', label: 'iPhone' },
  { href: '#download', label: 'Download' },
];

export function Header() {
  return (
    <header className="flex min-h-16 flex-wrap items-center justify-between gap-x-6 px-gutter">
      <a href="#top" className="flex min-w-0 flex-wrap items-center gap-x-2.5 text-lg font-semibold">
        <img src="/icon.png" alt="" width={28} height={28} className="size-7" />
        Shuddhalekhan
      </a>
      <nav aria-label="Primary" className="flex flex-wrap gap-x-5 sm:gap-x-7">
        {LINKS.map(({ href, label }) => (
          <a key={href} href={href} className={`hover:text-voice ${href === '#download' ? '' : 'max-md:hidden'}`}>
            {label}
          </a>
        ))}
        <a href={REPO} className="hover:text-voice max-sm:hidden">
          GitHub
        </a>
      </nav>
    </header>
  );
}
