import { eq, like, sql } from "drizzle-orm";
import { appSettingsTable, db } from "@workspace/db";
import { decrypt, encrypt } from "./sumupCredentials";
import { enqueueRecords, type ArchiveRecord, type ArchiveQueue } from "./monthlyArchiveCsv";

const prefix = "monthly_archive_v1:";
const empty = (): ArchiveQueue => ({ latest: {}, pending: [] });

function decode(value?: string): ArchiveQueue {
  if (value === undefined) return empty();
  const state = JSON.parse(decrypt(value)) as ArchiveQueue;
  if (!state || !Array.isArray(state.pending) || !state.latest || typeof state.latest !== "object") {
    throw new Error("Monthly archive queue is unreadable; retained unchanged");
  }
  return state;
}

async function update(month: string, change: (queue: ArchiveQueue) => ArchiveQueue): Promise<void> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Invalid archive month");
  const key = prefix + month;
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    const [row] = await tx.select().from(appSettingsTable).where(eq(appSettingsTable.key, key)).limit(1);
    const before = decode(row?.encryptedValue);
    const after = change(before);
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    const encryptedValue = encrypt(JSON.stringify(after));
    await tx.insert(appSettingsTable).values({ key, encryptedValue })
      .onConflictDoUpdate({ target: appSettingsTable.key, set: { encryptedValue, updatedAt: new Date() } });
  });
}

export async function queueMonthlyRecords(records: ArchiveRecord[], capturedAt: string): Promise<void> {
  const byMonth = new Map<string, ArchiveRecord[]>();
  for (const record of records) {
    const batch = byMonth.get(record.month) ?? [];
    batch.push(record); byMonth.set(record.month, batch);
  }
  for (const [month, batch] of byMonth) {
    const notes = [
      ["Versionen", "Nur neue oder geänderte Datensätze werden angefügt. Alte Zeilen bleiben erhalten. Für aktuelle Werte die letzte Zeile pro Datensatz-ID verwenden; nicht sämtliche Versionen aufsummieren."],
      ["Zeitangaben", "Geschäftstage und Journalzeiten gelten in Europe/Berlin. Erfasst-am-Zeit und SumUp-Originalzeiten sind UTC."],
      ["Trinkgeld", "Zuordnungen enthalten gespeicherte manuelle Entscheidungen je Revision. Für den gültigen Abgleich nur die höchste Revision je Geschäftstag verwenden. Kartenabgleich enthält nur manuelle Zuordnungen, deren Rechnungs- und Zahlungsdaten verfügbar waren. Fehlende Beträge sind keine Nullwerte. Automatische UI-Vorschläge sind nicht bestätigt."],
      ["Momentaufnahmen", "Tageswerte und offene Rechnungen sind veränderliche Momentaufnahmen, keine zusätzlichen Buchungen. Entfernte offene Tische werden nicht als Abschluss interpretiert. Der Abschluss steht in rechnungen_v1.csv."],
      ["Vollständigkeit", "Erfasst werden ab Aktivierung die tatsächlich verfügbaren Journal-, Gäste-, Zahlungs- und Zuordnungsdaten. Vorher gelöschte oder während eines Ausfalls nie gelesene Quelldaten lassen sich nicht rekonstruieren."],
    ].map(([topic, text]) => ({
      month, table: "hinweise", id: topic, values: [month, topic, text],
    }));
    await update(month, state => enqueueRecords(state, [...notes, ...batch], capturedAt));
  }
}

export async function pendingMonthlyRecords() {
  const rows = await db.select().from(appSettingsTable).where(like(appSettingsTable.key, `${prefix}%`));
  return rows.map(row => ({ month: row.key.slice(prefix.length), events: decode(row.encryptedValue).pending }))
    .filter(batch => batch.events.length > 0);
}

/** Read-only access; never acknowledge or remove records when opening history. */
export async function readMonthlyArchiveQueue(month: string): Promise<ArchiveQueue> {
  const [row] = await db.select().from(appSettingsTable)
    .where(eq(appSettingsTable.key, prefix + month)).limit(1);
  return decode(row?.encryptedValue);
}

export async function acknowledgeMonthlyRecords(month: string, versions: Set<string>): Promise<void> {
  await update(month, state => ({
    ...state, pending: state.pending.filter(event => !versions.has(event.version)),
  }));
}
