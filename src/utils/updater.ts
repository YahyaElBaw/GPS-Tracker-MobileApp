import { Linking, Platform } from 'react-native';

export const APP_VERSION = '1.1.10';
const GITHUB_RELEASES_API =
  'https://api.github.com/repos/YahyaElBaw/GPS-Tracker-MobileApp/releases/latest';

export interface UpdateInfo {
  hasUpdate: boolean;
  latestVersion: string;
  downloadUrl: string;
  releaseUrl: string;
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export async function checkMobileUpdate(): Promise<UpdateInfo | null> {
  try {
    const res = await fetch(GITHUB_RELEASES_API, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const tag: string = data?.tag_name || '';
    const latestVersion = tag.replace(/^v/i, '');
    if (!latestVersion) return null;

    const hasUpdate = compareSemver(latestVersion, APP_VERSION) > 0;
    const assets: Array<{ name?: string; browser_download_url?: string }> = Array.isArray(data?.assets)
      ? data.assets
      : [];
    const apkAsset = assets.find((a) => a.name?.toLowerCase().endsWith('.apk'));

    return {
      hasUpdate,
      latestVersion,
      downloadUrl: apkAsset?.browser_download_url || data.html_url || '',
      releaseUrl: data.html_url || '',
    };
  } catch {
    return null;
  }
}

export async function triggerAppUpdate(info: UpdateInfo): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
    return;
  }
  const target = info.downloadUrl || info.releaseUrl;
  if (target) {
    await Linking.openURL(target);
  }
}
