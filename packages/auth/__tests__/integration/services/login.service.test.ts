import bcrypt from "bcryptjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";
import { PASSWORD_HASH_ROUNDS } from "../../../password/hash.js";
import { InvalidCredentialsError, loginUser } from "../../../services/login.service.js";
import { verifyAccessToken } from "../../../tokens/verify.js";
import { verifySession } from "../../../session/verify-session.js";
import { SessionModel } from "../../../repositories/sessionModel.js";
import { User } from "../../../../db/models/User.js";
import { useTestDb } from "../../helpers/db.js";
import { createUser } from "../../helpers/factories/user.factory.js";

useTestDb();

const PASSWORD = "s3cret-p4ssword";

function countSessions(userId: string): Promise<number> {
    return SessionModel.countDocuments({ userId: new Types.ObjectId(userId) });
}

describe("services/login.service (db integration)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("happy path", () => {
        it("returns the user and tokens and persists a verifiable session", async () => {
            const user = await createUser({ plainPassword: PASSWORD });
            const userId = user._id.toString();

            const result = await loginUser({ email: user.email, password: PASSWORD });

            expect(result.user._id.toString()).toBe(userId);

            // Access token is valid and carries the subject.
            const accessPayload = verifyAccessToken(result.accessToken);
            expect(accessPayload.sub).toBe(userId);

            // Refresh token resolves to a real, persisted session for this user.
            const { session, payload } = await verifySession(result.refreshToken);
            expect(payload.sub).toBe(userId);
            expect(String(session.userId)).toBe(userId);

            expect(await countSessions(userId)).toBe(1);
        });

        it("embeds the user's role and tokenVersion in the access token", async () => {
            const user = await createUser({
                plainPassword: PASSWORD,
                role: "admin",
                tokenVersion: 9,
            });

            const result = await loginUser({ email: user.email, password: PASSWORD });
            const payload = verifyAccessToken(result.accessToken);

            expect(payload.role).toBe("admin");
            expect(payload.tokenVersion).toBe(9);
        });

        it("normalizes the email (case-insensitive, trimmed)", async () => {
            const user = await createUser({
                plainPassword: PASSWORD,
                email: "casetest@example.com",
            });

            const result = await loginUser({
                email: "  CaseTest@Example.COM  ",
                password: PASSWORD,
            });

            expect(result.user._id.toString()).toBe(user._id.toString());
        });

        it("issues access-only authorization when mustChangePassword is set", async () => {
            const user = await createUser({ plainPassword: PASSWORD });
            const userId = user._id.toString();
            await User.findByIdAndUpdate(userId, { mustChangePassword: true });

            const result = await loginUser({ email: user.email, password: PASSWORD });

            expect(result.user.mustChangePassword).toBe(true);
            expect(result.accessToken).toBeTruthy();
            expect(result.refreshToken).toBeUndefined();
            // No ordinary refresh session — flagged users cannot continue normal auth.
            expect(await countSessions(userId)).toBe(0);
            expect(verifyAccessToken(result.accessToken).sub).toBe(userId);
        });
    });

    describe("failure paths", () => {
        const failures = [
            ["the user does not exist", null, PASSWORD, "User not found"],
            [
                "the account has no password (OAuth-only)",
                { authProviders: ["google"], googleSub: "google-123" },
                PASSWORD,
                "Password login is not enabled for this account",
            ],
            ["the password is wrong", { plainPassword: PASSWORD }, "wrong-password", "Invalid password"],
            [
                "the account is banned and the password is right",
                { plainPassword: PASSWORD, status: "banned" },
                PASSWORD,
                "Account is not active",
            ],
            [
                "the account is banned and the password is wrong",
                { plainPassword: PASSWORD, status: "banned" },
                "wrong-password",
                "Invalid password",
            ],
        ] as const;

        it.each(failures)("fails the same way when %s", async (_case, account, password, reason) => {
            const user = account
                ? await createUser(account as Parameters<typeof createUser>[0])
                : null;
            const compare = vi.spyOn(bcrypt, "compare");

            const error = await loginUser({
                email: user?.email ?? "nobody@example.com",
                password,
            }).catch((e: unknown) => e);

            expect(error).toBeInstanceOf(InvalidCredentialsError);
            expect((error as InvalidCredentialsError).message).toBe("Invalid email or password");
            // Only the audit log sees why.
            expect((error as InvalidCredentialsError).reason).toBe(reason);

            // Each failure costs one comparison at the same strength, so timing
            // does not tell them apart either.
            expect(compare).toHaveBeenCalledTimes(1);
            expect(bcrypt.getRounds(compare.mock.calls[0]![1])).toBe(PASSWORD_HASH_ROUNDS);

            if (user) {
                expect(await countSessions(user._id.toString())).toBe(0);
            }
        });
    });
});
