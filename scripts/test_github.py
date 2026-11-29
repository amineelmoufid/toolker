import urllib.request
import re
import json

vid = "gFw5L18PLqA"

# Test 1: Watch page HTML
try:
    req = urllib.request.Request(f"https://www.youtube.com/watch?v={vid}", headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9,fr;q=0.8"
    })
    with urllib.request.urlopen(req, timeout=8) as resp:
        html = resp.read().decode('utf-8', errors='ignore')
        print(f"WATCH PAGE: len={len(html)}, has_captionTracks={'captionTracks' in html}")
        m = re.search(r'"captionTracks":(\[.*?\])', html)
        if m:
            print("WATCH PAGE captionTracks:", m.group(1)[:200])
except Exception as e:
    print("WATCH PAGE error:", e)

# Test 2: Embed page HTML
try:
    req = urllib.request.Request(f"https://www.youtube.com/embed/{vid}", headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
    })
    with urllib.request.urlopen(req, timeout=8) as resp:
        html = resp.read().decode('utf-8', errors='ignore')
        print(f"EMBED PAGE: len={len(html)}, has_captionTracks={'captionTracks' in html}")
        m = re.search(r'"captionTracks":(\[.*?\])', html)
        if m:
            print("EMBED PAGE captionTracks:", m.group(1)[:200])
except Exception as e:
    print("EMBED PAGE error:", e)

# Test 3: ANDROID with clientScreen=EMBED
url = "https://www.youtube.com/youtubei/v1/player?key=AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8"
payload = {
    "context": {
        "client": {
            "clientName": "ANDROID",
            "clientVersion": "20.10.38",
            "androidSdkVersion": 34,
            "clientScreen": "EMBED"
        },
        "thirdParty": {
            "embedUrl": f"https://www.google.com"
        }
    },
    "videoId": vid
}
try:
    req = urllib.request.Request(url, data=json.dumps(payload).encode('utf-8'), headers={
        "Content-Type": "application/json",
        "User-Agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 14)"
    })
    with urllib.request.urlopen(req, timeout=8) as resp:
        d = json.loads(resp.read().decode('utf-8'))
        status = d.get("playabilityStatus", {}).get("status")
        tracks = d.get("captions", {}).get("playerCaptionsTracklistRenderer", {}).get("captionTracks", [])
        print(f"ANDROID EMBED: status={status}, tracks={len(tracks)}")
except Exception as e:
    print("ANDROID EMBED error:", e)

# Test 4: Free SOCKS5 / HTTP Proxies or public mirrors
# Let's see if public proxies can connect
proxies = [
    "http://185.199.229.156:7492",
    "http://103.152.112.162:80",
    "http://154.236.177.101:1976"
]
for p in proxies:
    try:
        handler = urllib.request.ProxyHandler({'http': p, 'https': p})
        opener = urllib.request.build_opener(handler)
        resp = opener.open(f"https://www.youtube.com/watch?v={vid}", timeout=4)
        print(f"PROXY {p} SUCCESS: code={resp.status}")
    except Exception as e:
        print(f"PROXY {p} failed: {e}")
