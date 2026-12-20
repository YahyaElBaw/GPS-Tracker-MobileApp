import { ColorSchemeName } from 'react-native';

export function getTheme(scheme: ColorSchemeName | null | undefined) {
  const isDark = scheme !== 'light';
  return {
    isDark,
    bgApp: isDark ? '#111528' : '#F4F5FB',
    bgPanel: isDark ? '#181D36' : '#FFFFFF',
    bgRaised: isDark ? '#212747' : '#F8F9FD',
    border: isDark ? 'rgba(255,255,255,0.09)' : 'rgba(20,23,31,0.08)',
    textPrimary: isDark ? '#F3F4FA' : '#14171F',
    textSecondary: isDark ? '#A6ADCF' : '#5A627A',
    brand: '#6366F1',
    moving: '#10B981',
    idle: '#F59E0B',
    offline: '#64748B',
    danger: '#F43F5E',
  };
}

export function getStatusColor(status: 'moving' | 'idle' | 'offline'): string {
  if (status === 'moving') return '#10B981';
  if (status === 'idle') return '#F59E0B';
  return '#64748B';
}

export function getStatusLabel(status: 'moving' | 'idle' | 'offline'): string {
  if (status === 'moving') return 'En route';
  if (status === 'idle') return "À l'arrêt";
  return 'Hors ligne';
}
