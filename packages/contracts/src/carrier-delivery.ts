/**
 * Why a key is refusing files. A key acts for the manager who issued it, so it
 * stops when that person is deactivated or loses the manager role.
 */
export type CarrierKeyPause = "issuer" | "expired";
/** Public metadata only. An upload credential is returned once at issue. */
export interface CarrierFeed {
  feed: string;
  pairing: string;
  issuedBy: string;
  expiresAt: string;
  /** Set when the workspace lists its feeds. Never stored with the key. */
  paused?: CarrierKeyPause | null;
  /** The most recent stored delivery among the latest receipts, if any. */
  lastDelivery?: { deliveryId: string; receivedAt: string } | null;
}
export interface CarrierDelivery {
  feed: string;
  pairing: string;
  deliveryId: string;
  name: string;
  sha256: string;
  bytes: number;
  expectedCount: number | null;
  observedCount: number | null;
  firstSeenAt: string;
  receivedAt: string | null;
  receivedBy: string;
  reusedOriginal: boolean;
  originalName: string;
  conflictAt: string | null;
}
export interface CarrierDeliveryPage {
  feeds: CarrierFeed[];
  deliveries: CarrierDelivery[];
  next: string | null;
}
