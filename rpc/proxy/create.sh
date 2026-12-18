#!/bin/sh
set -eu
cd "$(dirname "$0")"
compiler=$(sh ./scripts/install-tarsc.sh --resolve)
set -- "$compiler" --compat=tars2node
if [ -f BenchmarkNode.tars ]; then "$@" BenchmarkNode.tars; else echo "Skipping absent optional BenchmarkNode.tars" >&2; fi
if [ -f BenchmarkAdmin.tars ]; then "$@" --client BenchmarkAdmin.tars; else echo "Skipping absent optional BenchmarkAdmin.tars" >&2; fi
"$@" --with-tars --client AdminReg.tars
"$@" --with-tars --client ConfigF.tars
if [ -f DCacheOpt.tars ]; then "$@" --client DCacheOpt.tars; else echo "Skipping absent optional DCacheOpt.tars" >&2; fi
"$@" --with-tars --client MonitorQuery.tars
"$@" --with-tars NodeDescriptor.tars
"$@" --with-tars --client Patch.tars
