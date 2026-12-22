import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { palette } from '@serious-ish/design-tokens';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { File } from 'expo-file-system';
import { ImageManipulator } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { placeAt } from '@/features/profile/PhotoGrid';
import { photosBlocked, PhotosStep } from '@/features/profile/PhotosStep';
import { getUploads, preparePhoto, type Photo, type Upload } from '@/features/profile/photos';
import { en } from '@/i18n/en';
import { ApiError, edge, read, rpc } from '@/lib/api';
import { keepForUpload } from '@/lib/photo-cache';
import { queryClient } from '@/lib/queryClient';
import { ThemeContext } from '@/theme/ThemeProvider';

// FT-024: adding, removing and reordering photos. The server's own rules are tested in
// supabase/tests/storage/46_photo_order.test.sql.

jest.mock('@sentry/react-native', () => ({ captureMessage: jest.fn(), init: jest.fn() }));
jest.mock('expo-sqlite/kv-store', () => ({ __esModule: true, default: {} }));
jest.mock('expo-image', () => ({ Image: jest.requireActual('react-native').View }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
}));
jest.mock('@/lib/supabase', () => ({ supabase: null }));
let mockIds = 0;
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api');
  return {
    ...actual,
    rpc: jest.fn(),
    read: jest.fn(),
    edge: jest.fn(),
    newRequestId: () => `key-${mockIds++}`,
  };
});

const t = en.profile.photos;
const upload = File.prototype.upload as jest.Mock;
const withLocation = new Uint8Array(
  readFileSync(join(__dirname, 'features/profile/__fixtures__/with-location.jpg')),
);
const holds = (bytes: Uint8Array, text: string) => Buffer.from(bytes).includes(text);

type Row = Omit<Photo, 'lost'>;
let rows: Row[];
const photo = (id: string, position: number, over: Partial<Row> = {}): Row => ({
  id,
  position,
  storage_path: `me/${id}.jpg`,
  moderation_status: 'approved',
  rejection_reason: null,
  replaces: null,
  created_at: new Date().toISOString(),
  ...over,
});

// What the phone's encoder writes: the file itself, so its metadata has to be cut out by the app.
const encoder = (sizes: number[] = []) => {
  const saveAsync = jest.fn(async ({ compress }: { compress: number }) => {
    const size = sizes.shift();
    const uri = `file:///cache/encoded-${compress}.jpg`;
    // Extra image data before the end marker makes a file of the wanted size.
    const bytes = size
      ? Uint8Array.from({ length: size }, (_, i) =>
          i < withLocation.length - 2 ? withLocation[i]! : 0,
        )
      : withLocation;
    await new File(uri).write(bytes);
    return { uri, width: 64, height: 48 };
  });
  jest
    .mocked(ImageManipulator.manipulate)
    .mockReturnValue({ renderAsync: async () => ({ saveAsync }) } as never);
  return saveAsync;
};
const asset = (over: object = {}) =>
  ({ uri: 'file:///picked.jpg', width: 4000, height: 3000, type: 'image', ...over }) as never;
const picked = (...assets: object[]) =>
  jest
    .mocked(ImagePicker.launchImageLibraryAsync)
    .mockResolvedValue({ canceled: false, assets: assets.map(asset) } as never);

beforeEach(() => {
  jest.clearAllMocks();
  queryClient.clear();
  rows = [];
  encoder();
  upload.mockReset().mockResolvedValue({ status: 200, body: '{}', headers: {} });
  jest.mocked(read).mockImplementation(async () => rows.map((r) => ({ ...r })));
  jest.mocked(edge).mockResolvedValue({ links: [] });
  jest.mocked(rpc).mockImplementation(async (name, args) => {
    if (name === 'create_photo_slot') {
      const { p_position } = args as { p_position: number };
      const id = `new-${p_position}`;
      rows.push(photo(id, p_position, { moderation_status: 'uploaded' }));
      return [{ photo_id: id, storage_path: `me/${id}.jpg` }];
    }
    if (name === 'replace_photo') {
      const old = rows.find((r) => r.id === (args as { p_photo_id: string }).p_photo_id)!;
      rows.push(photo('next', old.position, { moderation_status: 'uploaded', replaces: old.id }));
      return [{ photo_id: 'next', storage_path: 'me/next.jpg' }];
    }
    return null;
  });
});
afterEach(() => queryClient.clear());

