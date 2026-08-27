import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { app } from './app';

const PORT = process.env.PORT || 8000;
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

const server = http.createServer(app);

// ─── Socket.io Setup ──────────────────────────────────────────────────────────
export const io = new SocketIOServer(server, {
  cors: { origin: CORS_ORIGIN, methods: ['GET', 'POST'] },
});

io.on('connection', (socket) => {
  console.log(`⚡ WebSocket client connected: ${socket.id}`);
  socket.on('disconnect', (reason) => {
    console.log(`🔌 WebSocket client disconnected: ${socket.id} (${reason})`);
  });
});

// ─── Live Drone Telemetry Simulation ─────────────────────────────────────────
// Simulates two drones flying over the disaster zone and broadcasts GPS updates
const DRONE_FLEET = [
  { droneId: 'DRONE-001', baseLat: 28.6139, baseLng: 77.2090, altitudeM: 120, speedKmh: 45, batteryPct: 84, signalQuality: 92, flightMode: 'AUTONOMOUS RECON', status: 'Active' },
  { droneId: 'DRONE-002', baseLat: 28.6180, baseLng: 77.2150, altitudeM: 0, speedKmh: 0, batteryPct: 98, signalQuality: 98, flightMode: 'READY FOR DISPATCH', status: 'Standby' },
];

setInterval(() => {
  if (io.engine.clientsCount === 0) return;

  const telemetry = DRONE_FLEET.map((drone, i) => ({
    droneId: drone.droneId,
    status: drone.status,
    batteryPct: Math.max(10, drone.batteryPct - (i === 0 ? Math.random() * 0.05 : 0)),
    altitudeM: drone.altitudeM,
    speedKmh: drone.speedKmh,
    latitude: drone.baseLat + (Math.random() - 0.5) * 0.005,
    longitude: drone.baseLng + (Math.random() - 0.5) * 0.005,
    signalQuality: drone.signalQuality,
    flightMode: drone.flightMode,
    timestamp: new Date().toISOString(),
  }));

  io.emit('telemetry:update', telemetry);
}, 3000);

// ─── Server Start ─────────────────────────────────────────────────────────────
server.listen(PORT, () => {
  console.log(`===================================================`);
  console.log(`🚁 Sky Guardians Drone Flood Intelligence Backend`);
  console.log(`📡 Server running on http://localhost:${PORT}`);
  console.log(`🌐 Health endpoint: http://localhost:${PORT}/health`);
  console.log(`⚡ WebSocket: ws://localhost:${PORT}`);
  console.log(`🛡️  Mode: Guest Mode (Full Operational Access)`);
  console.log(`===================================================`);
});
