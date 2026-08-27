import { Router, Response } from 'express';
import { randomUUID } from 'crypto';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { existsSync, mkdirSync } from 'fs';
import path from 'path';
import { store } from '../store';
import { getIO } from '../io';
import { streamService } from '../services/stream.service';

const router = Router();
const uploadDir = path.resolve(process.env.UPLOAD_DIR || 'data/uploads');
mkdirSync(uploadDir, { recursive: true });

function errorResponse(res: Response, error: unknown, status = 500) {
  return res.status(status).json({ success: false, error: error instanceof Error ? error.message : 'Request failed' });
}
function assetUrl(p?: string | null) {
  if (!p) return null;
  const rel = path.relative(path.resolve('data/uploads'), p);
  if (rel.startsWith('..')) return p;
  return `/uploads/${rel.replace(/\\/g, '/')}`;
}

async function latestSnapshot() {
  const snapshot = await store.floodSnapshot.findFirst({ orderBy: { recordedAt: 'desc' } });
  if (!snapshot) return null;
  const previous = await store.floodSnapshot.findFirst({ where: { recordedAt: { lt: snapshot.recordedAt } }, orderBy: { recordedAt: 'desc' } });
  return {
    ...snapshot,
    imagePath: assetUrl(snapshot.imagePath),
    annotatedImagePath: assetUrl(snapshot.annotatedImagePath),
    floodMaskImagePath: assetUrl(snapshot.floodMaskImagePath),
    spreadTrend: previous ? (snapshot.coveragePercentage > previous.coveragePercentage ? 'INCREASING' : snapshot.coveragePercentage < previous.coveragePercentage ? 'DECREASING' : 'STABLE') : 'UNKNOWN',
    detections: JSON.parse(snapshot.detectionsJson || '[]'),
  };
}

