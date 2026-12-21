import fs from "node:fs";
import path from "node:path";

// Accounts are created only after the email OTP is verified
// (POST /api/auth/verify-otp -> verifyOtpAndRegisterService). A route that
// calls registerService directly would create a verified account for an
// address nobody proved they own (issue #222).

const apiRoot = path.join(__dirname, "..", "app", "api");

function listRouteFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return listRouteFiles(full);
        return /^route\.(ts|tsx|js)$/.test(entry.name) ? [full] : [];
    });
}

describe("account creation routes", () => {
    it("has no unverified register route", () => {
        const registerDir = path.join(apiRoot, "auth", "register");
        expect(fs.existsSync(registerDir)).toBe(false);
    });

    it("never calls registerService from an API route", () => {
        const offenders = listRouteFiles(apiRoot).filter((file) =>
            /\bregisterService\b/.test(fs.readFileSync(file, "utf8"))
        );
        expect(offenders.map((file) => path.relative(apiRoot, file))).toEqual([]);
    });

    it("creates accounts through the OTP verification route", () => {
        const verifyOtp = fs.readFileSync(
            path.join(apiRoot, "auth", "verify-otp", "route.ts"),
            "utf8"
        );
        expect(verifyOtp).toMatch(/await\s+verifyOtpAndRegisterService\s*\(/);
    });
});
