import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  ArrowLeft,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Search,
  Bitcoin,
  DollarSign,
  Plus,
  Minus,
  ArrowLeftRight,
  Users,
  CheckCircle2,
  ShieldCheck,
  AlertCircle,
  Info,
  Loader2,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiFetch } from '../lib/api';
import { getCanonicalBalances } from '../lib/balances';
import type { CashierTransaction, PublicSettings } from '../types';
import {
  UsCircleFlagIcon,
  CryptoCircleBadge,
  MethodTileArtwork,
  Mt5Badge,
  CTraderBadge,
  OptionsSquareBadge,
} from './DerivBadges';

interface MpesaDepositPreview {
  promptTitle: string;
  merchantName: string;
  accountRef: string;
  userPhone: string;
  userName?: string | null;
  currency: string;
  amountUsd: number;
  kesRate: number;
  inverseRate?: number;
  amountKsh: number;
  transactionCostKsh: number;
  totalDebitKsh: number;
  currentMpesaBalanceKsh: number | null;
  projectedMpesaBalanceKsh: number | null;
  dailyLimitRemaining: number;
  currentDerivUsd: number;
  projectedDerivUsd: number;
}

function estimateMpesaFeeKsh(amountKsh: number): number {
  if (!Number.isFinite(amountKsh) || amountKsh <= 0) return 0;
  if (amountKsh <= 100) return 0;
  if (amountKsh <= 500) return 7;
  if (amountKsh <= 1000) return 10;
  if (amountKsh <= 1500) return 15;
  if (amountKsh <= 2500) return 23;
  if (amountKsh <= 3500) return 33;
  if (amountKsh <= 5000) return 53;
  if (amountKsh <= 7500) return 78;
  if (amountKsh <= 10000) return 90;
  if (amountKsh <= 15000) return 100;
  if (amountKsh <= 20000) return 105;
  return 108;
}

function formatKenyaIntlDisplay(raw?: string | null): string {
  const cleaned = String(raw || '').trim().replace(/[\s\-()]/g, '');
  if (!cleaned) return '';
  if (/^\+254[17]\d{8}$/.test(cleaned)) return cleaned;
  if (/^254[17]\d{8}$/.test(cleaned)) return `+${cleaned}`;
  if (/^0[17]\d{8}$/.test(cleaned)) return `+254${cleaned.slice(1)}`;
  if (/^[17]\d{8}$/.test(cleaned)) return `+254${cleaned}`;
  return cleaned;
}

const KenyaFlagChip: React.FC = () => (
  <svg viewBox="0 0 24 16" className="w-6 h-4 rounded-[2px] border border-slate-300/60 shrink-0" aria-hidden="true">
    <rect width="24" height="16" fill="#FFFFFF" />
    <rect y="0" width="24" height="4.6" fill="#111111" />
    <rect y="5.6" width="24" height="4.8" fill="#BB162B" />
    <rect y="11.4" width="24" height="4.6" fill="#006600" />
    <ellipse cx="12" cy="8" rx="2.1" ry="4.1" fill="#BB162B" stroke="#FFFFFF" strokeWidth="0.6" />
  </svg>
);

