import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  useWindowDimensions,
  View,
} from 'react-native';
import { io, Socket } from 'socket.io-client';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { API_BASE_URL, apiClient } from '../api';
import BrandBubble from '../components/BrandBubble';
import { getStatusColor, getStatusLabel, getTheme } from '../theme';
import { CarPosition, CarStatus, CarWithLiveState, User } from '../types';
import { resolveCarHexColor } from '../utils/carBrands';
import {
  ALERT_SOUNDS,
  AlertSoundId,
  buildTtsUrl,
  CarAlertConfig,
  loadAllCarAlerts,
  saveAllCarAlerts,
} from '../utils/alertSettings';
import { playWebAlert, startWebAlertAlarm, stopWebAlertAlarm } from '../utils/webAlertAudio';
import { checkMobileUpdate, triggerAppUpdate, UpdateInfo } from '../utils/updater';

interface Props {
  token: string;
  user: User;
  onLogout: () => void;
}

const STATUS_RANK: Record<CarStatus, number> = {
  moving: 0,
  idle: 1,
  offline: 2,
};

function hasValidCoords(pos?: CarPosition | null): pos is CarPosition {
  return (
    !!pos &&
    typeof pos.lat === 'number' &&
    typeof pos.lng === 'number' &&
    Number.isFinite(pos.lat) &&
    Number.isFinite(pos.lng)
  );
}

function loadLeaflet(): Promise<any> {
  return new Promise((resolve, reject) => {
    const win = window as any;
    if (win.L) {
      resolve(win.L);
      return;
    }
    if (!document.getElementById('leaflet-css')) {
      const link = document.createElement('link');
      link.id = 'leaflet-css';
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      document.head.appendChild(link);
    }
    const existing = document.getElementById('leaflet-js') as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener('load', () => resolve(win.L));
      return;
    }
    const script = document.createElement('script');
    script.id = 'leaflet-js';
    script.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.async = true;
    script.onload = () => resolve(win.L);
    script.onerror = reject;
    document.body.appendChild(script);
  });
}

