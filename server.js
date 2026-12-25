const WebSocket = require('ws');
const crypto = require('crypto');

const PORT = process.env.PORT || 8080;
const wss = new WebSocket.Server({ port: PORT });


// In-memory store (replace with PostgreSQL/Redis in production)
const players = new Map(); // playerId -> { coins: 50, activeBet: 0, cashedOut: false }
let gameState = {
  phase: 'WAITING', // WAITING -> RUNNING -> CRASHED
  multiplier: 1.00,
  crashPoint: 1.00,
  timeLeft: 5,
  history: []
};

// Provably-style crash generator (~4% house edge)
function generateCrashPoint() {
  const randomBytes = crypto.randomBytes(4).readUInt32BE(0);
  const e = 2 ** 32;
  // 4% chance of instant crash at 1.00x
  if (randomBytes % 25 === 0) return 1.00;
  const result = Math.floor((100 * e - randomBytes) / (e - randomBytes)) / 100;
  return Math.max(1.00, Math.min(result, 100.00)); // Cap at 100x for demo
}

function broadcast(data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) client.send(msg);
  });
}

wss.on('connection', (ws) => {
  let playerId = null;

  ws.on('message', (message) => {
    const data = JSON.parse(message);

    // 1. Register or load player with 50 starting coins
    if (data.type === 'JOIN') {
      playerId = data.playerId;
      if (!players.has(playerId)) {
        players.set(playerId, { coins: 50, activeBet: 0, cashedOut: false });
      }
      const p = players.get(playerId);
      ws.send(JSON.stringify({
        type: 'INIT',
        coins: p.coins,
        gameState
      }));
    }

    // 2. Place a bet during WAITING phase
    if (data.type === 'BET' && playerId) {
      const p = players.get(playerId);
      const amount = Math.floor(Number(data.amount));
      if (gameState.phase === 'WAITING' && amount > 0 && p.coins >= amount && p.activeBet === 0) {
        p.coins -= amount;
        p.activeBet = amount;
        p.cashedOut = false;
        ws.send(JSON.stringify({ type: 'BALANCE', coins: p.coins, activeBet: p.activeBet }));
      }
    }

    // 3. Cash out during RUNNING phase
    if (data.type === 'CASHOUT' && playerId) {
      const p = players.get(playerId);
      if (gameState.phase === 'RUNNING' && p.activeBet > 0 && !p.cashedOut) {
        p.cashedOut = true;
        const winAmount = Math.floor(p.activeBet * gameState.multiplier);
        p.coins += winAmount;
        ws.send(JSON.stringify({
          type: 'CASHED_OUT',
          coins: p.coins,
          winAmount,
          multiplier: gameState.multiplier
        }));
      }
    }

    // 4. Free 50 Coin Top-up if balance hits 0 (for testing/entertainment)
    if (data.type === 'CLAIM_FREE_COINS' && playerId) {
      const p = players.get(playerId);
      if (p.coins === 0 && p.activeBet === 0) {
        p.coins = 50;
        ws.send(JSON.stringify({ type: 'BALANCE', coins: p.coins, activeBet: 0 }));
      }
    }
  });
});

// Main Game Loop
function startWaitingPhase() {
  gameState.phase = 'WAITING';
  gameState.multiplier = 1.00;
  gameState.timeLeft = 5;

  // Reset active bets from previous round
  players.forEach(p => {
    p.activeBet = 0;
    p.cashedOut = false;
  });

  const waitTimer = setInterval(() => {
    broadcast({ type: 'TICK', gameState });
    gameState.timeLeft -= 1;

    if (gameState.timeLeft < 0) {
      clearInterval(waitTimer);
      startRunningPhase();
    }
  }, 1000);
}

function startRunningPhase() {
  gameState.phase = 'RUNNING';
  gameState.crashPoint = generateCrashPoint();
  const startTime = Date.now();

  const flyTimer = setInterval(() => {
    const elapsedSeconds = (Date.now() - startTime) / 1000;
    // Exponential multiplier growth curve
    gameState.multiplier = Number(Math.pow(Math.E, 0.08 * elapsedSeconds).toFixed(2));

    if (gameState.multiplier >= gameState.crashPoint) {
      clearInterval(flyTimer);
      gameState.phase = 'CRASHED';
      gameState.multiplier = gameState.crashPoint;
      gameState.history.unshift(gameState.crashPoint);
      if (gameState.history.length > 8) gameState.history.pop();

      broadcast({ type: 'CRASH', gameState });
      setTimeout(startWaitingPhase, 3000);
    } else {
      broadcast({ type: 'TICK', gameState });
    }
  }, 50);
}

startWaitingPhase();
console.log('Aviator Coin Server running on ws://localhost:8080');
