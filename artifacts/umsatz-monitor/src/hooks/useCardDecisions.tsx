import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCardReconciliationQueryKey, useGetCardReconciliation, useUpdateCardReconciliation,
  type CardReconciliation,
} from "@workspace/api-client-react";
import { berlinBusinessDate, decisionInvoiceKeys } from "@workspace/umsatz-reporting";

export function useCardDecisions() {
  const client = useQueryClient();
  const queryKey = getGetCardReconciliationQueryKey();
  const query = useGetCardReconciliation({
    query: { refetchInterval: 10_000, staleTime: 0, refetchOnWindowFocus: true },
  });
  const mutation = useUpdateCardReconciliation({ mutation: { gcTime: 0 } });
  const saving = useRef(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const state = query.data;
  const ready = !!state && state.businessDate === berlinBusinessDate() && !query.isError;
  const overrides: Record<string, string[]> = ready
    ? Object.fromEntries(state.decisions.map(decision => [decision.transactionId, decisionInvoiceKeys(decision)]))
    : {};

  async function requestDecision(transactionId: string, invoiceKeys: string[] | null, revision: number): Promise<boolean> {
    if (!ready || saving.current) return false;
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
          {query.isError ? "Gespeicherte Zuordnungen konnten nicht geladen werden. Abgleich und CSV bitte erst nach erfolgreichem Laden verwenden." : "Gespeicherte Zuordnungen werden geladen …"}
          <button type="button" className="ml-2 underline" onClick={() => void query.refetch()}>Erneut laden</button>
        </p>
      ) : <p className="text-xs text-muted-foreground">Eine oder mehrere Rechnungen pro Zahlung auswählen und ohne Passwort speichern. Die Auswahl und „Nicht zuordnen“ gelten für den Geschäftstag {state.businessDate} auf allen Geräten. Andere Geräte aktualisieren sich alle 10 Sekunden. Keine automatische Zuordnung von Teilzahlungen.</p>}
      {message && <p role="status" className="text-xs">{message}</p>}
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
    </>
  );
  return { overrides, requestDecision, ready, revision: state?.revision ?? 0, error, busy: mutation.isPending, notice };
}
