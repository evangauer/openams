// A workspace tab asserts which agency it is displaying. The API still selects the
// agency from verified membership, and can refuse a stale tab after a cookie change.
const WORKSPACE_HEADER = "X-OpenAMS-Workspace";
export const TENANT_CHANGED_KEY = "openams.tenantChanged";
let displayedTenant: string | null = null;

export function setWorkspaceTenant(tenantId: string | null) {
  displayedTenant = tenantId;
}

export function workspaceHeaders(headers?: HeadersInit) {
  const result = new Headers(headers);
  if (displayedTenant) result.set(WORKSPACE_HEADER, displayedTenant);
  return result;
}

export function announceTenantChanged() {
  try {
    localStorage.setItem(TENANT_CHANGED_KEY, crypto.randomUUID());
  } catch {
    // Requests from a stale tab still carry that tab's expected tenant.
  }
}
