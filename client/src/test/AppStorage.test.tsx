import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('sample agreements when browser storage is full', () => {
  it('shows an alert that says changes last for this page only and how to make room', async () => {
    vi.stubEnv('VITE_DEMO_MODE', 'true');
    vi.resetModules();
    // The probe write in the demo adapter succeeds; the seed write is the one that fails.
    let writes = 0;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      writes += 1;
      if (writes > 1) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    const { default: App } = await import('../App.js');
    render(<App />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Browser storage is full');
    expect(alert).toHaveTextContent('kept for this page only');
    expect(alert).toHaveTextContent('Free up space');
    // The sample agreements still show: the failed write loses nothing in memory.
    expect((await screen.findAllByText('Master Services Agreement')).length).toBeGreaterThan(0);
  });
});
