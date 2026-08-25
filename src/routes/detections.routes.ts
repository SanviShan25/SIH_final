import { Router, Request, Response } from 'express';
import { prisma } from '../prisma/client';
import { sendSuccess, sendError } from '../utils/response';
import { SocketManager } from '../socket';

const router = Router();

// GET /api/v1/detections/latest (Latest annotated frame)
router.get('/latest', async (req: Request, res: Response) => {
  try {
    const latestFrame = await prisma.detectionFrame.findFirst({
      orderBy: { capturedAt: 'desc' },
    });

    if (!latestFrame) {
      return sendError(res, 'No detection frames available', 404);
    }

    const detections = JSON.parse(latestFrame.detectionsJson || '[]');

    const payload = {
      id: latestFrame.id,
      missionId: latestFrame.missionId,
      imageUrl: latestFrame.imageUrl,
      annotatedImageUrl: latestFrame.annotatedImageUrl,
      capturedAt: latestFrame.capturedAt,
      modelVersion: latestFrame.modelVersion,
      counts: {
        persons: latestFrame.personsCount,
        vehicles: latestFrame.vehiclesCount,
        debris: latestFrame.debrisCount,
        totalObjects: latestFrame.personsCount + latestFrame.vehiclesCount + latestFrame.debrisCount,
      },
      confidenceAvg: latestFrame.confidenceAvg,
      detections,
    };

    return sendSuccess(res, payload, 'Latest detection frame retrieved (ML Stub)');
  } catch (error) {
    return sendError(res, 'Failed to fetch detection frame', 500, error);
  }
});

// GET /api/v1/detections/stats
router.get('/stats', async (req: Request, res: Response) => {
  try {
    const frames = await prisma.detectionFrame.findMany();
    const totalPersons = frames.reduce((sum, f) => sum + f.personsCount, 0);
    const totalVehicles = frames.reduce((sum, f) => sum + f.vehiclesCount, 0);
    const totalDebris = frames.reduce((sum, f) => sum + f.debrisCount, 0);

    return sendSuccess(res, {
      totalFramesProcessed: frames.length,
      totalPersonsDetected: totalPersons,
      totalVehiclesDetected: totalVehicles,
      totalHazardsDetected: totalDebris,
      activeVisionModel: 'YOLOv8-Disaster-v4.2',
    }, 'Detection statistics retrieved');
  } catch (error) {
    return sendError(res, 'Failed to fetch detection stats', 500, error);
  }
});

// POST /api/v1/detections/analyze (Inference trigger stub for ML team)
router.post('/analyze', async (req: Request, res: Response) => {
  try {
    const { missionId, imageUrl, detections } = req.body;

    const newFrame = await prisma.detectionFrame.create({
      data: {
        missionId: missionId || 'MISSION-DRONE-001',
        imageUrl: imageUrl || 'https://lh3.googleusercontent.com/aida-public/AB6AXuAuWBn-OvaKI4G019GpMSeEw6JfjDjpMZdlgKq4sI9jb9kO9ZzZYpMCI6_b0yKBCNgLU6fPAfq4UPHx5kfw2TOnPHPTZZWO5P07BZlYJtONa8biKbG9YNDETWfxgGUFzflKPK4LLpXVhNJFWCKhJY49SLGJ3uZFn_n0dbyhumLlX8pcAQKASwa0Slj2Tz9aTIhy2f714EspXnFSg6Prjg_dmU26gdwFoETUsk2Nd_Vd-SN75hK3vt4i',
        personsCount: Number(req.body.personsCount || 3),
        vehiclesCount: Number(req.body.vehiclesCount || 1),
        debrisCount: Number(req.body.debrisCount || 2),
        confidenceAvg: 0.95,
        modelVersion: 'YOLOv8-Disaster-v4.2',
        detectionsJson: JSON.stringify(detections || [
          { class: 'Person', confidence: 0.96, bbox: { top: '32%', left: '48%', width: '45px', height: '65px' } },
        ]),
      },
    });

    SocketManager.emitEvent('detection:new', newFrame);

    return sendSuccess(res, newFrame, 'Frame analyzed and detection registered (ML Stub)', 201);
  } catch (error) {
    return sendError(res, 'Failed to register detection analysis', 500, error);
  }
});

export default router;
