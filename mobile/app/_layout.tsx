import { useEffect, createContext, useContext, useState } from 'react';
import { Tabs, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { ActivityIndicator, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  TOKEN_KEY,
  USER_KEY,
  resetGuestSession,
  setTokenGetter,
  setUnauthorizedHandler,
} from '../services/api';

const ACTIVE   = '#0066FF';
const INACTIVE = '#9CA3AF';
const BG       = '#FFFFFF';
const BORDER   = '#E5E7EB';

// ── Auth Context ──────────────────────────────────────────────────────────────
type AuthUser = { id: string; email: string } | null;

type AuthContextType = {
  user: AuthUser;
  token: string | null;
  isLoaded: boolean;
  guestSessionExpired: boolean;
  signIn: (token: string, user: AuthUser) => Promise<void>;
  signOut: () => Promise<void>;
};

export const AuthContext = createContext<AuthContextType>({
  user: null, token: null, isLoaded: false, guestSessionExpired: false,
  signIn: async () => {}, signOut: async () => {},
});

export const useAuthContext = () => useContext(AuthContext);

// ── Root Layout ───────────────────────────────────────────────────────────────
export default function RootLayout() {
  const router = useRouter();
  const [token, setToken]     = useState<string | null>(null);
  const [user, setUser]       = useState<AuthUser>(null);
  const [isLoaded, setLoaded] = useState(false);
  const [guestSessionExpired, setGuestSessionExpired] = useState(false);

  // Restore persisted session on launch
  useEffect(() => {
    (async () => {
      try {
        const [savedToken, savedUser] = await Promise.all([
          SecureStore.getItemAsync(TOKEN_KEY),
          SecureStore.getItemAsync(USER_KEY),
        ]);
        if (savedToken && savedUser) {
          setToken(savedToken);
          setUser(JSON.parse(savedUser));
          setTokenGetter(() => Promise.resolve(savedToken));
        }
      } catch {
        // ignore storage errors on first launch
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  // Register centralized 401 handler for registered and guest sessions
  useEffect(() => {
    setUnauthorizedHandler(async (kind) => {
      if (kind === 'registered') {
        setToken(null);
        setUser(null);
        setTokenGetter(() => Promise.resolve(null));
        router.replace('/sign-in');
      } else {
        setGuestSessionExpired(true);
      }
    });
    return () => setUnauthorizedHandler(null);
  }, [router]);

  const signIn = async (newToken: string, newUser: AuthUser) => {
    await SecureStore.setItemAsync(TOKEN_KEY, newToken);
    await SecureStore.setItemAsync(USER_KEY, JSON.stringify(newUser));
    setToken(newToken);
    setUser(newUser);
    setGuestSessionExpired(false);
    setTokenGetter(() => Promise.resolve(newToken));
  };

  const signOut = async () => {
    await Promise.all([
      SecureStore.deleteItemAsync(TOKEN_KEY),
      SecureStore.deleteItemAsync(USER_KEY),
    ]);
    setToken(null);
    setUser(null);
    setTokenGetter(() => Promise.resolve(null));
  };

  const handleExpiredSignIn = () => {
    setGuestSessionExpired(false);
    router.replace('/sign-in');
  };

  const handleStartNewGuest = async () => {
    await resetGuestSession();
    setGuestSessionExpired(false);
  };

  if (!isLoaded) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
        <ActivityIndicator size="large" color={ACTIVE} />
      </View>
    );
  }

  return (
    <AuthContext.Provider value={{ user, token, isLoaded, guestSessionExpired, signIn, signOut }}>
      <Tabs
        screenOptions={{
          tabBarActiveTintColor: ACTIVE,
          tabBarInactiveTintColor: INACTIVE,
          tabBarStyle: {
            backgroundColor: BG,
            borderTopColor: BORDER,
            borderTopWidth: 1,
            paddingBottom: 8,
            paddingTop: 6,
            height: 64,
            shadowColor: '#000',
            shadowOffset: { width: 0, height: -2 },
            shadowOpacity: 0.06,
            shadowRadius: 8,
            elevation: 12,
          },
          tabBarLabelStyle: { fontSize: 11, fontWeight: '600', marginTop: 2 },
          headerShown: false,
        }}
      >
        <Tabs.Screen
          name="index"
          options={{
            title: 'Home',
            tabBarIcon: ({ color, focused }: { color: string; focused: boolean }) => (
              <Ionicons name={focused ? 'home' : 'home-outline'} size={22} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="tasks"
          options={{
            title: 'Tasks',
            tabBarIcon: ({ color, focused }: { color: string; focused: boolean }) => (
              <Ionicons name={focused ? 'checkbox' : 'checkbox-outline'} size={22} color={color} />
            ),
          }}
        />
        <Tabs.Screen
          name="sign-in"
          options={{ href: null }}
        />
      </Tabs>

      <Modal visible={guestSessionExpired} transparent animationType="fade">
        <View style={styles.backdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Session Expired</Text>
            <Text style={styles.modalBody}>
              Your guest session has expired. To avoid orphaning your existing tasks, a new guest ID was not created automatically. Sign in or start a new guest session.
            </Text>
            <TouchableOpacity style={styles.primaryBtn} onPress={handleExpiredSignIn}>
              <Text style={styles.primaryBtnText}>Sign In</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.secondaryBtn} onPress={handleStartNewGuest}>
              <Text style={styles.secondaryBtnText}>Start New Guest Session</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </AuthContext.Provider>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
    gap: 12,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#111827',
  },
  modalBody: {
    fontSize: 14,
    lineHeight: 20,
    color: '#4B5563',
  },
  primaryBtn: {
    backgroundColor: ACTIVE,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 15,
  },
  secondaryBtn: {
    borderWidth: 1,
    borderColor: BORDER,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: '#374151',
    fontWeight: '600',
    fontSize: 14,
  },
});
