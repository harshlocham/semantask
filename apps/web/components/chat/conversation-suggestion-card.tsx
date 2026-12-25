"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";
import type { TaskRecord, WorkSuggestionRecord } from "@semantask/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useUser } from "@/context/UserContext";
import useChatStore from "@/store/chat-store";
import useTaskStore from "@/store/task-store";
import { accountGeneration } from "@/store/account-generation";
import useWorkSuggestionStore from "@/store/work-suggestion-store";
import { PriorityBadge } from "@/components/work-suggestions/priority-badge";
import {
    acceptWorkSuggestionApi,
    dismissWorkSuggestionApi,
    requestTaskExecutionApi,
} from "@/lib/utils/api";
import { taskHref } from "@/lib/work-links";
import { SuggestionReviewForm, type SuggestionReviewValues } from "./suggestion-review-form";
import { useTaskExecutionAvailability } from "@/hooks/useTaskExecutionAvailability";
import {
    suggestionConfidencePercent,
    suggestionOutcome,
    suggestionToolLabel,
} from "@/lib/work-suggestions/trust";
import { formatDueDay } from "@/lib/due-date";

function formatDue(iso: string | null | undefined) {
    return formatDueDay(iso, { weekday: "short", month: "short", day: "numeric" }, "Not suggested");
}

/**
 * Accepting reuses the task if one already exists for the suggestion, for example
 * because someone else accepted it first. That task keeps its own values.
 */
function choicesApplied(values: SuggestionReviewValues, task: TaskRecord): boolean {
    const time = (value: Date | string | null | undefined) => (value ? new Date(value).getTime() : null);
    return (values.title === undefined || values.title === task.title)
        && (values.dueAt === undefined || time(values.dueAt) === time(task.dueAt))
        && values.priority === task.priority
        && values.assignees.length === task.assignees.length
        && values.assignees.every((id) => task.assignees.includes(id));
}

