import { create } from "zustand";

const MAX_CALIBRATION_LOGS = 2000;

export interface CalibrationProgressState {
  calBusy: boolean;
  progressPct: number;
  progressDetail: string;
  logs: string[];
  setCalBusy: (busy: boolean) => void;
  setProgress: (pct: number, detail: string) => void;
  appendLog: (line: string) => void;
  clearLogs: () => void;
  resetProgress: () => void;
}

export const useCalibrationStore = create<CalibrationProgressState>((set) => ({
  calBusy: false,
  progressPct: 0,
  progressDetail: "",
  logs: [],
  setCalBusy: (calBusy) => set({ calBusy }),
  setProgress: (progressPct, progressDetail) => set({ progressPct, progressDetail }),
  appendLog: (line) =>
    set((state) => {
      const next = state.logs.length >= MAX_CALIBRATION_LOGS
        ? [...state.logs.slice(state.logs.length - MAX_CALIBRATION_LOGS + 1), line]
        : [...state.logs, line];
      return { logs: next };
    }),
  clearLogs: () => set({ logs: [] }),
  resetProgress: () => set({ progressPct: 0, progressDetail: "" }),
}));
