import {
    checkPasswordPolicy,
    passwordPolicyMessage,
    type PasswordPolicyViolation,
} from "@semantask/types";

export class PasswordPolicyError extends Error {
    readonly violation: PasswordPolicyViolation;

    constructor(violation: PasswordPolicyViolation) {
        super(passwordPolicyMessage(violation));
        this.name = "PasswordPolicyError";
        this.violation = violation;
    }
}

/** Throws `PasswordPolicyError` unless the password meets the shared policy. */
export function assertPasswordPolicy(password: unknown): asserts password is string {
    const violation = checkPasswordPolicy(password);
    if (violation) {
        throw new PasswordPolicyError(violation);
    }
}
