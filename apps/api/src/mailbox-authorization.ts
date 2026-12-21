import type { AmsActor } from "@openams/contracts";
import type { MailboxCredentials, MailboxVault } from "./mailbox-credentials.js";
import type { MailboxOAuth, MailboxPurpose } from "./mailbox-oauth.js";
import type { MailboxProvider } from "./mailbox-providers.js";
import type { MailboxStore } from "./mailbox-store.js";
import { AmsError, digest } from "./repository.js";

type Dependencies = {
  store: MailboxStore;
  vault?: MailboxVault;
  oauth?: Pick<MailboxOAuth, "configured" | "begin" | "exchange" | "refresh">;
};
const invalidCallback = () =>
  new AmsError(
    400,
    "mailbox_authorization_invalid",
    "This mailbox authorization expired or belongs to another session. Start connecting again.",
  );
function callbackState(query: string) {
  const parameters = new URLSearchParams(query),
    state = parameters.get("state");
  if (
    query.length > 20_000 ||
    !state ||
    !/^[A-Za-z0-9_-]{32,200}$/.test(state) ||
    parameters.getAll("state").length !== 1 ||
    parameters.getAll("code").length > 1 ||
    parameters.getAll("error").length > 1
  )
    throw invalidCallback();
  return { parameters, state };
}

export async function startAuthorization(
  deps: Dependencies,
  actor: AmsActor,
  provider: MailboxProvider,
  purpose: MailboxPurpose,
  now: Date,
) {
  if (!deps.oauth?.configured(provider) || !deps.vault)
    throw new AmsError(
      503,
      "mailbox_not_configured",
      "This mailbox provider has not been configured for this deployment.",
    );
  const start = await deps.oauth.begin(provider, purpose);
  const id = digest({ state: start.state });
  await deps.store.commit(actor.tenantId, [
    {
      kind: "authorizations",
      expectedRevision: null,
      value: {
        id,
        revision: 1,
        provider,
        purpose,
        actorId: actor.userId,
        createdAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 10 * 60_000).toISOString(),
        verifier: deps.vault.seal(
          { tenantId: actor.tenantId, id, provider, purpose: "authorization" },
          start.verifier,
        ),
        consumed: false,
      },
    },
  ]);
  return { authorizationUrl: start.url };
}

/** Both kinds return to one registered address, so the saved request says which it was. */
export async function authorizationPurpose(
  store: MailboxStore,
  actor: AmsActor,
  query: string,
): Promise<MailboxPurpose> {
  const saved = await store.get(
    actor.tenantId,
    "authorizations",
    digest({ state: callbackState(query).state }),
  );
  return saved?.purpose ?? "read";
}

export async function redeemAuthorization(
  deps: Dependencies,
  actor: AmsActor,
  provider: MailboxProvider,
  query: string,
  purpose: MailboxPurpose,
  now: Date,
): Promise<MailboxCredentials> {
  if (!deps.oauth?.configured(provider) || !deps.vault) throw invalidCallback();
  const { parameters, state } = callbackState(query);
  const authorization = await deps.store.get(
    actor.tenantId,
    "authorizations",
    digest({ state }),
  );
  if (
    !authorization ||
    authorization.actorId !== actor.userId ||
    authorization.provider !== provider ||
    (authorization.purpose ?? "read") !== purpose ||
    authorization.consumed ||
    Date.parse(authorization.expiresAt) <= now.getTime()
  )
    throw invalidCallback();
  const verifier = deps.vault.open(
    {
      tenantId: actor.tenantId,
      id: authorization.id,
      provider,
      purpose: "authorization",
    },
    authorization.verifier,
  );
  // Consume before contacting the provider. A lost authorization response requires a new consent flow.
  await deps.store.commit(actor.tenantId, [
    {
      kind: "authorizations",
      expectedRevision: authorization.revision,
      value: {
        ...authorization,
        revision: authorization.revision + 1,
        consumed: true,
      },
    },
  ]);
  return deps.oauth.exchange(provider, parameters, state, verifier, purpose);
}
