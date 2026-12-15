# ==============================================================================
# DevFlow Backend — Google Cloud Run Dockerfile
# ==============================================================================

FROM node:20-bookworm-slim AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    openssl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy backend manifests and Prisma schema
COPY backend/package.json backend/package-lock.json ./backend/
COPY database ./database/

# Install all backend dependencies (including prisma CLI & typescript)
RUN npm ci --prefix backend

# Generate Prisma Client into backend/node_modules/.prisma
RUN ./backend/node_modules/.bin/prisma generate --schema=database/prisma/schema.prisma

# Copy backend source & TypeScript config and compile
COPY backend/tsconfig.json ./backend/
COPY backend/src ./backend/src/
RUN npm run build --prefix backend

# ------------------------------------------------------------------------------
# Production Runtime Stage
# ------------------------------------------------------------------------------
FROM node:20-bookworm-slim AS runner

RUN apt-get update && apt-get install -y --no-install-recommends \
    openssl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV UPLOAD_DIR=/app/uploads

COPY backend/package.json backend/package-lock.json ./backend/
RUN npm ci --omit=dev --prefix backend && npm cache clean --force

# Copy generated Prisma client and compiled backend output
COPY --from=builder /app/backend/node_modules/.prisma ./backend/node_modules/.prisma
COPY --from=builder /app/backend/node_modules/@prisma ./backend/node_modules/@prisma
COPY --from=builder /app/backend/dist ./backend/dist
COPY --from=builder /app/database/prisma ./database/prisma

RUN mkdir -p /app/uploads

EXPOSE 8080

CMD ["node", "backend/dist/server.js"]
