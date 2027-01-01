import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Receipt, IndianRupee, Download, Search, CheckCircle2, Clock,
  AlertCircle, Building2, Info, RefreshCcw, X, ShieldCheck
} from 'lucide-react';
import { db } from '../lib/firebase';
import { collection, query, where, getDocs, orderBy } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { MedicareWaveLoader } from './common/MedicareWaveLoader';
import { Pagination } from './common/Pagination';
import { usePagination } from '../hooks/usePagination';

interface Transaction {
  id: string;
  serviceName: string;
  provider: string;
  date: any;
  amount: number;
  status: 'paid' | 'pending' | 'yet-to-pay' | 'pay-at-hospital' | 'refunded' | 'failed';
  method?: string;
}

function parseTxnDate(raw: any): Date {
  if (!raw) return new Date(0);
  return raw?.toDate ? raw.toDate() : new Date(raw);
}

export function BillingPage() {
  const { user } = useAuth();
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'paid' | 'pending'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedInvoice, setSelectedInvoice] = useState<Transaction | null>(null);

  const loadTransactions = useCallback(async () => {
    if (!user) {
      setTransactions([]);
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      setErrorMsg(null);
      const q = query(
        collection(db, 'transactions'),
        where('patient_id', '==', user.uid),
        orderBy('date', 'desc')
      );
      const querySnapshot = await getDocs(q);
      const txns = querySnapshot.docs.map((d) => ({ id: d.id, ...d.data() } as Transaction));
      setTransactions(txns);
    } catch (error) {
      console.error('Error loading transactions:', error);
      setTransactions([]);
      setErrorMsg('Unable to load billing records right now. Please try again shortly.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadTransactions();
  }, [loadTransactions]);

  const exportCsv = () => {
    if (transactions.length === 0) return;
    const header = ['Invoice ID', 'Service', 'Provider', 'Date', 'Method', 'Amount (INR)', 'Status'];
    const rows = transactions.map((t) => [
      t.id,
      t.serviceName,
      t.provider,
      parseTxnDate(t.date).toISOString().slice(0, 10),
      t.method || '',
      String(t.amount),
      t.status,
    ]);
    const csv = [header, ...rows]
      .map((row) => row.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `olmera-billing-statements-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const downloadReceipt = (txn: Transaction) => {
    const content = [
      'Olmera Healthcare - Billing Receipt',
      `Invoice ID: ${txn.id}`,
      `Service: ${txn.serviceName}`,
      `Provider: ${txn.provider}`,
      `Date: ${parseTxnDate(txn.date).toLocaleDateString('en-IN')}`,
      `Method: ${txn.method || 'Not specified'}`,
      `Amount: INR ${txn.amount.toLocaleString('en-IN')}`,
      `Status: ${txn.status}`,
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `olmera-receipt-${txn.id}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const getStatusBadge = (status: Transaction['status']) => {
    const base = 'inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold border whitespace-nowrap';
    switch (status) {
      case 'paid':
        return (
          <span className={`${base} bg-[var(--color-primary-subtle)] text-[var(--color-primary)] border-[var(--color-primary)]/30`}>
            <CheckCircle2 size={12} /> Paid
          </span>
        );
      case 'pending':
      case 'yet-to-pay':
        return (
          <span className={`${base} bg-[var(--color-surface-subtle)] text-[var(--color-ink)] border-[var(--color-line)]`}>
            <Clock size={12} /> {status === 'pending' ? 'Pending' : 'Yet to Pay'}
          </span>
        );
      case 'pay-at-hospital':
        return (
          <span className={`${base} bg-[var(--color-surface-subtle)] text-[var(--color-ink)] border-[var(--color-line)]`}>
            <Building2 size={12} /> Pay at Hospital
          </span>
        );
      case 'refunded':
        return (
          <span className={`${base} bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border-[var(--color-line)]`}>
            <RefreshCcw size={12} /> Refunded
          </span>
        );
      case 'failed':
        return (
          <span className={`${base} bg-[var(--color-surface-subtle)] text-[var(--color-rose)] border-[var(--color-rose)]/40`}>
            <X size={12} /> Failed
          </span>
        );
      default:
        return (
          <span className={`${base} bg-[var(--color-surface-subtle)] text-[var(--color-muted)] border-[var(--color-line)]`}>
            {status}
          </span>
        );
    }
  };

  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return transactions.filter((t) => {
      if (filter === 'paid' && t.status !== 'paid') return false;
      if (filter === 'pending' && (t.status === 'paid' || t.status === 'refunded')) return false;
      if (!q) return true;
      return (
        (t.serviceName || '').toLowerCase().includes(q) ||
        (t.provider || '').toLowerCase().includes(q) ||
        (t.id || '').toLowerCase().includes(q)
      );
    });
  }, [transactions, filter, searchQuery]);

  const txPagination = usePagination(filteredTransactions, 10, `${filter}-${searchQuery}`);

  const totalPaid = transactions
    .filter((t) => t.status === 'paid')
    .reduce((acc, t) => acc + (Number(t.amount) || 0), 0);
  const totalPending = transactions
    .filter((t) => t.status !== 'paid' && t.status !== 'refunded')
    .reduce((acc, t) => acc + (Number(t.amount) || 0), 0);

  if (loading) {
    return (
      <MedicareWaveLoader
        variant="card"
        text="Loading Billing & Records..."
        subtitle="Fetching your payment history from the hospital ledger"
        className="my-12 min-h-[320px]"
      />
    );
  }

  return (
    <div className="space-y-6 lg:space-y-8 animate-fadeIn font-ui">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-display font-semibold text-[var(--color-ink)] tracking-tight">
            Billing &amp; Records
          </h1>
          <p className="text-sm text-[var(--color-muted)] mt-1">
            View invoices, download statements, and check payment status for your visits.
          </p>
        </div>

        <button
          type="button"
          onClick={exportCsv}
          disabled={transactions.length === 0}
          className="btn-primary min-h-[44px] px-5 py-2.5 text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <Download size={16} /> Export Statements (CSV)
        </button>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="p-4 rounded-2xl border border-[var(--color-rose)]/40 bg-[var(--color-surface-subtle)] flex items-center justify-between gap-3 text-xs text-[var(--color-rose)]"
        >
          <span className="inline-flex items-center gap-2">
            <AlertCircle size={16} /> {errorMsg}
          </span>
          <button
            type="button"
            onClick={loadTransactions}
            className="btn-outline min-h-[36px] px-3 text-xs font-semibold"
          >
            Retry
          </button>
        </div>
      )}

      {/* Real KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 lg:gap-6">
        <div className="card-olmera p-6 bg-[var(--color-primary)] text-white border-transparent">
          <div className="flex items-center justify-between mb-3 text-[var(--color-mist)]">
            <span className="text-xs font-semibold uppercase tracking-wider">Total Paid</span>
            <CheckCircle2 size={18} />
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-3xl font-display font-semibold tabular-nums">
              ₹{totalPaid.toLocaleString('en-IN')}
            </span>
            <span className="text-xs text-[var(--color-mist)]">INR</span>
          </div>
        </div>

        <div className="card-olmera p-6">
          <div className="flex items-center justify-between mb-3 text-[var(--color-muted)]">
            <span className="text-xs font-semibold uppercase tracking-wider">Outstanding</span>
            <Clock size={18} />
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-3xl font-display font-semibold text-[var(--color-ink)] tabular-nums">
              ₹{totalPending.toLocaleString('en-IN')}
            </span>
            <span className="text-xs text-[var(--color-muted)]">INR</span>
          </div>
        </div>

        <div className="card-olmera p-6">
          <div className="flex items-center justify-between mb-3 text-[var(--color-muted)]">
            <span className="text-xs font-semibold uppercase tracking-wider">Invoices Recorded</span>
            <Receipt size={18} />
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-3xl font-display font-semibold text-[var(--color-ink)] tabular-nums">
              {transactions.length}
            </span>
            <span className="text-xs text-[var(--color-muted)]">
              {transactions.length === 1 ? 'record' : 'records'}
            </span>
          </div>
        </div>
      </div>

      {/* Transaction History */}
      <div className="card-olmera overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-[var(--color-line)] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <h2 className="text-lg font-display font-semibold text-[var(--color-ink)] flex items-center gap-2">
            <Receipt size={18} className="text-[var(--color-primary)]" />
            Transaction History
          </h2>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex p-1 rounded-xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)]">
              {[
                { id: 'all' as const, label: 'All' },
                { id: 'paid' as const, label: 'Paid' },
                { id: 'pending' as const, label: 'Outstanding' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold transition-colors ${
                    filter === tab.id
                      ? 'bg-[var(--color-primary)] text-white'
                      : 'text-[var(--color-muted)] hover:text-[var(--color-ink)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--color-muted)]" size={14} />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search invoices..."
                aria-label="Search invoices"
                className="input-field pl-9 py-2 min-h-[40px] text-xs w-52"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          {filteredTransactions.length === 0 ? (
            <div className="p-14 text-center space-y-2">
              <div className="bg-[var(--color-surface-subtle)] border border-[var(--color-line)] w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-3 text-[var(--color-muted)]">
                <Receipt size={28} />
              </div>
              <h3 className="text-lg font-display font-semibold text-[var(--color-ink)]">
                {transactions.length === 0 ? 'No invoices yet' : 'No matching invoices'}
              </h3>
              <p className="text-sm text-[var(--color-muted)] max-w-md mx-auto">
                {transactions.length === 0
                  ? 'Charges and receipts for consultations, diagnostics, and pharmacy orders will appear here automatically once issued.'
                  : 'Try adjusting your filter or search query.'}
              </p>
            </div>
          ) : (
            <>
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[var(--color-surface-subtle)] text-[var(--color-muted)] text-[11px] uppercase tracking-wider font-semibold">
                    <th className="px-6 py-3.5">Service Details</th>
                    <th className="px-6 py-3.5">Date</th>
                    <th className="px-6 py-3.5">Method</th>
                    <th className="px-6 py-3.5">Amount</th>
                    <th className="px-6 py-3.5">Status</th>
                    <th className="px-6 py-3.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--color-line)]">
                  {txPagination.items.map((txn) => (
                    <tr key={txn.id} className="hover:bg-[var(--color-surface-subtle)]/50 transition-colors">
                      <td className="px-6 py-4">
                        <p className="text-sm font-semibold text-[var(--color-ink)]">{txn.serviceName}</p>
                        <p className="text-xs text-[var(--color-muted)] mt-0.5">{txn.provider}</p>
                      </td>
                      <td className="px-6 py-4 text-sm text-[var(--color-muted)] whitespace-nowrap">
                        {parseTxnDate(txn.date).toLocaleDateString('en-IN', {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                      </td>
                      <td className="px-6 py-4 text-xs text-[var(--color-muted)] uppercase tracking-wider">
                        {txn.method || '—'}
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex items-center font-semibold text-[var(--color-ink)] tabular-nums">
                          <IndianRupee size={13} className="text-[var(--color-muted)]" />
                          {Number(txn.amount || 0).toLocaleString('en-IN')}
                        </div>
                      </td>
                      <td className="px-6 py-4">{getStatusBadge(txn.status)}</td>
                      <td className="px-6 py-4 text-right">
                        {txn.status === 'paid' ? (
                          <button
                            type="button"
                            onClick={() => downloadReceipt(txn)}
                            className="text-[var(--color-primary)] text-xs font-semibold hover:underline inline-flex items-center gap-1.5 min-h-[40px]"
                          >
                            <Download size={14} /> Receipt
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setSelectedInvoice(txn)}
                            className="btn-outline min-h-[40px] px-3.5 text-xs font-semibold"
                          >
                            Payment Info
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="px-6 py-4 border-t border-[var(--color-line)]">
                <Pagination
                  currentPage={txPagination.currentPage}
                  totalItems={txPagination.totalItems}
                  pageSize={txPagination.pageSize}
                  pageSizeOptions={[5, 10, 15, 25]}
                  itemLabel="invoices"
                  idPrefix="billing-transactions"
                  onPageChange={txPagination.setPage}
                  onPageSizeChange={txPagination.setPageSize}
                />
              </div>
            </>
          )}
        </div>
      </div>

      {/* Billing Support */}
      <div className="card-olmera p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[var(--color-primary-subtle)] text-[var(--color-primary)] flex items-center justify-center shrink-0">
            <Info size={18} />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-[var(--color-ink)]">Need help with an invoice?</h3>
            <p className="text-xs text-[var(--color-muted)] mt-0.5 leading-relaxed">
              Reach out to Care Concierge with your invoice reference ID if you spot any billing discrepancy.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => (window as any).setView?.('patient-support')}
          className="btn-outline min-h-[44px] px-5 text-xs font-semibold shrink-0"
        >
          Contact Care Concierge
        </button>
      </div>

      {/* Invoice Details Modal (no fake checkout simulation) */}
      {selectedInvoice && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4 font-ui">
          <div className="bg-[var(--color-surface)] border border-[var(--color-line)] w-full max-w-md rounded-3xl overflow-hidden shadow-2xl animate-scaleIn">
            <div className="p-6 bg-[var(--color-primary)] text-white flex items-start justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-wider text-[var(--color-mist)]">Invoice Summary</p>
                <p className="text-3xl font-display font-semibold flex items-center mt-1 tabular-nums">
                  <IndianRupee size={22} /> {Number(selectedInvoice.amount || 0).toLocaleString('en-IN')}
                </p>
                <p className="text-xs text-[var(--color-mist)] mt-1">{selectedInvoice.serviceName}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedInvoice(null)}
                aria-label="Close invoice modal"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-white/10"
              >
                <X size={20} />
              </button>
            </div>

            <div className="p-6 space-y-4 text-sm">
              <div className="p-4 rounded-2xl bg-[var(--color-surface-subtle)] border border-[var(--color-line)] space-y-1.5 text-xs">
                <p><strong className="text-[var(--color-muted)]">Invoice ID:</strong> <span className="font-mono text-[var(--color-ink)]">{selectedInvoice.id}</span></p>
                <p><strong className="text-[var(--color-muted)]">Provider:</strong> {selectedInvoice.provider}</p>
                <p><strong className="text-[var(--color-muted)]">Status:</strong> {selectedInvoice.status}</p>
              </div>

              <div className="p-4 rounded-2xl border border-[var(--color-line)] bg-[var(--color-bg)] flex items-start gap-2.5 text-xs text-[var(--color-muted)] leading-relaxed">
                <ShieldCheck size={16} className="text-[var(--color-primary)] shrink-0 mt-0.5" />
                <span>
                  Direct online settlement is only completed via the verified consultation payment gateway or at the hospital billing desk.
                </span>
              </div>

              <div className="flex gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedInvoice(null);
                    (window as any).setView?.('patient-support');
                  }}
                  className="btn-primary flex-1 min-h-[44px] text-xs font-semibold"
                >
                  Ask Billing Support
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedInvoice(null)}
                  className="btn-outline min-h-[44px] px-4 text-xs font-semibold"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
