import { NextRequest } from "next/server";

jest.mock("@/lib/Db/db", () => ({
    connectToDatabase: jest.fn().mockResolvedValue(undefined),
}));

const enforceAuthRateLimit = jest.fn();
jest.mock("@/lib/utils/rateLimiter", () => {
    const actual = jest.requireActual("@/lib/utils/rateLimiter");
    return {
        authRateLimitResponse: actual.authRateLimitResponse,
        enforceAuthRateLimit: (...args: unknown[]) => enforceAuthRateLimit(...args),
    };
});

class MockOtpAttemptsExceededError extends Error {
    constructor() {
        super("Too many incorrect codes. Request a new OTP.");
        this.name = "OtpAttemptsExceededError";
    }
}

const verifyOtpAndRegisterService = jest.fn();
const logAuthEventBestEffort = jest.fn();
jest.mock("@semantask/auth", () => ({
    OtpAttemptsExceededError: MockOtpAttemptsExceededError,
    verifyOtpAndRegisterService: (...args: unknown[]) => verifyOtpAndRegisterService(...args),
    logAuthEventBestEffort: (...args: unknown[]) => logAuthEventBestEffort(...args),
}));

import { POST } from "../app/api/auth/verify-otp/route";

const body = {
    email: "new-user@example.com",
    otp: "123456",
    name: "New User",
    password: "secret123",
};

function makeRequest(payload: unknown = body) {
    return new NextRequest("http://localhost/api/auth/verify-otp", {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "x-forwarded-for": "203.0.113.7, 10.0.0.1",
        },
        body: JSON.stringify(payload),
    });
}

describe("POST /api/auth/verify-otp", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        enforceAuthRateLimit.mockResolvedValue({ allowed: true, endpoint: "register" });
        verifyOtpAndRegisterService.mockResolvedValue({ _id: "u1" });
    });

    it("rate-limits by client IP and by email before checking the code", async () => {
        const res = await POST(makeRequest());

        expect(res.status).toBe(200);
        expect(enforceAuthRateLimit).toHaveBeenCalledWith({
            endpoint: "register",
            ipAddress: "203.0.113.7",
            identifier: "new-user@example.com",
            enableBackoff: true,
        });
        expect(verifyOtpAndRegisterService).toHaveBeenCalledWith({
            email: "new-user@example.com",
            otp: "123456",
            username: "New User",
            password: "secret123",
        });
    });

    it("refuses with 429 and does not check the code when rate-limited", async () => {
        enforceAuthRateLimit.mockResolvedValue({
            allowed: false,
            endpoint: "register",
            reason: "rate_limited",
            retryAfterSeconds: 30,
        });

        const res = await POST(makeRequest());

        expect(res.status).toBe(429);
        expect(res.headers.get("Retry-After")).toBe("30");
        expect(verifyOtpAndRegisterService).not.toHaveBeenCalled();
        expect(logAuthEventBestEffort).toHaveBeenCalledWith(
            expect.objectContaining({ eventType: "register_failed", reason: "rate_limited" })
        );
    });

    it("rate-limits requests with missing fields too", async () => {
        const res = await POST(makeRequest({ email: "new-user@example.com" }));

        expect(res.status).toBe(400);
        expect(enforceAuthRateLimit).toHaveBeenCalledTimes(1);
        expect(verifyOtpAndRegisterService).not.toHaveBeenCalled();
    });

    it("returns 429 and logs when the code's attempts are used up", async () => {
        verifyOtpAndRegisterService.mockRejectedValue(new MockOtpAttemptsExceededError());

        const res = await POST(makeRequest());

        expect(res.status).toBe(429);
        await expect(res.json()).resolves.toEqual({
            success: false,
            error: "Too many incorrect codes. Request a new OTP.",
        });
        expect(logAuthEventBestEffort).toHaveBeenCalledWith(
            expect.objectContaining({
                eventType: "register_failed",
                email: "new-user@example.com",
                reason: "otp_attempts_exceeded",
            })
        );
    });

    it("keeps a wrong code as a 400", async () => {
        verifyOtpAndRegisterService.mockRejectedValue(new Error("Invalid or expired OTP"));

        const res = await POST(makeRequest());

        expect(res.status).toBe(400);
        await expect(res.json()).resolves.toEqual({
            success: false,
            error: "Invalid or expired OTP",
        });
    });

    it.each([
        ["too short", "short12", "Password must be at least 8 characters"],
        ["over bcrypt's 72 bytes", "a".repeat(73), "Password is too long (at most 72 bytes)"],
        ["whitespace only", " ".repeat(10), "Password is required"],
    ])("refuses a password that is %s before checking the code", async (_label, password, error) => {
        const res = await POST(makeRequest({ ...body, password }));

        expect(res.status).toBe(400);
        await expect(res.json()).resolves.toEqual({ success: false, error });
        expect(verifyOtpAndRegisterService).not.toHaveBeenCalled();
        expect(logAuthEventBestEffort).toHaveBeenCalledWith(
            expect.objectContaining({
                eventType: "register_failed",
                email: "new-user@example.com",
                reason: "weak_password",
            })
        );
    });
});
