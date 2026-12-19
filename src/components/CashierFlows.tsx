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
  Check,
  Clock,
  Hourglass,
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
import { DerivWordmark } from './TradeDerivLogo';

interface MpesaLimitsInfo {
  reachable: boolean;
  phone?: string | null;
  kesRate: number;
  mpesaBalance: number | null;
  mpesaBalanceCapKsh: number;
  maxSingleTxKsh: number;
  dailyLimitKsh: number;
  dailyUsedKsh: number;
  remainingReceivableKsh: number | null;
  remainingDailySendKsh: number;
  minWithdrawUsd: number;
  maxWithdrawUsd: number;
  minDepositKsh: number;
}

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
  mpesaBalance?: number | null;
  projectedMpesaBalanceKsh: number | null;
  mpesaBalanceCapKsh?: number;
  maxSingleTxKsh?: number;
  dailyLimitKsh?: number;
  dailyUsedKsh?: number;
  remainingReceivableKsh?: number | null;
  remainingDailySendKsh?: number;
  minWithdrawUsd?: number;
  maxWithdrawUsd?: number;
  minDepositKsh?: number;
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

const KenyaFlagChip: React.FC = () => (
  <svg viewBox="0 0 24 16" className="w-6 h-4 rounded-[2px] border border-slate-300/60 shrink-0" aria-hidden="true">
    <rect width="24" height="16" fill="#FFFFFF" />
    <rect y="0" width="24" height="4.6" fill="#111111" />
    <rect y="5.6" width="24" height="4.8" fill="#BB162B" />
    <rect y="11.4" width="24" height="4.6" fill="#006600" />
    <ellipse cx="12" cy="8" rx="2.1" ry="4.1" fill="#BB162B" stroke="#FFFFFF" strokeWidth="0.6" />
  </svg>
);

const CashierAskAmyPill: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[linear-gradient(90deg,#E8F4FC_0%,#ECEBFF_32%,#F6EAFC_60%,#FFF4E2_100%)] dark:bg-[linear-gradient(90deg,#182730_0%,#182436_14%,#1C1A33_34%,#261B34_54%,#282223_74%,#282823_100%)] border border-[#CBD5E1]/60 dark:border-transparent hover:brightness-95 dark:hover:brightness-110 text-[13px] font-bold tracking-tight transition-all cursor-pointer whitespace-nowrap shrink-0"
  >
    <svg viewBox="0 0 24 24" className="w-[18px] h-[18px] shrink-0" aria-hidden="true">
      <defs>
        <linearGradient id="cashier-ask-amy-main-star" x1="0%" y1="50%" x2="100%" y2="50%">
          <stop offset="0%" stopColor="#A4CBF8" />
          <stop offset="55%" stopColor="#C09CF0" />
          <stop offset="100%" stopColor="#E99FF3" />
        </linearGradient>
      </defs>
      <path
        d="M9.6 3.5L11.2 9.1L16.8 11.2L11.2 13.3L9.6 18.9L8 13.3L2.4 11.2L8 9.1L9.6 3.5Z"
        fill="url(#cashier-ask-amy-main-star)"
      />
      <path
        d="M18.4 2.2L19.2 4.8L21.8 5.6L19.2 6.4L18.4 9L17.6 6.4L15 5.6L17.6 4.8L18.4 2.2Z"
        fill="#FEDE9F"
      />
      <path
        d="M18.4 14.4L19.2 16.9L21.7 17.7L19.2 18.5L18.4 21L17.6 18.5L15.1 17.7L17.6 16.9L18.4 14.4Z"
        fill="#FDDD9E"
      />
    </svg>
    <span className="bg-[linear-gradient(90deg,#2563EB_0%,#7C3AED_45%,#D97706_100%)] dark:bg-[linear-gradient(90deg,#A9DDFA_0%,#9FABFB_22%,#CB9EEC_42%,#E99DF1_60%,#FEDD9F_82%,#FCE89D_100%)] bg-clip-text text-transparent font-bold leading-none">
      Ask Amy
    </span>
  </button>
);

const CashierProviderRow: React.FC<{
  activeId?: string;
  onSelectProvider?: (provider: string) => void;
}> = ({ activeId = 'mpesa', onSelectProvider }) => {
  const items = [
    {
      id: 'mpesa',
      name: 'MPESA',
      content: (
        <span className="scale-[0.44] origin-center block">
          <MethodTileArtwork kind="mpesa" />
        </span>
      ),
    },
    {
      id: 'astropay',
      name: 'AstroPay',
      content: (
        <span className="font-display font-extrabold text-[8px] tracking-tight text-[#111319] dark:text-white">
          AstroPay
        </span>
      ),
    },
    {
      id: 'binance',
      name: 'Binance Pay',
      content: (
        <span className="flex flex-col items-center leading-[0.95] text-[6.5px] font-extrabold text-[#B45309] dark:text-[#FBBF24]">
          <span>BINANCE</span>
          <span className="text-[#111319] dark:text-white font-bold">PAY</span>
        </span>
      ),
    },
    {
      id: 'cards',
      name: 'Credit and Debit Cards',
      content: (
        <span className="relative inline-flex items-center justify-center w-6 h-4">
          <span className="w-4 h-2.5 rounded-[2px] bg-[#F59E0B] -rotate-12 -translate-x-1 shadow-2xs" />
          <span className="w-4 h-2.5 rounded-[2px] bg-[#1F2937] rotate-12 translate-x-1 -ml-2 flex items-center justify-end pr-0.5">
            <span className="w-1.5 h-1.5 rounded-full bg-[#EF4444]" />
          </span>
        </span>
      ),
    },
    {
      id: 'icash',
      name: 'icash.one',
      content: (
        <span className="font-display font-bold text-[7.5px] tracking-tight text-[#111319] dark:text-white">
          icash<span className="text-[#0EA5E9]">.one</span>
        </span>
      ),
    },
    {
      id: 'vodafone',
      name: 'Vodafone',
      content: (
        <span className="flex flex-col items-center leading-none">
          <span className="w-3 h-3 rounded-full border-[2px] border-[#E60000] flex items-center justify-center">
            <span className="w-1 h-1 rounded-full bg-[#E60000]" />
          </span>
          <span className="text-[5.5px] font-bold text-[#E60000] mt-0.5">vodafone</span>
        </span>
      ),
    },
    {
      id: 'doge',
      name: 'Dogecoin',
      content: (
        <span className="inline-flex items-center gap-0.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#C2A633] text-white text-[5.5px] font-extrabold flex items-center justify-center">
            Ð
          </span>
          <span className="text-[5.5px] font-extrabold tracking-tight text-[#111319] dark:text-white">
            DOGECOIN
          </span>
        </span>
      ),
    },
    {
      id: 'equitel',
      name: 'Equitel',
      content: (
        <span className="inline-flex items-center gap-0.5">
          <span className="text-[7px] font-bold text-[#8B4513] dark:text-[#F59E0B]">Equitel</span>
          <span className="w-2 h-2 rounded-full bg-[#EA580C] inline-block" />
        </span>
      ),
    },
  ];

  return (
    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1.5 px-0.5">
      {items.map((item) => {
        const isActive = activeId === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelectProvider?.(item.name)}
            aria-label={item.name}
            className={`w-10 h-10 rounded-full bg-white dark:bg-[#222734] border flex items-center justify-center shrink-0 shadow-[0_2px_8px_rgba(15,23,42,0.08)] cursor-pointer transition-transform active:scale-95 ${
              isActive
                ? 'border-slate-300 dark:border-white/30'
                : 'border-slate-200/80 dark:border-white/10'
            }`}
          >
            {item.content}
          </button>
        );
      })}
      <button
        type="button"
        onClick={() => onSelectProvider?.('more')}
        aria-label="More payment methods"
        className="w-7 h-7 rounded-full bg-[#F3F4F6] dark:bg-[#222734] border border-slate-200/80 dark:border-white/10 flex items-center justify-center shrink-0 text-slate-400 text-[10px] font-bold cursor-pointer"
      >
        &bull;&bull;&bull;
      </button>
    </div>
  );
};

