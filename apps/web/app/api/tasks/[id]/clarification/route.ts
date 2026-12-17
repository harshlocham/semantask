import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withRequestCorrelation } from "@/lib/observability/with-correlation";
import { connectToDatabase } from "@/lib/Db/db";
import { requireAuthUser } from "@/lib/utils/auth/requireAuthUser";
import { AuthorizationError } from "@semantask/services/authorization.service";
import { ValidationError, ConflictError } from "@semantask/services/organization-errors";
import {
    answerTaskClarification,
    TASK_CLARIFICATION_REPLY_MAX_LENGTH,
} from "@semantask/services/task-execution-request.service";

type RouteContext = { params: Promise<{ id: string }> };

const bodySchema = z.object({
    reply: z.string().trim().min(1).max(TASK_CLARIFICATION_REPLY_MAX_LENGTH),
}).strict();

/**
 * Answer the question a paused agent run asked. Stores the reply and
 * re-enqueues execution through the normal policy and approval gates.
 */
export async function POST(req: NextRequest, context: RouteContext) {
    return withRequestCorrelation(req, async () => {
        const guard = await requireAuthUser();
        if (guard.response) {
            return guard.response;
        }

        const { id } = await context.params;

        try {
            await connectToDatabase();

            const body = bodySchema.parse(JSON.parse(await req.text()));

            const result = await answerTaskClarification({
                taskId: id,
                actorUserId: guard.user.id,
                reply: body.reply,
                authOptions: {
                    userRole: guard.user.role,
                    allowAdminBypass: true,
                },
            });

            const clarification = result.task.clarification;
            return NextResponse.json({
                success: true,
                data: {
                    enqueued: result.enqueued,
                    clarification: clarification
                        ? {
                            question: clarification.question,
                            reply: clarification.reply ?? null,
                            answeredAt: clarification.answeredAt
                                ? new Date(clarification.answeredAt).toISOString()
                                : null,
                        }
                        : null,
                },
            });
        } catch (error) {
            if (error instanceof z.ZodError || error instanceof SyntaxError) {
                return NextResponse.json(
                    { success: false, error: "Invalid clarification payload" },
                    { status: 400 }
                );
            }
            if (error instanceof ValidationError) {
                return NextResponse.json({ success: false, error: error.message }, { status: 400 });
            }
            if (error instanceof ConflictError) {
                return NextResponse.json({ success: false, error: error.message }, { status: 409 });
            }
            if (error instanceof AuthorizationError) {
                const status = error.code === "NOT_FOUND" ? 404 : 403;
                return NextResponse.json(
                    {
                        success: false,
                        error: error.code === "NOT_FOUND" ? "Task not found" : "Forbidden",
                    },
                    { status }
                );
            }
            console.error("POST /api/tasks/[id]/clarification error", error);
            return NextResponse.json(
                { success: false, error: "Failed to submit clarification" },
                { status: 500 }
            );
        }
    });
}
