import { create } from 'zustand';

export interface AppSurfaceRef {
  extensionId: string;
  id: string;
}

interface AppExtensionUiStore {
  activePanel: AppSurfaceRef | null;
  openPanel: (ref: AppSurfaceRef) => void;
  closePanel: () => void;
  resetForRuntimeSwitch: () => void;
}

const createAppExtensionUiStore = () => create<AppExtensionUiStore>()((set) => ({
  activePanel: null,
  openPanel: (ref) => set((state) => (
    state.activePanel?.extensionId === ref.extensionId && state.activePanel.id === ref.id
      ? state
      : { activePanel: { ...ref } }
  )),
  closePanel: () => set((state) => (state.activePanel ? { activePanel: null } : state)),
  resetForRuntimeSwitch: () => set({ activePanel: null }),
}));

export const useAppExtensionUiStore = createAppExtensionUiStore();
