import React from 'react';

export const Mt5Badge: React.FC<{
  variant: 'STD' | 'SWF' | 'GOLD' | 'FIN' | 'ZSP' | 'ZRS';
  size?: 'sm' | 'md' | 'lg';
  slanted?: boolean;
}> = ({ variant, size = 'md', slanted = false }) => {
  const dims =
    size === 'sm'
      ? slanted
        ? 'w-[34px] h-[34px] rounded-[8px]'
        : 'w-8 h-8 rounded-lg'
      : size === 'lg'
        ? 'w-14 h-14 rounded-2xl'
        : slanted
          ? 'w-[42px] h-[42px] rounded-[10px]'
          : 'w-10 h-10 rounded-xl';
  const mainText =
    size === 'sm'
      ? slanted
        ? 'text-[10.5px] italic px-[2px]'
        : 'text-[10px]'
      : size === 'lg'
        ? slanted
          ? 'text-[17px] italic px-1'
          : 'text-[16px]'
        : slanted
          ? 'text-[13px] italic px-[3px]'
          : 'text-[12px]';
  const subText =
    size === 'sm'
      ? slanted
        ? 'text-[5.5px] py-[2px] tracking-[0.08em]'
        : 'text-[6.5px] py-[2px] tracking-wider'
      : size === 'lg'
        ? slanted
          ? 'text-[9px] py-[3.5px] tracking-[0.08em]'
          : 'text-[10px] py-[2px] tracking-wider'
        : slanted
          ? 'text-[6.5px] py-[2.5px] tracking-[0.08em]'
          : 'text-[7.5px] py-[2px] tracking-wider';

  const normalized = variant === 'ZSP' ? 'ZRS' : variant;
  const footerClass =
    normalized === 'SWF'
      ? 'bg-[#00A8B5] text-white'
      : normalized === 'GOLD'
        ? 'bg-[#D69B08] text-[#111319]'
        : normalized === 'FIN'
          ? 'bg-gradient-to-r from-[#5EC822] to-[#3DA816] text-white'
          : normalized === 'ZRS'
            ? 'bg-gradient-to-r from-[#7C3AED] to-[#A855F7] text-white'
            : 'bg-[#12275E] text-white';

  return (
    <div
      className={`${dims} ${slanted ? '-skew-x-[8deg]' : ''} overflow-hidden flex flex-col shrink-0 shadow-xs border border-white/10 select-none`}
      aria-hidden="true"
    >
      <div className="flex-1 bg-gradient-to-b from-[#3B76F6] to-[#1D4EBA] flex items-center justify-center">
        <span className={`font-display font-extrabold tracking-tight text-white leading-none ${mainText}`}>MT5</span>
      </div>
      <div className={`flex items-center justify-center font-bold leading-none ${footerClass} ${subText}`}>
        {normalized}
      </div>
    </div>
  );
};

export const OptionsSquareBadge: React.FC<{ size?: 'sm' | 'md'; monochrome?: boolean; slanted?: boolean }> = ({
  size = 'md',
  monochrome = false,
  slanted = false,
}) => {
  const dims =
    size === 'sm'
      ? slanted
        ? 'w-[34px] h-[34px] rounded-[8px]'
        : 'w-8 h-8 rounded-lg'
      : slanted
        ? 'w-[42px] h-[42px] rounded-[10px]'
        : 'w-10 h-10 rounded-xl';
  const iconDims =
    size === 'sm'
      ? slanted
        ? 'w-[18px] h-[18px]'
        : 'w-5 h-5'
      : slanted
        ? 'w-[22px] h-[22px]'
        : 'w-5 h-5';
  return (
    <div
      className={`${dims} ${slanted ? '-skew-x-[8deg]' : ''} ${
        monochrome ? 'bg-[#353A47] text-white' : 'bg-[#FF444F] text-white'
      } flex items-center justify-center shrink-0 shadow-xs`}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 24 24"
        className={iconDims}
        fill="none"
        stroke="currentColor"
        strokeWidth={slanted ? '2.6' : '2.4'}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M7 17L17 7" />
        <path d="M11 7h6v6" />
        <path d="M13 17H7v-6" />
      </svg>
    </div>
  );
};

export const CTraderBadge: React.FC<{ size?: 'sm' | 'md'; slanted?: boolean }> = ({ size = 'md', slanted = false }) => {
  const dims =
    size === 'sm'
      ? slanted
        ? 'w-[34px] h-[34px] rounded-[8px]'
        : 'w-9 h-9 rounded-lg'
      : slanted
        ? 'w-[42px] h-[42px] rounded-[10px]'
        : 'w-10 h-10 rounded-xl';
  return (
    <div
      className={`${dims} ${slanted ? '-skew-x-[8deg]' : ''} bg-gradient-to-br from-[#FF4D58] to-[#D92D3A] text-white flex items-center justify-center shrink-0 shadow-sm`}
      aria-hidden="true"
    >
      <span className={`font-display font-extrabold italic tracking-tighter leading-none ${size === 'sm' && slanted ? 'text-[14px]' : 'text-[16px]'}`}>
        cT
      </span>
    </div>
  );
};

export const UsCircleFlagIcon: React.FC<{ size?: 'sm' | 'md' | 'lg' }> = ({ size = 'md' }) => {
  const dims = size === 'sm' ? 'w-7 h-7' : size === 'lg' ? 'w-10 h-10' : 'w-8 h-8';
  return (
    <svg viewBox="0 0 32 32" className={`${dims} rounded-full shrink-0 overflow-hidden`} aria-hidden="true">
      <clipPath id="us-circle-clip">
        <circle cx="16" cy="16" r="16" />
      </clipPath>
      <g clipPath="url(#us-circle-clip)">
        <rect width="32" height="32" fill="#FFFFFF" />
        <rect y="0" width="32" height="2.6" fill="#C81E2B" />
        <rect y="5.1" width="32" height="2.6" fill="#C81E2B" />
        <rect y="10.2" width="32" height="2.6" fill="#C81E2B" />
        <rect y="15.3" width="32" height="2.6" fill="#C81E2B" />
        <rect y="20.4" width="32" height="2.6" fill="#C81E2B" />
        <rect y="25.5" width="32" height="2.6" fill="#C81E2B" />
        <rect y="30.2" width="32" height="2.6" fill="#C81E2B" />
        <rect width="15.5" height="17.9" fill="#2A3A7E" />
        <circle cx="3.2" cy="3.2" r="0.9" fill="#FFFFFF" />
        <circle cx="7.4" cy="3.2" r="0.9" fill="#FFFFFF" />
        <circle cx="11.6" cy="3.2" r="0.9" fill="#FFFFFF" />
        <circle cx="5.3" cy="6.2" r="0.9" fill="#FFFFFF" />
        <circle cx="9.5" cy="6.2" r="0.9" fill="#FFFFFF" />
        <circle cx="13.5" cy="6.2" r="0.9" fill="#FFFFFF" />
        <circle cx="3.2" cy="9.2" r="0.9" fill="#FFFFFF" />
        <circle cx="7.4" cy="9.2" r="0.9" fill="#FFFFFF" />
        <circle cx="11.6" cy="9.2" r="0.9" fill="#FFFFFF" />
        <circle cx="5.3" cy="12.2" r="0.9" fill="#FFFFFF" />
        <circle cx="9.5" cy="12.2" r="0.9" fill="#FFFFFF" />
        <circle cx="3.2" cy="15.0" r="0.9" fill="#FFFFFF" />
        <circle cx="7.4" cy="15.0" r="0.9" fill="#FFFFFF" />
        <circle cx="11.6" cy="15.0" r="0.9" fill="#FFFFFF" />
      </g>
    </svg>
  );
};

