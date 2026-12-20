import React, { useEffect, useState } from 'react';
import { ActivityIndicator, View, useColorScheme } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import LoginScreen from './src/screens/LoginScreen';
import MapScreen from './src/screens/MapScreen';
import { getTheme } from './src/theme';
import { User } from './src/types';

export default function App() {
  const scheme = useColorScheme();
  const theme = getTheme(scheme);

  const [booting, setBooting] = useState(true);
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [savedToken, savedUser] = await Promise.all([
          AsyncStorage.getItem('auth_token'),
          AsyncStorage.getItem('auth_user'),
        ]);
        if (savedToken && savedUser) {
          setToken(savedToken);
          setUser(JSON.parse(savedUser));
        }
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  async function handleLogout() {
    await AsyncStorage.multiRemove(['auth_token', 'auth_user']);
    setToken(null);
    setUser(null);
  }

  return (
    <SafeAreaProvider>
      <StatusBar style={theme.isDark ? 'light' : 'dark'} />
      {booting ? (
        <View style={{ flex: 1, backgroundColor: theme.bgApp, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator size="large" color={theme.brand} />
        </View>
      ) : token && user ? (
        <MapScreen token={token} user={user} onLogout={handleLogout} />
      ) : (
        <LoginScreen
          onSuccess={(t, u) => {
            setToken(t);
            setUser(u);
          }}
        />
      )}
    </SafeAreaProvider>
  );
}
