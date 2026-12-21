import { describeError } from './errorCatalog';
import { ApiError, rpc } from './api';
import { readUsage } from './usage';

// FT-055: the server enforces the limits (supabase/tests/safety/92_usage_limits.test.sql and
// supabase/tests/api/usage-limits.test.ts); these check what the app reads and shows.

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('./api', () => ({ ...jest.requireActual('./api'), rpc: jest.fn() }));

const resets = '2026-12-23T05:00:00+00:00';
const free = {
  tier: 'free',
  like: { available: false, unlimited: false, left: null, resets_at: resets },
  rewind: { available: true, unlimited: false, left: 1, resets_at: resets },
  superlike: { available: true, unlimited: false, left: 1, resets_at: '2026-12-28T05:00:00+00:00' },
};

describe('readUsage', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reads the safe usage state as a read, with no number for Free likes', async () => {
    jest
      .mocked(rpc)
      .mockImplementation(async (_name, _args, options) => options.schema.parse(free));
    const usage = await readUsage();
    expect(rpc).toHaveBeenCalledWith('my_usage', {}, expect.objectContaining({ kind: 'read' }));
    expect(usage.like).toEqual({
      available: false,
      unlimited: false,
      left: null,
      resets_at: resets,
    });
  });

  it('refuses a reply that is not the safe shape', async () => {
    jest
      .mocked(rpc)
      .mockImplementation(async (_name, _args, options) =>
        options.schema.parse({ ...free, tier: 'platinum' }),
      );
    await expect(readUsage()).rejects.toThrow();
  });
});

describe('limit errors', () => {
  it.each([
    ['LIKE_LIMIT', 'D03'],
    ['REWIND_LIMIT', 'D04'],
    ['SUPERLIKE_LIMIT', 'D05'],
  ])('%s shows %s in a dialog', (code, id) => {
    const view = describeError(new ApiError(code, 429));
    expect(view).toMatchObject({ id, show: 'dialog' });
    expect(view.message).toBeTruthy();
  });
});
