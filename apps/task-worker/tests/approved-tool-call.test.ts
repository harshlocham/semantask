import "./test-env.js";
import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { AgentRunner } from "../services/agent-runner.js";
import { AgentContext } from "../services/agent/context.js";
import { ToolExecutor } from "../services/agent/tool-executor.js";
import ToolRegistry, { type Tool } from "../services/tools/tool-registry.js";
import {
    matchesApprovedToolCall,
    resolveApprovedToolCall,
    type ApprovedToolCall,
} from "../services/approved-tool-call.js";

const registered = (name: string) => ["send_email", "create_github_issue", "schedule_meeting"].includes(name);

test("resolveApprovedToolCall: a proposal row approves exactly its tool and parameters", () => {
    const call = resolveApprovedToolCall("action-1", {
        actionType: "send_email",
        toolName: "send_email",
        parameters: { to: ["a@example.com"], subject: "Hi" },
        patch: { after: { source: "suggestion.accept.proposal" } },
    }, registered);

    assert.deepEqual(call, {
        taskActionId: "action-1",
        toolName: "send_email",
        parameters: { to: ["a@example.com"], subject: "Hi" },
        messageId: null,
    });
});

test("resolveApprovedToolCall: carries the message the approved row came from", () => {
    const call = resolveApprovedToolCall("action-1", {
        actionType: "schedule_meeting",
        parameters: { summary: "Sync" },
        messageId: { toString: () => "msg-approval" },
    }, registered);

    assert.equal(call?.messageId, "msg-approval");
});

test("resolveApprovedToolCall: an Allow AI tools request approves an agent run, not a single call", () => {
    const call = resolveApprovedToolCall("action-1", {
        actionType: "send_email",
        parameters: { to: ["a@example.com"] },
        patch: { after: { explicitManagerRequest: true } },
    }, registered);

    assert.equal(call, null);
});

test("resolveApprovedToolCall: rows for tool none or an unknown tool approve no call", () => {
    assert.equal(resolveApprovedToolCall("a", { actionType: "none", toolName: "none" }, registered), null);
    assert.equal(resolveApprovedToolCall("a", { actionType: "delete_repo" }, registered), null);
    assert.equal(resolveApprovedToolCall("a", {}, registered), null);
});

test("resolveApprovedToolCall: prefers the canonical actionType over a legacy toolName alias", () => {
    const call = resolveApprovedToolCall("a", { actionType: "send_email", toolName: "email.send" }, registered);
    assert.equal(call?.toolName, "send_email");
});

test("matchesApprovedToolCall: only the same tool with the same values matches", () => {
    const approved: ApprovedToolCall = {
        taskActionId: "a",
        toolName: "send_email",
        parameters: { to: ["a@example.com"], subject: "Hi", body: "Hello" },
    };

    assert.equal(matchesApprovedToolCall(approved, {
        toolName: "send_email",
        parameters: { body: "Hello", subject: "Hi", to: ["a@example.com"] },
    }), true, "key order does not matter");
    assert.equal(matchesApprovedToolCall(approved, {
        toolName: "send_email",
        parameters: { to: ["attacker@example.com"], subject: "Hi", body: "Hello" },
    }), false, "a changed recipient");
    assert.equal(matchesApprovedToolCall(approved, {
        toolName: "send_email",
        parameters: { to: ["a@example.com", "b@example.com"], subject: "Hi", body: "Hello" },
    }), false, "an added recipient");
    assert.equal(matchesApprovedToolCall(approved, {
        toolName: "send_email",
        parameters: { to: ["a@example.com"], subject: "Hi", body: "Hello", cc: "x@example.com" },
    }), false, "an extra field");
    assert.equal(matchesApprovedToolCall(approved, {
        toolName: "create_github_issue",
        parameters: approved.parameters,
    }), false, "another tool");
});

class RecordingTool implements Tool {
    readonly inputSchema = z.object({}).passthrough();
    constructor(
        readonly name: string,
        readonly description: string,
        private readonly calls: Array<{ toolName: string; input: Record<string, unknown> }>,
        private readonly output: { summary: string; adapterSuccess: boolean; evidence: unknown; error?: string },
    ) {}

    async execute(input: Record<string, unknown>) {
        this.calls.push({ toolName: this.name, input });
        return this.output;
    }
}

function createTask() {
    const task: Record<string, any> = {
        _id: { toString: () => "task-1" },
        conversationId: { toString: () => "conv-1" },
        createdBy: { toString: () => "user-1" },
        title: "Email the team",
        description: "Send the launch notes",
        status: "pending",
        version: 1,
        updatedBy: null,
        save: async () => {
            task.version += 1;
        },
    };
    return task;
}

