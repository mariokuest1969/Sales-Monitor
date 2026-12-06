import { useEffect, useRef, useState } from "react";
import { revenueCsvRows, revenueShares, berlinBusinessDate, isEligibleCardPayment, paymentStatusCsvRows, CARD_SUGGESTION_WINDOW_MINUTES } from "@workspace/umsatz-reporting";
import { useGetUmsatzSummary, useGetBonpos, useGetUmsatzStatus, useGetRechnungen, useGetOffeneRechnungen, useUpdateSumupApiKey, useStartDropboxOAuth, getGetUmsatzSummaryQueryKey, getGetBonposQueryKey, getGetUmsatzStatusQueryKey, getGetSumupAuthStatusQueryKey, getGetSumupTransactionsQueryKey, getGetRechnungenQueryKey, getGetOffeneRechnungenQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { formatEur, formatNum, formatPercent, formatTime, formatMinutes } from "@/lib/format";
import { filterBonFeed, searchBonFeed } from "@/lib/bonFeed";
import { paymentStatusTotal } from "@/lib/paymentStatus";
import { formatCardTime, invoiceKey, reconcileCards, cardReconciliationCsvRows } from "@/lib/cardReconciliation";
import { useCardDecisions } from "@/hooks/useCardDecisions";
import { useSumupLiveData } from "@/hooks/useSumupLiveData";
import { InvoiceAssignment } from "@/components/InvoiceAssignment";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Activity, Clock, FileText, Users, Receipt, Coffee, Utensils, Banknote, CreditCard, Tag, ArrowUpDown, Download, BookOpen, XCircle, KeyRound, Eye, EyeOff, Loader2, CheckCircle2, Search } from "lucide-react";
import { HistoricalCardReconciliation } from "@/components/HistoricalCardReconciliation";

type BonSort = "zeit" | "tisch" | "artikel" | "mwst";

type CsvFile = {
  filename: string;
  content: string;
};

function journalTimestampValue(timestamp: string): number {
  const match = timestamp.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/,
  );
  if (match) {
    const [, year, month, day, hour, minute, second] = match;
    return Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
    );
  }
  const parsed = new Date(timestamp).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function journalHour(timestamp: string): number {
  const match = timestamp.match(/T(\d{2}):\d{2}:\d{2}/);
  if (match) return Number(match[1]);
  const parsed = new Date(timestamp);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getHours();
}

function rechnungDauerMinuten(openedAt: string, closedAt: string): number | null {
  if (!openedAt || !closedAt) return null;
  const start = journalTimestampValue(openedAt);
  const end = journalTimestampValue(closedAt);
  if (!start || !end || end < start) return null;
  return Math.round((end - start) / 60_000);
}

function csvContent(rows: string[][]): string {
  const bom = "\uFEFF";
  return bom + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(";")).join("\r\n");
}

function triggerDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1000);
}

