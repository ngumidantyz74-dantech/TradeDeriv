import React from 'react';

interface LogoProps {
  variant?: 'light' | 'dark';
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  appName?: string;
  onClick?: () => void;
  className?: string;
}

export const DerivWordmark: React.FC<{ className?: string; fill?: string }> = ({
  className = 'h-[18px] w-auto',
  fill = 'currentColor',
}) => (
  <svg
    viewBox="0 0 235 78"
    className={`inline-block shrink-0 ${className}`}
    fill={fill}
    xmlns="http://www.w3.org/2000/svg"
    role="img"
    aria-label="deriv"
  >
    <path
      fillRule="evenodd"
      d="M47.5 2.3L46.8 4.8Q46.0 7.3 43.0 24.3L42.0 25.0L35.0 25.0Q28.0 25.0 25.0 25.5Q22.0 26.0 19.5 27.0Q17.0 28.0 14.5 29.7Q12.0 31.3 9.0 34.3Q6.0 37.3 4.3 40.8Q2.5 44.3 1.8 46.8Q1.0 49.3 0.0 60.3L1.3 64.3Q2.7 68.3 5.3 71.3Q8.0 74.3 15.0 77.3L24.5 77.5Q34.0 77.7 36.0 77.2Q38.0 76.7 40.0 75.7Q42.0 74.7 44.5 72.5Q47.0 70.3 48.8 67.3Q50.5 64.3 51.3 61.8Q52.0 59.3 56.5 33.8Q61.0 8.3 62.3 0.3L60.7 0.3Q59.0 0.3 47.5 2.3ZM40.3 39.3L38.7 49.3Q37.0 59.3 36.5 60.3Q36.0 61.3 32.0 63.7L21.0 63.3L18.8 61.8Q16.7 60.3 16.0 58.8Q15.3 57.3 15.4 54.3Q15.5 51.3 16.3 48.8Q17.0 46.3 18.5 44.3Q20.0 42.3 22.0 41.2Q24.0 40.0 25.5 39.7Q27.0 39.3 40.3 39.3Z"
    />
    <path
      fillRule="evenodd"
      d="M72.0 77.3L100.0 77.8L101.0 77.3L103.0 64.0L80.0 63.8L78.5 63.1Q77.0 62.3 76.2 60.8Q75.3 59.3 75.3 57.3L76.0 56.8L111.0 56.8L112.0 55.3L113.0 49.3Q114.0 43.3 113.7 39.8Q113.3 36.3 111.7 33.3Q110.0 30.3 108.5 29.1Q107.0 27.8 105.0 26.8Q103.0 25.8 100.0 25.4Q97.0 25.0 90.5 25.2Q84.0 25.3 80.5 26.2Q77.0 27.0 74.0 29.0Q71.0 31.0 68.0 34.7Q65.0 38.3 64.0 40.8Q63.0 43.3 61.8 50.3Q60.5 57.3 60.6 61.3Q60.7 65.3 62.3 68.8Q64.0 72.3 65.5 73.6Q67.0 74.8 72.0 77.3ZM99.0 44.3L78.0 44.7L78.0 43.5Q78.0 42.3 79.0 40.8Q80.0 39.3 82.0 38.3Q84.0 37.3 88.5 37.2Q93.0 37.0 94.5 37.3Q96.0 37.7 97.2 38.5Q98.3 39.3 98.8 40.3Q99.3 41.3 99.0 44.3Z"
    />
    <path d="M125.0 29.3L116.5 76.3L117.0 77.8L130.0 77.8L131.0 77.3L137.7 38.3L139.3 37.8Q141.0 37.3 154.0 38.3L156.0 26.3L152.5 25.7Q149.0 25.0 143.0 25.2Q137.0 25.3 134.5 25.7Q132.0 26.0 129.0 27.0Q126.0 28.0 125.0 29.3Z" />
    <path d="M164.0 26.0L178.0 26.0L169.1 77.6L155.0 77.6Z" />
    <path d="M184.4 25.8L198.4 25.8L204.2 59.3L220.4 25.8L234.7 25.8L207.4 77.6L193.2 77.6Z" />
  </svg>
);

export const TradeDerivLogo: React.FC<LogoProps> = ({
  variant = 'light',
  size = 'md',
  showWordmark = true,
  appName = 'deriv',
  onClick,
  className = '',
}) => {
  const iconDim = size === 'sm' ? 28 : size === 'lg' ? 40 : 34;
  const wordHeight = size === 'sm' ? 'h-[16px]' : size === 'lg' ? 'h-[24px]' : 'h-[20px]';
  const textSize = size === 'sm' ? 'text-lg' : size === 'lg' ? 'text-2xl' : 'text-xl';
  const wordColor = variant === 'dark' ? 'text-white' : 'text-[#0E1117] dark:text-white';
  const normalized = (appName || 'deriv').trim();
  const isDeriv = normalized.toLowerCase() === 'deriv';

  return (
    <div
      onClick={onClick}
      className={`inline-flex items-center gap-2.5 select-none shrink-0 ${onClick ? 'cursor-pointer' : ''} ${className}`}
    >
      <svg
        width={iconDim}
        height={iconDim}
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <circle cx="32" cy="32" r="32" fill="#FF444F" />
        <path
          d="M38.6 15.5L35.4 30.2C34 28.9 31.9 28.1 29.4 28.1C22.9 28.1 17.8 33.4 16.5 40.2C15.1 47.4 19.6 52.3 26.5 52.3C29.6 52.3 32.1 51.3 34.1 49.4L33.6 51.7H40.3L47.8 15.5H38.6ZM28.8 46.1C25.3 46.1 23.2 43.7 23.9 40.2C24.6 36.7 27.4 34.3 30.9 34.3C34.4 34.3 36.5 36.7 35.8 40.2C35.1 43.7 32.3 46.1 28.8 46.1Z"
          fill="#FFFFFF"
        />
      </svg>

      {showWordmark &&
        (isDeriv ? (
          <DerivWordmark className={`${wordHeight} w-auto ${wordColor}`} />
        ) : (
          <span className={`font-display font-bold italic tracking-tight lowercase whitespace-nowrap ${textSize} ${wordColor}`}>
            {normalized}
          </span>
        ))}
    </div>
  );
};
