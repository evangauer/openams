// What an ordinary list leaves out, or says in its own words: whether someone is a client
// or a prospect, a person or a business, an ID for each row, and the ID of the client a
// policy belongs to.
import { accountsById } from "./account-identity-model";
import { checksum } from "./checksum";
import type { ImportKind } from "./import-csv";
import type { AmsRecord, Book } from "./model";
import { fold } from "./search-text";

type Account = AmsRecord<"accounts">;
/** A row's cells, by the field each is for. */
type Cells = Record<string, string>;

/** Without capitals, accents and punctuation, so "Smith & Sons" is also "smith and sons". */
const plain = (text: string) =>
  fold(text)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/** A name as it is written, and turned around at its one comma: "Example, Sam" is Sam Example. */
const readings = (name: string) => [
  ...new Set([name, name.replace(/^([^,]+),([^,]+)$/, "$2 $1")].map(plain).filter(Boolean)),
];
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
  const id = [
    cells.account_external_id,
    ...said.map((text) => plain(text ?? "") || text),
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

/** Whether an ID was made from a client's name, because the list they came from had none. */
export const isMade = (id: string, name: string) =>
  id === plain(name) || (id.includes(" ") && id === plain(id));
/** The name an ID was made from. It stays the same when the client is called something else here. */
const nameIn = (id: string) => (id === plain(id) ? id.replace(/ \d{5}$/, "") : "");

/** Words in many names that say nothing about whose they are. */
const COMMON = /^(the|and|of|inc|llc|llp|pllc|co|corp|ltd|company|corporation)$/;
const ownWords = (name: string) =>
  plain(name)
    .split(" ")
    .filter((word) => word && !COMMON.test(word));
/** Whether two names could be one client's: most words of the shorter are in the other. */
function alike(...names: [string, string]) {
  const [one, two] = names.map(ownWords);
  const shared = one.filter((word) => two.includes(word)).length;
  const fewest = Math.min(one.length, two.length);
  return !fewest || shared * 2 > fewest;
}
interface Reached {
  phone?: string;
  email?: string;
}
/** Whether two with one name share a phone or an email. Null when neither can be compared. */
function reachedAlike(...both: Reached[]) {
  const [phone, other] = both.map(({ phone = "" }) => phone.replace(/\D/g, ""));
  const [email, second] = both.map(({ email = "" }) => email.trim().toLowerCase());
  const shared = [
    // One can have the country or the area code and the other not.
    phone && other && (phone.endsWith(other) || other.endsWith(phone)),
    email && second && email === second,
  ].filter((each) => typeof each === "boolean");
  return shared.length ? shared.includes(true) : null;
}
/**
 * Finds the earlier row of a list without IDs that is the same client. With one name, a ZIP
 * tells two apart, unless a row has none or they share a phone or an email.
 */
export function earlierRows() {
  const rows = new Map<string, { line: number; zip: string; cells: Cells }[]>();
  return (line: number, cells: Cells) => {
    const names = readings(cells.name);
    const zip = zipCode(cells.zip ?? "");
    const same = names
      .flatMap((name) => rows.get(name) ?? [])
      .find(
        (other) =>
          !zip || !other.zip || zip === other.zip || reachedAlike(cells, other.cells),
      );
    if (!same)
      for (const name of names)
        rows.set(name, [...(rows.get(name) ?? []), { line, zip, cells }]);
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
  /**
   * Who a new client may be the same as, archived or not, and what they are called here:
   * someone with the name, or with a word of it and the same phone or email.
   */
  double: (name: string, cells: Reached) => { name: string; archived: boolean } | null;
  /** What the client with this ID is called here, when the name given is somebody else's. */
  otherwise: (externalId: string, name: string) => string | null;
  /** Whether the client with this ID has another phone and email than this row, as far as both say. */
  reachedOtherwise: (externalId: string, cells: Cells) => boolean;
}
export function sourceClients(book: Book, source: string): SourceClients {
  const index = accountsById(book);
  /** The client an account is: itself, or the one it was joined into. */
  const client = (account: Account) =>
    index.get(account.data.consolidation?.targetId ?? "") ?? account;
  /** Every name of an account, and of the one it was joined into. */
  const names = (account: Account) =>
    [account, client(account)].flatMap(({ data: { name, legalName, dba, externalId } }) =>
      [name, legalName, dba, nameIn(externalId)].filter(Boolean),
    );
  /**
   * Finds clients by name: the account's, its legal name or its DBA. A ZIP tells two with
   * one name apart, and accounts that were joined are one client.
   */
  const byName = (accounts: Account[]) => {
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
        const { id } = client(account);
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
    const find = byName(some.filter(from));
    return (name: string, zip?: string) => find(name, zip).map(({ data }) => data.externalId);
  });
  const [anyone, formerly] = [accounts, closed].map(byName);
  const ids = new Map(
    [...index.values()].filter(from).map((account) => [account.data.externalId, account]),
  );
  /**
   * What someone can be found by when their name has changed: each word of it, with the end of
   * their phone number, which can lack an area code, or with their email.
   */
  const reaches = (names: string[], { phone = "", email = "" }: Reached) =>
    [phone.replace(/\D/g, "").slice(-7), email.trim().toLowerCase()]
      .filter(Boolean)
      .flatMap((by) => names.flatMap(ownWords).map((word) => `${word} ${by}`));
  const reached = new Map<string, Account>();
  for (const account of [...accounts, ...closed])
    for (const by of reaches(names(account), account.data))
      if (!reached.has(by)) reached.set(by, account);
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
    double: (name, cells) => {
      const found =
        anyone(name)[0] ??
        formerly(name)[0] ??
        reaches([name], cells)
          .map((by) => reached.get(by))
          .find(Boolean);
      if (!found) return null;
      const { data, archivedAt } = client(found);
      const as = readings(name).includes(plain(data.name)) ? "" : `as ${data.name}`;
      const how = [archivedAt ? "archived" : as && "here", as].filter(Boolean).join(" ");
      return { name: how ? `${name} (${how})` : name, archived: !!archivedAt };
    },
    otherwise: (externalId, name) => {
      const account = ids.get(externalId);
      return !account || names(account).some((each) => alike(each, name))
        ? null
        : client(account).data.name;
    },
    reachedOtherwise: (externalId, cells) => {
      const account = ids.get(externalId);
      return !!account && reachedAlike(cells, account.data) === false;
    },
  };
}
