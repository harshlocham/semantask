/**
 * The one password rule. Every server path that sets a password enforces it
 * (`@semantask/auth`), and clients show the same rule before submitting.
 * It applies only when a password is set; logging in with an older, shorter
 * password still works.
 */

export const PASSWORD_MIN_LENGTH = 8;

/** bcrypt ignores everything past 72 bytes, so longer passwords are refused. */
export const PASSWORD_MAX_BYTES = 72;

export type PasswordPolicyViolation = "missing" | "too_short" | "too_long";

function utf8ByteLength(value: string): number {
    let bytes = 0;
    for (const char of value) {
        const codePoint = char.codePointAt(0) ?? 0;
        bytes += codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
    }
    return bytes;
}

/**
 * Checks the password exactly as it will be hashed (no trimming). Length is
 * counted in characters, so an emoji counts once. Whitespace-only passwords
 * count as missing.
 */
export function checkPasswordPolicy(password: unknown): PasswordPolicyViolation | null {
    if (typeof password !== "string" || password.trim().length === 0) {
        return "missing";
    }
    if (Array.from(password).length < PASSWORD_MIN_LENGTH) {
        return "too_short";
    }
    if (utf8ByteLength(password) > PASSWORD_MAX_BYTES) {
        return "too_long";
    }
    return null;
}

export function passwordPolicyMessage(violation: PasswordPolicyViolation): string {
    switch (violation) {
        case "missing":
            return "Password is required";
        case "too_short":
            return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
        case "too_long":
            return `Password is too long (at most ${PASSWORD_MAX_BYTES} bytes)`;
    }
}
