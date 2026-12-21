import { NextRequest } from "next/server";

jest.mock("@/lib/Db/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/lib/utils/rateLimiter", () => ({
    enforceAuthRateLimit: jest.fn().mockResolvedValue({ allowed: true, endpoint: "change_password" }),
    authRateLimitResponse: jest.fn(),
}));

jest.mock("@/lib/utils/auth/validateAuthUser", () => ({
    validateAuthUser: jest.fn().mockResolvedValue({ id: "user-1" }),
}));

jest.mock("@/lib/utils/auth/userStateCache", () => ({
    clearCachedUserState: jest.fn().mockResolvedValue(undefined),
}));

const changePasswordService = jest.fn();
const logAuthEventBestEffort = jest.fn();
jest.mock("@semantask/auth", () => ({
    changePasswordService: (...args: unknown[]) => changePasswordService(...args),
    logAuthEventBestEffort: (...args: unknown[]) => logAuthEventBestEffort(...args),
    authConfig: { cookie: { accessToken: "accessToken", refreshToken: "refreshToken" } },
    buildExpiredCookie: (name: string) => `${name}=; Max-Age=0`,
}));

import { POST } from "../app/api/auth/change-password/route";

function makeRequest(newPassword: string) {
    return new NextRequest("http://localhost/api/auth/change-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ oldPassword: "current-pass", newPassword }),
    });
}

describe("POST /api/auth/change-password", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        changePasswordService.mockResolvedValue({ tokenVersionBefore: 0, tokenVersionAfter: 1 });
    });

    it.each([
        ["too short", "short12", "Password must be at least 8 characters"],
        ["over bcrypt's 72 bytes", "a".repeat(73), "Password is too long (at most 72 bytes)"],
    ])("refuses a new password that is %s with the shared policy message", async (_label, newPassword, error) => {
        const res = await POST(makeRequest(newPassword));

        expect(res.status).toBe(400);
        await expect(res.json()).resolves.toEqual({ error });
        expect(changePasswordService).not.toHaveBeenCalled();
        expect(logAuthEventBestEffort).toHaveBeenCalledWith(
            expect.objectContaining({ eventType: "password_change_failed", reason: "weak_password" })
        );
    });

    it("accepts a password at the minimum length", async () => {
        const res = await POST(makeRequest("12345678"));

        expect(res.status).toBe(200);
        expect(changePasswordService).toHaveBeenCalledWith({
            userId: "user-1",
            oldPassword: "current-pass",
            newPassword: "12345678",
        });
    });
});
