import { describe, expect, it } from "vitest";
import { MAX_SENDS_PER_WINDOW, MAX_VERIFY_ATTEMPTS, OtpSendLimitError, OtpService } from "./service.js";
import { InMemoryOtpStore } from "./store.js";

describe("OtpService", () => {
  it("verifies a correct otp and consumes it", async () => {
    const service = new OtpService(new InMemoryOtpStore());
    const { otp } = await service.send("+911234567890");

    expect(await service.verify("+911234567890", otp)).toBe("valid");
    // consumed -- second verify with the same code must fail
    expect(await service.verify("+911234567890", otp)).toBe("invalid");
  });

  it("rejects a wrong otp", async () => {
    const service = new OtpService(new InMemoryOtpStore());
    await service.send("+911234567890");

    expect(await service.verify("+911234567890", "000000")).toBe("invalid");
  });

  it("rejects verify with no otp ever sent", async () => {
    const service = new OtpService(new InMemoryOtpStore());

    expect(await service.verify("+911234567890", "123456")).toBe("invalid");
  });

  it("keeps otps for different identifiers independent", async () => {
    const service = new OtpService(new InMemoryOtpStore());
    const { otp: otpA } = await service.send("user-a@example.com");
    await service.send("user-b@example.com");

    expect(await service.verify("user-b@example.com", otpA)).toBe("invalid");
  });

  it("discards the code after too many wrong guesses, even if the next guess is right", async () => {
    const service = new OtpService(new InMemoryOtpStore());
    const { otp } = await service.send("+919999999999");
    const wrong = otp === "000000" ? "111111" : "000000";

    for (let i = 1; i < MAX_VERIFY_ATTEMPTS; i++) {
      expect(await service.verify("+919999999999", wrong)).toBe("invalid");
    }
    expect(await service.verify("+919999999999", wrong)).toBe("too_many_attempts");
    expect(await service.verify("+919999999999", otp)).toBe("invalid");
  });

  it("gives a newly sent code a fresh set of attempts", async () => {
    const service = new OtpService(new InMemoryOtpStore());
    await service.send("+918888888888");
    for (let i = 1; i < MAX_VERIFY_ATTEMPTS; i++) {
      await service.verify("+918888888888", "not-it");
    }
    const { otp } = await service.send("+918888888888");

    expect(await service.verify("+918888888888", "not-it")).toBe("invalid");
    expect(await service.verify("+918888888888", otp)).toBe("valid");
  });

  it("refuses to send more codes than the window allows", async () => {
    const service = new OtpService(new InMemoryOtpStore());
    for (let i = 0; i < MAX_SENDS_PER_WINDOW; i++) {
      await service.send("+917777777777");
    }

    await expect(service.send("+917777777777")).rejects.toBeInstanceOf(OtpSendLimitError);
    await expect(service.send("+916666666666")).resolves.toHaveProperty("otp");
  });
});
