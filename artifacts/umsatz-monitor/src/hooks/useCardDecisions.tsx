import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCardReconciliationQueryKey, useGetCardReconciliation, useUpdateCardReconciliation,
  type CardReconciliation, type CardReconciliationUpdate,
} from "@workspace/api-client-react";
import { berlinBusinessDate } from "@workspace/umsatz-reporting";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

type PendingDecision = Omit<CardReconciliationUpdate, "adminPassword">;

export function useCardDecisions() {
  const client = useQueryClient();
  const queryKey = getGetCardReconciliationQueryKey();
  const query = useGetCardReconciliation({
    query: { refetchInterval: 10_000, staleTime: 0, refetchOnWindowFocus: true },
  });
  const mutation = useUpdateCardReconciliation({ mutation: { gcTime: 0 } });
  const [pending, setPending] = useState<PendingDecision | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const state = query.data;
  const ready = !!state && state.businessDate === berlinBusinessDate() && !query.isError;
  const overrides: Record<string, string> = ready
    ? Object.fromEntries(state.decisions.map(decision => [decision.transactionId, decision.invoiceKey]))
    : {};

  function requestDecision(transactionId: string, value: string) {
    if (!ready || mutation.isPending || pending) return;
    setError("");
    setMessage("");
    setPassword("");
    setPending({
      transactionId, invoiceKey: value === "__auto" ? null : value,
      businessDate: state.businessDate, revision: state.revision,
    });
  }

  function close() {
    if (mutation.isPending) return;
    setPassword("");
    setPending(null);
    setError("");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!pending || mutation.isPending) return;
    setError("");
    await client.cancelQueries({ queryKey });
    mutation.mutate({ data: { ...pending, adminPassword: password } }, {
      onSuccess: async (result: CardReconciliation) => {
        await client.cancelQueries({ queryKey });
        client.setQueryData<CardReconciliation>(queryKey, previous =>
          previous?.businessDate === result.businessDate && previous.revision > result.revision ? previous : result);
        setPassword("");
        setPending(null);
        setMessage("Gespeichert – die Zuordnung gilt auch nach dem Neuladen und auf anderen Geräten.");
      },
      onError: (failure) => {
        const apiError = failure as { status?: number; data?: { error?: string } };
        const text = apiError.data?.error ?? "Zuordnung wurde nicht gespeichert. Bitte erneut versuchen.";
        setPassword("");
        if (apiError.status === 409 || (apiError.status === 400 && pending.businessDate !== berlinBusinessDate())) {
          setPending(null);
          setMessage(text);
        } else {
          setError(text);
        }
      },
      onSettled: () => {
        mutation.reset();
        void client.invalidateQueries({ queryKey });
      },
    });
  }

  const notice = (
    <>
      {!ready ? (
        <p role="status" className="text-xs text-amber-400">
          {query.isError ? "Gespeicherte Zuordnungen konnten nicht geladen werden. Abgleich und CSV bitte erst nach erfolgreichem Laden verwenden." : "Gespeicherte Zuordnungen werden geladen …"}
          <button type="button" className="ml-2 underline" onClick={() => void query.refetch()}>Erneut laden</button>
        </p>
      ) : <p className="text-xs text-muted-foreground">Manuelle Auswahl und „Nicht zuordnen“ werden für den Geschäftstag {state.businessDate} serverseitig gespeichert. Änderungen benötigen das Admin-Passwort. Andere Geräte aktualisieren sich alle 10 Sekunden. Keine automatische Zuordnung von Teilzahlungen.</p>}
      {message && <p role="status" className="text-xs">{message}</p>}
      <Dialog open={pending !== null} onOpenChange={open => { if (!open) close(); }}>
        <DialogContent className="border-border bg-card sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Rechnungszuordnung speichern</DialogTitle>
            <DialogDescription>Diese Änderung gilt für alle Geräte. Mit dem bestehenden Admin-Passwort bestätigen.</DialogDescription>
          </DialogHeader>
          <form onSubmit={submit} className="space-y-4">
            <label className="block text-sm">
              Admin-Passwort
              <Input autoFocus type="password" autoComplete="current-password" required
                value={password} onChange={event => setPassword(event.target.value)}
                disabled={mutation.isPending} className="mt-1" />
            </label>
            {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
            <div className="flex justify-end gap-3">
              <button type="button" disabled={mutation.isPending} onClick={close}>Abbrechen</button>
              <button type="submit" disabled={mutation.isPending || !password}
                className="rounded bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50">
                {mutation.isPending ? "Speichert …" : "Speichern"}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
  return { overrides, requestDecision, ready, busy: mutation.isPending || pending !== null, notice };
}
