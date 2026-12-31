// What an ordinary list leaves out, or says in its own words: whether someone is a client
// or a prospect, a person or a business, an ID for each row, and the ID of the client a
// policy belongs to.
import { accountsById } from "./account-identity-model";
import { checksum } from "./checksum";
import type { ImportKind } from "./import-csv";
import type { AmsRecord, Book } from "./model";
import {
  accountImportNames,
  importNameKey as plain,
  importNameReadings as readings,
} from "@openams/contracts/import-csv";

type Account = AmsRecord<"accounts">;
/** A row's cells, by the field each is for. */
type Cells = Record<string, string>;

/** The five digits. A spreadsheet drops the zero in front of 02139, and some lists add four. */
function zipCode(zip: string) {
  const digits = /^(\d{3,5})(?:-\d{4})?$/.exec(zip.trim());
  return digits ? digits[1].padStart(5, "0") : plain(zip);
}

/** What only a person can say when a list of clients doesn't. */
export type ClientField = "status" | "type";
const words: Record<ClientField, Record<string, RegExp>> = {
  status: {
    active: /^(active|current)$|^((active|current) )?(client|customer|insured)$/,
    prospect: /^(new )?(prospect|lead|suspect)$|^(prospective|potential)( (client|customer))?$|^quoted?$/,
    inactive: /^(inactive|former|past|previous|lost|cancell?ed)( (client|customer|insured))?$/,
  },
  type: {
    person: /^(person|personal( lines)?|pl|individual|household|family|consumer)$/,
    business:
      /^(business|commercial( lines)?|cl|company|corp(orat(e|ion))?|inc|llc|partnership|sole proprietor(ship)?|organi[sz]ation|association|non ?profit)$/,
  },
};
/** What a cell means here, or null for a word this doesn't know. */
export function clientWord(field: ClientField, cell: string) {
  const word = plain(cell);
  return (
    Object.keys(words[field]).find((value) => words[field][value].test(word)) ??
    null
  );
}

const LONGEST = 200;
/**
 * An ID for a row of a list that has none, made from what the row says. The same row always
 * gets the same one, so importing its list again adds nothing twice.
 */
export function madeId(kind: Exclude<ImportKind, "policies">, cells: Cells) {
  const name = cells.name ?? "";
  const said = {
    accounts: [name, zipCode(cells.zip ?? "")],
    contacts: [name],
    exposures: [cells.kind, name, cells.address, cells.description],
    // IDs are in exports that leave out what notes say.
    notes: [cells.occurred_at, String(checksum(cells.body ?? ""))],
    tasks: [cells.due_date, cells.title],
  }[kind];
  // The same follow-up can be due on two terms. Match the API's term key,
  // including punctuation in the policy number and ignoring only case.
  const term = (kind === "tasks" || kind === "notes") && cells.policy_number
    ? JSON.stringify([
        cells.policy_carrier?.toLowerCase(),
        cells.policy_number.toLowerCase(),
        cells.policy_effective_date,
      ])
    : "";
  const id = [
    cells.account_external_id,
    ...said.map((text) => plain(text ?? "") || text),
    term && String(checksum(term)),
  ]
    .filter(Boolean)
    .join(" ");
  return id.length > LONGEST
    ? `${id.slice(0, LONGEST).trim()} ${checksum(id)}`
    : id;
}

/** The sources this agency's clients were imported from, the latest first. */
export function importSources(book: Book | null) {
  const latest = new Map<string, { name: string; at: string }>();
  for (const { data, createdAt: at } of [
    ...(book?.accounts ?? []),
    ...(book?.archivedAccounts ?? []),
  ] as Account[]) {
    // A source is the same one whatever its capitals.
    const source = data.source.toLowerCase();
    if (data.externalId && source && at > (latest.get(source)?.at ?? ""))
      latest.set(source, { name: data.source, at });
  }
  return [...latest.values()]
    .sort((a, b) => b.at.localeCompare(a.at) || a.name.localeCompare(b.name))
    .map(({ name }) => name);
}

