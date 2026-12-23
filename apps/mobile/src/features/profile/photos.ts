import { useQuery } from '@tanstack/react-query';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import type { ImagePickerAsset } from 'expo-image-picker';
import { File } from 'expo-file-system';
import { z } from 'zod';

import { ApiError, edge, newRequestId, read, rpc, transient, uploadPhoto } from '@/lib/api';
import { keepForUpload, waitingUpload } from '@/lib/photo-cache';
import { queryClient } from '@/lib/queryClient';
import { serverNow } from '@/lib/serverClock';

import { stripJpegMetadata } from '../../../../../supabase/functions/_shared/jpeg-metadata';

// Profile photos (FT-024; PRD P10; Frontend Specification 9.5): each is made ready on the phone,
// gets a place from the server, uploads, and is then screened. The server decides every rule.

export const PHOTOS_MAX = 6;
export const PHOTOS_MIN = 2;
const LONG_EDGE = 2048;
const MAX_BYTES = 1_572_864; // the bucket's own limit
const QUALITIES = [0.8, 0.6, 0.4]; // 80, and lower only for a photo that would be too big
const TYPES = ['image/jpeg', 'image/png', 'image/heic', 'image/heif'];

const photo = z.object({
  id: z.string(),
  storage_path: z.string(),
  position: z.number(),
  moderation_status: z.enum(['uploaded', 'scanning', 'approved', 'rejected']),
  rejection_reason: z.string().nullable(),
  created_at: z.string(),
  // The approved photo this one takes the place of once it is approved itself (FT-028).
  replaces: z.string().nullable(),
});
// lost: its place was reserved but the photo never arrived, such as when the app was closed during
// the upload. The server starts checking within seconds of the file landing, so a minute without
// that means it did not.
// replacement: the new photo waiting to take this one's place. It has no place of its own.
export type Photo = z.infer<typeof photo> & { lost: boolean; replacement?: Photo };
const ARRIVAL_MS = 60_000;

// A photo on its way up. Until the server gives it a place, its bytes wait here.
export type Upload = {
  key: string;
  bytes?: Uint8Array;
  photo?: { id: string; storage_path: string };
  // The photo it is chosen to replace.
  replaces?: string;
  progress: number;
  paused: boolean;
};

// Whether an upload belongs to this photo: it is the photo, or the one replacing it.
export const isFor = (u: Upload, p: Photo) =>
  u.replaces === p.id || (!!u.photo && [p.id, p.replacement?.id].includes(u.photo.id));

export const photoKeys = {
  all: ['photos'],
  uploads: ['photo-uploads'],
  links: (ids: string[]) => ['photo-links', ...ids],
} as const;

export async function readPhotos(): Promise<Photo[]> {
  const rows = await read(
    'photos',
    `select=${Object.keys(photo.shape).join(',')}&moderation_status=neq.removed&order=position`,
    z.array(photo),
  );
  const since = serverNow() - ARRIVAL_MS;
  const all: Photo[] = rows.map((p) => ({
    ...p,
    lost: p.moderation_status === 'uploaded' && Date.parse(p.created_at) < since,
  }));
  return all
    .filter((p) => !p.replaces)
    .map((p) => {
      const replacement = all.find((r) => r.replaces === p.id);
      return replacement ? { ...p, replacement } : p;
    });
}
const withReplacements = (photos: Photo[]) =>
  photos.flatMap((p) => (p.replacement ? [p, p.replacement] : [p]));
const refreshPhotos = () =>
  queryClient.fetchQuery({ queryKey: photoKeys.all, queryFn: readPhotos, staleTime: 0 });

// A photo is normally checked within seconds: look every 3 seconds for the first minute, then
// less often (9.5).
const CHECK_MS = 3_000;
const SLOW_CHECK_MS = 15_000;
export const beingChecked = (p: Photo) =>
  p.moderation_status === 'scanning' || (p.moderation_status === 'uploaded' && !p.lost);
