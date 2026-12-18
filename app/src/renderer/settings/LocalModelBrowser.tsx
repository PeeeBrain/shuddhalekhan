import { useId, useMemo, useState } from 'react';
import { Search, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tag } from './ui/rows';
import { LOCAL_MODEL_INFO, LOCAL_MODEL_SOURCE, type LocalModelInfo } from '../../shared/local-models';
import { browseLocalModels, displayedGrade, type LocalModelQuery, type LocalModelSort } from './local-model-browser';
import type { ManagedLocalModelSnapshot } from '../../types/ipc';

type Entry = ManagedLocalModelSnapshot['catalog'][number];
const PAGE = 8;
const SORTS: Array<{ value: LocalModelSort; label: string }> = [
  { value: 'recommended', label: 'Recommended' },
  { value: 'accurate', label: 'Most accurate' },
  { value: 'fastest', label: 'Fastest' },
  { value: 'smallest', label: 'Smallest' },
];

/** A model's CPU files are usable: its own, or a previous release's still in place. */
const isInstalled = (entry: Entry | undefined) => entry?.cpu.state.kind === 'ready' || entry?.cpu.legacy?.inUse === true;

function formatSize(bytes: number): string {
  return bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(1)} GB` : `${Math.round(bytes / 1_000_000)} MB`;
}

/**
 * Every local model the app can run, searchable by name and filterable by language. Rows download, switch to,
 * and delete a model's CPU files; the selected model's processor and GPU files stay in the section above.
 */
export function LocalModelBrowser({ entries, selected, initialLanguage, busy, languageLabel, onDownload, onCancel, onUse, onDelete }: {
  entries: readonly Entry[];
  selected: string;
  /** The user's spoken language, when some model supports it. */
  initialLanguage: string;
  busy: ReadonlySet<string>;
  languageLabel: (code: string) => string;
  onDownload: (key: string) => void;
  onCancel: (key: string) => void;
  onUse: (key: string) => void;
  onDelete: (key: string) => void;
}) {
  const [query, setQuery] = useState<LocalModelQuery>({ search: '', language: initialLanguage, sort: 'recommended', downloadedOnly: false });
  const [shown, setShown] = useState(PAGE);
  const searchId = useId();
  const downloadedId = useId();
  const byKey = useMemo(() => new Map(entries.map(entry => [entry.key, entry])), [entries]);
  const installed = useMemo(() => new Set(entries.filter(isInstalled).map(entry => entry.key)), [entries]);
  const sizeOf = (model: LocalModelInfo) => model.downloadBytes ?? byKey.get(model.key)?.cpu.downloadBytes;
  const languages = useMemo(() => {
    const codes = [...new Set(LOCAL_MODEL_INFO.flatMap(model => model.languages))];
    // English and the app's own language list first, then everything else by name.
    return codes.sort((a, b) => Number(b === 'en') - Number(a === 'en') || languageLabel(a).localeCompare(languageLabel(b)));
  }, [languageLabel]);
  const models = browseLocalModels(LOCAL_MODEL_INFO, query, { installed, sizeOf });
  const update = (patch: Partial<LocalModelQuery>) => {
    setQuery(current => ({ ...current, ...patch }));
    setShown(PAGE);
  };

  return (
    <div className="space-y-3 pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <label htmlFor={searchId} className="sr-only">Search models</label>
          <Input id={searchId} type="search" value={query.search} placeholder="Search models" className="pl-8"
            onChange={event => update({ search: event.currentTarget.value })} />
        </div>
        <Select value={query.language} onValueChange={language => update({ language })}>
          <SelectTrigger className="h-9 w-44" aria-label="Language"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All languages</SelectItem>
            {languages.map(code => <SelectItem key={code} value={code}>{languageLabel(code)}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={query.sort} onValueChange={sort => update({ sort: sort as LocalModelSort })}>
          <SelectTrigger className="h-9 w-36" aria-label="Sort by"><SelectValue /></SelectTrigger>
          <SelectContent>
            {SORTS.map(sort => <SelectItem key={sort.value} value={sort.value}>{sort.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <label htmlFor={downloadedId} className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <input id={downloadedId} type="checkbox" className="accent-primary" checked={query.downloadedOnly}
            onChange={event => update({ downloadedOnly: event.currentTarget.checked })} />
          Downloaded only
        </label>
      </div>

      {models.length ? (
        <ul aria-label="Local speech models" className="divide-y divide-border/60 rounded-lg border border-border/60">
          {models.slice(0, shown).map(model => (
            <ModelRow key={model.key} model={model} entry={byKey.get(model.key)} size={sizeOf(model)}
              language={query.language} selected={model.key === selected} busy={busy.has(model.key)}
              languageLabel={languageLabel} onDownload={onDownload} onCancel={onCancel} onUse={onUse} onDelete={onDelete} />
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed border-border/60 px-3 py-6 text-center text-xs text-muted-foreground" role="status">
          No models match. {query.downloadedOnly ? 'Clear Downloaded only to see models you can download.' : 'Try another language or search.'}
        </p>
      )}
      {models.length > shown ? (
        <Button variant="ghost" size="sm" onClick={() => setShown(count => count + PAGE)}>
          Show {Math.min(PAGE, models.length - shown)} more of {models.length - shown}
        </Button>
      ) : null}
      <p className="text-xs leading-5 text-muted-foreground">
        Grades are word error rates and speeds are seconds per 30 seconds of speech on Handy&apos;s benchmark CPU, not your computer.
        Models come from {LOCAL_MODEL_SOURCE} and download from Hugging Face.
      </p>
    </div>
  );
}

function ModelRow({ model, entry, size, language, selected, busy, languageLabel, onDownload, onCancel, onUse, onDelete }: {
  model: LocalModelInfo;
  entry: Entry | undefined;
  size: number | undefined;
  language: string;
  selected: boolean;
  busy: boolean;
  languageLabel: (code: string) => string;
  onDownload: (key: string) => void;
  onCancel: (key: string) => void;
  onUse: (key: string) => void;
  onDelete: (key: string) => void;
}) {
  const nameId = useId();
  const state = entry?.cpu.state ?? { kind: 'missing' as const, modelId: model.key };
  const installed = isInstalled(entry);
  const grade = displayedGrade(model, language);
  const languages = model.languages.length <= 2
    ? model.languages.map(languageLabel).join(', ')
    : `${model.languages.length} languages${model.detectsLanguage ? ', detected automatically' : ''}`;
  const facts = [
    languages,
    grade ? `${model.languages.length > 1 ? `${languageLabel(grade.language)} ` : ''}grade ${grade.grade} (${grade.error.toFixed(1)}% errors)` : null,
    model.secondsPer30s ? `${model.secondsPer30s.cpu} s per 30 s` : null,
    model.maxSeconds ? `recordings up to ${model.maxSeconds < 120 ? `${model.maxSeconds} s` : `${Math.floor(model.maxSeconds / 60)} min`}` : null,
    size ? formatSize(size) : null,
  ].filter(Boolean).join(' · ');

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-3 py-3" aria-labelledby={nameId} aria-current={selected || undefined}>
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span id={nameId}>{model.name}</span>
          {model.key === 'parakeet' ? <Tag tone="info">Recommended</Tag> : null}
          {selected ? <Tag tone={installed ? 'success' : 'warning'}>{installed ? 'In use' : 'Selected, not downloaded'}</Tag>
            : installed ? <Tag>Downloaded</Tag> : null}
        </p>
        <p className="text-xs leading-5 text-muted-foreground">{model.description}</p>
        <p className="text-xs leading-5 text-muted-foreground">{facts}</p>
        {state.kind === 'downloading' ? (
          <div className="w-64 max-w-full space-y-1 pt-1">
            <Progress value={state.totalBytes > 0 ? state.downloadedBytes / state.totalBytes * 100 : 0} label={`${model.name} download`} />
            <p className="text-xs" role="status">
              Downloading… {state.totalBytes > 0 ? Math.round(state.downloadedBytes / state.totalBytes * 100) : 0}% of {formatSize(state.totalBytes)}
            </p>
          </div>
        ) : null}
        {state.kind === 'installing' ? <p className="text-xs" role="status">Verifying…</p> : null}
        {state.kind === 'error' ? <p className="text-xs text-destructive" role="alert">{state.message}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {state.kind === 'downloading' ? (
          <Button variant="ghost" size="sm" aria-label={`Cancel ${model.name} download`} onClick={() => onCancel(model.key)}>
            <X aria-hidden /> Cancel
          </Button>
        ) : state.kind === 'installing' || (selected && installed) ? null : installed ? (
          <>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => onUse(model.key)}>Use</Button>
            <ConfirmButton size="icon-sm" disabled={busy} aria-label={`Delete ${model.name}`}
              confirm={{
                title: `Delete ${model.name}?`,
                description: `Frees ${formatSize((entry?.cpu.state.kind === 'ready' ? entry.cpu.installedBytes : entry?.cpu.legacy?.installedBytes) ?? size ?? 0)}. Using it again means downloading it again.`,
                confirmLabel: 'Delete',
              }}
              onConfirm={() => onDelete(model.key)}><Trash2 aria-hidden /></ConfirmButton>
          </>
        ) : (
          <>
          {/* A built-in may run on GPU-only or pre-formatter files, which the CPU setup state does not count. */}
          {model.builtIn && !selected ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => onUse(model.key)}>Use</Button> : null}
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => onDownload(model.key)}>
            {state.kind === 'error' ? state.action === 'resume' ? 'Resume' : 'Retry' : 'Download'}
          </Button>
          </>
        )}
      </div>
    </li>
  );
}
