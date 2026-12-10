#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
mkdir -p dist

CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build \
  -mod=readonly -trimpath -buildvcs=false -ldflags="-H=windowsgui -s -w -buildid=" \
  -o dist/OpticsWorkbench-windows-x64.exe .

cd dist
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum OpticsWorkbench-windows-x64.exe > SHA256SUMS
else
  shasum -a 256 OpticsWorkbench-windows-x64.exe > SHA256SUMS
fi
