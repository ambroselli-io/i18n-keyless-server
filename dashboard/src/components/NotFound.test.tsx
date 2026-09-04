import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import NotFound from '@app/components/NotFound';
import { renderRoute } from '@app/__tests__/helpers/render';

describe('NotFound', () => {
  it('says what happened and offers a way back', async () => {
    await renderRoute(<NotFound />, { url: '/nope' });

    expect(screen.getByRole('heading', { name: /page not found/i })).toBeInTheDocument();
    expect(screen.getByText(/error 404/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to the home page/i })).toHaveAttribute('href', '/');
  });
});
