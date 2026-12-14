import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from '../App';
import { DashboardPage } from '../pages/DashboardPage';

describe('DashboardPage', () => {
  it('renders the placeholder dashboard shell and link back to login', () => {
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <DashboardPage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: /dashboard — coming soon/i })).toBeInTheDocument();
    expect(screen.getByText('Daily Khata Summary')).toBeInTheDocument();
    expect(screen.getByText('WhatsApp Ledger Sync')).toBeInTheDocument();
    expect(screen.getByText('Dairy & Shop Insights')).toBeInTheDocument();

    const loginLink = screen.getByRole('link', { name: /back to login/i });
    expect(loginLink).toHaveAttribute('href', '/login');
  });

  it('navigates back to /login from /dashboard', async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <AppRoutes />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('link', { name: /back to login/i }));

    expect(screen.getByRole('button', { name: /send magic link/i })).toBeInTheDocument();
  });

  it('redirects / to /login', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <AppRoutes />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: /send magic link/i })).toBeInTheDocument();
  });

  it('redirects unknown routes to /login', () => {
    render(
      <MemoryRouter initialEntries={['/does-not-exist']}>
        <AppRoutes />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: /send magic link/i })).toBeInTheDocument();
  });
});
