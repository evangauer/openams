"use client";
import { useEffect, useState } from "react";
import type { PortalBrand } from "@openams/contracts";
import { api } from "./api";

const empty: PortalBrand = {
  site: "",
  name: "",
  shortName: "",
  accent: "saffron",
  logo: null,
  supportEmail: "",
  supportPhone: "",
  privacyUrl: "",
  termsUrl: "",
  published: false,
  version: 0,
};
export function BrandSettings({
  changed,
}: {
  changed: (message: string) => Promise<void>;
}) {
  const [brand, setBrand] = useState<PortalBrand>(empty);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api<{ brand: PortalBrand | null }>("/api/agency/portal/brand")
      .then((r) => {
        if (active) setBrand(r.brand || empty);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      setBrand(await api<PortalBrand>("/api/agency/portal/brand", brand));
      await changed("Your portal branding has been saved.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (loading) return <p role="status">Loading portal settings…</p>;
  const textField = (
    field:
      | "site"
      | "name"
      | "shortName"
      | "supportEmail"
      | "supportPhone"
      | "privacyUrl"
      | "termsUrl",
    label: string,
    type = "text",
    maxLength = 80,
  ) => (
    <label key={field}>
      {label}
      <input
        type={type}
        value={brand[field]}
        maxLength={maxLength}
        required={field !== "supportPhone"}
        disabled={busy || (field === "site" && brand.version > 0)}
        onChange={(e) => setBrand({ ...brand, [field]: e.target.value })}
      />
    </label>
  );
  return (
    <form className="cp-brand-settings" onSubmit={(event) => void save(event)}>
      <div>
        <h2>A portal that feels like your agency.</h2>
        <p>
          Your name, colors, contact details, and legal pages appear before
          clients sign in.
        </p>
      </div>
      {error && (
        <p className="cp-error" role="alert">
          {error}
        </p>
      )}
      <div className="cp-settings-grid">
        {textField("name", "Agency name")}
        {textField("shortName", "App name on a phone", "text", 24)}
        {textField("site", "Portal address", "text", 40)}
        <label>
          Color
          <select
            value={brand.accent}
            onChange={(e) =>
              setBrand({
                ...brand,
                accent: e.target.value as PortalBrand["accent"],
              })
            }
          >
            <option value="saffron">Saffron</option>
            <option value="ocean">Ocean</option>
            <option value="forest">Forest</option>
            <option value="plum">Plum</option>
          </select>
        </label>
        {textField("supportEmail", "Support email", "email", 254)}
        {textField("supportPhone", "Support phone", "tel", 40)}
        {textField("privacyUrl", "Privacy policy URL", "url", 2048)}
        {textField("termsUrl", "Terms URL", "url", 2048)}
      </div>
      <label>
        Agency logo · PNG, up to 64 KB and 1024 pixels
        <input
          type="file"
          accept="image/png"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            if (file.size > 65536) {
              setError("Choose a PNG no larger than 64 KB.");
              return;
            }
            const reader = new FileReader();
            reader.onload = () =>
              setBrand((b) => ({ ...b, logo: String(reader.result) }));
            reader.readAsDataURL(file);
          }}
        />
      </label>
      {brand.logo && (
        <div className="cp-logo-preview">
          <img
            src={brand.logo}
            width={72}
            height={72}
            alt="Agency logo preview"
          />
          <button
            type="button"
            className="cp-text-button"
            onClick={() => setBrand({ ...brand, logo: null })}
          >
            Remove logo
          </button>
        </div>
      )}
      <label className="cp-publish-check">
        <input
          type="checkbox"
          checked={brand.published}
          onChange={(e) => setBrand({ ...brand, published: e.target.checked })}
        />
        Open this portal to invited clients
      </label>
      <p className="cp-help-text">
        The address is reserved after your first save. Closing the portal
        immediately blocks client access; it keeps your records and invitations.
      </p>
      <button disabled={busy} className="cp-button cp-primary">
        {busy ? "Saving…" : "Save portal settings"}
      </button>
    </form>
  );
}
