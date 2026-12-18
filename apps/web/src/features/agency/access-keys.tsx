"use client";

import { useEffect, useState } from "react";
import { Copy, KeyRound } from "lucide-react";
import { request, type AgencySession } from "./model";

type AccessKey = {
  id: string;
  name: string;
  scope: "read" | "write";
  issuedBy: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  hint: string;
};
const scopes = { read: "Read only", write: "Read and write" };
const json = (body: unknown) => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

function Copyable({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState("Copy");
  return (
    <div className="connector-command">
      <code aria-label={label}>{text}</code>
      <button
        type="button"
        className="agency-button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied("Copied");
          } catch {
            setCopied("Select the text to copy");
          }
        }}
      >
        <Copy size={14} />
        {copied}
      </button>
    </div>
  );
}

/** Settings: keys that let an assistant or script work in the agency's records. */
export function AccessKeys({ session }: { session: AgencySession }) {
  const [keys, setKeys] = useState<AccessKey[]>();
  const [max, setMax] = useState(0);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<AccessKey["scope"]>("read");
  const [days, setDays] = useState(90);
  const [created, setCreated] = useState<{ secret: string; key: AccessKey }>();
  const [confirming, setConfirming] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = async () => {
    const page = await request<{ keys: AccessKey[]; max: number }>("access-keys");
    setKeys(page.keys);
    setMax(page.max);
  };
  useEffect(() => {
    load().catch((e) =>
      setError(e instanceof Error ? e.message : "Could not load access keys."),
    );
  }, []);
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy(false);
    }
  }
  const who = (id: string) =>
    session.members.find((member) => member.id === id)?.name ?? "Former team member";
  const day = (value: string) =>
    new Date(value).toLocaleDateString(undefined, {
      timeZone: session.timeZone,
      dateStyle: "medium",
    });
  return (
    <div className="access-keys">
      {created && (
        <div className="agency-setup-notice" role="status">
          <strong>Copy the key for “{created.key.name}” now.</strong> It is shown
          once and cannot be shown again.
          <Copyable label="Access key" text={created.secret} />
          In your assistant’s connector settings, add a custom connector
          (a remote MCP server) with this address, choose API key sign-in,
          sent as a bearer token, and paste the key.
          <Copyable
            label="Connector address"
            text={`${location.origin}/api/mcp`}
          />
          <button
            type="button"
            className="agency-button"
            onClick={() => setCreated(undefined)}
          >
            I’ve saved the key
          </button>
        </div>
      )}
      {keys && keys.length > 0 && (
        <div className="agency-team-list">
          {keys.map((key) => {
            const expired = !(Date.parse(key.expiresAt) > Date.now());
            return (
              <div key={key.id}>
                <KeyRound size={16} />
                <span>
                  <strong>
                    {key.name} · {scopes[key.scope]}
                  </strong>
                  <small>
                    Ends in {key.hint} · Acts as {who(key.issuedBy)} ·{" "}
                    {expired ? "Expired" : "Expires"} {day(key.expiresAt)} ·{" "}
                    {key.lastUsedAt
                      ? `Last used ${day(key.lastUsedAt)}`
                      : "Never used"}
                  </small>
                </span>
                {confirming === key.id ? (
                  <>
                    <button
                      type="button"
                      className="agency-button"
                      disabled={busy}
                      onClick={() => setConfirming("")}
                    >
                      Keep
                    </button>
                    <button
                      type="button"
                      className="agency-button primary"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await request(`access-keys/${key.id}/revoke`, json({}));
                          setConfirming("");
                          if (created?.key.id === key.id) setCreated(undefined);
                          await load();
                        })
                      }
                    >
                      Revoke now
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="agency-button"
                    disabled={busy}
                    onClick={() => setConfirming(key.id)}
                  >
                    Revoke
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            setCreated(
              await request("access-keys", json({ name, scope, expiresInDays: days })),
            );
            setName("");
            await load();
          });
        }}
      >
        <fieldset
          className="agency-setup-form"
          disabled={busy || (keys ? keys.length >= max : true)}
        >
          <label>
            Name this key
            <input
              required
              maxLength={60}
              pattern={'[^"]*'}
              title="Plain text without quotation marks"
              placeholder="My assistant"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <div className="agency-setup-pair">
            <label>
              What it may do
              <select
                value={scope}
                onChange={(event) =>
                  setScope(event.target.value as AccessKey["scope"])
                }
              >
                <option value="read">Read only: look things up</option>
                <option value="write">
                  Read and write: also add and change records
                </option>
              </select>
            </label>
            <label>
              Expires after
              <select
                value={days}
                onChange={(event) => setDays(Number(event.target.value))}
              >
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
                <option value={365}>1 year</option>
              </select>
            </label>
          </div>
          <button className="agency-button primary" type="submit">
            <KeyRound size={16} />
            Create access key
          </button>
        </fieldset>
      </form>
      {keys && keys.length >= max && (
        <p>
          Your agency holds {max} keys, the most it can. Revoke one to create
          another.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
