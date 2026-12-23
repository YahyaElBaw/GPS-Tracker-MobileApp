import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiClient } from '../api';
import { getTheme } from '../theme';
import { User } from '../types';
import { APP_VERSION, checkMobileUpdate, triggerAppUpdate, UpdateInfo } from '../utils/updater';

interface Props {
  onSuccess: (token: string, user: User) => void;
}

export default function LoginScreen({ onSuccess }: Props) {
  const scheme = useColorScheme();
  const theme = getTheme(scheme);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);

  useEffect(() => {
    let mounted = true;
    checkMobileUpdate().then((info) => {
      if (mounted && info?.hasUpdate) setUpdateInfo(info);
    });
    return () => {
      mounted = false;
    };
  }, []);

  async function handleLogin() {
    if (!email.trim() || !password) {
      setError('Veuillez saisir votre email et mot de passe.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.post('/auth/login', {
        email: email.trim(),
        password,
      });
      const { accessToken, user } = res.data;
      await AsyncStorage.setItem('auth_token', accessToken);
      await AsyncStorage.setItem('auth_user', JSON.stringify(user));
      onSuccess(accessToken, user);
    } catch (err: any) {
      if (!err.response) {
        setError('Impossible de joindre le serveur.');
      } else {
        setError(err.response?.data?.message || 'Email ou mot de passe incorrect');
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      style={[styles.container, { backgroundColor: theme.bgApp }]}
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
      <View style={[styles.card, { backgroundColor: theme.bgPanel, borderColor: theme.border }]}>
        <View style={styles.header}>
          <Image source={require('../../assets/icon.png')} style={styles.logo} />
          <Text style={[styles.versionText, { color: theme.textSecondary }]}>
            v{APP_VERSION}
          </Text>
          <Text style={[styles.title, { color: theme.textPrimary }]}>
            AutoTrack <Text style={{ color: theme.brand }}>LIVE</Text>
          </Text>
          <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
            Suivi GPS de flotte en temps réel
          </Text>
        </View>

        {updateInfo?.hasUpdate && (
          <Pressable
            onPress={() => triggerAppUpdate(updateInfo)}
            style={[
              styles.updateBanner,
              { backgroundColor: 'rgba(99,102,241,0.14)', borderColor: theme.brand },
            ]}
          >
            <Ionicons name="cloud-download-outline" size={16} color={theme.brand} />
            <Text style={[styles.updateBannerText, { color: theme.brand }]}>
              Mettre à jour l'app (v{updateInfo.latestVersion})
            </Text>
          </Pressable>
        )}

        {error ? (
          <View style={[styles.errorBox, { borderColor: 'rgba(244,63,94,0.35)' }]}>
            <Ionicons name="alert-circle" size={16} color={theme.danger} />
            <Text style={[styles.errorText, { color: theme.danger }]}>{error}</Text>
          </View>
        ) : null}

        <View style={styles.field}>
          <Text style={[styles.label, { color: theme.textSecondary }]}>EMAIL</Text>
          <View style={[styles.inputWrap, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
            <Ionicons name="mail-outline" size={18} color={theme.textSecondary} />
            <TextInput
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              placeholder="exemple@domaine.com"
              placeholderTextColor={theme.textSecondary}
              style={[styles.input, { color: theme.textPrimary }]}
            />
          </View>
        </View>

        <View style={styles.field}>
          <Text style={[styles.label, { color: theme.textSecondary }]}>MOT DE PASSE</Text>
          <View style={[styles.inputWrap, { backgroundColor: theme.bgRaised, borderColor: theme.border }]}>
            <Ionicons name="lock-closed-outline" size={18} color={theme.textSecondary} />
            <TextInput
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPassword}
              placeholder="••••••••"
              placeholderTextColor={theme.textSecondary}
              style={[styles.input, { color: theme.textPrimary }]}
            />
            <Pressable onPress={() => setShowPassword((v) => !v)} hitSlop={8}>
              <Ionicons
                name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                size={20}
                color={theme.textSecondary}
              />
            </Pressable>
          </View>
        </View>

        <Pressable
          onPress={handleLogin}
          disabled={loading}
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: theme.brand, opacity: loading || pressed ? 0.8 : 1 },
          ]}
        >
          {loading ? (
            <ActivityIndicator color="#FFFFFF" size="small" />
          ) : (
            <Text style={styles.buttonText}>Se connecter</Text>
          )}
        </Pressable>
      </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    borderRadius: 18,
    borderWidth: 1,
    padding: 24,
    gap: 16,
  },
  header: {
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  logo: {
    width: 60,
    height: 60,
    borderRadius: 14,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    marginTop: 2,
  },
  versionText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  updateBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  updateBannerText: {
    fontSize: 12,
    fontWeight: '700',
  },
  subtitle: {
    fontSize: 12,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    backgroundColor: 'rgba(244,63,94,0.12)',
  },
  errorText: {
    fontSize: 12,
    flex: 1,
  },
  field: {
    gap: 6,
  },
  label: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.6,
  },
  inputWrap: {
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  input: {
    flex: 1,
    fontSize: 14,
  },
  button: {
    height: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
});
