import { eq, sql } from "drizzle-orm";
import { appSettingsTable, db } from "@workspace/db";
import { GetCardReconciliationResponse } from "@workspace/api-zod";
import { berlinBusinessDate, decisionInvoiceKeys, invoiceKey, isEligibleCardPayment } from "@workspace/umsatz-reporting";
import type { CardReconciliation, CardReconciliationUpdate } from "@workspace/api-zod";
import { decrypt, encrypt } from "./sumupCredentials";

export class ReconciliationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const settingKey = (day: string) => `card_reconciliation:${day}`;
const emptyState = (businessDate: string): CardReconciliation => ({
  businessDate, revision: 0, decisions: [],
});

function decode(value: string | undefined, day: string): CardReconciliation {
  if (!value) return emptyState(day);
  // Unlike credential fallback reads, a failed decryption must never erase decisions.
  const state = GetCardReconciliationResponse.parse(JSON.parse(decrypt(value)));
  if (state.businessDate !== day) throw new Error("Stored reconciliation day mismatch");
  return state;
}

export async function readCardReconciliation(
  day: string, database: Pick<typeof db, "select"> = db,
): Promise<CardReconciliation> {
  const [row] = await database.select().from(appSettingsTable)
    .where(eq(appSettingsTable.key, settingKey(day))).limit(1);
  return decode(row?.encryptedValue, day);
}

interface Payment {
  id: string; timestamp: string; status: string; currency: string;
  amount: number; paymentType?: string | null;
}
interface Invoice {
  bonNr: string; tableId: string; timestamp: string; brutto: number;
}

export function applyCardDecision(
  current: CardReconciliation,
  input: CardReconciliationUpdate,
  payments: Payment[],
  invoices: Invoice[],
  today = berlinBusinessDate(),
): CardReconciliation {
  if (input.businessDate !== today || current.businessDate !== today) {
    throw new ReconciliationError(400, "Der Geschäftstag hat gewechselt. Bitte Abgleich neu laden.");
  }
  if (input.revision !== current.revision) {
    throw new ReconciliationError(409, "Der Abgleich wurde auf einem anderen Gerät geändert. Bitte erneut auswählen.");
  }
  const tx = payments.find(payment => payment.id === input.transactionId);
  if (!tx || !isEligibleCardPayment(tx) || berlinBusinessDate(tx.timestamp) !== today) {
    throw new ReconciliationError(400, "Diese Kartenzahlung gehört nicht zum Geschäftstag oder ist ungültig.");
  }
  if ((input.invoiceKeys === undefined) === (input.invoiceKey === undefined)) {
    throw new ReconciliationError(400, "Bitte genau eine Rechnungsauswahl übermitteln.");
  }
  const restoreAutomatic = input.invoiceKeys === null || input.invoiceKey === null;
  const keys = decisionInvoiceKeys(input);
  if (new Set(keys).size !== keys.length) {
    throw new ReconciliationError(400, "Eine Rechnung darf nicht mehrfach in derselben Zahlung vorkommen.");
  }
  for (const key of keys) {
    const invoice = invoices.find(candidate => invoiceKey(candidate) === key);
    if (!invoice || !invoice.bonNr.trim() || !Number.isFinite(invoice.brutto)
      || invoice.brutto <= 0 || invoice.timestamp.slice(0, 10) !== today) {
      throw new ReconciliationError(400, "Diese Rechnung gehört nicht zum Geschäftstag oder ist ungültig.");
    }
    if (current.decisions.some(decision =>
      decision.transactionId !== input.transactionId && decisionInvoiceKeys(decision).includes(key))) {
      throw new ReconciliationError(409, "Diese Rechnung ist bereits einer anderen Kartenzahlung zugeordnet.");
    }
  }
  const decisions = current.decisions.filter(decision => decision.transactionId !== input.transactionId);
  if (!restoreAutomatic) {
    decisions.push({ transactionId: input.transactionId, invoiceKey: keys[0] ?? "", invoiceKeys: keys });
  }
  return { businessDate: today, revision: current.revision + 1, decisions };
}

export async function saveCardDecision(
  input: CardReconciliationUpdate, payments: Payment[], invoices: Invoice[],
  database: Pick<typeof db, "transaction"> = db,
): Promise<CardReconciliation> {
  const key = settingKey(input.businessDate);
  return database.transaction(async transaction => {
    // Serializes first writes as well as existing rows, across processes/devices.
    await transaction.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    const [row] = await transaction.select().from(appSettingsTable)
      .where(eq(appSettingsTable.key, key)).limit(1);
    const state = applyCardDecision(decode(row?.encryptedValue, input.businessDate), input, payments, invoices);
    const encryptedValue = encrypt(JSON.stringify(state));
    await transaction.insert(appSettingsTable).values({ key, encryptedValue })
      .onConflictDoUpdate({
        target: appSettingsTable.key,
        set: { encryptedValue, updatedAt: new Date() },
      });
    return state;
  });
}
