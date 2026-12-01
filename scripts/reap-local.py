#!/usr/bin/env python3
"""Run a local RER command under a Linux subreaper in containers without an init."""

import ctypes
import os
import signal
import subprocess
import sys


def main():
    if sys.platform != "linux" or len(sys.argv) < 2:
        sys.exit("Usage on Linux: python3 scripts/reap-local.py rer dev")

    # Linux reparents orphaned descendants to the nearest subreaper.
    PR_SET_CHILD_SUBREAPER = 36
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) == -1:
        sys.exit(f"Could not become a child reaper: {os.strerror(ctypes.get_errno())}")

    child = subprocess.Popen(sys.argv[1:], start_new_session=True)

    def forward(signum, _frame):
        try:
            os.kill(child.pid, signum)
        except ProcessLookupError:
            pass

    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, forward)

    while True:
        pid, status = os.wait()
        if pid == child.pid:
            child.returncode = os.waitstatus_to_exitcode(status)
            return child.returncode if child.returncode >= 0 else 128 - child.returncode


if __name__ == "__main__":
    sys.exit(main())
