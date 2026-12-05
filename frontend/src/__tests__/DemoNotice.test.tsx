import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { DemoNotice } from '@/demo/DemoNotice';
import { DEMO_MESSAGE, reportDemoUnsupported } from '@/demo/demoMode';

describe('DemoNotice', () => {
  it('says the page shows sample data and links to the repository', () => {
    render(<DemoNotice />);
    expect(screen.getByRole('note')).toHaveTextContent(/sample data/i);
    expect(screen.getByRole('link', { name: /github/i })).toHaveAttribute('href', 'https://github.com/NathanZK/ChessEcho');
  });

  it('explains an action the demo cannot do, and Back returns to the page', async () => {
    render(<DemoNotice />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => reportDemoUnsupported());
    expect(screen.getByRole('dialog')).toHaveTextContent(DEMO_MESSAGE);
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
