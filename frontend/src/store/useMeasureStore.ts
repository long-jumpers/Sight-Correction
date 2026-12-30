import { create } from "zustand";

export interface TransientPointerState {
  zoomLabel: string;
  setZoomLabel: (label: string) => void;
}

/** High-frequency UI readout slice isolated from root App re-renders. */
export const useMeasureStore = create<TransientPointerState>((set) => ({
  zoomLabel: "100%",
  setZoomLabel: (zoomLabel) =>
    set((state) => (state.zoomLabel === zoomLabel ? state : { zoomLabel })),
}));
