import { describe, expect, it, vi } from "vitest";
import {
    checkPasswordPolicy,
    passwordPolicyMessage,
    PASSWORD_MAX_BYTES,
    PASSWORD_MIN_LENGTH,
} from "@semantask/types";

const { userModel } = vi.hoisted(() => ({
    userModel: { findOne: vi.fn(), create: vi.fn() },
}));
vi.mock("@/models/User", () => ({ User: userModel }));

import { assertPasswordPolicy, PasswordPolicyError } from "../password/policy";
import { registerService } from "../services/register.service";

describe("shared password policy", () => {
    it("requires at least the minimum number of characters", () => {
        expect(PASSWORD_MIN_LENGTH).toBe(8);
        expect(checkPasswordPolicy("a".repeat(7))).toBe("too_short");
        expect(checkPasswordPolicy("a".repeat(8))).toBeNull();
    });

    it("counts characters, not UTF-16 units, toward the minimum", () => {
        // Each emoji is two UTF-16 units; four of them are only four characters.
        expect(checkPasswordPolicy("😀".repeat(4))).toBe("too_short");
        expect(checkPasswordPolicy("😀".repeat(8))).toBeNull();
    });

    it("refuses passwords longer than bcrypt hashes, measured in UTF-8 bytes", () => {
        expect(PASSWORD_MAX_BYTES).toBe(72);
        expect(checkPasswordPolicy("a".repeat(72))).toBeNull();
        expect(checkPasswordPolicy("a".repeat(73))).toBe("too_long");
        // 4 bytes per emoji: 18 fit in 72 bytes, 19 do not.
        expect(checkPasswordPolicy("😀".repeat(18))).toBeNull();
        expect(checkPasswordPolicy("😀".repeat(19))).toBe("too_long");
        // 2 bytes per "é": 36 fit, 37 do not.
        expect(checkPasswordPolicy("é".repeat(36))).toBeNull();
        expect(checkPasswordPolicy("é".repeat(37))).toBe("too_long");
    });

    it("treats missing, non-string and whitespace-only passwords as missing", () => {
        expect(checkPasswordPolicy(undefined)).toBe("missing");
        expect(checkPasswordPolicy(12345678)).toBe("missing");
        expect(checkPasswordPolicy("")).toBe("missing");
        expect(checkPasswordPolicy(" ".repeat(10))).toBe("missing");
    });

    it("checks the password as it will be hashed, without trimming", () => {
        expect(checkPasswordPolicy(" abcdefg")).toBeNull();
        expect(checkPasswordPolicy(" abcdef ")).toBeNull();
    });

    it("has a message for every violation", () => {
        expect(passwordPolicyMessage("missing")).toBe("Password is required");
        expect(passwordPolicyMessage("too_short")).toBe("Password must be at least 8 characters");
        expect(passwordPolicyMessage("too_long")).toBe("Password is too long (at most 72 bytes)");
    });

    it("assertPasswordPolicy throws a PasswordPolicyError naming the violation", () => {
        expect(() => assertPasswordPolicy("long-enough")).not.toThrow();
        try {
            assertPasswordPolicy("short");
            throw new Error("expected a PasswordPolicyError");
        } catch (error) {
            expect(error).toBeInstanceOf(PasswordPolicyError);
            expect((error as PasswordPolicyError).violation).toBe("too_short");
            expect((error as Error).message).toBe("Password must be at least 8 characters");
        }
    });

    it("registerService refuses a weak password before touching the database", async () => {
        await expect(
            registerService({ username: "New", email: "new@example.com", password: "short" })
        ).rejects.toBeInstanceOf(PasswordPolicyError);
        expect(userModel.findOne).not.toHaveBeenCalled();
        expect(userModel.create).not.toHaveBeenCalled();
    });
});
