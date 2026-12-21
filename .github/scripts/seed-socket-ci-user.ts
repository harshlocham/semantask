/**
 * Seeds one verified, active user for the socket WebSocket CI check.
 *
 * Accounts are only created over HTTP after email OTP verification, which CI
 * cannot complete, so the user is written straight to Mongo (as the Playwright
 * seed in apps/web/e2e/seed.ts does). The check then signs in through
 * POST /api/auth/login to get a real access cookie.
 *
 * Usage: MONGODB_URI=... tsx .github/scripts/seed-socket-ci-user.ts <email> <password>
 */
import { hashPassword } from "../../packages/auth/password/hash";
import { connectToDatabase } from "../../packages/db/db";
import { User } from "../../packages/db/models/User";

async function main(): Promise<void> {
    const [email, password] = process.argv.slice(2);
    if (!email || !password) {
        throw new Error("Usage: seed-socket-ci-user.ts <email> <password>");
    }

    const mongoose = await connectToDatabase();
    await User.create({
        username: "ci-user",
        email,
        password: await hashPassword(password),
        authProviders: ["password"],
        isVerified: new Date(),
        status: "active",
        role: "user",
        isOnline: false,
        conversations: [],
    });
    await mongoose.disconnect();
    console.log(`Seeded socket CI user ${email}`);
}

main().catch((error) => {
    console.error("Seeding socket CI user failed:", error);
    process.exit(1);
});
