"use client";

import { useCallback, useRef, useState } from "react";
import { ApiHttpError } from "@/lib/utils/api";

const CONVERSATION_ID_PATTERN = /^[a-f0-9]{24}$/i;

/** True for a complete conversation id (a 24-character hex ObjectId). */
export function isCompleteConversationId(value: string): boolean {
    return CONVERSATION_ID_PATTERN.test(value);
}

function appliedValue(value: string): string | null {
    const trimmed = value.trim();
    if (!trimmed || isCompleteConversationId(trimmed)) return trimmed;
    return null;
}

export type ConversationIdFilter = {
    /** What the input shows. */
    input: string;
    /**
     * The conversation id to send to the server: the last empty or complete
     * value typed. Partial ids are never sent, so typing does not fire a request
     * per keystroke that the server can only refuse.
     */
    applied: string | undefined;
    /** The input holds a partial id that is not applied yet. */
    incomplete: boolean;
    /**
     * Update the input as the user types. Applies only an empty or complete
     * id. Returns true when the applied filter changed.
     */
    setInput: (value: string) => boolean;
    /**
     * Apply a value as given, complete or not: for an id that comes from
     * navigation (a `?conversationId=` link) or from the server. A malformed
     * link then reaches the server and is refused, instead of the view quietly
     * keeping or widening the previous scope.
     */
    applyNow: (value: string) => void;
};

/**
 * `initial` is applied as given, like `applyNow`: it comes from navigation,
 * not typing.
 */
export function useConversationIdFilter(initial = ""): ConversationIdFilter {
    const [input, setInputState] = useState(initial);
    const [applied, setApplied] = useState(() => initial.trim());
    const appliedRef = useRef(applied);

    // Stable identity, so effects can list it without re-running.
    const setInput = useCallback((value: string) => {
        setInputState(value);
        const next = appliedValue(value);
        if (next === null || next === appliedRef.current) return false;
        appliedRef.current = next;
        setApplied(next);
        return true;
    }, []);

    const applyNow = useCallback((value: string) => {
        const next = value.trim();
        setInputState(value);
        appliedRef.current = next;
        setApplied(next);
    }, []);

    const trimmedInput = input.trim();
    return {
        input,
        applied: applied || undefined,
        incomplete: trimmedInput !== ""
            && trimmedInput !== applied
            && !isCompleteConversationId(trimmedInput),
        setInput,
        applyNow,
    };
}

export const INCOMPLETE_CONVERSATION_ID_HINT =
    "Enter the full 24-character conversation id to filter.";

/**
 * A list filtered by conversation answers 403 or 404 when the conversation is
 * missing or not yours (the server does not say which). Say that plainly
 * instead of showing a bare "Forbidden".
 */
export function conversationFilterErrorMessage(
    error: unknown,
    conversationId: string | undefined,
    fallback: string
): string {
    if (
        conversationId
        && error instanceof ApiHttpError
        && (error.status === 403 || error.status === 404)
    ) {
        return "You don't have access to that conversation, or it doesn't exist.";
    }
    if (error instanceof Error && error.message) return error.message;
    return fallback;
}