export const CryptoCircleBadge: React.FC<{ code: string; size?: 'xs' | 'sm' | 'md' }> = ({ code, size = 'md' }) => {
  const styles: Record<string, { bg: string; label: string; text?: string }> = {
    TRX: { bg: '#EB0029', label: '▽' },
    LTC: { bg: '#B5B8BD', label: 'Ł', text: '#FFFFFF' },
    BTC: { bg: '#F7931A', label: '₿' },
    WBTC: { bg: '#282138', label: '₿', text: '#F7931A' },
    BNB: { bg: '#F3BA2F', label: '❖', text: '#FFFFFF' },
    ETH: { bg: '#E2E8F0', label: '♦', text: '#111319' },
    SOL: { bg: '#14171F', label: '≡', text: '#22D3EE' },
    DOGE: { bg: '#C2A633', label: 'Ð' },
    ADA: { bg: '#0033AD', label: '✳' },
    AVAX: { bg: '#E84142', label: 'A' },
    POL: { bg: '#7B3FE4', label: '∞' },
    DOT: { bg: '#E6007A', label: '●' },
    XRP: { bg: '#111319', label: '✕' },
    SUI: { bg: '#4DA2FF', label: '💧' },
    TON: { bg: '#0098EA', label: '▽' },
    LINK: { bg: '#2A5ADA', label: '⬡' },
    UNI: { bg: '#FF007A', label: 'U' },
    AAVE: { bg: '#B6509E', label: 'A' },
    NEAR: { bg: '#111319', label: 'N' },
    ARB: { bg: '#28A0F0', label: 'A' },
    OP: { bg: '#FF0420', label: 'OP' },
    SHIB: { bg: '#FFA409', label: 'S' },
    USDT: { bg: '#26A17B', label: '₮' },
    USDC: { bg: '#2775CA', label: '$' },
  };
  const s = styles[code] || { bg: '#3B4254', label: code.slice(0, 1) };
  const dims =
    size === 'xs'
      ? 'w-5 h-5 text-[11px]'
      : size === 'sm'
        ? 'w-7 h-7 text-[13px]'
        : 'w-8 h-8 text-[15px]';
  return (
    <span
      className={`${dims} rounded-full flex items-center justify-center font-bold shrink-0 border border-white/10 leading-none`}
      style={{ backgroundColor: s.bg, color: s.text || '#FFFFFF' }}
      aria-hidden="true"
    >
      {s.label}
    </span>
  );
};

export const MethodTileArtwork: React.FC<{ kind: 'dusupay' | 'payment_agent' | 'mpesa' }> = ({ kind }) => {
  if (kind === 'dusupay') {
    return (
      <div className="h-9 flex items-center justify-center select-none" aria-hidden="true">
        <span className="font-display font-extrabold text-[15px] tracking-tight">
          <span className="text-[#C026D3]">Dusu</span>
          <span className="text-[#FACC15]">Pay</span>
        </span>
      </div>
    );
  }
  if (kind === 'mpesa') {
    return (
      <div className="h-9 flex items-center justify-center relative select-none" aria-hidden="true">
        <span className="font-display font-extrabold text-[14px] tracking-tight text-[#65A30D]">M</span>
        <div className="w-3.5 h-6 rounded-[3px] bg-white border border-slate-300 mx-[1px] flex items-center justify-center relative -rotate-6">
          <span className="w-2.5 h-1.5 bg-[#DC2626] rounded-[1px]" />
        </div>
        <span className="font-display font-extrabold text-[14px] tracking-tight text-[#65A30D]">PESA</span>
      </div>
    );
  }
  return (
    <div className="h-9 flex items-center justify-center gap-1.5 select-none" aria-hidden="true">
      <div className="w-6 h-5 rounded bg-white text-[#111319] flex items-center justify-center text-[10px] font-black">
        $
      </div>
      <div className="text-left leading-[1.05] text-[9px] font-bold text-white">
        <div>Payment</div>
        <div>Agent</div>
      </div>
    </div>
  );
};

export const TradingViewBadge: React.FC<{ size?: 'sm' | 'md'; slanted?: boolean }> = ({ size = 'md', slanted = false }) => (
  <div
    className={`${
      size === 'sm'
        ? slanted
          ? 'w-[34px] h-[34px] rounded-[8px] px-[2px] py-[2px]'
          : 'w-8 h-8 rounded-lg'
        : slanted
          ? 'w-[40px] h-[40px] rounded-[10px] px-[3px] py-[3px]'
          : 'w-9 h-9 rounded-xl'
    } ${slanted ? '-skew-x-[8deg]' : ''} bg-[#090B0E] border border-white/10 text-white flex flex-col items-center justify-center shrink-0`}
    aria-hidden="true"
  >
    <span
      className={`font-display font-black leading-none tracking-tighter ${
        size === 'sm' ? (slanted ? 'text-[10.5px] italic' : 'text-[10px]') : slanted ? 'text-[12px] italic' : 'text-[11px]'
      }`}
    >
      TV
    </span>
    <span className={`text-slate-300 leading-none mt-[2px] ${size === 'sm' ? (slanted ? 'text-[4px]' : 'text-[4.5px]') : 'text-[5px]'}`}>
      TradingView
    </span>
  </div>
);

export const MoreDotsBadge: React.FC<{ size?: 'sm' | 'md'; slanted?: boolean }> = ({ size = 'md', slanted = false }) => {
  const cells = [
    '#FF444F', '#FF444F', '#FFFFFF',
    '#FFFFFF', '#FF444F', '#FF444F',
    '#FFFFFF', '#FFFFFF', '#FF444F',
  ];
  return (
    <div
      className={`${
        size === 'sm'
          ? slanted
            ? 'w-[34px] h-[34px] rounded-[8px] p-[5px]'
            : 'w-8 h-8 rounded-lg'
          : slanted
            ? 'w-[40px] h-[40px] rounded-[10px] p-[6px]'
            : 'w-9 h-9 rounded-xl'
      } ${slanted ? '-skew-x-[8deg]' : ''} bg-[#111318] flex items-center justify-center shrink-0`}
      aria-hidden="true"
    >
      <div className={`grid grid-cols-3 ${size === 'sm' ? 'gap-[2.5px]' : 'gap-[3px]'}`}>
        {cells.map((color, idx) => (
          <span
            key={idx}
            className={`${size === 'sm' ? 'w-[5px] h-[5px]' : 'w-[6px] h-[6px]'} rounded-[1.5px]`}
            style={{ backgroundColor: color }}
          />
        ))}
      </div>
    </div>
  );
};

