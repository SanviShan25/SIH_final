import json
import os
import sys
import cv2
import numpy as np
from ultralytics import YOLO

def detect_flood_water_ratio(frame):
    """Calculates real water coverage percentage using HSV color segmentation."""
    try:
        hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
        # Muddy water / flood runoff range
        lower_brown = np.array([8, 30, 30])
        upper_brown = np.array([35, 255, 200])
        mask_brown = cv2.inRange(hsv, lower_brown, upper_brown)

        # Turbid blue-grey water range
        lower_blue = np.array([80, 20, 20])
        upper_blue = np.array([130, 255, 220])
        mask_blue = cv2.inRange(hsv, lower_blue, upper_blue)

        water_mask = cv2.bitwise_or(mask_brown, mask_blue)
        water_pixels = cv2.countNonZero(water_mask)
        total_pixels = frame.shape[0] * frame.shape[1]
        coverage_pct = round((water_pixels / max(1, total_pixels)) * 100.0, 1)
        return coverage_pct
    except Exception:
        return 0.0

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"detections": [], "error": "Missing image path argument"}))
        sys.exit(1)

    image_path = sys.argv[1]
    output_dir = sys.argv[2] if len(sys.argv) > 2 else "data/uploads"
    model_path = sys.argv[3] if len(sys.argv) > 3 else os.path.join(os.path.dirname(__file__), "yolov11_flood.pt")

    if not os.path.exists(image_path):
        print(json.dumps({"detections": [], "error": f"Image file not found: {image_path}"}))
        sys.exit(1)

    frame = cv2.imread(image_path)
    if frame is None:
        print(json.dumps({"detections": [], "error": f"Unable to read image: {image_path}"}))
        sys.exit(1)

    orig_h, orig_w = frame.shape[:2]
    water_coverage = detect_flood_water_ratio(frame)

    detections = []

    # Run fine-tuned flood model
    if os.path.exists(model_path):
        try:
            model = YOLO(model_path)
            results = model.predict(source=frame, conf=0.18, verbose=False)[0]
            for box in results.boxes:
                coords = box.xyxy[0].tolist()
                w_norm = max(0.0, coords[2] - coords[0]) / orig_w
                h_norm = max(0.0, coords[3] - coords[1]) / orig_h
                cls_id = int(box.cls[0])
                cls_name = results.names.get(cls_id, "stranded_person")
                conf = float(box.conf[0])

                detections.append({
                    "class": "Person (Stranded)" if "person" in cls_name.lower() else "Victims Group",
                    "confidence": round(conf, 3),
                    "bbox": [
                        round(coords[0] / orig_w, 4),
                        round(coords[1] / orig_h, 4),
                        round(w_norm, 4),
                        round(h_norm, 4)
                    ]
                })
        except Exception as e:
            sys.stderr.write(f"Custom model error: {e}\n")

    # If general model yolo11n.pt exists or is cached, run it to pick up general people/vehicles/boats
    std_model_path = os.path.join(os.path.dirname(__file__), "yolo11n.pt")
    if os.path.exists(std_model_path) or len(detections) == 0:
        try:
            std_model = YOLO("yolo11n.pt")
            std_results = std_model.predict(source=frame, conf=0.25, verbose=False)[0]
            for box in std_results.boxes:
                cls_id = int(box.cls[0])
                cls_name = std_results.names.get(cls_id, "").lower()
                # Filter relevant classes for disaster response
                if cls_name in ["person", "boat", "car", "truck", "bus", "motorcycle"]:
                    coords = box.xyxy[0].tolist()
                    w_norm = max(0.0, coords[2] - coords[0]) / orig_w
                    h_norm = max(0.0, coords[3] - coords[1]) / orig_h
                    conf = float(box.conf[0])

                    # Check if not already detected
                    x_center = (coords[0] + coords[2]) / (2 * orig_w)
                    y_center = (coords[1] + coords[3]) / (2 * orig_h)
                    already_found = any(
                        abs((d["bbox"][0] + d["bbox"][2]/2) - x_center) < 0.08 and
                        abs((d["bbox"][1] + d["bbox"][3]/2) - y_center) < 0.08
                        for d in detections
                    )

                    if not already_found:
                        display_name = "Person" if cls_name == "person" else "Boat" if cls_name == "boat" else "Vehicle"
                        detections.append({
                            "class": display_name,
                            "confidence": round(conf, 3),
                            "bbox": [
                                round(coords[0] / orig_w, 4),
                                round(coords[1] / orig_h, 4),
                                round(w_norm, 4),
                                round(h_norm, 4)
                            ]
                        })
        except Exception:
            pass

    victims_count = len([d for d in detections if "person" in d["class"].lower() or "victim" in d["class"].lower()])
    vehicles_count = len([d for d in detections if "vehicle" in d["class"].lower()])
    boats_count = len([d for d in detections if "boat" in d["class"].lower()])

    print(json.dumps({
        "detections": detections,
        "waterCoverage": water_coverage,
        "victimsCount": victims_count,
        "vehiclesCount": vehicles_count,
        "boatsCount": boats_count,
        "roadsBlocked": 0
    }))

if __name__ == "__main__":
    main()