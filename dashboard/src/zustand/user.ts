import { create } from 'zustand';
import { devtools, persist, createJSONStorage } from 'zustand/middleware';
import type { User } from '@app/types/user';

interface State {
  user: User | null;
}

interface Action {
  setUser: (user: User | null) => void;
}

/** The signed-in user, persisted to localStorage so a reload keeps the session on screen. */
const useUser = create<State & Action>()(
  devtools(
    persist(
      (set): State & Action => ({
        user: null,
        setUser: (user: User | null) => set({ user }),
      }),
      {
        name: 'i18nkeyless-zustand-user-store',
        version: 1,
        storage: createJSONStorage(() => window.localStorage),
      },
    ),
  ),
);

export default useUser;