export const AskAmyPill: React.FC<{ onClick: () => void }> = ({ onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[linear-gradient(90deg,#182730_0%,#182436_14%,#1C1A33_34%,#261B34_54%,#282223_74%,#282823_100%)] hover:brightness-110 text-[13px] font-bold tracking-tight transition-all cursor-pointer whitespace-nowrap shrink-0"
  >
    <svg viewBox="0 0 24 24" className="w-[18px] h-[18px] shrink-0" aria-hidden="true">
      <defs>
        <linearGradient id="ask-amy-main-star" x1="0%" y1="50%" x2="100%" y2="50%">
          <stop offset="0%" stopColor="#A4CBF8" />
          <stop offset="55%" stopColor="#C09CF0" />
          <stop offset="100%" stopColor="#E99FF3" />
        </linearGradient>
      </defs>
      {/* Large left sparkle */}
      <path
        d="M9.6 3.5L11.2 9.1L16.8 11.2L11.2 13.3L9.6 18.9L8 13.3L2.4 11.2L8 9.1L9.6 3.5Z"
        fill="url(#ask-amy-main-star)"
      />
      {/* Top-right small sparkle */}
      <path
        d="M18.4 2.2L19.2 4.8L21.8 5.6L19.2 6.4L18.4 9L17.6 6.4L15 5.6L17.6 4.8L18.4 2.2Z"
        fill="#FEDE9F"
      />
      {/* Bottom-right small sparkle */}
      <path
        d="M18.4 14.4L19.2 16.9L21.7 17.7L19.2 18.5L18.4 21L17.6 18.5L15.1 17.7L17.6 16.9L18.4 14.4Z"
        fill="#FDDD9E"
      />
    </svg>
    <span className="bg-[linear-gradient(90deg,#A9DDFA_0%,#9FABFB_22%,#CB9EEC_42%,#E99DF1_60%,#FEDD9F_82%,#FCE89D_100%)] bg-clip-text text-transparent font-bold leading-none">
      Ask Amy
    </span>
  </button>
);

export const SynthCandleBadge: React.FC<{ num: string; is1s?: boolean }> = ({ num, is1s = true }) => (
  <div className="relative w-10 h-9 flex items-end justify-center shrink-0 select-none" aria-hidden="true">
    <svg viewBox="0 0 36 28" className="w-8 h-7">
      <line x1="6" y1="7" x2="6" y2="25" stroke="#00B5C8" strokeWidth="1.5" />
      <rect x="4" y="11" width="4" height="8" rx="0.8" fill="#00B5C8" />
      <line x1="13" y1="5" x2="13" y2="23" stroke="#00B5C8" strokeWidth="1.5" />
      <rect x="11" y="9" width="4" height="9" rx="0.8" fill="#00B5C8" />
      <line x1="20" y1="9" x2="20" y2="26" stroke="#00B5C8" strokeWidth="1.5" />
      <rect x="18" y="12" width="4" height="8" rx="0.8" fill="#00B5C8" />
      <line x1="27" y1="6" x2="27" y2="22" stroke="#00B5C8" strokeWidth="1.5" />
      <rect x="25" y="10" width="4" height="7" rx="0.8" fill="#00B5C8" />
    </svg>
    <span className="absolute -top-0.5 left-0 px-1 py-[1px] rounded bg-[#232732] border border-white/10 text-[9px] font-bold text-white leading-none tabular-nums">
      {num}
    </span>
    {is1s && (
      <span className="absolute -top-0.5 right-0 px-1 py-[1px] rounded-full bg-[#FF444F] text-[8px] font-bold text-white leading-none">
        1s
      </span>
    )}
  </div>
);

export const BotInstrumentIcon: React.FC<{
  symbol?: string | null;
  size?: 'sm' | 'md';
}> = ({ symbol, size = 'sm' }) => {
  const s = String(symbol || '').toUpperCase().trim();
  const boxCls =
    size === 'sm'
      ? 'relative w-8 h-7 shrink-0 select-none flex items-end justify-center'
      : 'relative w-9 h-8 shrink-0 select-none flex items-end justify-center';
  const svgCls = size === 'sm' ? 'w-[28px] h-[25px]' : 'w-[32px] h-[28px]';
  const numCls =
    size === 'sm'
      ? 'absolute top-0 left-0 px-[3px] py-[1px] rounded-[2px] bg-[#343a40] text-[7px] font-extrabold text-white leading-none tabular-nums'
      : 'absolute -top-0.5 left-0 px-1 py-[1px] rounded-[2px] bg-[#343a40] text-[8px] font-extrabold text-white leading-none tabular-nums';

  // 1s Volatility Indices: exact SVG candlestick badge from trading_app_exact_interactive_replica.html
  const hzMatch = s.match(/^1HZ(\d+)V$/);
  if (hzMatch) {
    const label = hzMatch[1];
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 28 24" className={svgCls}>
          <rect x="0" y="1" width="16" height="8" rx="1.5" fill="#343a40" />
          <text
            x="8"
            y="6.8"
            fill="#ffffff"
            fontSize={label.length >= 3 ? '5.4' : '6'}
            fontWeight="700"
            textAnchor="middle"
            fontFamily="Arial, sans-serif"
          >
            {label}
          </text>
          <circle cx="22.5" cy="5" r="4" fill="#ef5260" />
          <text
            x="22.5"
            y="6.8"
            fill="#ffffff"
            fontSize="5"
            fontWeight="700"
            textAnchor="middle"
            fontFamily="Arial, sans-serif"
          >
            1s
          </text>
          <line x1="4" y1="11" x2="4" y2="21" stroke="#43a7ad" strokeWidth="1.2" />
          <rect x="2.5" y="13" width="3" height="5" fill="#43a7ad" />
          <line x1="10" y1="9" x2="10" y2="23" stroke="#43a7ad" strokeWidth="1.2" />
          <rect x="8.5" y="12" width="3" height="7" fill="#43a7ad" />
          <line x1="16" y1="12" x2="16" y2="22" stroke="#43a7ad" strokeWidth="1.2" />
          <rect x="14.5" y="14" width="3" height="5" fill="#43a7ad" />
          <line x1="22" y1="10" x2="22" y2="24" stroke="#43a7ad" strokeWidth="1.2" />
          <rect x="20.5" y="12" width="3" height="8" fill="#43a7ad" />
        </svg>
      </div>
    );
  }

  // Standard Volatility Indices: R_10 .. R_100 (same exact badge without 1s circle)
  const rMatch = s.match(/^R_(\d+)$/);
  if (rMatch) {
    const label = rMatch[1];
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 28 24" className={svgCls}>
          <rect x="0" y="1" width="16" height="8" rx="1.5" fill="#343a40" />
          <text
            x="8"
            y="6.8"
            fill="#ffffff"
            fontSize={label.length >= 3 ? '5.4' : '6'}
            fontWeight="700"
            textAnchor="middle"
            fontFamily="Arial, sans-serif"
          >
            {label}
          </text>
          <line x1="4" y1="11" x2="4" y2="21" stroke="#43a7ad" strokeWidth="1.2" />
          <rect x="2.5" y="13" width="3" height="5" fill="#43a7ad" />
          <line x1="10" y1="9" x2="10" y2="23" stroke="#43a7ad" strokeWidth="1.2" />
          <rect x="8.5" y="12" width="3" height="7" fill="#43a7ad" />
          <line x1="16" y1="12" x2="16" y2="22" stroke="#43a7ad" strokeWidth="1.2" />
          <rect x="14.5" y="14" width="3" height="5" fill="#43a7ad" />
          <line x1="22" y1="10" x2="22" y2="24" stroke="#43a7ad" strokeWidth="1.2" />
          <rect x="20.5" y="12" width="3" height="8" fill="#43a7ad" />
        </svg>
      </div>
    );
  }

  // Jump Indices: JD10 .. JD100
  const jdMatch = s.match(/^JD(\d+)$/);
  if (jdMatch) {
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 36 28" className={svgCls} fill="none">
          <path d="M4 22H10V16H16V10H22V14H28V7" stroke="#00B5C8" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="28" cy="7" r="2.2" fill="#FF444F" />
        </svg>
        <span className={numCls}>J{jdMatch[1]}</span>
      </div>
    );
  }

  // Boom Indices
  const boomMatch = s.match(/^BOOM(\d+)/);
  if (boomMatch) {
    const label = boomMatch[1] === '1000' ? '1K' : boomMatch[1];
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 36 28" className={svgCls} fill="none">
          <path d="M5 23L11 19L16 21L21 8L26 16L31 11" stroke="#00A878" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className={numCls}>B{label}</span>
      </div>
    );
  }

  // Crash Indices
  const crashMatch = s.match(/^CRASH(\d+)/);
  if (crashMatch) {
    const label = crashMatch[1] === '1000' ? '1K' : crashMatch[1];
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 36 28" className={svgCls} fill="none">
          <path d="M5 9L11 13L16 10L21 23L26 15L31 19" stroke="#FF444F" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className={numCls}>C{label}</span>
      </div>
    );
  }

  // Step / Range Break Indices
  if (s === 'STPIDX' || s === 'STPRNG' || s === 'RDBULL' || s === 'RDBEAR' || s === 'RB100' || s === 'RB200') {
    const label = s === 'STPIDX' || s === 'STPRNG' ? 'STP' : s === 'RDBULL' ? 'BULL' : s === 'RDBEAR' ? 'BEAR' : s;
    const stroke = s === 'RDBEAR' ? '#ed465b' : '#43a7ad';
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 36 28" className={svgCls} fill="none">
          <path
            d={s === 'RDBEAR' ? 'M4 9H12V14H20V19H30' : 'M4 21H12V16H20V11H30'}
            stroke={stroke}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className={numCls}>{label}</span>
      </div>
    );
  }

  // Metals / Commodities (Gold / Silver / Platinum / Palladium / Energy / Soft)
  if (s === 'FRXXAUUSD' || s === 'WLDXAU' || s === 'XAUUSD' || s === 'FRXXAGUSD' || s === 'WLDXAG' || s === 'XAGUSD' || s === 'FRXXPTUSD' || s === 'FRXXPDUSD') {
    const isSilver = s.includes('XAG');
    const lbl = s.includes('XAG') ? 'XAG' : s.includes('XPT') ? 'XPT' : s.includes('XPD') ? 'XPD' : 'XAU';
    return (
      <div className={boxCls} aria-hidden="true">
        <div
          className={`w-6 h-5 rounded-[4px] flex items-center justify-center text-[7.5px] font-black tracking-tight shadow-xs ${
            isSilver
              ? 'bg-gradient-to-br from-slate-200 to-slate-400 text-[#111319]'
              : 'bg-gradient-to-br from-[#FACC15] to-[#B45309] text-[#111319]'
          }`}
        >
          {lbl}
        </div>
      </div>
    );
  }

  if (['USOUSD', 'UKOUSD', 'NATGAS', 'COFFEEUSD', 'COCOAUSD', 'COTTONUSD', 'SUGARUSD'].includes(s)) {
    const lbl = s === 'NATGAS' ? 'GAS' : s.slice(0, 3);
    return (
      <div className={boxCls} aria-hidden="true">
        <div className="w-6 h-5 rounded-[4px] bg-[#343a40] text-[#FACC15] flex items-center justify-center text-[7px] font-extrabold leading-none">
          {lbl}
        </div>
      </div>
    );
  }

  // Basket Indices (WLDAUD, WLDEUR, WLDGBP, WLDUSD, WLDCMP)
  const wldMatch = s.match(/^WLD([A-Z]{3})$/);
  if (wldMatch) {
    return (
      <div className={boxCls} aria-hidden="true">
        <svg viewBox="0 0 36 28" className={svgCls} fill="none">
          <path d="M4 20L12 14L20 17L30 9" stroke="#43a7ad" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className={numCls}>{wldMatch[1]}</span>
      </div>
    );
  }

  // Cryptocurrencies (cryBTCUSD, cryETHUSD, etc.)
  const cryMatch = s.match(/^CRY([A-Z0-9]+?)USD$/);
  if (cryMatch) {
    return <CryptoCircleBadge code={cryMatch[1]} size={size === 'sm' ? 'xs' : 'sm'} />;
  }

  // Forex pairs (frxEURUSD, frxGBPUSD, etc.)
  const frxMatch = s.match(/^FRX([A-Z]{3})([A-Z]{3})$/);
  if (frxMatch) {
    return (
      <div className={boxCls} aria-hidden="true">
        <div className="w-6 h-5 rounded-[4px] bg-[#1E293B] border border-[#334155] flex items-center justify-center text-[7px] font-extrabold text-[#38BDF8] leading-none">
          {frxMatch[1].slice(0, 2)}/{frxMatch[2].slice(0, 2)}
        </div>
      </div>
    );
  }

  // Stock Indices & Stocks
  if (s.startsWith('OTC_') || ['AAPL', 'AMZN', 'TSLA', 'MSFT', 'BARC', 'BP', 'VOD', 'BMW', 'SIE', 'AIR'].includes(s)) {
    const codeMap: Record<string, string> = {
      OTC_DJI: 'US30',
      OTC_NDX: 'NDX',
      OTC_SPC: 'SPX',
      OTC_FTSE: 'UK',
      OTC_GDAXI: 'DE40',
      OTC_N225: 'JP',
      OTC_FCHI: 'FR40',
      OTC_AS51: 'AU200',
    };
    return (
      <div className={boxCls} aria-hidden="true">
        <div className="w-6 h-5 rounded-[4px] bg-[#232732] border border-white/10 flex items-center justify-center text-[7px] font-extrabold text-[#43a7ad] leading-none">
          {codeMap[s] || s.slice(0, 4)}
        </div>
      </div>
    );
  }

  // Neutral fallback icon when instrument symbol is unknown
  return (
    <div className={boxCls} aria-hidden="true">
      <svg viewBox="0 0 36 28" className={svgCls}>
        <line x1="7" y1="8" x2="7" y2="23" stroke="#94A3B8" strokeWidth="1.8" />
        <rect x="5" y="12" width="4" height="7" rx="0.7" fill="#94A3B8" />
        <line x1="15" y1="6" x2="15" y2="21" stroke="#94A3B8" strokeWidth="1.8" />
        <rect x="13" y="10" width="4" height="7" rx="0.7" fill="#94A3B8" />
        <line x1="23" y1="9" x2="23" y2="24" stroke="#94A3B8" strokeWidth="1.8" />
        <rect x="21" y="13" width="4" height="7" rx="0.7" fill="#94A3B8" />
      </svg>
    </div>
  );
};

