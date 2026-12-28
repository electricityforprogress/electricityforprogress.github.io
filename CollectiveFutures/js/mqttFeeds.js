/**
 * js/mqttFeeds.js
 * bioListener Cloud MQTT Active Data Feeds, Role Router, Retained /config Sync & Wiggly CC Engine
 *
 * Architecture (bioListener v2):
 * - Clean `biolistener/` topic namespace (`feeds` & `featured`)
 * - Three-tier role switcher: `listener` (default: biolistener), `subscriber` (biosubscriber), `publisher` (biopub)
 * - Global subscription ONLY to `+/meta` and `+/ping`; dynamic reference-counted SUBSCRIBE/UNSUBSCRIBE
 *   per routed feed (`/config`, `/notes`, `/viz`, and `/raw` for subscribers)
 * - Retained `/config` instant UI & botanical metadata seeding (`info`, `plants[]`, `bio[]`, `voice[]`, `wiggle[]`)
 * - Decoupled per-channel locks (`syncBio`, `syncVoice`, `syncWiggle`) + Post-Note Musical Transformer
 *   so tweaking filter/LFO/scale/range in Listener mode NEVER drops incoming notes
 * - 60fps spring-interpolated `/viz` engine driving smooth visuals, internal synth modulation hooks,
 *   and configurable deduplicated MIDI CC output (default CC 74)
 */
