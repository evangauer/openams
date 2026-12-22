import { randomUUID } from "node:crypto";
import type { RequestHandler, Response } from "express";
import { AmsCommandSchema, AmsKindSchema } from "@openams/contracts";

// Paths in validation errors can contain arbitrary object keys. Keep only public
// schema names, never a submitted key, value, message, actor or record identifier.
const fields = new Set([
  "name", "email", "phone", "number", "line", "carrier", "accountId", "policyId",
  "effectiveDate", "expirationDate", "premiumCents", "producerId", "ownerId",
  "status", "date", "reason", "kind", "action", "id", "expectedVersion",
  "source", "rows", "fingerprint", "role", "address", "type", "dueDate",
]);
export function validationField(path?: readonly PropertyKey[]): string | undefined {
  const key = path?.[0];
  return typeof key === "string" && fields.has(key) ? key : undefined;
}

const reasons = new Set([
  "invalid_request", "no_changes", "invalid_action", "invalid_policy_state",
  "invalid_premium", "invalid_owner", "invalid_import", "invalid_mapping",
  "stale_record", "permission_denied", "version_required", "record_required",
  "idempotency_conflict", "duplicate_identity", "duplicate_reference", "duplicate_match",
  "overlapping_terms", "date_outside_term", "account_mismatch", "not_found",
  "import_in_progress", "import_changed", "import_invalid", "import_busy", "import_incomplete",
  "already_member", "invitation_expired", "invitation_exists", "invitation_daily_limit",
  "invitation_not_pending", "invitation_withdrawn", "invitation_wrong_email", "invitation_mail_failed",
  "export_in_progress", "export_busy", "export_too_large", "preparation_busy", "record_too_large",
  "rate_limited", "agency_write_limit", "reason_required", "immutable_field",
  "manager_required", "lifecycle_required", "specialized_action_required",
]);

type Operation = "command" | "validate" | "import" | "export" | "invite" | "resend" | "accept"
  | "submission_review" | "submission_prepare" | "certificate_prepare";

// The reference is per HTTP attempt. Never reuse an incoming header or the
// command's idempotency key. Only failures, including partial ones, are logged.
export function requestReference(operation: Operation): RequestHandler {
  return (request, response, next) => {
    const requestId = randomUUID();
    const started = performance.now();
    response.setHeader("X-Request-Id", requestId);
    response.once("finish", () => {
      if (response.statusCode < 400 && !response.locals.failureCode) return;
      const kind = operation === "command" || operation === "validate" ? request.body?.kind
        : operation === "import" ? request.body?.input?.kind : undefined;
      const reason = response.locals.failureCode;
      console.warn(JSON.stringify({
        event: "request_failed", requestId, operation,
        kind: AmsKindSchema.safeParse(kind).data,
        action: operation === "command" ? AmsCommandSchema.shape.action.safeParse(request.body?.action).data : undefined,
        status: response.statusCode,
        code: reasons.has(reason) ? reason : "request_failed",
        field: validationField([response.locals.failureField]),
        rows: response.locals.importCounts,
        durationMs: Math.round(performance.now() - started),
      }));
    });
    next();
  };
}

export function failureReason(response: Response, code: string, field?: string) {
  response.locals.failureCode = code;
  response.locals.failureField = field;
}

// An import can return a successful HTTP response with rejected or unprocessed rows.
export function importFailure(
  response: Response,
  result: { existing: number; errors: number } & (
    { ready: number } | { created: number; totalRows: number; complete: boolean }
  ),
) {
  if ("ready" in result) {
    if (!result.errors) return;
    failureReason(response, "import_invalid");
    response.locals.importCounts = {
      ready: result.ready, existing: result.existing, errors: result.errors,
    };
  } else if (!result.complete) {
    failureReason(response, "import_incomplete");
    response.locals.importCounts = {
      total: result.totalRows, created: result.created, existing: result.existing, errors: result.errors,
    };
  }
}
