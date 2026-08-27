#!/usr/bin/env bash
set -e

echo "📦 [1/3] Installing Python ML dependencies (OpenCV & Ultralytics)..."
pip3 install --break-system-packages --no-cache-dir opencv-python-headless ultralytics || pip install --no-cache-dir opencv-python-headless ultralytics || true

echo "📦 [2/3] Installing Node.js backend dependencies..."
if [ -d "backend" ]; then
  cd backend
fi

npm install
npm run build
npm run seed

echo "✅ Build completed successfully!"
