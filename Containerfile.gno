# Pin base image by digest in production builds.
FROM docker.io/library/fedora:43

ENV GNOROOT=/gnoroot \
    GNOHOME=/gnocache \
    HOME=/home \
    GOCACHE=/cache/go \
    GOMODCACHE=/cache/mod \
    PATH=/sandbox-tools/bin:/sandbox-tools/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

RUN dnf install -y ca-certificates && dnf clean all
COPY gno-bin/gno /sandbox-tools/bin/gno
COPY go-root /sandbox-tools/go
COPY gno-root /gnoroot
COPY cosmicbull/modcache /gnocache/pkg/mod

RUN chmod 0755 /sandbox-tools/bin/gno /sandbox-tools/go/bin/go
WORKDIR /workspace
