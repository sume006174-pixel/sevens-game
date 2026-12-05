/**
 * ROYAL SEVENS — Resilient Multiplayer Transport via ntfy.sh SSE + Minimal POST
 *
 * Key architecture:
 * 1. Receive: Single persistent `EventSource` connection to `https://ntfy.sh/<TOPIC>/sse?since=60s`
 *    (Zero GET polling -> prevents HTTP 429 rate-limiting on shared Wi-Fi across multiple iPhones).
 * 2. Send: Minimal `POST` with `Content-Type: text/plain; charset=utf-8` (CORS simple request, no preflight),
 *    serialized queue, rule-change debounce, and automatic exponential backoff retry (1s -> 2s -> 4s).
 * 3. Discovery & Auto Host Merge:
 *    - Waits 2.5s reading `since=60s` history + live stream for any active host within the last 60s.
 *    - If two devices become host simultaneously, comparing `(hostCreatedAt, clientId)` automatically
 *      keeps the earlier host and demotes the other into a Guest sending `JOIN`.
 * 4. High Fault Tolerance:
 *    - Host sends `HOST_PING` every 20s; host failover timeout is 80s (>= 75s).
 *    - Temporary network drops NEVER kick players; shows `🟡 再接続中...` and auto-recovers.
 *    - Players only leave when explicitly pressing the Exit (`退出`) button.
 */