export const DepositSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  onCompleted?: () => void;
}> = ({ open, onClose, onCompleted }) => {
  const { user, kesRate, refreshAll, setActiveTab, showToast, openAskAmy } = useApp();
  const [liveKesRate, setLiveKesRate] = useState<number>(kesRate);
  const [viewMore, setViewMore] = useState(false);
  const [step, setStep] = useState<'select' | 'usd-methods' | 'form' | 'pending'>('select');
  const [usdFilter, setUsdFilter] = useState<'All' | 'Card' | 'Crypto' | 'E-wallet' | 'Alternative'>('All');
  const [usdSearch, setUsdSearch] = useState('');
  const [selectedMethod, setSelectedMethod] = useState('MPESA');
  const [selectedCurrency, setSelectedCurrency] = useState('USD');
  const [amountUsd, setAmountUsd] = useState('');
  const [amountKesInput, setAmountKesInput] = useState('');
  const [phone, setPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [mpesaLimits, setMpesaLimits] = useState<MpesaLimitsInfo | null>(null);
  const [limitsLoading, setLimitsLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pinPrompt, setPinPrompt] = useState<MpesaDepositPreview | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [pendingTxId, setPendingTxId] = useState('');
  const [completedInfo, setCompletedInfo] = useState<{
    ref: string;
    mpesaCode: string;
    amountUsd: number;
    amountKsh: number;
    accountRef: string;
  } | null>(null);

  const effectiveRate = liveKesRate > 0 ? liveKesRate : kesRate;
  const minKsh = mpesaLimits?.minDepositKsh ?? 10;
  const maxKsh = mpesaLimits?.maxSingleTxKsh ?? 250000;
  const dailyLimitKsh = mpesaLimits?.dailyLimitKsh ?? 500000;
  const remainingDailySendKsh = mpesaLimits?.remainingDailySendKsh ?? dailyLimitKsh;

  useEffect(() => {
    setLiveKesRate(kesRate);
  }, [kesRate]);

  useEffect(() => {
    if (open) {
      setPhone(user?.phone || '');
      setAmountUsd('');
      setAmountKesInput('');
      setFormError(null);
      setPendingTxId('');
      setCompletedInfo(null);
      apiFetch<PublicSettings>('/api/settings/public', { skipAuth: true })
        .then((res) => {
          const r = Number(res?.global?.kesRate);
          if (Number.isFinite(r) && r > 0) {
            setLiveKesRate(r);
          }
        })
        .catch(() => {});
    } else {
      setPhone('');
      setAmountUsd('');
      setAmountKesInput('');
      setMpesaLimits(null);
      setLimitsLoading(false);
      setFormError(null);
      setPinPrompt(null);
      setPinInput('');
      setPinError(null);
      setLoadingPreview(false);
      setPendingTxId('');
      setCompletedInfo(null);
      setStep('select');
    }
  }, [open, user?.phone]);

  useEffect(() => {
    if (!open || step !== 'form') return;
    if (selectedCurrency !== 'USD' || selectedMethod.toLowerCase().includes('crypto')) return;
    const candidatePhone = (phone.trim() || user?.phone || '').trim();
    const digits = candidatePhone.replace(/[^\d]/g, '');
    let cancelled = false;
    const delayMs = digits.length >= 9 && candidatePhone !== (user?.phone || '').trim() ? 360 : 0;

    const timer = setTimeout(() => {
      if (cancelled) return;
      setLimitsLoading(true);
      const qs = digits.length >= 9 ? `?phone=${encodeURIComponent(candidatePhone)}` : '';
      apiFetch<MpesaLimitsInfo>(`/api/cashier/mpesa/limits${qs}`)
        .then((res) => {
          if (cancelled) return;
          setMpesaLimits(res);
          if (Number.isFinite(Number(res.kesRate)) && Number(res.kesRate) > 0) {
            setLiveKesRate(Number(res.kesRate));
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLimitsLoading(false);
        });
    }, delayMs);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, step, selectedCurrency, selectedMethod, phone, user?.phone]);

  if (!open) return null;

  const openForm = (methodName: string, curr = 'USD') => {
    setSelectedMethod(methodName);
    setSelectedCurrency(curr);
    setPhone(user?.phone || '');
    setAmountUsd('');
    setAmountKesInput('');
    setFormError(null);
    setPinPrompt(null);
    setPinInput('');
    setPinError(null);
    setPendingTxId('');
    setCompletedInfo(null);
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
    if (formError) setFormError(null);
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed > 0) {
      setAmountKesInput((parsed * effectiveRate).toFixed(2).replace(/\.00$/, ''));
    } else {
      setAmountKesInput('');
    }
  };

  const handleKesChange = (val: string) => {
    setAmountKesInput(val);
    if (formError) setFormError(null);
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
    setFormError(null);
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
          phone: !isCryptoDeposit ? phone.trim() : undefined,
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
          variant: 'truecaller',
          persistent: true,
          appLabel: 'truecaller',
          senderName: 'MPESA',
          merchantName: 'NIZOR LIMITED',
          title: 'Deposit Confirmed',
          message: `Deposited ${num.toFixed(2)} ${selectedCurrency} via ${selectedMethod}`,
          amountText: `- KSH ${Math.round(kshEstimate).toLocaleString('en-US')}`,
          openMpesaChat: true,
          actionTab: 'portfolio',
          delayMs: 20000,
          durationMs: 0,
        });
      }
      setPinPrompt(null);
      setPinInput('');
      const resolvedId = res?.mpesaCode || res?.transaction?.reference_id || pendingTxId || '89463844';
      setPendingTxId(resolvedId);
      setCompletedInfo({
        ref: resolvedId,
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
      } else {
        setFormError(msg);
      }
      showToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const num = Number(amountUsd);
    if (!Number.isFinite(num) || num <= 0) {
      const msg = 'Enter a valid deposit amount';
      setFormError(msg);
      showToast(msg, 'error');
      return;
    }
    if (isCryptoDeposit) {
      await executeDeposit();
      return;
    }

    const activePhone = phone.trim();
    if (!activePhone) {
      const msg = 'Enter your registered M-Pesa phone number to continue.';
      setFormError(msg);
      showToast(msg, 'error');
      return;
    }

    const kshEntered = Number(amountKesInput);
    const kshToCheck = Number.isFinite(kshEntered) && kshEntered > 0 ? kshEntered : kshEstimate;
    const feeToCheck = estimateMpesaFeeKsh(kshToCheck);
    const totalDebitToCheck = Number((kshToCheck + feeToCheck).toFixed(2));

    if (kshToCheck + 1e-6 < minKsh) {
      const msg = `Minimum M-PESA deposit is KSH ${minKsh.toLocaleString('en-US')}.`;
      setFormError(msg);
      showToast(msg, 'error');
      return;
    }
    if (kshToCheck > maxKsh + 1e-6) {
      const msg = `Single M-PESA deposit cannot exceed KSH ${maxKsh.toLocaleString('en-US')}.`;
      setFormError(msg);
      showToast(msg, 'error');
      return;
    }
    if (mpesaLimits && totalDebitToCheck > mpesaLimits.remainingDailySendKsh + 1e-6) {
      const msg = `Deposit plus M-PESA fee (KSH ${totalDebitToCheck.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}) exceeds your remaining daily send limit of KSH ${mpesaLimits.remainingDailySendKsh.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}.`;
      setFormError(msg);
      showToast(msg, 'error');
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
          intent: 'deposit',
        }),
      });
      if (preview.kesRate > 0) {
        setLiveKesRate(preview.kesRate);
      }
      setMpesaLimits((prev) => ({
        reachable: true,
        phone: preview.userPhone,
        kesRate: preview.kesRate,
        mpesaBalance: preview.mpesaBalance ?? preview.currentMpesaBalanceKsh,
        mpesaBalanceCapKsh: preview.mpesaBalanceCapKsh ?? prev?.mpesaBalanceCapKsh ?? 500000,
        maxSingleTxKsh: preview.maxSingleTxKsh ?? prev?.maxSingleTxKsh ?? 250000,
        dailyLimitKsh: preview.dailyLimitKsh ?? prev?.dailyLimitKsh ?? 500000,
        dailyUsedKsh: preview.dailyUsedKsh ?? prev?.dailyUsedKsh ?? 0,
        remainingReceivableKsh: preview.remainingReceivableKsh ?? prev?.remainingReceivableKsh ?? null,
        remainingDailySendKsh: preview.remainingDailySendKsh ?? prev?.remainingDailySendKsh ?? 500000,
        minWithdrawUsd: preview.minWithdrawUsd ?? prev?.minWithdrawUsd ?? 5,
        maxWithdrawUsd: preview.maxWithdrawUsd ?? prev?.maxWithdrawUsd ?? 1000,
        minDepositKsh: preview.minDepositKsh ?? prev?.minDepositKsh ?? 10,
      }));
      const generatedId = String(Math.floor(10000000 + Math.random() * 89999999));
      setPendingTxId(generatedId);
      setPinInput('');
      setPinPrompt(preview);
      setStep('pending');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to prepare M-Pesa payment prompt';
      setFormError(msg);
      showToast(msg, 'error');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleConfirmPin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPin = pinInput.trim();
    if (!/^\d{4}$/.test(cleanPin)) {
      setPinError('Enter your 4-digit M-PESA PIN');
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
      meta: 'Deposit: Instant | Withdrawal: $5–$1,000 USD | Deposit limit: KSh 10–250,000',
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

  // Full-screen style Deriv deposit screens matching Screenshots 234851, 234911, 234916
  if (step !== 'select') {
    const displayTxId = completedInfo?.mpesaCode || completedInfo?.ref || pendingTxId || '89463844';
    const inverseRateLabel = inverseKesRate.toFixed(6).replace(/^0/, '');

    return (
      <div
        className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
        onClick={onClose}
      >
        <div
          className="w-full sm:max-w-md h-[96vh] sm:h-auto sm:max-h-[92vh] bg-white dark:bg-[#14171F] text-[#111319] dark:text-white rounded-t-[26px] sm:rounded-[26px] flex flex-col overflow-hidden border-t sm:border border-slate-200 dark:border-white/[0.08] relative"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Top Chrome: Centered Ask Amy pill + Close X + Deposit USD title + Back arrow */}
          <div className="px-5 pt-4 pb-2 shrink-0">
            <div className="relative flex items-center justify-center min-h-[36px]">
              <CashierAskAmyPill onClick={openAskAmy} />
              <button
                type="button"
                onClick={onClose}
                aria-label="Close deposit"
                className="absolute right-0 w-9 h-9 rounded-full bg-[#F3F4F6] dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <h2 className="mt-2 font-display text-[22px] font-bold tracking-tight text-[#111319] dark:text-white">
              {isCryptoDeposit ? 'Deposit Crypto' : 'Deposit USD'}
            </h2>

            <div className="mt-2.5">
              <button
                type="button"
                aria-label="Back"
                onClick={() => {
                  if (step === 'pending') {
                    setPinPrompt(null);
                    setStep(completedInfo ? 'select' : 'form');
                  } else if (step === 'form' && selectedMethod === 'Bank, Card & E-Wallet') {
                    setStep('usd-methods');
                  } else {
                    setStep('select');
                  }
                }}
                className="p-1 -ml-1 rounded-full hover:bg-slate-100 dark:hover:bg-white/10 text-[#111319] dark:text-white inline-flex items-center justify-center cursor-pointer"
              >
                <ArrowLeft className="w-6 h-6 stroke-[2.2]" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-5 pb-6">
            {step === 'usd-methods' && (
              <div className="space-y-4 pt-2">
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
                      onClick={() => openForm(m.name === 'MPESA' ? 'MPESA' : m.name, 'USD')}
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
                    {/* Horizontal Provider Row matching Screenshot_20261130-234851 */}
                    <CashierProviderRow
                      activeId="mpesa"
                      onSelectProvider={(prov) => {
                        if (prov === 'more') setStep('usd-methods');
                        else if (prov !== 'MPESA') setSelectedMethod(prov);
                        else setSelectedMethod('MPESA');
                      }}
                    />

                    {/* Amber Security Notice Card matching Screenshot_20261130-234851 */}
                    <div className="rounded-xl bg-[#FDF5E7] dark:bg-amber-950/30 border border-amber-200/60 dark:border-amber-700/40 px-4 py-3.5 flex items-start gap-3">
                      <span className="w-4 h-4 rounded-full bg-[#E68A00] text-white flex items-center justify-center shrink-0 mt-0.5">
                        <AlertCircle className="w-3 h-3" />
                      </span>
                      <div className="text-[12px] leading-[1.45] text-[#3F3A34] dark:text-amber-100">
                        <p className="font-bold">To Protect Your Account</p>
                        <p className="mt-1">Please use a payment method registered in your own name.</p>
                        <p className="mt-1">This simple step ensures your funds are always secure.</p>
                      </div>
                    </div>

                    {/* Centered M-PESA Logo */}
                    <div className="flex justify-center pt-1">
                      <div className="scale-125 py-1">
                        <MethodTileArtwork kind="mpesa" />
                      </div>
                    </div>

                    {/* Mobile Phone Input matching Screenshot_20261130-234851 */}
                    <div className="max-w-[270px] mx-auto space-y-1">
                      <label className="block text-[10.5px] text-slate-400 dark:text-slate-400">
                        Mobile Phone:
                      </label>
                      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-300 dark:border-white/25">
                        <input
                          type="tel"
                          required
                          placeholder="+254 7XXXXXXXX"
                          value={phone}
                          onChange={(e) => {
                            setPhone(e.target.value);
                            if (formError) setFormError(null);
                          }}
                          className="w-full bg-transparent text-[14.5px] font-medium tracking-wide text-[#111319] dark:text-white placeholder:text-slate-400 focus:outline-none"
                        />
                        <div className="flex items-center gap-1.5 shrink-0">
                          <KenyaFlagChip />
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                        </div>
                      </div>
                    </div>

                    {/* KES + USD Dual Sync Inputs matching Screenshot_20261130-234851 */}
                    <div className="max-w-[270px] mx-auto space-y-5 pt-1">
                      <div className="flex items-center gap-2.5">
                        <div className="flex-1 flex items-center border-b border-slate-300 dark:border-white/25 overflow-hidden">
                          <span className="px-3.5 py-2 bg-[#ECEEF2] dark:bg-[#222734] text-[12.5px] font-medium text-slate-700 dark:text-slate-200">
                            KES
                          </span>
                          <input
                            type="number"
                            min={minKsh}
                            max={maxKsh}
                            step="any"
                            placeholder="Amount"
                            value={amountKesInput}
                            onChange={(e) => handleKesChange(e.target.value)}
                            className="w-full px-3 py-1.5 bg-transparent text-[14px] text-[#111319] dark:text-white placeholder:text-slate-400 focus:outline-none tabular-nums"
                          />
                        </div>
                        <div className="text-[10px] text-slate-400 dark:text-slate-400 leading-tight shrink-0 tabular-nums">
                          <div>
                            Min &nbsp;KSh {minKsh.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </div>
                          <div className="mt-0.5">
                            Max KSh {maxKsh.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-center gap-3 pt-1">
                        <span className="text-[10.5px] text-slate-400 dark:text-slate-400">Amount</span>
                        <span className="text-[12.5px] font-medium text-slate-600 dark:text-slate-300">USD</span>
                        <input
                          type="number"
                          min="0.01"
                          step="any"
                          required
                          placeholder="0"
                          value={amountUsd}
                          onChange={(e) => handleUsdChange(e.target.value)}
                          className="w-20 text-center bg-transparent text-[14.5px] font-semibold text-slate-700 dark:text-white placeholder:text-slate-400 focus:outline-none tabular-nums"
                        />
                      </div>

                      <div className="text-center">
                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                          1KES &asymp; {inverseRateLabel} USD
                        </p>
                      </div>
                    </div>

                    {/* Live Safaricom M-PESA / ZuriApp Limits Preview */}
                    <div className="max-w-[290px] mx-auto rounded-xl bg-slate-50 dark:bg-[#1B1F2A] border border-slate-200/80 dark:border-white/[0.08] px-3.5 py-2.5 text-[11px] space-y-1 tabular-nums">
                      <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                        <span>M-PESA Bal</span>
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          {limitsLoading
                            ? 'Checking...'
                            : mpesaLimits?.mpesaBalance !== null && mpesaLimits?.mpesaBalance !== undefined
                              ? `KSh ${mpesaLimits.mpesaBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / ${(mpesaLimits.mpesaBalanceCapKsh ?? 500000).toLocaleString('en-US')}`
                              : `Cap KSh ${(mpesaLimits?.mpesaBalanceCapKsh ?? 500000).toLocaleString('en-US')}`}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                        <span>Daily Send Left</span>
                        <span
                          className={`font-semibold ${
                            kshEstimate > 0 && estTotalKsh > remainingDailySendKsh
                              ? 'text-[#FF444F]'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          KSh {remainingDailySendKsh.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / {dailyLimitKsh.toLocaleString('en-US')}
                        </span>
                      </div>
                      {kshEstimate > 0 && (
                        <div className="flex items-center justify-between pt-1 border-t border-slate-200/70 dark:border-white/[0.06] text-slate-500 dark:text-slate-400">
                          <span>Est. Fee: KSh {estFeeKsh}</span>
                          <span
                            className={`font-semibold ${
                              kshEstimate < minKsh || kshEstimate > maxKsh || estTotalKsh > remainingDailySendKsh
                                ? 'text-[#FF444F]'
                                : 'text-slate-800 dark:text-white'
                            }`}
                          >
                            Debit: KSh {estTotalKsh.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </span>
                        </div>
                      )}
                    </div>

                    {formError && (
                      <div className="max-w-[290px] mx-auto rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-700/40 px-3 py-2 text-[11.5px] font-medium text-rose-700 dark:text-rose-200">
                        {formError}
                      </div>
                    )}

                    <div className="pt-2 flex justify-center">
                      <button
                        type="submit"
                        disabled={submitting || loadingPreview}
                        className="w-[220px] min-h-[44px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-[14px] shadow-sm cursor-pointer disabled:opacity-60"
                      >
                        {loadingPreview ? 'Preparing prompt...' : submitting ? 'Processing...' : 'Next'}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="grid grid-cols-3 gap-2.5 pt-2">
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

            {step === 'pending' && (
              <div className="space-y-6 pt-2">
                {!isCryptoDeposit && <CashierProviderRow activeId="mpesa" />}

                <div className="space-y-3.5 text-left text-[13px] leading-[1.48] text-[#2B303A] dark:text-slate-200 px-1 pt-2">
                  <p>
                    Thank you. Your transaction is currently <strong className="font-bold">pending</strong> and awaiting confirmation status.
                  </p>
                  <p className="font-bold text-[#111319] dark:text-white">
                    Your account will be immediately updated once confirmation is received.
                  </p>
                  <p>
                    For further information, please contact Customer Services and provide the following transaction identifier:{' '}
                    <strong className="font-bold text-[#111319] dark:text-white">{displayTxId}</strong>
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 pt-0.5 tabular-nums">
                    {displayTxId}
                  </p>
                </div>

                <div className="pt-4 flex justify-center">
                  <button
                    type="button"
                    onClick={() => {
                      setStep('select');
                      onClose();
                    }}
                    className="w-[220px] min-h-[44px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-[14px] cursor-pointer shadow-xs"
                  >
                    Return to Deriv
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Exact Android SIM Toolkit M-PESA PIN Dialog matching Screenshot_20261130-234916 */}
        {pinPrompt && (
          <div
            className="fixed inset-0 z-[70] bg-black/55 flex items-center justify-center p-5"
            onClick={(e) => {
              e.stopPropagation();
              if (!submitting) {
                setPinPrompt(null);
                if (!completedInfo) setStep('form');
              }
            }}
          >
            <form
              onSubmit={handleConfirmPin}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[332px] rounded-[24px] bg-[#212329] text-[#F1F5F9] shadow-[0_24px_60px_-8px_rgba(0,0,0,0.85)] border border-white/[0.06] px-6 pt-5 pb-4 space-y-3.5"
            >
              <p className="text-[14.5px] font-normal leading-[1.4] text-[#ECEFF4]">
                Do you want to pay Kshs. {Math.round(pinPrompt.totalDebitKsh).toLocaleString('en-US')} to{' '}
                {pinPrompt.merchantName} Account no. {pinPrompt.accountRef}?
              </p>

              <div className="space-y-1.5 pt-0.5">
                <label className="block text-[14px] text-[#E2E8F0]">
                  Enter 4-digit M-PESA PIN:
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={4}
                  autoFocus
                  required
                  value={pinInput}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 4);
                    setPinInput(digits);
                    if (pinError) setPinError(null);
                  }}
                  className="w-full min-h-[40px] px-0.5 py-1 bg-transparent border-b-2 border-[#67B7DC] focus:border-[#7DD3FC] focus:outline-none font-mono-num text-xl tracking-[0.4em] text-white caret-[#67B7DC]"
                />
                {pinError && (
                  <p className="pt-1 text-[11.5px] font-semibold text-[#FCA5A5]">
                    {pinError}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-5 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setPinPrompt(null);
                    if (!completedInfo) setStep('form');
                  }}
                  className="min-h-[38px] px-2 text-[13.5px] font-medium text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || pinInput.length < 4}
                  className="min-h-[38px] px-2 text-[13.5px] font-medium text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer disabled:opacity-45"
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
              <DerivWordmark className="h-[13px] w-auto text-[#FF444F] mr-1" />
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

interface PendingWithdrawalItem {
  id: number;
  traceId: string;
  referenceId: string;
  accountId: string;
  status: string;
  statusLabel: string;
  amount: number;
  currency: string;
  method: string;
  isMpesa: boolean;
  account: string;
  requestedAt: string;
  executeAt: string;
  updatedAt: string;
}

interface WithdrawConfirmationDetails {
  txId: number | null;
  accountId: string;
  payoutMethod: string;
  isMpesa: boolean;
  amount: number;
  currency: string;
  requestedAt: string;
  executeAt: string;
  traceId: string;
}

function formatRequestedDateDisplay(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '12/07/2026';
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  const yyyy = String(dt.getFullYear());
  return `${mm}/${dd}/${yyyy}`;
}

function formatLastUpdateParts(iso: string): { datePart: string; timePart: string } {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return { datePart: '', timePart: '' };
  return {
    datePart: dt.toLocaleDateString('en-US'),
    timePart: dt.toLocaleTimeString('en-US'),
  };
}

export const WithdrawSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  onCompleted?: () => void;
  initialStep?: 'select' | 'review-pending';
  onOpenDeposit?: () => void;
}> = ({ open, onClose, onCompleted, initialStep = 'select', onOpenDeposit }) => {
  const { user, accounts, kesRate, refreshAll, setActiveTab, showToast, openAskAmy } = useApp();
  const [liveKesRate, setLiveKesRate] = useState<number>(kesRate);
  const [viewMore, setViewMore] = useState(false);
  const [step, setStep] = useState<'select' | 'verify' | 'form' | 'pending' | 'confirmation' | 'review-pending'>('select');
  const [selectedMethod, setSelectedMethod] = useState('MPESA');
  const [amount, setAmount] = useState('');
  const [amountKesInput, setAmountKesInput] = useState('');
  const [phone, setPhone] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [resendSec, setResendSec] = useState(60);
  const [hintCode, setHintCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [checkingLimits, setCheckingLimits] = useState(false);
  const [mpesaLimits, setMpesaLimits] = useState<MpesaLimitsInfo | null>(null);
  const [limitsLoading, setLimitsLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [withdrawPromptOpen, setWithdrawPromptOpen] = useState(false);
  const [withdrawPinInput, setWithdrawPinInput] = useState('');
  const [withdrawPinError, setWithdrawPinError] = useState<string | null>(null);
  const [pendingTxId, setPendingTxId] = useState('');
  const [completedTxId, setCompletedTxId] = useState('');
  const [confirmationInfo, setConfirmationInfo] = useState<WithdrawConfirmationDetails | null>(null);
  const [pendingRequests, setPendingRequests] = useState<PendingWithdrawalItem[]>([]);
  const [pendingRequestsTotal, setPendingRequestsTotal] = useState(0);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [selectedCancelIds, setSelectedCancelIds] = useState<number[]>([]);
  const [cancellingPending, setCancellingPending] = useState(false);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([]);

  const effectiveRate = liveKesRate > 0 ? liveKesRate : kesRate;
  const realBalances = getCanonicalBalances(user, accounts, 'real', null, 'options', 'mt5_standard', []);
  const realMainUsd = realBalances.mainUsdBal;
  const minUsd = mpesaLimits?.minWithdrawUsd ?? 5;
  const maxUsd = mpesaLimits?.maxWithdrawUsd ?? 1000;
  const maxSingleTxKsh = mpesaLimits?.maxSingleTxKsh ?? 250000;
  const mpesaBalanceCapKsh = mpesaLimits?.mpesaBalanceCapKsh ?? 500000;
  const minKsh = minUsd * effectiveRate;
  const maxKsh = Math.max(minKsh, Math.min(maxSingleTxKsh, maxUsd * effectiveRate));

  useEffect(() => {
    setLiveKesRate(kesRate);
  }, [kesRate]);

  const loadPendingWithdrawals = async () => {
    setPendingLoading(true);
    try {
      const res = await apiFetch<{ requests: PendingWithdrawalItem[]; totalAmount: number }>('/api/cashier/withdraw/pending');
      const list = Array.isArray(res.requests) ? res.requests : [];
      setPendingRequests(list);
      setPendingRequestsTotal(Number(res.totalAmount || 0));
      setSelectedCancelIds((prev) => prev.filter((id) => list.some((r) => r.id === id)));
    } catch {
      // ignore transient error
    } finally {
      setPendingLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setPhone(user?.phone || '');
      setAmount('');
      setAmountKesInput('');
      setFormError(null);
      setWithdrawPromptOpen(false);
      setWithdrawPinInput('');
      setWithdrawPinError(null);
      setPendingTxId('');
      setCompletedTxId('');
      setConfirmationInfo(null);
      setSelectedCancelIds([]);
      setStep(initialStep === 'review-pending' ? 'review-pending' : 'select');
      if (initialStep === 'review-pending') {
        void loadPendingWithdrawals();
      }
      apiFetch<PublicSettings>('/api/settings/public', { skipAuth: true })
        .then((res) => {
          const r = Number(res?.global?.kesRate);
          if (Number.isFinite(r) && r > 0) setLiveKesRate(r);
        })
        .catch(() => {});
    } else {
      setPhone('');
      setStep('select');
      setOtpDigits(['', '', '', '', '', '']);
      setHintCode('');
      setVerifyingOtp(false);
      setAmount('');
      setAmountKesInput('');
      setMpesaLimits(null);
      setLimitsLoading(false);
      setCheckingLimits(false);
      setFormError(null);
      setWithdrawPromptOpen(false);
      setWithdrawPinInput('');
      setWithdrawPinError(null);
      setPendingTxId('');
      setCompletedTxId('');
      setConfirmationInfo(null);
      setPendingRequests([]);
      setPendingRequestsTotal(0);
      setSelectedCancelIds([]);
    }
  }, [open, initialStep, user?.phone]);

  useEffect(() => {
    if (!open || step !== 'review-pending') return;
    void loadPendingWithdrawals();
    const poll = setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        void loadPendingWithdrawals();
      }
    }, 10000);
    const tick = setInterval(() => setNowTs(Date.now()), 1000);
    const onUpdated = () => {
      void loadPendingWithdrawals();
    };
    window.addEventListener('td:pending_withdrawals_updated', onUpdated);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
      window.removeEventListener('td:pending_withdrawals_updated', onUpdated);
    };
  }, [open, step]);

  useEffect(() => {
    if (!open || step !== 'form') return;
    if (selectedMethod.toLowerCase().includes('crypto')) return;
    const candidatePhone = (phone.trim() || user?.phone || '').trim();
    const digits = candidatePhone.replace(/[^\d]/g, '');
    let cancelled = false;
    const delayMs = digits.length >= 9 && candidatePhone !== (user?.phone || '').trim() ? 360 : 0;

    const timer = setTimeout(() => {
      if (cancelled) return;
      setLimitsLoading(true);
      const qs = digits.length >= 9 ? `?phone=${encodeURIComponent(candidatePhone)}` : '';
      apiFetch<MpesaLimitsInfo>(`/api/cashier/mpesa/limits${qs}`)
        .then((res) => {
          if (cancelled) return;
          setMpesaLimits(res);
          if (Number.isFinite(Number(res.kesRate)) && Number(res.kesRate) > 0) {
            setLiveKesRate(Number(res.kesRate));
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLimitsLoading(false);
        });
    }, delayMs);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, step, selectedMethod, phone, user?.phone]);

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
  const numUsd = Number(amount || 0);
  const kshPayoutEstimate = Number.isFinite(numUsd) && numUsd > 0 ? Number((numUsd * effectiveRate).toFixed(2)) : 0;
  const inverseKesRate = effectiveRate > 0 ? 1 / effectiveRate : 0;
  const inverseRateLabel = inverseKesRate.toFixed(6).replace(/^0/, '');

  const handleUsdChange = (val: string) => {
    setAmount(val);
    if (formError) setFormError(null);
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed > 0) {
      setAmountKesInput((parsed * effectiveRate).toFixed(2).replace(/\.00$/, ''));
    } else {
      setAmountKesInput('');
    }
  };

  const handleKesChange = (val: string) => {
    setAmountKesInput(val);
    if (formError) setFormError(null);
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed > 0 && effectiveRate > 0) {
      setAmount((parsed / effectiveRate).toFixed(2));
    } else {
      setAmount('');
    }
  };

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
    setAmount('');
    setAmountKesInput('');
    setPhone(user?.phone || '');
    setFormError(null);
    setWithdrawPromptOpen(false);
    setWithdrawPinInput('');
    setWithdrawPinError(null);
    setPendingTxId('');
    setCompletedTxId('');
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

  const handleOpenWithdrawPrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
      const msg = 'Enter a valid withdrawal amount first';
      setFormError(msg);
      showToast(msg, 'error');
      return;
    }
    if (!isCryptoWithdraw) {
      if (num < minUsd || num > maxUsd) {
        const msg = `M-PESA withdrawals must be between $${minUsd.toFixed(2)} USD and $${maxUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD per transaction.`;
        setFormError(msg);
        showToast(msg, 'error');
        return;
      }
    }
    if (num > realMainUsd + 1e-9) {
      const msg = `Insufficient Real Main USD balance ($${realMainUsd.toFixed(2)} available)`;
      setFormError(msg);
      showToast(msg, 'error');
      return;
    }
    const activePhone = phone.trim();
    if (!isCryptoWithdraw && !activePhone) {
      const msg = 'Enter your registered M-Pesa phone number to withdraw.';
      setFormError(msg);
      showToast(msg, 'error');
      return;
    }

    if (!isCryptoWithdraw) {
      if (kshPayoutEstimate > maxSingleTxKsh + 1e-6) {
        const msg = `Single M-PESA withdrawal cannot exceed KSH ${maxSingleTxKsh.toLocaleString('en-US')}.`;
        setFormError(msg);
        showToast(msg, 'error');
        return;
      }
      if (
        mpesaLimits?.remainingReceivableKsh !== null &&
        mpesaLimits?.remainingReceivableKsh !== undefined &&
        kshPayoutEstimate > mpesaLimits.remainingReceivableKsh + 1e-6
      ) {
        const msg = `Withdrawal of KSH ${kshPayoutEstimate.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} exceeds your remaining M-PESA receivable room of KSH ${mpesaLimits.remainingReceivableKsh.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${mpesaBalanceCapKsh.toLocaleString('en-US')} KSH wallet cap).`;
        setFormError(msg);
        showToast(msg, 'error');
        return;
      }

      setCheckingLimits(true);
      try {
        const preview = await apiFetch<MpesaDepositPreview>('/api/cashier/mpesa/preview', {
          method: 'POST',
          body: JSON.stringify({
            amount: num,
            currency: 'USD',
            phone: activePhone,
            accountMode: 'real',
            intent: 'withdraw',
          }),
        });
        if (preview.kesRate > 0) {
          setLiveKesRate(preview.kesRate);
        }
        setMpesaLimits((prev) => ({
          reachable: true,
          phone: preview.userPhone,
          kesRate: preview.kesRate,
          mpesaBalance: preview.mpesaBalance ?? preview.currentMpesaBalanceKsh,
          mpesaBalanceCapKsh: preview.mpesaBalanceCapKsh ?? prev?.mpesaBalanceCapKsh ?? 500000,
          maxSingleTxKsh: preview.maxSingleTxKsh ?? prev?.maxSingleTxKsh ?? 250000,
          dailyLimitKsh: preview.dailyLimitKsh ?? prev?.dailyLimitKsh ?? 500000,
          dailyUsedKsh: preview.dailyUsedKsh ?? prev?.dailyUsedKsh ?? 0,
          remainingReceivableKsh: preview.remainingReceivableKsh ?? prev?.remainingReceivableKsh ?? null,
          remainingDailySendKsh: preview.remainingDailySendKsh ?? prev?.remainingDailySendKsh ?? 500000,
          minWithdrawUsd: preview.minWithdrawUsd ?? prev?.minWithdrawUsd ?? 5,
          maxWithdrawUsd: preview.maxWithdrawUsd ?? prev?.maxWithdrawUsd ?? 1000,
          minDepositKsh: preview.minDepositKsh ?? prev?.minDepositKsh ?? 10,
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to validate M-Pesa withdrawal limits';
        setFormError(msg);
        showToast(msg, 'error');
        return;
      } finally {
        setCheckingLimits(false);
      }
    }

    const generatedId = String(Math.floor(10000000 + Math.random() * 89999999));
    setPendingTxId(generatedId);
    setCompletedTxId('');
    setWithdrawPinInput('');
    setWithdrawPinError(null);
    setStep('pending');
    setWithdrawPromptOpen(true);
  };

  const handleConfirmWithdraw = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isCryptoWithdraw && !/^\d{4}$/.test(withdrawPinInput.trim())) {
      setWithdrawPinError('Enter your 4-digit M-PESA PIN');
      return;
    }
    const num = Number(amount);
    const activePhone = phone.trim();
    setSubmitting(true);
    setWithdrawPinError(null);
    setFormError(null);
    try {
      const res = await apiFetch<{
        transaction?: { id?: number; reference_id?: string };
        pending?: boolean;
        traceId?: string;
        accountId?: string;
        payoutMethod?: string;
        requestedAt?: string;
        executeAt?: string;
      }>('/api/cashier/withdraw', {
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
      window.dispatchEvent(new CustomEvent('td:pending_withdrawals_updated'));
      const traceId = res?.traceId || pendingTxId || String(Math.floor(10000000 + Math.random() * 89999999));
      const fallbackAccId =
        String(user?.deriv_client_id || '').trim() || `CR${String(user?.id || 1).padStart(7, '0')}`;
      const nowIso = new Date().toISOString();
      setConfirmationInfo({
        txId: res?.transaction?.id ?? null,
        accountId: res?.accountId || fallbackAccId,
        payoutMethod: res?.payoutMethod || (isCryptoWithdraw ? selectedMethod : 'M-PESA'),
        isMpesa: !isCryptoWithdraw,
        amount: num,
        currency: 'USD',
        requestedAt: res?.requestedAt || nowIso,
        executeAt: res?.executeAt || new Date(Date.now() + 180_000).toISOString(),
        traceId,
      });
      setPendingTxId(traceId);
      setCompletedTxId(traceId);
      setWithdrawPromptOpen(false);
      setWithdrawPinInput('');
      setOtpDigits(['', '', '', '', '', '']);
      setHintCode('');
      setStep('confirmation');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Withdrawal failed';
      setWithdrawPinError(msg);
      setFormError(msg);
      showToast(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelSelectedRequests = async () => {
    if (selectedCancelIds.length === 0 || cancellingPending) return;
    setCancellingPending(true);
    try {
      const res = await apiFetch<{ refundedUsd?: number }>('/api/cashier/withdraw/cancel', {
        method: 'POST',
        body: JSON.stringify({ ids: selectedCancelIds }),
      });
      setSelectedCancelIds([]);
      await Promise.all([loadPendingWithdrawals(), refreshAll()]);
      onCompleted?.();
      window.dispatchEvent(new CustomEvent('td:pending_withdrawals_updated'));
      showToast(
        `Cancelled selected request(s) · $${Number(res?.refundedUsd || 0).toFixed(2)} USD returned to USD Wallet`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to cancel payout requests', 'error');
    } finally {
      setCancellingPending(false);
    }
  };

  // Email verification, Withdraw USD form, Pending, Confirmation, and Review Pending screens
  if (
    step === 'verify' ||
    step === 'form' ||
    step === 'pending' ||
    step === 'confirmation' ||
    step === 'review-pending'
  ) {
    const displayTxId = completedTxId || pendingTxId || '89463844';

    return (
      <div
        className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
        onClick={onClose}
      >
        <div
          className="w-full sm:max-w-md h-[96vh] sm:h-auto sm:max-h-[92vh] bg-white dark:bg-[#14171F] text-[#111319] dark:text-white rounded-t-[26px] sm:rounded-[26px] flex flex-col overflow-hidden border-t sm:border border-slate-200 dark:border-white/[0.08] relative"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Top Chrome matching Deposit USD */}
          <div className="px-5 pt-4 pb-2 shrink-0">
            <div className="relative flex items-center justify-center min-h-[36px]">
              <CashierAskAmyPill onClick={openAskAmy} />
              <button
                type="button"
                onClick={onClose}
                aria-label="Close withdraw"
                className="absolute right-0 w-9 h-9 rounded-full bg-[#F3F4F6] dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <h2 className="mt-2 font-display text-[22px] font-bold tracking-tight text-[#111319] dark:text-white">
              {step === 'verify' ? 'Verify your email' : isCryptoWithdraw && step !== 'confirmation' && step !== 'review-pending' ? 'Withdraw Crypto' : 'Withdraw USD'}
            </h2>

            {step !== 'confirmation' && (
              <div className="mt-2.5">
                <button
                  type="button"
                  aria-label="Back"
                  onClick={() => {
                    if (step === 'review-pending') {
                      if (confirmationInfo) {
                        setStep('confirmation');
                      } else {
                        onClose();
                      }
                    } else if (step === 'pending') {
                      setWithdrawPromptOpen(false);
                      setStep(completedTxId ? 'select' : 'form');
                    } else if (step === 'form') {
                      setStep('verify');
                    } else {
                      setStep('select');
                    }
                  }}
                  className="p-1 -ml-1 rounded-full hover:bg-slate-100 dark:hover:bg-white/10 text-[#111319] dark:text-white inline-flex items-center justify-center cursor-pointer"
                >
                  <ArrowLeft className="w-6 h-6 stroke-[2.2]" />
                </button>
              </div>
            )}
          </div>

          <div className="flex-1 overflow-y-auto px-5 pb-6">
            {step === 'verify' && (
              <div className="space-y-6 pt-2 relative">
                <p className="text-[14px] text-slate-600 dark:text-slate-300 leading-snug">
                  Enter the 6-digit code sent to{' '}
                  <strong className="font-semibold text-slate-900 dark:text-white">{user?.email}</strong>.
                </p>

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
            )}

            {step === 'form' && (
              <form onSubmit={handleOpenWithdrawPrompt} className="space-y-5">
                {!isCryptoWithdraw && (
                  <CashierProviderRow
                    activeId="mpesa"
                    onSelectProvider={(prov) => {
                      if (prov !== 'more') setSelectedMethod(prov);
                    }}
                  />
                )}

                {/* Amber Notice matching Deposit view */}
                <div className="rounded-xl bg-[#FDF5E7] dark:bg-amber-950/30 border border-amber-200/60 dark:border-amber-700/40 px-4 py-3.5 flex items-start gap-3">
                  <span className="w-4 h-4 rounded-full bg-[#E68A00] text-white flex items-center justify-center shrink-0 mt-0.5">
                    <AlertCircle className="w-3 h-3" />
                  </span>
                  <div className="text-[12px] leading-[1.45] text-[#3F3A34] dark:text-amber-100">
                    <p className="font-bold">To Protect Your Account</p>
                    <p className="mt-1">Please withdraw to a payment method registered in your own name.</p>
                    <p className="mt-1">
                      Available USD balance:{' '}
                      <strong className="font-mono-num">${realMainUsd.toFixed(2)} USD</strong>
                    </p>
                  </div>
                </div>

                {/* Centered Provider Artwork */}
                <div className="flex justify-center pt-1">
                  {isCryptoWithdraw ? (
                    <CryptoCircleBadge code="USDT" />
                  ) : (
                    <div className="scale-125 py-1">
                      <MethodTileArtwork kind="mpesa" />
                    </div>
                  )}
                </div>

                {!isCryptoWithdraw && (
                  <div className="max-w-[270px] mx-auto space-y-1">
                    <label className="block text-[10.5px] text-slate-400 dark:text-slate-400">
                      Mobile Phone:
                    </label>
                    <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-300 dark:border-white/25">
                      <input
                        type="tel"
                        required
                        placeholder="+254 7XXXXXXXX"
                        value={phone}
                        onChange={(e) => {
                          setPhone(e.target.value);
                          if (formError) setFormError(null);
                        }}
                        className="w-full bg-transparent text-[14.5px] font-medium tracking-wide text-[#111319] dark:text-white placeholder:text-slate-400 focus:outline-none"
                      />
                      <div className="flex items-center gap-1.5 shrink-0">
                        <KenyaFlagChip />
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                      </div>
                    </div>
                  </div>
                )}

                <div className="max-w-[270px] mx-auto space-y-5 pt-1">
                  {!isCryptoWithdraw && (
                    <div className="flex items-center gap-2.5">
                      <div className="flex-1 flex items-center border-b border-slate-300 dark:border-white/25 overflow-hidden">
                        <span className="px-3.5 py-2 bg-[#ECEEF2] dark:bg-[#222734] text-[12.5px] font-medium text-slate-700 dark:text-slate-200">
                          KES
                        </span>
                        <input
                          type="number"
                          min={Math.ceil(minKsh)}
                          max={maxKsh}
                          step="any"
                          placeholder="Amount"
                          value={amountKesInput}
                          onChange={(e) => handleKesChange(e.target.value)}
                          className="w-full px-3 py-1.5 bg-transparent text-[14px] text-[#111319] dark:text-white placeholder:text-slate-400 focus:outline-none tabular-nums"
                        />
                      </div>
                      <div className="text-[10px] text-slate-400 dark:text-slate-400 leading-tight shrink-0 tabular-nums">
                        <div>
                          Min &nbsp;KSh {minKsh.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </div>
                        <div className="mt-0.5">
                          Max KSh {maxKsh.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-center gap-3 pt-1">
                    <span className="text-[10.5px] text-slate-400 dark:text-slate-400">Amount</span>
                    <span className="text-[12.5px] font-medium text-slate-600 dark:text-slate-300">USD</span>
                    <input
                      type="number"
                      min={isCryptoWithdraw ? 1 : minUsd}
                      max={isCryptoWithdraw ? undefined : maxUsd}
                      step="any"
                      required
                      placeholder="0"
                      value={amount}
                      onChange={(e) => handleUsdChange(e.target.value)}
                      className="w-20 text-center bg-transparent text-[14.5px] font-semibold text-slate-700 dark:text-white placeholder:text-slate-400 focus:outline-none tabular-nums"
                    />
                  </div>

                  {!isCryptoWithdraw && (
                    <div className="text-center">
                      <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 tabular-nums">
                        1KES &asymp; {inverseRateLabel} USD
                      </p>
                    </div>
                  )}
                </div>

                {!isCryptoWithdraw && (
                  <div className="max-w-[290px] mx-auto rounded-xl bg-slate-50 dark:bg-[#1B1F2A] border border-slate-200/80 dark:border-white/[0.08] px-3.5 py-2.5 text-[11px] space-y-1 tabular-nums">
                    <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                      <span>USD Tx Range</span>
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        ${minUsd.toFixed(2)} – ${maxUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                      <span>M-PESA Bal</span>
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        {limitsLoading
                          ? 'Checking...'
                          : mpesaLimits?.mpesaBalance !== null && mpesaLimits?.mpesaBalance !== undefined
                            ? `KSh ${mpesaLimits.mpesaBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} / ${mpesaBalanceCapKsh.toLocaleString('en-US')}`
                            : `Cap KSh ${mpesaBalanceCapKsh.toLocaleString('en-US')}`}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                      <span>Receivable Room</span>
                      <span
                        className={`font-semibold ${
                          mpesaLimits?.remainingReceivableKsh !== null &&
                          mpesaLimits?.remainingReceivableKsh !== undefined &&
                          kshPayoutEstimate > mpesaLimits.remainingReceivableKsh
                            ? 'text-[#FF444F]'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {mpesaLimits?.remainingReceivableKsh !== null && mpesaLimits?.remainingReceivableKsh !== undefined
                          ? `KSh ${mpesaLimits.remainingReceivableKsh.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          : `Max KSh ${maxSingleTxKsh.toLocaleString('en-US')} / tx`}
                      </span>
                    </div>
                  </div>
                )}

                {formError && (
                  <div className="max-w-[290px] mx-auto rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-700/40 px-3 py-2 text-[11.5px] font-medium text-rose-700 dark:text-rose-200">
                    {formError}
                  </div>
                )}

                <div className="pt-2 flex justify-center">
                  <button
                    type="submit"
                    disabled={submitting || checkingLimits || !Number(amount)}
                    className="w-[220px] min-h-[44px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-[14px] shadow-sm cursor-pointer disabled:opacity-55"
                  >
                    {checkingLimits ? 'Checking limits...' : 'Next'}
                  </button>
                </div>
              </form>
            )}

            {step === 'pending' && (
              <div className="space-y-6 pt-2">
                {!isCryptoWithdraw && <CashierProviderRow activeId="mpesa" />}

                <div className="space-y-3.5 text-left text-[13px] leading-[1.48] text-[#2B303A] dark:text-slate-200 px-1 pt-2">
                  <p>
                    Thank you. Your transaction is currently <strong className="font-bold">pending</strong> and awaiting confirmation status.
                  </p>
                  <p className="font-bold text-[#111319] dark:text-white">
                    Your account will be immediately updated once confirmation is received.
                  </p>
                  <p>
                    For further information, please contact Customer Services and provide the following transaction identifier:{' '}
                    <strong className="font-bold text-[#111319] dark:text-white">{displayTxId}</strong>
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 pt-0.5 tabular-nums">
                    {displayTxId}
                  </p>
                </div>

                <div className="pt-4 flex justify-center">
                  <button
                    type="button"
                    onClick={() => {
                      setStep('select');
                      setAmount('');
                      setAmountKesInput('');
                      onClose();
                    }}
                    className="w-[220px] min-h-[44px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-[14px] cursor-pointer shadow-xs"
                  >
                    Return to Deriv
                  </button>
                </div>
              </div>
            )}

            {step === 'confirmation' && confirmationInfo && (
              <div className="pt-6 pb-4 flex flex-col">
                <div className="w-16 h-16 rounded-full bg-[#77B237] text-white flex items-center justify-center mx-auto shadow-sm">
                  <Check className="w-8 h-8 stroke-[2.6]" />
                </div>

                <h3 className="mt-4 font-display text-[20px] font-medium text-center text-[#111319] dark:text-white">
                  Payout Request Confirmation
                </h3>

                <div className="mt-5 text-[13px] leading-[1.45] text-[#1F2329] dark:text-slate-200 space-y-0.5">
                  <p>Thank you {user?.full_name || user?.email?.split('@')[0] || 'Trader'},</p>
                  <p>Your payout request has been received and will be processed shortly.</p>
                </div>

                <div className="mt-4 mx-auto w-full max-w-[300px] grid grid-cols-[120px_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-[13px] items-center">
                  <span className="text-right text-[#6B7280] dark:text-slate-400">Account ID</span>
                  <span className="text-left font-medium text-[#111319] dark:text-white tabular-nums truncate">
                    {confirmationInfo.accountId}
                  </span>

                  <span className="text-right text-[#6B7280] dark:text-slate-400">Payout Method</span>
                  <span className="text-left font-medium text-[#111319] dark:text-white flex items-center">
                    {confirmationInfo.isMpesa ? (
                      <span className="inline-flex items-center -my-1 scale-[0.82] origin-left">
                        <MethodTileArtwork kind="mpesa" />
                      </span>
                    ) : (
                      confirmationInfo.payoutMethod
                    )}
                  </span>

                  <span className="text-right text-[#6B7280] dark:text-slate-400">Amount</span>
                  <span className="text-left font-medium text-[#111319] dark:text-white tabular-nums">
                    $ {confirmationInfo.amount.toFixed(2)}
                  </span>

                  <span className="text-right text-[#6B7280] dark:text-slate-400">Requested Date</span>
                  <span className="text-left font-medium text-[#111319] dark:text-white tabular-nums">
                    {formatRequestedDateDisplay(confirmationInfo.requestedAt)}
                  </span>

                  <span className="text-right text-[#6B7280] dark:text-slate-400">Trace ID</span>
                  <span className="text-left font-medium text-[#111319] dark:text-white tabular-nums">
                    {confirmationInfo.traceId}
                  </span>
                </div>

                <p className="mt-5 text-[12.5px] leading-[1.45] text-[#1F2329] dark:text-slate-300">
                  You can review or cancel your payout requests online or by contacting our Customer Service representatives.
                </p>

                <div className="mt-6 flex justify-center">
                  <button
                    type="button"
                    onClick={() => {
                      setStep('review-pending');
                      void loadPendingWithdrawals();
                    }}
                    className="px-7 min-h-[44px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-[13.5px] cursor-pointer shadow-xs"
                  >
                    Review Pending Payout Request
                  </button>
                </div>
              </div>
            )}

            {step === 'review-pending' && (
              <div className="pt-1 pb-4 space-y-4">
                <div>
                  <button
                    type="button"
                    onClick={() => void loadPendingWithdrawals()}
                    className="inline-flex items-center gap-2 border-b border-slate-300 dark:border-white/25 pb-1.5 pr-2 text-[13px] text-[#374151] dark:text-slate-200 cursor-pointer"
                  >
                    <Hourglass className="w-3.5 h-3.5 text-amber-500" />
                    <span>Pending Requests</span>
                    <ChevronDown className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                  </button>
                </div>

                {pendingLoading && pendingRequests.length === 0 ? (
                  <div className="py-10 flex items-center justify-center">
                    <Loader2 className="w-6 h-6 text-[#FF444F] animate-spin" />
                  </div>
                ) : pendingRequests.length === 0 ? (
                  <div className="py-8 text-center space-y-4">
                    <p className="text-[13.5px] text-slate-600 dark:text-slate-300">
                      No pending payout requests.
                    </p>
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-7 min-h-[42px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-[13.5px] cursor-pointer"
                    >
                      Done
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto -mx-2 px-2">
                      <table className="w-full min-w-[390px] border-collapse text-left">
                        <thead>
                          <tr className="text-[10.5px] font-bold text-[#111319] dark:text-slate-200 border-b border-slate-200 dark:border-white/10">
                            <th className="py-2 pr-2 font-bold">ID</th>
                            <th className="py-2 px-1.5 font-bold">Status</th>
                            <th className="py-2 px-1.5 font-bold">Amount</th>
                            <th className="py-2 px-1.5 font-bold">Method</th>
                            <th className="py-2 px-1.5 font-bold">Account</th>
                            <th className="py-2 pl-1.5 font-bold">Last Update</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/80 dark:divide-white/10">
                          {pendingRequests.map((reqItem) => {
                            const checked = selectedCancelIds.includes(reqItem.id);
                            const { datePart, timePart } = formatLastUpdateParts(reqItem.updatedAt || reqItem.requestedAt);
                            const remainingSec = Math.max(
                              0,
                              Math.ceil((new Date(reqItem.executeAt).getTime() - nowTs) / 1000)
                            );
                            const mins = Math.floor(remainingSec / 60);
                            const secs = remainingSec % 60;
                            return (
                              <tr
                                key={reqItem.id}
                                onClick={() => {
                                  if (reqItem.status !== 'pending') return;
                                  setSelectedCancelIds((prev) =>
                                    prev.includes(reqItem.id)
                                      ? prev.filter((id) => id !== reqItem.id)
                                      : [...prev, reqItem.id]
                                  );
                                }}
                                className="bg-[#F3F4F6] dark:bg-[#1D212C] hover:bg-slate-200/70 dark:hover:bg-[#252A38] text-[10.5px] text-[#374151] dark:text-slate-200 cursor-pointer transition-colors"
                              >
                                <td className="py-2.5 pl-1.5 pr-2 align-top tabular-nums">
                                  <div className="leading-tight font-medium text-[#1F2329] dark:text-white">
                                    {reqItem.traceId}
                                  </div>
                                  <div className="mt-1">
                                    <span
                                      className={`w-4 h-4 rounded-[3px] border inline-flex items-center justify-center transition-colors ${
                                        checked
                                          ? 'bg-[#FF444F] border-[#FF444F] text-white'
                                          : 'border-slate-500 dark:border-white/40 bg-white dark:bg-[#14171F]'
                                      }`}
                                    >
                                      {checked && <Check className="w-3 h-3 stroke-[3]" />}
                                    </span>
                                  </div>
                                </td>
                                <td className="py-2.5 px-1.5 align-middle">
                                  <div className="font-medium">{reqItem.statusLabel}</div>
                                  {remainingSec > 0 && (
                                    <div className="text-[9px] text-amber-600 dark:text-amber-400 tabular-nums mt-0.5">
                                      {mins}:{String(secs).padStart(2, '0')}
                                    </div>
                                  )}
                                </td>
                                <td className="py-2.5 px-1.5 align-middle font-medium tabular-nums whitespace-nowrap">
                                  {reqItem.amount.toFixed(2)} {reqItem.currency}
                                </td>
                                <td className="py-2.5 px-1.5 align-middle">
                                  {reqItem.isMpesa ? (
                                    <span className="inline-flex items-center justify-center bg-white rounded-[3px] px-1 py-0.5 border border-slate-200">
                                      <span className="scale-[0.65] -mx-2 -my-1 inline-flex">
                                        <MethodTileArtwork kind="mpesa" />
                                      </span>
                                    </span>
                                  ) : (
                                    <span className="font-medium">{reqItem.method}</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-1.5 align-middle tabular-nums whitespace-nowrap">
                                  {reqItem.account}
                                </td>
                                <td className="py-2.5 pl-1.5 pr-1.5 align-middle tabular-nums leading-tight">
                                  <div>{datePart}</div>
                                  <div>{timePart}</div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="pt-1 space-y-0.5">
                      <p className="text-[13.5px] text-[#111319] dark:text-white tabular-nums">
                        Total Payout Requests:{' '}
                        <strong className="font-bold">$ {pendingRequestsTotal.toFixed(2)}</strong>
                      </p>
                      <p className="text-[11px] italic text-slate-600 dark:text-slate-400">
                        (includes Withdrawal Adjustment)
                      </p>
                    </div>

                    <div className="pt-4 flex justify-center">
                      <button
                        type="button"
                        disabled={selectedCancelIds.length === 0 || cancellingPending}
                        onClick={handleCancelSelectedRequests}
                        className="px-7 min-h-[44px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-[13.5px] cursor-pointer shadow-xs disabled:opacity-50"
                      >
                        {cancellingPending ? 'Cancelling...' : 'Cancel Selected Requests'}
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Exact Android SIM Toolkit Withdrawal Confirmation Prompt matching Screenshot_20261130-234916 */}
        {withdrawPromptOpen && (
          <div
            className="fixed inset-0 z-[70] bg-black/55 flex items-center justify-center p-5"
            onClick={(e) => {
              e.stopPropagation();
              if (!submitting) {
                setWithdrawPromptOpen(false);
                if (!completedTxId) setStep('form');
              }
            }}
          >
            <form
              onSubmit={handleConfirmWithdraw}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[332px] rounded-[24px] bg-[#212329] text-[#F1F5F9] shadow-[0_24px_60px_-8px_rgba(0,0,0,0.85)] border border-white/[0.06] px-6 pt-5 pb-4 space-y-3.5"
            >
              <p className="text-[14.5px] font-normal leading-[1.4] text-[#ECEFF4]">
                {isCryptoWithdraw
                  ? `Do you want to withdraw ${Number(amount || 0).toFixed(2)} USD to your ${selectedMethod}?`
                  : `Do you want to withdraw Kshs. ${Math.round(kshPayoutEstimate).toLocaleString('en-US')} (${Number(amount || 0).toFixed(2)} USD) to M-PESA ${phone.trim()}?`}
              </p>

              {!isCryptoWithdraw && (
                <div className="space-y-1.5 pt-0.5">
                  <label className="block text-[14px] text-[#E2E8F0]">
                    Enter 4-digit M-PESA PIN:
                  </label>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={4}
                    autoFocus
                    required
                    value={withdrawPinInput}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 4);
                      setWithdrawPinInput(digits);
                      if (withdrawPinError) setWithdrawPinError(null);
                    }}
                    className="w-full min-h-[40px] px-0.5 py-1 bg-transparent border-b-2 border-[#67B7DC] focus:border-[#7DD3FC] focus:outline-none font-mono-num text-xl tracking-[0.4em] text-white caret-[#67B7DC]"
                  />
                  {withdrawPinError && (
                    <p className="pt-1 text-[11.5px] font-semibold text-[#FCA5A5]">
                      {withdrawPinError}
                    </p>
                  )}
                </div>
              )}

              <div className="flex items-center justify-end gap-5 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setWithdrawPromptOpen(false);
                    if (!completedTxId) setStep('form');
                  }}
                  className="min-h-[38px] px-2 text-[13.5px] font-medium text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || (!isCryptoWithdraw && withdrawPinInput.length < 4)}
                  className="min-h-[38px] px-2 text-[13.5px] font-medium text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer disabled:opacity-45"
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

  if (realMainUsd <= 0) {
    return (
      <div
        className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
        onClick={onClose}
      >
        <div
          className="w-full sm:max-w-md bg-white dark:bg-[#181B22] text-[#111319] dark:text-white rounded-t-[26px] sm:rounded-[26px] px-5 pt-3 pb-7 border-t sm:border border-slate-200 dark:border-white/[0.08]"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-white/25 mx-auto mb-5 sm:hidden" />

          <div className="flex items-center justify-between">
            <h2 className="font-display text-[22px] font-bold tracking-tight">No funds available</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="hidden sm:flex w-8 h-8 rounded-full bg-slate-100 dark:bg-white/10 items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <p className="mt-2.5 text-[14px] text-[#374151] dark:text-[#9BA3B0] leading-relaxed">
            Deposit funds to your Wallet before making a withdrawal.
          </p>

          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenDeposit?.();
            }}
            className="w-full mt-7 min-h-[46px] rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-[14.5px] cursor-pointer transition-colors"
          >
            Deposit now
          </button>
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

interface CompletedTransferInfo {
  amountText: string;
  fromText: string;
  destinationText: string;
  fromLabel: string;
  toLabel: string;
  toId: string;
  referenceId: string;
  createdAt: string;
  accountMode: 'real' | 'demo';
}

const TransferSuccessArtwork: React.FC = () => (
  <svg
    viewBox="0 0 220 220"
    className="w-[188px] h-[188px] sm:w-[204px] sm:h-[204px] select-none drop-shadow-[0_18px_28px_rgba(0,0,0,0.48)]"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="tdNoteBackFace" x1="0%" y1="15%" x2="100%" y2="85%">
        <stop offset="0%" stopColor="#9FA5B2" />
        <stop offset="35%" stopColor="#EBEEF3" />
        <stop offset="68%" stopColor="#C8CDD7" />
        <stop offset="100%" stopColor="#7E8491" />
      </linearGradient>
      <linearGradient id="tdNoteBackBorder" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#E63442" />
        <stop offset="55%" stopColor="#BA2230" />
        <stop offset="100%" stopColor="#8E1924" />
      </linearGradient>
      <linearGradient id="tdNoteFrontFace" x1="5%" y1="10%" x2="95%" y2="90%">
        <stop offset="0%" stopColor="#FFFFFF" />
        <stop offset="55%" stopColor="#F3F5F8" />
        <stop offset="100%" stopColor="#D6DBE3" />
      </linearGradient>
      <linearGradient id="tdNoteFrontBorder" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#FF525D" />
        <stop offset="60%" stopColor="#F13847" />
        <stop offset="100%" stopColor="#C82231" />
      </linearGradient>
      <linearGradient id="tdSpiralSilver" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#FFFFFF" />
        <stop offset="55%" stopColor="#CBD1DB" />
        <stop offset="100%" stopColor="#6E7480" />
      </linearGradient>
      <linearGradient id="tdSpiralRed" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#FF5964" />
        <stop offset="50%" stopColor="#C82735" />
        <stop offset="100%" stopColor="#6D121B" />
      </linearGradient>
      <filter id="tdNoteShadow" x="-20%" y="-20%" width="140%" height="140%">
        <feDropShadow dx="0" dy="8" stdDeviation="6" floodColor="#07090E" floodOpacity="0.55" />
      </filter>
    </defs>

    {/* Top-left confetti: curved crimson ribbon + tilted white diamond + red dot */}
    <path
      d="M52 24 C45 31, 61 36, 55 44 C50 51, 65 55, 59 64"
      fill="none"
      stroke="url(#tdSpiralRed)"
      strokeWidth="4.6"
      strokeLinecap="round"
    />
    <path
      d="M52 24 C45 31, 61 36, 55 44"
      fill="none"
      stroke="#FF707A"
      strokeWidth="1.4"
      strokeLinecap="round"
      opacity="0.7"
    />
    <polygon points="88,43 93,40 96,46 90,49" fill="#F4F6FA" />
    <circle cx="48" cy="54" r="2.2" fill="#D93240" />

    {/* Back curved banknote */}
    <g transform="translate(94 128) rotate(-30)" filter="url(#tdNoteShadow)">
      <path
        d="M-54 -22 Q0 -40 54 -22 L52 24 Q0 8 -52 24 Z"
        fill="#7C141F"
        transform="translate(0, 4)"
      />
      <path
        d="M-54 -22 Q0 -40 54 -22 L52 24 Q0 8 -52 24 Z"
        fill="url(#tdNoteBackBorder)"
      />
      <path
        d="M-44 -15 Q0 -30 44 -15 L42 17 Q0 4 -42 17 Z"
        fill="url(#tdNoteBackFace)"
      />
      <ellipse cx="0" cy="-4" rx="14.5" ry="12.5" fill="#B72331" />
      <ellipse cx="-1" cy="-5" rx="13" ry="11" fill="#D12D3C" opacity="0.85" />
    </g>

    {/* Front overlapping curved banknote */}
    <g transform="translate(116 94) rotate(18)" filter="url(#tdNoteShadow)">
      <path
        d="M-56 -22 Q0 -42 56 -22 L54 25 Q0 7 -54 25 Z"
        fill="#8E1622"
        transform="translate(0, 4.5)"
      />
      <path
        d="M-56 -22 Q0 -42 56 -22 L54 25 Q0 7 -54 25 Z"
        fill="url(#tdNoteFrontBorder)"
      />
      <path
        d="M-45 -15 Q0 -31 45 -15 L43 18 Q0 3 -43 18 Z"
        fill="url(#tdNoteFrontFace)"
      />
      <ellipse cx="0" cy="-4" rx="15" ry="13" fill="#E13241" />
      <ellipse cx="-1.5" cy="-5.5" rx="12" ry="10" fill="#F24351" opacity="0.7" />
    </g>

    {/* Bottom-right confetti: silver spiral ribbon + small flecks */}
    <path
      d="M142 138 C153 142, 138 153, 151 157 C163 161, 149 172, 161 177"
      fill="none"
      stroke="url(#tdSpiralSilver)"
      strokeWidth="4.4"
      strokeLinecap="round"
    />
    <polygon points="154,185 159,182 161,188 155,190" fill="#B52B37" />
    <circle cx="134" cy="177" r="2.1" fill="#C7CCD6" opacity="0.85" />
    <circle cx="168" cy="147" r="1.8" fill="#D63240" opacity="0.9" />
  </svg>
);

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
  const { user, accounts, refreshAll, showToast, setActiveTab } = useApp();
  const [fromId, setFromId] = useState(initialFromId);
  const [toId, setToId] = useState(initialToId);
  const [amount, setAmount] = useState('');
  const [selectorMode, setSelectorMode] = useState<'from' | 'to' | null>(null);
  const [search, setSearch] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [completedTransfer, setCompletedTransfer] = useState<CompletedTransferInfo | null>(null);
  const [showDetails, setShowDetails] = useState(false);

  useEffect(() => {
    if (open) {
      setFromId(initialFromId);
      setToId(initialToId);
      setAmount('');
      setSelectorMode(null);
      setCompletedTransfer(null);
      setShowDetails(false);
    } else {
      setCompletedTransfer(null);
      setShowDetails(false);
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
      const res = await apiFetch<{ transaction?: CashierTransaction }>('/api/cashier/transfer', {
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
      const formattedAmt =
        fromItem.currency === 'USD'
          ? `${numericAmount.toFixed(2)} USD`
          : `${numericAmount.toFixed(fromItem.decimals)} ${fromItem.currency}`;
      const fromPhrase =
        fromItem.group === 'Trading' ? `your ${fromItem.label} account` : `your ${fromItem.label} wallet`;
      const destPhrase =
        toItem.group === 'Trading' ? `your ${toItem.label} account` : `your ${toItem.label} wallet`;
      setCompletedTransfer({
        amountText: formattedAmt,
        fromText: fromPhrase,
        destinationText: destPhrase,
        fromLabel: fromItem.label,
        toLabel: toItem.label,
        toId: toItem.id,
        referenceId: res?.transaction?.reference_id || `TRF-${Date.now().toString(36).toUpperCase().slice(-6)}`,
        createdAt: res?.transaction?.created_at || new Date().toISOString(),
        accountMode: effectiveMode,
      });
      setAmount('');
      await refreshAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Transfer failed', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartTrading = () => {
    const destId = completedTransfer?.toId || toItem.id;
    setShowDetails(false);
    setCompletedTransfer(null);
    onClose();
    if (destId === 'options') {
      setActiveTab('options');
    } else if (destId.startsWith('cfds-') || destId === 'ctrader') {
      setActiveTab('cfds');
    } else if (destId.startsWith('wallet-') && destId !== 'wallet-usd') {
      setActiveTab('exchange');
    } else {
      setActiveTab('home');
    }
  };

  if (completedTransfer) {
    const formattedTimestamp = (() => {
      const dt = new Date(completedTransfer.createdAt);
      if (Number.isNaN(dt.getTime())) return 'Just now';
      return dt.toLocaleString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    })();

    return (
      <div className="fixed inset-0 z-50 text-white flex flex-col bg-[#11141D] bg-[radial-gradient(ellipse_95%_52%_at_50%_24%,rgba(128,35,44,0.44)_0%,rgba(58,22,29,0.36)_40%,rgba(17,20,29,0.98)_76%)]">
        <div className="max-w-md w-full mx-auto flex-1 flex flex-col justify-between px-5 pt-10 pb-8">
          <div className="flex-1 flex flex-col items-center justify-center text-center px-3 -mt-6">
            <TransferSuccessArtwork />
            <h1 className="mt-5 font-display text-[24px] font-bold tracking-tight text-white">
              Transfer successful
            </h1>
            <p className="mt-3 text-[15px] leading-[1.45] text-[#B8C0CC] max-w-[310px] font-normal tabular-nums">
              {completedTransfer.amountText} transferred from {completedTransfer.fromText} to{' '}
              {completedTransfer.destinationText}
            </p>
          </div>

          <div className="w-full space-y-3.5 pt-4">
            <button
              type="button"
              onClick={handleStartTrading}
              className="w-full h-[52px] rounded-full bg-[#FF444F] hover:bg-[#EB3B46] active:scale-[0.99] text-white text-[15.5px] font-bold transition-all cursor-pointer"
            >
              Start Trading
            </button>
            <button
              type="button"
              onClick={() => setShowDetails(true)}
              className="w-full h-[52px] rounded-full bg-transparent hover:bg-white/[0.05] active:scale-[0.99] text-white border border-white/75 text-[15.5px] font-bold transition-all cursor-pointer"
            >
              View details
            </button>
          </div>
        </div>

        {showDetails && (
          <div
            className="fixed inset-0 z-60 bg-black/75 backdrop-blur-[2px] flex items-end sm:items-center justify-center"
            onClick={() => setShowDetails(false)}
          >
            <div
              className="w-full sm:max-w-md bg-[#181B22] text-white rounded-t-[26px] sm:rounded-[26px] px-5 pt-3 pb-7 border-t sm:border border-white/[0.08]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-10 h-1 rounded-full bg-white/25 mx-auto mb-4 sm:hidden" />
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-display text-[17px] font-bold">Transfer details</h2>
                <button
                  type="button"
                  onClick={() => setShowDetails(false)}
                  aria-label="Close transfer details"
                  className="min-h-[44px] min-w-[44px] -mr-2 rounded-full flex items-center justify-center text-[#9BA3B0] hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="py-3 border-b border-white/[0.08] flex items-center justify-between">
                <span className="text-[13px] text-[#9BA3B0]">Amount</span>
                <span className="text-[16px] font-bold text-white font-mono-num tabular-nums">
                  {completedTransfer.amountText}
                </span>
              </div>
              <div className="divide-y divide-white/[0.08] text-[13.5px]">
                <div className="py-3 flex items-center justify-between gap-4">
                  <span className="text-[#9BA3B0]">Status</span>
                  <span className="text-[#17B978] font-semibold inline-flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    Completed
                  </span>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <span className="text-[#9BA3B0]">From</span>
                  <span className="font-medium text-white text-right">{completedTransfer.fromLabel}</span>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <span className="text-[#9BA3B0]">To</span>
                  <span className="font-medium text-white text-right">{completedTransfer.toLabel}</span>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <span className="text-[#9BA3B0]">Account mode</span>
                  <span className="font-medium text-white capitalize">{completedTransfer.accountMode}</span>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <span className="text-[#9BA3B0]">Reference</span>
                  <span className="font-mono-num text-white tabular-nums">{completedTransfer.referenceId}</span>
                </div>
                <div className="py-3 flex items-center justify-between gap-4">
                  <span className="text-[#9BA3B0]">Date</span>
                  <span className="text-white tabular-nums">{formattedTimestamp}</span>
                </div>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowDetails(false);
                    setCompletedTransfer(null);
                    onClose();
                  }}
                  className="h-[46px] rounded-full border border-white/30 hover:border-white/60 text-white text-[14px] font-semibold cursor-pointer"
                >
                  Done
                </button>
                <button
                  type="button"
                  onClick={handleStartTrading}
                  className="h-[46px] rounded-full bg-[#FF444F] hover:bg-[#EB3B46] text-white text-[14px] font-semibold cursor-pointer"
                >
                  Start Trading
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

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
                    const rawStatus = String(tx.status || 'completed').toLowerCase();
                    const statusLabel =
                      rawStatus === 'pending' || rawStatus === 'processing'
                        ? 'Processing'
                        : rawStatus === 'completed' || !rawStatus
                          ? 'Completed'
                          : rawStatus.charAt(0).toUpperCase() + rawStatus.slice(1);
                    const statusColorClass =
                      rawStatus === 'pending' || rawStatus === 'processing'
                        ? 'text-amber-400'
                        : rawStatus === 'cancelled' || rawStatus === 'failed'
                          ? 'text-slate-400'
                          : 'text-[#17B978]';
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
                          <p className={`text-[12px] ${statusColorClass} font-medium flex items-center justify-end gap-1`}>
                            {(rawStatus === 'pending' || rawStatus === 'processing') && <Clock className="w-3 h-3" />}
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
