// The tools an access key can call on the MCP endpoint (mcp.ts, docs/access-keys.md).
//
// Each tool runs the same code as the workspace, as the person the key acts as: the same
// role checks, the same command service and the same reviewed import. Nothing here reads
// or writes records another way. Tools marked `write` need a `write` key.
import { fileHash } from "./files.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  AMS_DATA_SCHEMAS,
  AMS_KINDS,
  AmsId,
  AmsListSchema,
  amsCanRead,
  amsCanWrite,
  type AmsActor,
} from "@openams/contracts";
import { accountScope, AmsError } from "./repository.js";
import { applyImport, planImport } from "./import.js";
import { parseAms, type AmsService } from "./service.js";
import type { AmsRouterDependencies } from "./routes.js";
import type { AccessKeyUse } from "./access-keys.js";

export interface McpToolContext {
  actor: AmsActor;
  key: AccessKeyUse;
}
export interface McpTool {
  name: string;
  title: string;
  description: string;
  /** Changes records: needs a `write` key and counts as one of the agency's changes. */
  write: boolean;
  /** Replaces what was there instead of only adding (the client is told). */
  overwrites?: boolean;
  inputSchema: Record<string, unknown>;
  run(args: unknown, context: McpToolContext): Promise<unknown>;
}
export interface McpToolSupport {
  service: () => AmsService;
  /** One import step per agency at a time (routes.ts). */
  guardedImport: <T>(actor: AmsActor, work: () => Promise<T>) => Promise<T>;
}
/**
 * What a key may add and change: everyday data entry. Every other record type is read
 * here and changed in the workspace, where a person reviews it (docs/access-keys.md).
 */
export const MCP_WRITABLE_KINDS = [
  "accounts",
  "contacts",
  "exposures",
  "policies",
  "opportunities",
  "tasks",
  "notes",
] as const;
/** Everyday changes only. Other actions stay in the workspace. */
export const MCP_RECORD_ACTIONS = [
  "archive",
  "restore",
  "task.complete",
  "task.reopen",
  "opportunity.close",
  "opportunity.market",
] as const;

const kind = z
  .enum(AMS_KINDS)
  .describe(
    "Record type, for example accounts, contacts, policies, opportunities, renewals, tasks or notes.",
  );
const writableKind = z
  .enum(MCP_WRITABLE_KINDS)
  .describe(
    "Record type. A key can add and change these; other record types are changed in the workspace.",
  );
const version = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .describe(
    "The record's current `version`, from get_record or list_records. A stale version is refused, so a change someone else made is never overwritten.",
  );
const reason = z
  .string()
  .trim()
  .max(2000)
  .default("")
  .describe("Why, in a sentence. Kept in the agency's history.");
const commandId = z
  .string()
  .uuid()
  .optional()
  .describe(
    "Optional. Send the same UUID again to retry safely: a repeat returns the first result instead of making the change twice.",
  );
const fields = z.record(z.string(), z.unknown());
const importRows = {
  source: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe(
      "A stable name for where the rows come from, for example the previous system. Reusing it makes a repeated import skip rows already brought in.",
    ),
  kind: z.enum([
    "accounts",
    "policies",
    "contacts",
    "exposures",
    "notes",
    "tasks",
  ]),
  rows: z
    .array(fields)
    .min(1)
    .max(250)
    .describe(
      "Up to 250 rows. Accounts need `externalId`, their stable id in the source. Every other kind needs `accountExternalId` naming an account already imported from the same source; contacts, exposures, notes and tasks also need their own `externalId`. Other fields are the record's fields (see describe_kind).",
    ),
};

function tool<Args>(definition: {
  name: string;
  title: string;
  description: string;
  write: boolean;
  overwrites?: boolean;
  input: z.ZodType<Args, unknown>;
  run(args: Args, context: McpToolContext): Promise<unknown>;
}): McpTool {
  const { input, run, ...rest } = definition;
  return {
    ...rest,
    inputSchema: z.toJSONSchema(input, { io: "input" }) as Record<
      string,
      unknown
    >,
    // Arguments the schema refuses come back as a tool error naming the field.
    run: (args, context) => run(parseAms(input, args ?? {}), context),
  };
}
const readable = (actor: AmsActor, wanted: (typeof AMS_KINDS)[number]) => {
  if (!amsCanRead(actor.role, wanted))
    throw new AmsError(
      403,
      "permission_denied",
      "Your role cannot read these records.",
    );
};