export function ConversationSuggestionCard({
    suggestion,
}: {
    suggestion: WorkSuggestionRecord;
}) {
    const router = useRouter();
    const applySuggestion = useWorkSuggestionStore((s) => s.applySuggestion);
    const [reason, setReason] = useState("");
    const [pending, setPending] = useState<"accept" | "dismiss" | "tools" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [dismissOpen, setDismissOpen] = useState(false);
    const [reviewOpen, setReviewOpen] = useState(false);
    const reviewButtonRef = useRef<HTMLButtonElement>(null);
    const { user } = useUser();
    const upsertTask = useTaskStore((s) => s.upsertTask);
    // The task can have a corrected title. `createdBy` is empty on the store's
    // placeholder for a task that has not loaded yet, whose title is not real.
    const taskTitle = useTaskStore((s) => {
        const task = suggestion.convertedTaskId ? s.tasksById[suggestion.convertedTaskId] : undefined;
        return task?.createdBy ? task.title : null;
    });

    const proposed = suggestion.status === "proposed";
    const converted = suggestion.status === "converted" && Boolean(suggestion.convertedTaskId);
    const toolLabel = suggestionToolLabel(suggestion);
    const executionAvailability = useTaskExecutionAvailability(
        converted && toolLabel ? suggestion.convertedTaskId : null
    );
    const assigneeIds = suggestion.candidates.assigneeCandidates ?? [];
    const assigneeCount = assigneeIds.length;
    const participants = useChatStore((s) => s.selectedConversation?.participants);
    const assigneeNames = assigneeIds
        .map((id) => participants?.find((member) => String(member._id) === String(id))?.username)
        .filter((name): name is string => Boolean(name));

    async function accept(values: SuggestionReviewValues) {
        setPending("accept");
        setError(null);
        const account = accountGeneration();
        try {
            const result = await acceptWorkSuggestionApi(suggestion._id, values);
            if (accountGeneration() !== account) return;
            // A socket update can arrive before this response; keep the newer task.
            const stored = useTaskStore.getState().tasksById[result.task._id];
            if (!stored?.createdBy || stored.version <= result.task.version) {
                upsertTask(result.task);
            }
            applySuggestion(suggestion.conversationId, result.suggestion);
            if (!choicesApplied(values, result.task)) {
                setError("This suggestion already had a task, so your changes were not applied. Open the task to edit it.");
            }
        } catch (acceptError) {
            setError(acceptError instanceof Error ? acceptError.message : "Accept failed");
        } finally {
            setPending(null);
        }
    }

    async function dismiss() {
        const trimmed = reason.trim();
        if (!trimmed) return;
        setPending("dismiss");
        setError(null);
        const account = accountGeneration();
        try {
            const result = await dismissWorkSuggestionApi(suggestion._id, trimmed);
            if (accountGeneration() !== account) return;
            applySuggestion(suggestion.conversationId, result);
        } catch (dismissError) {
            setError(dismissError instanceof Error ? dismissError.message : "Dismiss failed");
        } finally {
            setPending(null);
        }
    }

    async function reviewAction() {
        if (!suggestion.convertedTaskId) return;
        setPending("tools");
        setError(null);
        try {
            await requestTaskExecutionApi(suggestion.convertedTaskId, {
                reason: "Review action from the conversation suggestion card",
            });
            router.push("/inbox/approvals");
        } catch (toolsError) {
            setError(toolsError instanceof Error ? toolsError.message : "Could not open execution approval");
            setPending(null);
        }
    }

    const priority = suggestion.candidates.priorityCandidate;

    return (
        <div
            className="mt-2 w-full max-w-md rounded-xl border border-border bg-card p-3 text-left shadow-[var(--shadow-card)]"
            data-testid="conversation-suggestion-card"
        >
            <div className="flex items-center justify-between gap-2">
                <p className="inline-flex items-center gap-1.5 text-[11px] font-medium text-primary">
                    <Sparkles aria-hidden="true" className="h-3 w-3" />
                    AI detected potential work
                </p>
                <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                    {proposed ? "Suggested" : "Task created"}
                </span>
            </div>
            <p className="mt-1.5 text-sm font-semibold text-foreground">{taskTitle ?? suggestion.title}</p>
            {proposed ? (
                <>
                    <p className="mt-0.5 text-xs text-muted-foreground" data-testid="conversation-suggestion-outcome">
                        {suggestionOutcome(suggestion)}
                    </p>
                    <p className="sr-only" data-testid="conversation-suggestion-note">
                        This is a suggestion, not a task yet.
                    </p>
                </>
            ) : (
                <p className="mt-0.5 text-xs text-muted-foreground" data-testid="conversation-suggestion-note">
                    This suggestion became a coordination task. Tool execution is a separate decision.
                </p>
            )}

            {proposed && !reviewOpen ? (
                <dl className="mt-2.5 grid grid-cols-[88px_1fr] gap-x-3 gap-y-1.5 text-xs">
                    <dt className="text-muted-foreground">Assignee</dt>
                    <dd className="truncate font-medium text-foreground">
                        {assigneeNames.length > 0
                            ? assigneeNames.join(", ")
                            : assigneeCount > 0
                                ? `${assigneeCount} suggested`
                                : "Not suggested"}
                    </dd>
                    <dt className="text-muted-foreground">Due date</dt>
                    <dd className="font-medium text-foreground">
                        {formatDue(suggestion.candidates.dueAtCandidate)}
                    </dd>
                    <dt className="text-muted-foreground">Priority</dt>
                    <dd>
                        {priority ? (
                            <PriorityBadge priority={priority} />
                        ) : (
                            <span className="font-medium text-foreground">Not suggested</span>
                        )}
                    </dd>
                    <dt className="text-muted-foreground">Confidence</dt>
                    <dd className="font-medium text-foreground">{suggestionConfidencePercent(suggestion)}%</dd>
                </dl>
            ) : null}

            {proposed && reviewOpen ? (
                <SuggestionReviewForm
                    suggestion={suggestion}
                    participants={participants ?? []}
                    currentUserId={user?._id ? String(user._id) : null}
                    submitting={pending === "accept"}
                    onSubmit={(values) => void accept(values)}
                    onCancel={() => {
                        setReviewOpen(false);
                        setError(null);
                        // Back to where the keyboard was, once the button is there again.
                        requestAnimationFrame(() => reviewButtonRef.current?.focus());
                    }}
                />
            ) : null}

            {proposed && !reviewOpen ? (
                <div className="mt-3 space-y-2">
                    {dismissOpen ? (
                        <div className="space-y-1">
                            <Label htmlFor={`dismiss-${suggestion._id}`} className="text-xs">
                                Dismiss reason
                            </Label>
                            <Input
                                id={`dismiss-${suggestion._id}`}
                                data-testid="conversation-suggestion-dismiss-reason"
                                className="h-8 text-[13px]"
                                value={reason}
                                onChange={(event) => setReason(event.target.value)}
                                placeholder="Required to dismiss"
                                disabled={pending !== null}
                            />
                        </div>
                    ) : null}
                    <div className="grid grid-cols-2 gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8"
                            data-testid="conversation-suggestion-dismiss"
                            disabled={pending !== null || (dismissOpen && !reason.trim())}
                            onClick={() => {
                                if (!dismissOpen) {
                                    setDismissOpen(true);
                                    return;
                                }
                                void dismiss();
                            }}
                        >
                            Dismiss
                        </Button>
                        <Button
                            ref={reviewButtonRef}
                            type="button"
                            size="sm"
                            className="h-8"
                            data-testid="conversation-suggestion-review-open"
                            disabled={pending !== null}
                            onClick={() => {
                                setDismissOpen(false);
                                setError(null);
                                setReviewOpen(true);
                            }}
                        >
                            Review
                        </Button>
                    </div>
                </div>
            ) : null}

            {converted && suggestion.convertedTaskId ? (
                <div className="mt-3 space-y-2" data-testid="conversation-suggestion-task">
                    <Button asChild size="sm" variant="outline" className="h-8">
                        <Link
                            href={taskHref(suggestion.convertedTaskId)}
                            data-testid="conversation-suggestion-task-link"
                        >
                            Open task
                        </Link>
                    </Button>
                    {toolLabel ? (
                        <div className="rounded-lg border border-primary/15 bg-primary/5 p-2.5" data-testid="conversation-suggestion-tools">
                            <p className="text-[11px] font-medium text-primary">AI identified an action</p>
                            <p className="mt-1 text-sm font-medium text-foreground">{toolLabel}</p>
                            {executionAvailability.blockedMessage ? (
                                <p
                                    className="mt-0.5 text-xs text-muted-foreground"
                                    data-testid="conversation-suggestion-tools-blocked"
                                >
                                    {executionAvailability.blockedMessage}
                                </p>
                            ) : (
                                <p className="mt-0.5 text-xs text-muted-foreground">
                                    Allowing it is separate from accepting the suggestion. No tools run automatically.
                                </p>
                            )}
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="mt-2 h-8 w-full bg-background"
                                data-testid="conversation-suggestion-review-action"
                                disabled={
                                    pending !== null
                                    || executionAvailability.loading
                                    || Boolean(executionAvailability.blockedMessage)
                                }
                                onClick={() => void reviewAction()}
                            >
                                Review action
                            </Button>
                        </div>
                    ) : null}
                </div>
            ) : null}

            {error ? (
                <p className="mt-2 text-xs text-destructive" data-testid="conversation-suggestion-error">
                    {error}
                </p>
            ) : null}
        </div>
    );
}