const show = () =>
  render(<PhotosStep />, {
    wrapper: ({ children }) => (
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 393, height: 852 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <ThemeContext
          value={{
            c: palette.light,
            mode: 'light',
            preference: 'light',
            setPreference: () => {},
          }}
        >
          <QueryClientProvider client={queryClient}>
            <GestureHandlerRootView>{children}</GestureHandlerRootView>
          </QueryClientProvider>
        </ThemeContext>
      </SafeAreaProvider>
    ),
  });
const press = async (name: string | RegExp) => {
  const [target] = await screen.findAllByRole('button', { name });
  await act(async () => fireEvent.press(target!));
};
const calls = (name: string) =>
  jest
    .mocked(rpc)
    .mock.calls.filter(([n]) => n === name)
    .map(([, args]) => args);
const continueButton = () => screen.findByRole('button', { name: en.auth.continue });

describe('making a photo ready', () => {
  it('is resized to 2048 at quality 80, and its location never leaves the phone', async () => {
    // The test photo was made with a GPS position (43.65, -79.38) in its Exif block.
    expect(holds(withLocation, 'Exif')).toBe(true);
    expect(holds(withLocation, 'TestPhone')).toBe(true);
    const saveAsync = encoder();
    const ready = await preparePhoto(asset());
    expect(ImageManipulator.manipulate).toHaveBeenCalledWith('file:///picked.jpg', {
      maxWidth: 2048,
      maxHeight: 2048,
    });
    expect(saveAsync).toHaveBeenCalledWith({ compress: 0.8, format: 'jpeg' });
    expect(holds(ready, 'Exif')).toBe(false);
    expect(holds(ready, 'TestPhone')).toBe(false);
    expect([...ready.subarray(0, 2)]).toEqual([0xff, 0xd8]);
  });

  it('is saved smaller when it would be over 1.5 MB, and refused when that is not enough', async () => {
    const twoMb = 2 * 1024 * 1024;
    const saveAsync = encoder([twoMb, 1000]);
    expect((await preparePhoto(asset())).length).toBeLessThan(1_572_864);
    expect(saveAsync).toHaveBeenCalledTimes(2);
    encoder([twoMb, twoMb, twoMb]);
    await expect(preparePhoto(asset())).rejects.toMatchObject({ code: 'PHOTO_FILE' });
  });

  it.each([{ type: 'video' }, { mimeType: 'image/gif' }])('refuses %o', async (over) => {
    await expect(preparePhoto(asset(over))).rejects.toMatchObject({ code: 'PHOTO_FILE' });
  });

  it('refuses a file the phone cannot open', async () => {
    jest.mocked(ImageManipulator.manipulate).mockReturnValue({
      renderAsync: async () => Promise.reject(new Error('unreadable')),
    } as never);
    await expect(preparePhoto(asset())).rejects.toMatchObject({ code: 'PHOTO_FILE' });
  });
});

