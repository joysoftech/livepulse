/**
 * Real-time transport layer for LivePulse.
 * Uses PeerJS (WebRTC) for cross-device live sessions on static hosting (GitHub Pages)
 * plus BroadcastChannel for instant same-browser multi-tab testing.
 */
(function (global) {
  const PEER_PREFIX = 'livepulse-v1-';
  const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ];

  function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  function generatePasscode() {
    return String(Math.floor(1000 + Math.random() * 9000));
  }

  function generateClientId() {
    return 'p_' + Math.random().toString(36).slice(2, 10);
  }

  class HostTransport {
    constructor({ roomCode, passcode, onPeerCountChange, onMessage, onReady, onError }) {
      this.roomCode = (roomCode || generateRoomCode()).toUpperCase();
      this.passcode = passcode || '';
      this.onPeerCountChange = onPeerCountChange || (() => {});
      this.onMessage = onMessage || (() => {});
      this.onReady = onReady || (() => {});
      this.onError = onError || (() => {});

      this.peer = null;
      this.connections = new Map(); // clientId -> DataConnection (authenticated)
      this.localClients = new Set(); // clientIds via BroadcastChannel (authenticated)
      this.bc = null;
      this.lastState = null;
      this.destroyed = false;
    }

    setPasscode(newPasscode) {
      this.passcode = String(newPasscode || '').trim();
    }

    _isPasscodeValid(provided) {
      if (!this.passcode) return true;
      return String(provided || '').trim().toUpperCase() === this.passcode.toUpperCase();
    }

    start() {
      // 1. Same-browser BroadcastChannel for local multi-tab testing
      if ('BroadcastChannel' in window) {
        this.bc = new BroadcastChannel(`lp_room_${this.roomCode}`);
        this.bc.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || msg._fromHost) return;
          if (msg.type === 'hello') {
            if (!this._isPasscodeValid(msg.passcode)) {
              this.bc.postMessage({
                _fromHost: true,
                type: 'auth_error',
                targetClientId: msg.clientId,
                message: msg.passcode ? 'Incorrect passcode. Please try again.' : 'Passcode required to join this session.',
              });
              return;
            }
            this.localClients.add(msg.clientId);
            this._emitCount();
            if (this.lastState) {
              this.bc.postMessage({ _fromHost: true, type: 'state_sync', payload: this.lastState });
            }
          } else if (msg.type === 'bye') {
            this.localClients.delete(msg.clientId);
            this._emitCount();
          } else if (this.localClients.has(msg.clientId)) {
            this.onMessage(msg, msg.clientId);
          }
        };
      }

      // 2. PeerJS WebRTC for cross-device participants
      if (typeof Peer === 'undefined') {
        this.onReady(this.roomCode, { p2p: false });
        return;
      }

      const peerId = PEER_PREFIX + this.roomCode;
      this.peer = new Peer(peerId, {
        config: { iceServers: ICE_SERVERS },
        debug: 1,
      });

      this.peer.on('open', () => {
        if (this.destroyed) return;
        this.onReady(this.roomCode, { p2p: true });
      });

      this.peer.on('connection', (conn) => {
        const key = conn.peer;
        let authed = !this.passcode;

        conn.on('open', () => {
          if (authed) {
            this.connections.set(key, conn);
            this._emitCount();
            if (this.lastState) {
              conn.send({ type: 'state_sync', payload: this.lastState });
            }
          }
        });

        conn.on('data', (data) => {
          if (!data || typeof data !== 'object') return;
          if (data.type === 'hello') {
            if (!this._isPasscodeValid(data.passcode)) {
              conn.send({
                type: 'auth_error',
                message: data.passcode ? 'Incorrect passcode. Please try again.' : 'Passcode required to join this session.',
              });
              return;
            }
            authed = true;
            this.connections.set(key, conn);
            this._emitCount();
            if (this.lastState) {
              conn.send({ type: 'state_sync', payload: this.lastState });
            }
            return;
          }

          if (!authed) return;
          this.onMessage(data, data.clientId || key);
        });

        const cleanup = () => {
          this.connections.delete(key);
          this._emitCount();
        };

        conn.on('close', cleanup);
        conn.on('error', cleanup);
      });

      this.peer.on('error', (err) => {
        if (this.destroyed) return;
        this.onError(err);
      });
    }

    broadcastState(state) {
      this.lastState = state;
      const packet = { type: 'state_sync', payload: state };
      for (const conn of this.connections.values()) {
        if (conn.open) {
          try {
            conn.send(packet);
          } catch (_) {
            // ignore transient send error
          }
        }
      }
      if (this.bc) {
        this.bc.postMessage({ _fromHost: true, ...packet });
      }
    }

    getParticipantCount() {
      return this.connections.size + this.localClients.size;
    }

    _emitCount() {
      this.onPeerCountChange(this.getParticipantCount());
    }

    destroy() {
      this.destroyed = true;
      for (const conn of this.connections.values()) {
        try {
          conn.close();
        } catch (_) {}
      }
      this.connections.clear();
      this.localClients.clear();
      if (this.peer) {
        try {
          this.peer.destroy();
        } catch (_) {}
        this.peer = null;
      }
      if (this.bc) {
        this.bc.close();
        this.bc = null;
      }
    }
  }

  class ParticipantTransport {
    constructor({ roomCode, passcode, clientId, name, onStateSync, onStatusChange, onAuthRequired, onDisconnect }) {
      this.roomCode = roomCode.toUpperCase().trim();
      this.passcode = (passcode || '').trim();
      this.clientId = clientId || generateClientId();
      this.name = name || '';
      this.onStateSync = onStateSync || (() => {});
      this.onStatusChange = onStatusChange || (() => {});
      this.onAuthRequired = onAuthRequired || (() => {});
      this.onDisconnect = onDisconnect || (() => {});

      this.peer = null;
      this.conn = null;
      this.bc = null;
      this.viaLocal = false;
      this.destroyed = false;
    }

    _sendHello() {
      const hello = {
        type: 'hello',
        clientId: this.clientId,
        name: this.name,
        passcode: this.passcode,
      };
      if (this.conn && this.conn.open) {
        this.conn.send(hello);
      }
      if (this.bc) {
        this.bc.postMessage(hello);
      }
    }

    submitPasscode(passcode) {
      this.passcode = (passcode || '').trim();
      this._sendHello();
    }

    connect() {
      this.onStatusChange('connecting');

      // Try local BroadcastChannel first (for same-browser tabs)
      if ('BroadcastChannel' in window) {
        this.bc = new BroadcastChannel(`lp_room_${this.roomCode}`);
        this.bc.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || !msg._fromHost) return;
          if (msg.type === 'auth_error' && (!msg.targetClientId || msg.targetClientId === this.clientId)) {
            this.viaLocal = true;
            this.onAuthRequired(msg.message);
          } else if (msg.type === 'state_sync') {
            this.viaLocal = true;
            this.onStatusChange('connected');
            this.onStateSync(msg.payload);
          }
        };
        this.bc.postMessage({ type: 'hello', clientId: this.clientId, name: this.name, passcode: this.passcode });
      }

      if (typeof Peer === 'undefined') {
        setTimeout(() => {
          if (!this.viaLocal && !this.destroyed) {
            this.onDisconnect('PeerJS library failed to load. Check your internet connection.');
          }
        }, 2500);
        return;
      }

      this.peer = new Peer({
        config: { iceServers: ICE_SERVERS },
        debug: 1,
      });

      const connectTimeout = setTimeout(() => {
        if (!this.conn?.open && !this.viaLocal && !this.destroyed) {
          this.onDisconnect('Could not reach room "' + this.roomCode + '". Verify the code and ensure the presenter is Live.');
        }
      }, 10000);

      this.peer.on('open', () => {
        if (this.destroyed) return;
        const hostPeerId = PEER_PREFIX + this.roomCode;
        this.conn = this.peer.connect(hostPeerId, { reliable: true });

        this.conn.on('open', () => {
          clearTimeout(connectTimeout);
          this.onStatusChange('connected');
          this.conn.send({
            type: 'hello',
            clientId: this.clientId,
            name: this.name,
            passcode: this.passcode,
          });
        });

        this.conn.on('data', (data) => {
          if (!data) return;
          if (data.type === 'auth_error') {
            this.onAuthRequired(data.message);
          } else if (data.type === 'state_sync') {
            this.onStateSync(data.payload);
          }
        });

        this.conn.on('close', () => {
          if (!this.viaLocal && !this.destroyed) {
            this.onDisconnect('The presenter ended the session or connection closed.');
          }
        });

        this.conn.on('error', () => {
          if (!this.viaLocal && !this.destroyed) {
            this.onDisconnect('Connection error with presenter.');
          }
        });
      });

      this.peer.on('error', (err) => {
        clearTimeout(connectTimeout);
        if (!this.viaLocal && !this.destroyed) {
          this.onDisconnect(
            err.type === 'peer-unavailable'
              ? `Room "${this.roomCode}" was not found. Check the code or ask the presenter to click "Go Live".`
              : `Connection error (${err.type || 'network'}).`
          );
        }
      });
    }

    sendResponse(questionId, answer) {
      const msg = {
        type: 'submit_response',
        clientId: this.clientId,
        name: this.name,
        questionId,
        answer,
        timestamp: Date.now(),
      };
      if (this.conn && this.conn.open) {
        this.conn.send(msg);
      }
      if (this.bc) {
        this.bc.postMessage(msg);
      }
    }

    destroy() {
      this.destroyed = true;
      if (this.bc) {
        try {
          this.bc.postMessage({ type: 'bye', clientId: this.clientId });
          this.bc.close();
        } catch (_) {}
        this.bc = null;
      }
      if (this.conn) {
        try {
          this.conn.close();
        } catch (_) {}
      }
      if (this.peer) {
        try {
          this.peer.destroy();
        } catch (_) {}
      }
    }
  }

  function hasSupabaseConfig() {
    const cfg = global.LIVEPULSE_CONFIG || {};
    return Boolean(cfg.supabaseUrl && cfg.supabaseAnonKey && global.supabase && typeof global.supabase.createClient === 'function');
  }

  let _supabaseClient = null;
  function getSupabaseClient() {
    if (_supabaseClient) return _supabaseClient;
    const cfg = global.LIVEPULSE_CONFIG || {};
    _supabaseClient = global.supabase.createClient(cfg.supabaseUrl.trim(), cfg.supabaseAnonKey.trim(), {
      realtime: {
        params: {
          eventsPerSecond: 40,
        },
      },
    });
    return _supabaseClient;
  }

  class SupabaseHostTransport {
    constructor({ roomCode, passcode, onPeerCountChange, onMessage, onReady, onError }) {
      this.roomCode = (roomCode || generateRoomCode()).toUpperCase();
      this.passcode = passcode || '';
      this.onPeerCountChange = onPeerCountChange || (() => {});
      this.onMessage = onMessage || (() => {});
      this.onReady = onReady || (() => {});
      this.onError = onError || (() => {});

      this.client = getSupabaseClient();
      this.channel = null;
      this.authedClients = new Set();
      this.lastState = null;
      this.destroyed = false;
    }

    setPasscode(newPasscode) {
      this.passcode = String(newPasscode || '').trim();
    }

    _isPasscodeValid(provided) {
      if (!this.passcode) return true;
      return String(provided || '').trim().toUpperCase() === this.passcode.toUpperCase();
    }

    start() {
      this.channel = this.client.channel(`livepulse-room-${this.roomCode}`, {
        config: {
          broadcast: { self: false },
          presence: { key: 'host' },
        },
      });

      this.channel
        .on('presence', { event: 'sync' }, () => {
          if (this.destroyed) return;
          const state = this.channel.presenceState();
          const count = Object.keys(state).filter((k) => k !== 'host').length;
          this.onPeerCountChange(count);
        })
        .on('broadcast', { event: 'hello' }, ({ payload }) => {
          if (this.destroyed || !payload) return;
          if (!this._isPasscodeValid(payload.passcode)) {
            this.channel.send({
              type: 'broadcast',
              event: 'auth_error',
              payload: {
                targetClientId: payload.clientId,
                message: payload.passcode ? 'Incorrect passcode. Please try again.' : 'Passcode required to join this session.',
              },
            });
            return;
          }
          this.authedClients.add(payload.clientId);
          if (this.lastState) {
            this.channel.send({
              type: 'broadcast',
              event: 'state_sync',
              payload: {
                targetClientId: payload.clientId,
                state: this.lastState,
              },
            });
          }
        })
        .on('broadcast', { event: 'submit_response' }, ({ payload }) => {
          if (this.destroyed || !payload) return;
          if (this.passcode && !this.authedClients.has(payload.clientId)) return;
          this.onMessage(payload, payload.clientId);
        })
        .subscribe(async (status, err) => {
          if (this.destroyed) return;
          if (status === 'SUBSCRIBED') {
            await this.channel.track({ role: 'host', startedAt: Date.now() });
            this.onReady(this.roomCode, { p2p: true, mode: 'supabase' });
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            const detail = err?.message ? ` (${err.message})` : '';
            this.onError(new Error(`Supabase Realtime ${status}${detail}. Check your Supabase URL and Anon Key in config.js.`));
          }
        });
    }

    broadcastState(state) {
      this.lastState = state;
      if (!this.channel || this.destroyed) return;
      this.channel.send({
        type: 'broadcast',
        event: 'state_sync',
        payload: { state },
      });
    }

    destroy() {
      this.destroyed = true;
      if (this.channel) {
        try {
          this.client.removeChannel(this.channel);
        } catch (_) {}
        this.channel = null;
      }
      this.authedClients.clear();
    }
  }

  class SupabaseParticipantTransport {
    constructor({ roomCode, passcode, clientId, name, onStateSync, onStatusChange, onAuthRequired, onDisconnect }) {
      this.roomCode = roomCode.toUpperCase().trim();
      this.passcode = (passcode || '').trim();
      this.clientId = clientId || generateClientId();
      this.name = name || '';
      this.onStateSync = onStateSync || (() => {});
      this.onStatusChange = onStatusChange || (() => {});
      this.onAuthRequired = onAuthRequired || (() => {});
      this.onDisconnect = onDisconnect || (() => {});

      this.client = getSupabaseClient();
      this.channel = null;
      this.receivedHostReply = false;
      this.destroyed = false;
    }

    _sendHello() {
      if (!this.channel || this.destroyed) return;
      this.channel.send({
        type: 'broadcast',
        event: 'hello',
        payload: {
          clientId: this.clientId,
          name: this.name,
          passcode: this.passcode,
        },
      });
    }

    submitPasscode(passcode) {
      this.passcode = (passcode || '').trim();
      this._sendHello();
    }

    connect() {
      this.onStatusChange('connecting');
      this.channel = this.client.channel(`livepulse-room-${this.roomCode}`, {
        config: {
          broadcast: { self: false },
          presence: { key: this.clientId },
        },
      });

      const hostTimeout = setTimeout(() => {
        if (!this.receivedHostReply && !this.destroyed) {
          this.onDisconnect(`No active presenter found for room "${this.roomCode}". Verify the code and ensure the presenter is Live.`);
        }
      }, 10000);

      this.channel
        .on('broadcast', { event: 'auth_error' }, ({ payload }) => {
          if (this.destroyed || !payload) return;
          if (payload.targetClientId && payload.targetClientId !== this.clientId) return;
          clearTimeout(hostTimeout);
          this.receivedHostReply = true;
          this.onStatusChange('connected');
          this.onAuthRequired(payload.message);
        })
        .on('broadcast', { event: 'state_sync' }, ({ payload }) => {
          if (this.destroyed || !payload) return;
          if (payload.targetClientId && payload.targetClientId !== this.clientId) return;
          clearTimeout(hostTimeout);
          this.receivedHostReply = true;
          this.onStatusChange('connected');
          if (payload.state) {
            this.onStateSync(payload.state);
          }
        })
        .subscribe(async (status, err) => {
          if (this.destroyed) return;
          if (status === 'SUBSCRIBED') {
            await this.channel.track({ role: 'participant', name: this.name });
            this._sendHello();
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            clearTimeout(hostTimeout);
            const detail = err?.message ? ` (${err.message})` : '';
            this.onDisconnect(`Supabase Realtime connection failed: ${status}${detail}. Check config.js.`);
          }
        });
    }

    sendResponse(questionId, answer) {
      if (!this.channel || this.destroyed) return;
      this.channel.send({
        type: 'broadcast',
        event: 'submit_response',
        payload: {
          type: 'submit_response',
          clientId: this.clientId,
          name: this.name,
          questionId,
          answer,
          timestamp: Date.now(),
        },
      });
    }

    destroy() {
      this.destroyed = true;
      if (this.channel) {
        try {
          this.client.removeChannel(this.channel);
        } catch (_) {}
        this.channel = null;
      }
    }
  }

  function createHostTransport(options) {
    return hasSupabaseConfig() ? new SupabaseHostTransport(options) : new HostTransport(options);
  }

  function createParticipantTransport(options) {
    return hasSupabaseConfig() ? new SupabaseParticipantTransport(options) : new ParticipantTransport(options);
  }

  global.LivePulseTransport = {
    HostTransport,
    ParticipantTransport,
    SupabaseHostTransport,
    SupabaseParticipantTransport,
    createHostTransport,
    createParticipantTransport,
    hasSupabaseConfig,
    generateRoomCode,
    generatePasscode,
    generateClientId,
  };
})(window);