/** The words that make a row a sum, and those that can be around them. */
const SUM = /^((sub)?totals?|count|number|end|\d+)$/;
const SUMMED =
  /^(grand|sub|of|all|active|clients?|customers?|accounts?|insureds?|records?|list|report|page)$/;
/** The number of something: "412" or "1,204". */
const COUNT = /^\d{1,3}(,?\d{3})?$/;
/** Whether a row is the end of a list or a page, not a client: "Clients: 412", "Page 1 of 3". */
export function isTotal({ name, address, city, phone, email }: Cells) {
  const said = plain(name).split(" ");
  return (
    said.some((word) => SUM.test(word)) &&
    said.every((word) => SUM.test(word) || SUMMED.test(word)) &&
    // The number itself can be under any heading.
    [address, city, phone, email].every((cell) => !cell || COUNT.test(cell))
  );
}

/** Match repeated names within an ID-less list. A different ZIP distinguishes offices. */
export function earlierRows() {
  const rows = new Map<string, { line: number; zip: string }[]>();
  return (line: number, cells: Cells) => {
    const names = readings(cells.name);
    const zip = zipCode(cells.zip ?? "");
    const same = names
      .flatMap((name) => rows.get(name) ?? [])
      .find(
        (other) =>
          !zip || !other.zip || zip === other.zip,
      );
    if (!same)
      for (const name of names)
        rows.set(name, [...(rows.get(name) ?? []), { line, zip }]);
    return same?.line;
  };
}

/** Collects what comes under each client's name, to tell how many different things that is. */
export function underNames() {
  const under = new Map<string, Set<unknown>>();
  return {
    add: (name: string, value: unknown) => {
      for (const each of readings(name))
        under.set(each, (under.get(each) ?? new Set()).add(value));
    },
    count: (name: string) =>
      Math.max(0, ...readings(name).map((each) => under.get(each)?.size ?? 0)),
  };
}

/** The clients imported from one source, which is where a list's other records belong. */
export interface SourceClients {
  has: (externalId: string) => boolean;
  /** Whether the client with this ID is archived. */
  archived: (externalId: string) => boolean;
  /** The IDs of the source's clients with this name. More than one leaves it open who is meant. */
  named: (name: string, zip?: string) => string[];
  /** The IDs of those who are archived. */
  gone: (name: string, zip?: string) => string[];
  /** Everyone in the agency with this name, whatever their ZIP or source. */
  anyone: (name: string) => Account[];
  /** Everyone with it who is archived. */
  formerly: (name: string) => Account[];
  /** A client with this exact name, including an archived client or one from another source. */
  double: (name: string) => { name: string; archived: boolean } | null;
  /** What the client with this ID is called here, when the name given is somebody else's. */
  otherwise: (externalId: string, name: string) => string | null;
}
export function sourceClients(book: Book, source: string): SourceClients {
  const index = accountsById(book);
  /** The client an account is: itself, or the one it was joined into. */
  const client = (account: Account) =>
    index.get(account.data.consolidation?.targetId ?? "") ?? account;
  /** Every name of an account, and of the one it was joined into. */
  const names = (account: Account) =>
    [account, client(account)].flatMap(({ data }) => accountImportNames(data));
  /**
   * Finds clients by name: the account's, its legal name or its DBA. A ZIP tells two with
   * one name apart, and accounts that were joined are one client.
   */
  const byName = (accounts: Account[], bySourceId = false) => {
    const named = new Map<string, Account[]>();
    for (const account of accounts)
      for (const name of new Set(names(account).flatMap(readings)))
        named.set(name, [...(named.get(name) ?? []), account]);
    return (name: string, zip = "") => {
      const near = zipCode(zip);
      const found = readings(name)
        .flatMap((each) => named.get(each) ?? [])
        .map((account) => ({ account, zip: zipCode(account.data.address.postalCode) }));
      const there = found.filter((each) => near && each.zip === near);
      const clients = new Map<string, Account>();
      for (const { account } of there.length
        ? there
        : found.filter((each) => !near || !each.zip)) {
        // A join unifies the client, but never the IDs used to replay source rows.
        const id = bySourceId ? account.data.externalId : client(account).id;
        if (!clients.has(id) || account.id === id) clients.set(id, account);
      }
      return [...clients.values()];
    };
  };
  const from = ({ data }: Account) =>
    Boolean(data.externalId) &&
    data.source.toLowerCase() === source.trim().toLowerCase();
  // Someone joined into a client who was archived since is archived too.
  const [accounts, closed] = [false, true].map((archived) =>
    [...index.values()].filter((account) => !!client(account).archivedAt === archived),
  );
  const [ours, gone] = [accounts, closed].map((some) => {
    const find = byName(some.filter(from), true);
    return (name: string, zip?: string) => find(name, zip).map(({ data }) => data.externalId);
  });
  const [anyone, formerly] = [accounts, closed].map((some) => byName(some));
  const ids = new Map(
    [...index.values()].filter(from).map((account) => [account.data.externalId, account]),
  );
  return {
    has: (externalId) => ids.has(externalId),
    archived: (externalId) => {
      const account = ids.get(externalId);
      return !!account && !!client(account).archivedAt;
    },
    named: ours,
    gone,
    anyone: (name) => anyone(name),
    formerly: (name) => formerly(name),
    double: (name) => {
      const found = anyone(name)[0] ?? formerly(name)[0];
      if (!found) return null;
      const { data, archivedAt } = client(found);
      const as = readings(name).includes(plain(data.name)) ? "" : `as ${data.name}`;
      const how = [archivedAt ? "archived" : as && "here", as].filter(Boolean).join(" ");
      return { name: how ? `${name} (${how})` : name, archived: !!archivedAt };
    },
    otherwise: (externalId, name) => {
      const account = ids.get(externalId);
      if (!account) return null;
      const owner = client(account);
      const matches = owner.archivedAt ? formerly(name) : anyone(name);
      return matches.some((match) => client(match).id === owner.id) ? null : owner.data.name;
    },
  };
}

