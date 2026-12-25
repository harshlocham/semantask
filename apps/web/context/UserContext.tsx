// context/UserContext.tsx
"use client";

import { ClientUser } from "@semantask/types";
import { createContext, useCallback, useContext, useMemo, useEffect, useRef, useState } from "react";
import { isAuthSessionPendingError, isPublicAuthRoute } from "@/lib/utils/auth/client-session";
import { recordApiTiming } from "@/lib/utils/performance";
import { getMe } from "@/lib/utils/api";
import { resetAccountState } from "@/store/reset-account-state";
import {
    consumeBootstrappedMe,
    ensureAuthReady,
    isAuthenticated,
} from "@/lib/auth/authBootstrap";

async function fetchCurrentUser(options?: {
    signal?: AbortSignal;
    force?: boolean;
}): Promise<ClientUser | null> {
    const startedAt = performance.now();
    const signal = options?.signal;

    if (
        !options?.force
        && typeof window !== "undefined"
        && isPublicAuthRoute(window.location.pathname)
    ) {
        return null;
    }

    // Ensure auth bootstrap runs first
    try {
        await ensureAuthReady();
    } catch (err) {
        console.warn("UserContext: ensureAuthReady failed", err);
    }

    if (!isAuthenticated) {
        return null;
    }

    try {
        // Reuse bootstrap /api/me body when present (avoids a second round-trip).
        const bootstrapped = consumeBootstrappedMe();
        if (bootstrapped) {
            recordApiTiming("/api/me", performance.now() - startedAt);
            return bootstrapped;
        }

        if (signal?.aborted) {
            return null;
        }

        const user = await getMe();
        recordApiTiming("/api/me", performance.now() - startedAt);
        return user || null;
    } catch (err) {
        recordApiTiming("/api/me", performance.now() - startedAt);
        if (isAuthSessionPendingError(err)) {
            return null;
        }
        console.error("Failed to load current user", err);
        return null;
    }
}

type UserContextType = {
    user: ClientUser | null;
    isLoading: boolean;
    usersById: Record<string, ClientUser>;
    error: Error | null;
    refreshUser: () => Promise<ClientUser | null | undefined>;
    /** Call once the session has ended, before sending the person to the login page. */
    signedOut: () => void;
    isInitialized: boolean;
};

const UserContext = createContext<UserContextType>({
    user: null,
    usersById: {},
    isLoading: true,
    error: null,
    isInitialized: false,
    refreshUser: async () => null,
    signedOut: () => undefined,
});

interface UserProviderProps {
    children: React.ReactNode;
    initialUser?: ClientUser | null;
}

export function UserProvider({ children, initialUser }: UserProviderProps) {
    const [user, setUser] = useState<ClientUser | null>(initialUser ?? null);
    const [isLoading, setIsLoading] = useState(!initialUser);
    const [error, setError] = useState<Error | null>(null);
    const [isInitialized, setIsInitialized] = useState(!!initialUser);
    const requestSeq = useRef(0);
    const lastUserId = useRef<string | null>(initialUser ? String(initialUser._id) : null);

    // Every loaded user goes through here, so another account's data is gone
    // before anything renders for the new one. A failed load (null) keeps it:
    // the same person is usually still there.
    const applyUser = useCallback((next: ClientUser | null) => {
        const nextId = next ? String(next._id) : null;
        if (nextId && lastUserId.current && nextId !== lastUserId.current) {
            resetAccountState();
        }
        lastUserId.current = nextId ?? lastUserId.current;
        setUser(next);
    }, []);

    const signedOut = useCallback(() => {
        // Drops the answer to any user request still running.
        requestSeq.current += 1;
        resetAccountState();
        setUser(null);
        setIsLoading(false);
    }, []);

    useEffect(() => {
        if (initialUser) {
            applyUser(initialUser);
            setIsInitialized(true);
            setIsLoading(false);
            return;
        }

        const controller = new AbortController();
        const requestId = ++requestSeq.current;
        let timeoutId: ReturnType<typeof setTimeout> | null = setTimeout(() => {
            controller.abort();
        }, 10000);

        const loadUser = async () => {
            try {
                setIsLoading(true);
                setError(null);

                const nextUser = await fetchCurrentUser({ signal: controller.signal });

                if (controller.signal.aborted || requestSeq.current !== requestId) {
                    return;
                }

                applyUser(nextUser);
                setIsInitialized(true);
            } catch (err) {
                if (controller.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
                    return;
                }

                console.error("Failed to load current user", err);
                setError(err instanceof Error ? err : new Error("Unable to load current user"));
            } finally {
                if (timeoutId) clearTimeout(timeoutId);
                if (!controller.signal.aborted && requestSeq.current === requestId) {
                    setIsLoading(false);
                }
            }
        };

        void loadUser();

        return () => {
            if (timeoutId) clearTimeout(timeoutId);
            controller.abort();
        };
    }, [initialUser, applyUser]);

    const usersById = useMemo(() => {
        if (!user) return {};
        const id =
            typeof user._id === "string" ? user._id : String(user._id);
        return {
            [id]: user,
        }
    }, [user]);

    return (
        <UserContext.Provider
            value={{
                user,
                usersById,
                isLoading,
                error,
                isInitialized,
                refreshUser: async () => {
                    const requestId = ++requestSeq.current;
                    const refreshed = await fetchCurrentUser({ force: true });
                    if (requestSeq.current === requestId) {
                        applyUser(refreshed);
                        setIsInitialized(true);
                        setIsLoading(false);
                    }
                    return refreshed;
                },
                signedOut,
            }}
        >
            {children}
        </UserContext.Provider>
    );
}

export function useUser() {
    return useContext(UserContext);
}