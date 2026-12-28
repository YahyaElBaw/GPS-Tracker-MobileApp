import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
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
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
const MapWebView = WebView as React.ComponentType<any>;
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
  buildTtsUrl,
  CarAlertConfig,
  loadAllCarAlerts,
  saveAllCarAlerts,
} from '../utils/alertSettings';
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

const LEAFLET_HTML = `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <style>
    html, body, #map { margin: 0; padding: 0; width: 100%; height: 100%; background: #111528; }
    .leaflet-control-attribution { display: none !important; }
  </style>
</head>
<body>
  <div id="map"></div>
  <script>
    var map = L.map('map', { center: [34.2, 10.1], zoom: 7, zoomControl: false });
    var tileLayer = L.tileLayer('https://mt0.google.com/vt/lyrs=y&hl=fr&x={x}&y={y}&z={z}', { maxZoom: 20 }).addTo(map);
    var markers = {};
    var followZoom = 15;
    var isFollowing = false;

    map.on('zoomend', function() {
      if (isFollowing) {
        followZoom = map.getZoom();
      }
    });

    function setMapType(type) {
      if (tileLayer) map.removeLayer(tileLayer);
      var url = type === 'hybrid'
        ? 'https://mt0.google.com/vt/lyrs=y&hl=fr&x={x}&y={y}&z={z}'
        : 'https://mt0.google.com/vt/lyrs=m&hl=fr&x={x}&y={y}&z={z}';
      tileLayer = L.tileLayer(url, { maxZoom: 20 }).addTo(map);
    }

    function updateMarkers(cars, selectedId) {
      var seen = {};
      cars.forEach(function(car) {
        if (!car.lat || !car.lng) return;
        seen[car.id] = true;
        var isSel = car.id === selectedId;
        var arrowHtml = (car.heading !== null && car.heading !== undefined)
          ? '<div style="position:absolute;inset:0;transform:rotate(' + car.heading + 'deg);display:flex;justify-content:center;align-items:flex-start;"><div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:8px solid ' + car.ringColor + ';"></div></div>'
          : '';
        var html = '<div style="position:relative;width:48px;height:48px;display:flex;align-items:center;justify-content:center;transform:scale(' + (isSel ? 1.15 : 1) + ');">'
          + arrowHtml
          + '<div style="width:30px;height:30px;border-radius:15px;background:' + car.bgHex + ';border:3px solid ' + car.ringColor + ';display:flex;align-items:center;justify-content:center;color:' + car.fgHex + ';font-size:12px;font-weight:800;box-shadow:0 2px 8px rgba(0,0,0,0.45);">'
          + car.letter
          + '</div></div>';
        var icon = L.divIcon({ className: '', html: html, iconSize: [48, 48], iconAnchor: [24, 24] });
        if (markers[car.id]) {
          markers[car.id].setLatLng([car.lat, car.lng]);
          markers[car.id].setIcon(icon);
        } else {
          var m = L.marker([car.lat, car.lng], { icon: icon }).addTo(map);
          m.on('click', function() {
            window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'selectCar', carId: car.id }));
          });
          markers[car.id] = m;
        }
      });
      Object.keys(markers).forEach(function(id) {
        if (!seen[id]) {
          map.removeLayer(markers[id]);
          delete markers[id];
        }
      });
    }

    function handleMsg(raw) {
      try {
        var msg = JSON.parse(raw);
        if (msg.type === 'markers') updateMarkers(msg.cars, msg.selectedId);
        else if (msg.type === 'mapType') setMapType(msg.value);
        else if (msg.type === 'focus') {
          isFollowing = true;
          map.setView([msg.lat, msg.lng], followZoom, { animate: true });
        }
        else if (msg.type === 'pan') map.panTo([msg.lat, msg.lng], { animate: true });
        else if (msg.type === 'fit' && msg.coords.length > 0) {
          isFollowing = false;
          map.fitBounds(L.latLngBounds(msg.coords), { padding: [60, 60] });
        }
        else if (msg.type === 'playAlert') { playAlert(msg.sound, msg.ttsUrl); }
        else if (msg.type === 'startAlert') { startAlert(msg.sound, msg.ttsUrl); }
        else if (msg.type === 'stopAlert') { stopAlert(); }
      } catch (e) {}
    }

    var alertCtx = null;
    var activeTts = null;
    var alarmInt = null;
    var alarmTout = null;

    function playTone(freq, off, dur, type, peak, endFreq) {
      if (!alertCtx) {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        alertCtx = new Ctx();
      }
      if (alertCtx.state === 'suspended') alertCtx.resume();
      var now = alertCtx.currentTime + off;
      var osc = alertCtx.createOscillator();
      var g = alertCtx.createGain();
      osc.type = type || 'sine';
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, now + dur);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(peak || 0.34, now + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(g);
      g.connect(alertCtx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    }

    function playAlert(sound, ttsUrl) {
      try {
        if (sound === 'radar') {
          playTone(1180, 0, 0.12, 'sine', 0.32);
          playTone(1180, 0.18, 0.12, 'sine', 0.32);
          playTone(1480, 0.36, 0.22, 'sine', 0.36);
        } else if (sound === 'bell') {
          playTone(880, 0, 0.35, 'triangle', 0.36);
          playTone(1320, 0.06, 0.35, 'sine', 0.24);
        } else if (sound === 'siren') {
          playTone(740, 0, 0.18, 'square', 0.18, 980);
          playTone(740, 0.24, 0.18, 'square', 0.18, 980);
        } else if (sound === 'engine') {
          playTone(140, 0, 0.28, 'sawtooth', 0.16, 320);
          playTone(523.25, 0.26, 0.22, 'triangle', 0.28);
        } else {
          playTone(523.25, 0, 0.18, 'sine', 0.32);
          playTone(783.99, 0.15, 0.28, 'sine', 0.36);
        }
      } catch (e) {}
      if (ttsUrl) {
        setTimeout(function() {
          try {
            if (activeTts) { activeTts.pause(); activeTts.currentTime = 0; }
            activeTts = new Audio(ttsUrl);
            activeTts.volume = 1;
            activeTts.play().catch(function() {});
          } catch (e) {}
        }, 650);
      }
    }

    function stopAlert() {
      if (alarmInt) { clearInterval(alarmInt); alarmInt = null; }
      if (alarmTout) { clearTimeout(alarmTout); alarmTout = null; }
      if (activeTts) { try { activeTts.pause(); activeTts.currentTime = 0; } catch (e) {} activeTts = null; }
    }

    function startAlert(sound, ttsUrl) {
      stopAlert();
      playAlert(sound, ttsUrl);
    }

    document.addEventListener('message', function(e) { handleMsg(e.data); });
    window.addEventListener('message', function(e) { handleMsg(e.data); });
  </script>
</body>
</html>`;