(function () {
  // Identical static topic across all devices and sessions (never randomized per boot)
  const NTFY_TOPIC = 'rsv7_lounge_8x4m9q2k7w5p3n6j2v9b';
  const NTFY_POST_URL = `https://ntfy.sh/${NTFY_TOPIC}`;
  const NTFY_SSE_URL = `https://ntfy.sh/${NTFY_TOPIC}/sse?since=60s`;

  const DISCOVERY_WAIT_MS = 2500;
  const ACTIVE_HOST_WINDOW_MS = 60000;
  const HOST_PING_INTERVAL_MS = 20000;
  const HOST_TIMEOUT_MS = 80000; // >= 75s generous tolerance

  function encodeDeltaMove(move) {
    if (!move) return null;
    if (move.type === 'card') return { c: move.card };
    if (move.type === 'pass') return { p: 1 };
    if (move.type === 'joker_skip') return { j: [move.suit, move.skipRank, move.cardRank] };
    return null;
  }

  function decodeDeltaMove(pkt) {
    if (!pkt) return null;
    if (pkt.c) return { type: 'card', card: pkt.c };
    if (pkt.p) return { type: 'pass' };
    if (Array.isArray(pkt.j) && pkt.j.length === 3) {
      return { type: 'joker_skip', suit: pkt.j[0], skipRank: pkt.j[1], cardRank: pkt.j[2] };
    }
    return null;
  }

  function isPriorityHost(hcA, idA, hcB, idB) {
    const tA = hcA || Number.MAX_SAFE_INTEGER;
    const tB = hcB || Number.MAX_SAFE_INTEGER;
    if (tA !== tB) return tA < tB;
    return String(idA) < String(idB);
  }

  class SevensNetwork {
    constructor() {
      this.clientId = this._initClientId();
      this.nickname = 'ゲスト';
      this.active = false;
      this.discovering = false;
      this.isHost = false;

      this.es = null;
      this.esConnected = false;
      this.postHealthy = true;

      this.fullState = null;
      this.hostCreatedAt = 0;
      this.lastHostSeenAt = 0;
      this.lastHostSentAt = 0;
      this.lastRivalPingAt = 0;

      // Deduplicate replayed ntfy envelope IDs for action commands (JOIN, MOVE, LEAVE, etc.)
      this.processedActionIds = new Set();
      this.discoveryCandidates = new Map(); // hostId -> { hostId, hc, lastTimeMs, statePkt }
      this.discoveryLeftIds = new Set();

      this._discoveryTimer = null;
      this._esReconnectTimer = null;
      this._esBackoffMs = 1500;
      this._hbTimer = null;
      this._joinRetryTimer = null;
      this._cpuTimer = null;
      this._broadcastDebounceTimer = null;
      this._postChain = Promise.resolve();

      this.onViewUpdate = null;
      this.onToast = null;
      this.onConnectionChange = null; // ({ state: 'connecting'|'connected'|'reconnecting', isHost, humanCount }) => void
      this.getCpuDelayMs = () => 750;

      this._bindLifecycleEvents();
    }

    _initClientId() {
      // Persist per-device ID in localStorage so iPhone Safari / PWA reloads reclaim the exact seat,
      // while supporting multi-tab testing on a single PC via per-tab sessionStorage + BroadcastChannel probe.
      let chosenId = null;
      try {
        chosenId = sessionStorage.getItem('sevens_tab_cid');
      } catch (_) {}

      const hadTabId = !!chosenId;
      if (!chosenId) {
        try {
          chosenId = localStorage.getItem('sevens_device_cid');
          if (!chosenId) {
            chosenId = 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
            localStorage.setItem('sevens_device_cid', chosenId);
          }
          sessionStorage.setItem('sevens_tab_cid', chosenId);
        } catch (_) {
          chosenId = 'p_' + Math.random().toString(36).slice(2, 11);
        }
      }

      // Always attach BroadcastChannel listener (even after tab reload) so multi-tab on 1 PC stays collision-free
      try {
        if ('BroadcastChannel' in window) {
          this._tabNonce = Math.random().toString(36).slice(2, 9);
          const bc = new BroadcastChannel('royal_sevens_cid_guard');
          bc.onmessage = (ev) => {
            if (!ev.data) return;
            if (ev.data.type === 'WHO_HAS' && ev.data.cid === this.clientId && ev.data.sender !== this._tabNonce) {
              bc.postMessage({ type: 'I_HAVE', cid: this.clientId, sender: this._tabNonce });
            } else if (ev.data.type === 'I_HAVE' && ev.data.cid === this.clientId && ev.data.sender !== this._tabNonce && !this.active) {
              const altId = 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
              this.clientId = altId;
              try {
                sessionStorage.setItem('sevens_tab_cid', altId);
              } catch (_) {}
            }
          };
          if (!hadTabId) {
            bc.postMessage({ type: 'WHO_HAS', cid: chosenId, sender: this._tabNonce });
          }
          this._cidChannel = bc;
        }
      } catch (_) {}

      return chosenId;
    }

    _bindLifecycleEvents() {
      // iPhone wake from sleep / app switch -> cleanly reopen SSE stream and resync!
      document.addEventListener('visibilitychange', () => {
        if (!this.active) return;
        if (document.visibilityState === 'visible') {
          this._reconnectSSE(true);
        }
      });

      window.addEventListener('online', () => {
        if (!this.active) return;
        this._reconnectSSE(true);
      });

      window.addEventListener('pageshow', (e) => {
        if (this.active && e.persisted) {
          this._reconnectSSE(true);
        }
      });
      // Intentionally NO auto-LEAVE on pagehide/beforeunload so sleep/reload never kicks a player!
    }

    _emitConnStatus() {
      if (!this.onConnectionChange) return;
      const humanCount = this.fullState
        ? this.fullState.seats.filter((s) => !s.isCpu).length
        : 1;

      let connState = 'connected';
      if (this.discovering) {
        connState = 'connecting';
      } else if (!this.esConnected || !this.postHealthy) {
        connState = 'reconnecting';
      }

      this.onConnectionChange({
        state: connState,
        isHost: this.isHost,
        humanCount
      });
    }

    _toast(msg, kind = 'info') {
      if (this.onToast && msg) this.onToast(msg, kind);
    }

    /* ==================== ENTER / LEAVE TABLE ==================== */

    async enterTable(nickname) {
      this.leaveTable(false);
      this.nickname = (nickname || 'ゲスト').trim().slice(0, 10) || 'ゲスト';
      this.active = true;
      this.discovering = true;
      this.isHost = false;
      this.fullState = null;
      this.hostCreatedAt = 0;
      this.lastHostSeenAt = 0;
      this.lastHostSentAt = 0;
      this.esConnected = false;
      this.postHealthy = true;
      this.discoveryCandidates.clear();
      this.discoveryLeftIds.clear();

      this._emitConnStatus();
      this._openSSE();
      this._startHeartbeatWatcher();

      // Wait 2.5 seconds after SSE connection (or up to 4.2s max if network handshake is slow)
      // to collect `since=60s` cached messages and detect any active host within the last 60s.
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };

        // Once SSE opens, wait 2.5s to ensure all `since=60s` history + live pings arrive
        this._onFirstSseOpen = () => {
          if (this._discoveryTimer) clearTimeout(this._discoveryTimer);
          this._discoveryTimer = setTimeout(finish, DISCOVERY_WAIT_MS);
        };

        // Fallback cap in case SSE open takes >1.7s
        this._discoveryTimer = setTimeout(finish, DISCOVERY_WAIT_MS + 1700);
      });

      this._onFirstSseOpen = null;
      if (!this.active) return;

      this.discovering = false;
      const winningCandidate = this._pickBestDiscoveredHost();

      if (winningCandidate) {
        // Active host found -> Join as Guest!
        this.isHost = false;
        this.hostCreatedAt = winningCandidate.hc || 0;
        this.lastHostSeenAt = Date.now();

        if (winningCandidate.statePkt) {
          const st = window.SevensEngine.deserializeState(winningCandidate.statePkt);
          if (st) {
            this.fullState = st;
            this._emitSanitizedView();
          }
        }

        this._emitConnStatus();
        this._sendJoinWithRetry(winningCandidate.gameId || null);
        this._toast('テーブルへ合流しています...', 'info');
      } else {
        // No active host in last 60s -> Become Host!
        this.isHost = true;
        this.hostCreatedAt = Date.now();
        this.fullState = window.SevensEngine.createInitialTableState(
          this.clientId,
          this.nickname,
          this.hostCreatedAt
        );
        this.lastHostSeenAt = Date.now();
        this._emitSanitizedView();
        this._emitConnStatus();

        this._broadcastStateNow();
        // Also emit an early HOST_PING after 1.5s to guarantee instant detection if another phone entered simultaneously
        setTimeout(() => {
          if (this.active && this.isHost && this.fullState) {
            this._sendHostPing();
          }
        }, 1500);

        this._toast('テーブルを開設しました（ホスト）', 'info');
      }
    }

    leaveTable(sendExplicitLeave = true) {
      if (sendExplicitLeave && this.active) {
        const gid = this.fullState ? this.fullState.gameId : '';
        this._enqueuePost({
          v: 2,
          t: 'LEAVE',
          g: gid,
          c: this.clientId
        }, true);
      }

      this.active = false;
      this.discovering = false;
      this.isHost = false;
      this.fullState = null;
      this._onFirstSseOpen = null;
      this._closeSSE();
      this._clearAllTimers();
    }

    _clearAllTimers() {
      [
        '_discoveryTimer',
        '_esReconnectTimer',
        '_joinRetryTimer',
        '_cpuTimer',
        '_broadcastDebounceTimer'
      ].forEach((k) => {
        if (this[k]) {
          clearTimeout(this[k]);
          this[k] = null;
        }
      });
      if (this._hbTimer) {
        clearInterval(this._hbTimer);
        this._hbTimer = null;
      }
    }

    /* ==================== SSE (EventSource) STREAM ==================== */

    _openSSE() {
      this._closeSSE();
      if (!this.active) return;

      let es;
      try {
        es = new EventSource(NTFY_SSE_URL);
      } catch (_) {
        this._scheduleSSEReconnect();
        return;
      }
      this.es = es;

      const markOpen = () => {
        if (this.es !== es || !this.active) return;
        this.esConnected = true;
        this._esBackoffMs = 1500;
        this._emitConnStatus();
        if (this._onFirstSseOpen) {
          const cb = this._onFirstSseOpen;
          this._onFirstSseOpen = null;
          cb();
        }
      };

      es.onopen = markOpen;
      es.addEventListener('open', markOpen);
      es.addEventListener('keepalive', () => {
        if (this.es === es && this.active) {
          this.esConnected = true;
          this._emitConnStatus();
        }
      });

      es.onmessage = (event) => {
        if (this.es !== es || !this.active || !event || !event.data) return;
        this.esConnected = true;
        try {
          const env = JSON.parse(event.data);
          // Parse only event === "message" lines from ntfy SSE stream
          if (!env || env.event !== 'message' || typeof env.message !== 'string') return;
          const pkt = JSON.parse(env.message);
          if (!pkt || (pkt.v !== 2 && pkt.v !== 1)) return;
          const timeMs = env.time ? env.time * 1000 : Date.now();
          this._onSsePacket(pkt, env.id || '', timeMs);
        } catch (_) {}
      };

      es.onerror = () => {
        if (this.es !== es || !this.active) return;
        this.esConnected = false;
        this._emitConnStatus();
        // If browser closed the EventSource (e.g. HTTP error or iOS sleep), explicitly reopen with backoff
        if (es.readyState === EventSource.CLOSED) {
          this._scheduleSSEReconnect();
        }
      };
    }

    _closeSSE() {
      if (this._esReconnectTimer) {
        clearTimeout(this._esReconnectTimer);
        this._esReconnectTimer = null;
      }
      if (this.es) {
        try {
          this.es.onopen = null;
          this.es.onmessage = null;
          this.es.onerror = null;
          this.es.close();
        } catch (_) {}
        this.es = null;
      }
      this.esConnected = false;
    }

    _scheduleSSEReconnect() {
      if (!this.active || this._esReconnectTimer) return;
      const wait = this._esBackoffMs;
      this._esBackoffMs = Math.min(8000, Math.round(this._esBackoffMs * 1.7));
      this._esReconnectTimer = setTimeout(() => {
        this._esReconnectTimer = null;
        if (this.active) this._reconnectSSE(false);
      }, wait);
    }

    _reconnectSSE(fromWakeup) {
      if (!this.active) return;
      this.esConnected = false;
      this._emitConnStatus();
      this._openSSE();

      // After waking up, request or broadcast latest sync once SSE settles
      if (fromWakeup && !this.discovering) {
        setTimeout(() => {
          if (!this.active) return;
          if (this.isHost && this.fullState) {
            this._broadcastStateNow();
          } else {
            this._enqueuePost({
              v: 2,
              t: 'JOIN',
              g: this.fullState ? this.fullState.gameId : '',
              c: this.clientId,
              n: this.nickname
            });
          }
        }, 900);
      }
    }

    /* ==================== MINIMAL POST WITH 1s -> 2s -> 4s RETRY ==================== */

    _enqueuePost(pkt, useKeepAlive = false) {
      const singleLineJson = JSON.stringify(pkt);
      this._postChain = this._postChain
        .then(() => this._postWithRetry(singleLineJson, pkt.t, useKeepAlive))
        .catch(() => {});
      return this._postChain;
    }

    async _postWithRetry(bodyText, pktType, useKeepAlive) {
      const delays = [1000, 2000, 4000];
      for (let attempt = 0; attempt <= delays.length; attempt++) {
        if (!this.active && !useKeepAlive) return false;
        try {
          const res = await fetch(NTFY_POST_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'text/plain; charset=utf-8'
            },
            body: bodyText,
            keepalive: useKeepAlive
          });

          if (res.ok) {
            if (!this.postHealthy) {
              this.postHealthy = true;
              this._emitConnStatus();
            }
            if (this.isHost && (pktType === 'st' || pktType === 'HOST_PING')) {
              this.lastHostSentAt = Date.now();
            }
            return true;
          }

          // Retry on 429 rate limit or 5xx transient errors
          if (res.status !== 429 && res.status < 500) {
            return false;
          }
        } catch (_) {
          // Network error -> retry with exponential backoff
        }

        if (useKeepAlive || attempt === delays.length) break;
        this.postHealthy = false;
        this._emitConnStatus();
        await new Promise((r) => setTimeout(r, delays[attempt]));
      }
      return false;
    }

    /* ==================== DISCOVERY & PACKET ROUTING ==================== */

    _recordDiscoveryPacket(pkt, timeMs) {
      const ageMs = Math.max(0, Date.now() - (timeMs || Date.now()));
      if (ageMs > ACTIVE_HOST_WINDOW_MS) return;

      if (pkt.t === 'LEAVE' && pkt.c) {
        this.discoveryLeftIds.add(pkt.c);
        this.discoveryCandidates.delete(pkt.c);
        return;
      }

      if (pkt.t === 'JOIN' && pkt.c) {
        this.discoveryLeftIds.delete(pkt.c);
        return;
      }

      if ((pkt.t === 'st' || pkt.t === 'HOST_PING') && pkt.h) {
        // Ignore stale echo of our own previous room if we just tapped Enter Table fresh
        if (pkt.h === this.clientId) return;
        this.discoveryLeftIds.delete(pkt.h);

        const prev = this.discoveryCandidates.get(pkt.h) || {
          hostId: pkt.h,
          hc: pkt.hc || timeMs,
          gameId: pkt.g || '',
          lastTimeMs: 0,
          statePkt: null
        };

        prev.lastTimeMs = Math.max(prev.lastTimeMs, timeMs);
        if (pkt.hc && (!prev.hc || pkt.hc < prev.hc)) prev.hc = pkt.hc;
        if (pkt.g) prev.gameId = pkt.g;
        if (pkt.t === 'st') {
          if (!prev.statePkt || pkt.g !== prev.statePkt.g || (pkt.q || 0) >= (prev.statePkt.q || 0)) {
            prev.statePkt = pkt;
          }
        }
        this.discoveryCandidates.set(pkt.h, prev);
      }
    }

    _pickBestDiscoveredHost() {
      const now = Date.now();
      let best = null;
      for (const cand of this.discoveryCandidates.values()) {
        if (this.discoveryLeftIds.has(cand.hostId)) continue;
        if (now - cand.lastTimeMs > ACTIVE_HOST_WINDOW_MS) continue;
        if (!best || isPriorityHost(cand.hc, cand.hostId, best.hc, best.hostId)) {
          best = cand;
        }
      }
      return best;
    }

    _onSsePacket(pkt, envId, timeMs) {
      if (!this.active) return;

      // Always keep discovery cache warm during initial 2.5s search
      if (this.discovering) {
        this._recordDiscoveryPacket(pkt, timeMs);
        return;
      }

      // Deduplicate replayed ntfy envelope IDs for action commands (JOIN, LEAVE, mv, oc, P)
      const isActionCmd =
        pkt.t === 'JOIN' || pkt.t === 'LEAVE' || pkt.t === 'mv' || pkt.t === 'oc' || pkt.t === 'P';
      if (isActionCmd && envId) {
        if (this.processedActionIds.has(envId)) return;
        // Ignore stale replayed action commands older than 25s
        if (Date.now() - timeMs > 25000) {
          this.processedActionIds.add(envId);
          return;
        }
        this.processedActionIds.add(envId);
        if (this.processedActionIds.size > 400) {
          const first = this.processedActionIds.values().next().value;
          this.processedActionIds.delete(first);
        }
      }

      // ==================== MULTI-HOST AUTO MERGE ====================
      if ((pkt.t === 'st' || pkt.t === 'HOST_PING') && pkt.h && pkt.h !== this.clientId) {
        const pktAge = Math.max(0, Date.now() - timeMs);
        if (pktAge <= ACTIVE_HOST_WINDOW_MS) {
          if (this.isHost) {
            const rivalWins = isPriorityHost(
              pkt.hc,
              pkt.h,
              this.hostCreatedAt,
              this.clientId
            );
            if (rivalWins) {
              // Another host was created earlier (or same ms with smaller clientId) -> Auto-merge as Guest!
              this._demoteAndMergeIntoHost(pkt);
              return;
            } else {
              // We are the canonical earlier host! Emit a prompt HOST_PING + state (throttled)
              // so the newer host immediately detects us and merges into our room!
              const now = Date.now();
              if (now - this.lastRivalPingAt > 3000) {
                this.lastRivalPingAt = now;
                this._broadcastStateNow();
              }
              return;
            }
          }
        }
      }

      if (this.isHost) {
        this._handleAsHost(pkt);
      } else {
        this._handleAsGuest(pkt, timeMs);
      }
    }

    _demoteAndMergeIntoHost(winningPkt) {
      this._stopCpuTimer();
      if (this._broadcastDebounceTimer) {
        clearTimeout(this._broadcastDebounceTimer);
        this._broadcastDebounceTimer = null;
      }

      this.isHost = false;
      this.hostCreatedAt = winningPkt.hc || 0;
      this.lastHostSeenAt = Date.now();

      if (winningPkt.t === 'st') {
        const st = window.SevensEngine.deserializeState(winningPkt);
        if (st) {
          this.fullState = st;
          this._emitSanitizedView();
        }
      } else if (this.fullState) {
        this.fullState.hostId = winningPkt.h;
        this.fullState.gameId = winningPkt.g || this.fullState.gameId;
      }

      this._emitConnStatus();
      this._toast('既存のホストを検知したため自動で部屋へ合流しました', 'info');
      this._sendJoinWithRetry(winningPkt.g || '');
    }

    _sendJoinWithRetry(targetGameId) {
      if (this._joinRetryTimer) {
        clearTimeout(this._joinRetryTimer);
        this._joinRetryTimer = null;
      }

      let tries = 0;
      const attemptJoin = () => {
        if (!this.active || this.isHost) return;
        const alreadySeated =
          this.fullState &&
          this.fullState.seats.some((s) => !s.isCpu && s.clientId === this.clientId);
        if (alreadySeated && tries > 0) return;

        tries++;
        this._enqueuePost({
          v: 2,
          t: 'JOIN',
          g: (this.fullState && this.fullState.gameId) || targetGameId || '',
          c: this.clientId,
          n: this.nickname
        });

        if (tries < 4) {
          this._joinRetryTimer = setTimeout(attemptJoin, 3800);
        }
      };

      attemptJoin();
    }

    /* ==================== HOST PACKET HANDLING ==================== */

    _handleAsHost(pkt) {
      if (!this.fullState) return;
      if (pkt.h === this.clientId && (pkt.t === 'st' || pkt.t === 'HOST_PING')) return;

      if (pkt.t === 'JOIN' && pkt.c && pkt.c !== this.clientId) {
        const cleanName = (pkt.n || 'ゲスト').trim().slice(0, 10) || 'ゲスト';
        const existingIdx = this.fullState.seats.findIndex((s) => s.clientId === pkt.c);

        if (existingIdx !== -1) {
          // Player already seated (or reconnecting after sleep) -> immediately return latest room state!
          this.fullState.seats[existingIdx].isCpu = false;
          this.fullState.seats[existingIdx].name = cleanName;
          this.fullState.seq++;
          this._emitSanitizedView();
          this._emitConnStatus();
          this._broadcastStateNow();
          return;
        }

        const freeCpuIdx = this.fullState.seats.findIndex((s) => s.isCpu);
        if (freeCpuIdx !== -1) {
          const seat = this.fullState.seats[freeCpuIdx];
          seat.clientId = pkt.c;
          seat.name = cleanName;
          seat.isCpu = false;
          this.fullState.eventToast = `${cleanName}さんが参加しました`;
          this.fullState.seq++;
          this._emitSanitizedView();
          this._emitConnStatus();
          this._broadcastStateNow();
        } else {
          // 4 humans already seated -> still immediately return current room state
          this._broadcastStateNow();
        }
        return;
      }

      // Only convert to CPU when player EXPLICITLY pressed the Exit button!
      if (pkt.t === 'LEAVE' && pkt.c && pkt.c !== this.clientId) {
        if (pkt.g && pkt.g !== this.fullState.gameId) return;
        this._replaceExplicitLeaverWithCpu(pkt.c);
        return;
      }

      if (pkt.g && pkt.g !== this.fullState.gameId) return;

      if (pkt.t === 'mv' && pkt.c && pkt.m) {
        const seatIdx = this.fullState.seats.findIndex((s) => !s.isCpu && s.clientId === pkt.c);
        if (seatIdx !== -1 && this.fullState.currentSeat === seatIdx) {
          const ok = window.SevensEngine.applyMove(this.fullState, seatIdx, pkt.m);
          if (ok) {
            this._emitSanitizedView();
            // Lightweight delta broadcast instead of full state!
            this._broadcastDeltaNow(seatIdx, pkt.m);
            this._scheduleCpuIfNeeded();
          } else {
            // Client was out of sync -> push authoritative full state back
            this._broadcastStateNow();
          }
        }
        return;
      }

      if (pkt.t === 'oc' && pkt.c && pkt.rk) {
        const loserIdx = this.fullState.loserSeat;
        if (
          this.fullState.phase === 'res' &&
          loserIdx >= 0 &&
          this.fullState.seats[loserIdx] &&
          this.fullState.seats[loserIdx].clientId === pkt.c
        ) {
          const rk = Math.max(1, Math.min(13, parseInt(pkt.rk, 10) || 7));
          this.fullState.nextCenterChoice = rk;
          this.fullState.eventToast = `次戦の起点が「${window.SevensEngine.RANK_LABELS[rk]}」に選ばれました`;
          this.fullState.seq++;
          this._emitSanitizedView();
          this._broadcastStateNow();
        }
      }
    }

    _replaceExplicitLeaverWithCpu(targetClientId) {
      if (!this.fullState) return;
      const idx = this.fullState.seats.findIndex((s) => !s.isCpu && s.clientId === targetClientId);
      if (idx === -1) return;
      const prevName = this.fullState.seats[idx].name;
      const cpuT = window.SevensEngine.createCpuSeat(idx, this.fullState.rules.bulkCpuLv);
      this.fullState.seats[idx].isCpu = true;
      this.fullState.seats[idx].clientId = cpuT.clientId;
      this.fullState.seats[idx].name = cpuT.name;
      this.fullState.seats[idx].cpuLv = this.fullState.rules.bulkCpuLv;
      this.fullState.eventToast = `${prevName}さんが退出しました（CPU補完）`;
      this.fullState.seq++;
      this._emitSanitizedView();
      this._emitConnStatus();
      this._broadcastStateNow();
      this._scheduleCpuIfNeeded();
    }

    /* ==================== GUEST PACKET HANDLING & FAILOVER ==================== */

    _handleAsGuest(pkt, timeMs) {
      const pktAge = Math.max(0, Date.now() - timeMs);

      // Ultra-lightweight delta move event from Host (`{v:2, t:'P', g, q, s, c|p|j}`)
      if (pkt.t === 'P') {
        if (!this.fullState || pkt.g !== this.fullState.gameId) return;
        this.lastHostSeenAt = Date.now();
        const targetSeq = pkt.q || 0;
        if (targetSeq <= this.fullState.seq) {
          // Already applied optimistically or duplicate packet
          return;
        }
        if (targetSeq === this.fullState.seq + 1 && this.fullState.currentSeat === pkt.s) {
          const moveObj = decodeDeltaMove(pkt);
          if (moveObj && window.SevensEngine.applyMove(this.fullState, pkt.s, moveObj)) {
            this._emitSanitizedView();
            return;
          }
        }
        // Out of sequence (missed a packet) -> request full sync via JOIN
        this._enqueuePost({
          v: 2,
          t: 'JOIN',
          g: this.fullState.gameId,
          c: this.clientId,
          n: this.nickname
        });
        return;
      }

      if (pkt.t === 'st') {
        // Accept state if from our current game, or from a canonical earlier host, or if we don't have fullState yet
        const isOurGame = this.fullState && pkt.g === this.fullState.gameId;
        const isCanonicalBetterHost =
          this.fullState &&
          pkt.g !== this.fullState.gameId &&
          pktAge <= ACTIVE_HOST_WINDOW_MS &&
          isPriorityHost(pkt.hc, pkt.h, this.hostCreatedAt, this.fullState.hostId);

        if (!this.fullState || isCanonicalBetterHost || (isOurGame && ((pkt.q || 0) >= this.fullState.seq || pkt.h !== this.fullState.hostId))) {
          const st = window.SevensEngine.deserializeState(pkt);
          if (st) {
            const gameSwitched = this.fullState && st.gameId !== this.fullState.gameId;
            this.fullState = st;
            this.hostCreatedAt = st.hostCreatedAt || this.hostCreatedAt;
            this.lastHostSeenAt = Date.now();
            this._emitSanitizedView();
            this._emitConnStatus();

            const amISeated = st.seats.some((s) => !s.isCpu && s.clientId === this.clientId);
            if (gameSwitched && !amISeated) {
              this._sendJoinWithRetry(st.gameId);
            }
          }
        }
        return;
      }

      if (pkt.t === 'HOST_PING') {
        if (this.fullState && pkt.g === this.fullState.gameId && pkt.h === this.fullState.hostId) {
          this.lastHostSeenAt = Date.now();
          if (pkt.hc) this.hostCreatedAt = pkt.hc;
          // If Host's seq is ahead of ours (we missed a state packet during a blip), request sync via JOIN!
          if ((pkt.q || 0) > this.fullState.seq) {
            this._enqueuePost({
              v: 2,
              t: 'JOIN',
              g: this.fullState.gameId,
              c: this.clientId,
              n: this.nickname
            });
          }
        } else if (
          this.fullState &&
          pkt.g !== this.fullState.gameId &&
          pktAge <= ACTIVE_HOST_WINDOW_MS &&
          isPriorityHost(pkt.hc, pkt.h, this.hostCreatedAt, this.fullState.hostId)
        ) {
          // Canonical older host exists -> follow it!
          this.hostCreatedAt = pkt.hc || 0;
          this.fullState.hostId = pkt.h;
          this.fullState.gameId = pkt.g;
          this._sendJoinWithRetry(pkt.g);
        }
        return;
      }

      // Explicit host exit via Exit button -> immediate clean handover
      if (pkt.t === 'LEAVE' && this.fullState && pkt.c === this.fullState.hostId) {
        this._attemptHostFailover('ホスト退出のため新しいホストへ引き継ぎました');
      }
    }

    _startHeartbeatWatcher() {
      if (this._hbTimer) clearInterval(this._hbTimer);
      this._hbTimer = setInterval(() => {
        if (!this.active || this.discovering || !this.fullState) return;
        const now = Date.now();

        if (this.isHost) {
          // Send HOST_PING every 20 seconds
          if (now - this.lastHostSentAt >= HOST_PING_INTERVAL_MS - 400) {
            this._sendHostPing();
          }
        } else {
          // Only trigger host timeout (>= 80s) if OUR OWN SSE stream is connected!
          // (Never falsely fail over just because our own phone went offline.)
          if (
            this.esConnected &&
            navigator.onLine !== false &&
            this.lastHostSeenAt > 0 &&
            now - this.lastHostSeenAt > HOST_TIMEOUT_MS
          ) {
            this._attemptHostFailover('ホストの応答が途絶えたため引き継ぎます');
          }
        }
      }, 4000);
    }

    _sendHostPing() {
      if (!this.active || !this.isHost || !this.fullState) return;
      this.lastHostSentAt = Date.now();
      this._enqueuePost({
        v: 2,
        t: 'HOST_PING',
        g: this.fullState.gameId,
        h: this.clientId,
        hc: this.hostCreatedAt,
        q: this.fullState.seq
      });
    }

    _attemptHostFailover(reasonToast) {
      if (!this.active || !this.fullState || this.isHost) return;
      const oldHostId = this.fullState.hostId;

      const remainingHumans = this.fullState.seats
        .map((s, idx) => ({ s, idx }))
        .filter(({ s }) => !s.isCpu && s.clientId !== oldHostId);

      if (remainingHumans.length === 0) return;

      const elected = remainingHumans[0];
      if (elected.s.clientId !== this.clientId) {
        // Another guest has an earlier seat; give them 12s to announce takeover
        this.lastHostSeenAt = Date.now() - (HOST_TIMEOUT_MS - 12000);
        return;
      }

      // Promote this client to Host while preserving the original room's hostCreatedAt!
      this.isHost = true;
      const oldIdx = this.fullState.seats.findIndex((s) => s.clientId === oldHostId);
      if (oldIdx !== -1) {
        const cpuT = window.SevensEngine.createCpuSeat(oldIdx, this.fullState.rules.bulkCpuLv);
        this.fullState.seats[oldIdx].isCpu = true;
        this.fullState.seats[oldIdx].clientId = cpuT.clientId;
        this.fullState.seats[oldIdx].name = cpuT.name;
        this.fullState.seats[oldIdx].cpuLv = this.fullState.rules.bulkCpuLv;
      }

      if (
        this.fullState.phase === 'res' &&
        this.fullState.loserSeat === oldIdx &&
        this.fullState.rules.centerMode === 2 &&
        this.fullState.rules.centerSub === 1
      ) {
        this.fullState.nextCenterChoice = 7;
      }

      this.fullState.hostId = this.clientId;
      this.fullState.hostCreatedAt = this.hostCreatedAt || Date.now();
      this.fullState.seq += 10;
      this.fullState.eventToast = reasonToast;

      this._toast('あなたが新しいホストを引き継ぎました', 'info');
      this._emitSanitizedView();
      this._emitConnStatus();
      this._broadcastStateNow();
      this._scheduleCpuIfNeeded();
    }

    /* ==================== GAME COMMANDS & BROADCAST ==================== */

    updateRulesAsHost(mutatorFn) {
      if (!this.isHost || !this.fullState || this.fullState.phase !== 'lobby') return;
      mutatorFn(this.fullState.rules, this.fullState.seats);
      this.fullState.eventToast = '';
      this.fullState.seq++;
      this._emitSanitizedView();
      // Debounce rapid rule clicks (220ms) so multiple taps send only 1 POST!
      this._scheduleDebouncedStateBroadcast();
    }

    startMatchAsHost() {
      if (!this.isHost || !this.fullState) return;
      window.SevensEngine.startNewRound(this.fullState);
      this._emitSanitizedView();
      this._broadcastStateNow();
      this._scheduleCpuIfNeeded();
    }

    returnToLobbyAsHost() {
      if (!this.isHost || !this.fullState) return;
      this.fullState.phase = 'lobby';
      this.fullState.playedJokerInTurn = false;
      this.fullState.eventToast = 'ルール設定画面に戻りました';
      this.fullState.seq++;
      this._stopCpuTimer();
      this._emitSanitizedView();
      this._broadcastStateNow();
    }

    submitMove(moveObj) {
      if (!this.active || !this.fullState) return;
      if (this.isHost) {
        const myIdx = this.fullState.seats.findIndex((s) => !s.isCpu && s.clientId === this.clientId);
        if (myIdx === -1) return;
        const ok = window.SevensEngine.applyMove(this.fullState, myIdx, moveObj);
        if (ok) {
          // 0ms immediate local render + fire-and-forget delta POST
          this._emitSanitizedView();
          this._broadcastDeltaNow(myIdx, moveObj);
          this._scheduleCpuIfNeeded();
        }
      } else {
        const myIdx = this.fullState.seats.findIndex((s) => !s.isCpu && s.clientId === this.clientId);
        // Optimistic 0ms UI update on guest device before network round-trip
        if (myIdx !== -1 && this.fullState.currentSeat === myIdx) {
          const ok = window.SevensEngine.applyMove(this.fullState, myIdx, moveObj);
          if (ok) {
            this._emitSanitizedView();
          }
        }
        this._enqueuePost({
          v: 2,
          t: 'mv',
          g: this.fullState.gameId,
          c: this.clientId,
          q: this.fullState.seq,
          m: moveObj
        });
      }
    }

    submitLoserOriginChoice(rank) {
      if (!this.active || !this.fullState) return;
      const rk = Math.max(1, Math.min(13, parseInt(rank, 10) || 7));
      if (this.isHost) {
        this.fullState.nextCenterChoice = rk;
        this.fullState.eventToast = `次戦の起点が「${window.SevensEngine.RANK_LABELS[rk]}」に設定されました`;
        this.fullState.seq++;
        this._emitSanitizedView();
        this._broadcastStateNow();
      } else {
        this._enqueuePost({
          v: 2,
          t: 'oc',
          g: this.fullState.gameId,
          c: this.clientId,
          rk
        });
      }
    }

    _scheduleCpuIfNeeded() {
      this._stopCpuTimer();
      if (!this.isHost || !this.fullState || this.fullState.phase !== 'play') return;
      const curIdx = this.fullState.currentSeat;
      const curSeat = this.fullState.seats[curIdx];
      if (!curSeat || !curSeat.isCpu || curSeat.status !== 0) return;

      // Fast non-blocking CPU turn (280ms normal / 100ms fast) — never waits for POST completion!
      const delay = this.getCpuDelayMs();
      this._cpuTimer = setTimeout(() => {
        if (!this.active || !this.isHost || !this.fullState || this.fullState.phase !== 'play') return;
        const idx = this.fullState.currentSeat;
        const seat = this.fullState.seats[idx];
        if (!seat || !seat.isCpu || seat.status !== 0) return;

        const move = window.SevensEngine.chooseCpuMove(this.fullState, idx);
        if (move) {
          window.SevensEngine.applyMove(this.fullState, idx, move);
          this._emitSanitizedView();
          // Non-blocking delta broadcast: immediately schedule next CPU turn without awaiting fetch!
          this._broadcastDeltaNow(idx, move);
          this._scheduleCpuIfNeeded();
        }
      }, delay);
    }

    _broadcastDeltaNow(seatIdx, moveObj) {
      if (!this.fullState) return;
      const encoded = encodeDeltaMove(moveObj);
      if (!encoded) {
        this._broadcastStateNow();
        return;
      }
      const pkt = {
        v: 2,
        t: 'P',
        g: this.fullState.gameId,
        q: this.fullState.seq,
        s: seatIdx,
        ...encoded
      };
      this.lastHostSentAt = Date.now();
      this._enqueuePost(pkt);
    }

    _stopCpuTimer() {
      if (this._cpuTimer) {
        clearTimeout(this._cpuTimer);
        this._cpuTimer = null;
      }
    }

    _scheduleDebouncedStateBroadcast() {
      if (this._broadcastDebounceTimer) clearTimeout(this._broadcastDebounceTimer);
      this._broadcastDebounceTimer = setTimeout(() => {
        this._broadcastDebounceTimer = null;
        this._broadcastStateNow();
      }, 220);
    }

    _broadcastStateNow() {
      if (!this.fullState) return Promise.resolve(false);
      if (this._broadcastDebounceTimer) {
        clearTimeout(this._broadcastDebounceTimer);
        this._broadcastDebounceTimer = null;
      }
      this.fullState.hostCreatedAt = this.hostCreatedAt || this.fullState.hostCreatedAt || Date.now();
      let pkt = window.SevensEngine.serializeState(this.fullState);
      if (new TextEncoder().encode(JSON.stringify(pkt)).length > 3900) {
        pkt = { ...pkt, et: '' };
      }
      this.lastHostSentAt = Date.now();
      return this._enqueuePost(pkt);
    }

    _emitSanitizedView() {
      if (!this.fullState || !this.onViewUpdate) return;
      const view = window.SevensEngine.createSanitizedView(this.fullState, this.clientId);
      this.onViewUpdate(view);
    }
  }

  window.SevensNet = new SevensNetwork();
})();
