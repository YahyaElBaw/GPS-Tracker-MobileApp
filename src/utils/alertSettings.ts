import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_BASE_URL, apiClient } from '../api';

export type AlertSoundId = 'chime' | 'radar' | 'bell' | 'siren' | 'engine' | 'voice';

export const ALERT_SOUNDS: Array<{ id: AlertSoundId; label: string }> = [
  { id: 'chime', label: 'Carillon' },
  { id: 'radar', label: 'Radar' },
  { id: 'bell', label: 'Cloche' },
  { id: 'siren', label: 'Alerte' },
  { id: 'engine', label: 'Démarrage' },
  { id: 'voice', label: 'Voix' },
];

export interface CarAlertConfig {
  enabled: boolean;
  sound: AlertSoundId;
}

const STORAGE_KEY = 'autotrack_car_alerts';

export async function loadAllCarAlerts(): Promise<Record<string, CarAlertConfig>> {
  let local: Record<string, CarAlertConfig> = {};
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    local = raw ? JSON.parse(raw) : {};
  } catch {
    local = {};
  }

  try {
    const res = await apiClient.get('/auth/preferences');
    const remote = res.data?.carAlerts;
    if (remote && typeof remote === 'object') {
      const merged = { ...local, ...remote };
      await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
      return merged;
    }
  } catch {
    // ignore offline errors
  }
  return local;
}

export async function saveAllCarAlerts(map: Record<string, CarAlertConfig>): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
  void apiClient.patch('/auth/preferences', { carAlerts: map }).catch(() => {});
}

export function buildTtsUrl(
  car: { brand?: string; model?: string; plate?: string },
  lang: 'fr' | 'en' | 'ar' = 'fr',
): string {
  const name = [car.brand, car.model].filter(Boolean).join(' ').trim() || 'vehicle';
  const digits = (car.plate || '').replace(/\D/g, '').slice(-2);
  const label = digits ? `${name} ${digits}` : name;
  const text =
    lang === 'en'
      ? `${label} start moving`
      : lang === 'ar'
        ? `${label} بدأت تتحرك`
        : `${label} commence à rouler`;
  return `${API_BASE_URL.replace(/\/+$/, '')}/health/tts?lang=${lang}&text=${encodeURIComponent(text)}`;
}
