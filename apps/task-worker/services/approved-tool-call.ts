/**
 * A reviewer-approved single tool call, and the check that binds execution to
 * it. Pure so the binding can be pinned by unit tests without booting the
 * worker.
 *
 * Two kinds of approval exist:
 * - An "Allow AI tools" request (`patch.after.explicitManagerRequest`) approves
 *   an agent run with its granted tools. Its parameters are hints.
 * - Any other approval row that names a registered tool (today: a proposal made
 *   when a suggestion is accepted) approves exactly one call: that tool, with
 *   the parameters the reviewer saw or edited. Only that call may run.
 */

export type ApprovedToolCall = {
    /** The approved TaskAction row. */
    taskActionId: string;
    toolName: string;
    parameters: Record<string, unknown>;
    /** The message the approved row came from, when it records one. */
    messageId?: string | null;
};

export type ApprovedRowLike = {
    actionType?: string | null;
    toolName?: string | null;
    parameters?: Record<string, unknown> | null;
    messageId?: { toString(): string } | string | null;
    patch?: { after?: unknown } | null;
};

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

/**
 * The single call an approved row authorizes, or null when the row approves an
 * agent run ("Allow AI tools") or names no tool the worker can run.
 */
export function resolveApprovedToolCall(
    taskActionId: string,
    row: ApprovedRowLike,
    isRegisteredTool: (toolName: string) => boolean
): ApprovedToolCall | null {
    const patchAfter = asRecord(row.patch?.after);
    if (patchAfter.explicitManagerRequest === true) {
        return null;
    }

    // actionType is the canonical tool name; toolName may hold a legacy alias.
    const toolName = (row.actionType ?? row.toolName ?? "").trim();
    if (!toolName || toolName === "none" || !isRegisteredTool(toolName)) {
        return null;
    }

    return {
        taskActionId,
        toolName,
        parameters: asRecord(row.parameters),
        messageId: row.messageId ? row.messageId.toString() : null,
    };
}

/** Canonical JSON: sorted keys, undefined dropped, so equal values compare equal. */
export function canonicalParameters(value: unknown): string {
    if (value === undefined || typeof value === "function" || typeof value === "symbol") {
        return "null";
    }
    if (typeof value === "bigint") {
        return JSON.stringify(value.toString());
    }
    if (value === null || typeof value !== "object") {
        return JSON.stringify(value) ?? "null";
    }
    if (Array.isArray(value)) {
        return `[${value.map((entry) => canonicalParameters(entry)).join(",")}]`;
    }
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
        .filter((key) => {
            const entry = record[key];
            return entry !== undefined && typeof entry !== "function" && typeof entry !== "symbol";
        })
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonicalParameters(record[key])}`)
        .join(",")}}`;
}

/** True only for the approved tool with exactly the approved parameters. */
export function matchesApprovedToolCall(
    approved: ApprovedToolCall,
    call: { toolName: string; parameters?: Record<string, unknown> | null }
): boolean {
    return call.toolName === approved.toolName
        && canonicalParameters(call.parameters ?? {}) === canonicalParameters(approved.parameters);
}
