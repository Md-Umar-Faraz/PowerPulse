import type { Theme } from '../../context/ThemeContext'

export interface ChartPalette {
  primary: string
  steelBlue: string
  historical: string
  forecast: string
  peak: string
  gradientBoosting: string
  randomForest: string
  baseline: string
  alert: string
  series: readonly string[]
  grid: string
  axis: string
  tooltipBg: string
  tooltipBorder: string
  tooltipText: string
  tooltipMuted: string
  cursor: string
  dotStroke: string
}

/**
 * Centralized theme-aware chart palette matching PowerPulse brand specification:
 * Light: #17243D, #54718F, #2D8CBA, #269B83, #D49A35, #8064A9
 * Dark:  #F5C542, #69A9E8, #55C6A5, #E69A52, #B69AE8, #E87979
 */
export const LIGHT_CHART_PALETTE: ChartPalette = {
  primary: '#17243D',
  steelBlue: '#54718F',
  historical: '#2D8CBA',
  forecast: '#269B83',
  peak: '#D49A35',
  gradientBoosting: '#269B83',
  randomForest: '#8064A9',
  baseline: '#D49A35',
  alert: '#B42318',
  series: ['#17243D', '#2D8CBA', '#269B83', '#D49A35', '#8064A9', '#54718F'],
  grid: '#E6ECF2',
  axis: '#64748B',
  tooltipBg: '#FFFFFF',
  tooltipBorder: '#DFE5ED',
  tooltipText: '#17243D',
  tooltipMuted: '#64748B',
  cursor: '#C7D3E0',
  dotStroke: '#FFFFFF',
}

export const DARK_CHART_PALETTE: ChartPalette = {
  primary: '#F5C542',
  steelBlue: '#A9ADB5',
  historical: '#69A9E8',
  forecast: '#55C6A5',
  peak: '#E69A52',
  gradientBoosting: '#F5C542',
  randomForest: '#B69AE8',
  baseline: '#E87979',
  alert: '#E87979',
  series: ['#F5C542', '#69A9E8', '#55C6A5', '#E69A52', '#B69AE8', '#E87979'],
  grid: '#2C2F36',
  axis: '#A9ADB5',
  tooltipBg: '#272A32',
  tooltipBorder: '#3A3D45',
  tooltipText: '#F5F5F5',
  tooltipMuted: '#A9ADB5',
  cursor: '#4A4E5A',
  dotStroke: '#202329',
}

export function getChartPalette(theme: Theme): ChartPalette {
  return theme === 'dark' ? DARK_CHART_PALETTE : LIGHT_CHART_PALETTE
}

export function getModelSeriesColor(modelName: string | undefined, palette: ChartPalette): string {
  if (modelName === 'RandomForest') return palette.randomForest
  if (modelName === 'GradientBoosting') return palette.gradientBoosting
  return palette.forecast
}