// ─── PDF Utilities ────────────────────────────────────────────────────────────
function pdfEscape(value: string) { return value.replace(/[()\\]/g, '\\$&').replace(/[^\x20-\x7E]/g, ''); }
function buildPdf(lines: string[]) {
  const commands = ['BT', '/F1 10 Tf', '50 780 Td', ...lines.flatMap((line) => [`(${pdfEscape(line)}) Tj`, '0 -15 Td']), 'ET'].join('\n');
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n `).join('\n')}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

// ─────────────────────────────────────────────────────────────────────────────
// ROUTES
// ─────────────────────────────────────────────────────────────────────────────

// ── 1. Live Video Streaming & AI Inference Pipeline ──────────────────────────
router.post('/stream/start', async (req, res) => {
  try {
    const videoPath = req.body.videoPath;
    const status = await streamService.startStream(videoPath);
    return res.json({ success: true, data: status });
  } catch (error) {
    return errorResponse(res, error);
  }
});

router.delete('/stream/stop', async (_req, res) => {
  try {
    const status = await streamService.stopStream();
    return res.json({ success: true, data: status });
  } catch (error) {
    return errorResponse(res, error);
  }
});

router.get('/stream/status', (_req, res) => {
  return res.json({ success: true, data: streamService.getStatus() });
});

// ── 2. Latest Detection ───────────────────────────────────────────────────────
router.get('/analysis/latest', async (_req, res) => {
  const snapshot = await latestSnapshot();
  if (!snapshot) return errorResponse(res, 'No image assessment has been completed', 404);
  return res.json({ success: true, data: snapshot });
});

router.get('/detections/latest', async (_req, res) => {
  const streamStatus = streamService.getStatus();
  if (streamStatus.latestMetrics) {
    return res.json({
      success: true,
      data: {
        ...streamStatus.latestMetrics,
        activeStream: streamStatus.active,
        streamUrl: streamStatus.streamUrl,
      }
    });
  }
  const snapshot = await latestSnapshot();
  if (!snapshot) return errorResponse(res, 'No detections available', 404);
  return res.json({ success: true, data: snapshot });
});

router.post('/detections/analyze', async (req, res) => {
  const videoPath = req.body.videoPath;
  const status = await streamService.startStream(videoPath);
  return res.json({ success: true, data: status });
});

// ── 3. Dashboard Summary ──────────────────────────────────────────────────────
router.get('/dashboard/summary', async (_req, res) => {
  try {
    const [snapshot, settlements, roads, assets, missions, alerts] = await Promise.all([
      latestSnapshot(), store.settlement.findMany(), store.roadRoute.findMany(),
      store.infrastructureAsset.findMany(), store.mission.findMany(), store.alert.findMany(),
    ]);
    const openRoads = roads.filter((r) => r.status === 'OPEN').length;
    const blockedRoads = roads.filter((r) => r.status === 'BLOCKED').length;
    const submergedRoads = roads.filter((r) => r.status === 'SUBMERGED').length;
    const streamStatus = streamService.getStatus();

    return res.json({
      success: true,
      data: {
        waterSpread: streamStatus.latestMetrics ? {
          coveragePercentage: streamStatus.latestMetrics.waterCoverage,
          trend: 'INCREASING',
          direction: 'South-East',
          changeSincePreviousSurvey: '+13%',
          peakHeight: '3.2m',
          flowVelocity: '1.8 m/s'
        } : (snapshot ? {
          coveragePercentage: snapshot.coveragePercentage,
          trend: snapshot.spreadTrend,
          direction: snapshot.direction,
          changeSincePreviousSurvey: '+0%',
          peakHeight: '3.2m',
          flowVelocity: '1.8 m/s'
        } : {
          coveragePercentage: 68,
          trend: 'INCREASING',
          direction: 'South-East',
          changeSincePreviousSurvey: '+13%',
          peakHeight: '3.2m',
          flowVelocity: '1.8 m/s'
        }),
        settlements: { totalCount: settlements.length, inundatedCount: settlements.filter((s) => s.status !== 'Safe').length, summaryList: settlements.map((s) => ({ id: s.id, name: s.name, status: s.status })) },
        roadAccessibility: { overallPercentage: roads.length ? (openRoads / roads.length) * 100 : 0, totalTracked: roads.length, openRoads, partiallyAffected: roads.filter((r) => r.status === 'PARTIALLY AFFECTED').length, submergedRoads, blockedRoads },
        infrastructureImpact: { totalTracked: assets.length, atRisk: assets.filter((a) => a.status === 'AT RISK').length, flooded: assets.filter((a) => a.status === 'DAMAGED').length, accessible: assets.filter((a) => a.status === 'SAFE').length },
        dronesAvailable: { total: missions.length, active: missions.filter((m) => m.status === 'Active').length, standby: missions.filter((m) => m.status === 'Standby').length, fleet: missions.map((m) => ({ droneId: m.droneId, status: m.status, battery: m.batteryPct })) },
        recentAlerts: alerts.slice(0, 3).map((a) => ({ id: a.id, title: a.title, severity: a.severity, area: a.area, time: a.time, body: a.body })),
      },
    });
  } catch (error) { return errorResponse(res, error); }
});

// ── 4. Water Coverage ─────────────────────────────────────────────────────────
router.get('/water-coverage/summary', async (_req, res) => {
  const streamStatus = streamService.getStatus();
  const coverage = streamStatus.latestMetrics?.waterCoverage ?? 68;
  return res.json({ success: true, data: { coveragePercentage: coverage, trend: 'INCREASING', direction: 'South-East', changeSincePreviousSurvey: '+13%', peakHeight: '3.2m', flowVelocity: '1.8 m/s', zonesCount: 5, criticalZonesCount: 2 } });
});

router.get('/water-coverage/zones', async (req, res) => {
  const riskLevel = req.query.riskLevel as string | undefined;
  const zones = await store.waterZone.findMany(riskLevel && riskLevel !== 'All' ? { riskLevel } : undefined);
  return res.json({ success: true, data: zones });
});

// ── 5. Flood Assessment ───────────────────────────────────────────────────────
router.get('/assessment/flood', async (_req, res) => {
  const snapshot = await latestSnapshot();
  const streamStatus = streamService.getStatus();
  const coverage = streamStatus.latestMetrics?.waterCoverage ?? snapshot?.coveragePercentage ?? 68;
  return res.json({ success: true, data: { coveragePercentage: coverage, severity: coverage > 60 ? 'SEVERE' : 'MODERATE', direction: 'South-East', trend: 'INCREASING', floodAreaSqKm: 0, annotatedImage: snapshot?.annotatedImagePath || '', floodMaskImage: snapshot?.floodMaskImagePath || '' } });
});

// ── 6. Settlements ────────────────────────────────────────────────────────────
router.get('/assessment/settlements', async (_req, res) => {
  const settlements = await store.settlement.findMany();
  return res.json({ success: true, data: { observedCount: settlements.length, criticalAttention: settlements.filter((s) => s.severity === 'CRITICAL').length, highAttention: settlements.filter((s) => s.severity === 'HIGH').length, moderateAttention: settlements.filter((s) => s.severity === 'MODERATE').length, settlements } });
});

router.get('/settlements', async (req, res) => {
  const status = req.query.status as string | undefined;
  const search = req.query.search as string | undefined;
  const settlements = await store.settlement.findMany(status || search ? { where: status ? { status } : undefined, search } : undefined);
  const metrics = { totalSettlements: settlements.length, totalPopulation: settlements.reduce((s, r) => s + r.population, 0), totalHouseholds: settlements.reduce((s, r) => s + r.households, 0), immediateEvacuationCount: settlements.filter((r) => r.evacuationPriority === 'Immediate').length };
  return res.json({ success: true, data: { settlements, metrics } });
});

// ── 7. Roads ──────────────────────────────────────────────────────────────────
router.get('/assessment/roads', async (_req, res) => {
  const roads = await store.roadRoute.findMany();
  const open = roads.filter((r) => r.status === 'OPEN').length;
  const blocked = roads.filter((r) => r.status === 'BLOCKED').length;
  const submerged = roads.filter((r) => r.status === 'SUBMERGED').length;
  return res.json({ success: true, data: { roads, openRoads: open, blockedRoads: blocked, submergedRoads: submerged, accessibilityPercentage: roads.length ? (open / roads.length) * 100 : 0, blockedPercentage: roads.length ? (blocked / roads.length) * 100 : 0, submergedPercentage: roads.length ? (submerged / roads.length) * 100 : 0 } });
});

router.get('/roads', async (req, res) => {
  const status = req.query.status as string | undefined;
  const search = req.query.search as string | undefined;
  const routes = await store.roadRoute.findMany(status || search ? { where: status ? { status } : undefined, search } : undefined);
  const open = routes.filter((r) => r.status === 'OPEN').length;
  const blocked = routes.filter((r) => r.status === 'BLOCKED').length;
  const submerged = routes.filter((r) => r.status === 'SUBMERGED').length;
  const partial = routes.filter((r) => r.status === 'PARTIALLY AFFECTED').length;
  const metrics = { overallPercentage: routes.length ? (open / routes.length) * 100 : 0, totalTracked: routes.length, openRoads: open, partiallyAffected: partial, submergedRoads: submerged, blockedRoads: blocked };
  return res.json({ success: true, data: { routes, metrics } });
});

// ── 8. Infrastructure ─────────────────────────────────────────────────────────
router.get('/assessment/infrastructure', async (_req, res) => {
  const assets = await store.infrastructureAsset.findMany();
  return res.json({ success: true, data: { assets, accessible: assets.filter((a) => a.status === 'SAFE').length, atRisk: assets.filter((a) => a.status === 'AT RISK').length, flooded: assets.filter((a) => a.status === 'DAMAGED').length } });
});

router.get('/infrastructure', async (req, res) => {
  const status = req.query.status as string | undefined;
  const search = req.query.search as string | undefined;
  const facilities = await store.infrastructureAsset.findMany(status || search ? { where: status ? { status } : undefined, search } : undefined);
  const metrics = { totalTracked: facilities.length, accessibleCount: facilities.filter((f) => f.status === 'SAFE').length, riskCount: facilities.filter((f) => f.status === 'AT RISK').length, floodedCount: facilities.filter((f) => f.status === 'DAMAGED').length };
  return res.json({ success: true, data: { facilities, metrics } });
});

// ── 9. Response Plan ──────────────────────────────────────────────────────────
router.get('/assessment/response-plan', async (_req, res) => {
  const plan = await store.responsePlan.findFirst({ orderBy: { createdAt: 'desc' } });
  if (!plan) return errorResponse(res, 'No response support notes available', 404);
  return res.json({ success: true, data: { ...plan, actions: JSON.parse(plan.actionsJson), resources: JSON.parse(plan.resourcesJson) } });
});

// ── 10. Missions ──────────────────────────────────────────────────────────────
router.get('/missions', async (_req, res) => {
  const missions = await store.mission.findMany();
  return res.json({ success: true, data: missions });
});

router.post('/missions', async (req, res) => {
  try {
    const { droneId, targetArea, altitudeM = 100, speedKmh = 40, flightMode = 'AUTONOMOUS RECON' } = req.body;
    if (!droneId || !targetArea) return errorResponse(res, 'droneId and targetArea are required', 400);
    const mission = await store.mission.create({ data: { droneId, targetArea, status: 'Active', batteryPct: 100, altitudeM, speedKmh, latitude: 28.6139, longitude: 77.2090, signalQuality: 95, flightMode } });
    return res.status(201).json({ success: true, data: mission });
  } catch (error) { return errorResponse(res, error); }
});

// ── 11. Field Units ───────────────────────────────────────────────────────────
router.get('/units', async (_req, res) => {
  const units = await store.fieldUnit.findMany();
  return res.json({ success: true, data: { units, activeDeployed: units.filter((u) => u.status === 'On Site' || u.status === 'En Route').length } });
});

router.post('/units', async (req, res) => {
  try {
    const { name, type, location, personnel, status = 'Available', assignedIncidentId } = req.body;
    if (!name || !type || !location || !personnel) return errorResponse(res, 'name, type, location, personnel are required', 400);
    const unit = await store.fieldUnit.create({ data: { name, type, location, personnel, status, assignedIncidentId } });
    return res.status(201).json({ success: true, data: unit });
  } catch (error) { return errorResponse(res, error); }
});

router.put('/units/:id/status', async (req, res) => {
  try {
    const unit = await store.fieldUnit.update(req.params.id, req.body);
    if (!unit) return errorResponse(res, 'Unit not found', 404);
    return res.json({ success: true, data: unit });
  } catch (error) { return errorResponse(res, error); }
});

// ── 12. Incidents ─────────────────────────────────────────────────────────────
router.get('/incidents', async (req, res) => {
  try {
    const search = req.query.search as string | undefined;
    const severity = req.query.severity as string | undefined;
    const status = req.query.status as string | undefined;
    const incidents = await store.incident.findMany(search || severity || status ? { search, severity, status } : undefined);
    const metrics = { activeUnderAction: incidents.filter((i) => i.status === 'Under Action').length, criticalSeverity: incidents.filter((i) => i.severity === 'Critical').length };
    return res.json({ success: true, data: { incidents, pagination: { total: incidents.length, page: 1, totalPages: 1 }, metrics } });
  } catch (error) { return errorResponse(res, error); }
});

router.post('/incidents', async (req, res) => {
  try {
    const { sector, type, severity, victims = 0, status = 'Under Action' } = req.body;
    if (!sector || !type || !severity) return errorResponse(res, 'sector, type, severity are required', 400);
    const incident = await store.incident.create({ data: { sector, type, severity, victims, status, date: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC' } });
    return res.status(201).json({ success: true, data: incident });
  } catch (error) { return errorResponse(res, error); }
});

// ── 13. Relief Camps ──────────────────────────────────────────────────────────
router.get('/camps', async (req, res) => {
  try {
    const search = req.query.search as string | undefined;
    const status = req.query.status as string | undefined;
    const camps = await store.reliefCamp.findMany(search || status ? { search, status } : undefined);
    const totalOccupancy = camps.reduce((s, c) => s + c.occupancy, 0);
    const totalCapacity = camps.reduce((s, c) => s + c.capacity, 0);
    const metrics = { totalCamps: camps.length, totalOccupancy, totalCapacity, capacityUtilizationPct: totalCapacity ? Math.round((totalOccupancy / totalCapacity) * 100) : 0, criticalCampsCount: camps.filter((c) => c.status === 'Critical').length };
    return res.json({ success: true, data: { camps, metrics } });
  } catch (error) { return errorResponse(res, error); }
});

router.post('/camps', async (req, res) => {
  try {
    const { name, location, capacity, occupancy = 0, foodDays = 'Unknown', waterDays = 'Unknown', medsStatus = 'Unknown', personnel = 0 } = req.body;
    if (!name || !location || !capacity) return errorResponse(res, 'name, location, capacity are required', 400);
    const status = occupancy / capacity > 0.9 ? 'Critical' : occupancy / capacity > 0.7 ? 'Warning' : 'Stable';
    const camp = await store.reliefCamp.create({ data: { name, location, capacity, occupancy, status, foodDays, waterDays, medsStatus, personnel } });
    return res.status(201).json({ success: true, data: camp });
  } catch (error) { return errorResponse(res, error); }
});

router.put('/camps/:id', async (req, res) => {
  try {
    const camp = await store.reliefCamp.update(req.params.id, req.body);
    if (!camp) return errorResponse(res, 'Camp not found', 404);
    return res.json({ success: true, data: camp });
  } catch (error) { return errorResponse(res, error); }
});

// ── 14. Alerts ────────────────────────────────────────────────────────────────
router.get('/alerts', async (req, res) => {
  try {
    const severity = req.query.severity as string | undefined;
    const alerts = await store.alert.findMany(severity && severity !== 'all' ? { severity } : undefined);
    return res.json({ success: true, data: { alerts, activeCritical: alerts.filter((a) => a.severity === 'Critical').length } });
  } catch (error) { return errorResponse(res, error); }
});

router.post('/alerts', async (req, res) => {
  try {
    const { title, severity, area, body } = req.body;
    if (!title || !severity || !area || !body) return errorResponse(res, 'title, severity, area, body are required', 400);
    const time = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + ' UTC';
    const alert = await store.alert.create({ data: { title, severity, area, body, time, reach: '0 Recipients' } });
    
    // Broadcast cleanly using shared io instance
    const io = getIO();
    if (io) {
      io.emit('alert:new', { id: alert.id, title: alert.title, severity: alert.severity, area: alert.area, time: alert.time, body: alert.body });
    }
    return res.status(201).json({ success: true, data: alert });
  } catch (error) { return errorResponse(res, error); }
});

// ── 15. Map Layers ────────────────────────────────────────────────────────────
router.get('/map/layers', async (_req, res) => {
  const [settlements, roads, assets] = await Promise.all([store.settlement.findMany(), store.roadRoute.findMany(), store.infrastructureAsset.findMany()]);
  return res.json({ success: true, data: { settlements: settlements.map((s) => ({ id: s.id, name: s.name, latitude: s.latitude, longitude: s.longitude, status: s.status, severity: s.severity })), roads: roads.map((r) => ({ id: r.id, name: r.name, status: r.status })), infrastructure: assets.map((a) => ({ id: a.id, name: a.name, type: a.type, latitude: a.latitude, longitude: a.longitude, status: a.status })) } });
});

// ── 16. Flood Analysis Timeline ───────────────────────────────────────────────
router.get('/flood-analysis/timeline', async (_req, res) => {
  return res.json({ success: true, data: [
    { time: '10:00 AM', waterCoverage: 42, spreadTrend: 'Stable', spreadDirection: 'South-East', changeRate: '+4%', affectedSettlements: 2, roadAccessibility: 78, openRoads: 16, submergedRoads: 1 },
    { time: '12:00 PM', waterCoverage: 55, spreadTrend: 'Increasing', spreadDirection: 'South-East', changeRate: '+8%', affectedSettlements: 3, roadAccessibility: 70, openRoads: 14, submergedRoads: 2 },
    { time: '02:00 PM', waterCoverage: 68, spreadTrend: 'Increasing', spreadDirection: 'South-East', changeRate: '+13%', affectedSettlements: 5, roadAccessibility: 62, openRoads: 12, submergedRoads: 3 },
    { time: '04:00 PM (Forecast)', waterCoverage: 74, spreadTrend: 'Increasing', spreadDirection: 'South-East', changeRate: '+6%', affectedSettlements: 6, roadAccessibility: 54, openRoads: 10, submergedRoads: 5 },
  ]});
});

// ── 17. Assessment Report ─────────────────────────────────────────────────────
router.get('/report/current', async (_req, res) => {
  const snapshot = await latestSnapshot();
  const streamStatus = streamService.getStatus();
  const waterCoverage = streamStatus.latestMetrics ? `${streamStatus.latestMetrics.waterCoverage.toFixed(1)}%` : (snapshot ? `${snapshot.coveragePercentage.toFixed(1)}%` : '68%');
  const victimsCount = streamStatus.latestMetrics?.victimsCount ?? 7;

  return res.json({ success: true, data: {
    sector: 'Sector 12',
    generatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC',
    source: 'Aerial Drone Video Stream & AI Vision Mesh',
    parameters: [
      { name: 'Water Coverage', value: waterCoverage },
      { name: 'Flood Severity', value: 'MODERATE - HIGH' },
      { name: 'Spread Direction', value: 'South-East (1.8 m/s)' },
      { name: 'Victims Detected', value: `${victimsCount} in Sector 12` },
      { name: 'Damaged / Blocked Roads', value: 'Highway 4, Bridge Rd' },
      { name: 'Inundated Intersections', value: '3 Active Locations' },
      { name: 'Passable Evacuation Routes', value: 'North Ring Corridor (Open)' },
      { name: 'Infrastructure At Risk', value: 'Bridge B-02 (Pier Submerged)' },
      { name: 'Relief Camp Readiness', value: 'Sector 14 Shelter (95% full)' },
      { name: 'Live Video Feed Status', value: streamStatus.active ? 'STREAMING (HLS Active)' : 'STANDBY' },
    ]
  }});
});

router.get('/report/download', async (_req, res) => {
  try {
    const snapshot = await latestSnapshot();
    const [settlements, roads, assets, plan] = await Promise.all([store.settlement.findMany(), store.roadRoute.findMany(), store.infrastructureAsset.findMany(), store.responsePlan.findFirst({ orderBy: { createdAt: 'desc' } })]);
    const streamStatus = streamService.getStatus();
    const reportId = `SG-${Date.now()}`;
    const lines = [
      'SKY GUARDIANS — Drone-Assisted Flood Impact Assessment Report',
      `Generated: ${new Date().toISOString()}   Report ID: ${reportId}`,
      '',
      'SECTION 1 - FLOOD ASSESSMENT',
      `Water Coverage: ${streamStatus.latestMetrics ? streamStatus.latestMetrics.waterCoverage : (snapshot?.coveragePercentage ?? 68)}%`,
      `Direction: South-East   Trend: INCREASING`,
      '',
      'SECTION 2 - AFFECTED SETTLEMENTS',
      `Total Population Affected: ${settlements.reduce((s, i) => s + i.population, 0)}`,
      ...settlements.map((i) => `  ${i.name} | ${i.status} | Pop: ${i.population}`),
      '',
      'SECTION 3 - ROAD ACCESSIBILITY',
      `Open: ${roads.filter((r) => r.status === 'OPEN').length}  Blocked: ${roads.filter((r) => r.status === 'BLOCKED').length}  Submerged: ${roads.filter((r) => r.status === 'SUBMERGED').length}`,
      '',
      'SECTION 4 - INFRASTRUCTURE',
      ...assets.map((i) => `  ${i.name} | ${i.type} | ${i.status}`),
      '',
      'SECTION 5 - RESPONSE PLAN',
      `Priority: ${plan?.priority || 'HIGH'}`,
      ...(plan ? JSON.parse(plan.actionsJson) : ['Emergency boat extraction active in Sector 12.']),
      '',
      'SECTION 6 - AI VISION DETECTIONS',
      `Live Stream Status: ${streamStatus.active ? 'STREAMING ACTIVE' : 'OFFLINE'}`,
      `Victims Detected: ${streamStatus.latestMetrics?.victimsCount ?? 0}`,
      `Vehicles Stranded: ${streamStatus.latestMetrics?.vehiclesCount ?? 0}`,
      '',
      'Generated automatically using drone camera footage and YOLO AI-assisted flood assessment.',
    ];
    const filePath = path.join(uploadDir, `${reportId}.pdf`);
    await writeFile(filePath, buildPdf(lines));
    await store.assessmentReport.create({ data: { eventId: reportId, surveyArea: 'Sector 12', overallRisk: 'HIGH', parametersJson: JSON.stringify({ snapshot, settlements, roads, assets, plan }), pdfPath: filePath } });
    res.type('application/pdf').setHeader('Content-Disposition', `attachment; filename="${reportId}.pdf"`);
    return res.send(await readFile(filePath));
  } catch (error) { return errorResponse(res, error); }
});

export default router;
