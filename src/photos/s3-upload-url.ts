import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { buildPhotoKey, isPhotoUrlUnder, PhotoUploadUrl, PhotoUploadUrlProvider } from "./upload-url.js";

const UPLOAD_URL_EXPIRY_SECONDS = 5 * 60;

export interface PhotoStorageConfig {
  bucket: string;
  region: string;
  // Set for an S3-compatible store (MinIO, R2) instead of AWS S3. URLs are then signed
  // against this address with path-style keys (http://minio:9000/<bucket>/<key>).
  endpoint?: string;
  // Only used with a custom endpoint: what the browser sees in front of the bucket path.
  // Empty means same-origin relative URLs, with a reverse proxy routing /<bucket>/* to the
  // store and passing the endpoint's host through so the signature still matches.
  publicBaseUrl: string;
}

export function photoStorageConfigFromEnv(env: NodeJS.ProcessEnv = process.env): PhotoStorageConfig {
  const bucket = env.PHOTO_UPLOAD_BUCKET;
  if (!bucket) throw new Error("PHOTO_UPLOAD_BUCKET is not set");
  return {
    bucket,
    region: env.AWS_REGION ?? "us-east-1",
    endpoint: env.PHOTO_UPLOAD_ENDPOINT || undefined,
    publicBaseUrl: (env.PHOTO_PUBLIC_BASE_URL ?? "").replace(/\/+$/, ""),
  };
}

export class S3PhotoUploadUrlProvider implements PhotoUploadUrlProvider {
  private client: S3Client;

  constructor(private readonly config: PhotoStorageConfig = photoStorageConfigFromEnv()) {
    this.client = new S3Client({
      region: config.region,
      // by default the SDK signs a CRC32 of the (empty) body into presigned PUT URLs, so every
      // real upload then fails with BadDigest; only add checksums where an operation needs one
      requestChecksumCalculation: "WHEN_REQUIRED",
      ...(config.endpoint ? { endpoint: config.endpoint, forcePathStyle: true } : {}),
    });
  }

  async createUploadUrl(userId: string, contentType: string): Promise<PhotoUploadUrl> {
    const key = buildPhotoKey(userId, contentType);

    const command = new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: key,
      ContentType: contentType,
    });
    const signedUrl = await getSignedUrl(this.client, command, { expiresIn: UPLOAD_URL_EXPIRY_SECONDS });

    if (!this.config.endpoint) {
      return { uploadUrl: signedUrl, publicUrl: `${this.publicPrefix()}/${key}` };
    }

    // swap the internal endpoint's origin for the public one, keeping path and signature intact
    const signed = new URL(signedUrl);
    return {
      uploadUrl: `${this.config.publicBaseUrl}${signed.pathname}${signed.search}`,
      publicUrl: `${this.publicPrefix()}/${key}`,
    };
  }

  isOwnPhotoUrl(userId: string, url: string): boolean {
    return isPhotoUrlUnder(this.publicPrefix(), userId, url);
  }

  private publicPrefix(): string {
    if (!this.config.endpoint) return `https://${this.config.bucket}.s3.amazonaws.com`;
    return `${this.config.publicBaseUrl}/${this.config.bucket}`;
  }
}
