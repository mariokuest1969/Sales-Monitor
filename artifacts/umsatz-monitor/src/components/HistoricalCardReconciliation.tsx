import { useEffect, useState } from "react";
import { useGetCardReconciliationDay } from "@workspace/api-client-react";
import { berlinBusinessDate } from "@workspace/umsatz-reporting";
import { historicalCardCsv, historicalCardRows } from "@/lib/historicalReconciliation";
import { formatEur, formatTime } from "@/lib/format";
import { formatCardTime } from "@/lib/cardReconciliation";
import { Input } from "@/components/ui/input";

const queryParam = "abgleichTag";
const initialDay = () => new URLSearchParams(window.location.search).get(queryParam) ?? "";

export function HistoricalCardReconciliation() {
  const [selectedDay, setSelectedDay] = useState(initialDay);
  const [inputDay, setInputDay] = useState(initialDay);
  const [today, setToday] = useState(berlinBusinessDate);
  // Keep the date boundary correct even on a dashboard left open overnight.
  useEffect(() => {
    const timer = setInterval(() => setToday(berlinBusinessDate()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(selectedDay) && selectedDay < today;
  const query = useGetCardReconciliationDay({ businessDate: selectedDay }, {
    query: { enabled: valid, retry: false, staleTime: 0, refetchOnWindowFocus: true },
  });
  // Never display cached data from another day or after a failed refresh.
  const day = !query.isError && query.data?.businessDate === selectedDay ? query.data : undefined;
  const rows = day ? historicalCardRows(day) : [];
  const maxDay = new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

  function openDay(value: string) {
    setSelectedDay(value);
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(queryParam, value);
    else url.searchParams.delete(queryParam);
    window.history.replaceState(window.history.state, "", url);
    if (value === selectedDay && valid) void query.refetch();
  }

  function exportCsv() {
    if (!day || query.isFetching) return;
    const url = URL.createObjectURL(new Blob([historicalCardCsv(day)], { type: "text/csv;charset=utf-8;" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `kartenabgleich_${day.businessDate}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-6 space-y-4" aria-label="Historischer Kartenabgleich">
      <div>
        <h2 className="font-semibold">Gespeicherte Tagesabgleiche</h2>
        <p className="text-xs text-muted-foreground mt-1">
          Frühere Berliner Geschäftstage prüfen und exportieren – nur lesbar. Das Live-Dashboard bleibt unverändert.
        </p>
      </div>
      <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); openDay(inputDay); }}>
        <label className="min-w-0 text-sm">
          Geschäftstag (Berlin)
          <Input aria-label="Historischer Geschäftstag" type="date" required max={maxDay} value={inputDay}
            onChange={event => setInputDay(event.target.value)} className="mt-1 w-full" />
        </label>
        <button type="submit" className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">Tag öffnen</button>
        {selectedDay && <button type="button" className="px-2 py-2 text-sm underline" onClick={() => openDay("")}>Schließen</button>}
      </form>
      {selectedDay && !valid && <p role="alert" className="text-sm text-amber-400">Bitte einen vergangenen Geschäftstag wählen. Der heutige Abgleich steht im Live-Bereich.</p>}
      {valid && query.isLoading && <p role="status" className="text-sm">Tagesquellen werden geladen …</p>}
      {valid && query.isError && (
        <p role="alert" className="text-sm text-amber-400">
          Der Tagesabgleich konnte nicht geladen werden. Kein Ersatz durch aktuelle Daten.
          <button type="button" className="ml-2 underline" onClick={() => void query.refetch()}>Erneut laden</button>
        </p>
      )}
      {day && valid && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-semibold">{day.businessDate} · Schreibgeschützt · Revision {day.reconciliation.revision}</h3>
            <div className="flex flex-wrap gap-3 text-sm">
              <button type="button" onClick={() => void query.refetch()} disabled={query.isFetching} className="underline disabled:opacity-50">
                {query.isFetching ? "Lädt …" : "Erneut laden"}
              </button>
              <button type="button" onClick={exportCsv} disabled={query.isFetching} className="rounded border border-border px-3 py-1.5 disabled:opacity-50">
                Tagesabgleich als CSV
              </button>
            </div>
          </div>
          <p role="status" className={`text-xs ${day.invoiceSource.status === "available" ? "text-muted-foreground" : "text-amber-400"}`}>
            Rechnungsquelle: {day.invoiceSource.message}
          </p>
          <p role="status" className={`text-xs ${day.paymentSource.status === "available" ? "text-muted-foreground" : "text-amber-400"}`}>
            Zahlungsquelle: {day.paymentSource.message}
          </p>
          <p className="text-xs text-muted-foreground">
            {day.reconciliation.decisions.length} gespeicherte Entscheidung(en), {day.payments.length} verfügbare Zahlung(en), {day.invoices.length} archivierte Rechnung(en).
            {" "}Keine neuen automatischen Vorschläge. Fehlende Beträge sind keine Nullwerte. Der CSV-Export enthält Quellenhinweise und auch Entscheidungen ohne verfügbare Zahlung.
          </p>
          {rows.length === 0 ? (
            <p className="text-sm">Keine gespeicherten Entscheidungen oder verfügbaren Zahlungen für diesen Tag.</p>
          ) : (
            <div className="max-w-full overflow-x-auto rounded border border-border/50">
              <table className="w-full min-w-[760px] text-xs">
                <thead className="bg-muted/20 text-left"><tr>
                  <th className="p-3">Zahlung / Zeit (Berlin)</th><th className="p-3">Gespeicherte Entscheidung</th>
                  <th className="p-3">Rechnung</th><th className="p-3 text-right">Kartenbetrag</th>
                  <th className="p-3 text-right">Rechnungsbetrag</th><th className="p-3 text-right">Trinkgeld / Fehlbetrag</th>
                </tr></thead>
                <tbody className="divide-y divide-border/30">
                  {rows.map(row => <tr key={row.id}>
                    <td className="p-3">
                      <div className="max-w-[180px] break-all font-mono">{row.id}</div>
                      <div>{row.payment ? `${formatCardTime(row.payment.timestamp)} · ${row.payment.paymentType}` : "Gespeicherte Zahlung nicht verfügbar"}</div>
                    </td>
                    <td className="p-3">
                      {row.assignment}
                      {row.decision?.invoiceKey && !row.invoice && <div className="max-w-[220px] break-all text-amber-400">{row.decision.invoiceKey}</div>}
                    </td>
                    <td className="p-3">{row.invoices.length
                      ? row.invoices.map(invoice => <div key={JSON.stringify([invoice.bonNr, invoice.tableId, invoice.timestamp])}>Rechnung {invoice.bonNr} · Tisch {invoice.tableId}<div>{formatTime(invoice.timestamp)}</div></div>)
                      : "—"}</td>
                    <td className="p-3 text-right font-mono">{row.payment ? `${row.payment.amount.toFixed(2)} ${row.payment.currency}` : "Nicht verfügbar"}</td>
                    <td className="p-3 text-right font-mono">{row.invoiceAmount !== null ? formatEur(row.invoiceAmount) : "—"}</td>
                    <td className="p-3 text-right font-mono">
                      {row.tip !== null ? formatEur(row.tip)
                        : row.difference !== null && row.difference < 0 ? `Fehlbetrag ${formatEur(-row.difference)}` : "—"}
                    </td>
                  </tr>)}
                </tbody>
              </table>
            </div>
          )}
          {day.invoices.length > 0 && <details className="text-xs">
            <summary className="cursor-pointer font-medium">Alle archivierten Rechnungen dieses Tages ({day.invoices.length})</summary>
            <div className="max-w-full overflow-x-auto mt-2">
              <table className="w-full min-w-[480px] text-left">
                <thead><tr><th className="p-2">Rechnung</th><th className="p-2">Tisch</th><th className="p-2">Abschluss (Berlin)</th><th className="p-2">Zahlungsart</th><th className="p-2">Betrag</th></tr></thead>
                <tbody>{day.invoices.map(invoice => <tr key={JSON.stringify([invoice.bonNr, invoice.tableId, invoice.timestamp])}>
                  <td className="p-2">{invoice.bonNr}</td><td className="p-2">{invoice.tableId}</td>
                  <td className="p-2">{formatTime(invoice.timestamp)}</td><td className="p-2">{invoice.paymentType}</td><td className="p-2">{formatEur(invoice.brutto)}</td>
                </tr>)}</tbody>
              </table>
            </div>
          </details>}
        </div>
      )}
    </section>
  );
}
