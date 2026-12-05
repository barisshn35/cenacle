# SPDX-License-Identifier: AGPL-3.0-only
# Reverse proxy with automatic TLS, running as an unprivileged user.
# Build context is the repository root (see prod.yml). Ports 80/443 are opened
# via the net.ipv4.ip_unprivileged_port_start sysctl, so no capabilities are needed.

# Caddy built from source with our patched Go toolchain (see deploy/caddy).
FROM --platform=$BUILDPLATFORM golang:1.26.11-alpine3.24@sha256:ecb67f987aa1a57794c91d19ade7ae0209f2f0f5496aaef9e6ae85ddf92d02ab AS caddy
WORKDIR /src
COPY deploy/caddy/go.mod deploy/caddy/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY deploy/caddy/main.go ./
# FIPS=true: TLS with the Go Cryptographic Module in FIPS 140-3 mode.
ARG TARGETOS TARGETARCH FIPS=false
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    GOFIPS140="$([ "$FIPS" = true ] && echo v1.0.0 || echo off)" \
    go build -trimpath -ldflags "-s -w" -o /out/caddy .

FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
RUN apk upgrade --no-cache && apk add --no-cache ca-certificates mailcap \
 && addgroup -g 10001 cenacle && adduser -D -H -u 10001 -G cenacle cenacle \
 && mkdir -p /data /config /etc/caddy \
 && chown cenacle:cenacle /data /config \
 && rm -f /var/log/apk.log
COPY --from=caddy /out/caddy /usr/bin/caddy
ENV XDG_DATA_HOME=/data \
    XDG_CONFIG_HOME=/config
COPY deploy/compose/caddy/Caddyfile /etc/caddy/Caddyfile
# Numeric, so Kubernetes can check runAsNonRoot.
USER 10001:10001
EXPOSE 80 443 443/udp
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
