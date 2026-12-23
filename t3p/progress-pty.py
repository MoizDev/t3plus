#!/usr/bin/env python3
# t3p's pseudo-terminal (used by progress.mjs `t3p run`). Many tools hide their
# progress bar when they are not writing to a terminal, and an agent's shell has
# none, so this runs the command on a pty and copies its output to stdout as is.
# The exit code is the command's (128 + n when a signal ended it).
import errno, fcntl, os, pty, select, signal, struct, sys, termios


def write_all(fd, data):
    while data:
        try:
            data = data[os.write(fd, data):]
        except BrokenPipeError:
            return  # nobody reads our output any more: keep the command running
        except InterruptedError:
            continue


def quiet_terminal(fd):
    """Plain "\n" line ends (as the command would write to a pipe), and no echo of
    what is passed on to it (input, the end-of-input mark), so the output is only the command's."""
    try:
        attrs = termios.tcgetattr(fd)
        attrs[1] &= ~termios.ONLCR
        attrs[3] &= ~(termios.ECHO | termios.ECHOE | termios.ECHOK | termios.ECHONL | getattr(termios, "ECHOCTL", 0))
        termios.tcsetattr(fd, termios.TCSANOW, attrs)
    except Exception:
        pass


def main():
    argv = sys.argv[1:]
    if not argv:
        sys.exit(2)
    pid, fd = pty.fork()
    if pid == 0:
        quiet_terminal(1)
        try:
            os.execvp(argv[0], argv)
        except OSError as e:
            os.write(2, ("t3p: %s: %s\n" % (argv[0], e.strerror)).encode())
            os._exit(127)
    # Set from this side too, before anything is written to it: the child may not have yet.
    quiet_terminal(fd)
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 120, 0, 0))
    except OSError:
        pass
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, lambda s, _f: os.kill(pid, s))
    inputs = [fd]
    try:
        os.fstat(0)
        inputs.append(0)  # passed on to the command
    except OSError:
        pass  # no stdin at all
    while True:
        try:
            ready, _, _ = select.select(inputs, [], [])
        except InterruptedError:
            continue
        if fd in ready:
            try:
                data = os.read(fd, 65536)
            except OSError as e:
                if e.errno == errno.EIO:
                    break  # the command closed its terminal
                raise
            if not data:
                break
            write_all(1, data)
        if 0 in ready:
            try:
                data = os.read(0, 65536)
            except OSError:
                data = b""
            if data:
                write_all(fd, data)
            else:
                # Our stdin ended: the command reads end of input too, as it would without a pty.
                inputs.remove(0)
                try:
                    os.write(fd, b"\x04")
                except OSError:
                    pass
    _, status = os.waitpid(pid, 0)
    code = os.waitstatus_to_exitcode(status)
    sys.exit(128 - code if code < 0 else code)


if __name__ == "__main__":
    main()
