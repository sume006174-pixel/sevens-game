/**
 * ROYAL SEVENS — Main iPhone Lounge UI Controller
 * Connects Solo / Online state, 4x13 Board, Auto-Overlapping Hand, Joker UX, Audio, Modals & PWA.
 */
(function () {
  const Engine = window.SevensEngine;
  const Audio = window.SevensAudio;
  const Net = window.SevensNet;

  const state = {
    mode: 'none',          // 'none' | 'solo' | 'online'
    soloFullState: null,
    soloCpuTimer: null,
    view: null,            // Sanitized view rendered by UI
    prevSeq: -1,
    prevPhase: '',
    lastToastSeq: -1,
    selectedJokerId: null, // 'JK1' | 'JK2' | null
    cpuFast: localStorage.getItem('sevens_cpu_fast') === '1',
    connInfo: { state: 'connecting', isHost: false, humanCount: 1 },
    confirmResolver: null,
    feed: [],              // live ticker entries { id, text, kind }
    feedSeq: 0,
    tickerShownId: 0,
    flash: {},             // seatIdx -> { ts, kind } (mini effects on opponent cards)
    renderedBoard: null    // last rendered board snapshot (for placement animation)
  };

  /* ==================== DOM Elements ==================== */
  const el = {
    screens: {
      top: document.getElementById('screen-top'),
      lobby: document.getElementById('screen-lobby'),
      game: document.getElementById('screen-game')
    },
    inputNickname: document.getElementById('input-nickname'),
    btnJoinOnline: document.getElementById('btn-join-online'),
    btnStartSolo: document.getElementById('btn-start-solo'),

    // Lobby
    btnLobbyLeave: document.getElementById('btn-lobby-leave'),
    lobbyConnPill: document.getElementById('lobby-conn-pill'),
    lobbyModeText: document.getElementById('lobby-mode-text'),
    lobbySeatsGrid: document.getElementById('lobby-seats-grid'),
    bulkCpuButtons: document.getElementById('bulk-cpu-buttons'),
    cpuLvDesc: document.getElementById('cpu-lv-desc'),
    rulesEditBadge: document.getElementById('rules-edit-badge'),
    jokerSubRules: document.getElementById('joker-sub-rules'),
    centerCustomBox: document.getElementById('center-custom-box'),
    customCenterRanks: document.getElementById('custom-center-ranks'),
    centerLinkedBox: document.getElementById('center-linked-box'),
    linkedNextPreview: document.getElementById('linked-next-preview'),
    btnStartMatch: document.getElementById('btn-start-match'),
    btnStartMatchText: document.getElementById('btn-start-match-text'),
    btnStartMatchSub: document.getElementById('btn-start-match-sub'),

    // Game
    btnGameLeave: document.getElementById('btn-game-leave'),
    gameRoundChip: document.getElementById('game-round-chip'),
    gameConnPill: document.getElementById('game-conn-pill'),
    gameRulePills: document.getElementById('game-rule-pills'),
    btnCpuSpeed: document.getElementById('btn-cpu-speed'),
    opponentsBar: document.getElementById('opponents-bar'),
    boardGrid: document.getElementById('board-grid'),
    mySeatName: document.getElementById('my-seat-name'),
    myPtsBadge: document.getElementById('my-pts-badge'),
    myPassDots: document.getElementById('my-pass-dots'),
    turnPrompt: document.getElementById('smart-guide'),
    tickerNew: document.getElementById('ticker-new'),
    tickerOld: document.getElementById('ticker-old'),
    btnCancelJoker: document.getElementById('btn-cancel-joker'),
    btnEndTurn: document.getElementById('btn-end-turn'),
    btnPass: document.getElementById('btn-pass'),
    handContainer: document.getElementById('hand-container'),

    // Modals & Toasts
    modalResult: document.getElementById('modal-result'),
    resultRoundLabel: document.getElementById('result-round-label'),
    resultRankings: document.getElementById('result-rankings'),
    resultOriginBox: document.getElementById('result-origin-box'),
    resultOriginLabel: document.getElementById('result-origin-label'),
    resultOriginPicker: document.getElementById('result-origin-picker'),
    btnNextRound: document.getElementById('btn-next-round'),
    btnBackLobby: document.getElementById('btn-back-lobby'),
    btnResultLeave: document.getElementById('btn-result-leave'),

    modalRules: document.getElementById('modal-rules'),
    btnCloseRules: document.getElementById('btn-close-rules'),

    modalConfirm: document.getElementById('modal-confirm'),
    confirmTitle: document.getElementById('confirm-title'),
    confirmMessage: document.getElementById('confirm-message'),
    btnConfirmCancel: document.getElementById('btn-confirm-cancel'),
    btnConfirmOk: document.getElementById('btn-confirm-ok'),

    toastStack: document.getElementById('toast-stack')
  };

  /* ==================== Initialization ==================== */

  function init() {
    initAppleTouchIcon();
    registerPwaServiceWorker();
    initSavedNickname();
    initRankPickers();
    bindGlobalControls();
    bindLobbyControls();
    bindGameControls();
    bindHandResizeObserver();
    syncAudioLabels();
    syncCpuSpeedLabel();

    Net.getCpuDelayMs = () => (state.cpuFast ? 240 : 720);
    Net.onViewUpdate = (view) => handleIncomingView(view);
    Net.onToast = (msg, kind) => showToast(msg, kind);
    Net.onConnectionChange = (connStatus) => updateConnectionBadge(connStatus);

    // Prevent iOS Safari pinch/double-tap zoom edge cases
    document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
  }

  function initAppleTouchIcon() {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 180;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const grad = ctx.createRadialGradient(90, 68, 12, 90, 90, 125);
      grad.addColorStop(0, '#12543c');
      grad.addColorStop(1, '#04140e');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 180, 180);

      ctx.strokeStyle = '#d4af37';
      ctx.lineWidth = 4;
      ctx.strokeRect(10, 10, 160, 160);

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(46, 26, 88, 128);
      ctx.strokeStyle = '#d4af37';
      ctx.lineWidth = 4;
      ctx.strokeRect(46, 26, 88, 128);

      ctx.fillStyle = '#08291d';
      ctx.font = 'bold 62px Georgia, serif';
      ctx.textAlign = 'center';
      ctx.fillText('7', 90, 100);

      ctx.fillStyle = '#c82337';
      ctx.font = '26px sans-serif';
      ctx.fillText('♠♥', 90, 138);

      const link = document.getElementById('apple-touch-icon-link');
      if (link) link.href = canvas.toDataURL('image/png');
    } catch (_) {}
  }

  function registerPwaServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
      navigator.serviceWorker
        .register('./sw.js?v=5')
        .then((reg) => {
          reg.update().catch(() => {});
        })
        .catch(() => {});
    }
  }

  function initSavedNickname() {
    try {
      const saved = localStorage.getItem('sevens_nickname');
      if (saved) {
        el.inputNickname.value = saved;
      } else {
        const suffix = Math.floor(100 + Math.random() * 900);
        el.inputNickname.value = `プレイヤー${suffix}`;
      }
    } catch (_) {
      el.inputNickname.value = 'ゲスト';
    }

    el.inputNickname.addEventListener('change', saveNickname);
    el.inputNickname.addEventListener('blur', saveNickname);
  }

  function getNickname() {
    const val = (el.inputNickname.value || '').trim().slice(0, 10);
    return val || 'ゲスト';
  }

  function saveNickname() {
    try {
      localStorage.setItem('sevens_nickname', getNickname());
    } catch (_) {}
  }

  function initRankPickers() {
    [el.customCenterRanks, el.resultOriginPicker].forEach((container, isResultPicker) => {
      container.innerHTML = '';
      for (let r = 1; r <= 13; r++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.rank = String(r);
        btn.textContent = Engine.RANK_LABELS[r];
        btn.addEventListener('click', () => {
          Audio.playTap();
          if (isResultPicker === 0) {
            // Lobby custom center rank
            modifyRules((rules) => {
              rules.customCenter = r;
            });
          } else {
            // Result 4th-place origin picker
            handleLoserOriginPick(r);
          }
        });
        container.appendChild(btn);
      }
    });
  }

  /* ==================== Toast & Custom Confirm Modal ==================== */

  function showToast(message, variant = 'info') {
    if (!message) return;
    const div = document.createElement('div');
    div.className = 'toast-item' + (variant === 'warn' ? ' is-warn' : variant === 'joker' ? ' is-joker' : '');
    div.textContent = message;
    el.toastStack.appendChild(div);

    while (el.toastStack.children.length > 3) {
      el.toastStack.removeChild(el.toastStack.firstChild);
    }

    setTimeout(() => {
      if (div.parentNode) div.parentNode.removeChild(div);
    }, 2600);
  }

  function showConfirm(title, message, okLabel = '退出する') {
    el.confirmTitle.textContent = title;
    el.confirmMessage.textContent = message;
    el.btnConfirmOk.textContent = okLabel;
    el.modalConfirm.classList.remove('is-hidden');
    return new Promise((resolve) => {
      state.confirmResolver = resolve;
    });
  }

  function resolveConfirm(ans) {
    el.modalConfirm.classList.add('is-hidden');
    if (state.confirmResolver) {
      const fn = state.confirmResolver;
      state.confirmResolver = null;
      fn(ans);
    }
  }

  /* ==================== Global & Screen Controls ==================== */

  function switchScreen(name) {
    Object.entries(el.screens).forEach(([key, node]) => {
      node.classList.toggle('is-active', key === name);
    });
    if (name === 'game') {
      requestAnimationFrame(() => recalculateHandOverlap());
    }
  }

  const SVG_SOUND_ON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>';
  const SVG_SOUND_OFF =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="22" y1="9" x2="16" y2="15"></line><line x1="16" y1="9" x2="22" y2="15"></line></svg>';

  function syncAudioLabels() {
    const muted = Audio.muted;
    document.querySelectorAll('.js-btn-mute').forEach((btn) => {
      btn.classList.toggle('is-muted', muted);
    });
    document.querySelectorAll('.js-mute-icon').forEach((node) => {
      node.innerHTML = muted ? SVG_SOUND_OFF : SVG_SOUND_ON;
    });
    document.querySelectorAll('.js-mute-label').forEach((node) => {
      node.textContent = muted ? 'OFF' : 'ON';
    });
  }

  function syncCpuSpeedLabel() {
    el.btnCpuSpeed.textContent = state.cpuFast ? '速度:高速' : '速度:普通';
  }

  function updateConnectionBadge(connArg) {
    if (connArg && typeof connArg === 'object') {
      state.connInfo = { ...state.connInfo, ...connArg };
    }

    if (state.mode === 'solo') {
      if (el.lobbyConnPill) el.lobbyConnPill.className = 'conn-status-pill is-solo';
      el.lobbyModeText.textContent = '⚪ 1人練習（vs CPU）';
      if (el.gameConnPill) {
        el.gameConnPill.className = 'conn-status-pill is-mini is-solo';
        el.gameConnPill.textContent = '練習';
      }
      return;
    }

    const humanCount = state.view
      ? state.view.seats.filter((s) => !s.isCpu).length
      : (state.connInfo.humanCount || 1);
    const isHost = state.view ? state.view.isHost : !!state.connInfo.isHost;
    const cState = state.connInfo.state || 'connected';

    let label = '';
    let isWarn = false;
    if (cState === 'connecting') {
      label = '🟡 再接続中...（部屋確認中）';
      isWarn = true;
    } else if (cState === 'reconnecting') {
      label = `🟡 再接続中... · ${humanCount}人`;
      isWarn = true;
    } else if (isHost) {
      label = `🟢 接続中（ホスト） · ${humanCount}人`;
    } else {
      label = `🟢 接続中（参加済み） · ${humanCount}人`;
    }

    if (el.lobbyConnPill) {
      el.lobbyConnPill.className = 'conn-status-pill' + (isWarn ? ' is-reconnecting' : '');
    }
    el.lobbyModeText.textContent = label;

    if (el.gameConnPill) {
      el.gameConnPill.className = 'conn-status-pill is-mini' + (isWarn ? ' is-reconnecting' : '');
      if (cState === 'connecting' || cState === 'reconnecting') {
        el.gameConnPill.textContent = '🟡再接続';
      } else {
        el.gameConnPill.textContent = isHost ? `🟢親·${humanCount}人` : `🟢${humanCount}人`;
      }
    }
  }

  function bindGlobalControls() {
    document.querySelectorAll('.js-btn-mute').forEach((btn) => {
      btn.addEventListener('click', () => {
        Audio.toggleMute();
        syncAudioLabels();
      });
    });

    document.querySelectorAll('.js-btn-rules').forEach((btn) => {
      btn.addEventListener('click', () => {
        Audio.playTap();
        el.modalRules.classList.remove('is-hidden');
      });
    });

    el.btnCloseRules.addEventListener('click', () => {
      Audio.playTap();
      el.modalRules.classList.add('is-hidden');
    });

    el.modalRules.addEventListener('click', (e) => {
      if (e.target === el.modalRules) el.modalRules.classList.add('is-hidden');
    });

    el.btnConfirmCancel.addEventListener('click', () => {
      Audio.playTap();
      resolveConfirm(false);
    });
    el.btnConfirmOk.addEventListener('click', () => {
      Audio.playTap();
      resolveConfirm(true);
    });

    // Top Screen Entry Buttons
    el.btnJoinOnline.addEventListener('click', async () => {
      Audio.playTap();
      saveNickname();
      el.btnJoinOnline.disabled = true;
      state.mode = 'online';
      state.view = null;
      state.prevSeq = -1;
      state.prevPhase = '';
      switchScreen('lobby');
      el.lobbySeatsGrid.innerHTML =
        '<div class="lobby-discovering-msg">🔍 アクティブなホストを確認中（約2.5秒）...</div>';
      el.btnStartMatch.disabled = true;
      el.btnStartMatchText.textContent = '部屋を確認中...';
      el.btnStartMatchSub.textContent = '既存の部屋があれば自動で合流します';
      updateConnectionBadge({ state: 'connecting', isHost: false, humanCount: 1 });
      try {
        await Net.enterTable(getNickname());
      } finally {
        el.btnJoinOnline.disabled = false;
      }
    });

    el.btnStartSolo.addEventListener('click', () => {
      Audio.playTap();
      saveNickname();
      enterSoloMode();
    });
  }

  /* ==================== Solo Mode Controller ==================== */

  function enterSoloMode() {
    Net.leaveTable(false);
    stopSoloCpuTimer();
    state.mode = 'solo';
    state.prevSeq = -1;
    state.prevPhase = '';
    state.soloFullState = Engine.createInitialTableState('solo_me', getNickname());
    updateConnectionBadge('solo');
    emitSoloView();
  }

  function emitSoloView() {
    if (!state.soloFullState) return;
    const view = Engine.createSanitizedView(state.soloFullState, 'solo_me');
    handleIncomingView(view);
  }

  function scheduleSoloCpuIfNeeded() {
    stopSoloCpuTimer();
    const st = state.soloFullState;
    if (state.mode !== 'solo' || !st || st.phase !== 'play') return;
    const cur = st.seats[st.currentSeat];
    if (!cur || !cur.isCpu || cur.status !== 0) return;

    const delay = state.cpuFast ? 220 : 700;
    state.soloCpuTimer = setTimeout(() => {
      if (state.mode !== 'solo' || !state.soloFullState || state.soloFullState.phase !== 'play') return;
      const idx = state.soloFullState.currentSeat;
      const seat = state.soloFullState.seats[idx];
      if (!seat || !seat.isCpu || seat.status !== 0) return;

      const mv = Engine.chooseCpuMove(state.soloFullState, idx);
      if (mv) {
        Engine.applyMove(state.soloFullState, idx, mv);
        emitSoloView();
        scheduleSoloCpuIfNeeded();
      }
    }, delay);
  }

  function stopSoloCpuTimer() {
    if (state.soloCpuTimer) {
      clearTimeout(state.soloCpuTimer);
      state.soloCpuTimer = null;
    }
  }

  /* ==================== Unified Command Dispatchers ==================== */

  function canEditLobbyRules() {
    return state.view && state.view.isHost && state.view.phase === 'lobby';
  }

  function modifyRules(mutator) {
    if (!canEditLobbyRules()) {
      showToast('ルール変更はホストのみ可能です', 'warn');
      return;
    }
    if (state.mode === 'solo') {
      mutator(state.soloFullState.rules, state.soloFullState.seats);
      state.soloFullState.eventToast = '';
      state.soloFullState.seq++;
      emitSoloView();
    } else if (state.mode === 'online') {
      Net.updateRulesAsHost(mutator);
    }
  }

  function dispatchStartMatch() {
    if (!state.view || !state.view.isHost) return;
    state.selectedJokerId = null;
    if (state.mode === 'solo') {
      Engine.startNewRound(state.soloFullState);
      emitSoloView();
      scheduleSoloCpuIfNeeded();
    } else {
      Net.startMatchAsHost();
    }
  }

  function dispatchReturnToLobby() {
    if (!state.view || !state.view.isHost) return;
    state.selectedJokerId = null;
    if (state.mode === 'solo') {
      stopSoloCpuTimer();
      state.soloFullState.phase = 'lobby';
      state.soloFullState.eventToast = '';
      state.soloFullState.seq++;
      emitSoloView();
    } else {
      Net.returnToLobbyAsHost();
    }
  }

  function dispatchMove(moveObj) {
    state.selectedJokerId = null;
    if (state.mode === 'solo') {
      const ok = Engine.applyMove(state.soloFullState, 0, moveObj);
      if (ok) {
        emitSoloView();
        scheduleSoloCpuIfNeeded();
      }
    } else if (state.mode === 'online') {
      Net.submitMove(moveObj);
    }
  }

  function handleLoserOriginPick(rank) {
    if (!state.view || state.view.phase !== 'res') return;
    if (state.view.loserSeat !== state.view.mySeatIdx || state.view.isSpectator) {
      showToast('最下位プレイヤーのみ次戦の起点を選択できます', 'warn');
      return;
    }
    if (state.mode === 'solo') {
      state.soloFullState.nextCenterChoice = rank;
      state.soloFullState.eventToast = `次戦の起点を「${Engine.RANK_LABELS[rank]}」に設定しました`;
      state.soloFullState.seq++;
      emitSoloView();
    } else {
      Net.submitLoserOriginChoice(rank);
    }
  }

  async function requestLeaveTable() {
    if (state.view && state.view.phase === 'play') {
      const msg = state.mode === 'online'
        ? '対局から退出しますか？（あなたの席はCPUが自動で引き継ぎます）'
        : '練習対局を終了してトップ画面に戻りますか？';
      const ok = await showConfirm('テーブル退出', msg, '退出する');
      if (!ok) return;
    }
    stopSoloCpuTimer();
    if (state.mode === 'online') {
      Net.leaveTable(true);
    }
    state.mode = 'none';
    state.soloFullState = null;
    state.view = null;
    state.selectedJokerId = null;
    state.feed = [];
    state.flash = {};
    state.renderedBoard = null;
    el.modalResult.classList.add('is-hidden');
    switchScreen('top');
  }

  /* ==================== Bind Lobby & Game UI Controls ==================== */

  function bindLobbyControls() {
    el.btnLobbyLeave.addEventListener('click', () => {
      Audio.playTap();
      requestLeaveTable();
    });

    // Bulk CPU level buttons
    el.bulkCpuButtons.querySelectorAll('button[data-lv]').forEach((btn) => {
      btn.addEventListener('click', () => {
        Audio.playTap();
        const lv = parseInt(btn.dataset.lv, 10);
        modifyRules((rules, seats) => {
          rules.bulkCpuLv = lv;
          seats.forEach((s) => {
            if (s.isCpu) s.cpuLv = lv;
          });
        });
      });
    });

    // Segmented rule controls
    document.querySelectorAll('.seg-group[data-rule]').forEach((group) => {
      const ruleKey = group.dataset.rule;
      group.querySelectorAll('button[data-val]').forEach((btn) => {
        btn.addEventListener('click', () => {
          Audio.playTap();
          const val = parseInt(btn.dataset.val, 10);
          modifyRules((rules) => {
            rules[ruleKey] = val;
          });
        });
      });
    });

    el.btnStartMatch.addEventListener('click', () => {
      Audio.playTap();
      dispatchStartMatch();
    });
  }

  function bindGameControls() {
    el.btnGameLeave.addEventListener('click', () => {
      Audio.playTap();
      requestLeaveTable();
    });

    el.btnCpuSpeed.addEventListener('click', () => {
      Audio.playTap();
      state.cpuFast = !state.cpuFast;
      try {
        localStorage.setItem('sevens_cpu_fast', state.cpuFast ? '1' : '0');
      } catch (_) {}
      syncCpuSpeedLabel();
      showToast(state.cpuFast ? 'CPU速度：高速' : 'CPU速度：普通');
    });

    el.btnCancelJoker.addEventListener('click', () => {
      Audio.playTap();
      state.selectedJokerId = null;
      renderGameScreen();
    });

    el.btnEndTurn.addEventListener('click', () => {
      Audio.playTap();
      dispatchMove({ type: 'end_turn' });
    });

    el.btnPass.addEventListener('click', async () => {
      if (!state.view) return;
      const passMove = state.view.legalMoves.find((m) => m.type === 'pass');
      if (!passMove) return;

      if (passMove.willBust && passMove.isStrategic) {
        const ok = await showConfirm(
          'ドボン確認',
          '残りパス回数が0回のため、今パスすると脱落（ドボン）になります。本当にパスしますか？',
          'パス（脱落）'
        );
        if (!ok) return;
      }
      dispatchMove({ type: 'pass' });
    });

    // Result Modal Buttons
    el.btnNextRound.addEventListener('click', () => {
      Audio.playTap();
      if (!state.view || !state.view.isHost) {
        showToast('ホストが次の試合を開始するのを待っています', 'info');
        return;
      }
      dispatchStartMatch();
    });

    el.btnBackLobby.addEventListener('click', () => {
      Audio.playTap();
      if (!state.view || !state.view.isHost) {
        showToast('ホストのみ待機室へ戻せます', 'info');
        return;
      }
      dispatchReturnToLobby();
    });

    el.btnResultLeave.addEventListener('click', () => {
      Audio.playTap();
      requestLeaveTable();
    });
  }

  /* ==================== View Transition & Sound Triggering ==================== */

  function handleIncomingView(view) {
    const prevView = state.view;
    state.view = view;

    // Clear joker selection whenever turn or sequence changes
    if (!prevView || prevView.seq !== view.seq || prevView.currentSeat !== view.currentSeat) {
      state.selectedJokerId = null;
    }

    // Trigger procedural Web Audio effects on state transitions
    if (prevView && view.seq !== prevView.seq) {
      triggerTransitionAudio(prevView, view);
    }

    // Live commentary ticker + opponent mini effects
    updateLiveFeed(prevView, view);

    if (view.eventToast && view.seq !== state.lastToastSeq) {
      state.lastToastSeq = view.seq;
      const isWarn = view.eventToast.includes('ドボン') || view.eventToast.includes('途絶');
      const isJk = view.eventToast.includes('ジョーカー');
      showToast(view.eventToast, isWarn ? 'warn' : isJk ? 'joker' : 'info');
    }

    updateConnectionBadge();

    if (view.phase === 'lobby') {
      el.modalResult.classList.add('is-hidden');
      switchScreen('lobby');
      renderLobbyScreen();
    } else if (view.phase === 'play') {
      el.modalResult.classList.add('is-hidden');
      switchScreen('game');
      renderGameScreen();
    } else if (view.phase === 'res') {
      switchScreen('game');
      renderGameScreen();
      renderResultModal();
    }
  }

  function triggerTransitionAudio(prev, next) {
    if (next.phase === 'res' && prev.phase !== 'res') {
      Audio.playWin();
      return;
    }
    if (next.phase === 'play' && prev.phase !== 'play') {
      Audio.playCard();
      return;
    }
    if (next.phase !== 'play') return;

    // Check if anyone busted on this step
    const newlyBusted = next.seats.some((s, i) => s.status === 2 && prev.seats[i].status !== 2);
    if (newlyBusted) {
      Audio.playDobon();
      return;
    }

    // Check if anyone finished (上がり)
    const newlyWon = next.seats.some((s, i) => s.status === 1 && prev.seats[i].status !== 1);
    if (newlyWon) {
      Audio.playWin();
      return;
    }

    // Check if someone passed
    const newlyPassed = next.seats.some((s, i) => s.passesUsed > prev.seats[i].passesUsed);
    if (newlyPassed) {
      Audio.playPass();
      return;
    }

    // Check if a Joker was placed or recycled
    if (next.eventToast && next.eventToast.includes('回収')) {
      Audio.playRecycle();
      return;
    }
    let prevJkOnBoard = 0;
    let nextJkOnBoard = 0;
    Engine.SUITS.forEach((suit) => {
      for (let r = 1; r <= 13; r++) {
        if (prev.board[suit][r].startsWith('JK')) prevJkOnBoard++;
        if (next.board[suit][r].startsWith('JK')) nextJkOnBoard++;
      }
    });
    if (nextJkOnBoard > prevJkOnBoard) {
      Audio.playJoker();
      return;
    }

    if (next.lastPlayedSlots && next.lastPlayedSlots.length > 0) {
      Audio.playCard();
    }
  }

  /* ==================== Live Commentary Feed ==================== */

  function pushFeed(text, kind) {
    state.feed.push({ id: ++state.feedSeq, text, kind: kind || '' });
    if (state.feed.length > 8) state.feed.shift();
  }

  function seatLabel(view, idx) {
    if (!view.isSpectator && idx === view.mySeatIdx) return 'あなた';
    return view.seats[idx] ? view.seats[idx].name : `席${idx + 1}`;
  }

  function describeAct(who, act) {
    let m;
    if (/^パス/.test(act)) {
      m = act.match(/残(\d+)/);
      return { text: `${who} がパス（残り${m ? m[1] : 0}回）`, kind: 'pass' };
    }
    if (act.indexOf('ドボン') >= 0) {
      return { text: `${who} がドボン（脱落）！`, kind: 'bust' };
    }
    m = act.match(/(\d)位/);
    if (m && (act.indexOf('上がり') >= 0 || act.indexOf('勝利') >= 0)) {
      return { text: `${who} が${m[1]}位で上がり！`, kind: 'win' };
    }
    if (m) {
      return { text: `${who} は${m[1]}位で終了`, kind: 'win' };
    }
    if (act.indexOf('🃏→') === 0) {
      return { text: `${who} がジョーカーを ${act.slice(3)} に配置！`, kind: 'joker' };
    }
    if (act.indexOf('🃏+') === 0) {
      const card = act.slice(3).replace('(回収)', '');
      return { text: `${who} がジョーカー＋${card} をセット配置！`, kind: 'joker' };
    }
    if (act.indexOf('JK回収') >= 0) {
      return { text: `${who} が ${act.split(' ')[0]} を配置、ジョーカー回収！`, kind: 'joker' };
    }
    return { text: `${who} が ${act} を配置！`, kind: '' };
  }

  function updateLiveFeed(prev, next) {
    if (next.phase !== 'play' && next.phase !== 'res') {
      state.feed = [];
      state.flash = {};
      state.renderedBoard = null;
      return;
    }

    const newRound = next.phase === 'play' &&
      (!prev || prev.phase !== 'play' || prev.roundNum !== next.roundNum);
    if (newRound) {
      state.feed = [];
      state.flash = {};
      state.renderedBoard = null;
      pushFeed(`第${next.roundNum}戦スタート！起点は「${Engine.RANK_LABELS[next.centerRank]}」`, 'sys');
      return;
    }

    if (!prev || prev.seq === next.seq) return;
    next.seats.forEach((s, i) => {
      const before = prev.seats[i] ? prev.seats[i].lastAct : '';
      if (s.lastAct && s.lastAct !== before) {
        const d = describeAct(seatLabel(next, i), s.lastAct);
        pushFeed(d.text, d.kind);
        state.flash[i] = { ts: Date.now(), kind: d.kind };
      }
    });
  }

  function renderTicker() {
    const feed = state.feed;
    if (feed.length === 0) {
      el.tickerNew.className = 'ticker-line is-new';
      el.tickerNew.textContent = '対局進行中...';
      el.tickerOld.textContent = '';
      return;
    }
    const latest = feed[feed.length - 1];
    const older = feed.length > 1 ? feed[feed.length - 2] : null;
    const isNewEntry = latest.id !== state.tickerShownId;
    state.tickerShownId = latest.id;
    el.tickerNew.className =
      'ticker-line is-new' +
      (latest.kind ? ` kind-${latest.kind}` : '') +
      (isNewEntry ? ' is-enter' : '');
    el.tickerNew.textContent = latest.text;
    el.tickerOld.textContent = older ? older.text : '';
  }

  function passPipsHtml(remaining, max) {
    if (max <= 0) return '<span>パス不可</span>';
    let pips = '';
    for (let i = 0; i < max; i++) {
      pips += `<i class="pip${i < remaining ? ' is-on' : ''}"></i>`;
    }
    return `<span>パス</span>${pips}`;
  }

  /* ==================== Render Lobby Screen ==================== */

  function renderLobbyScreen() {
    const view = state.view;
    if (!view) return;
    const rules = view.rules;
    const editable = view.isHost;

    // Seats List + Individual Per-CPU Level Selector
    el.lobbySeatsGrid.innerHTML = '';
    view.seats.forEach((seat, idx) => {
      const isMe = !view.isSpectator && idx === view.mySeatIdx;
      const isSeatHost = !seat.isCpu && seat.clientId === view.hostId;
      const card = document.createElement('div');
      card.className = 'lobby-seat-card' + (!seat.isCpu ? ' is-human' : '') + (isMe ? ' is-me' : '');

      const lvMeta = Engine.CPU_LEVEL_INFO[seat.cpuLv] || Engine.CPU_LEVEL_INFO[3];
      const roleText = seat.isCpu
        ? `Lv.${seat.cpuLv} ${lvMeta.name}`
        : (isSeatHost ? 'ホスト' : 'プレイヤー');

      let html = `
        <div class="seat-card-top">
          <div class="seat-identity">
            <span class="seat-num-tag">SEAT ${idx + 1}${seat.totalPts ? ` (${seat.totalPts}pt)` : ''}</span>
            <span class="seat-player-name">${escapeHtml(seat.name)}${isMe ? ' (あなた)' : ''}</span>
          </div>
          <span class="seat-role-tag ${seat.isCpu ? 'is-cpu' : ''}">${roleText}</span>
        </div>
      `;

      if (seat.isCpu) {
        html += `
          <div class="seat-lv-row">
            <span class="seat-lv-caption">強さ選択</span>
            <div class="seat-lv-mini" data-seat="${idx}">
        `;
        for (let lv = 1; lv <= 5; lv++) {
          html += `<button type="button" data-lv="${lv}" class="${seat.cpuLv === lv ? 'is-selected' : ''}" ${!editable ? 'disabled' : ''}>Lv.${lv}</button>`;
        }
        html += `
            </div>
          </div>
        `;
      }
      card.innerHTML = html;

      if (seat.isCpu && editable) {
        card.querySelectorAll('button[data-lv]').forEach((b) => {
          b.addEventListener('click', () => {
            Audio.playTap();
            const lv = parseInt(b.dataset.lv, 10);
            modifyRules((_, seats) => {
              seats[idx].cpuLv = lv;
            });
          });
        });
      }

      el.lobbySeatsGrid.appendChild(card);
    });

    // Bulk CPU Level & Individual Summary
    const cpuSeats = view.seats.filter((s) => s.isCpu);
    const allSameCpuLv =
      cpuSeats.length > 0 && cpuSeats.every((s) => s.cpuLv === cpuSeats[0].cpuLv);
    const activeUniformLv = allSameCpuLv ? cpuSeats[0].cpuLv : -1;

    el.bulkCpuButtons.querySelectorAll('button[data-lv]').forEach((btn) => {
      const lv = parseInt(btn.dataset.lv, 10);
      btn.classList.toggle('is-selected', lv === activeUniformLv);
      btn.disabled = !editable || cpuSeats.length === 0;
    });

    if (cpuSeats.length === 0) {
      el.cpuLvDesc.textContent = '全員人間のプレイヤーが着席しています（CPUなし）';
    } else if (allSameCpuLv) {
      const lvInfo = Engine.CPU_LEVEL_INFO[activeUniformLv] || Engine.CPU_LEVEL_INFO[3];
      el.cpuLvDesc.textContent = lvInfo.desc;
    } else {
      const breakdown = cpuSeats
        .map((s) => `${s.name.replace(/^CPU\s*/, '')}:Lv.${s.cpuLv}`)
        .join(' ／ ');
      el.cpuLvDesc.textContent = `個別設定中（${breakdown}）`;
    }

    // Rules Badges & Segmented Buttons
    el.rulesEditBadge.textContent = editable ? 'ホスト変更可・全員同期' : 'ホストの設定をリアルタイム同期中';

    document.querySelectorAll('.seg-group[data-rule]').forEach((group) => {
      const key = group.dataset.rule;
      const curVal = rules[key];
      group.querySelectorAll('button[data-val]').forEach((btn) => {
        btn.classList.toggle('is-selected', parseInt(btn.dataset.val, 10) === curVal);
        btn.disabled = !editable;
      });
    });

    // Conditional Rule Sub-panels
    el.jokerSubRules.classList.toggle('is-hidden', rules.jokerCount === 0);
    el.centerCustomBox.classList.toggle('is-hidden', rules.centerMode !== 1);
    el.centerLinkedBox.classList.toggle('is-hidden', rules.centerMode !== 2);

    el.customCenterRanks.querySelectorAll('button[data-rank]').forEach((btn) => {
      btn.classList.toggle('is-selected', parseInt(btn.dataset.rank, 10) === rules.customCenter);
      btn.disabled = !editable;
    });

    if (rules.centerMode === 2) {
      if (view.roundNum === 0) {
        el.linkedNextPreview.textContent = '初回は「7」起点、2戦目から自動連動します';
      } else {
        const nextR = rules.centerSub === 0 ? view.lastWinnerRank : view.nextCenterChoice;
        el.linkedNextPreview.textContent = `次戦（第${view.roundNum + 1}戦）の予定起点：「${Engine.RANK_LABELS[nextR]}」`;
      }
    }

    // Start Button
    const humanCount = view.seats.filter((s) => !s.isCpu).length;
    const cpuCount = 4 - humanCount;
    el.btnStartMatch.disabled = !editable;
    if (editable) {
      el.btnStartMatchText.textContent = view.roundNum > 0 ? `第${view.roundNum + 1}戦をスタート` : '対局スタート';
      el.btnStartMatchSub.textContent = `人間${humanCount}人 ＋ CPU${cpuCount}人で開始します`;
    } else {
      el.btnStartMatchText.textContent = 'ホストの開始を待っています...';
      el.btnStartMatchSub.textContent = `現在 人間${humanCount}人が参加中`;
    }
  }

  /* ==================== Render Game Screen (Board + Opponents + Hand) ==================== */

  function renderGameScreen() {
    const view = state.view;
    if (!view) return;
    const rules = view.rules;
    const isMyTurn = !view.isSpectator && view.phase === 'play' && view.currentSeat === view.mySeatIdx;

    // 1. Topbar chip
    el.gameRoundChip.textContent = `第${view.roundNum}戦・起点[${Engine.RANK_LABELS[view.centerRank]}]`;

    // 1b. Active custom rules badge bar (compact single-row labels)
    const jkModeShort = rules.jokerMode === 0 ? '単' : rules.jokerMode === 1 ? '組' : '連';
    const chips = [
      { k: '起点', v: Engine.RANK_LABELS[view.centerRank], on: true },
      { k: 'パス', v: String(rules.maxPasses), on: rules.maxPasses > 0 },
      { k: '戦略', v: rules.strategicPass === 1 ? 'ON' : 'OFF', on: rules.strategicPass === 1 },
      {
        k: rules.akMode === 2 ? 'トンネル' : 'AK',
        v: rules.akMode === 0 ? 'なし' : rules.akMode === 1 ? 'リンク' : '有',
        on: rules.akMode !== 0
      }
    ];
    if (rules.jokerCount > 0) {
      chips.push({
        k: 'JK',
        v: `${rules.jokerCount}(${jkModeShort}${rules.jokerRecycle === 1 ? '回' : '消'})`,
        on: true
      });
      chips.push({ k: 'JK勝', v: rules.jokerFinish === 1 ? '可' : '禁', on: rules.jokerFinish === 1 });
    } else {
      chips.push({ k: 'JK', v: 'なし', on: false });
    }
    el.gameRulePills.innerHTML = chips
      .map((c) => `<span class="rule-chip${c.on ? ' is-on' : ''}">${c.k}<b>${escapeHtml(c.v)}</b></span>`)
      .join('');

    // 1c. Live commentary ticker
    renderTicker();

    // 2. Opponents Bar (relative clockwise seats: +1, +2, +3 from mySeatIdx)
    el.opponentsBar.innerHTML = '';
    const nowTs = Date.now();
    for (let offset = 1; offset <= 3; offset++) {
      const sIdx = (view.mySeatIdx + offset) % 4;
      const seat = view.seats[sIdx];
      const isTurn = view.phase === 'play' && view.currentSeat === sIdx && seat.status === 0;
      const div = document.createElement('div');
      div.className =
        'opp-card' +
        (isTurn ? ' is-turn' : '') +
        (seat.status === 1 ? ' is-finished' : '') +
        (seat.status === 2 ? ' is-busted' : '');

      const badge = seat.isCpu
        ? `<span class="opp-lv-badge">Lv.${seat.cpuLv}</span>`
        : (seat.clientId === view.hostId ? `<span class="opp-lv-badge">👑</span>` : '');

      const statusSummary = seat.status === 0
        ? `<span class="opp-hand-count"><i class="mini-back"></i>${seat.handCount}枚</span><span class="opp-pass-pips">${passPipsHtml(seat.passesRemaining, view.rules.maxPasses)}</span>`
        : `<span>${seat.status === 1 ? `🏆 ${seat.rankOrder}位` : `💥 ${seat.rankOrder}位`}</span><span>${seat.totalPts}pt</span>`;

      const flash = state.flash[sIdx];
      const flashing = !!flash && nowTs - flash.ts < 1100;
      const lastAct = seat.lastAct || '';
      let actHtml;
      if (seat.status === 2) {
        actHtml = `<div class="opp-last-act is-bust">ドボン…</div>`;
      } else if (seat.status === 1) {
        actHtml = `<div class="opp-last-act is-win">${seat.rankOrder}位 上がり！</div>`;
      } else if (isTurn) {
        actHtml = `<div class="opp-last-act is-thinking">思考中<span class="thinking-dots"><i></i><i></i><i></i></span></div>`;
      } else if (flashing && flash.kind === 'pass') {
        actHtml = `<div class="opp-last-act is-pass-flash">パス！</div>`;
      } else if (flashing) {
        actHtml = `<div class="opp-last-act is-flash">${escapeHtml(lastAct)}</div>`;
      } else if (/^パス/.test(lastAct)) {
        actHtml = `<div class="opp-last-act is-pass">パス</div>`;
      } else {
        actHtml = `<div class="opp-last-act${lastAct ? '' : ' is-idle'}">${escapeHtml(lastAct || '—')}</div>`;
      }

      div.innerHTML = `
        <div class="opp-top-line">
          <span class="opp-name">${escapeHtml(seat.name)}</span>
          ${badge}
        </div>
        <div class="opp-stats-line">${statusSummary}</div>
        ${actHtml}
      `;
      el.opponentsBar.appendChild(div);
    }

    // 3. Determine Active Joker Target Moves (when player tapped a Joker in hand)
    const jokerTargetsMap = {};     // 'S8' -> moveObj
    const jokerPartnerSlots = {};   // 'S9' -> moveObj (in set mode)
    const setPartnerCardsMap = {};  // 'S9' -> moveObj (for hand highlight in set mode)

    if (isMyTurn && state.selectedJokerId) {
      view.legalMoves.forEach((m) => {
        if (m.type === 'joker_single' || m.type === 'joker_cont') {
          jokerTargetsMap[`${m.suit}${m.rank}`] = m;
        } else if (m.type === 'joker_set') {
          jokerTargetsMap[`${m.suit}${m.jokerRank}`] = m;
          jokerPartnerSlots[`${m.suit}${m.cardRank}`] = m;
          if (!setPartnerCardsMap[m.card]) {
            setPartnerCardsMap[m.card] = m;
          }
        }
      });
    }

    // 4. Render 4 Suits x 13 Ranks Board Grid
    renderBoardGrid(view, isMyTurn, jokerTargetsMap, jokerPartnerSlots);

    // 5. My status, smart one-line guide & action buttons
    const me = view.seats[view.mySeatIdx];
    el.mySeatName.textContent = view.isSpectator ? '観戦中' : me.name;
    el.myPtsBadge.textContent = `${me.totalPts}pt`;
    if (me.status === 2) {
      el.myPassDots.textContent = '脱落（ドボン）';
    } else if (me.status === 1) {
      el.myPassDots.textContent = `${me.rankOrder}位 上がり！`;
    } else {
      el.myPassDots.innerHTML = passPipsHtml(me.passesRemaining, rules.maxPasses);
    }
    el.myPassDots.classList.toggle('is-danger', me.status === 0 && rules.maxPasses > 0 && me.passesRemaining === 0);

    const playableCount = isMyTurn
      ? view.legalMoves.filter((m) => m.type !== 'pass' && m.type !== 'end_turn').length
      : 0;
    const passMove = isMyTurn ? view.legalMoves.find((m) => m.type === 'pass') : null;
    const noPlayable = isMyTurn && playableCount === 0 && !view.playedJokerInTurn;

    let guide = '';
    let guideCls = 'smart-guide';
    if (view.phase === 'res') {
      guide = '🏁 対局終了';
    } else if (view.isSpectator) {
      guide = '👀 観戦中です';
    } else if (me.status === 2) {
      guide = '💥 脱落しました。結果を待っています';
    } else if (me.status === 1) {
      guide = '🎉 上がり！他の対局者を待っています';
    } else if (isMyTurn) {
      if (state.selectedJokerId) {
        guideCls += ' is-joker-mode';
        guide = rules.jokerMode === 1
          ? '🃏 紫に光るマスかカードをタップしてセット配置'
          : '🃏 紫に光るマスをタップしてジョーカー配置';
      } else if (view.playedJokerInTurn) {
        guideCls += ' is-my-turn';
        guide = playableCount > 0
          ? '✨ 続けて光るカードを出すか「ターン終了」'
          : '✨ 出せるカードがないので「ターン終了」を押してください';
      } else if (noPlayable) {
        guideCls += ' is-warn';
        guide = passMove && passMove.willBust
          ? '⚠️ 出せるカードがありません → パスすると脱落（ドボン）'
          : '⚠️ 出せるカードがありません → パスを押してください';
      } else {
        guideCls += ' is-my-turn';
        guide = '✨ 光るカードか盤面の光るマスをタップ';
      }
    } else {
      const curSeat = view.seats[view.currentSeat];
      guide = curSeat ? `⏳ ${curSeat.name} の番です…` : '⏳ 進行中…';
    }
    el.turnPrompt.className = guideCls;
    el.turnPrompt.textContent = guide;

    el.btnCancelJoker.classList.toggle('is-hidden', !(isMyTurn && state.selectedJokerId));
    const canEndTurn = isMyTurn && view.legalMoves.some((m) => m.type === 'end_turn');
    el.btnEndTurn.classList.toggle('is-hidden', !canEndTurn);

    el.btnPass.classList.toggle('is-hidden', canEndTurn);
    el.btnPass.disabled = !passMove;
    el.btnPass.classList.toggle('is-urgent', !!(passMove && noPlayable));
    el.btnPass.classList.toggle('is-dobon-warn', !!(passMove && passMove.willBust && !noPlayable));
    el.btnPass.textContent = passMove && passMove.willBust ? 'パス(脱落)' : 'パス';

    // 6. Render My Overlapping Hand
    renderHand(view, isMyTurn, setPartnerCardsMap);
  }

  function renderBoardGrid(view, isMyTurn, jokerTargetsMap, jokerPartnerSlots) {
    const frag = document.createDocumentFragment();
    const lastSet = new Set(view.lastPlayedSlots || []);
    const prevBoard = state.renderedBoard;
    const nextBoardSnapshot = {};

    // Cells the player can fill right now by tapping the board directly (normal card plays / Joker reclaim)
    const myCardMoves = {};
    if (isMyTurn && !state.selectedJokerId) {
      view.legalMoves.forEach((m) => {
        if (m.type === 'card') myCardMoves[`${m.suit}${m.rank}`] = m;
      });
    }

    // Row 0: Corner + 13 Rank Column Headers (A..K)
    const corner = document.createElement('div');
    corner.className = 'board-corner';
    corner.textContent = view.rules.akMode === 1 ? '⇄' : view.rules.akMode === 2 ? '⇥' : '◆';
    frag.appendChild(corner);

    for (let r = 1; r <= 13; r++) {
      const colHead = document.createElement('div');
      colHead.className = 'board-col-head' + (r === view.centerRank ? ' is-origin' : '');
      colHead.textContent = Engine.RANK_LABELS[r];
      frag.appendChild(colHead);
    }

    // Rows 1..4: Each Suit (S, H, D, C) x 13 Slots
    Engine.SUITS.forEach((suit) => {
      const sHead = document.createElement('div');
      sHead.className = `board-suit-head suit-${suit.toLowerCase()}`;
      const tDir = view.tunnelDir[suit] || 0;
      const lockBadge = view.rules.akMode === 2 && tDir !== 0
        ? `<span class="suit-tunnel-lock" title="トンネル通過済み">${tDir === -1 ? '◂' : '▸'}</span>`
        : '';
      sHead.innerHTML = `<span>${Engine.SUIT_SYMBOLS[suit]}</span>${lockBadge}`;
      frag.appendChild(sHead);

      for (let r = 1; r <= 13; r++) {
        const key = `${suit}${r}`;
        const cellVal = view.board[suit][r];
        const isOriginCol = r === view.centerRank;
        const isOpenSlot = cellVal === '0' && !!view.openSlotsMap[key];
        const jkTargetMove = jokerTargetsMap[key] || null;
        const jkPartnerMove = jokerPartnerSlots[key] || null;
        const myCardMove = myCardMoves[key] || null;

        const slot = document.createElement('div');
        let cls = `board-slot suit-${suit.toLowerCase()}`;
        if (isOriginCol) cls += ' is-origin-col';
        if (cellVal === '1') cls += ' has-real';
        else if (cellVal === 'JK1' || cellVal === 'JK2') cls += ' has-joker';
        else if (isOpenSlot) cls += ' is-playable-slot';

        if (jkTargetMove) cls += ' is-joker-target';
        else if (jkPartnerMove) cls += ' is-joker-partner-slot';
        else if (myCardMove) cls += ' is-my-playable';

        // Placement animation only for cells newly filled since the last render
        const justPlaced = cellVal !== '0' &&
          (prevBoard ? prevBoard[key] !== cellVal : lastSet.has(key));
        if (justPlaced) cls += ' is-just-played';
        nextBoardSnapshot[key] = cellVal;
        slot.className = cls;

        if (cellVal === '1') {
          slot.innerHTML = `
            <span class="slot-rank">${Engine.RANK_LABELS[r]}</span>
            <span class="slot-suit">${Engine.SUIT_SYMBOLS[suit]}</span>
          `;
        } else if (cellVal === 'JK1' || cellVal === 'JK2') {
          slot.innerHTML = `
            <span class="slot-rank">JK★</span>
            <span class="slot-suit">${Engine.RANK_LABELS[r]}</span>
          `;
        } else {
          slot.innerHTML = `<span class="slot-ghost">${Engine.RANK_LABELS[r]}</span>`;
        }

        // Tap a glowing board slot directly: place the Joker (purple) or play the matching card (gold)
        if (isMyTurn && (jkTargetMove || jkPartnerMove)) {
          slot.addEventListener('click', () => {
            dispatchMove(jkTargetMove || jkPartnerMove);
          });
        } else if (isMyTurn && myCardMove) {
          slot.addEventListener('click', () => {
            dispatchMove(myCardMove);
          });
        }

        frag.appendChild(slot);
      }
    });

    state.renderedBoard = nextBoardSnapshot;
    el.boardGrid.innerHTML = '';
    el.boardGrid.appendChild(frag);
  }

  /* ==================== Render Overlapping Hand (Zero Horizontal Scroll!) ==================== */

  function renderHand(view, isMyTurn, setPartnerCardsMap) {
    el.handContainer.innerHTML = '';
    const hand = view.myHand || [];

    if (view.isSpectator) {
      el.handContainer.innerHTML = `<div class="hand-empty-msg">現在4人対局中のため観戦モードです</div>`;
      return;
    }

    const me = view.seats[view.mySeatIdx];
    if (hand.length === 0) {
      const msg = me.status === 2
        ? '💥 パス上限超過により脱落（ドボン）'
        : `🎉 ${me.rankOrder || ''}位 上がり！他の対局者を待っています`;
      el.handContainer.innerHTML = `<div class="hand-empty-msg">${msg}</div>`;
      return;
    }

    const hasAnyJokerLegalMove = isMyTurn && view.legalMoves.some(
      (m) => m.type === 'joker_single' || m.type === 'joker_cont' || m.type === 'joker_set'
    );

    hand.forEach((cardId, idx) => {
      const parsed = Engine.parseCard(cardId);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.card = cardId;
      btn.style.zIndex = String(10 + idx);

      let cls = 'hand-card';
      if (parsed.isJoker) {
        cls += ' is-joker';
      } else {
        cls += ` suit-${parsed.suit.toLowerCase()}`;
      }

      const normalMove = isMyTurn ? view.legalMoves.find((m) => m.type === 'card' && m.card === cardId) : null;
      const isJokerPlayable = parsed.isJoker && hasAnyJokerLegalMove;
      const isSelectedJk = state.selectedJokerId === cardId;
      const setPartnerMove = setPartnerCardsMap[cardId] || null;

      if (!isMyTurn) {
        cls += ' is-waiting';
      } else if (state.selectedJokerId) {
        if (isSelectedJk) {
          cls += ' is-selected';
        } else if (setPartnerMove) {
          cls += ' is-set-partner';
        } else {
          cls += ' is-dimmed';
        }
      } else if (normalMove || isJokerPlayable) {
        cls += ' is-playable';
      } else {
        cls += ' is-dimmed';
      }

      btn.className = cls;

      // Top-left vertical Rank + Suit index so heavy card overlap stays 100% readable!
      const tlRank = parsed.isJoker ? 'JK' : Engine.RANK_LABELS[parsed.rank];
      const tlSuit = parsed.isJoker ? '★' : Engine.SUIT_SYMBOLS[parsed.suit];
      const centerPip = parsed.isJoker ? '🃏' : Engine.SUIT_SYMBOLS[parsed.suit];

      btn.innerHTML = `
        <span class="card-corner-tl">
          <span class="card-corner-rank">${tlRank}</span>
          <span class="card-corner-suit">${tlSuit}</span>
        </span>
        <span class="card-center-pip">${centerPip}</span>
      `;

      btn.addEventListener('click', () => {
        if (!isMyTurn) return;

        if (parsed.isJoker) {
          if (!isJokerPlayable) {
            if (view.rules.jokerFinish === 0 && hand.length === 1) {
              showToast('最後の1枚をジョーカーで上がることはできません', 'warn');
            } else if (view.rules.jokerMode === 1) {
              showToast('セット出しできる1つ先のカードが手札にありません', 'warn');
            }
            return;
          }
          Audio.playTap();
          state.selectedJokerId = state.selectedJokerId === cardId ? null : cardId;
          renderGameScreen();
          return;
        }

        if (state.selectedJokerId && setPartnerMove) {
          dispatchMove(setPartnerMove);
          return;
        }

        if (state.selectedJokerId) {
          // Tapping another card cancels joker selection if that card is playable
          state.selectedJokerId = null;
          if (normalMove) {
            dispatchMove(normalMove);
          } else {
            renderGameScreen();
          }
          return;
        }

        if (normalMove) {
          dispatchMove(normalMove);
        }
      });

      el.handContainer.appendChild(btn);
    });

    recalculateHandOverlap();
  }

  function recalculateHandOverlap() {
    const cards = Array.from(el.handContainer.querySelectorAll('.hand-card'));
    const n = cards.length;
    if (n === 0) return;

    cards[0].style.marginLeft = '0px';
    if (n === 1) return;

    const containerWidth = el.handContainer.clientWidth || 360;
    const cardWidth = cards[0].offsetWidth || 58;
    const maxGap = 4;

    if (n * cardWidth + (n - 1) * maxGap <= containerWidth - 4) {
      for (let i = 1; i < n; i++) {
        cards[i].style.marginLeft = `${maxGap}px`;
      }
      return;
    }

    // Negative margin-left so ALL N cards fit inside containerWidth with zero horizontal overflow!
    const step = Math.floor((containerWidth - cardWidth - 4) / (n - 1));
    const negMargin = step - cardWidth;
    for (let i = 1; i < n; i++) {
      cards[i].style.marginLeft = `${negMargin}px`;
    }
  }

  function bindHandResizeObserver() {
    if ('ResizeObserver' in window) {
      const ro = new ResizeObserver(() => {
        recalculateHandOverlap();
      });
      ro.observe(el.handContainer);
    }
    window.addEventListener('resize', () => recalculateHandOverlap());
    window.addEventListener('orientationchange', () => {
      setTimeout(recalculateHandOverlap, 120);
    });
  }

  /* ==================== Render Result Modal ==================== */

  function renderResultModal() {
    const view = state.view;
    if (!view || view.phase !== 'res') return;

    el.resultRoundLabel.textContent = `ROUND ${view.roundNum} RESULT`;

    const sortedSeats = view.seats
      .map((s, idx) => ({ ...s, seatIdx: idx }))
      .sort((a, b) => (a.rankOrder || 4) - (b.rankOrder || 4));

    const medals = { 1: '🥇 1位', 2: '🥈 2位', 3: '🥉 3位', 4: '4位' };
    el.resultRankings.innerHTML = sortedSeats
      .map((s) => {
        const isMe = !view.isSpectator && s.seatIdx === view.mySeatIdx;
        const ptsSign = s.roundPts >= 0 ? `+${s.roundPts}` : `${s.roundPts}`;
        const stateBadge = s.status === 2
          ? `<span class="result-state-tag is-bust">ドボン</span>`
          : `<span class="result-state-tag">上がり</span>`;

        return `
          <div class="result-row rank-${s.rankOrder}">
            <div class="result-row-left">
              <span class="result-medal">${medals[s.rankOrder] || `${s.rankOrder}位`}</span>
              <span class="result-player-name">${escapeHtml(s.name)}${isMe ? ' (あなた)' : ''}</span>
              ${stateBadge}
            </div>
            <div class="result-pts-col">
              <div class="result-round-pts">${ptsSign} pt</div>
              <div class="result-total-pts">通算 ${s.totalPts} pt</div>
            </div>
          </div>
        `;
      })
      .join('');

    // Linked Center Origin Display / Picker
    const rules = view.rules;
    if (rules.centerMode === 2) {
      el.resultOriginBox.classList.remove('is-hidden');
      if (rules.centerSub === 0) {
        // 前回1位の上がり札
        el.resultOriginLabel.textContent = `次戦の起点：1位の上がり札「${Engine.RANK_LABELS[view.lastWinnerRank]}」`;
        el.resultOriginPicker.classList.add('is-hidden');
      } else {
        // 前回最下位が選択
        const loserSeatObj = view.seats[view.loserSeat];
        const amILoser = !view.isSpectator && view.loserSeat === view.mySeatIdx;
        el.resultOriginPicker.classList.remove('is-hidden');

        if (amILoser) {
          el.resultOriginLabel.textContent = `あなたが最下位のため次戦の起点を選択できます（現在: ${Engine.RANK_LABELS[view.nextCenterChoice]}）`;
        } else if (loserSeatObj && loserSeatObj.isCpu) {
          el.resultOriginLabel.textContent = `最下位（${loserSeatObj.name}）が次戦の起点「${Engine.RANK_LABELS[view.nextCenterChoice]}」を選択しました`;
        } else {
          el.resultOriginLabel.textContent = `最下位（${loserSeatObj ? loserSeatObj.name : '4位'}）が次戦の起点を選択中...（現在: ${Engine.RANK_LABELS[view.nextCenterChoice]}）`;
        }

        el.resultOriginPicker.querySelectorAll('button[data-rank]').forEach((btn) => {
          const r = parseInt(btn.dataset.rank, 10);
          btn.classList.toggle('is-selected', r === view.nextCenterChoice);
          btn.disabled = !amILoser;
        });
      }
    } else {
      el.resultOriginBox.classList.add('is-hidden');
    }

    el.btnNextRound.textContent = view.isHost ? '次の試合へ（連戦）' : 'ホストの次戦開始待ち...';
    el.btnNextRound.disabled = !view.isHost;
    el.btnBackLobby.disabled = !view.isHost;

    el.modalResult.classList.remove('is-hidden');
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  document.addEventListener('DOMContentLoaded', init);
})();