export const DepositSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  onCompleted?: () => void;
}> = ({ open, onClose, onCompleted }) => {
  const { user, kesRate, refreshAll, setActiveTab, showToast } = useApp();
  const [liveKesRate, setLiveKesRate] = useState<number>(kesRate);
  const [viewMore, setViewMore] = useState(false);
  const [step, setStep] = useState<'select' | 'usd-methods' | 'form' | 'pending'>('select');
  const [usdFilter, setUsdFilter] = useState<'All' | 'Card' | 'Crypto' | 'E-wallet' | 'Alternative'>('All');
  const [usdSearch, setUsdSearch] = useState('');
  const [selectedMethod, setSelectedMethod] = useState('MPESA');
  const [selectedCurrency, setSelectedCurrency] = useState('USD');
  const [amountUsd, setAmountUsd] = useState('5');
  const [amountKesInput, setAmountKesInput] = useState('');
  const [phone, setPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [pinPrompt, setPinPrompt] = useState<MpesaDepositPreview | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [completedInfo, setCompletedInfo] = useState<{
    ref: string;
    mpesaCode: string;
    amountUsd: number;
    amountKsh: number;
    accountRef: string;
  } | null>(null);

  const effectiveRate = liveKesRate > 0 ? liveKesRate : kesRate;
  const profilePhone = String(user?.phone || '').trim();
  const hasProfilePhone = Boolean(profilePhone);

  useEffect(() => {
    setLiveKesRate(kesRate);
  }, [kesRate]);

  useEffect(() => {
    if (open) {
      setPhone(user?.phone || '');
      const initialUsd = 5;
      setAmountUsd(String(initialUsd));
      setAmountKesInput((initialUsd * effectiveRate).toFixed(0));
      setCompletedInfo(null);
      apiFetch<PublicSettings>('/api/settings/public', { skipAuth: true })
        .then((res) => {
          const r = Number(res?.global?.kesRate);
          if (Number.isFinite(r) && r > 0) {
            setLiveKesRate(r);
            setAmountKesInput((initialUsd * r).toFixed(0));
          }
        })
        .catch(() => {});
    } else {
      setPinPrompt(null);
      setPinInput('');
      setPinError(null);
      setLoadingPreview(false);
      setCompletedInfo(null);
      setStep('select');
    }
  }, [open, user?.phone]);

  if (!open) return null;

  const openForm = (methodName: string, curr = 'USD') => {
    setSelectedMethod(methodName);
    setSelectedCurrency(curr);
    setPinPrompt(null);
    setPinInput('');
    setPinError(null);
    setCompletedInfo(null);
    const curUsd = Number(amountUsd || 5);
    if (Number.isFinite(curUsd) && curUsd > 0) {
      setAmountKesInput((curUsd * effectiveRate).toFixed(0));
    }
    setStep('form');
  };

  const isCryptoDeposit = selectedCurrency !== 'USD' || selectedMethod.toLowerCase().includes('crypto');
  const numAmount = Number(amountUsd || 0);
  const kshEstimate = Number.isFinite(numAmount) && numAmount > 0 ? Number((numAmount * effectiveRate).toFixed(2)) : 0;
  const estFeeKsh = !isCryptoDeposit ? estimateMpesaFeeKsh(kshEstimate) : 0;
  const estTotalKsh = Number((kshEstimate + estFeeKsh).toFixed(2));
  const inverseKesRate = effectiveRate > 0 ? 1 / effectiveRate : 0;

  const handleUsdChange = (val: string) => {
    setAmountUsd(val);
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed > 0) {
      setAmountKesInput((parsed * effectiveRate).toFixed(2).replace(/\.00$/, ''));
    } else {
      setAmountKesInput('');
    }
  };

  const handleKesChange = (val: string) => {
    setAmountKesInput(val);
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed > 0 && effectiveRate > 0) {
      setAmountUsd((parsed / effectiveRate).toFixed(2));
    } else {
      setAmountUsd('');
    }
  };

  const executeDeposit = async (pin?: string, accountRef?: string) => {
    const num = Number(amountUsd);
    setSubmitting(true);
    setPinError(null);
    try {
      const res = await apiFetch<{
        transaction?: { reference_id?: string };
        mpesaCode?: string;
        accountRef?: string;
        toastNotification?: any;
      }>('/api/cashier/deposit', {
        method: 'POST',
        body: JSON.stringify({
          amount: num,
          currency: selectedCurrency,
          method: selectedMethod,
          phone: !isCryptoDeposit ? (profilePhone || phone.trim()) : undefined,
          pin: pin || undefined,
          accountRef: accountRef || undefined,
          accountMode: 'real',
        }),
      });
      await refreshAll();
      onCompleted?.();
      if (res?.toastNotification) {
        showToast(res.toastNotification);
      } else {
        showToast({
          type: 'deposit',
          appLabel: 'DERIV · Cashier',
          title: 'Deposit Confirmed',
          message: `Deposited ${num.toFixed(2)} ${selectedCurrency} via ${selectedMethod}`,
          amountText: `+${num.toFixed(2)} ${selectedCurrency}`,
          actionTab: 'portfolio',
        });
      }
      setPinPrompt(null);
      setPinInput('');
      setCompletedInfo({
        ref: res?.transaction?.reference_id || res?.mpesaCode || 'CONFIRMED',
        mpesaCode: res?.mpesaCode || '',
        amountUsd: num,
        amountKsh: kshEstimate,
        accountRef: res?.accountRef || accountRef || '',
      });
      setStep('pending');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Deposit failed';
      if (pinPrompt) {
        setPinError(msg);
      }
      showToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(amountUsd);
    if (!Number.isFinite(num) || num <= 0) {
      showToast('Enter a valid deposit amount', 'error');
      return;
    }
    if (isCryptoDeposit) {
      await executeDeposit();
      return;
    }

    const activePhone = (profilePhone || phone).trim();
    if (!activePhone) {
      showToast('Add your registered M-Pesa phone number in Profile first.', 'error');
      return;
    }

    setLoadingPreview(true);
    setPinError(null);
    try {
      const preview = await apiFetch<MpesaDepositPreview>('/api/cashier/mpesa/preview', {
        method: 'POST',
        body: JSON.stringify({
          amount: num,
          currency: selectedCurrency,
          phone: activePhone,
          accountMode: 'real',
        }),
      });
      if (preview.kesRate > 0) {
        setLiveKesRate(preview.kesRate);
      }
      setPinInput('');
      setPinPrompt(preview);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to prepare M-Pesa payment prompt', 'error');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleConfirmPin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPin = pinInput.trim();
    if (!/^\d{4,6}$/.test(cleanPin)) {
      setPinError('Enter your 4 to 6-digit M-PESA PIN');
      return;
    }
    await executeDeposit(cleanPin, pinPrompt?.accountRef);
  };

  const usdDepositMethods = [
    {
      id: 'mpesa',
      name: 'MPESA',
      provider: 'Niobi',
      cat: 'E-wallet' as const,
      desc: 'Make instant deposits using your Mobile Number.',
      meta: 'Deposit: Instant | Withdrawal: up to 1 day | Deposit limit: 5-1,800 USD',
      popular: true,
      logo: <MethodTileArtwork kind="mpesa" />,
    },
    {
      id: 'astropay',
      name: 'AstroPay',
      provider: '',
      cat: 'E-wallet' as const,
      desc: 'Make instant e-wallet deposits.',
      meta: 'Deposit: Instant | Withdrawal: up to 1 day | Deposit limit: 5-1,000 USD',
      popular: true,
      logo: <span className="font-display font-extrabold text-[13px] text-[#0E0F13] dark:text-white">AstroPay</span>,
    },
    {
      id: 'binance',
      name: 'Binance Pay',
      provider: '',
      cat: 'Crypto' as const,
      desc: 'Make instant deposits using crypto to your fiat account.',
      meta: 'Deposit: Instant | Withdrawal: up to 1 day | Deposit limit: 15-2,000 USD',
      popular: true,
      logo: <span className="font-display font-extrabold text-[12px] text-[#D97706]">BINANCE PAY</span>,
    },
    {
      id: 'cards',
      name: 'Credit and Debit Cards',
      provider: '',
      cat: 'Card' as const,
      desc: 'Make deposits and withdrawals using your credit and debit cards.',
      meta: 'Deposit: Instant | Withdrawal: up to 1 day | Deposit limit: 10-10,000 USD',
      popular: false,
      logo: (
        <span className="inline-flex items-center">
          <span className="w-4 h-4 rounded-full bg-[#EB001B]" />
          <span className="w-4 h-4 rounded-full bg-[#F79E1B] -ml-1.5 opacity-90" />
        </span>
      ),
    },
    {
      id: 'dusupay',
      name: 'Mobile Money',
      provider: 'DusuPay',
      cat: 'Alternative' as const,
      desc: 'Make instant deposits using your mobile number with local mobile money options.',
      meta: 'Deposit: Instant | Withdrawal: 1-5 working days | Deposit limit: 5-1,800 USD',
      popular: false,
      logo: <MethodTileArtwork kind="mpesa" />,
    },
  ].filter(
    (m) =>
      (usdFilter === 'All' || m.cat === usdFilter) &&
      (!usdSearch.trim() ||
        m.name.toLowerCase().includes(usdSearch.toLowerCase()) ||
        m.provider.toLowerCase().includes(usdSearch.toLowerCase()))
  );

  // Full-screen style Deriv deposit screens for usd-methods, form, and pending
  if (step !== 'select') {
    return (
      <div
        className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
        onClick={onClose}
      >
        <div
          className="w-full sm:max-w-md h-[94vh] sm:h-auto sm:max-h-[90vh] bg-white dark:bg-[#14171F] text-[#111319] dark:text-white rounded-t-[26px] sm:rounded-[26px] flex flex-col overflow-hidden border-t sm:border border-slate-200 dark:border-white/[0.08] relative"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Top Bar */}
          <div className="px-5 pt-4 pb-3 flex items-center justify-between border-b border-slate-100 dark:border-white/[0.06]">
            <div className="flex items-center gap-3">
              {step !== 'pending' && (
                <button
                  type="button"
                  onClick={() => setStep(step === 'form' && selectedMethod === 'Bank, Card & E-Wallet' ? 'usd-methods' : 'select')}
                  className="w-9 h-9 rounded-full hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-center cursor-pointer"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
              )}
              <h2 className="font-display text-[20px] font-bold tracking-tight">
                {isCryptoDeposit ? 'Deposit Crypto' : 'Deposit USD'}
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close deposit"
              className="w-9 h-9 rounded-full bg-slate-100 dark:bg-white/10 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {step === 'usd-methods' && (
              <div className="space-y-4">
                <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-1">
                  {(['All', 'Card', 'Crypto', 'E-wallet', 'Alternative'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setUsdFilter(tab)}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer border ${
                        usdFilter === tab
                          ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                          : 'bg-slate-100 dark:bg-[#1E222D] text-slate-600 dark:text-slate-300 border-transparent'
                      }`}
                    >
                      {tab}
                    </button>
                  ))}
                </div>

                <div className="relative">
                  <input
                    type="text"
                    value={usdSearch}
                    onChange={(e) => setUsdSearch(e.target.value)}
                    placeholder="Search"
                    className="w-full min-h-[42px] pl-3.5 pr-10 rounded-xl bg-slate-50 dark:bg-[#1C202B] border border-slate-200 dark:border-white/10 text-sm focus:outline-none focus:border-[#FF444F]"
                  />
                  <Search className="w-4 h-4 text-[#FF444F] absolute right-3.5 top-1/2 -translate-y-1/2" />
                </div>

                <div className="divide-y divide-slate-100 dark:divide-white/[0.07]">
                  {usdDepositMethods.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => openForm(m.name === 'MPESA' ? 'MPESA' : m.name, m.cat === 'Crypto' ? 'USD' : 'USD')}
                      className="w-full py-4 flex items-start gap-3.5 text-left hover:bg-slate-50/80 dark:hover:bg-white/[0.03] px-1 rounded-xl cursor-pointer transition-colors"
                    >
                      <div className="w-16 flex items-center justify-center shrink-0 pt-1">{m.logo}</div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[14px] font-bold">{m.name}</span>
                          {m.popular && (
                            <span className="px-2 py-0.5 rounded bg-[#E0F2FE] text-[#0369A1] text-[10px] font-semibold">
                              Popular
                            </span>
                          )}
                        </div>
                        {m.provider && <p className="text-[11px] italic text-slate-500 dark:text-slate-400">{m.provider}</p>}
                        <p className="text-[12px] text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">{m.desc}</p>
                        <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">{m.meta}</p>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {step === 'form' && (
              <form onSubmit={handleSubmit} className="space-y-5">
                {!isCryptoDeposit ? (
                  <>
                    {/* Amber Security Notice Card matching Screenshot_20261130-211803 */}
                    <div className="rounded-xl bg-[#FFF6EA] dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-700/40 p-3.5 flex items-start gap-2.5">
                      <span className="w-5 h-5 rounded-full bg-[#F59E0B] text-white flex items-center justify-center shrink-0 mt-0.5">
                        <AlertCircle className="w-3.5 h-3.5" />
                      </span>
                      <div className="text-[12px] leading-relaxed text-[#4B3621] dark:text-amber-100">
                        <p className="font-bold">To Protect Your Account</p>
                        <p className="mt-0.5">Please use a payment method registered in your own name.</p>
                        <p>This simple step ensures your funds are always secure.</p>
                      </div>
                    </div>

                    {/* Centered M-PESA Logo */}
                    <div className="flex justify-center pt-1">
                      <div className="scale-125 py-1">
                        <MethodTileArtwork kind="mpesa" />
                      </div>
                    </div>

                    {/* Registered Profile Mobile Phone */}
                    <div className="max-w-[300px] mx-auto space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                        <span>Mobile Phone:</span>
                        {hasProfilePhone && (
                          <span className="text-[#0F9D58] font-semibold">Profile Verified</span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-300 dark:border-white/20">
                        {hasProfilePhone ? (
                          <span className="font-mono-num text-[15px] font-semibold tracking-wide">
                            {formatKenyaIntlDisplay(profilePhone)}
                          </span>
                        ) : (
                          <input
                            type="tel"
                            required
                            placeholder="+2547XXXXXXXX"
                            value={phone}
                            onChange={(e) => setPhone(e.target.value)}
                            className="w-full bg-transparent font-mono-num text-[15px] font-semibold focus:outline-none"
                          />
                        )}
                        <div className="flex items-center gap-1.5 shrink-0">
                          <KenyaFlagChip />
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                        </div>
                      </div>
                    </div>

                    {/* KES + USD Dual Sync Inputs matching Screenshot_20261130-211803 */}
                    <div className="max-w-[300px] mx-auto space-y-4">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 flex items-center border-b border-slate-300 dark:border-white/20 overflow-hidden rounded-t-md">
                          <span className="px-3 py-2 bg-slate-100 dark:bg-[#222734] text-[12px] font-semibold text-slate-700 dark:text-slate-200">
                            KES
                          </span>
                          <input
                            type="number"
                            min="1"
                            step="any"
                            placeholder="Amount"
                            value={amountKesInput}
                            onChange={(e) => handleKesChange(e.target.value)}
                            className="w-full px-3 py-2 bg-transparent font-mono-num text-[14px] focus:outline-none"
                          />
                        </div>
                        <div className="text-[10.5px] text-slate-500 dark:text-slate-400 leading-tight shrink-0 tabular-nums">
                          <div>Min &nbsp;$ 5</div>
                          <div>Max $ 1,800</div>
                        </div>
                      </div>

                      <div className="flex items-center justify-center gap-2 border-b border-slate-200 dark:border-white/15 pb-2">
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">Amount</span>
                        <input
                          type="number"
                          min="1"
                          step="any"
                          required
                          placeholder="0.00"
                          value={amountUsd}
                          onChange={(e) => handleUsdChange(e.target.value)}
                          className="w-24 text-center bg-transparent font-mono-num text-[15px] font-bold focus:outline-none"
                        />
                        <span className="text-[12px] font-semibold text-slate-700 dark:text-slate-200">USD</span>
                      </div>

                      <div className="text-center space-y-1">
                        <p className="text-[11.5px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                          1 KES = {inverseKesRate.toFixed(6)} USD &middot; 1 USD = {effectiveRate} KES
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          Paybill <strong className="text-slate-800 dark:text-slate-200">NIZOR LIMITED</strong> &middot; Est. Cost:{' '}
                          <strong className="text-slate-800 dark:text-slate-200">Ksh {estFeeKsh.toFixed(2)}</strong>
                        </p>
                      </div>
                    </div>

                    <div className="max-w-[260px] mx-auto pt-2">
                      <button
                        type="submit"
                        disabled={submitting || loadingPreview}
                        className="w-full min-h-[46px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-[14px] shadow-sm cursor-pointer disabled:opacity-60"
                      >
                        {loadingPreview ? 'Preparing prompt...' : submitting ? 'Processing...' : 'Next'}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="grid grid-cols-3 gap-2.5">
                      <div>
                        <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Amount</label>
                        <input
                          type="number"
                          min="1"
                          step="any"
                          required
                          value={amountUsd}
                          onChange={(e) => setAmountUsd(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#1D212C] border border-slate-200 dark:border-white/10 font-mono-num text-sm"
                        />
                      </div>
                      <div className="col-span-2">
                        <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Currency</label>
                        <select
                          value={selectedCurrency}
                          onChange={(e) => setSelectedCurrency(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#1D212C] border border-slate-200 dark:border-white/10 text-sm"
                        >
                          <option value="USDT">USDT (Tether)</option>
                          <option value="USDC">USDC (USD Coin)</option>
                          <option value="BTC">BTC (Bitcoin)</option>
                          <option value="ETH">ETH (Ethereum)</option>
                        </select>
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full min-h-[46px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-sm cursor-pointer disabled:opacity-60"
                    >
                      {submitting ? 'Processing deposit...' : `Deposit ${Number(amountUsd || 0).toFixed(2)} ${selectedCurrency}`}
                    </button>
                  </>
                )}
              </form>
            )}

            {step === 'pending' && completedInfo && (
              <div className="py-6 text-center space-y-6">
                {/* Circular provider badges matching Screenshot_20261130-211833 */}
                <div className="flex items-center justify-center gap-2 overflow-hidden px-1">
                  {[
                    { label: 'M-PESA', color: 'text-[#65A30D]' },
                    { label: 'AstroPay', color: 'text-slate-800 dark:text-slate-100' },
                    { label: 'BINANCE', color: 'text-[#D97706]' },
                    { label: 'Cards', color: 'text-[#EB001B]' },
                    { label: 'icash', color: 'text-[#0284C7]' },
                    { label: 'airtel', color: 'text-[#DC2626]' },
                    { label: 'DOGE', color: 'text-[#CA8A04]' },
                  ].map((b) => (
                    <div
                      key={b.label}
                      className="w-10 h-10 rounded-full bg-white dark:bg-[#222734] border border-slate-200 dark:border-white/10 shadow-xs flex items-center justify-center text-[8px] font-extrabold shrink-0"
                    >
                      <span className={b.color}>{b.label}</span>
                    </div>
                  ))}
                </div>

                <div className="space-y-3 text-left text-[13px] leading-relaxed text-slate-600 dark:text-slate-300 px-1">
                  <p>
                    Thank you. Your deposit of{' '}
                    <strong className="text-slate-900 dark:text-white">
                      +${completedInfo.amountUsd.toFixed(2)} USD
                    </strong>{' '}
                    (Ksh {completedInfo.amountKsh.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}) is{' '}
                    <strong className="text-[#0F9D58]">confirmed</strong>.
                  </p>
                  <p className="font-semibold text-slate-900 dark:text-white">
                    Your Real Main USD wallet has been immediately updated.
                  </p>
                  <p className="text-[12px]">
                    Transaction identifier:{' '}
                    <strong className="font-mono-num text-slate-900 dark:text-white">
                      {completedInfo.mpesaCode || completedInfo.ref}
                    </strong>
                    {completedInfo.accountRef ? ` · Account ${completedInfo.accountRef}` : ''}
                  </p>
                </div>

                <div className="pt-2 max-w-[240px] mx-auto">
                  <button
                    type="button"
                    onClick={() => {
                      setStep('select');
                      onClose();
                    }}
                    className="w-full min-h-[46px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-sm cursor-pointer"
                  >
                    Return to Deriv
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Exact Android SIM Toolkit M-PESA PIN Dialog matching Screenshot_20261130-211848 */}
        {pinPrompt && (
          <div
            className="fixed inset-0 z-[70] bg-black/75 backdrop-blur-xs flex items-center justify-center p-5"
            onClick={(e) => {
              e.stopPropagation();
              if (!submitting) setPinPrompt(null);
            }}
          >
            <form
              onSubmit={handleConfirmPin}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[345px] rounded-[24px] bg-[#20232A] text-[#F1F5F9] shadow-[0_24px_60px_-8px_rgba(0,0,0,0.85)] border border-white/[0.08] px-6 pt-6 pb-4 space-y-4"
            >
              <p className="text-[15px] font-medium leading-snug text-white">
                Would you like to pay Kshs.{' '}
                <span className="font-bold">
                  {Math.round(pinPrompt.totalDebitKsh).toLocaleString('en-US')}
                </span>{' '}
                to <span className="font-bold">{pinPrompt.merchantName}</span> for account{' '}
                <span className="font-mono-num font-bold">{pinPrompt.accountRef}</span>?
              </p>

              <p className="text-[11.5px] text-slate-300/90 tabular-nums leading-relaxed">
                Ksh {pinPrompt.amountKsh.toFixed(2)} + Fee Ksh {pinPrompt.transactionCostKsh.toFixed(2)} = Ksh{' '}
                {pinPrompt.totalDebitKsh.toFixed(2)} &middot; Credit +${pinPrompt.amountUsd.toFixed(2)} USD
              </p>

              <div className="space-y-1.5 pt-1">
                <label className="block text-[14px] text-slate-200">
                  Enter M-PESA PIN:
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  autoFocus
                  required
                  value={pinInput}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 6);
                    setPinInput(digits);
                    if (pinError) setPinError(null);
                  }}
                  className="w-full min-h-[42px] px-1 py-1.5 bg-transparent border-b-2 border-[#60A5FA] focus:border-[#93C5FD] focus:outline-none font-mono-num text-xl tracking-[0.4em] text-white"
                />
                {pinError && (
                  <p className="pt-1 text-[11.5px] font-semibold text-[#FCA5A5]">
                    {pinError}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-6 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setPinPrompt(null)}
                  className="min-h-[40px] px-2 text-[14px] font-semibold text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || pinInput.length < 4}
                  className="min-h-[40px] px-2 text-[14px] font-semibold text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer disabled:opacity-45"
                >
                  {submitting ? 'Sending...' : 'Send'}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg bg-white dark:bg-[#181B22] text-[#111319] dark:text-white rounded-t-[26px] sm:rounded-[26px] px-5 pt-3 pb-7 border-t sm:border border-slate-200 dark:border-white/[0.08] max-h-[88vh] overflow-y-auto relative"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-white/25 mx-auto mb-5 sm:hidden" />

        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-[22px] font-bold tracking-tight">Deposit</h2>
          <button
            type="button"
            onClick={onClose}
            className="hidden sm:flex w-8 h-8 rounded-full bg-slate-100 dark:bg-white/10 items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Horizontal Method Tiles matching Screenshot_20261130-211744 */}
        <div className="flex gap-3 overflow-x-auto no-scrollbar pb-2 pt-2">
          <button
            type="button"
            onClick={() => openForm('MPESA', 'USD')}
            className="relative min-w-[118px] bg-[#F4F5F7] dark:bg-[#222631] hover:bg-slate-200/70 dark:hover:bg-[#292E3C] rounded-2xl px-3 py-4 flex flex-col items-center gap-2.5 border border-slate-200/80 dark:border-white/[0.06] cursor-pointer shrink-0"
          >
            <span className="absolute -top-2 left-0 px-2 py-0.5 rounded-full bg-[#17B978] text-white text-[10px] font-semibold">
              Last used
            </span>
            <MethodTileArtwork kind="mpesa" />
            <span className="text-[13px] font-semibold">MPESA</span>
          </button>

          <button
            type="button"
            onClick={() => openForm('DusuPay Mobile Money', 'USD')}
            className="min-w-[122px] bg-[#F4F5F7] dark:bg-[#222631] hover:bg-slate-200/70 dark:hover:bg-[#292E3C] rounded-2xl px-3 py-4 flex flex-col items-center gap-2.5 border border-slate-200/80 dark:border-white/[0.06] cursor-pointer shrink-0"
          >
            <MethodTileArtwork kind="dusupay" />
            <span className="text-[12px] font-semibold whitespace-nowrap">Mobile Money</span>
          </button>

          <button
            type="button"
            onClick={() => openForm('Payment Agent', 'USD')}
            className="min-w-[122px] bg-[#F4F5F7] dark:bg-[#222631] hover:bg-slate-200/70 dark:hover:bg-[#292E3C] rounded-2xl px-3 py-4 flex flex-col items-center gap-2.5 border border-slate-200/80 dark:border-white/[0.06] cursor-pointer shrink-0"
          >
            <MethodTileArtwork kind="payment_agent" />
            <span className="text-[12px] font-semibold whitespace-nowrap">Payment Agent</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              setActiveTab('portfolio');
            }}
            className="min-w-[112px] bg-[#F4F5F7] dark:bg-[#222631] hover:bg-slate-200/70 dark:hover:bg-[#292E3C] rounded-2xl px-3 py-4 flex flex-col items-center gap-2.5 border border-slate-200/80 dark:border-white/[0.06] cursor-pointer shrink-0"
          >
            <div className="h-9 flex items-center justify-center font-display font-extrabold text-[13px]">
              <span className="text-[#FF444F] italic mr-1">deriv</span>
              <span>P2P</span>
            </div>
            <span className="text-[12px] font-semibold whitespace-nowrap">Deriv P2P</span>
          </button>
        </div>

        {/* Vertical Options matching Screenshot_20261130-211744 */}
        <div className="mt-4 space-y-3">
          <button
            type="button"
            onClick={() => openForm('Crypto Quick Deposit', 'USDT')}
            className="w-full p-4 rounded-2xl bg-[#F4F5F7] dark:bg-[#222631] hover:bg-slate-200/70 dark:hover:bg-[#292E3C] border border-slate-200/80 dark:border-white/[0.06] flex items-center gap-3.5 text-left cursor-pointer"
          >
            <span className="w-9 h-9 rounded-full border border-slate-300 dark:border-white/25 flex items-center justify-center shrink-0">
              <Bitcoin className="w-4 h-4" />
            </span>
            <div>
              <p className="text-[15px] font-semibold">Crypto</p>
              <p className="text-[12px] text-slate-500 dark:text-[#9BA3B0]">Quick deposits</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectedMethod('Bank, Card & E-Wallet');
              setSelectedCurrency('USD');
              setStep('usd-methods');
            }}
            className="w-full p-4 rounded-2xl bg-[#F4F5F7] dark:bg-[#222631] hover:bg-slate-200/70 dark:hover:bg-[#292E3C] border border-slate-200/80 dark:border-white/[0.06] flex items-center gap-3.5 text-left cursor-pointer"
          >
            <span className="w-9 h-9 rounded-full border border-slate-300 dark:border-white/25 flex items-center justify-center shrink-0">
              <DollarSign className="w-4 h-4" />
            </span>
            <div>
              <p className="text-[15px] font-semibold">USD</p>
              <p className="text-[12px] text-slate-500 dark:text-[#9BA3B0]">Fund via bank, card, e-wallet, and crypto.</p>
            </div>
          </button>

          {viewMore && (
            <button
              type="button"
              onClick={() => {
                onClose();
                setActiveTab('portfolio');
              }}
              className="w-full p-4 rounded-2xl bg-[#F4F5F7] dark:bg-[#222631] hover:bg-slate-200/70 dark:hover:bg-[#292E3C] border border-slate-200/80 dark:border-white/[0.06] flex items-center gap-3.5 text-left cursor-pointer"
            >
              <span className="w-9 h-9 rounded-lg border border-slate-300 dark:border-white/25 flex items-center justify-center text-[10px] font-extrabold tracking-tight shrink-0">
                P2P
              </span>
              <div>
                <p className="text-[15px] font-semibold">P2P</p>
                <p className="text-[12px] text-slate-500 dark:text-[#9BA3B0] leading-snug">
                  Buy and sell USD with other traders. Deposit and withdraw in your local currency.
                </p>
              </div>
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setViewMore((v) => !v)}
          className="w-full mt-5 py-2 flex items-center justify-center gap-1.5 text-[14px] font-semibold cursor-pointer"
        >
          <span>{viewMore ? 'View less' : 'View more'}</span>
          {viewMore ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>
      </div>
    </div>
  );
};

export const WithdrawSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  onCompleted?: () => void;
}> = ({ open, onClose, onCompleted }) => {
  const { user, accounts, kesRate, refreshAll, setActiveTab, showToast } = useApp();
  const [liveKesRate, setLiveKesRate] = useState<number>(kesRate);
  const [viewMore, setViewMore] = useState(false);
  const [step, setStep] = useState<'select' | 'verify' | 'form'>('select');
  const [selectedMethod, setSelectedMethod] = useState('MPESA');
  const [amount, setAmount] = useState('');
  const [phone, setPhone] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [resendSec, setResendSec] = useState(60);
  const [hintCode, setHintCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([]);

  const effectiveRate = liveKesRate > 0 ? liveKesRate : kesRate;
  const profilePhone = String(user?.phone || '').trim();
  const hasProfilePhone = Boolean(profilePhone);
  const realBalances = getCanonicalBalances(user, accounts, 'real', null, 'options', 'mt5_standard', []);
  const realMainUsd = realBalances.mainUsdBal;

  useEffect(() => {
    setLiveKesRate(kesRate);
  }, [kesRate]);

  useEffect(() => {
    if (open) {
      setPhone(user?.phone || '');
      apiFetch<PublicSettings>('/api/settings/public', { skipAuth: true })
        .then((res) => {
          const r = Number(res?.global?.kesRate);
          if (Number.isFinite(r) && r > 0) setLiveKesRate(r);
        })
        .catch(() => {});
    } else {
      setStep('select');
      setOtpDigits(['', '', '', '', '', '']);
      setHintCode('');
      setVerifyingOtp(false);
      setAmount('');
    }
  }, [open, user?.phone]);

  useEffect(() => {
    if (step !== 'verify' || resendSec <= 0) return;
    const t = setInterval(() => {
      setResendSec((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => clearInterval(t);
  }, [step, resendSec]);

  if (!open) return null;

  const isCryptoWithdraw = selectedMethod.toLowerCase().includes('crypto');
  const verifyCode = otpDigits.join('');
  const kshPayoutEstimate = Number(amount || 0) * effectiveRate;

  const requestCode = async () => {
    setResendSec(60);
    try {
      const res = await apiFetch<{ hintCode?: string; message?: string }>('/api/cashier/withdraw/request-code', {
        method: 'POST',
      });
      if (res.hintCode) setHintCode(res.hintCode);
      showToast(res.message || 'Verification code sent to your email', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to send verification code', 'error');
    }
  };

  const openVerifyStep = (methodName: string) => {
    setSelectedMethod(methodName);
    setOtpDigits(['', '', '', '', '', '']);
    setHintCode('');
    setStep('verify');
    void requestCode();
    setTimeout(() => otpInputRefs.current[0]?.focus(), 80);
  };

  const submitOtpVerification = async (codeStr: string) => {
    if (codeStr.length !== 6 || verifyingOtp) return;
    setVerifyingOtp(true);
    try {
      await apiFetch('/api/cashier/withdraw/verify-code', {
        method: 'POST',
        body: JSON.stringify({ code: codeStr }),
      });
      setStep('form');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Invalid verification code', 'error');
      setOtpDigits(['', '', '', '', '', '']);
      setTimeout(() => otpInputRefs.current[0]?.focus(), 60);
    } finally {
      setVerifyingOtp(false);
    }
  };

  const handleOtpDigitChange = (idx: number, raw: string) => {
    const clean = raw.replace(/[^\d]/g, '');
    if (clean.length > 1) {
      const next = clean.slice(0, 6).split('');
      const padded = Array.from({ length: 6 }, (_, i) => next[i] || '');
      setOtpDigits(padded);
      if (padded.every(Boolean)) {
        void submitOtpVerification(padded.join(''));
      } else {
        const nextIdx = Math.min(5, next.length);
        otpInputRefs.current[nextIdx]?.focus();
      }
      return;
    }
    const next = [...otpDigits];
    next[idx] = clean;
    setOtpDigits(next);
    if (clean && idx < 5) {
      otpInputRefs.current[idx + 1]?.focus();
    }
    const joined = next.join('');
    if (joined.length === 6) {
      void submitOtpVerification(joined);
    }
  };

  const handleOtpKeyDown = (idx: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[idx] && idx > 0) {
      otpInputRefs.current[idx - 1]?.focus();
    }
  };

  const handleWithdraw = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
      showToast('Enter a valid withdrawal amount first', 'error');
      return;
    }
    if (num > realMainUsd + 1e-9) {
      showToast(`Insufficient Real Main USD balance ($${realMainUsd.toFixed(2)} available)`, 'error');
      return;
    }
    const activePhone = (profilePhone || phone).trim();
    if (!isCryptoWithdraw && !activePhone) {
      showToast('No registered M-Pesa phone number found on your profile.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiFetch<{ toastNotification?: any }>('/api/cashier/withdraw', {
        method: 'POST',
        body: JSON.stringify({
          amount: num,
          currency: 'USD',
          method: selectedMethod,
          phone: !isCryptoWithdraw ? activePhone : undefined,
          verification_code: verifyCode,
          accountMode: 'real',
        }),
      });
      await refreshAll();
      onCompleted?.();
      if (res?.toastNotification) {
        showToast(res.toastNotification);
      } else {
        showToast({
          type: 'withdrawal',
          appLabel: 'DERIV · Cashier',
          title: 'Withdrawal Submitted',
          message: `Withdrawal of ${num.toFixed(2)} USD submitted via ${selectedMethod}`,
          amountText: `-${num.toFixed(2)} USD`,
          actionTab: 'portfolio',
        });
      }
      setStep('select');
      setOtpDigits(['', '', '', '', '', '']);
      setHintCode('');
      setAmount('');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Withdrawal failed', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Email verification and Withdraw USD screens matching Screenshots 211903, 211915, 211958, 212030
  if (step === 'verify' || step === 'form') {
    return (
      <div
        className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
        onClick={onClose}
      >
        <div
          className="w-full sm:max-w-md h-[94vh] sm:h-auto sm:max-h-[90vh] bg-white dark:bg-[#14171F] text-[#111319] dark:text-white rounded-t-[26px] sm:rounded-[26px] flex flex-col overflow-hidden border-t sm:border border-slate-200 dark:border-white/[0.08] relative"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header Bar */}
          <div className="px-5 pt-4 pb-3 flex items-center justify-between border-b border-slate-100 dark:border-white/[0.06]">
            <button
              type="button"
              onClick={() => setStep(step === 'form' ? 'verify' : 'select')}
              className="w-9 h-9 rounded-full bg-slate-100 dark:bg-white/10 flex items-center justify-center cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close withdraw"
              className="w-9 h-9 rounded-full bg-slate-100 dark:bg-white/10 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-5">
            {step === 'verify' ? (
              <div className="space-y-6 relative">
                <div>
                  <h2 className="font-display text-[22px] font-bold tracking-tight">Verify your email</h2>
                  <p className="text-[14px] text-slate-600 dark:text-slate-300 mt-1.5 leading-snug">
                    Enter the 6-digit code sent to{' '}
                    <strong className="font-semibold text-slate-900 dark:text-white">{user?.email}</strong>.
                  </p>
                </div>

                {/* 6 Individual Digit Boxes matching Screenshot_20261130-211915 & 211958 */}
                <div className="flex items-center justify-center gap-2.5 pt-1">
                  {otpDigits.map((digit, idx) => (
                    <input
                      key={idx}
                      ref={(el) => {
                        otpInputRefs.current[idx] = el;
                      }}
                      type="text"
                      inputMode="numeric"
                      autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                      maxLength={6}
                      value={digit}
                      onChange={(e) => handleOtpDigitChange(idx, e.target.value)}
                      onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                      className="w-11 h-12 rounded-xl border border-slate-300 dark:border-white/20 bg-white dark:bg-[#1D212C] text-center font-mono-num text-lg font-bold focus:outline-none focus:border-slate-900 dark:focus:border-white"
                    />
                  ))}
                </div>

                {hintCode && (
                  <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-700/40 px-3.5 py-2.5 text-center text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>
                      Verification Code: <strong className="font-mono-num text-sm">{hintCode}</strong>
                    </span>
                  </div>
                )}

                <p className="text-center text-[13px] text-slate-600 dark:text-slate-300">
                  Didn&apos;t get the code? Check your spam folder or resend it.
                </p>

                <button
                  type="button"
                  disabled={resendSec > 0 || verifyingOtp}
                  onClick={requestCode}
                  className="w-full min-h-[46px] rounded-full border border-slate-300 dark:border-white/20 font-semibold text-[14px] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/5 cursor-pointer disabled:opacity-50"
                >
                  {resendSec > 0 ? `Resend code (${resendSec}s)` : 'Resend code'}
                </button>

                {verifyingOtp && (
                  <div className="py-6 flex flex-col items-center justify-center gap-2">
                    <div className="w-11 h-11 rounded-full bg-white shadow-md border border-slate-100 flex items-center justify-center">
                      <Loader2 className="w-6 h-6 text-[#FF444F] animate-spin" />
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <form onSubmit={handleWithdraw} className="space-y-5">
                <h2 className="font-display text-[22px] font-bold tracking-tight">Withdraw USD</h2>

                {/* 3-Column Balance Summary matching Screenshot_20261130-212030 */}
                <div className="grid grid-cols-3 gap-2 text-center py-2 border-b border-slate-100 dark:border-white/[0.08]">
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Current Balance</p>
                    <p className="mt-1 font-mono-num text-[14px] font-bold tabular-nums">
                      $ {realMainUsd.toFixed(2)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Pending Payout(s)</p>
                    <p className="mt-1 font-mono-num text-[14px] font-bold tabular-nums">-$ 0.00</p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">Available Balance USD</p>
                    <p className="mt-1 font-mono-num text-[14px] font-bold tabular-nums text-[#0F9D58]">
                      $ {realMainUsd.toFixed(2)}
                    </p>
                  </div>
                </div>

                {/* Step 1: Enter withdrawal amount */}
                <div className="space-y-3">
                  <div className="flex items-center gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-[#FF444F] text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <span className="text-[13px] font-medium text-slate-700 dark:text-slate-200">
                      Enter withdrawal amount
                    </span>
                  </div>

                  <div className="pl-7 space-y-2">
                    <input
                      type="number"
                      min="1"
                      step="any"
                      required
                      placeholder="0.00"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="w-40 text-center bg-transparent border-b border-slate-300 dark:border-white/25 py-1.5 font-mono-num text-[16px] font-semibold focus:outline-none focus:border-[#FF444F]"
                    />
                    {!isCryptoWithdraw && (
                      <div className="flex items-center gap-2 text-[11.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                        <KenyaFlagChip />
                        <span>
                          {hasProfilePhone ? formatKenyaIntlDisplay(profilePhone) : (
                            <input
                              type="tel"
                              placeholder="07XXXXXXXX"
                              value={phone}
                              onChange={(e) => setPhone(e.target.value)}
                              className="bg-transparent border-b border-slate-300 dark:border-white/20 px-1 py-0.5 text-xs focus:outline-none"
                            />
                          )}
                        </span>
                        <span>&middot;</span>
                        <span className="font-semibold text-[#0F9D58]">
                          ≈ KSh {Number.isFinite(kshPayoutEstimate) ? kshPayoutEstimate.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '0.00'}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Step 2: Select a payment method below */}
                <div className="space-y-3">
                  <div className="flex items-center gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-[#FF444F] text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                      2
                    </span>
                    <span className="text-[13px] font-medium text-slate-700 dark:text-slate-200">
                      Select a payment method below
                    </span>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting || !Number(amount)}
                    className="w-full rounded-xl bg-slate-50 dark:bg-[#1D212C] hover:bg-slate-100 dark:hover:bg-[#252A38] border border-slate-200 dark:border-white/10 p-4 flex items-center gap-3.5 text-left cursor-pointer disabled:opacity-60 transition-colors"
                  >
                    <div className="shrink-0">
                      {isCryptoWithdraw ? (
                        <CryptoCircleBadge code="USDT" />
                      ) : (
                        <MethodTileArtwork kind="mpesa" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-[14px] font-bold">
                        {isCryptoWithdraw ? selectedMethod : 'MPESA'}
                      </p>
                      <p className="text-[12px] text-slate-600 dark:text-slate-300">
                        {isCryptoWithdraw
                          ? 'Withdraw crypto directly from your Real USD wallet.'
                          : 'Make easy withdrawals using your Mobile number.'}
                      </p>
                      <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">
                        Withdrawal: up to 1 day &middot; Max $ 1,000
                      </p>
                    </div>
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={submitting || !Number(amount)}
                  className="w-full min-h-[46px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-sm cursor-pointer disabled:opacity-55"
                >
                  {submitting ? 'Submitting payout...' : `Withdraw ${Number(amount || 0).toFixed(2)} USD`}
                </button>

                {/* Info Notice matching Screenshot_20261130-212030 */}
                <div className="rounded-xl bg-[#EEF6FF] dark:bg-sky-950/35 border border-sky-200/80 dark:border-sky-800/40 p-3.5 flex items-start gap-2.5 text-[12px] text-slate-700 dark:text-sky-100">
                  <Info className="w-4 h-4 text-slate-700 dark:text-sky-300 shrink-0 mt-0.5" />
                  <p>
                    If you need help with your withdrawal, please{' '}
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        setActiveTab('portfolio');
                      }}
                      className="text-[#FF444F] font-semibold hover:underline cursor-pointer"
                    >
                      click here
                    </button>{' '}
                    to visit our Help Centre. Alternatively, you may reach us via live chat.
                  </p>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg bg-white dark:bg-[#181B22] text-[#111319] dark:text-white rounded-t-[26px] sm:rounded-[26px] px-5 pt-3 pb-7 border-t sm:border border-slate-200 dark:border-white/[0.08] max-h-[88vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-white/25 mx-auto mb-5 sm:hidden" />

        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-[22px] font-bold tracking-tight">Withdraw</h2>
          <button
            type="button"
            onClick={onClose}
            className="hidden sm:flex w-8 h-8 rounded-full bg-slate-100 dark:bg-white/10 items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Featured Dark MPESA Card matching Screenshot_20261130-211938 */}
        <div className="mb-4">
          <button
            type="button"
            onClick={() => openVerifyStep('MPESA')}
            className="w-28 bg-gradient-to-br from-[#19281A] via-[#13171F] to-[#111318] text-white rounded-2xl p-3.5 text-left shadow-md border border-white/10 hover:brightness-110 transition-all cursor-pointer"
          >
            <div className="flex justify-start">
              <MethodTileArtwork kind="mpesa" />
            </div>
            <p className="font-display font-bold text-[14px] mt-3">MPESA</p>
            <span className="inline-block mt-1 px-2 py-0.5 rounded bg-white/15 text-white/85 text-[10px] font-medium">
              Suggested
            </span>
          </button>
        </div>

        <div className="space-y-3">
          <button
            type="button"
            onClick={() => openVerifyStep('Crypto Wallet Withdrawal')}
            className="w-full p-4 rounded-2xl bg-[#F4F5F7] dark:bg-[#222631] hover:bg-slate-200/70 dark:hover:bg-[#292E3C] border border-slate-200/80 dark:border-white/[0.06] flex items-center gap-3.5 text-left cursor-pointer"
          >
            <span className="w-9 h-9 rounded-full border border-slate-300 dark:border-white/25 flex items-center justify-center shrink-0">
              <Bitcoin className="w-4 h-4" />
            </span>
            <div>
              <p className="text-[15px] font-semibold">Crypto</p>
              <p className="text-[12px] text-slate-500 dark:text-[#9BA3B0]">Withdraw using major cryptocurrencies directly from your wallet.</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => openVerifyStep('MPESA')}
            className="w-full p-4 rounded-2xl bg-[#F4F5F7] dark:bg-[#222631] hover:bg-slate-200/70 dark:hover:bg-[#292E3C] border border-slate-200/80 dark:border-white/[0.06] flex items-center gap-3.5 text-left cursor-pointer"
          >
            <span className="w-9 h-9 rounded-full border border-slate-300 dark:border-white/25 flex items-center justify-center shrink-0">
              <DollarSign className="w-4 h-4" />
            </span>
            <div>
              <p className="text-[15px] font-semibold">USD</p>
              <p className="text-[12px] text-slate-500 dark:text-[#9BA3B0]">Withdraw via bank, card, e-wallet, and crypto.</p>
            </div>
          </button>

          {viewMore && (
            <>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  setActiveTab('portfolio');
                }}
                className="w-full p-4 rounded-2xl bg-[#F4F5F7] dark:bg-[#222631] hover:bg-slate-200/70 dark:hover:bg-[#292E3C] border border-slate-200/80 dark:border-white/[0.06] flex items-center gap-3.5 text-left cursor-pointer"
              >
                <span className="w-9 h-9 rounded-lg border border-slate-300 dark:border-white/25 flex items-center justify-center text-[10px] font-extrabold tracking-tight shrink-0">
                  P2P
                </span>
                <div>
                  <p className="text-[15px] font-semibold">P2P</p>
                  <p className="text-[12px] text-slate-500 dark:text-[#9BA3B0] leading-snug">
                    Buy and sell USD with other traders. Deposit and withdraw in your local currency.
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => openVerifyStep('Payment Agent')}
                className="w-full p-4 rounded-2xl bg-[#F4F5F7] dark:bg-[#222631] hover:bg-slate-200/70 dark:hover:bg-[#292E3C] border border-slate-200/80 dark:border-white/[0.06] flex items-center gap-3.5 text-left cursor-pointer"
              >
                <span className="w-9 h-9 rounded-full border border-slate-300 dark:border-white/25 flex items-center justify-center shrink-0">
                  <Users className="w-4 h-4" />
                </span>
                <div>
                  <p className="text-[15px] font-semibold">Payment agent</p>
                  <p className="text-[12px] text-slate-500 dark:text-[#9BA3B0] leading-snug">
                    Deposit and withdraw in your local currency via a verified local agent.
                  </p>
                </div>
              </button>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => setViewMore((v) => !v)}
          className="w-full mt-5 py-2 flex items-center justify-center gap-1.5 text-[14px] font-semibold cursor-pointer"
        >
          <span>{viewMore ? 'View less' : 'View more'}</span>
          {viewMore ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </button>
      </div>
    </div>
  );
};

interface TransferTargetItem {
  id: string;
  group: 'Trading' | 'Wallet';
  label: string;
  currency: string;
  decimals: number;
  balance: number;
  backendKey: string;
  accountId?: number | null;
  icon: React.ReactNode;
}

export const TransferScreen: React.FC<{
  open: boolean;
  onClose: () => void;
  onOpenDeposit?: () => void;
  initialFromId?: string;
  initialToId?: string;
  accountMode?: 'real' | 'demo';
}> = ({
  open,
  onClose,
  onOpenDeposit,
  initialFromId = 'wallet-usd',
  initialToId = 'cfds-std2',
  accountMode: accountModeProp = 'real',
}) => {
  const { user, accounts, refreshAll, showToast } = useApp();
  const [fromId, setFromId] = useState(initialFromId);
  const [toId, setToId] = useState(initialToId);
  const [amount, setAmount] = useState('');
  const [selectorMode, setSelectorMode] = useState<'from' | 'to' | null>(null);
  const [search, setSearch] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setFromId(initialFromId);
      setToId(initialToId);
      setAmount('');
      setSelectorMode(null);
    }
  }, [open, initialFromId, initialToId]);

  const effectiveMode = accountModeProp === 'demo' ? 'demo' : 'real';
  const canonical = getCanonicalBalances(user, accounts, effectiveMode, null);
  const modeCfdAccounts = accounts.filter(
    (a) => Boolean(a.is_virtual) === (effectiveMode === 'demo') && (a.platform?.includes('mt5') || a.platform === 'ctrader')
  );

  const items: TransferTargetItem[] = useMemo(() => {
    const std2Acc = modeCfdAccounts.find((a) => String(a.account_type || '').toLowerCase().includes('standard 2'));
    const std3Acc = modeCfdAccounts.find((a) => String(a.account_type || '').toLowerCase().includes('standard 3'));
    const swfAcc = modeCfdAccounts.find((a) => String(a.account_type || '').toLowerCase().includes('swap'));
    const ctrAcc = modeCfdAccounts.find(
      (a) => a.platform === 'ctrader' || String(a.account_type || '').toLowerCase().includes('ctrader')
    );

    const std2Bal = Number(std2Acc?.balance ?? 0);
    const std3Bal = Number(
      std3Acc?.balance ?? (std2Acc ? (std2Bal === 0 ? canonical.mt5StdBal : 0) : canonical.mt5StdBal)
    );
    const swfBal = Number(swfAcc?.balance ?? canonical.mt5GoldBal);
    const ctrBal = Number(ctrAcc?.balance ?? 0);

    const spot = effectiveMode === 'real' ? user?.real_exchange_balances || {} : user?.exchange_balances || {};
    const cryptoWallets: Array<{ code: string; label: string; dec: number }> = [
      { code: 'TRX', label: 'TRX', dec: 6 },
      { code: 'LTC', label: 'Litecoin', dec: 8 },
      { code: 'BTC', label: 'Bitcoin', dec: 8 },
      { code: 'BNB', label: 'BNB', dec: 8 },
      { code: 'ETH', label: 'Ethereum', dec: 8 },
      { code: 'SOL', label: 'Solana', dec: 8 },
      { code: 'DOGE', label: 'Dogecoin', dec: 8 },
      { code: 'ADA', label: 'Cardano', dec: 6 },
      { code: 'AVAX', label: 'AVAX (Avalanche C-Chain)', dec: 8 },
      { code: 'POL', label: 'POL (Polygon Network)', dec: 8 },
      { code: 'USDT', label: 'USDT', dec: 2 },
      { code: 'USDC', label: 'USDC', dec: 2 },
    ];

    return [
      {
        id: 'cfds-std2',
        group: 'Trading',
        label: 'CFDs | Standard 2',
        currency: 'USD',
        decimals: 2,
        balance: std2Bal,
        backendKey: 'CFDs | Standard 2',
        accountId: std2Acc?.id ?? null,
        icon: <Mt5Badge variant="STD" size="sm" />,
      },
      {
        id: 'cfds-std3',
        group: 'Trading',
        label: 'CFDs | Standard 3',
        currency: 'USD',
        decimals: 2,
        balance: std3Bal,
        backendKey: 'CFDs | Standard 3',
        accountId: std3Acc?.id ?? null,
        icon: <Mt5Badge variant="STD" size="sm" />,
      },
      {
        id: 'cfds-swf',
        group: 'Trading',
        label: 'Swap-Free',
        currency: 'USD',
        decimals: 2,
        balance: swfBal,
        backendKey: 'Swap-Free',
        accountId: swfAcc?.id ?? null,
        icon: <Mt5Badge variant="SWF" size="sm" />,
      },
      {
        id: 'ctrader',
        group: 'Trading',
        label: 'cTrader',
        currency: 'USD',
        decimals: 2,
        balance: ctrBal,
        backendKey: 'cTrader',
        accountId: ctrAcc?.id ?? null,
        icon: <CTraderBadge size="sm" />,
      },
      {
        id: 'options',
        group: 'Trading',
        label: 'Options',
        currency: 'USD',
        decimals: 2,
        balance: canonical.optionsBal,
        backendKey: 'Options',
        icon: <OptionsSquareBadge size="sm" monochrome />,
      },
      {
        id: 'wallet-usd',
        group: 'Wallet',
        label: 'US Dollar',
        currency: 'USD',
        decimals: 2,
        balance: canonical.mainUsdBal,
        backendKey: 'USD Wallet',
        icon: <UsCircleFlagIcon size="md" />,
      },
      ...cryptoWallets.map((cw) => ({
        id: `wallet-${cw.code.toLowerCase()}`,
        group: 'Wallet' as const,
        label: cw.label,
        currency: cw.code,
        decimals: cw.dec,
        balance: Number((spot as any)[cw.code] ?? 0),
        backendKey: 'Deriv Exchange',
        icon: <CryptoCircleBadge code={cw.code} />,
      })),
    ];
  }, [
    canonical.mainUsdBal,
    canonical.mt5GoldBal,
    canonical.mt5StdBal,
    canonical.optionsBal,
    effectiveMode,
    modeCfdAccounts,
    user?.exchange_balances,
    user?.real_exchange_balances,
  ]);

  if (!open) return null;

  const fromItem = items.find((i) => i.id === fromId) || items.find((i) => i.id === 'wallet-usd')!;
  const toItem = items.find((i) => i.id === toId) || items[0];

  const handleSwap = () => {
    const prevFrom = fromId;
    setFromId(toId);
    setToId(prevFrom);
  };

  const applyPct = (pct: number) => {
    const v = Number((fromItem.balance * pct).toFixed(2));
    setAmount(v > 0 ? String(v) : '0.00');
  };

  const numericAmount = Number(amount);
  const canTransfer =
    Number.isFinite(numericAmount) &&
    numericAmount > 0 &&
    numericAmount <= fromItem.balance &&
    fromItem.id !== toItem.id;

  const handleExecuteTransfer = async () => {
    if (!canTransfer) return;
    setSubmitting(true);
    try {
      await apiFetch('/api/cashier/transfer', {
        method: 'POST',
        body: JSON.stringify({
          account_from: fromItem.backendKey,
          account_to: toItem.backendKey,
          account_from_id: fromItem.accountId ?? null,
          account_to_id: toItem.accountId ?? null,
          amount: numericAmount,
          currency: 'USD',
          accountMode: effectiveMode,
        }),
      });
      await refreshAll();
      showToast(`Transferred ${numericAmount.toFixed(2)} USD to ${toItem.label}`, 'success');
      setAmount('');
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Transfer failed', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const filteredSelectorItems = items.filter(
    (item) =>
      item.label.toLowerCase().includes(search.toLowerCase()) ||
      item.currency.toLowerCase().includes(search.toLowerCase())
  );
  const tradingList = filteredSelectorItems.filter((i) => i.group === 'Trading');
  const walletList = filteredSelectorItems.filter((i) => i.group === 'Wallet');

  return (
    <div className="fixed inset-0 z-50 bg-[#0E0F13] text-white flex flex-col">
      <div className="max-w-lg w-full mx-auto flex-1 flex flex-col px-5 pt-4 pb-6 overflow-y-auto">
        <div className="mb-5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Back"
            className="w-9 h-9 rounded-full bg-[#242833] hover:bg-[#2F3544] flex items-center justify-center cursor-pointer"
          >
            <ArrowLeft className="w-[18px] h-[18px]" />
          </button>
        </div>

        <h1 className="font-display text-[22px] font-bold tracking-tight mb-5">Transfer</h1>

        {/* From / Swap / To Card Stack matching 105241 */}
        <div className="relative space-y-2.5">
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setSelectorMode('from');
            }}
            className="w-full p-4 rounded-2xl bg-[#181B22] border border-white/[0.1] flex items-center justify-between text-left cursor-pointer hover:border-white/20"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="space-y-2 w-full">
                <p className="text-[12px] text-[#9BA3B0]">From</p>
                <div className="flex items-center gap-3">
                  {fromItem.icon}
                  <div>
                    <p className="text-[15px] font-bold text-white leading-tight">{fromItem.label}</p>
                    <p className="text-[12px] text-[#9BA3B0] font-mono-num mt-0.5">
                      {fromItem.balance.toFixed(fromItem.decimals)} {fromItem.currency}
                    </p>
                  </div>
                </div>
              </div>
            </div>
            <ChevronDown className="w-4 h-4 text-[#9BA3B0] shrink-0" />
          </button>

          {/* Overlapping Swap Circle */}
          <div className="flex justify-center -my-3 relative z-10 pointer-events-none">
            <button
              type="button"
              onClick={handleSwap}
              aria-label="Swap accounts"
              className="pointer-events-auto w-9 h-9 rounded-full bg-[#242833] hover:bg-[#313644] border border-[#0E0F13] flex items-center justify-center cursor-pointer shadow-md"
            >
              <ArrowUpDown className="w-4 h-4 text-white" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setSearch('');
              setSelectorMode('to');
            }}
            className="w-full p-4 rounded-2xl bg-[#181B22] border border-white/[0.1] flex items-center justify-between text-left cursor-pointer hover:border-white/20"
          >
            <div className="space-y-2">
              <p className="text-[12px] text-[#9BA3B0]">To</p>
              <div className="flex items-center gap-3">
                {toItem.icon}
                <div>
                  <p className="text-[15px] font-bold text-white leading-tight">{toItem.label}</p>
                  <p className="text-[12px] text-[#9BA3B0] font-mono-num mt-0.5">
                    {toItem.balance.toFixed(toItem.decimals)} {toItem.currency}
                  </p>
                </div>
              </div>
            </div>
            <ChevronDown className="w-4 h-4 text-[#9BA3B0] shrink-0" />
          </button>
        </div>

        {/* No funds warning banner matching 105241 */}
        {fromItem.balance <= 0 && (
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenDeposit?.();
            }}
            className="mt-3.5 w-full px-4 py-3 rounded-xl bg-[#FDF5E6] text-[#B45309] flex items-center justify-between text-[13px] font-medium cursor-pointer"
          >
            <span>
              No funds in Wallet. <span className="underline font-semibold">Deposit now.</span>
            </span>
            <span className="w-6 h-6 rounded-full bg-[#E69D00] text-white flex items-center justify-center shrink-0">
              <ChevronRight className="w-4 h-4 stroke-[2.5]" />
            </span>
          </button>
        )}

        {/* Amount Box + Chips matching 105241 */}
        <div className="mt-4">
          <div className="flex items-center px-4 py-3.5 rounded-xl bg-[#181B22] border border-white/[0.12] focus-within:border-white/35">
            <input
              type="number"
              min="0"
              step="any"
              placeholder="Amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="flex-1 bg-transparent text-[15px] text-white placeholder-[#7A8291] outline-none font-mono-num"
            />
            <span className="text-[14px] text-[#9BA3B0] font-semibold ml-2">{fromItem.currency}</span>
          </div>
          <p className="text-[12px] text-[#9BA3B0] mt-2">
            Available: {fromItem.balance.toFixed(fromItem.decimals)} {fromItem.currency}
          </p>

          <div className="grid grid-cols-4 gap-2.5 mt-4">
            {[
              { label: '25%', pct: 0.25 },
              { label: '50%', pct: 0.5 },
              { label: '75%', pct: 0.75 },
              { label: '100%', pct: 1 },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => applyPct(chip.pct)}
                className="py-2 rounded-full border border-white/25 hover:border-white/50 text-[13px] font-medium text-white cursor-pointer"
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1" />

        <button
          type="button"
          disabled={!canTransfer || submitting}
          onClick={handleExecuteTransfer}
          className={`w-full mt-8 py-3.5 rounded-full text-[15px] font-semibold transition-colors ${
            canTransfer
              ? 'bg-[#FF444F] hover:bg-[#E63946] text-white cursor-pointer'
              : 'bg-[#4E2228] text-white/40 cursor-not-allowed'
          }`}
        >
          {submitting ? 'Transferring...' : 'Transfer'}
        </button>
      </div>

      {/* From / To Bottom Selector Sheet matching 105222 & 105231 */}
      {selectorMode && (
        <div
          className="fixed inset-0 z-60 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
          onClick={() => setSelectorMode(null)}
        >
          <div
            className="w-full sm:max-w-lg bg-[#181B22] text-white rounded-t-[26px] sm:rounded-[26px] px-5 pt-3 pb-7 border-t sm:border border-white/[0.08] max-h-[82vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-white/25 mx-auto mb-4 sm:hidden" />
            <h2 className="font-display text-[17px] font-bold text-center mb-4">
              {selectorMode === 'from' ? 'From' : 'To'}
            </h2>

            <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-[#13151B] border border-white/[0.08] mb-5">
              <Search className="w-4 h-4 text-[#8E95A2]" />
              <input
                type="text"
                placeholder="Search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="flex-1 bg-transparent text-sm text-white placeholder-[#7A8291] outline-none"
              />
            </div>

            {tradingList.length > 0 && (
              <div className="mb-5">
                <p className="text-[13px] font-medium text-[#9BA3B0] mb-2.5">Trading</p>
                <div className="space-y-2.5">
                  {tradingList.map((item) => {
                    const selected = (selectorMode === 'from' ? fromId : toId) === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          if (selectorMode === 'from') setFromId(item.id);
                          else setToId(item.id);
                          setSelectorMode(null);
                        }}
                        className="w-full p-3.5 rounded-2xl bg-[#222631] hover:bg-[#292E3C] border border-white/[0.06] flex items-center justify-between text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-3">
                          {item.icon}
                          <div>
                            <p className="text-[14px] font-semibold text-white">{item.label}</p>
                            <p className="text-[12px] text-[#9BA3B0] font-mono-num">
                              {item.balance.toFixed(item.decimals)} {item.currency}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`w-5 h-5 rounded-full flex items-center justify-center ${
                            selected ? 'bg-white' : 'border border-white/40'
                          }`}
                        >
                          {selected && <span className="w-2 h-2 rounded-full bg-[#181B22]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {walletList.length > 0 && (
              <div>
                <p className="text-[13px] font-medium text-[#9BA3B0] mb-2.5">Wallet</p>
                <div className="space-y-2.5">
                  {walletList.map((item) => {
                    const selected = (selectorMode === 'from' ? fromId : toId) === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          if (selectorMode === 'from') setFromId(item.id);
                          else setToId(item.id);
                          setSelectorMode(null);
                        }}
                        className="w-full p-3.5 rounded-2xl bg-[#222631] hover:bg-[#292E3C] border border-white/[0.06] flex items-center justify-between text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-3">
                          {item.icon}
                          <div>
                            <p className="text-[14px] font-semibold text-white">{item.label}</p>
                            <p className="text-[12px] text-[#9BA3B0] font-mono-num">
                              {item.balance.toFixed(item.decimals)} {item.currency}
                            </p>
                          </div>
                        </div>
                        <span
                          className={`w-5 h-5 rounded-full flex items-center justify-center ${
                            selected ? 'bg-white' : 'border border-white/40'
                          }`}
                        >
                          {selected && <span className="w-2 h-2 rounded-full bg-[#181B22]" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export const AllTransactionsScreen: React.FC<{
  open: boolean;
  onClose: () => void;
  transactions: CashierTransaction[];
}> = ({ open, onClose, transactions }) => {
  if (!open) return null;

  const visibleTransactions = transactions.filter((tx) => {
    const type = String(tx.tx_type || '').toLowerCase();
    const methodLow = String(tx.method || '').toLowerCase();
    const amt = Number(tx.amount || 0);
    if (amt <= 0 && (type === 'adjustment' || methodLow.includes('admin'))) return false;
    if (type === 'adjustment' && amt <= 0) return false;
    return true;
  });

  const grouped: Record<string, CashierTransaction[]> = {};
  for (const tx of visibleTransactions) {
    const dt = new Date(tx.created_at);
    const label = Number.isNaN(dt.getTime())
      ? 'Recent'
      : dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    if (!grouped[label]) grouped[label] = [];
    grouped[label].push(tx);
  }

  return (
    <div className="fixed inset-0 z-50 bg-[#0E0F13] text-white flex flex-col">
      <div className="max-w-2xl w-full mx-auto flex-1 flex flex-col px-5 pt-4 pb-8 overflow-y-auto">
        <div className="mb-5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Back"
            className="w-9 h-9 rounded-full bg-[#242833] hover:bg-[#2F3544] flex items-center justify-center cursor-pointer"
          >
            <ArrowLeft className="w-[18px] h-[18px]" />
          </button>
        </div>

        <h1 className="font-display text-[22px] font-bold tracking-tight mb-5">All transactions</h1>

        {visibleTransactions.length === 0 ? (
          <div className="py-16 text-center text-sm text-[#9BA3B0]">No completed deposits, withdrawals, or transfers yet.</div>
        ) : (
          <div className="space-y-6">
            {Object.entries(grouped).map(([dateLabel, rows]) => (
              <section key={dateLabel}>
                <h2 className="text-[13px] font-semibold text-white mb-2">{dateLabel}</h2>
                <div className="divide-y divide-white/[0.08]">
                  {rows.map((tx) => {
                    const type = String(tx.tx_type || '').toLowerCase();
                    const fromLow = String(tx.account_from || '').toLowerCase();
                    const toLow = String(tx.account_to || '').toLowerCase();
                    const isDeposit =
                      type === 'deposit' ||
                      type === 'credit' ||
                      (type === 'adjustment' && fromLow.includes('treasury'));
                    const isWithdraw =
                      type === 'withdrawal' ||
                      type === 'withdraw' ||
                      type === 'debit' ||
                      (type === 'adjustment' && toLow.includes('treasury'));
                    const title = isDeposit ? 'Deposit' : isWithdraw ? 'Withdraw' : 'Transfer';
                    const rawMethod = String(tx.method || '');
                    const subtitle =
                      !isDeposit && !isWithdraw && !rawMethod.toLowerCase().includes('admin')
                        ? rawMethod
                        : undefined;
                    const Icon = isDeposit ? Plus : isWithdraw ? Minus : ArrowLeftRight;
                    const statusLabel =
                      tx.status === 'completed' || !tx.status
                        ? 'Completed'
                        : tx.status.charAt(0).toUpperCase() + tx.status.slice(1);
                    return (
                      <div key={tx.id} className="py-3.5 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3.5 min-w-0">
                          <Icon className="w-[17px] h-[17px] text-[#C7CDD6] shrink-0" />
                          <div className="min-w-0">
                            <p className="text-[14px] font-medium text-white">{title}</p>
                            {subtitle && <p className="text-[12px] text-[#8E95A2] truncate">{subtitle}</p>}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-[14px] font-semibold font-mono-num text-white tabular-nums">
                            {Math.abs(Number(tx.amount || 0)).toFixed(2)} {tx.currency || 'USD'}
                          </p>
                          <p className="text-[12px] text-[#17B978] font-medium flex items-center justify-end gap-1">
                            {statusLabel === 'Completed' ? null : <CheckCircle2 className="w-3 h-3" />}
                            <span>{statusLabel}</span>
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