export default function MapScreen({ token, user, onLogout }: Props) {
  const scheme = useColorScheme();
  const theme = getTheme(scheme);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const isWide = width >= 768;
  const isLandscape = width > height;
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const leafletMapRef = useRef<any>(null);
  const tileLayerRef = useRef<any>(null);
  const markersRef = useRef<Record<string, any>>({});
  const socketRef = useRef<Socket | null>(null);
  const followZoomRef = useRef<number>(15);
  const isFollowingRef = useRef<boolean>(false);

  const [cars, setCars] = useState<CarWithLiveState[]>([]);
  const [mapReady, setMapReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [socketStatus, setSocketStatus] = useState<'connected' | 'connecting' | 'disconnected'>('connecting');
  const [mapType, setMapType] = useState<'hybrid' | 'standard'>('hybrid');
  const [selectedCarId, setSelectedCarId] = useState<string | null>(null);
  const [followCar, setFollowCar] = useState(false);
  const [drawerMode, setDrawerMode] = useState<'closed' | 'peek' | 'open'>('closed');
  const [userClosedDrawer, setUserClosedDrawer] = useState(false);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | CarStatus>('all');
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [carAlerts, setCarAlerts] = useState<Record<string, CarAlertConfig>>({});
  const carAlertsRef = useRef(carAlerts);
  carAlertsRef.current = carAlerts;
  const lastAlertAtRef = useRef<Record<string, number>>({});
  const [onlineAlerts, setOnlineAlerts] = useState<
    Array<{ id: string; carId: string; plate: string; brand: string; model: string; time: string }>
  >([]);
  const alertDismissTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => {
    loadAllCarAlerts().then((loaded) => setCarAlerts(loaded));
    return () => {
      Object.values(alertDismissTimersRef.current).forEach((t) => clearTimeout(t));
      alertDismissTimersRef.current = {};
    };
  }, []);

  function getAlertCfg(carId: string): CarAlertConfig {
    return carAlerts[carId] || { enabled: false, sound: 'chime' };
  }

  function toggleCarAlert(car: CarWithLiveState) {
    const prev = getAlertCfg(car.id);
    const nextEnabled = !prev.enabled;
    const next = { ...carAlerts, [car.id]: { ...prev, enabled: nextEnabled } };
    setCarAlerts(next);
    void saveAllCarAlerts(next);
    if (nextEnabled) {
      void playWebAlert(prev.sound, buildTtsUrl(car));
    }
  }

  function cycleCarAlertSound(car: CarWithLiveState) {
    const prev = getAlertCfg(car.id);
    const idx = ALERT_SOUNDS.findIndex((s) => s.id === prev.sound);
    const nextSound = ALERT_SOUNDS[(idx + 1) % ALERT_SOUNDS.length].id;
    const next = { ...carAlerts, [car.id]: { ...prev, sound: nextSound } };
    setCarAlerts(next);
    void saveAllCarAlerts(next);
    void playWebAlert(nextSound, buildTtsUrl(car));
  }

  function dismissOnlineAlert(alertId: string) {
    setOnlineAlerts((prev) => {
      const target = prev.find((a) => a.id === alertId);
      if (target) {
        if (alertDismissTimersRef.current[target.carId]) {
          clearTimeout(alertDismissTimersRef.current[target.carId]);
          delete alertDismissTimersRef.current[target.carId];
        }
        socketRef.current?.emit('alert:dismiss', { carId: target.carId, alertId });
      }
      return prev.filter((a) => a.id !== alertId);
    });
    stopWebAlertAlarm();
  }

  const activeCars = useMemo(() => cars.filter((c) => c.status === 'moving'), [cars]);
  const selectedCar = useMemo(
    () => cars.find((c) => c.id === selectedCarId) || null,
    [cars, selectedCarId],
  );

  useEffect(() => {
    let mounted = true;
    const runCheck = () => {
      checkMobileUpdate().then((info) => {
        if (mounted) setUpdateInfo(info?.hasUpdate ? info : null);
      });
    };
    runCheck();
    const timer = setInterval(runCheck, 15 * 60 * 1000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (activeCars.length > 0 && !userClosedDrawer && drawerMode === 'closed') {
      setDrawerMode('peek');
    } else if (activeCars.length === 0 && drawerMode === 'peek') {
      setDrawerMode('closed');
    }
  }, [activeCars.length, userClosedDrawer, drawerMode]);

  const drawerModeRef = useRef(drawerMode);
  drawerModeRef.current = drawerMode;
  const activeCountRef = useRef(activeCars.length);
  activeCountRef.current = activeCars.length;

  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 8,
      onPanResponderRelease: (_, g) => {
        const mode = drawerModeRef.current;
        if (g.dy < -25) {
          setUserClosedDrawer(false);
          if (mode === 'closed') {
            setDrawerMode(activeCountRef.current > 0 ? 'peek' : 'open');
          } else if (mode === 'peek') {
            setDrawerMode('open');
          }
        } else if (g.dy > 25) {
          if (mode === 'open') {
            setDrawerMode(activeCountRef.current > 0 ? 'peek' : 'closed');
          } else if (mode === 'peek') {
            setDrawerMode('closed');
            setUserClosedDrawer(true);
          }
        }
      },
    }),
  ).current;

  const metrics = useMemo(() => {
    let moving = 0;
    let idle = 0;
    let offline = 0;
    for (const c of cars) {
      if (c.status === 'moving') moving++;
      else if (c.status === 'idle') idle++;
      else offline++;
    }
    return { total: cars.length, moving, idle, offline };
  }, [cars]);

  const sortedFilteredCars = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...cars]
      .filter((c) => {
        if (statusFilter !== 'all' && c.status !== statusFilter) return false;
        if (!q) return true;
        return (
          c.plate.toLowerCase().includes(q) ||
          c.brand.toLowerCase().includes(q) ||
          c.model.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status]);
  }, [cars, search, statusFilter]);

  const refreshCars = useCallback(async () => {
    setRefreshing(true);
    try {
      const [res, loadedAlerts] = await Promise.all([
        apiClient.get('/cars'),
        loadAllCarAlerts(),
      ]);
      const list: CarWithLiveState[] = res.data || [];
      setCars(list);
      setCarAlerts(loadedAlerts);
      if (socketRef.current && !socketRef.current.connected) {
        socketRef.current.connect();
      }
    } catch (err: any) {
      if (err?.response?.status === 401) {
        onLogout();
      }
    } finally {
      setRefreshing(false);
    }
  }, [onLogout]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void refreshCars();
      }
    };
    const onFocus = () => {
      void refreshCars();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshCars]);

  useEffect(() => {
    let mounted = true;
    let socket: Socket | null = null;

    async function init() {
      try {
        const res = await apiClient.get('/cars');
        if (!mounted) return;
        const list: CarWithLiveState[] = res.data || [];
        setCars(list);
      } catch (err: any) {
        if (err?.response?.status === 401 && mounted) {
          onLogout();
          return;
        }
      } finally {
        if (mounted) setLoading(false);
      }

      if (!mounted) return;
      socket = io(`${API_BASE_URL}/live`, {
        auth: { token },
        transports: ['websocket', 'polling'],
        reconnection: true,
      });
      socketRef.current = socket;

      socket.on('connect', () => setSocketStatus('connected'));
      socket.on('disconnect', () => setSocketStatus('disconnected'));
      socket.on('connect_error', () => setSocketStatus('disconnected'));

      socket.on(
        'snapshot',
        (snapshotList: Array<{ carId: string; position: CarPosition | null; status: CarStatus }>) => {
          if (!Array.isArray(snapshotList)) return;
          const byId = new Map(snapshotList.map((item) => [item.carId, item]));
          setCars((prev) =>
            prev.map((c) => {
              const snap = byId.get(c.id);
              if (!snap) return c;
              return {
                ...c,
                position: snap.position ?? c.position,
                status: snap.status ?? c.status,
              };
            }),
          );
        },
      );

      socket.on(
        'position:update',
        (payload: { carId: string; position: CarPosition; status: CarStatus }) => {
          if (!payload?.carId || !payload?.position) return;
          setCars((prev) =>
            prev.map((c) => {
              if (c.id !== payload.carId) return c;
              const prevStatus = c.status;
              const becameOnline = prevStatus === 'offline' && payload.status !== 'offline';
              const startedMoving = prevStatus !== 'moving' && payload.status === 'moving';
              const lastAlert = lastAlertAtRef.current[c.id] || 0;
              const movingFirstAlert = payload.status === 'moving' && lastAlert === 0;
              const cfg = carAlertsRef.current[c.id];
              if (
                cfg?.enabled &&
                (becameOnline || startedMoving || movingFirstAlert) &&
                Date.now() - lastAlert >= 60_000
              ) {
                lastAlertAtRef.current[c.id] = Date.now();
                startWebAlertAlarm(cfg.sound, buildTtsUrl(c), 10000);
                const alertId = `${c.id}-${Date.now()}`;
                if (alertDismissTimersRef.current[c.id]) {
                  clearTimeout(alertDismissTimersRef.current[c.id]);
                }
                alertDismissTimersRef.current[c.id] = setTimeout(() => {
                  delete alertDismissTimersRef.current[c.id];
                  setOnlineAlerts((alerts) => alerts.filter((a) => a.id !== alertId));
                }, 10_000);
                setOnlineAlerts((alerts) => [
                  {
                    id: alertId,
                    carId: c.id,
                    plate: c.plate,
                    brand: c.brand,
                    model: c.model,
                    time: new Date().toLocaleTimeString('fr-FR', {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    }),
                  },
                  ...alerts.filter((a) => a.carId !== c.id),
                ]);
              }
              return { ...c, position: payload.position, status: payload.status };
            }),
          );
        },
      );

      socket.on('car:offline', (payload: { carId: string }) => {
        setCars((prev) =>
          prev.map((c) => (c.id === payload.carId ? { ...c, status: 'offline' } : c)),
        );
      });

      socket.on('alert:dismissed', (payload: { carId?: string; alertId?: string }) => {
        if (payload?.carId && alertDismissTimersRef.current[payload.carId]) {
          clearTimeout(alertDismissTimersRef.current[payload.carId]);
          delete alertDismissTimersRef.current[payload.carId];
        }
        setOnlineAlerts((prev) =>
          prev.filter((a) => {
            if (payload?.alertId && a.id === payload.alertId) return false;
            if (payload?.carId && a.carId === payload.carId) return false;
            return true;
          }),
        );
        stopWebAlertAlarm();
      });

      socket.on('preferences:updated', (prefs: { carAlerts?: Record<string, CarAlertConfig> }) => {
        if (prefs?.carAlerts && typeof prefs.carAlerts === 'object') {
          setCarAlerts(prefs.carAlerts);
        }
      });
    }

    init();

    return () => {
      mounted = false;
      socket?.disconnect();
    };
  }, [token]);

  useEffect(() => {
    let cancelled = false;
    loadLeaflet().then((L) => {
      if (cancelled || !mapContainerRef.current || leafletMapRef.current) return;
      const map = L.map(mapContainerRef.current, {
        center: [34.2, 10.1],
        zoom: 7,
        zoomControl: false,
      });
      const tileUrl =
        mapType === 'hybrid'
          ? 'https://mt0.google.com/vt/lyrs=y&hl=fr&x={x}&y={y}&z={z}'
          : 'https://mt0.google.com/vt/lyrs=m&hl=fr&x={x}&y={y}&z={z}';
      const tile = L.tileLayer(tileUrl, {
        maxZoom: 20,
      }).addTo(map);
      leafletMapRef.current = map;
      tileLayerRef.current = tile;
      map.on('zoomend', () => {
        if (isFollowingRef.current) {
          followZoomRef.current = map.getZoom();
        }
      });
      setMapReady(true);
    });
    return () => {
      cancelled = true;
      setMapReady(false);
      markersRef.current = {};
      if (leafletMapRef.current) {
        leafletMapRef.current.remove();
        leafletMapRef.current = null;
      }
    };
  }, [isWide]);

  useEffect(() => {
    const map = leafletMapRef.current;
    const win = window as any;
    if (!map || !win.L) return;
    if (tileLayerRef.current) map.removeLayer(tileLayerRef.current);
    const url =
      mapType === 'hybrid'
        ? 'https://mt0.google.com/vt/lyrs=y&hl=fr&x={x}&y={y}&z={z}'
        : 'https://mt0.google.com/vt/lyrs=m&hl=fr&x={x}&y={y}&z={z}';
    tileLayerRef.current = win.L.tileLayer(url, { maxZoom: 20 }).addTo(map);
  }, [mapType]);

  useEffect(() => {
    const map = leafletMapRef.current;
    const win = window as any;
    const L = win.L;
    if (!map || !L) return;

    const currentIds = new Set<string>();
    for (const car of sortedFilteredCars) {
      if (!hasValidCoords(car.position)) continue;
      currentIds.add(car.id);
      const isSelected = car.id === selectedCarId;
      const ringColor = isSelected ? theme.brand : getStatusColor(car.status);
      const bgHex = resolveCarHexColor(car.color);
      const heading = typeof car.position.heading === 'number' ? car.position.heading : null;
      const arrowHtml =
        heading !== null
          ? `<div style="position:absolute;inset:0;transform:rotate(${heading}deg);display:flex;justify-content:center;align-items:flex-start;"><div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:8px solid ${ringColor};"></div></div>`
          : '';
      const html = `<div style="position:relative;width:48px;height:48px;display:flex;align-items:center;justify-content:center;transform:scale(${isSelected ? 1.15 : 1});">${arrowHtml}<div style="width:30px;height:30px;border-radius:15px;background:${bgHex};border:3px solid ${ringColor};display:flex;align-items:center;justify-content:center;color:${bgHex.toLowerCase() === '#ffffff' ? '#0B0D1A' : '#FFFFFF'};font-size:12px;font-weight:800;box-shadow:0 2px 8px rgba(0,0,0,0.45);">${(car.brand || 'V')[0].toUpperCase()}</div></div>`;

      const icon = L.divIcon({
        className: '',
        html,
        iconSize: [48, 48],
        iconAnchor: [24, 24],
      });

      if (markersRef.current[car.id]) {
        markersRef.current[car.id].setLatLng([car.position.lat, car.position.lng]);
        markersRef.current[car.id].setIcon(icon);
      } else {
        const marker = L.marker([car.position.lat, car.position.lng], { icon }).addTo(map);
        marker.on('click', () => handleSelectCar(car));
        markersRef.current[car.id] = marker;
      }
    }

    for (const id of Object.keys(markersRef.current)) {
      if (!currentIds.has(id)) {
        map.removeLayer(markersRef.current[id]);
        delete markersRef.current[id];
      }
    }
  }, [mapReady, sortedFilteredCars, selectedCarId, theme.brand]);

  useEffect(() => {
    if (mapReady && leafletMapRef.current) {
      setTimeout(() => {
        leafletMapRef.current?.invalidateSize();
      }, 100);
    }
  }, [mapReady, width, height, isWide, desktopSidebarOpen, selectedCarId]);

  useEffect(() => {
    if (!followCar || !hasValidCoords(selectedCar?.position) || !leafletMapRef.current) return;
    leafletMapRef.current.panTo([selectedCar.position.lat, selectedCar.position.lng], {
      animate: true,
    });
  }, [followCar, selectedCar?.position?.lat, selectedCar?.position?.lng]);

  function handleSelectCar(car: CarWithLiveState) {
    setSelectedCarId(car.id);
    setFollowCar(true);
    isFollowingRef.current = true;
    setDrawerMode(activeCars.length > 0 && !userClosedDrawer ? 'peek' : 'closed');
    if (hasValidCoords(car.position) && leafletMapRef.current) {
      leafletMapRef.current.setView([car.position.lat, car.position.lng], followZoomRef.current, { animate: true });
    }
  }

  function handleStopFollow() {
    setFollowCar(false);
    isFollowingRef.current = false;
    setSelectedCarId(null);
    const coords = cars
      .filter((c) => hasValidCoords(c.position))
      .map((c) => [c.position!.lat, c.position!.lng]);
    if (coords.length > 0 && leafletMapRef.current && (window as any).L) {
      const bounds = (window as any).L.latLngBounds(coords);
      leafletMapRef.current.fitBounds(bounds, { padding: [60, 60] });
    }
  }

  if (isWide) {
    return (
      <View style={[styles.container, { backgroundColor: theme.bgApp }]}>
        {/* Desktop Control-Room Top Bar */}
        <View
          style={[
            styles.desktopTopBar,
            { backgroundColor: theme.bgPanel, borderBottomColor: theme.border },
          ]}
        >
          <View style={styles.topLeft}>
            <View
              style={[
                styles.liveDot,
                {
                  backgroundColor:
                    socketStatus === 'connected'
                      ? theme.moving
                      : socketStatus === 'connecting'
                        ? theme.idle
                        : theme.danger,
                },
              ]}
            />
            <View>
              <Text style={[styles.brandText, { color: theme.textPrimary }]}>AutoTrack</Text>
              <Text style={[styles.subText, { color: theme.textSecondary }]}>
                {metrics.moving} en route · {user.fullName}
              </Text>
            </View>
          </View>

          <View style={styles.topActions}>
            {updateInfo?.hasUpdate && (
              <Pressable
                onPress={() => triggerAppUpdate(updateInfo)}
                style={[styles.updateBtn, { backgroundColor: theme.brand }]}
              >
                <Ionicons name="cloud-download-outline" size={14} color="#FFFFFF" />
                <Text style={styles.updateBtnText}>v{updateInfo.latestVersion}</Text>
              </Pressable>
            )}
            <Pressable
              onPress={() => setDesktopSidebarOpen((v) => !v)}
              style={[
                styles.iconBtn,
                {
                  backgroundColor: desktopSidebarOpen ? `${theme.brand}22` : theme.bgRaised,
                  borderColor: desktopSidebarOpen ? theme.brand : theme.border,
                },
              ]}
            >
              <Ionicons name="list-outline" size={18} color={desktopSidebarOpen ? theme.brand : theme.textPrimary} />
            </Pressable>
            <Pressable
              onPress={() => void refreshCars()}
              disabled={refreshing}
              style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
            >
              {refreshing ? (
                <ActivityIndicator size="small" color={theme.brand} />
              ) : (
                <Ionicons name="refresh-outline" size={18} color={theme.textPrimary} />
              )}
            </Pressable>
            <Pressable
              onPress={handleStopFollow}
              style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
            >
              <Ionicons name="scan-outline" size={18} color={theme.brand} />
            </Pressable>
            <Pressable
              onPress={() => setMapType((m) => (m === 'hybrid' ? 'standard' : 'hybrid'))}
              style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
            >
              <Ionicons
                name={mapType === 'hybrid' ? 'layers' : 'globe-outline'}
                size={18}
                color={theme.textPrimary}
              />
            </Pressable>
            <Pressable
              onPress={onLogout}
              style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
            >
              <Ionicons name="log-out-outline" size={18} color={theme.danger} />
            </Pressable>
          </View>
        </View>

        {/* Desktop Control-Room Body */}
        <View style={styles.desktopBody}>
          {desktopSidebarOpen && (
            <View
              style={[
                styles.desktopSidebar,
                { backgroundColor: theme.bgPanel, borderRightColor: theme.border },
              ]}
            >
              <View style={styles.drawerSummary}>
                <Text style={[styles.carTitle, { color: theme.textPrimary }]}>
                  Flotte ({sortedFilteredCars.length})
                </Text>
                <Text style={[styles.subText, { color: theme.textSecondary }]}>
                  {metrics.moving} en route · {metrics.idle} à l'arrêt
                </Text>
              </View>

              <View style={[styles.searchBox, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
                <Ionicons name="search" size={16} color={theme.textSecondary} />
                <TextInput
                  value={search}
                  onChangeText={setSearch}
                  placeholder="Rechercher plaque, marque, modèle…"
                  placeholderTextColor={theme.textSecondary}
                  style={[styles.searchInput, { color: theme.textPrimary }]}
                />
              </View>

              <View style={styles.filterRow}>
                {(
                  [
                    { key: 'all', label: `Tous (${metrics.total})` },
                    { key: 'moving', label: `En route (${metrics.moving})` },
                    { key: 'idle', label: `Arrêt (${metrics.idle})` },
                    { key: 'offline', label: `Hors (${metrics.offline})` },
                  ] as const
                ).map((t) => (
                  <Pressable
                    key={t.key}
                    onPress={() => setStatusFilter(t.key)}
                    style={[
                      styles.filterPill,
                      {
                        backgroundColor: statusFilter === t.key ? theme.brand : theme.bgRaised,
                        borderColor: theme.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: '600',
                        color: statusFilter === t.key ? '#FFFFFF' : theme.textSecondary,
                      }}
                    >
                      {t.label}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <FlatList
                data={sortedFilteredCars}
                keyExtractor={(item) => item.id}
                contentContainerStyle={{ gap: 8, paddingTop: 4, paddingBottom: 12 }}
                renderItem={({ item }) => (
                  <Pressable
                    onPress={() => handleSelectCar(item)}
                    style={[
                      styles.listItem,
                      {
                        backgroundColor: item.id === selectedCarId ? `${theme.brand}18` : theme.bgRaised,
                        borderColor: item.id === selectedCarId ? theme.brand : theme.border,
                      },
                    ]}
                  >
                    <View style={styles.listLeft}>
                      <BrandBubble
                        brand={item.brand}
                        color={item.color}
                        size={40}
                        active={item.status === 'moving'}
                        selected={item.id === selectedCarId}
                      />
                      <View>
                        <Text style={[styles.itemTitle, { color: theme.textPrimary }]}>
                          {item.brand} {item.model}
                        </Text>
                        <Text style={[styles.subText, { color: theme.textSecondary }]}>
                          {item.plate}
                        </Text>
                      </View>
                    </View>
                    <Text style={[styles.speedText, { color: theme.textPrimary }]}>
                      {item.position ? `${Math.round(item.position.speed)} km/h` : '0 km/h'}
                    </Text>
                  </Pressable>
                )}
              />
            </View>
          )}

          {/* Center Map */}
          <View style={styles.desktopMapWrap}>
            <div
              ref={mapContainerRef}
              style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', zIndex: 0 }}
            />
            {loading && (
              <View style={[styles.loadingPill, { top: 16, backgroundColor: theme.bgPanel }]}>
                <ActivityIndicator size="small" color={theme.brand} />
                <Text style={[styles.subText, { color: theme.textPrimary }]}>Chargement flotte…</Text>
              </View>
            )}
          </View>

          {/* Right Detail Drawer */}
          {selectedCar && (
            <View
              style={[
                styles.desktopDetailDrawer,
                { backgroundColor: theme.bgPanel, borderLeftColor: theme.border },
              ]}
            >
              <View style={styles.sheetHeader}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                  <BrandBubble
                    brand={selectedCar.brand}
                    color={selectedCar.color}
                    size={46}
                    active={selectedCar.status === 'moving'}
                    selected
                  />
                  <View style={{ flex: 1 }}>
                    <View style={styles.plateRow}>
                      <View style={styles.plateBadge}>
                        <Text style={styles.plateText}>{selectedCar.plate}</Text>
                      </View>
                      <View
                        style={[
                          styles.statusPill,
                          { backgroundColor: `${getStatusColor(selectedCar.status)}22` },
                        ]}
                      >
                        <Text style={[styles.statusText, { color: getStatusColor(selectedCar.status) }]}>
                          {getStatusLabel(selectedCar.status)}
                        </Text>
                      </View>
                    </View>
                    <Text style={[styles.carTitle, { color: theme.textPrimary }]}>
                      {selectedCar.brand} {selectedCar.model}
                    </Text>
                  </View>
                </View>

                <Pressable
                  onPress={handleStopFollow}
                  style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
                >
                  <Ionicons name="close" size={18} color={theme.danger} />
                </Pressable>
              </View>

              <View style={styles.statsRow}>
                <View style={[styles.statBox, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
                  <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Vitesse</Text>
                  <Text style={[styles.statVal, { color: theme.textPrimary }]}>
                    {selectedCar.position ? Math.round(selectedCar.position.speed) : 0} km/h
                  </Text>
                </View>
                <View style={[styles.statBox, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
                  <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Contact</Text>
                  <Text style={[styles.statVal, { color: theme.textPrimary }]}>
                    {selectedCar.position?.ignition ? 'Allumé' : 'Éteint'}
                  </Text>
                </View>
              </View>

              <View style={[styles.statBox, { flex: 0, backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
                <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Fournisseur</Text>
                <Text style={[styles.statVal, { color: theme.textPrimary }]}>
                  {selectedCar.gpsProvider || '—'}
                </Text>
              </View>

              {hasValidCoords(selectedCar.position) && (
                <View style={[styles.statBox, { flex: 0, backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
                  <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Coordonnées GPS</Text>
                  <Text style={[styles.statVal, { fontSize: 12, color: theme.textPrimary }]}>
                    {selectedCar.position.lat.toFixed(6)}, {selectedCar.position.lng.toFixed(6)}
                  </Text>
                </View>
              )}

              {/* Per-Car Alert Control */}
              <View style={[styles.statBox, { flex: 0, gap: 8, backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Alerte sonore</Text>
                  <Pressable
                    onPress={() => toggleCarAlert(selectedCar)}
                    style={[
                      styles.filterPill,
                      {
                        backgroundColor: getAlertCfg(selectedCar.id).enabled ? `${theme.moving}22` : theme.bgPanel,
                        borderColor: getAlertCfg(selectedCar.id).enabled ? theme.moving : theme.border,
                      },
                    ]}
                  >
                    <Text style={{ fontSize: 10, fontWeight: '700', color: getAlertCfg(selectedCar.id).enabled ? theme.moving : theme.textSecondary }}>
                      {getAlertCfg(selectedCar.id).enabled ? 'Activée' : 'Désactivée'}
                    </Text>
                  </Pressable>
                </View>
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Pressable
                    onPress={() => cycleCarAlertSound(selectedCar)}
                    style={[styles.filterPill, { flex: 1, backgroundColor: theme.bgPanel, borderColor: theme.border }]}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '600', color: theme.textPrimary }}>
                      Son: {ALERT_SOUNDS.find((s) => s.id === getAlertCfg(selectedCar.id).sound)?.label || 'Carillon'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void playWebAlert(getAlertCfg(selectedCar.id).sound, buildTtsUrl(selectedCar))}
                    style={[styles.filterPill, { backgroundColor: theme.brand, borderColor: theme.brand }]}
                  >
                    <Text style={{ fontSize: 11, fontWeight: '700', color: '#FFFFFF' }}>Tester</Text>
                  </Pressable>
                </View>
              </View>
            </View>
          )}
        </View>

        {/* Persistent Online Alert Toasts (Desktop) */}
        {onlineAlerts.length > 0 && (
          <View style={[styles.toastStack, { top: 68, right: 16 }]}>
            {onlineAlerts.map((a) => (
              <View key={a.id} style={[styles.toastCard, { backgroundColor: theme.bgPanel, borderColor: theme.moving }]}>
                <Pressable
                  onPress={() => {
                    const found = cars.find((c) => c.id === a.carId);
                    if (found) handleSelectCar(found);
                  }}
                  style={{ flex: 1 }}
                >
                  <Text style={{ fontSize: 11, fontWeight: '700', color: theme.moving }}>
                    Véhicule en ligne · {a.time}
                  </Text>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: theme.textPrimary }}>
                    {a.brand} {a.model}
                  </Text>
                  <Text style={{ fontSize: 11, color: theme.textSecondary }}>{a.plate}</Text>
                </Pressable>
                <Pressable
                  onPress={() => dismissOnlineAlert(a.id)}
                  style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
                >
                  <Ionicons name="close" size={16} color={theme.textSecondary} />
                </Pressable>
              </View>
            ))}
          </View>
        )}
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.bgApp }]}>
      <div
        ref={mapContainerRef}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', zIndex: 0 }}
      />

      {/* Top Floating Bar */}
      <View
        style={[
          styles.topBar,
          {
            top: insets.top + 8,
            backgroundColor: theme.bgPanel,
            borderColor: theme.border,
          },
          isWide
            ? {
                left: Math.max(16, Math.round((width - 720) / 2)),
                width: Math.min(width - 32, 720),
              }
            : { left: 12, right: 12 },
        ]}
      >
        <View style={styles.topLeft}>
          <View
            style={[
              styles.liveDot,
              {
                backgroundColor:
                  socketStatus === 'connected'
                    ? theme.moving
                    : socketStatus === 'connecting'
                      ? theme.idle
                      : theme.danger,
              },
            ]}
          />
          <View>
            <Text style={[styles.brandText, { color: theme.textPrimary }]}>AutoTrack</Text>
            <Text style={[styles.subText, { color: theme.textSecondary }]}>
              {metrics.moving} en route · {user.fullName}
            </Text>
          </View>
        </View>

        <View style={styles.topActions}>
          {updateInfo?.hasUpdate && (
            <Pressable
              onPress={() => triggerAppUpdate(updateInfo)}
              style={[styles.updateBtn, { backgroundColor: theme.brand }]}
            >
              <Ionicons name="cloud-download-outline" size={14} color="#FFFFFF" />
              <Text style={styles.updateBtnText}>v{updateInfo.latestVersion}</Text>
            </Pressable>
          )}
          <Pressable
            onPress={() => void refreshCars()}
            disabled={refreshing}
            style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
          >
            {refreshing ? (
              <ActivityIndicator size="small" color={theme.brand} />
            ) : (
              <Ionicons name="refresh-outline" size={18} color={theme.textPrimary} />
            )}
          </Pressable>
          <Pressable
            onPress={handleStopFollow}
            style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
          >
            <Ionicons name="scan-outline" size={18} color={theme.brand} />
          </Pressable>
          <Pressable
            onPress={() => setMapType((m) => (m === 'hybrid' ? 'standard' : 'hybrid'))}
            style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
          >
            <Ionicons
              name={mapType === 'hybrid' ? 'layers' : 'globe-outline'}
              size={18}
              color={theme.textPrimary}
            />
          </Pressable>
          <Pressable
            onPress={onLogout}
            style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
          >
            <Ionicons name="log-out-outline" size={18} color={theme.danger} />
          </Pressable>
        </View>
      </View>

      {loading && (
        <View style={[styles.loadingPill, { backgroundColor: theme.bgPanel }]}>
          <ActivityIndicator size="small" color={theme.brand} />
          <Text style={[styles.subText, { color: theme.textPrimary }]}>Chargement flotte…</Text>
        </View>
      )}

      {/* Selected Car Bottom Detail Sheet */}
      {selectedCar && drawerMode !== 'open' && (
        <View
          style={[
            styles.bottomSheet,
            {
              paddingBottom: insets.bottom + 14,
              backgroundColor: theme.bgPanel,
              borderColor: theme.border,
            },
            isWide
              ? {
                  left: Math.max(16, width - 376),
                  bottom: 16,
                  width: 360,
                  borderRadius: 20,
                  borderWidth: 1,
                }
              : { left: 0, right: 0 },
          ]}
        >
          <View style={styles.sheetHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
              <BrandBubble
                brand={selectedCar.brand}
                color={selectedCar.color}
                size={46}
                active={selectedCar.status === 'moving'}
                selected
              />
              <View style={{ flex: 1 }}>
                <View style={styles.plateRow}>
                  <View style={styles.plateBadge}>
                    <Text style={styles.plateText}>{selectedCar.plate}</Text>
                  </View>
                  <View
                    style={[
                      styles.statusPill,
                      { backgroundColor: `${getStatusColor(selectedCar.status)}22` },
                    ]}
                  >
                    <Text style={[styles.statusText, { color: getStatusColor(selectedCar.status) }]}>
                      {getStatusLabel(selectedCar.status)}
                    </Text>
                  </View>
                </View>
                <Text style={[styles.carTitle, { color: theme.textPrimary }]}>
                  {selectedCar.brand} {selectedCar.model}
                </Text>
              </View>
            </View>

            <Pressable
              onPress={handleStopFollow}
              style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
            >
              <Ionicons name="close" size={18} color={theme.danger} />
            </Pressable>
          </View>

          <View style={styles.statsRow}>
            <View style={[styles.statBox, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
              <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Vitesse</Text>
              <Text style={[styles.statVal, { color: theme.textPrimary }]}>
                {selectedCar.position ? Math.round(selectedCar.position.speed) : 0} km/h
              </Text>
            </View>
            <View style={[styles.statBox, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
              <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Contact</Text>
              <Text style={[styles.statVal, { color: theme.textPrimary }]}>
                {selectedCar.position?.ignition ? 'Allumé' : 'Éteint'}
              </Text>
            </View>
            <View style={[styles.statBox, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
              <Text style={[styles.statLabel, { color: theme.textSecondary }]}>Fournisseur</Text>
              <Text style={[styles.statVal, { color: theme.textPrimary }]} numberOfLines={1}>
                {selectedCar.gpsProvider || '—'}
              </Text>
            </View>
          </View>

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Pressable
              onPress={() => toggleCarAlert(selectedCar)}
              style={[
                styles.filterPill,
                {
                  backgroundColor: getAlertCfg(selectedCar.id).enabled ? `${theme.moving}22` : theme.bgRaised,
                  borderColor: getAlertCfg(selectedCar.id).enabled ? theme.moving : theme.border,
                },
              ]}
            >
              <Text style={{ fontSize: 11, fontWeight: '700', color: getAlertCfg(selectedCar.id).enabled ? theme.moving : theme.textSecondary }}>
                Alerte: {getAlertCfg(selectedCar.id).enabled ? 'ON' : 'OFF'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => cycleCarAlertSound(selectedCar)}
              style={[styles.filterPill, { flex: 1, backgroundColor: theme.bgRaised, borderColor: theme.border }]}
            >
              <Text style={{ fontSize: 11, fontWeight: '600', color: theme.textPrimary }} numberOfLines={1}>
                {ALERT_SOUNDS.find((s) => s.id === getAlertCfg(selectedCar.id).sound)?.label || 'Carillon'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => void playWebAlert(getAlertCfg(selectedCar.id).sound, buildTtsUrl(selectedCar))}
              style={[styles.filterPill, { backgroundColor: theme.brand, borderColor: theme.brand }]}
            >
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#FFFFFF' }}>Tester</Text>
            </Pressable>
          </View>
        </View>
      )}

      {/* Persistent Online Alert Toasts (Mobile / Landscape) */}
      {onlineAlerts.length > 0 && (
        <View
          style={[
            styles.toastStack,
            isLandscape
              ? { top: insets.top + 68, right: 12 }
              : { top: insets.top + 68, left: 12, right: 12, width: undefined },
          ]}
        >
          {onlineAlerts.map((a) => (
            <View key={a.id} style={[styles.toastCard, { backgroundColor: theme.bgPanel, borderColor: theme.moving }]}>
              <Pressable
                onPress={() => {
                  const found = cars.find((c) => c.id === a.carId);
                  if (found) handleSelectCar(found);
                }}
                style={{ flex: 1 }}
              >
                <Text style={{ fontSize: 11, fontWeight: '700', color: theme.moving }}>
                  Véhicule en ligne · {a.time}
                </Text>
                <Text style={{ fontSize: 13, fontWeight: '700', color: theme.textPrimary }}>
                  {a.brand} {a.model}
                </Text>
                <Text style={{ fontSize: 11, color: theme.textSecondary }}>{a.plate}</Text>
              </Pressable>
              <Pressable
                onPress={() => dismissOnlineAlert(a.id)}
                style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
              >
                <Ionicons name="close" size={16} color={theme.textSecondary} />
              </Pressable>
            </View>
          ))}
        </View>
      )}

      {/* Closed Floating Pill */}
      {!selectedCar && drawerMode === 'closed' && (
        <Pressable
          onPress={() => {
            setUserClosedDrawer(false);
            setDrawerMode(activeCars.length > 0 ? 'peek' : 'open');
          }}
          style={[
            styles.closedPill,
            {
              bottom: insets.bottom + 16,
              backgroundColor: theme.bgPanel,
              borderColor: theme.border,
            },
          ]}
        >
          <Ionicons name="chevron-up" size={16} color={theme.brand} />
          <Text style={[styles.itemTitle, { color: theme.textPrimary }]}>
            Flotte ({cars.length})
          </Text>
          {metrics.moving > 0 && (
            <View style={[styles.activeCountBadge, { backgroundColor: `${theme.moving}22` }]}>
              <View style={[styles.liveDot, { backgroundColor: theme.moving, width: 7, height: 7 }]} />
              <Text style={{ fontSize: 11, fontWeight: '700', color: theme.moving }}>
                {metrics.moving}
              </Text>
            </View>
          )}
        </Pressable>
      )}

      {/* Fleet List Bottom Drawer */}
      {(!selectedCar || drawerMode === 'open') && drawerMode !== 'closed' && (
        <View
          style={[
            styles.bottomSheet,
            {
              maxHeight: drawerMode === 'open' ? (isLandscape ? '82%' : '74%') : undefined,
              paddingBottom: insets.bottom + 10,
              backgroundColor: theme.bgPanel,
              borderColor: theme.border,
            },
            !isWide && { left: 0, right: 0 },
            isWide &&
              drawerMode === 'open' && {
                left: 16,
                top: insets.top + 74,
                bottom: 16,
                width: 360,
                maxHeight: undefined,
                borderRadius: 20,
                borderWidth: 1,
              },
            isWide &&
              drawerMode === 'peek' && {
                left: Math.max(16, Math.round((width - 560) / 2)),
                bottom: 16,
                width: Math.min(width - 32, 560),
                borderRadius: 20,
                borderWidth: 1,
              },
          ]}
        >
          <View {...panResponder.panHandlers} style={styles.drawerHandleRow}>
            <View style={styles.handleBar} />
            <View style={styles.drawerSummary}>
              <Pressable
                onPress={() =>
                  setDrawerMode((m) => (m === 'open' ? (activeCars.length > 0 ? 'peek' : 'closed') : 'open'))
                }
                style={{ flex: 1 }}
              >
                <Text style={[styles.carTitle, { color: theme.textPrimary }]}>
                  {drawerMode === 'peek'
                    ? `${activeCars.length} véhicule${activeCars.length > 1 ? 's' : ''} actif${activeCars.length > 1 ? 's' : ''}`
                    : `Flotte (${sortedFilteredCars.length})`}
                </Text>
                <Text style={[styles.subText, { color: theme.textSecondary }]}>
                  {metrics.moving} en route · {metrics.idle} à l'arrêt
                </Text>
              </Pressable>

              <View style={styles.topActions}>
                <Pressable
                  onPress={() =>
                    setDrawerMode((m) => (m === 'open' ? (activeCars.length > 0 ? 'peek' : 'closed') : 'open'))
                  }
                  style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
                >
                  <Ionicons
                    name={drawerMode === 'open' ? 'chevron-down' : 'chevron-up'}
                    size={16}
                    color={theme.textPrimary}
                  />
                </Pressable>
                <Pressable
                  onPress={() => {
                    setDrawerMode('closed');
                    setUserClosedDrawer(true);
                  }}
                  style={[styles.iconBtn, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}
                >
                  <Ionicons name="close" size={16} color={theme.textSecondary} />
                </Pressable>
              </View>
            </View>
          </View>

          {drawerMode === 'peek' && activeCars.length > 0 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.bubblesRow}
            >
              {activeCars.map((car) => (
                <Pressable
                  key={car.id}
                  onPress={() => handleSelectCar(car)}
                  style={styles.bubbleItem}
                >
                  <BrandBubble
                    brand={car.brand}
                    color={car.color}
                    size={52}
                    active
                    selected={car.id === selectedCarId}
                  />
                  <Text style={[styles.bubblePlate, { color: theme.textPrimary }]} numberOfLines={1}>
                    {car.plate}
                  </Text>
                  <Text style={[styles.bubbleSpeed, { color: theme.moving }]}>
                    {car.position ? `${Math.round(car.position.speed)} km/h` : '0 km/h'}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          )}

          {drawerMode === 'open' && (
            <>
              <View style={[styles.searchBox, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
                <Ionicons name="search" size={16} color={theme.textSecondary} />
                <TextInput
                  value={search}
                  onChangeText={setSearch}
                  placeholder="Rechercher plaque, marque, modèle…"
                  placeholderTextColor={theme.textSecondary}
                  style={[styles.searchInput, { color: theme.textPrimary }]}
                />
              </View>

              <View style={styles.filterRow}>
                {(
                  [
                    { key: 'all', label: `Tous (${metrics.total})` },
                    { key: 'moving', label: `En route (${metrics.moving})` },
                    { key: 'idle', label: `Arrêt (${metrics.idle})` },
                    { key: 'offline', label: `Hors (${metrics.offline})` },
                  ] as const
                ).map((t) => (
                  <Pressable
                    key={t.key}
                    onPress={() => setStatusFilter(t.key)}
                    style={[
                      styles.filterPill,
                      {
                        backgroundColor: statusFilter === t.key ? theme.brand : theme.bgRaised,
                        borderColor: theme.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: '600',
                        color: statusFilter === t.key ? '#FFFFFF' : theme.textSecondary,
                      }}
                    >
                      {t.label}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <FlatList
                data={sortedFilteredCars}
                keyExtractor={(item) => item.id}
                contentContainerStyle={{ gap: 8, paddingTop: 6 }}
                renderItem={({ item }) => (
                  <Pressable
                    onPress={() => handleSelectCar(item)}
                    style={[
                      styles.listItem,
                      { backgroundColor: theme.bgRaised, borderColor: theme.border },
                    ]}
                  >
                    <View style={styles.listLeft}>
                      <BrandBubble
                        brand={item.brand}
                        color={item.color}
                        size={40}
                        active={item.status === 'moving'}
                        selected={item.id === selectedCarId}
                      />
                      <View>
                        <Text style={[styles.itemTitle, { color: theme.textPrimary }]}>
                          {item.brand} {item.model}
                        </Text>
                        <Text style={[styles.subText, { color: theme.textSecondary }]}>
                          {item.plate}
                        </Text>
                      </View>
                    </View>
                    <Text style={[styles.speedText, { color: theme.textPrimary }]}>
                      {item.position ? `${Math.round(item.position.speed)} km/h` : '0 km/h'}
                    </Text>
                  </Pressable>
                )}
              />
            </>
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  desktopTopBar: {
    height: 56,
    borderBottomWidth: 1,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  desktopBody: {
    flex: 1,
    flexDirection: 'row',
    minHeight: 0,
  },
  desktopSidebar: {
    width: 340,
    borderRightWidth: 1,
    padding: 14,
    gap: 10,
  },
  desktopMapWrap: {
    flex: 1,
    position: 'relative',
  },
  desktopDetailDrawer: {
    width: 320,
    borderLeftWidth: 1,
    padding: 16,
    gap: 12,
  },
  topBar: {
    position: 'absolute',
    zIndex: 10,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  liveDot: { width: 9, height: 9, borderRadius: 999 },
  brandText: { fontSize: 15, fontWeight: '700' },
  subText: { fontSize: 11 },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  updateBtn: {
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  updateBtnText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingPill: {
    position: 'absolute',
    top: 110,
    zIndex: 10,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  bottomSheet: {
    position: 'absolute',
    bottom: 0,
    zIndex: 20,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 12,
  },
  drawerHandleRow: { alignItems: 'center', gap: 8 },
  handleBar: {
    width: 40,
    height: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(154,160,195,0.4)',
  },
  drawerSummary: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  plateRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  plateBadge: {
    backgroundColor: '#0B0D1A',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  plateText: { color: '#F3F4FA', fontSize: 12, fontWeight: '700' },
  statusPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  statusText: { fontSize: 11, fontWeight: '600' },
  carTitle: { fontSize: 16, fontWeight: '700' },
  statsRow: { flexDirection: 'row', gap: 8 },
  statBox: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
    gap: 2,
  },
  statLabel: { fontSize: 10 },
  statVal: { fontSize: 14, fontWeight: '700' },
  searchBox: {
    height: 38,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchInput: { flex: 1, fontSize: 13 },
  filterRow: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  filterPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  listItem: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  listLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  itemTitle: { fontSize: 13, fontWeight: '600' },
  speedText: { fontSize: 13, fontWeight: '700' },
  closedPill: {
    position: 'absolute',
    zIndex: 20,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
  },
  activeCountBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  bubblesRow: {
    gap: 14,
    paddingVertical: 4,
    paddingHorizontal: 2,
  },
  bubbleItem: {
    alignItems: 'center',
    width: 72,
    gap: 4,
  },
  bubblePlate: {
    fontSize: 10,
    fontWeight: '700',
  },
  bubbleSpeed: {
    fontSize: 10,
    fontWeight: '700',
  },
  toastStack: {
    position: 'absolute',
    zIndex: 999,
    width: 300,
    gap: 8,
  },
  toastCard: {
    borderRadius: 14,
    borderWidth: 1.5,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
});
