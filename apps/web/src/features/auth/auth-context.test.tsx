import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '@/features/auth/auth-context';

vi.mock('@/config/env', () => ({
  webEnv: {
    VITE_API_BASE_URL: '/api',
    VITE_DISABLE_AUTH: true,
  },
}));

function Probe() {
  const { user, authDisabled } = useAuth();
  return (
    <span>
      {authDisabled ? 'disabled' : 'enabled'}-{user?.email}
    </span>
  );
}

describe('AuthProvider', () => {
  it('provides dev user when auth is disabled', () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    expect(screen.getByText(/disabled-dev@specagentify.local/)).toBeInTheDocument();
  });
});
