import { create } from "zustand";

export interface UiShellState {
  frontendReadyNotified: boolean;
  markFrontendReady: () => void;
}

export const useUiStore = create<UiShellState>((set) => ({
  frontendReadyNotified: false,
  markFrontendReady: () => set({ frontendReadyNotified: true }),
}));
