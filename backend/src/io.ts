import { Server as SocketIOServer } from 'socket.io';
import type { Server as HTTPServer } from 'http';

let ioInstance: SocketIOServer | null = null;
let latestDetectionState: any = null;
let latestMavlinkState: any = null;

export function initSocketIO(server: HTTPServer, corsOrigin: string = '*'): SocketIOServer {
  ioInstance = new SocketIOServer(server, {
    cors: { origin: corsOrigin, methods: ['GET', 'POST'] },
  });

  ioInstance.on('connection', (socket) => {
    console.log(`⚡ WebSocket client connected: ${socket.id}`);

    // If a new client connects and we have cached mavlink state, send it immediately
    if (latestMavlinkState) {
      socket.emit('telemetry:mavlink', latestMavlinkState);
    }

    socket.on('client:detection', (detectionData) => {
      latestDetectionState = {
        ...detectionData,
        receivedAt: new Date().toISOString(),
      };
      ioInstance?.emit('detection:new', detectionData);
    });

    socket.on('disconnect', (reason) => {
      console.log(`🔌 WebSocket client disconnected: ${socket.id} (${reason})`);
    });
  });

  return ioInstance;
}

export function getLatestDetection(): any {
  return latestDetectionState;
}

export function getLatestMavlink(): any {
  return latestMavlinkState;
}

export function broadcastMavlink(data: any): void {
  latestMavlinkState = { ...data, receivedAt: new Date().toISOString() };
  ioInstance?.emit('telemetry:mavlink', latestMavlinkState);
}

export function getIO(): SocketIOServer {
  if (!ioInstance) {
    throw new Error('Socket.io has not been initialized. Call initSocketIO first.');
  }
  return ioInstance;
}

export function tryGetIO(): SocketIOServer | null {
  return ioInstance;
}
