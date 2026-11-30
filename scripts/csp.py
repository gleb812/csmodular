import sys
from pythonosc.udp_client import SimpleUDPClient

c = SimpleUDPClient("127.0.0.1", 9000)

def send(addr, *args):
    print(f"→ {addr} {args}")
    c.send_message(addr, list(args))

cmds = {
    "reset":   lambda: send("/csp/main/reset"),
    "new":     lambda: send("/csp/main/new"),
    "start":   lambda: send("/csp/main/csound/start"),
    "stop":    lambda: send("/csp/main/csound/stop"),
    "add":     lambda t, l="voice": send("/csp/module/add", t, l),
    "note":    lambda k, v=100: send("/csp/midi/send", 144, int(k), int(v)),
    "off":     lambda k: send("/csp/midi/send", 128, int(k), 0),
    "cc":      lambda n, v: send("/csp/midi/send", 176, int(n), int(v)),
}

if len(sys.argv) < 2 or sys.argv[1] not in cmds:
    print("usage: csp.py <command> [args...]")
    print("commands:", ", ".join(cmds))
    sys.exit(1)

cmds[sys.argv[1]](*sys.argv[2:])