describe('adding', () => {
  it('uploads each chosen photo to its own place, the first free ones, without location', async () => {
    rows = [photo('a', 1), photo('c', 3)];
    const sent: Uint8Array[] = [];
    upload.mockImplementation(async function (this: File) {
      sent.push(await this.bytes());
      return { status: 200, body: '{}', headers: {} };
    });
    picked({}, {});
    await show();
    await press(t.add);
    await press(t.library);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(calls('create_photo_slot')).toEqual([{ p_position: 2 }, { p_position: 4 }]);
    expect(upload.mock.calls[0]).toEqual([
      expect.stringMatching(/\/storage\/v1\/object\/photos-intake\/me\/new-2\.jpg$/),
      expect.objectContaining({
        headers: expect.objectContaining({ 'Content-Type': 'image/jpeg', 'x-upsert': 'false' }),
      }),
    ]);
    for (const bytes of sent) expect(holds(bytes, 'Exif')).toBe(false);
    expect(await screen.findAllByText(t.status.uploaded)).toHaveLength(2);
    expect(getUploads()).toEqual([]);
  });

  it('asks for no more than there is room for', async () => {
    rows = [1, 2, 3, 4].map((n) => photo(`p${n}`, n));
    picked();
    await show();
    await press(t.add);
    await press(t.library);
    expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({ selectionLimit: 2, exif: false }),
    );
  });

  it('a full set of six has no add button', async () => {
    rows = [1, 2, 3, 4, 5, 6].map((n) => photo(`p${n}`, n));
    await show();
    await screen.findByRole('button', { name: /Photo 6 of 6/ });
    expect(screen.queryByRole('button', { name: t.add })).toBeNull();
  });

  it('a wrong file shows P04 and the others still upload', async () => {
    picked({ mimeType: 'image/gif' }, {});
    await show();
    await press(t.add);
    await press(t.library);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(calls('create_photo_slot')).toEqual([{ p_position: 1 }]);
  });

  it('a wrong file on its own is refused with P04', async () => {
    picked({ type: 'video' });
    await show();
    await press(t.add);
    await press(t.library);
    expect(await screen.findByText(en.errors.P04)).toBeTruthy();
    expect(upload).not.toHaveBeenCalled();
  });

  it('an interrupted upload pauses that photo only, and a tap sends it again', async () => {
    upload.mockResolvedValueOnce({ status: 400, body: '{"statusCode":"400"}', headers: {} });
    picked({}, {});
    await show();
    await press(t.add);
    await press(t.library);
    await screen.findByText(en.errors.P05);
    await screen.findByText(t.status.uploaded);
    await press(new RegExp(t.paused));
    await press(en.ui.tryAgain);
    await waitFor(() => expect(getUploads()).toEqual([]));
    // The same place again: no second reservation.
    expect(calls('create_photo_slot')).toHaveLength(2);
    expect(upload).toHaveBeenCalledTimes(3);
    expect(upload.mock.calls[2][0]).toBe(upload.mock.calls[0][0]);
  });

  it('a photo that arrived although its reply was lost is not sent again', async () => {
    upload.mockResolvedValueOnce({ status: 400, body: '{"statusCode":"409"}', headers: {} });
    picked({});
    await show();
    await press(t.add);
    await press(t.library);
    await screen.findByText(t.status.uploaded);
    expect(getUploads()).toEqual([]);
  });

  it('after a restart, an unfinished photo goes again from the copy kept on the phone', async () => {
    rows = [photo('old', 1, { moderation_status: 'uploaded', created_at: '2026-01-01T00:00:00Z' })];
    await keepForUpload('old', withLocation);
    await show();
    await press(new RegExp(t.paused));
    await press(en.ui.tryAgain);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls[0][0]).toMatch(/me\/old\.jpg$/);
  });

  it('a photo that keeps failing can be removed', async () => {
    rows = [photo('old', 1, { moderation_status: 'uploaded', created_at: '2026-01-01T00:00:00Z' })];
    await show();
    await press(new RegExp(t.paused));
    await press(t.remove);
    expect(calls('remove_photo')).toEqual([{ p_photo_id: 'old' }]);
  });

  it('explains the camera before the phone asks, and offers Settings when it is off', async () => {
    jest
      .mocked(ImagePicker.getCameraPermissionsAsync)
      .mockResolvedValue({ granted: false, canAskAgain: true } as never);
    jest
      .mocked(ImagePicker.requestCameraPermissionsAsync)
      .mockResolvedValue({ granted: false, canAskAgain: false } as never);
    rows = [photo('a', 1), photo('b', 2)];
    await show();
    await press(t.add);
    await press(t.camera);
    expect(await screen.findByText(t.cameraWhy)).toBeTruthy();
    expect(ImagePicker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    await press(en.auth.continue); // the sheet's own
    expect(await screen.findByText(t.cameraOff)).toBeTruthy();
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
  });
});

