import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminAppRoutes } from '../App';
import { AdminAuthContext, type AdminAuthContextValue } from '../lib/auth';

function makeAdminAuth(overrides: Partial<AdminAuthContextValue> = {}): AdminAuthContextValue {
  return {
    loading: false,
    accessToken: null,
    admin: null,
    userEmail: null,
    mfaStage: 'signed_out',
    pendingFactorId: null,
    error: null,
    signInWithPassword: vi.fn(async () => undefined),
    startTotpEnrollment: vi.fn(async () => ({
      factorId: 'factor-1',
      qrCode:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      secret: 'JBSWY3DPEHPK3PXP',
      uri: 'otpauth://totp/HisabAI',
    })),
    verifyTotpCode: vi.fn(async () => undefined),
    signOut: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('Admin Login & Mandatory TOTP MFA Gate', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('blocks access to protected admin console when MFA stage is needs_verify (aal1)', async () => {
    render(
      <AdminAuthContext.Provider
        value={makeAdminAuth({
          accessToken: 'aal1-token',
          userEmail: 'admin@hisabai.com',
          mfaStage: 'needs_verify',
          pendingFactorId: 'factor-totp-1',
        })}
      >
        <MemoryRouter initialEntries={['/']}>
          <AdminAppRoutes />
        </MemoryRouter>
      </AdminAuthContext.Provider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/6-digit totp code/i)).toBeInTheDocument();
    });
    expect(screen.queryByRole('heading', { name: /platform overview/i })).toBeNull();
  });

  it('submits TOTP 6-digit verification code and unlocks console when verified', async () => {
    const user = userEvent.setup();
    const verifyTotpCode = vi.fn(async () => undefined);

    render(
      <AdminAuthContext.Provider
        value={makeAdminAuth({
          accessToken: 'aal1-token',
          userEmail: 'admin@hisabai.com',
          mfaStage: 'needs_verify',
          pendingFactorId: 'factor-totp-1',
          verifyTotpCode,
        })}
      >
        <MemoryRouter initialEntries={['/login']}>
          <AdminAppRoutes />
        </MemoryRouter>
      </AdminAuthContext.Provider>,
    );

    await user.type(screen.getByLabelText(/6-digit totp code/i), '123456');
    await user.click(screen.getByRole('button', { name: /verify mfa & enter console/i }));

    await waitFor(() => {
      expect(verifyTotpCode).toHaveBeenCalledWith('factor-totp-1', '123456');
    });
  });

  it('shows enrollment flow when admin has no TOTP factor enrolled yet', async () => {
    const user = userEvent.setup();
    const startTotpEnrollment = vi.fn(async () => ({
      factorId: 'factor-new',
      qrCode:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      secret: 'JBSWY3DPEHPK3PXP',
      uri: 'otpauth://totp/HisabAI',
    }));

    render(
      <AdminAuthContext.Provider
        value={makeAdminAuth({
          accessToken: 'aal1-token',
          userEmail: 'admin@hisabai.com',
          mfaStage: 'needs_enroll',
          startTotpEnrollment,
        })}
      >
        <MemoryRouter initialEntries={['/login']}>
          <AdminAppRoutes />
        </MemoryRouter>
      </AdminAuthContext.Provider>,
    );

    await user.click(screen.getByRole('button', { name: /enroll totp authenticator/i }));

    await waitFor(() => {
      expect(screen.getByText('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
      expect(screen.getByLabelText(/6-digit totp code/i)).toBeInTheDocument();
    });
  });
});
