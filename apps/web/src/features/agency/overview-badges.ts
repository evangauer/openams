export const BADGE_LIMIT = 5;

type BadgeSlot = { index: number; previous?: number };

/** Replace the oldest badge in place. The other four stay put, even on wraparound. */
export function badgeSlots(count: number, turn: number | null): BadgeSlot[] {
  if (turn === null || count <= BADGE_LIMIT) {
    return Array.from({ length: count }, (_, index) => ({ index }));
  }

  // The five consecutive entries starting at turn occupy fixed physical slots.
  const slots: BadgeSlot[] = [];
  for (let offset = 0; offset < BADGE_LIMIT; offset++) {
    const position = turn + offset;
    slots[position % BADGE_LIMIT] = { index: position % count };
  }
  if (turn > 0) slots[(turn - 1) % BADGE_LIMIT]!.previous = (turn - 1) % count;
  return slots;
}