export const CrashBoomGraphic: React.FC = () => {
  const uid = React.useId().replace(/:/g, '');
  return (
    <div className="relative w-[120px] h-[84px] shrink-0 select-none flex items-center justify-center" aria-hidden="true">
      {/* Upper-left back tile (rotate(-7)) */}
      <div
        className="absolute top-[5px] left-[6px] w-[52px] h-[52px] rounded-[10px] overflow-hidden shadow-[0_10px_20px_rgba(0,0,0,0.55)]"
        style={{
          transform: 'rotate(-7deg)',
          background: 'linear-gradient(145deg, #6B7280 0%, #262B34 52%, #11141A 100%)',
          border: '1px solid rgba(255,255,255,0.24)',
        }}
      >
        <div
          className="animate-promo-crash-shine pointer-events-none absolute -inset-6"
          style={{
            background: 'linear-gradient(90deg, rgba(255,255,255,0) 20%, rgba(255,255,255,0.88) 50%, rgba(255,255,255,0) 80%)',
          }}
        />
        <svg viewBox="0 0 52 52" className="relative z-10 w-full h-full">
          <defs>
            <filter id={`crash-glow-${uid}`} x="-25%" y="-25%" width="150%" height="150%">
              <feGaussianBlur stdDeviation="1.4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <polyline
            points="6,28 11,31 15,27 20,33 25,30 30,36 34,34 45,10"
            fill="none"
            stroke="rgba(255,255,255,0.86)"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <polyline
            points="6,28 11,31 15,27 20,33 25,30 30,36 34,34 45,10"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter={`url(#crash-glow-${uid})`}
            className="animate-promo-crash-glow"
          />
        </svg>
      </div>

      {/* Lower-right front tile (rotate(8)) */}
      <div
        className="absolute bottom-[4px] right-[4px] w-[52px] h-[52px] rounded-[10px] overflow-hidden shadow-[0_12px_24px_rgba(0,0,0,0.65)]"
        style={{
          transform: 'rotate(8deg)',
          background: 'linear-gradient(145deg, #F87171 0%, #DC2626 52%, #7F1D1D 100%)',
          border: '1px solid rgba(255,255,255,0.32)',
        }}
      >
        <div
          className="animate-promo-crash-shine pointer-events-none absolute -inset-6"
          style={{
            animationDelay: '0.28s',
            background: 'linear-gradient(90deg, rgba(255,255,255,0) 20%, rgba(255,255,255,0.88) 50%, rgba(255,255,255,0) 80%)',
          }}
        />
        <svg viewBox="0 0 52 52" className="relative z-10 w-full h-full">
          <defs>
            <filter id={`boom-glow-${uid}`} x="-25%" y="-25%" width="150%" height="150%">
              <feGaussianBlur stdDeviation="1.4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>
          <polyline
            points="6,27 12,23 16,25 22,19 27,21 33,15 38,17 44,41"
            fill="none"
            stroke="rgba(255,255,255,0.9)"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <polyline
            points="6,27 12,23 16,25 22,19 27,21 33,15 38,17 44,41"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter={`url(#boom-glow-${uid})`}
            className="animate-promo-crash-glow"
            style={{ animationDelay: '0.28s' }}
          />
        </svg>
      </div>
    </div>
  );
};

