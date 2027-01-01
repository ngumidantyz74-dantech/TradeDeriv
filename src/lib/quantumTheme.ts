export type QuantumUiThemeId =
  | 'obsidian'
  | 'midnight-cyan'
  | 'emerald-desk'
  | 'amber-terminal'
  | 'slate-pro'
  | 'crimson-pulse';

export type QuantumUiAlignment = 'left' | 'right' | 'center' | 'split' | 'top-nav';
export type QuantumUiDensity = 'compact' | 'standard' | 'spacious';
export type QuantumUiPanelOrder = 'scanner-first' | 'chart-first' | 'telemetry-first';

export interface QuantumUiConfig {
  theme: QuantumUiThemeId;
  alignment: QuantumUiAlignment;
  accent: string;
  density: QuantumUiDensity;
  panelOrder: QuantumUiPanelOrder;
}

export const DEFAULT_QUANTUM_UI_CONFIG: QuantumUiConfig = {
  theme: 'obsidian',
  alignment: 'left',
  accent: '#10B981',
  density: 'standard',
  panelOrder: 'scanner-first',
};

export interface QuantumThemePalette {
  id: QuantumUiThemeId;
  label: string;
  description: string;
  pageBg: string;
  headerBg: string;
  headerBorder: string;
  surfaceBg: string;
  surfaceBorder: string;
  sidebarBg: string;
  textPrimary: string;
  textMuted: string;
  scannerBg: string;
  scannerBorder: string;
  isDark: boolean;
  defaultAccent: string;
  beamGradient: string;
}

export const QUANTUM_THEMES: Record<QuantumUiThemeId, QuantumThemePalette> = {
  obsidian: {
    id: 'obsidian',
    label: 'Obsidian Light',
    description: 'Clean slate shell with deep obsidian scanner core.',
    pageBg: '#F3F5F9',
    headerBg: '#FFFFFF',
    headerBorder: '#E2E8F0',
    surfaceBg: '#FFFFFF',
    surfaceBorder: '#E2E8F0',
    sidebarBg: '#FFFFFF',
    textPrimary: '#0F172A',
    textMuted: '#64748B',
    scannerBg: '#0F172A',
    scannerBorder: '#1E293B',
    isDark: false,
    defaultAccent: '#10B981',
    beamGradient: 'linear-gradient(90deg, #10B981, #38BDF8, #E11D48)',
  },
  'midnight-cyan': {
    id: 'midnight-cyan',
    label: 'Midnight Cyan',
    description: 'Deep navy cockpit with electric cyan accents.',
    pageBg: '#07111F',
    headerBg: '#0B172A',
    headerBorder: '#1A2D4A',
    surfaceBg: '#0E1C33',
    surfaceBorder: '#1E3454',
    sidebarBg: '#0B172A',
    textPrimary: '#E2E8F0',
    textMuted: '#94A3B8',
    scannerBg: '#060E1A',
    scannerBorder: '#164E63',
    isDark: true,
    defaultAccent: '#06B6D4',
    beamGradient: 'linear-gradient(90deg, #06B6D4, #3B82F6, #22D3EE)',
  },
  'emerald-desk': {
    id: 'emerald-desk',
    label: 'Emerald Desk',
    description: 'Institutional forest-dark workspace with mint highlights.',
    pageBg: '#071512',
    headerBg: '#0B1F1B',
    headerBorder: '#173A32',
    surfaceBg: '#0D2520',
    surfaceBorder: '#1E4A40',
    sidebarBg: '#0B1F1B',
    textPrimary: '#ECFDF5',
    textMuted: '#99BEB4',
    scannerBg: '#05110E',
    scannerBorder: '#065F46',
    isDark: true,
    defaultAccent: '#10B981',
    beamGradient: 'linear-gradient(90deg, #10B981, #34D399, #0EA5E9)',
  },
  'amber-terminal': {
    id: 'amber-terminal',
    label: 'Amber Terminal',
    description: 'Warm charcoal quant desk with gold-amber telemetry.',
    pageBg: '#12100C',
    headerBg: '#1B1712',
    headerBorder: '#332B1E',
    surfaceBg: '#1F1A14',
    surfaceBorder: '#3D3324',
    sidebarBg: '#1B1712',
    textPrimary: '#FEF3C7',
    textMuted: '#B8A88A',
    scannerBg: '#0F0D09',
    scannerBorder: '#92400E',
    isDark: true,
    defaultAccent: '#F59E0B',
    beamGradient: 'linear-gradient(90deg, #F59E0B, #FBBF24, #EA580C)',
  },
  'slate-pro': {
    id: 'slate-pro',
    label: 'Slate Pro',
    description: 'Neutral cool-light executive workspace with indigo accents.',
    pageBg: '#EEF2F7',
    headerBg: '#F8FAFC',
    headerBorder: '#CBD5E1',
    surfaceBg: '#FFFFFF',
    surfaceBorder: '#CBD5E1',
    sidebarBg: '#F1F5F9',
    textPrimary: '#0F172A',
    textMuted: '#475569',
    scannerBg: '#1E293B',
    scannerBorder: '#334155',
    isDark: false,
    defaultAccent: '#6366F1',
    beamGradient: 'linear-gradient(90deg, #6366F1, #8B5CF6, #0EA5E9)',
  },
  'crimson-pulse': {
    id: 'crimson-pulse',
    label: 'Crimson Pulse',
    description: 'High-contrast graphite deck with crisp crimson accents.',
    pageBg: '#130D10',
    headerBg: '#1C1318',
    headerBorder: '#3B232E',
    surfaceBg: '#22171D',
    surfaceBorder: '#472836',
    sidebarBg: '#1C1318',
    textPrimary: '#FFF1F2',
    textMuted: '#C4A1AF',
    scannerBg: '#0D080B',
    scannerBorder: '#881337',
    isDark: true,
    defaultAccent: '#FF444F',
    beamGradient: 'linear-gradient(90deg, #FF444F, #F43F5E, #FB7185)',
  },
};

