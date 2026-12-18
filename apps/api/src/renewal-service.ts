import type { RequestHandler } from "express";
import type { AmsMember } from "@openams/contracts";
import type { AmsRouterDependencies } from "./routes.js";

/** Only installed behind a verified deployment service identity. No desktop-supplied key. */
export function renewalService(deps: {
  members: (tenant: string) => Promise<AmsMember[]>;
  permitted: (tenant: string, member: AmsMember) => Promise<boolean>;
  repository: AmsRouterDependencies["repository"];
}): RequestHandler {
  return async (req, res, next) => {
    const refuse = () => {
      res.status(403).json({ error: "renewal_access_denied" });
    };
    try {
      const tenant = req.get("x-renewal-agency") || "";
      const email = decodeURIComponent(req.get("x-renewal-member") || "")
        .trim()
        .toLowerCase();
      if (
        !/^[A-Za-z0-9_-]{1,128}$/.test(tenant) ||
        !email ||
        req.body?.method !== "tools/call"
      )
        return refuse();
      const members = await deps.members(tenant);
      if (members.length >= 1000) return refuse();
      const matches = members.filter(
        (m) => m.active && m.email?.trim().toLowerCase() === email,
      );
      const member = matches[0];
      if (
        matches.length !== 1 ||
        !member ||
        !["admin", "manager"].includes(member.role) ||
        !(await deps.permitted(tenant, member))
      )
        return refuse();
      const { name, arguments: a } = req.body.params || {};
      if (!a || typeof a !== "object" || Array.isArray(a)) return refuse();
      if (name === "list_records") {
        if (!["accounts", "opportunities", "tasks"].includes(a.kind))
          return refuse();
        if (
          a.kind === "tasks" &&
          (a.ownerId !== member.id ||
            a.query !== "Shop renewal" ||
            a.status !== "open")
        )
          return refuse();
      } else if (name === "get_record") {
        if (
          !["accounts", "opportunities", "renewals", "policies"].includes(
            a.kind,
          ) &&
          !(a.kind === "documents" && a.renewalTaskId)
        )
          return refuse();
      } else if (name === "record_action") {
        if (typeof a.id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(a.id))
          return refuse();
        if (a.kind === "tasks" && a.action === "task.complete") {
          const task = await deps.repository().get(tenant, "tasks", a.id);
          if (
            !task ||
            task.archivedAt ||
            task.revision !== 1 ||
            task.version !== a.expectedVersion ||
            task.createdBy !== member.id ||
            task.data.ownerId !== member.id ||
            task.data.title !== "Shop renewal" ||
            !task.data.renewalId ||
            !task.data.policyId
          )
            return refuse();
        } else if (
          a.kind === "opportunities" &&
          a.action === "opportunity.market" &&
          ["submission", "quoted"].includes(a.data?.type)
        ) {
          const deal = await deps
            .repository()
            .get(tenant, "opportunities", a.id);
          if (
            !deal?.data.renewal ||
            deal.archivedAt ||
            deal.version !== a.expectedVersion ||
            deal.data.closedAt ||
            deal.data.binding
          )
            return refuse();
          const market = deal.data.markets.find(
            (m) => m.id === a.data.marketId,
          );
          if (
            !market ||
            market.status !==
              (a.data.type === "submission" ? "planned" : "submitted")
          )
            return refuse();
        } else return refuse();
      } else if (name !== "whoami") return refuse();
      res.locals.amsActor = {
        tenantId: tenant,
        userId: member.id,
        name: member.name + " via renewal service",
        role: member.role,
      };
      res.locals.amsAccessKey = {
        id: "renewal:" + tenant + ":" + member.id,
        name: "Renewal service",
        scope: "write",
      };
      next();
    } catch {
      refuse();
    }
  };
}
