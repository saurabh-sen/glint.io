# Build from the repo root:  docker build -f apps/api/Dockerfile -t glint-api .
FROM node:24-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter @glint/api...
RUN pnpm --filter @glint/api build
RUN pnpm --filter @glint/api deploy --prod /out

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /out .
USER node
EXPOSE 8787
CMD ["node", "dist/index.js"]
