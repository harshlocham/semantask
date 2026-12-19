"use client";

import { useEffect, useState } from "react";
import type { ExecutionMode } from "@semantask/types";
import { getTaskExecutionAvailabilityApi, type TaskExecutionAvailability } from "@/lib/utils/api";

export type TaskExecutionAvailabilityView = {
    /** True until the lookup settles; callers keep the action disabled meanwhile. */
    loading: boolean;
    /** Set only when the server said the workspace refuses requests (suggest_only). */
    blockedMessage: string | null;
    executionMode: ExecutionMode | null;
};

const IDLE: TaskExecutionAvailabilityView = { loading: false, blockedMessage: null, executionMode: null };
const LOADING: TaskExecutionAvailabilityView = { ...IDLE, loading: true };

/** Why the execution action is disabled under suggest_only. */
export function suggestOnlyExecutionMessage(workspace: TaskExecutionAvailability["workspace"]): string {
    return workspace === "organization"
        ? "AI tools are off in this workspace (Suggest only). An organization admin can change the execution mode."
        : "AI tools are off in personal workspaces (Suggest only).";
}

function toView(availability: TaskExecutionAvailability): TaskExecutionAvailabilityView {
    return {
        loading: false,
        blockedMessage: availability.canRequest
            ? null
            : suggestOnlyExecutionMessage(availability.workspace),
        executionMode: availability.executionMode,
    };
}

/**
 * Whether execution can be requested for a task. Under suggest_only the server
 * refuses the request, so the UI disables the action and says why. A failed
 * first lookup leaves the action enabled: the server is the gate and explains a
 * refusal itself.
 *
 * The lookup runs again when the window regains focus or the tab becomes
 * visible, so a mode changed elsewhere (for example by an admin in another
 * tab) shows up without a remount. A failed refresh keeps the last answer.
 */
export function useTaskExecutionAvailability(
    taskId: string | null | undefined
): TaskExecutionAvailabilityView {
    // The view is stored with the task it answers for, so a new task id reads
    // as loading on its first render instead of reusing the previous answer.
    const [state, setState] = useState<{ taskId: string | null; view: TaskExecutionAvailabilityView }>(() => ({
        taskId: taskId ?? null,
        view: taskId ? LOADING : IDLE,
    }));

    useEffect(() => {
        if (!taskId) {
            setState({ taskId: null, view: IDLE });
            return;
        }

        let active = true;
        let settled = false;
        // Lookups can overlap (first load, focus, visibility) and finish out of
        // order. A response older than the answer already shown is dropped, so
        // a slow earlier lookup cannot overwrite a newer one.
        let lastRequest = 0;
        let shownRequest = 0;
        setState({ taskId, view: LOADING });

        const lookup = () => {
            const request = ++lastRequest;
            getTaskExecutionAvailabilityApi(taskId)
                .then((availability) => {
                    if (!active || request < shownRequest) return;
                    settled = true;
                    shownRequest = request;
                    setState({ taskId, view: toView(availability) });
                })
                .catch(() => {
                    if (!active) return;
                    // Only the first lookup decides the fallback; a failed
                    // refresh keeps the last answer.
                    if (!settled) {
                        settled = true;
                        setState({ taskId, view: IDLE });
                    }
                });
        };

        const refresh = () => {
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            lookup();
        };

        lookup();
        window.addEventListener("focus", refresh);
        document.addEventListener("visibilitychange", refresh);
        return () => {
            active = false;
            window.removeEventListener("focus", refresh);
            document.removeEventListener("visibilitychange", refresh);
        };
    }, [taskId]);

    if (!taskId) return IDLE;
    return state.taskId === taskId ? state.view : LOADING;
}
