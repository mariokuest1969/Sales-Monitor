import { useState } from "react";
import { invoiceKey, type CardInvoice } from "@workspace/umsatz-reporting";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatEur } from "@/lib/format";

interface Props {
  transactionId: string;
  invoices: CardInvoice[];
  selected: string[];
  unavailableElsewhere: Set<string>;
  disabled: boolean;
  busy: boolean;
  revision: number;
  error: string;
  onSave: (keys: string[] | null, revision: number) => Promise<boolean>;
}

export function InvoiceAssignment({ transactionId, invoices, selected, unavailableElsewhere, disabled, busy, revision, error, onSave }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [draftRevision, setDraftRevision] = useState(revision);
  const stale = open && draftRevision !== revision;
  const conflict = draft.some(key => unavailableElsewhere.has(key));
  const knownKeys = new Set(invoices.map(invoiceKey));
  const missing = draft.filter(key => !knownKeys.has(key));
  const total = invoices.filter(invoice => draft.includes(invoiceKey(invoice)))
    .reduce((sum, invoice) => sum + Math.round(invoice.brutto * 100), 0) / 100;
  async function save(keys: string[] | null) {
    if (await onSave(keys, draftRevision)) setOpen(false);
    else setFailed(true);
  }
  return (
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}>
      <button type="button" disabled={disabled} aria-label={`Rechnungen für Kartenzahlung ${transactionId} auswählen`}
        className="mt-1 rounded border border-border px-2 py-1 text-xs disabled:opacity-50"
        onClick={() => { setDraft([...selected]); setDraftRevision(revision); setFailed(false); setOpen(true); }}>
        Rechnungen auswählen
      </button>
      <DialogContent className="max-h-[90dvh] overflow-y-auto border-border bg-card sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Rechnungen zuordnen</DialogTitle>
          <DialogDescription>Mehrere Rechnungen für diese Zahlung markieren. Jede Rechnung kann nur einer Zahlung zugeordnet werden.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[45dvh] space-y-2 overflow-y-auto">
          {invoices.map(invoice => {
            const key = invoiceKey(invoice);
            const used = unavailableElsewhere.has(key);
            return <label key={key} className={`flex items-start gap-3 rounded border border-border p-3 text-sm ${used ? "opacity-50" : ""}`}>
              <input type="checkbox" checked={draft.includes(key)} disabled={disabled || busy || (used && !draft.includes(key))}
                onChange={event => setDraft(previous => event.target.checked ? [...previous, key] : previous.filter(value => value !== key))} />
              <span>Rechnung {invoice.bonNr} · Tisch {invoice.tableId} · {formatEur(invoice.brutto)}
                {used && <span className="block text-xs">Bereits einer anderen Zahlung zugeordnet</span>}
              </span>
            </label>;
          })}
          {missing.map(key => <label key={key} className="flex gap-3 text-sm text-amber-400">
            <input type="checkbox" checked disabled={disabled || busy} onChange={() => setDraft(previous => previous.filter(value => value !== key))} />
            Gespeicherte Rechnung nicht verfügbar (abwählen zum Entfernen)
          </label>)}
          {!invoices.length && <p className="text-sm text-muted-foreground">Für diesen Geschäftstag sind keine Rechnungen verfügbar.</p>}
        </div>
        <p className="text-sm">{draft.length} ausgewählt · Rechnungssumme: {missing.length ? "unvollständig" : formatEur(total)}</p>
        {disabled && !busy && <p role="status" className="text-sm text-amber-400">
          Der Abgleich ist nicht aktuell. Änderungen können erst nach erfolgreicher Aktualisierung gespeichert werden.
        </p>}
        {failed && <p role="alert" className="text-sm text-red-400">{error || "Nicht gespeichert. Auswahl prüfen und erneut speichern."}</p>}
        {stale && <div role="alert" className="text-sm text-amber-400">
          Der Abgleich wurde inzwischen geändert. Bitte zuerst die aktuelle Auswahl laden und erneut prüfen.
          <button type="button" className="ml-2 underline" onClick={() => { setDraft([...selected]); setDraftRevision(revision); setFailed(false); }}>
            Aktuelle Auswahl laden
          </button>
        </div>}
        <div className="flex flex-wrap justify-end gap-3 text-sm">
          <button type="button" disabled={disabled || busy || stale} onClick={() => void save(null)}>Automatisch suchen</button>
          <button type="button" disabled={disabled || busy || stale} onClick={() => void save([])}>Nicht zuordnen</button>
          <button type="button" disabled={disabled || busy || stale || conflict || !!missing.length || draft.length > 100}
            className="rounded bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50" onClick={() => void save(draft)}>
            {busy ? "Speichert …" : "Speichern"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