export const checkAgain = (photos: Photo[] | undefined) => {
  const waiting = withReplacements(photos ?? []).filter(beingChecked);
  if (waiting.length === 0) return false;
  const newest = Math.max(...waiting.map((p) => Date.parse(p.created_at)));
  return serverNow() - newest < 60_000 ? CHECK_MS : SLOW_CHECK_MS;
};

// Ten-minute links to approved photos the member may see.
const LINK_REFRESH_MS = 9 * 60_000;
async function readPhotoLinks(ids: string[]): Promise<Record<string, string>> {
  const { links } = await edge(
    'photo-links',
    { photo_ids: ids },
    {
      schema: z.object({ links: z.array(z.object({ photo_id: z.string(), url: z.string() })) }),
      kind: 'read',
    },
  );
  return Object.fromEntries(links.map((l) => [l.photo_id, l.url]));
}

export const usePhotoLinks = (ids: string[]) =>
  useQuery({
    queryKey: photoKeys.links([...ids].sort()),
    queryFn: () => readPhotoLinks(ids),
    enabled: ids.length > 0,
    staleTime: LINK_REFRESH_MS,
    refetchInterval: LINK_REFRESH_MS,
    placeholderData: (previous) => previous,
  });

// The member's own first photo.
export function useMyPhoto() {
  const { data } = useQuery({ queryKey: photoKeys.all, queryFn: readPhotos });
  const id = data?.find((p) => p.moderation_status === 'approved')?.id;
  const { data: links } = usePhotoLinks(id ? [id] : []);
  return id ? { id, url: links?.[id] } : undefined;
}

// Making a photo ready --------------------------------------------------------------------------
// Resized and re-encoded, then every metadata block is cut out, so its location never leaves the
// phone. A file that is no photo, or cannot be made small enough, is refused (P04).
export async function preparePhoto(asset: ImagePickerAsset): Promise<Uint8Array> {
  const refused = new ApiError('PHOTO_FILE', null);
  if (asset.type && asset.type !== 'image') throw refused;
  if (asset.mimeType && !TYPES.includes(asset.mimeType.toLowerCase())) throw refused;
  try {
    const image = await ImageManipulator.manipulate(asset.uri, {
      maxWidth: LONG_EDGE,
      maxHeight: LONG_EDGE,
    }).renderAsync();
    for (const compress of QUALITIES) {
      const saved = new File((await image.saveAsync({ compress, format: SaveFormat.JPEG })).uri);
      const bytes = stripJpegMetadata(await saved.bytes());
      saved.delete();
      if (bytes.length <= MAX_BYTES) return bytes;
    }
  } catch {
    // Not an image this phone can open.
  }
  throw refused;
}

// Uploads -----------------------------------------------------------------------------------------
// Kept in the query cache so they carry on when the member leaves the step, and go on sign-out.
export const getUploads = () => queryClient.getQueryData<Upload[]>(photoKeys.uploads) ?? [];
const setUploads = (change: (now: Upload[]) => Upload[]) =>
  queryClient.setQueryData<Upload[]>(photoKeys.uploads, (now = []) => change(now));
const patch = (key: string, change: Partial<Upload>) =>
  setUploads((now) => now.map((u) => (u.key === key ? { ...u, ...change } : u)));
const drop = (key: string) => setUploads((now) => now.filter((u) => u.key !== key));

// Makes the photo ready and gives it a place, then uploads it in the background. Throws an
// ApiError only when this photo cannot be added at all; an interruption leaves it paused. An approved
// photo it replaces stays on the profile until this one is approved (replace_photo).
export async function addPhoto(asset: ImagePickerAsset, replaces?: string): Promise<void> {
  const key = newRequestId();
  // Choosing again takes over from an earlier try for the same photo.
  setUploads((now) => [
    ...now.filter((u) => !replaces || u.replaces !== replaces),
    { key, replaces, progress: 0, paused: false },
  ]);
  try {
    patch(key, { bytes: await preparePhoto(asset) });
  } catch (error) {
    drop(key);
    throw error;
  }
  await startUpload(key);
}

