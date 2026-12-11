import { useId, useState } from 'react';
import type { AgentToolApprovalPolicy } from '@shuddhalekhan/shared/mcp';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Kbd, KbdGroup } from '@/components/ui/kbd';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Windows as WindowsIcon } from '@/components/ui/svgs/windows';

export type TagTone = 'neutral' | 'success' | 'warning' | 'error' | 'info' | 'agent';

interface TagProps {
  tone?: TagTone;
  className?: string;
  children: React.ReactNode;
}

const TAG_TONE_CLASS: Record<TagTone, string> = {
  neutral: 'text-muted-foreground',
  success: 'text-muted-foreground',
  warning: 'text-warning',
  error: 'text-destructive',
  info: 'text-primary',
  agent: 'text-agent-accent',
};

/** Inline status label. Only problems (warning, error) get a dot; a normal state reads as plain text. */
export function Tag({ tone = 'neutral', className, children }: TagProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium',
        TAG_TONE_CLASS[tone],
        className,
      )}
    >
      {tone === 'warning' || tone === 'error' ? (
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      ) : null}
      {children}
    </span>
  );
}

interface RowShellProps {
  children: React.ReactNode;
  className?: string;
}

function RowShell({ children, className }: RowShellProps) {
  return (
    <div className={cn('border-b border-border/50 py-3.5 last:border-b-0', className)}>
      {children}
    </div>
  );
}

/** Two-column row: label and help on the left, control on the right. */
const SPLIT_ROW = 'grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] sm:items-center sm:gap-8';

interface FieldErrorProps {
  id: string;
  error?: string;
}

function FieldError({ id, error }: FieldErrorProps) {
  if (!error) return null;
  return (
    <p id={id} role="alert" className="mt-2 rounded-md bg-destructive/10 px-2.5 py-2 text-xs leading-5 text-destructive break-words">
      {error}
    </p>
  );
}

interface ToggleRowProps {
  title: string;
  description?: string;
  checked: boolean;
  tone?: 'default' | 'agent';
  disabled?: boolean;
  errorId: string;
  error?: string;
  onChange: (checked: boolean) => void;
}

export function ToggleRow({
  title,
  description,
  checked,
  tone = 'default',
  disabled,
  errorId,
  error,
  onChange,
}: ToggleRowProps) {
  const descriptionId = useId();
  const describedBy = description
    ? [descriptionId, error ? errorId : null].filter(Boolean).join(' ')
    : error
      ? errorId
      : undefined;

  return (
    <RowShell className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
      <div className="max-w-xl space-y-0.5">
        <p className="text-sm font-medium">{title}</p>
        {description ? (
          <p id={descriptionId} className="text-xs leading-5 text-muted-foreground">
            {description}
          </p>
        ) : null}
        {errorId ? (
          <FieldError id={errorId} error={error} />
        ) : null}
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-label={title}
        aria-describedby={describedBy}
        aria-invalid={error ? true : undefined}
        className={
          tone === 'agent' && checked
            ? 'data-[state=checked]:bg-agent-accent data-[state=checked]:border-agent-accent/70'
            : ''
        }
      />
    </RowShell>
  );
}

interface SelectRowProps {
  label: string;
  description?: string;
  value: string;
  options: Array<{ value: string; label: string; disabled?: boolean }>;
  errorId: string;
  error?: string;
  onChange: (value: string) => void;
}

export function SelectRow({
  label,
  description,
  value,
  options,
  errorId,
  error,
  onChange,
}: SelectRowProps) {
  const labelId = useId();
  const descriptionId = useId();
  const describedBy = [description ? descriptionId : null, error ? errorId : null]
    .filter(Boolean)
    .join(' ') || undefined;
  return (
    <RowShell className={SPLIT_ROW}>
      <div className="min-w-0 space-y-0.5">
        <Label id={labelId} className="text-sm font-medium">
          {label}
        </Label>
        {description ? (
          <p id={descriptionId} className="text-xs leading-5 text-muted-foreground">
            {description}
          </p>
        ) : null}
        <FieldError id={errorId} error={error} />
      </div>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          className="h-9 w-full"
          aria-label={label}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem
              key={option.value || '__auto__'}
              value={option.value}
              disabled={option.disabled}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </RowShell>
  );
}

function blurOnEnter(event: React.KeyboardEvent<HTMLInputElement>): void {
  if (event.key === 'Enter') {
    event.preventDefault();
    event.currentTarget.blur();
  }
}

interface DraftTextRowProps {
  label: string;
  value: string;
  placeholder?: string;
  description?: string;
  warning?: string;
  errorId: string;
  error?: string;
  validate?: (value: string) => string | null;
  onCommit: (value: string) => void;
  clearError?: () => void;
}

