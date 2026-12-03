/**
 * ROYAL SEVENS — Pure HTTPS fetch Polling Multiplayer Transport (ntfy.sh)
 * - No WebSockets (100% iPhone Safari & PWA Home Screen stable)
 * - No room codes needed: fixed private random topic
 * - Auto host election, auto join, 15s host heartbeat, host failover, sleep recovery, leave -> CPU takeover
 */
(function () {
  // Fixed hard-to-guess random alphanumeric topic for private URL-shared play
  const NTFY_TOPIC = 'rsv7_lounge_8x4m9q2k7w5p3n6j2v9b';
  const NTFY_BASE_URL = `https://ntfy.sh/${NTFY_TOPIC}`;

  const POLL_INTERVAL_MS = 1400;
  const HOST_HEARTBEAT_MS = 15000;
  const HOST_TIMEOUT_MS = 32000;
  const CLIENT_HEARTBEAT_MS = 20000;
  const CLIENT_TIMEOUT_MS = 52000;

  class SevensNetwork {
    constructor() {
      this.clientId = this._initClientId();
      this.nickname = '';
      this.active = false;
      this.isHost = false;

      this.fullState = null;       // Kept in sync for authoritative host & instant failover
      this.lastNtfyId = null;
      this.lastHostSeenAt = 0;
      this.lastHostSentAt = 0;
      this.hostClaimTs = 0;
      this.clientSeenMap = new Map(); // clientId -> timestamp

      this._pollTimer = null;
      this._hbTimer = null;
      this._clientHbTimer = null;
      this._cpuTimer = null;
      this._pollingInFlight = false;
      this._backoffMs = 0;

      this.onViewUpdate = null;    // (sanitizedView, meta) => void
      this.onToast = null;         // (msg, type) => void
      this.onConnectionChange = null; // (statusStr) => void
      this.getCpuDelayMs = () => 700;

      this._bindLifecycleEvents();
    }

    _initClientId() {
      // Tab-unique session ID so multiple tabs on one device behave as separate players,
      // while persisting across reloads in the same Safari tab / Home Screen app.
      let cid = null;
      try {
        cid = sessionStorage.getItem('sevens_client_id');
        if (!cid) {
          cid = 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
          sessionStorage.setItem('sevens_client_id', cid);
        }
      } catch (_) {
        cid = 'p_' + Math.random().toString(36).slice(2, 11);
      }
      return cid;
    }

    _bindLifecycleEvents() {
      // iPhone Safari sleep / app switch wakeup instant resync
      document.addEventListener('visibilitychange', () => {
        if (!this.active) return;
        if (document.visibilityState === 'visible') {
          this._notifyConn('syncing');
          this.pollNow(true);
          if (this.isHost && this.fullState) {
            this._broadcastState();
          } else if (this.fullState) {
            this._postPacket({ v: 1, t: 'chb', g: this.fullState.gameId, c: this.clientId });
          }
        }
      });

      window.addEventListener('pageshow', (e) => {
        if (this.active && e.persisted) {
          this.pollNow(true);
        }
      });

      // Disconnect notice on page leave / tab close
      const sendLeaveBeacon = () => {
        if (!this.active || !this.fullState) return;
        const payload = JSON.stringify({
          v: 1,
          t: 'lv',
          g: this.fullState.gameId,
          c: this.clientId
        });
        try {
          if (navigator.sendBeacon) {
            navigator.sendBeacon(NTFY_BASE_URL, payload);
            return;
          }
        } catch (_) {}
        try {
          fetch(NTFY_BASE_URL, {
            method: 'POST',
            body: payload,
            keepalive: true
          }).catch(() => {});
        } catch (_) {}
      };

      window.addEventListener('pagehide', sendLeaveBeacon);
      window.addEventListener('beforeunload', sendLeaveBeacon);
    }

    _notifyConn(state) {
      if (this.onConnectionChange) this.onConnectionChange(state);
    }

    _toast(msg, kind = 'info') {
      if (this.onToast && msg) this.onToast(msg, kind);
    }

    async enterTable(nickname) {
      this.leaveTable(false);
      this.nickname = (nickname || 'ゲスト').trim().slice(0, 10) || 'ゲスト';
      this.active = true;
      this.isHost = false;
      this.fullState = null;
      this.lastNtfyId = null;
      this._backoffMs = 0;
      this.clientSeenMap.clear();
      this._notifyConn('syncing');

      // 1. Inspect recent 40s history on ntfy.sh to check if an active host exists
      const recentMessages = await this._fetchPoll('40s');
      if (!this.active) return;

      const discovered = this._analyzeRecentHistory(recentMessages);

      if (discovered && discovered.activeState) {
        // Join existing host's table!
        this.isHost = false;
        this.fullState = discovered.activeState;
        this.lastHostSeenAt = Date.now();
        this._emitSanitizedView();

        await this._postPacket({
          v: 1,
          t: 'jn',
          g: this.fullState.gameId,
          c: this.clientId,
          n: this.nickname
        });
        this._toast('既存のテーブルへ合流しました', 'info');
      } else {
        // Become the 1st player & Host automatically!
        this.isHost = true;
        this.hostClaimTs = Date.now();
        this.fullState = window.SevensEngine.createInitialTableState(this.clientId, this.nickname);
        this.clientSeenMap.set(this.clientId, Date.now());
        this.lastHostSeenAt = Date.now();
        this._emitSanitizedView();

        await this._broadcastState(this.hostClaimTs);
        this._toast('新しいテーブルを開設しました（親・ホスト）', 'info');
      }

      this._notifyConn('online');
      this._startLoops();
    }

    leaveTable(sendNotice = true) {
      if (sendNotice && this.active && this.fullState) {
        this._postPacket({
          v: 1,
          t: 'lv',
          g: this.fullState.gameId,
          c: this.clientId
        }, true);
      }
      this.active = false;
      this.isHost = false;
      this.fullState = null;
      this.lastNtfyId = null;
      this._stopLoops();
    }

    _startLoops() {
      this._stopLoops();

      const scheduleNextPoll = () => {
        if (!this.active) return;
        const delay = POLL_INTERVAL_MS + this._backoffMs;
        this._pollTimer = setTimeout(async () => {
          await this.pollNow(false);
          scheduleNextPoll();
        }, delay);
      };
      scheduleNextPoll();

      // 15-second Host Heartbeat & Timeout Watcher
      this._hbTimer = setInterval(() => {
        if (!this.active || !this.fullState) return;
        const now = Date.now();

        if (this.isHost) {
          // Send host heartbeat every 15s if no state packet was sent recently
          if (now - this.lastHostSentAt >= HOST_HEARTBEAT_MS - 500) {
            this._postPacket({
              v: 1,
              t: 'hb',
              g: this.fullState.gameId,
              h: this.clientId,
              q: this.fullState.seq
            });
            this.lastHostSentAt = now;
          }
          // Prune silent non-host humans who disconnected without beacon
          this._checkSilentClients(now);
        } else {
          // Check if Host stopped responding (> 32s)
          if (this.lastHostSeenAt > 0 && now - this.lastHostSeenAt > HOST_TIMEOUT_MS) {
            this._attemptHostFailover('ホストの応答が途絶えたため引き継ぎます');
          }
        }
      }, 3000);

      // Client presence heartbeat (every 20s for non-host players)
      this._clientHbTimer = setInterval(() => {
        if (!this.active || !this.fullState || this.isHost) return;
        this._postPacket({
          v: 1,
          t: 'chb',
          g: this.fullState.gameId,
          c: this.clientId
        });
      }, CLIENT_HEARTBEAT_MS);
    }

    _stopLoops() {
      if (this._pollTimer) clearTimeout(this._pollTimer);
      if (this._hbTimer) clearInterval(this._hbTimer);
      if (this._clientHbTimer) clearInterval(this._clientHbTimer);
      if (this._cpuTimer) clearTimeout(this._cpuTimer);
      this._pollTimer = null;
      this._hbTimer = null;
      this._clientHbTimer = null;
      this._cpuTimer = null;
    }

    async pollNow(forceSinceFallback = false) {
      if (!this.active || this._pollingInFlight) return;
      this._pollingInFlight = true;
      try {
        const sinceArg = this.lastNtfyId || (forceSinceFallback ? '40s' : '15s');
        const msgs = await this._fetchPoll(sinceArg);
        if (!this.active) return;
        for (const item of msgs) {
          this._handleIncomingPacket(item.pkt, item.timeMs);
        }
        this._notifyConn('online');
      } finally {
        this._pollingInFlight = false;
      }
    }

    async _fetchPoll(sinceParam) {
      const url = `${NTFY_BASE_URL}/json?poll=1&since=${encodeURIComponent(sinceParam)}`;
      try {
        const res = await fetch(url, {
          method: 'GET',
          cache: 'no-store'
        });
        if (res.status === 429) {
          this._backoffMs = Math.min(4000, (this._backoffMs || 1000) * 1.6);
          return [];
        }
        if (!res.ok) return [];
        this._backoffMs = 0;

        const text = await res.text();
        if (!text) return [];
        const lines = text.split('\n');
        const parsed = [];
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const env = JSON.parse(trimmed);
            if (env.id) this.lastNtfyId = env.id;
            if (env.event !== 'message' || !env.message) continue;
            const pkt = JSON.parse(env.message);
            if (pkt && pkt.v === 1) {
              parsed.push({
                id: env.id,
                timeMs: (env.time || 0) * 1000,
                pkt
              });
            }
          } catch (_) {}
        }
        return parsed;
      } catch (_) {
        this._backoffMs = Math.min(3500, (this._backoffMs || 800) + 700);
        this._notifyConn('syncing');
        return [];
      }
    }

    async _postPacket(pkt, useKeepAlive = false) {
      const json = JSON.stringify(pkt);
      // Enforce <= 4KB compact payload budget
      if (new TextEncoder().encode(json).length > 4000) {
        pkt = { ...pkt, et: '' };
      }
      const body = JSON.stringify(pkt);
      try {
        await fetch(NTFY_BASE_URL, {
          method: 'POST',
          body,
          keepalive: useKeepAlive
        });
        if (this.isHost && (pkt.t === 'st' || pkt.t === 'hb')) {
          this.lastHostSentAt = Date.now();
        }
      } catch (_) {
        this._notifyConn('syncing');
      }
    }

    _analyzeRecentHistory(items) {
      const nowSec = Math.floor(Date.now() / 1000);
      const leftClients = new Set();
      let latestStatePkt = null;
      let latestHostActTime = 0;

      // Scan chronologically
      for (const { pkt, timeMs } of items) {
        const ageMs = Date.now() - (timeMs || nowSec * 1000);
        if (ageMs > 36000) continue;

        if (pkt.t === 'lv' && pkt.c) {
          leftClients.add(pkt.c);
        } else if (pkt.t === 'jn' && pkt.c) {
          leftClients.delete(pkt.c);
        } else if (pkt.t === 'st' && pkt.h) {
          leftClients.delete(pkt.h);
          if (!latestStatePkt || pkt.g !== latestStatePkt.g || (pkt.q || 0) >= (latestStatePkt.q || 0)) {
            latestStatePkt = pkt;
            latestHostActTime = timeMs || Date.now();
          }
        } else if (pkt.t === 'hb' && latestStatePkt && pkt.g === latestStatePkt.g && pkt.h === latestStatePkt.h) {
          if (!leftClients.has(pkt.h)) {
            latestHostActTime = Math.max(latestHostActTime, timeMs || Date.now());
          }
        }
      }

      if (!latestStatePkt) return null;
      if (leftClients.has(latestStatePkt.h)) {
        // Host left! Check if any other human is still in that state to fail over or start fresh
        const st = window.SevensEngine.deserializeState(latestStatePkt);
        if (!st) return null;
        const otherHumans = st.seats.filter((s) => !s.isCpu && !leftClients.has(s.clientId));
        if (otherHumans.length === 0) return null;
      }
      if (Date.now() - latestHostActTime > HOST_TIMEOUT_MS) return null;

      const activeState = window.SevensEngine.deserializeState(latestStatePkt);
      return activeState ? { activeState } : null;
    }

    _handleIncomingPacket(pkt, timeMs) {
      if (!this.active || !pkt) return;

      // Tie-break simultaneous initial Host creation (two 1st-players tapping Join at exact same second)
      if (
        this.isHost &&
        this.fullState &&
        pkt.t === 'st' &&
        pkt.h !== this.clientId &&
        this.fullState.seq <= 2 &&
        this.fullState.phase === 'lobby' &&
        (pkt.q || 1) >= 1
      ) {
        const myWin =
          pkt.ct && this.hostClaimTs
            ? this.hostClaimTs < pkt.ct || (this.hostClaimTs === pkt.ct && this.clientId < pkt.h)
            : this.clientId < pkt.h;
        if (!myWin) {
          // Yield host role cleanly and join the winning host!
          const st = window.SevensEngine.deserializeState(pkt);
          if (st) {
            this.isHost = false;
            this.fullState = st;
            this.lastHostSeenAt = Date.now();
            this._emitSanitizedView();
            this._postPacket({
              v: 1,
              t: 'jn',
              g: st.gameId,
              c: this.clientId,
              n: this.nickname
            });
            return;
          }
        }
      }

      if (this.isHost) {
        this._handlePacketAsHost(pkt);
      } else {
        this._handlePacketAsGuest(pkt);
      }
    }

    /* ==================== HOST LOGIC ==================== */

    _handlePacketAsHost(pkt) {
      if (!this.fullState) return;
      // Ignore echoes of our own packets
      if (pkt.h === this.clientId && (pkt.t === 'st' || pkt.t === 'hb')) return;

      // If another player legitimately took over with a much higher seq while we were asleep on iOS:
      if (pkt.t === 'st' && pkt.g === this.fullState.gameId && pkt.h !== this.clientId && pkt.q > this.fullState.seq + 4) {
        const st = window.SevensEngine.deserializeState(pkt);
        if (st) {
          this.isHost = false;
          this.fullState = st;
          this.lastHostSeenAt = Date.now();
          this._stopCpuTimer();
          this._emitSanitizedView();
          // Re-announce join in case our seat was converted to CPU while asleep
          this._postPacket({ v: 1, t: 'jn', g: st.gameId, c: this.clientId, n: this.nickname });
          return;
        }
      }

      if (pkt.g && pkt.g !== this.fullState.gameId && pkt.t !== 'jn') return;

      if (pkt.t === 'chb' && pkt.c) {
        this.clientSeenMap.set(pkt.c, Date.now());
        return;
      }

      if (pkt.t === 'jn' && pkt.c && pkt.c !== this.clientId) {
        this.clientSeenMap.set(pkt.c, Date.now());
        const existingIdx = this.fullState.seats.findIndex((s) => s.clientId === pkt.c);
        if (existingIdx !== -1) {
          this.fullState.seats[existingIdx].isCpu = false;
          this.fullState.seats[existingIdx].name = (pkt.n || 'ゲスト').slice(0, 10);
          this.fullState.seq++;
          this._broadcastAndRender();
          return;
        }

        const openCpuIdx = this.fullState.seats.findIndex((s) => s.isCpu);
        if (openCpuIdx !== -1) {
          const seat = this.fullState.seats[openCpuIdx];
          seat.clientId = pkt.c;
          seat.name = (pkt.n || `プレイヤー${openCpuIdx + 1}`).slice(0, 10);
          seat.isCpu = false;
          this.fullState.eventToast = `${seat.name}さんがテーブルに参加しました`;
          this.fullState.seq++;
          this._broadcastAndRender();
        } else {
          // Table already has 4 humans — still broadcast current state so spectator stays synced
          this._broadcastState();
        }
        return;
      }

      if (pkt.t === 'lv' && pkt.c && pkt.c !== this.clientId) {
        this._convertHumanSeatToCpu(pkt.c, '退出したためCPUが引き継ぎました');
        return;
      }

      if (pkt.t === 'mv' && pkt.c && pkt.m) {
        this.clientSeenMap.set(pkt.c, Date.now());
        const seatIdx = this.fullState.seats.findIndex((s) => !s.isCpu && s.clientId === pkt.c);
        if (seatIdx !== -1 && this.fullState.currentSeat === seatIdx) {
          const ok = window.SevensEngine.applyMove(this.fullState, seatIdx, pkt.m);
          if (ok) {
            this._broadcastAndRender();
            this._scheduleCpuIfNeeded();
          }
        }
        return;
      }

      if (pkt.t === 'oc' && pkt.c && pkt.rk) {
        // 4th-place player's next origin rank selection on Result screen
        this.clientSeenMap.set(pkt.c, Date.now());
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
          this._broadcastAndRender();
        }
      }
    }

    _checkSilentClients(now) {
      if (!this.fullState) return;
      for (let i = 0; i < 4; i++) {
        const seat = this.fullState.seats[i];
        if (seat.isCpu || seat.clientId === this.clientId) continue;
        const lastSeen = this.clientSeenMap.get(seat.clientId) || now;
        if (!this.clientSeenMap.has(seat.clientId)) {
          this.clientSeenMap.set(seat.clientId, now);
          continue;
        }
        if (now - lastSeen > CLIENT_TIMEOUT_MS) {
          this._convertHumanSeatToCpu(seat.clientId, '通信途絶のためCPUが自動引き継ぎしました');
        }
      }
    }

    _convertHumanSeatToCpu(targetClientId, reasonText) {
      if (!this.fullState) return;
      const idx = this.fullState.seats.findIndex((s) => !s.isCpu && s.clientId === targetClientId);
      if (idx === -1) return;
      const prevName = this.fullState.seats[idx].name;
      const cpuTemplate = window.SevensEngine.createCpuSeat(idx, this.fullState.rules.bulkCpuLv);
      this.fullState.seats[idx].isCpu = true;
      this.fullState.seats[idx].clientId = cpuTemplate.clientId;
      this.fullState.seats[idx].name = cpuTemplate.name;
      this.fullState.seats[idx].cpuLv = this.fullState.rules.bulkCpuLv;
      this.fullState.eventToast = `${prevName}：${reasonText}`;
      this.fullState.seq++;
      this.clientSeenMap.delete(targetClientId);
      this._broadcastAndRender();
      this._scheduleCpuIfNeeded();
    }

    /* ==================== GUEST & FAILOVER LOGIC ==================== */

    _handlePacketAsGuest(pkt) {
      if (!this.fullState) return;

      if (pkt.t === 'st' && pkt.g === this.fullState.gameId) {
        if ((pkt.q || 0) >= this.fullState.seq || pkt.h !== this.fullState.hostId) {
          const st = window.SevensEngine.deserializeState(pkt);
          if (st) {
            this.fullState = st;
            this.lastHostSeenAt = Date.now();
            this._emitSanitizedView();

            // If we haven't been seated yet and a CPU seat is free, re-send join once
            const amISeated = st.seats.some((s) => !s.isCpu && s.clientId === this.clientId);
            const hasFreeCpu = st.seats.some((s) => s.isCpu);
            if (!amISeated && hasFreeCpu && !this._rejoinPending) {
              this._rejoinPending = true;
              setTimeout(() => {
                this._rejoinPending = false;
                if (this.active && !this.isHost && this.fullState) {
                  const seatedNow = this.fullState.seats.some((s) => !s.isCpu && s.clientId === this.clientId);
                  if (!seatedNow) {
                    this._postPacket({
                      v: 1,
                      t: 'jn',
                      g: this.fullState.gameId,
                      c: this.clientId,
                      n: this.nickname
                    });
                  }
                }
              }, 1200);
            }
          }
        }
        return;
      }

      if (pkt.t === 'hb' && pkt.g === this.fullState.gameId && pkt.h === this.fullState.hostId) {
        this.lastHostSeenAt = Date.now();
        return;
      }

      if (pkt.t === 'lv' && pkt.g === this.fullState.gameId && pkt.c === this.fullState.hostId) {
        // Active Host explicitly left -> immediate automatic host takeover!
        this._attemptHostFailover('ホスト退出のため新しいホストに引き継ぎました');
      }
    }

    _attemptHostFailover(toastReason) {
      if (!this.active || !this.fullState || this.isHost) return;
      const oldHostId = this.fullState.hostId;

      // Deterministic election: lowest seat index among remaining humans
      const remainingHumans = this.fullState.seats
        .map((s, idx) => ({ s, idx }))
        .filter(({ s }) => !s.isCpu && s.clientId !== oldHostId);

      if (remainingHumans.length === 0) return;

      const elected = remainingHumans[0];
      if (elected.s.clientId !== this.clientId) {
        // Another human seat is ahead of us; give them 8s to broadcast takeover, else remove them too
        this.lastHostSeenAt = Date.now() - (HOST_TIMEOUT_MS - 8000);
        // Mark old host as CPU locally so if elected also timed out, next cycle advances to us
        const oldIdx = this.fullState.seats.findIndex((s) => s.clientId === oldHostId);
        if (oldIdx !== -1) {
          const cpuT = window.SevensEngine.createCpuSeat(oldIdx, this.fullState.rules.bulkCpuLv);
          this.fullState.seats[oldIdx].isCpu = true;
          this.fullState.seats[oldIdx].clientId = cpuT.clientId;
          this.fullState.seats[oldIdx].name = cpuT.name;
          this.fullState.hostId = elected.s.clientId;
        }
        return;
      }

      // WE are the new Host!
      this.isHost = true;
      const oldHostSeatIdx = this.fullState.seats.findIndex((s) => s.clientId === oldHostId);
      if (oldHostSeatIdx !== -1) {
        const cpuT = window.SevensEngine.createCpuSeat(oldHostSeatIdx, this.fullState.rules.bulkCpuLv);
        this.fullState.seats[oldHostSeatIdx].isCpu = true;
        this.fullState.seats[oldHostSeatIdx].clientId = cpuT.clientId;
        this.fullState.seats[oldHostSeatIdx].name = cpuT.name;
        this.fullState.seats[oldHostSeatIdx].cpuLv = this.fullState.rules.bulkCpuLv;
      }

      // If in res phase and 4th-place was the departed host, let CPU auto-pick nextCenterChoice
      if (
        this.fullState.phase === 'res' &&
        this.fullState.loserSeat === oldHostSeatIdx &&
        this.fullState.rules.centerMode === 2 &&
        this.fullState.rules.centerSub === 1
      ) {
        this.fullState.nextCenterChoice = 7;
      }

      this.fullState.hostId = this.clientId;
      this.fullState.seq += 10;
      this.fullState.eventToast = toastReason;

      const now = Date.now();
      this.clientSeenMap.clear();
      this.fullState.seats.forEach((s) => {
        if (!s.isCpu) this.clientSeenMap.set(s.clientId, now);
      });

      this._toast('あなたが新しいホスト（親）を引き継ぎました', 'info');
      this._broadcastAndRender();
      this._scheduleCpuIfNeeded();
    }

    /* ==================== PUBLIC HOST / PLAYER COMMANDS ==================== */

    updateRulesAsHost(mutatorFn) {
      if (!this.isHost || !this.fullState || this.fullState.phase !== 'lobby') return;
      mutatorFn(this.fullState.rules, this.fullState.seats);
      this.fullState.eventToast = '';
      this.fullState.seq++;
      this._broadcastAndRender();
    }

    startMatchAsHost() {
      if (!this.isHost || !this.fullState) return;
      window.SevensEngine.startNewRound(this.fullState);
      this._broadcastAndRender();
      this._scheduleCpuIfNeeded();
    }

    returnToLobbyAsHost() {
      if (!this.isHost || !this.fullState) return;
      this.fullState.phase = 'lobby';
      this.fullState.playedJokerInTurn = false;
      this.fullState.eventToast = 'ルール設定画面に戻りました';
      this.fullState.seq++;
      this._stopCpuTimer();
      this._broadcastAndRender();
    }

    submitMove(moveObj) {
      if (!this.active || !this.fullState) return;
      if (this.isHost) {
        const myIdx = this.fullState.seats.findIndex((s) => !s.isCpu && s.clientId === this.clientId);
        if (myIdx === -1) return;
        const ok = window.SevensEngine.applyMove(this.fullState, myIdx, moveObj);
        if (ok) {
          this._broadcastAndRender();
          this._scheduleCpuIfNeeded();
        }
      } else {
        this._postPacket({
          v: 1,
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
        this._broadcastAndRender();
      } else {
        this._postPacket({
          v: 1,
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

      const delay = this.getCpuDelayMs();
      this._cpuTimer = setTimeout(() => {
        if (!this.active || !this.isHost || !this.fullState || this.fullState.phase !== 'play') return;
        const idx = this.fullState.currentSeat;
        const seat = this.fullState.seats[idx];
        if (!seat || !seat.isCpu || seat.status !== 0) return;

        const move = window.SevensEngine.chooseCpuMove(this.fullState, idx);
        if (move) {
          window.SevensEngine.applyMove(this.fullState, idx, move);
          this._broadcastAndRender();
          this._scheduleCpuIfNeeded();
        }
      }, delay);
    }

    _stopCpuTimer() {
      if (this._cpuTimer) {
        clearTimeout(this._cpuTimer);
        this._cpuTimer = null;
      }
    }

    async _broadcastState(claimTs = 0) {
      if (!this.fullState) return;
      const pkt = window.SevensEngine.serializeState(this.fullState);
      if (claimTs) pkt.ct = claimTs;
      await this._postPacket(pkt);
    }

    _broadcastAndRender() {
      this._emitSanitizedView();
      this._broadcastState();
    }

    _emitSanitizedView() {
      if (!this.fullState || !this.onViewUpdate) return;
      const view = window.SevensEngine.createSanitizedView(this.fullState, this.clientId);
      this.onViewUpdate(view);
    }
  }

  window.SevensNet = new SevensNetwork();
})();
