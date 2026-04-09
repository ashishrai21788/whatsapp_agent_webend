# Production Dockerfile for API server and worker

FROM node:20-slim AS builder

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY tsconfig.json ./
COPY src/ src/
RUN npm run build

FROM node:20-slim

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist dist/

# Non-root user for production
RUN groupadd -g 1001 appuser && \
    useradd -u 1001 -g appuser -m appuser
USER appuser

EXPOSE 3000

CMD ["node", "dist/index.js"]