export const AntChartGraphic: React.FC = () => (
  <div className="relative w-[120px] h-[84px] shrink-0 select-none flex flex-col items-center justify-end pb-0.5" aria-hidden="true">
    {/* Tilted (8deg-12deg) orange pixel-art creature hovering above candles */}
    <div className="animate-promo-ant relative z-10 w-[50px] h-[34px] -mb-0.5 mr-3 drop-shadow-[0_6px_10px_rgba(0,0,0,0.5)]">
      <svg viewBox="0 0 64 44" className="w-full h-full" fill="none">
        {/* Top pixel ears/nubs */}
        <rect x="19" y="3" width="5" height="6" rx="1" fill="#C94E15" />
        <rect x="40" y="3" width="5" height="6" rx="1" fill="#C94E15" />
        {/* Side pixel arms */}
        <rect x="7" y="13" width="6" height="7" rx="1" fill="#C94E15" />
        <rect x="51" y="13" width="6" height="7" rx="1" fill="#C94E15" />
        {/* Main 3D pixel body */}
        <rect x="13" y="8" width="38" height="20" rx="2" fill="#E06224" />
        <rect x="14" y="8" width="36" height="4" rx="1.2" fill="#EE7B3F" />
        <rect x="46" y="10" width="5" height="18" rx="1.2" fill="#C94E15" />
        {/* Dark #14181F eyes */}
        <rect x="21" y="14" width="4" height="5" rx="0.8" fill="#14181F" />
        <rect x="39" y="14" width="4" height="5" rx="0.8" fill="#14181F" />
        {/* Four pixel legs */}
        <rect x="16" y="28" width="4.5" height="9" rx="0.8" fill="#C94E15" />
        <rect x="24" y="28" width="4.5" height="10" rx="0.8" fill="#E06224" />
        <rect x="35.5" y="28" width="4.5" height="10" rx="0.8" fill="#E06224" />
        <rect x="43.5" y="28" width="4.5" height="9" rx="0.8" fill="#C94E15" />
      </svg>
    </div>

    {/* Three 3D-styled vertical candlesticks with staggered vertical scale pulse */}
    <svg viewBox="0 0 108 42" className="w-[104px] h-[42px]" fill="none">
      {/* Candle 1 (Teal-Green) */}
      <g className="animate-promo-candle-a" style={{ transformBox: 'fill-box', transformOrigin: '50% 100%' }}>
        <line x1="18" y1="9" x2="18" y2="39" stroke="#0D9488" strokeWidth="2.4" strokeLinecap="round" />
        <rect x="9" y="15" width="14" height="17" rx="2" fill="#0D9488" />
        <rect x="20" y="15" width="5" height="17" rx="1.5" fill="#0F766E" />
        <rect x="9" y="14" width="16" height="4" rx="1.5" fill="#2DD4BF" />
      </g>

      {/* Candle 2 (Crimson taller) */}
      <g className="animate-promo-candle-b" style={{ transformBox: 'fill-box', transformOrigin: '50% 100%' }}>
        <line x1="54" y1="4" x2="54" y2="39" stroke="#DC2626" strokeWidth="2.4" strokeLinecap="round" />
        <rect x="44" y="10" width="15" height="24" rx="2" fill="#DC2626" />
        <rect x="56" y="10" width="5" height="24" rx="1.5" fill="#991B1B" />
        <rect x="44" y="9" width="17" height="4" rx="1.5" fill="#F87171" />
      </g>

      {/* Candle 3 (Teal-Green shorter) */}
      <g className="animate-promo-candle-c" style={{ transformBox: 'fill-box', transformOrigin: '50% 100%' }}>
        <line x1="88" y1="12" x2="88" y2="39" stroke="#0D9488" strokeWidth="2.4" strokeLinecap="round" />
        <rect x="79" y="17" width="14" height="14" rx="2" fill="#0D9488" />
        <rect x="90" y="17" width="5" height="14" rx="1.5" fill="#0F766E" />
        <rect x="79" y="16" width="16" height="4" rx="1.5" fill="#2DD4BF" />
      </g>
    </svg>
  </div>
);

