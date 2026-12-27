import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { NavigationContainer, DefaultTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';

import { isConfigured } from './config';
import { supabase } from './lib/supabase';
import { AuthContext } from './lib/authContext';
import { apiGet } from './api/client';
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

export default function App() {
  const [session, setSession] = useState(undefined);
  const [profile, setProfile] = useState(null);

  useEffect(() => {
    if (!supabase) return undefined;
    supabase.auth.getSession().then(({ data }) => setSession(data.session ?? null));
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
    });
    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!session?.user?.id) {
      setProfile(null);
      return;
    }
    apiGet('/me').then(({ profile: p }) => setProfile(p)).catch(() => {});
  }, [session?.user?.id]);

  if (!isConfigured || !supabase) {
    return (
      <SafeAreaProvider>
        <View style={styles.center}>
          <Text style={styles.title}>Setup required</Text>
          <Text style={styles.message}>
            Copy mobile/.env.example to mobile/.env and fill in EXPO_PUBLIC_SUPABASE_URL,
            EXPO_PUBLIC_SUPABASE_ANON_KEY and EXPO_PUBLIC_API_URL. Then restart Expo.
          </Text>
        </View>
      </SafeAreaProvider>
    );
  }

  if (session === undefined) {
    return <LoadingState label="Starting Splitr…" />;
  }

  return (
    <SafeAreaProvider>
      <AuthContext.Provider value={{ user: session?.user || null, profile }}>
        <StatusBar style="dark" />
        <NavigationContainer theme={navTheme}>
          {session ? <RootNavigator /> : <AuthScreen />}
        </NavigationContainer>
      </AuthContext.Provider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, backgroundColor: colors.background },
  title: { fontSize: 22, fontWeight: '800', color: colors.text, marginBottom: 12 },
  message: { fontSize: 15, color: colors.muted, lineHeight: 22, textAlign: 'center' },
});
