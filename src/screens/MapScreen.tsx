import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  View,
} from 'react-native';
import MapView, { Marker } from 'react-native-maps';
import { io, Socket } from 'socket.io-client';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { API_BASE_URL, apiClient } from '../api';
import BrandBubble from '../components/BrandBubble';
import { getStatusColor, getStatusLabel, getTheme } from '../theme';
import { CarPosition, CarStatus, CarWithLiveState, User } from '../types';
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

const TUNISIA_REGION = {
  latitude: 34.2,
  longitude: 10.1,
  latitudeDelta: 3.5,
  longitudeDelta: 3.5,
};

export default function MapScreen({ token, user, onLogout }: Props) {
  const scheme = useColorScheme();
  const theme = getTheme(scheme);
  const insets = useSafeAreaInsets();
  const mapRef = useRef<MapView | null>(null);
  const socketRef = useRef<Socket | null>(null);

  const [cars, setCars] = useState<CarWithLiveState[]>([]);
  const [loading, setLoading] = useState(true);
  const [socketStatus, setSocketStatus] = useState<'connected' | 'connecting' | 'disconnected'>('connecting');
  const [mapType, setMapType] = useState<'hybrid' | 'standard'>('hybrid');
  const [selectedCarId, setSelectedCarId] = useState<string | null>(null);
  const [followCar, setFollowCar] = useState(false);
  const [drawerMode, setDrawerMode] = useState<'closed' | 'peek' | 'open'>('closed');
  const [userClosedDrawer, setUserClosedDrawer] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | CarStatus>('all');
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);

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

  const activeCars = useMemo(() => cars.filter((c) => c.status === 'moving'), [cars]);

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

  const selectedCar = useMemo(
    () => cars.find((c) => c.id === selectedCarId) || null,
    [cars, selectedCarId],
  );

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

  useEffect(() => {
    let mounted = true;

    async function init() {
      try {
        const res = await apiClient.get<CarWithLiveState[]>('/cars');
        if (!mounted) return;
        setCars(res.data);
        setTimeout(() => fitAllCars(res.data), 250);
      } catch {
        // handled by UI
      } finally {
        if (mounted) setLoading(false);
      }
    }

    init();

    const socket = io(`${API_BASE_URL}/live`, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 20,
      reconnectionDelay: 2000,
    });
    socketRef.current = socket;

    socket.on('connect', () => setSocketStatus('connected'));
    socket.on('disconnect', () => setSocketStatus('disconnected'));
    socket.on('connect_error', () => setSocketStatus('disconnected'));

    socket.on(
      'snapshot',
      (list: Array<{ carId: string; position: CarPosition | null; status: CarStatus }>) => {
        setCars((prev) => {
          const map = new Map(list.map((i) => [i.carId, i]));
          return prev.map((car) => {
            const upd = map.get(car.id);
            return upd && upd.position
              ? { ...car, position: upd.position, status: upd.status }
              : car;
          });
        });
      },
    );

    socket.on(
      'position:update',
      (payload: { carId: string; position: CarPosition; status: CarStatus }) => {
        setCars((prev) =>
          prev.map((car) =>
            car.id === payload.carId
              ? { ...car, position: payload.position, status: payload.status }
              : car,
          ),
        );
      },
    );

    socket.on('car:offline', (payload: { carId: string }) => {
      setCars((prev) =>
        prev.map((car) => (car.id === payload.carId ? { ...car, status: 'offline' } : car)),
      );
    });

    return () => {
      mounted = false;
      socket.disconnect();
    };
  }, [token]);

  useEffect(() => {
    if (followCar && selectedCar?.position && mapRef.current) {
      mapRef.current.animateToRegion(
        {
          latitude: selectedCar.position.lat,
          longitude: selectedCar.position.lng,
          latitudeDelta: 0.015,
          longitudeDelta: 0.015,
        },
        600,
      );
    }
  }, [followCar, selectedCar?.position?.lat, selectedCar?.position?.lng]);

  function fitAllCars(sourceCars: CarWithLiveState[] = cars) {
    const coords = sourceCars
      .filter((c) => c.position && Number.isFinite(c.position.lat) && Number.isFinite(c.position.lng))
      .map((c) => ({ latitude: c.position!.lat, longitude: c.position!.lng }));
    if (coords.length > 0 && mapRef.current) {
      mapRef.current.fitToCoordinates(coords, {
        edgePadding: { top: 90, right: 40, bottom: 180, left: 40 },
        animated: true,
      });
    }
  }

  function handleSelectCar(car: CarWithLiveState) {
    setSelectedCarId(car.id);
    setFollowCar(true);
    setDrawerMode(activeCars.length > 0 && !userClosedDrawer ? 'peek' : 'closed');
    if (car.position && mapRef.current) {
      mapRef.current.animateToRegion(
        {
          latitude: car.position.lat,
          longitude: car.position.lng,
          latitudeDelta: 0.012,
          longitudeDelta: 0.012,
        },
        600,
      );
    }
  }

  function handleStopFollow() {
    setFollowCar(false);
    setSelectedCarId(null);
    fitAllCars();
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.bgApp }]}>
      <MapView
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        initialRegion={TUNISIA_REGION}
        mapType={mapType}
        showsCompass={false}
      >
        {sortedFilteredCars.map((car) => {
          if (!car.position) return null;
          const isSelected = car.id === selectedCarId;
          const statusColor = getStatusColor(car.status);
          const hasHeading = typeof car.position.heading === 'number' && !Number.isNaN(car.position.heading);
          const ringColor = isSelected ? theme.brand : statusColor;
          return (
            <Marker
              key={car.id}
              coordinate={{ latitude: car.position.lat, longitude: car.position.lng }}
              anchor={{ x: 0.5, y: 0.5 }}
              onPress={() => handleSelectCar(car)}
              title={`${car.brand} ${car.model}`}
              description={`${car.plate} · ${Math.round(car.position.speed)} km/h`}
            >
              <View
                style={[
                  styles.markerWrapper,
                  { transform: [{ scale: isSelected ? 1.15 : 1 }] },
                ]}
              >
                {hasHeading && (
                  <View
                    style={[
                      styles.headingOrbit,
                      { transform: [{ rotate: `${car.position.heading}deg` }] },
                    ]}
                  >
                    <View
                      style={[
                        styles.headingArrow,
                        { borderBottomColor: ringColor },
                      ]}
                    />
                  </View>
                )}
                <View
                  style={[
                    styles.markerOuter,
                    {
                      borderColor: ringColor,
                      backgroundColor: car.color || '#181D36',
                    },
                  ]}
                >
                  <Ionicons
                    name="car-sport"
                    size={16}
                    color={car.color?.toLowerCase() === '#ffffff' ? '#0B0D1A' : '#FFFFFF'}
                  />
                </View>
              </View>
            </Marker>
          );
        })}
      </MapView>

      {/* Top Floating Bar */}
      <View
        style={[
          styles.topBar,
          {
            top: insets.top + 8,
            backgroundColor: theme.bgPanel,
            borderColor: theme.border,
          },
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
              style={[
                styles.updateBtn,
                { backgroundColor: theme.brand },
              ]}
            >
              <Ionicons name="cloud-download-outline" size={14} color="#FFFFFF" />
              <Text style={styles.updateBtnText}>v{updateInfo.latestVersion}</Text>
            </Pressable>
          )}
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
              maxHeight: drawerMode === 'open' ? '74%' : undefined,
              paddingBottom: insets.bottom + 10,
              backgroundColor: theme.bgPanel,
              borderColor: theme.border,
            },
          ]}
        >
          <View {...panResponder.panHandlers} style={styles.drawerHandleRow}>
            <View style={styles.handleBar} />
            <View style={styles.drawerSummary}>
              <Pressable
                onPress={() => setDrawerMode((m) => (m === 'open' ? (activeCars.length > 0 ? 'peek' : 'closed') : 'open'))}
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
                  onPress={() => setDrawerMode((m) => (m === 'open' ? (activeCars.length > 0 ? 'peek' : 'closed') : 'open'))}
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
    left: 12,
    right: 12,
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
  markerWrapper: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headingOrbit: {
    position: 'absolute',
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  headingArrow: {
    width: 0,
    height: 0,
    borderLeftWidth: 5,
    borderRightWidth: 5,
    borderBottomWidth: 8,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
  },
  markerOuter: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomSheet: {
    position: 'absolute',
    left: 0,
    right: 0,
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
});
