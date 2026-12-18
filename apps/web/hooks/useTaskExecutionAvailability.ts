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

/** Why the execution action is disabled under suggest_only. */
export function suggestOnlyExecutionMessage(workspace: TaskExecutionAvailability["workspace"]): string {
    return workspace === "organization"
        ? "AI tools are off in this workspace (Suggest only). An organization admin can change the execution mode."
        : "AI tools are off in personal workspaces (Suggest only).";
}

/**
 * Whether execution can be requested for a task. Under suggest_only the server
 * refuses the request, so the UI disables the action and says why. A failed
 * lookup leaves the action enabled: the server is the gate and explains a
 * refusal itself.
 */
export function useTaskExecutionAvailability(
    taskId: string | null | undefined
): TaskExecutionAvailabilityView {
    const [view, setView] = useState<TaskExecutionAvailabilityView>(
        taskId ? { ...IDLE, loading: true } : IDLE
    );

    useEffect(() => {
        if (!taskId) {
            setView(IDLE);
            return;
        }
        let active = true;
        setView({ ...IDLE, loading: true });
        getTaskExecutionAvailabilityApi(taskId)
            .then((availability) => {
                if (!active) return;
                setView({
                    loading: false,
                    blockedMessage: availability.canRequest
                        ? null
                        : suggestOnlyExecutionMessage(availability.workspace),
                    executionMode: availability.executionMode,
                });
            })
            .catch(() => {
                if (active) setView(IDLE);
            });
        return () => {
            active = false;
        };
    }, [taskId]);

    return view;
}
