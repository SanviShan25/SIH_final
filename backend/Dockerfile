# Multi-stage / Full Environment Container with FFmpeg, Python 3, Node.js
FROM node:20-bookworm-slim

# Install system utilities, Python3, and FFmpeg for video transcoding
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    python3-pip \
    python3-dev \
    build-essential \
    libgl1 \
    libglib2.0-0 \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install ML Dependencies
COPY ml/requirements.txt ./ml/
RUN pip3 install --no-cache-dir --break-system-packages -r ml/requirements.txt

# Copy and install Node.js backend dependencies
COPY backend/package*.json ./backend/
WORKDIR /app/backend
RUN npm ci

# Copy backend source & ML source files
WORKDIR /app
COPY backend/ ./backend/
COPY ml/ ./ml/

# Build TypeScript backend
WORKDIR /app/backend
RUN npm run build
RUN npm run seed

EXPOSE 10000

ENV PORT=10000
ENV NODE_ENV=production
ENV DATA_STORE_PATH=data/assessment-store.json
ENV UPLOAD_DIR=data/uploads
ENV PYTHON_BIN=python3
ENV YOLO_MODEL_PATH=../ml/yolov11_flood.pt

CMD ["node", "dist/server.js"]
