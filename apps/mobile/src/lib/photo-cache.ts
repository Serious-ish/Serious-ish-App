import { Directory, File, Paths } from 'expo-file-system';
import { Image } from 'expo-image';

// Member photos are cached on the phone by expo-image (memory and disk). Clear both on
// sign-out, block and account hold, so a cached card or photo cannot outlive the access that
// allowed it (FT-007; Frontend Specification 8.3 Images; Security & Access edge case N17).
// Photos still waiting to upload go too. To be called by the sign-out, block and hold flows when
// they are built.
export async function clearPhotoCache(): Promise<void> {
  const waiting = waitingUploads();
  if (waiting.exists) waiting.delete();
  const [memory, disk] = await Promise.all([Image.clearMemoryCache(), Image.clearDiskCache()]);
  if (!memory || !disk) throw new Error('Photo cache could not be cleared');
}

const waitingUploads = () => new Directory(Paths.cache, 'photo-uploads');

// A photo that is ready to send, kept until it has arrived so an interrupted upload can go again,
// even after the app restarts. Already resized and without its location.
export const waitingUpload = (photoId: string) => new File(waitingUploads(), `${photoId}.jpg`);

export async function keepForUpload(photoId: string, bytes: Uint8Array): Promise<void> {
  waitingUploads().create({ idempotent: true, intermediates: true });
  await waitingUpload(photoId).write(bytes);
}
