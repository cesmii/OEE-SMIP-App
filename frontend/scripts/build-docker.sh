#!/bin/sh

set -eu
cd "$(dirname "$0")/.."
docker build --tag "${OEE_IMAGE_TAG:-i3x-oee:0.3.0}" .
