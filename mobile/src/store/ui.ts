import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

/**
 * Client-side UI state.
 *
 * `activeStoreId` mirrors the web app's store switcher: bearer clients have no
 * `bms_store` cookie, so every store-aware query passes this selector
 * explicitly. `null` means "use the session default (primary store)".
 */
type UiState = {
  activeStoreId: string | null;
  setActiveStore: (storeId: string | null) => void;
  /** Bumped to force list screens to re-read after a mutation elsewhere. */
  ordersInvalidationNonce: number;
  bumpOrdersInvalidation: () => void;
};

export const useUi = create<UiState>()(
  persist(
    (set) => ({
      activeStoreId: null,
      setActiveStore: (activeStoreId) => set({ activeStoreId }),
      ordersInvalidationNonce: 0,
      bumpOrdersInvalidation: () => set((state) => ({ ordersInvalidationNonce: state.ordersInvalidationNonce + 1 })),
    }),
    {
      name: 'roms.ui',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({ activeStoreId: state.activeStoreId }),
    },
  ),
);
