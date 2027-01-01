import "./config/env.js";
import Redis from "ioredis";
import mongoose from "mongoose";
import type { MessageSemanticType, TaskExecutionActionType, TaskExecutionUpdatedPayload, TaskResult, TaskUpdatedPayload } from "@semantask/types";
import { EXECUTION_TOOL_NAMES } from "@semantask/types";
import { claimOutboxEvents, markOutboxEventCompleted, markOutboxEventDeadLetter, markOutboxEventDeferred, markOutboxEventFailed, releaseClaimedOutboxEvent } from "@semantask/services/outbox.service";
import { processMessageTaskIntelligence as processMessageTaskIntelligenceFromService } from "@semantask/services/task-intelligence.service";
import * as taskRepo from "@semantask/services/repositories/task.repo";
import * as taskModule from "@semantask/db/models/Task";
import { RetryManager } from "./services/retry-manager.js";
import AgentRunner from "./services/agent-runner.js";
import { WorkflowRegistry } from "./services/workflow/workflow-registry.js";
import { DefaultAgentLoopTemplate } from "./services/workflow/default-agent-loop.template.js";
import { evaluateExecutionPolicy } from "./services/execution-policy.js";
import { createWorkerShutdown } from "./services/worker-shutdown.js";
import {
    getEffectiveExecutionMode,
    isExecutionModeEnforce,
    resolveOrganizationPolicy,
} from "@semantask/services/organization-policy.service";
import {
    recordSuggestOnlyExecutionEnqueueAttempt,
    shouldFailClosedOnLeakedExecution,
} from "@semantask/services/task-execution-enqueue.service";
import {
    isApprovedReentryUnderSuggestOnly,
    resolveApprovedReentryFlags,
    resolveSuggestOnlyPolicyOverride,
    shouldSkipSuggestOnlyIngressFailClosed,
} from "./services/suggest-only-execution-gate.js";
import {
    buildApprovalPendingIdempotencyKey,
    buildApprovalPendingPatchAfter,
    describeFailedRun,
    isApprovalSatisfiedByReviewer,
} from "./services/approval-pending-action.js";
import { resolveApprovedToolCall, type ApprovedToolCall } from "./services/approved-tool-call.js";
import { assertExecutionQuotas, OrgQuotaExceededError } from "@semantask/services/organization-quota.service";
import { getOrganizationById } from "@semantask/services/organization.service";
import { GLOBAL_EXECUTION_CONFIDENCE_BASELINE } from "./services/execution-confidence.js";
import { loadPromptGuardEmailContext } from "./services/prompt-guard-context.js";
import { assertExecutionLeaseCompleted, ExecutionLeaseBusyError, withExecutionLease } from "./services/lease.service.js";
import { startRetryScheduler } from "./services/retry-scheduler.js";
import { startOutboxArchivalJob } from "./services/outbox-archival.js";
import { persistExecutionUpdatePayload } from "./services/execution-event.service.js";
import { logExecution } from "./services/execution-logger.js";
import { maybeLogTaskStateDivergence } from "./services/state-divergence-check.js";
import { emitPolicyShadowState } from "./services/policy-shadow.js";
import { isTaskCancelRequestedPayload, processTaskCancellation, type TaskCancelRequestedPayload } from "./services/task-cancellation.js";
import { startStuckTaskDetector } from "./services/stuck-task-detector.js";
import { classifyMessageWithLlm } from "./services/message-classifier-llm.js";
import { configureMessageClassifier, getClassifierMode } from "@semantask/services/message-classifier.service";
import { getLlmApiKey } from "./config/llm.js";
import { assertToolGrant, isHighRiskToolName } from "@semantask/services/tool-grant.service";
import { AuthorizationError } from "@semantask/services/authorization.service";
import { appendExecutionAudit } from "@semantask/services/execution-audit.service";
import { createInternalRequestHeaders } from "@semantask/types/utils/internal-bridge-auth";
import {
    correlationIdFromPayload,
    ensureCorrelationId,
    getActiveTraceparent,
    runWithObservabilityContextAsync,
    runWithRemoteTraceparent,
    withSpan,
} from "@semantask/observability";
import {
    classifierDisagreementCounter,
    taskExecutionCounter,
} from "@semantask/observability/metrics";
import { refreshOutboxMetrics } from "@semantask/services/outbox-metrics.service";
import { bootstrapWorkerObservability } from "./services/observability-bootstrap.js";
import { processOutboxEventOnce } from "./services/outbox-processed-marker.js";
import { startWorkerMetricsServer } from "./services/metrics-server.js";
import { warnDeprecatedWorkerAliases } from "./config/aliases.js";
import { getRedisUrl, getSocketServerUrl, getWorkerRuntimeConfig } from "./config/worker.js";

bootstrapWorkerObservability();

configureMessageClassifier({
    llmClassify: classifyMessageWithLlm,
    onDisagreement: (payload) => {
        classifierDisagreementCounter.inc({
            regex_type: payload.regex.semanticType,
            llm_type: payload.llm.semanticType,
        });
        logExecution("warn", {
            event: "classifier.shadow.disagreement",
            regexSemanticType: payload.regex.semanticType,
            regexConfidence: payload.regex.confidence,
            llmSemanticType: payload.llm.semanticType,
            llmConfidence: payload.llm.confidence,
            contentPreview: payload.contentPreview,
        });
    },
});

logExecution("info", {
    event: "classifier.mode",
    mode: getClassifierMode(),
    llmApiKeyPresent: getLlmApiKey().trim().length > 0,
});

const WORKER_ID = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
const runtime = getWorkerRuntimeConfig();
const BATCH_SIZE = runtime.batchSize;
const POLL_INTERVAL_MS = runtime.pollMs;
const OUTBOX_MAX_ATTEMPTS = runtime.outboxMaxAttempts;
const OUTBOX_RETRY_JITTER_PCT = runtime.outboxRetryJitterPct;

const redisUrl = getRedisUrl();
const redis = redisUrl
    ? new (Redis as unknown as any)(redisUrl, { lazyConnect: true, maxRetriesPerRequest: null })
    : null;

const internalBaseUrl = getSocketServerUrl();
const PERSISTENT_LOOP_ENABLED = runtime.persistentLoopEnabled;

function assertInternalSecretConfigured(): void {
    if (!getWorkerRuntimeConfig().isProduction) {
        return;
    }

    const socketSecret =
        process.env.INTERNAL_SECRET_SOCKET?.trim()
        || process.env.INTERNAL_SECRET?.trim();
    if (!socketSecret) {
        throw new Error(
            "INTERNAL_SECRET_SOCKET (or legacy INTERNAL_SECRET) is required in production for task-worker"
        );
    }
}

function assertRedisConfiguredForProduction(): void {
    const current = getWorkerRuntimeConfig();
    if (!current.isProduction) {
        return;
    }
    if (current.allowNoRedis) {
        console.warn(
            "task-worker starting without Redis in production (TASK_WORKER_ALLOW_NO_REDIS=1)"
        );
        return;
    }

    if (!current.redisUrl?.trim()) {
        throw new Error(
            "REDIS_URL is required in production for task-worker (set TASK_WORKER_ALLOW_NO_REDIS=1 to override)"
        );
    }
}
const retryManager = new RetryManager([1000, 2000, 5000]);
const agentRunner = new AgentRunner({
    retryManager,
    internalBaseUrl,
    onExecutionUpdate: async (payload) => {
        await emitTaskExecutionUpdate(payload);
    },
});

