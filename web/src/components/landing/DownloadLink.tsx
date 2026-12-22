import type { ComponentProps, MouseEvent } from 'react';
import { REPO } from '@/lib/links';

const LATEST_RELEASE_API = 'https://api.github.com/repos/PeeeBrain/shuddhalekhan/releases/latest';

type Asset = { name: string; browser_download_url: string };

let latestAssets: Promise<Asset[]> | undefined;

async function fetchLatestAssets() {
  const response = await fetch(LATEST_RELEASE_API, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
  const release: { assets?: Asset[] } = await response.json();
  return release.assets ?? [];
}

function getLatestAssets() {
  latestAssets ??= fetchLatestAssets().catch(() => {
    latestAssets = undefined;
    return [];
  });
  return latestAssets;
}

type DownloadLinkProps = Omit<ComponentProps<'a'>, 'href' | 'onClick'> & { file: '.exe' | '.deb' | '.rpm' | '.ipa' };

/** Downloads the latest release's `file`. Opens the release page when GitHub doesn't answer in time or the click is modified. */
export function DownloadLink({ file, ...props }: DownloadLinkProps) {
  const releasePage = `${REPO}/releases/latest`;

  const handleClick = async (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const asset = (await getLatestAssets()).find(({ name }) => name.toLowerCase().endsWith(file));
    window.location.assign(asset?.browser_download_url ?? releasePage);
  };

  return <a href={releasePage} onClick={handleClick} {...props} />;
}
