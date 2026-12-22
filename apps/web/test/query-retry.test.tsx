/**
 * @jest-environment jsdom
 */
import type { ReactNode } from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { useQuery } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";

jest.mock("@/lib/auth/authBootstrap", () => ({
    ensureAuthReady: async () => undefined,
    authReady: true,
    isAuthenticated: true,
}));

import { shouldRetryQuery } from "@/lib/queries/query-retry";
import { ApiHttpError } from "@/lib/utils/api";
import { AppQueryProvider } from "@/providers/query-provider";

function wrapper({ children }: { children: ReactNode }) {
    return <AppQueryProvider>{children}</AppQueryProvider>;
}

function failingQueryCalls(error: Error) {
    const queryFn = jest.fn(async () => {
        throw error;
    });
    const { result } = renderHook(() => useQuery({ queryKey: ["failing"], queryFn }), {
        wrapper,
    });
    return { queryFn, result };
}

describe("shouldRetryQuery", () => {
    it.each([400, 401, 403, 404, 409, 422])("does not retry a %i", (status) => {
        expect(shouldRetryQuery(0, new ApiHttpError(status, "refused"))).toBe(false);
    });

    it.each([429, 500, 502, 503])("retries a %i once", (status) => {
        const error = new ApiHttpError(status, "failed");
        expect(shouldRetryQuery(0, error)).toBe(true);
        expect(shouldRetryQuery(1, error)).toBe(false);
    });

    it("retries a network error once", () => {
        const error = new TypeError("Failed to fetch");
        expect(shouldRetryQuery(0, error)).toBe(true);
        expect(shouldRetryQuery(1, error)).toBe(false);
    });
});

describe("AppQueryProvider", () => {
    it("sends a query the server refused with a 403 only once", async () => {
        const { queryFn, result } = failingQueryCalls(new ApiHttpError(403, "Forbidden"));
        await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 3_000 });
        expect(queryFn).toHaveBeenCalledTimes(1);
    });

    it("still retries a query that failed with a 500", async () => {
        const { queryFn, result } = failingQueryCalls(new ApiHttpError(500, "Server error"));
        await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 3_000 });
        expect(queryFn).toHaveBeenCalledTimes(2);
    });
});