// Phase 5.4: route task execution through a workflow template. The default
// template wraps the AgentRunner loop and handles every semantic type until
// specialized templates are registered.
const workflowRegistry = new WorkflowRegistry(new DefaultAgentLoopTemplate(agentRunner));

const processMessageTaskIntelligence = processMessageTaskIntelligenceFromService;

type TaskModelLike = {
    findById: (id: string) => Promise<{
        lifecycleState: string | null | undefined;
        executionState: unknown;
        _id: { toString(): string };
        version: number;
        status: string;
        title?: string;
        retryCount?: number;
        maxRetries?: number;
        result?: TaskResult;
        updatedBy: null | string;
        createdBy?: { toString(): string } | string | null;
        organizationId?: { toString(): string } | null;
        cancelRequestedAt?: Date | null;
        cancelReason?: string | null;
        cancelRequestedByType?: "user" | "agent" | "system" | null;
        cancelRequestedById?: { toString(): string } | null;
        executionRunId?: string | null;
        save: () => Promise<void>;
    } | null>;
};

function resolveTaskModel(moduleNs: unknown): TaskModelLike {
    const asRecord = moduleNs as Record<string, unknown>;
    const candidates: unknown[] = [
        moduleNs,
        asRecord?.default,
        (asRecord?.default as Record<string, unknown> | undefined)?.default,
        asRecord?.TaskModel,
        (asRecord?.default as Record<string, unknown> | undefined)?.TaskModel,
    ];

    for (const candidate of candidates) {
        if (candidate && typeof (candidate as { findById?: unknown }).findById === "function") {
            return candidate as TaskModelLike;
        }
    }

    const topLevelKeys = Object.keys(asRecord || {});
    const defaultKeys = asRecord?.default && typeof asRecord.default === "object"
        ? Object.keys(asRecord.default as Record<string, unknown>)
        : [];

    throw new Error(
        `Task model exports are invalid. taskModule keys=${topLevelKeys.join(",")}; default keys=${defaultKeys.join(",")}`
    );
}

const TaskModel = resolveTaskModel(taskModule);

type MessageCreatedPayload = {
    messageId: string;
    conversationId: string;
    senderId: string;
    content: string;
    messageType: string;
    sentOn?: unknown;
};

type TaskExecutionRequestedPayload = {
    taskId: string;
    conversationId: string;
    triggerMessageId: string;
    requestedByType: "user" | "agent" | "system";
    requestedById: string | null;
    actionType: TaskExecutionActionType;
    parameters?: Record<string, unknown>;
    confidence?: number;
    needsApproval?: boolean;
    semanticType?: MessageSemanticType;
    explicitManagerRequest?: boolean;
    humanApprovedExecution?: boolean;
    /** Set when a clarification reply resumes a paused run; unique per answer. */
    clarificationResumeId?: string;
    /** The explicit manager request row this event settles (requestTaskExecution). */
    requestTaskActionId?: string;
};

type TaskExecutionApprovedPayload = {
    taskId: string;
    conversationId: string;
    taskActionId: string;
    approvedByType?: "user" | "agent" | "system";
    approvedById?: string | null;
    reason?: string;
    humanApprovedExecution?: boolean;
};

type TaskSocketBridgePayload = {
    conversationId: string;
    socketPath: "/internal/task-created" | "/internal/task-updated";
    socketPayload: Record<string, unknown>;
};

type NormalizedTaskExecutionRequestedPayload = Omit<TaskExecutionRequestedPayload, "actionType"> & {
    actionType: TaskExecutionActionType;
    /**
     * Set only by processTaskExecutionApproved, never read from an outbox
     * payload: the approved TaskAction this run re-enters with.
     */
    approvedTaskActionId?: string;
    /**
     * Set only by processTaskExecutionApproved, from the approved row's
     * `patch.after.explicitManagerRequest`; see isApprovalSatisfiedByReviewer.
     */
    approvedExplicitManagerRequest?: boolean;
    /**
     * Set only by processTaskExecutionApproved, for an approved row that names
     * one tool call: the run makes exactly that call (approved-tool-call.ts).
     */
    approvedToolCall?: ApprovedToolCall;
};

function wait(ms: number) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

function isMessageCreatedPayload(payload: Record<string, unknown>): payload is MessageCreatedPayload {
    return (
        typeof payload.messageId === "string"
        && typeof payload.conversationId === "string"
        && typeof payload.senderId === "string"
        && typeof payload.content === "string"
        && typeof payload.messageType === "string"
    );
}

function isTaskExecutionRequestedPayload(payload: Record<string, unknown>): payload is TaskExecutionRequestedPayload {
    return (
        typeof payload.taskId === "string"
        && typeof payload.conversationId === "string"
        && (typeof payload.triggerMessageId === "string" || typeof payload.triggerMessageId === "undefined")
        && (typeof payload.requestedByType === "string" || typeof payload.requestedByType === "undefined")
        && (typeof payload.actionType === "string" || typeof payload.actionType === "undefined")
    );
}

function isTaskExecutionApprovedPayload(payload: Record<string, unknown>): payload is TaskExecutionApprovedPayload {
    return (
        typeof payload.taskId === "string"
        && typeof payload.conversationId === "string"
        && typeof payload.taskActionId === "string"
    );
}

function isTaskSocketBridgePayload(payload: Record<string, unknown>): payload is TaskSocketBridgePayload {
    return (
        typeof payload.conversationId === "string"
        && (payload.socketPath === "/internal/task-created" || payload.socketPath === "/internal/task-updated")
        && Boolean(payload.socketPayload)
        && typeof payload.socketPayload === "object"
    );
}

function normalizeTaskExecutionRequestedPayload(payload: Record<string, unknown>): NormalizedTaskExecutionRequestedPayload {
    const actionType = ["create_github_issue", "schedule_meeting", "send_email"].includes(String(payload.actionType))
        ? (payload.actionType as TaskExecutionActionType)
        : "none";

    const parameters = payload.parameters && typeof payload.parameters === "object"
        ? (payload.parameters as Record<string, unknown>)
        : {};

    const semanticTypeCandidate = typeof payload.semanticType === "string"
        ? payload.semanticType
        : typeof parameters.semanticType === "string"
            ? parameters.semanticType
            : undefined;

    const semanticType = semanticTypeCandidate as MessageSemanticType | undefined;
    const confidence = typeof payload.confidence === "number" ? payload.confidence : 0.5;

    return {
        taskId: String(payload.taskId),
        conversationId: String(payload.conversationId),
        triggerMessageId: typeof payload.triggerMessageId === "string"
            ? payload.triggerMessageId
            : String(payload.taskId),
        requestedByType: payload.requestedByType === "user" || payload.requestedByType === "agent" || payload.requestedByType === "system"
            ? payload.requestedByType
            : "agent",
        requestedById: typeof payload.requestedById === "string" ? payload.requestedById : null,
        actionType,
        parameters,
        confidence,
        semanticType,
        needsApproval: typeof payload.needsApproval === "boolean"
            ? payload.needsApproval
            : false,
        explicitManagerRequest: payload.explicitManagerRequest === true,
        humanApprovedExecution: payload.humanApprovedExecution === true,
        ...(typeof payload.clarificationResumeId === "string" && payload.clarificationResumeId.length > 0
            ? { clarificationResumeId: payload.clarificationResumeId }
            : {}),
        ...(typeof payload.requestTaskActionId === "string" && payload.requestTaskActionId.length > 0
            ? { requestTaskActionId: payload.requestTaskActionId }
            : {}),
    };
}

