FROM node:22-alpine AS builder

RUN apk add --no-cache openssl

WORKDIR /app/backend

# Copy root monorepo manifest so local dependency "tomato-monorepo": "file:.." resolves during npm ci
COPY package.json ../package.json
COPY backend/package*.json ./
RUN npm ci

COPY database/prisma ../database/prisma
COPY backend/tsconfig.json ./
COPY backend/scripts ./scripts
COPY backend/src ./src

RUN npm run db:generate && npm run build

FROM node:22-alpine AS runner

RUN apk add --no-cache openssl

WORKDIR /app/backend
ENV NODE_ENV=production

# Provide root package.json for "tomato-monorepo": "file:.." before production install
COPY package.json ../package.json
COPY backend/package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/database/prisma ../database/prisma
COPY --from=builder /app/backend/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/backend/node_modules/@prisma/client ./node_modules/@prisma/client
COPY --from=builder /app/backend/dist ./dist

USER node
EXPOSE 4000

CMD ["node", "dist/server.js"]

FROM runner AS worker
CMD ["node", "dist/queues/dispatch.worker.js"]

FROM runner AS api
EXPOSE 4000
CMD ["node", "dist/server.js"]
