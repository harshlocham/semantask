/**
 * @jest-environment jsdom
 */
import { act } from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { renderHook, waitFor } from "@testing-library/react";

const getTaskExecutionAvailabilityApi = jest.fn<(taskId: string) => Promise<unknown>>();

jest.mock("@/lib/utils/api", () => ({
    getTaskExecutionAvailabilityApi: (taskId: string) => getTaskExecutionAvailabilityApi(taskId),
}));

import { useTaskExecutionAvailability } from "@/hooks/useTaskExecutionAvailability";

const suggestOnly = { executionMode: "suggest_only", canRequest: false, workspace: "organization" };
const requireApproval = { executionMode: "require_approval", canRequest: true, workspace: "organization" };

describe("useTaskExecutionAvailability", () => {
    beforeEach(() => {
        getTaskExecutionAvailabilityApi.mockReset();
    });

    it("reads as loading on the first render with a new task id, not as the idle answer", async () => {
        getTaskExecutionAvailabilityApi.mockResolvedValue(requireApproval);
        const seen: boolean[] = [];
        const { rerender } = renderHook(({ taskId }: { taskId: string | null }) => {
            const view = useTaskExecutionAvailability(taskId);
            seen.push(view.loading);
            return view;
        }, { initialProps: { taskId: null as string | null } });

        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((loading) => loading === false)).toBe(true);
        seen.length = 0;
        rerender({ taskId: "task-1" });

        // The render that first sees the id must already be loading, so the
        // action stays disabled before the effect runs.
        expect(seen[0]).toBe(true);
        await waitFor(() => expect(seen[seen.length - 1]).toBe(false));
    });

    it("re-checks on window focus, so a mode changed elsewhere clears the block", async () => {
        getTaskExecutionAvailabilityApi.mockResolvedValueOnce(suggestOnly);
        const { result } = renderHook(() => useTaskExecutionAvailability("task-1"));
        await waitFor(() => expect(result.current.blockedMessage).toMatch(/Suggest only/));

        getTaskExecutionAvailabilityApi.mockResolvedValueOnce(requireApproval);
        await act(async () => {
            window.dispatchEvent(new Event("focus"));
        });

        await waitFor(() => expect(result.current.blockedMessage).toBeNull());
        expect(result.current.executionMode).toBe("require_approval");
        expect(getTaskExecutionAvailabilityApi).toHaveBeenCalledTimes(2);
    });

    it("ignores a slow earlier lookup that finishes after a newer answer", async () => {
        let resolveFirst!: (value: unknown) => void;
        getTaskExecutionAvailabilityApi.mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }));
        const { result } = renderHook(() => useTaskExecutionAvailability("task-1"));

        // The mode changes while the first lookup is still in flight.
        getTaskExecutionAvailabilityApi.mockResolvedValueOnce(requireApproval);
        await act(async () => {
            window.dispatchEvent(new Event("focus"));
        });
        await waitFor(() => expect(result.current.executionMode).toBe("require_approval"));

        // The first lookup answers last, with the old mode.
        await act(async () => {
            resolveFirst(suggestOnly);
        });

        expect(result.current.executionMode).toBe("require_approval");
        expect(result.current.blockedMessage).toBeNull();
    });

    it("still uses a slow first answer when the refresh that overtook it fails", async () => {
        let resolveFirst!: (value: unknown) => void;
        getTaskExecutionAvailabilityApi.mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }));
        const { result } = renderHook(() => useTaskExecutionAvailability("task-1"));

        getTaskExecutionAvailabilityApi.mockRejectedValueOnce(new Error("offline"));
        await act(async () => {
            window.dispatchEvent(new Event("focus"));
        });
        await act(async () => {
            resolveFirst(suggestOnly);
        });

        await waitFor(() => expect(result.current.blockedMessage).toMatch(/Suggest only/));
    });

    it("keeps the last answer when a refresh fails", async () => {
        getTaskExecutionAvailabilityApi.mockResolvedValueOnce(suggestOnly);
        const { result } = renderHook(() => useTaskExecutionAvailability("task-1"));
        await waitFor(() => expect(result.current.blockedMessage).toMatch(/Suggest only/));

        getTaskExecutionAvailabilityApi.mockRejectedValueOnce(new Error("offline"));
        await act(async () => {
            window.dispatchEvent(new Event("focus"));
        });

        expect(getTaskExecutionAvailabilityApi).toHaveBeenCalledTimes(2);
        expect(result.current.blockedMessage).toMatch(/Suggest only/);
    });

    it("leaves the action enabled when the first lookup fails", async () => {
        getTaskExecutionAvailabilityApi.mockRejectedValueOnce(new Error("offline"));
        const { result } = renderHook(() => useTaskExecutionAvailability("task-1"));

        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current.blockedMessage).toBeNull();
    });

    it("stops re-checking after unmount", async () => {
        getTaskExecutionAvailabilityApi.mockResolvedValue(requireApproval);
        const { result, unmount } = renderHook(() => useTaskExecutionAvailability("task-1"));
        await waitFor(() => expect(result.current.loading).toBe(false));

        unmount();
        window.dispatchEvent(new Event("focus"));

        expect(getTaskExecutionAvailabilityApi).toHaveBeenCalledTimes(1);
    });
});
