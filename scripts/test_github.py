import urllib.request
import json
import os

vid = "gFw5L18PLqA"
url = "https://www.youtube.com/youtubei/v1/player?key=AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8"

# Test 1: Android WITHOUT cookies
payload = {
    "context": {
        "client": {
            "clientName": "ANDROID",
            "clientVersion": "20.10.38",
            "androidSdkVersion": 34
        }
    },
    "videoId": vid
}
req1 = urllib.request.Request(url, data=json.dumps(payload).encode('utf-8'), headers={
    "Content-Type": "application/json",
    "User-Agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 14)"
})
try:
    with urllib.request.urlopen(req1, timeout=8) as r:
        d = json.loads(r.read().decode('utf-8'))
        print("TEST 1 - ANDROID NO COOKIES:")
        print("  Status:", d.get("playabilityStatus", {}).get("status"))
        print("  Reason:", d.get("playabilityStatus", {}).get("reason"))
        tracks = d.get("captions", {}).get("playerCaptionsTracklistRenderer", {}).get("captionTracks", [])
        print("  Tracks:", len(tracks))
        for t in tracks:
            print("    Track:", t.get("languageCode"), t.get("name", {}).get("runs", [{}])[0].get("text"))
except Exception as e:
    print("TEST 1 ERROR:", e)

# Test 2: IOS WITHOUT cookies
payload_ios = {
    "context": {
        "client": {
            "clientName": "IOS",
            "clientVersion": "19.29.1",
            "deviceMake": "Apple",
            "deviceModel": "iPhone14,3"
        }
    },
    "videoId": vid
}
req2 = urllib.request.Request(url, data=json.dumps(payload_ios).encode('utf-8'), headers={
    "Content-Type": "application/json",
    "User-Agent": "com.google.ios.youtube/19.29.1 (iPhone14,3; U; CPU iOS 17_5_1 like Mac OS X)"
})
try:
    with urllib.request.urlopen(req2, timeout=8) as r:
        d = json.loads(r.read().decode('utf-8'))
        print("TEST 2 - IOS NO COOKIES:")
        print("  Status:", d.get("playabilityStatus", {}).get("status"))
        tracks = d.get("captions", {}).get("playerCaptionsTracklistRenderer", {}).get("captionTracks", [])
        print("  Tracks:", len(tracks))
except Exception as e:
    print("TEST 2 ERROR:", e)

# Test 3: Public Invidious / Piped API
invidious_mirrors = [
    f"https://api.invidious.io/instances.json?sort_by=health",
    f"https://inv.nadeko.net/api/v1/captions/{vid}",
    f"https://invidious.nerdvpn.de/api/v1/captions/{vid}",
    f"https://yt.artemislena.eu/api/v1/captions/{vid}"
]
for m in invidious_mirrors:
    try:
        r = urllib.request.urlopen(urllib.request.Request(m, headers={"User-Agent": "Mozilla/5.0"}), timeout=5)
        print("TEST 3 - Invidious URL OK:", m)
    except Exception as e:
        print("TEST 3 - Invidious URL fail:", m, e)
