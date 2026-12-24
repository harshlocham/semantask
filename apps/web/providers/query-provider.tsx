"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useUser } from "@/context/UserContext";
import { shouldRetryQuery } from "@/lib/queries/query-retry";

function createQueryClient() {
    return new QueryClient({
        defaultOptions: {
            queries: {
                retry: shouldRetryQuery,
                staleTime: 15_000,
                refetchOnReconnect: true,
            },
        },
    });
}

/**
 * Signing out and in as someone else does not reload the page, so each account
 * gets its own cache. Responses can depend on who asked.
 */
export function AppQueryProvider({ children }: { children: ReactNode }) {
    const { user } = useUser();
    const userId = user ? String(user._id) : null;
    const [session, setSession] = useState(() => ({ userId, queryClient: createQueryClient() }));

    // Set during render, so nothing below renders with the previous account's cache.
    if (userId && userId !== session.userId) {
        setSession({
            userId,
            // The first account to load keeps what was fetched while it loaded.
            queryClient: session.userId ? createQueryClient() : session.queryClient,
        });
    }

    return <QueryClientProvider client={session.queryClient}>{children}</QueryClientProvider>;
}
