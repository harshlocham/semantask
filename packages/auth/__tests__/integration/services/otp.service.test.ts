import { beforeEach, describe, expect, it, vi } from "vitest";
import { comparePassword } from "../../../password/compare.js";
import Otp from "../../../../db/models/OTP.js";
import { User } from "../../../../db/models/User.js";
import { hashPassword } from "../../../password/hash.js";
import {
    OTP_MAX_ATTEMPTS,
    OtpAttemptsExceededError,
    verifyEmailOtpService,
    verifyOtpAndRegisterService,
} from "../../../services/otp.service.js";
import { useTestDb } from "../../helpers/db.js";

// Count real comparisons: the cap is about how many guesses get checked.
vi.mock("../../../password/compare.js", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../../../password/compare.js")>();
    return { ...actual, comparePassword: vi.fn(actual.comparePassword) };
});

useTestDb();

const EMAIL = "otp-user@example.com";
const CODE = "123456";
const WRONG = "000000";

async function issueCode(fields: Record<string, unknown> = {}) {
    await Otp.collection.insertOne({
        email: EMAIL,
        otp: await hashPassword(CODE),
        createdAt: new Date(),
        ...fields,
    });
}

const FRESH = "654321";

// What sendEmailOtpService does on a resend: drop every code, store a new one.
async function resendCode() {
    await Otp.deleteMany({ email: EMAIL });
    await Otp.collection.insertOne({
        email: EMAIL,
        otp: await hashPassword(FRESH),
        createdAt: new Date(),
    });
}

async function guess(otp: string) {
    return verifyEmailOtpService({ email: EMAIL, otp }).then(
        () => "ok" as const,
        (error: unknown) => error
    );
}

describe("services/otp.service (db integration)", () => {
    beforeEach(() => {
        vi.mocked(comparePassword).mockClear();
    });

    it("accepts the right code on the last allowed attempt", async () => {
        await issueCode();
        for (let i = 1; i < OTP_MAX_ATTEMPTS; i++) {
            await expect(verifyEmailOtpService({ email: EMAIL, otp: WRONG })).rejects.toThrow(
                "Invalid or expired OTP"
            );
        }

        await expect(verifyEmailOtpService({ email: EMAIL, otp: CODE })).resolves.toBeUndefined();
        expect(await Otp.countDocuments({ email: EMAIL })).toBe(0);
    });

    it("deletes the code after the attempts run out, so the right code no longer works", async () => {
        await issueCode();
        for (let i = 1; i < OTP_MAX_ATTEMPTS; i++) {
            await expect(verifyEmailOtpService({ email: EMAIL, otp: WRONG })).rejects.toThrow(
                "Invalid or expired OTP"
            );
        }
        await expect(verifyEmailOtpService({ email: EMAIL, otp: WRONG })).rejects.toBeInstanceOf(
            OtpAttemptsExceededError
        );

        expect(await Otp.countDocuments({ email: EMAIL })).toBe(0);
        await expect(verifyEmailOtpService({ email: EMAIL, otp: CODE })).rejects.toThrow(
            "Invalid or expired OTP"
        );
    });

    it("checks at most the allowed number of parallel guesses", async () => {
        await issueCode();

        // Every guess claims an attempt before comparing, so twenty concurrent
        // guesses get exactly OTP_MAX_ATTEMPTS comparisons and no more.
        const results = await Promise.all(Array.from({ length: 20 }, () => guess(WRONG)));

        expect(vi.mocked(comparePassword)).toHaveBeenCalledTimes(OTP_MAX_ATTEMPTS);
        expect(results.some((result) => result instanceof OtpAttemptsExceededError)).toBe(true);
        expect(await Otp.countDocuments({ email: EMAIL })).toBe(0);
        await expect(verifyEmailOtpService({ email: EMAIL, otp: CODE })).rejects.toThrow(
            "Invalid or expired OTP"
        );
    });

    it("still verifies a code issued before the attempts field existed", async () => {
        await issueCode(); // inserted without `attempts`, like a pre-deploy document
        const raw = await Otp.collection.findOne({ email: EMAIL });
        expect(raw).not.toHaveProperty("attempts");

        await expect(verifyEmailOtpService({ email: EMAIL, otp: WRONG })).rejects.toThrow(
            "Invalid or expired OTP"
        );
        const afterGuess = await Otp.collection.findOne({ email: EMAIL });
        expect(afterGuess?.attempts).toBe(1);

        await expect(verifyEmailOtpService({ email: EMAIL, otp: CODE })).resolves.toBeUndefined();
    });

    it("does not create an account once the attempts are used up", async () => {
        await issueCode({ attempts: OTP_MAX_ATTEMPTS });

        await expect(
            verifyOtpAndRegisterService({
                email: EMAIL,
                otp: CODE,
                username: "Otp User",
                password: "secret123",
            })
        ).rejects.toBeInstanceOf(OtpAttemptsExceededError);
        expect(await User.countDocuments({ email: EMAIL })).toBe(0);
    });

    it("keeps a resent code when the last wrong guess for the old one lands during the resend", async () => {
        await issueCode({ attempts: OTP_MAX_ATTEMPTS - 1 });
        // The resend completes while the final guess is still being compared.
        vi.mocked(comparePassword).mockImplementationOnce(async () => {
            await resendCode();
            return false;
        });

        await expect(verifyEmailOtpService({ email: EMAIL, otp: WRONG })).rejects.toBeInstanceOf(
            OtpAttemptsExceededError
        );

        expect(await Otp.countDocuments({ email: EMAIL })).toBe(1);
        await expect(verifyEmailOtpService({ email: EMAIL, otp: FRESH })).resolves.toBeUndefined();
    });

    it("keeps a resent code when a guess at a used-up code lands during the resend", async () => {
        await issueCode({ attempts: OTP_MAX_ATTEMPTS });
        // The claim finds nothing (the old code is used up); the resend lands
        // before the cleanup runs.
        const realClaim = Otp.findOneAndUpdate.bind(Otp);
        const claim = vi.spyOn(Otp, "findOneAndUpdate").mockImplementationOnce(((
            ...args: Parameters<typeof Otp.findOneAndUpdate>
        ) =>
            realClaim(...args)
                .exec()
                .then(async (record) => {
                    await resendCode();
                    return record;
                })) as unknown as typeof Otp.findOneAndUpdate);

        try {
            await expect(verifyEmailOtpService({ email: EMAIL, otp: CODE })).rejects.toThrow(
                "Invalid or expired OTP"
            );
        } finally {
            claim.mockRestore();
        }

        expect(await Otp.countDocuments({ email: EMAIL })).toBe(1);
        await expect(verifyEmailOtpService({ email: EMAIL, otp: FRESH })).resolves.toBeUndefined();
    });
});
