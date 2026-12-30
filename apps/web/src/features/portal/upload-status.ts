import type { PortalUpload } from "./api";

const unread = {
  encrypted: {
    why: "It’s password-protected, so it couldn’t be checked.",
    client: "Send a copy without the password.",
    team: "Ask for a copy without the password.",
  },
  limits: {
    why: "It holds too much to check at once.",
    client: "Send it as smaller files.",
    team: "Ask for it as smaller files.",
  },
};
/** Why a client's file was refused, when sending it another way would fix it. */
export const refusedBecause = (
  { state, reason }: Pick<PortalUpload, "state" | "reason">,
  reader: "client" | "team",
) => {
  const refused = state === "rejected" && reason && unread[reason];
  return refused ? `${refused.why} ${refused[reader]}` : "";
};
