import json
import os
import sys
import time
import cv2
from ultralytics import YOLO

def main():
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: python stream_inference.py <video_path> [model_path] [conf_thresh] [target_fps]\n")
        sys.stderr.flush()
        sys.exit(1)

    video_path = sys.argv[1]
    model_path = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), "yolov11_flood.pt")
    conf_thresh = float(sys.argv[3]) if len(sys.argv) > 3 else 0.35
    target_fps = int(sys.argv[4]) if len(sys.argv) > 4 else 15

    if not os.path.exists(video_path):
        sys.stderr.write(f"Error: Video file not found: {video_path}\n")
        sys.stderr.flush()
        sys.exit(1)

    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        sys.stderr.write(f"Error: Unable to open video: {video_path}\n")
        sys.stderr.flush()
        sys.exit(1)

    orig_width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)) or 1280
    orig_height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)) or 720
    video_fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    frame_delay = 1.0 / max(1, target_fps)

    # Inform backend of video dimensions via stderr handshake
    sys.stderr.write(json.dumps({
        "type": "HANDSHAKE",
        "width": orig_width,
        "height": orig_height,
        "fps": target_fps,
        "model": os.path.basename(model_path)
    }) + "\n")
    sys.stderr.flush()

    try:
        model = YOLO(model_path)
    except Exception as e:
        sys.stderr.write(f"Error loading YOLO model: {e}\n")
        sys.stderr.flush()
        sys.exit(1)

    frame_index = 0
    while True:
        start_time = time.time()
        ret, frame = cap.read()

        if not ret:
            # Loop video to maintain continuous live feed
            cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
            ret, frame = cap.read()
            if not ret:
                break

        frame_index += 1

        # Run YOLO inference
        results = model.predict(source=frame, conf=conf_thresh, verbose=False)[0]

        detections = []
        for box in results.boxes:
            coords = box.xyxy[0].tolist()
            w_norm = max(0.0, coords[2] - coords[0]) / orig_width
            h_norm = max(0.0, coords[3] - coords[1]) / orig_height
            cls_id = int(box.cls[0])
            cls_name = results.names.get(cls_id, str(cls_id))
            conf = float(box.conf[0])

            detections.append({
                "class": cls_name,
                "confidence": round(conf, 3),
                "bbox": [
                    round(coords[0] / orig_width, 4),
                    round(coords[1] / orig_height, 4),
                    round(w_norm, 4),
                    round(h_norm, 4)
                ]
            })

        # Calculate metrics
        water_boxes = [d for d in detections if any(w in d["class"].lower() for w in ["flood", "water", "inundat"])]
        water_coverage = min(100.0, sum(d["bbox"][2] * d["bbox"][3] for d in water_boxes) * 100.0)
        victims_count = len([d for d in detections if "person" in d["class"].lower() or "victim" in d["class"].lower()])
        vehicles_count = len([d for d in detections if any(v in d["class"].lower() for v in ["car", "truck", "vehicle", "bus"])])
        boats_count = len([d for d in detections if "boat" in d["class"].lower()])
        roads_blocked = len([d for d in detections if any(r in d["class"].lower() for r in ["debris", "blocked", "tree", "damage"])])

        # Plot annotated frame
        annotated_frame = results.plot()

        # Write raw BGR bytes to stdout for FFmpeg
        try:
            sys.stdout.buffer.write(annotated_frame.tobytes())
            sys.stdout.buffer.flush()
        except BrokenPipeError:
            break

        # Send structured metadata line to stderr for backend listener
        meta = {
            "type": "FRAME_DATA",
            "frameIndex": frame_index,
            "detections": detections,
            "waterCoverage": round(water_coverage, 1),
            "victimsCount": victims_count,
            "vehiclesCount": vehicles_count,
            "boatsCount": boats_count,
            "roadsBlocked": roads_blocked,
            "timestamp": time.time()
        }
        sys.stderr.write(json.dumps(meta) + "\n")
        sys.stderr.flush()

        # Rate-limiting to maintain target FPS
        elapsed = time.time() - start_time
        sleep_time = frame_delay - elapsed
        if sleep_time > 0:
            time.sleep(sleep_time)

    cap.release()

if __name__ == "__main__":
    main()
