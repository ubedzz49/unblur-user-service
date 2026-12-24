import crypto from "node:crypto";

export interface PhotoUploadUrl {
  uploadUrl: string;
  publicUrl: string;
}

export interface PhotoUploadUrlProvider {
  createUploadUrl(userId: string, contentType: string): Promise<PhotoUploadUrl>;
  // true only for a public URL this provider could have issued to this user, so a profile
  // can't point its photo at an arbitrary site (tracking pixels, offensive images, another
  // user's upload)
  isOwnPhotoUrl(userId: string, url: string): boolean;
}

export const ALLOWED_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp"];

export function extensionFor(contentType: string): string {
  switch (contentType) {
    case "image/jpeg":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    default:
      throw new Error(`unsupported content type: ${contentType}`);
  }
}

export function buildPhotoKey(userId: string, contentType: string): string {
  return `profile-photos/${userId}/${crypto.randomUUID()}.${extensionFor(contentType)}`;
}

const PHOTO_FILE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

// checks that url is `${publicPrefix}/${buildPhotoKey(userId, ...)}` with nothing extra
export function isPhotoUrlUnder(publicPrefix: string, userId: string, url: string): boolean {
  const ownPrefix = `${publicPrefix}/profile-photos/${userId}/`;
  return url.startsWith(ownPrefix) && PHOTO_FILE_PATTERN.test(url.slice(ownPrefix.length));
}

// test-only -- avoids CI needing real S3 access
export class FakePhotoUploadUrlProvider implements PhotoUploadUrlProvider {
  async createUploadUrl(userId: string, contentType: string): Promise<PhotoUploadUrl> {
    const key = buildPhotoKey(userId, contentType);
    return {
      uploadUrl: `https://fake-upload.test/${key}`,
      publicUrl: `https://fake-public.test/${key}`,
    };
  }

  isOwnPhotoUrl(userId: string, url: string): boolean {
    return isPhotoUrlUnder("https://fake-public.test", userId, url);
  }
}
