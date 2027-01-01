import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { NavigationContainer, DefaultTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';

import { getSupabase } from './lib/supabase';
import { loadCloudConfig, subscribeCloudConfig } from './lib/cloudConfig';
import { AuthContext } from './lib/authContext';
import { readCache, cacheKeys } from './lib/cache';
import { subscribe } from './lib/cacheEvents';
import { bootstrapBackgroundSync } from './lib/bootstrap';
import { startRealtime, stopRealtime, onRealtimeEvent } from './lib/realtime';
import { startLiveSocket, stopLiveSocket } from './lib/websocket';
import { tryAutoGoogleSignIn, signOutWithGoogle, completeWebOAuthCallback } from './lib/googleAuth';
import { getLocalSession, setLocalSession, clearLocalSession } from './lib/localSession';
import { colors } from './theme';
import { LoadingState } from './components/UI';

import AuthScreen from './screens/AuthScreen';
import GroupsScreen from './screens/GroupsScreen';
import GroupDetailScreen from './screens/GroupDetailScreen';
import AddGroupScreen from './screens/AddGroupScreen';
import JoinGroupScreen from './screens/JoinGroupScreen';
import AddExpenseScreen from './screens/AddExpenseScreen';
import AddSettlementScreen from './screens/AddSettlementScreen';
import InviteScreen from './screens/InviteScreen';
import ProfileScreen from './screens/ProfileScreen';
import OfflineFlow from './screens/offline/OfflineFlow';

const Stack = createNativeStackNavigator();
const Tabs = createBottomTabNavigator();

const navTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    primary: colors.primary,
    background: colors.background,
    card: colors.surface,
    text: colors.text,
    border: colors.border,
  },
};

function MainTabs() {
  return (
    <Tabs.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.muted,
        tabBarIcon: ({ color, size }) => {
          const icon = route.name === 'Groups' ? 'people-outline' : 'person-circle-outline';
          return <Ionicons name={icon} size={size} color={color} />;
        },
      })}
    >
      <Tabs.Screen name="Groups" component={GroupsScreen} />
      <Tabs.Screen name="Profile" component={ProfileScreen} />
    </Tabs.Navigator>
  );
}

function RootNavigator() {
  return (
    <Stack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: colors.surface },
        headerTintColor: colors.text,
        headerTitleStyle: { fontWeight: '700' },
      }}
    >
      <Stack.Screen name="Main" component={MainTabs} options={{ headerShown: false }} />
      <Stack.Screen name="GroupDetail" component={GroupDetailScreen}
        options={({ route }) => ({ title: route.params.groupName || 'Group' })} />
      <Stack.Screen name="AddGroup" component={AddGroupScreen} options={{ title: 'New group' }} />
      <Stack.Screen name="JoinGroup" component={JoinGroupScreen} options={{ title: 'Join group' }} />
      <Stack.Screen name="AddExpense" component={AddExpenseScreen}
        options={({ route }) => ({ title: route.params.editingExpense ? 'Edit expense' : 'Add expense' })} />
      <Stack.Screen name="AddSettlement" component={AddSettlementScreen} options={{ title: 'Record payment' }} />
      <Stack.Screen name="Invite" component={InviteScreen} options={{ title: 'Invite friends' }} />
    </Stack.Navigator>
  );
}

