import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from '../App';
import { LoginPage } from '../pages/LoginPage';

describe('LoginPage', () => {
  it('renders HisabAI branding, tagline, and magic-link-only form without any password field', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'HisabAI' })).toBeInTheDocument();
    expect(screen.getByText('Aapka Hisaab, Ab AI Ke Saath.')).toBeInTheDocument();

    const emailInput = screen.getByLabelText(/email address/i);
    expect(emailInput).toBeInTheDocument();
    expect(emailInput).toHaveAttribute('type', 'email');
    expect(screen.getByRole('button', { name: /send magic link/i })).toBeInTheDocument();

    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(screen.queryByLabelText(/password/i)).toBeNull();
  });

  it('shows a validation error for an invalid email via MagicLinkLoginSchema', async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>,
    );

    const emailInput = screen.getByLabelText(/email address/i);
    await user.type(emailInput, 'not-an-email');
    await user.click(screen.getByRole('button', { name: /send magic link/i }));

    expect(screen.getByRole('alert')).toHaveTextContent('Please enter a valid email address');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows placeholder confirmation state when a valid email is submitted', async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>,
    );

    const emailInput = screen.getByLabelText(/email address/i);
    await user.type(emailInput, '  owner@kirana.in  ');
    await user.click(screen.getByRole('button', { name: /send magic link/i }));

    expect(screen.queryByRole('alert')).toBeNull();
    const confirmation = screen.getByRole('status');
    expect(confirmation).toHaveTextContent(/magic link placeholder ready/i);
    expect(confirmation).toHaveTextContent('owner@kirana.in');
  });

  it('navigates to /dashboard when clicking the dashboard link', async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/login']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('link', { name: /preview dashboard/i }));

    expect(screen.getByRole('heading', { name: /dashboard — coming soon/i })).toBeInTheDocument();
  });
});
