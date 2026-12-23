import { NextRequest, NextResponse } from "next/server";
import { connectToDatabase } from "@/lib/Db/db";
import { authRateLimitResponse, enforceAuthRateLimit } from "@/lib/utils/rateLimiter";
import {
    buildAccessTokenCookie,
    buildRefreshTokenCookie,
    InvalidCredentialsError,
    logAuthEventBestEffort,
    loginUser,
} from "@semantask/auth";

function safeIpAddress(req: NextRequest): string {
    const xForwardedFor = req.headers.get("x-forwarded-for") || "";
    return xForwardedFor.split(",")[0]?.trim() || "unknown";
}

export async function POST(req: NextRequest) {
    const ipAddress = safeIpAddress(req);
    const userAgent = req.headers.get("user-agent") || undefined;
    const headerDeviceId = req.headers.get("x-device-id") || undefined;

    try {
        const body = await req.json().catch(() => null);
        const email = String(body?.email || "").trim();
        const password = String(body?.password || "");
        const bodyDeviceId = String(body?.deviceId || "").trim() || undefined;
        const deviceId = bodyDeviceId || headerDeviceId;

        const rateLimit = await enforceAuthRateLimit({
            endpoint: "login",
            ipAddress,
            identifier: email,
            enableBackoff: true,
        });
        if (!rateLimit.allowed) {
            await logAuthEventBestEffort({
                eventType: "login_failed",
                outcome: "failure",
                email,
                ipAddress,
                userAgent,
                reason: "rate_limited",
            });
            return authRateLimitResponse(rateLimit);
        }

        if (!email || !password) {
            await logAuthEventBestEffort({
                eventType: "login_failed",
                outcome: "failure",
                email,
                ipAddress,
                userAgent,
                reason: "missing_credentials",
            });
            return NextResponse.json(
                { success: false, error: "Email and password are required" },
                { status: 400 }
            );
        }

        await connectToDatabase();

        const { user, accessToken, refreshToken } = await loginUser({
            email,
            password,
            deviceId,
            userAgent,
            ipAddress,
        });

        const mustChangePassword = Boolean(user.mustChangePassword);

        await logAuthEventBestEffort({
            eventType: "login_success",
            outcome: "success",
            userId: user._id.toString(),
            email: user.email,
            ipAddress,
            userAgent,
        });

        const response = NextResponse.json({
            success: true,
            user: {
                id: user._id.toString(),
                username: user.username,
                email: user.email,
                role: user.role,
                status: user.status,
                profilePicture: user.profilePicture || null,
                mustChangePassword,
            },
            accessToken,
            // Flagged users receive access-only authorization for password change.
            ...(refreshToken ? { refreshToken } : {}),
        });

        response.headers.append("Set-Cookie", buildAccessTokenCookie(accessToken));
        if (refreshToken && !mustChangePassword) {
            response.headers.append("Set-Cookie", buildRefreshTokenCookie(refreshToken));
        }

        return response;
    } catch (error) {
        const refused = error instanceof InvalidCredentialsError;
        await logAuthEventBestEffort({
            eventType: "login_failed",
            outcome: "failure",
            ipAddress,
            userAgent,
            reason: refused
                ? error.reason
                : error instanceof Error ? error.message : "unknown_error",
        });

        if (refused) {
            return NextResponse.json({ success: false, error: error.message }, { status: 401 });
        }

        console.error("Login error:", error);
        return NextResponse.json({ success: false, error: "Login failed" }, { status: 500 });
    }
}
