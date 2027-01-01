export type Mt5Tab = 'quotes' | 'charts' | 'trade' | 'history' | 'messages';

export type Mt5Timeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1' | 'W1' | 'MN';

export type Mt5OrderType =
  | 'MARKET'
  | 'BUY_LIMIT'
  | 'SELL_LIMIT'
  | 'BUY_STOP'
  | 'SELL_STOP'
  | 'BUY_STOP_LIMIT'
  | 'SELL_STOP_LIMIT';

export interface Mt5Server {
  serverCode: string;
  serverName: string;
  brokerCode: string;
  accountMode: 'demo' | 'real';
  region: string;
  accessServer: string;
  isMaintenance: boolean;
  isDefault: boolean;
}

export interface Mt5Broker {
  brokerCode: string;
  brokerName: string;
  legalEntity: string;
  description: string;
  isActive: boolean;
  servers: Mt5Server[];
}

export interface Mt5Instrument {
  symbol: string;
  displayName: string;
  category: string;
  assetClass: string;
  digits: number;
  pipSize: number;
  contractSize: number;
  tickSize: number;
  tickValue: number;
  baseCurrency: string;
  quoteCurrency: string;
  minVolume: number;
  maxVolume: number;
  volumeStep: number;
  defaultSpreadPoints: number;
  marginRate: number;
  leverageMax: number;
  isTradable: boolean;
  badgeCode?: 'S' | 'B' | 'C' | 'V';
}

export interface Mt5Quote {
  symbol: string;
  bid: number;
  ask: number;
  quote: number;
  low?: number;
  high?: number;
  open?: number;
  epoch: number;
  pipSize?: number;
  source?: string;
}

export interface Mt5Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface Mt5User {
  id: number;
  email: string;
  fullName: string;
  role: string;
}

export interface Mt5Account {
  id: number;
  metat5AccountRef: string;
  userId: number;
  externalLoginId?: string;
  mt5Login: string;
  mt5Server: string;
  mt5BrokerName: string;
  mt5Group: string;
  mt5AccessServer: string;
  accountType: string;
  walletBucket: string;
  currency: string;
  isVirtual: boolean;
  leverage: number;
  status: string;
  balance: number;
  allocatedBalance: number;
  reservedMargin: number;
  availableMargin: number;
  equity: number;
  floatingPnl: number;
  marginLevelPct: number | null;
  accountEventSeq?: number;
}

export interface Mt5Position {
  positionUid: string;
  accountRef?: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  volume: number;
  entryPrice: number;
  currentPrice: number;
  sl: number | null;
  tp: number | null;
  swap: number;
  commission: number;
  marginUsed: number;
  floatingPnl: number;
  realizedPnl?: number;
  status: 'open' | 'closed';
  openedAt: string;
  closedAt?: string | null;
  closePrice?: number | null;
  comment?: string;
}

export interface Mt5Order {
  orderUid: string;
  accountRef?: string;
  symbol: string;
  orderType: Mt5OrderType | string;
  side: 'BUY' | 'SELL';
  volume: number;
  requestedPrice?: number | null;
  triggerPrice?: number | null;
  limitPrice?: number | null;
  fillPrice?: number | null;
  sl: number | null;
  tp: number | null;
  status: string;
  comment?: string;
  createdAt: string;
  filledAt?: string | null;
  cancelledAt?: string | null;
}

export interface Mt5Deal {
  dealUid: string;
  orderUid?: string | null;
  positionUid?: string | null;
  symbol: string;
  side: 'BUY' | 'SELL';
  dealType?: string;
  volume: number;
  price: number;
  grossPnl: number;
  commission: number;
  swap: number;
  netPnl: number;
  createdAt: string;
}

export interface Mt5Snapshot {
  account: Mt5Account;
  positions: Mt5Position[];
  orders: Mt5Order[];
  deals?: Mt5Deal[];
  summary?: {
    balance: number;
    equity: number;
    margin: number;
    freeMargin: number;
    marginLevelPct: number | null;
    floatingPnl: number;
    openPositionsCount: number;
    pendingOrdersCount: number;
  };
}

export interface Mt5Message {
  id: number;
  message_uid: string;
  sender: string;
  category: string;
  subject: string;
  body: string;
  priority: 'normal' | 'important' | 'urgent' | string;
  created_at: string;
  is_read: boolean;
}

export interface Mt5JournalLog {
  id: number;
  level: 'info' | 'warn' | 'error' | string;
  source: string;
  message: string;
  metat5_account_ref?: string | null;
  created_at: string;
}

export interface Mt5StreamInfo {
  token: string;
  wsPath?: string;
  expiresAt?: string;
}

export type Mt5IndicatorKind = 'SMA' | 'EMA' | 'BB' | 'RSI';

export interface Mt5IndicatorConfig {
  id: string;
  kind: Mt5IndicatorKind;
  period: number;
  deviation?: number;
  color: string;
  enabled: boolean;
}
