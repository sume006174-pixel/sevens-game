/**
 * ROYAL SEVENS — Custom Sevens Game Engine, 5-Level CPU AI & Compact (<1KB) Serializer
 */
(function () {
  const SUITS = ['S', 'H', 'D', 'C'];
  const SUIT_SYMBOLS = { S: '♠', H: '♥', D: '♦', C: '♣' };
  const SUIT_ORDER = { S: 0, H: 1, D: 2, C: 3 };
  const RANK_LABELS = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

  const CPU_LEVEL_INFO = {
    1: { name: '入門', desc: 'Lv.1 入門：出せるカードからランダムにプレイします' },
    2: { name: '初級', desc: 'Lv.2 初級：手札が多いスートを少し優先し、ジョーカーは温存気味に動きます' },
    3: { name: 'スタンダード', desc: 'Lv.3 スタンダード：自分が持つ端カードを意識して列を伸ばし、不要な開放を避けます' },
    4: { name: 'エキスパート', desc: 'Lv.4 エキスパート：高度な止め戦略と、戦略パス（ON時）を活用して相手を妨害します' },
    5: { name: 'マスター', desc: 'Lv.5 マスター：他プレイヤーのパス履歴から詰まりを推測し、ジョーカーやAKリンク／トンネルも最適運用します' }
  };

  function defaultRules() {
    return {
      maxPasses: 3,        // 0 | 1 | 2 | 3
      strategicPass: 0,    // 0: なし, 1: あり
      akMode: 0,           // 0: なし, 1: AKリンク, 2: トンネル
      jokerCount: 1,       // 0 | 1 | 2
      jokerMode: 0,        // 0: 単体, 1: セット, 2: 連続可
      jokerRecycle: 1,     // 1: あり, 0: なし
      jokerFinish: 0,      // 0: 禁止, 1: 許可
      centerMode: 0,       // 0: 7固定, 1: 自由指定, 2: 前回結果連動
      centerSub: 0,        // 0: 前回1位の上がり札, 1: 前回最下位が選択
      customCenter: 7,     // 1..13
      bulkCpuLv: 3         // 1..5
    };
  }

  function isJokerCard(cardId) {
    return cardId === 'JK1' || cardId === 'JK2';
  }

  function parseCard(cardId) {
    if (isJokerCard(cardId)) {
      return { isJoker: true, id: cardId, suit: 'J', rank: 14 };
    }
    const suit = cardId.charAt(0);
    const rank = parseInt(cardId.slice(1), 10);
    return { isJoker: false, id: cardId, suit, rank };
  }

  function formatCardLabel(cardId) {
    if (isJokerCard(cardId)) return 'JK★';
    const p = parseCard(cardId);
    return `${SUIT_SYMBOLS[p.suit]}${RANK_LABELS[p.rank]}`;
  }

  function sortHand(hand) {
    return [...hand].sort((a, b) => {
      const pa = parseCard(a);
      const pb = parseCard(b);
      if (pa.isJoker && pb.isJoker) return a.localeCompare(b);
      if (pa.isJoker) return 1;
      if (pb.isJoker) return -1;
      if (SUIT_ORDER[pa.suit] !== SUIT_ORDER[pb.suit]) {
        return SUIT_ORDER[pa.suit] - SUIT_ORDER[pb.suit];
      }
      return pa.rank - pb.rank;
    });
  }

  function prevRank(r) {
    return r === 1 ? 13 : r - 1;
  }

  function nextRank(r) {
    return r === 13 ? 1 : r + 1;
  }

  function createEmptyBoard() {
    const b = {};
    SUITS.forEach((s) => {
      b[s] = new Array(14).fill('0');
    });
    return b;
  }

  function createInitialTableState(hostId, hostName, hostCreatedAt) {
    const rules = defaultRules();
    const seats = [
      {
        clientId: hostId,
        name: hostName || 'プレイヤー1',
        isCpu: false,
        cpuLv: rules.bulkCpuLv,
        passesUsed: 0,
        status: 0, // 0: active, 1: finished, 2: busted
        rankOrder: 0,
        totalPts: 0,
        roundPts: 0,
        lastAct: ''
      },
      createCpuSeat(1, rules.bulkCpuLv),
      createCpuSeat(2, rules.bulkCpuLv),
      createCpuSeat(3, rules.bulkCpuLv)
    ];

    return {
      gameId: 'g' + Math.random().toString(36).slice(2, 9),
      seq: 1,
      hostId,
      hostCreatedAt: hostCreatedAt || Date.now(),
      phase: 'lobby', // 'lobby' | 'play' | 'res'
      roundNum: 0,
      rules,
      seats,
      board: createEmptyBoard(),
      tunnelDir: { S: 0, H: 0, D: 0, C: 0 },
      hands: [[], [], [], []],
      passMasks: [
        { S: 0, H: 0, D: 0, C: 0 },
        { S: 0, H: 0, D: 0, C: 0 },
        { S: 0, H: 0, D: 0, C: 0 },
        { S: 0, H: 0, D: 0, C: 0 }
      ],
      currentSeat: 0,
      centerRank: 7,
      playedJokerInTurn: false,
      lastWinnerRank: 7,
      loserSeat: -1,
      nextCenterChoice: 7,
      lastPlayedSlots: [], // Array of 'S7' etc for animation highlight
      lastPlayedRankBySeat: [7, 7, 7, 7],
      finishCounter: 0,
      bustCounter: 0,
      eventToast: ''
    };
  }

  function createCpuSeat(seatIndex, lv) {
    const cpuNames = ['CPU アリス', 'CPU ベル', 'CPU クロエ', 'CPU ディーン'];
    return {
      clientId: `cpu_${seatIndex}`,
      name: cpuNames[seatIndex] || `CPU ${seatIndex + 1}`,
      isCpu: true,
      cpuLv: lv || 3,
      passesUsed: 0,
      status: 0,
      rankOrder: 0,
      totalPts: 0,
      roundPts: 0,
      lastAct: ''
    };
  }

  function resolveNextCenterRank(state) {
    const r = state.rules;
    if (r.centerMode === 0) return 7;
    if (r.centerMode === 1) return clampRank(r.customCenter);
    // centerMode === 2: 前回結果連動
    if (state.roundNum === 0) return 7;
    if (r.centerSub === 0) {
      return clampRank(state.lastWinnerRank || 7);
    }
    return clampRank(state.nextCenterChoice || 7);
  }

  function clampRank(n) {
    const v = parseInt(n, 10);
    if (isNaN(v) || v < 1 || v > 13) return 7;
    return v;
  }

  function buildShuffledDeck(jokerCount) {
    const deck = [];
    for (const s of SUITS) {
      for (let r = 1; r <= 13; r++) {
        deck.push(`${s}${r}`);
      }
    }
    if (jokerCount >= 1) deck.push('JK1');
    if (jokerCount >= 2) deck.push('JK2');

    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = deck[i];
      deck[i] = deck[j];
      deck[j] = tmp;
    }
    return deck;
  }

  function startNewRound(state) {
    const center = resolveNextCenterRank(state);
    state.roundNum = (state.roundNum || 0) + 1;
    state.phase = 'play';
    state.centerRank = center;
    state.board = createEmptyBoard();
    state.tunnelDir = { S: 0, H: 0, D: 0, C: 0 };
    state.playedJokerInTurn = false;
    state.finishCounter = 0;
    state.bustCounter = 0;
    state.lastPlayedSlots = [];
    state.passMasks = [
      { S: 0, H: 0, D: 0, C: 0 },
      { S: 0, H: 0, D: 0, C: 0 },
      { S: 0, H: 0, D: 0, C: 0 },
      { S: 0, H: 0, D: 0, C: 0 }
    ];

    const deck = buildShuffledDeck(state.rules.jokerCount);
    const hands = [[], [], [], []];
    const dealOffset = Math.floor(Math.random() * 4);
    deck.forEach((card, idx) => {
      hands[(dealOffset + idx) % 4].push(card);
    });

    let spadeOriginHolder = 0;
    const spadeOriginCard = `S${center}`;
    for (let i = 0; i < 4; i++) {
      if (hands[i].includes(spadeOriginCard)) {
        spadeOriginHolder = i;
      }
      // Remove all 4 origin cards from hands and place onto board
      hands[i] = hands[i].filter((c) => {
        if (isJokerCard(c)) return true;
        const p = parseCard(c);
        if (p.rank === center) {
          state.board[p.suit][center] = '1';
          state.lastPlayedSlots.push(c);
          return false;
        }
        return true;
      });
      hands[i] = sortHand(hands[i]);
    }

    state.hands = hands;
    state.seats.forEach((seat, idx) => {
      seat.passesUsed = 0;
      seat.status = 0;
      seat.rankOrder = 0;
      seat.roundPts = 0;
      seat.lastAct = idx === spadeOriginHolder ? `起点${SUIT_SYMBOLS.S}${RANK_LABELS[center]}` : '';
      state.lastPlayedRankBySeat[idx] = center;
    });

    state.currentSeat = spadeOriginHolder;
    state.eventToast = `第${state.roundNum}戦 開始！起点は「${RANK_LABELS[center]}」`;
    state.seq++;
    return state;
  }

  /**
   * Computes playable empty openings for a given suit from centerRank.
   * Handles standard linear, AK Link (bi-directional wrap), and Tunnel (one-way lock on wrap).
   */
  function getSuitOpenings(state, suit) {
    const c = state.centerRank;
    const akMode = state.rules.akMode; // 0: none, 1: link, 2: tunnel
    const tDir = state.tunnelDir[suit] || 0; // 0: unlocked, -1: down only, 1: up only
    const row = state.board[suit];

    let downOpen = null;
    let upOpen = null;

    // Downward walk (-1 direction: c -> ... -> A -> K -> ...)
    if (akMode !== 2 || tDir <= 0) {
      let cur = c;
      let wrapped = false;
      for (let step = 1; step <= 12; step++) {
        if (akMode === 0 && cur === 1) break;
        if (akMode !== 0 && cur === 1) wrapped = true;
        const nxt = prevRank(cur);
        if (nxt === c) break;
        if (row[nxt] !== '0') {
          cur = nxt;
          continue;
        }
        // Found first empty slot in Down direction
        let nextStepRank = null;
        let nextStepWrapped = wrapped;
        if (akMode === 0) {
          if (nxt > 1) nextStepRank = nxt - 1;
        } else {
          if (nxt === 1) nextStepWrapped = true;
          const cand = prevRank(nxt);
          if (cand !== c) nextStepRank = cand;
        }
        downOpen = {
          suit,
          rank: nxt,
          dir: -1,
          wrapped,
          nextStepRank,
          nextStepWrapped
        };
        break;
      }
    }

    // Upward walk (+1 direction: c -> ... -> K -> A -> ...)
    if (akMode !== 2 || tDir >= 0) {
      let cur = c;
      let wrapped = false;
      for (let step = 1; step <= 12; step++) {
        if (akMode === 0 && cur === 13) break;
        if (akMode !== 0 && cur === 13) wrapped = true;
        const nxt = nextRank(cur);
        if (nxt === c) break;
        if (row[nxt] !== '0') {
          cur = nxt;
          continue;
        }
        let nextStepRank = null;
        let nextStepWrapped = wrapped;
        if (akMode === 0) {
          if (nxt < 13) nextStepRank = nxt + 1;
        } else {
          if (nxt === 13) nextStepWrapped = true;
          const cand = nextRank(nxt);
          if (cand !== c) nextStepRank = cand;
        }
        upOpen = {
          suit,
          rank: nxt,
          dir: 1,
          wrapped,
          nextStepRank,
          nextStepWrapped
        };
        break;
      }
    }

    const list = [];
    if (downOpen && upOpen && downOpen.rank === upOpen.rank) {
      // Same single remaining empty slot in suit: prefer non-wrapping opening
      list.push(!downOpen.wrapped ? downOpen : upOpen);
    } else {
      if (downOpen) list.push(downOpen);
      if (upOpen) list.push(upOpen);
    }
    return list;
  }

  function getAllOpenSlots(state) {
    const map = {};
    for (const s of SUITS) {
      const ops = getSuitOpenings(state, s);
      for (const op of ops) {
        const key = `${s}${op.rank}`;
        if (!map[key] || (map[key].wrapped && !op.wrapped)) {
          map[key] = op;
        }
      }
    }
    return map;
  }

  function getLegalMoves(state, seatIdx) {
    if (state.phase !== 'play' || state.currentSeat !== seatIdx) return [];
    const seat = state.seats[seatIdx];
    if (!seat || seat.status !== 0) return [];

    const hand = state.hands[seatIdx] || [];
    const rules = state.rules;
    const openMap = getAllOpenSlots(state);
    const moves = [];

    // 1. Normal card plays
    for (const cardId of hand) {
      if (isJokerCard(cardId)) continue;
      const p = parseCard(cardId);
      const cell = state.board[p.suit][p.rank];
      if (cell === 'JK1' || cell === 'JK2') {
        moves.push({
          type: 'card',
          card: cardId,
          suit: p.suit,
          rank: p.rank,
          wrapsDir: 0,
          reclaimsJoker: true
        });
      } else if (cell === '0' && openMap[cardId]) {
        const op = openMap[cardId];
        moves.push({
          type: 'card',
          card: cardId,
          suit: p.suit,
          rank: p.rank,
          wrapsDir: op.wrapped ? op.dir : 0,
          reclaimsJoker: false
        });
      }
    }

    // 2. Joker plays
    const jokers = hand.filter(isJokerCard);
    if (jokers.length > 0) {
      const jkCard = jokers[0];
      const forbidLoneJokerFinish = rules.jokerFinish === 0 && hand.length === 1;

      if (rules.jokerMode === 0 && !forbidLoneJokerFinish) {
        // 単体
        Object.values(openMap).forEach((op) => {
          moves.push({
            type: 'joker_single',
            jokerCard: jkCard,
            suit: op.suit,
            rank: op.rank,
            wrapsDir: op.wrapped ? op.dir : 0
          });
        });
      } else if (rules.jokerMode === 1 && hand.length >= 2) {
        // セット: 1つ飛ばした先の手札と2枚同時出し
        for (const s of SUITS) {
          const ops = getSuitOpenings(state, s);
          for (const op of ops) {
            const r2 = op.nextStepRank;
            if (!r2) continue;
            const r2Cell = state.board[s][r2];
            if (r2Cell !== '0' && r2Cell !== 'JK1' && r2Cell !== 'JK2') continue;
            const partnerCard = `${s}${r2}`;
            if (hand.includes(partnerCard)) {
              const wraps = (op.wrapped || op.nextStepWrapped) ? op.dir : 0;
              moves.push({
                type: 'joker_set',
                jokerCard: jkCard,
                card: partnerCard,
                suit: s,
                jokerRank: op.rank,
                cardRank: r2,
                wrapsDir: wraps,
                reclaimsJoker: r2Cell === 'JK1' || r2Cell === 'JK2'
              });
            }
          }
        }
      } else if (rules.jokerMode === 2 && !forbidLoneJokerFinish) {
        // 連続可
        Object.values(openMap).forEach((op) => {
          moves.push({
            type: 'joker_cont',
            jokerCard: jkCard,
            suit: op.suit,
            rank: op.rank,
            wrapsDir: op.wrapped ? op.dir : 0
          });
        });
      }
    }

    // 3. End turn (after continuous joker placement) or Pass
    if (state.playedJokerInTurn) {
      moves.push({ type: 'end_turn' });
    } else {
      const hasPlayableAction = moves.length > 0;
      if (!hasPlayableAction || rules.strategicPass === 1) {
        moves.push({
          type: 'pass',
          willBust: seat.passesUsed + 1 > rules.maxPasses,
          isStrategic: hasPlayableAction
        });
      }
    }

    return moves;
  }

  function applyMove(state, seatIdx, move) {
    if (state.phase !== 'play' || state.currentSeat !== seatIdx) return false;
    const legal = getLegalMoves(state, seatIdx);
    const matched = legal.find((m) => isSameMove(m, move));
    if (!matched) return false;

    const seat = state.seats[seatIdx];
    let hand = state.hands[seatIdx];
    const rules = state.rules;
    state.eventToast = '';

    if (matched.type === 'card') {
      const prevCell = state.board[matched.suit][matched.rank];
      hand = hand.filter((c) => c !== matched.card);
      state.board[matched.suit][matched.rank] = '1';
      state.lastPlayedSlots = [matched.card];
      state.lastPlayedRankBySeat[seatIdx] = matched.rank;

      if (rules.akMode === 2 && matched.wrapsDir !== 0 && state.tunnelDir[matched.suit] === 0) {
        state.tunnelDir[matched.suit] = matched.wrapsDir;
        state.eventToast = `${SUIT_SYMBOLS[matched.suit]} トンネル開通！一方通行ロック`;
      }

      if ((prevCell === 'JK1' || prevCell === 'JK2') && rules.jokerRecycle === 1) {
        hand.push(prevCell);
        seat.lastAct = `${formatCardLabel(matched.card)} (JK回収)`;
        state.eventToast = `${seat.name}が${formatCardLabel(matched.card)}でジョーカー回収！`;
      } else {
        seat.lastAct = formatCardLabel(matched.card);
      }

      state.hands[seatIdx] = sortHand(hand);
      state.playedJokerInTurn = false;
      checkSeatFinishAndAdvance(state, seatIdx);

    } else if (matched.type === 'joker_single' || matched.type === 'joker_cont') {
      hand = hand.filter((c) => c !== matched.jokerCard);
      state.board[matched.suit][matched.rank] = matched.jokerCard;
      state.lastPlayedSlots = [`${matched.suit}${matched.rank}`];
      state.lastPlayedRankBySeat[seatIdx] = matched.rank;
      seat.lastAct = `🃏→${SUIT_SYMBOLS[matched.suit]}${RANK_LABELS[matched.rank]}`;

      if (rules.akMode === 2 && matched.wrapsDir !== 0 && state.tunnelDir[matched.suit] === 0) {
        state.tunnelDir[matched.suit] = matched.wrapsDir;
        state.eventToast = `${SUIT_SYMBOLS[matched.suit]} トンネル開通！一方通行ロック`;
      }

      state.hands[seatIdx] = sortHand(hand);

      if (hand.length === 0) {
        state.playedJokerInTurn = false;
        checkSeatFinishAndAdvance(state, seatIdx);
      } else if (matched.type === 'joker_cont') {
        state.playedJokerInTurn = true;
        // Stay on same seat for continuous follow-up!
      } else {
        state.playedJokerInTurn = false;
        advanceTurn(state);
      }

    } else if (matched.type === 'joker_set') {
      const prevPartnerCell = state.board[matched.suit][matched.cardRank];
      hand = hand.filter((c) => c !== matched.jokerCard && c !== matched.card);
      state.board[matched.suit][matched.jokerRank] = matched.jokerCard;
      state.board[matched.suit][matched.cardRank] = '1';
      state.lastPlayedSlots = [
        `${matched.suit}${matched.jokerRank}`,
        `${matched.suit}${matched.cardRank}`
      ];
      state.lastPlayedRankBySeat[seatIdx] = matched.cardRank;

      if (rules.akMode === 2 && matched.wrapsDir !== 0 && state.tunnelDir[matched.suit] === 0) {
        state.tunnelDir[matched.suit] = matched.wrapsDir;
        state.eventToast = `${SUIT_SYMBOLS[matched.suit]} トンネル開通！一方通行ロック`;
      }

      if ((prevPartnerCell === 'JK1' || prevPartnerCell === 'JK2') && rules.jokerRecycle === 1) {
        hand.push(prevPartnerCell);
        seat.lastAct = `🃏+${formatCardLabel(matched.card)}(回収)`;
      } else {
        seat.lastAct = `🃏+${formatCardLabel(matched.card)}`;
      }

      state.hands[seatIdx] = sortHand(hand);
      state.playedJokerInTurn = false;
      checkSeatFinishAndAdvance(state, seatIdx);

    } else if (matched.type === 'end_turn') {
      state.playedJokerInTurn = false;
      advanceTurn(state);

    } else if (matched.type === 'pass') {
      // Record open slots into passMasks for CPU Lv.5 inference
      const openMap = getAllOpenSlots(state);
      Object.values(openMap).forEach((op) => {
        state.passMasks[seatIdx][op.suit] |= (1 << op.rank);
      });

      seat.passesUsed++;
      state.playedJokerInTurn = false;

      if (seat.passesUsed > rules.maxPasses) {
        // Elimination (ドボン): place all remaining normal cards onto board
        seat.status = 2;
        state.bustCounter++;
        seat.rankOrder = 5 - state.bustCounter; // 1st bust -> 4th, 2nd bust -> 3rd, 3rd bust -> 2nd
        seat.lastAct = 'ドボン💥';

        const revealed = [];
        for (const c of hand) {
          if (!isJokerCard(c)) {
            const p = parseCard(c);
            state.board[p.suit][p.rank] = '1';
            revealed.push(c);
          }
        }
        state.hands[seatIdx] = [];
        state.lastPlayedSlots = revealed;
        state.eventToast = `${seat.name}がパス上限超過で脱落（ドボン）！`;

        if (!checkRoundCompletion(state)) {
          advanceTurn(state);
        }
      } else {
        const rem = rules.maxPasses - seat.passesUsed;
        seat.lastAct = `パス (残${rem})`;
        state.lastPlayedSlots = [];
        advanceTurn(state);
      }
    }

    state.seq++;
    return true;
  }

  function isSameMove(a, b) {
    if (!a || !b || a.type !== b.type) return false;
    if (a.type === 'card') return a.card === b.card;
    if (a.type === 'joker_single' || a.type === 'joker_cont') {
      return a.suit === b.suit && a.rank === b.rank;
    }
    if (a.type === 'joker_set') {
      return a.suit === b.suit && a.jokerRank === b.jokerRank && a.cardRank === b.cardRank;
    }
    return true; // pass, end_turn
  }

  function checkSeatFinishAndAdvance(state, seatIdx) {
    const seat = state.seats[seatIdx];
    if (state.hands[seatIdx].length === 0) {
      seat.status = 1;
      state.finishCounter++;
      seat.rankOrder = state.finishCounter;
      seat.lastAct = `${seat.rankOrder}位 上がり🎉`;
      state.eventToast = `${seat.name}が ${seat.rankOrder}位 上がり！`;
      if (checkRoundCompletion(state)) return;
    }
    advanceTurn(state);
  }

  function checkRoundCompletion(state) {
    const activeIndices = [];
    for (let i = 0; i < 4; i++) {
      if (state.seats[i].status === 0) activeIndices.push(i);
    }

    // Auto-clear anyone who somehow has 0 cards while active
    for (const idx of [...activeIndices]) {
      if (state.hands[idx].length === 0) {
        state.seats[idx].status = 1;
        state.finishCounter++;
        state.seats[idx].rankOrder = state.finishCounter;
        state.seats[idx].lastAct = `${state.seats[idx].rankOrder}位 上がり🎉`;
      }
    }

    const stillActive = [];
    for (let i = 0; i < 4; i++) {
      if (state.seats[i].status === 0) stillActive.push(i);
    }

    if (stillActive.length > 1) return false;

    if (stillActive.length === 1) {
      const lastIdx = stillActive[0];
      const usedRanks = new Set(state.seats.map((s) => s.rankOrder).filter((r) => r > 0));
      let remainingRank = 4;
      for (let r = 1; r <= 4; r++) {
        if (!usedRanks.has(r)) {
          remainingRank = r;
          break;
        }
      }
      state.seats[lastIdx].status = 1;
      state.seats[lastIdx].rankOrder = remainingRank;
      state.seats[lastIdx].lastAct = remainingRank === 1 ? '1位 勝利🎉' : `${remainingRank}位`;
    }

    finalizeRoundScores(state);
    return true;
  }

  function finalizeRoundScores(state) {
    const PTS_BY_RANK = { 1: 30, 2: 15, 3: 5, 4: 0 };
    let winnerIdx = 0;
    let loserIdx = 3;

    state.seats.forEach((seat, idx) => {
      const r = seat.rankOrder || 4;
      let pts = PTS_BY_RANK[r] !== undefined ? PTS_BY_RANK[r] : 0;
      if (seat.status === 2) pts -= 5; // Dobon penalty
      seat.roundPts = pts;
      seat.totalPts = (seat.totalPts || 0) + pts;
      if (r === 1) winnerIdx = idx;
      if (r === 4) loserIdx = idx;
    });

    state.lastWinnerRank = clampRank(state.lastPlayedRankBySeat[winnerIdx] || state.centerRank);
    state.loserSeat = loserIdx;

    if (state.rules.centerMode === 2 && state.rules.centerSub === 1) {
      if (state.seats[loserIdx].isCpu) {
        // CPU 4th-place picks a varied interesting rank (1..13)
        const candidates = [1, 3, 5, 7, 9, 11, 13];
        state.nextCenterChoice = candidates[Math.floor(Math.random() * candidates.length)];
      } else {
        state.nextCenterChoice = state.centerRank;
      }
    } else {
      state.nextCenterChoice = state.lastWinnerRank;
    }

    state.phase = 'res';
    state.playedJokerInTurn = false;
  }

  function advanceTurn(state) {
    for (let offset = 1; offset <= 4; offset++) {
      const nxt = (state.currentSeat + offset) % 4;
      if (state.seats[nxt].status === 0) {
        state.currentSeat = nxt;
        return;
      }
    }
    checkRoundCompletion(state);
  }

  /* ==========================================================================
     5-LEVEL CPU AI (Fair: Uses ONLY public board + own hand + public passMasks)
     ========================================================================== */

  function getRanksAlongDirection(state, suit, startRank, dir) {
    const c = state.centerRank;
    const akMode = state.rules.akMode;
    const ranks = [];
    let cur = startRank;
    for (let step = 0; step < 12; step++) {
      if (cur === c) break;
      ranks.push(cur);
      if (akMode === 0) {
        if (dir === -1 && cur === 1) break;
        if (dir === 1 && cur === 13) break;
        cur = cur + dir;
      } else {
        cur = dir === -1 ? prevRank(cur) : nextRank(cur);
      }
    }
    return ranks;
  }

  function chooseCpuMove(state, seatIdx) {
    const moves = getLegalMoves(state, seatIdx);
    if (moves.length === 0) return null;
    if (moves.length === 1) return moves[0];

    const lv = state.seats[seatIdx].cpuLv || 3;
    const hand = state.hands[seatIdx];
    const rules = state.rules;
    const nonPassMoves = moves.filter((m) => m.type !== 'pass' && m.type !== 'end_turn');
    const passMove = moves.find((m) => m.type === 'pass');
    const endTurnMove = moves.find((m) => m.type === 'end_turn');

    // If in continuous Joker follow-up state:
    if (state.playedJokerInTurn) {
      if (nonPassMoves.length === 0) return endTurnMove;
      // Avoid playing a second joker unnecessarily unless Lv.1
      const normalFollowUps = nonPassMoves.filter((m) => m.type === 'card');
      if (lv === 1) {
        return nonPassMoves[Math.floor(Math.random() * nonPassMoves.length)];
      }
      if (normalFollowUps.length === 0) {
        // Hold remaining joker unless only 2 cards left with jokerFinish forbidden
        return endTurnMove;
      }
      return pickBestScoredMove(state, seatIdx, normalFollowUps, lv).move;
    }

    // Lv.1 (入門): Random among playable card/joker moves
    if (lv === 1) {
      if (nonPassMoves.length > 0) {
        return nonPassMoves[Math.floor(Math.random() * nonPassMoves.length)];
      }
      return passMove || moves[0];
    }

    if (nonPassMoves.length === 0) {
      return passMove || moves[0];
    }

    const best = pickBestScoredMove(state, seatIdx, nonPassMoves, lv);

    // Lv.4 & Lv.5 Strategic Pass check (when strategicPass === 1)
    if (lv >= 4 && rules.strategicPass === 1 && passMove && !passMove.willBust) {
      const remPasses = rules.maxPasses - state.seats[seatIdx].passesUsed;
      const minOppCards = Math.min(
        ...state.seats
          .filter((s, idx) => idx !== seatIdx && s.status === 0)
          .map((s, idx) => state.hands[state.seats.indexOf(s)].length)
      );
      const threshold = lv === 5 ? -16 : -24;
      if (best.score < threshold && remPasses >= (minOppCards <= 3 ? 1 : 2)) {
        return passMove;
      }
    }

    return best.move;
  }

  function pickBestScoredMove(state, seatIdx, candidates, lv) {
    const hand = state.hands[seatIdx];
    const handSet = new Set(hand);
    const rules = state.rules;
    const jokersInHand = hand.filter(isJokerCard).length;
    const normalsInHand = hand.length - jokersInHand;

    // Count cards per suit in CPU's own hand
    const suitCounts = { S: 0, H: 0, D: 0, C: 0 };
    hand.forEach((c) => {
      if (!isJokerCard(c)) suitCounts[parseCard(c).suit]++;
    });

    // Opponent danger metrics for Lv.4 / Lv.5
    let oppNearWin = false;
    let oppNearBustCount = 0;
    state.seats.forEach((s, idx) => {
      if (idx === seatIdx || s.status !== 0) return;
      if (state.hands[idx].length <= 2) oppNearWin = true;
      if (rules.maxPasses - s.passesUsed === 0) oppNearBustCount++;
    });

    let bestMove = candidates[0];
    let bestScore = -1e9;

    for (const m of candidates) {
      let score = (Math.random() - 0.5) * 2.5; // subtle tie-breaking

      const isJokerMove = m.type === 'joker_single' || m.type === 'joker_cont' || m.type === 'joker_set';

      // Immediate winning move gets top priority!
      if (
        (m.type === 'card' && hand.length === 1 && !(m.reclaimsJoker && rules.jokerRecycle === 1)) ||
        (m.type === 'joker_set' && hand.length === 2 && !(m.reclaimsJoker && rules.jokerRecycle === 1)) ||
        ((m.type === 'joker_single' || m.type === 'joker_cont') && hand.length === 1 && rules.jokerFinish === 1)
      ) {
        return { move: m, score: 10000 };
      }

      // Prevent stranding a Joker when jokerFinish === 0 (forbid)!
      if (rules.jokerFinish === 0 && jokersInHand > 0) {
        if (!isJokerMove && normalsInHand <= jokersInHand) {
          // Playing our last normal card would leave ONLY Joker(s) in hand!
          score -= 500;
        }
        if (isJokerMove && normalsInHand <= jokersInHand + 1) {
          // Spending Joker right before running out of normal cards is super smart!
          score += 95;
        }
      }

      // Lv.2: Suit count priority + Joker conservation
      const suit = m.suit;
      score += suitCounts[suit] * 5;
      if (isJokerMove) {
        score -= lv === 2 ? 28 : 20;
      }
      if (m.reclaimsJoker && rules.jokerRecycle === 1) {
        // Reclaiming a Joker gives powerful flexibility unless jokerFinish === 0 and hand is tiny
        score += hand.length >= 3 ? 22 : -15;
      }

      if (lv >= 3) {
        // Determine direction & outer ranks unlocked by this move
        const targetRank = m.type === 'joker_set' ? m.cardRank : m.rank;
        const ops = getSuitOpenings(state, suit);
        const matchingOp = ops.find((o) => o.rank === (m.type === 'joker_set' ? m.jokerRank : m.rank));
        const dir = matchingOp ? matchingOp.dir : (targetRank < state.centerRank ? -1 : 1);

        const lineRanks = getRanksAlongDirection(state, suit, targetRank, dir);
        let myFurtherCards = 0;
        let myMaxDist = 0;
        let oppFurtherCards = 0;

        lineRanks.forEach((r, idx) => {
          if (idx === 0) return; // targetRank itself
          const cid = `${suit}${r}`;
          if (handSet.has(cid)) {
            myFurtherCards++;
            myMaxDist = Math.max(myMaxDist, idx);
          } else if (state.board[suit][r] === '0') {
            oppFurtherCards++;
          }
        });

        // Reward advancing toward CPU's own outer/edge cards
        score += myFurtherCards * 14 + myMaxDist * 4.5;

        // Avoid unnecessary lane opening when CPU holds 0 further cards
        if (myFurtherCards === 0 && oppFurtherCards > 0) {
          score -= oppFurtherCards * (lv >= 4 ? 11 : 6.5);
        }

        // Joker set / continuous combo bonus if it bridges directly to CPU's own cards
        if (m.type === 'joker_cont' && lineRanks.length > 1 && handSet.has(`${suit}${lineRanks[1]}`)) {
          score += 28;
        }
        if (m.type === 'joker_set' && myFurtherCards >= 1) {
          score += 24;
        }

        // Lv.4+: Strong stopper & Tunnel tactical evaluation
        if (lv >= 4) {
          if (myFurtherCards === 0 && oppFurtherCards >= 3) {
            score -= 18;
          }
          if (oppNearWin && myFurtherCards === 0 && oppFurtherCards >= 1) {
            score -= 30;
          }

          // Tunnel lock evaluation (akMode === 2)
          if (rules.akMode === 2 && m.wrapsDir !== 0 && state.tunnelDir[suit] === 0) {
            // Locking opposite direction! Count how many cards opponents vs we hold on opposite side
            const oppDir = -m.wrapsDir;
            const oppSideOpen = ops.find((o) => o.dir === oppDir);
            if (oppSideOpen) {
              const lockedRanks = getRanksAlongDirection(state, suit, oppSideOpen.rank, oppDir);
              let myLocked = 0;
              let oppLocked = 0;
              lockedRanks.forEach((r) => {
                if (handSet.has(`${suit}${r}`)) myLocked++;
                else if (state.board[suit][r] === '0') oppLocked++;
              });
              score += (oppLocked - myLocked * 1.5) * 10;
            }
          }
        }

        // Lv.5 (マスター): Pass history inference + Dobon pressure!
        if (lv >= 5) {
          // Check if opponents previously passed while this exact slot was open!
          let passedOpponents = 0;
          let activeOpponents = 0;
          for (let i = 0; i < 4; i++) {
            if (i === seatIdx || state.seats[i].status !== 0) continue;
            activeOpponents++;
            if ((state.passMasks[i][suit] & (1 << targetRank)) !== 0) {
              passedOpponents++;
            }
          }
          // If opponents passed when adjacent slots were open, playing a lane where opponents are NOT stuck helps them;
          // keeping a lane closed where an opponent with 0 passes left is stuck forces Dobon!
          if (oppNearBustCount > 0 && myFurtherCards === 0 && oppFurtherCards > 0) {
            score -= 22 * oppNearBustCount;
          }
          // Check next slot unlocked: did opponents already pass on other suits?
          if (lineRanks.length > 1) {
            const nextOpenRank = lineRanks[1];
            let oppPassedNext = 0;
            for (let i = 0; i < 4; i++) {
              if (i === seatIdx || state.seats[i].status !== 0) continue;
              if ((state.passMasks[i][suit] & (1 << nextOpenRank)) !== 0) oppPassedNext++;
            }
            if (oppPassedNext > 0 && activeOpponents > 0) {
              score += 12; // Safe to advance because opponent already passed on it
            }
          }
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestMove = m;
      }
    }

    return { move: bestMove, score: bestScore };
  }

  /* ==========================================================================
     ULTRA-COMPACT SERIALIZATION (< 1 KB JSON for ntfy.sh 4KB limit)
     ========================================================================== */

  function encodeCardCompact(cardId) {
    if (cardId === 'JK1') return 'J1';
    if (cardId === 'JK2') return 'J2';
    const p = parseCard(cardId);
    return p.suit + p.rank.toString(16).toUpperCase();
  }

  function decodeCardCompact(twoChar) {
    if (twoChar === 'J1') return 'JK1';
    if (twoChar === 'J2') return 'JK2';
    const suit = twoChar.charAt(0);
    const rank = parseInt(twoChar.charAt(1), 16);
    return `${suit}${rank}`;
  }

  function encodeHandString(hand) {
    return (hand || []).map(encodeCardCompact).join('');
  }

  function decodeHandString(str) {
    if (!str) return [];
    const out = [];
    for (let i = 0; i < str.length; i += 2) {
      out.push(decodeCardCompact(str.slice(i, i + 2)));
    }
    return out;
  }

  function serializeState(state) {
    const r = state.rules;
    const boardArr = SUITS.map((s) => {
      let chars = '';
      for (let rank = 1; rank <= 13; rank++) {
        const v = state.board[s][rank];
        chars += v === '1' ? '1' : v === 'JK1' ? 'J' : v === 'JK2' ? 'K' : '0';
      }
      return chars;
    });

    return {
      v: 2,
      t: 'st',
      g: state.gameId,
      q: state.seq,
      h: state.hostId,
      hc: state.hostCreatedAt || 0,
      ph: state.phase,
      rn: state.roundNum,
      r: [
        r.maxPasses,
        r.strategicPass,
        r.akMode,
        r.jokerCount,
        r.jokerMode,
        r.jokerRecycle,
        r.jokerFinish,
        r.centerMode,
        r.centerSub,
        r.customCenter,
        r.bulkCpuLv
      ],
      s: state.seats.map((seat) => [
        seat.clientId,
        seat.name,
        seat.isCpu ? 1 : 0,
        seat.cpuLv,
        seat.passesUsed,
        seat.status,
        seat.rankOrder,
        seat.totalPts,
        seat.roundPts,
        seat.lastAct || ''
      ]),
      b: boardArr,
      td: SUITS.map((s) => state.tunnelDir[s] || 0),
      hd: state.hands.map(encodeHandString),
      pm: state.passMasks.map((m) => [m.S, m.H, m.D, m.C]),
      tn: [
        state.currentSeat,
        state.centerRank,
        state.playedJokerInTurn ? 1 : 0,
        state.lastWinnerRank,
        state.loserSeat,
        state.nextCenterChoice
      ],
      lp: (state.lastPlayedSlots || []).slice(0, 14).map(encodeCardCompact).join(''),
      lr: state.lastPlayedRankBySeat || [7, 7, 7, 7],
      fc: [state.finishCounter || 0, state.bustCounter || 0],
      et: state.eventToast || ''
    };
  }

  function deserializeState(pkt) {
    if (!pkt || pkt.t !== 'st') return null;
    const rArr = pkt.r || [];
    const rules = {
      maxPasses: rArr[0] ?? 3,
      strategicPass: rArr[1] ?? 0,
      akMode: rArr[2] ?? 0,
      jokerCount: rArr[3] ?? 1,
      jokerMode: rArr[4] ?? 0,
      jokerRecycle: rArr[5] ?? 1,
      jokerFinish: rArr[6] ?? 0,
      centerMode: rArr[7] ?? 0,
      centerSub: rArr[8] ?? 0,
      customCenter: rArr[9] ?? 7,
      bulkCpuLv: rArr[10] ?? 3
    };

    const board = createEmptyBoard();
    SUITS.forEach((s, sIdx) => {
      const str = (pkt.b && pkt.b[sIdx]) || '0000000000000';
      for (let rank = 1; rank <= 13; rank++) {
        const ch = str.charAt(rank - 1);
        board[s][rank] = ch === '1' ? '1' : ch === 'J' ? 'JK1' : ch === 'K' ? 'JK2' : '0';
      }
    });

    const tdArr = pkt.td || [0, 0, 0, 0];
    const tunnelDir = { S: tdArr[0], H: tdArr[1], D: tdArr[2], C: tdArr[3] };

    const seats = (pkt.s || []).map((arr) => ({
      clientId: arr[0],
      name: arr[1],
      isCpu: arr[2] === 1,
      cpuLv: arr[3] || 3,
      passesUsed: arr[4] || 0,
      status: arr[5] || 0,
      rankOrder: arr[6] || 0,
      totalPts: arr[7] || 0,
      roundPts: arr[8] || 0,
      lastAct: arr[9] || ''
    }));

    const hands = (pkt.hd || ['', '', '', '']).map(decodeHandString);
    const passMasks = (pkt.pm || [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]).map((a) => ({
      S: a[0] || 0,
      H: a[1] || 0,
      D: a[2] || 0,
      C: a[3] || 0
    }));

    const tn = pkt.tn || [0, 7, 0, 7, -1, 7];
    const fc = pkt.fc || [0, 0];

    return {
      gameId: pkt.g,
      seq: pkt.q || 1,
      hostId: pkt.h,
      hostCreatedAt: pkt.hc || 0,
      phase: pkt.ph || 'lobby',
      roundNum: pkt.rn || 0,
      rules,
      seats,
      board,
      tunnelDir,
      hands,
      passMasks,
      currentSeat: tn[0] ?? 0,
      centerRank: tn[1] ?? 7,
      playedJokerInTurn: tn[2] === 1,
      lastWinnerRank: tn[3] ?? 7,
      loserSeat: tn[4] ?? -1,
      nextCenterChoice: tn[5] ?? 7,
      lastPlayedSlots: decodeHandString(pkt.lp || ''),
      lastPlayedRankBySeat: pkt.lr || [7, 7, 7, 7],
      finishCounter: fc[0] || 0,
      bustCounter: fc[1] || 0,
      eventToast: pkt.et || ''
    };
  }

  /**
   * Builds a strictly sanitized client view where ONLY `mySeatIdx`'s cards are exposed to the UI.
   * Other seats expose ONLY card count (`handCount`) and remaining passes!
   */
  function createSanitizedView(fullState, myClientId) {
    let mySeatIdx = fullState.seats.findIndex((s) => !s.isCpu && s.clientId === myClientId);
    const isSpectator = mySeatIdx === -1;
    if (isSpectator) mySeatIdx = 0;

    return {
      gameId: fullState.gameId,
      seq: fullState.seq,
      hostId: fullState.hostId,
      isHost: fullState.hostId === myClientId,
      isSpectator,
      mySeatIdx,
      phase: fullState.phase,
      roundNum: fullState.roundNum,
      rules: { ...fullState.rules },
      board: {
        S: [...fullState.board.S],
        H: [...fullState.board.H],
        D: [...fullState.board.D],
        C: [...fullState.board.C]
      },
      tunnelDir: { ...fullState.tunnelDir },
      seats: fullState.seats.map((s, idx) => ({
        ...s,
        handCount: (fullState.hands[idx] || []).length,
        passesRemaining: Math.max(0, fullState.rules.maxPasses - s.passesUsed)
      })),
      myHand: isSpectator ? [] : [...(fullState.hands[mySeatIdx] || [])],
      currentSeat: fullState.currentSeat,
      centerRank: fullState.centerRank,
      playedJokerInTurn: fullState.playedJokerInTurn,
      lastWinnerRank: fullState.lastWinnerRank,
      loserSeat: fullState.loserSeat,
      nextCenterChoice: fullState.nextCenterChoice,
      lastPlayedSlots: [...(fullState.lastPlayedSlots || [])],
      eventToast: fullState.eventToast || '',
      legalMoves: isSpectator ? [] : getLegalMoves(fullState, mySeatIdx),
      openSlotsMap: getAllOpenSlots(fullState)
    };
  }

  window.SevensEngine = {
    SUITS,
    SUIT_SYMBOLS,
    RANK_LABELS,
    CPU_LEVEL_INFO,
    defaultRules,
    isJokerCard,
    parseCard,
    formatCardLabel,
    sortHand,
    createInitialTableState,
    createCpuSeat,
    resolveNextCenterRank,
    startNewRound,
    getSuitOpenings,
    getAllOpenSlots,
    getLegalMoves,
    applyMove,
    chooseCpuMove,
    serializeState,
    deserializeState,
    createSanitizedView
  };
})();
