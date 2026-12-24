import { describe, expect, it } from "vitest";
import { S3PhotoUploadUrlProvider, photoStorageConfigFromEnv } from "./s3-upload-url.js";

// presigning is pure local crypto in the AWS SDK, no network call, so fake credentials are enough
process.env.AWS_ACCESS_KEY_ID = "test-access-key";
process.env.AWS_SECRET_ACCESS_KEY = "test-secret-key";

const userId = "11111111-1111-1111-1111-111111111111";

describe("photoStorageConfigFromEnv", () => {
  it("requires a bucket", () => {
    expect(() => photoStorageConfigFromEnv({})).toThrow("PHOTO_UPLOAD_BUCKET is not set");
  });

  it("reads the optional endpoint and trims a trailing slash off the public base", () => {
    expect(
      photoStorageConfigFromEnv({
        PHOTO_UPLOAD_BUCKET: "photos",
        PHOTO_UPLOAD_ENDPOINT: "http://minio:9000",
        PHOTO_PUBLIC_BASE_URL: "https://app.example/",
      }),
    ).toEqual({ bucket: "photos", region: "us-east-1", endpoint: "http://minio:9000", publicBaseUrl: "https://app.example" });
  });

  it("treats an empty endpoint as plain AWS S3", () => {
    expect(photoStorageConfigFromEnv({ PHOTO_UPLOAD_BUCKET: "photos", PHOTO_UPLOAD_ENDPOINT: "" }).endpoint).toBeUndefined();
  });
});

describe("S3PhotoUploadUrlProvider", () => {
  it("keeps the AWS S3 URLs when no endpoint is set", async () => {
    const provider = new S3PhotoUploadUrlProvider({ bucket: "photos", region: "us-east-1", publicBaseUrl: "" });
    const { uploadUrl, publicUrl } = await provider.createUploadUrl(userId, "image/png");

    expect(uploadUrl).toMatch(/^https:\/\/photos\.s3\.([a-z0-9-]+\.)?amazonaws\.com\/profile-photos\//);
    expect(uploadUrl).toContain("X-Amz-Signature=");
    expect(publicUrl).toMatch(/^https:\/\/photos\.s3\.amazonaws\.com\/profile-photos\/.+\.png$/);
  });

  it("returns same-origin relative URLs for a custom endpoint with no public base", async () => {
    const provider = new S3PhotoUploadUrlProvider({
      bucket: "unblur-photos",
      region: "us-east-1",
      endpoint: "http://minio:9000",
      publicBaseUrl: "",
    });
    const { uploadUrl, publicUrl } = await provider.createUploadUrl(userId, "image/jpeg");

    expect(uploadUrl).toMatch(/^\/unblur-photos\/profile-photos\/.+\?/);
    expect(uploadUrl).toContain("X-Amz-Signature=");
    expect(uploadUrl).not.toContain("minio");
    expect(publicUrl).toMatch(/^\/unblur-photos\/profile-photos\/.+\.jpg$/);
  });

  it("puts the public base in front when one is set", async () => {
    const provider = new S3PhotoUploadUrlProvider({
      bucket: "unblur-photos",
      region: "us-east-1",
      endpoint: "http://minio:9000",
      publicBaseUrl: "https://app.example",
    });
    const { uploadUrl, publicUrl } = await provider.createUploadUrl(userId, "image/webp");
    expect(uploadUrl.startsWith("https://app.example/unblur-photos/")).toBe(true);
    expect(publicUrl.startsWith("https://app.example/unblur-photos/")).toBe(true);
  });
});

describe("S3PhotoUploadUrlProvider upload URL checksums", () => {
  it("does not sign a body checksum into the upload URL", async () => {
    const provider = new S3PhotoUploadUrlProvider({ bucket: "photos", region: "us-east-1", publicBaseUrl: "" });
    const { uploadUrl } = await provider.createUploadUrl(userId, "image/png");
    const params = new URL(uploadUrl).searchParams;

    expect(params.has("x-amz-checksum-crc32")).toBe(false);
    expect(params.has("x-amz-sdk-checksum-algorithm")).toBe(false);
  });
});

describe("S3PhotoUploadUrlProvider.isOwnPhotoUrl", () => {
  const custom = new S3PhotoUploadUrlProvider({
    bucket: "photos",
    region: "us-east-1",
    endpoint: "http://objectstore:8333",
    publicBaseUrl: "https://app.example",
  });

  it("accepts the public URL it issued to the same user", async () => {
    const { publicUrl } = await custom.createUploadUrl(userId, "image/png");
    expect(custom.isOwnPhotoUrl(userId, publicUrl)).toBe(true);
  });

  it("accepts its own AWS S3 URL when no endpoint is set", async () => {
    const aws = new S3PhotoUploadUrlProvider({ bucket: "photos", region: "us-east-1", publicBaseUrl: "" });
    const { publicUrl } = await aws.createUploadUrl(userId, "image/jpeg");
    expect(aws.isOwnPhotoUrl(userId, publicUrl)).toBe(true);
  });

  it("rejects another user's photo, outside URLs and anything appended to the key", async () => {
    const { publicUrl } = await custom.createUploadUrl(userId, "image/png");
    const otherUser = "22222222-2222-2222-2222-222222222222";

    expect(custom.isOwnPhotoUrl(otherUser, publicUrl)).toBe(false);
    expect(custom.isOwnPhotoUrl(userId, "https://evil.example/tracker.png")).toBe(false);
    expect(custom.isOwnPhotoUrl(userId, `${publicUrl}?x=1`)).toBe(false);
    expect(custom.isOwnPhotoUrl(userId, publicUrl.replace(".png", "/../../x.png"))).toBe(false);
    expect(custom.isOwnPhotoUrl(userId, "javascript:alert(1)")).toBe(false);
  });
});

