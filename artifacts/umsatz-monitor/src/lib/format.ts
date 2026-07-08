export const formatEur = (amount: number | null | undefined): string => {
  if (amount == null) return "0,00 €";
  return new Intl.NumberFormat('de-DE', { 
    style: 'currency', 
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(amount);
};

export const formatNum = (num: number | null | undefined): string => {
  if (num == null) return "0";
  return new Intl.NumberFormat('de-DE').format(num);
};

export const formatPercent = (pct: number | null | undefined): string => {
  if (pct == null) return "0,00 %";
  // The input is expected to be e.g. 19 for 19%
  return new Intl.NumberFormat('de-DE', { 
    style: 'percent', 
    minimumFractionDigits: 2,
    maximumFractionDigits: 2 
  }).format(pct / 100);
};

export const formatTime = (isoString: string | null | undefined): string => {
  if (!isoString) return '--:--:--';
  // roc.Kasse schreibt Lokalzeit (MESZ) mit falschem Z-Suffix.
  // Direkt aus dem ISO-String lesen verhindert Browser-Timezone-Konvertierung.
  const match = isoString.match(/T(\d{2}:\d{2}:\d{2})/);
  if (match) return match[1];
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return '--:--:--';
  return d.toLocaleTimeString('de-DE', { 
    hour: '2-digit', 
    minute: '2-digit', 
    second: '2-digit' 
  });
};

export const formatMinutes = (mins: number | null | undefined): string => {
  if (mins == null) return "0 min";
  return `${Math.round(mins)} min`;
};