function downloadCsv(filename: string, rows: string[][]): void {
  triggerDownload(filename, new Blob([csvContent(rows)], { type: "text/csv;charset=utf-8;" }));
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBlob(files: CsvFile[], modifiedAt: Date): Blob {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  const dosTime = modifiedAt.getHours() << 11 | modifiedAt.getMinutes() << 5 | Math.floor(modifiedAt.getSeconds() / 2);
  const dosDate = (modifiedAt.getFullYear() - 1980) << 9 | (modifiedAt.getMonth() + 1) << 5 | modifiedAt.getDate();
  let localOffset = 0;

  for (const file of files) {
    const filename = encoder.encode(file.filename);
    const data = encoder.encode(file.content);
    const checksum = crc32(data);

    const localHeader = new Uint8Array(30);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, 0, true);
    localView.setUint16(10, dosTime, true);
    localView.setUint16(12, dosDate, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, data.length, true);
    localView.setUint16(26, filename.length, true);
    localView.setUint16(28, 0, true);
    localParts.push(localHeader, filename, data);

    const centralHeader = new Uint8Array(46);
    const centralView = new DataView(centralHeader.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint16(12, dosTime, true);
    centralView.setUint16(14, dosDate, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, data.length, true);
    centralView.setUint32(24, data.length, true);
    centralView.setUint16(28, filename.length, true);
    centralView.setUint16(30, 0, true);
    centralView.setUint16(32, 0, true);
    centralView.setUint16(34, 0, true);
    centralView.setUint16(36, 0, true);
    centralView.setUint32(38, 0, true);
    centralView.setUint32(42, localOffset, true);
    centralParts.push(centralHeader, filename);

    localOffset += localHeader.length + filename.length + data.length;
  }

  const localDirectory = concatBytes(localParts);
  const centralDirectory = concatBytes(centralParts);
  const endRecord = new Uint8Array(22);
  const endView = new DataView(endRecord.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, centralDirectory.length, true);
  endView.setUint32(16, localDirectory.length, true);

  const zipBytes = concatBytes([localDirectory, centralDirectory, endRecord]);
  const zipBuffer = new ArrayBuffer(zipBytes.byteLength);
  new Uint8Array(zipBuffer).set(zipBytes);
  return new Blob([zipBuffer], { type: "application/zip" });
}

function formatArchiveTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

export default function Home() {
  const queryClient = useQueryClient();
  const [bonSort, setBonSort] = useState<BonSort>("zeit");
  const [bonSearch, setBonSearch] = useState("");
  const sumup = useSumupLiveData();
  const sumupAuth = sumup.auth;
  const sumupData = sumup.data;
  const savedCardDecisions = useCardDecisions(sumup.businessDate);
  const cardInvoiceOverrides = savedCardDecisions.overrides;
  const [showTablesWithoutInvoice, setShowTablesWithoutInvoice] = useState(true);
  const [bulkExporting, setBulkExporting] = useState(false);
  const [apiKeyDialogOpen, setApiKeyDialogOpen] = useState(false);
  const [adminPassword, setAdminPassword] = useState("");
  const [newApiKey, setNewApiKey] = useState("");
  const [showSecrets, setShowSecrets] = useState(false);
  const [apiKeyError, setApiKeyError] = useState("");
  const [apiKeySuccess, setApiKeySuccess] = useState("");
  const [dropboxDialogOpen, setDropboxDialogOpen] = useState(false);
  const [dropboxAdminPassword, setDropboxAdminPassword] = useState("");
  const [dropboxAppKey, setDropboxAppKey] = useState("");
  const [dropboxAppSecret, setDropboxAppSecret] = useState("");
  const [showDropboxSecrets, setShowDropboxSecrets] = useState(false);
  const [dropboxError, setDropboxError] = useState("");
  const [dropboxSuccess, setDropboxSuccess] = useState("");
  const [reserviert, setReserviert] = useState<number>(() => parseInt(localStorage.getItem("guests_reserviert") ?? "0", 10));
  const [walkIn, setWalkIn] = useState<number>(() => parseInt(localStorage.getItem("guests_walkin") ?? "0", 10));
  const guestCount = reserviert + walkIn;

  const [confirmed, setConfirmed] = useState(false);

  function updateReserviert(val: number) {
    setReserviert(val);
    localStorage.setItem("guests_reserviert", String(val));
    setConfirmed(false);
  }
  function updateWalkIn(val: number) {
    setWalkIn(val);
    localStorage.setItem("guests_walkin", String(val));
    setConfirmed(false);
  }

  async function resetLog() {
    try {
      await fetch("/api/guests/reset", { method: "POST" });
    } catch { /* non-blocking */ }
  }

  async function confirmGuests() {
    try {
      await fetch("/api/guests/log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category: "Gesamt", action: "+", reserviert, walkIn }),
      });
      setConfirmed(true);
      setTimeout(() => setConfirmed(false), 3000);
    } catch { /* non-blocking */ }
  }

  const { data: summary, isLoading: isSummaryLoading, isError: isSummaryError } = useGetUmsatzSummary({
    query: { refetchInterval: 10000, queryKey: getGetUmsatzSummaryQueryKey() }
  });

  const { data: bonpos = [] } = useGetBonpos({
    query: { refetchInterval: 10000, queryKey: getGetBonposQueryKey() }
  });

  const { data: status } = useGetUmsatzStatus({
    query: { refetchInterval: 10000, queryKey: getGetUmsatzStatusQueryKey() }
  });

  const updateSumupApiKey = useUpdateSumupApiKey();
  const startDropboxOAuth = useStartDropboxOAuth();

  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("dropbox");
    if (!result) return;
    url.searchParams.delete("dropbox");
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
    setDropboxDialogOpen(true);
    if (result === "success") {
      setDropboxSuccess("Dropbox wurde erfolgreich verbunden.");
      void queryClient.invalidateQueries({ queryKey: getGetUmsatzStatusQueryKey() });
      return;
    }
    const messages: Record<string, string> = {
      denied: "Die Dropbox-Freigabe wurde abgebrochen.",
      "invalid-state": "Die Dropbox-Freigabe ist abgelaufen oder wurde bereits verwendet. Bitte erneut starten.",
      "missing-code": "Dropbox hat keinen Autorisierungscode zurückgegeben. Bitte erneut versuchen.",
      "invalid-client": "Dropbox erkennt App Key oder App Secret nicht.",
      "token-error": "Dropbox konnte den Autorisierungscode nicht gegen einen Refresh Token tauschen.",
      "account-error": "Das verbundene Dropbox-Konto konnte nicht geprüft werden.",
      "write-access": "Die Dropbox-App besitzt keinen Schreibzugriff auf den Journal-Ordner.",
      "server-error": "Die Dropbox-Verbindung konnte serverseitig nicht abgeschlossen werden.",
      "dropbox-error": "Dropbox hat die Autorisierung abgelehnt.",
    };
    setDropboxError(messages[result] ?? "Die Dropbox-Verbindung konnte nicht abgeschlossen werden.");
  }, [queryClient]);

  function resetApiKeyDialog() {
    setAdminPassword("");
    setNewApiKey("");
    setShowSecrets(false);
    setApiKeyError("");
    setApiKeySuccess("");
    updateSumupApiKey.reset();
  }

  function submitSumupApiKey(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setApiKeyError("");
    setApiKeySuccess("");
    updateSumupApiKey.mutate(
      { data: { adminPassword, apiKey: newApiKey.trim() } },
      {
        onSuccess: async (result) => {
          setAdminPassword("");
          setNewApiKey("");
          setApiKeySuccess(`Verbunden mit ${result.merchantName || "SumUp"}.`);
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: getGetSumupAuthStatusQueryKey() }),
            queryClient.invalidateQueries({ queryKey: getGetSumupTransactionsQueryKey() }),
          ]);
        },
        onError: (error) => {
          const message = (error as { data?: { error?: string } }).data?.error;
          setApiKeyError(message ?? "Der API-Key konnte nicht erneuert werden.");
        },
      },
    );
  }

  function resetDropboxDialog() {
    setDropboxAdminPassword("");
    setDropboxAppKey("");
    setDropboxAppSecret("");
    setShowDropboxSecrets(false);
    setDropboxError("");
    setDropboxSuccess("");
    startDropboxOAuth.reset();
  }

  function submitDropboxOAuth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDropboxError("");
    setDropboxSuccess("");
    startDropboxOAuth.mutate(
      {
        data: {
          adminPassword: dropboxAdminPassword,
          appKey: dropboxAppKey.trim(),
          appSecret: dropboxAppSecret.trim(),
        },
      },
      {
        onSuccess: (result) => {
          setDropboxAdminPassword("");
          setDropboxAppKey("");
          setDropboxAppSecret("");
          window.location.assign(result.authorizationUrl);
        },
        onError: (error) => {
          const message = (error as { data?: { error?: string } }).data?.error;
          setDropboxError(message ?? "Die Dropbox-Autorisierung konnte nicht gestartet werden.");
        },
      },
    );
  }

  const rechnungenQuery = useGetRechnungen({
    query: { refetchInterval: 30000, queryKey: getGetRechnungenQueryKey() }
  });
  const rechnungen = rechnungenQuery.data ?? [];

  const { data: offeneRechnungen = [] } = useGetOffeneRechnungen({
    query: { refetchInterval: 10000, queryKey: getGetOffeneRechnungenQueryKey() }
  });

  const isEmpty = !isSummaryLoading && (!summary || (summary.brutto === 0 && summary.umsatzfrei === 0 && summary.countOfBill === 0));

  const bonFeedBrutto19 = bonpos
    .filter((position) => position.vatGroup === 1)
    .reduce((sum, position) => sum + (position.brutto ?? 0), 0);
  const bonFeedBrutto7 = bonpos
    .filter((position) => position.vatGroup === 2)
    .reduce((sum, position) => sum + (position.brutto ?? 0), 0);
  const canReconcile = sumup.ready && savedCardDecisions.ready
    && !!rechnungenQuery.data && !rechnungenQuery.isError;
  const calculatedReconciliation = reconcileCards(sumupData?.transactions ?? [], rechnungen, cardInvoiceOverrides);
  const retainedReconciliation = useRef<{ day: string; value: typeof calculatedReconciliation } | null>(null);
  useEffect(() => {
    if (canReconcile) retainedReconciliation.current = { day: sumup.businessDate, value: calculatedReconciliation };
  }, [canReconcile, sumup.businessDate, calculatedReconciliation]);
  // Freeze the complete last successful comparison. Never invent new automatic
  // assignments because saved decisions, invoices or payment refreshes failed.
  const cardReconciliation = canReconcile ? calculatedReconciliation
    : retainedReconciliation.current?.day === sumup.businessDate ? retainedReconciliation.current.value
      : reconcileCards(sumupData?.transactions ?? [], [], {});
  const sumupExportBlocked = !sumup.disconnected && !canReconcile;
  const paymentsTotal = paymentStatusTotal(
    isSummaryError ? undefined : summary,
    sumup.ready && sumupData ? sumupData.totalAmount : null,
  );
  const invoiceFilteredBonpos = filterBonFeed(bonpos, rechnungen, showTablesWithoutInvoice);
  const visibleBonpos = searchBonFeed(invoiceFilteredBonpos, bonSearch);
  const hasBonSearch = bonSearch.trim().length > 0;
  const bonFeedGesamtAlleTransaktionen = visibleBonpos.reduce(
    (sum, position) => sum + (position.brutto ?? 0),
    0,
  );
  const umsatzBrutto19 = summary?.brutto19 ?? bonFeedBrutto19;
  const umsatzBrutto7 = summary?.brutto7 ?? bonFeedBrutto7;
  const gesamtBrutto = umsatzBrutto19 + umsatzBrutto7;
  function pctOfGesamt(value: number | undefined): string {
    if (!gesamtBrutto || !value) return "0%";
    return `${((value / gesamtBrutto) * 100).toFixed(1).replace(".", ",")}%`;
  }

  function vatLabel(vatGroup: number | null | undefined): string {
    return vatGroup === 1 ? "19%" : vatGroup === 2 ? "7%" : "Stfr.";
  }

  function vatSortOrder(vatGroup: number | null | undefined): number {
    return vatGroup === 1 ? 0 : vatGroup === 2 ? 1 : 2;
  }

  function sortBonpos(items: typeof bonpos, sort: BonSort): typeof bonpos {
    return [...items].sort((a, b) => {
      if (sort === "tisch") {
        const tA = String(a.tableId ?? "").padStart(10, "0");
        const tB = String(b.tableId ?? "").padStart(10, "0");
        if (tA !== tB) return tA.localeCompare(tB);
        const vatDifference = vatSortOrder(a.vatGroup) - vatSortOrder(b.vatGroup);
        return vatDifference || new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
      }
      if (sort === "mwst") {
        const vatDifference = vatSortOrder(a.vatGroup) - vatSortOrder(b.vatGroup);
        return vatDifference || new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
      }
      if (sort === "artikel") {
        const nA = (a.itemName ?? "").toLowerCase();
        const nB = (b.itemName ?? "").toLowerCase();
        return nA === nB ? new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime() : nA.localeCompare(nB, "de");
      }
      return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
    });
  }

  function getRechnungsZeitbloecke() {
    const sorted = [...rechnungen].sort(
      (a, b) => journalTimestampValue(a.timestamp) - journalTimestampValue(b.timestamp),
    );
    return [
      {
        label: "11 bis 15 Uhr",
        rows: sorted.filter((rechnung) => {
          const hour = journalHour(rechnung.timestamp);
          return hour >= 11 && hour < 15;
        }),
      },
      {
        label: "15 bis 17 Uhr",
        rows: sorted.filter((rechnung) => {
          const hour = journalHour(rechnung.timestamp);
          return hour >= 15 && hour < 17;
        }),
      },
      {
        label: "17 Uhr bis Ende",
        rows: sorted.filter((rechnung) => journalHour(rechnung.timestamp) >= 17),
      },
    ].filter((block) => block.rows.length > 0);
  }

  // --- CSV export helpers ---
  function getSumupCsvRows(): string[][] {
    if (!canReconcile) throw new Error("Abgleich ist nicht aktuell. Export erst nach erfolgreicher Aktualisierung verwenden.");
    return cardReconciliationCsvRows(cardReconciliation);
  }

  function exportSumupCsv() {
    if (!canReconcile) return;
    downloadCsv("sumup_transaktionen.csv", getSumupCsvRows());
  }

  function getBonFeedCsvRows(): string[][] {
    const sorted = sortBonpos(visibleBonpos, bonSort);
    const rows: string[][] = [["Zeit", "Tisch", "Artikel", "Kategorie", "MwSt", "Menge", "Betrag (EUR)", "Storno"]];

    const appendPosition = (p: typeof bonpos[0]) => {
      rows.push([
        formatTime(p.timestamp),
        String(p.tableId),
        p.itemName,
        p.category,
        vatLabel(p.vatGroup),
        String(p.quantity),
        p.brutto.toFixed(2).replace(".", ","),
        p.storno ? "Storno" : "",
      ]);
    };

    if (bonSort === "tisch") {
      const tableGroups = new Map<string, typeof bonpos>();
      for (const position of sorted) {
        const tableId = String(position.tableId ?? "");
        const existing = tableGroups.get(tableId) ?? [];
        existing.push(position);
        tableGroups.set(tableId, existing);
      }

      for (const [tableId, tableRows] of tableGroups) {
        const vatGroups = new Map<number, typeof bonpos>();
        for (const position of tableRows) {
          const vatGroup = position.vatGroup ?? 0;
          const existing = vatGroups.get(vatGroup) ?? [];
          existing.push(position);
          vatGroups.set(vatGroup, existing);
        }

        for (const [vatGroup, vatRows] of vatGroups) {
          vatRows.forEach(appendPosition);
          rows.push([
            "",
            tableId,
            `Zwischensumme Tisch ${tableId}`,
            "",
            vatLabel(vatGroup),
            "",
            vatRows.reduce((sum, position) => sum + (position.brutto ?? 0), 0).toFixed(2).replace(".", ","),
            "",
          ]);
        }

        const tableTotal = tableRows
          .filter((position) => position.vatGroup === 1 || position.vatGroup === 2)
          .reduce((sum, position) => sum + (position.brutto ?? 0), 0);
        rows.push([
          "",
          tableId,
          `Gesamtsumme Tisch ${tableId}`,
          "",
          "7% + 19%",
          "",
          tableTotal.toFixed(2).replace(".", ","),
          "",
        ]);
      }
    } else {
      sorted.forEach(appendPosition);
    }

    rows.push(["", "", "Gesamtsumme aller Transaktionen", "", "", "", bonFeedGesamtAlleTransaktionen.toFixed(2).replace(".", ","), ""]);
    return rows;
  }

  function exportBonFeedCsv() {
    downloadCsv("bon_feed.csv", getBonFeedCsvRows());
  }

  function getSummaryCsvRows(): string[][] {
    const today = new Date().toLocaleDateString("de-DE");
    const rows: string[][] = [
      ["Tagesabschluss", summary?.restaurant ?? "", today],
      [],
      ["Position", "Brutto (EUR)", "Netto (EUR)", "MwSt (EUR)"],
      [
        "19% Getränke",
        (summary?.brutto19 ?? 0).toFixed(2).replace(".", ","),
        (summary?.netto19 ?? 0).toFixed(2).replace(".", ","),
        (summary?.vat19 ?? 0).toFixed(2).replace(".", ","),
      ],
      [
        "7% Speisen",
        (summary?.brutto7 ?? 0).toFixed(2).replace(".", ","),
        (summary?.netto7 ?? 0).toFixed(2).replace(".", ","),
        (summary?.vat7 ?? 0).toFixed(2).replace(".", ","),
      ],
      [
        "Gesamt",
        ((summary?.brutto19 ?? 0) + (summary?.brutto7 ?? 0)).toFixed(2).replace(".", ","),
        ((summary?.netto19 ?? 0) + (summary?.netto7 ?? 0)).toFixed(2).replace(".", ","),
        (summary?.vat ?? 0).toFixed(2).replace(".", ","),
      ],
      [],
      ...paymentStatusCsvRows(isSummaryError ? undefined : summary, sumup.ready && sumupData ? sumupData.totalAmount : null),
      [],
      ["KPIs", "Wert"],
      ["Rechnungen", String(summary?.countOfBill ?? 0)],
      ["Gäste (Kasse)", String(summary?.countOfGuests ?? 0)],
      ["Ø Aufenthalt (min)", (summary?.averageStayMin ?? 0).toFixed(1).replace(".", ",")],
      ...revenueCsvRows(rechnungen, {
        brutto19: summary?.brutto19 ?? 0,
        brutto7: summary?.brutto7 ?? 0,
        bruttoSteuerFrei: summary?.umsatzfrei ?? 0,
      }),
    ];
    return rows;
  }

  function exportSummaryCsv() {
    const dateStr = new Date().toLocaleDateString("de-DE").replace(/\./g, "-");
    downloadCsv(`tagesabschluss_${dateStr}.csv`, getSummaryCsvRows());
  }

  function getOffeneRechnungenCsvRows(): string[][] {
    const rows: string[][] = [["Tisch", "Eröffnet", "Positionen", "Offener Betrag (EUR)"]];
    for (const o of offeneRechnungen) {
      rows.push([o.tableId, formatTime(o.openedAt), String(o.itemCount), o.brutto.toFixed(2).replace(".", ",")]);
    }
    const total = offeneRechnungen.reduce((s, o) => s + o.brutto, 0);
    rows.push(["", "", "Gesamt", total.toFixed(2).replace(".", ",")]);
    return rows;
  }

  function exportOffeneRechnungenCsv() {
    downloadCsv("offene_rechnungen.csv", getOffeneRechnungenCsvRows());
  }

  function getRechnungenCsvRows(): string[][] {
    const rows: string[][] = [["Start", "Ende", "Verweildauer (Min.)", "Bon-Nr.", "Tisch", "Zahlungsart", "Brutto 19%", "Netto 19%", "MwSt 19%", "Brutto 7%", "Netto 7%", "MwSt 7%", "Gutschein-Saldo (Verkauf minus Einlösung)", "Gesamt (EUR)"]];
    for (const block of getRechnungsZeitbloecke()) {
      for (const r of block.rows) {
        const dauerMinuten = rechnungDauerMinuten(r.openedAt, r.timestamp);
        rows.push([
          formatTime(r.openedAt),
          formatTime(r.timestamp),
          dauerMinuten === null ? "" : String(dauerMinuten),
          r.bonNr,
          r.tableId,
          r.paymentType,
          r.brutto19.toFixed(2).replace(".", ","),
          r.netto19.toFixed(2).replace(".", ","),
          r.vat19.toFixed(2).replace(".", ","),
          r.brutto7.toFixed(2).replace(".", ","),
          r.netto7.toFixed(2).replace(".", ","),
          r.vat7.toFixed(2).replace(".", ","),
          r.bruttoSteuerFrei.toFixed(2).replace(".", ","),
          r.brutto.toFixed(2).replace(".", ","),
        ]);
      }
      rows.push([
        "Zwischensumme", block.label, "", "", `${block.rows.length} Rechnungen`, "",
        block.rows.reduce((sum, r) => sum + r.brutto19, 0).toFixed(2).replace(".", ","),
        block.rows.reduce((sum, r) => sum + r.netto19, 0).toFixed(2).replace(".", ","),
        block.rows.reduce((sum, r) => sum + r.vat19, 0).toFixed(2).replace(".", ","),
        block.rows.reduce((sum, r) => sum + r.brutto7, 0).toFixed(2).replace(".", ","),
        block.rows.reduce((sum, r) => sum + r.netto7, 0).toFixed(2).replace(".", ","),
        block.rows.reduce((sum, r) => sum + r.vat7, 0).toFixed(2).replace(".", ","),
        block.rows.reduce((sum, r) => sum + r.bruttoSteuerFrei, 0).toFixed(2).replace(".", ","),
        block.rows.reduce((sum, r) => sum + r.brutto, 0).toFixed(2).replace(".", ","),
      ]);
    }
    const totalBrutto = rechnungen.reduce((s, r) => s + r.brutto, 0);
    rows.push(["Gesamt", "", "", "", `${rechnungen.length} Rechnungen`, "", "", "", "", "", "", "", "", totalBrutto.toFixed(2).replace(".", ",")]);
    return rows;
  }

  function exportRechnungenCsv() {
    downloadCsv("rechnungsjournal.csv", getRechnungenCsvRows());
  }

  function exportAllCsv() {
    if (bulkExporting || sumupExportBlocked) return;
    setBulkExporting(true);

    const files: CsvFile[] = [];
    if (summary) {
      const dateStr = new Date().toLocaleDateString("de-DE").replace(/\./g, "-");
      files.push({ filename: `tagesabschluss_${dateStr}.csv`, content: csvContent(getSummaryCsvRows()) });
    }
    if (visibleBonpos.length > 0) {
      files.push({ filename: "bon_feed.csv", content: csvContent(getBonFeedCsvRows()) });
    }
    if (rechnungen.length > 0) {
      files.push({ filename: "rechnungsjournal.csv", content: csvContent(getRechnungenCsvRows()) });
    }
    if (offeneRechnungen.length > 0) {
      files.push({ filename: "offene_rechnungen.csv", content: csvContent(getOffeneRechnungenCsvRows()) });
    }
    if (sumupAuth?.connected && (sumupData?.transactions ?? []).length > 0) {
      files.push({ filename: "sumup_transaktionen.csv", content: csvContent(getSumupCsvRows()) });
    }

    if (files.length > 0) {
      const now = new Date();
      triggerDownload(`umsatz_monitor_${formatArchiveTimestamp(now)}.zip`, createZipBlob(files, now));
    }

    setTimeout(() => setBulkExporting(false), 1200);
  }

  return (
    <div className="min-h-screen min-w-0 bg-background text-foreground p-4 sm:p-6 font-sans flex flex-col">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border/60 pb-5 mb-6">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight flex flex-wrap items-center gap-3">
            roc.Kasse <span className="text-muted-foreground font-normal text-xl">|</span>
            <span className="min-w-0 break-words text-primary">{summary?.restaurant || "Umsatz Monitor"}</span>
          </h1>
        </div>
        <div className="min-w-0 max-w-full flex flex-wrap items-center justify-end gap-3">
          <div className="min-w-0 max-w-full flex flex-wrap items-center gap-2 text-sm text-muted-foreground bg-muted/20 px-3 py-1.5 rounded-md border border-border/50">
            <FileText className="w-4 h-4 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere] font-mono">{status?.filePath || 'rocJournalTemp.txt'}</span>
            <span className="text-xs opacity-70 sm:ml-2">({formatTime(status?.lastModified)})</span>
          </div>
          <Dialog
            open={dropboxDialogOpen}
            onOpenChange={(open) => {
              setDropboxDialogOpen(open);
              if (!open) resetDropboxDialog();
            }}
          >
            <button
              type="button"
              onClick={() => setDropboxDialogOpen(true)}
              className="flex items-center gap-2 text-sm font-medium text-foreground/80 hover:text-foreground bg-muted/20 hover:bg-muted/40 border border-border/50 px-3 py-1.5 rounded-md transition-colors"
            >
              <KeyRound className="w-4 h-4" />
              Dropbox OAuth2
            </button>
            <DialogContent className="border-border bg-card sm:max-w-md">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <KeyRound className="h-5 w-5 text-blue-400" />
                  Dropbox OAuth2 erneuern
                </DialogTitle>
                <DialogDescription>
                  App Key und App Secret werden geschützt übermittelt. Danach öffnet sich Dropbox zur einmaligen Freigabe; den Refresh Token erhält und speichert die App automatisch.
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={submitDropboxOAuth} className="space-y-4">
                <div className="space-y-2">
                  <label htmlFor="dropbox-admin-password" className="text-sm font-medium">Admin-Passwort</label>
                  <div className="relative">
                    <Input
                      id="dropbox-admin-password"
                      type={showDropboxSecrets ? "text" : "password"}
                      autoComplete="current-password"
                      value={dropboxAdminPassword}
                      onChange={(event) => setDropboxAdminPassword(event.target.value)}
                      disabled={startDropboxOAuth.isPending}
                      required
                      className="pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowDropboxSecrets((visible) => !visible)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground"
                      aria-label={showDropboxSecrets ? "Eingaben verbergen" : "Eingaben anzeigen"}
                    >
                      {showDropboxSecrets ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <div className="space-y-2">
                  <label htmlFor="dropbox-app-key" className="text-sm font-medium">Dropbox App Key</label>
                  <Input
                    id="dropbox-app-key"
                    type={showDropboxSecrets ? "text" : "password"}
                    autoComplete="off"
                    value={dropboxAppKey}
                    onChange={(event) => setDropboxAppKey(event.target.value)}
                    disabled={startDropboxOAuth.isPending}
                    minLength={3}
                    required
                    placeholder="App Key"
                    className="font-mono"
                  />
                </div>
                <div className="space-y-2">
                  <label htmlFor="dropbox-app-secret" className="text-sm font-medium">Dropbox App Secret</label>
                  <Input
                    id="dropbox-app-secret"
                    type={showDropboxSecrets ? "text" : "password"}
                    autoComplete="off"
                    value={dropboxAppSecret}
                    onChange={(event) => setDropboxAppSecret(event.target.value)}
                    disabled={startDropboxOAuth.isPending}
                    minLength={3}
                    required
                    placeholder="App Secret"
                    className="font-mono"
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  App Key und App Secret stehen in den Einstellungen derselben Dropbox-App. In der Dropbox App Console muss als Redirect URI <span className="font-mono text-foreground">https://sales-monitor-live.replit.app/api/admin/dropbox-oauth/callback</span> eingetragen sein. Gespeicherte Werte werden niemals angezeigt.
                </p>
                {dropboxError && (
                  <div role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                    {dropboxError}
                  </div>
                )}
                {dropboxSuccess && (
                  <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    {dropboxSuccess}
                  </div>
                )}
                <DialogFooter>
                  <button
                    type="button"
                    onClick={() => setDropboxDialogOpen(false)}
                    className="rounded-md border border-border bg-muted/30 px-4 py-2 text-sm font-medium hover:bg-muted/50"
                  >
                    {dropboxSuccess ? "Schließen" : "Abbrechen"}
                  </button>
                  {!dropboxSuccess && (
                    <button
                      type="submit"
                      disabled={
                        startDropboxOAuth.isPending
                        || !dropboxAdminPassword
                        || dropboxAppKey.trim().length < 3
                        || dropboxAppSecret.trim().length < 3
                      }
                      className="inline-flex items-center justify-center gap-2 rounded-md bg-blue-500 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {startDropboxOAuth.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                      {startDropboxOAuth.isPending ? "Öffne Dropbox…" : "Mit Dropbox verbinden"}
                    </button>
                  )}
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
          <button
            onClick={exportAllCsv}
            disabled={bulkExporting || sumupExportBlocked}
            className="flex items-center gap-2 text-sm font-medium text-primary-foreground bg-primary hover:bg-primary/90 disabled:opacity-60 disabled:cursor-wait px-3 py-1.5 rounded-md transition-colors"
            title="Alle aktuell verfügbaren CSV-Dateien als ZIP herunterladen"
          >
            <Download className="w-4 h-4" />
            {bulkExporting ? "Erstelle ZIP…" : "Alle CSV als ZIP"}
          </button>
          <div className="flex items-center gap-2 text-primary font-medium bg-primary/10 border border-primary/20 px-4 py-1.5 rounded-full shadow-[0_0_15px_rgba(245,158,11,0.15)]">
            <span className="relative flex h-2.5 w-2.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-primary"></span>
            </span>
            LIVE
          </div>
        </div>
      </header>

      {/* Guest counter bar */}
      <div className="flex flex-wrap items-center gap-4 mb-4 px-5 py-3 bg-muted/10 border border-border/50 rounded-xl">
        <Users className="w-4 h-4 text-muted-foreground shrink-0" />

        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground font-medium w-20">Reserviert</span>
          <button
            onClick={() => updateReserviert(reserviert - 1)}
            className="w-10 h-10 flex items-center justify-center rounded-lg bg-muted hover:bg-muted/80 active:scale-95 text-2xl font-bold text-foreground transition-all select-none border border-border/60"
          >−</button>
          <span className="w-10 text-center text-2xl font-bold tabular-nums">{reserviert}</span>
          <button
            onClick={() => updateReserviert(reserviert + 1)}
            className="w-10 h-10 flex items-center justify-center rounded-lg bg-primary hover:bg-primary/90 active:scale-95 text-2xl font-bold text-primary-foreground transition-all select-none"
          >+</button>
        </div>

        <div className="h-8 w-px bg-border/50" />

        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground font-medium w-20">Walk-in</span>
          <button
            onClick={() => updateWalkIn(walkIn - 1)}
            className="w-10 h-10 flex items-center justify-center rounded-lg bg-muted hover:bg-muted/80 active:scale-95 text-2xl font-bold text-foreground transition-all select-none border border-border/60"
          >−</button>
          <span className="w-10 text-center text-2xl font-bold tabular-nums">{walkIn}</span>
          <button
            onClick={() => updateWalkIn(walkIn + 1)}
            className="w-10 h-10 flex items-center justify-center rounded-lg bg-primary hover:bg-primary/90 active:scale-95 text-2xl font-bold text-primary-foreground transition-all select-none"
          >+</button>
        </div>

        <div className="h-8 w-px bg-border/50" />

        <div className="flex flex-col">
          <span className="text-xs text-muted-foreground">Gesamt</span>
          <span className="text-2xl font-bold tabular-nums">{guestCount}</span>
        </div>

        {guestCount > 0 && summary && (
          <>
            <div className="h-8 w-px bg-border/50" />
            <div className="flex flex-col">
              <span className="text-xs text-muted-foreground">Ø pro Gast</span>
              <span className="text-2xl font-bold tabular-nums">{formatEur(gesamtBrutto / guestCount)}</span>
            </div>
          </>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-3">
          <button
            onClick={confirmGuests}
            className={`px-4 py-2 rounded-lg text-sm font-semibold transition-all active:scale-95 ${
              confirmed
                ? "bg-green-600/20 text-green-400 border border-green-600/40"
                : "bg-primary text-primary-foreground hover:bg-primary/90"
            }`}
          >
            {confirmed ? "✓ Gespeichert" : "Bestätigen"}
          </button>
          <div className="h-5 w-px bg-border/50" />
          <button
            onClick={() => { updateReserviert(0); updateWalkIn(0); }}
            className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2 transition-colors"
          >Zähler zurücksetzen</button>
          <button
            onClick={() => { if (confirm("Log-Datei in Dropbox leeren?")) resetLog(); }}
            className="text-xs text-red-500/70 hover:text-red-400 underline underline-offset-2 transition-colors"
          >Log leeren</button>
        </div>
      </div>

      {isEmpty ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center animate-in fade-in zoom-in duration-500">
          <div className="w-24 h-24 bg-muted/20 rounded-full flex items-center justify-center mb-6 border border-border/50">
            <Coffee className="w-10 h-10 text-muted-foreground" />
          </div>
          <h2 className="text-2xl font-semibold text-foreground mb-2">Warte auf erste Buchung</h2>
          <p className="text-muted-foreground max-w-md">
            Der Umsatzmonitor ist aktiv und lauscht auf eingehende Kassendaten aus dem Journal.
          </p>
        </div>
      ) : (
        <div className="min-w-0 flex flex-col gap-6 flex-1">

          {/* Top Row: Main Revenue Hero */}
          <div className="grid grid-cols-3 gap-6">
            <div className="min-w-0 col-span-3 lg:col-span-1 bg-card rounded-xl border border-border p-6 flex flex-col justify-center shadow-lg relative overflow-hidden">
              <div className="absolute top-0 right-0 w-32 h-32 bg-primary/5 rounded-bl-full -z-10 blur-2xl"></div>
              <div className="flex flex-wrap gap-2 items-center justify-between mb-2">
                <h3 className="text-sm font-medium text-muted-foreground flex items-center gap-2">
                  <Activity className="w-4 h-4" /> Gesamtumsatz (Brutto)
                </h3>
                <button
                  onClick={exportSummaryCsv}
                  className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground bg-muted/30 hover:bg-muted/50 border border-border/50 px-2.5 py-1.5 rounded-md transition-colors"
                  title="Tagesabschluss mit Steueraufschlüsselung exportieren"
                >
                  <Download className="w-3.5 h-3.5" />
                  Tagesabschluss
                </button>
              </div>
              <div data-testid="revenue-gross" className="break-words text-3xl sm:text-5xl font-bold font-mono text-foreground tracking-tight">
                {formatEur(gesamtBrutto)}
              </div>
            </div>
            <div className="min-w-0 col-span-3 lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-6 bg-card/50 rounded-xl border border-border/50 p-6">
              <div className="min-w-0 break-words">
                <h3 className="text-sm font-medium text-muted-foreground mb-1">Netto</h3>
                <div data-testid="revenue-net" className="text-3xl font-semibold font-mono text-foreground/90">
                  {formatEur(summary?.netto)}
                </div>
              </div>
              <div className="min-w-0 break-words">
                <h3 className="text-sm font-medium text-muted-foreground mb-1">MwSt Gesamt</h3>
                <div data-testid="revenue-vat" className="text-3xl font-semibold font-mono text-foreground/90">
                  {formatEur(summary?.vat)}
                </div>
              </div>
            </div>
          </div>

          {/* Tax Breakdown */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div className="min-w-0 bg-card rounded-xl border border-border p-5">
              <div className="flex flex-wrap gap-2 justify-between items-center mb-6">
                <h3 className="font-medium flex items-center gap-2 text-lg">
                  <Coffee className="w-5 h-5 text-primary" /> 19% Getränke
                </h3>
                <div className="flex items-center gap-2">
                  <div className="text-xs font-mono bg-primary/15 text-primary px-2 py-1 rounded font-semibold">
                    {pctOfGesamt(umsatzBrutto19)}
                  </div>
                  <div className="text-xs font-mono bg-muted px-2 py-1 rounded text-muted-foreground">Grp. 1</div>
                </div>
              </div>
              <div className="space-y-4">
                <div className="flex justify-between items-end border-b border-border/50 pb-3">
                  <span className="text-sm text-muted-foreground">Brutto</span>
                  <span className="font-mono text-xl font-medium">{formatEur(summary?.brutto19)}</span>
                </div>
                <div className="flex justify-between items-end border-b border-border/50 pb-3">
                  <span className="text-sm text-muted-foreground">Netto</span>
                  <span className="font-mono text-lg">{formatEur(summary?.netto19)}</span>
                </div>
                <div className="flex justify-between items-end">
                  <span className="text-sm text-muted-foreground">Steuer</span>
                  <span className="font-mono text-lg text-primary/80">{formatEur(summary?.vat19)}</span>
                </div>
              </div>
            </div>

            <div className="min-w-0 bg-card rounded-xl border border-border p-5">
              <div className="flex flex-wrap gap-2 justify-between items-center mb-6">
                <h3 className="font-medium flex items-center gap-2 text-lg">
                  <Utensils className="w-5 h-5 text-primary" /> 7% Speisen
                </h3>
                <div className="flex items-center gap-2">
                  <div className="text-xs font-mono bg-primary/15 text-primary px-2 py-1 rounded font-semibold">
                    {pctOfGesamt(umsatzBrutto7)}
                  </div>
                  <div className="text-xs font-mono bg-muted px-2 py-1 rounded text-muted-foreground">Grp. 2</div>
                </div>
              </div>
              <div className="space-y-4">
                <div className="flex justify-between items-end border-b border-border/50 pb-3">
                  <span className="text-sm text-muted-foreground">Brutto</span>
                  <span className="font-mono text-xl font-medium">{formatEur(summary?.brutto7)}</span>
                </div>
                <div className="flex justify-between items-end border-b border-border/50 pb-3">
                  <span className="text-sm text-muted-foreground">Netto</span>
                  <span className="font-mono text-lg">{formatEur(summary?.netto7)}</span>
                </div>
                <div className="flex justify-between items-end">
                  <span className="text-sm text-muted-foreground">Steuer</span>
                  <span className="font-mono text-lg text-primary/80">{formatEur(summary?.vat7)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Payments & KPIs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 mt-auto">
            <div className="min-w-0 bg-card rounded-xl border border-border p-5 flex flex-col justify-between">
              <h3 className="text-sm font-medium text-muted-foreground mb-4">Zahlungsstatus</h3>
              <div className="space-y-3">
                {!sumup.disconnected && (
                  <div className="flex flex-wrap gap-3 items-center justify-between bg-blue-500/10 p-3 rounded-lg border border-blue-500/20">
                    <div className="flex items-center gap-3">
                      <CreditCard className="w-5 h-5 text-blue-400" />
                      <div>
                        <div className="font-medium text-sm">Kartenzahlungen (SumUp)</div>
                        <div className="text-[11px] text-muted-foreground">
                          {sumupData ? `${sumupData.count} Transaktionen` : "Noch keine aktuellen Daten"}
                          {!sumup.ready && <span className="block text-amber-400">{sumup.lastUpdated ? `Stand ${sumup.lastUpdated} · nicht aktuell` : "Laden / Aktualisierung nicht verfügbar"}</span>}
                        </div>
                      </div>
                    </div>
                    <span className="font-mono font-semibold text-lg text-blue-400">{sumupData ? formatEur(sumupData.totalAmount) : "—"}</span>
                  </div>
                )}
                <div className="flex flex-wrap gap-3 items-center justify-between bg-emerald-500/10 p-3 rounded-lg border border-emerald-500/20">
                  <div className="flex items-center gap-3">
                    <Banknote className="w-5 h-5 text-emerald-400" />
                    <div>
                      <div className="font-medium text-sm">Barzahlungen</div>
                      <div className="text-[11px] text-muted-foreground">
                        {sumup.disconnected ? "laut roc.Kasse" : sumup.ready ? "Kasse − Karte" : "Berechnung wartet auf aktuelle SumUp-Daten"}
                      </div>
                    </div>
                  </div>
                  <span className="font-mono font-semibold text-lg text-emerald-400">
                    {!sumup.disconnected && !sumup.ready ? "—" : formatEur(sumup.ready
                      ? Math.max(0, (summary?.cash ?? 0) - (sumupData?.totalAmount ?? 0))
                      : (summary?.cash ?? 0))}
                  </span>
                </div>
                {(
                  <div className="flex flex-wrap gap-3 items-center justify-between bg-violet-500/10 p-3 rounded-lg border border-violet-500/20">
                    <div className="min-w-0 flex items-center gap-3">
                      <Tag className="w-5 h-5 shrink-0 text-violet-400" />
                      <div className="min-w-0">
                        <div className="font-medium text-sm">Gutscheine eingelöst</div>
                        <div className="text-[11px] text-muted-foreground">
                          Artikel 9003 · Wird von der Gesamtsumme abgezogen
                        </div>
                      </div>
                    </div>
                    <span className="font-mono font-semibold text-lg text-violet-400">
                      {summary?.voucherRedemptions == null ? "—" : formatEur(summary.voucherRedemptions)}
                    </span>
                  </div>
                )}
                {(
                  <div className="flex flex-wrap gap-3 items-center justify-between bg-sky-500/10 p-3 rounded-lg border border-sky-500/20">
                    <div className="flex items-center gap-3">
                      <Tag className="w-5 h-5 text-sky-400" />
                      <div>
                        <span className="font-medium text-sm">Gutscheine verkauft · Artikel 9002</span>
                        <div className="text-[11px] text-muted-foreground">Wird zur Gesamtsumme addiert</div>
                      </div>
                    </div>
                    <span className="font-mono font-semibold text-lg text-sky-400">{summary?.voucherSales == null ? "—" : formatEur(summary.voucherSales)}</span>
                  </div>
                )}
                <div className="flex flex-wrap gap-3 items-center justify-between bg-muted/20 p-3 rounded-lg border border-border/40">
                  <div className="flex items-center gap-3">
                    <CreditCard className="w-5 h-5 text-amber-500" />
                    <span className="font-medium text-sm">Offene Rechnungen</span>
                  </div>
                  <span className="font-mono font-semibold text-lg">{formatEur(summary?.offene)}</span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/30 bg-primary/10 p-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">Gesamtsumme</div>
                    <div className="text-[11px] text-muted-foreground">
                      Bar + Kreditkarte + offene Rechnungen − eingelöste Gutscheine + verkaufte Gutscheine (9002)
                    </div>
                    {summary && (summary.voucherSales == null || summary.voucherRedemptions == null) && (
                      <div className="text-[11px] text-amber-400">Gutscheinaufteilung nicht verfügbar: Einzelbuchungen und Kassensaldo stimmen nicht überein.</div>
                    )}
                    {paymentsTotal === null && <div className="text-[11px] text-amber-400">Aktuelle Zahlungsdaten nicht vollständig verfügbar</div>}
                  </div>
                  <span className="font-mono text-lg font-bold text-primary">
                    {paymentsTotal === null ? "—" : formatEur(paymentsTotal)}
                  </span>
                </div>
              </div>
            </div>

            <div className="min-w-0 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-card rounded-xl border border-border p-4 flex flex-col items-center justify-center text-center">
                <Receipt className="w-5 h-5 text-muted-foreground mb-2" />
                <div className="text-2xl font-mono font-bold mb-1">{formatNum(summary?.countOfBill)}</div>
                <div className="text-xs text-muted-foreground">Rechnungen</div>
              </div>
              <div className="bg-card rounded-xl border border-border p-4 flex flex-col items-center justify-center text-center">
                <Users className="w-5 h-5 text-muted-foreground mb-2" />
                <div className="text-2xl font-mono font-bold mb-1">{formatNum(summary?.countOfGuests)}</div>
                <div className="text-xs text-muted-foreground">Gäste</div>
              </div>
              <div className="bg-card rounded-xl border border-border p-4 flex flex-col items-center justify-center text-center">
                <Clock className="w-5 h-5 text-muted-foreground mb-2" />
                <div className="text-2xl font-mono font-bold mb-1">{formatMinutes(summary?.averageStayMin)}</div>
                <div className="text-xs text-muted-foreground">Ø Aufenthalt</div>
              </div>
            </div>
          </div>

          {/* SumUp Card */}
          <div className="min-w-0 bg-card rounded-xl border border-border p-5">
            <div className="flex flex-wrap gap-3 items-center justify-between mb-4">
              <h3 className="font-medium flex items-center gap-2">
                <CreditCard className="w-5 h-5 text-blue-400" />
                SumUp Kartenumsätze (heute)
              </h3>
              <div className="min-w-0 flex flex-wrap items-center gap-3">
                <Dialog
                  open={apiKeyDialogOpen}
                  onOpenChange={(open) => {
                    setApiKeyDialogOpen(open);
                    if (!open) resetApiKeyDialog();
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setApiKeyDialogOpen(true)}
                    className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground bg-muted/30 hover:bg-muted/50 border border-border/50 px-2.5 py-1.5 rounded-md transition-colors"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    API-Key erneuern
                  </button>
                  <DialogContent className="border-border bg-card sm:max-w-md">
                    <DialogHeader>
                      <DialogTitle className="flex items-center gap-2">
                        <KeyRound className="h-5 w-5 text-amber-500" />
                        SumUp API-Key erneuern
                      </DialogTitle>
                      <DialogDescription>
                        Der neue Key wird zuerst bei SumUp geprüft und anschließend verschlüsselt gespeichert.
                      </DialogDescription>
                    </DialogHeader>

                    <form onSubmit={submitSumupApiKey} className="space-y-4">
                      <div className="space-y-2">
                        <label htmlFor="admin-password" className="text-sm font-medium">
                          Admin-Passwort
                        </label>
                        <div className="relative">
                          <Input
                            id="admin-password"
                            type={showSecrets ? "text" : "password"}
                            autoComplete="current-password"
                            value={adminPassword}
                            onChange={(event) => setAdminPassword(event.target.value)}
                            disabled={updateSumupApiKey.isPending}
                            required
                            className="pr-10"
                          />
                          <button
                            type="button"
                            onClick={() => setShowSecrets((visible) => !visible)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground"
                            aria-label={showSecrets ? "Eingaben verbergen" : "Eingaben anzeigen"}
                          >
                            {showSecrets ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <label htmlFor="sumup-api-key" className="text-sm font-medium">
                          Neuer SumUp API-Key
                        </label>
                        <Input
                          id="sumup-api-key"
                          type={showSecrets ? "text" : "password"}
                          autoComplete="off"
                          value={newApiKey}
                          onChange={(event) => setNewApiKey(event.target.value)}
                          disabled={updateSumupApiKey.isPending}
                          minLength={20}
                          required
                          placeholder="sup_sk_…"
                          className="font-mono"
                        />
                        <p className="text-xs text-muted-foreground">
                          Der vorhandene Key wird aus Sicherheitsgründen nicht angezeigt.
                        </p>
                      </div>

                      {apiKeyError && (
                        <div role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                          {apiKeyError}
                        </div>
                      )}
                      {apiKeySuccess && (
                        <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">
                          <CheckCircle2 className="h-4 w-4 shrink-0" />
                          {apiKeySuccess}
                        </div>
                      )}

                      <DialogFooter>
                        <button
                          type="button"
                          onClick={() => setApiKeyDialogOpen(false)}
                          className="rounded-md border border-border bg-muted/30 px-4 py-2 text-sm font-medium hover:bg-muted/50"
                        >
                          {apiKeySuccess ? "Schließen" : "Abbrechen"}
                        </button>
                        {!apiKeySuccess && (
                          <button
                            type="submit"
                            disabled={updateSumupApiKey.isPending || !adminPassword || newApiKey.trim().length < 20}
                            className="inline-flex items-center justify-center gap-2 rounded-md bg-amber-500 px-4 py-2 text-sm font-semibold text-black hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {updateSumupApiKey.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
                            {updateSumupApiKey.isPending ? "Prüfe…" : "Prüfen und speichern"}
                          </button>
                        )}
                      </DialogFooter>
                    </form>
                  </DialogContent>
                </Dialog>
                {sumupAuth?.connected && (sumupData?.transactions ?? []).length > 0 && (
                  <button
                    onClick={exportSumupCsv}
                    disabled={!canReconcile}
                    className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground bg-muted/30 hover:bg-muted/50 border border-border/50 px-2.5 py-1.5 rounded-md transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    CSV
                  </button>
                )}
                {sumup.ready ? (
                  <div className="min-w-0 [overflow-wrap:anywhere] flex items-center gap-2 text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-full">
                    <span className="w-1.5 h-1.5 shrink-0 rounded-full bg-emerald-400 inline-block"></span>
                    {sumupAuth?.merchantName || "Verbunden"}
                  </div>
                ) : (
                  <div className="text-xs text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 rounded-full">
                    {sumup.disconnected ? "Nicht verbunden" : "Aktualisierung ausstehend"}
                  </div>
                )}
              </div>
            </div>

            {sumup.disconnected ? (
              <p className="text-sm text-muted-foreground text-center py-3 italic">
                SUMUP_API_KEY nicht konfiguriert.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="min-w-0 break-words bg-muted/20 rounded-lg border border-border/40 p-4">
                    <div className="text-xs text-muted-foreground mb-1">Kartenumsatz gesamt</div>
                    <div className="text-3xl font-mono font-bold text-blue-400">
                      {sumupData ? formatEur(sumupData.totalAmount) : "—"}
                    </div>
                  </div>
                  <div className="min-w-0 break-words bg-muted/20 rounded-lg border border-border/40 p-4">
                    <div className="text-xs text-muted-foreground mb-1">Transaktionen</div>
                    <div className="text-3xl font-mono font-bold">
                      {sumupData?.count ?? "—"}
                    </div>
                  </div>
                </div>

                {(!canReconcile || sumup.stale) && (
                  <div role="status" className="rounded border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-300">
                    {sumupData
                      ? `Aktualisierung gestört oder noch ausstehend. Zahlungsstand ${sumup.lastUpdated ?? "unbekannt"} (Berlin). Der letzte erfolgreiche Abgleich bleibt unverändert; keine neuen automatischen Zuordnungen.`
                      : "SumUp-Daten werden geladen oder sind vorübergehend nicht verfügbar. Fehlende Daten sind keine 0-Euro-Umsätze."}
                    {" "}Speichern und Abgleich-Export sind bis zur erfolgreichen Aktualisierung gesperrt.
                    <button type="button" disabled={sumup.refreshing} onClick={() => { sumup.retry(); savedCardDecisions.retry(); void rechnungenQuery.refetch(); }} className="ml-2 underline disabled:opacity-50">Jetzt aktualisieren</button>
                  </div>
                )}
                {savedCardDecisions.notice}
                {(sumupData?.transactions ?? []).length > 0 && (
                  <div className="border border-border/40 rounded-lg overflow-hidden">
                    <div className="bg-muted/10 px-3 py-2 text-xs font-medium text-muted-foreground border-b border-border/40">
                      Transaktions-Journal
                    </div>
                    <p className="px-3 py-2 text-xs text-muted-foreground border-b border-border/40">
                      Automatische Zeitvorschläge: gleicher Tag, maximal {CARD_SUGGESTION_WINDOW_MINUTES} Minuten vor oder nach der Zahlung, Rechnungsbetrag höchstens Kartenbetrag.
                      Auch als „bar“ markierte Kassenrechnungen werden berücksichtigt. Bei mehreren Treffern bitte auswählen.
                      Ohne gemeinsame Rechnungs-ID bitte prüfen. Jede Rechnung wird nur einmal verwendet.
                      Trinkgeld = Kartenbetrag − Rechnungsbetrag, nur bei zugeordneten Zahlungen.
                    </p>
                    <div data-testid="card-table-scroll" className="overflow-x-auto">
                      <table className="w-full min-w-[720px] text-sm">
                        <thead className="bg-muted/10 text-xs text-muted-foreground">
                          <tr>
                            <th className="px-3 py-2 text-left font-medium">Zeit (Berlin) / Zahlung</th>
                            <th className="px-3 py-2 text-left font-medium">Zugehörige Rechnung</th>
                            <th className="px-3 py-2 text-right font-medium">Kartenbetrag</th>
                            <th className="px-3 py-2 text-right font-medium">Rechnungsbetrag</th>
                            <th className="px-3 py-2 text-right font-medium">Trinkgeld</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/30">
                          {cardReconciliation.rows.map(({ tx, invoice, invoices, invoiceAmount, tip, difference, automatic, ambiguous, candidateInvoices, timeGapSeconds }) => (
                            <tr key={tx.id} className="hover:bg-muted/20">
                              <td className="px-3 py-2.5">
                                <div className="font-mono text-xs">{formatCardTime(tx.timestamp)}</div>
                                <div className="text-xs text-muted-foreground">{tx.paymentType ?? "Karte"} · {tx.status}</div>
                              </td>
                              <td className="px-3 py-2.5">
                                <div className={invoice ? "font-medium" : "text-amber-400 text-xs"}>
                                  {invoice ? invoices.map(item => `Rechnung ${item.bonNr} · Tisch ${item.tableId}`).join(" + ") : ambiguous ? "Zuordnung nicht eindeutig" : "Keine Rechnung zugeordnet"}
                                </div>
                                {invoice && (
                                  <div className="text-xs text-muted-foreground">
                                    {formatTime(invoice.timestamp)} · {automatic ? "Automatischer Vorschlag" : "Manuell zugeordnet"}
                                    {automatic && timeGapSeconds !== null && ` · Zeitabstand ${Math.floor(timeGapSeconds / 60)} Min. ${timeGapSeconds % 60} Sek.`}
                                  </div>
                                )}
                                {!invoice && candidateInvoices.length > 0 && (
                                  <ul className="mt-1 space-y-1 text-xs text-muted-foreground">
                                    {candidateInvoices.map(candidate => (
                                      <li key={invoiceKey(candidate)}>
                                        Mögliche Rechnung {candidate.bonNr} · Tisch {candidate.tableId} · {formatTime(candidate.timestamp)} · {formatEur(candidate.brutto)}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                                <InvoiceAssignment
                                  transactionId={tx.id}
                                  invoices={rechnungen.filter(r => r.bonNr.trim() && r.brutto > 0 && r.timestamp.slice(0, 10) === berlinBusinessDate(tx.timestamp))}
                                  selected={cardInvoiceOverrides[tx.id] ?? invoices.map(invoiceKey)}
                                  unavailableElsewhere={new Set([
                                    ...Object.entries(cardInvoiceOverrides).filter(([id]) => id !== tx.id).flatMap(([, keys]) => keys),
                                    ...cardReconciliation.rows.filter(row => row.tx.id !== tx.id).flatMap(row => row.invoices.map(invoiceKey)),
                                  ])}
                                  disabled={!canReconcile || savedCardDecisions.busy || !isEligibleCardPayment(tx) || berlinBusinessDate(tx.timestamp) !== berlinBusinessDate()}
                                  busy={savedCardDecisions.busy}
                                  revision={savedCardDecisions.revision}
                                  error={savedCardDecisions.error}
                                  onSave={(keys, revision) => savedCardDecisions.requestDecision(tx.id, keys, revision)}
                                />
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-semibold text-blue-400">{formatEur(tx.amount)}</td>
                              <td className="px-3 py-2.5 text-right font-mono">{invoiceAmount !== null ? formatEur(invoiceAmount) : "—"}</td>
                              <td className="px-3 py-2.5 text-right font-mono text-emerald-400">
                                {tip !== null ? formatEur(tip) : "—"}
                                {difference !== null && difference < 0 && (
                                  <div className="text-xs text-amber-400">Fehlbetrag {formatEur(-difference)}</div>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot className="border-t-2 border-border bg-muted/10">
                          <tr className="font-semibold">
                            <td colSpan={2} className="px-3 py-3">Gesamtsumme</td>
                            <td className="px-3 py-3 text-right font-mono text-blue-400">{formatEur(cardReconciliation.rows.reduce((sum, row) => sum + Math.round(row.tx.amount * 100), 0) / 100)}</td>
                            <td className="px-3 py-3 text-right font-mono">{formatEur(cardReconciliation.invoiceTotal)}</td>
                            <td className="px-3 py-3 text-right font-mono text-emerald-400">{formatEur(cardReconciliation.tipTotal)}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                    <div className="px-3 py-2 text-xs text-muted-foreground border-t border-border/40 space-y-1">
                      <p>Rechnungssumme und Trinkgeld berücksichtigen nur zugeordnete Zahlungen ({formatEur(cardReconciliation.matchedPaymentTotal)} Kartenbetrag).</p>
                      {cardReconciliation.unmatchedCount > 0 && (
                        <p className="text-amber-400">{cardReconciliation.unmatchedCount} Zahlung(en) über {formatEur(cardReconciliation.unmatchedTotal)} nicht zugeordnet – nicht als Trinkgeld gewertet.</p>
                      )}
                      {cardReconciliation.shortfallTotal < 0 && (
                        <p className="text-amber-400">Fehlbetrag bei zugeordneten Rechnungen: {formatEur(-cardReconciliation.shortfallTotal)} – bitte Zuordnung oder Teilzahlung prüfen.</p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <HistoricalCardReconciliation />

          {/* Offene Rechnungen */}
          {offeneRechnungen.length > 0 && (
            <div className="min-w-0 bg-card border border-amber-500/30 rounded-xl overflow-hidden shadow-lg">
              <div className="px-5 py-4 border-b border-border bg-amber-500/5 flex flex-wrap gap-3 justify-between items-center">
                <h3 className="font-semibold flex flex-wrap items-center gap-2">
                  <CreditCard className="w-4 h-4 text-amber-500" /> Offene Rechnungen
                  <span className="text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded-md font-normal">{offeneRechnungen.length} Tische</span>
                </h3>
                <div className="flex items-center gap-3">
                  <span className="font-mono font-semibold text-amber-400">
                    {formatEur(offeneRechnungen.reduce((s, o) => s + o.brutto, 0))}
                  </span>
                  <button
                    onClick={exportOffeneRechnungenCsv}
                    className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground bg-muted/30 hover:bg-muted/50 border border-border/50 px-2.5 py-1.5 rounded-md transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" />
                    CSV
                  </button>
                </div>
              </div>
              <div className="divide-y divide-border/30">
                {offeneRechnungen.map((o) => (
                  <div key={o.tableId} className="flex flex-wrap gap-3 items-center justify-between px-5 py-3 hover:bg-muted/10 transition-colors">
                    <div className="min-w-0 flex flex-wrap items-center gap-4">
                      <span className="font-mono text-sm font-medium w-24">Tisch {o.tableId}</span>
                      <span className="text-xs text-muted-foreground">
                        seit {formatTime(o.openedAt)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {o.itemCount} {o.itemCount === 1 ? "Position" : "Positionen"}
                      </span>
                    </div>
                    <span className="font-mono font-semibold text-lg text-amber-400">{formatEur(o.brutto)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Rechnungsjournal */}
          {rechnungen.length > 0 && (
            <div className="min-w-0 bg-card border border-border rounded-xl overflow-hidden shadow-lg">
              <div className="px-5 py-4 border-b border-border bg-muted/10 flex flex-wrap gap-3 justify-between items-center">
                <h3 className="font-semibold flex flex-wrap items-center gap-2">
                  <BookOpen className="w-4 h-4 text-primary" /> Rechnungsjournal
                  <span className="text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded-md font-normal">{rechnungen.length} Rechnungen</span>
                </h3>
                <button
                  onClick={exportRechnungenCsv}
                  className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground bg-muted/30 hover:bg-muted/50 border border-border/50 px-2.5 py-1.5 rounded-md transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV
                </button>
              </div>
              <div data-testid="invoice-table-scroll" className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border/50 bg-muted/5 text-xs text-muted-foreground">
                      <th className="text-left px-4 py-2 font-medium w-20">Start</th>
                      <th className="text-left px-4 py-2 font-medium w-20">Ende</th>
                      <th className="text-right px-4 py-2 font-medium whitespace-nowrap">Dauer (Min.)</th>
                      <th className="text-left px-4 py-2 font-medium w-28">Tisch</th>
                      <th className="text-left px-4 py-2 font-medium w-16">Zahlung</th>
                      <th className="text-right px-4 py-2 font-medium">19% Brutto</th>
                      <th className="text-right px-4 py-2 font-medium">19% MwSt</th>
                      <th className="text-right px-4 py-2 font-medium">7% Brutto</th>
                      <th className="text-right px-4 py-2 font-medium">7% MwSt</th>
                      {rechnungen.some(r => r.bruttoSteuerFrei !== 0) && (
                        <th className="text-right px-4 py-2 font-medium">Stfr.</th>
                      )}
                      <th className="text-right px-4 py-2 font-medium w-24">Gesamt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/30">
                    {getRechnungsZeitbloecke().flatMap((block) => [
                      ...block.rows.map((r) => (
                        <tr key={`${r.bonNr}-${r.timestamp}`} className="hover:bg-muted/20 transition-colors">
                          <td className="px-4 py-2 font-mono text-xs text-muted-foreground">{formatTime(r.openedAt)}</td>
                          <td className="px-4 py-2 font-mono text-xs text-muted-foreground">{formatTime(r.timestamp)}</td>
                          <td className="px-4 py-2 text-right font-mono text-xs font-semibold">
                            {(() => {
                              const dauerMinuten = rechnungDauerMinuten(r.openedAt, r.timestamp);
                              return dauerMinuten === null ? "—" : `${dauerMinuten} min`;
                            })()}
                          </td>
                          <td className="px-4 py-2">
                            <span className="bg-muted/50 text-muted-foreground text-xs px-2 py-0.5 rounded">
                              Tisch {r.tableId}
                            </span>
                          </td>
                          <td className="px-4 py-2">
                            <span className={`text-xs px-1.5 py-0.5 rounded capitalize ${
                              r.paymentType === "bar"
                                ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                                : "bg-blue-500/10 text-blue-400 border border-blue-500/20"
                            }`}>
                              {r.paymentType}
                            </span>
                          </td>
                          <td className="px-4 py-2 text-right font-mono text-xs">{r.brutto19 > 0 ? formatEur(r.brutto19) : "—"}</td>
                          <td className="px-4 py-2 text-right font-mono text-xs text-primary/70">{r.vat19 > 0 ? formatEur(r.vat19) : "—"}</td>
                          <td className="px-4 py-2 text-right font-mono text-xs">{r.brutto7 > 0 ? formatEur(r.brutto7) : "—"}</td>
                          <td className="px-4 py-2 text-right font-mono text-xs text-primary/70">{r.vat7 > 0 ? formatEur(r.vat7) : "—"}</td>
                          {rechnungen.some(r2 => r2.bruttoSteuerFrei !== 0) && (
                            <td className="px-4 py-2 text-right font-mono text-xs text-sky-400">{r.bruttoSteuerFrei !== 0 ? formatEur(r.bruttoSteuerFrei) : "—"}</td>
                          )}
                          <td className="px-4 py-2 text-right font-mono font-semibold">{formatEur(r.brutto)}</td>
                        </tr>
                      )),
                      <tr key={`subtotal-${block.label}`} className="border-y-2 border-primary/25 bg-primary/10 font-semibold">
                        <td className="px-4 py-2 text-xs text-primary">Zwischensumme</td>
                        <td className="px-4 py-2 text-xs text-primary whitespace-nowrap">{block.label}</td>
                        <td className="px-4 py-2" />
                        <td className="px-4 py-2" />
                        <td className="px-4 py-2 text-xs text-muted-foreground">{block.rows.length} Rechnungen</td>
                        <td className="px-4 py-2 text-right font-mono text-xs">{formatEur(block.rows.reduce((sum, r) => sum + r.brutto19, 0))}</td>
                        <td className="px-4 py-2 text-right font-mono text-xs text-primary/70">{formatEur(block.rows.reduce((sum, r) => sum + r.vat19, 0))}</td>
                        <td className="px-4 py-2 text-right font-mono text-xs">{formatEur(block.rows.reduce((sum, r) => sum + r.brutto7, 0))}</td>
                        <td className="px-4 py-2 text-right font-mono text-xs text-primary/70">{formatEur(block.rows.reduce((sum, r) => sum + r.vat7, 0))}</td>
                        {rechnungen.some(r => r.bruttoSteuerFrei !== 0) && (
                          <td className="px-4 py-2 text-right font-mono text-xs text-sky-400">{formatEur(block.rows.reduce((sum, r) => sum + r.bruttoSteuerFrei, 0))}</td>
                        )}
                        <td className="px-4 py-2 text-right font-mono text-base text-primary">{formatEur(block.rows.reduce((sum, r) => sum + r.brutto, 0))}</td>
                      </tr>,
                    ])}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-border bg-muted/10 font-semibold text-sm">
                      <td className="px-4 py-2 text-muted-foreground text-xs">Gesamt</td>
                      <td className="px-4 py-2" />
                      <td className="px-4 py-2" />
                      <td className="px-4 py-2" />
                      <td className="px-4 py-2" />
                      <td className="px-4 py-2 text-right font-mono text-xs">{formatEur(rechnungen.reduce((s, r) => s + r.brutto19, 0))}</td>
                      <td className="px-4 py-2 text-right font-mono text-xs text-primary/70">{formatEur(rechnungen.reduce((s, r) => s + r.vat19, 0))}</td>
                      <td className="px-4 py-2 text-right font-mono text-xs">{formatEur(rechnungen.reduce((s, r) => s + r.brutto7, 0))}</td>
                      <td className="px-4 py-2 text-right font-mono text-xs text-primary/70">{formatEur(rechnungen.reduce((s, r) => s + r.vat7, 0))}</td>
                      {rechnungen.some(r => r.bruttoSteuerFrei !== 0) && (
                        <td className="px-4 py-2 text-right font-mono text-xs text-sky-400">{formatEur(rechnungen.reduce((s, r) => s + r.bruttoSteuerFrei, 0))}</td>
                      )}
                      <td className="px-4 py-2 text-right font-mono text-base">{formatEur(rechnungen.reduce((s, r) => s + r.brutto, 0))}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}

          {/* Live Bon-Feed */}
          <div id="live-bon-feed" className="min-w-0 bg-card border border-border rounded-xl overflow-hidden shadow-lg">
            <div className="px-5 py-4 border-b border-border bg-muted/10 flex flex-wrap gap-3 justify-between items-center">
              <h3 className="font-semibold flex flex-wrap items-center gap-2">
                <Activity className="w-4 h-4 text-primary" /> Live Bon-Feed
                <span className="text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded-md font-normal">{visibleBonpos.length} Pos.</span>
                {visibleBonpos.some(p => p.storno) && (
                  <span className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 px-2 py-0.5 rounded-md font-normal flex items-center gap-1">
                    <XCircle className="w-3 h-3" />
                    {visibleBonpos.filter(p => p.storno).length} Storno
                  </span>
                )}
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  aria-pressed={!showTablesWithoutInvoice}
                  onClick={() => setShowTablesWithoutInvoice(show => !show)}
                  className={`flex items-center gap-1.5 text-xs font-medium border px-2.5 py-1.5 rounded-md transition-colors ${showTablesWithoutInvoice ? "bg-muted/30 text-muted-foreground border-border/50 hover:bg-muted/50" : "bg-primary text-primary-foreground border-primary"}`}
                >
                  {showTablesWithoutInvoice ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  Tische ohne Rechnungsnummer {showTablesWithoutInvoice ? "ausblenden" : "einblenden"}
                </button>
                <button
                  onClick={exportBonFeedCsv}
                  className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground bg-muted/30 hover:bg-muted/50 border border-border/50 px-2.5 py-1.5 rounded-md transition-colors mr-2"
                >
                  <Download className="w-3.5 h-3.5" />
                  CSV
                </button>
                <ArrowUpDown className="w-3.5 h-3.5 text-muted-foreground" />
                 {(["zeit", "tisch", "artikel", "mwst"] as BonSort[]).map((s) => (
                  <button
                    key={s}
                    onClick={() => setBonSort(s)}
                    className={`px-3 py-1 rounded text-xs font-medium transition-colors ${bonSort === s ? "bg-primary text-primary-foreground" : "bg-muted/40 text-muted-foreground hover:bg-muted"}`}
                  >
                     {s === "zeit" ? "Zeit" : s === "tisch" ? "Tisch" : s === "artikel" ? "Artikel" : "MwSt"}
                  </button>
                ))}
              </div>
            </div>

            <div className="px-5 py-3 border-b border-border/50 space-y-2">
              <label htmlFor="bon-feed-search" className="block text-xs font-medium text-muted-foreground">
                Im Live-Bon-Feed suchen
              </label>
              <div className="relative">
                <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
                <Input
                  id="bon-feed-search"
                  type="search"
                  value={bonSearch}
                  onChange={event => setBonSearch(event.target.value)}
                  placeholder="Artikel, Tisch, Warengruppe oder Steuersatz, z. B. 19%"
                  className="w-full min-w-0 pl-9 pr-11"
                  aria-describedby="bon-feed-search-help"
                  onKeyDown={event => { if (event.key === "Escape") setBonSearch(""); }}
                />
                {bonSearch && (
                  <button type="button" aria-label="Bon-Feed-Suche zurücksetzen"
                    onClick={() => setBonSearch("")}
                    className="absolute right-1 top-1/2 -translate-y-1/2 p-2 rounded text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                    <XCircle className="w-4 h-4" />
                  </button>
                )}
              </div>
              <p id="bon-feed-search-help" className="text-xs text-muted-foreground" aria-live="polite">
                {hasBonSearch ? `${visibleBonpos.length} von ${invoiceFilteredBonpos.length} Positionen gefunden. ` : ""}
                Suche in den geladenen Positionen. Mehrere Begriffe kombinierbar. Summen und CSV folgen der Auswahl.
              </p>
            </div>
            {!showTablesWithoutInvoice && (
              <p className="px-5 py-2 text-xs text-muted-foreground border-b border-border/50">
                Nur Tische mit Rechnungsnummer · {bonpos.length - invoiceFilteredBonpos.length} Positionen ohne Rechnungsnummer ausgeblendet. Gesamtsumme und CSV berücksichtigen nur sichtbare Positionen.
              </p>
            )}
            {visibleBonpos.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-muted-foreground italic" role="status">
                {hasBonSearch ? "Keine passenden Positionen gefunden · Gesamtsumme 0,00 €"
                  : bonpos.length > 0 ? "Keine Positionen für Tische mit Rechnungsnummer · Gesamtsumme 0,00 €" : "Keine Positionen gefunden"}
              </div>
            ) : (
              <div data-testid="bon-table-scroll" className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border/50 bg-muted/5 text-xs text-muted-foreground">
                      <th className="text-left px-4 py-2 font-medium w-20">Zeit</th>
                      <th className="text-left px-4 py-2 font-medium w-24">Tisch</th>
                      <th className="text-left px-4 py-2 font-medium">Artikel</th>
                      <th className="text-left px-4 py-2 font-medium w-24">Kategorie</th>
                      <th className="text-right px-4 py-2 font-medium w-16">MwSt</th>
                      <th className="text-right px-4 py-2 font-medium w-24">Betrag</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/30">
                    {(() => {
                       const sorted = sortBonpos(visibleBonpos, bonSort);

                      const posRow = (pos: typeof bonpos[0], idx: number) => (
                        <tr
                          key={`${pos.bonId}-${pos.timestamp}-${idx}`}
                          className={`transition-colors ${
                            pos.storno
                              ? "bg-red-500/5 hover:bg-red-500/10"
                              : "hover:bg-muted/20"
                          }`}
                        >
                          <td className="px-4 py-2 font-mono text-xs text-muted-foreground">{formatTime(pos.timestamp)}</td>
                          <td className="px-4 py-2 whitespace-nowrap">
                            <span className="bg-muted/50 text-muted-foreground text-xs px-2 py-0.5 rounded">
                              Tisch {pos.tableId}
                            </span>
                          </td>
                          <td className="px-4 py-2 font-medium">
                            <div className="flex items-center gap-2">
                              {pos.storno && (
                                <XCircle className="w-3.5 h-3.5 text-red-400 shrink-0" />
                              )}
                              <span className={`${pos.storno ? "line-through text-red-400/70" : ""}`}>
                                <span className={`mr-1.5 ${pos.storno ? "text-red-400/70" : "text-primary"}`}>{pos.quantity}×</span>
                                {pos.itemName}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-2 text-xs text-muted-foreground">{pos.category}</td>
                          <td className="px-4 py-2 text-right">
                            <span className={`text-[10px] border px-1.5 py-0.5 rounded ${
                              pos.storno
                                ? "border-red-500/30 text-red-400/70"
                                : "border-border/60 text-muted-foreground"
                            }`}>
                               {vatLabel(pos.vatGroup)}
                            </span>
                          </td>
                          <td className={`px-4 py-2 text-right font-mono font-semibold ${pos.storno ? "text-red-400" : ""}`}>
                            {pos.storno ? `−${formatEur(Math.abs(pos.brutto))}` : formatEur(pos.brutto)}
                          </td>
                        </tr>
                      );

                      if (bonSort !== "tisch" && bonSort !== "artikel") return sorted.map(posRow);

                      const groupKey = (pos: typeof bonpos[0]) =>
                        bonSort === "artikel" ? (pos.itemName ?? "") : String(pos.tableId ?? "");

                      const groups: { label: string; rows: typeof bonpos }[] = [];
                      for (const pos of sorted) {
                        const key = groupKey(pos);
                        const last = groups[groups.length - 1];
                        if (last && last.label === key) {
                          last.rows.push(pos);
                        } else {
                          groups.push({ label: key, rows: [pos] });
                        }
                      }

                       if (bonSort === "artikel") {
                         return groups.flatMap((group, gi) => [
                           ...group.rows.map((pos, idx) => posRow(pos, gi * 1000 + idx)),
                           <tr key={`subtotal-${gi}`} className="bg-muted/20 border-t border-border/60">
                             <td className="px-4 py-1.5 text-xs text-muted-foreground">Summe</td>
                             <td className="px-4 py-1.5" />
                             <td className="px-4 py-1.5 font-medium text-sm">
                               <span className="text-primary mr-1.5">
                                 {group.rows.filter(p => !p.storno).reduce((s, p) => s + (p.quantity ?? 1), 0)}×
                               </span>
                               {group.label}
                             </td>
                             <td className="px-4 py-1.5" />
                             <td className="px-4 py-1.5" />
                             <td className="px-4 py-1.5 text-right font-mono font-semibold text-primary">
                               {formatEur(group.rows.reduce((s, p) => s + (p.brutto ?? 0), 0))}
                             </td>
                           </tr>,
                         ]);
                       }

                       return groups.flatMap((tableGroup, gi) => {
                         const vatGroups: { label: string; vatGroup: number | null | undefined; rows: typeof bonpos }[] = [];
                         for (const pos of tableGroup.rows) {
                           const last = vatGroups[vatGroups.length - 1];
                           if (last && vatSortOrder(last.vatGroup) === vatSortOrder(pos.vatGroup)) {
                             last.rows.push(pos);
                           } else {
                             vatGroups.push({ label: vatLabel(pos.vatGroup), vatGroup: pos.vatGroup, rows: [pos] });
                           }
                         }

                          const vatRows = vatGroups.flatMap((vatGroup, vgi) => [
                           ...vatGroup.rows.map((pos, idx) => posRow(pos, gi * 100000 + vgi * 1000 + idx)),
                           <tr key={`subtotal-${gi}-${vgi}`} className="bg-muted/20 border-t border-border/60">
                             <td className="px-4 py-1.5 text-xs text-muted-foreground">Zwischensumme</td>
                             <td className="px-4 py-1.5 whitespace-nowrap">
                               <span className="bg-primary/10 text-primary text-xs px-2 py-0.5 rounded font-medium">
                                 Tisch {tableGroup.label}
                               </span>
                             </td>
                             <td className="px-4 py-1.5 font-medium text-sm">
                               {vatGroup.rows.filter(p => !p.storno).reduce((s, p) => s + (p.quantity ?? 1), 0)}× Positionen
                             </td>
                             <td className="px-4 py-1.5" />
                             <td className="px-4 py-1.5 text-right">
                               <span className="text-[10px] border border-primary/30 text-primary px-1.5 py-0.5 rounded">
                                 {vatGroup.label}
                               </span>
                             </td>
                             <td className="px-4 py-1.5 text-right font-mono font-semibold text-primary">
                               {formatEur(vatGroup.rows.reduce((s, p) => s + (p.brutto ?? 0), 0))}
                             </td>
                           </tr>,
                         ]);

                          const tableTotal = tableGroup.rows
                            .filter((pos) => pos.vatGroup === 1 || pos.vatGroup === 2)
                            .reduce((sum, pos) => sum + (pos.brutto ?? 0), 0);
                          const tableQuantity = tableGroup.rows
                            .filter((pos) => !pos.storno)
                            .reduce((sum, pos) => sum + (pos.quantity ?? 1), 0);

                          const shares = revenueShares({
                            brutto19: tableGroup.rows.filter(p => p.vatGroup === 1).reduce((sum, p) => sum + p.brutto, 0),
                            brutto7: tableGroup.rows.filter(p => p.vatGroup === 2).reduce((sum, p) => sum + p.brutto, 0),
                            bruttoSteuerFrei: 0,
                          });
                          const receiptRows = rechnungen.filter(r => r.tableId === tableGroup.label).map(r => {
                            const receiptShares = revenueShares(r);
                            return (
                              <tr key={`receipt-${r.tableId}-${r.bonNr}-${r.timestamp}`} className="bg-muted/20 border-t border-border/60">
                                <td className="px-4 py-2 text-xs text-muted-foreground">{formatTime(r.timestamp)}</td>
                                <td className="px-4 py-2 text-xs whitespace-nowrap">Tisch {r.tableId}</td>
                                <td className="px-4 py-2 text-sm">
                                  <div className="font-semibold">Rechnung {r.bonNr}</div>
                                  <div className="text-xs text-muted-foreground">
                                    Küche {formatPercent(receiptShares.kitchenPercent)} · Getränke {formatPercent(receiptShares.drinksPercent)}
                                  </div>
                                </td>
                                <td className="px-4 py-2 text-xs text-muted-foreground">Abgeschlossen</td>
                                <td className="px-4 py-2 text-right text-xs text-muted-foreground">7% + 19%</td>
                                <td className="px-4 py-2 text-right font-mono font-semibold">{formatEur(receiptShares.total)}</td>
                              </tr>
                            );
                          });
                          return [
                            ...vatRows,
                            ...receiptRows,
                            <tr key={`table-total-${gi}`} className="bg-primary/10 border-y-2 border-primary/30">
                              <td className="px-4 py-2 text-xs font-semibold text-primary">Gesamtsumme</td>
                              <td className="px-4 py-2 whitespace-nowrap">
                                <span className="bg-primary text-primary-foreground text-xs px-2 py-0.5 rounded font-semibold">
                                  Tisch {tableGroup.label}
                                </span>
                              </td>
                              <td className="px-4 py-2 font-semibold text-sm">
                                {tableQuantity}× Positionen
                                <div className="text-xs font-normal text-muted-foreground">
                                  Küche {formatPercent(shares.kitchenPercent)} · Getränke {formatPercent(shares.drinksPercent)}
                                </div>
                              </td>
                              <td className="px-4 py-2" />
                              <td className="px-4 py-2 text-right text-xs font-medium text-primary">inkl. MwSt</td>
                              <td className="px-4 py-2 text-right font-mono text-base font-bold text-primary">
                                {formatEur(tableTotal)}
                              </td>
                            </tr>,
                          ];
                       });
                    })()}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-border bg-muted/10 font-semibold text-sm">
                      <td className="px-4 py-2 text-primary text-xs font-semibold whitespace-nowrap">
                        Gesamtsumme aller Transaktionen
                      </td>
                      <td className="px-4 py-2" />
                      <td className="px-4 py-2">
                        <span className="text-primary mr-1.5">
                          {visibleBonpos.length}
                        </span>
                        Transaktionen
                        {visibleBonpos.some(p => p.storno) && (
                          <span className="ml-2 text-xs text-red-400/70">
                            ({visibleBonpos.filter(p => p.storno).length} Storno)
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2" />
                      <td className="px-4 py-2" />
                      <td className="px-4 py-2 text-right font-mono text-base">
                         {formatEur(bonFeedGesamtAlleTransaktionen)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

        </div>
      )}

    </div>
  );
}
