import crypto from "node:crypto";
import { OtpStore } from "./store.js";

const OTP_TTL_SECONDS = 10 * 60;
const OTP_LENGTH = 6;
// wrong guesses allowed against one issued code before it is thrown away
export const MAX_VERIFY_ATTEMPTS = 5;
// codes that can be requested for one identifier per window; caps how many fresh sets of
// guesses a brute-force attempt can get by asking for new codes
export const MAX_SENDS_PER_WINDOW = 5;
export const SEND_WINDOW_SECONDS = 60 * 60;

export type OtpVerifyResult = "valid" | "invalid" | "too_many_attempts";

export class OtpSendLimitError extends Error {
  constructor() {
    super("too many codes requested for this identifier, try again later");
  }
}

function hashOtp(otp: string, identifier: string): string {
  // salted with the identifier so a leaked hash isn't directly reusable elsewhere
  return crypto.createHash("sha256").update(`${identifier}:${otp}`).digest("hex");
}

function generateOtp(): string {
  const max = 10 ** OTP_LENGTH;
  return crypto.randomInt(0, max).toString().padStart(OTP_LENGTH, "0");
}

export class OtpService {
  constructor(private store: OtpStore) {}

  async send(identifier: string): Promise<{ otp: string }> {
    const sends = await this.store.incr(`otp-sends:${identifier}`, SEND_WINDOW_SECONDS);
    if (sends > MAX_SENDS_PER_WINDOW) throw new OtpSendLimitError();

    const otp = generateOtp();
    await this.store.set(this.key(identifier), hashOtp(otp, identifier), OTP_TTL_SECONDS);
    // a new code gets a fresh set of guesses
    await this.store.del(this.attemptsKey(identifier));
    // caller decides whether to actually return this (dev-only) or dispatch via SMS/email provider
    return { otp };
  }

  async verify(identifier: string, otp: string): Promise<OtpVerifyResult> {
    const key = this.key(identifier);
    const storedHash = await this.store.get(key);
    if (!storedHash) return "invalid";

    if (storedHash === hashOtp(otp, identifier)) {
      await this.store.del(key);
      await this.store.del(this.attemptsKey(identifier));
      return "valid";
    }

    const attempts = await this.store.incr(this.attemptsKey(identifier), OTP_TTL_SECONDS);
    if (attempts >= MAX_VERIFY_ATTEMPTS) {
      // burn the code so further guesses can't succeed even if one is right
      await this.store.del(key);
      return "too_many_attempts";
    }
    return "invalid";
  }

  private key(identifier: string): string {
    return `otp:${identifier}`;
  }

  private attemptsKey(identifier: string): string {
    return `otp-attempts:${identifier}`;
  }
}
