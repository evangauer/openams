/** Public metadata only. An upload credential is returned once at issue. */
export interface CarrierFeed {
  feed: string;
  pairing: string;
  issuedBy: string;
  expiresAt: string;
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
