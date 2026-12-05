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

WORKDIR /build
COPY package.json package-lock.json ./
COPY gooseyard-mcp/package.json gooseyard-mcp/package-lock.json ./gooseyard-mcp/
RUN npm ci && npm ci --prefix gooseyard-mcp

COPY src ./src
COPY gooseyard-mcp ./gooseyard-mcp
RUN npm run build:mcp && npm prune --omit=dev && npm prune --omit=dev --prefix gooseyard-mcp

FROM node:22-bookworm-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates bubblewrap \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=go-builder /out/gooseyard /app/gooseyard
COPY --from=go-builder /usr/local/go /usr/local/go
COPY --from=gno-builder /out/gno /usr/local/bin/gno
COPY --from=gno-builder /gnoroot /gnoroot
COPY --from=mcp-builder /build/dist /app/dist
COPY --from=mcp-builder /build/node_modules /app/node_modules
COPY --from=mcp-builder /build/gooseyard-mcp /app/gooseyard-mcp
COPY package.json /app/package.json
COPY frontend /app/frontend
COPY prompts /app/prompts
COPY schemas /app/schemas
COPY cosmicbull /app/cosmicbull

ENV PORT=8080
ENV GOOSEYARD_FRONTEND_DIR=/app/frontend
ENV GNO_BINARY=/usr/local/bin/gno
ENV GNOROOT=/gnoroot
ENV GOROOT=/usr/local/go
ENV GNO_MOD_CACHE=/app/cosmicbull/modcache
ENV PATH="/usr/local/bin:/usr/local/go/bin:${PATH}"

EXPOSE 8080

CMD ["/app/gooseyard", "--serve"]
