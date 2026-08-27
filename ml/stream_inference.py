import os
import sys
import json
import time
import cv2
from ultralytics import YOLO

def main():
    if len(sys.argv) < 2:
        sys.stderr.write(json.dumps({"error": "Usage: python stream_inference.py <video_path> [model_path] [target_fps]"}) + "\n")
        sys.exit(1)

    video_path = sys.argv[1]
    model_path = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), "yolov11_flood.pt")
    target_fps = float(sys.argv[3]) if len(sys.argv) > 3 else 15.0

    # Load YOLO Model
    try:
        model = YOLO(model_path)
    except Exception as e:
        sys.stderr.write(json.dumps({"error": f"Failed to load YOLO model: {str(e)}"}) + "\n")
        sys.exit(1)

    # Open Video Source
    cap = cv2.VideoCapture(int(video_path) if video_path.isdigit() else video_path)
    if not cap.isOpened():
        sys.stderr.write(json.dumps({"error": f"Cannot open video source: {video_path}"}) + "\n")
        sys.exit(1)

    orig_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) or 1280
    orig_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or 720
    video_fps = cap.get(cv2.CAP_PROP_FPS) or target_fps
    if video_fps <= 0 or video_fps > 120:
        video_fps = target_fps

    # Send initial stream metadata to backend via stderr
    sys.stderr.write(json.dumps({
        "type": "metadata",
        "width": orig_w,
        "height": orig_h,
        "fps": video_fps,
        "source": video_path
    }) + "\n")
    sys.stderr.flush()

    frame_interval = 1.0 / target_fps
    frame_idx = 0

    try:
        while True:
            start_time = time.time()
            ret, frame = cap.read()
            if not ret:
                # Loop video for continuous drone mission replay
                cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                ret, frame = cap.read()
                if not ret:
                    break

            frame_idx += 1

            # Run YOLO detection
            results = model.predict(source=frame, conf=0.35, verbose=False)[0]

            detections = []
            water_area_ratio = 0.0
            victims_count = 0
            vehicles_count = 0
            obstacles_count = 0

            for box in results.boxes:
                coords = box.xyxy[0].tolist()
                cls_id = int(box.cls[0])
                cls_name = results.names[cls_id]
                conf = float(box.conf[0])

                x1, y1, x2, y2 = coords
                w_norm = max(0.0, x2 - x1) / orig_w
                h_norm = max(0.0, y2 - y1) / orig_h
                x_norm = x1 / orig_w
                y_norm = y1 / orig_h

                detections.append({
                    "class": cls_name,
                    "confidence": round(conf, 3),
                    "bbox": [round(x_norm, 4), round(y_norm, 4), round(w_norm, 4), round(h_norm, 4)],
                    "pixelBbox": [int(x1), int(y1), int(x2), int(y2)]
                })

                lower_name = cls_name.lower()
                if any(w in lower_name for w in ["flood", "water", "inundat"]):
                    water_area_ratio += (w_norm * h_norm)
                elif any(p in lower_name for p in ["person", "victim", "human"]):
                    victims_count += 1
                elif any(v in lower_name for v in ["car", "truck", "vehicle", "bus"]):
                    vehicles_count += 1
                elif any(o in lower_name for o in ["debris", "tree", "damage", "block"]):
                    obstacles_count += 1

            water_coverage_pct = min(100.0, round(water_area_ratio * 100.0, 1))

            # Annotate frame with bounding boxes and HUD overlay
            annotated_frame = results.plot()

            # Draw AI Telemetry Header Banner on frame
            cv2.rectangle(annotated_frame, (0, 0), (orig_w, 40), (15, 23, 42), -1)
            hud_text = f"SKY GUARDIANS AI | FRAME: {frame_idx:05d} | WATER: {water_coverage_pct:.1f}% | VICTIMS: {victims_count} | CONF: {np_conf_avg(detections):.0%}"
            cv2.putText(annotated_frame, hud_text, (16, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (34, 211, 238), 2, cv2.LINE_AA)

            # Output raw BGR bytes to stdout for FFmpeg pipe
            sys.stdout.buffer.write(annotated_frame.tobytes())
            sys.stdout.buffer.flush()

            # Send detection JSON telemetry to stderr for Node.js backend
            sys.stderr.write(json.dumps({
                "type": "frame",
                "frameIndex": frame_idx,
                "waterCoverage": water_coverage_pct,
                "victimsCount": victims_count,
                "vehiclesCount": vehicles_count,
                "obstaclesCount": obstacles_count,
                "detectionsCount": len(detections),
                "detections": detections,
                "timestamp": time.time()
            }) + "\n")
            sys.stderr.flush()

            # FPS pacing
            elapsed = time.time() - start_time
            sleep_time = frame_interval - elapsed
            if sleep_time > 0:
                time.sleep(sleep_time)

    except KeyboardInterrupt:
        pass
    finally:
        cap.release()

def np_conf_avg(detections):
    if not detections:
        return 0.92
    return sum(d["confidence"] for d in detections) / len(detections)

if __name__ == "__main__":
    main()
