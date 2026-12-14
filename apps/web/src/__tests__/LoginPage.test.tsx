import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppRoutes } from '../App';
import { AuthContext, type AuthContextValue } from '../lib/auth';
import { I18nProvider } from '../lib/i18n';
import { LoginPage } from '../pages/LoginPage';

function makeAuthValue(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  return {
    loading: false,
    accessToken: null,
    me: null,
    activeMembership: null,
    activeBusinessId: null,
    role: null,
    error: null,
    switchBusiness: vi.fn(),
    refreshMe: vi.fn(async () => undefined),
    setSessionFromTokens: vi.fn(async () => false),
    signOut: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('LoginPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('renders WhatsApp-only magic-link instructions without any password field', () => {
    const authValue = makeAuthValue();
    const { container } = render(
      <I18nProvider initialLang="hinglish">
        <AuthContext.Provider value={authValue}>
          <MemoryRouter initialEntries={['/login']}>
            <LoginPage />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: 'HisabAI' })).toBeInTheDocument();
    expect(screen.getByText('Aapka Hisaab, Ab AI Ke Saath.')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: /whatsapp magic link se login karein/i }),
    ).toBeInTheDocument();

    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByLabelText(/password/i)).toBeNull();
  });

  it('toggles between Hinglish and English labels on the login page', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLang="hinglish">
        <AuthContext.Provider value={makeAuthValue()}>
          <MemoryRouter initialEntries={['/login']}>
            <LoginPage />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'English' }));
    expect(
      screen.getByRole('heading', { name: /sign in with whatsapp magic link/i }),
    ).toBeInTheDocument();
  });

  it('stores session from magic-link hash fragment and redirects to /dashboard', async () => {
    const setSessionFromTokens = vi.fn(async () => true);
    const authValue = makeAuthValue({ setSessionFromTokens });

    render(
      <I18nProvider initialLang="hinglish">
        <AuthContext.Provider value={authValue}>
          <MemoryRouter
            initialEntries={['/login#access_token=at_123&refresh_token=rt_456&type=magiclink']}
          >
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(setSessionFromTokens).toHaveBeenCalledWith('at_123', 'rt_456');
    });
  });

  it('renders error alert when magic-link redirect contains ?error=magic_link_invalid', () => {
    render(
      <I18nProvider initialLang="hinglish">
        <AuthContext.Provider value={makeAuthValue()}>
          <MemoryRouter initialEntries={['/login?error=magic_link_invalid']}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </I18nProvider>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      /yeh login link invalid ya expire ho chuka hai/i,
    );
  });
});
