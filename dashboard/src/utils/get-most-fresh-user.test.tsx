import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import useUser from '@app/zustand/user';
import { useMostFreshUser } from '@app/utils/get-most-fresh-user';

describe('useMostFreshUser', () => {
  it('reads the signed-in user from the store', () => {
    useUser.setState({ user: { email: 'dev@example.com', is_admin: true } });
    const { result } = renderHook(() => useMostFreshUser('test'));
    expect(result.current).toEqual({ email: 'dev@example.com', is_admin: true });
  });

  it('is null when nobody is signed in', () => {
    const { result } = renderHook(() => useMostFreshUser('test'));
    expect(result.current).toBeNull();
  });
});
