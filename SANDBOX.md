# Nubia Gno sandbox setup

Generated Gno code is never executed on the host. Nubia supports two ephemeral backends.

## Bubblewrap (default)

Install bubblewrap and cgroup v2. Linux memory and PID limits require a writable
`/sys/fs/cgroup` hierarchy (normally via systemd or delegated cgroups). Bubblewrap
provides namespace isolation and network blocking; Nubia also adds a cgroup
`memory.max`, `pids.max`, a per-run tmpfs and process-group termination.

Required host tools: `bwrap`, `gno`, Go, `GNOROOT`, `GOROOT`, libc, `/proc`, `/dev`.
Set explicit configuration only if needed:

- `GNO_SANDBOX_BACKEND=bwrap`
- `GNO_BINARY=/absolute/path/to/gno`
- `GNOROOT=/absolute/path/to/gno-source`
- `GOROOT=/absolute/path/to/go-tree`
- `GNO_SANDBOX_MEM=134217728` (bytes, minimum 67108864)
- `GNO_SANDBOX_TIMEOUT_MS=5000` (5000–10000 only)
- `GNO_SANDBOX_DISK=67108864` (bytes, minimum 1048576)
- `GNO_SANDBOX_OUTPUT=1048576` (bytes)

The first Gno version supporting the repository build is `develop` in this environment;
it does not provide `gno vet` or `gno build`. Nubia therefore uses `gno test -run '^$' .`
for compile-only validation. `gno test .` is the test runner. `gno lint` and `gno vet`
are not available from the installed CLI, and are not silently skipped; this is reported
by the startup health check.

## Podman (reusable image)

Build once while connected, then run offline:

```sh
mkdir -p gno-bin gno-root go-root
install -m 0755 "$(command -v gno)" gno-bin/gno
cp -a "${GNOROOT:-/home/izik/gno}"/. gno-root/
cp -a "${GOROOT:-$(go env GOROOT)}"/. go-root/
podman build --pull=never -f Containerfile.gno -t localhost/nubia-gno:develop --squash
```

For reproducible deployments, replace the Alpine base with an immutable digest and pin
the Gno source commit and Go version in CI. `gno-bin/gno`, `gno-root`, and `go-root`
must match. Then run:

```sh
GNO_SANDBOX_BACKEND=podman GNO_SANDBOX_IMAGE=localhost/nubia-gno:develop go test ./...
```

Podman runs use `--network none`, `--read-only`, memory and PID limits, and tmpfs-only
writable caches. The run image and all dependencies must be present locally; runtime
execution performs no download or package fetch.
