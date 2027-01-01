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
  panelInsetBg: string;
  panelInsetBorder: string;
  controlBg: string;
  controlBorder: string;
  controlHoverBg: string;
  mutedBg: string;
  mutedBorder: string;
  dividerColor: string;
  secondaryAccent: string;
  highlightColor: string;
  dangerBg: string;
  dangerBorder: string;
  dangerText: string;
  successBg: string;
  successText: string;
  infoBg: string;
  infoText: string;
  chartBg: string;
  chartGrid: string;
  chartText: string;
  chartBorder: string;
  overlayBg: string;
  toggleOffBg: string;
  ringTrack: string;
  shadowCss: string;
  isDark: boolean;
  defaultAccent: string;
  beamGradient: string;
}

export const QUANTUM_THEMES: Record<QuantumUiThemeId, QuantumThemePalette> = {
  obsidian: {
    id: 'obsidian',
    label: 'Daylight Clean',
    description: 'Cohesive crisp light workspace across all bars, cards, buttons, and charts.',
    pageBg: '#F1F5F9',
    headerBg: '#FFFFFF',
    headerBorder: '#E2E8F0',
    surfaceBg: '#FFFFFF',
    surfaceBorder: '#E2E8F0',
    sidebarBg: '#FFFFFF',
    textPrimary: '#0F172A',
    textMuted: '#64748B',
    scannerBg: '#FFFFFF',
    scannerBorder: '#CBD5E1',
    panelInsetBg: '#F8FAFC',
    panelInsetBorder: '#E2E8F0',
    controlBg: '#F1F5F9',
    controlBorder: '#CBD5E1',
    controlHoverBg: '#E2E8F0',
    mutedBg: '#F8FAFC',
    mutedBorder: '#E2E8F0',
    dividerColor: '#E2E8F0',
    secondaryAccent: '#0284C7',
    highlightColor: '#D97706',
    dangerBg: '#FFF1F2',
    dangerBorder: '#FECDD3',
    dangerText: '#BE123C',
    successBg: '#ECFDF5',
    successText: '#047857',
    infoBg: '#EFF6FF',
    infoText: '#0369A1',
    chartBg: '#FFFFFF',
    chartGrid: '#E2E8F0',
    chartText: '#475569',
    chartBorder: '#CBD5E1',
    overlayBg: 'rgba(241,245,249,0.72)',
    toggleOffBg: '#CBD5E1',
    ringTrack: '#E2E8F0',
    shadowCss: '0 8px 28px rgba(15,23,42,0.06)',
    isDark: false,
    defaultAccent: '#10B981',
    beamGradient: 'linear-gradient(90deg, #10B981, #0EA5E9, #E11D48)',
  },
  'midnight-cyan': {
    id: 'midnight-cyan',
    label: 'Midnight Cyan',
    description: 'Deep navy cockpit with electric cyan accents across every panel.',
    pageBg: '#07111F',
    headerBg: '#0B172A',
    headerBorder: '#1A2D4A',
    surfaceBg: '#0E1C33',
    surfaceBorder: '#1E3454',
    sidebarBg: '#0B172A',
    textPrimary: '#E2E8F0',
    textMuted: '#94A3B8',
    scannerBg: '#0B172A',
    scannerBorder: '#1A3A5A',
    panelInsetBg: '#071222',
    panelInsetBorder: '#1A2D4A',
    controlBg: '#12243F',
    controlBorder: '#213D66',
    controlHoverBg: '#193255',
    mutedBg: '#091527',
    mutedBorder: '#1A2D4A',
    dividerColor: '#1A2D4A',
    secondaryAccent: '#22D3EE',
    highlightColor: '#38BDF8',
    dangerBg: 'rgba(225,29,72,0.16)',
    dangerBorder: 'rgba(244,63,94,0.42)',
    dangerText: '#FDA4AF',
    successBg: 'rgba(16,185,129,0.16)',
    successText: '#34D399',
    infoBg: 'rgba(6,182,212,0.16)',
    infoText: '#22D3EE',
    chartBg: '#071222',
    chartGrid: '#162842',
    chartText: '#94A3B8',
    chartBorder: '#1E3454',
    overlayBg: 'rgba(3,9,18,0.78)',
    toggleOffBg: '#233856',
    ringTrack: '#1A2D4A',
    shadowCss: '0 14px 36px rgba(2,6,23,0.48)',
    isDark: true,
    defaultAccent: '#06B6D4',
    beamGradient: 'linear-gradient(90deg, #06B6D4, #3B82F6, #22D3EE)',
  },
  'emerald-desk': {
    id: 'emerald-desk',
    label: 'Emerald Desk',
    description: 'Institutional forest-dark workspace with mint highlights everywhere.',
    pageBg: '#061410',
    headerBg: '#0A1E19',
    headerBorder: '#163930',
    surfaceBg: '#0C241E',
    surfaceBorder: '#1D493E',
    sidebarBg: '#0A1E19',
    textPrimary: '#ECFDF5',
    textMuted: '#91B9AE',
    scannerBg: '#0A1E19',
    scannerBorder: '#1A5243',
    panelInsetBg: '#061511',
    panelInsetBorder: '#163930',
    controlBg: '#103128',
    controlBorder: '#1F5446',
    controlHoverBg: '#164237',
    mutedBg: '#081A15',
    mutedBorder: '#163930',
    dividerColor: '#163930',
    secondaryAccent: '#34D399',
    highlightColor: '#6EE7B7',
    dangerBg: 'rgba(225,29,72,0.16)',
    dangerBorder: 'rgba(244,63,94,0.42)',
    dangerText: '#FDA4AF',
    successBg: 'rgba(16,185,129,0.18)',
    successText: '#6EE7B7',
    infoBg: 'rgba(20,184,166,0.18)',
    infoText: '#5EEAD4',
    chartBg: '#061511',
    chartGrid: '#12332B',
    chartText: '#91B9AE',
    chartBorder: '#1D493E',
    overlayBg: 'rgba(3,12,9,0.78)',
    toggleOffBg: '#1C4439',
    ringTrack: '#163930',
    shadowCss: '0 14px 36px rgba(2,10,8,0.52)',
    isDark: true,
    defaultAccent: '#10B981',
    beamGradient: 'linear-gradient(90deg, #10B981, #34D399, #14B8A6)',
  },
  'amber-terminal': {
    id: 'amber-terminal',
    label: 'Amber Terminal',
    description: 'Warm charcoal quant desk with cohesive gold-amber telemetry.',
    pageBg: '#110E0A',
    headerBg: '#1A1610',
    headerBorder: '#332A1C',
    surfaceBg: '#1E1912',
    surfaceBorder: '#3C3221',
    sidebarBg: '#1A1610',
    textPrimary: '#FEF3C7',
    textMuted: '#B8A582',
    scannerBg: '#1A1610',
    scannerBorder: '#52401E',
    panelInsetBg: '#120F0B',
    panelInsetBorder: '#332A1C',
    controlBg: '#272017',
    controlBorder: '#473A26',
    controlHoverBg: '#352B1E',
    mutedBg: '#16120D',
    mutedBorder: '#332A1C',
    dividerColor: '#332A1C',
    secondaryAccent: '#FBBF24',
    highlightColor: '#FDE68A',
    dangerBg: 'rgba(225,29,72,0.18)',
    dangerBorder: 'rgba(251,113,133,0.42)',
    dangerText: '#FDA4AF',
    successBg: 'rgba(16,185,129,0.16)',
    successText: '#6EE7B7',
    infoBg: 'rgba(245,158,11,0.18)',
    infoText: '#FCD34D',
    chartBg: '#120F0B',
    chartGrid: '#2B2317',
    chartText: '#B8A582',
    chartBorder: '#3C3221',
    overlayBg: 'rgba(10,8,5,0.8)',
    toggleOffBg: '#3B301E',
    ringTrack: '#332A1C',
    shadowCss: '0 14px 36px rgba(10,7,3,0.56)',
    isDark: true,
    defaultAccent: '#F59E0B',
    beamGradient: 'linear-gradient(90deg, #F59E0B, #FBBF24, #EA580C)',
  },
  'slate-pro': {
    id: 'slate-pro',
    label: 'Slate Pro',
    description: 'Neutral cool-light executive workspace with indigo accents throughout.',
    pageBg: '#E9EEF5',
    headerBg: '#F4F7FB',
    headerBorder: '#CBD5E1',
    surfaceBg: '#F8FAFC',
    surfaceBorder: '#CBD5E1',
    sidebarBg: '#F1F5F9',
    textPrimary: '#0F172A',
    textMuted: '#475569',
    scannerBg: '#F8FAFC',
    scannerBorder: '#B6C4D6',
    panelInsetBg: '#EEF2F7',
    panelInsetBorder: '#CBD5E1',
    controlBg: '#E2E8F0',
    controlBorder: '#B6C4D6',
    controlHoverBg: '#D5DEE9',
    mutedBg: '#EEF2F7',
    mutedBorder: '#CBD5E1',
    dividerColor: '#CBD5E1',
    secondaryAccent: '#4F46E5',
    highlightColor: '#6366F1',
    dangerBg: '#FEE2E2',
    dangerBorder: '#FCA5A5',
    dangerText: '#B91C1C',
    successBg: '#DCFCE7',
    successText: '#15803D',
    infoBg: '#E0E7FF',
    infoText: '#4338CA',
    chartBg: '#FFFFFF',
    chartGrid: '#E2E8F0',
    chartText: '#475569',
    chartBorder: '#CBD5E1',
    overlayBg: 'rgba(226,232,240,0.72)',
    toggleOffBg: '#94A3B8',
    ringTrack: '#CBD5E1',
    shadowCss: '0 8px 28px rgba(15,23,42,0.08)',
    isDark: false,
    defaultAccent: '#6366F1',
    beamGradient: 'linear-gradient(90deg, #6366F1, #8B5CF6, #0EA5E9)',
  },
  'crimson-pulse': {
    id: 'crimson-pulse',
    label: 'Crimson Pulse',
    description: 'High-contrast graphite deck with crisp crimson accents across all views.',
    pageBg: '#120C10',
    headerBg: '#1A1116',
    headerBorder: '#3B222E',
    surfaceBg: '#20151C',
    surfaceBorder: '#472836',
    sidebarBg: '#1A1116',
    textPrimary: '#FFF1F2',
    textMuted: '#C7A2B1',
    scannerBg: '#1A1116',
    scannerBorder: '#6B223B',
    panelInsetBg: '#110A0E',
    panelInsetBorder: '#3B222E',
    controlBg: '#2B1B24',
    controlBorder: '#562D3F',
    controlHoverBg: '#39232F',
    mutedBg: '#160E13',
    mutedBorder: '#3B222E',
    dividerColor: '#3B222E',
    secondaryAccent: '#FB7185',
    highlightColor: '#FDA4AF',
    dangerBg: 'rgba(255,68,79,0.2)',
    dangerBorder: 'rgba(251,113,133,0.48)',
    dangerText: '#FECDD3',
    successBg: 'rgba(16,185,129,0.16)',
    successText: '#6EE7B7',
    infoBg: 'rgba(244,63,94,0.18)',
    infoText: '#FDA4AF',
    chartBg: '#110A0E',
    chartGrid: '#2F1C25',
    chartText: '#C7A2B1',
    chartBorder: '#472836',
    overlayBg: 'rgba(12,6,9,0.8)',
    toggleOffBg: '#462634',
    ringTrack: '#3B222E',
    shadowCss: '0 14px 36px rgba(10,3,6,0.56)',
    isDark: true,
    defaultAccent: '#FF444F',
    beamGradient: 'linear-gradient(90deg, #FF444F, #F43F5E, #FB7185)',
  },
};

export function getContrastTextColor(hex: string): string {
  const clean = String(hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#FFFFFF';
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const luminance = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  return luminance > 0.52 ? '#0F172A' : '#FFFFFF';
}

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
