import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { optionalLocalStorage } from '@/services/storage/optionalStorage';
import type { WorkspaceLayout } from '@/types';
import { STORAGE_KEY_WORKSPACE_LAYOUT } from '@/utils/constants';

interface WorkspaceState {
  layout: WorkspaceLayout;
  setLayout: (layout: WorkspaceLayout) => void;
  initializeLayout: () => () => void;
}

export const normalizeWorkspaceLayout = (_value: unknown): WorkspaceLayout => {
  return 'tower';
};

const applyLayout = (layout: WorkspaceLayout) => {
  document.documentElement.setAttribute('data-layout', layout);
};

export const useWorkspaceStore = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      layout: 'tower',
      setLayout: (layout) => {
        const normalized = normalizeWorkspaceLayout(layout);
        applyLayout(normalized);
        set({ layout: normalized });
      },
      initializeLayout: () => {
        get().setLayout(normalizeWorkspaceLayout(get().layout));
        return () => {};
      },
    }),
    {
      name: STORAGE_KEY_WORKSPACE_LAYOUT,
      storage: createJSONStorage(() => optionalLocalStorage),
      version: 2,
      migrate: (persistedState) => {
        const state = (persistedState ?? {}) as Partial<WorkspaceState> & { layout?: unknown };
        return { ...state, layout: normalizeWorkspaceLayout(state.layout) };
      },
    }
  )
);
