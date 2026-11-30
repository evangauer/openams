import { redirect } from "next/navigation";

/** The agency's side of the portal lives inside the workspace, under Tools. */
export default function PortalTeamPage() {
  redirect("/#portal");
}
