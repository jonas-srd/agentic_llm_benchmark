FROM node:24-bookworm-slim
WORKDIR /workspace
COPY package.json package-lock.json tsconfig.json ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci
COPY packages/shared packages/shared
COPY apps/backend apps/backend
COPY scripts scripts
RUN npm run build --workspace @clinical/shared && node --check scripts/doctor-benchmark-bon.mjs && node --check scripts/railway-bon-entry.mjs
RUN mkdir -p /workspace/data && ln -s /data/clinical-300 /workspace/data/clinical-300
ENV APP_ENV=development DOCTOR_BENCHMARK_CONCURRENCY=8 BENCHMARK_MODE=idle
CMD ["node","scripts/railway-bon-entry.mjs"]
