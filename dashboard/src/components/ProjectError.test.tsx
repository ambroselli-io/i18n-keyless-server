import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import ProjectError from '@app/components/ProjectError';
import useUser from '@app/zustand/user';

describe('ProjectError', () => {
  beforeEach(() => {
    useUser.setState({ user: null });
  });

  it('renders nothing without an error', () => {
    const { container } = render(<ProjectError error={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows any other error as the API phrased it', () => {
    useUser.setState({ user: { email: 'me@example.com' } as never });
    render(<ProjectError error="Failed to load the languages." />);

    expect(screen.getByText('Failed to load the languages.')).toBeInTheDocument();
    expect(screen.queryByText(/signed in as/)).not.toBeInTheDocument();
  });

  it('names the signed-in account when the project is not linked to it', () => {
    useUser.setState({ user: { email: 'me@example.com' } as never });
    render(<ProjectError error="Project not found" />);

    expect(screen.getByText('Project not found')).toBeInTheDocument();
    const hint = screen.getByText(/signed in as/);
    expect(hint).toHaveTextContent('me@example.com');
    expect(hint).toHaveTextContent(/sign out and sign in with that one/);
  });

  it('keeps the bare message when nobody is signed in', () => {
    render(<ProjectError error="Project not found" />);

    expect(screen.getByText('Project not found')).toBeInTheDocument();
    expect(screen.queryByText(/signed in as/)).not.toBeInTheDocument();
  });
});