export const QUANTUM_ALIGNMENT_OPTIONS: Array<{
  id: QuantumUiAlignment;
  label: string;
  description: string;
}> = [
  { id: 'left', label: 'Left Sidebar', description: 'Classic navigation anchored left.' },
  { id: 'right', label: 'Right Sidebar', description: 'Mirrored layout with navigation right.' },
  { id: 'top-nav', label: 'Top Bar', description: 'Horizontal navigation strip for wide stage.' },
  { id: 'center', label: 'Centered Focus', description: 'Balanced centered cockpit with max focus width.' },
  { id: 'split', label: 'Split Desk', description: 'Compact rail with widened side-by-side layout.' },
];

export const QUANTUM_DENSITY_OPTIONS: Array<{
  id: QuantumUiDensity;
  label: string;
}> = [
  { id: 'compact', label: 'Compact' },
  { id: 'standard', label: 'Standard' },
  { id: 'spacious', label: 'Spacious' },
];

export const QUANTUM_PANEL_ORDER_OPTIONS: Array<{
  id: QuantumUiPanelOrder;
  label: string;
}> = [
  { id: 'scanner-first', label: 'Scanner First' },
  { id: 'chart-first', label: 'Chart First' },
  { id: 'telemetry-first', label: 'Telemetry First' },
];

export const QUANTUM_ACCENT_SWATCHES = [
  '#10B981',
  '#06B6D4',
  '#3B82F6',
  '#6366F1',
  '#F59E0B',
  '#FF444F',
  '#EC4899',
  '#14B8A6',
] as const;

export const QUANTUM_APPEARANCE_PRESETS: Array<{
  label: string;
  config: QuantumUiConfig;
}> = [
  {
    label: 'Classic Desk',
    config: { theme: 'obsidian', alignment: 'left', accent: '#10B981', density: 'standard', panelOrder: 'scanner-first' },
  },
  {
    label: 'Navy Radar',
    config: { theme: 'midnight-cyan', alignment: 'right', accent: '#06B6D4', density: 'compact', panelOrder: 'chart-first' },
  },
  {
    label: 'Mint Top-Nav',
    config: { theme: 'emerald-desk', alignment: 'top-nav', accent: '#10B981', density: 'standard', panelOrder: 'telemetry-first' },
  },
  {
    label: 'Gold Focus',
    config: { theme: 'amber-terminal', alignment: 'center', accent: '#F59E0B', density: 'spacious', panelOrder: 'scanner-first' },
  },
  {
    label: 'Indigo Split',
    config: { theme: 'slate-pro', alignment: 'split', accent: '#6366F1', density: 'compact', panelOrder: 'chart-first' },
  },
  {
    label: 'Crimson Mirror',
    config: { theme: 'crimson-pulse', alignment: 'right', accent: '#FF444F', density: 'standard', panelOrder: 'telemetry-first' },
  },
];

export function normalizeQuantumUiConfig(raw: Partial<QuantumUiConfig> | null | undefined): QuantumUiConfig {
  const theme = raw?.theme && raw.theme in QUANTUM_THEMES ? raw.theme : DEFAULT_QUANTUM_UI_CONFIG.theme;
  const alignment: QuantumUiAlignment =
    raw?.alignment && ['left', 'right', 'center', 'split', 'top-nav'].includes(raw.alignment)
      ? raw.alignment
      : DEFAULT_QUANTUM_UI_CONFIG.alignment;
  const accent =
    typeof raw?.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.accent.trim())
      ? raw.accent.trim().toUpperCase()
      : QUANTUM_THEMES[theme].defaultAccent;
  const density: QuantumUiDensity =
    raw?.density && ['compact', 'standard', 'spacious'].includes(raw.density)
      ? raw.density
      : DEFAULT_QUANTUM_UI_CONFIG.density;
  const panelOrder: QuantumUiPanelOrder =
    raw?.panelOrder && ['scanner-first', 'chart-first', 'telemetry-first'].includes(raw.panelOrder)
      ? raw.panelOrder
      : DEFAULT_QUANTUM_UI_CONFIG.panelOrder;
  return { theme, alignment, accent, density, panelOrder };
}
