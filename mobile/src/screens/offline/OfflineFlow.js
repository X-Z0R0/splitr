import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Platform, View } from 'react-native';
import * as store from '../../lib/offline/store';
import { radio, TCP_PORT } from '../../lib/offline/radio';
import { computeOfflineBalances } from '../../lib/offline/balances';
import { formatDate, formatMoney, parseMoneyInput, todayISO } from '../../lib/format';
import { colors, spacing } from '../../theme';
import {
  Avatar, Badge, BodyText, Card, Chip, EmptyState, ErrorBanner, Field,
  MutedText, PrimaryButton, Screen, Title,
} from '../../components/UI';

/**
 * Offline (peer-to-peer) flow — no servers, no accounts, no internet.
 *
 * initialMode:
 *   'create' — this phone hosts: create a group, see nearby devices
 *              (UDP discovery), invite them; they accept in-app.
 *   'join'   — this phone joins: see nearby hosts (or enter host IP),
 *              tap to request joining; host accepts.
 *
 * After joining/creating, both phones keep expenses locally and merge
 * them with the Sync button whenever they share a Wi-Fi/hotspot again.
 * iPhone guests work the same way (client only — an Android hosts).
 */

export default function OfflineFlow({ initialMode = 'create', onExit }) {
  const [ready, setReady] = useState(false);
  const [identity, setIdentity] = useState(null);
  const [nameInput, setNameInput] = useState('');
  const [view, setView] = useState('lobby'); // lobby | group | addExpense | addSettlement
  const [currentGroupId, setCurrentGroupId] = useState(null);

  // Lobby state
  const [groupName, setGroupName] = useState('');
  const [currency, setCurrency] = useState('INR');
  const [lobbyGroupId, setLobbyGroupId] = useState(null);
  const [peers, setPeers] = useState([]);
  const [pendingRequests, setPendingRequests] = useState([]);
  const [pendingInvites, setPendingInvites] = useState([]);
  const [selfIp, setSelfIp] = useState(() => radio.getSelfIp());
  const [manualIp, setManualIp] = useState('');
  const [lobbyStatus, setLobbyStatus] = useState('');

  // Group state
  const [syncStatus, setSyncStatus] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [manualSyncIp, setManualSyncIp] = useState('');
  const [manualMemberName, setManualMemberName] = useState('');
  const [error, setError] = useState('');

  // Forms
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expPayer, setExpPayer] = useState(null);
  const [expParticipants, setExpParticipants] = useState([]);
  const [setFrom, setSetFrom] = useState(null);
  const [setTo, setSetTo] = useState(null);
  const [setAmount, setSetAmount] = useState('');
  const [setNote, setSetNote] = useState('');

  const modeRef = useRef(initialMode);
  const groupIdRef = useRef(null); // group currently open (or lobby group for host)
  const syncStatsRef = useRef({ added: 0 });
  const syncWaitersRef = useRef(new Map()); // groupId -> Set<() => void>
  const autoSyncedRef = useRef(false);
  const [, forceTick] = useState(0);

  const me = identity;
  const myId = me?.deviceId || null;
  const activeGroupId = view === 'lobby' ? lobbyGroupId : currentGroupId;
  const materialized = activeGroupId ? store.materialize(activeGroupId) : null;
  const group = materialized?.group || null;
  const members = materialized?.members || [];
  const iAmHost = Boolean(group && myId && group.hostDeviceId === myId);
  const lobbyGroup = lobbyGroupId ? store.getState().groups[lobbyGroupId] : null;
  const savedGroups = Object.values(store.getState().groups || {});

  const refresh = useCallback(() => forceTick((t) => t + 1), []);

  const openGroup = useCallback((gid) => {
    groupIdRef.current = gid;
    setCurrentGroupId(gid);
    setView('group');
    setError('');
    autoSyncedRef.current = false;
    const g = store.getState().groups[gid];
    if (g) {
      const isHost = g.hostDeviceId === store.getIdentity()?.deviceId;
      radio.setLobby({ groupId: gid, groupName: g.name, role: isHost ? 'host' : 'guest' });
    }
  }, []);

  // ---- incoming radio events -------------------------------------------------
  useEffect(() => {
    let unsub;
    let cancelled = false;
    (async () => {
      await store.loadStore();
      if (cancelled) return;
      setIdentity(store.getIdentity());
      setReady(true);
      await radio.start();
      if (cancelled) return;
      if (Platform.OS === 'web') {
        setLobbyStatus('Offline (hotspot) mode is not available in the web version. Use online mode instead — it works in the browser.');
        setError('Offline (hotspot) mode is not available in the web version. Use online mode instead — it works in the browser.');
      }
      if (initialMode === 'join') radio.setLobby({ role: 'guest' });

      unsub = radio.onEvent(async (event) => {
        const { kind, msg, fromIp, conn } = event;
        const identityNow = store.getIdentity();
        const myNowId = identityNow?.deviceId;

        if (kind === 'unavailable') {
          setLobbyStatus('Offline (hotspot) mode is not available in the web version. Use online mode instead — it works in the browser.');
          setError('Offline (hotspot) mode is not available in the web version. Use online mode instead — it works in the browser.');
          return;
        }

        if (kind === 'self_ip') {
          setSelfIp(event.ip);
          return;
        }

        if (kind === 'peer') {
          setPeers(store.listPeers());
          return;
        }

        // Remember peer IP learned from any TCP message (works even if UDP
        // broadcast is blocked on a hotspot).
        if (msg?.deviceId && fromIp) {
          store.upsertPeer({ deviceId: msg.deviceId, name: msg.name || 'Device', ip: fromIp });
        }

        if (kind === 'invite') {
          if (!myNowId || msg.toDeviceId !== myNowId) return;
          const inviteItem = {
            groupId: msg.groupId,
            groupName: msg.groupName || 'Group',
            currency: msg.currency || 'INR',
            hostDeviceId: msg.hostDeviceId,
            hostName: msg.hostName || 'A host',
            syncToken: msg.syncToken,
            fromIp,
            conn,
          };
          setPendingInvites((prev) => (prev.some((i) => i.groupId === inviteItem.groupId) ? prev : [...prev, inviteItem]));
          Alert.alert(
            `${inviteItem.hostName} invited you`,
            `Join offline group "${inviteItem.groupName}"?`,
            [
              {
                text: 'Decline',
                onPress: () => respondToInvite(inviteItem, false),
              },
              {
                text: 'Accept',
                onPress: () => respondToInvite(inviteItem, true),
              },
            ],
            { cancelable: true },
          );
          return;
        }

        if (kind === 'join_request') {
          if (!msg.deviceId) return;
          const allGroups = Object.values(store.getState().groups || {});
          let hostGroupId = groupIdRef.current;
          if (!hostGroupId && msg.groupId) {
            const hinted = store.getState().groups[msg.groupId];
            if (hinted && hinted.hostDeviceId === myNowId) hostGroupId = hinted.id;
          }
          if (!hostGroupId) {
            const hosted = allGroups.filter((grp) => grp.hostDeviceId === myNowId);
            if (hosted.length > 0) hostGroupId = hosted[hosted.length - 1].id;
          }
          if (!hostGroupId) {
            try {
              conn.send({ kind: 'join_rejected', groupId: msg.groupId || null, reason: 'Host has not created an offline group yet.' });
            } catch {}
            return;
          }
          const g = store.getState().groups[hostGroupId];
          if (!g || g.hostDeviceId !== myNowId) {
            try {
              conn.send({ kind: 'join_rejected', groupId: msg.groupId || hostGroupId, reason: 'That device is not the host of this group.' });
            } catch {}
            return;
          }
          setPendingRequests((prev) => {
            if (prev.some((p) => p.deviceId === msg.deviceId)) return prev;
            return [...prev, { deviceId: msg.deviceId, name: msg.name || 'Device', ip: fromIp, conn, groupId: msg.groupId || hostGroupId }];
          });
          return;
        }

        if (kind === 'join_rejected') {
          setLobbyStatus(msg.reason || 'The host declined your join request.');
          return;
        }

        if (kind === 'invite_response') {
          if (!msg.accept) {
            setLobbyStatus(`${msg.name || 'Device'} declined the invitation.`);
            return;
          }
          if (msg.ops?.length) await store.applyOps(msg.ops);
          const gid = msg.groupId || groupIdRef.current;
          if (gid) {
            const g = store.getState().groups[gid];
            const payload = { kind: 'welcome', groupId: gid, ops: store.opsForGroup(gid) };
            let sent = false;
            try { sent = conn.send(payload); } catch {}
            if (!sent) {
              const targetIp = fromIp || store.peerIp(msg.deviceId);
              if (targetIp) {
                try {
                  const replyConn = await radio.connectTo(targetIp);
                  replyConn.send(payload);
                  setTimeout(() => { try { replyConn.close(); } catch {} }, 8000);
                } catch {}
              }
            }
            if (g) setLobbyStatus(`${msg.name || 'Device'} joined ${g.name}.`);
            refresh();
          }
          return;
        }

        if (kind === 'welcome') {
          if (msg.ops?.length) await store.applyOps(msg.ops);
          if (msg.groupId && fromIp) await store.setGroupHostIp(msg.groupId, fromIp);
          if (msg.groupId) openGroup(msg.groupId);
          return;
        }

        if (kind === 'sync_hello') {
          const g = store.getState().groups[msg.groupId];
          if (!g || !msg.groupId) return;
          if (msg.syncToken && g.syncToken && msg.syncToken !== g.syncToken) return;
          if (msg.deviceId === g.hostDeviceId && fromIp) {
            await store.setGroupHostIp(msg.groupId, fromIp);
          }
          conn.send({
            kind: 'sync_ops',
            groupId: msg.groupId,
            deviceId: myNowId,
            name: identityNow?.name,
            ops: store.missingOpsFor(msg.groupId, msg.opIds || []),
          });
          conn.send({
            kind: 'sync_want',
            groupId: msg.groupId,
            deviceId: myNowId,
            name: identityNow?.name,
            opIds: store.opIdsForGroup(msg.groupId),
          });
          return;
        }

        if (kind === 'sync_want') {
          const gid = msg.groupId;
          if (!gid) return;
          conn.send({
            kind: 'sync_ops',
            groupId: gid,
            deviceId: myNowId,
            name: identityNow?.name,
            ops: store.missingOpsFor(gid, msg.opIds || []),
          });
          return;
        }

        if (kind === 'sync_ops') {
          const gid = msg.groupId;
          if (msg.ops?.length) {
            const added = await store.applyOps(msg.ops);
            syncStatsRef.current.added += added;
            refresh();
          }
          if (gid && syncWaitersRef.current.has(gid)) {
            const waiters = [...syncWaitersRef.current.get(gid)];
            syncWaitersRef.current.delete(gid);
            for (const resolve of waiters) resolve();
          }
        }
      });
    })();
    const peerTimer = setInterval(() => setPeers(store.listPeers()), 1200);
    return () => {
      cancelled = true;
      if (unsub) unsub();
      clearInterval(peerTimer);
      radio.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep lobby beacon in sync when host creates a lobby group.
  useEffect(() => {
    if (view === 'lobby' && lobbyGroupId && lobbyGroup) {
      radio.setLobby({ groupId: lobbyGroupId, groupName: lobbyGroup.name, role: 'host' });
      groupIdRef.current = lobbyGroupId;
    }
  }, [view, lobbyGroupId, lobbyGroup]);

  const saveName = async () => {
    const clean = nameInput.trim();
    if (!clean) return setError('Enter your name.');
    setError('');
    const id = await store.setIdentityName(clean);
    setIdentity(id);
    radio.setLobby({ role: initialMode === 'join' ? 'guest' : 'host' });
    await radio.start();
  };

  // ---- host actions ----------------------------------------------------------
  const createLobbyGroup = async () => {
    setError('');
    if (!groupName.trim()) return setError('Enter a group name.');
    const g = await store.createGroup({ name: groupName.trim(), currency });
    setLobbyGroupId(g.id);
    groupIdRef.current = g.id;
    radio.setLobby({ groupId: g.id, groupName: g.name, role: 'host' });
    setLobbyStatus(`Group "${g.name}" created. Invite devices below — keep this screen open.`);
    refresh();
  };

  const invitePeer = async (peer) => {
    const gid = lobbyGroupId || currentGroupId;
    if (!gid || !peer.ip) return setLobbyStatus('Waiting to detect that device on Wi-Fi…');
    const g = store.getState().groups[gid];
    setLobbyStatus(`Inviting ${peer.name}…`);
    try {
      const conn = await radio.connectTo(peer.ip);
      conn.send({
        kind: 'invite',
        toDeviceId: peer.deviceId,
        groupId: gid,
        groupName: g.name,
        currency: g.currency,
        syncToken: g.syncToken,
        hostDeviceId: myId,
        hostName: me?.name,
        deviceId: myId,
        name: me?.name,
      });
      setLobbyStatus(`Invitation sent to ${peer.name}. Waiting for them to accept…`);
      setTimeout(() => { try { conn.close(); } catch {} }, 120000);
    } catch (e) {
      setLobbyStatus(e.message || 'Could not reach that device.');
    }
  };

  const acceptJoinRequest = async (req) => {
    const gid = req.groupId || lobbyGroupId || currentGroupId;
    if (!gid) return;
    await store.addMemberOp(gid, req.deviceId, req.name, myId);
    const ops = store.opsForGroup(gid);
    let sent = false;
    try {
      if (req.conn && !req.conn.closed) {
        sent = req.conn.send({ kind: 'welcome', groupId: gid, deviceId: myId, name: me?.name, ops });
      }
    } catch {}
    if (!sent) {
      try {
        const conn = await radio.connectTo(req.ip);
        conn.send({ kind: 'welcome', groupId: gid, deviceId: myId, name: me?.name, ops });
        setTimeout(() => { try { conn.close(); } catch {} }, 8000);
      } catch (e) {
        setLobbyStatus(e.message || 'Could not reach that device.');
        return;
      }
    }
    setPendingRequests((prev) => prev.filter((p) => p.deviceId !== req.deviceId));
    setLobbyStatus(`${req.name} joined the group.`);
    refresh();
  };

  const declineJoinRequest = (req) => {
    try { req.conn?.send({ kind: 'join_rejected', groupId: req.groupId }); } catch {}
    setPendingRequests((prev) => prev.filter((p) => p.deviceId !== req.deviceId));
  };

  const respondToInvite = async (invite, accept) => {
    const identityNow = store.getIdentity();
    const myNowId = identityNow?.deviceId;
    setPendingInvites((prev) => prev.filter((i) => i.groupId !== invite.groupId));
    if (!myNowId) return;

    if (!accept) {
      try {
        invite.conn?.send({ kind: 'invite_response', accept: false, deviceId: myNowId, name: identityNow?.name });
      } catch {}
      return;
    }

    await store.recordGroup({
      id: invite.groupId,
      name: invite.groupName,
      currency: invite.currency || 'INR',
      hostDeviceId: invite.hostDeviceId,
      hostIp: invite.fromIp,
      syncToken: invite.syncToken,
    });
    const memberOp = await store.addMemberOp(invite.groupId, myNowId, identityNow?.name, myNowId);
    let sent = false;
    try {
      sent = Boolean(invite.conn?.send({
        kind: 'invite_response', accept: true, deviceId: myNowId,
        name: identityNow?.name, groupId: invite.groupId, ops: [memberOp],
      }));
    } catch {}
    if (!sent && invite.fromIp) {
      try {
        const replyConn = await radio.connectTo(invite.fromIp);
        replyConn.send({
          kind: 'invite_response', accept: true, deviceId: myNowId,
          name: identityNow?.name, groupId: invite.groupId, ops: [memberOp],
        });
        setTimeout(() => { try { replyConn.close(); } catch {} }, 15000);
      } catch (e) {
        setLobbyStatus(e.message || 'Could not reach host to finish joining.');
      }
    }
  };

  const addManualMember = async () => {
    const clean = manualMemberName.trim();
    if (!clean || !currentGroupId) return;
    setError('');
    await store.addMemberOp(currentGroupId, store.randomId('mem-'), clean, myId);
    setManualMemberName('');
    refresh();
  };

  const syncWithIp = async (targetIp) => {
    const gid = groupIdRef.current;
    const ip = String(targetIp || '').trim();
    if (!gid || !ip || syncing) return;
    const g = store.getState().groups[gid];
    const idNow = store.getIdentity();
    if (!g || !idNow) return;
    setSyncing(true);
    syncStatsRef.current = { added: 0 };
    let conn;
    try {
      conn = await radio.connectTo(ip, TCP_PORT, 5000);
      const replied = await new Promise((resolve) => {
        let settled = false;
        const finish = (ok) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const set = syncWaitersRef.current.get(gid);
          if (set) {
            set.delete(onReply);
            if (set.size === 0) syncWaitersRef.current.delete(gid);
          }
          resolve(ok);
        };
        const onReply = () => finish(true);
        const timer = setTimeout(() => finish(false), 3500);
        if (!syncWaitersRef.current.has(gid)) syncWaitersRef.current.set(gid, new Set());
        syncWaitersRef.current.get(gid).add(onReply);
        const sent = conn.send({
          kind: 'sync_hello',
          groupId: gid,
          syncToken: g.syncToken,
          deviceId: idNow.deviceId,
          name: idNow.name,
          opIds: store.opIdsForGroup(gid),
        });
        if (!sent) finish(false);
      });
      if (replied) {
        await new Promise((r) => setTimeout(r, 400));
        const added = syncStatsRef.current.added;
        setSyncStatus(added > 0 ? `Synced with ${ip} ✓ — received ${added} new transaction(s).` : `Synced with ${ip} ✓ — up to date.`);
      } else {
        setSyncStatus(`No response from ${ip}. Make sure Splitr is open to this group on that phone.`);
      }
    } catch (e) {
      setSyncStatus(e.message || `Could not reach ${ip}.`);
    } finally {
      try { conn?.close(); } catch {}
      setSyncing(false);
      refresh();
    }
  };

  // ---- guest actions ---------------------------------------------------------
  const requestJoin = async (ip, hostGroupIdHint) => {
    setError('');
    if (!ip) return setError('Enter the host IP address.');
    setLobbyStatus(`Connecting to ${ip}…`);
    try {
      const conn = await radio.connectTo(ip);
      conn.send({
        kind: 'join_request',
        deviceId: myId,
        name: me?.name,
        groupId: hostGroupIdHint || null,
      });
      setLobbyStatus('Request sent. Waiting for the host to accept… keep this screen open.');
      setTimeout(() => { try { conn.close(); } catch {} }, 120000);
    } catch (e) {
      setLobbyStatus(e.message || 'Could not reach host.');
    }
  };

  // ---- sync ------------------------------------------------------------------
  const syncNow = useCallback(async () => {
    const gid = groupIdRef.current;
    if (!gid || syncing) return;
    const g = store.getState().groups[gid];
    const idNow = store.getIdentity();
    if (!g || !idNow) return;
    const mat = store.materialize(gid);
    const others = mat.members.filter((m) => m.user_id !== idNow.deviceId);
    if (others.length === 0) {
      setSyncStatus('No one else in this group yet — invite someone first.');
      return;
    }
    setSyncing(true);
    syncStatsRef.current = { added: 0 };
    const lines = [];
    let syncedCount = 0;

    for (const member of others) {
      let ip = store.peerIp(member.user_id);
      if (!ip && member.user_id === g.hostDeviceId) ip = g.hostIp;
      if (!ip) {
        lines.push(`${member.display_name}: not reachable (open Splitr on their phone on this Wi-Fi)`);
        continue;
      }
      let conn;
      try {
        conn = await radio.connectTo(ip, TCP_PORT, 5000);
        const replied = await new Promise((resolve) => {
          let settled = false;
          const finish = (ok) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const set = syncWaitersRef.current.get(gid);
            if (set) {
              set.delete(onReply);
              if (set.size === 0) syncWaitersRef.current.delete(gid);
            }
            resolve(ok);
          };
          const onReply = () => finish(true);
          const timer = setTimeout(() => finish(false), 3500);
          if (!syncWaitersRef.current.has(gid)) syncWaitersRef.current.set(gid, new Set());
          syncWaitersRef.current.get(gid).add(onReply);

          const sent = conn.send({
            kind: 'sync_hello',
            groupId: gid,
            syncToken: g.syncToken,
            deviceId: idNow.deviceId,
            name: idNow.name,
            opIds: store.opIdsForGroup(gid),
          });
          if (!sent) finish(false);
        });
        if (replied) {
          // Give the reverse sync_want -> sync_ops response a brief window to flush.
          await new Promise((r) => setTimeout(r, 400));
          syncedCount += 1;
          lines.push(`${member.display_name}: synced`);
        } else {
          lines.push(`${member.display_name}: no response (is this group open on their phone?)`);
        }
      } catch (e) {
        lines.push(`${member.display_name}: ${e.message || 'unreachable'}`);
      } finally {
        try { conn?.close(); } catch {}
      }
    }
    const added = syncStatsRef.current.added;
    if (syncedCount === 0) {
      setSyncStatus(`Could not sync with any member.\n${lines.join('\n')}`);
    } else if (added > 0) {
      setSyncStatus(`Synced ✓ — received ${added} new transaction(s).\n${lines.join('\n')}`);
    } else {
      setSyncStatus(`Synced ✓ — up to date.\n${lines.join('\n')}`);
    }
    setSyncing(false);
    refresh();
  }, [syncing]);

  // Auto-sync once when a group is opened (best effort, silent).
  useEffect(() => {
    if (view === 'group' && currentGroupId && !autoSyncedRef.current) {
      autoSyncedRef.current = true;
      const t = setTimeout(() => { syncNow().catch(() => {}); }, 600);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [view, currentGroupId, syncNow]);

  // ---- expense / settlement forms --------------------------------------------
  const openAddExpense = () => {
    setError('');
    setExpDesc(''); setExpAmount('');
    setExpPayer(myId);
    setExpParticipants(members.map((m) => m.user_id));
    setView('addExpense');
  };

  const saveExpense = async () => {
    setError('');
    if (!currentGroupId) return;
    const amountCents = parseMoneyInput(expAmount);
    if (!expDesc.trim()) return setError('Enter a description.');
    if (!amountCents) return setError('Enter an amount greater than zero.');
    if (!expPayer) return setError('Select who paid.');
    if (!expParticipants.length) return setError('Select at least one person to split with.');
    const base = Math.floor(amountCents / expParticipants.length);
    let remainder = amountCents - base * expParticipants.length;
    const shares = expParticipants.map((uid) => {
      const extra = remainder > 0 ? 1 : 0;
      if (extra) remainder -= 1;
      return { memberId: uid, shareCents: base + extra };
    });
    await store.upsertExpense(currentGroupId, {
      description: expDesc.trim(),
      amountCents,
      currency: group?.currency || 'INR',
      paidBy: expPayer,
      shares,
      date: todayISO(),
      category: 'general',
    });
    setView('group');
    refresh();
  };

  const saveSettlement = async () => {
    setError('');
    if (!currentGroupId) return;
    const amountCents = parseMoneyInput(setAmount);
    if (!setFrom || !setTo) return setError('Select who paid and who received.');
    if (setFrom === setTo) return setError('Sender and recipient must be different.');
    if (!amountCents) return setError('Enter an amount greater than zero.');
    await store.addSettlement(currentGroupId, {
      from: setFrom, to: setTo, amountCents, note: setNote.trim() || null, date: todayISO(),
    });
    setSetAmount('');
    setSetNote('');
    setView('group');
    refresh();
  };

  // ---- render helpers ----------------------------------------------------------
  const nameOf = (id) => members.find((m) => m.user_id === id)?.display_name || 'Unknown';
  const { balances, transfers, totalSpent } = materialized
    ? computeOfflineBalances(members, materialized.expenses, materialized.settlements)
    : { balances: [], transfers: [], totalSpent: 0 };
  const myNet = balances.find((b) => b.user_id === myId)?.net_cents || 0;
  const cur = group?.currency || 'INR';
  const discoveredHosts = peers.filter((p) => p.role === 'host' && p.groupId);
  const discoveredDevices = peers.filter((p) => p.deviceId !== myId);

  if (!ready) {
    return (
      <Screen>
        <Title>Offline mode</Title>
        <MutedText>Starting radio…</MutedText>
      </Screen>
    );
  }

  if (!me) {
    return (
      <Screen>
        <Title>Offline mode</Title>
        <MutedText style={{ marginBottom: spacing.md }}>
          No account needed. Pick the name other phones will see on this Wi-Fi.
        </MutedText>
        <ErrorBanner message={error} />
        <Field label="Your name" value={nameInput} onChangeText={setNameInput}
          placeholder="e.g. Deepak" autoCapitalize="words" />
        <PrimaryButton title="Continue" onPress={saveName} />
        <PrimaryButton title="Back" tone="secondary" onPress={onExit} style={{ marginTop: spacing.sm }} />
      </Screen>
    );
  }

  if (view === 'addExpense') {
    return (
      <Screen>
        <Title>Add expense</Title>
        <ErrorBanner message={error} />
        <Field label="Description" value={expDesc} onChangeText={setExpDesc} placeholder="Dinner" autoCapitalize="sentences" />
        <Field label={`Amount (${cur})`} value={expAmount} onChangeText={setExpAmount} placeholder="0.00" keyboardType="decimal-pad" />
        <MutedText style={{ marginBottom: 6 }}>Paid by</MutedText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: spacing.md }}>
          {members.map((m) => (
            <Chip key={m.user_id} label={m.display_name} selected={expPayer === m.user_id} onPress={() => setExpPayer(m.user_id)} />
          ))}
        </View>
        <MutedText style={{ marginBottom: 6 }}>Split equally between</MutedText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: spacing.md }}>
          {members.map((m) => (
            <Chip
              key={m.user_id}
              label={m.display_name}
              selected={expParticipants.includes(m.user_id)}
              onPress={() => setExpParticipants((prev) => (prev.includes(m.user_id)
                ? prev.filter((x) => x !== m.user_id)
                : [...prev, m.user_id]))}
            />
          ))}
        </View>
        <PrimaryButton title="Save expense (stored on this phone)" onPress={saveExpense} />
        <PrimaryButton title="Cancel" tone="secondary" onPress={() => setView('group')} style={{ marginTop: spacing.sm }} />
      </Screen>
    );
  }

  if (view === 'addSettlement') {
    return (
      <Screen>
        <Title>Record payment</Title>
        <ErrorBanner message={error} />
        <MutedText style={{ marginBottom: 6 }}>From (paid by)</MutedText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: spacing.md }}>
          {members.map((m) => (
            <Chip key={m.user_id} label={m.display_name} selected={setFrom === m.user_id} onPress={() => setSetFrom(m.user_id)} />
          ))}
        </View>
        <MutedText style={{ marginBottom: 6 }}>To (received by)</MutedText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: spacing.md }}>
          {members.map((m) => (
            <Chip key={m.user_id} label={m.display_name} selected={setTo === m.user_id} onPress={() => setSetTo(m.user_id)} />
          ))}
        </View>
        <Field label={`Amount (${cur})`} value={setAmount} onChangeText={setSetAmount} placeholder="0.00" keyboardType="decimal-pad" />
        <Field label="Note (optional)" value={setNote} onChangeText={setNote} placeholder="UPI transfer" autoCapitalize="sentences" />
        <PrimaryButton title="Save payment" onPress={saveSettlement} />
        <PrimaryButton title="Cancel" tone="secondary" onPress={() => setView('group')} style={{ marginTop: spacing.sm }} />
      </Screen>
    );
  }

  if (view === 'group' && group) {
    return (
      <Screen>
        <Title>{group.name}</Title>
        <MutedText style={{ marginBottom: spacing.sm }}>
          {iAmHost ? 'You are the host. ' : ''}
          {members.length} member(s) · offline group
          {selfIp ? ` · IP ${selfIp}:${TCP_PORT}` : ''}
        </MutedText>
        <ErrorBanner message={error} />

        <Card style={{ marginBottom: spacing.md }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View>
              <MutedText>Total spent</MutedText>
              <BodyText style={{ fontSize: 22, fontWeight: '800' }}>{formatMoney(totalSpent, cur)}</BodyText>
            </View>
            {myNet > 0 ? <Badge tone="positive">You get {formatMoney(myNet, cur)}</Badge>
              : myNet < 0 ? <Badge tone="negative">You owe {formatMoney(-myNet, cur)}</Badge>
                : <Badge>Settled up</Badge>}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: spacing.md }}>
            {members.map((m) => (
              <View key={m.user_id} style={{ flexDirection: 'row', alignItems: 'center', marginRight: 10, marginBottom: 4 }}>
                <Avatar name={m.display_name} size={26} />
                <MutedText style={{ marginLeft: 6 }}>{m.display_name}{m.user_id === myId ? ' (you)' : ''}</MutedText>
              </View>
            ))}
          </View>
        </Card>

        <PrimaryButton title={syncing ? 'Syncing…' : '⟳ Sync now'} onPress={syncNow} loading={syncing} />
        {syncStatus ? <MutedText style={{ marginTop: 6 }}>{syncStatus}</MutedText> : null}
        <MutedText style={{ marginTop: 4, marginBottom: spacing.md }}>
          Both phones must be on the same Wi-Fi/hotspot with Splitr open. Sync merges everyone's transactions.
        </MutedText>

        <Card style={{ marginBottom: spacing.md }}>
          <BodyText style={{ fontWeight: '700', marginBottom: 6 }}>Sync directly by IP (if auto-discovery is blocked)</BodyText>
          <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'center' }}>
            <View style={{ flex: 1 }}>
              <Field label="" value={manualSyncIp} onChangeText={setManualSyncIp}
                placeholder="192.168.43.1" autoCapitalize="none" keyboardType="numeric" />
            </View>
            <PrimaryButton title="Sync IP" style={{ paddingVertical: 10, paddingHorizontal: 14 }}
              disabled={!manualSyncIp.trim() || syncing} onPress={() => syncWithIp(manualSyncIp)} />
          </View>
        </Card>

        <Card style={{ marginBottom: spacing.md }}>
          <BodyText style={{ fontWeight: '700', marginBottom: 6 }}>Add person manually (no second phone needed)</BodyText>
          <View style={{ flexDirection: 'row', gap: spacing.sm, alignItems: 'center' }}>
            <View style={{ flex: 1 }}>
              <Field label="" value={manualMemberName} onChangeText={setManualMemberName}
                placeholder="Friend's name" autoCapitalize="words" />
            </View>
            <PrimaryButton title="+ Add" style={{ paddingVertical: 10, paddingHorizontal: 14 }}
              disabled={!manualMemberName.trim()} onPress={addManualMember} />
          </View>
        </Card>

        {iAmHost ? (
          <Card style={{ marginBottom: spacing.md }}>
            <BodyText style={{ fontWeight: '700', marginBottom: 6 }}>Invite a device on this Wi-Fi</BodyText>
            {discoveredDevices.length === 0 ? (
              <MutedText>No devices detected yet — ask them to open Splitr → Offline → Join on this hotspot.</MutedText>
            ) : discoveredDevices.map((p) => (
              <View key={p.deviceId} style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <BodyText>{p.name} <MutedText>· {p.ip}</MutedText></BodyText>
                <PrimaryButton title="Invite" style={{ paddingVertical: 6, paddingHorizontal: 12 }} onPress={() => invitePeer(p)} />
              </View>
            ))}
            {pendingRequests.map((r) => (
              <View key={r.deviceId} style={{ marginTop: 8, padding: 10, backgroundColor: colors.primaryLight, borderRadius: 10 }}>
                <BodyText style={{ fontWeight: '700' }}>{r.name} wants to join</BodyText>
                <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: 8 }}>
                  <PrimaryButton title="Accept" style={{ flex: 1, paddingVertical: 8 }} onPress={() => acceptJoinRequest(r)} />
                  <PrimaryButton title="Decline" tone="secondary" style={{ flex: 1, paddingVertical: 8 }} onPress={() => declineJoinRequest(r)} />
                </View>
              </View>
            ))}
          </Card>
        ) : null}

        <View style={{ flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.md }}>
          <PrimaryButton title="+ Expense" style={{ flex: 1 }} onPress={openAddExpense} />
          <PrimaryButton
            title="Record payment" tone="secondary" style={{ flex: 1 }}
            onPress={() => { setSetFrom(myId); setSetTo(members.find((m) => m.user_id !== myId)?.user_id || null); setView('addSettlement'); }}
          />
        </View>

        <BodyText style={{ fontWeight: '700', marginBottom: spacing.sm }}>Suggested payments</BodyText>
        {transfers.length === 0 ? (
          <Card><MutedText>Everyone is settled up 🎉</MutedText></Card>
        ) : transfers.map((t, i) => (
          <Card key={i} style={{ marginBottom: spacing.sm }}>
            <BodyText style={{ fontWeight: '700' }}>{nameOf(t.from_user)} → {nameOf(t.to_user)}</BodyText>
            <MutedText>{formatMoney(t.amount_cents, cur)}</MutedText>
          </Card>
        ))}

        <BodyText style={{ fontWeight: '700', marginTop: spacing.md, marginBottom: spacing.sm }}>Expenses (on this phone)</BodyText>
        {(materialized?.expenses || []).length === 0 ? (
          <EmptyState title="No expenses yet" subtitle="Add the first expense — it syncs when you press Sync on the hotspot." />
        ) : (materialized.expenses.map((e) => (
          <Card key={e.id} style={{ marginBottom: spacing.sm }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <View style={{ flex: 1 }}>
                <BodyText style={{ fontWeight: '700' }}>{e.description}</BodyText>
                <MutedText>{nameOf(e.paidBy)} paid · {formatDate(e.date || new Date(e.createdAt).toISOString())}</MutedText>
                <MutedText>{(e.shares || []).map((s) => `${nameOf(s.memberId).split(' ')[0]}: ${formatMoney(s.shareCents, cur)}`).join('  ·  ')}</MutedText>
              </View>
              <BodyText style={{ fontWeight: '700', color: colors.primary }}>{formatMoney(e.amountCents, cur)}</BodyText>
            </View>
            <MutedText style={{ marginTop: 6, textAlign: 'right', color: colors.negative }}
              onPress={async () => {
                await store.deleteExpense(currentGroupId, e.id);
                refresh();
              }}>
              Delete
            </MutedText>
          </Card>
        )))}

        <BodyText style={{ fontWeight: '700', marginTop: spacing.md, marginBottom: spacing.sm }}>Payments</BodyText>
        {(materialized?.settlements || []).length === 0 ? (
          <EmptyState title="No payments recorded" subtitle="Record a payment when someone settles their debt." />
        ) : (materialized.settlements.map((s) => (
          <Card key={s.id} style={{ marginBottom: spacing.sm }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <View style={{ flex: 1 }}>
                <BodyText style={{ fontWeight: '700' }}>{nameOf(s.from)} → {nameOf(s.to)}</BodyText>
                <MutedText>{formatDate(s.date || new Date(s.createdAt).toISOString())}{s.note ? ` · ${s.note}` : ''}</MutedText>
              </View>
              <BodyText style={{ fontWeight: '700', color: colors.positive }}>{formatMoney(s.amountCents, cur)}</BodyText>
            </View>
            <MutedText style={{ marginTop: 6, textAlign: 'right', color: colors.negative }}
              onPress={async () => {
                await store.deleteSettlement(currentGroupId, s.id);
                refresh();
              }}>
              Delete
            </MutedText>
          </Card>
        )))}

        <PrimaryButton title="Back to menu" tone="secondary" onPress={onExit} style={{ marginTop: spacing.lg }} />
      </Screen>
    );
  }

  // ---- lobby -------------------------------------------------------------------
  const isCreate = initialMode === 'create';
  return (
    <Screen>
      <Title>{isCreate ? 'Create offline group' : 'Join offline group'}</Title>
      <MutedText style={{ marginBottom: spacing.md }}>
        {isCreate
          ? 'You are the host. Create a group, then invite devices on this hotspot.'
          : 'You are a guest. Pick a host on this hotspot, or enter its IP below.'}
      </MutedText>
      <ErrorBanner message={error} />
      {lobbyStatus ? (
        <View style={{ backgroundColor: colors.primaryLight, borderRadius: 10, padding: 12, marginBottom: spacing.md }}>
          <BodyText style={{ color: colors.primary }}>{lobbyStatus}</BodyText>
        </View>
      ) : null}

      {isCreate ? (
        <>
          {selfIp ? (
            <MutedText style={{ marginBottom: spacing.sm }}>
              Your IP: {selfIp} (port {TCP_PORT})
            </MutedText>
          ) : null}
          {!lobbyGroupId ? (
            <>
              <Field label="Group name" value={groupName} onChangeText={setGroupName} placeholder="Goa trip" autoCapitalize="words" />
              <Field label="Currency" value={currency} onChangeText={(t) => setCurrency(t.toUpperCase())} placeholder="INR" autoCapitalize="characters" maxLength={3} />
              <PrimaryButton title="Create group" onPress={createLobbyGroup} />
            </>
          ) : (
            <>
              <Badge tone="positive">Hosting: {lobbyGroup?.name}</Badge>
              <PrimaryButton title="Open group" onPress={() => openGroup(lobbyGroupId)} style={{ marginTop: spacing.md }} />
            </>
          )}

          <BodyText style={{ fontWeight: '700', marginTop: spacing.lg, marginBottom: 6 }}>
            Devices on this Wi-Fi {lobbyGroupId ? '' : '(create the group first)'}
          </BodyText>
          {discoveredDevices.length === 0 ? (
            <MutedText>None detected yet. Ask them to open Splitr → Offline → Join group on this hotspot, and keep this screen open.</MutedText>
          ) : discoveredDevices.map((p) => (
            <Card key={p.deviceId} style={{ marginBottom: spacing.sm }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <View>
                  <BodyText style={{ fontWeight: '700' }}>{p.name}</BodyText>
                  <MutedText>{p.ip || 'address pending…'}</MutedText>
                </View>
                <PrimaryButton title="Invite" disabled={!lobbyGroupId} style={{ paddingVertical: 8, paddingHorizontal: 14 }} onPress={() => invitePeer(p)} />
              </View>
            </Card>
          ))}

          {pendingRequests.length > 0 ? (
            <>
              <BodyText style={{ fontWeight: '700', marginTop: spacing.md, marginBottom: 6 }}>Waiting for your approval</BodyText>
              {pendingRequests.map((r) => (
                <Card key={r.deviceId} style={{ marginBottom: spacing.sm }}>
                  <BodyText style={{ fontWeight: '700' }}>{r.name} wants to join</BodyText>
                  <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: 8 }}>
                    <PrimaryButton title="Accept" style={{ flex: 1, paddingVertical: 8 }} onPress={() => acceptJoinRequest(r)} />
                    <PrimaryButton title="Decline" tone="secondary" style={{ flex: 1, paddingVertical: 8 }} onPress={() => declineJoinRequest(r)} />
                  </View>
                </Card>
              ))}
            </>
          ) : null}
        </>
      ) : (
        <>
          {pendingInvites.length > 0 ? (
            <>
              <BodyText style={{ fontWeight: '700', marginBottom: 6 }}>Pending invitations</BodyText>
              {pendingInvites.map((inv) => (
                <Card key={inv.groupId} style={{ marginBottom: spacing.sm }}>
                  <BodyText style={{ fontWeight: '700' }}>{inv.hostName} invited you to "{inv.groupName}"</BodyText>
                  <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: 8 }}>
                    <PrimaryButton title="Accept" style={{ flex: 1, paddingVertical: 8 }} onPress={() => respondToInvite(inv, true)} />
                    <PrimaryButton title="Decline" tone="secondary" style={{ flex: 1, paddingVertical: 8 }} onPress={() => respondToInvite(inv, false)} />
                  </View>
                </Card>
              ))}
            </>
          ) : null}

          <BodyText style={{ fontWeight: '700', marginBottom: 6 }}>Hosts creating groups</BodyText>
          {discoveredHosts.length === 0 ? (
            <MutedText>No hosts detected yet. Ask the host to open Splitr → Offline → Create group on this hotspot.</MutedText>
          ) : discoveredHosts.map((p) => (
            <Card key={p.deviceId} style={{ marginBottom: spacing.sm }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <View>
                  <BodyText style={{ fontWeight: '700' }}>{p.groupName || 'Offline group'}</BodyText>
                  <MutedText>by {p.name} · {p.ip}</MutedText>
                </View>
                <PrimaryButton title="Join" style={{ paddingVertical: 8, paddingHorizontal: 14 }} onPress={() => requestJoin(p.ip, p.groupId)} />
              </View>
            </Card>
          ))}

          <BodyText style={{ fontWeight: '700', marginTop: spacing.lg, marginBottom: 6 }}>Or connect manually</BodyText>
          <Field label="Host IP address" value={manualIp} onChangeText={setManualIp}
            placeholder="192.168.43.1" autoCapitalize="none" keyboardType="numeric" />
          <PrimaryButton title={`Connect to host :${TCP_PORT}`} onPress={() => requestJoin(manualIp.trim(), null)} />
        </>
      )}

      {savedGroups.length > 0 ? (
        <>
          <BodyText style={{ fontWeight: '700', marginTop: spacing.lg, marginBottom: 6 }}>Your saved offline groups</BodyText>
          {savedGroups.map((g) => (
            <Card key={g.id} style={{ marginBottom: spacing.sm }} onPress={() => openGroup(g.id)}>
              <BodyText style={{ fontWeight: '700' }}>{g.name}</BodyText>
              <MutedText>Tap to open · syncs when you press Sync inside</MutedText>
            </Card>
          ))}
        </>
      ) : null}

      <PrimaryButton title="Back" tone="secondary" onPress={onExit} style={{ marginTop: spacing.lg }} />
    </Screen>
  );
}