/** Says who has this ID when it isn't who the row names. Two systems can both have a 1001. */
export function checkName(clients: SourceClients, id: string, name: string) {
  const other = name && clients.otherwise(id, name);
  return other
    ? `The client with this ID is called ${other} here. If this list is from another system, change “Where this list is from”. If the ID is right, correct the name.`
    : undefined;
}
const byHand =
  "give the row the right one's external record ID (see Edit account), or add this one by hand.";
const twoNamed = `More than one client has this name. If they're the same, join them under Details on the client's page. If not, ${byHand} Don't rename one of them instead: the other would get every policy with this name.`;
const oneArchived = `Two clients have this name, and one of them is archived. If they're the same, restore that one from Accounts and join the two under Details on the client's page. If not, ${byHand}`;
const archived = (what: string) =>
  `The client with this ${what} is archived here. Restore them from Accounts first, or leave the row out.`;
/** Use the same identity rule for the file preview and the saved-record comparison. */
export function resolveClient(clients: SourceClients, id: string | undefined, name = ""):
  { id: string; problem?: never } | { id?: never; problem: string } {
  if (id) {
    if (!clients.has(id))
      return { problem: "No client from this source has this ID. Import the client first, or correct the ID." };
    const problem = clients.archived(id) ? archived("ID") : checkName(clients, id, name);
    return problem ? { problem } : { id };
  }
  const own = clients.named(name);
  const anyone = clients.anyone(name);
  if (own.length) {
    if (anyone.length > 1) return { problem: twoNamed };
    if (clients.formerly(name).length) return { problem: oneArchived };
    if (own.length > 1)
      return { problem: "This joined client has multiple IDs from this source. Supply the original client ID for this row." };
    return { id: own[0] };
  }
  if (clients.gone(name).length) return { problem: archived("name") };
  if (anyone.length) {
    const { source } = anyone[0].data;
    return { problem: `The client with this name ${source ? `came from “${source}”. If this list did too, change “Where this list is from”. If not, import` : "was added by hand. Import"} them from this source too, then join the two under Details on the client's page.` };
  }
  return { problem: "No client from this source has this name. Import the client first, or use the name they have here." };
}
