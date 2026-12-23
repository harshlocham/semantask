import { comparePasswordOrPlaceholder } from "../password/compare";
import { generateAccessToken } from "../tokens/generate";
import { createUserSession } from "../session/create-session";
import { User } from "@/models/User";

export type LoginFailureReason =
    | "User not found"
    | "Password login is not enabled for this account"
    | "Invalid password"
    | "Account is not active";

/**
 * Every rejected login looks the same to the caller, so it reveals neither that
 * an account exists nor that a password was right. `reason` is for the audit log
 * only and must never reach the response.
 */
export class InvalidCredentialsError extends Error {
    readonly reason: LoginFailureReason;

    constructor(reason: LoginFailureReason) {
        super("Invalid email or password");
        this.name = "InvalidCredentialsError";
        this.reason = reason;
    }
}

function normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
}

export const loginUser = async ({
    email,
    password,
    deviceId,
    userAgent,
    ipAddress,
}: {
    email: string;
    password: string;
    deviceId?: string;
    userAgent?: string;
    ipAddress?: string;
}) => {
    const user = await User.findOne({ email: normalizeEmail(email) });
    // Compare before any check, so every failure takes as long as a wrong password.
    const isValid = await comparePasswordOrPlaceholder(password, user?.password);

    if (!user) throw new InvalidCredentialsError("User not found");
    if (!user.password) {
        throw new InvalidCredentialsError("Password login is not enabled for this account");
    }
    if (!isValid) throw new InvalidCredentialsError("Invalid password");
    if (user.status && user.status !== "active") {
        throw new InvalidCredentialsError("Account is not active");
    }

    const accessToken = generateAccessToken({
        sub: user._id.toString(),
        role: user.role,
        tokenVersion: user.tokenVersion || 0,
        type: "access",
    });

    // Flagged accounts get a short-lived access token only (for change-password).
    // No refresh session — ordinary auth requires completing the password change.
    if (user.mustChangePassword) {
        return {
            user,
            accessToken,
            refreshToken: undefined,
        };
    }

    const { refreshToken } = await createUserSession({
        userId: user._id.toString(),
        deviceId,
        userAgent,
        ipAddress,
        tokenVersion: user.tokenVersion || 0,
    });

    return {
        user,
        accessToken,
        refreshToken,
    };
};