export const DerivExchangeTagsGraphic: React.FC = () => {
  const uid = React.useId().replace(/:/g, '');
  const tags = [
    { symbol: '₿', x: 6, y: 12, scale: 1, delay: '0s', z: 40 },
    { symbol: '♦', x: 30, y: 15, scale: 0.94, delay: '-0.4s', z: 30 },
    { symbol: '₮', x: 52, y: 18, scale: 0.88, delay: '-0.85s', z: 20 },
    { symbol: '✕', x: 74, y: 20, scale: 0.82, delay: '-1.3s', z: 10 },
  ];

  return (
    <div className="relative w-[120px] h-[84px] shrink-0 select-none overflow-hidden" aria-hidden="true">
      {/* Subtle curved hanging wire */}
      <svg viewBox="0 0 120 84" className="absolute inset-0 w-full h-full pointer-events-none">
        <path
          d="M-6 10 Q 56 26 126 22"
          fill="none"
          stroke="rgba(255,255,255,0.22)"
          strokeWidth="1.2"
        />
      </svg>

      {tags.map((tag) => (
        <div
          key={tag.symbol}
          className="animate-promo-tag-swing absolute"
          style={{
            left: tag.x,
            top: tag.y,
            zIndex: tag.z,
            width: 38,
            height: 56,
            transformOrigin: '19px 3px',
            animationDelay: tag.delay,
          }}
        >
          <svg
            viewBox="0 0 38 56"
            className="w-full h-full overflow-visible drop-shadow-[0_6px_12px_rgba(0,0,0,0.45)]"
            style={{ transform: `scale(${tag.scale})`, transformOrigin: '19px 3px' }}
          >
            <defs>
              <linearGradient id={`tag-glass-${uid}-${tag.z}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="rgba(255,255,255,0.20)" />
                <stop offset="55%" stopColor="rgba(35,18,22,0.72)" />
                <stop offset="100%" stopColor="rgba(16,8,10,0.90)" />
              </linearGradient>
              <linearGradient id={`tag-cap-${uid}-${tag.z}`} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#FF8A90" />
                <stop offset="100%" stopColor="#D92D3A" />
              </linearGradient>
              <linearGradient id={`tag-coin-${uid}-${tag.z}`} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#FF6B73" />
                <stop offset="100%" stopColor="#B91C1C" />
              </linearGradient>
            </defs>

            {/* Translucent frosted glass tag body */}
            <rect
              x="0.5"
              y="0.5"
              width="37"
              height="55"
              rx="7"
              fill={`url(#tag-glass-${uid}-${tag.z})`}
              stroke="rgba(255,255,255,0.22)"
              strokeWidth="1"
            />

            {/* Glossy red header cap */}
            <path
              d="M1 7.5 A6.5 6.5 0 0 1 7.5 1 H30.5 A6.5 6.5 0 0 1 37 7.5 V14 H1 Z"
              fill={`url(#tag-cap-${uid}-${tag.z})`}
            />

            {/* Hanging eyelet ring & pin */}
            <circle cx="19" cy="4.2" r="2.2" fill="#1A090C" stroke="rgba(255,255,255,0.45)" strokeWidth="0.9" />
            <line x1="19" y1="-3" x2="19" y2="3.2" stroke="rgba(255,255,255,0.65)" strokeWidth="1.2" strokeLinecap="round" />

            {/* Circular red-rimmed coin medallion */}
            <circle
              cx="19"
              cy="34"
              r="11.5"
              fill={`url(#tag-coin-${uid}-${tag.z})`}
              stroke="rgba(255,255,255,0.34)"
              strokeWidth="1"
            />
            <text
              x="19"
              y="38.2"
              textAnchor="middle"
              fill="#FFFFFF"
              fontSize="12.5"
              fontWeight="800"
              fontFamily="system-ui, sans-serif"
            >
              {tag.symbol}
            </text>
          </svg>
        </div>
      ))}
    </div>
  );
};

export const TradingViewPairGraphic: React.FC = () => (
  <div
    className="relative w-[120px] h-[84px] shrink-0 select-none flex items-center justify-center"
    style={{ perspective: '420px' }}
    aria-hidden="true"
  >
    <div className="relative flex items-center justify-center" style={{ transformStyle: 'preserve-3d' }}>
      {/* Left Crimson 'd' Card */}
      <div
        className="animate-promo-tv-left w-[43px] h-[43px] rounded-[10px] border border-[#FCA5A5]/60 shadow-[0_8px_18px_rgba(185,28,28,0.45)] flex items-center justify-center"
        style={{
          background: 'linear-gradient(145deg, #EF4444 0%, #B91C1C 100%)',
          transformOrigin: 'calc(100% + 9px) center',
          transformStyle: 'preserve-3d',
          backfaceVisibility: 'hidden',
        }}
      >
        <span className="font-display font-black italic text-white text-[24px] leading-none select-none -translate-y-0.5">
          d
        </span>
      </div>

      {/* Central Metallic Silver Chain-Link Pivot */}
      <div className="relative z-20 -mx-[4px] flex items-center justify-center pointer-events-none">
        <svg viewBox="0 0 26 16" className="w-[24px] h-[14px] drop-shadow-[0_2px_4px_rgba(0,0,0,0.65)]" fill="none">
          <rect x="2" y="4" width="12" height="8" rx="4" stroke="#9CA3AF" strokeWidth="2.4" />
          <rect x="12" y="4" width="12" height="8" rx="4" stroke="#E5E7EB" strokeWidth="2.4" />
          <line x1="9" y1="8" x2="17" y2="8" stroke="#E5E7EB" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      </div>

      {/* Right Dark Slate TradingView Card */}
      <div
        className="animate-promo-tv-right w-[43px] h-[43px] rounded-[10px] border border-[#6B7280]/55 shadow-[0_8px_18px_rgba(0,0,0,0.65)] flex flex-col items-center justify-center"
        style={{
          background: 'linear-gradient(145deg, #181C24 0%, #080A0F 100%)',
          transformOrigin: '-9px center',
          transformStyle: 'preserve-3d',
          backfaceVisibility: 'hidden',
        }}
      >
        <svg viewBox="0 0 32 16" className="w-[24px] h-[12px]" fill="none">
          <path d="M2 3H10V6H7.2V13H4.8V6H2V3Z" fill="#FFFFFF" />
          <circle cx="13.2" cy="4.6" r="1.7" fill="#FFFFFF" />
          <path d="M16.5 13L21 3H23.8L19.3 13H16.5Z" fill="#FFFFFF" />
          <path d="M22.5 3H25.2L27.2 8.8L29.2 3H31.8L28.4 13H25.8L22.5 3Z" fill="#FFFFFF" />
        </svg>
        <span className="text-[5px] font-semibold text-[#D1D5DB] leading-none mt-1 tracking-tight">
          TradingView
        </span>
      </div>
    </div>
  </div>
);

interface MiniCandle {
  openY: number;
  closeY: number;
  highY: number;
  lowY: number;
  bull: boolean;
}

const INITIAL_AI_CANDLES: MiniCandle[] = [
  { openY: 36, closeY: 26, highY: 22, lowY: 41, bull: true },
  { openY: 27, closeY: 33, highY: 23, lowY: 38, bull: false },
  { openY: 33, closeY: 22, highY: 18, lowY: 36, bull: true },
  { openY: 24, closeY: 31, highY: 20, lowY: 36, bull: false },
  { openY: 30, closeY: 18, highY: 14, lowY: 34, bull: true },
];

export const AiAnalysisGraphic: React.FC = () => {
  const [candles, setCandles] = React.useState<MiniCandle[]>(INITIAL_AI_CANDLES);
  const stepRef = React.useRef(0);

  React.useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      stepRef.current += 1;
      const tick = stepRef.current;
      setCandles((prev) =>
        prev.map((c, idx) => {
          const wave = Math.sin(tick * 0.9 + idx * 1.25);
          const wave2 = Math.cos(tick * 0.65 + idx * 0.85);
          const center = 28 + wave * 6.5;
          const span = 5.5 + Math.abs(wave2) * 7.5;
          const bull = (tick + idx) % 3 === 0 ? !c.bull : wave2 >= -0.15;
          const openY = Math.max(15, Math.min(43, bull ? center + span * 0.5 : center - span * 0.5));
          const closeY = Math.max(14, Math.min(44, bull ? center - span * 0.5 : center + span * 0.5));
          const highY = Math.max(11, Math.min(openY, closeY) - (3 + Math.abs(wave) * 3));
          const lowY = Math.min(47, Math.max(openY, closeY) + (3 + Math.abs(wave2) * 3));
          return { openY, closeY, highY, lowY, bull };
        })
      );
    }, 650);
    return () => clearInterval(id);
  }, []);

  const candleXs = [15, 28, 41, 54, 67];
  const trendPoints = candles
    .map((c, idx) => `${candleXs[idx]},${((c.openY + c.closeY) / 2 - 2).toFixed(1)}`)
    .join(' ');
  const transitionStyle = { transition: 'all 580ms cubic-bezier(0.22, 1, 0.36, 1)' };

  return (
    <div className="relative w-[120px] h-[84px] shrink-0 select-none flex items-center justify-end pr-1" aria-hidden="true">
      {/* Left tilted (-7deg) red rounded-square 'd' tile */}
      <div
        className="relative z-10 w-[34px] h-[34px] rounded-[9px] -mr-2.5 translate-y-2 border border-[#FCA5A5]/50 shadow-[0_6px_14px_rgba(0,0,0,0.45)] flex items-center justify-center"
        style={{
          transform: 'rotate(-7deg)',
          background: 'linear-gradient(145deg, #F43F5E 0%, #DC2626 55%, #991B1B 100%)',
        }}
      >
        <span className="font-display font-black italic text-white text-[19px] leading-none -translate-y-0.5">
          d
        </span>
      </div>

      {/* Right 82x62px light chart card (#F8FAFC, rx=9) */}
      <div className="relative w-[82px] h-[62px] rounded-[9px] bg-[#F8FAFC] border border-white/80 shadow-[0_8px_18px_rgba(0,0,0,0.45)] overflow-hidden">
        <svg viewBox="0 0 82 62" className="w-full h-full">
          {/* Header skeleton bar + live dot */}
          <rect x="8" y="6" width="26" height="3.2" rx="1.6" fill="#CBD5E1" />
          <circle cx="72" cy="7.5" r="2.2" fill="#10B981" />

          {/* Subtle horizontal gridlines */}
          <line x1="7" y1="16" x2="75" y2="16" stroke="#E2E8F0" strokeWidth="0.8" />
          <line x1="7" y1="27" x2="75" y2="27" stroke="#E2E8F0" strokeWidth="0.8" />
          <line x1="7" y1="38" x2="75" y2="38" stroke="#E2E8F0" strokeWidth="0.8" />
          <line x1="7" y1="49" x2="75" y2="49" stroke="#E2E8F0" strokeWidth="0.8" />

          {/* 5 real-time moving candlesticks */}
          {candles.map((c, idx) => {
            const x = candleXs[idx];
            const color = c.bull ? '#10B981' : '#EF4444';
            const bodyTop = Math.min(c.openY, c.closeY);
            const bodyHeight = Math.max(3.5, Math.abs(c.closeY - c.openY));
            return (
              <g key={idx}>
                <line
                  x1={x}
                  y1={c.highY}
                  x2={x}
                  y2={c.lowY}
                  stroke={color}
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  style={transitionStyle}
                />
                <rect
                  x={x - 3}
                  y={bodyTop}
                  width="6"
                  height={bodyHeight}
                  rx="1.4"
                  fill={color}
                  style={transitionStyle}
                />
              </g>
            );
          })}

          {/* Overlaid #4F46E5 trend polyline */}
          <polyline
            points={trendPoints}
            fill="none"
            stroke="#4F46E5"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={transitionStyle}
          />
        </svg>
      </div>

      {/* Golden-amber (#F59E0B) ₿ coin badge in lower-right foreground */}
      <span
        className="absolute bottom-[3px] right-[0px] z-20 w-[24px] h-[24px] rounded-full bg-[#F59E0B] border-[1.5px] border-[#FEF3C7] text-white text-[12px] font-black flex items-center justify-center shadow-[0_4px_10px_rgba(0,0,0,0.45)]"
      >
        ₿
      </span>
    </div>
  );
};

