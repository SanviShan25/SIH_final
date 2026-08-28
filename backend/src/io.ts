import { Server as SocketIOServer } from 'socket.io';
import type { Server as HTTPServer } from 'http';

let ioInstance: SocketIOServer | null = null;

export function initSocketIO(server: HTTPServer, corsOrigin: string = '*'): SocketIOServer {
  ioInstance = new SocketIOServer(server, {
    cors: { origin: corsOrigin, methods: ['GET', 'POST'] },
  });

  ioInstance.on('connection', (socket) => {
    console.log(`⚡ WebSocket client connected: ${socket.id}`);

    socket.on('client:detection', (detectionData) => {
      ioInstance?.emit('detection:new', detectionData);
    });

    socket.on('disconnect', (reason) => {
      console.log(`🔌 WebSocket client disconnected: ${socket.id} (${reason})`);
    });
  });

  return ioInstance;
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