(function (window) {
  'use strict';

  const Core = window.BioListenerCore || window.BioQuadCore;
  const MQTT_ROOT = (Core && Core.MQTT_ROOT) ? Core.MQTT_ROOT : 'biolistener';

  const BROKER_PRESETS = {
    eforp: 'wss://mqtt.electricityforprogress.com',
    emqx: 'wss://broker.emqx.io:8084/mqtt',
    mosquitto: 'wss://test.mosquitto.org:8081/mqtt',
    hivemq: 'wss://broker.hivemq.com:8884/mqtt'
  };

  const ROLE_DEFAULT_USERS = {
    listener: 'biolistener',
    artist: 'bioartist',
    subscriber: 'biosubscriber',
    publisher: 'biopub'
  };

  function normalizeRoleName(role) {
    if (role === 'artist' || role === 'subscriber' || role === 'publisher') return role;
    return 'listener';
  }

  function migrateStorageKey(newKey, oldKey, fallback = '') {
    try {
      const existing = localStorage.getItem(newKey);
      if (existing !== null && existing !== '') return existing;
      const legacy = localStorage.getItem(oldKey);
      if (legacy !== null && legacy !== '') {
        localStorage.setItem(newKey, legacy);
        return legacy;
      }
    } catch (e) {}
    return fallback;
  }

  const UTC_BOTANICAL_FEEDS = [
    {
      feedId: 'utc-monstera-deliciosa',
      namespace: 'featured',
      name: 'Conservatory Monstera #1',
      location: 'UTC Synced · Leaf Lamina',
      species: 'Monstera deliciosa',
      isVirtualUtc: true,
      baseTicks: 185000,
      swingTicks: 24000,
      seed: 0x1A2B3C4D,
      channels: 2,
      info: {
        name: 'Conservatory Monstera #1',
        location: 'UTC Synced · Leaf Lamina',
        caretaker: 'Electricity for Progress',
        notes: 'Phase-locked virtual conservatory feed for multi-device testing'
      },
      plants: [
        { ch: 0, name: 'Canopy Leaf', species: 'Monstera deliciosa', type: 'Aroid' },
        { ch: 1, name: 'Aerial Root', species: 'Monstera deliciosa', type: 'Aroid' }
      ],
      wiggle: [
        { enabled: true, cc: 74, range: 0.85, offset: 0.0, smooth: 0.5, target: 'filter.cutoff' },
        { enabled: true, cc: 74, range: 0.65, offset: -0.1, smooth: 0.65, target: 'filter.cutoff' }
      ],
      patches: [
        {
          patchName: 'Monstera Pluck',
          params: {
            voices: 6, stealMode: 'oldest', steal: 'oldest', legato: 0, glide: 0.04,
            minNote: 48, maxNote: 76, velMin: 60, velMax: 110, spread: 75, durMult: 0.85, density: 85, threshold: 2.0, sampleSize: 40,
            scaleRoot: 2, scaleType: 'pentatonic_minor',
            sources: { osc1: { type: 'triangle', level: 1.0 }, noise: { level: 0.04 } },
            filter: { cutoff: 1850, res: 3.5 },
            ampEnv: { atk: 0.03, dec: 0.32, sus: 0.25, rel: 1.1, amt: 1.0, timeMode: 'norm' },
            filterEnv: { atk: 0.02, dec: 0.35, sus: 0.2, rel: 0.7, amt: 0.45, timeMode: 'norm' },
            fx: { drv: 0.05, drvGrit: 8, drvTone: 2200, drvLvl: 1.0, dly: 0.28, rev: 0.38 }
          }
        },
        {
          patchName: 'Leaf Sub Drone',
          params: {
            voices: 1, stealMode: 'env', steal: 'env', legato: 1, glide: 0.22,
            minNote: 30, maxNote: 50, velMin: 55, velMax: 100, spread: 60, durMult: 3.2, density: 60, threshold: 2.1, sampleSize: 40,
            scaleRoot: 2, scaleType: 'pentatonic_minor',
            sources: { osc1: { type: 'sine', level: 1.0 }, noise: { level: 0.0 } },
            filter: { cutoff: 900, res: 1.8 },
            ampEnv: { atk: 0.45, dec: 0.8, sus: 0.85, rel: 2.4, amt: 1.0, timeMode: 'norm' },
            fx: { drv: 0.0, drvGrit: 10, drvTone: 1800, drvLvl: 1.0, dly: 0.15, rev: 0.45 }
          }
        }
      ]
    },
    {
      feedId: 'utc-mycelium-log',
      namespace: 'featured',
      name: 'Deep Forest Mycelium Log',
      location: 'UTC Synced · Sapwood Colonization',
      species: 'Pleurotus ostreatus',
      isVirtualUtc: true,
      baseTicks: 245000,
      swingTicks: 38000,
      seed: 0x5E6F7788,
      channels: 2,
      info: {
        name: 'Deep Forest Mycelium Log',
        location: 'UTC Synced · Sapwood Colonization',
        caretaker: 'Electricity for Progress',
        notes: 'Dual-channel oyster mushroom mycelium electrical impulse simulation'
      },
      plants: [
        { ch: 0, name: 'Upper Fruiting Body', species: 'Pleurotus ostreatus', type: 'Fungi' },
        { ch: 1, name: 'Heartwood Core', species: 'Pleurotus ostreatus', type: 'Fungi' }
      ],
      wiggle: [
        { enabled: true, cc: 74, range: 0.9, offset: 0.0, smooth: 0.55, target: 'filter.cutoff' },
        { enabled: true, cc: 74, range: 0.7, offset: 0.0, smooth: 0.4, target: 'lfo.depth' }
      ],
      patches: [
        {
          patchName: 'Sapwood Hirajoshi',
          params: {
            voices: 4, stealMode: 'oldest', steal: 'oldest', legato: 0, glide: 0.08,
            minNote: 44, maxNote: 78, velMin: 60, velMax: 112, spread: 75, durMult: 1.25, density: 75, threshold: 1.9, sampleSize: 40,
            scaleRoot: 7, scaleType: 'hirajoshi',
            sources: { osc1: { type: 'sawtooth', level: 0.9 }, noise: { level: 0.06 } },
            filter: { cutoff: 1200, res: 4.5 },
            ampEnv: { atk: 0.08, dec: 0.45, sus: 0.4, rel: 1.6, amt: 1.0, timeMode: 'norm' },
            filterEnv: { atk: 0.06, dec: 0.5, sus: 0.3, rel: 0.9, amt: 0.5, timeMode: 'norm' },
            fx: { drv: 0.12, drvGrit: 12, drvTone: 1600, drvLvl: 1.0, dly: 0.35, rev: 0.52 }
          }
        },
        {
          patchName: 'Spore Pulse',
          params: {
            voices: 4, stealMode: 'oldest', steal: 'oldest', legato: 0, glide: 0.0,
            minNote: 36, maxNote: 54, velMin: 65, velMax: 115, spread: 70, durMult: 0.4, density: 50, quantize: 3, threshold: 2.2, sampleSize: 40,
            scaleRoot: 7, scaleType: 'hirajoshi',
            sources: { osc1: { type: 'square', level: 0.8 }, noise: { level: 0.08 } },
            filter: { cutoff: 1600, res: 5.0 },
            ampEnv: { atk: 0.01, dec: 0.18, sus: 0.1, rel: 0.45, amt: 1.0, timeMode: 'norm' },
            fx: { drv: 0.08, drvGrit: 10, drvTone: 2000, drvLvl: 1.0, dly: 0.25, rev: 0.25 }
          }
        }
      ]
    },
    {
      feedId: 'utc-orchid-epiphyte',
      namespace: 'featured',
      name: 'Cloud Forest Orchid Rig',
      location: 'UTC Synced · Aerial Root',
      species: 'Phalaenopsis',
      isVirtualUtc: true,
      baseTicks: 152000,
      swingTicks: 19000,
      seed: 0x91827364,
      channels: 1,
      info: {
        name: 'Cloud Forest Orchid Rig',
        location: 'UTC Synced · Aerial Root',
        caretaker: 'Electricity for Progress',
        notes: 'High-register crystalline arpeggiation from epiphyte root potential'
      },
      plants: [
        { ch: 0, name: 'Aerial Root', species: 'Phalaenopsis', type: 'Orchid' }
      ],
      wiggle: [
        { enabled: true, cc: 74, range: 0.8, offset: 0.05, smooth: 0.45, target: 'filter.cutoff' }
      ],
      patches: [
        {
          patchName: 'Orchid Glass Arp',
          params: {
            voices: 6, stealMode: 'oldest', steal: 'oldest', legato: 0, glide: 0.02,
            minNote: 60, maxNote: 92, velMin: 55, velMax: 108, spread: 80, durMult: 0.55, density: 90, quantize: 4, threshold: 1.85, sampleSize: 40,
            scaleRoot: 0, scaleType: 'pentatonic_major',
            sources: { osc1: { type: 'sine', level: 1.0 }, noise: { level: 0.02 } },
            filter: { cutoff: 3600, res: 2.5 },
            ampEnv: { atk: 0.015, dec: 0.24, sus: 0.15, rel: 1.3, amt: 1.0, timeMode: 'norm' },
            fx: { drv: 0.0, drvGrit: 10, drvTone: 2400, drvLvl: 1.0, dly: 0.42, rev: 0.58 }
          }
        }
      ]
    }
  ];

  function hash32(x) {
    let t = (x + 0x6D2B79F5) | 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function makeEmptyChStats() {
    return Array.from({ length: 4 }, () => ({ msgCount: 0, rawCount: 0, noteCount: 0, vizCount: 0, lastSeen: 0 }));
  }

  function makeDefaultPublisherInfo(name = 'Live BioListener Rig') {
    return {
      name,
      location: '',
      caretaker: '',
      notes: '',
      plants: [
        { ch: 0, name: '', species: '', type: '' },
        { ch: 1, name: '', species: '', type: '' },
        { ch: 2, name: '', species: '', type: '' },
        { ch: 3, name: '', species: '', type: '' }
      ]
    };
  }

  class BioListenerFeedsManager {
    constructor() {
      const savedRole = migrateStorageKey('biolistener_role', 'bioquad_role', 'listener');
      this.role = normalizeRoleName(savedRole);
      this.openedWithArtistHash = false;

      // Optional shareable artist deep-link: .../#artist or .../#artist=lafrea
      let hashArtistUser = '';
      try {
        const rawHash = (typeof window !== 'undefined' && window.location && window.location.hash) ? window.location.hash : '';
        const m = rawHash.match(/^#artist(?:=([a-zA-Z0-9._-]+))?$/i);
        if (m) {
          this.role = 'artist';
          this.openedWithArtistHash = true;
          if (m[1]) hashArtistUser = m[1].trim();
        }
      } catch (e) {}

      this.brokerUrl = migrateStorageKey('biolistener_mqtt_url', 'bioquad_mqtt_url', BROKER_PRESETS.eforp);
      this.brokerUser = hashArtistUser || this.loadRoleUser(this.role);
      if (hashArtistUser) {
        try { localStorage.setItem('biolistener_mqtt_user_artist', hashArtistUser); } catch (e) {}
      }
      this.brokerPass = this.loadRolePass(this.role);
      this.clientId = 'bl_' + Math.random().toString(36).slice(2, 10);

      // Artist remote hardware control state
      this.artistPermissions = {
        loaded: false,
        all: false,
        namespaces: new Set(),
        editable: new Set(),
        raw: null
      };
      this.remoteCtrlTimers = [null, null, null, null];
      this.remoteCtrlPending = [
        { bio: false, voice: false, wiggle: false },
        { bio: false, voice: false, wiggle: false },
        { bio: false, voice: false, wiggle: false },
        { bio: false, voice: false, wiggle: false }
      ];
      this.artistEditEchoUntil = [0, 0, 0, 0];
      this.lastRemoteCtrlPushAt = [0, 0, 0, 0];

      this.ws = null;
      this.emptyBytes = new Uint8Array(0);
      this.rxRemainder = this.emptyBytes;
      this.isConnected = false;
      this.isConnecting = false;
      this.statusText = 'Standby';
      this.pingTimer = null;
      this.packetIdCounter = 1;

      this.activeFeedTopics = new Set();

      this.feeds = new Map();
      UTC_BOTANICAL_FEEDS.forEach(f => {
        const cfg = Core && typeof Core.normalizeFeedConfigPayload === 'function'
          ? Core.normalizeFeedConfigPayload({
              ver: 2,
              info: f.info,
              plants: f.plants,
              patches: f.patches,
              wiggle: f.wiggle
            }, f)
          : null;
        this.feeds.set(f.feedId, {
          ...f,
          namespace: f.namespace || 'featured',
          config: cfg,
          plantSummary: cfg ? cfg.plantSummary : (f.species || ''),
          lastSeen: Date.now(),
          hasLiveMeta: true,
          msgCount: 0,
          chStats: makeEmptyChStats()
        });
      });

      this.channelRoutes = [null, null, null, null];
      this.lastAppliedBioSig = [null, null, null, null];
      this.lastAppliedVoiceSig = [null, null, null, null];
      this.lastAppliedWiggleSig = [null, null, null, null];

      this.playoutBufferMs = parseInt(migrateStorageKey('biolistener_sync_buffer_ms', 'bioquad_sync_buffer_ms', '180'), 10) || 180;
      this.syncControllers = new Map();

      this.connectedHost = '';
      this.txCount = 0;
      this.rxCount = 0;
      this.echoCount = 0;
      this.lastRttMs = null;
      this.lastTopic = '';
      this.lastPingSentAt = 0;
      this.pendingTestPing = false;
      this.lastTelemetryEmitMs = 0;

      this.isPublishing = false;
      this.publishNamespace = migrateStorageKey('biolistener_pub_ns', 'bioquad_pub_ns', 'feeds') === 'featured' ? 'featured' : 'feeds';
      this.publishFeedId = migrateStorageKey('biolistener_pub_feed_id', 'bioquad_pub_feed_id', 'my-plant-rig-01');
      this.publishName = migrateStorageKey('biolistener_pub_feed_name', 'bioquad_pub_feed_name', 'Live BioListener Rig');
      this.publisherInfo = this.loadPublisherInfo();
      this.txChStats = makeEmptyChStats();
      this.metaAnnounceTimer = null;
      this.configBroadcastTimer = null;
      this.vizPublishTimer = null;
      this.pubVizState = Array.from({ length: 4 }, () => ({
        ema: null,
        mean: null,
        var: 0,
        lastUs: 0,
        flow: 500,
        active: false,
        lastSampleMs: 0
      }));

      this.rawSampleQueues = [[], [], [], []];
      this.rawPacerStates = [null, null, null, null];
      this.rawPacerRafId = null;
      this.lastRafDrainMs = 0;

      this.flowInterpolator = (Core && typeof Core.BioFlowInterpolator === 'function')
        ? new Core.BioFlowInterpolator(4, { ccIntervalMs: 40 })
        : null;
      this.lastWiggleFrames = [null, null, null, null];
      this.vizRafId = null;
      this.lastVizRafMs = 0;

      this.virtualTickTimer = null;
      this.lastProcessedUtcSlot = 0;
      this.lastVirtualVizSlot = 0;
      this.virtualWindows = new Map();
      this.virtualLastTriggerMs = new Map();
      this.startVirtualUtcLoop();
    }

    // =========================================================================
    // ROLE & CREDENTIAL MANAGEMENT (listener | artist | subscriber | publisher)
    // =========================================================================
    resetArtistPermissions() {
      this.artistPermissions = {
        loaded: false,
        all: false,
        namespaces: new Set(),
        editable: new Set(),
        raw: null
      };
    }

    loadRoleUser(role) {
      const r = normalizeRoleName(role);
      try {
        const stored = localStorage.getItem(`biolistener_mqtt_user_${r}`);
        if (stored && stored.trim()) return stored.trim();
      } catch (e) {}
      return ROLE_DEFAULT_USERS[r] || 'biolistener';
    }

    loadRolePass(role) {
      const r = normalizeRoleName(role);
      try {
        if (typeof sessionStorage !== 'undefined') {
          const stored = sessionStorage.getItem(`biolistener_mqtt_pass_${r}`);
          if (stored !== null && stored !== '') return stored;
        }
      } catch (e) {}
      if (r === 'artist') {
        try {
          const savedArtistPass = localStorage.getItem('biolistener_mqtt_pass_artist');
          if (savedArtistPass !== null && savedArtistPass !== '') return savedArtistPass;
        } catch (e) {}
        return '';
      }
      if (r === 'publisher') {
        try {
          const legacy = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('bioquad_mqtt_pass') : null;
          if (legacy) return legacy;
        } catch (e) {}
      }
      try {
        const shared = localStorage.getItem('biolistener_broker_pass');
        if (shared !== null && shared !== '') return shared;
      } catch (e) {}
      return 'Password123';
    }

    setRole(nextRole, options = {}) {
      const normalized = normalizeRoleName(nextRole);
      const changed = normalized !== this.role;
      this.role = normalized;
      try {
        localStorage.setItem('biolistener_role', normalized);
      } catch (e) {}

      if (normalized !== 'publisher' && this.isPublishing) {
        this.togglePublishLocal(false);
      }

      if (normalized !== 'artist') {
        this.resetArtistPermissions();
        for (let ch = 0; ch < 4; ch++) {
          if (this.remoteCtrlTimers[ch]) {
            clearTimeout(this.remoteCtrlTimers[ch]);
            this.remoteCtrlTimers[ch] = null;
          }
        }
      }

      if (options.swapCredentials !== false) {
        this.brokerUser = this.loadRoleUser(normalized);
        this.brokerPass = this.loadRolePass(normalized);
      }

      if (changed) {
        if (this.isConnected || this.isConnecting) {
          if (options.reconnect !== false) {
            this.disconnectBroker();
            // For artist role with no saved password yet, let the UI open the Auth prompt cleanly
            if (normalized !== 'artist' || Boolean(this.brokerPass)) {
              this.connectBroker(this.brokerUrl, this.brokerUser, this.brokerPass);
            }
          } else {
            this.syncDynamicSubscriptions();
          }
        }
        window.dispatchEvent(new CustomEvent('biolistener_role_change', {
          detail: { role: this.role, brokerUser: this.brokerUser, needsAuth: normalized === 'artist' && !this.brokerPass }
        }));
        this.emitUpdate();
      }
      return this.role;
    }

    // =========================================================================
    // ARTIST PERMISSIONS & REMOTE HARDWARE CONTROL (/ctrl cmd:"set")
    // =========================================================================
    canEditFeed(feedId, namespaceOverride = null) {
      if (this.role !== 'artist' || !this.isConnected || !feedId) return false;
      const feed = this.feeds.get(feedId);
      if (feed && feed.isVirtualUtc) return false;
      const ns = namespaceOverride || (feed && feed.namespace) || 'feeds';
      const perms = this.artistPermissions;
      if (perms && perms.loaded) {
        if (perms.all || perms.editable.has('*')) return true;
        if (perms.namespaces.has(ns) || perms.namespaces.has('*')) return true;
        if (perms.editable.has(feedId) || perms.editable.has(`${ns}/${feedId}`)) return true;
        return false;
      }
      // If no _perms/<user> manifest is published on the broker, allow editing non-virtual feeds
      // (Mosquitto dynsec ACLs still enforce hard broker-level write authorization).
      return true;
    }

    isChannelArtistEditable(localCh) {
      if (localCh < 0 || localCh > 3) return false;
      const route = this.channelRoutes[localCh];
      if (!route || !route.feedId) return false;
      return this.canEditFeed(route.feedId, route.namespace);
    }

    isChannelArtistLive(localCh) {
      if (!this.isChannelArtistEditable(localCh)) return false;
      const route = this.channelRoutes[localCh];
      return Boolean(route && route.artistLive !== false);
    }

    setRouteArtistLive(localCh, enable) {
      if (localCh < 0 || localCh > 3) return false;
      const route = this.channelRoutes[localCh];
      if (!route) return false;
      route.artistLive = Boolean(enable);
      if (route.artistLive) {
        route.syncBio = true;
        route.syncVoice = true;
        route.syncWiggle = true;
        route.followPatch = true;
      }
      this.emitUpdate();
      return route.artistLive;
    }

    sendRemoteCtrlCommand(feedId, payloadObj, namespaceOverride = null) {
      if (!this.isConnected || !feedId || !payloadObj || typeof payloadObj !== 'object') return false;
      const feed = this.feeds.get(feedId);
      const ns = namespaceOverride || (feed && feed.namespace) || 'feeds';
      const topic = (Core && typeof Core.buildBiolistenerTopic === 'function')
        ? Core.buildBiolistenerTopic(ns, feedId, 'ctrl')
        : `${MQTT_ROOT}/${ns}/${feedId}/ctrl`;
      return this.publishMqtt(topic, payloadObj, false);
    }

    scheduleRemoteCtrlPush(localCh, kind = 'voice', delayMs = 200) {
      if (localCh < 0 || localCh > 3) return false;
      if (!this.isChannelArtistLive(localCh)) return false;
      const pend = this.remoteCtrlPending[localCh];
      if (kind === 'bio' || kind === 'all') pend.bio = true;
      if (kind === 'voice' || kind === 'all') pend.voice = true;
      if (kind === 'wiggle' || kind === 'all') pend.wiggle = true;

      this.artistEditEchoUntil[localCh] = Date.now() + 1500;
      if (this.remoteCtrlTimers[localCh]) {
        clearTimeout(this.remoteCtrlTimers[localCh]);
      }
      this.remoteCtrlTimers[localCh] = setTimeout(() => {
        this.remoteCtrlTimers[localCh] = null;
        const pFlags = this.remoteCtrlPending[localCh];
        const snap = { bio: pFlags.bio, voice: pFlags.voice, wiggle: pFlags.wiggle, save: false };
        pFlags.bio = false;
        pFlags.voice = false;
        pFlags.wiggle = false;
        if (snap.bio || snap.voice || snap.wiggle) {
          this.pushChannelToRemoteHardware(localCh, snap);
        }
      }, Math.max(80, Number(delayMs) || 200));
      return true;
    }

    pushChannelToRemoteHardware(localCh, options = {}) {
      if (localCh < 0 || localCh > 3) return false;
      if (!this.isChannelArtistEditable(localCh)) return false;
      const route = this.channelRoutes[localCh];
      const sc = window.synthChannels && window.synthChannels[localCh];
      if (!route || !sc || !sc.params) return false;

      const sendBio = options.bio !== undefined ? Boolean(options.bio) : true;
      const sendVoice = options.voice !== undefined ? Boolean(options.voice) : true;
      const sendWiggle = options.wiggle !== undefined ? Boolean(options.wiggle) : true;
      const saveNow = Boolean(options.save);

      const remoteCh = Math.max(0, Math.min(3, parseInt(route.remoteCh, 10) || 0));
      const buildOpts = { ch: remoteCh, save: saveNow };
      if (sendBio) {
        buildOpts.bio = Object.assign({}, sc.params, {
          bpm: window.masterBPM !== undefined ? window.masterBPM : 120
        });
      }
      if (sendWiggle) {
        buildOpts.wiggle = this.getChannelWiggleConfig(localCh);
      }
      if (sendVoice) {
        const effName = (sc.patchName || 'INIT') + (sc.isDirty ? '*' : '');
        buildOpts.voiceName = effName;
        buildOpts.voiceParams = sc.params;
      }

      const payload = (Core && typeof Core.buildRemoteCtrlSetPayload === 'function')
        ? Core.buildRemoteCtrlSetPayload(buildOpts)
        : { cmd: 'set', ch: remoteCh };

      // Keep local echo guard active while the Kit processes and republishes retained /config
      this.artistEditEchoUntil[localCh] = Date.now() + 1400;
      const ok = this.sendRemoteCtrlCommand(route.feedId, payload, route.namespace);
      if (ok) {
        this.lastRemoteCtrlPushAt[localCh] = Date.now();
        // Clear pending flags for sections just sent
        if (sendBio) this.remoteCtrlPending[localCh].bio = false;
        if (sendVoice) this.remoteCtrlPending[localCh].voice = false;
        if (sendWiggle) this.remoteCtrlPending[localCh].wiggle = false;
        this.emitUpdate();
      }
      return ok;
    }

    loadPublisherInfo() {
      const fallback = makeDefaultPublisherInfo(this.publishName);
      try {
        const raw = localStorage.getItem('biolistener_pub_info');
        if (!raw) return fallback;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return fallback;
        const plants = Array.isArray(parsed.plants) ? parsed.plants : [];
        return {
          name: String(parsed.name || this.publishName || '').trim().slice(0, 48),
          location: String(parsed.location || '').trim().slice(0, 64),
          caretaker: String(parsed.caretaker || '').trim().slice(0, 48),
          notes: String(parsed.notes || '').trim().slice(0, 160),
          plants: [0, 1, 2, 3].map(ch => {
            const p = plants[ch] || {};
            return {
              ch,
              name: String(p.name || '').trim().slice(0, 40),
              species: String(p.species || '').trim().slice(0, 48),
              type: String(p.type || '').trim().slice(0, 32)
            };
          })
        };
      } catch (e) {
        return fallback;
      }
    }

    setPublisherInfo(partialInfo = {}) {
      const next = Object.assign({}, this.publisherInfo || makeDefaultPublisherInfo(this.publishName));
      if (partialInfo.name !== undefined) {
        next.name = String(partialInfo.name).trim().slice(0, 48);
        if (next.name) {
          this.publishName = next.name;
          try { localStorage.setItem('biolistener_pub_feed_name', this.publishName); } catch (e) {}
        }
      }
      if (partialInfo.location !== undefined) next.location = String(partialInfo.location).trim().slice(0, 64);
      if (partialInfo.caretaker !== undefined) next.caretaker = String(partialInfo.caretaker).trim().slice(0, 48);
      if (partialInfo.notes !== undefined) next.notes = String(partialInfo.notes).trim().slice(0, 160);
      if (Array.isArray(partialInfo.plants)) {
        next.plants = [0, 1, 2, 3].map(ch => {
          const p = partialInfo.plants[ch] || next.plants[ch] || {};
          return {
            ch,
            name: String(p.name || '').trim().slice(0, 40),
            species: String(p.species || '').trim().slice(0, 48),
            type: String(p.type || '').trim().slice(0, 32)
          };
        });
      }
      this.publisherInfo = next;
      try { localStorage.setItem('biolistener_pub_info', JSON.stringify(this.publisherInfo)); } catch (e) {}
      if (this.isPublishing && this.isConnected) {
        this.scheduleConfigBroadcast();
        this.announceLocalFeedMeta();
      }
      this.emitUpdate();
      return this.publisherInfo;
    }

    // =========================================================================
    // WIGGLY CC CONFIGURATION & 60 FPS /viz SPRING LOOP
    // =========================================================================
    getChannelWiggleConfig(chIdx) {
      if (this.flowInterpolator) {
        return this.flowInterpolator.getChannelConfig(chIdx);
      }
      return Core && Core.DEFAULT_WIGGLE_CONFIG ? Object.assign({}, Core.DEFAULT_WIGGLE_CONFIG) : {
        enabled: true, cc: 74, range: 1.0, offset: 0.0, smooth: 0.5, target: 'filter.cutoff'
      };
    }

    setChannelWiggleConfig(chIdx, partialCfg, options = {}) {
      if (chIdx < 0 || chIdx > 3 || !this.flowInterpolator) return null;
      const updated = this.flowInterpolator.setChannelConfig(chIdx, partialCfg);
      if (window.synthChannels && window.synthChannels[chIdx] && window.synthChannels[chIdx].params) {
        window.synthChannels[chIdx].params.wiggle = Object.assign({}, updated);
      }

      if ((!updated.enabled || updated.target === 'off') && typeof window.applyWiggleToSynth === 'function') {
        window.applyWiggleToSynth(chIdx, {
          ch: chIdx,
          uS: null,
          rawUnit: 0.5,
          shapedUnit: 0.5,
          cc: updated.cc,
          ccVal: 64,
          ccEmit: false,
          target: updated.target,
          enabled: false
        });
      }

      if (!options.fromRemote) {
        const route = this.channelRoutes[chIdx];
        const artistLive = this.isChannelArtistLive(chIdx);
        if (artistLive) {
          this.scheduleRemoteCtrlPush(chIdx, 'wiggle', 180);
        } else if (route && route.syncWiggle !== false) {
          route.syncWiggle = false;
          this.lastAppliedWiggleSig[chIdx] = null;
        }
        if (options.syncHardware !== false && !route && typeof window.isHardwareConnected === 'function' && window.isHardwareConnected() && typeof window.sendHardwareCommand === 'function') {
          if (Core && typeof Core.buildHardwareWiggleConfigCommand === 'function') {
            const cmdObj = Core.buildHardwareWiggleConfigCommand(chIdx, updated);
            if (window.sendHardwareCommand(cmdObj.command) && typeof window.markHardwarePendingNvs === 'function') {
              window.markHardwarePendingNvs();
            }
          }
        }
        if (this.isPublishing && this.isConnected) {
          this.scheduleConfigBroadcast();
        }
        this.emitUpdate();
      }
      return updated;
    }

    pushLocalConductanceForWiggle(localCh, uSVal) {
      if (localCh < 0 || localCh > 3) return;
      const now = Date.now();
      if (this.flowInterpolator) {
        const cfg = this.flowInterpolator.getChannelConfig(localCh);
        if (cfg && cfg.enabled) {
          this.flowInterpolator.pushRawConductance(localCh, uSVal, now);
          this.ensureVizLoop();
        }
      }
      if (this.isPublishing) {
        const ps = this.pubVizState[localCh];
        if (ps && isFinite(Number(uSVal)) && Number(uSVal) > 0) {
          const g = Number(uSVal);
          if (ps.ema === null) {
            ps.ema = g;
            ps.mean = g;
            ps.var = Math.pow(g * 0.02, 2);
          } else {
            ps.ema = ps.ema * 0.88 + g * 0.12;
            const diff = ps.ema - ps.mean;
            ps.mean = ps.mean * 0.985 + ps.ema * 0.015;
            ps.var = ps.var * 0.985 + (diff * diff) * 0.015;
          }
          const std = Math.sqrt(Math.max(0, ps.var));
          ps.lastUs = Math.round(g * 10) / 10;
          ps.flow = (Core && typeof Core.computeTanhFlow === 'function')
            ? Core.computeTanhFlow(ps.ema, ps.mean, std)
            : 500;
          ps.active = true;
          ps.lastSampleMs = now;
        }
      }
    }

    ensureVizLoop() {
      if (this.vizRafId !== null || !this.flowInterpolator) return;
      const VIZ_INTERVAL_MS = 40; // Controlled 25 Hz (matches 25 Hz MIDI CC cadence, avoids 60 fps CPU overhead)
      const tick = () => {
        this.vizRafId = null;
        const nowMs = Date.now();
        const dtSec = this.lastVizRafMs > 0
          ? Math.min(0.05, Math.max(0.01, (nowMs - this.lastVizRafMs) / 1000))
          : 0.04;
        this.lastVizRafMs = nowMs;

        if (!this.flowInterpolator.hasActiveChannels(nowMs, 15000)) {
          return;
        }

        const frames = this.flowInterpolator.step(nowMs, dtSec, (frame) => {
          this.lastWiggleFrames[frame.ch] = frame;

          if (frame.enabled && frame.target && frame.target !== 'off' && typeof window.applyWiggleToSynth === 'function') {
            window.applyWiggleToSynth(frame.ch, frame);
          }

          if (frame.ccEmit && frame.enabled) {
            if (typeof window.sendMidiCC === 'function') {
              window.sendMidiCC(frame.ch, frame.cc, frame.ccVal);
            }
            window.dispatchEvent(new CustomEvent('biolistener_wiggle_cc', { detail: frame }));
          }

          if (typeof window.pushVizFlowSample === 'function') {
            window.pushVizFlowSample(frame.ch, frame);
          }
        });

        if (frames && frames.length > 0) {
          this.vizRafId = setTimeout(tick, VIZ_INTERVAL_MS);
        }
      };

      this.lastVizRafMs = Date.now();
      this.vizRafId = setTimeout(tick, VIZ_INTERVAL_MS);
    }

    // =========================================================================
    // CONFIG & PATCH CAPTURE / APPLICATION (SPLIT BIO vs VOICE vs WIGGLE)
    // =========================================================================
    captureLocalShareablePatch(chIdx) {
      if (!window.synthChannels || !window.synthChannels[chIdx] || !window.synthChannels[chIdx].params) {
        return null;
      }
      const ch = window.synthChannels[chIdx];
      if (Core && typeof Core.extractShareablePatch === 'function') {
        return Core.extractShareablePatch(ch.params, ch.patchName || 'INIT');
      }
      return {
        patchName: ch.patchName || 'INIT',
        params: JSON.parse(JSON.stringify(ch.params))
      };
    }

    captureAllLocalShareablePatches() {
      return [0, 1, 2, 3].map(ch => this.captureLocalShareablePatch(ch));
    }

    buildLocalRetainedConfigPayload() {
      const bio = [null, null, null, null];
      const voice = [null, null, null, null];
      const wiggle = [null, null, null, null];

      for (let ch = 0; ch < 4; ch++) {
        const sc = window.synthChannels && window.synthChannels[ch];
        const wCfg = this.getChannelWiggleConfig(ch);
        if (sc && sc.params && Core && typeof Core.extractSplitConfigSections === 'function') {
          const split = Core.extractSplitConfigSections(sc.params, sc.patchName || 'INIT', wCfg);
          bio[ch] = split.bio;
          voice[ch] = split.voice;
          wiggle[ch] = split.wiggle;
        } else {
          wiggle[ch] = wCfg;
        }
      }

      const infoSrc = this.publisherInfo || makeDefaultPublisherInfo(this.publishName);
      return {
        ver: 2,
        feedId: this.publishFeedId,
        ts: Date.now(),
        info: {
          name: this.publishName || infoSrc.name || this.publishFeedId,
          location: infoSrc.location || 'Live Web Gateway',
          caretaker: infoSrc.caretaker || '',
          notes: infoSrc.notes || ''
        },
        plants: (infoSrc.plants || []).map((p, idx) => ({
          ch: idx,
          name: p.name || '',
          species: p.species || '',
          type: p.type || ''
        })),
        bio,
        voice,
        wiggle
      };
    }

	resolveRemoteVoicePatch(voiceEntry, remoteCh = 0) {
	  if (!voiceEntry) return null;
	  if (voiceEntry.params && typeof voiceEntry.params === 'object') {
		return {
		  patchName: voiceEntry.preset || voiceEntry.patchName || 'INIT',
		  params: voiceEntry.params
		};
	  }
	  if (voiceEntry.vp && typeof voiceEntry.vp === 'object' && Core && typeof Core.decodeCompactVoicePatch === 'function') {
		const decoded = Core.decodeCompactVoicePatch(voiceEntry.vp, window.defaultParams);
		if (decoded) {
		  return {
			patchName: voiceEntry.preset || voiceEntry.patchName || 'INIT',
			params: decoded
		  };
		}
	  }
	  const DEFAULT_HW_VOICES = ['Deep Sub Drone', 'Soft Plucks', 'Shimmer Arp', 'Bio Percussion'];
	  const presetKey = String(voiceEntry.preset || '').trim() || DEFAULT_HW_VOICES[remoteCh % 4];
	
	  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
	  const targetNorm = norm(presetKey);
	  const pools = [window.FACTORY_CHANNEL_PRESETS, window.globalChannelPresets];
	  for (let p = 0; p < pools.length; p++) {
		const pool = pools[p];
		if (!pool || typeof pool !== 'object') continue;
		const keys = Object.keys(pool);
		for (let k = 0; k < keys.length; k++) {
		  if (keys[k] === presetKey || norm(keys[k]) === targetNorm) {
			const found = pool[keys[k]];
			if (found && found.params) {
			  return { patchName: keys[k], params: found.params };
			}
		  }
		}
	  }
	  return null;
	}

    applyFeedConfigToLocalChannel(localCh, feedId, remoteCh, normalizedConfig, force = false) {
      if (localCh < 0 || localCh > 3 || !normalizedConfig) return false;
      const route = this.channelRoutes[localCh];
      if (!route || route.feedId !== feedId || (route.remoteCh || 0) !== remoteCh) return false;

      // Avoid fighting the artist's knob drag when the Kit echoes back our own live edit
      if (!force && this.isChannelArtistLive(localCh) && Date.now() < (this.artistEditEchoUntil[localCh] || 0)) {
        return false;
      }

      let appliedAny = false;

      const bioSection = Array.isArray(normalizedConfig.bio) ? normalizedConfig.bio[remoteCh] : null;
      if (bioSection && route.syncBio !== false) {
        const bioSig = `${feedId}:${remoteCh}:bio:${JSON.stringify(bioSection)}`;
        if (force || this.lastAppliedBioSig[localCh] !== bioSig) {
          if (this._applySectionToChannel(localCh, bioSection, 'bio', null)) {
            this.lastAppliedBioSig[localCh] = bioSig;
            appliedAny = true;
          }
        }
      }

      const voiceEntry = Array.isArray(normalizedConfig.voice) ? normalizedConfig.voice[remoteCh] : null;
      const resolvedVoice = this.resolveRemoteVoicePatch(voiceEntry, remoteCh);
      if (resolvedVoice && route.syncVoice !== false) {
        const voiceSig = `${feedId}:${remoteCh}:voice:${JSON.stringify(resolvedVoice)}`;
        if (force || this.lastAppliedVoiceSig[localCh] !== voiceSig) {
          const rawName = String(resolvedVoice.patchName || 'INIT');
          const isDirtyName = rawName.endsWith('*');
          const cleanName = isDirtyName ? (rawName.slice(0, -1).trim() || 'INIT') : rawName;
          if (this._applySectionToChannel(localCh, resolvedVoice, 'voice', cleanName)) {
            if (window.synthChannels && window.synthChannels[localCh]) {
              window.synthChannels[localCh].isDirty = isDirtyName;
              if (window.activeSynthIndex === localCh && typeof window.updateChannelPresetDropdowns === 'function') {
                window.updateChannelPresetDropdowns();
              }
            }
            this.lastAppliedVoiceSig[localCh] = voiceSig;
            appliedAny = true;
          }
        }
      }

      const wiggleSection = Array.isArray(normalizedConfig.wiggle) ? normalizedConfig.wiggle[remoteCh] : null;
      if (wiggleSection && route.syncWiggle !== false) {
        const wiggleSig = `${feedId}:${remoteCh}:wiggle:${JSON.stringify(wiggleSection)}`;
        if (force || this.lastAppliedWiggleSig[localCh] !== wiggleSig) {
          this.setChannelWiggleConfig(localCh, wiggleSection, { fromRemote: true, syncHardware: false });
          this.lastAppliedWiggleSig[localCh] = wiggleSig;
          appliedAny = true;
        }
      }

      return appliedAny;
    }

    _applySectionToChannel(localCh, sectionData, sectionType, patchName = null) {
      if (typeof window.applyRemoteConfigSectionToChannel === 'function') {
        return window.applyRemoteConfigSectionToChannel(localCh, sectionData, sectionType, patchName);
      }

      if (typeof window.ensureSynths === 'function') window.ensureSynths();
      if (!window.synthChannels || !window.synthChannels[localCh]) return false;

      window.isApplyingRemotePatch = true;
      try {
        const sc = window.synthChannels[localCh];
        const merged = (Core && typeof Core.mergeRemoteConfigSectionIntoLocal === 'function')
          ? Core.mergeRemoteConfigSectionIntoLocal(sc.params, sectionData, sectionType, window.defaultParams)
          : sc.params;

        if (typeof window.normalizeScaleParams === 'function') {
          window.normalizeScaleParams(merged);
        }
        sc.params = merged;
        if (sectionType === 'voice' && patchName) {
          sc.patchName = String(patchName);
          sc.isDirty = false;
        }
        if (typeof sc.applyParams === 'function') sc.applyParams();

        if (sectionType === 'bio') {
          const maxScale = sc.params.threshMax || 5.0;
          const miniT = document.getElementById(`ch-mini-thresh-${localCh}`);
          const miniV = document.getElementById(`ch-val-thresh-${localCh}`);
          const miniW = document.getElementById(`ch-window-${localCh}`);
          const miniWV = document.getElementById(`ch-val-window-${localCh}`);
          if (miniT) {
            miniT.max = String(Math.max(maxScale, sc.params.threshold || 2.0));
            miniT.value = sc.params.threshold;
          }
          if (miniV) miniV.innerText = parseFloat(sc.params.threshold).toFixed(2) + 'x';
          if (miniW) miniW.value = sc.params.sampleSize;
          if (miniWV) miniWV.innerText = sc.params.sampleSize;
        }

        if (window.activeSynthIndex === localCh) {
          if (typeof window.updateChannelPresetDropdowns === 'function') window.updateChannelPresetDropdowns();
          if (typeof window.syncUI === 'function') window.syncUI();
        }
        return true;
      } finally {
        window.isApplyingRemotePatch = false;
      }
    }

    applyFeedPatchToLocalChannel(localCh, feedId, remoteCh, patchObj, force = false) {
      if (!patchObj || !Core || typeof Core.normalizeFeedConfigPayload !== 'function') return false;
      const patches = [null, null, null, null];
      patches[remoteCh] = patchObj;
      const cfg = Core.normalizeFeedConfigPayload({ ver: 2, patches });
      return this.applyFeedConfigToLocalChannel(localCh, feedId, remoteCh, cfg, force);
    }

    notifyLocalSynthChanged(chIdx, attr = '') {
      if (chIdx < 0 || chIdx > 3) return;
      if (window.isApplyingRemotePatch || window.isBootstrappingPresets) return;

      const category = (Core && typeof Core.classifySynthParamChange === 'function')
        ? Core.classifySynthParamChange(attr)
        : 'voice';

      if (category === 'local') return;

      const route = this.channelRoutes[chIdx];
      if (route) {
        if (this.isChannelArtistLive(chIdx)) {
          if (category === 'voice') {
            this.scheduleRemoteCtrlPush(chIdx, 'voice', 220);
          } else if (category === 'note_bio' || category === 'raw_bio') {
            this.scheduleRemoteCtrlPush(chIdx, 'bio', 160);
          } else if (category === 'wiggle') {
            this.scheduleRemoteCtrlPush(chIdx, 'wiggle', 180);
          }
        } else {
          let changed = false;
          if (category === 'voice' && route.syncVoice !== false) {
            route.syncVoice = false;
            this.lastAppliedVoiceSig[chIdx] = null;
            changed = true;
          } else if ((category === 'note_bio' || category === 'raw_bio') && route.syncBio !== false) {
            route.syncBio = false;
            this.lastAppliedBioSig[chIdx] = null;
            changed = true;
          } else if (category === 'wiggle' && route.syncWiggle !== false) {
            route.syncWiggle = false;
            this.lastAppliedWiggleSig[chIdx] = null;
            changed = true;
          }
          if (changed) {
            route.followPatch = Boolean(route.syncBio && route.syncVoice);
            this.emitUpdate();
          }
        }
      }

      if (this.isPublishing && this.isConnected) {
        const isPureReceiver = Boolean(route && !(route.feedId === this.publishFeedId && (route.remoteCh || 0) === chIdx));
        if (!isPureReceiver) {
          this.scheduleConfigBroadcast();
        }
      }
    }

    scheduleConfigBroadcast() {
      if (this.configBroadcastTimer) clearTimeout(this.configBroadcastTimer);
      this.configBroadcastTimer = setTimeout(() => {
        this.configBroadcastTimer = null;
        this.publishLocalConfig();
      }, 220);
    }

    publishLocalConfig() {
      if (!this.isPublishing || !this.isConnected) return false;
      const cfg = this.buildLocalRetainedConfigPayload();
      const topic = Core && typeof Core.buildBiolistenerTopic === 'function'
        ? Core.buildBiolistenerTopic(this.publishNamespace, this.publishFeedId, 'config')
        : `${MQTT_ROOT}/${this.publishNamespace}/${this.publishFeedId}/config`;

      const selfEntry = this.feeds.get(this.publishFeedId);
      if (selfEntry && Core && typeof Core.normalizeFeedConfigPayload === 'function') {
        selfEntry.config = Core.normalizeFeedConfigPayload(cfg, selfEntry);
        selfEntry.plantSummary = selfEntry.config.plantSummary;
      }

      return this.publishMqtt(topic, cfg, true);
    }

    // =========================================================================
    // BROKER CONNECTION & DYNAMIC PER-FEED SUBSCRIPTIONS
    // =========================================================================
    extractHost(url) {
      try {
        return new URL(url).host;
      } catch (e) {
        return String(url || '').replace(/^wss?:\/\//i, '').split('/')[0];
      }
    }

    getSyncController(feedId) {
      if (!this.syncControllers.has(feedId)) {
        const ctrl = Core
          ? new Core.PlayoutSyncController({ playoutBufferMs: this.playoutBufferMs })
          : null;
        this.syncControllers.set(feedId, ctrl);
      }
      return this.syncControllers.get(feedId);
    }

    setPlayoutBufferMs(ms) {
      const clamped = Math.max(40, Math.min(1000, parseInt(ms, 10) || 180));
      this.playoutBufferMs = clamped;
      try { localStorage.setItem('biolistener_sync_buffer_ms', String(clamped)); } catch (e) {}
      this.syncControllers.forEach(ctrl => {
        if (ctrl) ctrl.setPlayoutBufferMs(clamped);
      });
      this.emitUpdate();
    }

    setBrokerUrl(url) {
      const clean = String(url || '').trim();
      if (!clean) return;
      this.brokerUrl = clean;
      try { localStorage.setItem('biolistener_mqtt_url', clean); } catch (e) {}
      this.emitUpdate();
    }

    setBrokerCredentials(username = '', password = '') {
      this.brokerUser = String(username || '').trim();
      this.brokerPass = String(password || '');
      try {
        localStorage.setItem(`biolistener_mqtt_user_${this.role}`, this.brokerUser);
        if (this.role === 'artist') {
          localStorage.setItem('biolistener_mqtt_pass_artist', this.brokerPass);
        } else if (this.brokerPass) {
          localStorage.setItem('biolistener_broker_pass', this.brokerPass);
        }
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem(`biolistener_mqtt_pass_${this.role}`, this.brokerPass);
        }
      } catch (e) {}
    }

    switchBroker(newUrl, username, password) {
      const clean = String(newUrl || '').trim();
      if (!clean) return;
      const changedUrl = clean !== this.brokerUrl;
      const changedCreds = (username !== undefined && String(username).trim() !== this.brokerUser) ||
        (password !== undefined && String(password) !== this.brokerPass);
      if (username !== undefined || password !== undefined) {
        this.setBrokerCredentials(
          username !== undefined ? username : this.brokerUser,
          password !== undefined ? password : this.brokerPass
        );
      }
      this.setBrokerUrl(clean);
      if (this.isConnected || this.isConnecting) {
        if (changedUrl || changedCreds) {
          this.disconnectBroker();
          this.connectBroker(clean);
        }
      }
    }

    connectBroker(customUrl, customUser, customPass) {
      if (customUser !== undefined || customPass !== undefined) {
        this.setBrokerCredentials(
          customUser !== undefined ? customUser : this.brokerUser,
          customPass !== undefined ? customPass : this.brokerPass
        );
      }
      if (customUrl) this.setBrokerUrl(customUrl);
      if (this.isConnected || this.isConnecting) {
        this.disconnectBroker();
        return;
      }

      if (!Core || !Core.MqttCodec) {
        this.statusText = 'MQTT codec unavailable';
        this.emitUpdate();
        return;
      }

      this.isConnecting = true;
      this.connectedHost = '';
      this.txCount = 0;
      this.rxCount = 0;
      this.echoCount = 0;
      this.lastRttMs = null;
      this.lastTopic = '';
      this.txChStats = makeEmptyChStats();
      this.activeFeedTopics.clear();
      const targetHost = this.extractHost(this.brokerUrl);
      this.statusText = `Connecting ${targetHost}...`;
      this.rxRemainder = this.emptyBytes;
      this.emitUpdate();

      try {
        const ws = new WebSocket(this.brokerUrl, 'mqtt');
        ws.binaryType = 'arraybuffer';
        this.ws = ws;

        const connTimeout = setTimeout(() => {
          if (!this.isConnected && this.ws === ws) {
            try { ws.close(); } catch (e) {}
            this.isConnecting = false;
            this.statusText = 'Timeout';
            this.emitUpdate();
          }
        }, 8000);

        ws.onopen = () => {
          if (this.ws !== ws) return;
          const connectPkt = Core.MqttCodec.encodeConnect(
            this.clientId,
            30,
            this.brokerUser || '',
            this.brokerPass || ''
          );
          ws.send(connectPkt);
        };

        ws.onmessage = (evt) => {
          if (this.ws !== ws) return;
          if (!(evt.data instanceof ArrayBuffer)) return;
          const incoming = new Uint8Array(evt.data);
          const combined = this.rxRemainder.length > 0
            ? Core.concatBytes([this.rxRemainder, incoming])
            : incoming;
          const decoded = Core.MqttCodec.decodePackets(combined);
          this.rxRemainder = decoded.remaining.length > 0
            ? (combined === incoming ? decoded.remaining.slice() : decoded.remaining)
            : this.emptyBytes;

          for (let i = 0; i < decoded.packets.length; i++) {
            const pkt = decoded.packets[i];
            if (pkt.type === 'connack') {
              clearTimeout(connTimeout);
              if (pkt.returnCode === 0) {
                this.isConnected = true;
                this.isConnecting = false;
                this.connectedHost = targetHost;
                this.statusText = `Connected (${this.role}) · ${targetHost}`;

                const baseSubs = [
                  `${MQTT_ROOT}/feeds/+/meta`,
                  `${MQTT_ROOT}/featured/+/meta`,
                  `${MQTT_ROOT}/feeds/+/ping`
                ];
                this.resetArtistPermissions();
                if (this.role === 'artist' && this.brokerUser) {
                  baseSubs.push(`${MQTT_ROOT}/featured/_perms/${this.brokerUser}`);
                  baseSubs.push(`${MQTT_ROOT}/feeds/_perms/${this.brokerUser}`);
                  baseSubs.push(`${MQTT_ROOT}/perms/${this.brokerUser}`);
                }
                this.subscribeTopics(baseSubs);

                this.syncDynamicSubscriptions();
                this.startPingLoop();
                this.announceListenerRoutes();

                if (this.isPublishing && this.role === 'publisher') {
                  this.publishLocalConfig();
                  this.announceLocalFeedMeta();
                  this.startVizPublishLoop();
                }
                if (this.pendingTestPing) {
                  this.pendingTestPing = false;
                  setTimeout(() => this.sendTestPing(), 80);
                }
                this.emitUpdate();
              } else {
                const authErr = (pkt.returnCode === 4 || pkt.returnCode === 5);
                this.disconnectBroker();
                this.statusText = authErr ? `Auth Rejected (${this.brokerUser || 'no user'})` : `Rejected (${pkt.returnCode})`;
                this.emitUpdate();
              }
            } else if (pkt.type === 'suback' || pkt.type === 'unsuback') {
              this.emitTelemetryTick();
            } else if (pkt.type === 'pingresp') {
              if (this.lastPingSentAt > 0) {
                this.lastRttMs = Math.max(1, Date.now() - this.lastPingSentAt);
                this.lastPingSentAt = 0;
                this.emitTelemetryTick();
              }
            } else if (pkt.type === 'publish') {
              this.handleIncomingPublish(pkt.topic, pkt.payloadText, Boolean(pkt.retain));
            }
          }
        };

        ws.onerror = () => {
          if (this.ws !== ws) return;
          clearTimeout(connTimeout);
          this.statusText = 'Unreachable';
          this.isConnecting = false;
          this.isConnected = false;
          this.connectedHost = '';
          this.emitUpdate();
        };

        ws.onclose = () => {
          if (this.ws !== ws) return;
          clearTimeout(connTimeout);
          const wasActive = this.isConnected;
          this.isConnected = false;
          this.isConnecting = false;
          this.connectedHost = '';
          this.activeFeedTopics.clear();
          this.stopPingLoop();
          this.stopVizPublishLoop();
          if (wasActive) {
            this.statusText = 'Disconnected';
          }
          this.emitUpdate();
        };
      } catch (err) {
        this.isConnecting = false;
        this.isConnected = false;
        this.connectedHost = '';
        this.statusText = 'Invalid URL';
        this.emitUpdate();
      }
    }

    disconnectBroker() {
      this.stopPingLoop();
      this.stopVizPublishLoop();
      this.pendingTestPing = false;
      if (this.metaAnnounceTimer) {
        clearInterval(this.metaAnnounceTimer);
        this.metaAnnounceTimer = null;
      }
      if (this.configBroadcastTimer) {
        clearTimeout(this.configBroadcastTimer);
        this.configBroadcastTimer = null;
      }
      const oldWs = this.ws;
      this.ws = null;
      if (oldWs) {
        try {
          if (oldWs.readyState === WebSocket.OPEN && Core?.MqttCodec) {
            const byeTopic = `${MQTT_ROOT}/listeners/${this.clientId}`;
            const byePkt = Core.MqttCodec.encodePublish(byeTopic, JSON.stringify({
              clientId: this.clientId,
              role: this.role,
              online: false,
              routes: [],
              ts: Date.now()
            }), false);
            oldWs.send(byePkt);
            oldWs.send(Core.MqttCodec.encodeDisconnect());
          }
          oldWs.close();
        } catch (e) {}
      }
      this.isConnected = false;
      this.isConnecting = false;
      this.connectedHost = '';
      this.activeFeedTopics.clear();
      this.resetArtistPermissions();
      this.statusText = 'Standby';
      for (const [fid, f] of this.feeds.entries()) {
        if (!f.isVirtualUtc) {
          this.feeds.delete(fid);
        }
      }
      if (window.chData) {
        for (let c = 0; c < 4; c++) {
          if (window.chData[c]) window.chData[c].mqttEnvSensor = null;
        }
      }
      if (typeof window.refreshAllSensorHUDs === 'function') {
        window.refreshAllSensorHUDs();
      }
      this.emitUpdate();
    }

    subscribeTopics(topics) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !Core?.MqttCodec) return;
      const list = (Array.isArray(topics) ? topics : [topics]).filter(Boolean);
      if (list.length === 0) return;
      const pktId = (this.packetIdCounter++ & 0xFFFF) || 1;
      const pkt = Core.MqttCodec.encodeSubscribe(pktId, list);
      this.ws.send(pkt);
    }

    unsubscribeTopics(topics) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !Core?.MqttCodec) return;
      if (typeof Core.MqttCodec.encodeUnsubscribe !== 'function') return;
      const list = (Array.isArray(topics) ? topics : [topics]).filter(Boolean);
      if (list.length === 0) return;
      const pktId = (this.packetIdCounter++ & 0xFFFF) || 1;
      const pkt = Core.MqttCodec.encodeUnsubscribe(pktId, list);
      this.ws.send(pkt);
    }

    syncDynamicSubscriptions() {
      const desired = new Set();
      const wantsRaw = (this.role === 'subscriber' || this.role === 'publisher');

      for (let localCh = 0; localCh < 4; localCh++) {
        const rt = this.channelRoutes[localCh];
        if (!rt || !rt.feedId) continue;
        const feedEntry = this.feeds.get(rt.feedId);
        if (feedEntry && feedEntry.isVirtualUtc) continue;

        const ns = (rt.namespace === 'featured' || (feedEntry && feedEntry.namespace === 'featured'))
          ? 'featured'
          : 'feeds';
        rt.namespace = ns;

        desired.add(`${MQTT_ROOT}/${ns}/${rt.feedId}/config`);
        desired.add(`${MQTT_ROOT}/${ns}/${rt.feedId}/notes`);
        desired.add(`${MQTT_ROOT}/${ns}/${rt.feedId}/viz`);
        if (wantsRaw) {
          desired.add(`${MQTT_ROOT}/${ns}/${rt.feedId}/raw`);
        }
      }

      if (!this.isConnected) return;

      const toAdd = [];
      const toRemove = [];
      desired.forEach(t => {
        if (!this.activeFeedTopics.has(t)) toAdd.push(t);
      });
      this.activeFeedTopics.forEach(t => {
        if (!desired.has(t)) toRemove.push(t);
      });

      if (toAdd.length > 0) {
        this.subscribeTopics(toAdd);
        toAdd.forEach(t => this.activeFeedTopics.add(t));
      }
      if (toRemove.length > 0) {
        this.unsubscribeTopics(toRemove);
        toRemove.forEach(t => this.activeFeedTopics.delete(t));
      }
    }

    publishMqtt(topic, objOrStr, retain = false) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isConnected || !Core?.MqttCodec) return false;
      const text = typeof objOrStr === 'string' ? objOrStr : JSON.stringify(objOrStr);
      const pkt = Core.MqttCodec.encodePublish(topic, text, retain);
      try {
        this.ws.send(pkt);
        this.txCount++;
        this.lastTopic = topic;
        this.emitTelemetryTick();
        return true;
      } catch (e) {
        return false;
      }
    }

    announceListenerRoutes() {
      if (!this.isConnected) return;
      const routes = [];
      for (let localCh = 0; localCh < 4; localCh++) {
        const r = this.channelRoutes[localCh];
        if (r && r.feedId) {
          routes.push({
            localCh,
            namespace: r.namespace || 'feeds',
            feedId: r.feedId,
            remoteCh: r.remoteCh || 0
          });
        }
      }
      this.publishMqtt(`${MQTT_ROOT}/listeners/${this.clientId}`, {
        clientId: this.clientId,
        role: this.role,
        online: true,
        routes,
        ts: Date.now()
      }, false);
    }

    sendTestPing() {
      if (!this.isConnected) {
        this.pendingTestPing = true;
        if (!this.isConnecting) {
          this.connectBroker();
        }
        return false;
      }
      const probeTopic = `${MQTT_ROOT}/feeds/${this.publishFeedId}/ping`;
      return this.publishMqtt(probeTopic, {
        type: 'ping',
        senderId: this.clientId,
        role: this.role,
        feedId: this.publishFeedId,
        ts: Date.now()
      }, false);
    }

    purgeStaleFeeds(forceAllIdle = false) {
      const now = Date.now();
      let changed = false;
      for (const [fid, f] of this.feeds.entries()) {
        if (f.isVirtualUtc) continue;
        const isRouted = this.channelRoutes.some(r => r && r.feedId === fid);
        const isOwnActive = this.isPublishing && fid === this.publishFeedId;
        if (isRouted || isOwnActive) continue;
        const isStale = (now - (f.lastSeen || 0)) > 35000;
        const isIdle = (f.msgCount || 0) === 0;
        if (isStale || (forceAllIdle && isIdle)) {
          this.feeds.delete(fid);
          changed = true;
        }
      }
      if (changed) this.emitUpdate();
      return changed;
    }

    startPingLoop() {
      this.stopPingLoop();
      this.pingTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN && Core?.MqttCodec) {
          try {
            this.lastPingSentAt = Date.now();
            this.ws.send(Core.MqttCodec.encodePingReq());
          } catch (e) {}
          this.announceListenerRoutes();
        }
        this.purgeStaleFeeds(false);
      }, 15000);
    }

    stopPingLoop() {
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
    }

    // =========================================================================
    // PUBLISHER MODE (v2 split /meta, retained /config, /notes, /viz, /raw)
    // =========================================================================
    startVizPublishLoop() {
      this.stopVizPublishLoop();
      this.vizPublishTimer = setInterval(() => {
        if (!this.isPublishing || !this.isConnected) return;
        const now = Date.now();
        let anyActive = false;
        const uS = [0, 0, 0, 0];
        const flow = [500, 500, 500, 500];
        for (let ch = 0; ch < 4; ch++) {
          const ps = this.pubVizState[ch];
          if (ps && ps.active && (now - ps.lastSampleMs) < 5000) {
            anyActive = true;
            uS[ch] = ps.lastUs;
            flow[ch] = ps.flow;
          }
        }
        if (!anyActive) return;
        const topic = `${MQTT_ROOT}/${this.publishNamespace}/${this.publishFeedId}/viz`;
        this.publishMqtt(topic, { ts: now, uS, flow }, false);
      }, 250);
    }

    stopVizPublishLoop() {
      if (this.vizPublishTimer) {
        clearInterval(this.vizPublishTimer);
        this.vizPublishTimer = null;
      }
    }

    togglePublishLocal(enable, feedIdInput, feedNameInput) {
      const prevFeedId = this.publishFeedId;
      if (feedIdInput) {
        this.publishFeedId = Core
          ? Core.sanitizeSessionFilename(feedIdInput, 'feed').toLowerCase()
          : String(feedIdInput).replace(/[^a-zA-Z0-9_-]/g, '-');
        try { localStorage.setItem('biolistener_pub_feed_id', this.publishFeedId); } catch (e) {}
      }
      if (feedNameInput) {
        this.publishName = String(feedNameInput).trim().slice(0, 48) || 'Live BioListener Rig';
        try { localStorage.setItem('biolistener_pub_feed_name', this.publishName); } catch (e) {}
        if (this.publisherInfo) this.publisherInfo.name = this.publishName;
      }

      if (prevFeedId && prevFeedId !== this.publishFeedId) {
        const oldSelf = this.feeds.get(prevFeedId);
        if (oldSelf && oldSelf.isSelfBroadcast) {
          this.feeds.delete(prevFeedId);
        }
      }

      const targetState = enable !== undefined ? Boolean(enable) : !this.isPublishing;

      if (targetState && this.role !== 'publisher') {
        this.setRole('publisher', { swapCredentials: true, reconnect: true });
      }

      this.isPublishing = targetState;

      if (this.isPublishing) {
        this.txChStats = makeEmptyChStats();
        const cfgPayload = this.buildLocalRetainedConfigPayload();
        const normCfg = (Core && typeof Core.normalizeFeedConfigPayload === 'function')
          ? Core.normalizeFeedConfigPayload(cfgPayload)
          : null;

        const existing = this.feeds.get(this.publishFeedId);
        this.feeds.set(this.publishFeedId, {
          feedId: this.publishFeedId,
          namespace: this.publishNamespace,
          name: this.publishName,
          location: (this.publisherInfo && this.publisherInfo.location) || `Loopback · ${this.connectedHost || 'Broker'}`,
          species: (normCfg && normCfg.plantSummary) || 'Active Broadcast',
          plantSummary: (normCfg && normCfg.plantSummary) || '',
          channels: 4,
          isVirtualUtc: false,
          isSelfBroadcast: true,
          hasLiveMeta: true,
          lastSeen: Date.now(),
          msgCount: existing ? (existing.msgCount || 0) : 0,
          chStats: existing && Array.isArray(existing.chStats) ? existing.chStats : makeEmptyChStats(),
          config: normCfg,
          patches: this.captureAllLocalShareablePatches()
        });

        if (!this.isConnected && !this.isConnecting) {
          this.connectBroker();
        } else if (this.isConnected) {
          this.publishLocalConfig();
          this.announceLocalFeedMeta();
          this.startVizPublishLoop();
        }
        if (this.metaAnnounceTimer) clearInterval(this.metaAnnounceTimer);
        this.metaAnnounceTimer = setInterval(() => {
          if (this.isPublishing && this.isConnected) this.announceLocalFeedMeta();
        }, 10000);
      } else {
        if (this.metaAnnounceTimer) {
          clearInterval(this.metaAnnounceTimer);
          this.metaAnnounceTimer = null;
        }
        if (this.configBroadcastTimer) {
          clearTimeout(this.configBroadcastTimer);
          this.configBroadcastTimer = null;
        }
        this.stopVizPublishLoop();
        if (this.isConnected) {
          this.publishMqtt(`${MQTT_ROOT}/${this.publishNamespace}/${this.publishFeedId}/meta`, {
            feedId: this.publishFeedId,
            name: this.publishName,
            senderId: this.clientId,
            ts: Date.now(),
            online: false
          }, true);
        }
        const isRouted = this.channelRoutes.some(r => r && r.feedId === this.publishFeedId);
        if (!isRouted) {
          this.feeds.delete(this.publishFeedId);
        }
      }
      this.emitUpdate();
    }

    announceLocalFeedMeta() {
      if (!this.isConnected || this.role !== 'publisher') return;
      const localEnv = window.localHwEnvSensor || null;
      const infoSrc = this.publisherInfo || makeDefaultPublisherInfo(this.publishName);
      const plantSummary = (infoSrc.plants || [])
        .map(p => p.species || p.name || p.type)
        .filter(Boolean)
        .slice(0, 4)
        .join(', ');

      const meta = {
        feedId: this.publishFeedId,
        name: this.publishName,
        location: infoSrc.location || 'Live Browser / USB Gateway',
        plantSummary,
        channels: 4,
        hw: 'web',
        hasRaw: true,
        ...(localEnv ? {
          sensor: localEnv.sensor || 'sht4x',
          tC: localEnv.tC,
          tF: localEnv.tF,
          rh: localEnv.rh
        } : {}),
        senderId: this.clientId,
        ts: Date.now(),
        online: true
      };
      this.publishMqtt(`${MQTT_ROOT}/${this.publishNamespace}/${this.publishFeedId}/meta`, meta, true);
    }

    broadcastTelemetryEvent(payload) {
      if (!this.isPublishing || !this.isConnected || !payload) return;
      const hasCh = typeof payload.ch === 'number' && payload.ch >= 0 && payload.ch <= 3;
      const ch = hasCh ? payload.ch : 0;
      const now = Date.now();
      const ts = payload.ts && payload.ts > 1700000000000 ? payload.ts : now;

      let subTopic = '';
      let outPacket = null;

      if (payload.type === 'note') {
        subTopic = 'notes';
        outPacket = {
          ch,
          n: payload.n,
          v: payload.v,
          d: payload.d || 250,
          senderId: this.clientId,
          ts
        };
      } else if (payload.type === 'raw' && Array.isArray(payload.p) && payload.p.length > 0) {
        subTopic = 'raw';
        outPacket = {
          ch,
          seq: payload.seq || undefined,
          p: payload.p,
          senderId: this.clientId,
          ts
        };
      } else if (payload.type === 'viz') {
        subTopic = 'viz';
        outPacket = { ...payload, ts };
      } else if (payload.type === 'env') {
        this.announceLocalFeedMeta();
        return;
      } else {
        return;
      }

      const topic = `${MQTT_ROOT}/${this.publishNamespace}/${this.publishFeedId}/${subTopic}`;
      if (this.publishMqtt(topic, outPacket, false)) {
        if (hasCh && subTopic !== 'viz') {
          const wasIdleTx = this.txChStats[ch].msgCount === 0;
          this.txChStats[ch].msgCount += 1;
          this.txChStats[ch].lastSeen = now;
          if (wasIdleTx) {
            this.emitUpdate();
          }
        }
      }
    }

    // =========================================================================
    // INCOMING MQTT MESSAGE ROUTER (biolistener/{feeds|featured}/{id}/{sub})
    // =========================================================================
    ensureFeedEntry(feedId, namespace = 'feeds', isSelfEcho = false, defaults = {}) {
      if (!this.feeds.has(feedId)) {
        this.feeds.set(feedId, {
          feedId,
          namespace: namespace === 'featured' ? 'featured' : 'feeds',
          name: isSelfEcho ? this.publishName : (defaults.name || feedId),
          location: isSelfEcho ? `Loopback · ${this.connectedHost || 'Broker'}` : (defaults.location || 'Remote Cloud Stream'),
          species: isSelfEcho ? 'Active Broadcast' : (defaults.plantSummary || defaults.species || 'Live Plant Sensor'),
          plantSummary: defaults.plantSummary || '',
          channels: defaults.channels || 4,
          activeCh: Array.isArray(defaults.activeCh) ? defaults.activeCh.slice(0, 4).map(v => Boolean(v)) : null,
          hw: defaults.hw || '',
          rssi: defaults.rssi ?? null,
          isVirtualUtc: false,
          isSelfBroadcast: isSelfEcho,
          hasLiveMeta: Boolean(defaults.hasLiveMeta),
          lastSeen: Date.now(),
          msgCount: 0,
          chStats: makeEmptyChStats(),
          config: null,
          patches: [null, null, null, null],
          env: null
        });
      }
      return this.feeds.get(feedId);
    }

    handleIncomingPublish(topic, payloadText, isRetained = false) {
      if (!topic || !payloadText) return;
      const parsed = (Core && typeof Core.parseBiolistenerTopic === 'function')
        ? Core.parseBiolistenerTopic(topic)
        : null;
      if (!parsed) return;

      if (parsed.kind === 'perms') {
        if (this.role !== 'artist') return;
        if (parsed.username && this.brokerUser && parsed.username !== this.brokerUser) return;
        let pData = null;
        try { pData = JSON.parse(payloadText.trim()); } catch (e) { return; }
        if (!pData || typeof pData !== 'object') return;

        this.rxCount++;
        this.lastTopic = topic;
        this.artistPermissions.loaded = true;
        this.artistPermissions.raw = pData;
        if (pData.all === true) this.artistPermissions.all = true;
        if (Array.isArray(pData.namespaces)) {
          pData.namespaces.forEach(ns => {
            const cleanNs = String(ns || '').trim();
            if (cleanNs) this.artistPermissions.namespaces.add(cleanNs);
          });
        }
        const nodeList = Array.isArray(pData.editable)
          ? pData.editable
          : (Array.isArray(pData.nodes) ? pData.nodes : []);
        nodeList.forEach(id => {
          const cleanId = String(id || '').trim();
          if (!cleanId) return;
          if (cleanId === '*') this.artistPermissions.all = true;
          else this.artistPermissions.editable.add(cleanId);
        });
        this.emitUpdate();
        return;
      }

      if (parsed.kind !== 'feed') return;

      const { namespace, feedId, subType } = parsed;

      let data = null;
      try {
        data = JSON.parse(payloadText.trim());
      } catch (e) {
        return;
      }
      if (!data) return;

      if (subType === 'meta') {
        const isFresh = Core && typeof Core.isLiveFeedMetaFresh === 'function'
          ? Core.isLiveFeedMetaFresh(data, Date.now(), 25000, isRetained)
          : (data.online !== false && (!isRetained || (typeof data.ts === 'number' && Math.abs(Date.now() - data.ts) <= 25000)));

        if (!isFresh) {
          const isRouted = this.channelRoutes.some(r => r && r.feedId === feedId);
          if (!isRouted && this.feeds.has(feedId)) {
            this.feeds.delete(feedId);
            this.emitUpdate();
          }
          return;
        }
      }

      this.rxCount++;
      this.lastTopic = topic;

      const isSelfEcho = Boolean((data.senderId && data.senderId === this.clientId) || (this.isPublishing && feedId === this.publishFeedId));
      if (data.senderId && data.senderId === this.clientId) {
        this.echoCount++;
        if (typeof data.ts === 'number' && data.ts > 1700000000000) {
          this.lastRttMs = Math.max(1, Date.now() - data.ts);
        }
      }

      if (subType === 'ping') {
        this.emitTelemetryTick(true);
        return;
      }

      if (subType === 'meta') {
        const hadPrev = this.feeds.has(feedId);
        const entry = this.ensureFeedEntry(feedId, namespace, isSelfEcho, { ...data, hasLiveMeta: true });
        const nextName = data.name || (entry.config && entry.config.info && entry.config.info.name) || feedId;
        const nextLoc = isSelfEcho
          ? ((this.publisherInfo && this.publisherInfo.location) || `Loopback · ${this.connectedHost || 'Broker'}`)
          : (data.location || (entry.config && entry.config.info && entry.config.info.location) || 'Remote Cloud Feed');
        const nextSummary = data.plantSummary || (entry.config && entry.config.plantSummary) || data.species || entry.species || 'Live Plant Sensor';
        const nextChannels = Math.max(1, Math.min(4, parseInt(data.channels, 10) || entry.channels || 4));
        const nextActiveCh = Array.isArray(data.activeCh)
          ? Array.from({ length: nextChannels }, (_, idx) => Boolean(data.activeCh[idx]))
          : entry.activeCh;
        const activeChChanged = JSON.stringify(entry.activeCh) !== JSON.stringify(nextActiveCh);
        const metaEnv = (Core && typeof Core.normalizeEnvSensorPayload === 'function')
          ? Core.normalizeEnvSensorPayload(data)
          : null;

        const changed = !hadPrev ||
          entry.namespace !== namespace ||
          entry.name !== nextName ||
          entry.location !== nextLoc ||
          entry.plantSummary !== nextSummary ||
          entry.channels !== nextChannels ||
          activeChChanged ||
          !entry.hasLiveMeta;

        entry.namespace = namespace;
        entry.name = nextName;
        entry.location = nextLoc;
        entry.plantSummary = nextSummary;
        entry.species = nextSummary;
        entry.channels = nextChannels;
        entry.activeCh = nextActiveCh;
        entry.hw = data.hw || entry.hw || '';
        if (typeof data.rssi === 'number') entry.rssi = data.rssi;
        entry.hasLiveMeta = true;
        entry.isSelfBroadcast = isSelfEcho;
        entry.lastSeen = Date.now();
        if (metaEnv) entry.env = metaEnv;

        for (let localCh = 0; localCh < 4; localCh++) {
          const rt = this.channelRoutes[localCh];
          if (rt && rt.feedId === feedId && metaEnv && window.chData && window.chData[localCh]) {
            window.chData[localCh].mqttEnvSensor = metaEnv;
          }
        }
        if (metaEnv && typeof window.refreshAllSensorHUDs === 'function') {
          window.refreshAllSensorHUDs();
        }
        if (changed) this.emitUpdate();
        else this.emitTelemetryTick();
        return;
      }

      if (subType === 'config') {
        const entry = this.ensureFeedEntry(feedId, namespace, isSelfEcho, data.info || {});
        const normCfg = (Core && typeof Core.normalizeFeedConfigPayload === 'function')
          ? Core.normalizeFeedConfigPayload(data, entry)
          : null;
        if (!normCfg) return;

        entry.config = normCfg;
        entry.namespace = namespace;
        entry.lastSeen = Date.now();
        if (normCfg.info.name && !isSelfEcho) entry.name = normCfg.info.name;
        if (normCfg.info.location && !isSelfEcho) entry.location = normCfg.info.location;
        if (normCfg.plantSummary) {
          entry.plantSummary = normCfg.plantSummary;
          entry.species = normCfg.plantSummary;
        }

        for (let localCh = 0; localCh < 4; localCh++) {
          const rt = this.channelRoutes[localCh];
          if (rt && rt.feedId === feedId) {
            this.applyFeedConfigToLocalChannel(localCh, feedId, rt.remoteCh || 0, normCfg, false);
          }
        }
        this.emitUpdate();
        return;
      }

      if (subType === 'viz') {
        const entry = this.ensureFeedEntry(feedId, namespace, isSelfEcho);
        entry.lastSeen = Date.now();
        entry.msgCount = (entry.msgCount || 0) + 1;

        const flowArr = Array.isArray(data.flow) ? data.flow : null;
        const usArr = Array.isArray(data.uS) ? data.uS : null;
        if (flowArr) {
          for (let rCh = 0; rCh < Math.min(4, flowArr.length); rCh++) {
            entry.chStats[rCh].vizCount = (entry.chStats[rCh].vizCount || 0) + 1;
            entry.chStats[rCh].lastSeen = entry.lastSeen;
          }
          for (let localCh = 0; localCh < 4; localCh++) {
            const rt = this.channelRoutes[localCh];
            if (!rt || rt.feedId !== feedId || this.isLocalChPlayingFileStream(localCh)) continue;
            const rCh = rt.remoteCh || 0;
            if (rCh < flowArr.length && this.flowInterpolator) {
              const uVal = (usArr && rCh < usArr.length && usArr[rCh] > 0) ? usArr[rCh] : null;
              this.flowInterpolator.pushChannelFlow(localCh, flowArr[rCh], uVal, entry.lastSeen);
              this.ensureVizLoop();
            }
          }
        }
        this.emitTelemetryTick();
        return;
      }

      if (subType === 'notes') {
        const isNewFeed = !this.feeds.has(feedId);
        const entry = this.ensureFeedEntry(feedId, namespace, isSelfEcho);
        const rCh = Math.max(0, Math.min(3, typeof data.ch === 'number' ? data.ch : 0));
        const wasIdleCh = entry.chStats[rCh].msgCount === 0;
        entry.lastSeen = Date.now();
        entry.msgCount = (entry.msgCount || 0) + 1;
        entry.chStats[rCh].msgCount += 1;
        entry.chStats[rCh].noteCount = (entry.chStats[rCh].noteCount || 0) + 1;
        entry.chStats[rCh].lastSeen = entry.lastSeen;

        if (isNewFeed || wasIdleCh) this.emitUpdate();
        else this.emitTelemetryTick();

        this.dispatchSyncedFeedPacket(feedId, { ...data, type: 'note', ch: rCh });
        return;
      }

      if (subType === 'raw') {
        const isNewFeed = !this.feeds.has(feedId);
        const entry = this.ensureFeedEntry(feedId, namespace, isSelfEcho);
        const rCh = Math.max(0, Math.min(3, typeof data.ch === 'number' ? data.ch : 0));
        const wasIdleCh = entry.chStats[rCh].msgCount === 0;
        entry.lastSeen = Date.now();
        entry.msgCount = (entry.msgCount || 0) + 1;
        entry.chStats[rCh].msgCount += 1;
        entry.chStats[rCh].rawCount = (entry.chStats[rCh].rawCount || 0) + 1;
        entry.chStats[rCh].lastSeen = entry.lastSeen;

        if (isNewFeed || wasIdleCh) this.emitUpdate();
        else this.emitTelemetryTick();

        this.dispatchSyncedFeedPacket(feedId, { ...data, type: 'raw', ch: rCh });
      }
    }

    // =========================================================================
    // CHANNEL ROUTING & SPLIT LOCK CONTROLS
    // =========================================================================
    resetChannelBuffers(localCh) {
      if (localCh >= 0 && localCh <= 3) {
        this.rawSampleQueues[localCh] = [];
        this.rawPacerStates[localCh] = null;
        if (this.flowInterpolator) this.flowInterpolator.resetChannel(localCh);
        this.lastWiggleFrames[localCh] = null;
        if (typeof window.applyWiggleToSynth === 'function') {
          window.applyWiggleToSynth(localCh, {
            ch: localCh,
            uS: null,
            rawUnit: 0.5,
            shapedUnit: 0.5,
            cc: 74,
            ccVal: 64,
            ccEmit: false,
            target: 'off',
            enabled: false
          });
        }
      }
      if (window.chData && window.chData[localCh]) {
        window.chData[localCh].waveBuffer = [];
        window.chData[localCh].vizBuffer = [];
        window.chData[localCh].vizFlowBuffer = [];
        window.chData[localCh].lastVizFrame = null;
        window.chData[localCh].lastVizTime = 0;
        window.chData[localCh].notes = [];
        window.chData[localCh].mqttEnvSensor = null;
      }
    }

    assignRoute(localCh, feedIdOrEmpty, remoteCh = 0, followPatch = true, namespaceOverride = null) {
      if (localCh < 0 || localCh > 3) return;
      const prev = this.channelRoutes[localCh];
      if (!feedIdOrEmpty) {
        if (prev) this.resetChannelBuffers(localCh);
        this.channelRoutes[localCh] = null;
        this.lastAppliedBioSig[localCh] = null;
        this.lastAppliedVoiceSig[localCh] = null;
        this.lastAppliedWiggleSig[localCh] = null;
      } else {
        if (window.audioCtx && window.audioCtx.state === 'suspended') {
          window.audioCtx.resume().catch(() => {});
        }
        if (typeof window.ensureSynths === 'function') window.ensureSynths();
        const rCh = Math.max(0, Math.min(3, parseInt(remoteCh, 10) || 0));
        const feed = this.feeds.get(feedIdOrEmpty);
        const ns = namespaceOverride || (feed && feed.namespace) || 'feeds';
        const routeChanged = !prev || prev.feedId !== feedIdOrEmpty || prev.remoteCh !== rCh;
        if (routeChanged) {
          this.resetChannelBuffers(localCh);
          this.lastAppliedBioSig[localCh] = null;
          this.lastAppliedVoiceSig[localCh] = null;
          this.lastAppliedWiggleSig[localCh] = null;
        }
        const shouldFollow = followPatch !== undefined ? Boolean(followPatch) : true;
        this.channelRoutes[localCh] = {
          namespace: ns === 'featured' ? 'featured' : 'feeds',
          feedId: feedIdOrEmpty,
          remoteCh: rCh,
          syncBio: shouldFollow,
          syncVoice: shouldFollow,
          syncWiggle: shouldFollow,
          followPatch: shouldFollow,
          artistLive: this.canEditFeed(feedIdOrEmpty, ns)
        };

        if (feed && feed.env && window.chData && window.chData[localCh]) {
          window.chData[localCh].mqttEnvSensor = feed.env;
        }

        if (feed && feed.config) {
          this.applyFeedConfigToLocalChannel(localCh, feedIdOrEmpty, rCh, feed.config, true);
        }
      }

      this.syncDynamicSubscriptions();
      this.announceListenerRoutes();

      if (typeof window.refreshAllSensorHUDs === 'function') {
        window.refreshAllSensorHUDs();
      }
      this.emitUpdate();
    }

    setRouteSyncBio(localCh, enable) {
      if (localCh < 0 || localCh > 3) return false;
      const route = this.channelRoutes[localCh];
      if (!route) return false;
      route.syncBio = Boolean(enable);
      route.followPatch = Boolean(route.syncBio && route.syncVoice);
      if (route.syncBio) {
        this.lastAppliedBioSig[localCh] = null;
        const feed = this.feeds.get(route.feedId);
        if (feed && feed.config) {
          this.applyFeedConfigToLocalChannel(localCh, route.feedId, route.remoteCh || 0, feed.config, true);
        }
      }
      this.emitUpdate();
      return route.syncBio;
    }

    setRouteSyncVoice(localCh, enable) {
      if (localCh < 0 || localCh > 3) return false;
      const route = this.channelRoutes[localCh];
      if (!route) return false;
      route.syncVoice = Boolean(enable);
      route.followPatch = Boolean(route.syncBio && route.syncVoice);
      if (route.syncVoice) {
        this.lastAppliedVoiceSig[localCh] = null;
        const feed = this.feeds.get(route.feedId);
        if (feed && feed.config) {
          this.applyFeedConfigToLocalChannel(localCh, route.feedId, route.remoteCh || 0, feed.config, true);
        }
      }
      this.emitUpdate();
      return route.syncVoice;
    }

    setRouteSyncWiggle(localCh, enable) {
      if (localCh < 0 || localCh > 3) return false;
      const route = this.channelRoutes[localCh];
      if (!route) return false;
      route.syncWiggle = Boolean(enable);
      if (route.syncWiggle) {
        this.lastAppliedWiggleSig[localCh] = null;
        const feed = this.feeds.get(route.feedId);
        if (feed && feed.config) {
          this.applyFeedConfigToLocalChannel(localCh, route.feedId, route.remoteCh || 0, feed.config, true);
        }
      }
      this.emitUpdate();
      return route.syncWiggle;
    }

    setRouteFollowPatch(localCh, enable) {
      if (localCh < 0 || localCh > 3) return false;
      const route = this.channelRoutes[localCh];
      if (!route) return false;
      const nextFollow = Boolean(enable);
      route.syncBio = nextFollow;
      route.syncVoice = nextFollow;
      route.syncWiggle = nextFollow;
      route.followPatch = nextFollow;
      if (nextFollow) {
        this.lastAppliedBioSig[localCh] = null;
        this.lastAppliedVoiceSig[localCh] = null;
        this.lastAppliedWiggleSig[localCh] = null;
        const feed = this.feeds.get(route.feedId);
        if (feed && feed.config) {
          this.applyFeedConfigToLocalChannel(localCh, route.feedId, route.remoteCh || 0, feed.config, true);
        }
      }
      this.emitUpdate();
      return nextFollow;
    }

    toggleRouteFollowPatch(localCh) {
      if (localCh < 0 || localCh > 3) return false;
      const route = this.channelRoutes[localCh];
      if (!route) return false;
      const allSynced = Boolean(route.syncBio !== false && route.syncVoice !== false);
      return this.setRouteFollowPatch(localCh, !allSynced);
    }

    toggleRoute(localCh, feedId, remoteCh = 0) {
      if (localCh < 0 || localCh > 3) return null;
      const feed = feedId ? this.feeds.get(feedId) : null;
      const ns = (feed && feed.namespace) || 'feeds';
      const cur = this.channelRoutes[localCh];
      const rCh = Math.max(0, Math.min(3, parseInt(remoteCh, 10) || 0));
      if (cur && cur.feedId === feedId && cur.remoteCh === rCh) {
        this.assignRoute(localCh, null);
      } else {
        this.assignRoute(localCh, feedId, rCh, true, ns);
      }
      return this.channelRoutes[localCh];
    }

    clearAllRoutes() {
      for (let ch = 0; ch < 4; ch++) {
        if (this.channelRoutes[ch]) this.resetChannelBuffers(ch);
      }
      this.channelRoutes = [null, null, null, null];
      this.lastAppliedBioSig = [null, null, null, null];
      this.lastAppliedVoiceSig = [null, null, null, null];
      this.lastAppliedWiggleSig = [null, null, null, null];
      this.syncDynamicSubscriptions();
      this.announceListenerRoutes();
      if (typeof window.refreshAllSensorHUDs === 'function') {
        window.refreshAllSensorHUDs();
      }
      this.emitUpdate();
    }

    getActiveRouteCount() {
      return this.channelRoutes.filter(Boolean).length;
    }

    isLocalChPlayingFileStream(localCh) {
      return Boolean(
        window.dataStreamer &&
        typeof window.dataStreamer.isChannelPlayingStream === 'function' &&
        window.dataStreamer.isChannelPlayingStream(localCh)
      );
    }

    // =========================================================================
    // SYNCED PLAYOUT & LISTENER POST-NOTE TRANSFORMER
    // =========================================================================
    dispatchSyncedFeedPacket(feedId, packet) {
      const remoteCh = typeof packet.ch === 'number' ? packet.ch : 0;
      const matchingLocalChs = [];
      for (let localCh = 0; localCh < 4; localCh++) {
        const route = this.channelRoutes[localCh];
        if (route && route.feedId === feedId && route.remoteCh === remoteCh) {
          if (!this.isLocalChPlayingFileStream(localCh)) {
            matchingLocalChs.push(localCh);
          }
        }
      }
      if (matchingLocalChs.length === 0) return;

      const syncCtrl = this.getSyncController(feedId);
      const nowMs = Date.now();
      const sched = syncCtrl
        ? syncCtrl.schedule(packet.ts || nowMs, nowMs)
        : { delayMs: 15, audioTimeOffsetSec: 0.015, dropped: false };

      if (sched.dropped) return;

      const baseTargetAudioTime = (window.audioCtx ? window.audioCtx.currentTime : 0) + sched.audioTimeOffsetSec;
      const feedEntry = this.feeds.get(feedId);
      const chStat = (feedEntry && Array.isArray(feedEntry.chStats)) ? feedEntry.chStats[remoteCh] : null;
      const publisherBio = (feedEntry && feedEntry.config && Array.isArray(feedEntry.config.bio))
        ? feedEntry.config.bio[remoteCh]
        : null;
      const hasRawStream = Boolean(
        (feedEntry && feedEntry.isVirtualUtc) ||
        (chStat && (chStat.rawCount || 0) > 0)
      );
      const isRawOnlyRemote = Boolean(
        feedEntry &&
        !feedEntry.isVirtualUtc &&
        chStat &&
        (chStat.rawCount || 0) >= 6 &&
        (chStat.noteCount || 0) === 0
      );

      for (let i = 0; i < matchingLocalChs.length; i++) {
        const targetLocalCh = matchingLocalChs[i];
        const route = this.channelRoutes[targetLocalCh];
        const bioCustom = Boolean(route && route.syncBio === false);
        const isSubscriberRole = (this.role === 'subscriber' || this.role === 'publisher');

        if (packet.type === 'note') {
          if (isSubscriberRole && bioCustom && hasRawStream) {
            continue;
          }

          let outNote = packet.n;
          let outVel = packet.v;
          let outDur = packet.d || 250;
          const synthCh = window.synthChannels ? window.synthChannels[targetLocalCh] : null;
          const localParams = (synthCh && synthCh.params) ? synthCh.params : null;

          if (bioCustom && localParams && Core && typeof Core.transformListenerNote === 'function') {
            const transformed = Core.transformListenerNote(packet, localParams, publisherBio);
            if (transformed.dropped) {
              if (typeof window.triggerDensityVisualizer === 'function') {
                window.triggerDensityVisualizer(targetLocalCh, 'drop', transformed.note, transformed.velocity, transformed.duration);
              }
              continue;
            }
            outNote = transformed.note;
            outVel = transformed.velocity;
            outDur = transformed.duration;
          }

          let chAudioTime = baseTargetAudioTime;
          let chDelayMs = Math.max(0, sched.delayMs);
          const quantStep = localParams ? Math.round(Number(localParams.quantize) || 0) : 0;
          if (quantStep > 0 && window.bioClock && typeof window.bioClock.quantizeAudioTime === 'function') {
            chAudioTime = window.bioClock.quantizeAudioTime(baseTargetAudioTime, quantStep);
            const nowAudio = window.audioCtx ? window.audioCtx.currentTime : 0;
            chDelayMs = Math.max(0, (chAudioTime - nowAudio) * 1000);
          }

          if (typeof window.sendMidiNote === 'function') {
            window.sendMidiNote(targetLocalCh, outNote, outVel, outDur, chAudioTime);
          }
          setTimeout(() => {
            if (this.isLocalChPlayingFileStream(targetLocalCh)) return;
            if (typeof window.processBiodata === 'function') {
              window.processBiodata(
                { ...packet, ch: targetLocalCh, n: outNote, v: outVel, d: outDur, _audioAlreadyScheduled: true },
                'mqtt'
              );
            }
          }, Math.min(4000, Math.round(chDelayMs)));
        } else if (packet.type === 'raw' && Array.isArray(packet.p) && packet.p.length > 0) {
          const sonifyRawLocally = isSubscriberRole && (bioCustom || isRawOnlyRemote);
          this.enqueueSmoothRawPacket(targetLocalCh, packet.p, Math.max(0, sched.delayMs), sonifyRawLocally);

          const hasViz = Boolean(chStat && (chStat.vizCount || 0) > 0);
          if (!hasViz && this.flowInterpolator && Core && typeof Core.ticksToConductance === 'function') {
            const lastTick = packet.p[packet.p.length - 1];
            if (lastTick > 0) {
              this.flowInterpolator.pushRawConductance(targetLocalCh, Core.ticksToConductance(lastTick), nowMs);
              this.ensureVizLoop();
            }
          }
        }
      }
    }

    enqueueSmoothRawPacket(localCh, rawSamples, delayMs, sonifyLocally) {
      if (localCh < 0 || localCh > 3 || !Array.isArray(rawSamples) || rawSamples.length === 0) return;
      const nowPerf = (typeof performance !== 'undefined' && typeof performance.now === 'function')
        ? performance.now()
        : Date.now();

      let scheduledItems;
      if (Core && typeof Core.planSmoothRawBatchSchedule === 'function') {
        const res = Core.planSmoothRawBatchSchedule(
          rawSamples,
          nowPerf,
          delayMs,
          this.rawPacerStates[localCh],
          { playoutBufferMs: this.playoutBufferMs }
        );
        this.rawPacerStates[localCh] = res.state;
        scheduledItems = res.scheduled;
      } else {
        const step = 96 / rawSamples.length;
        const start = Math.max(nowPerf, nowPerf + delayMs - 96);
        scheduledItems = rawSamples
          .filter(t => t && t > 0)
          .map((ticks, idx) => ({ dueMs: start + (idx + 1) * step, ticks }));
      }

      const q = this.rawSampleQueues[localCh];
      for (let i = 0; i < scheduledItems.length; i++) {
        q.push({
          dueMs: scheduledItems[i].dueMs,
          ticks: scheduledItems[i].ticks,
          sonifyLocally
        });
      }

      if (q.length > 200) {
        q.splice(0, q.length - 140);
      }

      this.ensureRawPacerLoop();
    }

    ensureRawPacerLoop() {
      if (this.rawPacerRafId !== null) return;
      const step = () => {
        this.rawPacerRafId = null;
        const nowPerf = (typeof performance !== 'undefined' && typeof performance.now === 'function')
          ? performance.now()
          : Date.now();
        if (this.drainRawSampleQueues(nowPerf)) {
          this.ensureRawPacerLoop();
        }
      };
      if (typeof window.requestAnimationFrame === 'function') {
        this.rawPacerRafId = window.requestAnimationFrame(step);
      } else {
        this.rawPacerRafId = setTimeout(step, 16);
      }
    }

    drainRawSampleQueues(nowPerf) {
      this.lastRafDrainMs = nowPerf;
      let hasRemaining = false;

      for (let localCh = 0; localCh < 4; localCh++) {
        const q = this.rawSampleQueues[localCh];
        if (!q || q.length === 0) continue;

        if (!this.channelRoutes[localCh] || this.isLocalChPlayingFileStream(localCh)) {
          q.length = 0;
          this.rawPacerStates[localCh] = null;
          continue;
        }

        if (q[0].dueMs <= nowPerf) {
          const sonifyFlag = Boolean(q[0].sonifyLocally);
          const dueTicks = [];
          const maxDrainPerTick = (typeof document !== 'undefined' && document.hidden) ? 32 : 12;
          let drainCount = 0;
          while (
            drainCount < q.length &&
            drainCount < maxDrainPerTick &&
            q[drainCount].dueMs <= nowPerf &&
            Boolean(q[drainCount].sonifyLocally) === sonifyFlag
          ) {
            dueTicks.push(q[drainCount].ticks);
            drainCount++;
          }
          if (drainCount > 0) {
            q.splice(0, drainCount);
            if (typeof window.processBiodata === 'function') {
              window.processBiodata(
                { type: 'raw', ch: localCh, p: dueTicks, _sonifyRawLocally: sonifyFlag },
                'mqtt'
              );
            }
          }
        }

        if (q.length > 0) {
          hasRemaining = true;
        }
      }

      return hasRemaining;
    }

    // =========================================================================
    // DETERMINISTIC UTC VIRTUAL BOTANICAL GENERATOR (WITH 4 Hz /viz FLOW)
    // =========================================================================
    startVirtualUtcLoop() {
      if (this.virtualTickTimer) clearInterval(this.virtualTickTimer);
      this.virtualTickTimer = setInterval(() => {
        const nowPerf = (typeof performance !== 'undefined' && typeof performance.now === 'function')
          ? performance.now()
          : Date.now();
        if ((typeof document !== 'undefined' && document.hidden) || (nowPerf - this.lastRafDrainMs > 75)) {
          this.drainRawSampleQueues(nowPerf);
        }

        const routedUtcFeedIds = new Set();
        for (let ch = 0; ch < 4; ch++) {
          const r = this.channelRoutes[ch];
          if (r && r.feedId && r.feedId.startsWith('utc-')) {
            routedUtcFeedIds.add(r.feedId);
          }
        }
        if (routedUtcFeedIds.size === 0) return;

        const nowMs = Date.now();
        const slot = Math.floor(nowMs / 80);
        if (slot === this.lastProcessedUtcSlot) return;
        this.lastProcessedUtcSlot = slot;
        const slotTimestampMs = slot * 80;
        const vizSlot = Math.floor(nowMs / 240);
        const emitVizNow = (vizSlot !== this.lastVirtualVizSlot);
        if (emitVizNow) this.lastVirtualVizSlot = vizSlot;

        UTC_BOTANICAL_FEEDS.forEach((vf) => {
          if (!routedUtcFeedIds.has(vf.feedId)) return;
          const feedMeta = this.feeds.get(vf.feedId);
          if (feedMeta) {
            feedMeta.lastSeen = nowMs;
            feedMeta.msgCount = (feedMeta.msgCount || 0) + 1;
          }

          for (let rCh = 0; rCh < vf.channels; rCh++) {
            const isChRouted = this.channelRoutes.some(r => r && r.feedId === vf.feedId && r.remoteCh === rCh);
            if (!isChRouted) continue;

            const tSec = slotTimestampMs / 1000;
            const chSeed = vf.seed ^ (rCh * 0x9E3779B9);
            const slowWave = Math.sin(tSec * 0.42 + rCh * 1.7) * 0.55 + Math.cos(tSec * 0.13 + rCh) * 0.35;
            const microWave = Math.sin(tSec * 2.3 + rCh * 0.9) * 0.15;
            const spikeRoll = hash32(slot ^ chSeed);
            const actionSpike = spikeRoll > 0.93 ? ((spikeRoll - 0.93) / 0.07) * 2.8 : 0;

            const pulseSamples = [];
            for (let s = 0; s < 5; s++) {
              const jitter = (hash32((slot * 8 + s) ^ chSeed) - 0.5) * (vf.swingTicks * 0.14);
              const ticks = Math.max(
                45000,
                Math.round(vf.baseTicks - (slowWave + microWave + actionSpike * (s / 4)) * vf.swingTicks + jitter)
              );
              pulseSamples.push(ticks);
            }

            if (this.role !== 'listener') {
              this.dispatchSyncedFeedPacket(vf.feedId, {
                type: 'raw',
                ch: rCh,
                ts: slotTimestampMs,
                p: pulseSamples
              });
            }

            const winKey = `${vf.feedId}:${rCh}`;
            if (!this.virtualWindows.has(winKey)) this.virtualWindows.set(winKey, []);
            const win = this.virtualWindows.get(winKey);
            const pubParams = (vf.patches && vf.patches[rCh] && vf.patches[rCh].params)
              ? vf.patches[rCh].params
              : window.defaultParams;
            const sampleWindow = Math.max(2, Math.min(2000, Math.round(Number(pubParams?.sampleSize) || 40)));
            const thresh = pubParams ? (pubParams.threshold || 2.0) : 2.0;

            let latestStats = null;
            let latestUs = 0;
            for (let s = 0; s < pulseSamples.length; s++) {
              const rVal = (Core && typeof Core.ticksToConductance === 'function')
                ? Core.ticksToConductance(pulseSamples[s])
                : (1e6 / Math.max(100, (pulseSamples[s] / (240e6 * Math.LN2 * 4.7e-9)) - 3900));
              latestUs = rVal;
              win.push(rVal);
              while (win.length > sampleWindow) win.shift();

              if (win.length >= Math.min(10, sampleWindow) && Core && typeof Core.evaluateBioSampleWindow === 'function') {
                const stats = Core.evaluateBioSampleWindow(win, rVal, thresh, true);
                latestStats = stats;
                const sampleTs = slotTimestampMs - 80 + (s + 1) * 16;
                const lastTrig = this.virtualLastTriggerMs.get(winKey) || 0;
                if (stats.isOverThreshold && (sampleTs - lastTrig > 150)) {
                  const mapped = Core.sonifyBioSample(
                    stats,
                    rVal,
                    pubParams,
                    hash32((slot * 8 + s + 777) ^ chSeed)
                  );
                  const densityPass = (hash32((slot * 8 + s + 999) ^ chSeed) * 100) <= (pubParams?.density ?? 100);
                  if (densityPass) {
                    this.virtualLastTriggerMs.set(winKey, sampleTs);
                    this.dispatchSyncedFeedPacket(vf.feedId, {
                      type: 'note',
                      ch: rCh,
                      ts: sampleTs,
                      n: mapped.note,
                      v: mapped.velocity,
                      d: mapped.duration
                    });
                  }
                }
              }
            }

            if (emitVizNow && latestStats && this.flowInterpolator && Core && typeof Core.computeTanhFlow === 'function') {
              const flowVal = Core.computeTanhFlow(latestUs, latestStats.mean, latestStats.rawStdev);
              for (let lCh = 0; lCh < 4; lCh++) {
                const rt = this.channelRoutes[lCh];
                if (rt && rt.feedId === vf.feedId && rt.remoteCh === rCh && !this.isLocalChPlayingFileStream(lCh)) {
                  this.flowInterpolator.pushChannelFlow(lCh, flowVal, Math.round(latestUs * 10) / 10, nowMs);
                  this.ensureVizLoop();
                }
              }
            }
          }
        });
      }, 80);
    }

    getAggregateSyncStats() {
      let activeCtrl = null;
      for (let ch = 0; ch < 4; ch++) {
        const r = this.channelRoutes[ch];
        if (r && this.syncControllers.has(r.feedId)) {
          activeCtrl = this.syncControllers.get(r.feedId);
          break;
        }
      }
      if (!activeCtrl) {
        return {
          playoutBufferMs: this.playoutBufferMs,
          offsetMs: 0,
          jitterMs: 0,
          syncedCount: 0,
          lateCount: 0
        };
      }
      return activeCtrl.getDiagnostics();
    }

    getState() {
      const sortedFeeds = Array.from(this.feeds.values()).sort((a, b) => {
        const aVirt = a.isVirtualUtc ? 1 : 0;
        const bVirt = b.isVirtualUtc ? 1 : 0;
        if (aVirt !== bVirt) return aVirt - bVirt;
        if (Boolean(a.isSelfBroadcast) !== Boolean(b.isSelfBroadcast)) {
          return a.isSelfBroadcast ? -1 : 1;
        }
        const aFeat = a.namespace === 'featured' ? 0 : 1;
        const bFeat = b.namespace === 'featured' ? 0 : 1;
        return aFeat - bFeat;
      });

      return {
        role: this.role,
        brokerUrl: this.brokerUrl,
        brokerUser: this.brokerUser,
        hasBrokerPass: Boolean(this.brokerPass),
        connectedHost: this.connectedHost,
        isConnected: this.isConnected,
        isConnecting: this.isConnecting,
        statusText: this.statusText,
        txCount: this.txCount,
        rxCount: this.rxCount,
        echoCount: this.echoCount,
        lastRttMs: this.lastRttMs,
        lastTopic: this.lastTopic,
        activeSubCount: this.activeFeedTopics.size,
        isPublishing: this.isPublishing,
        publishNamespace: this.publishNamespace,
        publishFeedId: this.publishFeedId,
        publishName: this.publishName,
        publisherInfo: this.publisherInfo,
        txChStats: this.txChStats.map(s => ({ ...s })),
        playoutBufferMs: this.playoutBufferMs,
        channelRoutes: this.channelRoutes.map(r => (r ? { ...r } : null)),
        wiggleConfigs: [0, 1, 2, 3].map(ch => this.getChannelWiggleConfig(ch)),
        activeRouteCount: this.getActiveRouteCount(),
        artistPermissionsLoaded: Boolean(this.artistPermissions && this.artistPermissions.loaded),
        artistEditableAll: Boolean(this.artistPermissions && this.artistPermissions.all),
        artistEditableIds: this.artistPermissions ? Array.from(this.artistPermissions.editable) : [],
        feeds: sortedFeeds,
        syncStats: this.getAggregateSyncStats()
      };
    }

    getFeedById(feedId) {
      return feedId ? (this.feeds.get(feedId) || null) : null;
    }

    emitTelemetryTick(forceImmediate = false) {
      const now = Date.now();
      if (!forceImmediate && now - this.lastTelemetryEmitMs < 250) return;
      this.lastTelemetryEmitMs = now;
      window.dispatchEvent(new CustomEvent('bioquad_mqtt_telemetry'));
      window.dispatchEvent(new CustomEvent('biolistener_mqtt_telemetry'));
    }

    emitUpdate() {
      const state = this.getState();
      window.dispatchEvent(new CustomEvent('bioquad_feeds_update', { detail: state }));
      window.dispatchEvent(new CustomEvent('biolistener_feeds_update', { detail: state }));
    }
  }

  window.BROKER_PRESETS = BROKER_PRESETS;
  window.ROLE_DEFAULT_USERS = ROLE_DEFAULT_USERS;
  const instance = new BioListenerFeedsManager();
  window.bioListenerFeeds = instance;
  window.bioquadFeeds = instance; // Backwards-compatible alias for existing modules
})(window);
