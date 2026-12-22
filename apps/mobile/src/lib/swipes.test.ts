import { ApiError, rpc } from './api';
import { queryClient } from './queryClient';
import { recordSwipe } from './swipes';
import { usageKeys } from './usage';

// FT-030: the server's rules are tested in supabase/tests/safety/99_record_swipe.test.sql and
// supabase/tests/api/record-swipe.test.ts; these check what the app sends and what it does next.

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
jest.mock('./api', () => ({ ...jest.requireActual('./api'), rpc: jest.fn() }));

const target = '00000000-0000-4000-8000-000000000002';
const requestId = '00000000-0000-4000-8000-0000000000aa';
const resets = '2026-12-23T05:00:00+00:00';
const spent = { available: false, unlimited: false, left: 0, resets_at: resets };
const usage = {
  tier: 'free',
  like: { available: true, unlimited: false, left: null, resets_at: resets },
  rewind: { available: true, unlimited: false, left: 1, resets_at: resets },
  superlike: { available: true, unlimited: false, left: 1, resets_at: resets },
};

const answer = (body: unknown) =>
  jest.mocked(rpc).mockImplementation(async (_name, _args, options) => options.schema.parse(body));

describe('recordSwipe', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    queryClient.clear();
  });

  it('sends the swipe as a retry-safe write with the request ID made at the tap', async () => {
    answer({ swipe_id: requestId, action: 'like', match_id: null, allowance: usage.like });
    await expect(recordSwipe(target, 'like', requestId)).resolves.toEqual({
      kind: 'done',
      matchId: null,
    });
    expect(rpc).toHaveBeenCalledWith(
      'record_swipe',
      { target_id: target, action: 'like' },
      expect.objectContaining({ kind: 'write', requestId }),
    );
  });

  it('passes on the match a mutual like made', async () => {
    const match = '00000000-0000-4000-8000-0000000000bb';
    answer({ swipe_id: requestId, action: 'like', match_id: match, allowance: usage.like });
    await expect(recordSwipe(target, 'like', requestId)).resolves.toEqual({
      kind: 'done',
      matchId: match,
    });
  });

  it('updates the SuperLike button from the reply, leaving the rest alone', async () => {
    queryClient.setQueryData(usageKeys.mine, usage);
    answer({ swipe_id: requestId, action: 'superlike', match_id: null, allowance: spent });
    await recordSwipe(target, 'superlike', requestId);
    expect(queryClient.getQueryData(usageKeys.mine)).toEqual({ ...usage, superlike: spent });
  });

  it('a pass changes no allowance', async () => {
    queryClient.setQueryData(usageKeys.mine, usage);
    answer({ swipe_id: requestId, action: 'pass', match_id: null, allowance: null });
    await expect(recordSwipe(target, 'pass', requestId)).resolves.toEqual({
      kind: 'done',
      matchId: null,
    });
    expect(queryClient.getQueryData(usageKeys.mine)).toEqual(usage);
  });

  it.each(['LIKE_LIMIT', 'SUPERLIKE_LIMIT'])(
    '%s keeps the card and rereads the allowance',
    async (code) => {
      const refresh = jest.spyOn(queryClient, 'invalidateQueries');
      jest.mocked(rpc).mockRejectedValue(new ApiError(code, 429));
      const outcome = await recordSwipe(target, 'like', requestId);
      expect(outcome).toEqual({ kind: 'limit', error: expect.objectContaining({ code }) });
      expect(refresh).toHaveBeenCalledWith({ queryKey: usageKeys.mine });
    },
  );

  it('drops the card quietly when the person can no longer be shown', async () => {
    jest.mocked(rpc).mockRejectedValue(new ApiError('NOT_AVAILABLE', 404));
    await expect(recordSwipe(target, 'like', requestId)).resolves.toEqual({ kind: 'gone' });
  });

  it('any other failure puts the card back for a banner', async () => {
    jest.mocked(rpc).mockRejectedValue(new ApiError('OFFLINE', null));
    await expect(recordSwipe(target, 'like', requestId)).resolves.toEqual({
      kind: 'failed',
      error: expect.objectContaining({ code: 'OFFLINE' }),
    });
  });

  it('refuses a reply that is not the expected shape', async () => {
    answer({ swipe_id: 'nope', action: 'like', match_id: null, allowance: null });
    await expect(recordSwipe(target, 'like', requestId)).resolves.toMatchObject({ kind: 'failed' });
  });
});