export function mcpTools(
  deps: AmsRouterDependencies,
  support: McpToolSupport,
): McpTool[] {
  const repository = () => deps.repository();
  const changed = async (actor: AmsActor, command: Record<string, unknown>) => {
    const result = await support.service().execute(actor, command);
    return { records: result.records, replayed: Boolean(result.replayed) };
  };
  return [
    tool({
      name: "whoami",
      title: "Agency and access",
      description:
        "Start here. Returns the agency, the team member this key acts as and their role, what the key may read and change, today's date in the agency's time zone, and the team (use these ids for owners and producers).",
      write: false,
      input: z.object({}).strict(),
      async run(_args, { actor, key }) {
        const [setup, members, workspaceName] = await Promise.all([
          repository().get(actor.tenantId, "workspace", "agency"),
          deps.members(actor.tenantId),
          deps.workspaceName(actor.tenantId),
        ]);
        const timeZone =
          setup?.data.timeZone ??
          (await (
            deps.timeZone?.(actor.tenantId) ?? Promise.resolve("UTC")
          ).catch(() => "UTC"));
        const member = members.find((m) => m.id === actor.userId);
        return {
          agency: setup?.data.name ?? workspaceName,
          actingAs: {
            id: actor.userId,
            name: member?.name ?? actor.name,
            role: actor.role,
          },
          key: { name: key.name, scope: key.scope },
          timeZone,
          today: new Intl.DateTimeFormat("en-CA", { timeZone }).format(
            new Date(),
          ),
          readableKinds: AMS_KINDS.filter((k) => amsCanRead(actor.role, k)),
          writableKinds:
            key.scope === "write"
              ? MCP_WRITABLE_KINDS.filter((k) => amsCanWrite(actor.role, k))
              : [],
          team: members
            .filter((m) => m.active)
            .map((m) => ({ id: m.id, name: m.name, role: m.role })),
        };
      },
    }),
    tool({
      name: "describe_kind",
      title: "Fields of a record type",
      description:
        "Returns the fields of one record type as JSON Schema: names, types, allowed values and defaults. Call it before create_record or update_record. Money is whole cents; dates are YYYY-MM-DD.",
      write: false,
      input: z.object({ kind }).strict(),
      async run(args, { actor, key }) {
        return {
          kind: args.kind,
          canRead: amsCanRead(actor.role, args.kind),
          canWrite:
            key.scope === "write" &&
            (MCP_WRITABLE_KINDS as readonly string[]).includes(args.kind) &&
            amsCanWrite(actor.role, args.kind),
          fields: z.toJSONSchema(AMS_DATA_SCHEMAS[args.kind], {
            io: "input",
            unrepresentable: "any",
          }),
        };
      },
    }),
    tool({
      name: "list_records",
      title: "Find records",
      description:
        "Lists records of one type, a page at a time. Narrow with `query` (text anywhere in the record), `accountId` (everything on one account), `status` or `ownerId`. When `nextCursor` is not null, pass it as `cursor` with the same filters for the next page.",
      write: false,
      input: z
        .object({
          kind,
          query: z.string().trim().max(200).optional(),
          accountId: AmsId.optional(),
          status: z
            .string()
            .max(40)
            .optional()
            .describe("Exact status, or stage for opportunities and renewals."),
          ownerId: AmsId.optional().describe(
            "A team member id: the record's owner, service owner or producer.",
          ),
          includeArchived: z.boolean().default(false),
          limit: z.number().int().min(1).max(100).default(25),
          cursor: z.string().max(500).optional(),
        })
        .strict(),
      async run({ kind: wanted, includeArchived, ...filters }, { actor }) {
        readable(actor, wanted);
        const options = parseAms(AmsListSchema, {
          ...filters,
          includeArchived: includeArchived ? "true" : "false",
        });
        const accountIds = options.accountId
          ? await accountScope(repository(), actor.tenantId, options.accountId)
          : undefined;
        return repository().list(actor.tenantId, wanted, {
          ...options,
          ...(accountIds ? { accountIds } : {}),
        });
      },
    }),
    tool({
      name: "get_record",
      title: "Read one record",
      description:
        "Returns one record by type and id, with its current `version` (needed to change it).",
      write: false,
      input: z
        .object({ kind, id: AmsId, renewalTaskId: AmsId.optional() })
        .strict(),
      async run(args, { actor, key }) {
        readable(actor, args.kind);
        const record = await repository().get(
          actor.tenantId,
          args.kind,
          args.id,
        );
        if (!record) throw new AmsError(404, "not_found", "Record not found.");
        if (args.renewalTaskId) {
          readable(actor, "tasks");
          const task = await repository().get(
            actor.tenantId,
            "tasks",
            args.renewalTaskId,
          );
          const doc =
            args.kind === "documents"
              ? await repository().get(actor.tenantId, "documents", args.id)
              : null;
          if (
            key.scope !== "write" ||
            !task ||
            task.data.importOrigin ||
            task.archivedAt ||
            task.revision !== 1 ||
            task.createdBy !== actor.userId ||
            task.data.ownerId !== actor.userId ||
            task.data.status !== "open" ||
            !task.data.renewalId ||
            task.data.title !== "Shop renewal" ||
            !task.data.policyId ||
            !doc ||
            doc.archivedAt ||
            doc.data.policyId !== task.data.policyId ||
            doc.data.accountId !== task.data.accountId ||
            !task.data.description.endsWith(
              "\nDocument " + doc.id + " " + doc.version,
            ) ||
            doc.data.bytes > 10 * 1024 * 1024 ||
            !doc.data.storageKey.startsWith(
              "ams-documents/" + actor.tenantId + "/",
            )
          )
            throw new AmsError(
              403,
              "renewal_document",
              "Select the current policy document on your own open renewal request.",
            );
          const bytes = await deps.files.get(doc.data.storageKey);
          if (
            bytes.length !== doc.data.bytes ||
            fileHash(bytes) !== doc.data.sha256
          )
            throw new AmsError(
              409,
              "document_integrity_failure",
              "The stored document changed.",
            );
          return { record: doc, content: bytes.toString("base64") };
        }
        return { record };
      },
    }),
    tool({
      name: "validate_import",
      title: "Check rows before importing",
      description:
        "A dry run that saves nothing. Checks up to 250 rows and reports, row by row, which are ready, which already exist and which have errors, with a `fingerprint` for apply_import. Imported policies begin as drafts. Show the result and wait for explicit human approval of this exact batch before applying.",
      write: false,
      input: z.object(importRows).strict(),
      run: (args, { actor }) =>
        support.guardedImport(actor, () =>
          planImport(actor, args, repository()),
        ),
    }),
    tool({
      name: "apply_import",
      title: "Import checked rows",
      description:
        "Only after the person approves this batch, import exactly the rows validate_import checked: send the same `source`, `kind` and `rows` with its `fingerprint`. Refused if any row has an error or the rows changed. Rows already imported are kept as they are, so a retry is safe.",
      write: true,
      input: z
        .object({
          ...importRows,
          fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
        })
        .strict(),
      run: ({ fingerprint, ...input }, { actor }) =>
        support.guardedImport(actor, () =>
          applyImport(
            actor,
            input,
            repository(),
            support.service(),
            fingerprint,
          ),
        ),
    }),
    tool({
      name: "create_record",
      title: "Create a record",
      description:
        "Creates one account, contact, exposure, policy, opportunity, task or note. Call describe_kind first for the fields. Record only what the person or their documents state; leave out what is unknown. Policies are created as drafts. Other record types are created in the workspace.",
      write: true,
      input: z
        .object({ kind: writableKind, data: fields, reason, commandId })
        .strict(),
      run: (args, { actor }) => {
        if (
          args.kind === "tasks" &&
          String(args.data.title).trim() === "Shop renewal"
        )
          throw new AmsError(
            403,
            "workspace_request",
            "Start renewal shopping from the workspace.",
          );
        return changed(actor, {
          id: args.commandId ?? randomUUID(),
          action: "create",
          kind: args.kind,
          data: args.data,
          reason: args.reason,
        });
      },
    }),
    tool({
      name: "update_record",
      title: "Change a record",
      description:
        "Changes fields of one record. Send only the fields to change in `data`; the rest stay as they are. Earlier versions are kept in the record's history. Status changes that have their own workflow (issuing a policy, closing an opportunity, completing a task) are refused here.",
      write: true,
      overwrites: true,
      input: z
        .object({
          kind: writableKind,
          id: AmsId,
          expectedVersion: version,
          data: fields,
          reason,
          commandId,
        })
        .strict(),
      run: (args, { actor }) =>
        changed(actor, {
          id: args.commandId ?? randomUUID(),
          action: "update",
          kind: args.kind,
          recordId: args.id,
          expectedVersion: args.expectedVersion,
          data: args.data,
          reason: args.reason,
        }),
    }),
    tool({
      name: "record_action",
      title: "Complete, close, archive or restore",
      description: [
        "Runs one everyday action on a record:",
        "- opportunity.market (kind opportunities) records confirmed submission or quoted activity for a market. Use the current record version.",
        "- task.complete (kind tasks): no data. task.reopen: needs a reason.",
        '- opportunity.close (kind opportunities): needs a reason (why it was won or lost) and data {"stage":"won","policyId":"…"} or {"stage":"lost","followUp":F}, where F is {"mode":"expiration","nextExpiration":"YYYY-MM-DD","leadDays":1-365}, {"mode":"manual","dueDate":"YYYY-MM-DD"} or {"mode":"do_not_contact"}.',
        "- archive and restore (kind accounts, contacts, exposures, tasks or notes): need a reason.",
        "Issuing, endorsing, cancelling and renewing policies, certificates, invoices and payments are done in the workspace.",
      ].join("\n"),
      write: true,
      overwrites: true,
      input: z
        .object({
          action: z.enum(MCP_RECORD_ACTIONS),
          kind: writableKind,
          id: AmsId,
          expectedVersion: version,
          data: fields.default({}),
          reason,
          commandId,
        })
        .strict(),
      run: (args, { actor }) => {
        if (
          args.action === "opportunity.market" &&
          (args.kind !== "opportunities" ||
            !["submission", "quoted"].includes(String(args.data.type)))
        )
          throw new AmsError(
            403,
            "market_action",
            "Only submissions and quotes can be recorded.",
          );
        return changed(actor, {
          id: args.commandId ?? randomUUID(),
          action: args.action,
          kind: args.kind,
          recordId: args.id,
          expectedVersion: args.expectedVersion,
          data: args.data,
          reason: args.reason,
        });
      },
    }),
  ];
}
