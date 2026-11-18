// SPDX-License-Identifier: AGPL-3.0-only
import { create } from 'zustand';

/**
 * Whether the system console is open (instance administrators), and the
 * section it opens at ("overview" unless asked otherwise).
 */
export const useSystemConsole = create<{
  open: boolean;
  section: string | null;
  setOpen: (open: boolean) => void;
  /** Opens the console at a section. */
  show: (section: string) => void;
}>()((set) => ({
  open: false,
  section: null,
  setOpen: (open) => set({ open, section: null }),
  show: (section) => set({ open: true, section }),
}));