function AppContent() {
  const insets = useSafeAreaInsets();
  const [session, setSession] = useState(null); // Supabase session (cloud mode)
  const [localSession, setLocalSessionState] = useState(null); // hotspot/local session
  const [booted, setBooted] = useState(false);
  const [offlineMode, setOfflineMode] = useState(null); // null | 'create' | 'join'
  const [profile, setProfile] = useState(null);
  const [notification, setNotification] = useState(null);
  const timerRef = useRef(null);

  useEffect(() => {
    let unsubscribeAuth;
    let unsubscribeConfig;
    let cancelled = false;

    async function attachSupabase() {
      if (unsubscribeAuth) {
        unsubscribeAuth();
        unsubscribeAuth = null;
      }
      const client = getSupabase();
      if (!client) {
        setSession(null);
        return;
      }
      const { data } = await client.auth.getSession();
      if (cancelled) return;
      setSession(data.session ?? null);

      // Native Google one-tap: if this phone has a Google account and the
      // user signed in with Google before, sign in silently on launch.
      if (!data.session) {
        try {
          await tryAutoGoogleSignIn();
        } catch {
          // no-op: fall through to the normal sign-in screen
        }
      }

      const { data: { subscription } } = client.auth.onAuthStateChange((_event, next) => {
        setSession(next);
      });
      unsubscribeAuth = () => subscription.unsubscribe();
    }

    (async () => {
      try {
        await loadCloudConfig();
        // Web OAuth return (Google button): exchange the code/token in
        // the URL for a session before reading it below.
        await completeWebOAuthCallback().catch(() => {});

        // Show cached profile immediately, before network/auth checks finish.
        const cached = await readCache(cacheKeys.me);
        if (cached && !cancelled) setProfile(cached);

        // Hotspot/local session from a previous visit.
        const storedLocal = await getLocalSession().catch(() => null);
        if (storedLocal && !cancelled) setLocalSessionState(storedLocal);

        await attachSupabase();
        unsubscribeConfig = subscribeCloudConfig(() => {
          attachSupabase().catch(() => {});
        });
      } catch {
        // Boot continues to the sign-in screen either way.
      } finally {
        if (!cancelled) setBooted(true);
      }
    })();
    return () => {
      cancelled = true;
      if (unsubscribeAuth) unsubscribeAuth();
      if (unsubscribeConfig) unsubscribeConfig();
    };
  }, []);

  const effectiveUser = session?.user || localSession?.user || null;
  const effectiveUserId = effectiveUser?.id || null;

  const loginLocal = useCallback(async (next) => {
    await setLocalSession(next);
    setLocalSessionState(next);
  }, []);

  const enterOffline = useCallback((mode) => setOfflineMode(mode || 'create'), []);
  const exitOffline = useCallback(() => setOfflineMode(null), []);

  const logout = useCallback(async () => {
    await clearLocalSession().catch(() => {});
    setLocalSessionState(null);
    setSession(null);
    signOutWithGoogle().catch(() => {});
    const client = getSupabase();
    if (client) {
      try { await client.auth.signOut(); } catch {}
    }
  }, []);

  useEffect(() => {
    if (!effectiveUserId) {
      setProfile(null);
      stopRealtime();
      stopLiveSocket();
      return undefined;
    }

    const unsubProfile = subscribe(cacheKeys.me, (fresh) => setProfile(fresh));
    // Sequential background refresh: profile -> groups -> each group detail.
    bootstrapBackgroundSync();
    startRealtime(effectiveUserId);
    startLiveSocket();
    const unsubEvents = onRealtimeEvent((event) => {
      setNotification(event);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setNotification(null), 4500);
    });

    return () => {
      unsubProfile();
      unsubEvents();
      stopRealtime();
      stopLiveSocket();
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [effectiveUserId]);

  if (!booted) {
    return <LoadingState label="Starting Splitr…" />;
  }

  return (
    <AuthContext.Provider value={{
      user: effectiveUser, profile, localSession, loginLocal, logout, enterOffline, exitOffline,
    }}>
      <StatusBar style="dark" />
      <NavigationContainer theme={navTheme}>
        {effectiveUser ? <RootNavigator />
          : offlineMode ? <OfflineFlow key={offlineMode} initialMode={offlineMode} onExit={exitOffline} />
            : <AuthScreen />}
      </NavigationContainer>
      {notification ? (
        <View pointerEvents="none" style={[styles.toast, { top: insets.top + 8 }]}>
          <Ionicons name="notifications-outline" size={18} color={colors.white} />
          <Text style={styles.toastText} numberOfLines={2}>{notification.message}</Text>
        </View>
      ) : null}
    </AuthContext.Provider>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppContent />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  toast: {
    position: 'absolute', left: 16, right: 16, zIndex: 99,
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: colors.primaryDark, borderRadius: 12, paddingVertical: 12, paddingHorizontal: 14,
    shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 8, elevation: 6,
  },
  toastText: { color: colors.white, fontSize: 14, fontWeight: '600', flex: 1 },
});
