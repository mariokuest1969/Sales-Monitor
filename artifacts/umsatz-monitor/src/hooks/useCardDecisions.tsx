import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCardReconciliationQueryKey, useGetCardReconciliation, useUpdateCardReconciliation,
  type CardReconciliation,
  getCardReconciliation,
} from "@workspace/api-client-react";
import { berlinBusinessDate, decisionInvoiceKeys } from "@workspace/umsatz-reporting";
import { withRequestDeadline } from "@/lib/requestDeadline";

export function useCardDecisions(businessDate = berlinBusinessDate()) {
  const client = useQueryClient();
  const queryKey = [...getGetCardReconciliationQueryKey(), businessDate];
  const query = useGetCardReconciliation({
    query: {
      queryKey, refetchInterval: 10_000, staleTime: 0, refetchOnWindowFocus: true, retry: false,
      queryFn: ({ signal }) => withRequestDeadline(inner => getCardReconciliation({ signal: inner }), signal),
    },
  });
  const mutation = useUpdateCardReconciliation({ mutation: { gcTime: 0 } });
  const saving = useRef(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const state = query.data;
  const hasSnapshot = !!state && state.businessDate === businessDate;
  const ready = hasSnapshot && !query.isError && Date.now() - query.dataUpdatedAt < 60_000;
  const overrides: Record<string, string[]> = useMemo(() => hasSnapshot
    ? Object.fromEntries(state.decisions.map(decision => [decision.transactionId, decisionInvoiceKeys(decision)]))
    : {}, [hasSnapshot, state]);

  async function requestDecision(transactionId: string, invoiceKeys: string[] | null, revision: number): Promise<boolean> {
    if (!ready || saving.current || state.businessDate !== berlinBusinessDate()) return false;
    saving.current = true;
    setError("");
    setMessage("");
    try {
      await client.cancelQueries({ queryKey });
      const result = await mutation.mutateAsync({ data: {
        transactionId, invoiceKeys, businessDate: state.businessDate, revision,
      } });
      await client.cancelQueries({ queryKey });
      client.setQueryData<CardReconciliation>(queryKey, previous =>
        previous?.businessDate === result.businessDate && previous.revision > result.revision ? previous : result);
      setMessage("Gespeichert – die Zuordnung gilt auch nach dem Neuladen und auf anderen Geräten.");
      return true;
    } catch (failure) {
      const apiError = failure as { data?: { error?: string } };
      setError(apiError.data?.error ?? "Zuordnung wurde nicht gespeichert. Bitte erneut versuchen.");
      return false;
    } finally {
      saving.current = false;
      mutation.reset();
      void client.invalidateQueries({ queryKey });
    }
  }

  const notice = (
    <>
      {!ready ? (
        <p role="status" className="text-xs text-amber-400">
          {query.isError
            ? hasSnapshot
              ? "Zuordnungen konnten nicht aktualisiert werden. Der letzte geladene Abgleich bleibt unverändert. Speichern und CSV sind bis zur Wiederherstellung gesperrt."
              : "Gespeicherte Zuordnungen konnten nicht geladen werden. Keine neuen automatischen Vorschläge; Speichern und CSV sind gesperrt."
            : "Gespeicherte Zuordnungen werden geladen …"}
          <button type="button" className="ml-2 underline" onClick={() => void query.refetch()}>Erneut laden</button>
        </p>
      ) : <p className="text-xs text-muted-foreground">Eine oder mehrere Rechnungen pro Zahlung auswählen und ohne Passwort speichern. Die Auswahl und „Nicht zuordnen“ gelten für den Geschäftstag {state.businessDate} auf allen Geräten. Andere Geräte aktualisieren sich alle 10 Sekunden. Keine automatische Zuordnung von Teilzahlungen.</p>}
      {message && <p role="status" className="text-xs">{message}</p>}
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
    </>
  );
  return { overrides, requestDecision, ready, hasSnapshot, retry: () => void query.refetch(), revision: state?.revision ?? 0, error, busy: mutation.isPending, notice };
}
