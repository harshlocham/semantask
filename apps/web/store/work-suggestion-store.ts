"use client";

import { create } from "zustand";
import type { WorkSuggestionRecord } from "@semantask/types";
import { listWorkSuggestions } from "@/lib/utils/api";
import { buildSuggestionIdByMessageId } from "@/lib/work-suggestions/map";
import { accountGeneration } from "@/store/account-generation";

type WorkSuggestionStore = {
    suggestionIdByMessageId: Record<string, Record<string, string>>;
    suggestionByMessageId: Record<string, Record<string, WorkSuggestionRecord>>;
    loadingByConversation: Record<string, boolean>;
    errorByConversation: Record<string, string | null>;
    loadConversation: (conversationId: string) => Promise<void>;
    refreshConversation: (conversationId: string) => Promise<void>;
    getSuggestionId: (conversationId: string, messageId: string) => string | null;
    getSuggestion: (conversationId: string, messageId: string) => WorkSuggestionRecord | null;
    applySuggestion: (conversationId: string, record: WorkSuggestionRecord) => void;
};

const inFlight = new Map<string, Promise<void>>();
/** Set when a caller joins an in-flight refresh; drained by a trailing fetch. */
const pendingTrailingRefresh = new Set<string>();

/** Lets the next account start its own loads instead of joining these. */
export function forgetSuggestionLoads() {
    inFlight.clear();
    pendingTrailingRefresh.clear();
}

const PAGE_LIMIT = 100;

async function fetchAllSuggestions(
    conversationId: string,
    status: "proposed" | "converted"
): Promise<WorkSuggestionRecord[]> {
    const items: WorkSuggestionRecord[] = [];
    let page = 1;
    let totalPages = 1;

    do {
        const result = await listWorkSuggestions({
            conversationId,
            status,
            page,
            limit: PAGE_LIMIT,
        });
        items.push(...result.items);
        totalPages = Math.max(1, result.pagination.totalPages || 1);
        page += 1;
    } while (page <= totalPages);

    return items;
}

function recordsByMessage(items: WorkSuggestionRecord[]): Record<string, WorkSuggestionRecord> {
    const map: Record<string, WorkSuggestionRecord> = {};
    for (const item of items) {
        const messageId = String(item.messageId);
        if (!messageId || map[messageId]) continue;
        map[messageId] = item;
    }
    return map;
}

async function fetchConversationSuggestions(
    set: (partial: Partial<WorkSuggestionStore> | ((state: WorkSuggestionStore) => Partial<WorkSuggestionStore>)) => void,
    conversationId: string
): Promise<void> {
    const account = accountGeneration();
    pendingTrailingRefresh.add(conversationId);

    while (accountGeneration() === account) {
        const existing = inFlight.get(conversationId);
        if (existing) {
            await existing;
            if (accountGeneration() !== account) return;
            if (!pendingTrailingRefresh.has(conversationId) && !inFlight.has(conversationId)) {
                return;
            }
            continue;
        }

        if (!pendingTrailingRefresh.delete(conversationId)) {
            return;
        }

        const run = (async () => {
            set((state) => ({
                loadingByConversation: {
                    ...state.loadingByConversation,
                    [conversationId]: true,
                },
                errorByConversation: {
                    ...state.errorByConversation,
                    [conversationId]: null,
                },
            }));

            try {
                const proposed = await fetchAllSuggestions(conversationId, "proposed");
                const converted = await fetchAllSuggestions(conversationId, "converted");
                if (accountGeneration() !== account) return;
                const map = buildSuggestionIdByMessageId(proposed);
                set((state) => ({
                    suggestionIdByMessageId: {
                        ...state.suggestionIdByMessageId,
                        [conversationId]: map,
                    },
                    suggestionByMessageId: {
                        ...state.suggestionByMessageId,
                        [conversationId]: {
                            ...recordsByMessage(converted),
                            ...recordsByMessage(proposed),
                        },
                    },
                    loadingByConversation: {
                        ...state.loadingByConversation,
                        [conversationId]: false,
                    },
                }));
            } catch (error) {
                if (accountGeneration() !== account) return;
                set((state) => ({
                    loadingByConversation: {
                        ...state.loadingByConversation,
                        [conversationId]: false,
                    },
                    errorByConversation: {
                        ...state.errorByConversation,
                        [conversationId]: error instanceof Error
                            ? error.message
                            : "Failed to load suggestions",
                    },
                }));
            }
        })();

        inFlight.set(conversationId, run);
        try {
            await run;
        } finally {
            // After an account change this entry belongs to the next account.
            if (inFlight.get(conversationId) === run) inFlight.delete(conversationId);
        }
    }
}

const useWorkSuggestionStore = create<WorkSuggestionStore>((set, get) => ({
    suggestionIdByMessageId: {},
    suggestionByMessageId: {},
    loadingByConversation: {},
    errorByConversation: {},

    loadConversation: async (conversationId: string) => {
        if (!conversationId) return;
        await fetchConversationSuggestions(set, conversationId);
    },

    refreshConversation: async (conversationId: string) => {
        if (!conversationId) return;
        await fetchConversationSuggestions(set, conversationId);
    },

    getSuggestionId: (conversationId: string, messageId: string) => {
        const map = get().suggestionIdByMessageId[conversationId];
        if (!map) return null;
        return map[String(messageId)] ?? null;
    },

    getSuggestion: (conversationId: string, messageId: string) => {
        const map = get().suggestionByMessageId[conversationId];
        if (!map) return null;
        return map[String(messageId)] ?? null;
    },

    applySuggestion: (conversationId: string, record: WorkSuggestionRecord) => {
        const messageId = String(record.messageId);
        set((state) => {
            const ids = { ...(state.suggestionIdByMessageId[conversationId] ?? {}) };
            const records = { ...(state.suggestionByMessageId[conversationId] ?? {}) };
            if (record.status === "dismissed") {
                delete ids[messageId];
                delete records[messageId];
            } else {
                records[messageId] = record;
                if (record.status === "proposed") {
                    ids[messageId] = String(record._id);
                } else {
                    delete ids[messageId];
                }
            }
            return {
                suggestionIdByMessageId: {
                    ...state.suggestionIdByMessageId,
                    [conversationId]: ids,
                },
                suggestionByMessageId: {
                    ...state.suggestionByMessageId,
                    [conversationId]: records,
                },
            };
        });
    },
}));

export default useWorkSuggestionStore;

/** Test-only helpers for in-flight / trailing-refresh behavior. */
export const __workSuggestionStoreTestUtils = {
    resetInFlight: forgetSuggestionLoads,
};
