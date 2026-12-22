"use client";

import { useState, type FormEvent } from "react";
import type { ClientUser, TaskPriority, WorkSuggestionRecord } from "@semantask/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const TITLE_MIN_LENGTH = 3;
const TITLE_MAX_LENGTH = 200;
const PRIORITIES: readonly TaskPriority[] = ["low", "medium", "high", "urgent"];
const SELECT_CLASS =
    "h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-[13px] text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25";

export type SuggestionReviewValues = {
    title?: string;
    assignees: string[];
    dueAt?: string | null;
    priority: TaskPriority;
};

/** The viewer's calendar day, as `<input type="date">` expects it. */
function toDateInput(iso: string | null | undefined): string {
    if (!iso) return "";
    const value = new Date(iso);
    if (Number.isNaN(value.getTime())) return "";
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${value.getFullYear()}-${month}-${day}`;
}

/** End of the chosen day, so the task is not overdue until that day is over. */
function endOfLocalDay(date: string): string {
    return new Date(`${date}T23:59:59`).toISOString();
}

export function SuggestionReviewForm({
    suggestion,
    participants,
    currentUserId,
    submitting,
    onSubmit,
    onCancel,
}: {
    suggestion: WorkSuggestionRecord;
    participants: ClientUser[];
    currentUserId: string | null;
    submitting: boolean;
    onSubmit: (values: SuggestionReviewValues) => void;
    onCancel: () => void;
}) {
    const suggestedOwner = suggestion.candidates.assigneeCandidates?.[0] ?? "";
    const suggestedDate = toDateInput(suggestion.candidates.dueAtCandidate);

    const [title, setTitle] = useState(suggestion.title);
    const [ownerId, setOwnerId] = useState(suggestedOwner);
    const [dueDate, setDueDate] = useState(suggestedDate);
    const [priority, setPriority] = useState<TaskPriority>(
        suggestion.candidates.priorityCandidate || "medium"
    );

    const trimmedTitle = title.trim();
    const titleValid = trimmedTitle.length >= TITLE_MIN_LENGTH && trimmedTitle.length <= TITLE_MAX_LENGTH;
    const suggestedOwnerListed = participants.some((member) => String(member._id) === suggestedOwner);
    const fieldId = (name: string) => `review-${name}-${suggestion._id}`;

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (submitting || !titleValid) return;
        onSubmit({
            ...(trimmedTitle !== suggestion.title ? { title: trimmedTitle } : {}),
            // Always explicit: leaving it out would fall back to the AI's guess.
            assignees: ownerId ? [ownerId] : [],
            // An untouched date keeps the exact time the suggestion carries.
            ...(dueDate !== suggestedDate ? { dueAt: dueDate ? endOfLocalDay(dueDate) : null } : {}),
            priority,
        });
    }

    return (
        <form
            className="mt-3 space-y-2.5"
            data-testid="conversation-suggestion-review"
            aria-label="Review suggestion"
            onSubmit={submit}
        >
            <div className="space-y-1">
                <Label htmlFor={fieldId("title")} className="text-xs">Title</Label>
                <Input
                    id={fieldId("title")}
                    data-testid="conversation-suggestion-title"
                    className="h-8 text-[13px]"
                    value={title}
                    maxLength={TITLE_MAX_LENGTH}
                    aria-invalid={!titleValid}
                    aria-describedby={titleValid ? undefined : fieldId("title-hint")}
                    autoFocus
                    disabled={submitting}
                    onChange={(event) => setTitle(event.target.value)}
                />
                {titleValid ? null : (
                    <p id={fieldId("title-hint")} className="text-xs text-muted-foreground">
                        Use at least {TITLE_MIN_LENGTH} characters.
                    </p>
                )}
            </div>
            <div className="space-y-1">
                <Label htmlFor={fieldId("owner")} className="text-xs">Owner</Label>
                <select
                    id={fieldId("owner")}
                    data-testid="conversation-suggestion-owner"
                    className={SELECT_CLASS}
                    value={ownerId}
                    disabled={submitting}
                    onChange={(event) => setOwnerId(event.target.value)}
                >
                    <option value="">Unassigned</option>
                    {suggestedOwner && !suggestedOwnerListed ? (
                        <option value={suggestedOwner}>Suggested person</option>
                    ) : null}
                    {participants.map((member) => (
                        <option key={String(member._id)} value={String(member._id)}>
                            {String(member._id) === currentUserId ? `${member.username} (me)` : member.username}
                        </option>
                    ))}
                </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
                <div className="min-w-0 space-y-1">
                    <Label htmlFor={fieldId("due")} className="text-xs">Due date</Label>
                    <Input
                        id={fieldId("due")}
                        type="date"
                        data-testid="conversation-suggestion-due"
                        className="h-8 text-[13px]"
                        value={dueDate}
                        disabled={submitting}
                        onChange={(event) => setDueDate(event.target.value)}
                    />
                </div>
                <div className="min-w-0 space-y-1">
                    <Label htmlFor={fieldId("priority")} className="text-xs">Priority</Label>
                    <select
                        id={fieldId("priority")}
                        data-testid="conversation-suggestion-priority"
                        className={SELECT_CLASS}
                        value={priority}
                        disabled={submitting}
                        onChange={(event) => setPriority(event.target.value as TaskPriority)}
                    >
                        {PRIORITIES.map((value) => (
                            <option key={value} value={value}>
                                {value[0].toUpperCase() + value.slice(1)}
                            </option>
                        ))}
                    </select>
                </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8"
                    data-testid="conversation-suggestion-review-cancel"
                    disabled={submitting}
                    onClick={onCancel}
                >
                    Cancel
                </Button>
                <Button
                    type="submit"
                    size="sm"
                    className="h-8"
                    data-testid="conversation-suggestion-create"
                    disabled={submitting || !titleValid}
                >
                    {submitting ? "Creating…" : "Create task"}
                </Button>
            </div>
        </form>
    );
}