export default function MapScreen({ token, user, onLogout }: Props) {
  const scheme = useColorScheme();
  const theme = getTheme(scheme);
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const isWide = width >= 768;
  const isLandscape = width > height;
  const webViewRef = useRef<any>(null);
  const socketRef = useRef<Socket | null>(null);

  const [webReady, setWebReady] = useState(false);
  const [cars, setCars] = useState<CarWithLiveState[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [socketStatus, setSocketStatus] = useState<'connected' | 'connecting' | 'disconnected'>('connecting');
  const [mapType, setMapType] = useState<'hybrid' | 'standard'>('hybrid');
  const [selectedCarId, setSelectedCarId] = useState<string | null>(null);
  const [followCar, setFollowCar] = useState(false);
  const [drawerMode, setDrawerMode] = useState<'closed' | 'peek' | 'open'>('closed');
  const [userClosedDrawer, setUserClosedDrawer] = useState(false);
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
      postToMap({ type: 'playAlert', sound: prev.sound, ttsUrl: buildTtsUrl(car) });
    }
  }

  function cycleCarAlertSound(car: CarWithLiveState) {
    const prev = getAlertCfg(car.id);
    const idx = ALERT_SOUNDS.findIndex((s) => s.id === prev.sound);
    const nextSound = ALERT_SOUNDS[(idx + 1) % ALERT_SOUNDS.length].id;
    const next = { ...carAlerts, [car.id]: { ...prev, sound: nextSound } };
    setCarAlerts(next);
    void saveAllCarAlerts(next);
    postToMap({ type: 'playAlert', sound: nextSound, ttsUrl: buildTtsUrl(car) });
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
    postToMap({ type: 'stopAlert' });
  }

  const activeCars = useMemo(() => cars.filter((c) => c.status === 'moving'), [cars]);
  const selectedCar = useMemo(
    () => cars.find((c) => c.id === selectedCarId) || null,
    [cars, selectedCarId],
  );

  function postToMap(payload: object) {
    webViewRef.current?.postMessage(JSON.stringify(payload));
  }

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
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void refreshCars();
      }
    });
    return () => sub.remove();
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
                postToMap({ type: 'startAlert', sound: cfg.sound, ttsUrl: buildTtsUrl(c) });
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
        postToMap({ type: 'stopAlert' });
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
    if (!webReady) return;
    postToMap({ type: 'mapType', value: mapType });
  }, [webReady, mapType]);

  useEffect(() => {
    if (!webReady) return;
    const payload = sortedFilteredCars
      .filter(
        (c) =>
          !!c.position &&
          typeof c.position.lat === 'number' &&
          typeof c.position.lng === 'number' &&
          Number.isFinite(c.position.lat) &&
          Number.isFinite(c.position.lng),
      )
      .map((c) => {
        const bgHex = resolveCarHexColor(c.color);
        return {
          id: c.id,
          lat: c.position!.lat,
          lng: c.position!.lng,
          heading: typeof c.position!.heading === 'number' ? c.position!.heading : null,
          ringColor: c.id === selectedCarId ? theme.brand : getStatusColor(c.status),
          bgHex,
          fgHex: bgHex.toLowerCase() === '#ffffff' ? '#0B0D1A' : '#FFFFFF',
          letter: (c.brand || 'V')[0].toUpperCase(),
        };
      });
    postToMap({ type: 'markers', cars: payload, selectedId: selectedCarId });
  }, [webReady, sortedFilteredCars, selectedCarId, theme.brand]);

  useEffect(() => {
    if (
      !webReady ||
      !followCar ||
      !selectedCar?.position ||
      !Number.isFinite(selectedCar.position.lat) ||
      !Number.isFinite(selectedCar.position.lng)
    ) {
      return;
    }
    postToMap({ type: 'pan', lat: selectedCar.position.lat, lng: selectedCar.position.lng });
  }, [webReady, followCar, selectedCar?.position?.lat, selectedCar?.position?.lng]);

  function handleSelectCar(car: CarWithLiveState) {
    setSelectedCarId(car.id);
    setFollowCar(true);
    setDrawerMode(activeCars.length > 0 && !userClosedDrawer ? 'peek' : 'closed');
    if (
      car.position &&
      Number.isFinite(car.position.lat) &&
      Number.isFinite(car.position.lng)
    ) {
      postToMap({ type: 'focus', lat: car.position.lat, lng: car.position.lng, zoom: 15 });
    }
  }

  function handleStopFollow() {
    setFollowCar(false);
    setSelectedCarId(null);
    const coords = cars
      .filter(
        (c) =>
          !!c.position &&
          typeof c.position.lat === 'number' &&
          typeof c.position.lng === 'number' &&
          Number.isFinite(c.position.lat) &&
          Number.isFinite(c.position.lng),
      )
      .map((c) => [c.position!.lat, c.position!.lng]);
    if (coords.length > 0) {
      postToMap({ type: 'fit', coords });
    }
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.bgApp }]}>
      <MapWebView
        ref={webViewRef}
        source={{ html: LEAFLET_HTML }}
        style={StyleSheet.absoluteFill}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        onLoadEnd={() => {
          setWebReady(true);
          const coords = cars
            .filter((c) => c.position)
            .map((c) => [c.position!.lat, c.position!.lng]);
          if (coords.length > 0) postToMap({ type: 'fit', coords });
        }}
        onMessage={(e: WebViewMessageEvent) => {
          try {
            const msg = JSON.parse(e.nativeEvent.data);
            if (msg.type === 'selectCar') {
              const found = cars.find((c) => c.id === msg.carId);
              if (found) handleSelectCar(found);
            }
          } catch {
            // ignore
          }
        }}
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
              onPress={() => postToMap({ type: 'playAlert', sound: getAlertCfg(selectedCar.id).sound, ttsUrl: buildTtsUrl(selectedCar) })}
              style={[styles.filterPill, { backgroundColor: theme.brand, borderColor: theme.brand }]}
            >
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#FFFFFF' }}>Tester</Text>
            </Pressable>
          </View>
        </View>
      )}

      {/* Persistent Online Alert Toasts */}
      {onlineAlerts.length > 0 && (
        <View
          style={[
            styles.toastStack,
            isLandscape || isWide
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

      {/* Closed Floating Pill to Re-Open Fleet Slider */}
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

      {/* Fleet List Bottom Drawer (Peek Active Bubbles or Full List) */}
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
  topBar: {
    position: 'absolute',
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
