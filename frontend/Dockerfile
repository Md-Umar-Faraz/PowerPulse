# Stage 1: Build React + TypeScript + Tailwind bundle
FROM node:22-alpine AS builder

WORKDIR /app/frontend

COPY frontend/package*.json ./
RUN npm ci

COPY frontend/ ./

# Empty VITE_API_BASE_URL so browser calls same-origin /api/* and /health/* proxied by Nginx
ARG VITE_API_BASE_URL=
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}

RUN npm run build

# Stage 2: Serve static bundle with Nginx
FROM nginx:1.27-alpine

ENV PORT=80 \
    BACKEND_ORIGIN=http://backend:8000

COPY frontend/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=builder /app/frontend/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
    CMD sh -c "wget -q --spider http://127.0.0.1:${PORT:-80}/ || exit 1"
