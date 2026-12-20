FROM oven/bun:1.4.4 AS builder

WORKDIR /aiki

COPY package.json bun.lock ./
COPY lib/package.json ./lib/
COPY types/package.json ./types/
COPY sdk/client/package.json ./sdk/client/
COPY sdk/endpoint/package.json ./sdk/endpoint/
COPY sdk/adapter/http/package.json ./sdk/adapter/http/
COPY sdk/adapter/codec/package.json ./sdk/adapter/codec/
COPY sdk/adapter/encryption/package.json ./sdk/adapter/encryption/
COPY sdk/adapter/hasher/package.json ./sdk/adapter/hasher/
COPY sdk/adapter/memory/package.json ./sdk/adapter/memory/
COPY sdk/adapter/redis/package.json ./sdk/adapter/redis/
COPY sdk/iam/package.json ./sdk/iam/
COPY sdk/server/package.json ./sdk/server/
COPY sdk/worker/package.json ./sdk/worker/
COPY sdk/workflow/package.json ./sdk/workflow/
COPY cli/package.json ./cli/
COPY create/package.json ./create/
COPY app/server/package.json ./app/server/
COPY app/dashboard/package.json ./app/dashboard/
COPY app/website/package.json ./app/website/
COPY examples/package.json ./examples/
COPY testing/package.json ./testing/

RUN bun install --frozen-lockfile

COPY lib/ ./lib/
COPY types/ ./types/
COPY sdk/iam/ ./sdk/iam/
COPY sdk/server/ ./sdk/server/
COPY app/dashboard/ ./app/dashboard/
COPY tsconfig.json ./

RUN bun run --cwd types build

WORKDIR /aiki/app/dashboard
RUN bun run build

FROM nginx:alpine

COPY --from=builder /aiki/app/dashboard/dist /usr/share/nginx/html
COPY app/dashboard/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --chmod=755 app/dashboard/docker-entrypoint.d/05-require-server-upstream-url.sh /docker-entrypoint.d/05-require-server-upstream-url.sh

# Inside a container, the loopback address is unreachable from outside it.
ENV AIKI_DASHBOARD_HOST=0.0.0.0

EXPOSE 9851
CMD ["nginx", "-g", "daemon off;"]
