import { useEffect, useState } from "react";
import {
  getSumupAuthStatus, getSumupTransactions,
  getGetSumupAuthStatusQueryKey, getGetSumupTransactionsQueryKey,
  useGetSumupAuthStatus, useGetSumupTransactions,
} from "@workspace/api-client-react";
import { berlinBusinessDate } from "@workspace/umsatz-reporting";
import { withRequestDeadline } from "@/lib/requestDeadline";

export function useSumupLiveData() {
  const [businessDate, setBusinessDate] = useState(berlinBusinessDate);
  useEffect(() => {
    const timer = setInterval(() => setBusinessDate(berlinBusinessDate()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const status = useGetSumupAuthStatus({ query: {
    queryKey: getGetSumupAuthStatusQueryKey(), refetchInterval: 30_000,
    retry: false, refetchOnWindowFocus: true,
    queryFn: ({ signal }) => withRequestDeadline(inner => getSumupAuthStatus({ signal: inner }), signal),
  } });
  // Fetch independently: a failed merchant-status check must not hide payments.
  // A new query key at midnight prevents yesterday's successful data becoming today's.
  const payments = useGetSumupTransactions({ query: {
    queryKey: [...getGetSumupTransactionsQueryKey(), businessDate], refetchInterval: 30_000,
    retry: false, refetchOnWindowFocus: true,
    queryFn: ({ signal }) => withRequestDeadline(inner => getSumupTransactions({ signal: inner }), signal),
  } });
  const disconnected = (!status.isError && status.data?.connected === false)
    || (!payments.isError && payments.data?.connected === false);
  const data = payments.data;
  const sameDay = data && (data.businessDate
    ? data.businessDate === businessDate
    : data.transactions.every(tx => berlinBusinessDate(tx.timestamp) === businessDate));
  const visiblePayments = sameDay && !disconnected ? data : undefined;
  const stale = status.isError || payments.isError
    || (!!visiblePayments && Date.now() - payments.dataUpdatedAt > 60_000)
    || (!!data && !sameDay);
  const lastUpdated = visiblePayments
    ? new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", timeStyle: "medium" })
      .format(new Date(payments.dataUpdatedAt))
    : null;
  return {
    businessDate, auth: status.data, data: visiblePayments, disconnected, stale, lastUpdated,
    ready: !!visiblePayments?.connected && status.data?.connected === true && !stale,
    refreshing: status.isFetching || payments.isFetching,
    retry: () => { void status.refetch(); void payments.refetch(); },
  };
}
