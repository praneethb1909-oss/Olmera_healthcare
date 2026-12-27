/**
 * Olmera Healthcare - Shared Profile Picture Validation, Compression & Backend Persistence
 *
 * Enforces:
 * - Strict edit-mode gating (callers must explicitly activate edit mode & confirm Save)
 * - Strict file validation (JPEG/PNG/WebP, non-empty, <= 5 MB)
 * - Authenticated user ownership check
 * - Firebase Storage upload at `profile_pictures/{userId}/avatar-{timestamp}.jpg`
 * - Firestore persistence of `photo_url` (with compact JPEG fallback if Storage rules are unavailable)
 * - Clear error propagation (never silently fakes backend persistence with localStorage alone)
 */

import { updateProfile } from 'firebase/auth';
import { doc, setDoc } from 'firebase/firestore';
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { auth, db, isFirebaseConfigured, storage } from '../../lib/firebase';

export const ALLOWED_AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024; // 5 MB
export const PROFILE_UPDATED_EVENT = 'olmera-profile-updated';
export const OPEN_PROFILE_EDIT_FLAG = 'olmera_open_profile_edit';

export interface ProfileUpdatedDetail {
  userId: string;
  photoUrl?: string | null;
  fullName?: string;
}

export function emitProfileUpdated(detail: ProfileUpdatedDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ProfileUpdatedDetail>(PROFILE_UPDATED_EVENT, { detail }));
}

export function getCachedAvatarUrl(userId?: string | null): string | null {
  if (!userId || typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(`olmera_avatar_${userId}`) || null;
  } catch {
    return null;
  }
}

export function resolveUserPhotoUrl(params: {
  userId?: string | null;
  profilePhotoUrl?: string | null;
  authPhotoUrl?: string | null;
}): string | null {
  return (
    params.profilePhotoUrl ||
    getCachedAvatarUrl(params.userId) ||
    params.authPhotoUrl ||
    null
  );
}

export type AvatarValidationResult =
  | { valid: true }
  | { valid: false; error: string };

export interface AvatarUploadResult {
  photoUrl: string;
  storagePath: string | null;
  source: 'firebase_storage' | 'firestore_fallback' | 'local_demo';
  warning?: string;
}

export function validateAvatarFile(
  file: File | null | undefined,
  options: { isEditing: boolean; userId?: string | null }
): AvatarValidationResult {
  if (!options.isEditing) {
    return {
      valid: false,
      error: 'Activate Edit Profile before selecting or changing your profile picture.',
    };
  }
  if (!options.userId) {
    return {
      valid: false,
      error: 'You must be signed in to update your profile picture.',
    };
  }
  if (!file) {
    return { valid: false, error: 'No image file was selected.' };
  }
  if (!ALLOWED_AVATAR_TYPES.includes(file.type as (typeof ALLOWED_AVATAR_TYPES)[number])) {
    return {
      valid: false,
      error: 'Unsupported image format. Please choose a JPG, PNG, or WebP file.',
    };
  }
  if (file.size <= 0) {
    return { valid: false, error: 'The selected image file is empty.' };
  }
  if (file.size > MAX_AVATAR_BYTES) {
    return {
      valid: false,
      error: 'Image exceeds the 5 MB limit. Please select a smaller photo.',
    };
  }
  return { valid: true };
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Could not decode the selected image. Please try another file.'));
    };
    img.src = objectUrl;
  });
}

async function compressSquareJpeg(
  file: File,
  size: number,
  quality: number
): Promise<{ blob: Blob; dataUrl: string }> {
  const img = await loadImageFromFile(file);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Image processing is not supported in this browser.');
  }

  const minDim = Math.min(img.width, img.height);
  const sx = (img.width - minDim) / 2;
  const sy = (img.height - minDim) / 2;
  ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, size, size);

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) resolve(result);
        else reject(new Error('Failed to compress profile picture.'));
      },
      'image/jpeg',
      quality
    );
  });

  return { blob, dataUrl };
}

