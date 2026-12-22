import { REPO } from '@/lib/links';

const LINKS = [
  { href: '#agent', label: 'Agent Mode' },
  { href: '#models', label: 'Models' },
  { href: '#iphone', label: 'iPhone' },
  { href: '#download', label: 'Download' },
];

export function Header() {
  return (
    <header className="flex h-16 items-center justify-between gap-6 px-gutter font-medium">
      <a href="#top" className="flex items-center gap-2.5 text-xl font-bold">
        <img src="/icon.png" alt="" width={28} height={28} className="size-7" />
        Shuddhalekhan
      </a>
      <nav aria-label="Primary" className="flex gap-5 sm:gap-7">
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
