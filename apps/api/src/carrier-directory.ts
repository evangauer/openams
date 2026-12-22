import {
  CARRIER_COMMISSION_FIELDS,
  carrierKey,
  carrierNames,
  type AmsActor,
  type AmsData,
  type AmsRecord,
} from "@openams/contracts";
import { AmsError, type AmsTransaction } from "./repository.js";

type Carrier = AmsRecord<"carriers">;
const key = (name: string) => `carrier-name:${name}`;

/** The directory entry a name belongs to, or the name as compared when it has none. */
export const carrierInUse = async (tx: AmsTransaction, name: string) =>
  (await tx.keyOwner(key(carrierKey(name)))) ?? `name:${carrierKey(name)}`;

/**
 * A name or other name belongs to one entry in use. An archived entry gives its
 * names back, and takes them again when it is restored. Commission terms are
 * set by an administrator or manager.
 */
export async function guardCarrier(
  tx: AmsTransaction,
  actor: AmsActor,
  data: AmsData<"carriers">,
  previous: Carrier | undefined,
  id: string,
  archivedAt: string | null | undefined,
) {
  if (actor.role !== "admin" && actor.role !== "manager") {
    const blank = { newCommissionBps: null, renewalCommissionBps: null, commissionNotes: "" };
    const before = previous?.data ?? blank;
    if (CARRIER_COMMISSION_FIELDS.some((field) => data[field] !== before[field]))
      throw new AmsError(
        403,
        "manager_required",
        "An agency administrator or manager sets commission terms.",
      );
  }
  const archived =
    archivedAt === undefined ? !!previous?.archivedAt : archivedAt !== null;
  const held = previous && !previous.archivedAt ? carrierNames(previous.data) : [];
  const wanted = archived ? [] : carrierNames(data);
  const shown = [data.name, ...data.aliases];
  for (const [index, name] of wanted.entries()) {
    if (held.includes(name)) continue;
    const owner = await tx.keyOwner(key(name));
    if (owner && owner !== id) {
      const other = await tx.get("carriers", owner);
      throw new AmsError(
        409,
        "duplicate_carrier",
        `“${shown[index]}” is already in the directory${other ? ` as ${other.data.name}` : ""}. Open that entry, or remove the name from it first.`,
      );
    }
    await tx.unique(key(name), id);
  }
  for (const name of held)
    if (!wanted.includes(name)) await tx.release(key(name), id);
}