export function DraftTextRow({
  label,
  value,
  placeholder,
  description,
  warning,
  errorId,
  error,
  validate,
  onCommit,
  clearError,
}: DraftTextRowProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const inputId = useId();
  const labelId = useId();
  const descriptionId = useId();
  const warningId = useId();
  const currentValue = draft ?? value;

  const runValidation = (candidate: string): boolean => {
    if (validate) {
      const message = validate(candidate);
      if (message) {
        setValidationError(message);
        return false;
      }
    }
    setValidationError(null);
    return true;
  };

  const commit = () => {
    const candidate = currentValue;
    if (candidate === value) {
      setDraft(null);
      return;
    }
    if (!runValidation(candidate)) {
      return;
    }
    onCommit(candidate);
    setDraft(null);
  };

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setDraft(event.target.value);
    if (validationError) setValidationError(null);
    clearError?.();
  };

  const showError = validationError ?? error;
  const describedBy = [
    description ? descriptionId : null,
    warning ? warningId : null,
    showError ? errorId : null,
  ].filter(Boolean).join(' ') || undefined;

  return (
    <RowShell className={SPLIT_ROW}>
      <div className="min-w-0 space-y-0.5">
        <Label id={labelId} htmlFor={inputId} className="text-sm font-medium">
          {label}
        </Label>
        {description ? (
          <p id={descriptionId} className="text-xs leading-5 text-muted-foreground">
            {description}
          </p>
        ) : null}
        {warning ? (
          <p id={warningId} className="text-xs leading-5 text-warning break-words">
            {warning}
          </p>
        ) : null}
        <FieldError id={errorId} error={showError ?? undefined} />
      </div>
      <Input
        id={inputId}
        className="h-9"
        value={currentValue}
        placeholder={placeholder}
        onChange={handleChange}
        onBlur={commit}
        onKeyDown={blurOnEnter}
        aria-labelledby={labelId}
        aria-invalid={showError ? true : undefined}
        aria-describedby={describedBy}
      />
    </RowShell>
  );
}

interface ReadOnlyRowProps {
  label: string;
  value: string;
  description?: string;
}

export function ReadOnlyRow({ label, value, description }: ReadOnlyRowProps) {
  const labelId = useId();
  const descriptionId = useId();

  return (
    <RowShell>
      <div
        role="group"
        aria-labelledby={labelId}
        aria-describedby={description ? descriptionId : undefined}
        className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="min-w-0 space-y-0.5">
          <span id={labelId} className="text-sm font-medium">
            {label}
          </span>
          {description ? (
            <p id={descriptionId} className="text-xs leading-5 text-muted-foreground">{description}</p>
          ) : null}
        </div>
        <span className="text-sm text-muted-foreground break-words sm:text-right">{value}</span>
      </div>
    </RowShell>
  );
}

/** The Ask / Allow / Disabled choice shared by MCP and Computer Use tools. */
export function ToolPolicySelect({ value, label, disabled, onChange }: {
  value: AgentToolApprovalPolicy;
  /** Names the tool for screen readers. */
  label: string;
  disabled?: boolean;
  onChange: (policy: AgentToolApprovalPolicy) => void;
}) {
  return (
    <Select value={value} disabled={disabled} onValueChange={(next) => onChange(next as AgentToolApprovalPolicy)}>
      <SelectTrigger aria-label={`Approval policy for ${label}`} className="h-8 w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="alwaysAsk">Always ask</SelectItem>
        <SelectItem value="alwaysAllow">Always allow</SelectItem>
        <SelectItem value="disabled">Disabled</SelectItem>
      </SelectContent>
    </Select>
  );
}

/** A shortcut as shadcn keycaps; `value` is a formatted binding such as "Ctrl + Shift + K". */
export function Keycaps({ value, label }: { value: string; label?: string }) {
  return (
    <KbdGroup role="img" aria-label={label ?? value} className="align-middle">
      {value.split(' + ').map((key) => (
        <Kbd key={key} className="text-foreground/80">
          {key === 'Win' ? <WindowsIcon aria-hidden="true" /> : key}
        </Kbd>
      ))}
    </KbdGroup>
  );
}

/** A row that opens another page: what it is, its state as a Tag, and a chevron. Use inside a SettingsCard. */
export function StatusRow({ id: rowId, label, detail, tone = 'neutral', status, onClick }: {
  /** Lets a page that this row opens hand focus back to it. */
  id?: string;
  label: string;
  detail?: string;
  tone?: TagTone;
  status?: string;
  onClick: () => void;
}) {
  const id = useId();
  // Named by its label alone; detail and state are read as the description.
  return (
    <button
      type="button"
      id={rowId}
      onClick={onClick}
      aria-labelledby={`${id}-label`}
      aria-describedby={[detail && `${id}-detail`, status && `${id}-status`].filter(Boolean).join(' ') || undefined}
      className="group flex w-full items-center gap-4 border-b border-border/50 py-3 text-left last:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="min-w-0 flex-1">
        <p id={`${id}-label`} className="text-sm font-medium">{label}</p>
        {detail ? <p id={`${id}-detail`} className="truncate text-xs text-muted-foreground">{detail}</p> : null}
      </div>
      {status ? <span id={`${id}-status`}><Tag tone={tone}>{status}</Tag></span> : null}
      <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-opacity group-hover:text-foreground" />
    </button>
  );
}
