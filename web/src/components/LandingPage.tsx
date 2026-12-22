import { Agent } from '@/components/landing/Agent';
import { Download } from '@/components/landing/Download';
import { Header } from '@/components/landing/Header';
import { Hero } from '@/components/landing/Hero';
import { Iphone } from '@/components/landing/Iphone';
import { Models } from '@/components/landing/Models';
import { Scripts } from '@/components/landing/Scripts';

export function LandingPage() {
  return (
    <div id="top" className="overflow-x-clip">
      <Header />
      <main>
        <Hero />
        <Scripts />
        <Models />
        <Agent />
        <Iphone />
      </main>
      <Download />
    </div>
  );
}
