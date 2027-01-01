import type { Mt5OrderType, Mt5Side } from './utils/mt5Math';

export interface TerminalBroker {
  id: number;
  code: string;
  name: string;
  company: string;
  website: string;
}

export interface TerminalServer {
  id: number;
  broker_id: number | null;
  broker_code?: string;
  broker_name?: string;
  server_name: string;
  display_name: string;
  classification: 'real' | 'demo';
  region: string;
  margin_mode: string;
}

export interface TerminalAccount {
  id: number;
  userId: number;
  accountNumber: string;
  serverName: string;
  brokerCode: string;
  brokerName: string;
  holderName: string;
  classification: 'real' | 'demo';
  region: string;
  marginMode: string;
  currency: string;
  leverage: number;
  balance: number;
  credit: number;
  tradingEnabled: boolean;
  status: string;
  notificationsEnabled: boolean;
  hasPassword?: boolean;
}

export interface TerminalUser {
  id: number;
  email: string;
  fullName: string;
  role: string;
}

export interface TerminalInstrument {
  id: number;
  symbol: string;
  derivCode: string;
  category: string;
  description: string;
  digits: number;
  contractSize: number;
  tickSize: number;
  pipSize: number;
  spreadPoints: number;
  minVolume: number;
  maxVolume: number;
  volumeStep: number;
  marginRate: number | null;
  baseCurrency: string;
  quoteCurrency: string;
  tradeMode: 'full' | 'close_only' | 'disabled';
  isActive: boolean;
}

export interface TerminalQuote {
  symbol: string;
  derivCode: string;
  bid: number;
  ask: number;
  mid: number;
  spreadPoints: number;
  changePts: number;
  changePct: number;
  high: number;
  low: number;
  digits: number;
  timestamp: number;
  source?: string;
  closed?: boolean;
}

export interface TerminalCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TerminalPosition {
  id: number;
  ticketNumber: string;
  accountId: number;
  symbol: string;
  side: Mt5Side;
  volume: number;
  openPrice: number;
  currentPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  swap: number;
  commission: number;
  profit: number;
  margin: number;
  digits: number;
  volumeStep: number;
  comment: string;
  openedAt: string;
}

export interface TerminalOrder {
  id: number;
  ticketNumber: string;
  accountId: number;
  symbol: string;
  side: Mt5Side;
  type: Mt5OrderType;
  volume: number;
  requestedPrice: number | null;
  limitPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  deviation: number;
  comment: string;
  status: string;
  filledPrice: number | null;
  digits: number;
  volumeStep: number;
  createdAt: string;
}

export interface TerminalMetrics {
  balance: number;
  credit: number;
  floatingPnl: number;
  equity: number;
  margin: number;
  freeMargin: number;
  marginLevelPct: number;
}

export interface IndicatorConfig {
  id: string;
  type: 'SMA' | 'EMA' | 'BB' | 'RSI' | 'MACD';
  period: number;
  color: string;
  stdDev?: number;
  fast?: number;
  slow?: number;
  signal?: number;
}

export interface TerminalPreferences {
  watchlist: string[];
  defaultLot: number;
  quoteMode: 'simple' | 'advanced';
  timeframe: string;
  indicators: IndicatorConfig[];
  consentAcceptedAt: string | null;
}

export type TerminalView =
  | 'quotes'
  | 'charts'
  | 'trade'
  | 'history'
  | 'messages'
  | 'accounts'
  | 'mailbox'
  | 'news'
  | 'calendar'
  | 'journal'
  | 'settings'
  | 'certificates'
  | 'algo'
  | 'about'
  | 'guide'
  | 'login';
