"use client";

import { useQuery } from "@tanstack/react-query";
import { localCalendarDate } from "@semantask/types";
import { getOrganizationWorkSummary } from "@/lib/utils/api";
import { queryKeys } from "@/lib/queries/keys";

export function mutationErrorMessage(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message.trim()) {
        return error.message;
    }
    return fallback;
}

export function useOrganizationWorkSummary(organizationId?: string | null) {
    const enabled = Boolean(organizationId);
    const today = localCalendarDate();

    return useQuery({
        queryKey: queryKeys.workSummary.detail(organizationId ?? null, today),
        // Read again on each fetch: a refetch after midnight may run before a render.
        queryFn: () => getOrganizationWorkSummary(organizationId as string, localCalendarDate()),
        enabled,
    });
}
