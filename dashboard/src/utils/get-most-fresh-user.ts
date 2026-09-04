import useUser from '@app/zustand/user';

/** The signed-in user, from the persisted store. `_calledFrom` names the caller in a debugger. */
export function useMostFreshUser(_calledFrom: string) {
  return useUser((state) => state.user);
}