export async function startUpload(key: string): Promise<void> {
  patch(key, { paused: false, progress: 0 });
  try {
    await reserve(key);
  } catch (error) {
    if (error instanceof ApiError && transient(error)) {
      patch(key, { paused: true });
      return;
    }
    drop(key);
    throw error;
  }
  void send(key);
}

async function freePlace() {
  const taken = new Set((await refreshPhotos()).map((p) => p.position));
  const free = [1, 2, 3, 4, 5, 6].find((n) => !taken.has(n));
  if (!free) throw new ApiError('TOO_MANY_PHOTOS', null);
  return free;
}
async function reserveSlot(name: 'create_photo_slot' | 'replace_photo', args: object) {
  const [slot] = await rpc(name, args, {
    schema: z.array(z.object({ photo_id: z.string(), storage_path: z.string() })).length(1),
    kind: 'write',
  });
  return slot;
}
// One at a time: the server replaces an unsent photo in the same position, so two photos must
// never pick the same one.
let lastReserve: Promise<unknown> = Promise.resolve();
function reserve(key: string): Promise<void> {
  const next = lastReserve.then(async () => {
    const upload = getUploads().find((u) => u.key === key);
    if (!upload?.bytes) return; // already has its place
    const slot = upload.replaces
      ? await reserveSlot('replace_photo', { p_photo_id: upload.replaces })
      : await reserveSlot('create_photo_slot', { p_position: await freePlace() });
    if (!slot) return;
    await keepForUpload(slot.photo_id, upload.bytes);
    patch(key, {
      bytes: undefined,
      photo: { id: slot.photo_id, storage_path: slot.storage_path },
    });
  });
  lastReserve = next.catch(() => {});
  return next;
}

async function send(key: string): Promise<void> {
  const target = getUploads().find((u) => u.key === key)?.photo;
  if (!target) return;
  const file = waitingUpload(target.id);
  let arrived = true;
  try {
    await uploadPhoto(target.storage_path, file, (progress) => patch(key, { progress }));
  } catch {
    arrived = false;
  }
  // Read back what the server has: a photo already being checked did arrive, and a removed one
  // needs no more work.
  const now = await refreshPhotos().catch(() => null);
  const status = withReplacements(now ?? []).find((p) => p.id === target.id)?.moderation_status;
  if (!arrived && (!now || status === 'uploaded')) {
    patch(key, { paused: true });
    return;
  }
  if (file.exists) file.delete();
  drop(key);
}

// Sends a lost photo again if the prepared file is still on the phone; false when it has to be
// chosen again.
export function resumeUpload(p: Photo): boolean {
  if (!waitingUpload(p.id).exists) return false;
  const upload = { key: p.id, photo: { id: p.id, storage_path: p.storage_path } };
  setUploads((now) => [...now, { ...upload, progress: 0, paused: false }]);
  void send(p.id);
  return true;
}

// Changing what is there -------------------------------------------------------------------------
const change = async (name: string, args: object) => {
  try {
    await rpc(name, args, { schema: z.unknown(), kind: 'write' });
  } finally {
    // Right after a refusal too: the screen shows what the server has.
    await refreshPhotos().catch(() => null);
  }
};

export async function removePhoto(id: string): Promise<void> {
  await change('remove_photo', { p_photo_id: id });
  setUploads((now) => now.filter((u) => u.photo?.id !== id && u.replaces !== id));
  const file = waitingUpload(id);
  if (file.exists) file.delete();
}

export const askForReview = (id: string) => change('request_photo_review', { p_photo_id: id });

// Shows the new order at once; the server's answer then confirms or undoes it.
export async function movePhoto(photos: Photo[], from: number, to: number): Promise<void> {
  const next = [...photos];
  const [moved] = next.splice(from, 1);
  if (!moved) return;
  next.splice(to, 0, moved);
  if (next.every((p, i) => p.position === i + 1)) return;
  await queryClient.cancelQueries({ queryKey: photoKeys.all });
  queryClient.setQueryData(
    photoKeys.all,
    next.map((p, i) => ({ ...p, position: i + 1 })),
  );
  await change('reorder_photos', { p_photo_ids: next.map((p) => p.id) });
}
