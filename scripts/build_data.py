"""Fetch FAA airport status and airport forecasts, and write site/data.json.

Sources are public and need no key:
  https://nasstatus.faa.gov/api/airport-status-information
  https://aviationweather.gov/api/data/taf
If one source fails, its section is null and the page says so.
"""
import json
import pathlib
import re
import time
import urllib.request
import xml.etree.ElementTree as ET

AIRPORTS = """ABQ ALB ANC ATL AUS BDL BHM BNA BOI BOS BTV BUF BUR BWI CAE CHS CLE CLT CMH CVG DAL DAY DCA DEN DFW
DSM DTW ELP EWR EYW FLL GEG GRR GSO GSP HNL HOU HPN IAD IAH ICT ILM IND ISP JAX JFK LAS LAX LGA LGB LIT MCI MCO MDW
MEM MHT MIA MKE MSN MSP MSY MYR OAK OGG OKC OMA ONT ORD ORF PBI PDX PHL PHX PIT PSP PVD PWM RDU RIC RNO ROC RSW SAN
SAT SAV SDF SEA SFO SJC SJU SLC SMF SNA SRQ STL SWF SYR TEB TPA TUL TUS TYS""".split()
ICAO = {"ANC": "PANC", "HNL": "PHNL", "OGG": "PHOG", "SJU": "TJSJ"}


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "flight-leave-time"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.read()
        except OSError:
            if attempt == 2:
                raise
            time.sleep(3)


def faa():
    root = ET.fromstring(get("https://nasstatus.faa.gov/api/airport-status-information"))
    out = {}

    def add(code, text):
        out.setdefault(code, []).append(text)

    def txt(node, tag):
        return (node.findtext(tag) or "").strip()

    for n in root.iter("Program"):
        add(txt(n, "ARPT"), f"Ground stop until {txt(n, 'End_Time') or 'further notice'}: {txt(n, 'Reason')}")
    for n in root.iter("Ground_Delay"):
        add(txt(n, "ARPT"), f"Ground delay program, average {txt(n, 'Avg')}, up to {txt(n, 'Max')}: {txt(n, 'Reason')}")
    for n in root.iter("Delay"):
        for d in n.iter("Arrival_Departure"):
            add(txt(n, "ARPT"), f"{d.get('Type', '')} delays {txt(d, 'Min')} to {txt(d, 'Max')}, {txt(d, 'Trend').lower()}")
    for n in root.iter("Airport"):
        reason = txt(n, "Reason")
        # Closures that only affect private or military aircraft don't matter to airline passengers.
        if not re.search(r"NON.?SKED|\bGA\b|VTOL", reason):
            add(txt(n, "ARPT"), f"Airport closure reported, reopening {txt(n, 'Reopen')}")
    return {"updated": txt(root, "Update_Time"), "airports": out}


def weather():
    codes = {ICAO.get(a, "K" + a): a for a in AIRPORTS}
    out, keys = {}, list(codes)
    for i in range(0, len(keys), 40):
        data = json.loads(get("https://aviationweather.gov/api/data/taf?format=json&ids=" + ",".join(keys[i:i + 40])))
        for t in data:
            code = codes.get(t["icaoId"])
            if code and code not in out:
                out[code] = [
                    {
                        "from": f["timeFrom"], "to": f["timeTo"], "change": f.get("fcstChange"),
                        "prob": f.get("probability"), "wind": f.get("wspd"), "gust": f.get("wgst"),
                        "vis": f.get("visib"), "wx": f.get("wxString"),
                        "ceiling": min([c["base"] for c in f.get("clouds") or []
                                        if c.get("cover") in ("BKN", "OVC", "OVX") and c.get("base") is not None], default=None),
                    }
                    for f in t["fcsts"]
                ]
    if not out:
        raise ValueError("no forecasts returned")
    return out


def safe(fn):
    try:
        return fn()
    except Exception as e:  # one source failing must not block the other
        print(f"{fn.__name__} failed: {e!r}")
        return None


if __name__ == "__main__":
    data = {"built": int(time.time()), "faa": safe(faa), "weather": safe(weather)}
    path = pathlib.Path(__file__).parent.parent / "site" / "data.json"
    path.write_text(json.dumps(data, separators=(",", ":")))
    print("FAA airports:", len((data["faa"] or {}).get("airports", {})), "forecasts:", len(data["weather"] or {}))
