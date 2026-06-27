import { useState, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useGetUmsatzSummary, useGetBonpos, useGetUmsatzStatus, useGetSumupAuthStatus, useGetSumupTransactions, getGetUmsatzSummaryQueryKey, getGetBonposQueryKey, getGetUmsatzStatusQueryKey, getGetSumupAuthStatusQueryKey, getGetSumupTransactionsQueryKey } from "@workspace/api-client-react";
import { formatEur, formatNum, formatTime, formatMinutes } from "@/lib/format";
import { Activity, Clock, FileText, Users, Receipt, Coffee, Utensils, Banknote, CreditCard, Tag, ExternalLink, X, Eye, EyeOff } from "lucide-react";

const SUMUP_LS_KEY = "sumup_token_v1";

interface StoredToken {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  merchantName: string;
  merchantCode: string;
}

export default function Home() {
  const queryClient = useQueryClient();

  const { data: summary, isLoading: isSummaryLoading } = useGetUmsatzSummary({ 
    query: { refetchInterval: 10000, queryKey: getGetUmsatzSummaryQueryKey() } 
  });
  
  const { data: bonpos = [] } = useGetBonpos({ 
    query: { refetchInterval: 10000, queryKey: getGetBonposQueryKey() } 
  });
  
  const { data: status } = useGetUmsatzStatus({ 
    query: { refetchInterval: 10000, queryKey: getGetUmsatzStatusQueryKey() } 
  });

  const { data: sumupAuth } = useGetSumupAuthStatus({
    query: { refetchInterval: 30000, queryKey: getGetSumupAuthStatusQueryKey() }
  });

  const { data: sumupData } = useGetSumupTransactions({
    query: { 
      refetchInterval: 30000, 
      queryKey: getGetSumupTransactionsQueryKey(),
      enabled: sumupAuth?.connected === true,
    }
  });

  // ── Login modal state ──────────────────────────────────────────────────────
  const [showModal, setShowModal] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);

  // ── Auto-restore token from localStorage ──────────────────────────────────
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current || sumupAuth?.connected) return;
    restoredRef.current = true;
    const raw = localStorage.getItem(SUMUP_LS_KEY);
    if (!raw) return;
    try {
      const stored: StoredToken = JSON.parse(raw);
      if (Date.now() >= stored.expiresAt) { localStorage.removeItem(SUMUP_LS_KEY); return; }
      fetch("/api/auth/sumup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(stored),
      }).then(r => {
        if (r.ok) queryClient.invalidateQueries({ queryKey: getGetSumupAuthStatusQueryKey() });
        else localStorage.removeItem(SUMUP_LS_KEY);
      });
    } catch { localStorage.removeItem(SUMUP_LS_KEY); }
  }, [sumupAuth?.connected, queryClient]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError("");
    setIsLoggingIn(true);
    try {
      const res = await fetch("/api/auth/sumup/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: email, password }),
      });
      const data = await res.json();
      if (!res.ok) { setLoginError(data.error ?? "Login fehlgeschlagen"); return; }
      // Store token (NOT password) in localStorage for auto-restore
      const stored: StoredToken = {
        accessToken: data.accessToken,
        refreshToken: data.refreshToken,
        expiresAt: data.expiresAt,
        merchantName: data.merchantName ?? "",
        merchantCode: data.merchantCode ?? "",
      };
      localStorage.setItem(SUMUP_LS_KEY, JSON.stringify(stored));
      await queryClient.invalidateQueries({ queryKey: getGetSumupAuthStatusQueryKey() });
      setShowModal(false);
      setPassword("");
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleDisconnect = async () => {
    localStorage.removeItem(SUMUP_LS_KEY);
    await fetch("/api/auth/sumup/logout");
    queryClient.invalidateQueries({ queryKey: getGetSumupAuthStatusQueryKey() });
    queryClient.invalidateQueries({ queryKey: getGetSumupTransactionsQueryKey() });
  };

  const isEmpty = !isSummaryLoading && (!summary || (summary.brutto === 0 && summary.umsatzfrei === 0 && summary.countOfBill === 0));

  return (
    <div className="min-h-screen bg-background text-foreground p-6 font-sans flex flex-col">
      {/* Header */}
      <header className="flex items-center justify-between border-b border-border/60 pb-5 mb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-3">
            roc.Kasse <span className="text-muted-foreground font-normal text-xl">|</span> 
            <span className="text-primary">{summary?.restaurant || "Umsatz Monitor"}</span>
          </h1>
        </div>
        <div className="flex items-center gap-8">
          <div className="flex items-center gap-2 text-sm text-muted-foreground bg-muted/20 px-3 py-1.5 rounded-md border border-border/50">
            <FileText className="w-4 h-4" />
            <span className="font-mono">{status?.filePath || 'rocJournalTemp.txt'}</span>
            <span className="text-xs opacity-70 ml-2">({formatTime(status?.lastModified)})</span>
          </div>
          <a
            href="https://bonpos-api--mikekuest1.replit.app/"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 text-sm font-medium text-foreground/80 hover:text-foreground bg-muted/20 hover:bg-muted/40 border border-border/50 px-3 py-1.5 rounded-md transition-colors"
          >
            <ExternalLink className="w-4 h-4" />
            Bon Pos Monitor
          </a>
          <div className="flex items-center gap-2 text-primary font-medium bg-primary/10 border border-primary/20 px-4 py-1.5 rounded-full shadow-[0_0_15px_rgba(245,158,11,0.15)]">
            <span className="relative flex h-2.5 w-2.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-primary opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-primary"></span>
            </span>
            LIVE
          </div>
        </div>
      </header>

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
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 flex-1">
          
          {/* Main Dashboard Area */}
          <div className="lg:col-span-8 flex flex-col gap-6">
            
            {/* Top Row: Main Revenue Hero */}
            <div className="grid grid-cols-3 gap-6">
              <div className="col-span-3 lg:col-span-1 bg-card rounded-xl border border-border p-6 flex flex-col justify-center shadow-lg relative overflow-hidden">
                <div className="absolute top-0 right-0 w-32 h-32 bg-primary/5 rounded-bl-full -z-10 blur-2xl"></div>
                <h3 className="text-sm font-medium text-muted-foreground mb-2 flex items-center gap-2">
                  <Activity className="w-4 h-4" /> Gesamtumsatz (Brutto)
                </h3>
                <div className="text-5xl font-bold font-mono text-foreground tracking-tight">
                  {formatEur(summary?.brutto)}
                </div>
              </div>
              <div className="col-span-3 lg:col-span-2 grid grid-cols-2 gap-6 bg-card/50 rounded-xl border border-border/50 p-6">
                <div>
                  <h3 className="text-sm font-medium text-muted-foreground mb-1">Netto</h3>
                  <div className="text-3xl font-semibold font-mono text-foreground/90">
                    {formatEur(summary?.netto)}
                  </div>
                </div>
                <div>
                  <h3 className="text-sm font-medium text-muted-foreground mb-1">MwSt Gesamt</h3>
                  <div className="text-3xl font-semibold font-mono text-foreground/90">
                    {formatEur(summary?.vat)}
                  </div>
                </div>
              </div>
            </div>

            {/* Middle Row: Tax Breakdown */}
            <div className="grid grid-cols-2 gap-6">
              {/* 19% Group (Getränke) */}
              <div className="bg-card rounded-xl border border-border p-5">
                <div className="flex justify-between items-center mb-6">
                  <h3 className="font-medium flex items-center gap-2 text-lg">
                    <Coffee className="w-5 h-5 text-primary" /> 19% Getränke
                  </h3>
                  <div className="text-xs font-mono bg-muted px-2 py-1 rounded text-muted-foreground">Grp. 1</div>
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

              {/* 7% Group (Speisen) */}
              <div className="bg-card rounded-xl border border-border p-5">
                <div className="flex justify-between items-center mb-6">
                  <h3 className="font-medium flex items-center gap-2 text-lg">
                    <Utensils className="w-5 h-5 text-primary" /> 7% Speisen
                  </h3>
                  <div className="text-xs font-mono bg-muted px-2 py-1 rounded text-muted-foreground">Grp. 2</div>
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

            {/* Bottom Row: Payments, KPIs & SumUp */}
            <div className="grid grid-cols-2 gap-6 mt-auto">
              
              {/* Payment Methods */}
              <div className="bg-card rounded-xl border border-border p-5 flex flex-col justify-between">
                <h3 className="text-sm font-medium text-muted-foreground mb-4">Zahlungsstatus</h3>
                <div className="space-y-3">
                  {/* SumUp card total */}
                  {sumupAuth?.connected && (
                    <div className="flex items-center justify-between bg-blue-500/10 p-3 rounded-lg border border-blue-500/20">
                      <div className="flex items-center gap-3">
                        <CreditCard className="w-5 h-5 text-blue-400" />
                        <div>
                          <div className="font-medium text-sm">Kartenzahlungen (SumUp)</div>
                          <div className="text-[11px] text-muted-foreground">{sumupData?.count ?? 0} Transaktionen</div>
                        </div>
                      </div>
                      <span className="font-mono font-semibold text-lg text-blue-400">{formatEur(sumupData?.totalAmount ?? 0)}</span>
                    </div>
                  )}
                  {/* Bar Umsatz = Brutto - SumUp */}
                  {sumupAuth?.connected && (
                    <div className="flex items-center justify-between bg-emerald-500/10 p-3 rounded-lg border border-emerald-500/20">
                      <div className="flex items-center gap-3">
                        <Banknote className="w-5 h-5 text-emerald-400" />
                        <div>
                          <div className="font-medium text-sm">Bar Umsatz</div>
                          <div className="text-[11px] text-muted-foreground">Brutto − Karte</div>
                        </div>
                      </div>
                      <span className="font-mono font-semibold text-lg text-emerald-400">
                        {formatEur(Math.max(0, (summary?.brutto ?? 0) - (sumupData?.totalAmount ?? 0)))}
                      </span>
                    </div>
                  )}
                  {/* roc.Kasse cash (as reference) */}
                  <div className="flex items-center justify-between bg-muted/20 p-3 rounded-lg border border-border/40">
                    <div className="flex items-center gap-3">
                      <Banknote className="w-5 h-5 text-muted-foreground" />
                      <div>
                        <div className="font-medium text-sm">Barzahlungen (Kasse)</div>
                        <div className="text-[11px] text-muted-foreground">laut roc.Kasse</div>
                      </div>
                    </div>
                    <span className="font-mono font-semibold text-lg">{formatEur(summary?.cash)}</span>
                  </div>
                  <div className="flex items-center justify-between bg-muted/20 p-3 rounded-lg border border-border/40">
                    <div className="flex items-center gap-3">
                      <CreditCard className="w-5 h-5 text-amber-500" />
                      <span className="font-medium">Offene Rechnungen</span>
                    </div>
                    <span className="font-mono font-semibold text-lg">{formatEur(summary?.offene)}</span>
                  </div>
                  {(summary?.umsatzfrei ?? 0) > 0 && (
                    <div className="flex items-center justify-between bg-muted/20 p-3 rounded-lg border border-border/40">
                      <div className="flex items-center gap-3">
                        <Tag className="w-5 h-5 text-sky-400" />
                        <span className="font-medium">Steuerfrei</span>
                      </div>
                      <span className="font-mono font-semibold text-lg">{formatEur(summary?.umsatzfrei)}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* KPIs */}
              <div className="grid grid-cols-3 gap-3">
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
            <div className="bg-card rounded-xl border border-border p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="font-medium flex items-center gap-2">
                  <CreditCard className="w-5 h-5 text-blue-400" />
                  SumUp Kartenumsätze (heute)
                </h3>
                {sumupAuth?.connected ? (
                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-2 text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-full">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block"></span>
                      {sumupAuth.merchantName || "Verbunden"}
                    </div>
                    <button onClick={handleDisconnect} className="text-xs text-muted-foreground hover:text-foreground px-2 py-1">
                      Trennen
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => { setShowModal(true); setLoginError(""); setTimeout(() => emailRef.current?.focus(), 50); }}
                    className="flex items-center gap-2 text-xs font-medium bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 border border-blue-500/30 px-3 py-1.5 rounded-md transition-colors"
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    Mit SumUp verbinden
                  </button>
                )}
              </div>

              {!sumupAuth?.connected ? (
                <p className="text-sm text-muted-foreground text-center py-3 italic">
                  SumUp-Zugangsdaten eingeben um Kartenumsätze anzuzeigen.
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-4">
                  <div className="bg-muted/20 rounded-lg border border-border/40 p-4">
                    <div className="text-xs text-muted-foreground mb-1">Kartenumsatz gesamt</div>
                    <div className="text-3xl font-mono font-bold text-blue-400">
                      {formatEur(sumupData?.totalAmount ?? 0)}
                    </div>
                  </div>
                  <div className="bg-muted/20 rounded-lg border border-border/40 p-4">
                    <div className="text-xs text-muted-foreground mb-1">Transaktionen</div>
                    <div className="text-3xl font-mono font-bold">
                      {sumupData?.count ?? 0}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Live Feed */}
          <div className="lg:col-span-4 bg-card border border-border rounded-xl flex flex-col overflow-hidden shadow-lg h-[calc(100vh-140px)]">
            <div className="p-5 border-b border-border bg-muted/10 flex justify-between items-center">
              <h3 className="font-semibold flex items-center gap-2">
                <Activity className="w-4 h-4 text-primary" /> Live Bon-Feed
              </h3>
              <span className="text-xs text-muted-foreground bg-muted px-2 py-1 rounded-md">Letzte {bonpos.length} Pos.</span>
            </div>
            
            <div className="flex-1 overflow-y-auto p-2">
              {bonpos.length === 0 ? (
                <div className="h-full flex items-center justify-center text-sm text-muted-foreground italic">
                  Keine Positionen gefunden
                </div>
              ) : (
                <div className="space-y-1">
                  {bonpos.map((pos, idx) => (
                    <div 
                      key={`${pos.bonId}-${pos.timestamp}-${idx}`} 
                      className="group flex flex-col p-3 hover:bg-muted/30 rounded-lg transition-colors border border-transparent hover:border-border/50 animate-in slide-in-from-right-4 duration-300"
                      style={{ animationDelay: `${idx * 50}ms` }}
                    >
                      <div className="flex justify-between items-start mb-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-muted-foreground/70 w-16">{formatTime(pos.timestamp)}</span>
                          <span className="font-medium text-sm">
                            <span className="text-primary mr-1">{pos.quantity}x</span> 
                            {pos.itemName}
                          </span>
                        </div>
                        <div className="font-mono text-sm font-semibold">{formatEur(pos.brutto)}</div>
                      </div>
                      <div className="flex justify-between items-center pl-18">
                        <div className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                          <span className="bg-muted px-1.5 py-0.5 rounded">Tisch {pos.tableId}</span>
                          <span>•</span>
                          <span>{pos.category}</span>
                        </div>
                        <div className="text-[10px] text-muted-foreground border border-border/60 px-1.5 rounded">
                          {pos.vatGroup === 1 ? '19%' : pos.vatGroup === 2 ? '7%' : 'Stfr.'} MwSt
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

        </div>
      )}

      {/* SumUp Login Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" onClick={() => setShowModal(false)}>
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
          <div
            className="relative bg-card border border-border rounded-2xl shadow-2xl w-full max-w-sm p-6"
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between mb-5">
              <div className="flex items-center gap-2">
                <CreditCard className="w-5 h-5 text-blue-400" />
                <h2 className="text-base font-semibold">SumUp anmelden</h2>
              </div>
              <button onClick={() => setShowModal(false)} className="text-muted-foreground hover:text-foreground p-1 rounded-md">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleLogin} className="space-y-4">
              {/* Email */}
              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1.5">E-Mail</label>
                <input
                  ref={emailRef}
                  type="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="deine@email.com"
                  required
                  autoComplete="email"
                  className="w-full bg-muted/30 border border-border rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50"
                />
              </div>

              {/* Password */}
              <div>
                <label className="text-xs font-medium text-muted-foreground block mb-1.5">Passwort</label>
                <div className="relative">
                  <input
                    type={showPw ? "text" : "password"}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    placeholder="••••••••"
                    required
                    autoComplete="current-password"
                    className="w-full bg-muted/30 border border-border rounded-lg px-3 py-2.5 pr-10 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPw(v => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Error */}
              {loginError && (
                <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{loginError}</p>
              )}

              {/* Submit */}
              <button
                type="submit"
                disabled={isLoggingIn}
                className="w-full bg-blue-500 hover:bg-blue-600 disabled:opacity-50 text-white font-medium py-2.5 rounded-lg text-sm transition-colors"
              >
                {isLoggingIn ? "Verbinde…" : "Anmelden"}
              </button>

              <p className="text-[11px] text-muted-foreground text-center">
                Das Token wird lokal auf diesem Gerät gespeichert — kein erneutes Anmelden nötig.
              </p>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
