#!/bin/sh
set -eu
cd "$(dirname "$0")"
compiler=$(sh ../../scripts/install-tarsc.sh --resolve)
set -- "$compiler" --compat=tars2node
"$@" --with-tars --client QueryF.tars
"$@" --with-tars EndpointF.tars
