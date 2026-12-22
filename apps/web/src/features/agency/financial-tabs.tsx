const tabs = [
  ["financials", "Overview"],
  ["invoices", "Invoices"],
  ["payments", "Payments"],
  ["commissions", "Commissions"],
  ["statements", "Statements"],
  ["financials/producers", "Producer pay"],
  ["journals", "Ledger"],
  ["financials/books", "Books"],
];
/** The sections of Financials, shared by its own pages and its lists of records. */
export function FinancialTabs({
  current,
  navigate,
}: {
  current: string;
  navigate: (path: string) => void;
}) {
  return (
    <nav className="agency-tabs" aria-label="Financial sections">
      {tabs.map(([path, label]) => (
        <button
          key={path}
          aria-current={current === path ? "page" : undefined}
          onClick={() => navigate(path)}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}
