import {
  AmsId,
  AmsText,
  type AmsCommand,
  type AmsRecord,
} from "@openams/contracts";
import {
  accountOf,
  accountScope,
  AmsError,
  numberLink,
  onAccounts,
  recordLinks,
  type AmsRepository,
  type AmsTransaction,
  type RecordLink,
} from "./repository.js";

type Policy = AmsRecord<"policies">;
type Renewal = AmsRecord<"renewals">;

/** What was read of an account, and its epoch then: any later save on it moves that. */
interface Read {
  /** The primary account and those merged into it. */
  scope: string[];
  epoch: number;
  /** Archived ones included. */
  renewals: Renewal[];
  /** Policies by the link they were looked up with. */
  terms: Map<RecordLink, Policy[]>;
}
interface Wanted {
  accountId: string;
  links?: RecordLink[];
}
/** A change needs an account that was not read, or that was saved since. */
class ReadFirst extends Error implements Wanted {
  constructor(
    readonly accountId: string,
    readonly links: RecordLink[] = [],
  ) {
    super("Read this account's renewals before the change.");
  }
}
const ACCOUNTS_AT_ONCE = 30;
/** Above the accounts one change can name. Past the first ones, someone else saved. */
const MOST_TURNS = 60;

/**
 * Changes that are sure to need an account's renewals, so they are read first. It only
 * saves a turn: a change that isn't listed asks for what it needs.
 */
const NEED_RENEWALS: ReadonlySet<AmsCommand["action"]> = new Set([
  "policy.add",
  "policy.issue",
  "policy.issueMany",
  "policy.renew",
  "policy.correct",
  "policy.void",
  "policy.cancel",
  "policy.reinstate",
  "policy.nonrenew",
  "policy.withdrawNonrenewal",
  "policy.service",
  "opportunity.sell",
  "renewal.review",
]);

/** Where the next term of a policy can be found, linked to it or under its number. */
export const nextTermLinks = ({ id, data }: Policy): RecordLink[] => [
  `previous:${id}`,
  numberLink(data.number),
];
/** Policies by everything they can be looked up with. */
export function byLink(policies: Policy[]) {
  const found = new Map<RecordLink, Policy[]>();
  for (const policy of policies)
    for (const link of recordLinks(policy)) {
      const same = found.get(link);
      if (same) same.push(policy);
      else found.set(link, [policy]);
    }
  return found;
}

/**
 * The renewals of the accounts a change is about, and the terms that may already renew its
 * policies. A transaction can't search, so they are read before it. When something is
 * missing, or the account was saved in between, the change starts over with the account as
 * it is by then. Two people, or a person and the scheduled run, never work from an old list.
 */
export class AccountRenewals {
  private accounts = new Map<string, Read>();
  constructor(
    private repository: AmsRepository,
    private tenant: string,
  ) {}

  /** Reads many accounts together. One that can't be used is left for the change to refuse. */
  async read(wanted: Wanted[]) {
    const { repository, tenant } = this;
    const ids = [...new Set(wanted.map(({ accountId }) => accountId))];
    const scopes = await Promise.all(
      ids.map((id) =>
        accountScope(repository, tenant, id).catch((error: unknown) => {
          if (error instanceof AmsError) return null;
          throw error;
        }),
      ),
    );
    const asked = new Map<string, { scope: string[]; links: Set<RecordLink> }>();
    for (const { accountId, links = [] } of wanted) {
      const known = this.accounts.get(accountId)?.terms.keys() ?? [];
      // It may be part of another account by now.
      this.accounts.delete(accountId);
      const scope = scopes[ids.indexOf(accountId)];
      if (!scope) continue;
      const one = asked.get(scope[0]) ?? { scope, links: new Set() };
      for (const link of [...known, ...links]) one.links.add(link);
      asked.set(scope[0], one);
    }
    if (!asked.size) return;
    // Epochs come first. What is saved while the rest is read then shows as a later one.
    const roots = [...asked.keys()];
    const epochs = await repository.transact(tenant, (tx) =>
      Promise.all(roots.map((id) => tx.accountEpoch(id))),
    );
    const all = [...asked.values()];
    const links = [...new Set(all.flatMap((one) => [...one.links]))];
    const accounts = all.flatMap(({ scope }) => scope);
    const pages: Promise<Renewal[]>[] = [];
    for (let at = 0; at < accounts.length; at += ACCOUNTS_AT_ONCE)
      pages.push(
        onAccounts(
          repository,
          tenant,
          "renewals",
          accounts.slice(at, at + ACCOUNTS_AT_ONCE),
          "true",
        ),
      );
    const [terms, renewals] = await Promise.all([
      links.length ? repository.linked(tenant, "policies", links) : [],
      Promise.all(pages),
    ]);
    const found = byLink(terms);
    const listed = new Map<string, Renewal[]>();
    for (const renewal of renewals.flat()) {
      const same = listed.get(renewal.data.accountId);
      if (same) same.push(renewal);
      else listed.set(renewal.data.accountId, [renewal]);
    }
    for (const [at, root] of roots.entries()) {
      const { scope, links } = asked.get(root)!;
      // Those merged into it are read as part of it.
      for (const id of scope) this.accounts.delete(id);
      this.accounts.set(root, {
        scope,
        epoch: epochs[at],
        renewals: scope.flatMap((id) => listed.get(id) ?? []),
        terms: new Map([...links].map((link) => [link, found.get(link) ?? []])),
      });
    }
  }