export const TradeOnGoldGraphic: React.FC = () => (
  <div className="w-full h-40 bg-[#050608] relative overflow-hidden flex items-center justify-center" aria-hidden="true">
    <div className="relative flex flex-col items-center justify-end h-32">
      {/* Upper tilted gold bullion bar */}
      <div className="w-20 h-9 rounded-md bg-gradient-to-br from-[#FFF1A8] via-[#FACC15] to-[#B45309] border border-[#FEF08A]/70 shadow-[0_6px_22px_rgba(250,204,21,0.3)] -rotate-[26deg] translate-y-2.5 flex items-center justify-center">
        <div className="text-center leading-tight">
          <p className="text-[7px] font-extrabold text-[#78350F] tracking-wider uppercase">Gold</p>
          <p className="text-[6px] font-bold text-[#92400E]">999.9</p>
        </div>
      </div>
      {/* Lower horizontal gold bar */}
      <div className="w-24 h-7 rounded bg-gradient-to-r from-[#D97706] via-[#FACC15] to-[#B45309] border border-[#FDE047]/60 shadow-md" />
      {/* Metallic silver pedestal */}
      <div className="w-36 h-4 rounded-b-lg rounded-t-xs bg-gradient-to-r from-[#64748B] via-[#E2E8F0] to-[#475569] shadow-lg" />
    </div>
  </div>
);

export const AccumulatorCoinGraphic: React.FC = () => (
  <div className="w-full h-40 bg-gradient-to-b from-[#090B0E] via-[#111520] to-[#171B24] relative overflow-hidden flex items-center justify-center" aria-hidden="true">
    <svg viewBox="0 0 320 120" className="w-full h-full absolute inset-0" preserveAspectRatio="none">
      <path d="M0 95 C90 95, 110 38, 170 48 C230 58, 250 18, 320 18" stroke="#3B4B6B" strokeWidth="26" fill="none" opacity="0.45" />
    </svg>
    <div className="relative z-10 w-16 h-16 rounded-full bg-gradient-to-b from-[#F1F5F9] to-[#94A3B8] shadow-[0_10px_28px_rgba(0,0,0,0.65)] border-2 border-white flex items-center justify-center">
      <svg viewBox="0 0 36 36" className="w-9 h-9" fill="none">
        <line x1="7" y1="10" x2="29" y2="10" stroke="#00B5C8" strokeWidth="2.8" strokeLinecap="round" />
        <line x1="7" y1="26" x2="29" y2="26" stroke="#00B5C8" strokeWidth="2.8" strokeLinecap="round" />
        <path d="M8 19L13 15L19 21L28 14" stroke="#FF444F" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  </div>
);

export const TabExchangeIcon: React.FC<{ active: boolean }> = ({ active }) => (
  <span
    className={`w-[21px] h-[21px] rounded-[5px] flex items-center justify-center text-[7px] font-black tracking-tighter leading-none select-none ${
      active
        ? 'bg-[#FF444F] text-white'
        : 'border-[1.6px] border-current text-current'
    }`}
    aria-hidden="true"
  >
    DXN
  </span>
);

export const DxnCandlesGraphic: React.FC = () => (
  <div className="relative w-20 h-14 shrink-0 select-none flex items-center justify-center" aria-hidden="true">
    <svg viewBox="0 0 88 64" className="w-20 h-14">
      <line x1="16" y1="22" x2="16" y2="54" stroke="#FF444F" strokeWidth="2" strokeLinecap="round" />
      <rect x="11" y="28" width="10" height="18" rx="1.5" fill="#FF444F" />
      <line x1="32" y1="12" x2="32" y2="48" stroke="#E2E8F0" strokeWidth="2" strokeLinecap="round" />
      <rect x="27" y="18" width="10" height="19" rx="1.5" fill="#FFFFFF" />
      <line x1="48" y1="18" x2="48" y2="50" stroke="#FF444F" strokeWidth="2" strokeLinecap="round" />
      <rect x="43" y="22" width="10" height="16" rx="1.5" fill="#FF444F" />
      <line x1="64" y1="6" x2="64" y2="40" stroke="#E2E8F0" strokeWidth="2" strokeLinecap="round" />
      <rect x="59" y="11" width="10" height="17" rx="1.5" fill="#FFFFFF" />
      <rect x="55" y="39" width="18" height="16" rx="3" fill="#1E2028" stroke="#FF444F" strokeWidth="1.5" />
      <path d="M59 51L68 43M62 43H68V49" stroke="#FF444F" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </div>
);

