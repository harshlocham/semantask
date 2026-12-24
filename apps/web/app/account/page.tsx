"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUser } from "@/context/UserContext";
import { authenticatedFetch } from "@/lib/utils/api";
import { checkPasswordPolicy, passwordPolicyMessage } from "@semantask/types";

export default function AccountPage() {
    const router = useRouter();
    const { signedOut } = useUser();
    const [oldPassword, setOldPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [passwordMessage, setPasswordMessage] = useState<string | null>(null);
    const [passwordError, setPasswordError] = useState<string | null>(null);
    const [changing, setChanging] = useState(false);
    const [revoking, setRevoking] = useState(false);
    const [revokeError, setRevokeError] = useState<string | null>(null);

    async function changePassword() {
        setPasswordMessage(null);
        setPasswordError(null);
        const passwordViolation = checkPasswordPolicy(newPassword);
        if (passwordViolation) {
            setPasswordError(`${passwordPolicyMessage(passwordViolation)}.`);
            return;
        }
        setChanging(true);
        try {
            const response = await authenticatedFetch("/api/auth/change-password", {
                method: "POST",
                body: JSON.stringify({ oldPassword, newPassword }),
            });
            const payload = (await response.json().catch(() => null)) as { error?: string; message?: string } | null;
            if (!response.ok) {
                setPasswordError(payload?.error || payload?.message || "Could not change password.");
                return;
            }
            setOldPassword("");
            setNewPassword("");
            setPasswordMessage("Password updated. Sign in again.");
            signedOut();
            router.replace("/login");
        } catch (error) {
            setPasswordError(error instanceof Error ? error.message : "Could not change password.");
        } finally {
            setChanging(false);
        }
    }

    async function revokeSessions() {
        setRevokeError(null);
        setRevoking(true);
        try {
            const response = await authenticatedFetch("/api/auth/revoke-all-tokens", {
                method: "POST",
            });
            const payload = (await response.json().catch(() => null)) as { error?: string; message?: string } | null;
            if (!response.ok) {
                setRevokeError(payload?.error || payload?.message || "Could not revoke sessions.");
                setRevoking(false);
                return;
            }
            signedOut();
            router.replace("/login");
        } catch (error) {
            setRevokeError(error instanceof Error ? error.message : "Could not revoke sessions.");
            setRevoking(false);
        }
    }

    return (
        <div
            className="grid w-full max-w-5xl grid-cols-1 gap-4 px-4 py-4 lg:grid-cols-2 lg:items-start lg:px-5"
            data-testid="account-security"
        >
            <section className="rounded-xl border border-border bg-card">
                <header className="border-b border-border px-4 py-2.5">
                    <h2 className="text-sm font-semibold text-foreground">Change password</h2>
                    <p className="text-xs text-muted-foreground">You will be signed out after updating it.</p>
                </header>
                <div className="space-y-3 p-4">
                    <div className="space-y-1">
                        <Label htmlFor="account-old-password">Current password</Label>
                        <Input
                            id="account-old-password"
                            type="password"
                            autoComplete="current-password"
                            data-testid="account-old-password"
                            value={oldPassword}
                            onChange={(event) => setOldPassword(event.target.value)}
                        />
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="account-new-password">New password</Label>
                        <Input
                            id="account-new-password"
                            type="password"
                            autoComplete="new-password"
                            data-testid="account-new-password"
                            value={newPassword}
                            onChange={(event) => setNewPassword(event.target.value)}
                        />
                    </div>
                    {passwordError ? (
                        <p className="text-sm text-destructive" data-testid="account-password-error">
                            {passwordError}
                        </p>
                    ) : null}
                    {passwordMessage ? (
                        <p className="text-sm text-foreground" data-testid="account-password-message">
                            {passwordMessage}
                        </p>
                    ) : null}
                </div>
                <footer className="flex justify-end border-t border-border px-4 py-2.5">
                    <Button
                        type="button"
                        size="sm"
                        className="h-8"
                        data-testid="account-change-password"
                        disabled={changing || !oldPassword || !newPassword}
                        onClick={() => void changePassword()}
                    >
                        {changing ? "Updating…" : "Change password"}
                    </Button>
                </footer>
            </section>

            <section className="rounded-xl border border-border bg-card">
                <header className="border-b border-border px-4 py-2.5">
                    <h2 className="text-sm font-semibold text-foreground">Sessions</h2>
                    <p className="text-xs text-muted-foreground">Signed-in browsers and devices.</p>
                </header>
                <div className="space-y-3 p-4">
                    <p className="text-sm text-muted-foreground">
                        Revoke every signed-in session, including this one. You will need to sign in again.
                    </p>
                    {revokeError ? (
                        <p className="text-sm text-destructive" data-testid="account-revoke-error">
                            {revokeError}
                        </p>
                    ) : null}
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 border-destructive/30 text-destructive hover:bg-destructive/5 hover:text-destructive"
                        data-testid="account-revoke-sessions"
                        disabled={revoking}
                        onClick={() => void revokeSessions()}
                    >
                        {revoking ? "Revoking…" : "Revoke all sessions"}
                    </Button>
                </div>
            </section>
        </div>
    );
}
