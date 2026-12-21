import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/Db/db";
import { authRateLimitResponse, enforceAuthRateLimit } from "@/lib/utils/rateLimiter";
import {
    logAuthEventBestEffort,
    OtpAttemptsExceededError,
    verifyOtpAndRegisterService,
} from "@semantask/auth";
import { checkPasswordPolicy, passwordPolicyMessage } from "@semantask/types";

function safeIpAddress(req: NextRequest): string {
    const xForwardedFor = req.headers.get("x-forwarded-for") || "";
    return xForwardedFor.split(",")[0]?.trim() || "unknown";
}

export async function POST(req: NextRequest) {
    const ipAddress = safeIpAddress(req);
    const userAgent = req.headers.get("user-agent") || undefined;
    let email = "";

    try {
        const body = await req.json();
        email = String(body?.email || "").trim();
        const otp = String(body?.otp || "");
        const name = String(body?.name || "");
        const password = String(body?.password || "");

        // This is the only route that creates password accounts, so it uses the
        // "register" limits, per IP and per email.
        const rateLimit = await enforceAuthRateLimit({
            endpoint: "register",
            ipAddress,
            identifier: email,
            enableBackoff: true,
        });
        if (!rateLimit.allowed) {
            await logAuthEventBestEffort({
                eventType: "register_failed",
                outcome: "failure",
                email,
                ipAddress,
                userAgent,
                reason: "rate_limited",
            });
            return authRateLimitResponse(rateLimit);
        }

        if (!email || !otp || !name || !password) {
            return NextResponse.json({ success: false, error: "Email, OTP, name and password are required" }, { status: 400 });
        }

        await connectToDatabase();

        // Refuse a weak password before touching the code, so the user can fix
        // it and retry with the same OTP.
        const policyViolation = checkPasswordPolicy(password);
        if (policyViolation) {
            await logAuthEventBestEffort({
                eventType: "register_failed",
                outcome: "failure",
                email,
                ipAddress,
                userAgent,
                reason: "weak_password",
            });
            return NextResponse.json(
                { success: false, error: passwordPolicyMessage(policyViolation) },
                { status: 400 }
            );
        }

        await verifyOtpAndRegisterService({
            email,
            otp,
            username: name,
            password,
        });

        return NextResponse.json({ success: true, message: "OTP verified successfully" });
    } catch (error) {
        if (error instanceof OtpAttemptsExceededError) {
            await logAuthEventBestEffort({
                eventType: "register_failed",
                outcome: "failure",
                email,
                ipAddress,
                userAgent,
                reason: "otp_attempts_exceeded",
            });
            return NextResponse.json({ success: false, error: error.message }, { status: 429 });
        }
        console.log("Verify OTP error:", error);
        if (error instanceof Error) {
            return NextResponse.json({ success: false, error: error.message }, { status: 400 });
        }
        return NextResponse.json({ success: false, error: "Failed to verify OTP" }, { status: 500 });
    }
}
