import { NextRequest } from "next/server";

jest.mock("@/lib/Db/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("@/lib/utils/rateLimiter", () => ({
    enforceAuthRateLimit: jest.fn().mockResolvedValue({ allowed: true, endpoint: "login" }),
    authRateLimitResponse: jest.fn(),
}));

const loginUser = jest.fn();
const logAuthEventBestEffort = jest.fn();
jest.mock("@semantask/auth", () => ({
    loginUser: (...args: unknown[]) => loginUser(...args),
    logAuthEventBestEffort: (...args: unknown[]) => logAuthEventBestEffort(...args),
    InvalidCredentialsError: class InvalidCredentialsError extends Error {
        constructor(readonly reason: string) {
            super("Invalid email or password");
        }
    },
    buildAccessTokenCookie: (token: string) => `accessToken=${token}`,
    buildRefreshTokenCookie: (token: string) => `refreshToken=${token}`,
}));

import { InvalidCredentialsError } from "@semantask/auth";
import { POST } from "../app/api/auth/login/route";

function login(body = JSON.stringify({ email: "person@example.com", password: "some-password" })) {
    return POST(
        new NextRequest("http://localhost/api/auth/login", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
        })
    );
}

describe("POST /api/auth/login", () => {
    beforeEach(() => jest.clearAllMocks());

    it.each([
        "User not found",
        "Password login is not enabled for this account",
        "Invalid password",
        "Account is not active",
    ] as const)("answers the same way and audits the reason: %s", async (reason) => {
        loginUser.mockRejectedValue(new InvalidCredentialsError(reason));

        const res = await login();

        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ success: false, error: "Invalid email or password" });
        expect(res.headers.get("set-cookie")).toBeNull();
        expect(logAuthEventBestEffort).toHaveBeenCalledWith(
            expect.objectContaining({ eventType: "login_failed", outcome: "failure", reason })
        );
    });

    it("keeps internal errors out of the response", async () => {
        const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
        loginUser.mockRejectedValue(new Error("connect ECONNREFUSED db.internal:27017"));

        const res = await login();

        expect(res.status).toBe(500);
        expect(await res.json()).toEqual({ success: false, error: "Login failed" });
        expect(logAuthEventBestEffort).toHaveBeenCalledWith(
            expect.objectContaining({ reason: "connect ECONNREFUSED db.internal:27017" })
        );
        consoleError.mockRestore();
    });

    it("refuses a body that is not JSON", async () => {
        const res = await login("not json");

        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ success: false, error: "Email and password are required" });
        expect(loginUser).not.toHaveBeenCalled();
    });
});
