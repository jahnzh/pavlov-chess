# Stage 1: Build Desktop + Mobile PWA Frontend
FROM node:22-slim AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Python 3.12 Backend + Stockfish 19 + Maia-3 5M CPU Runtime
FROM python:3.12-slim AS runtime
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    git curl tar zstd ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Download Stockfish 19 x86_64 universal binary
RUN mkdir -p /app/backend/bin && \
    curl -fsSL "https://github.com/official-stockfish/Stockfish/releases/download/sf_19/stockfish-ubuntu-x86-64.tar" \
    -o /tmp/sf19.tar && \
    tar -xf /tmp/sf19.tar -C /tmp && \
    mv /tmp/stockfish/stockfish-ubuntu-x86-64 /app/backend/bin/stockfish && \
    chmod +x /app/backend/bin/stockfish && \
    rm -rf /tmp/sf19.tar /tmp/stockfish

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

COPY backend/app /app/backend/app
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist

ENV PYTHONUNBUFFERED=1
EXPOSE 8000

WORKDIR /app/backend
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
