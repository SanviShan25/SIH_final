import { Router } from 'express';
import multer from 'multer';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { unlink, writeFile } from 'fs/promises';
import { spawn } from 'child_process';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    callback(null, file.mimetype.startsWith('image/'));
  },
});

const projectRoot = path.resolve(__dirname, '../../../../..');
const predictionScript = process.env.PREDICTION_SCRIPT_PATH || path.join(projectRoot, 'predict.py');

function runPrediction(imagePath: string): Promise<{ damageClass: string; confidence: number }> {
  return new Promise((resolve, reject) => {
    const pythonBin = process.env.PYTHON_BIN || 'python3';
    const child = spawn(pythonBin, [predictionScript, imagePath], { cwd: projectRoot });
    let output = '';
    let errorOutput = '';

    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { errorOutput += chunk.toString(); });

    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(errorOutput.trim() || `Prediction failed with code ${code}`));
        return;
      }

      const damageMatch = output.match(/Predicted Damage:\s*(.+)/);
      const confidenceMatch = output.match(/Confidence:\s*([\d.]+)%/);
      const confidence = confidenceMatch ? Number(confidenceMatch[1]) : NaN;

      if (!damageMatch || !Number.isFinite(confidence)) {
        reject(new Error('Invalid prediction output'));
        return;
      }

      resolve({
        damageClass: damageMatch[1].trim(),
        confidence,
      });
    });
  });
}

router.post('/predict-damage', upload.single('image'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No image uploaded' });
  }

  const extension = path.extname(req.file.originalname) || '.jpg';
  const tempImagePath = path.join(os.tmpdir(), `skyguardians_${randomUUID()}${extension}`);

  try {
    await writeFile(tempImagePath, req.file.buffer);
    const result = await runPrediction(tempImagePath);

    return res.json({
      damage_class: result.damageClass,
      confidence: result.confidence,
    });
  } catch (error) {
    console.error('Damage prediction failed:', error);
    return res.status(500).json({ error: 'Damage prediction failed' });
  } finally {
    await unlink(tempImagePath).catch(() => undefined);
  }
});

export default router;