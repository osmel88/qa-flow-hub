import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderScreen } from '../test/render';
import { LinkedTestResult } from './LinkedTestResult';

describe('LinkedTestResult', () => {
  it('says the result is not available without implying it was never executed', () => {
    renderScreen(<LinkedTestResult row={{ lastResultAvailable: false, lastResult: null }} />);
    expect(screen.getByText('Result not available')).toBeInTheDocument();
    expect(screen.queryByText('Not executed yet')).not.toBeInTheDocument();
  });

  it('keeps "Not executed yet" when the member can read runs and there is no result', () => {
    renderScreen(<LinkedTestResult row={{ lastResultAvailable: true, lastResult: null }} />);
    expect(screen.getByText('Not executed yet')).toBeInTheDocument();
    expect(screen.queryByText('Result not available')).not.toBeInTheDocument();
  });

  it('shows the status, the run and the date of a visible result', () => {
    renderScreen(
      <LinkedTestResult
        row={{
          lastResultAvailable: true,
          lastResult: {
            status: 'failed',
            executedAt: '2026-12-21T10:00:00.000Z',
            testRunId: 'run_1',
            testRunName: 'First pass',
          },
        }}
      />,
    );
    expect(screen.getByText('failed')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'First pass' })).toHaveAttribute(
      'href',
      '/test-runs/run_1',
    );
    expect(screen.getByText(/2026/)).toBeInTheDocument();
    expect(screen.queryByText('Not executed yet')).not.toBeInTheDocument();
  });
});