  /** Reads what a command is about to need, as far as it is valid. */
  async expect({ kind, action, recordId, data }: AmsCommand) {
    const planned =
      kind === "renewals" &&
      (action === "create" || (action === "update" && "policyIds" in data));
    if (!planned && !NEED_RENEWALS.has(action)) return;
    const { repository, tenant } = this;
    const get = (id: unknown) =>
      AmsId.safeParse(id).success
        ? repository.get(tenant, kind, String(id))
        : null;
    if (action === "policy.issueMany") {
      const chosen = Array.isArray(data.policies) ? data.policies : [];
      const policies = await Promise.all(
        chosen.slice(0, 50).map((item) => get((item as { id?: unknown })?.id)),
      );
      return this.read(
        policies.flatMap((policy) =>
          policy?.kind === "policies" ? [wantedFor(policy as Policy)] : [],
        ),
      );
    }
    const record = await get(recordId);
    // The terms before and after a policy can be under the number it has or gets.
    const number = AmsText.safeParse(data.number);
    const links = [
      ...(record?.kind === "policies" ? nextTermLinks(record as Policy) : []),
      ...(number.success ? [numberLink(number.data)] : []),
    ];
    // A correction can move the policy to another account.
    const accounts = [record && accountOf(record), data.accountId];
    return this.read(
      accounts.flatMap((id) =>
        AmsId.safeParse(id).success ? [{ accountId: String(id), links }] : [],
      ),
    );
  }

  /** The same, for one change about one of these accounts. */
  only(accountId: string) {
    const one = new AccountRenewals(this.repository, this.tenant);
    for (const [root, read] of this.accounts)
      if (read.scope.includes(accountId)) one.accounts.set(root, read);
    return one;
  }

  /** Saves a change, reading in between what it turns out to need. */
  async settle<T>(save: () => Promise<T>): Promise<T> {
    for (let turn = 1; ; turn++)
      try {
        return await save();
      } catch (error) {
        if (!(error instanceof ReadFirst)) throw error;
        if (turn === MOST_TURNS)
          throw new AmsError(
            409,
            "account_changed",
            "Something else on this account was saved at the same moment. Try again.",
          );
        await this.read([error]);
      }
  }

  /** Nothing read so far is out of date in this transaction, and this account was read. */
  private async current(tx: AmsTransaction, accountId: string) {
    await Promise.all(
      [...this.accounts].map(async ([root, { epoch }]) => {
        if ((await tx.accountEpoch(root)) !== epoch) throw new ReadFirst(root);
      }),
    );
    const account = this.accounts.get(accountId);
    if (!account) throw new ReadFirst(accountId);
    return account;
  }
  /** The renewals of this primary account and of the others this change is about. */
  async renewals(tx: AmsTransaction, accountId: string) {
    await this.current(tx, accountId);
    return [...this.accounts.values()].flatMap(({ renewals }) => renewals);
  }
  /** Policies found by the links of one policy on this account, drafts included. */
  async terms(tx: AmsTransaction, accountId: string, links: RecordLink[]) {
    const { terms } = await this.current(tx, accountId);
    if (links.some((link) => !terms.has(link)))
      throw new ReadFirst(accountId, links);
    return [...new Set(links.flatMap((link) => terms.get(link)!))];
  }
}
/** The account of a policy and where its next term would be. */
export const wantedFor = (policy: Policy): Wanted => ({
  accountId: policy.data.accountId,
  links: nextTermLinks(policy),
});