async function emitInternal(path: string, conversationId: string, payload: unknown) {
    const headers = createInternalRequestHeaders("socket");
    const traceparent = getActiveTraceparent();
    if (traceparent) {
        headers.set("traceparent", traceparent);
    }

    const response = await fetch(`${internalBaseUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
            conversationId,
            payload,
        }),
    });

    if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
            `internal emit failed ${path}: ${response.status} ${detail.slice(0, 400)}`.trim()
        );
    }
}

function computeRetryDelay(attempts: number) {
    const base = 1000;
    const capped = Math.min(attempts, 8);
    const rawDelay = base * (2 ** capped);

    const jitterPercent = Math.max(0, Math.min(1, OUTBOX_RETRY_JITTER_PCT));
    const jitterSpan = rawDelay * jitterPercent;
    const jitter = jitterSpan > 0 ? (Math.random() * jitterSpan * 2) - jitterSpan : 0;

    return Math.max(250, Math.round(rawDelay + jitter));
}

function getOutboxFns() {
    return {
        claim: claimOutboxEvents,
        complete: markOutboxEventCompleted,
        fail: markOutboxEventFailed,
        defer: markOutboxEventDeferred,
        deadLetter: markOutboxEventDeadLetter,
    };
}

function getIntelligenceFn() {
    return processMessageTaskIntelligence;
}

async function emitTaskExecutionUpdate(payload: TaskExecutionUpdatedPayload) {
    let enriched = payload;
    if (payload.runId) {
        try {
            const persisted = await persistExecutionUpdatePayload(payload);
            if (persisted?.sequence) {
                enriched = { ...payload, sequence: persisted.sequence };
            }
        } catch (error) {
            logExecution("warn", {
                event: "execution_event.persist_failed",
                workerId: WORKER_ID,
                taskId: payload.taskId,
                runId: payload.runId ?? undefined,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    await emitInternal("/internal/task-execution-updated", enriched.conversationId, enriched);
}

function clampConfidence(value: number) {
    return Math.max(0, Math.min(1, value));
}

async function updateTaskLifecycle(input: {
    taskId: string;
    conversationId: string;
    status: "pending" | "executing" | "completed" | "failed" | "partial";
    result?: TaskResult;
    retryCount?: number;
    maxRetries?: number;
}) {
    const { taskId, conversationId, status, result, retryCount, maxRetries } = input;
    const task = await TaskModel.findById(taskId);
    if (!task) {
        throw new Error(`Task not found: ${taskId}`);
    }

    if (
        task.status === status
        && (result === undefined || JSON.stringify(task.result ?? null) === JSON.stringify(result))
        && (retryCount === undefined || task.retryCount === retryCount)
        && (maxRetries === undefined || task.maxRetries === maxRetries)
    ) {
        return task;
    }

    const previousVersion = task.version;
    task.status = status;
    if (result !== undefined) {
        task.result = result;
    }
    if (typeof retryCount === "number") {
        task.retryCount = retryCount;
    }
    if (typeof maxRetries === "number") {
        task.maxRetries = maxRetries;
    }
    task.updatedBy = null;
    await task.save();

    maybeLogTaskStateDivergence({
        taskId: task._id.toString(),
        lifecycleState: task.lifecycleState,
        executionState: task.executionState,
        workerId: WORKER_ID,
        source: "updateTaskLifecycle",
    });

    const taskUpdatedPayload: TaskUpdatedPayload = {
        taskId: task._id.toString(),
        conversationId,
        patch: {
            status,
            ...(result !== undefined ? { result } : {}),
            ...(typeof retryCount === "number" ? { retryCount } : {}),
            ...(typeof maxRetries === "number" ? { maxRetries } : {}),
            updatedBy: null,
        },
        previousVersion,
        newVersion: task.version,
        updatedByType: "agent",
        updatedById: null,
    };

    await emitInternal("/internal/task-updated", conversationId, taskUpdatedPayload);
    return task;
}

async function emitTaskUpdatedSnapshot(task: {
    _id: { toString(): string };
    status: TaskUpdatedPayload["patch"]["status"];
    lifecycleState?: TaskUpdatedPayload["patch"]["lifecycleState"];
    progress?: number;
    result?: TaskResult;
    version: number;
    cancelRequestedAt?: Date | null;
    cancelReason?: string | null;
}, conversationId: string) {
    const taskUpdatedPayload: TaskUpdatedPayload = {
        taskId: task._id.toString(),
        conversationId,
        patch: {
            status: task.status,
            ...(task.lifecycleState !== undefined ? { lifecycleState: task.lifecycleState } : {}),
            ...(typeof task.progress === "number" ? { progress: task.progress } : {}),
            ...(task.result !== undefined ? { result: task.result } : {}),
            ...(task.cancelRequestedAt instanceof Date ? { cancelRequestedAt: task.cancelRequestedAt.toISOString() } : {}),
            ...(typeof task.cancelReason === "string" ? { cancelReason: task.cancelReason } : {}),
            updatedBy: null,
        },
        previousVersion: Math.max(0, task.version - 1),
        newVersion: task.version,
        updatedByType: "agent",
        updatedById: null,
    };

    await emitInternal("/internal/task-updated", conversationId, taskUpdatedPayload);
}

/**
 * Push the persisted task after a policy block. The blocked execution update
 * alone leaves live clients at status "partial"; the snapshot carries the
 * lifecycleState ("failed") the shadow FSM just wrote, so actions such as
 * Cancel update without a reload.
 */
async function emitBlockedTaskSnapshot(taskId: string, conversationId: string): Promise<void> {
    const task = await TaskModel.findById(taskId);
    if (!task) {
        return;
    }
    await emitTaskUpdatedSnapshot(task, conversationId);
}

function provisionalRunId(taskId: string): string {
    return `run-${taskId}-${Date.now()}`;
}

/**
 * Move the explicit manager request row out of `requested` once policy has
 * decided without a reviewer. Left in `requested`, it reads as in flight and
 * every later request for the task returns alreadyPending.
 */
async function settleExplicitRequestRow(
    payload: NormalizedTaskExecutionRequestedPayload,
    executionState: "approved" | "blocked",
    error: string | null = null
) {
    if (!payload.requestTaskActionId) {
        return;
    }
    await taskRepo.settleExplicitRequest({
        taskActionId: payload.requestTaskActionId,
        taskId: payload.taskId,
        executionState,
        error,
    });
}

async function processTaskExecutionRequested(payload: NormalizedTaskExecutionRequestedPayload) {
    const queuedAt = new Date().toISOString();
    const actionSummary = `${payload.actionType} requested for task ${payload.taskId}`;
    const provisionalRun = provisionalRunId(payload.taskId);

    await emitTaskExecutionUpdate({
        taskId: payload.taskId,
        conversationId: payload.conversationId,
        state: "queued",
        actionType: payload.actionType,
        summary: "Execution request queued from chat task.",
        error: null,
        updatedAt: queuedAt,
        runId: provisionalRun,
        phase: "intake",
        step: "queued",
        progress: 5,
    });

    const existingTask = await TaskModel.findById(payload.taskId);
    if (existingTask?.cancelRequestedAt) {
        await settleExplicitRequestRow(payload, "blocked", "Task cancelled.");
        await processTaskCancelRequested({
            taskId: payload.taskId,
            conversationId: payload.conversationId,
            reason: existingTask.cancelReason ?? "Task cancelled.",
            initiatedBy: existingTask.cancelRequestedByType ?? "user",
            initiatedById: existingTask.cancelRequestedById?.toString() ?? null,
            requestedAt: existingTask.cancelRequestedAt.toISOString(),
        });
        return;
    }

    const confidence = payload.confidence ?? 0.5;
    const ownerUserId = existingTask?.createdBy?.toString?.()
        ?? (typeof existingTask?.createdBy === "string" ? existingTask.createdBy : null)
        ?? payload.requestedById;
    const organizationId = existingTask?.organizationId?.toString?.() ?? null;

    if (organizationId) {
        const org = await getOrganizationById(organizationId);
        if (!org || org.status === "suspended") {
            const reason = "Organization is suspended; execution blocked.";
            await settleExplicitRequestRow(payload, "blocked", reason);
            await updateTaskLifecycle({
                taskId: payload.taskId,
                conversationId: payload.conversationId,
                status: "failed",
                result: {
                    success: false,
                    confidence: 0,
                    evidence: { reason: "org_suspended" },
                    error: reason,
                },
            });
            return;
        }

        try {
            await assertExecutionQuotas(organizationId);
        } catch (quotaError) {
            if (quotaError instanceof OrgQuotaExceededError) {
                await settleExplicitRequestRow(payload, "blocked", quotaError.message);
                await updateTaskLifecycle({
                    taskId: payload.taskId,
                    conversationId: payload.conversationId,
                    status: "failed",
                    result: {
                        success: false,
                        confidence: 0,
                        evidence: { reason: "org_quota_exceeded", code: "ORG_QUOTA_EXCEEDED" },
                        error: quotaError.message,
                    },
                });
                return;
            }
            throw quotaError;
        }
    }

    const orgPolicyResolved = await resolveOrganizationPolicy(organizationId);
    const orgPolicyOverlay = orgPolicyResolved
        ? {
            version: orgPolicyResolved.version,
            confidenceThresholds: orgPolicyResolved.confidenceThresholds,
            allowedEmailDomains: orgPolicyResolved.allowedEmailDomains,
            requireApprovalFor: orgPolicyResolved.requireApprovalFor,
            toolDenyList: orgPolicyResolved.toolDenyList,
            promptGuardMode: orgPolicyResolved.promptGuardMode,
            executionMode: orgPolicyResolved.executionMode,
            toolExecutionModes: orgPolicyResolved.toolExecutionModes,
        }
        : null;

    // Resolve execution mode and fail-closed leak guard before tool-grant checks so
    // dependency errors cannot bypass suggest_only ingress denial recording.
    const promptGuardContext = await loadPromptGuardEmailContext({
        conversationId: payload.conversationId,
        ownerUserId,
    });
    const policyDecision = evaluateExecutionPolicy({
        ...payload,
        participantEmails: promptGuardContext.participantEmails,
        contactEmails: promptGuardContext.contactEmails,
        taskId: payload.taskId,
        organizationId,
        orgPolicy: orgPolicyOverlay,
    });
    const effectiveExecutionMode = policyDecision.executionMode
        ?? getEffectiveExecutionMode({
            organizationId,
            executionMode: orgPolicyOverlay?.executionMode ?? null,
        });
    const executionModeEnforce = policyDecision.executionModeEnforced ?? isExecutionModeEnforce();
    const safePolicyDecision = {
        outcome: policyDecision.outcome,
        riskLevel: policyDecision.riskLevel,
        reasons: Array.isArray(policyDecision.reasons) ? policyDecision.reasons.slice(0, 3) : [],
        semanticType: policyDecision.semanticType,
        confidence: policyDecision.confidence,
        threshold: policyDecision.threshold,
        orgPolicyVersion: policyDecision.orgPolicyVersion ?? null,
        executionMode: effectiveExecutionMode,
        executionModeEnforced: executionModeEnforce,
    };

    logExecution("info", {
        event: "execution.policy.decision",
        workerId: WORKER_ID,
        taskId: payload.taskId,
        conversationId: payload.conversationId,
        actionType: payload.actionType,
        semanticType: policyDecision.semanticType ?? payload.semanticType ?? null,
        confidence: policyDecision.confidence,
        threshold: policyDecision.threshold,
        outcome: policyDecision.outcome,
        riskLevel: policyDecision.riskLevel,
        reasons: safePolicyDecision.reasons,
        "execution.mode": effectiveExecutionMode,
        "execution.mode.enforce": executionModeEnforce,
    });

    // Defense-in-depth: refuse tools if a leaked task.execution.requested
    // arrives under suggest_only. Explicit manager request / human-approved
    // re-entry are not leaks (S2.4).
    const skipSuggestOnlyFailClosed = shouldSkipSuggestOnlyIngressFailClosed(payload);

    if (shouldFailClosedOnLeakedExecution(effectiveExecutionMode) && !skipSuggestOnlyFailClosed) {
        // A reviewer-approved explicit request or single call is expected
        // here, not a leak: ToolExecutor would deny every tool under
        // suggest_only, so stop before the run with a reason the reviewer can
        // act on. approvedToolCall is set only by processTaskExecutionApproved,
        // never from an outbox payload.
        const approvedReentry = isApprovedReentryUnderSuggestOnly(payload)
            || Boolean(payload.approvedToolCall);
        const blockedReason = approvedReentry
            ? "Approved, but execution mode is suggest_only, so AI tools cannot run. Change the execution mode to run tools."
            : "Execution blocked: suggest_only ingress forbids tool execution.";
        await settleExplicitRequestRow(payload, "blocked", blockedReason);
        if (approvedReentry) {
            logExecution("info", {
                event: "execution.mode.approved_reentry_blocked",
                workerId: WORKER_ID,
                taskId: payload.taskId,
                conversationId: payload.conversationId,
                approvedTaskActionId: payload.approvedTaskActionId ?? null,
                "execution.mode": effectiveExecutionMode,
            });
        } else {
            recordSuggestOnlyExecutionEnqueueAttempt({
                taskId: payload.taskId,
                conversationId: payload.conversationId,
                triggerMessageId: payload.triggerMessageId,
                executionMode: effectiveExecutionMode,
                source: "processTaskExecutionRequested.leaked",
            });
            logExecution("error", {
                event: "execution.enqueue.suggest_only_invariant",
                workerId: WORKER_ID,
                taskId: payload.taskId,
                conversationId: payload.conversationId,
                actionType: payload.actionType,
                "execution.mode": effectiveExecutionMode,
                leakedOutboxEvent: true,
            });
        }

        await appendExecutionAudit({
            taskId: payload.taskId,
            conversationId: payload.conversationId,
            organizationId,
            actorId: ownerUserId,
            runId: provisionalRun,
            toolName: payload.actionType,
            action: "denied",
            parameters: payload.parameters ?? {},
            decision: "EXECUTION_MODE_DENIED",
            reason: blockedReason,
        });

        await updateTaskLifecycle({
            taskId: payload.taskId,
            conversationId: payload.conversationId,
            status: "failed",
            result: {
                success: false,
                confidence: clampConfidence(confidence),
                evidence: {
                    reason: approvedReentry ? "suggest_only_approved_reentry_block" : "suggest_only_ingress_block",
                    policyDecision: safePolicyDecision,
                },
                error: blockedReason,
            },
        });

        // Move the FSM off any earlier awaiting_approval state, as the policy
        // block path does. Otherwise lifecycleState stays waiting_for_approval
        // and the board keeps showing an approved task as awaiting approval.
        await emitPolicyShadowState({
            taskId: payload.taskId,
            workerId: WORKER_ID,
            source: "processTaskExecutionRequested.suggest_only_blocked",
            events: [
                { type: "POLICY_EVALUATE" },
                { type: "POLICY_BLOCKED", reason: blockedReason, decidedAt: new Date().toISOString() },
            ],
        });

        await emitTaskExecutionUpdate({
            taskId: payload.taskId,
            conversationId: payload.conversationId,
            state: "blocked",
            actionType: payload.actionType,
            summary: "Execution blocked by suggest_only ingress guard.",
            error: blockedReason,
            updatedAt: new Date().toISOString(),
            runId: provisionalRun,
            phase: "policy",
            step: "suggest_only_ingress_blocked",
            progress: 100,
            structuredOutput: {
                status: "failed",
                confidence: clampConfidence(confidence),
                summary: "Execution blocked by suggest_only ingress guard.",
                error: blockedReason,
                evidence: {
                    policyDecision: safePolicyDecision,
                },
            },
        });
        await emitBlockedTaskSnapshot(payload.taskId, payload.conversationId);
        taskExecutionCounter.inc({ outcome: "blocked" });
        return;
    }

    if (ownerUserId && isHighRiskToolName(payload.actionType)) {
        try {
            await assertToolGrant(
                ownerUserId,
                payload.actionType,
                payload.conversationId,
                organizationId
            );
        } catch (error) {
            if (!(error instanceof AuthorizationError)) {
                logExecution("error", {
                    event: "tool_grant.check_failed",
                    workerId: WORKER_ID,
                    taskId: payload.taskId,
                    conversationId: payload.conversationId,
                    actionType: payload.actionType,
                    userId: ownerUserId,
                    error: error instanceof Error ? error.message : String(error),
                });
                await appendExecutionAudit({
                    taskId: payload.taskId,
                    conversationId: payload.conversationId,
                    organizationId,
                    actorId: ownerUserId,
                    runId: provisionalRun,
                    toolName: payload.actionType,
                    action: "denied",
                    parameters: payload.parameters ?? {},
                    decision: "TOOL_GRANT_CHECK_ERROR",
                    reason: error instanceof Error ? error.message : "Tool grant check failed",
                });
                // Fail-closed but retryable — do not permanently fail the task.
                throw error;
            }

            const denyReason = error instanceof Error ? error.message : "Tool grant denied";
            await settleExplicitRequestRow(payload, "blocked", denyReason);

            logExecution("warn", {
                event: "tool_grant.deny",
                workerId: WORKER_ID,
                taskId: payload.taskId,
                conversationId: payload.conversationId,
                actionType: payload.actionType,
                userId: ownerUserId,
                reason: denyReason,
            });

            await appendExecutionAudit({
                taskId: payload.taskId,
                conversationId: payload.conversationId,
                organizationId,
                actorId: ownerUserId,
                runId: provisionalRun,
                toolName: payload.actionType,
                action: "denied",
                parameters: payload.parameters ?? {},
                decision: "TOOL_GRANT_DENIED",
                reason: denyReason,
            });

            await updateTaskLifecycle({
                taskId: payload.taskId,
                conversationId: payload.conversationId,
                status: "failed",
                result: {
                    success: false,
                    confidence: clampConfidence(confidence),
                    evidence: {
                        reason: "TOOL_GRANT_DENIED",
                        toolName: payload.actionType,
                    },
                    error: denyReason,
                },
            });

            await emitTaskExecutionUpdate({
                taskId: payload.taskId,
                conversationId: payload.conversationId,
                state: "failed",
                actionType: payload.actionType,
                summary: denyReason,
                error: denyReason,
                updatedAt: new Date().toISOString(),
                runId: provisionalRun,
                phase: "finalize",
                step: "tool_grant_denied",
                progress: 100,
            });
            return;
        }
    }

    if (
        policyDecision.outcome === "auto_execute"
        && policyDecision.confidence < GLOBAL_EXECUTION_CONFIDENCE_BASELINE
        && policyDecision.confidence >= policyDecision.threshold
    ) {
        logExecution("warn", {
            event: "execution.policy.false_auto_execute_risk",
            workerId: WORKER_ID,
            taskId: payload.taskId,
            conversationId: payload.conversationId,
            actionType: payload.actionType,
            semanticType: policyDecision.semanticType ?? payload.semanticType ?? null,
            confidence: policyDecision.confidence,
            threshold: policyDecision.threshold,
            baseline: GLOBAL_EXECUTION_CONFIDENCE_BASELINE,
        });
    }

    const unsafe = policyDecision.riskLevel === "high"
        && policyDecision.reasons.some((reason) =>
            reason.includes("outside allowed domains")
            || reason.includes("no valid recipients")
            || reason.includes("No executable action")
        );
    const modeDeniedBySuggestOnly = policyDecision.reasons.some((reason) =>
        reason.includes("execution_mode:suggest_only")
    );
    // Explicit manager request under suggest_only → approval_required (not hard block).
    // An approved re-entry never gets here under suggest_only: ingress stops it.
    const { forceApprovalForExplicit } =
        resolveSuggestOnlyPolicyOverride({
            policyOutcome: policyDecision.outcome,
            modeDeniedBySuggestOnly,
            explicitManagerRequest: payload.explicitManagerRequest,
            needsApproval: payload.needsApproval,
            humanApprovedExecution: payload.humanApprovedExecution,
        });

    const reviewerApproval = {
        approvedTaskActionId: payload.approvedTaskActionId,
        approvedExplicitManagerRequest: payload.approvedExplicitManagerRequest,
        approvedSingleToolCall: Boolean(payload.approvedToolCall),
    };
    const approvalSatisfiedByReviewer = isApprovalSatisfiedByReviewer({
        policyOutcome: policyDecision.outcome,
        ...reviewerApproval,
    });
    // Describes a failed run. Not a gate: an approved re-entry can pass policy
    // as auto_execute, and it is still a run a reviewer approved.
    const failedRun = describeFailedRun(reviewerApproval);
    if (approvalSatisfiedByReviewer) {
        logExecution("info", {
            event: "execution.policy.approval_satisfied",
            workerId: WORKER_ID,
            taskId: payload.taskId,
            conversationId: payload.conversationId,
            actionType: payload.actionType,
            approvedTaskActionId: payload.approvedTaskActionId,
            reasons: safePolicyDecision.reasons,
        });
    }
    const requiresApproval = (policyDecision.outcome === "approval_required" && !approvalSatisfiedByReviewer)
        || forceApprovalForExplicit;

    if ((policyDecision.outcome === "blocked" || unsafe) && !forceApprovalForExplicit) {
        const modeDenied = modeDeniedBySuggestOnly;
        const blockedReason = unsafe
            ? "Execution blocked by policy: action marked unsafe."
            : (policyDecision.reasons.join(" ") || "Execution blocked by policy.");
        await settleExplicitRequestRow(payload, "blocked", blockedReason);

        // reuse hoisted safePolicyDecision

        await appendExecutionAudit({
            taskId: payload.taskId,
            conversationId: payload.conversationId,
            organizationId,
            actorId: ownerUserId,
            runId: provisionalRun,
            toolName: payload.actionType,
            action: "denied",
            parameters: payload.parameters ?? {},
            decision: unsafe
                ? "POLICY_UNSAFE"
                : modeDenied
                    ? "EXECUTION_MODE_DENIED"
                    : "POLICY_BLOCKED",
            reason: blockedReason,
        });

        await updateTaskLifecycle({
            taskId: payload.taskId,
            conversationId: payload.conversationId,
            status: "failed",
            result: {
                success: false,
                confidence: clampConfidence(confidence),
                evidence: {
                    reason: "policy_blocked",
                    policyDecision: safePolicyDecision,
                },
                error: blockedReason,
            },
        });

        await emitPolicyShadowState({
            taskId: payload.taskId,
            workerId: WORKER_ID,
            source: "processTaskExecutionRequested.blocked",
            events: [
                { type: "POLICY_EVALUATE" },
                { type: "POLICY_BLOCKED", reason: blockedReason, decidedAt: new Date().toISOString() },
            ],
        });

        await emitTaskExecutionUpdate({
            taskId: payload.taskId,
            conversationId: payload.conversationId,
            state: "blocked",
            actionType: payload.actionType,
            summary: "Execution blocked by policy.",
            error: blockedReason,
            updatedAt: new Date().toISOString(),
            runId: provisionalRun,
            phase: "policy",
            step: "policy_blocked",
            progress: 100,
            structuredOutput: {
                status: "failed",
                confidence: clampConfidence(confidence),
                summary: "Execution blocked by policy.",
                error: blockedReason,
                evidence: {
                    policyDecision: safePolicyDecision,
                },
            },
        });
        await emitBlockedTaskSnapshot(payload.taskId, payload.conversationId);
        taskExecutionCounter.inc({ outcome: "blocked" });
        return;
    }

    if (requiresApproval) {
        const approvalReason = `Action requires human approval before execution. ${policyDecision.reasons.join(" ")}`;
        // An explicit manager request becomes the approval row itself. Its
        // patch.after already carries explicitManagerRequest, and
        // requestTaskExecution has already notified reviewers about it.
        const promotedRequest = payload.requestTaskActionId
            ? await taskRepo.promoteExplicitRequestToApprovalPending({
                taskActionId: payload.requestTaskActionId,
                taskId: payload.taskId,
                policyDecision: safePolicyDecision,
                reason: approvalReason,
            })
            : null;
        if (promotedRequest) {
            await appendExecutionAudit({
                taskId: payload.taskId,
                conversationId: payload.conversationId,
                organizationId,
                actorId: payload.requestedById,
                runId: provisionalRun,
                toolName: payload.actionType,
                action: "requested",
                parameters: payload.parameters ?? {},
                decision: "approval_required",
                reason: policyDecision.reasons.join(" "),
            });
        } else {
            try {
                const pendingAction = await taskRepo.createTaskAction({
                    taskId: payload.taskId,
                    conversationId: payload.conversationId,
                    actorType: payload.requestedByType,
                    actorId: payload.requestedById,
                    actionType: payload.actionType,
                    toolName: payload.actionType,
                    messageId: payload.triggerMessageId,
                    parameters: payload.parameters,
                    executionState: "approval_pending",
                    summary: actionSummary,
                    error: null,
                    patch: {
                        before: null,
                        after: buildApprovalPendingPatchAfter(payload, confidence, safePolicyDecision),
                    },
                    reason: approvalReason,
                    idempotencyKey: buildApprovalPendingIdempotencyKey(payload),
                });

                if (organizationId && pendingAction?._id) {
                    const title =
                        typeof existingTask?.title === "string" && existingTask.title.trim()
                            ? existingTask.title
                            : `Task ${payload.taskId}`;
                    void import("@semantask/services/notify-approval.service")
                        .then(({ notifyApprovalRequired }) =>
                            notifyApprovalRequired({
                                organizationId,
                                taskId: payload.taskId,
                                actionId: pendingAction._id.toString(),
                                title,
                                conversationId: payload.conversationId,
                                actorUserId: payload.requestedById,
                                reasonText: `Action “${payload.actionType.replace(/_/g, " ")}” for "${title}" needs approval.`,
                            })
                        )
                        .catch((error) => {
                            logExecution("warn", {
                                event: "approval.notify.failed",
                                workerId: WORKER_ID,
                                taskId: payload.taskId,
                                error: error instanceof Error ? error.message : String(error),
                            });
                        });
                }

                await appendExecutionAudit({
                    taskId: payload.taskId,
                    conversationId: payload.conversationId,
                    organizationId,
                    actorId: payload.requestedById,
                    runId: provisionalRun,
                    toolName: payload.actionType,
                    action: "requested",
                    parameters: payload.parameters ?? {},
                    decision: "approval_required",
                    reason: policyDecision.reasons.join(" "),
                });
            } catch (error) {
                const maybeMongoError = error as { code?: number };
                if (maybeMongoError?.code !== 11000) {
                    throw error;
                }
            }
        }

        await updateTaskLifecycle({
            taskId: payload.taskId,
            conversationId: payload.conversationId,
            status: "partial",
            result: {
                success: false,
                confidence: clampConfidence(confidence),
                evidence: {
                    reason: "approval_required",
                    requestedConfidence: confidence,
                    policyDecision: safePolicyDecision,
                },
                error: "Approval required before executing this action.",
            },
        });

        await emitPolicyShadowState({
            taskId: payload.taskId,
            workerId: WORKER_ID,
            source: "processTaskExecutionRequested.approval_required",
            events: [
                { type: "POLICY_EVALUATE" },
                {
                    type: "POLICY_APPROVAL_REQUIRED",
                    actionType: payload.actionType,
                    requestedAt: new Date().toISOString(),
                },
            ],
        });

        await emitTaskExecutionUpdate({
            taskId: payload.taskId,
            conversationId: payload.conversationId,
            state: "approval_pending",
            actionType: payload.actionType,
            summary: "Awaiting human approval before execution.",
            error: policyDecision.reasons.join(" ") || "Approval required before executing this action.",
            updatedAt: new Date().toISOString(),
            runId: provisionalRun,
            phase: "policy",
            step: "approval_pending",
            progress: 20,
        });
        taskExecutionCounter.inc({ outcome: "approval" });
        return;
    }

    await settleExplicitRequestRow(payload, "approved");

    const leaseResult = await withExecutionLease(
        { taskId: payload.taskId, workerId: WORKER_ID },
        async (handle, abortSignal) => {
            const runId = handle.runId;

            await emitTaskExecutionUpdate({
                taskId: payload.taskId,
                conversationId: payload.conversationId,
                state: "running",
                actionType: payload.actionType,
                summary: PERSISTENT_LOOP_ENABLED
                    ? "Execution approved by policy. Starting persistent step-based runner."
                    : "Execution approved by policy. Starting autonomous runner.",
                error: null,
                updatedAt: new Date().toISOString(),
                runId,
                phase: "policy",
                step: "policy_approved",
                progress: 25,
                details: {
                    verification: {
                        success: true,
                        confidence: clampConfidence(confidence),
                    },
                },
            });

            try {
                taskExecutionCounter.inc({ outcome: "auto" });
                const workflow = workflowRegistry.resolve(
                    policyDecision.semanticType ?? payload.semanticType ?? null
                );
                const outcome = await workflow.run(payload.taskId, {
                    runId,
                    workerId: WORKER_ID,
                    leaseHeld: true,
                    abortSignal,
                    approvedToolCall: payload.approvedToolCall ?? null,
                });
                taskExecutionCounter.inc({ outcome: outcome.completed ? "succeeded" : "failed" });
                if (!outcome.completed) {
                    logExecution("warn", {
                        event: failedRun.event,
                        workerId: WORKER_ID,
                        taskId: payload.taskId,
                        conversationId: payload.conversationId,
                        actionType: payload.actionType,
                        semanticType: policyDecision.semanticType ?? payload.semanticType ?? null,
                        confidence: policyDecision.confidence,
                        threshold: policyDecision.threshold,
                        failureSummary: outcome.result?.error
                            ?? outcome.result?.summary
                            ?? failedRun.defaultSummary,
                        approvedTaskActionId: failedRun.approvedTaskActionId,
                    });
                }
                await emitTaskExecutionUpdate({
                    taskId: payload.taskId,
                    conversationId: payload.conversationId,
                    state: outcome.completed ? "succeeded" : "failed",
                    actionType: payload.actionType,
                    summary: outcome.result?.summary ?? (outcome.completed ? "Task completed." : "Task failed."),
                    error: outcome.completed ? null : (outcome.result?.error ?? "Execution failed."),
                    updatedAt: new Date().toISOString(),
                    runId,
                    phase: "finalize",
                    step: outcome.completed ? "completed" : "failed",
                    progress: 100,
                    details: {
                        toolOutput: outcome.result?.evidence ?? null,
                        verification: outcome.verification
                            ? {
                                success: outcome.verification.success,
                                confidence: clampConfidence(outcome.verification.confidence),
                            }
                            : null,
                    },
                    structuredOutput: {
                        status: outcome.completed ? "completed" : "failed",
                        confidence: clampConfidence(outcome.verification?.confidence ?? 0),
                        summary: outcome.result?.summary ?? (outcome.completed ? "Task completed." : "Task failed."),
                        error: outcome.completed ? null : (outcome.result?.error ?? "Execution failed."),
                        evidence: outcome.result?.evidence ?? null,
                    },
                });
                return outcome;
            } catch (error) {
                taskExecutionCounter.inc({ outcome: "failed" });
                const message = error instanceof Error ? error.message : "Task execution failed";
                logExecution("warn", {
                    event: failedRun.event,
                    workerId: WORKER_ID,
                    taskId: payload.taskId,
                    conversationId: payload.conversationId,
                    actionType: payload.actionType,
                    semanticType: policyDecision.semanticType ?? payload.semanticType ?? null,
                    confidence: policyDecision.confidence,
                    threshold: policyDecision.threshold,
                    failureSummary: message,
                    approvedTaskActionId: failedRun.approvedTaskActionId,
                });
                await emitTaskExecutionUpdate({
                    taskId: payload.taskId,
                    conversationId: payload.conversationId,
                    state: "failed",
                    actionType: payload.actionType,
                    summary: null,
                    error: message,
                    updatedAt: new Date().toISOString(),
                    runId,
                    phase: "finalize",
                    step: "exception",
                    progress: 100,
                    structuredOutput: {
                        status: "failed",
                        confidence: 0,
                        summary: "Task execution failed.",
                        error: message,
                        evidence: null,
                    },
                });
                throw error;
            }
        }
    );

    if (leaseResult && typeof leaseResult === "object" && "skipped" in leaseResult && leaseResult.skipped === "lease_busy") {
        logExecution("info", {
            event: "lease.busy",
            workerId: WORKER_ID,
            taskId: payload.taskId,
            conversationId: payload.conversationId,
        });
    }

    assertExecutionLeaseCompleted(payload.taskId, leaseResult);
}

async function processTaskExecutionApproved(payload: TaskExecutionApprovedPayload) {
    const taskAction = await taskRepo.getTaskActionById(payload.taskActionId);
    if (!taskAction) {
        throw new Error(`Task action not found: ${payload.taskActionId}`);
    }

    // The approvals route marks the row approved before enqueueing this event.
    // Anything else did not come from a reviewer decision: do not run it.
    if (taskAction.executionState !== "approved") {
        logExecution("warn", {
            event: "execution.approval.not_approved",
            workerId: WORKER_ID,
            taskId: payload.taskId,
            taskActionId: payload.taskActionId,
            executionState: taskAction.executionState ?? null,
        });
        return;
    }

    await taskRepo.updateTaskActionExecutionState({
        taskActionId: payload.taskActionId,
        executionState: "approved",
        summary: taskAction.summary ?? "Approved by human reviewer.",
        error: null,
    });

    const patchAfter = (taskAction.patch?.after && typeof taskAction.patch.after === "object")
        ? (taskAction.patch.after as Record<string, unknown>)
        : {};

    const normalizedPayload: NormalizedTaskExecutionRequestedPayload = {
        taskId: payload.taskId,
        conversationId: payload.conversationId,
        triggerMessageId: taskAction.messageId ? taskAction.messageId.toString() : payload.taskActionId,
        requestedByType: payload.approvedByType ?? "user",
        requestedById: payload.approvedById ?? null,
        actionType: taskAction.actionType as TaskExecutionActionType,
        parameters: (taskAction.parameters ?? {}) as Record<string, unknown>,
        confidence: typeof patchAfter.confidence === "number"
            ? Math.max(patchAfter.confidence, 0.7)
            : 1,
        // Human approval satisfies the approval requirement gate, but policy is still evaluated before execution.
        needsApproval: false,
        // S2.4: only the explicit manager "Allow AI tools" path may bypass suggest_only after approval.
        ...resolveApprovedReentryFlags(patchAfter),
        approvedTaskActionId: payload.taskActionId,
        approvedExplicitManagerRequest: patchAfter.explicitManagerRequest === true,
    };
    // A row that names one tool call authorizes exactly that call, with the
    // parameters the reviewer approved; the run does not plan beyond it.
    const approvedToolCall = resolveApprovedToolCall(
        payload.taskActionId,
        taskAction,
        (toolName) => (EXECUTION_TOOL_NAMES as readonly string[]).includes(toolName)
    );
    if (approvedToolCall) {
        normalizedPayload.approvedToolCall = approvedToolCall;
        normalizedPayload.actionType = approvedToolCall.toolName as TaskExecutionActionType;
    }

    await processTaskExecutionRequested(normalizedPayload);
}

async function processTaskCancelRequested(payload: TaskCancelRequestedPayload) {
    const outcome = await processTaskCancellation({ payload, workerId: WORKER_ID });

    if (outcome === "noop" || outcome === "deferred") {
        if (outcome === "deferred") {
            logExecution("info", {
                event: "task.cancel.deferred",
                workerId: WORKER_ID,
                taskId: payload.taskId,
                conversationId: payload.conversationId,
            });
        }
        return;
    }

    const task = await TaskModel.findById(payload.taskId);
    if (!task) {
        return;
    }

    await emitTaskUpdatedSnapshot(task, payload.conversationId);

    await emitTaskExecutionUpdate({
        taskId: payload.taskId,
        conversationId: payload.conversationId,
        state: "cancelled",
        actionType: "none",
        summary: "Task cancelled.",
        error: payload.reason,
        updatedAt: new Date().toISOString(),
        runId: task.executionRunId ?? null,
        phase: "finalize",
        step: "cancelled",
        progress: 100,
        structuredOutput: {
            status: "failed",
            confidence: 0,
            summary: "Task cancelled.",
            error: payload.reason,
            evidence: { reason: "cancelled" },
        },
    });
}

async function ensureDatabaseConnection() {
    if (mongoose.connection.readyState === 1) {
        return;
    }

    const uri = getWorkerRuntimeConfig().mongodbUri;
    if (!uri) {
        throw new Error("MONGODB_URI is not defined");
    }

    await mongoose.connect(uri, {
        bufferCommands: false,
        maxPoolSize: 10,
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
    });
}

async function processOneEvent(event: {
    _id: { toString(): string };
    topic: string;
    dedupeKey: string;
    payload: Record<string, unknown>;
    attempts: number;
}) {
    const correlationId = ensureCorrelationId(correlationIdFromPayload(event.payload));
    const taskId = typeof event.payload.taskId === "string" ? event.payload.taskId : undefined;
    const runId = typeof event.payload.runId === "string" ? event.payload.runId : undefined;

    return runWithObservabilityContextAsync({ correlationId, taskId, runId }, async () => {
        const spanName = event.topic === "message.created"
            ? "message.created"
            : event.topic === "task.execution.requested" || event.topic === "task.execution.approved"
                ? "task.execution"
                : `outbox.${event.topic}`;

        const remoteTraceparent = typeof event.payload.traceparent === "string"
            ? event.payload.traceparent
            : undefined;

        return runWithRemoteTraceparent(remoteTraceparent, () => withSpan(spanName, {
            "outbox.topic": event.topic,
            "outbox.dedupe_key": event.dedupeKey,
            "correlation.id": correlationId,
            ...(taskId ? { "task.id": taskId } : {}),
        }, async () => {
    const { complete } = getOutboxFns();
    const eventId = event._id.toString();

    const handle = async () => {
        if (event.topic === "message.created") {
            const processIntelligence = getIntelligenceFn();

            if (!isMessageCreatedPayload(event.payload)) {
                throw new Error("Invalid message.created payload shape");
            }

            const intelligence = await processIntelligence({
                messageId: event.payload.messageId,
                conversationId: event.payload.conversationId,
                senderId: event.payload.senderId,
                content: event.payload.content,
                messageType: event.payload.messageType,
                sentOn: typeof event.payload.sentOn === "string" ? event.payload.sentOn : undefined,
            });

            if (intelligence) {
                await emitInternal(
                    "/internal/message-semantic-updated",
                    intelligence.semanticPayload.conversationId,
                    intelligence.semanticPayload
                );

                if (intelligence.taskCreatedPayload) {
                    await emitInternal(
                        "/internal/task-created",
                        intelligence.semanticPayload.conversationId,
                        intelligence.taskCreatedPayload
                    );
                }

                if (intelligence.taskUpdatedPayload) {
                    await emitInternal(
                        "/internal/task-updated",
                        intelligence.semanticPayload.conversationId,
                        intelligence.taskUpdatedPayload
                    );
                }

                if (intelligence.taskLinkedPayload) {
                    await emitInternal(
                        "/internal/task-linked-to-message",
                        intelligence.semanticPayload.conversationId,
                        intelligence.taskLinkedPayload
                    );
                }
            }

            return;
        }

        if (event.topic === "task.execution.requested") {
            if (!isTaskExecutionRequestedPayload(event.payload)) {
                throw new Error("Invalid task.execution.requested payload shape");
            }

            const normalizedRequestedPayload = normalizeTaskExecutionRequestedPayload(event.payload);
            await processTaskExecutionRequested(normalizedRequestedPayload);

            return;
        }

        if (event.topic === "task.created" || event.topic === "task.updated") {
            if (!isTaskSocketBridgePayload(event.payload)) {
                throw new Error(`Invalid ${event.topic} payload shape`);
            }

            await emitInternal(
                event.payload.socketPath,
                event.payload.conversationId,
                event.payload.socketPayload
            );

            return;
        }

        if (event.topic === "task.execution.approved") {
            if (!isTaskExecutionApprovedPayload(event.payload)) {
                throw new Error("Invalid task.execution.approved payload shape");
            }

            await processTaskExecutionApproved(event.payload);

            return;
        }

        if (event.topic === "task.cancel.requested") {
            if (!isTaskCancelRequestedPayload(event.payload)) {
                throw new Error("Invalid task.cancel.requested payload shape");
            }

            await processTaskCancelRequested(event.payload);

            return;
        }
    };

    await processOutboxEventOnce({
        store: redis,
        dedupeKey: event.dedupeKey,
        workerId: WORKER_ID,
        handle,
        complete: () => complete(eventId),
    });
        }));
    });
}

async function run() {
    const { claim, fail, defer, deadLetter } = getOutboxFns();
    const shutdown = createWorkerShutdown({
        workerId: WORKER_ID,
        graceMs: runtime.shutdownGraceMs,
        release: (eventId, reason) => releaseClaimedOutboxEvent(eventId, WORKER_ID, reason),
        exit: (code) => process.exit(code),
    });
    process.on("SIGTERM", () => shutdown.request("SIGTERM"));
    process.on("SIGINT", () => shutdown.request("SIGINT"));

    if (!getWorkerRuntimeConfig().mongodbUri) {
        console.warn("task-worker disabled: MONGODB_URI is not set. Set MONGODB_URI to enable task processing.");
        // Keep process alive so monorepo dev does not fail hard when worker env is missing.
        while (!shutdown.isRequested()) {
            await wait(1_000);
        }
        await shutdown.finish();
        return;
    }

    await ensureDatabaseConnection();

    if (redis) {
        await redis.connect();
    }

    startWorkerMetricsServer();
    startRetryScheduler(WORKER_ID);
    startOutboxArchivalJob(WORKER_ID);
    startStuckTaskDetector(WORKER_ID, {
        onTaskUpdated: async (task, conversationId) => {
            await emitTaskUpdatedSnapshot(task, conversationId);
        },
        onExecutionUpdate: async (payload) => {
            await emitTaskExecutionUpdate(payload);
        },
    });

    let lastMetricsRefreshAt = 0;

    while (!shutdown.isRequested()) {
        if (Date.now() - lastMetricsRefreshAt > 15_000) {
            try {
                await refreshOutboxMetrics();
            } catch {
                // metrics refresh is best-effort
            }
            lastMetricsRefreshAt = Date.now();
        }

        if (shutdown.isRequested()) break;

        const events = await shutdown.claim(claim(WORKER_ID, BATCH_SIZE), (event) => event._id.toString());

        if (events.length === 0) {
            await wait(POLL_INTERVAL_MS);
            continue;
        }

        for (const event of events) {
            if (shutdown.isRequested()) break;

            try {
                await processOneEvent(event);
            } catch (error) {
                const message = error instanceof Error ? error.message : "Outbox worker failure";
                const eventId = event._id.toString();

                if (error instanceof ExecutionLeaseBusyError) {
                    await defer(eventId, message, computeRetryDelay(0));
                    logExecution("info", {
                        event: "lease.busy.deferred",
                        workerId: WORKER_ID,
                        eventId,
                        topic: event.topic,
                    });
                    continue;
                }

                if (event.attempts >= OUTBOX_MAX_ATTEMPTS) {
                    await deadLetter(eventId, message);
                } else {
                    await fail(eventId, message, computeRetryDelay(event.attempts));
                }

                console.error("task-worker event processing failed", {
                    workerId: WORKER_ID,
                    eventId,
                    topic: event.topic,
                    attempts: event.attempts,
                    maxAttempts: OUTBOX_MAX_ATTEMPTS,
                    terminal: event.attempts >= OUTBOX_MAX_ATTEMPTS,
                    error: message,
                });
            } finally {
                shutdown.finished(event._id.toString());
            }
        }
    }

    await shutdown.finish();
}

warnDeprecatedWorkerAliases();
assertInternalSecretConfigured();
assertRedisConfiguredForProduction();

run().catch((error) => {
    console.error("task-worker fatal error", error);
    process.exit(1);
});