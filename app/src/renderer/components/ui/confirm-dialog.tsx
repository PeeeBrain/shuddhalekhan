import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  confirmVariant?: 'destructive' | 'default' | 'secondary';
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Controlled confirmation: `open` is the parent's, and only the parent closes it. Confirm calls
 * `onConfirm`; Cancel and Escape call `onCancel`. Focus starts on Cancel, and a click outside does
 * nothing, so a stray click never confirms or dismisses.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  confirmVariant = 'destructive',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  // The dialog has no Radix trigger, so it hands focus back to whatever opened it.
  const opener = useRef<HTMLElement | null>(null);
  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) onCancel(); }}>
      <AlertDialogContent
        className="sm:max-w-md"
        onOpenAutoFocus={() => { opener.current = document.activeElement as HTMLElement | null; }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener.current?.focus();
          opener.current = null;
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="text-base">{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-[13px] leading-5">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel size="sm">Cancel</AlertDialogCancel>
          <AlertDialogAction
            size="sm"
            variant={confirmVariant}
            onClick={(event) => {
              // Radix would close the dialog itself, which onOpenChange can't tell from a cancel.
              event.preventDefault();
              onConfirm();
            }}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

interface ConfirmButtonProps extends Omit<ComponentProps<typeof Button>, 'onClick'> {
  /** What the dialog asks before `onConfirm` runs. */
  confirm: { title: string; description: ReactNode; confirmLabel: string };
  onConfirm: () => void;
}

/** A delete or remove button that always asks first. Red, so it never reads as a neutral action. */
export function ConfirmButton({ confirm, onConfirm, variant = 'ghost-destructive', size = 'sm', ...props }: ConfirmButtonProps) {
  const [open, setOpen] = useState(false);
  // A button that turns disabled (a download starts, the item changes) drops its question, so a
  // stale confirm can't run and the dialog doesn't reappear once it's enabled again.
  if (open && props.disabled) setOpen(false);
  return (
    <>
      <Button type="button" variant={variant} size={size} {...props} onClick={() => setOpen(true)} />
      <ConfirmDialog
        open={open}
        title={confirm.title}
        description={confirm.description}
        confirmLabel={confirm.confirmLabel}
        onConfirm={() => {
          setOpen(false);
          onConfirm();
        }}
        onCancel={() => setOpen(false)}
      />
    </>
  );
}
