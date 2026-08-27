import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import { existsSync, mkdirSync, rmSync } from 'fs';
import readline from 'readline';
import { getIO } from '../io';
import { store } from '../store';

export interface StreamMetrics {
  frameIndex: number;
  waterCoverage: number;
  victimsCount: number;
  vehiclesCount: number;
  obstaclesCount: number;
  detectionsCount: number;
  detections: Array<{
    class: string;
    confidence: number;
    bbox: number[];
  }>;
  timestamp: number;
}

export interface StreamState {
  active: boolean;
  videoSource: string | null;
  startedAt: string | null;
  latestMetrics: StreamMetrics | null;
  streamUrl: string;
}

class StreamService {
  private pythonProc: ChildProcess | null = null;
  private ffmpegProc: ChildProcess | null = null;
  private streamDir: string = path.resolve('data/streams/live');
  private state: StreamState = {
    active: false,
    videoSource: null,
    startedAt: null,
    latestMetrics: null,
    streamUrl: '/streams/live/stream.m3u8',
  };

  constructor() {
    mkdirSync(this.streamDir, { recursive: true });
  }

  public getStatus(): StreamState {
    return { ...this.state };
  }

  public async startStream(videoSource?: string): Promise<StreamState> {
    if (this.state.active) {
      await this.stopStream();
    }

    const resolvedSource = videoSource || path.resolve('data/uploads/sample_drone.mp4');
    mkdirSync(this.streamDir, { recursive: true });

    // Clean old stream segments
    try {
      const files = existsSync(this.streamDir);
      if (files) {
        rmSync(this.streamDir, { recursive: true, force: true });
        mkdirSync(this.streamDir, { recursive: true });
      }
    } catch (e) {
      console.warn('[StreamService] Cleanup error:', e);
    }

    const pythonBin = process.env.PYTHON_BIN || (existsSync(path.resolve(__dirname, '../../../.venv/bin/python')) ? path.resolve(__dirname, '../../../.venv/bin/python') : 'python3');
    const scriptPath = path.resolve(__dirname, '../../../../ml/stream_inference.py');
    const modelPath = process.env.YOLO_MODEL_PATH || path.resolve(__dirname, '../../../../ml/yolov11_flood.pt');

    console.log(`[StreamService] Starting Python pipeline: ${pythonBin} ${scriptPath} ${resolvedSource}`);

    this.pythonProc = spawn(pythonBin, [
      scriptPath,
      resolvedSource,
      modelPath,
      '15' // target 15 fps
    ], {
      stdio: ['ignore', 'pipe', 'pipe']
    });

    this.state.active = true;
    this.state.videoSource = resolvedSource;
    this.state.startedAt = new Date().toISOString();

    let ffmpegStarted = false;

    // Read JSON lines from Python's stderr
    if (this.pythonProc.stderr) {
      const rl = readline.createInterface({ input: this.pythonProc.stderr });
      rl.on('line', (line) => {
        try {
          const parsed = JSON.parse(line);

          if (parsed.type === 'metadata' && !ffmpegStarted) {
            ffmpegStarted = true;
            this.launchFFmpeg(parsed.width || 1280, parsed.height || 720, parsed.fps || 15);
          } else if (parsed.type === 'frame') {
            this.state.latestMetrics = parsed;
            
            // Broadcast live detection event to WebSocket clients
            const io = getIO();
            if (io) {
              io.emit('detection:new', parsed);

              // Auto-trigger alerts on high flood rise or victims found
              if (parsed.victimsCount > 0 && parsed.frameIndex % 60 === 0) {
                store.alert.create({
                  data: {
                    title: `VICTIM SPOTTED - Drone AI Recon`,
                    severity: 'Critical',
                    area: 'Sector 12 Live Camera Feed',
                    body: `${parsed.victimsCount} victim(s) identified in flood sector. Immediate water rescue asset dispatch requested.`,
                    time: new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + ' UTC',
                    reach: 'Live Operational Feed',
                  }
                }).then((alert) => {
                  io.emit('alert:new', alert);
                }).catch(() => {});
              }
            }
          }
        } catch {
          // Non-JSON logging from Python
          if (line.trim()) console.log(`[Python AI] ${line}`);
        }
      });
    }

    this.pythonProc.on('close', (code) => {
      console.log(`[StreamService] Python pipeline exited with code ${code}`);
      this.state.active = false;
    });

    this.pythonProc.on('error', (err) => {
      console.error('[StreamService] Python spawn error:', err);
      this.state.active = false;
    });

    return this.getStatus();
  }

  private launchFFmpeg(width: number, height: number, fps: number) {
    const playlistPath = path.join(this.streamDir, 'stream.m3u8');
    const segmentPattern = path.join(this.streamDir, 'segment_%03d.ts');

    console.log(`[StreamService] Launching FFmpeg HLS Transcoder: ${width}x${height} @ ${fps}fps`);

    this.ffmpegProc = spawn('ffmpeg', [
      '-y',
      '-f', 'rawvideo',
      '-pix_fmt', 'bgr24',
      '-s', `${width}x${height}`,
      '-r', `${fps}`,
      '-i', 'pipe:0',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-tune', 'zerolatency',
      '-g', `${Math.round(fps)}`,
      '-sc_threshold', '0',
      '-f', 'hls',
      '-hls_time', '2',
      '-hls_list_size', '4',
      '-hls_flags', 'delete_segments',
      '-hls_segment_filename', segmentPattern,
      playlistPath
    ], {
      stdio: ['pipe', 'inherit', 'inherit']
    });

    if (this.pythonProc && this.pythonProc.stdout && this.ffmpegProc.stdin) {
      this.pythonProc.stdout.pipe(this.ffmpegProc.stdin);
    }

    this.ffmpegProc.on('close', (code) => {
      console.log(`[StreamService] FFmpeg exited with code ${code}`);
    });

    this.ffmpegProc.on('error', (err) => {
      console.warn('[StreamService] FFmpeg error (is ffmpeg installed?):', err.message);
    });
  }

  public async stopStream(): Promise<StreamState> {
    if (this.pythonProc) {
      this.pythonProc.kill('SIGTERM');
      this.pythonProc = null;
    }
    if (this.ffmpegProc) {
      this.ffmpegProc.kill('SIGTERM');
      this.ffmpegProc = null;
    }
    this.state.active = false;
    this.state.startedAt = null;
    console.log('[StreamService] Stream stopped');
    return this.getStatus();
  }
}

export const streamService = new StreamService();