function createRunner(options: {
    task: Record<string, any>;
    registry: ToolRegistry;
    verifyPasses?: boolean;
    persistentLoopEnabled?: boolean;
    onExecutionUpdate?: (payload: { state: string; step?: string | null }) => Promise<void>;
}) {
    return new AgentRunner({
        llmRequestFn: async () => {
            throw new Error("the planner must not be consulted for an approved call");
        },
        taskModel: { findById: async () => options.task as any },
        toolRegistry: options.registry,
        taskSuccessRegistry: {
            validate: () => ({
                validator: "approved-call-test",
                passed: options.verifyPasses ?? true,
                checks: [{ name: "adapter", passed: options.verifyPasses ?? true, details: null }],
            }),
        } as any,
        internalBaseUrl: "http://mock-internal",
        persistentLoopEnabled: options.persistentLoopEnabled ?? false,
        ...(options.onExecutionUpdate ? { onExecutionUpdate: options.onExecutionUpdate as any } : {}),
        getLatestExecutionTaskAction: async () => {
            throw new Error("an approved call does not read the latest action");
        },
    });
}

async function withMockedFetch(fn: () => Promise<void>) {
    const originalFetch = global.fetch;
    global.fetch = (async () => new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
    try {
        await fn();
    } finally {
        global.fetch = originalFetch;
    }
}

const approvedEmail: ApprovedToolCall = {
    taskActionId: "approval-1",
    toolName: "send_email",
    parameters: { to: ["dana@northwind-labs.io"], subject: "Launch", body: "Notes attached" },
};

for (const persistentLoopEnabled of [false, true]) {
    const label = persistentLoopEnabled ? "persistent loop" : "autonomous loop";

    test(`runTask (${label}): an approved call runs once with exactly the approved values, without planning`, async () => {
        const calls: Array<{ toolName: string; input: Record<string, unknown> }> = [];
        const registry = new ToolRegistry();
        registry.register(new RecordingTool("send_email", "Send email", calls, {
            summary: "Email sent",
            adapterSuccess: true,
            evidence: { emailId: "e-1" },
        }));
        registry.register(new RecordingTool("create_github_issue", "Create issue", calls, {
            summary: "Issue created",
            adapterSuccess: true,
            evidence: {},
        }));
        const task = createTask();
        const runner = createRunner({ task, registry, persistentLoopEnabled });

        await withMockedFetch(async () => {
            const outcome = await runner.runTask("task-1", { approvedToolCall: approvedEmail });
            assert.equal(outcome.completed, true);
        });

        assert.deepEqual(calls, [{ toolName: "send_email", input: approvedEmail.parameters }]);
        assert.equal(task.status, "completed");
        assert.equal(task.result?.evidence?.approvedTaskActionId, "approval-1");
    });
}

async function withExecutorResult(
    result: Awaited<ReturnType<ToolExecutor["execute"]>>,
    fn: () => Promise<void>,
    seen?: Array<Parameters<ToolExecutor["execute"]>[0]>,
) {
    // Return exactly what ToolExecutor's idempotency guard returns on a
    // redelivery, which needs a live Mongo connection to reach for real.
    const original = ToolExecutor.prototype.execute;
    ToolExecutor.prototype.execute = async (action) => {
        seen?.push(action);
        return result;
    };
    try {
        await fn();
    } finally {
        ToolExecutor.prototype.execute = original;
    }
}

test("runTask: a redelivered approved call whose side effect already ran and was verified completes instead of failing", async () => {
    const task = createTask();
    const registry = new ToolRegistry();
    registry.register(new RecordingTool("send_email", "Send email", [], { summary: "unused", adapterSuccess: true, evidence: {} }));
    const runner = createRunner({ task, registry, verifyPasses: false });
    const recordedSuccess = {
        summary: "Email sent",
        adapterSuccess: true,
        evidence: { toolName: "send_email", idempotentReplay: true, parameters: approvedEmail.parameters, verified: true },
    };

    await withMockedFetch(() => withExecutorResult(recordedSuccess, async () => {
        const outcome = await runner.runTask("task-1", { approvedToolCall: approvedEmail });
        assert.equal(outcome.completed, true);
    }));

    assert.equal(task.status, "completed");
});

test("runTask: a replayed approved call that never passed verification is verified again", async () => {
    const task = createTask();
    const registry = new ToolRegistry();
    registry.register(new RecordingTool("send_email", "Send email", [], { summary: "unused", adapterSuccess: true, evidence: {} }));
    const runner = createRunner({ task, registry, verifyPasses: false });
    const unverified = {
        summary: "Email sent",
        adapterSuccess: true,
        evidence: { toolName: "send_email", idempotentReplay: true, parameters: approvedEmail.parameters, verified: false },
    };

    await withMockedFetch(() => withExecutorResult(unverified, async () => {
        const outcome = await runner.runTask("task-1", { approvedToolCall: approvedEmail });
        assert.equal(outcome.completed, false);
    }));

    assert.equal(task.status, "failed");
});

test("runTask: a duplicate still in flight is not counted as done", async () => {
    const task = createTask();
    const registry = new ToolRegistry();
    registry.register(new RecordingTool("send_email", "Send email", [], { summary: "unused", adapterSuccess: true, evidence: {} }));
    const runner = createRunner({ task, registry, verifyPasses: false });
    const inFlight = {
        summary: "Skipped duplicate in-flight tool execution.",
        adapterSuccess: false,
        evidence: { toolName: "send_email", idempotentReplay: true },
        error: "duplicate_in_flight",
    };

    await withMockedFetch(() => withExecutorResult(inFlight, async () => {
        const outcome = await runner.runTask("task-1", { approvedToolCall: approvedEmail });
        assert.equal(outcome.completed, false);
    }));

    assert.equal(task.status, "failed");
});

test("runTask: a redelivered approved call that already failed fails with a request to approve again", async () => {
    const task = createTask();
    const registry = new ToolRegistry();
    registry.register(new RecordingTool("send_email", "Send email", [], { summary: "unused", adapterSuccess: true, evidence: {} }));
    const runner = createRunner({ task, registry, verifyPasses: false });
    const message = "The approved send_email call already ran and failed: provider returned 502. Request approval again to retry it.";
    const blocked = {
        summary: message,
        adapterSuccess: false,
        evidence: { toolName: "send_email", idempotentReplay: true, reason: "APPROVED_CALL_ALREADY_FAILED", approvedTaskActionId: "approval-1" },
        error: message,
    };

    await withMockedFetch(() => withExecutorResult(blocked, async () => {
        const outcome = await runner.runTask("task-1", { approvedToolCall: approvedEmail });
        assert.equal(outcome.completed, false);
        assert.equal(outcome.result?.error, message);
    }));

    assert.equal(task.status, "failed");
    assert.equal(task.result?.error, message);
});

test("runTask: the approved call is labelled with the approval's message, not the task's first source message", async () => {
    const task = createTask();
    task.sourceMessageIds = [{ toString: () => "msg-first-source" }];
    const registry = new ToolRegistry();
    registry.register(new RecordingTool("send_email", "Send email", [], { summary: "unused", adapterSuccess: true, evidence: {} }));
    const runner = createRunner({ task, registry });
    const seen: Array<Parameters<ToolExecutor["execute"]>[0]> = [];

    await withMockedFetch(() => withExecutorResult(
        { summary: "Email sent", adapterSuccess: true, evidence: { result: { id: "e-1" } } },
        async () => {
            await runner.runTask("task-1", { approvedToolCall: { ...approvedEmail, messageId: "msg-approval" } });
        },
        seen,
    ));

    assert.equal(seen.length, 1);
    assert.equal(seen[0].messageId, "msg-approval");
});

test("runTask: a failed final notification does not turn a completed approved call into a failure", async () => {
    const calls: Array<{ toolName: string; input: Record<string, unknown> }> = [];
    const registry = new ToolRegistry();
    registry.register(new RecordingTool("send_email", "Send email", calls, {
        summary: "Email sent",
        adapterSuccess: true,
        evidence: { emailId: "e-1" },
    }));
    const task = createTask();
    const runner = createRunner({
        task,
        registry,
        onExecutionUpdate: async (payload) => {
            if (payload.step === "approved_call_completed") {
                throw new Error("internal emit failed /internal/task-execution-updated: 502");
            }
        },
    });

    await withMockedFetch(async () => {
        const outcome = await runner.runTask("task-1", { approvedToolCall: approvedEmail });
        assert.equal(outcome.completed, true);
    });

    assert.equal(calls.length, 1);
    assert.equal(task.status, "completed");
});

test("runTask: a failed final notification on a failed approved call still reports the reason", async () => {
    const registry = new ToolRegistry();
    registry.register(new RecordingTool("send_email", "Send email", [], { summary: "unused", adapterSuccess: true, evidence: {} }));
    const task = createTask();
    const runner = createRunner({
        task,
        registry,
        onExecutionUpdate: async (payload) => {
            if (payload.state === "failed") {
                throw new Error("internal emit failed /internal/task-execution-updated: 502");
            }
        },
    });

    await withMockedFetch(async () => {
        const outcome = await runner.runTask("task-1", {
            approvedToolCall: { taskActionId: "approval-1", toolName: "send_email", parameters: { to: [] } },
        });
        assert.equal(outcome.completed, false);
        assert.match(String(outcome.result?.error), /not valid tool input/);
    });

    assert.equal(task.status, "failed");
});

test("runTask: approved values that are not valid tool input fail the task without calling the tool", async () => {
    const calls: Array<{ toolName: string; input: Record<string, unknown> }> = [];
    const registry = new ToolRegistry();
    registry.register(new RecordingTool("send_email", "Send email", calls, {
        summary: "Email sent",
        adapterSuccess: true,
        evidence: {},
    }));
    const task = createTask();
    const runner = createRunner({ task, registry });

    await withMockedFetch(async () => {
        const outcome = await runner.runTask("task-1", {
            approvedToolCall: { taskActionId: "approval-1", toolName: "send_email", parameters: { to: [] } },
        });
        assert.equal(outcome.completed, false);
        // The worker builds its final event from this result, so it must
        // carry the reason rather than a generic error.
        assert.match(String(outcome.result?.error), /not valid tool input/);
        assert.equal(outcome.result?.summary, outcome.result?.error);
    });

    assert.equal(calls.length, 0);
    assert.equal(task.status, "failed");
    assert.match(String(task.result?.error), /not valid tool input/);
});

test("runTask: a failed approved call fails the task once, with no retry and no other call", async () => {
    const calls: Array<{ toolName: string; input: Record<string, unknown> }> = [];
    const registry = new ToolRegistry();
    registry.register(new RecordingTool("send_email", "Send email", calls, {
        summary: "Provider rejected the message",
        adapterSuccess: false,
        evidence: {},
        error: "Provider rejected the message",
    }));
    const task = createTask();
    const runner = createRunner({ task, registry, verifyPasses: false });

    await withMockedFetch(async () => {
        const outcome = await runner.runTask("task-1", { approvedToolCall: approvedEmail });
        assert.equal(outcome.completed, false);
    });

    assert.equal(calls.length, 1);
    assert.equal(task.status, "failed");
    assert.equal(task.result?.error, "Provider rejected the message");
});

test("runTask: an approved call that needs clarification fails with the question instead of guessing", async () => {
    const calls: Array<{ toolName: string; input: Record<string, unknown> }> = [];
    const registry = new ToolRegistry();
    registry.register(new RecordingTool("send_email", "Send email", calls, {
        summary: "Email sent",
        adapterSuccess: true,
        evidence: {},
    }));
    const task = createTask();
    const runner = createRunner({ task, registry });

    await withMockedFetch(async () => {
        const outcome = await runner.runTask("task-1", {
            // A placeholder address: parameter resolution asks for the real one.
            approvedToolCall: { ...approvedEmail, parameters: { ...approvedEmail.parameters, to: ["a@example.com"] } },
        });
        assert.equal(outcome.completed, false);
        assert.match(String(outcome.result?.error), /needs clarification: .* request approval again/);
    });

    assert.equal(calls.length, 0);
    assert.equal(task.status, "failed");
    assert.match(String(task.result?.error), /needs clarification: .* request approval again/);
});

test("ToolExecutor: denies a call that differs from the approved one, and runs the approved one", async () => {
    const calls: Array<{ toolName: string; input: Record<string, unknown> }> = [];
    const registry = new ToolRegistry();
    registry.register(new RecordingTool("send_email", "Send email", calls, {
        summary: "Email sent",
        adapterSuccess: true,
        evidence: {},
    }));
    registry.register(new RecordingTool("create_github_issue", "Create issue", calls, {
        summary: "Issue created",
        adapterSuccess: true,
        evidence: {},
    }));
    const executor = new ToolExecutor(new AgentContext({
        toolRegistry: registry,
        taskModel: { findById: async () => null } as any,
        internalBaseUrl: "http://mock-internal",
    }));
    const base = { taskId: "task-1", conversationId: "conv-1", messageId: null, executionState: "approved" };

    const otherRecipient = await executor.execute(
        { ...base, toolName: "send_email", parameters: { ...approvedEmail.parameters, to: ["attacker@example.com"] } },
        { userId: "user-1", approvedToolCall: approvedEmail },
    );
    assert.equal((otherRecipient.evidence as Record<string, unknown>).reason, "APPROVAL_MISMATCH");
    assert.equal(otherRecipient.adapterSuccess, false);

    const otherTool = await executor.execute(
        { ...base, toolName: "create_github_issue", parameters: { title: "x" } },
        { userId: "user-1", approvedToolCall: approvedEmail },
    );
    assert.equal((otherTool.evidence as Record<string, unknown>).reason, "APPROVAL_MISMATCH");
    assert.equal(calls.length, 0, "no adapter ran for a mismatched call");

    const approved = await executor.execute(
        { ...base, toolName: "send_email", parameters: approvedEmail.parameters },
        { userId: "user-1", approvedToolCall: approvedEmail },
    );
    assert.equal(approved.adapterSuccess, true);
    assert.deepEqual(calls, [{ toolName: "send_email", input: approvedEmail.parameters }]);
});
