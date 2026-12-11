import { afterEach, describe, expect, it, mock } from 'bun:test';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfirmButton, ConfirmDialog } from '../confirm-dialog';

afterEach(cleanup);

const question = { title: 'Delete CPU files?', description: 'Frees 640 MB.', confirmLabel: 'Delete' };

describe('ConfirmDialog', () => {
  it('reports a confirm as a confirm, never also as a cancel', () => {
    const onConfirm = mock(() => {});
    const onCancel = mock(() => {});
    render(<ConfirmDialog open {...question} onConfirm={onConfirm} onCancel={onCancel} />);

    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete' }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });
});

describe('ConfirmButton', () => {
  it('hands focus back to the button after Cancel', async () => {
    render(<ConfirmButton confirm={question} onConfirm={() => {}}>Delete CPU files</ConfirmButton>);
    const button = screen.getByRole('button', { name: 'Delete CPU files' });
    button.focus();
    fireEvent.click(button);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  // A download that starts while "Delete CPU files?" is open must not leave a live Delete behind it.
  it('drops an open question when its button turns disabled, and does not reopen it', async () => {
    const onConfirm = mock(() => {});
    const { rerender } = render(<ConfirmButton confirm={question} onConfirm={onConfirm}>Delete CPU files</ConfirmButton>);
    fireEvent.click(screen.getByRole('button', { name: 'Delete CPU files' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    rerender(<ConfirmButton disabled confirm={question} onConfirm={onConfirm}>Delete CPU files</ConfirmButton>);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    rerender(<ConfirmButton confirm={question} onConfirm={onConfirm}>Delete CPU files</ConfirmButton>);

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
