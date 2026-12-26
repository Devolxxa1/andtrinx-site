# Andtrinx Tracer — public demo image (zero runtime dependencies; no npm install needed).
#   docker build -t andtrinx-tracer-demo .
#   docker run -d -p 8787:8787 -e TRUST_PROXY=1 andtrinx-tracer-demo
# Runs in limited public-demo mode by default. Set DEMO_MODE=local to run without scan limits.
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json ./
COPY src ./src
COPY web ./web
COPY traces ./traces

ENV HOST=0.0.0.0
ENV PORT=8787
ENV DEMO_MODE=public
# The host (Hugging Face Spaces / any reverse proxy) terminates TLS and sets X-Forwarded-For.
ENV TRUST_PROXY=1

EXPOSE 8787
USER node

CMD ["node", "src/web-server.mjs"]