export async function uploadAndPersistAvatar(params: {
  file: File;
  userId: string;
  collectionName: 'doctors' | 'patients';
  firestoreDocId: string;
  isEditing: boolean;
  profileFields?: Record<string, unknown>;
  onStageChange?: (message: string) => void;
}): Promise<AvatarUploadResult> {
  const validation = validateAvatarFile(params.file, {
    isEditing: params.isEditing,
    userId: params.userId,
  });
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  params.onStageChange?.('Optimizing photo…');
  const primary = await compressSquareJpeg(params.file, 512, 0.86);

  // Offline / demo environments without Firebase keys
  if (!isFirebaseConfigured) {
    const compact = await compressSquareJpeg(params.file, 256, 0.82);
    try {
      localStorage.setItem(`olmera_avatar_${params.userId}`, compact.dataUrl);
    } catch {
      throw new Error('Could not cache profile picture locally (storage quota exceeded).');
    }
    emitProfileUpdated({ userId: params.userId, photoUrl: compact.dataUrl });
    return {
      photoUrl: compact.dataUrl,
      storagePath: null,
      source: 'local_demo',
      warning: 'Backend storage is not configured; photo saved locally for this session.',
    };
  }

  // 1. Upload to Firebase Storage first
  let photoUrl: string | null = null;
  let storagePath: string | null = null;
  let source: AvatarUploadResult['source'] = 'firebase_storage';
  let warning: string | undefined;

  const targetPath = `profile_pictures/${params.userId}/avatar-${Date.now()}.jpg`;
  try {
    params.onStageChange?.('Uploading photo…');
    const storageRef = ref(storage, targetPath);
    await uploadBytes(storageRef, primary.blob, {
      contentType: 'image/jpeg',
      cacheControl: 'public, max-age=31536000',
    });
    photoUrl = await getDownloadURL(storageRef);
    storagePath = targetPath;
  } catch (storageErr) {
    const code = (storageErr as { code?: string })?.code || '';
    console.warn('Firebase Storage avatar upload failed, attempting Firestore fallback:', code, storageErr);
    // Fallback to compact 256x256 JPEG data URL persisted in Firestore (still true backend persistence)
    const compact = await compressSquareJpeg(params.file, 256, 0.8);
    photoUrl = compact.dataUrl;
    storagePath = null;
    source = 'firestore_fallback';
    warning = 'File storage upload was unavailable; photo was saved directly to your profile record.';
  }

  // 2. Persist photo_url (+ optional profile field updates) to Firestore
  params.onStageChange?.('Saving profile…');
  const payload: Record<string, unknown> = {
    ...(params.profileFields || {}),
    photo_url: photoUrl,
    updated_at: new Date().toISOString(),
  };
  if (storagePath) {
    payload.photo_storage_path = storagePath;
  }

  try {
    await setDoc(doc(db, params.collectionName, params.firestoreDocId), payload, { merge: true });
  } catch (dbErr) {
    const msg = dbErr instanceof Error ? dbErr.message : 'Database permission or network error.';
    throw new Error(`Could not save your profile picture to the database (${msg}).`);
  }

  // 3. Mirror HTTPS Storage URL to Firebase Auth profile (Auth rejects large data URLs)
  if (source === 'firebase_storage' && auth.currentUser && auth.currentUser.uid === params.userId) {
    try {
      await updateProfile(auth.currentUser, { photoURL: photoUrl });
    } catch (authErr) {
      console.warn('Auth profile photoURL sync warning:', authErr);
    }
  }

  // 4. Secondary offline cache keyed strictly by authenticated user ID + live broadcast
  try {
    localStorage.setItem(`olmera_avatar_${params.userId}`, photoUrl);
  } catch {
    // Non-fatal: backend persistence already succeeded
  }
  emitProfileUpdated({
    userId: params.userId,
    photoUrl,
    fullName:
      typeof params.profileFields?.full_name === 'string'
        ? params.profileFields.full_name
        : typeof params.profileFields?.name === 'string'
        ? params.profileFields.name
        : undefined,
  });

  return { photoUrl, storagePath, source, warning };
}
