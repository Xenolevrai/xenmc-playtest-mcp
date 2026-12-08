#!/usr/bin/env python3
"""Clients Mumble de test (pymumble), pilotés par le MCP en JSON ligne par ligne sur stdin/stdout.

Une requête : {"id": 1, "cmd": "connect", ...} ; une réponse : {"id": 1, "ok": true, "text": "..."}.
Commandes : connect {name, host, port, password}, pos {name, x, y, z}, cut {name, seconds},
speak {name, seconds}, state {}, disconnect {name | "all"}.
Chaque client a son propre certificat (dossier passé en argument), comme un vrai joueur.
"""
import json
import math
import os
import struct
import subprocess
import sys
import threading
import time

import pymumble_py3 as pm
from pymumble_py3.constants import PYMUMBLE_CONN_STATE_CONNECTED, PYMUMBLE_SAMPLERATE

CERTS = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/.xen-tester-mumble-certs")
CONTEXT = b"Minecraft\x00xen-tester"  # contenu libre : le plugin vérifie seulement qu'il n'est pas vide
clients = {}
lock = threading.Lock()


def cert_for(name):
    os.makedirs(CERTS, exist_ok=True)
    c, k = os.path.join(CERTS, name + ".pem"), os.path.join(CERTS, name + ".key")
    if not os.path.exists(c):
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", k, "-out", c,
                        "-days", "3650", "-subj", "/CN=" + name], check=True, capture_output=True)
    return c, k


def client(name):
    c = clients.get(name)
    if not c:
        raise ValueError("pas de client Mumble '%s' (connectés : %s)" % (name, ", ".join(clients) or "aucun"))
    return c


def set_context(c, on):
    me = c["m"].users.myself
    if me:
        me.update_context(CONTEXT if on else b"")


def connect(req):
    name = req["name"]
    if name in clients:
        disconnect({"name": name})
    certfile, keyfile = cert_for(name)
    m = pm.Mumble(req.get("host", "127.0.0.1"), name, port=int(req["port"]), password=req.get("password", ""),
                  certfile=certfile, keyfile=keyfile, reconnect=True)
    m.set_receive_sound(False)
    m.start()
    deadline = time.time() + 10
    while m.connected != PYMUMBLE_CONN_STATE_CONNECTED and time.time() < deadline:
        time.sleep(0.1)
    if m.connected != PYMUMBLE_CONN_STATE_CONNECTED:
        m.stop()
        raise RuntimeError("connexion Mumble refusée ou trop lente (port %s)" % req["port"])
    m.is_ready()
    c = {"m": m, "cut_until": 0}
    clients[name] = c
    m.positional = [0.0, 0.0, 0.0]
    set_context(c, True)
    return "%s connecté au Mumble de test (port %s), audio de proximité lié." % (name, req["port"])


def pos(req):
    c = client(req["name"])
    c["m"].positional = [float(req["x"]), float(req["y"]), float(req["z"])]
    return "ok"


def cut(req):
    """Coupe l'audio de proximité (contexte vide) pendant N secondes, comme un mod Mumble Link perdu."""
    c = client(req["name"])
    secs = float(req["seconds"])
    c["cut_until"] = time.time() + secs
    set_context(c, False)

    def restore():
        time.sleep(secs)
        if clients.get(req["name"]) is c and time.time() >= c["cut_until"]:
            set_context(c, True)
    threading.Thread(target=restore, daemon=True).start()
    return "%s : audio de proximité coupé %g s." % (req["name"], secs)


def speak(req):
    """Envoie N secondes de son (la 440 Hz) en Opus, comme un joueur qui parle."""
    c = client(req["name"])
    secs = min(float(req.get("seconds", 2)), 30)
    n = int(PYMUMBLE_SAMPLERATE * secs)
    pcm = b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / PYMUMBLE_SAMPLERATE))) for i in range(n))
    c["m"].sound_output.add_sound(pcm)
    return "%s parle %g s." % (req["name"], secs)


def state(_req):
    """Vue du serveur Mumble de la partie par le premier client : salons, puis qui est où et ses états."""
    if not clients:
        return "Aucun client Mumble connecté."
    m = next(iter(clients.values()))["m"]
    chans = {cid: ch["name"] for cid, ch in m.channels.items()}
    by_chan = {}
    for u in list(m.users.values()):
        flags = [f for f, key in (("muet", "mute"), ("sourd", "deaf"), ("muet-soi", "self_mute"),
                                  ("sourd-soi", "self_deaf"), ("supprimé", "suppress")) if u.get(key)]
        by_chan.setdefault(u.get("channel_id", 0), []).append(u["name"] + (" (" + ", ".join(flags) + ")" if flags else ""))
    lines = ["Salons : " + ", ".join(sorted(chans.values()))]
    for cid, names in sorted(by_chan.items()):
        lines.append("%s : %s" % (chans.get(cid, cid), ", ".join(sorted(names))))
    cut_now = [n for n, c in clients.items() if c["cut_until"] > time.time()]
    if cut_now:
        lines.append("Proximité coupée : " + ", ".join(cut_now))
    return "\n".join(lines)


def disconnect(req):
    names = list(clients) if req.get("name") in (None, "all") else [req["name"]]
    for n in names:
        c = clients.pop(n, None)
        if c:
            c["m"].stop()
    return "Déconnecté : " + (", ".join(names) or "personne")


CMDS = {"connect": connect, "pos": pos, "cut": cut, "speak": speak, "state": state, "disconnect": disconnect}


def handle(line):
    req = json.loads(line)
    try:
        with lock:
            text = CMDS[req["cmd"]](req)
        res = {"id": req.get("id"), "ok": True, "text": text}
    except Exception as e:  # la réponse porte l'erreur, le démon continue
        res = {"id": req.get("id"), "ok": False, "text": "%s: %s" % (type(e).__name__, e)}
    sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    for line in sys.stdin:
        if line.strip():
            handle(line)
    disconnect({"name": "all"})
