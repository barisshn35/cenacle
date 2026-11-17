// SPDX-License-Identifier: AGPL-3.0-only
// Shared by the token forms of Settings (assistants, API tokens).
import { toast } from 'sonner';

export const selectClass =
  'min-h-target h-8 w-full rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50';

/** Copies a secret, or selects it in its field when the clipboard is not available. */
export function copy(text: string, done: string, fallbackId: string) {
  navigator.clipboard.writeText(text).then(
    () => toast.success(done),
    () => (document.getElementById(fallbackId) as HTMLInputElement | null)?.select(),
  );
}
