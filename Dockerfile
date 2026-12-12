FROM golang:1.25-bookworm AS go-builder

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 go build -ldflags="-w -s" -o /out/gooseyard ./cmd

FROM golang:1.25-bookworm AS gno-builder

RUN git clone --depth 1 https://github.com/gnolang/gno.git /gnoroot \
  && cd /gnoroot \
  && CGO_ENABLED=0 go build -ldflags="-w -s" -o /out/gno ./gnovm/cmd/gno \
  && rm -rf /gnoroot/.git

FROM node:22-bookworm-slim AS mcp-builder

ARG GOOSEYARD_MCP_TOKEN=""
ARG GITHUB_TOKEN=""

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl tar git openssh-client \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /build
COPY scripts/install-mcp.sh ./scripts/install-mcp.sh
RUN chmod +x ./scripts/install-mcp.sh \
  && GOOSEYARD_MCP_TOKEN="${GOOSEYARD_MCP_TOKEN:-$GITHUB_TOKEN}" bash ./scripts/install-mcp.sh --yes --dir /build/.gooseyard-mcp --skip-setup

FROM node:22-bookworm-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates bubblewrap \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=go-builder /out/gooseyard /app/gooseyard
COPY --from=go-builder /usr/local/go /usr/local/go
COPY --from=gno-builder /out/gno /usr/local/bin/gno
COPY --from=gno-builder /gnoroot /gnoroot
COPY --from=mcp-builder /build/.gooseyard-mcp /app/.gooseyard-mcp
COPY scripts/install-mcp.sh /app/scripts/install-mcp.sh
COPY api/catalog_data.json /app/api/catalog_data.json
COPY package.json /app/package.json
COPY frontend /app/frontend
COPY prompts /app/prompts
COPY schemas /app/schemas
COPY cosmicbull /app/cosmicbull

RUN mkdir -p /tmp/gooseyard-gno && chmod 1777 /tmp/gooseyard-gno

ENV PORT=8080
ENV GOOSEYARD_CONTAINER=1
ENV GOOSEYARD_FRONTEND_DIR=/app/frontend
ENV GNOMCP_BINARY=/app/.gooseyard-mcp/dist/src/index.js
ENV GOOSEYARD_CATALOG_PATH=/app/api/catalog_data.json
ENV GNO_BINARY=/usr/local/bin/gno
ENV GNOROOT=/gnoroot
ENV GOROOT=/usr/local/go
ENV GNO_MOD_CACHE=/app/cosmicbull/modcache
ENV GOOSEYARD_AUTO_TEST=1
ENV GOOSEYARD_AUTO_REPAIR=1
ENV GOOSEYARD_AUTO_SWITCH=1
ENV GOOSEYARD_HTTP_WRITE_TIMEOUT_SECONDS=600
ENV PATH="/usr/local/bin:/usr/local/go/bin:${PATH}"

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["/app/gooseyard", "--serve"]