type ContractSvgRenderer = (className: string) => React.ReactNode;

const renderPublicContractImg = (src: string, alt: string, extraClass = '') => (
  className: string
): React.ReactNode => (
  <img
    src={src}
    alt={alt}
    className={`${className} ${extraClass} object-contain select-none pointer-events-none`.trim()}
  />
);

const renderMatchesDiffersSvg: ContractSvgRenderer = renderPublicContractImg('/matches.svg', 'Matches/Differs');
const renderEvenOddSvg: ContractSvgRenderer = renderPublicContractImg('/even_odd.svg', 'Even/Odd');
const renderOverSvg: ContractSvgRenderer = renderPublicContractImg('/over_under.svg', 'Over');
const renderUnderSvg: ContractSvgRenderer = renderPublicContractImg('/over_under.svg', 'Under', 'scale-y-[-1]');
const renderHigherSvg: ContractSvgRenderer = renderPublicContractImg('/over_under.svg', 'Higher');
const renderLowerSvg: ContractSvgRenderer = renderPublicContractImg('/over_under.svg', 'Lower', 'scale-y-[-1]');
const renderRiseSvg: ContractSvgRenderer = renderPublicContractImg('/rising.svg', 'Rise');
const renderFallSvg: ContractSvgRenderer = renderPublicContractImg('/falling.svg', 'Fall');

const renderTouchSvg: ContractSvgRenderer = (className) => (
  <svg viewBox="0 0 120 120" className={className} fill="none" aria-hidden="true">
    <path d="M12 36 H108" stroke="#86acad" strokeWidth="8" strokeLinecap="round" />
    <path d="M22 92 L66 38 L96 64" stroke="#ed465b" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="66" cy="36" r="10" fill="#ed465b" />
  </svg>
);

const renderNoTouchSvg: ContractSvgRenderer = (className) => (
  <svg viewBox="0 0 120 120" className={className} fill="none" aria-hidden="true">
    <path d="M12 36 H108" stroke="#86acad" strokeWidth="8" strokeLinecap="round" />
    <path d="M22 92 L58 62 L98 84" stroke="#ed465b" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const renderAccuSvg: ContractSvgRenderer = (className) => (
  <svg viewBox="0 0 120 120" className={className} fill="none" aria-hidden="true">
    <path d="M14 28 H106" stroke="#86acad" strokeWidth="8" strokeLinecap="round" />
    <path d="M14 92 H106" stroke="#86acad" strokeWidth="8" strokeLinecap="round" />
    <path d="M22 68 L44 50 L68 72 L98 44" stroke="#ed465b" strokeWidth="9" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const CONTRACT_TYPE_SVG_MAP: Record<string, ContractSvgRenderer> = {
  RISE: renderRiseSvg,
  CALL: renderRiseSvg,
  CALLE: renderRiseSvg,
  BUY: renderRiseSvg,
  MULTUP: renderRiseSvg,
  ASIANU: renderRiseSvg,
  RESETCALL: renderRiseSvg,
  TICKHIGH: renderRiseSvg,
  RUNHIGH: renderRiseSvg,
  FALL: renderFallSvg,
  PUT: renderFallSvg,
  PUTE: renderFallSvg,
  SELL: renderFallSvg,
  MULTDOWN: renderFallSvg,
  ASIAND: renderFallSvg,
  RESETPUT: renderFallSvg,
  TICKLOW: renderFallSvg,
  RUNLOW: renderFallSvg,
  MATCHES: renderMatchesDiffersSvg,
  MATCH: renderMatchesDiffersSvg,
  DIGITMATCH: renderMatchesDiffersSvg,
  DIFFERS: renderMatchesDiffersSvg,
  DIFF: renderMatchesDiffersSvg,
  DIGITDIFF: renderMatchesDiffersSvg,
  EVEN: renderEvenOddSvg,
  DIGITEVEN: renderEvenOddSvg,
  ODD: renderEvenOddSvg,
  DIGITODD: renderEvenOddSvg,
  OVER: renderOverSvg,
  DIGITOVER: renderOverSvg,
  UNDER: renderUnderSvg,
  DIGITUNDER: renderUnderSvg,
  HIGHER: renderHigherSvg,
  LOWER: renderLowerSvg,
  TOUCH: renderTouchSvg,
  ONETOUCH: renderTouchSvg,
  NOTOUCH: renderNoTouchSvg,
  EXPIRYRANGE: renderAccuSvg,
  EXPIRYMISS: renderAccuSvg,
  ENDSIN: renderAccuSvg,
  ENDSOUT: renderAccuSvg,
  ACCU: renderAccuSvg,
};

export const BotContractTypeIcon: React.FC<{
  contractType?: string | null;
  side?: string | null;
  barrier?: string | number | null;
  className?: string;
}> = ({ contractType, side, barrier, className = 'w-4 h-4 shrink-0' }) => {
  const ct = String(contractType || '').toUpperCase().trim();
  const s = String(side || '').toUpperCase().trim();
  const ctToken = ct.split(/[\s(]+/)[0] || '';
  const sToken = s.split(/[\s(]+/)[0] || '';
  const rawKey = ctToken || sToken;
  const barrierStr = barrier !== undefined && barrier !== null ? String(barrier).trim() : '';
  const isPriceBarrier = /^[+-]\d+(\.\d+)?$/.test(barrierStr) || /^\d+\.\d+$/.test(barrierStr);

  let resolvedKey = rawKey;
  if (sToken === 'HIGHER' || ((rawKey === 'CALL' || rawKey === 'CALLE') && isPriceBarrier)) {
    resolvedKey = 'HIGHER';
  } else if (sToken === 'LOWER' || ((rawKey === 'PUT' || rawKey === 'PUTE') && isPriceBarrier)) {
    resolvedKey = 'LOWER';
  }

  const renderer = CONTRACT_TYPE_SVG_MAP[resolvedKey] || CONTRACT_TYPE_SVG_MAP[sToken];
  if (renderer) {
    return <>{renderer(className)}</>;
  }

  return (
    <svg viewBox="0 0 20 20" className={className} fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="6.5" stroke="#94A3B8" strokeWidth="1.8" />
      <line x1="6.8" y1="10" x2="13.2" y2="10" stroke="#94A3B8" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
};

export const TradeTypeCell: React.FC<{
  symbol?: string | null;
  contractType?: string | null;
  side?: string | null;
  barrier?: string | number | null;
  size?: 'sm' | 'md';
  iconClassName?: string;
}> = ({ symbol, contractType, side, barrier, size = 'sm', iconClassName = 'w-4 h-4 shrink-0' }) => (
  <div className="inline-flex items-center gap-2 shrink-0">
    <BotInstrumentIcon symbol={symbol} size={size} />
    <BotContractTypeIcon
      contractType={contractType}
      side={side}
      barrier={barrier}
      className={iconClassName}
    />
  </div>
);