describe('changing', () => {
  beforeEach(() => {
    rows = [photo('a', 1), photo('b', 2), photo('c', 3)];
  });

  it('every move by dragging can also be made with a button', async () => {
    await show();
    await press(/Photo 3 of 3/);
    await press(t.makeCard);
    expect(calls('reorder_photos')).toEqual([{ p_photo_ids: ['c', 'a', 'b'] }]);
    await press(/Photo 1 of 3/);
    await press(t.later);
    expect(calls('reorder_photos')[1]).toEqual({ p_photo_ids: ['b', 'a', 'c'] });
  });

  it('a photo that cannot be the card goes back, and the reason is shown', async () => {
    jest.mocked(rpc).mockRejectedValue(new ApiError('CARD_PHOTO_FACE', 422));
    await show();
    await press(/Photo 2 of 3/);
    await press(t.makeCard);
    expect(await screen.findByText(t.cardFace)).toBeTruthy();
    expect(queryClient.getQueryData<Photo[]>(['photos'])?.map((p) => p.id)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('removes a photo', async () => {
    await show();
    await press(/Photo 2 of 3/);
    await press(t.remove);
    expect(calls('remove_photo')).toEqual([{ p_photo_id: 'b' }]);
  });

  it('a refused photo says why; its replacement is checked before it goes', async () => {
    rows[1] = photo('b', 2, { moderation_status: 'rejected', rejection_reason: 'unreadable' });
    picked({ type: 'video' });
    await show();
    await press(/Photo 2 of 3, Not approved/);
    expect(await screen.findByText(t.reasons.unreadable!)).toBeTruthy();
    await press(t.replace);
    await press(t.library);
    expect(await screen.findByText(en.errors.P04)).toBeTruthy();
    expect(calls('remove_photo')).toEqual([]);
  });

  // FT-028: the approved photo stays until its replacement is approved.
  it('replacing an approved photo keeps it in its place while the new one is checked', async () => {
    picked({});
    await show();
    await press(/Photo 2 of 3/);
    await press(t.replace);
    await press(t.library);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(calls('replace_photo')).toEqual([{ p_photo_id: 'b' }]);
    expect(calls('remove_photo')).toEqual([]);
    expect(calls('create_photo_slot')).toEqual([]);
    await waitFor(() => expect(getUploads()).toEqual([]));
    await press(/Photo 2 of 3/);
    expect(await screen.findByText(t.replacing)).toBeTruthy();
    await press(t.keep);
    expect(calls('remove_photo')).toEqual([{ p_photo_id: 'next' }]);
  });

  it.each([
    [1, 0, 0, 1],
    [1, 125, 0, 2],
    [1, 0, 165, 4],
    [5, -125, -165, 1],
    [3, 125, 0, null],
    [6, 0, 165, null],
  ])('from place %i, moved by %i, %i, lands on %s', (from, dx, dy, to) =>
    expect(placeAt(from, dx, dy, { width: 117, height: 156 })).toBe(to),
  );
});

describe('continuing', () => {
  const list = (...statuses: Photo['moderation_status'][]): Photo[] =>
    statuses.map((s, i) => ({ ...photo(`p${i}`, i + 1, { moderation_status: s }), lost: false }));
  const paused: Upload = {
    key: 'k',
    photo: { id: 'p1', storage_path: '' },
    progress: 0,
    paused: true,
  };

  it.each<[string, Photo[], Upload[], string | null]>([
    ['no photos', [], [], t.needTwo],
    ['one approved', list('approved'), [], t.needTwo],
    ['one approved, one refused', list('approved', 'rejected'), [], t.needTwo],
    ['one approved, one being checked', list('approved', 'scanning'), [], en.errors.P06],
    ['one approved, one paused', list('approved', 'uploaded'), [paused], t.needTwo],
    ['exactly two approved', list('approved', 'approved'), [], null],
    [
      'two approved and others waiting',
      list('approved', 'approved', 'scanning', 'rejected'),
      [],
      null,
    ],
    ['a refused card photo', list('rejected', 'approved', 'approved'), [], t.needCard],
  ])('with %s', (_, photos, uploads, reason) =>
    expect(photosBlocked(photos, uploads)).toBe(reason),
  );

  it('Continue is disabled with the reason on screen below two approved photos', async () => {
    rows = [photo('a', 1)];
    await show();
    expect(await screen.findByText(t.needTwo)).toBeTruthy();
    expect(await continueButton()).toBeDisabled();
  });

  it('exactly two approved photos go on to the next step', async () => {
    rows = [photo('a', 1), photo('b', 2)];
    await show();
    await screen.findByRole('button', { name: /Photo 2 of 2/ });
    await press(en.auth.continue);
    expect(calls('save_my_profile_step')).toEqual([{ p_step: 10, p_answers: {} }]);
    expect(router.push).toHaveBeenCalledWith(expect.objectContaining({ params: { step: '11' } }));
  });
});
